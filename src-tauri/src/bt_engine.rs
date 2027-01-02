use crate::downloader::SpeedEtaWindow;
use crate::socks5_bond::Socks5BondProxy;
use crate::state::{AppState, NetworkInterfaceInfo, TorrentCtrl};
use librqbit::{
    limits::LimitsConfig, AddTorrent, AddTorrentOptions, ConnectionOptions, Session,
    SessionOptions,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::IpAddr;
use std::num::NonZeroU32;
use std::path::PathBuf;
use std::sync::atomic::AtomicU32;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::sync::watch;

pub struct BondedTorrentRequest {
    pub task_id: String,
    pub source_uri: String,
    pub torrent_bytes: Option<Vec<u8>>,
    pub resolved_dir: PathBuf,
    pub selected_file_indexes_1based: Option<Vec<usize>>,
    pub download_limit_kbps: u64,
    pub upload_limit_kbps: u64,
    pub interfaces: Vec<NetworkInterfaceInfo>,
    pub interface_limits_kbps: HashMap<String, u64>,
}

fn to_nonzero_bps(kbps: u64) -> Option<NonZeroU32> {
    if kbps == 0 {
        return None;
    }
    let bps = kbps.saturating_mul(1024).min(u32::MAX as u64) as u32;
    NonZeroU32::new(bps)
}

fn extract_speed_bps(val: Option<&Value>) -> u64 {
    let Some(v) = val else { return 0 };
    if let Some(mbps) = v.get("mbps").and_then(|x| x.as_f64()) {
        // librqbit Speed.mbps is megabits per second (1 Mbps = 125_000 bytes/s).
        return (mbps * 125_000.0).max(0.0).round() as u64;
    }
    if let Some(n) = v.as_f64() {
        return n.max(0.0).round() as u64;
    }
    0
}

pub async fn start_bonded_torrent(
    app: AppHandle,
    state: Arc<AppState>,
    req: BondedTorrentRequest,
) -> Value {
    let proxy = match Socks5BondProxy::start(req.interfaces.clone(), &req.interface_limits_kbps)
        .await
    {
        Ok(p) => Arc::new(p),
        Err(e) => {
            return json!({
                "ok": false,
                "engine": "fallback",
                "error": e,
            });
        }
    };

    let mut session_opts = SessionOptions {
        disable_local_service_discovery: true,
        listen: None,
        fastresume: true,
        connect: Some(ConnectionOptions {
            proxy_url: Some(proxy.proxy_url()),
            ..Default::default()
        }),
        ratelimits: LimitsConfig {
            download_bps: to_nonzero_bps(req.download_limit_kbps),
            upload_bps: to_nonzero_bps(req.upload_limit_kbps),
            ..Default::default()
        },
        ..Default::default()
    };

    // Guard against any default persistence interfering with per-task sessions.
    session_opts.persistence = None;

    let session = match Session::new_with_opts(req.resolved_dir.clone(), session_opts).await {
        Ok(s) => s,
        Err(e) => {
            proxy.shutdown();
            return json!({
                "ok": false,
                "engine": "fallback",
                "error": format!("Failed starting librqbit session: {}", e),
            });
        }
    };

    let add_source = if let Some(bytes) = req.torrent_bytes {
        AddTorrent::from_bytes(bytes)
    } else {
        AddTorrent::from_url(req.source_uri.clone())
    };

    // UI/aria2c uses 1-based file indexes; librqbit uses 0-based indexes.
    let only_files: Option<Vec<usize>> = req.selected_file_indexes_1based.and_then(|idxs| {
        let converted: Vec<usize> = idxs.into_iter().filter(|&i| i > 0).map(|i| i - 1).collect();
        if converted.is_empty() {
            None
        } else {
            Some(converted)
        }
    });

    let add_opts = AddTorrentOptions {
        overwrite: true,
        only_files,
        ..Default::default()
    };

    let handle = match session.add_torrent(add_source, Some(add_opts)).await {
        Ok(resp) => match resp.into_handle() {
            Some(h) => h,
            None => {
                proxy.shutdown();
                let _ = session.stop().await;
                return json!({
                    "ok": false,
                    "engine": "fallback",
                    "error": "librqbit did not return a torrent handle",
                });
            }
        },
        Err(e) => {
            proxy.shutdown();
            let _ = session.stop().await;
            return json!({
                "ok": false,
                "engine": "fallback",
                "error": format!("Failed adding torrent to librqbit: {}", e),
            });
        }
    };

    let (stop_tx, mut stop_rx) = watch::channel(false);
    let ctrl = Arc::new(TorrentCtrl {
        child_pid: AtomicU32::new(0),
        stop_tx,
    });
    if let Ok(mut g) = state.torrent_processes.lock() {
        g.insert(req.task_id.clone(), ctrl);
    }

    let bound_ifaces_json: Vec<Value> = req
        .interfaces
        .iter()
        .map(|i| {
            json!({
                "ip": i.address,
                "name": i.name,
                "type": i.iface_type,
            })
        })
        .collect();
    let first_iface_json = bound_ifaces_json.first().cloned();

    let tid = req.task_id.clone();
    let app_c = app.clone();
    let state_c = state.clone();
    let proxy_c = proxy.clone();

    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_secs(1));
        let mut prev_iface_bytes: HashMap<IpAddr, u64> = HashMap::new();
        let mut last_tick = Instant::now();
        let mut speed_win = SpeedEtaWindow::new();
        let mut stopped_by_user = false;
        let mut finished_ok = false;
        let mut err_msg: Option<String> = None;

        loop {
            tokio::select! {
                _ = stop_rx.changed() => {
                    stopped_by_user = true;
                    break;
                }
                _ = ticker.tick() => {
                    let elapsed = last_tick.elapsed().as_secs_f64().max(0.1);
                    last_tick = Instant::now();

                    let stats_val = serde_json::to_value(handle.stats()).unwrap_or(Value::Null);
                    let dl_bytes = stats_val
                        .get("progress_bytes")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0);
                    let tot_bytes = stats_val
                        .get("total_bytes")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0);
                    let is_finished = stats_val
                        .get("finished")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false);
                    let state_str = stats_val
                        .get("state")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let state_err = stats_val
                        .get("error")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());

                    let live = stats_val.get("live");
                    let raw_speed_bps = extract_speed_bps(live.and_then(|l| l.get("download_speed")));
                    let upload_speed_bps = extract_speed_bps(live.and_then(|l| l.get("upload_speed")));
                    let snapshot = live.and_then(|l| l.get("snapshot"));
                    let uploaded_bytes = snapshot
                        .and_then(|s| s.get("uploaded_bytes"))
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0);
                    let peers = snapshot
                        .and_then(|s| s.get("peer_stats"))
                        .and_then(|p| p.get("live"))
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0);

                    let remaining = tot_bytes.saturating_sub(dl_bytes);
                    let (speed_bps, eta_seconds) = speed_win.push(raw_speed_bps, remaining, 0);
                    let share_ratio = if dl_bytes > 0 {
                        (uploaded_bytes as f64) / (dl_bytes as f64)
                    } else {
                        0.0
                    };

                    let iface_stats = proxy_c.snapshot_stats(&mut prev_iface_bytes, elapsed, false);

                    let _ = app_c.emit(
                        "torrent:progress",
                        json!({
                            "taskId": tid,
                            "downloadedBytes": dl_bytes,
                            "totalBytes": tot_bytes,
                            "speedBps": speed_bps,
                            "etaSeconds": eta_seconds,
                            "peersCount": peers,
                            "seedsCount": 0,
                            "uploadSpeedBps": upload_speed_bps,
                            "uploadedBytes": uploaded_bytes,
                            "shareRatio": share_ratio,
                            "interfaceStats": iface_stats,
                        }),
                    );

                    if state_str.eq_ignore_ascii_case("error") || state_err.is_some() {
                        err_msg = state_err.or_else(|| Some("BitTorrent engine error".to_string()));
                        break;
                    }
                    if is_finished {
                        finished_ok = true;
                        break;
                    }
                }
            }
        }

        let final_iface_stats = proxy_c.snapshot_stats(&mut prev_iface_bytes, 1.0, true);
        proxy_c.shutdown();
        let _ = session.stop().await;

        if let Ok(mut g) = state_c.torrent_processes.lock() {
            g.remove(&tid);
        }

        if !stopped_by_user {
            let _ = app_c.emit(
                "torrent:progress",
                json!({
                    "taskId": tid,
                    "done": finished_ok,
                    "error": if finished_ok {
                        Value::Null
                    } else {
                        json!(err_msg.unwrap_or_else(|| "BitTorrent transfer stopped".to_string()))
                    },
                    "interfaceStats": final_iface_stats,
                }),
            );
        }
    });

    json!({
        "ok": true,
        "engine": "librqbit",
        "boundInterface": first_iface_json,
        "boundInterfaces": bound_ifaces_json,
        "multiWanSingleAdapter": false,
    })
}
