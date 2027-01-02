use crate::socks5_bond::Socks5BondProxy;
use crate::state::{get_active_network_interfaces, AppState, NetworkInterfaceInfo, TorrentCtrl};
use librqbit::{
    limits::LimitsConfig, AddTorrent, AddTorrentOptions, ConnectionOptions, Session,
    SessionOptions,
};
use serde_json::{json, Value};
use std::collections::HashMap;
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
    pub external_proxy_url: Option<String>,
}

fn to_nonzero_bps(kbps: u64) -> Option<NonZeroU32> {
    if kbps == 0 {
        return None;
    }
    let bps = kbps.saturating_mul(1024).min(u32::MAX as u64) as u32;
    NonZeroU32::new(bps)
}

fn sum_iface_downloaded_bytes(iface_stats: &[Value]) -> u64 {
    iface_stats
        .iter()
        .filter_map(|v| v.get("downloadedBytes").and_then(|n| n.as_u64()))
        .sum()
}

fn sum_iface_speed_bps(iface_stats: &[Value]) -> u64 {
    iface_stats
        .iter()
        .filter_map(|v| v.get("speedBps").and_then(|n| n.as_u64()))
        .sum()
}

fn update_direct_ewma(prev: &mut f64, idle_ticks: &mut usize, inst: f64) -> u64 {
    if inst > 0.0 {
        *idle_ticks = 0;
        if *prev <= 1.0 {
            *prev = inst;
        } else if inst > *prev {
            *prev = (*prev) * 0.35 + inst * 0.65;
        } else {
            *prev = (*prev) * 0.55 + inst * 0.45;
        }
    } else {
        *idle_ticks += 1;
        if *idle_ticks >= 3 {
            *prev = 0.0;
        } else {
            *prev = (*prev) * 0.55;
        }
    }
    prev.round().max(0.0) as u64
}

pub async fn start_bonded_torrent(
    app: AppHandle,
    state: Arc<AppState>,
    req: BondedTorrentRequest,
) -> Value {
    let use_bond_proxy = !req.interfaces.is_empty() && req.external_proxy_url.is_none();
    let proxy: Option<Arc<Socks5BondProxy>> = if use_bond_proxy {
        match Socks5BondProxy::start(req.interfaces.clone(), &req.interface_limits_kbps).await {
            Ok(p) => Some(Arc::new(p)),
            Err(e) => {
                return json!({
                    "ok": false,
                    "engine": "fallback",
                    "error": e,
                });
            }
        }
    } else {
        None
    };

    let active_proxy_url = proxy
        .as_ref()
        .map(|p| p.proxy_url())
        .or_else(|| req.external_proxy_url.clone());

    let connect_opts = active_proxy_url.map(|url| ConnectionOptions {
        proxy_url: Some(url),
        ..Default::default()
    });

    let mut session_opts = SessionOptions {
        disable_local_service_discovery: proxy.is_some(),
        listen: None,
        fastresume: true,
        connect: connect_opts,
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
            if let Some(p) = proxy.as_ref() {
                p.shutdown();
            }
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

    // UI uses 1-based file indexes; librqbit uses 0-based indexes.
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
                if let Some(p) = proxy.as_ref() {
                    p.shutdown();
                }
                let _ = session.stop().await;
                return json!({
                    "ok": false,
                    "engine": "fallback",
                    "error": "librqbit did not return a torrent handle",
                });
            }
        },
        Err(e) => {
            if let Some(p) = proxy.as_ref() {
                p.shutdown();
            }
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

    let bound_ifaces_json: Vec<Value> = if proxy.is_some() {
        req.interfaces
            .iter()
            .map(|i| {
                json!({
                    "ip": i.address,
                    "name": i.name,
                    "type": i.iface_type,
                    "online": true,
                })
            })
            .collect()
    } else {
        Vec::new()
    };
    let first_iface_json = bound_ifaces_json.first().cloned();

    let tid = req.task_id.clone();
    let app_c = app.clone();
    let state_c = state.clone();
    let proxy_c = proxy.clone();
    let iface_limits_c = req.interface_limits_kbps.clone();

    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_secs(1));
        let mut prev_iface_bytes: HashMap<String, u64> = HashMap::new();
        let mut prev_wire_rx_bytes: u64 = 0;
        let mut prev_uploaded_bytes: u64 = 0;
        let mut direct_ewma_bps: f64 = 0.0;
        let mut direct_idle_ticks: usize = 0;
        let mut last_tick = Instant::now();
        let mut sync_tick_counter: u64 = 0;
        let mut stopped_by_user = false;
        let mut finished_ok = false;
        let mut err_msg: Option<String> = None;
        let mut saw_live_state = false;

        loop {
            tokio::select! {
                _ = stop_rx.changed() => {
                    stopped_by_user = true;
                    break;
                }
                _ = ticker.tick() => {
                    let elapsed = last_tick.elapsed().as_secs_f64().max(0.2);
                    last_tick = Instant::now();
                    sync_tick_counter = sync_tick_counter.wrapping_add(1);

                    // Every 3s, sync bonded SOCKS5 adapters against live OS interfaces so disconnects
                    // stop stalling new peers and reconnects (even with renewed DHCP IPs) resume immediately.
                    if let Some(ref p) = proxy_c {
                        if sync_tick_counter % 3 == 0 {
                            let live_ifaces = get_active_network_interfaces();
                            p.sync_adapters(&live_ifaces, &iface_limits_c);
                        }
                    }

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

                    if state_str.eq_ignore_ascii_case("error") || state_err.is_some() {
                        err_msg = state_err.or_else(|| Some("BitTorrent engine error".to_string()));
                        break;
                    }

                    let live = stats_val.get("live");
                    if live.is_some() || state_str.eq_ignore_ascii_case("live") {
                        saw_live_state = true;
                    }

                    // Suppress progress/speed/usage updates during initial piece check or metadata lookup.
                    // Prevents resumed torrents from flashing 100% and counting the full file size as data usage.
                    let is_checking = state_str.eq_ignore_ascii_case("initializing")
                        || tot_bytes == 0
                        || (!saw_live_state && !is_finished);

                    if is_checking {
                        let _ = app_c.emit(
                            "torrent:progress",
                            json!({
                                "taskId": tid,
                                "checking": true,
                                "totalBytes": tot_bytes,
                                "speedBps": 0,
                                "etaSeconds": 0,
                                "peersCount": 0,
                                "seedsCount": 0,
                                "uploadSpeedBps": 0,
                                "sessionDownloadedBytes": 0,
                            }),
                        );
                        continue;
                    }

                    let snapshot = live.and_then(|l| l.get("snapshot"));
                    let uploaded_bytes = snapshot
                        .and_then(|s| s.get("uploaded_bytes"))
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0);
                    let fetched_bytes = snapshot
                        .and_then(|s| s.get("fetched_bytes"))
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0);
                    let peers = snapshot
                        .and_then(|s| s.get("peer_stats"))
                        .and_then(|p| p.get("live"))
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0);

                    let iface_stats: Vec<Value> = if let Some(ref p) = proxy_c {
                        p.snapshot_stats(&mut prev_iface_bytes, elapsed, false)
                    } else {
                        Vec::new()
                    };

                    // Single source of truth for speed & wire bytes so Header, Mini Window,
                    // Telemetry Widget, Network Bonding, and Chart Legend always agree.
                    let (cur_wire_rx_bytes, speed_bps) = if proxy_c.is_some() {
                        let total_rx = sum_iface_downloaded_bytes(&iface_stats);
                        let total_spd = sum_iface_speed_bps(&iface_stats);
                        (total_rx, total_spd)
                    } else {
                        let delta_rx = fetched_bytes.saturating_sub(prev_wire_rx_bytes);
                        let inst = (delta_rx as f64) / elapsed;
                        let spd = update_direct_ewma(&mut direct_ewma_bps, &mut direct_idle_ticks, inst);
                        (fetched_bytes, spd)
                    };
                    prev_wire_rx_bytes = prev_wire_rx_bytes.max(cur_wire_rx_bytes);

                    let delta_ul = uploaded_bytes.saturating_sub(prev_uploaded_bytes);
                    prev_uploaded_bytes = prev_uploaded_bytes.max(uploaded_bytes);
                    let upload_speed_bps = ((delta_ul as f64) / elapsed).round().max(0.0) as u64;

                    let clamped_dl = if tot_bytes > 0 { dl_bytes.min(tot_bytes) } else { dl_bytes };
                    let remaining = tot_bytes.saturating_sub(clamped_dl);
                    let eta_seconds = if speed_bps > 0 && remaining > 0 {
                        (remaining + speed_bps - 1) / speed_bps
                    } else {
                        0
                    };
                    let share_ratio = if clamped_dl > 0 {
                        (uploaded_bytes as f64) / (clamped_dl as f64)
                    } else {
                        0.0
                    };

                    let _ = app_c.emit(
                        "torrent:progress",
                        json!({
                            "taskId": tid,
                            "checking": false,
                            "downloadedBytes": clamped_dl,
                            "sessionDownloadedBytes": prev_wire_rx_bytes,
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

                    if is_finished && saw_live_state {
                        finished_ok = true;
                        break;
                    }
                }
            }
        }

        let final_iface_stats: Vec<Value> = if let Some(ref p) = proxy_c {
            p.snapshot_stats(&mut prev_iface_bytes, 1.0, true)
        } else {
            Vec::new()
        };
        let final_wire_rx = if proxy_c.is_some() {
            sum_iface_downloaded_bytes(&final_iface_stats).max(prev_wire_rx_bytes)
        } else {
            prev_wire_rx_bytes
        };

        if let Some(ref p) = proxy_c {
            p.shutdown();
        }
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
                    "sessionDownloadedBytes": final_wire_rx,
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
