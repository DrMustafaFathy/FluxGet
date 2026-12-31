mod aria2_rpc;
mod blocklist;
mod bridge;
mod diagnostics;
mod downloader;
mod hls;
mod state;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{
    menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, Monitor, PhysicalPosition, PhysicalSize,
    State as TauriState, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_notification::NotificationExt;

use crate::bridge::{spawn_local_bridge, BRIDGE_PORT_START};
use crate::downloader::{
    cancel_native_download_cmd, pause_native_download_cmd, probe_url_internal,
    remove_dir_all_with_retry, run_ytdlp_extract, sanitize_task_id, start_native_download_cmd,
    start_torrent_download_cmd, stop_torrent_download_cmd, torrent_fetch_metadata_cmd,
    unique_non_colliding_path, update_download_params_cmd, StartNativeDownloadParams,
    StartTorrentParams, UpdateDownloadParams,
};
use crate::state::{
    dispatch_incoming_download, get_active_network_interfaces, kill_process_tree_async,
    present_main_window, resolve_extension_folder, resolve_fluxget_config_dir, AppState,
    ProxyConfig, ALL_SCHEMAS,
};


// ---------- Realm / Local JSON Store Commands ----------

const MAX_REALM_DOC_BYTES: usize = 256 * 1024;

fn validate_schema_name(schema_name: &str) -> Result<(), String> {
    if ALL_SCHEMAS.contains(&schema_name) {
        Ok(())
    } else {
        Err(format!("Invalid schema name: {}", schema_name))
    }
}

#[tauri::command]
fn realm_query_all(
    state: TauriState<'_, Arc<AppState>>,
    schema_name: String,
) -> Result<Vec<Value>, String> {
    validate_schema_name(&schema_name)?;
    Ok(state
        .store_data
        .lock()
        .ok()
        .and_then(|g| g.get(&schema_name).cloned())
        .unwrap_or_default())
}

#[tauri::command]
fn realm_upsert(
    state: TauriState<'_, Arc<AppState>>,
    schema_name: String,
    doc: Value,
) -> Result<Value, String> {
    validate_schema_name(&schema_name)?;
    let encoded_len = serde_json::to_vec(&doc)
        .map(|v| v.len())
        .map_err(|e| format!("Invalid document payload: {}", e))?;
    if encoded_len > MAX_REALM_DOC_BYTES {
        return Err(format!(
            "Document payload ({} bytes) exceeds 256KB limit",
            encoded_len
        ));
    }

    if let Ok(mut g) = state.store_data.lock() {
        let doc_id = doc.get("_id").and_then(|v| v.as_str()).map(|s| s.to_string());
        let list = g.entry(schema_name).or_insert_with(Vec::new);
        if let Some(id) = doc_id {
            if let Some(pos) = list
                .iter()
                .position(|x| x.get("_id").and_then(|v| v.as_str()) == Some(id.as_str()))
            {
                list[pos] = doc.clone();
            } else {
                list.push(doc.clone());
            }
        } else {
            list.push(doc.clone());
        }
    }
    state.inner().flush_store_async();
    Ok(doc)
}

#[tauri::command]
fn realm_remove(
    state: TauriState<'_, Arc<AppState>>,
    schema_name: String,
    id: String,
) -> Result<bool, String> {
    validate_schema_name(&schema_name)?;
    if let Ok(mut g) = state.store_data.lock() {
        if let Some(list) = g.get_mut(&schema_name) {
            list.retain(|x| x.get("_id").and_then(|v| v.as_str()) != Some(id.as_str()));
        }
    }
    state.inner().flush_store_async();
    Ok(true)
}

#[tauri::command]
fn realm_clear(
    state: TauriState<'_, Arc<AppState>>,
    schema_name: String,
) -> Result<bool, String> {
    validate_schema_name(&schema_name)?;
    if let Ok(mut g) = state.store_data.lock() {
        g.insert(schema_name, Vec::new());
    }
    state.inner().flush_store_async();
    Ok(true)
}

#[tauri::command]
fn realm_export(state: TauriState<'_, Arc<AppState>>) -> HashMap<String, Vec<Value>> {
    state
        .store_data
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| {
            ALL_SCHEMAS
                .iter()
                .map(|s| ((*s).to_string(), Vec::new()))
                .collect()
        })
}

// ---------- App, Bridge, Window & Tray Commands ----------

#[tauri::command]
fn bridge_get_status(state: TauriState<'_, Arc<AppState>>) -> Value {
    let active = state.local_port_10007_active.load(Ordering::Relaxed);
    let port = state.bridge_port.load(Ordering::Relaxed);
    json!({
        "localPort10007Active": active,
        "bridgePort": if port > 0 { port } else { BRIDGE_PORT_START },
        "extensionConnected": state.is_extension_connected(),
        "extensionEverConnected": state.extension_ever_connected.load(Ordering::Relaxed),
        "connectedBrowsers": state.get_connected_browsers(),
    })
}

#[tauri::command]
fn bridge_consume_pending(state: TauriState<'_, Arc<AppState>>) -> Vec<Value> {
    state
        .pending_incoming
        .lock()
        .map(|mut g| std::mem::take(&mut *g))
        .unwrap_or_default()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncBridgeStatePayload {
    interception_paused: Option<bool>,
    excluded_domains: Option<Vec<String>>,
    excluded_extensions: Option<Vec<String>>,
    auto_capture_torrent_links: Option<bool>,
    video_button_style: Option<String>,
    watermark_corner: Option<String>,
    video_tab_theme: Option<String>,
    video_overlay_shape: Option<String>,
    desktop_theme: Option<String>,
    download_path: Option<String>,
    organize_by_category: Option<bool>,
}

#[tauri::command]
fn bridge_sync_state(
    state: TauriState<'_, Arc<AppState>>,
    payload: SyncBridgeStatePayload,
) -> bool {
    if let Ok(mut g) = state.bridge_state.lock() {
        if let Some(v) = payload.interception_paused {
            g.interception_paused = v;
        }
        if let Some(v) = payload.excluded_domains {
            g.excluded_domains = v;
        }
        if let Some(v) = payload.excluded_extensions {
            g.excluded_extensions = v;
        }
        if let Some(v) = payload.auto_capture_torrent_links {
            g.auto_capture_torrent_links = v;
        }
        if let Some(v) = payload.video_button_style {
            g.video_button_style = if v == "watermark" {
                "watermark".to_string()
            } else {
                "tab".to_string()
            };
        }
        if let Some(v) = payload.watermark_corner {
            g.watermark_corner = if v == "right" {
                "right".to_string()
            } else {
                "left".to_string()
            };
        }
        if let Some(v) = payload.video_tab_theme {
            g.video_tab_theme = match v.as_str() {
                "light" => "light".to_string(),
                "dark" => "dark".to_string(),
                _ => "auto".to_string(),
            };
        }
        if let Some(v) = payload.video_overlay_shape {
            g.video_overlay_shape = if v == "rounded-square" {
                "rounded-square".to_string()
            } else {
                "circle".to_string()
            };
        }
        if let Some(v) = payload.desktop_theme {
            g.desktop_theme = if v == "light" {
                "light".to_string()
            } else {
                "dark".to_string()
            };
        }
        if let Some(v) = payload.download_path {
            let trimmed = v.trim().to_string();
            if !trimmed.is_empty() {
                g.download_path = trimmed;
            }
        }
        if let Some(v) = payload.organize_by_category {
            g.organize_by_category = v;
        }
    }
    true
}

#[tauri::command]
fn app_get_default_paths(app: AppHandle) -> Value {
    let dl = app
        .path()
        .download_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("FluxGet");
    let temp = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("temp");
    let ext = resolve_extension_folder(&app);

    let cfg_dir = app
        .path()
        .app_config_dir()
        .unwrap_or_else(|_| resolve_fluxget_config_dir());
    let pref_path = cfg_dir.join("installer_prefs.json");
    let preferred_language = std::fs::read_to_string(&pref_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| {
            v.get("language")
                .and_then(|l| l.as_str())
                .map(|s| s.trim().to_ascii_lowercase())
        })
        .filter(|l| l == "ar" || l == "en");

    json!({
        "downloadDir": dl.to_string_lossy(),
        "tempDir": temp.to_string_lossy(),
        "extensionDir": ext.to_string_lossy(),
        "preferredLanguage": preferred_language,
    })
}

#[tauri::command]
fn app_get_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

// ---------- Automatic Background Self-Updater ----------

static UPDATE_DOWNLOAD_ACTIVE: AtomicBool = AtomicBool::new(false);

const TRUSTED_GITHUB_UPDATE_HOSTS: &[&str] = &[
    "github.com",
    "objects.githubusercontent.com",
    "github-releases.githubusercontent.com",
    "release-assets.githubusercontent.com",
];

fn validate_trusted_github_update_url(raw_url: &str) -> Result<url::Url, String> {
    let parsed = url::Url::parse(raw_url.trim())
        .map_err(|e| format!("Invalid update URL: {}", e))?;
    if parsed.scheme() != "https" {
        return Err("Update URL must use HTTPS".to_string());
    }
    let host = parsed
        .host_str()
        .map(|h| h.to_ascii_lowercase())
        .unwrap_or_default();
    if !TRUSTED_GITHUB_UPDATE_HOSTS.iter().any(|allowed| *allowed == host) {
        return Err(format!("Untrusted update host: {}", host));
    }
    Ok(parsed)
}

fn sanitize_update_version(raw: &str) -> Result<String, String> {
    let cleaned = raw.trim().trim_start_matches(['v', 'V']);
    if cleaned.is_empty()
        || cleaned.len() > 48
        || !cleaned
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_')
    {
        return Err("Invalid update version string".to_string());
    }
    Ok(cleaned.to_string())
}

fn resolve_updates_root(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| resolve_fluxget_config_dir())
        .join("updates")
}

fn emit_app_update_progress(
    app: &AppHandle,
    stage: &str,
    version: &str,
    pct: u32,
    downloaded_bytes: Option<u64>,
    total_bytes: Option<u64>,
    speed_bps: Option<u64>,
    error: Option<String>,
) {
    let _ = app.emit(
        "app:update-progress",
        json!({
            "stage": stage,
            "version": version,
            "pct": pct.min(100),
            "downloadedBytes": downloaded_bytes,
            "totalBytes": total_bytes,
            "speedBps": speed_bps,
            "error": error,
        }),
    );
}

fn cleanup_stale_staged_update(app: &AppHandle) {
    let updates_dir = resolve_updates_root(app);
    let meta_path = updates_dir.join("staged_meta.json");
    if !meta_path.is_file() {
        return;
    }
    let current_ver = app.package_info().version.to_string();
    let should_clean = std::fs::read_to_string(&meta_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| {
            v.get("version")
                .and_then(|x| x.as_str())
                .map(|s| s.trim().trim_start_matches(['v', 'V']).to_string())
        })
        .map(|staged_ver| staged_ver == current_ver.trim_start_matches(['v', 'V']))
        .unwrap_or(false);
    if should_clean {
        let _ = std::fs::remove_dir_all(&updates_dir);
    }
}

#[cfg(target_os = "windows")]
fn encode_ps_base64_utf16(script: &str) -> String {
    const TBL: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let bytes: Vec<u8> = script.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    let mut out = String::with_capacity(((bytes.len() + 2) / 3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TBL[((n >> 18) & 0x3f) as usize] as char);
        out.push(TBL[((n >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            TBL[((n >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TBL[(n & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn build_update_http_client(proxy_cfg: &ProxyConfig) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(20))
        .user_agent("FluxGet-Updater/1.0");
    if proxy_cfg.enabled && !proxy_cfg.host.trim().is_empty() && proxy_cfg.port > 0 {
        let scheme = match proxy_cfg.proxy_type.to_ascii_uppercase().as_str() {
            "SOCKS5" => "socks5h",
            _ => "http",
        };
        let p_url = if proxy_cfg.auth_enabled && !proxy_cfg.username.is_empty() {
            format!(
                "{}://{}:{}@{}:{}",
                scheme,
                proxy_cfg.username,
                proxy_cfg.password,
                proxy_cfg.host.trim(),
                proxy_cfg.port
            )
        } else {
            format!("{}://{}:{}", scheme, proxy_cfg.host.trim(), proxy_cfg.port)
        };
        let proxy = reqwest::Proxy::all(&p_url).map_err(|e| format!("Invalid proxy: {}", e))?;
        builder = builder.proxy(proxy);
    }
    builder
        .build()
        .map_err(|e| format!("Failed to construct HTTP client: {}", e))
}

#[tauri::command]
async fn app_get_staged_update(app: AppHandle) -> Option<Value> {
    let updates_dir = resolve_updates_root(&app);
    let meta_path = updates_dir.join("staged_meta.json");
    let staged_exe = updates_dir.join("staged").join("FluxGet.exe");
    if !meta_path.is_file() {
        return None;
    }
    #[cfg(target_os = "windows")]
    if !staged_exe.is_file() {
        return None;
    }
    let raw = std::fs::read_to_string(&meta_path).ok()?;
    let parsed: Value = serde_json::from_str(&raw).ok()?;
    let ver = parsed.get("version")?.as_str()?.to_string();
    let current_ver = app.package_info().version.to_string();
    if ver == current_ver.trim_start_matches(['v', 'V']) {
        return None;
    }
    let _ = staged_exe;
    Some(json!({
        "version": ver,
        "ready": true,
    }))
}

#[tauri::command]
async fn app_download_and_stage_update(
    app: AppHandle,
    state: TauriState<'_, Arc<AppState>>,
    url: String,
    version: String,
    expected_sha256: Option<String>,
) -> Result<Value, String> {
    if UPDATE_DOWNLOAD_ACTIVE
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("An update download is already in progress".to_string());
    }

    struct ActiveGuard;
    impl Drop for ActiveGuard {
        fn drop(&mut self) {
            UPDATE_DOWNLOAD_ACTIVE.store(false, Ordering::SeqCst);
        }
    }
    let _guard = ActiveGuard;

    let clean_version = sanitize_update_version(&version)?;
    let initial_url = validate_trusted_github_update_url(&url)?;
    let proxy_cfg = state
        .proxy_config
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    let client = build_update_http_client(&proxy_cfg)?;

    let updates_dir = resolve_updates_root(&app);
    let staged_dir = updates_dir.join("staged");
    let part_zip = updates_dir.join("payload.zip.part");
    let final_zip = updates_dir.join("payload.zip");
    let meta_path = updates_dir.join("staged_meta.json");

    let run_res: Result<Value, String> = (async {
        std::fs::create_dir_all(&updates_dir)
            .map_err(|e| format!("Failed creating updates dir: {}", e))?;
        let _ = std::fs::remove_file(&part_zip);
        let _ = std::fs::remove_file(&final_zip);
        let _ = std::fs::remove_file(&meta_path);
        let _ = std::fs::remove_dir_all(&staged_dir);

        emit_app_update_progress(&app, "downloading", &clean_version, 0, Some(0), None, Some(0), None);

        // Follow redirects safely, verifying each hop host against trusted GitHub hosts
        let mut current_url = initial_url;
        let mut response_opt = None;
        for _ in 0..8 {
            let resp = client
                .get(current_url.clone())
                .timeout(Duration::from_secs(300))
                .send()
                .await
                .map_err(|e| format!("Update download request failed: {}", e))?;
            if matches!(resp.status().as_u16(), 301 | 302 | 303 | 307 | 308) {
                let loc = resp
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .ok_or_else(|| "Redirect missing Location header".to_string())?;
                let next_url = current_url
                    .join(loc)
                    .map_err(|e| format!("Invalid redirect URL: {}", e))?;
                current_url = validate_trusted_github_update_url(next_url.as_str())?;
                continue;
            }
            response_opt = Some(resp);
            break;
        }

        let resp = response_opt.ok_or_else(|| "Too many redirects downloading update".to_string())?;
        if !resp.status().is_success() {
            return Err(format!("Update server returned HTTP {}", resp.status()));
        }

        let total_bytes = resp.content_length();
        let mut out_file = tokio::fs::File::create(&part_zip)
            .await
            .map_err(|e| format!("Failed creating temp update file: {}", e))?;

        use futures_util::StreamExt;
        use tokio::io::AsyncWriteExt;

        let mut stream = resp.bytes_stream();
        let mut downloaded: u64 = 0;
        let started_at = std::time::Instant::now();
        let mut last_emit = std::time::Instant::now();

        while let Some(chunk_res) = stream.next().await {
            let chunk = chunk_res.map_err(|e| format!("Stream read error: {}", e))?;
            out_file
                .write_all(&chunk)
                .await
                .map_err(|e| format!("Disk write error: {}", e))?;
            downloaded += chunk.len() as u64;

            if last_emit.elapsed() >= Duration::from_millis(120) {
                let elapsed_secs = started_at.elapsed().as_secs_f64().max(0.1);
                let speed = (downloaded as f64 / elapsed_secs) as u64;
                let pct = match total_bytes {
                    Some(total) if total > 0 => ((downloaded * 85) / total).min(85) as u32,
                    _ => 0,
                };
                emit_app_update_progress(
                    &app,
                    "downloading",
                    &clean_version,
                    pct,
                    Some(downloaded),
                    total_bytes,
                    Some(speed),
                    None,
                );
                last_emit = std::time::Instant::now();
            }
        }
        out_file
            .flush()
            .await
            .map_err(|e| format!("Disk flush error: {}", e))?;
        drop(out_file);

        let elapsed_secs = started_at.elapsed().as_secs_f64().max(0.1);
        let final_speed = (downloaded as f64 / elapsed_secs) as u64;
        emit_app_update_progress(
            &app,
            "downloading",
            &clean_version,
            85,
            Some(downloaded),
            total_bytes.or(Some(downloaded)),
            Some(final_speed),
            None,
        );

        tokio::fs::rename(&part_zip, &final_zip)
            .await
            .map_err(|e| format!("Failed finalizing downloaded package: {}", e))?;

        emit_app_update_progress(
            &app,
            "verifying",
            &clean_version,
            87,
            Some(downloaded),
            total_bytes.or(Some(downloaded)),
            Some(0),
            None,
        );

        let app_for_extract = app.clone();
        let ver_for_extract = clean_version.clone();
        let zip_path_blocking = final_zip.clone();
        let staged_dir_blocking = staged_dir.clone();
        let meta_path_blocking = meta_path.clone();
        let expected_sha = expected_sha256
            .as_deref()
            .map(|s| s.trim().trim_start_matches("sha256:").to_ascii_lowercase())
            .filter(|s| !s.is_empty());

        tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
            use sha2::Digest;
            use std::io::Read;

            if let Some(expected_hex) = expected_sha {
                let mut f = std::fs::File::open(&zip_path_blocking)
                    .map_err(|e| format!("Failed opening update zip: {}", e))?;
                let mut hasher = sha2::Sha256::new();
                let mut buf = vec![0u8; 262_144];
                loop {
                    let n = f
                        .read(&mut buf)
                        .map_err(|e| format!("Failed reading update zip: {}", e))?;
                    if n == 0 {
                        break;
                    }
                    hasher.update(&buf[..n]);
                }
                let actual_hex = hex::encode(hasher.finalize());
                if !actual_hex.eq_ignore_ascii_case(&expected_hex) {
                    return Err(format!(
                        "SHA-256 verification failed (expected {}, got {})",
                        expected_hex, actual_hex
                    ));
                }
            }

            emit_app_update_progress(
                &app_for_extract,
                "extracting",
                &ver_for_extract,
                90,
                Some(downloaded),
                total_bytes.or(Some(downloaded)),
                Some(0),
                None,
            );

            std::fs::create_dir_all(&staged_dir_blocking)
                .map_err(|e| format!("Failed creating staging dir: {}", e))?;

            let zip_file = std::fs::File::open(&zip_path_blocking)
                .map_err(|e| format!("Failed opening update archive: {}", e))?;
            let mut archive = zip::ZipArchive::new(zip_file)
                .map_err(|e| format!("Invalid update ZIP archive: {}", e))?;
            let total_entries = archive.len().max(1);

            for i in 0..archive.len() {
                let mut entry = archive
                    .by_index(i)
                    .map_err(|e| format!("Failed reading ZIP entry: {}", e))?;
                let Some(rel_path) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
                    continue;
                };
                let dest_path = staged_dir_blocking.join(&rel_path);
                if entry.is_dir() {
                    std::fs::create_dir_all(&dest_path)
                        .map_err(|e| format!("Failed creating staged dir: {}", e))?;
                } else {
                    if let Some(parent) = dest_path.parent() {
                        std::fs::create_dir_all(parent)
                            .map_err(|e| format!("Failed creating staged parent dir: {}", e))?;
                    }
                    let mut out = std::fs::File::create(&dest_path)
                        .map_err(|e| format!("Failed extracting {}: {}", rel_path.display(), e))?;
                    std::io::copy(&mut entry, &mut out)
                        .map_err(|e| format!("Failed copying {}: {}", rel_path.display(), e))?;
                }
                if i % 4 == 0 || i + 1 == total_entries {
                    let pct = 90 + (((i + 1) * 9) / total_entries) as u32;
                    emit_app_update_progress(
                        &app_for_extract,
                        "extracting",
                        &ver_for_extract,
                        pct.min(99),
                        Some(downloaded),
                        total_bytes.or(Some(downloaded)),
                        Some(0),
                        None,
                    );
                }
            }

            #[cfg(target_os = "windows")]
            if !staged_dir_blocking.join("FluxGet.exe").is_file() {
                return Err("Update archive is missing FluxGet.exe".to_string());
            }

            let meta_json = json!({
                "version": ver_for_extract,
                "stagedAt": std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0),
            });
            std::fs::write(&meta_path_blocking, serde_json::to_string_pretty(&meta_json).unwrap_or_default())
                .map_err(|e| format!("Failed writing update metadata: {}", e))?;

            let _ = std::fs::remove_file(&zip_path_blocking);
            Ok(())
        })
        .await
        .map_err(|e| format!("Staging task panicked: {}", e))??;

        emit_app_update_progress(
            &app,
            "ready",
            &clean_version,
            100,
            Some(downloaded),
            total_bytes.or(Some(downloaded)),
            Some(0),
            None,
        );

        let _ = app
            .notification()
            .builder()
            .title("FluxGet Update Ready")
            .body(format!(
                "FluxGet v{} is ready. Click Restart in FluxGet to apply the update.",
                clean_version
            ))
            .show();

        Ok(json!({ "ok": true, "version": clean_version }))
    })
    .await;

    if let Err(ref err_msg) = run_res {
        let _ = std::fs::remove_file(&part_zip);
        let _ = std::fs::remove_file(&final_zip);
        emit_app_update_progress(
            &app,
            "error",
            &clean_version,
            0,
            None,
            None,
            None,
            Some(err_msg.clone()),
        );
    }

    run_res
}

#[tauri::command]
fn app_restart_and_apply_update(
    app: AppHandle,
    state: TauriState<'_, Arc<AppState>>,
    version: String,
) -> Result<Value, String> {
    let clean_version = sanitize_update_version(&version)?;
    let updates_dir = resolve_updates_root(&app);
    let staged_dir = updates_dir.join("staged");
    let meta_path = updates_dir.join("staged_meta.json");

    if !meta_path.is_file() {
        return Err("No staged update metadata found".to_string());
    }
    let meta_raw = std::fs::read_to_string(&meta_path)
        .map_err(|e| format!("Failed reading staged update metadata: {}", e))?;
    let meta_val: Value = serde_json::from_str(&meta_raw)
        .map_err(|e| format!("Invalid staged update metadata: {}", e))?;
    let staged_ver = meta_val
        .get("version")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if staged_ver != clean_version {
        return Err("Staged update version mismatch".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;

        let staged_exe = staged_dir.join("FluxGet.exe");
        if !staged_exe.is_file() {
            return Err("Staged FluxGet.exe not found".to_string());
        }

        let current_exe = std::env::current_exe()
            .map_err(|e| format!("Failed resolving current executable path: {}", e))?;
        let install_dir = current_exe
            .parent()
            .ok_or_else(|| "Invalid installation directory".to_string())?
            .to_path_buf();

        let needs_elevation = {
            let probe = install_dir.join(format!(".fluxget-upd-{}", std::process::id()));
            match std::fs::File::create(&probe) {
                Ok(_) => {
                    let _ = std::fs::remove_file(&probe);
                    false
                }
                Err(_) => true,
            }
        };

        let staged_ps = staged_dir
            .to_string_lossy()
            .strip_prefix(r"\\?\")
            .unwrap_or(&staged_dir.to_string_lossy())
            .replace('\'', "''");
        let install_ps = install_dir
            .to_string_lossy()
            .strip_prefix(r"\\?\")
            .unwrap_or(&install_dir.to_string_lossy())
            .replace('\'', "''");
        let updates_ps = updates_dir
            .to_string_lossy()
            .strip_prefix(r"\\?\")
            .unwrap_or(&updates_dir.to_string_lossy())
            .replace('\'', "''");
        let ver_ps = clean_version.replace('\'', "''");
        let current_pid = std::process::id();

        let ps_script = format!(
            r#"
$ErrorActionPreference = 'Stop'
try {{ Wait-Process -Id {pid} -Timeout 20 -ErrorAction SilentlyContinue }} catch {{}}
Start-Sleep -Milliseconds 400
$staged = '{staged}'
$dest = '{dest}'
$updates = '{updates}'
$ver = '{ver}'
$copied = $false
for ($i = 0; $i -lt 15; $i++) {{
  try {{
    Copy-Item -Path (Join-Path $staged '*') -Destination $dest -Recurse -Force -ErrorAction Stop
    $copied = $true
    break
  }} catch {{
    Start-Sleep -Milliseconds 350
  }}
}}
if ($copied) {{
  foreach ($rk in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\FluxGet', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\FluxGet')) {{
    if (Test-Path $rk) {{
      try {{ Set-ItemProperty -Path $rk -Name 'DisplayVersion' -Value $ver -ErrorAction SilentlyContinue }} catch {{}}
    }}
  }}
  try {{ Remove-Item -LiteralPath $updates -Recurse -Force -ErrorAction SilentlyContinue }} catch {{}}
}}
$exe = Join-Path $dest 'FluxGet.exe'
if (Test-Path $exe) {{
  Start-Process -FilePath $exe -WorkingDirectory $dest
}}
"#,
            pid = current_pid,
            staged = staged_ps,
            dest = install_ps,
            updates = updates_ps,
            ver = ver_ps,
        );

        let encoded = encode_ps_base64_utf16(&ps_script);
        if needs_elevation {
            let launcher = format!(
                "Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -ArgumentList @('-NoProfile','-WindowStyle','Hidden','-EncodedCommand','{}')",
                encoded
            );
            let launcher_enc = encode_ps_base64_utf16(&launcher);
            std::process::Command::new("powershell.exe")
                .creation_flags(0x0800_0000)
                .args(["-NoProfile", "-WindowStyle", "Hidden", "-EncodedCommand", &launcher_enc])
                .spawn()
                .map_err(|e| format!("Failed starting elevated updater: {}", e))?;
        } else {
            std::process::Command::new("powershell.exe")
                .creation_flags(0x0800_0000)
                .args(["-NoProfile", "-WindowStyle", "Hidden", "-EncodedCommand", &encoded])
                .spawn()
                .map_err(|e| format!("Failed starting update swapper: {}", e))?;
        }

        state.is_quitting.store(true, Ordering::Relaxed);
        state.shutdown_all_processes();
        state.flush_store_sync();
        app.exit(0);
        Ok(json!({ "ok": true }))
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (staged_dir, state);
        app.restart();
    }
}

#[tauri::command]
async fn app_present_window(app: AppHandle) -> bool {
    let app_m = app.clone();
    let _ = app.run_on_main_thread(move || {
        present_main_window(&app_m);
    });
    true
}

#[tauri::command]
async fn app_quit(app: AppHandle) -> bool {
    let state = app.state::<Arc<AppState>>().inner().clone();
    state.is_quitting.store(true, Ordering::Relaxed);
    diagnostics::log_event("INFO", "app", "Quit requested via UI");
    let app_c = app.clone();
    std::thread::spawn(move || {
        state.shutdown_all_processes();
        state.flush_store_sync();
        app_c.exit(0);
    });
    true
}

#[tauri::command]
async fn app_open_extension_folder(app: AppHandle) -> bool {
    let dir = resolve_extension_folder(&app);
    tokio::task::spawn_blocking(move || {
        if dir.exists() {
            open_path_os(&dir.to_string_lossy())
        } else {
            false
        }
    })
    .await
    .unwrap_or(false)
}

#[tauri::command]
async fn diagnostics_get_logs(max_bytes: Option<usize>) -> String {
    let limit = max_bytes.unwrap_or(64 * 1024);
    tokio::task::spawn_blocking(move || diagnostics::read_recent_logs(limit))
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn diagnostics_get_log_path() -> String {
    tokio::task::spawn_blocking(|| diagnostics::log_file_path().to_string_lossy().to_string())
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn diagnostics_clear_logs() -> bool {
    tokio::task::spawn_blocking(diagnostics::clear_logs)
        .await
        .unwrap_or(false)
}

#[tauri::command]
async fn disk_check_free_space(path: String, required_bytes: u64) -> Value {
    tokio::task::spawn_blocking(move || {
        let p = PathBuf::from(&path);
        match diagnostics::check_free_disk_space(&p, required_bytes) {
            Ok(avail) => json!({ "ok": true, "availableBytes": avail }),
            Err(err) => json!({ "ok": false, "error": err }),
        }
    })
    .await
    .unwrap_or_else(|e| json!({ "ok": false, "error": e.to_string() }))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DetectedBrowserInfo {
    id: String,
    name: String,
    executable_path: String,
    extensions_url: String,
    supports_unpacked: bool,
    extension_installed: bool,
}

fn clean_extension_dir_string(app: &AppHandle) -> String {
    let dir = resolve_extension_folder(app);
    let raw = std::fs::canonicalize(&dir)
        .unwrap_or(dir)
        .to_string_lossy()
        .to_string();
    #[cfg(target_os = "windows")]
    {
        raw.strip_prefix(r"\\?\").unwrap_or(&raw).to_string()
    }
    #[cfg(not(target_os = "windows"))]
    {
        raw
    }
}

#[cfg(target_os = "windows")]
fn find_windows_browser_exe(exe_name: &str, candidate_paths: &[PathBuf]) -> Option<String> {
    for p in candidate_paths {
        if p.is_file() {
            return Some(p.to_string_lossy().to_string());
        }
    }
    let subkeys = [
        format!(r"HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{}", exe_name),
        format!(r"HKCU\Software\Microsoft\Windows\CurrentVersion\App Paths\{}", exe_name),
        format!(r"HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths\{}", exe_name),
    ];
    for key in &subkeys {
        if let Some(raw) = query_reg_value(key, None) {
            let trimmed = raw.trim().trim_matches('"').to_string();
            if !trimmed.is_empty() && Path::new(&trimmed).is_file() {
                return Some(trimmed);
            }
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn chromium_extract_fluxget_settings(pref_path: &Path) -> Option<serde_json::Map<String, Value>> {
    let raw = std::fs::read_to_string(pref_path).ok()?;
    if !raw.contains("fnjdkdlomcibgjgomifipnhghfeohblf") {
        return None;
    }
    let val = serde_json::from_str::<Value>(&raw).ok()?;
    val.get("extensions")
        .and_then(|e| e.get("settings"))
        .and_then(|s| s.get("fnjdkdlomcibgjgomifipnhghfeohblf"))
        .and_then(|v| v.as_object())
        .cloned()
}

#[cfg(target_os = "windows")]
fn chromium_profile_has_fluxget(profile_dir: &Path) -> bool {
    let prefs = chromium_extract_fluxget_settings(&profile_dir.join("Preferences"));
    let secure_prefs = chromium_extract_fluxget_settings(&profile_dir.join("Secure Preferences"));

    if prefs.is_none() && secure_prefs.is_none() {
        return false;
    }

    let entries: Vec<&serde_json::Map<String, Value>> =
        [prefs.as_ref(), secure_prefs.as_ref()]
            .into_iter()
            .flatten()
            .collect();

    let mut saw_enabled_state = false;
    let mut saw_active_metadata = false;

    for ext in &entries {
        // Chromium/Edge may keep `manifest`/`path` in Preferences without `state`
        // while keeping `state: 1` in Secure Preferences, or omit `state` when active.
        if let Some(state_val) = ext.get("state").and_then(|v| v.as_i64()) {
            if state_val == 1 {
                saw_enabled_state = true;
            } else {
                // 0 = disabled, 2 = external/blacklisted/removed
                return false;
            }
        }

        let has_disable_reasons = match ext.get("disable_reasons") {
            Some(Value::Number(n)) => n.as_i64().unwrap_or(0) > 0,
            Some(Value::Array(arr)) => arr.iter().any(|item| item.as_i64().unwrap_or(1) != 0),
            _ => false,
        };
        if has_disable_reasons {
            return false;
        }

        let has_manifest = ext.get("manifest").and_then(|v| v.as_object()).is_some();
        let has_location = ext.get("location").and_then(|v| v.as_i64()).is_some();
        let has_active_perms = ext
            .get("active_permissions")
            .and_then(|v| v.as_object())
            .is_some();

        if let Some(p) = ext
            .get("path")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let p_clean = p.strip_prefix(r"\\?\").unwrap_or(p);
            if Path::new(p_clean).is_dir() {
                saw_active_metadata = true;
            } else {
                return false;
            }
        }

        if has_manifest || has_location || has_active_perms {
            saw_active_metadata = true;
        }
    }

    saw_enabled_state || saw_active_metadata
}

#[cfg(target_os = "windows")]
fn chromium_user_data_has_fluxget(user_data_root: &Path) -> bool {
    if !user_data_root.is_dir() {
        return false;
    }
    if chromium_profile_has_fluxget(user_data_root) {
        return true;
    }
    let Ok(entries) = std::fs::read_dir(user_data_root) else {
        return false;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if !p.is_dir() {
            continue;
        }
        let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if name == "Default"
            || name.starts_with("Profile ")
            || name == "Opera Stable"
            || name == "Opera GX Stable"
        {
            if chromium_profile_has_fluxget(&p) {
                return true;
            }
        }
    }
    false
}

#[cfg(target_os = "windows")]
fn firefox_profiles_have_fluxget(profiles_root: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(profiles_root) else {
        return false;
    };
    for entry in entries.flatten() {
        let ext_json = entry.path().join("extensions.json");
        if ext_json.is_file() {
            if let Ok(raw) = std::fs::read_to_string(&ext_json) {
                if !raw.contains("fluxget@fluxget.app") {
                    continue;
                }
                if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                    if let Some(addons) = val.get("addons").and_then(|v| v.as_array()) {
                        let active = addons.iter().any(|addon| {
                            let id_ok = addon.get("id").and_then(|v| v.as_str())
                                == Some("fluxget@fluxget.app");
                            let is_active = addon
                                .get("active")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(true);
                            let user_disabled = addon
                                .get("userDisabled")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false);
                            id_ok && is_active && !user_disabled
                        });
                        if active {
                            return true;
                        }
                    }
                }
            }
        }
    }
    false
}

fn detect_installed_browsers_internal() -> Vec<DetectedBrowserInfo> {
    #[cfg(target_os = "windows")]
    {
        let pf = std::env::var("ProgramFiles").unwrap_or_else(|_| r"C:\Program Files".to_string());
        let pf86 = std::env::var("ProgramFiles(x86)")
            .unwrap_or_else(|_| r"C:\Program Files (x86)".to_string());
        let local_app = std::env::var("LOCALAPPDATA").unwrap_or_default();
        let roaming_app = std::env::var("APPDATA").unwrap_or_default();

        let specs: Vec<(&str, &str, &str, &str, Vec<PathBuf>, PathBuf, bool)> = vec![
            (
                "chrome",
                "Google Chrome",
                "chrome.exe",
                "chrome://extensions",
                vec![
                    PathBuf::from(&pf).join("Google\\Chrome\\Application\\chrome.exe"),
                    PathBuf::from(&pf86).join("Google\\Chrome\\Application\\chrome.exe"),
                    PathBuf::from(&local_app).join("Google\\Chrome\\Application\\chrome.exe"),
                ],
                PathBuf::from(&local_app).join("Google\\Chrome\\User Data"),
                false,
            ),
            (
                "edge",
                "Microsoft Edge",
                "msedge.exe",
                "edge://extensions",
                vec![
                    PathBuf::from(&pf86).join("Microsoft\\Edge\\Application\\msedge.exe"),
                    PathBuf::from(&pf).join("Microsoft\\Edge\\Application\\msedge.exe"),
                    PathBuf::from(&local_app).join("Microsoft\\Edge\\Application\\msedge.exe"),
                ],
                PathBuf::from(&local_app).join("Microsoft\\Edge\\User Data"),
                false,
            ),
            (
                "brave",
                "Brave",
                "brave.exe",
                "brave://extensions",
                vec![
                    PathBuf::from(&pf).join("BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
                    PathBuf::from(&pf86).join("BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
                    PathBuf::from(&local_app).join("BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
                ],
                PathBuf::from(&local_app).join("BraveSoftware\\Brave-Browser\\User Data"),
                false,
            ),
            (
                "opera",
                "Opera",
                "opera.exe",
                "opera://extensions",
                vec![
                    PathBuf::from(&local_app).join("Programs\\Opera\\opera.exe"),
                    PathBuf::from(&local_app).join("Programs\\Opera GX\\opera.exe"),
                    PathBuf::from(&pf).join("Opera\\opera.exe"),
                ],
                PathBuf::from(&roaming_app).join("Opera Software"),
                false,
            ),
            (
                "vivaldi",
                "Vivaldi",
                "vivaldi.exe",
                "vivaldi://extensions",
                vec![
                    PathBuf::from(&local_app).join("Vivaldi\\Application\\vivaldi.exe"),
                    PathBuf::from(&pf).join("Vivaldi\\Application\\vivaldi.exe"),
                ],
                PathBuf::from(&local_app).join("Vivaldi\\User Data"),
                false,
            ),
            (
                "firefox",
                "Mozilla Firefox",
                "firefox.exe",
                "about:debugging#/runtime/this-firefox",
                vec![
                    PathBuf::from(&pf).join("Mozilla Firefox\\firefox.exe"),
                    PathBuf::from(&pf86).join("Mozilla Firefox\\firefox.exe"),
                ],
                PathBuf::from(&roaming_app).join("Mozilla\\Firefox\\Profiles"),
                true,
            ),
        ];

        let mut list = Vec::new();
        for (id, name, exe_name, ext_url, paths, profile_root, is_ff) in specs {
            if let Some(exe_path) = find_windows_browser_exe(exe_name, &paths) {
                let installed = if is_ff {
                    firefox_profiles_have_fluxget(&profile_root)
                } else {
                    chromium_user_data_has_fluxget(&profile_root)
                };
                list.push(DetectedBrowserInfo {
                    id: id.to_string(),
                    name: name.to_string(),
                    executable_path: exe_path,
                    extensions_url: ext_url.to_string(),
                    supports_unpacked: true,
                    extension_installed: installed,
                });
            }
        }
        list
    }
    #[cfg(not(target_os = "windows"))]
    {
        Vec::new()
    }
}

#[tauri::command]
async fn app_detect_browsers(app: AppHandle) -> Value {
    let state = app.state::<Arc<AppState>>().inner().clone();
    let app_c = app.clone();
    tokio::task::spawn_blocking(move || {
        let ext_dir = clean_extension_dir_string(&app_c);
        let connected = state.get_connected_browsers();
        let mut browsers = detect_installed_browsers_internal();
        for b in &mut browsers {
            if connected.iter().any(|c| c.eq_ignore_ascii_case(&b.id)) {
                b.extension_installed = true;
            }
        }
        json!({
            "extensionDir": ext_dir,
            "browsers": browsers,
        })
    })
    .await
    .unwrap_or_else(|_| json!({ "extensionDir": "", "browsers": [] }))
}

fn open_or_update_ext_helper_window(app: &AppHandle, browser_id: &str) -> Result<(), String> {
    let url_str = format!("index.html?popup=ext-helper&browser={}", browser_id);
    let win_w_dp = 468.0_f64;
    let win_h_dp = 416.0_f64;

    let mon_opt = resolve_default_popup_monitor(app, None);
    let coords_opt = monitor_work_area_rect(mon_opt.as_ref()).map(|(wa_x, wa_y, wa_w, wa_h, sf)| {
        let margin_px = (18.0 * sf).round() as i32;
        let w_px = (win_w_dp * sf).round() as i32;
        let h_px = (win_h_dp * sf).round() as i32;
        let x_px = (wa_x + wa_w - w_px - margin_px).max(wa_x + 8);
        let y_px = (wa_y + wa_h - h_px - margin_px).max(wa_y + 8);
        (x_px, y_px, w_px, h_px, sf)
    });

    if let Some(existing) = app.get_webview_window("popup-ext-helper") {
        if let Some((x_px, y_px, w_px, h_px, _)) = coords_opt {
            let _ = existing.set_size(PhysicalSize::new(w_px.max(1) as u32, h_px.max(1) as u32));
            let _ = existing.set_position(PhysicalPosition::new(x_px, y_px));
        }
        let _ = existing.emit("ext-helper:browser", json!({ "browser": browser_id }));
        let _ = existing.unminimize();
        let _ = existing.show();
        #[cfg(target_os = "windows")]
        win32::place_above_noactivate(&existing);
        return Ok(());
    }

    let mut builder = WebviewWindowBuilder::new(
        app,
        "popup-ext-helper",
        WebviewUrl::App(url_str.into()),
    )
    .title("FluxGet Extension Setup")
    .inner_size(win_w_dp, win_h_dp)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .resizable(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .focused(false)
    .visible(false);

    if let Some((x_px, y_px, _, _, sf)) = coords_opt {
        builder = builder.position((x_px as f64) / sf, (y_px as f64) / sf);
    }

    let win = builder.build().map_err(|e| e.to_string())?;
    let _ = win.show();
    #[cfg(target_os = "windows")]
    win32::place_above_noactivate(&win);
    Ok(())
}

#[cfg(target_os = "windows")]
fn window_title_looks_like_extensions_page(title_lower: &str) -> bool {
    title_lower.contains("extensions")
        || title_lower.contains("الإضافات")
        || title_lower.contains("ملحقات")
        || title_lower.contains("add-ons")
        || title_lower.contains("debugging")
}

#[tauri::command]
async fn app_launch_extension_setup(
    app: AppHandle,
    browser_id: String,
    open_folder: Option<bool>,
    show_helper: Option<bool>,
) -> Result<Value, String> {
    let want_helper = show_helper.unwrap_or(true);
    let ext_dir = clean_extension_dir_string(&app);
    if want_helper && (ext_dir.is_empty() || !Path::new(&ext_dir).exists()) {
        return Err("Extension folder not found".to_string());
    }

    if want_helper {
        let _ = arboard::Clipboard::new().and_then(|mut cb| cb.set_text(ext_dir.clone()));
    }

    let browsers = detect_installed_browsers_internal();
    let target_opt = browsers
        .iter()
        .find(|b| b.id.eq_ignore_ascii_case(&browser_id))
        .cloned()
        .or_else(|| browsers.first().cloned());

    let (resolved_id, browser_name, extensions_url, exe_path_opt) = if let Some(b) = target_opt {
        let _ = std::process::Command::new(&b.executable_path)
            .arg(&b.extensions_url)
            .spawn();
        (b.id, b.name, b.extensions_url, Some(b.executable_path))
    } else {
        if want_helper && !ext_dir.is_empty() {
            let _ = open_path_os(&ext_dir);
        }
        (
            "manual".to_string(),
            "Browser".to_string(),
            "chrome://extensions".to_string(),
            None,
        )
    };

    if open_folder.unwrap_or(false) && !ext_dir.is_empty() {
        let _ = open_path_os(&ext_dir);
    }

    let app_clone = app.clone();
    let helper_browser = resolved_id.clone();
    let nav_url = extensions_url.clone();
    let nav_ext_dir = ext_dir.clone();
    let nav_exe_basename = exe_path_opt
        .as_deref()
        .and_then(|p| Path::new(p).file_name())
        .map(|n| n.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();

    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(260)).await;
        if want_helper {
            let _ = open_or_update_ext_helper_window(&app_clone, &helper_browser);
        }

        // Chromium browsers strip chrome:// / edge:// / brave:// URLs passed via external CLI
        // and open a New Tab instead. If the target browser became active on a non-extensions tab,
        // focus the address bar (Ctrl+L) and type the internal extensions URL via Unicode SendInput
        // without disturbing the extension folder path already saved on the clipboard.
        #[cfg(target_os = "windows")]
        if !nav_exe_basename.is_empty() && helper_browser != "firefox" && helper_browser != "manual" {
            let mut matched = false;
            for _ in 0..38 {
                if let Some((fg_exe, _)) = win32::foreground_exe_and_title() {
                    if fg_exe == nav_exe_basename {
                        matched = true;
                        break;
                    }
                }
                tokio::time::sleep(Duration::from_millis(120)).await;
            }
            if matched {
                tokio::time::sleep(Duration::from_millis(380)).await;
                if let Some((fg_exe, fg_title)) = win32::foreground_exe_and_title() {
                    if fg_exe == nav_exe_basename && !window_title_looks_like_extensions_page(&fg_title) {
                        win32::send_ctrl_l();
                        tokio::time::sleep(Duration::from_millis(110)).await;
                        if let Some((fg_exe2, _)) = win32::foreground_exe_and_title() {
                            if fg_exe2 == nav_exe_basename {
                                win32::send_unicode_text(&nav_url);
                                tokio::time::sleep(Duration::from_millis(70)).await;
                                win32::send_enter();
                            }
                        }
                        if want_helper {
                            let _ = arboard::Clipboard::new()
                                .and_then(|mut cb| cb.set_text(nav_ext_dir.clone()));
                        }
                    }
                }
            }
        }
    });

    Ok(json!({
        "ok": true,
        "copiedPath": ext_dir,
        "browserId": resolved_id,
        "browserName": browser_name,
        "extensionsUrl": extensions_url,
    }))
}

#[tauri::command]
async fn ext_helper_close(app: AppHandle) -> bool {
    if let Some(win) = app.get_webview_window("popup-ext-helper") {
        // Delay close off the synchronous WebView2 IPC stack to avoid re-entrancy freezes.
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(16)).await;
            let _ = win.close();
        });
        return true;
    }
    false
}

#[cfg(target_os = "windows")]
fn hidden_reg_output(args: &[&str]) -> Option<std::process::Output> {
    use std::os::windows::process::CommandExt;
    std::process::Command::new("reg.exe")
        .args(args)
        .creation_flags(0x0800_0000)
        .output()
        .ok()
}

#[cfg(target_os = "windows")]
fn query_reg_value(key: &str, value_name: Option<&str>) -> Option<String> {
    let out = match value_name {
        Some(v) => hidden_reg_output(&["query", key, "/v", v])?,
        None => hidden_reg_output(&["query", key, "/ve"])?,
    };
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(pos) = trimmed.find("REG_SZ") {
            let val = trimmed[pos + "REG_SZ".len()..].trim();
            if !val.is_empty() {
                return Some(val.to_string());
            }
        }
    }
    None
}

fn check_magnet_handler_internal() -> Value {
    #[cfg(target_os = "windows")]
    {
        if let Some(prog_id) = query_reg_value(
            r"HKCU\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\magnet\UserChoice",
            Some("ProgId"),
        ) {
            let is_flux = prog_id.to_ascii_lowercase().contains("fluxget");
            return json!({
                "isDefault": is_flux,
                "currentHandler": if is_flux { "FluxGet".to_string() } else { prog_id },
                "hasUserChoiceLock": !is_flux,
            });
        }

        if let Some(cmd) = query_reg_value(r"HKCU\Software\Classes\magnet\shell\open\command", None) {
            let is_flux = cmd.to_ascii_lowercase().contains("fluxget");
            return json!({
                "isDefault": is_flux,
                "currentHandler": if is_flux { "FluxGet".to_string() } else { cmd },
                "hasUserChoiceLock": false,
            });
        }

        if let Some(cmd) = query_reg_value(r"HKCR\magnet\shell\open\command", None) {
            let is_flux = cmd.to_ascii_lowercase().contains("fluxget");
            return json!({
                "isDefault": is_flux,
                "currentHandler": if is_flux { "FluxGet".to_string() } else { cmd },
                "hasUserChoiceLock": false,
            });
        }

        return json!({
            "isDefault": false,
            "currentHandler": "",
            "hasUserChoiceLock": false,
        });
    }
    #[cfg(not(target_os = "windows"))]
    {
        json!({
            "isDefault": false,
            "currentHandler": "",
            "hasUserChoiceLock": false,
        })
    }
}

fn register_fluxget_protocol_keys(set_direct_classes: bool, clear_user_choice: bool) {
    #[cfg(target_os = "windows")]
    {
        let Ok(exe_path) = std::env::current_exe() else {
            return;
        };
        let exe_str = exe_path.to_string_lossy().to_string();
        let icon_val = format!("\"{}\",0", exe_str);
        let cmd_val = format!("\"{}\" \"%1\"", exe_str);

        let entries: Vec<(&str, Option<&str>, &str)> = vec![
            (r"HKCU\Software\Classes\FluxGet.Magnet", None, "URL:Magnet Protocol"),
            (r"HKCU\Software\Classes\FluxGet.Magnet", Some("URL Protocol"), ""),
            (r"HKCU\Software\Classes\FluxGet.Magnet\DefaultIcon", None, &icon_val),
            (r"HKCU\Software\Classes\FluxGet.Magnet\shell\open\command", None, &cmd_val),
            (r"HKCU\Software\Classes\FluxGet.Torrent", None, "BitTorrent Metadata File"),
            (r"HKCU\Software\Classes\FluxGet.Torrent\DefaultIcon", None, &icon_val),
            (r"HKCU\Software\Classes\FluxGet.Torrent\shell\open\command", None, &cmd_val),
            (r"HKCU\Software\FluxGet\Capabilities", Some("ApplicationName"), "FluxGet"),
            (
                r"HKCU\Software\FluxGet\Capabilities",
                Some("ApplicationDescription"),
                "FluxGet Smart Download Manager",
            ),
            (
                r"HKCU\Software\FluxGet\Capabilities\URLAssociations",
                Some("magnet"),
                "FluxGet.Magnet",
            ),
            (
                r"HKCU\Software\FluxGet\Capabilities\FileAssociations",
                Some(".torrent"),
                "FluxGet.Torrent",
            ),
            (
                r"HKCU\Software\RegisteredApplications",
                Some("FluxGet"),
                r"Software\FluxGet\Capabilities",
            ),
        ];

        for (key, val_name, data) in entries {
            match val_name {
                Some(vn) => {
                    let _ = hidden_reg_output(&["add", key, "/v", vn, "/t", "REG_SZ", "/d", data, "/f"]);
                }
                None => {
                    let _ = hidden_reg_output(&["add", key, "/ve", "/t", "REG_SZ", "/d", data, "/f"]);
                }
            }
        }

        if set_direct_classes {
            let direct_entries: Vec<(&str, Option<&str>, &str)> = vec![
                (r"HKCU\Software\Classes\magnet", None, "URL:Magnet Protocol"),
                (r"HKCU\Software\Classes\magnet", Some("URL Protocol"), ""),
                (r"HKCU\Software\Classes\magnet\DefaultIcon", None, &icon_val),
                (r"HKCU\Software\Classes\magnet\shell\open\command", None, &cmd_val),
                (r"HKCU\Software\Classes\.torrent", None, "FluxGet.Torrent"),
            ];
            for (key, val_name, data) in direct_entries {
                match val_name {
                    Some(vn) => {
                        let _ = hidden_reg_output(&["add", key, "/v", vn, "/t", "REG_SZ", "/d", data, "/f"]);
                    }
                    None => {
                        let _ = hidden_reg_output(&["add", key, "/ve", "/t", "REG_SZ", "/d", data, "/f"]);
                    }
                }
            }
        }

        if clear_user_choice {
            if let Some(prog_id) = query_reg_value(
                r"HKCU\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\magnet\UserChoice",
                Some("ProgId"),
            ) {
                if !prog_id.to_ascii_lowercase().contains("fluxget") {
                    let _ = hidden_reg_output(&[
                        "delete",
                        r"HKCU\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\magnet\UserChoice",
                        "/f",
                    ]);
                }
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (set_direct_classes, clear_user_choice);
    }
}

#[tauri::command]
async fn app_check_magnet_handler() -> Value {
    tokio::task::spawn_blocking(check_magnet_handler_internal)
        .await
        .unwrap_or_else(|_| json!({ "isDefault": false, "currentHandler": "", "hasUserChoiceLock": false }))
}

#[tauri::command]
async fn app_register_magnet_handler() -> Value {
    tokio::task::spawn_blocking(|| {
        register_fluxget_protocol_keys(true, true);
        let status = check_magnet_handler_internal();
        let is_def = status.get("isDefault").and_then(|v| v.as_bool()).unwrap_or(false);
        let current = status
            .get("currentHandler")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let locked = status
            .get("hasUserChoiceLock")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        json!({
            "ok": true,
            "isDefault": is_def,
            "currentHandler": current,
            "hasUserChoiceLock": locked,
            "needsWindowsDefaultPick": locked && !is_def,
        })
    })
    .await
    .unwrap_or_else(|_| json!({ "ok": false }))
}

#[tauri::command]
async fn app_unregister_magnet_handler() -> Value {
    tokio::task::spawn_blocking(|| {
        #[cfg(target_os = "windows")]
        {
            let _ = hidden_reg_output(&["delete", r"HKCU\Software\Classes\magnet", "/f"]);
            if let Some(torrent_prog) = query_reg_value(r"HKCU\Software\Classes\.torrent", None) {
                if torrent_prog.to_ascii_lowercase().contains("fluxget") {
                    let _ = hidden_reg_output(&["delete", r"HKCU\Software\Classes\.torrent", "/f"]);
                }
            }
            if let Some(prog_id) = query_reg_value(
                r"HKCU\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\magnet\UserChoice",
                Some("ProgId"),
            ) {
                if prog_id.to_ascii_lowercase().contains("fluxget") {
                    let _ = hidden_reg_output(&[
                        "delete",
                        r"HKCU\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\magnet\UserChoice",
                        "/f",
                    ]);
                }
            }
        }
        let status = check_magnet_handler_internal();
        let is_def = status.get("isDefault").and_then(|v| v.as_bool()).unwrap_or(false);
        let current = status
            .get("currentHandler")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let locked = status
            .get("hasUserChoiceLock")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        json!({
            "ok": true,
            "isDefault": is_def,
            "currentHandler": current,
            "hasUserChoiceLock": locked,
            "needsWindowsDefaultPick": is_def,
        })
    })
    .await
    .unwrap_or_else(|_| json!({ "ok": false }))
}

#[tauri::command]
fn app_open_default_apps() -> bool {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        return std::process::Command::new("cmd.exe")
            .args(["/C", "start", "", "ms-settings:defaultapps"])
            .creation_flags(0x0800_0000)
            .spawn()
            .is_ok();
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

#[tauri::command]
async fn app_get_autostart() -> bool {
    tokio::task::spawn_blocking(|| {
        #[cfg(target_os = "windows")]
        {
            return query_reg_value(
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                Some("FluxGet"),
            )
            .is_some();
        }
        #[cfg(not(target_os = "windows"))]
        {
            false
        }
    })
    .await
    .unwrap_or(false)
}

#[tauri::command]
async fn app_set_autostart(enabled: bool) -> bool {
    tokio::task::spawn_blocking(move || {
        #[cfg(target_os = "windows")]
        {
            const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
            if enabled {
                let Ok(exe_path) = std::env::current_exe() else {
                    return false;
                };
                let cmd_val = format!("\"{}\" --startup", exe_path.to_string_lossy());
                return hidden_reg_output(&[
                    "add",
                    RUN_KEY,
                    "/v",
                    "FluxGet",
                    "/t",
                    "REG_SZ",
                    "/d",
                    &cmd_val,
                    "/f",
                ])
                .map(|o| o.status.success())
                .unwrap_or(false);
            } else {
                let _ = hidden_reg_output(&["delete", RUN_KEY, "/v", "FluxGet", "/f"]);
                return query_reg_value(RUN_KEY, Some("FluxGet")).is_none();
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = enabled;
            false
        }
    })
    .await
    .unwrap_or(false)
}

fn ensure_autostart_startup_arg() {
    #[cfg(target_os = "windows")]
    {
        if let Some(val) = query_reg_value(
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
            Some("FluxGet"),
        ) {
            let lower = val.to_ascii_lowercase();
            if !lower.contains("--startup") && !lower.contains("--minimized") {
                let _ = app_set_autostart(true);
            }
        }
    }
}

#[tauri::command]
fn app_was_started_in_background() -> bool {
    std::env::args()
        .skip(1)
        .any(|a| a.eq_ignore_ascii_case("--startup") || a.eq_ignore_ascii_case("--minimized"))
}

fn handle_cli_launch_args(
    app: &AppHandle,
    state: &Arc<AppState>,
    args: &[String],
    queue_only: bool,
) -> bool {
    use base64::Engine;
    let mut handled = false;
    for raw in args {
        let trimmed = raw.trim().trim_matches('"');
        if trimmed.is_empty() || trimmed.starts_with('-') {
            continue;
        }
        if crate::blocklist::is_blocked_adult_url(trimmed, None) {
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        let payload_opt = if lower.starts_with("magnet:") {
            Some(json!({
                "url": trimmed,
                "isTorrent": true,
                "source": "magnet-protocol",
            }))
        } else if lower.ends_with(".torrent") {
            let p = std::path::Path::new(trimmed);
            if p.is_file() && std::fs::metadata(p).map(|m| m.len() <= 16 * 1024 * 1024).unwrap_or(false) {
                if let Ok(bytes) = std::fs::read(p) {
                    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
                    let fname = p
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("torrent_file.torrent")
                        .to_string();
                    Some(json!({
                        "url": trimmed,
                        "filename": fname,
                        "torrentBase64": b64,
                        "isTorrent": true,
                        "source": "torrent-file",
                    }))
                } else {
                    None
                }
            } else {
                None
            }
        } else {
            None
        };

        if let Some(payload) = payload_opt {
            handled = true;
            if queue_only {
                if let Ok(mut q) = state.pending_incoming.lock() {
                    q.push(payload);
                }
            } else {
                let _ = dispatch_incoming_download(app, state, payload);
            }
        }
    }
    handled
}

#[tauri::command]
async fn app_notify(app: AppHandle, title: Option<String>, body: Option<String>) -> bool {
    tokio::task::spawn_blocking(move || {
        app.notification()
            .builder()
            .title(title.unwrap_or_else(|| "FluxGet".to_string()))
            .body(body.unwrap_or_default())
            .show()
            .is_ok()
    })
    .await
    .unwrap_or(false)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApplyProxyPayload {
    proxy_enabled: Option<bool>,
    proxy_type: Option<String>,
    proxy_host: Option<String>,
    proxy_port: Option<u16>,
    proxy_auth_enabled: Option<bool>,
    proxy_username: Option<String>,
    proxy_password: Option<String>,
    system_proxy_pac: Option<bool>,
    pac_url: Option<String>,
}

#[tauri::command]
fn app_apply_proxy(state: TauriState<'_, Arc<AppState>>, cfg: ApplyProxyPayload) -> bool {
    if let Ok(mut g) = state.proxy_config.lock() {
        *g = ProxyConfig {
            enabled: cfg.proxy_enabled.unwrap_or(false),
            proxy_type: cfg.proxy_type.unwrap_or_else(|| "None".to_string()),
            host: cfg.proxy_host.unwrap_or_default(),
            port: cfg.proxy_port.unwrap_or(8080),
            auth_enabled: cfg.proxy_auth_enabled.unwrap_or(false),
            username: cfg.proxy_username.unwrap_or_default(),
            password: cfg.proxy_password.unwrap_or_default(),
            system_proxy_pac: cfg.system_proxy_pac.unwrap_or(false),
            pac_url: cfg.pac_url.unwrap_or_default(),
        };
    }
    true
}

#[tauri::command]
async fn select_directory(default_path: Option<String>) -> Result<Option<String>, String> {
    let mut dlg = rfd::AsyncFileDialog::new();
    if let Some(ref p) = default_path {
        let pb = PathBuf::from(p);
        if pb.exists() {
            dlg = dlg.set_directory(&pb);
        }
    }
    Ok(dlg
        .pick_folder()
        .await
        .map(|f| f.path().to_string_lossy().to_string()))
}

#[tauri::command]
async fn ytdlp_extract(app: AppHandle, url: String) -> Result<Value, String> {
    if crate::blocklist::is_blocked_adult_url(&url, None) {
        return Err(crate::blocklist::BLOCKED_ADULT_ERROR.to_string());
    }
    let state = app.state::<Arc<AppState>>().inner().clone();
    run_ytdlp_extract(&app, &state, &url).await
}

#[tauri::command]
async fn net_get_interfaces() -> Vec<crate::state::NetworkInterfaceInfo> {
    tokio::task::spawn_blocking(get_active_network_interfaces)
        .await
        .unwrap_or_default()
}

#[cfg(windows)]
fn query_wcm_minimize_connections() -> Option<u32> {
    use std::os::windows::process::CommandExt;
    let out = std::process::Command::new("reg")
        .args([
            "query",
            r"HKLM\SOFTWARE\Policies\Microsoft\Windows\WcmSvc\GroupPolicy",
            "/v",
            "fMinimizeConnections",
        ])
        .creation_flags(0x08000000)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    for line in text.lines() {
        if line.contains("fMinimizeConnections") {
            if let Some(hex_part) = line.split_whitespace().last() {
                if let Some(stripped) = hex_part.strip_prefix("0x") {
                    if let Ok(val) = u32::from_str_radix(stripped, 16) {
                        return Some(val);
                    }
                } else if let Ok(val) = hex_part.parse::<u32>() {
                    return Some(val);
                }
            }
        }
    }
    None
}

#[tauri::command]
async fn net_check_simultaneous_connections() -> Value {
    tokio::task::spawn_blocking(|| {
        #[cfg(windows)]
        {
            let raw = query_wcm_minimize_connections();
            let is_fixed = raw == Some(0);
            return json!({
                "supported": true,
                "isFixed": is_fixed,
                "rawValue": raw,
            });
        }
        #[cfg(not(windows))]
        {
            json!({
                "supported": false,
                "isFixed": true,
                "rawValue": Value::Null,
            })
        }
    })
    .await
    .unwrap_or_else(|_| json!({ "supported": false, "isFixed": true, "rawValue": Value::Null }))
}

#[cfg(windows)]
fn encode_ps_utf16_base64(script: &str) -> String {
    use base64::Engine;
    let bytes: Vec<u8> = script.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

#[tauri::command]
async fn net_fix_simultaneous_connections() -> Value {
    #[cfg(windows)]
    {
        let res = tokio::task::spawn_blocking(|| -> Result<bool, String> {
            use std::os::windows::process::CommandExt;
            let script_body = concat!(
                "reg add \"HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\WcmSvc\\GroupPolicy\" /v fMinimizeConnections /t REG_DWORD /d 0 /f | Out-Null\r\n",
                "reg add \"HKLM\\SOFTWARE\\Microsoft\\WcmSvc\\wifinetworkmanager\\config\" /v AutoConnectAllowedOEM /t REG_DWORD /d 1 /f | Out-Null\r\n",
                "Restart-Service WcmSvc -Force -ErrorAction SilentlyContinue\r\n"
            );
            let encoded = encode_ps_utf16_base64(script_body);
            let ps_arg = format!("-NoProfile -WindowStyle Hidden -EncodedCommand {}", encoded);
            let launch_cmd = format!(
                "Start-Process powershell.exe -ArgumentList '{}' -Verb RunAs -Wait",
                ps_arg
            );
            let status = std::process::Command::new("powershell.exe")
                .args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &launch_cmd])
                .creation_flags(0x08000000)
                .status()
                .map_err(|e| e.to_string())?;
            Ok(status.success() && query_wcm_minimize_connections() == Some(0))
        })
        .await;

        return match res {
            Ok(Ok(fixed)) => json!({
                "ok": fixed,
                "isFixed": fixed,
            }),
            Ok(Err(e)) => json!({
                "ok": false,
                "isFixed": query_wcm_minimize_connections() == Some(0),
                "error": e,
            }),
            Err(e) => json!({
                "ok": false,
                "isFixed": false,
                "error": e.to_string(),
            }),
        };
    }
    #[cfg(not(windows))]
    {
        json!({ "ok": true, "isFixed": true })
    }
}

#[tauri::command]
async fn net_disable_simultaneous_connections() -> Value {
    #[cfg(windows)]
    {
        let res = tokio::task::spawn_blocking(|| -> Result<bool, String> {
            use std::os::windows::process::CommandExt;
            let script_body = concat!(
                "reg delete \"HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\WcmSvc\\GroupPolicy\" /v fMinimizeConnections /f 2>$null | Out-Null\r\n",
                "reg delete \"HKLM\\SOFTWARE\\Microsoft\\WcmSvc\\wifinetworkmanager\\config\" /v AutoConnectAllowedOEM /f 2>$null | Out-Null\r\n",
                "Restart-Service WcmSvc -Force -ErrorAction SilentlyContinue\r\n"
            );
            let encoded = encode_ps_utf16_base64(script_body);
            let ps_arg = format!("-NoProfile -WindowStyle Hidden -EncodedCommand {}", encoded);
            let launch_cmd = format!(
                "Start-Process powershell.exe -ArgumentList '{}' -Verb RunAs -Wait",
                ps_arg
            );
            let status = std::process::Command::new("powershell.exe")
                .args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &launch_cmd])
                .creation_flags(0x08000000)
                .status()
                .map_err(|e| e.to_string())?;
            let still_fixed = query_wcm_minimize_connections() == Some(0);
            Ok(status.success() && !still_fixed)
        })
        .await;

        return match res {
            Ok(Ok(disabled)) => {
                let is_fixed = query_wcm_minimize_connections() == Some(0);
                json!({
                    "ok": disabled,
                    "isFixed": is_fixed,
                })
            }
            Ok(Err(e)) => json!({
                "ok": false,
                "isFixed": query_wcm_minimize_connections() == Some(0),
                "error": e,
            }),
            Err(e) => json!({
                "ok": false,
                "isFixed": query_wcm_minimize_connections() == Some(0),
                "error": e.to_string(),
            }),
        };
    }
    #[cfg(not(windows))]
    {
        json!({ "ok": true, "isFixed": false })
    }
}

#[tauri::command]
async fn net_probe_url(
    app: AppHandle,
    url: String,
    referer: Option<String>,
    cookies_json: Option<String>,
    headers_json: Option<String>,
) -> Result<Value, String> {
    if crate::blocklist::is_blocked_adult_url(&url, referer.as_deref()) {
        return Ok(json!({
            "ok": false,
            "status": 0,
            "totalBytes": 0,
            "acceptRanges": false,
            "contentType": "application/octet-stream",
            "fileName": "download.bin",
            "error": crate::blocklist::BLOCKED_ADULT_ERROR,
        }));
    }
    let state = app.state::<Arc<AppState>>().inner().clone();
    Ok(
        match probe_url_internal(
            &state,
            &url,
            referer.as_deref(),
            cookies_json.as_deref(),
            headers_json.as_deref(),
        )
        .await
        {
            Ok(p) => serde_json::to_value(p).unwrap_or_else(|_| json!({ "ok": false })),
            Err(e) => json!({
                "ok": false,
                "status": 0,
                "totalBytes": 0,
                "acceptRanges": false,
                "contentType": "application/octet-stream",
                "fileName": "download.bin",
                "error": e,
            }),
        },
    )
}

#[tauri::command]
async fn download_start(app: AppHandle, params: StartNativeDownloadParams) -> Value {
    let state = app.state::<Arc<AppState>>().inner().clone();
    start_native_download_cmd(app, state, params)
}

#[tauri::command]
async fn download_update_params(app: AppHandle, params: UpdateDownloadParams) -> bool {
    let state = app.state::<Arc<AppState>>().inner().clone();
    tokio::task::spawn_blocking(move || update_download_params_cmd(&state, params))
        .await
        .unwrap_or(false)
}

#[tauri::command]
async fn download_pause(app: AppHandle, task_id: String) -> bool {
    let state = app.state::<Arc<AppState>>().inner().clone();
    tokio::task::spawn_blocking(move || pause_native_download_cmd(&app, &state, &task_id))
        .await
        .unwrap_or(false)
}

#[tauri::command]
async fn download_cancel(app: AppHandle, task_id: String) -> bool {
    let state = app.state::<Arc<AppState>>().inner().clone();
    tokio::task::spawn_blocking(move || cancel_native_download_cmd(&state, &task_id))
        .await
        .unwrap_or(false)
}

#[tauri::command]
async fn torrent_start(
    app: AppHandle,
    params: StartTorrentParams,
) -> Result<Value, String> {
    if crate::blocklist::is_blocked_adult_url(&params.source_uri, None) {
        return Ok(json!({
            "ok": false,
            "engine": "blocked",
            "error": crate::blocklist::BLOCKED_ADULT_ERROR
        }));
    }
    let state = app.state::<Arc<AppState>>().inner().clone();
    Ok(start_torrent_download_cmd(app, state, params).await)
}

#[tauri::command]
async fn torrent_stop(app: AppHandle, task_id: String) -> bool {
    let state = app.state::<Arc<AppState>>().inner().clone();
    tokio::task::spawn_blocking(move || stop_torrent_download_cmd(&state, &task_id))
        .await
        .unwrap_or(false)
}

#[tauri::command]
async fn torrent_fetch_metadata(
    app: AppHandle,
    source_uri: String,
) -> Result<Value, String> {
    if crate::blocklist::is_blocked_adult_url(&source_uri, None) {
        return Ok(json!({
            "ok": false,
            "error": crate::blocklist::BLOCKED_ADULT_ERROR
        }));
    }
    let state = app.state::<Arc<AppState>>().inner().clone();
    Ok(torrent_fetch_metadata_cmd(app, state, source_uri).await)
}

fn open_path_os(path: &str) -> bool {
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(path)
            .spawn()
            .is_ok()
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open").arg(path).spawn().is_ok()
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open").arg(path).spawn().is_ok()
    }
}

fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    let raw = path.to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{}", rest))
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path.to_path_buf()
    }
}

fn configured_storage_roots(app: &AppHandle, state: &AppState) -> (Vec<PathBuf>, Vec<PathBuf>) {
    let mut download_roots: Vec<PathBuf> = Vec::new();
    let mut temp_roots: Vec<PathBuf> = Vec::new();

    if let Ok(dl) = app.path().download_dir() {
        download_roots.push(dl.join("FluxGet"));
    }
    if let Ok(app_data) = app.path().app_data_dir() {
        temp_roots.push(app_data.join("temp"));
    }

    if let Ok(guard) = state.store_data.lock() {
        if let Some(settings_list) = guard.get("AppSettings") {
            for doc in settings_list {
                if let Some(dl_str) = doc.get("downloadDir").and_then(|v| v.as_str()) {
                    let trimmed = dl_str.trim();
                    if !trimmed.is_empty() {
                        download_roots.push(PathBuf::from(trimmed));
                    }
                }
                if let Some(tmp_str) = doc.get("tempDir").and_then(|v| v.as_str()) {
                    let trimmed = tmp_str.trim();
                    if !trimmed.is_empty() {
                        temp_roots.push(PathBuf::from(trimmed));
                    }
                }
            }
        }
    }

    (download_roots, temp_roots)
}

fn is_within_dir(target: &Path, root: &Path) -> bool {
    let (Ok(t), Ok(r)) = (std::fs::canonicalize(target), std::fs::canonicalize(root)) else {
        return false;
    };
    let t_clean = strip_verbatim_prefix(&t);
    let r_clean = strip_verbatim_prefix(&r);
    if r_clean.parent().is_none() {
        return false;
    }
    t_clean != r_clean && t_clean.starts_with(&r_clean)
}

fn is_within_any(target: &Path, roots: &[PathBuf]) -> bool {
    roots.iter().any(|root| is_within_dir(target, root))
}

fn is_within_or_equal_dir(target: &Path, root: &Path) -> bool {
    let (Ok(t), Ok(r)) = (std::fs::canonicalize(target), std::fs::canonicalize(root)) else {
        return false;
    };
    let t_clean = strip_verbatim_prefix(&t);
    let r_clean = strip_verbatim_prefix(&r);
    if r_clean.parent().is_none() {
        return false;
    }
    t_clean.starts_with(&r_clean)
}

fn is_within_or_equal_any(target: &Path, roots: &[PathBuf]) -> bool {
    roots.iter().any(|root| is_within_or_equal_dir(target, root))
}

#[tauri::command]
fn open_downloaded_file(file_path: String) -> Result<(), String> {
    let trimmed = file_path.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') {
        return Err("Invalid downloaded file path.".to_string());
    }

    let clean_owned = strip_verbatim_prefix(Path::new(trimmed))
        .to_string_lossy()
        .to_string();

    #[cfg(windows)]
    let clean_path = clean_owned.replace('/', "\\");
    #[cfg(not(windows))]
    let clean_path = clean_owned;

    if clean_path.is_empty() || clean_path.starts_with('-') {
        return Err("Invalid downloaded file path.".to_string());
    }

    let pb = Path::new(&clean_path);
    if !pb.is_file() && !pb.is_dir() {
        return Err(format!("Downloaded file not found on disk: {}", clean_path));
    }

    let launch_target = std::fs::canonicalize(pb)
        .map(|canon| strip_verbatim_prefix(&canon).to_string_lossy().to_string())
        .unwrap_or_else(|_| clean_path.clone());

    #[cfg(windows)]
    let launch_target = launch_target.replace('/', "\\");

    if launch_target.is_empty() || launch_target.starts_with('-') {
        return Err("Invalid downloaded file path.".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        use std::ffi::{c_void, OsStr};
        use std::os::windows::ffi::OsStrExt;

        #[link(name = "ole32")]
        extern "system" {
            fn CoInitializeEx(pv_reserved: *const c_void, dw_co_init: u32) -> i32;
        }

        #[link(name = "shell32")]
        extern "system" {
            fn ShellExecuteW(
                hwnd: *mut c_void,
                lp_operation: *const u16,
                lp_file: *const u16,
                lp_parameters: *const u16,
                lp_directory: *const u16,
                n_show_cmd: i32,
            ) -> *mut c_void;
        }

        #[link(name = "kernel32")]
        extern "system" {
            fn GetLastError() -> u32;
        }

        const COINIT_APARTMENTTHREADED: u32 = 0x2;
        const COINIT_DISABLE_OLE1DDE: u32 = 0x4;
        const SW_SHOWNORMAL: i32 = 1;
        const ERROR_CANCELLED: u32 = 1223;

        let op_wide: Vec<u16> = OsStr::new("open")
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let file_wide: Vec<u16> = OsStr::new(&launch_target)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let dir_wide: Option<Vec<u16>> = Path::new(&launch_target)
            .parent()
            .filter(|p| p.is_dir())
            .map(|p| {
                p.as_os_str()
                    .encode_wide()
                    .chain(std::iter::once(0))
                    .collect()
            });

        unsafe {
            let _ = CoInitializeEx(
                std::ptr::null(),
                COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE,
            );
            let dir_ptr = dir_wide.as_ref().map_or(std::ptr::null(), |d| d.as_ptr());
            let hinst = ShellExecuteW(
                std::ptr::null_mut(),
                op_wide.as_ptr(),
                file_wide.as_ptr(),
                std::ptr::null(),
                dir_ptr,
                SW_SHOWNORMAL,
            );
            let code = hinst as isize;
            if code > 32 {
                return Ok(());
            }
            let last_err = GetLastError();
            if last_err == ERROR_CANCELLED {
                return Err("File launch cancelled by user (UAC declined).".to_string());
            }
            std::process::Command::new("explorer.exe")
                .arg(&launch_target)
                .spawn()
                .map(|_| ())
                .map_err(|e| {
                    format!(
                        "Failed to open file (ShellExecuteW={}, GetLastError={}, explorer={})",
                        code, last_err, e
                    )
                })
        }
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&launch_target)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Failed to open file: {}", e))
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&launch_target)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Failed to open file: {}", e))
    }
}

#[tauri::command]
async fn shell_open_file(file_path: String) -> bool {
    tokio::task::spawn_blocking(move || open_downloaded_file(file_path).is_ok())
        .await
        .unwrap_or(false)
}

#[tauri::command]
async fn shell_open_folder(app: AppHandle, file_path: String) -> bool {
    let state = app.state::<Arc<AppState>>().inner().clone();
    tokio::task::spawn_blocking(move || {
        let trimmed = file_path.trim();
        if trimmed.is_empty() {
            return false;
        }
        let (download_roots, temp_roots) = configured_storage_roots(&app, &state);
        let mut allowed_roots = download_roots;
        allowed_roots.extend(temp_roots);

        let pb = PathBuf::from(trimmed);
        if pb.exists() {
            let Ok(canon) = std::fs::canonicalize(&pb) else {
                return false;
            };
            if !is_within_or_equal_any(&canon, &allowed_roots) {
                return false;
            }
            let clean = strip_verbatim_prefix(&canon);
            let clean_str = clean.to_string_lossy().to_string();
            if clean_str.starts_with('-') {
                return false;
            }
            if canon.is_dir() {
                return open_path_os(&clean_str);
            }
            #[cfg(windows)]
            {
                return std::process::Command::new("explorer")
                    .args(["/select,", &clean_str])
                    .spawn()
                    .is_ok();
            }
            #[cfg(target_os = "macos")]
            {
                return std::process::Command::new("open")
                    .args(["-R", &clean_str])
                    .spawn()
                    .is_ok();
            }
            #[cfg(all(unix, not(target_os = "macos")))]
            {
                if let Some(parent) = clean.parent() {
                    return open_path_os(&parent.to_string_lossy());
                }
                return false;
            }
        }
        if let Some(parent) = pb.parent() {
            if parent.exists() {
                let Ok(canon_parent) = std::fs::canonicalize(parent) else {
                    return false;
                };
                if !is_within_or_equal_any(&canon_parent, &allowed_roots) {
                    return false;
                }
                let clean_parent = strip_verbatim_prefix(&canon_parent);
                let clean_str = clean_parent.to_string_lossy().to_string();
                if clean_str.starts_with('-') {
                    return false;
                }
                return open_path_os(&clean_str);
            }
        }
        false
    })
    .await
    .unwrap_or(false)
}

async fn remove_file_with_retry(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    for attempt in 0..5 {
        match std::fs::remove_file(path) {
            Ok(()) => return true,
            Err(_) if attempt < 4 => {
                tokio::time::sleep(Duration::from_millis(60)).await;
            }
            Err(_) => return false,
        }
    }
    false
}

#[tauri::command]
async fn shell_delete_task_files(
    app: AppHandle,
    save_path: String,
    temp_path: Option<String>,
    is_torrent: Option<bool>,
) -> Result<bool, String> {
    let state = app.state::<Arc<AppState>>().inner().clone();
    let mut removed_any = false;

    let tp_trimmed = temp_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);

    let task_id_opt: Option<String> = tp_trimmed.as_ref().and_then(|tp| {
        let fname = tp.file_name()?.to_str()?;
        if fname.starts_with("task-") || fname.starts_with("dl-") || fname.starts_with("hls_") {
            return Some(fname.to_string());
        }
        let active_match = state
            .active_downloads
            .lock()
            .ok()
            .map(|g| g.contains_key(fname))
            .unwrap_or(false);
        if active_match || state.get_task_temp(fname).is_some() {
            Some(fname.to_string())
        } else {
            None
        }
    });

    if let Some(ref tid) = task_id_opt {
        let ctrl_opt = state
            .active_downloads
            .lock()
            .ok()
            .and_then(|mut g| g.remove(tid));
        if let Some(ctrl) = ctrl_opt {
            ctrl.cancelled.store(true, Ordering::Release);
            let _ = ctrl.cancel_tx.send(true);
            let pid = ctrl.child_pid.load(Ordering::Acquire);
            if pid != 0 {
                kill_process_tree_async(pid).await;
            }
        }
        let io_lock = state.task_io_lock(tid);
        let _io_guard = tokio::time::timeout(Duration::from_millis(1200), io_lock.lock()).await.ok();
    }

    let temp_info_opt = task_id_opt
        .as_deref()
        .and_then(|tid| state.unregister_task_temp(tid));

    let (download_roots, temp_roots) = configured_storage_roots(&app, &state);
    let mut allowed_roots = download_roots;
    allowed_roots.extend(temp_roots);

    if let Some(ref tp) = tp_trimmed {
        let fname_opt = tp.file_name().and_then(|n| n.to_str());
        let is_task_folder = fname_opt
            .map(|n| n.starts_with("task-") || n.starts_with("dl-") || n.starts_with("hls_"))
            .unwrap_or(false);
        if is_task_folder && tp.exists() && is_within_any(tp, &allowed_roots) {
            if tp.is_dir() {
                remove_dir_all_with_retry(tp).await;
                if !tp.exists() {
                    removed_any = true;
                }
            } else if tp.is_file() && remove_file_with_retry(tp).await {
                removed_any = true;
            }
        }
        if let (Some(fname), Some(parent_dir)) = (fname_opt, tp.parent()) {
            let mut candidate_ids = vec![sanitize_task_id(fname)];
            if let Some(raw_id) = fname.strip_prefix("task-") {
                let s = sanitize_task_id(raw_id);
                if !candidate_ids.contains(&s) {
                    candidate_ids.push(s);
                }
            }
            for cid in candidate_ids {
                let hls_dir = parent_dir.join(format!("hls_{}", cid));
                if hls_dir.is_dir() && is_within_any(&hls_dir, &allowed_roots) {
                    remove_dir_all_with_retry(&hls_dir).await;
                    if !hls_dir.exists() {
                        removed_any = true;
                    }
                }
                for ext in ["part", "part.meta.json"] {
                    let f = parent_dir.join(format!("{}.{}", cid, ext));
                    if f.is_file()
                        && is_within_any(&f, &allowed_roots)
                        && remove_file_with_retry(&f).await
                    {
                        removed_any = true;
                    }
                }
            }
        }
    }

    if let Some(ref info) = temp_info_opt {
        if info.temp_dir.is_dir() && is_within_any(&info.temp_dir, &allowed_roots) {
            remove_dir_all_with_retry(&info.temp_dir).await;
            if !info.temp_dir.exists() {
                removed_any = true;
            }
        }
    }

    let mut dir_stems: Vec<(PathBuf, String)> = Vec::new();
    let trimmed_save = save_path.trim();
    if !trimmed_save.is_empty() {
        let pb = PathBuf::from(trimmed_save);
        if pb.file_name().is_some() && pb.parent().is_some() && is_within_any(&pb, &allowed_roots) {
            if pb.is_file() && remove_file_with_retry(&pb).await {
                removed_any = true;
            } else if is_torrent.unwrap_or(false) && pb.is_dir() {
                remove_dir_all_with_retry(&pb).await;
                if !pb.exists() {
                    removed_any = true;
                }
            }
        }
        for suffix in [".aria2", ".part", ".ytdl"] {
            let extra = PathBuf::from(format!("{}{}", trimmed_save, suffix));
            if extra.is_file()
                && is_within_any(&extra, &allowed_roots)
                && remove_file_with_retry(&extra).await
            {
                removed_any = true;
            }
        }
        if let Some(parent_dir) = pb.parent() {
            let base = if pb.extension().is_some() {
                pb.with_extension("")
            } else {
                pb.clone()
            };
            if let Some(stem) = base
                .file_name()
                .and_then(|n| n.to_str())
                .filter(|s| !s.trim().is_empty())
            {
                dir_stems.push((parent_dir.to_path_buf(), stem.to_string()));
            }
        }
    }

    if let Some(ref info) = temp_info_opt {
        if let (Some(ref sd), Some(ref rstem)) = (&info.save_dir, &info.resolved_stem) {
            let pair = (sd.clone(), rstem.clone());
            if !dir_stems.contains(&pair) {
                dir_stems.push(pair);
            }
        }
    }

    for (dest_dir, stem) in dir_stems {
        if !dest_dir.is_dir() || !is_within_or_equal_any(&dest_dir, &allowed_roots) {
            continue;
        }
        if let Ok(entries) = std::fs::read_dir(&dest_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_file() || !is_within_any(&path, &allowed_roots) {
                    continue;
                }
                let fname = entry.file_name().to_string_lossy().to_string();
                if let Some(rest) = fname.strip_prefix(&stem) {
                    let rest_low = rest.to_ascii_lowercase();
                    if rest.starts_with('.')
                        && (rest_low.contains(".part")
                            || rest_low.ends_with(".ytdl")
                            || rest_low.ends_with(".aria2"))
                    {
                        if remove_file_with_retry(&path).await {
                            removed_any = true;
                        }
                    }
                }
            }
        }
    }

    Ok(removed_any)
}

#[tauri::command]
async fn shell_check_file_exists(file_path: String) -> Value {
    tokio::task::spawn_blocking(move || {
        let trimmed = file_path.trim();
        if trimmed.is_empty() {
            return json!({
                "exists": false,
                "isDir": false,
                "sizeBytes": 0,
                "suggestedPath": "",
                "suggestedFileName": "",
            });
        }
        let pb = PathBuf::from(trimmed);
        let exists = pb.exists();
        let is_dir = pb.is_dir();
        let size_bytes = if pb.is_file() {
            std::fs::metadata(&pb).map(|m| m.len()).unwrap_or(0)
        } else {
            0
        };
        let suggested = unique_non_colliding_path(&pb);
        let suggested_name = suggested
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        json!({
            "exists": exists,
            "isDir": is_dir,
            "sizeBytes": size_bytes,
            "suggestedPath": suggested.to_string_lossy(),
            "suggestedFileName": suggested_name,
        })
    })
    .await
    .unwrap_or_else(|_| json!({ "exists": false, "isDir": false, "sizeBytes": 0, "suggestedPath": "", "suggestedFileName": "" }))
}

#[tauri::command]
async fn system_post_action(action: String) -> bool {
    match action.as_str() {
        "sleep" => {
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                std::process::Command::new("rundll32.exe")
                    .args(["powrprof.dll,SetSuspendState", "0,1,0"])
                    .creation_flags(0x08000000)
                    .spawn()
                    .is_ok()
            }
            #[cfg(target_os = "macos")]
            {
                std::process::Command::new("pmset")
                    .arg("sleepnow")
                    .spawn()
                    .is_ok()
            }
            #[cfg(all(unix, not(target_os = "macos")))]
            {
                std::process::Command::new("systemctl")
                    .arg("suspend")
                    .spawn()
                    .is_ok()
            }
        }
        "shutdown" => {
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                std::process::Command::new("shutdown.exe")
                    .args(["/s", "/t", "15"])
                    .creation_flags(0x08000000)
                    .spawn()
                    .is_ok()
            }
            #[cfg(target_os = "macos")]
            {
                std::process::Command::new("osascript")
                    .args(["-e", "tell app \"System Events\" to shut down"])
                    .spawn()
                    .is_ok()
            }
            #[cfg(all(unix, not(target_os = "macos")))]
            {
                std::process::Command::new("systemctl")
                    .arg("poweroff")
                    .spawn()
                    .is_ok()
            }
        }
        _ => false,
    }
}

#[tauri::command]
async fn clipboard_read_text() -> String {
    tokio::task::spawn_blocking(|| {
        arboard::Clipboard::new()
            .and_then(|mut cb| cb.get_text())
            .unwrap_or_default()
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
async fn clipboard_write_text(text: String) -> bool {
    tokio::task::spawn_blocking(move || {
        arboard::Clipboard::new()
            .and_then(|mut cb| cb.set_text(text))
            .is_ok()
    })
    .await
    .unwrap_or(false)
}

fn apply_window_vibrancy(window: &WebviewWindow, dark: bool) {
    #[cfg(target_os = "windows")]
    {
        if window_vibrancy::apply_mica(window, Some(dark)).is_err() {
            let tint = if dark {
                Some((18, 20, 32, 168))
            } else {
                Some((245, 247, 255, 182))
            };
            let _ = window_vibrancy::apply_acrylic(window, tint);
        }
    }
    #[cfg(target_os = "macos")]
    {
        let _ = window_vibrancy::apply_vibrancy(
            window,
            window_vibrancy::NSVisualEffectMaterial::HudWindow,
            None,
            None,
        );
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        let _ = (window, dark);
    }
}

#[tauri::command]
async fn window_set_theme(app: AppHandle, dark: bool, language: Option<String>) -> bool {
    let state = app.state::<Arc<AppState>>().inner().clone();
    state.popup_theme_dark.store(dark, Ordering::Relaxed);
    let updated = app.get_webview_window("main").is_some();
    let app_m = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(window) = app_m.get_webview_window("main") {
            apply_window_vibrancy(&window, dark);
        }
    });
    let _ = app.emit(
        "app:theme-changed",
        json!({
            "dark": dark,
            "theme": if dark { "dark" } else { "light" },
            "language": language,
        }),
    );
    updated
}

#[tauri::command]
fn window_get_theme(state: TauriState<'_, Arc<AppState>>) -> Value {
    let dark = state.popup_theme_dark.load(Ordering::Relaxed);
    json!({
        "dark": dark,
        "theme": if dark { "dark" } else { "light" },
    })
}

const MINI_ENVELOPE_WIDTH: f64 = 404.0;
const MINI_ENVELOPE_HEIGHT: f64 = 480.0;
const MINI_WIDGET_SIZE_DP: f64 = 46.0;
const MINI_WIDGET_EDGE_INSET_DP: f64 = 24.0;
const MINI_WIDGET_BOTTOM_INSET_DP: f64 = 8.0;

#[cfg(target_os = "windows")]
mod win32 {
    use std::ffi::c_void;
    use tauri::WebviewWindow;

    #[repr(C)]
    struct POINT {
        x: i32,
        y: i32,
    }

    #[repr(C)]
    struct RECT {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    #[repr(C)]
    struct MONITORINFO {
        cb_size: u32,
        rc_monitor: RECT,
        rc_work: RECT,
        dw_flags: u32,
    }

    #[link(name = "user32")]
    extern "system" {
        fn SetWindowPos(
            h_wnd: *mut c_void,
            h_wnd_insert_after: *mut c_void,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            u_flags: u32,
        ) -> i32;
        fn GetCursorPos(lp_point: *mut POINT) -> i32;
        fn GetAsyncKeyState(v_key: i32) -> i16;
        fn SystemParametersInfoW(
            ui_action: u32,
            ui_param: u32,
            pv_param: *mut c_void,
            f_win_ini: u32,
        ) -> i32;
        fn GetWindowRect(h_wnd: *mut c_void, lp_rect: *mut RECT) -> i32;
        fn MonitorFromWindow(hwnd: *mut c_void, dw_flags: u32) -> *mut c_void;
        fn GetMonitorInfoW(h_monitor: *mut c_void, lpmi: *mut MONITORINFO) -> i32;
        fn GetDpiForWindow(hwnd: *mut c_void) -> u32;
        fn IsIconic(h_wnd: *mut c_void) -> i32;
        fn GetForegroundWindow() -> *mut c_void;
        fn GetWindowThreadProcessId(h_wnd: *mut c_void, lpdw_process_id: *mut u32) -> u32;
        fn GetWindowTextW(h_wnd: *mut c_void, lp_string: *mut u16, n_max_count: i32) -> i32;
        fn SendInput(c_inputs: u32, p_inputs: *const INPUT, cb_size: i32) -> u32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(
            dw_desired_access: u32,
            b_inherit_handle: i32,
            dw_process_id: u32,
        ) -> *mut c_void;
        fn QueryFullProcessImageNameW(
            h_process: *mut c_void,
            dw_flags: u32,
            lp_exe_name: *mut u16,
            lpdw_size: *mut u32,
        ) -> i32;
        fn CloseHandle(h_object: *mut c_void) -> i32;
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct KEYBDINPUT {
        w_vk: u16,
        w_scan: u16,
        dw_flags: u32,
        time: u32,
        dw_extra_info: usize,
    }

    #[cfg(target_pointer_width = "64")]
    #[repr(C)]
    #[derive(Clone, Copy)]
    union INPUT_UNION {
        ki: KEYBDINPUT,
        _pad: [u64; 4],
    }

    #[cfg(target_pointer_width = "32")]
    #[repr(C)]
    #[derive(Clone, Copy)]
    union INPUT_UNION {
        ki: KEYBDINPUT,
        _pad: [u32; 6],
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct INPUT {
        type_: u32,
        u: INPUT_UNION,
    }

    const SPI_GETWORKAREA: u32 = 0x0030;
    const MONITOR_DEFAULTTONEAREST: u32 = 0x0000_0002;
    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOMOVE: u32 = 0x0002;
    const SWP_NOZORDER: u32 = 0x0004;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_NOCOPYBITS: u32 = 0x0100;
    const HWND_TOP: isize = 0;
    const HWND_TOPMOST: isize = -1;
    const VK_LBUTTON: i32 = 0x01;
    const INPUT_KEYBOARD: u32 = 1;
    const KEYEVENTF_KEYUP: u32 = 0x0002;
    const KEYEVENTF_UNICODE: u32 = 0x0004;
    const VK_CONTROL: u16 = 0x11;
    const VK_RETURN: u16 = 0x0D;
    const VK_KEY_L: u16 = 0x4C;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;

    pub fn cursor_pos_phys() -> Option<(i32, i32)> {
        let mut pt = POINT { x: 0, y: 0 };
        if unsafe { GetCursorPos(&mut pt as *mut POINT) } == 0 {
            return None;
        }
        Some((pt.x, pt.y))
    }

    pub fn set_window_bounds_atomic(
        win: &WebviewWindow,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
    ) -> bool {
        let Ok(hwnd) = win.hwnd() else {
            return false;
        };
        let ok = unsafe {
            SetWindowPos(
                hwnd.0 as usize as *mut c_void,
                std::ptr::null_mut(),
                x,
                y,
                w,
                h,
                SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOCOPYBITS,
            )
        };
        ok != 0
    }

    pub fn set_window_pos_only(win: &WebviewWindow, x: i32, y: i32) -> bool {
        let Ok(hwnd) = win.hwnd() else {
            return false;
        };
        let ok = unsafe {
            SetWindowPos(
                hwnd.0 as usize as *mut c_void,
                std::ptr::null_mut(),
                x,
                y,
                0,
                0,
                SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
            )
        };
        ok != 0
    }

    pub fn bring_window_to_top_noactivate(win: &WebviewWindow) {
        let Ok(hwnd) = win.hwnd() else {
            return;
        };
        unsafe {
            SetWindowPos(
                hwnd.0 as usize as *mut c_void,
                HWND_TOPMOST as *mut c_void,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }

    pub fn cursor_pos_and_lbutton() -> Option<(i32, i32, bool)> {
        let mut pt = POINT { x: 0, y: 0 };
        let ok = unsafe { GetCursorPos(&mut pt as *mut POINT) };
        if ok == 0 {
            return None;
        }
        let down = unsafe { (GetAsyncKeyState(VK_LBUTTON) as u16 & 0x8000) != 0 };
        Some((pt.x, pt.y, down))
    }

    pub fn spi_work_area() -> Option<(i32, i32, i32, i32)> {
        let mut rc = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        let ok = unsafe {
            SystemParametersInfoW(
                SPI_GETWORKAREA,
                0,
                &mut rc as *mut RECT as *mut c_void,
                0,
            )
        };
        if ok == 0 || rc.right <= rc.left || rc.bottom <= rc.top {
            return None;
        }
        Some((rc.left, rc.top, rc.right - rc.left, rc.bottom - rc.top))
    }

    pub fn window_rect_phys(win: &WebviewWindow) -> Option<(i32, i32, i32, i32)> {
        let hwnd = win.hwnd().ok()?;
        let mut rc = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        let ok = unsafe { GetWindowRect(hwnd.0 as usize as *mut c_void, &mut rc as *mut RECT) };
        if ok == 0 || rc.right <= rc.left || rc.bottom <= rc.top {
            return None;
        }
        Some((rc.left, rc.top, rc.right - rc.left, rc.bottom - rc.top))
    }

    pub fn window_work_area_phys(win: &WebviewWindow) -> Option<(i32, i32, i32, i32)> {
        let hwnd = win.hwnd().ok()?;
        let hmon = unsafe { MonitorFromWindow(hwnd.0 as usize as *mut c_void, MONITOR_DEFAULTTONEAREST) };
        if !hmon.is_null() {
            let mut mi = MONITORINFO {
                cb_size: std::mem::size_of::<MONITORINFO>() as u32,
                rc_monitor: RECT {
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                },
                rc_work: RECT {
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                },
                dw_flags: 0,
            };
            let ok = unsafe { GetMonitorInfoW(hmon, &mut mi as *mut MONITORINFO) };
            if ok != 0 && mi.rc_work.right > mi.rc_work.left && mi.rc_work.bottom > mi.rc_work.top {
                return Some((
                    mi.rc_work.left,
                    mi.rc_work.top,
                    mi.rc_work.right,
                    mi.rc_work.bottom,
                ));
            }
        }
        spi_work_area().map(|(x, y, w, h)| (x, y, x + w, y + h))
    }

    pub fn window_dpi_scale(win: &WebviewWindow) -> f64 {
        if let Ok(hwnd) = win.hwnd() {
            let dpi = unsafe { GetDpiForWindow(hwnd.0 as usize as *mut c_void) };
            if dpi > 0 {
                return (dpi as f64) / 96.0;
            }
        }
        win.scale_factor()
            .ok()
            .filter(|s| s.is_finite() && *s > 0.0)
            .unwrap_or(1.0)
    }

    pub fn place_above_noactivate(win: &WebviewWindow) {
        let Ok(hwnd) = win.hwnd() else {
            return;
        };
        unsafe {
            SetWindowPos(
                hwnd.0 as usize as *mut c_void,
                HWND_TOP as *mut c_void,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }

    pub fn place_behind_noactivate(win: &WebviewWindow, front_win: &WebviewWindow) {
        let Ok(hwnd) = win.hwnd() else {
            return;
        };
        let Ok(front_hwnd) = front_win.hwnd() else {
            return;
        };
        if (hwnd.0 as usize) == (front_hwnd.0 as usize) {
            return;
        }
        unsafe {
            SetWindowPos(
                hwnd.0 as usize as *mut c_void,
                front_hwnd.0 as usize as *mut c_void,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }

    pub fn is_iconic(win: &WebviewWindow) -> bool {
        let Ok(hwnd) = win.hwnd() else {
            return false;
        };
        unsafe { IsIconic(hwnd.0 as usize as *mut c_void) != 0 }
    }

    pub fn foreground_exe_and_title() -> Option<(String, String)> {
        let hwnd = unsafe { GetForegroundWindow() };
        if hwnd.is_null() {
            return None;
        }
        let mut pid: u32 = 0;
        unsafe { GetWindowThreadProcessId(hwnd, &mut pid as *mut u32) };
        if pid == 0 {
            return None;
        }

        let hproc = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if hproc.is_null() {
            return None;
        }
        let mut path_buf = [0u16; 1024];
        let mut size = path_buf.len() as u32;
        let ok = unsafe {
            QueryFullProcessImageNameW(hproc, 0, path_buf.as_mut_ptr(), &mut size as *mut u32)
        };
        unsafe {
            CloseHandle(hproc);
        }
        if ok == 0 || size == 0 {
            return None;
        }
        let full_path = String::from_utf16_lossy(&path_buf[..size as usize]);
        let exe_name = std::path::Path::new(&full_path)
            .file_name()
            .map(|n| n.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();

        let mut title_buf = [0u16; 512];
        let title_len = unsafe {
            GetWindowTextW(hwnd, title_buf.as_mut_ptr(), title_buf.len() as i32)
        };
        let title = if title_len > 0 {
            String::from_utf16_lossy(&title_buf[..title_len as usize]).to_ascii_lowercase()
        } else {
            String::new()
        };

        Some((exe_name, title))
    }

    fn vk_input(w_vk: u16, dw_flags: u32) -> INPUT {
        INPUT {
            type_: INPUT_KEYBOARD,
            u: INPUT_UNION {
                ki: KEYBDINPUT {
                    w_vk,
                    w_scan: 0,
                    dw_flags,
                    time: 0,
                    dw_extra_info: 0,
                },
            },
        }
    }

    fn unicode_input(code_unit: u16, key_up: bool) -> INPUT {
        INPUT {
            type_: INPUT_KEYBOARD,
            u: INPUT_UNION {
                ki: KEYBDINPUT {
                    w_vk: 0,
                    w_scan: code_unit,
                    dw_flags: if key_up {
                        KEYEVENTF_UNICODE | KEYEVENTF_KEYUP
                    } else {
                        KEYEVENTF_UNICODE
                    },
                    time: 0,
                    dw_extra_info: 0,
                },
            },
        }
    }

    pub fn send_ctrl_l() {
        let inputs = [
            vk_input(VK_CONTROL, 0),
            vk_input(VK_KEY_L, 0),
            vk_input(VK_KEY_L, KEYEVENTF_KEYUP),
            vk_input(VK_CONTROL, KEYEVENTF_KEYUP),
        ];
        unsafe {
            SendInput(
                inputs.len() as u32,
                inputs.as_ptr(),
                std::mem::size_of::<INPUT>() as i32,
            );
        }
    }

    pub fn send_enter() {
        let inputs = [
            vk_input(VK_RETURN, 0),
            vk_input(VK_RETURN, KEYEVENTF_KEYUP),
        ];
        unsafe {
            SendInput(
                inputs.len() as u32,
                inputs.as_ptr(),
                std::mem::size_of::<INPUT>() as i32,
            );
        }
    }

    pub fn send_unicode_text(text: &str) {
        let mut inputs: Vec<INPUT> = Vec::new();
        for unit in text.encode_utf16() {
            inputs.push(unicode_input(unit, false));
            inputs.push(unicode_input(unit, true));
        }
        if !inputs.is_empty() {
            unsafe {
                SendInput(
                    inputs.len() as u32,
                    inputs.as_ptr(),
                    std::mem::size_of::<INPUT>() as i32,
                );
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn evaluate_mini_click_through(app: &AppHandle, state: &Arc<AppState>) {
    let Some(win) = app.get_webview_window("popup-mini") else {
        return;
    };
    if !win.is_visible().unwrap_or(false) {
        return;
    }
    let Some((cx, cy)) = win32::cursor_pos_phys() else {
        return;
    };
    let Ok(origin) = win.inner_position() else {
        return;
    };
    let scale = win
        .scale_factor()
        .ok()
        .filter(|s| s.is_finite() && *s > 0.0)
        .unwrap_or(1.0);
    let (env_w_dp, env_h_dp) = win
        .inner_size()
        .ok()
        .map(|s| ((s.width as f64) / scale, (s.height as f64) / scale))
        .filter(|&(w, h)| w > 1.0 && h > 1.0)
        .unwrap_or((MINI_ENVELOPE_WIDTH, MINI_ENVELOPE_HEIGHT));

    let custom_drag_active = MINI_CUSTOM_DRAG_ACTIVE.load(Ordering::Acquire);

    let changed = {
        let Ok(mut hit) = state.mini_hit_state.lock() else {
            return;
        };
        let resolved_rect = match hit.hit_rect {
            Some(r)
                if r.width.is_finite()
                    && r.height.is_finite()
                    && r.width > 0.0
                    && r.height > 0.0 =>
            {
                Some(r)
            }
            _ if hit.is_minimized => {
                // "Never-Dead-Widget" fallback 52x52px logical slot at bottom-left / bottom-right
                let widget_w = 52.0;
                let widget_h = 52.0;
                let x = if hit.snap_side == "left" {
                    22.0
                } else {
                    (env_w_dp - 73.0).max(0.0)
                };
                let y = (env_h_dp - 58.0).max(0.0);
                Some(crate::state::LogicalRect {
                    x,
                    y,
                    width: widget_w,
                    height: widget_h,
                })
            }
            _ => None,
        };

        let dragging = hit.is_dragging || custom_drag_active;
        let point_inside = if let Some(rect) = resolved_rect {
            let x = rect.x.max(0.0);
            let y = rect.y.max(0.0);
            let margin = 5.0; // 5px physical comfort margin
            let left = (origin.x as f64) + x * scale - margin;
            let top = (origin.y as f64) + y * scale - margin;
            let right = (origin.x as f64) + (x + rect.width) * scale + margin;
            let bottom = (origin.y as f64) + (y + rect.height) * scale + margin;
            let px = cx as f64;
            let py = cy as f64;
            px >= left && px <= right && py >= top && py <= bottom
        } else {
            false
        };

        let should_ignore = !(dragging || point_inside);
        if hit.ignoring_cursor != Some(should_ignore) {
            hit.ignoring_cursor = Some(should_ignore);
            true
        } else {
            false
        }
    };

    if changed {
        let app_main = app.clone();
        let state_main = Arc::clone(state);
        let _ = app.run_on_main_thread(move || {
            let Some(w) = app_main.get_webview_window("popup-mini") else {
                return;
            };
            let desired = state_main
                .mini_hit_state
                .lock()
                .ok()
                .and_then(|s| s.ignoring_cursor)
                .unwrap_or(false);
            let _ = w.set_ignore_cursor_events(desired);
        });
    }
}

#[cfg(target_os = "windows")]
fn ensure_mini_hit_poller(app: &AppHandle, state: &Arc<AppState>) {
    if state.mini_hit_poller_started.swap(true, Ordering::AcqRel) {
        return;
    }
    let app_poll = app.clone();
    let state_poll = Arc::clone(state);
    tauri::async_runtime::spawn(async move {
        let mut ticker = tokio::time::interval(std::time::Duration::from_millis(16));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            ticker.tick().await;
            if state_poll.is_quitting.load(Ordering::Acquire) {
                break;
            }
            evaluate_mini_click_through(&app_poll, &state_poll);
        }
        state_poll
            .mini_hit_poller_started
            .store(false, Ordering::Release);
    });
}

struct TelemetryPlacement {
    side: String,
    x_px: i32,
    y_px: i32,
    w_px: i32,
    h_px: i32,
    w_dp: f64,
    h_dp: f64,
}

fn main_window_has_valid_bounds(main_win: &WebviewWindow) -> bool {
    #[cfg(target_os = "windows")]
    {
        if win32::is_iconic(main_win) {
            return false;
        }
        matches!(
            win32::window_rect_phys(main_win),
            Some((mx, my, mw, mh)) if mw > 100 && mh > 100 && mx > -16000 && my > -16000
        )
    }
    #[cfg(not(target_os = "windows"))]
    {
        let Ok(pos) = main_win.outer_position() else {
            return false;
        };
        let Ok(size) = main_win.outer_size() else {
            return false;
        };
        size.width > 100 && size.height > 100 && pos.x > -16000 && pos.y > -16000
    }
}

fn compute_telemetry_popup_placement(
    app: &AppHandle,
    direction: &str,
    widget_w_dp: f64,
    widget_h_dp: f64,
    trigger_top_dp: f64,
) -> Option<TelemetryPlacement> {
    let main_win = app.get_webview_window("main")?;
    if main_win.is_maximized().unwrap_or(false)
        || main_win.is_fullscreen().unwrap_or(false)
        || main_win.is_minimized().unwrap_or(false)
        || !main_win.is_visible().unwrap_or(true)
        || !main_window_has_valid_bounds(&main_win)
    {
        return None;
    }

    if !widget_w_dp.is_finite() || widget_w_dp <= 0.0 || !widget_h_dp.is_finite() || widget_h_dp <= 0.0 {
        return None;
    }

    #[cfg(target_os = "windows")]
    let (main_x, main_y, main_w, _main_h, wa_left, wa_top, wa_right, wa_bottom, scale) = {
        let (mx, my, mw, mh) = win32::window_rect_phys(&main_win)?;
        if mw <= 100 || mh <= 100 || mx <= -16000 || my <= -16000 {
            return None;
        }
        let (wl, wt, wr, wb) = win32::window_work_area_phys(&main_win)?;
        let sf = win32::window_dpi_scale(&main_win);
        (mx, my, mw, mh, wl, wt, wr, wb, sf)
    };

    #[cfg(not(target_os = "windows"))]
    let (main_x, main_y, main_w, _main_h, wa_left, wa_top, wa_right, wa_bottom, scale) = {
        let pos = main_win.outer_position().ok()?;
        let size = main_win.outer_size().ok()?;
        let mw = size.width as i32;
        let mh = size.height as i32;
        if mw <= 100 || mh <= 100 || pos.x <= -16000 || pos.y <= -16000 {
            return None;
        }
        let mon = main_win.current_monitor().ok().flatten()?;
        let wa = mon.work_area();
        let sf = main_win
            .scale_factor()
            .ok()
            .filter(|s| s.is_finite() && *s > 0.0)
            .unwrap_or(1.0);
        (
            pos.x,
            pos.y,
            mw,
            mh,
            wa.position.x,
            wa.position.y,
            wa.position.x + wa.size.width as i32,
            wa.position.y + wa.size.height as i32,
            sf,
        )
    };

    let gap_px = (8.0 * scale).round() as i32;
    let edge_pad_px = (8.0 * scale).round() as i32;
    let w_px = (widget_w_dp * scale).round() as i32;
    let max_avail_h_px = (wa_bottom - wa_top - edge_pad_px * 2).max(200);
    let h_px = ((widget_h_dp * scale).round() as i32)
        .max(180)
        .min(max_avail_h_px);
    let resolved_h_dp = (h_px as f64) / scale;

    let fits_left = (main_x - gap_px - w_px) >= (wa_left + edge_pad_px);
    let fits_right = (main_x + main_w + gap_px + w_px) <= (wa_right - edge_pad_px);

    let primary_side = if direction == "rtl" { "left" } else { "right" };
    let opposite_side = if primary_side == "left" { "right" } else { "left" };

    let chosen_side = if (primary_side == "left" && fits_left)
        || (primary_side == "right" && fits_right)
    {
        Some(primary_side)
    } else if (opposite_side == "left" && fits_left)
        || (opposite_side == "right" && fits_right)
    {
        Some(opposite_side)
    } else {
        None
    }?;

    let target_x = if chosen_side == "left" {
        main_x - gap_px - w_px
    } else {
        main_x + main_w + gap_px
    };

    let desired_offset_dp = (trigger_top_dp - 16.0).max(48.0);
    let desired_y = main_y + (desired_offset_dp * scale).round() as i32;
    let min_y = wa_top + edge_pad_px;
    let max_y = (wa_bottom - edge_pad_px - h_px).max(min_y);
    let target_y = desired_y.clamp(min_y, max_y);

    Some(TelemetryPlacement {
        side: chosen_side.to_string(),
        x_px: target_x,
        y_px: target_y,
        w_px,
        h_px,
        w_dp: widget_w_dp,
        h_dp: resolved_h_dp,
    })
}

fn apply_telemetry_popup_bounds(
    win: &WebviewWindow,
    state: &Arc<AppState>,
    x_px: i32,
    y_px: i32,
    w_px: i32,
    h_px: i32,
) {
    let unchanged = state
        .telemetry_geo
        .lock()
        .map(|g| g.last_bounds_phys == Some((x_px, y_px, w_px, h_px)))
        .unwrap_or(false);
    if unchanged {
        return;
    }
    if let Ok(mut geo) = state.telemetry_geo.lock() {
        geo.last_bounds_phys = Some((x_px, y_px, w_px, h_px));
    }
    #[cfg(target_os = "windows")]
    {
        win32::set_window_bounds_atomic(win, x_px, y_px, w_px, h_px);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = win.set_size(tauri::Size::Physical(tauri::PhysicalSize {
            width: w_px.max(1) as u32,
            height: h_px.max(1) as u32,
        }));
        let _ = win.set_position(tauri::Position::Physical(tauri::PhysicalPosition {
            x: x_px,
            y: y_px,
        }));
    }
}

fn hide_telemetry_popup(app: &AppHandle, state: &Arc<AppState>) {
    if let Ok(mut geo) = state.telemetry_geo.lock() {
        geo.open = false;
        geo.suspended_for_main = false;
        geo.last_bounds_phys = None;
    }
    if let Some(win) = app.get_webview_window("popup-telemetry") {
        let _ = win.hide();
    }
}

fn suspend_telemetry_popup_for_main(app: &AppHandle, state: &Arc<AppState>) {
    if let Ok(mut geo) = state.telemetry_geo.lock() {
        if geo.open {
            geo.suspended_for_main = true;
        }
        geo.open = false;
        geo.last_bounds_phys = None;
    }
    if let Some(win) = app.get_webview_window("popup-telemetry") {
        let _ = win.hide();
    }
}

fn reposition_telemetry_popup_for_main(app: &AppHandle, state: &Arc<AppState>) {
    let (is_open, direction, prev_side, w_dp, h_dp, trigger_top_dp) = {
        let Ok(geo) = state.telemetry_geo.lock() else {
            return;
        };
        (
            geo.open,
            geo.direction.clone(),
            geo.side.clone(),
            geo.widget_w_dp,
            geo.widget_h_dp,
            geo.trigger_top_dp,
        )
    };
    if !is_open {
        return;
    }

    let Some(main_win) = app.get_webview_window("main") else {
        return;
    };
    let is_min = main_win.is_minimized().unwrap_or(false) || {
        #[cfg(target_os = "windows")]
        {
            win32::is_iconic(&main_win)
        }
        #[cfg(not(target_os = "windows"))]
        {
            false
        }
    };
    let is_vis = main_win.is_visible().unwrap_or(true);
    let has_valid_bounds = main_window_has_valid_bounds(&main_win);
    if is_min || !is_vis || !has_valid_bounds {
        if is_min || !has_valid_bounds {
            if let Ok(mut geo) = state.telemetry_geo.lock() {
                geo.main_was_minimized = true;
            }
        }
        suspend_telemetry_popup_for_main(app, state);
        return;
    }

    let Some(placement) = compute_telemetry_popup_placement(
        app,
        &direction,
        if w_dp > 0.0 { w_dp } else { 264.0 },
        if h_dp > 0.0 { h_dp } else { 310.0 },
        if trigger_top_dp > 0.0 {
            trigger_top_dp
        } else {
            114.0
        },
    ) else {
        hide_telemetry_popup(app, state);
        let _ = main_win.emit("telemetry:action", json!({ "type": "fallbackDocked" }));
        return;
    };

    if placement.side != prev_side {
        if let Ok(mut geo) = state.telemetry_geo.lock() {
            geo.side = placement.side.clone();
        }
        if let Some(t_win) = app.get_webview_window("popup-telemetry") {
            let _ = t_win.emit(
                "telemetry:side-changed",
                json!({ "side": placement.side }),
            );
        }
        let _ = main_win.emit(
            "telemetry:action",
            json!({ "type": "sideChanged", "side": placement.side }),
        );
    }

    if let Some(t_win) = app.get_webview_window("popup-telemetry") {
        apply_telemetry_popup_bounds(
            &t_win,
            state,
            placement.x_px,
            placement.y_px,
            placement.w_px,
            placement.h_px,
        );
        if !t_win.is_visible().unwrap_or(false) {
            let _ = t_win.show();
            #[cfg(target_os = "windows")]
            win32::place_above_noactivate(&t_win);
        }
    }
}

fn sync_telemetry_popup_on_main_geometry_change(app: &AppHandle, state: &Arc<AppState>) {
    let Some(main_win) = app.get_webview_window("main") else {
        return;
    };
    let is_min = main_win.is_minimized().unwrap_or(false) || {
        #[cfg(target_os = "windows")]
        {
            win32::is_iconic(&main_win)
        }
        #[cfg(not(target_os = "windows"))]
        {
            false
        }
    };
    let is_vis = main_win.is_visible().unwrap_or(true);
    let has_valid_bounds = main_window_has_valid_bounds(&main_win);

    if is_min || !is_vis || !has_valid_bounds {
        if is_min || !has_valid_bounds {
            if let Ok(mut geo) = state.telemetry_geo.lock() {
                geo.main_was_minimized = true;
            }
        }
        suspend_telemetry_popup_for_main(app, state);
        return;
    }

    let is_max = main_win.is_maximized().unwrap_or(false);
    let is_fs = main_win.is_fullscreen().unwrap_or(false);
    if is_max || is_fs {
        let was_active = state
            .telemetry_geo
            .lock()
            .map(|mut g| {
                let active = g.open || g.suspended_for_main;
                g.main_was_minimized = false;
                active
            })
            .unwrap_or(false);
        hide_telemetry_popup(app, state);
        if was_active {
            let _ = main_win.emit("telemetry:action", json!({ "type": "fallbackDocked" }));
        }
        return;
    }

    let (was_minimized, was_suspended) = state
        .telemetry_geo
        .lock()
        .map(|mut geo| {
            let wm = geo.main_was_minimized;
            let ws = geo.suspended_for_main;
            geo.main_was_minimized = false;
            if ws {
                geo.suspended_for_main = false;
                geo.open = true;
            }
            (wm, ws)
        })
        .unwrap_or((false, false));

    reposition_telemetry_popup_for_main(app, state);

    if was_minimized || was_suspended {
        let _ = main_win.emit("telemetry:action", json!({ "type": "resync" }));
    }
}

static TELEMETRY_BUILD_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();

#[tauri::command]
async fn telemetry_window_open(
    app: AppHandle,
    direction: String,
    widget_width: f64,
    widget_height: f64,
    trigger_top: f64,
) -> Result<Value, String> {
    let state = app.state::<Arc<AppState>>().inner().clone();
    let w_dp = if widget_width.is_finite() && widget_width > 120.0 {
        widget_width
    } else {
        264.0
    };
    let existing_open_h = if app.get_webview_window("popup-telemetry").is_some() {
        let snap_open = state
            .telemetry_snapshot
            .lock()
            .ok()
            .and_then(|g| g.get("open").and_then(|v| v.as_bool()))
            .unwrap_or(false);
        if snap_open {
            state
                .telemetry_geo
                .lock()
                .ok()
                .map(|g| g.widget_h_dp)
                .filter(|h| h.is_finite() && *h > 120.0)
        } else {
            None
        }
    } else {
        None
    };
    let h_dp = existing_open_h.unwrap_or_else(|| {
        if widget_height.is_finite() && widget_height > 120.0 {
            widget_height
        } else {
            310.0
        }
    });
    let top_dp = if trigger_top.is_finite() && trigger_top > 0.0 {
        trigger_top
    } else {
        114.0
    };

    let Some(placement) = compute_telemetry_popup_placement(&app, &direction, w_dp, h_dp, top_dp)
    else {
        hide_telemetry_popup(&app, &state);
        return Ok(json!({ "ok": false, "side": Value::Null }));
    };

    if let Ok(mut geo) = state.telemetry_geo.lock() {
        geo.open = true;
        geo.suspended_for_main = false;
        geo.main_was_minimized = false;
        geo.direction = direction.clone();
        geo.side = placement.side.clone();
        geo.widget_w_dp = placement.w_dp;
        geo.widget_h_dp = placement.h_dp;
        geo.trigger_top_dp = top_dp;
    }

    let _build_guard = TELEMETRY_BUILD_LOCK
        .get_or_init(|| tokio::sync::Mutex::new(()))
        .lock()
        .await;

    let still_requested = state
        .telemetry_geo
        .lock()
        .map(|g| g.open)
        .unwrap_or(false);
    if !still_requested {
        return Ok(json!({ "ok": false, "side": Value::Null }));
    }

    let Some(placement) = compute_telemetry_popup_placement(&app, &direction, w_dp, h_dp, top_dp)
    else {
        hide_telemetry_popup(&app, &state);
        return Ok(json!({ "ok": false, "side": Value::Null }));
    };

    if let Some(existing) = app.get_webview_window("popup-telemetry") {
        apply_telemetry_popup_bounds(
            &existing,
            &state,
            placement.x_px,
            placement.y_px,
            placement.w_px,
            placement.h_px,
        );
        let _ = existing.emit(
            "telemetry:side-changed",
            json!({ "side": placement.side }),
        );
        if !existing.is_visible().unwrap_or(false) {
            let _ = existing.show();
        }
        #[cfg(target_os = "windows")]
        win32::place_above_noactivate(&existing);
        return Ok(json!({ "ok": true, "side": placement.side }));
    }

    #[cfg(target_os = "windows")]
    let scale = app
        .get_webview_window("main")
        .map(|mw| win32::window_dpi_scale(&mw))
        .unwrap_or(1.0);
    #[cfg(not(target_os = "windows"))]
    let scale = app
        .get_webview_window("main")
        .and_then(|mw| mw.scale_factor().ok())
        .filter(|s| s.is_finite() && *s > 0.0)
        .unwrap_or(1.0);

    let win = WebviewWindowBuilder::new(
        &app,
        "popup-telemetry",
        WebviewUrl::App("index.html?popup=telemetry".into()),
    )
    .title("FluxGet Telemetry")
    .inner_size(placement.w_dp, placement.h_dp)
    .position((placement.x_px as f64) / scale, (placement.y_px as f64) / scale)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .resizable(false)
    .skip_taskbar(true)
    .visible(false)
    .focused(false)
    .build()
    .map_err(|e| e.to_string())?;

    let still_open_after_build = state
        .telemetry_geo
        .lock()
        .map(|g| g.open)
        .unwrap_or(false);
    if !still_open_after_build {
        let _ = win.hide();
        return Ok(json!({ "ok": false, "side": Value::Null }));
    }

    apply_telemetry_popup_bounds(
        &win,
        &state,
        placement.x_px,
        placement.y_px,
        placement.w_px,
        placement.h_px,
    );

    let win_fallback = win.clone();
    let state_fallback = state.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(260)).await;
        let still_open = state_fallback
            .telemetry_geo
            .lock()
            .map(|g| g.open)
            .unwrap_or(false);
        if still_open && !win_fallback.is_visible().unwrap_or(true) {
            let _ = win_fallback.show();
            #[cfg(target_os = "windows")]
            win32::place_above_noactivate(&win_fallback);
        }
    });

    Ok(json!({ "ok": true, "side": placement.side }))
}

#[tauri::command]
async fn telemetry_window_close(app: AppHandle) -> Result<bool, String> {
    let state = app.state::<Arc<AppState>>().inner().clone();
    hide_telemetry_popup(&app, &state);
    Ok(true)
}

#[tauri::command]
async fn telemetry_window_ready(app: AppHandle) -> Result<bool, String> {
    let state = app.state::<Arc<AppState>>().inner().clone();
    let is_open = state
        .telemetry_geo
        .lock()
        .map(|g| g.open)
        .unwrap_or(false);
    if !is_open {
        return Ok(false);
    }
    if let Some(win) = app.get_webview_window("popup-telemetry") {
        reposition_telemetry_popup_for_main(&app, &state);
        if !win.is_visible().unwrap_or(false) {
            let _ = win.show();
        }
        #[cfg(target_os = "windows")]
        win32::place_above_noactivate(&win);
        return Ok(true);
    }
    Ok(false)
}

#[tauri::command]
async fn telemetry_window_resize(app: AppHandle, height: f64) -> Result<bool, String> {
    let state = app.state::<Arc<AppState>>().inner().clone();
    if !height.is_finite() || height < 120.0 {
        return Ok(false);
    }
    if let Ok(mut geo) = state.telemetry_geo.lock() {
        if !geo.open {
            return Ok(false);
        }
        if (geo.widget_h_dp - height).abs() < 1.0 {
            return Ok(true);
        }
        geo.widget_h_dp = height;
    }
    reposition_telemetry_popup_for_main(&app, &state);
    Ok(true)
}

#[tauri::command]
async fn telemetry_window_set_snapshot(app: AppHandle, snapshot: Value) -> Result<bool, String> {
    let state = app.state::<Arc<AppState>>().inner().clone();
    if let Ok(mut guard) = state.telemetry_snapshot.lock() {
        *guard = snapshot.clone();
    }
    if let Some(win) = app.get_webview_window("popup-telemetry") {
        let _ = win.emit("telemetry:snapshot", snapshot);
    }
    Ok(true)
}

#[tauri::command]
fn telemetry_window_get_snapshot(state: TauriState<'_, Arc<AppState>>) -> Value {
    let mut val = state
        .telemetry_snapshot
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| json!({ "open": false }));
    if let Some(obj) = val.as_object_mut() {
        if let Ok(geo) = state.telemetry_geo.lock() {
            if !geo.side.is_empty() {
                obj.insert("wingSide".to_string(), json!(geo.side));
            }
        }
    }
    val
}

#[tauri::command]
async fn telemetry_window_send_action(app: AppHandle, action: Value) -> Result<bool, String> {
    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.emit("telemetry:action", action);
        return Ok(true);
    }
    Ok(false)
}

fn resolve_mini_popup_monitor(
    app: &AppHandle,
    win: &WebviewWindow,
    target_point: Option<(i32, i32)>,
) -> Option<Monitor> {
    if let Some((px, py)) = target_point {
        if let Ok(monitors) = app.available_monitors() {
            let mut best: Option<(i64, Monitor)> = None;
            for mon in monitors {
                let mp = mon.position();
                let ms = mon.size();
                let mx = mp.x;
                let my = mp.y;
                let mw = ms.width as i32;
                let mh = ms.height as i32;
                if px >= mx && px < mx + mw && py >= my && py < my + mh {
                    return Some(mon);
                }
                let wa = mon.work_area();
                let wx = wa.position.x;
                let wy = wa.position.y;
                let ww = wa.size.width as i32;
                let wh = wa.size.height as i32;
                let clamped_x = px.clamp(wx, (wx + ww).max(wx));
                let clamped_y = py.clamp(wy, (wy + wh).max(wy));
                let dx = (px - clamped_x) as i64;
                let dy = (py - clamped_y) as i64;
                let dist_sq = dx * dx + dy * dy;
                if best.as_ref().map(|(d, _)| dist_sq < *d).unwrap_or(true) {
                    best = Some((dist_sq, mon));
                }
            }
            if let Some((_, mon)) = best {
                return Some(mon);
            }
        }
    }

    win.current_monitor()
        .ok()
        .flatten()
        .or_else(|| {
            app.get_webview_window("main")
                .and_then(|m| m.current_monitor().ok().flatten())
        })
        .or_else(|| app.primary_monitor().ok().flatten())
}

fn monitor_work_area_rect(mon: Option<&Monitor>) -> Option<(i32, i32, i32, i32, f64)> {
    if let Some(m) = mon {
        let sf = m.scale_factor().max(1.0);
        let wa = m.work_area();
        return Some((
            wa.position.x,
            wa.position.y,
            wa.size.width as i32,
            wa.size.height as i32,
            sf,
        ));
    }
    #[cfg(target_os = "windows")]
    {
        if let Some((x, y, w, h)) = win32::spi_work_area() {
            return Some((x, y, w, h, 1.0));
        }
    }
    None
}

fn mini_envelope_work_area_bounds(
    wa_x: i32,
    wa_y: i32,
    wa_w: i32,
    wa_h: i32,
    sf: f64,
    w_px: i32,
    h_px: i32,
    is_minimized: bool,
) -> (i32, i32, i32, i32) {
    let min_x = wa_x;
    let max_x = (wa_x + wa_w - w_px).max(min_x);
    if !is_minimized {
        let min_y = wa_y;
        let max_y = (wa_y + wa_h - h_px).max(min_y);
        (min_x, max_x, min_y, max_y)
    } else {
        let vert_pad = (6.0 * sf).round() as i32;
        let widget_top_in_win =
            h_px - ((MINI_WIDGET_BOTTOM_INSET_DP + MINI_WIDGET_SIZE_DP) * sf).round() as i32;
        let widget_bot_in_win =
            h_px - (MINI_WIDGET_BOTTOM_INSET_DP * sf).round() as i32;
        let min_y = wa_y + vert_pad - widget_top_in_win;
        let max_y = (wa_y + wa_h - vert_pad - widget_bot_in_win).max(min_y);
        (min_x, max_x, min_y, max_y)
    }
}

fn mini_visual_widget_rel_bounds(
    state: &AppState,
    w_px: i32,
    h_px: i32,
    sf: f64,
    snapped_left: bool,
) -> (i32, i32, i32, i32) {
    let hit_rect = state.mini_hit_state.lock().ok().and_then(|s| s.hit_rect);
    if let Some((l, t, r, b)) = hit_rect.and_then(|hr| hr.get_scaled_bounds(sf, 0)) {
        let lw = (r - l).max(1);
        let lh = (b - t).max(1);
        // Only treat hit rect as widget rect when compact (~<= 80dp square)
        let max_widget_px = (80.0 * sf).round() as i32;
        if lw <= max_widget_px && lh <= max_widget_px {
            return (l, t, r, b);
        }
    }
    let widget_px = (MINI_WIDGET_SIZE_DP * sf).round() as i32;
    let edge_inset = (MINI_WIDGET_EDGE_INSET_DP * sf).round() as i32;
    let bottom_inset = (MINI_WIDGET_BOTTOM_INSET_DP * sf).round() as i32;
    let left = if snapped_left {
        edge_inset
    } else {
        (w_px - edge_inset - widget_px).max(0)
    };
    let top = (h_px - bottom_inset - widget_px).max(0);
    (left, top, left + widget_px, top + widget_px)
}

fn clamp_mini_popup_to_work_area(
    app: &AppHandle,
    state: &Arc<AppState>,
    win: &WebviewWindow,
) -> bool {
    let Ok(pos) = win.outer_position() else {
        return false;
    };
    let pos_x = pos.x;
    let pos_y = pos.y;
    let (w_px, h_px) = win
        .outer_size()
        .ok()
        .map(|s| (s.width as i32, s.height as i32))
        .filter(|&(w, h)| w > 0 && h > 0)
        .unwrap_or((MINI_ENVELOPE_WIDTH as i32, MINI_ENVELOPE_HEIGHT as i32));

    let mon_opt = resolve_mini_popup_monitor(
        app,
        win,
        Some((pos_x + w_px / 2, pos_y + h_px / 2)),
    );
    let Some((wa_x, wa_y, wa_w, wa_h, sf)) = monitor_work_area_rect(mon_opt.as_ref()) else {
        return false;
    };

    let is_minimized = state.mini_is_minimized.load(Ordering::Acquire);
    let (min_x, max_x, min_y, max_y) =
        mini_envelope_work_area_bounds(wa_x, wa_y, wa_w, wa_h, sf, w_px, h_px, is_minimized);
    let clamped_x = pos_x.clamp(min_x, max_x);
    let clamped_y = pos_y.clamp(min_y, max_y);

    let moved = clamped_x != pos_x || clamped_y != pos_y;
    if let Ok(mut geo) = state.mini_popup_geo.lock() {
        geo.last_rect_phys = Some((clamped_x, clamped_y, w_px, h_px));
        if moved {
            geo.programmatic_pos_phys = Some((clamped_x, clamped_y));
        }
    }
    if moved {
        move_mini_window_pos_only(win, clamped_x, clamped_y);
    }
    moved
}

fn reset_mini_hit_test(state: &Arc<AppState>) {
    if let Ok(mut hit) = state.mini_hit_state.lock() {
        hit.hit_rect = None;
        hit.is_minimized = false;
        hit.is_dragging = false;
        hit.ignoring_cursor = None;
    }
}

fn resolve_default_popup_monitor(app: &AppHandle, anchor_point: Option<(i32, i32)>) -> Option<Monitor> {
    if let Some((px, py)) = anchor_point {
        if let Ok(monitors) = app.available_monitors() {
            let mut best: Option<(i64, Monitor)> = None;
            for mon in monitors {
                let mp = mon.position();
                let ms = mon.size();
                let mx = mp.x;
                let my = mp.y;
                let mw = ms.width as i32;
                let mh = ms.height as i32;
                if px >= mx && px < mx + mw && py >= my && py < my + mh {
                    return Some(mon);
                }
                let wa = mon.work_area();
                let wx = wa.position.x;
                let wy = wa.position.y;
                let ww = wa.size.width as i32;
                let wh = wa.size.height as i32;
                let clamped_x = px.clamp(wx, (wx + ww).max(wx));
                let clamped_y = py.clamp(wy, (wy + wh).max(wy));
                let dx = (px - clamped_x) as i64;
                let dy = (py - clamped_y) as i64;
                let dist_sq = dx * dx + dy * dy;
                if best.as_ref().map(|(d, _)| dist_sq < *d).unwrap_or(true) {
                    best = Some((dist_sq, mon));
                }
            }
            if let Some((_, mon)) = best {
                return Some(mon);
            }
        }
    }
    app.get_webview_window("main")
        .and_then(|m| m.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten())
}

fn compute_target_mini_popup_rect(
    app: &AppHandle,
    state: &Arc<AppState>,
    win_opt: Option<&WebviewWindow>,
    is_reopen: bool,
) -> Option<(i32, i32, i32, i32, f64, f64, f64)> {
    let live_pos = win_opt.and_then(|win| win.outer_position().ok().map(|p| (p.x, p.y)));
    let live_size = win_opt.and_then(|win| {
        win.outer_size()
            .ok()
            .map(|s| (s.width as i32, s.height as i32))
    });
    let (user_moved, saved_rect, snapped_left, is_minimized) = state
        .mini_popup_geo
        .lock()
        .map(|g| (g.user_moved, g.last_rect_phys, g.snapped_left, g.is_minimized))
        .unwrap_or((false, None, false, false));

    let prev_rect = if is_reopen {
        saved_rect.or_else(|| {
            live_pos
                .zip(live_size)
                .map(|((x, y), (cw, ch))| (x, y, cw, ch))
        })
    } else {
        live_pos
            .zip(live_size)
            .map(|((x, y), (cw, ch))| (x, y, cw, ch))
            .or(saved_rect)
    };

    let anchor_point = if user_moved {
        prev_rect.map(|(x, y, cw, ch)| (x + cw / 2, y + ch / 2))
    } else {
        None
    };

    let mon_opt = match win_opt {
        Some(win) => resolve_mini_popup_monitor(app, win, anchor_point),
        None => resolve_default_popup_monitor(app, anchor_point),
    };
    let (wa_x, wa_y, wa_w, wa_h, sf) = monitor_work_area_rect(mon_opt.as_ref())?;

    let max_logical_w = ((wa_w.max(64)) as f64) / sf;
    let max_logical_h = ((wa_h.max(64)) as f64) / sf;
    let env_w = MINI_ENVELOPE_WIDTH.min(max_logical_w);
    let env_h = MINI_ENVELOPE_HEIGHT.min(max_logical_h);

    let target_w_px = (env_w * sf).round() as i32;
    let target_h_px = (env_h * sf).round() as i32;

    let (min_x, max_x, min_y, max_y) = mini_envelope_work_area_bounds(
        wa_x,
        wa_y,
        wa_w,
        wa_h,
        sf,
        target_w_px,
        target_h_px,
        is_minimized,
    );

    let (nx_px, ny_px) = if user_moved {
        if let Some((_cur_x, cur_y, _, _)) = prev_rect {
            let aligned_x = if snapped_left { min_x } else { max_x };
            (aligned_x.clamp(min_x, max_x), cur_y.clamp(min_y, max_y))
        } else {
            (max_x, (wa_y + wa_h - target_h_px).clamp(min_y, max_y))
        }
    } else {
        (max_x, (wa_y + wa_h - target_h_px).clamp(min_y, max_y))
    };

    Some((nx_px, ny_px, target_w_px, target_h_px, env_w, env_h, sf))
}

fn place_mini_popup(
    app: &AppHandle,
    state: &Arc<AppState>,
    win: &WebviewWindow,
    is_reopen: bool,
) {
    let Some((nx_px, ny_px, target_w_px, target_h_px, _, _, _)) =
        compute_target_mini_popup_rect(app, state, Some(win), is_reopen)
    else {
        return;
    };

    if let Ok(mut geo) = state.mini_popup_geo.lock() {
        geo.programmatic_pos_phys = Some((nx_px, ny_px));
        geo.last_rect_phys = Some((nx_px, ny_px, target_w_px, target_h_px));
        geo.last_applied_bounds_phys = Some((nx_px, ny_px, target_w_px, target_h_px));
    }

    // Never resize the static max-envelope window; position only with SWP_NOSIZE.
    move_mini_window_pos_only(win, nx_px, ny_px);
}

#[tauri::command]
async fn mini_window_set_snapshot(
    app: AppHandle,
    snapshot: Value,
) -> Result<bool, String> {
    let state = app.state::<Arc<AppState>>().inner().clone();
    state.mini_snapshot_initialized.store(true, Ordering::Relaxed);
    if let Ok(mut guard) = state.mini_snapshot.lock() {
        *guard = snapshot.clone();
    }

    let is_open = snapshot
        .get("open")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    if !is_open {
        MINI_CUSTOM_DRAG_ACTIVE.store(false, Ordering::Release);
        MINI_GLIDE_ACTIVE.store(false, Ordering::Release);
        state.mini_is_minimized.store(false, Ordering::Release);
        if let Ok(mut geo) = state.mini_popup_geo.lock() {
            geo.is_minimized = false;
            geo.last_applied_bounds_phys = None;
        }
        hide_mini_dismiss_overlay(&app);
        reset_mini_hit_test(&state);
        if let Some(existing) = app.get_webview_window("popup-mini") {
            let _ = existing.set_ignore_cursor_events(false);
            let _ = existing.emit("mini:snapshot", snapshot);
            let _ = existing.hide();
        }
        return Ok(true);
    }

    let initial_collapsed = snapshot
        .get("initialCollapsed")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    if let Some(existing) = app.get_webview_window("popup-mini") {
        let was_visible = existing.is_visible().unwrap_or(false);
        if !was_visible {
            state.mini_is_minimized.store(initial_collapsed, Ordering::Release);
            let snapped_left = state
                .mini_popup_geo
                .lock()
                .map(|mut geo| {
                    geo.is_minimized = initial_collapsed;
                    geo.last_applied_bounds_phys = None;
                    geo.snapped_left
                })
                .unwrap_or(false);
            if let Ok(mut hit) = state.mini_hit_state.lock() {
                hit.hit_rect = None;
                hit.is_minimized = initial_collapsed;
                hit.snap_side = if snapped_left {
                    "left".to_string()
                } else {
                    "right".to_string()
                };
                hit.is_dragging = false;
                hit.ignoring_cursor = None;
            }
            place_mini_popup(&app, &state, &existing, true);
        }
        let _ = existing.emit("mini:snapshot", snapshot);
        #[cfg(target_os = "windows")]
        {
            ensure_mini_hit_poller(&app, &state);
            evaluate_mini_click_through(&app, &state);
        }
        if !was_visible {
            let app_fallback = app.clone();
            let win_fallback = existing.clone();
            let state_fallback = state.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(180)).await;
                let still_open = state_fallback
                    .mini_snapshot
                    .lock()
                    .ok()
                    .and_then(|g| g.get("open").and_then(|v| v.as_bool()))
                    .unwrap_or(false);
                if still_open && !win_fallback.is_visible().unwrap_or(true) {
                    let _ = win_fallback.unminimize();
                    let _ = win_fallback.show();
                    let _ = win_fallback.set_focus();
                    #[cfg(target_os = "windows")]
                    {
                        ensure_mini_hit_poller(&app_fallback, &state_fallback);
                        evaluate_mini_click_through(&app_fallback, &state_fallback);
                    }
                }
            });
        }
        return Ok(true);
    }

    let pre_rect = compute_target_mini_popup_rect(&app, &state, None, true);
    let (init_w, init_h) = pre_rect
        .map(|(_, _, _, _, cw, ch, _)| (cw, ch))
        .unwrap_or((MINI_ENVELOPE_WIDTH, MINI_ENVELOPE_HEIGHT));

    let mut builder =
        WebviewWindowBuilder::new(&app, "popup-mini", WebviewUrl::App("index.html?popup=mini".into()))
            .title("FluxGet")
            .inner_size(init_w, init_h)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .resizable(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .visible(false)
            .focused(true);

    state.mini_is_minimized.store(initial_collapsed, Ordering::Release);
    let snapped_left = state
        .mini_popup_geo
        .lock()
        .map(|mut geo| {
            geo.is_minimized = initial_collapsed;
            geo.last_applied_bounds_phys = None;
            geo.snapped_left
        })
        .unwrap_or(false);
    if let Ok(mut hit) = state.mini_hit_state.lock() {
        hit.hit_rect = None;
        hit.is_minimized = initial_collapsed;
        hit.snap_side = if snapped_left {
            "left".to_string()
        } else {
            "right".to_string()
        };
        hit.is_dragging = false;
        hit.ignoring_cursor = None;
    }

    if let Some((nx_px, ny_px, target_w_px, target_h_px, _, _, sf)) = pre_rect {
        builder = builder.position((nx_px as f64) / sf, (ny_px as f64) / sf);
        if let Ok(mut geo) = state.mini_popup_geo.lock() {
            geo.programmatic_pos_phys = Some((nx_px, ny_px));
            geo.last_rect_phys = Some((nx_px, ny_px, target_w_px, target_h_px));
        }
    }

    let win = builder.build().map_err(|e| e.to_string())?;
    place_mini_popup(&app, &state, &win, true);
    #[cfg(target_os = "windows")]
    ensure_mini_hit_poller(&app, &state);

    let app_fallback = app.clone();
    let win_fallback = win.clone();
    let state_fallback = state.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        let still_open = state_fallback
            .mini_snapshot
            .lock()
            .ok()
            .and_then(|g| g.get("open").and_then(|v| v.as_bool()))
            .unwrap_or(false);
        if still_open && !win_fallback.is_visible().unwrap_or(true) {
            let _ = win_fallback.unminimize();
            let _ = win_fallback.show();
            let _ = win_fallback.set_focus();
            #[cfg(target_os = "windows")]
            {
                ensure_mini_hit_poller(&app_fallback, &state_fallback);
                evaluate_mini_click_through(&app_fallback, &state_fallback);
            }
        }
    });

    Ok(true)
}

#[tauri::command]
fn mini_window_get_snapshot(state: TauriState<'_, Arc<AppState>>) -> Value {
    state
        .mini_snapshot
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| json!({ "open": false }))
}

#[tauri::command]
async fn mini_window_get_active_state(app: AppHandle) -> Value {
    let state = app.state::<Arc<AppState>>().inner().clone();
    let current = state
        .mini_snapshot
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| json!({ "open": false }));
    if current.get("open").and_then(|v| v.as_bool()).unwrap_or(false)
        || state.mini_snapshot_initialized.load(Ordering::Relaxed)
    {
        return current;
    }

    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.emit("mini:action", json!({ "type": "requestSync" }));
    }

    if let Ok(guard) = state.store_data.lock() {
        if let Some(tasks) = guard.get("DownloadTask") {
            let active_tasks: Vec<Value> = tasks
                .iter()
                .filter(|t| {
                    matches!(
                        t.get("status").and_then(|s| s.as_str()),
                        Some("downloading" | "merging" | "queued" | "paused" | "error" | "error_410")
                    )
                })
                .cloned()
                .collect();
            if let Some(focused) = active_tasks.last() {
                let focused_id = focused
                    .get("_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                return json!({
                    "open": true,
                    "phase": "progress",
                    "focusedTaskId": focused_id,
                    "progressTasks": active_tasks,
                });
            }
        }
    }
    current
}

#[tauri::command]
async fn mini_window_ready(app: AppHandle) -> Result<bool, String> {
    let state = app.state::<Arc<AppState>>().inner().clone();
    let is_open = state
        .mini_snapshot
        .lock()
        .ok()
        .and_then(|g| g.get("open").and_then(|v| v.as_bool()))
        .unwrap_or(false);

    if !is_open {
        return Ok(false);
    }

    if let Some(win) = app.get_webview_window("popup-mini") {
        if !win.is_visible().unwrap_or(false) {
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_focus();
        }
        #[cfg(target_os = "windows")]
        {
            ensure_mini_hit_poller(&app, &state);
            evaluate_mini_click_through(&app, &state);
        }
        return Ok(true);
    }
    Ok(false)
}

#[tauri::command]
async fn mini_window_set_minimized(app: AppHandle, minimized: bool) -> bool {
    let state = app.state::<Arc<AppState>>().inner().clone();
    MINI_CUSTOM_DRAG_ACTIVE.store(false, Ordering::Release);
    state.mini_is_minimized.store(minimized, Ordering::Release);
    if let Ok(mut geo) = state.mini_popup_geo.lock() {
        geo.is_minimized = minimized;
    }
    if let Ok(mut hit) = state.mini_hit_state.lock() {
        hit.is_minimized = minimized;
    }
    let app_m = app.clone();
    let _ = app.run_on_main_thread(move || {
        if !minimized {
            MINI_GLIDE_ACTIVE.store(false, Ordering::Release);
            hide_mini_dismiss_overlay(&app_m);
        }
        if let Some(win) = app_m.get_webview_window("popup-mini") {
            if !minimized {
                let _ = clamp_mini_popup_to_work_area(&app_m, &state, &win);
            } else {
                let _ = enforce_minimized_edge_for_win(&app_m, &state, &win);
            }
        }
        #[cfg(target_os = "windows")]
        evaluate_mini_click_through(&app_m, &state);
    });
    true
}

#[tauri::command]
fn mini_window_get_snap_side(state: TauriState<'_, Arc<AppState>>) -> &'static str {
    let snapped_left = state
        .mini_popup_geo
        .lock()
        .map(|g| g.snapped_left)
        .unwrap_or(false);
    if snapped_left {
        "left"
    } else {
        "right"
    }
}

#[tauri::command]
async fn mini_window_clamp_bounds(app: AppHandle) -> Result<bool, String> {
    let state = app.state::<Arc<AppState>>().inner().clone();
    if let Some(win) = app.get_webview_window("popup-mini") {
        return Ok(clamp_mini_popup_to_work_area(&app, &state, &win));
    }
    Ok(false)
}

#[tauri::command]
async fn set_mini_window_hit_rect(
    app: AppHandle,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> bool {
    let state = app.state::<Arc<AppState>>().inner().clone();
    if let Ok(mut s) = state.mini_hit_state.lock() {
        if x.is_finite()
            && y.is_finite()
            && width.is_finite()
            && height.is_finite()
            && width > 0.0
            && height > 0.0
        {
            s.hit_rect = Some(crate::state::LogicalRect {
                x: x.max(0.0),
                y: y.max(0.0),
                width,
                height,
            });
        } else {
            s.hit_rect = None;
        }
    }
    #[cfg(target_os = "windows")]
    {
        let app_m = app.clone();
        let _ = app.run_on_main_thread(move || {
            ensure_mini_hit_poller(&app_m, &state);
            evaluate_mini_click_through(&app_m, &state);
        });
    }
    #[cfg(not(target_os = "windows"))]
    let _ = app;
    true
}

#[tauri::command]
async fn set_mini_window_widget_state(
    app: AppHandle,
    is_minimized: bool,
    snap_side: String,
) -> bool {
    let state = app.state::<Arc<AppState>>().inner().clone();
    if let Ok(mut s) = state.mini_hit_state.lock() {
        s.is_minimized = is_minimized;
        s.snap_side = if snap_side == "left" {
            "left".to_string()
        } else {
            "right".to_string()
        };
    }
    #[cfg(target_os = "windows")]
    {
        let app_m = app.clone();
        let _ = app.run_on_main_thread(move || {
            ensure_mini_hit_poller(&app_m, &state);
            evaluate_mini_click_through(&app_m, &state);
        });
    }
    #[cfg(not(target_os = "windows"))]
    let _ = app;
    true
}

#[tauri::command]
async fn set_mini_window_dragging(app: AppHandle, dragging: bool) -> bool {
    let state = app.state::<Arc<AppState>>().inner().clone();
    if let Ok(mut s) = state.mini_hit_state.lock() {
        s.is_dragging = dragging;
    }
    #[cfg(target_os = "windows")]
    {
        let app_m = app.clone();
        let _ = app.run_on_main_thread(move || {
            ensure_mini_hit_poller(&app_m, &state);
            evaluate_mini_click_through(&app_m, &state);
        });
    }
    #[cfg(not(target_os = "windows"))]
    let _ = app;
    true
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
struct SavedMiniPos {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    #[serde(default)]
    snapped_left: bool,
}

fn mini_pos_file_path(app: &AppHandle) -> PathBuf {
    let dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| resolve_fluxget_config_dir());
    dir.join("mini_widget_pos.json")
}

fn load_saved_mini_pos(app_data_dir: &Path) -> Option<SavedMiniPos> {
    let raw = std::fs::read_to_string(app_data_dir.join("mini_widget_pos.json")).ok()?;
    serde_json::from_str::<SavedMiniPos>(&raw).ok()
}

fn save_mini_pos(app: &AppHandle, x: i32, y: i32, w: i32, h: i32, snapped_left: bool) {
    let path = mini_pos_file_path(app);
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let payload = SavedMiniPos {
        x,
        y,
        width: w,
        height: h,
        snapped_left,
    };
    if let Ok(raw) = serde_json::to_string(&payload) {
        let _ = std::fs::write(path, raw);
    }
}

static MINI_CUSTOM_DRAG_ACTIVE: AtomicBool = AtomicBool::new(false);
static MINI_GLIDE_ACTIVE: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Debug, Default)]
struct MiniDragRuntimeState {
    active: bool,
    prepared: bool,
    cursor_offset_x: i32,
    cursor_offset_y: i32,
    current_win_x: i32,
    current_win_y: i32,
    win_w: i32,
    win_h: i32,
    last_in_range: bool,
    last_overlay_rect: Option<(i32, i32, i32, i32)>,
}

static MINI_DRAG_STATE: OnceLock<Mutex<MiniDragRuntimeState>> = OnceLock::new();

fn mini_drag_state() -> &'static Mutex<MiniDragRuntimeState> {
    MINI_DRAG_STATE.get_or_init(|| Mutex::new(MiniDragRuntimeState::default()))
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct MiniDismissOverlayPayload {
    visible: bool,
    in_range: bool,
    dist_dp: f64,
}

static MINI_DISMISS_OVERLAY_STATE: OnceLock<Mutex<MiniDismissOverlayPayload>> = OnceLock::new();

fn mini_dismiss_overlay_state() -> &'static Mutex<MiniDismissOverlayPayload> {
    MINI_DISMISS_OVERLAY_STATE.get_or_init(|| {
        Mutex::new(MiniDismissOverlayPayload {
            visible: false,
            in_range: false,
            dist_dp: 9999.0,
        })
    })
}

fn current_cursor_phys() -> Option<(i32, i32, bool)> {
    #[cfg(target_os = "windows")]
    {
        win32::cursor_pos_and_lbutton()
    }
    #[cfg(not(target_os = "windows"))]
    {
        None
    }
}

fn bring_window_to_top_noactivate(win: &WebviewWindow) {
    #[cfg(target_os = "windows")]
    win32::bring_window_to_top_noactivate(win);
    #[cfg(not(target_os = "windows"))]
    let _ = win;
}

fn move_mini_window_phys(win: &WebviewWindow, x: i32, y: i32, w: i32, h: i32) {
    #[cfg(target_os = "windows")]
    {
        if win32::set_window_bounds_atomic(win, x, y, w, h) {
            return;
        }
    }
    let _ = (w, h);
    let _ = win.set_position(PhysicalPosition::new(x, y));
}

fn move_mini_window_pos_only(win: &WebviewWindow, x: i32, y: i32) {
    #[cfg(target_os = "windows")]
    {
        if win32::set_window_pos_only(win, x, y) {
            return;
        }
    }
    let _ = win.set_position(PhysicalPosition::new(x, y));
}

static MINI_DISMISS_BUILD_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();

async fn ensure_mini_dismiss_overlay(app: &AppHandle) -> Option<WebviewWindow> {
    if let Some(win) = app.get_webview_window("popup-mini-dismiss") {
        let app_main = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(w) = app_main.get_webview_window("popup-mini-dismiss") {
                let _ = w.set_ignore_cursor_events(true);
            }
        });
        return Some(win);
    }
    let _guard = MINI_DISMISS_BUILD_LOCK
        .get_or_init(|| tokio::sync::Mutex::new(()))
        .lock()
        .await;
    if let Some(win) = app.get_webview_window("popup-mini-dismiss") {
        let app_main = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(w) = app_main.get_webview_window("popup-mini-dismiss") {
                let _ = w.set_ignore_cursor_events(true);
            }
        });
        return Some(win);
    }
    let builder = WebviewWindowBuilder::new(
        app,
        "popup-mini-dismiss",
        WebviewUrl::App("index.html?popup=mini-dismiss".into()),
    )
    .title("FluxGet Dismiss")
    .inner_size(64.0, 64.0)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .resizable(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .visible(false)
    .focused(false)
    .focusable(false);

    if let Ok(win) = builder.build() {
        let _ = win.set_ignore_cursor_events(true);
        Some(win)
    } else {
        None
    }
}

fn emit_mini_dismiss_state(app: &AppHandle, visible: bool, in_range: bool, dist_dp: f64) {
    let payload = MiniDismissOverlayPayload {
        visible,
        in_range,
        dist_dp,
    };
    if let Ok(mut guard) = mini_dismiss_overlay_state().lock() {
        *guard = payload.clone();
    }
    if let Some(win) = app.get_webview_window("popup-mini-dismiss") {
        let _ = win.emit("mini:dismiss-target", payload);
    }
}

fn hide_mini_dismiss_overlay(app: &AppHandle) {
    emit_mini_dismiss_state(app, false, false, 9999.0);
    if let Some(win) = app.get_webview_window("popup-mini-dismiss") {
        let _ = win.hide();
    }
}

struct DismissAndSnapMetrics {
    overlay_x: i32,
    overlay_y: i32,
    overlay_size: i32,
    dist_dp: f64,
    in_range: bool,
    glide_target_x: i32,
    final_win_x: i32,
    target_y: i32,
    left_win_x: i32,
    right_win_x: i32,
    min_y: i32,
    max_y: i32,
    wa_mid_x: f64,
    snap_left: bool,
}

fn compute_dismiss_and_snap_for_monitor(
    state: &AppState,
    mon: &Monitor,
    win_x: i32,
    win_y: i32,
    win_w: i32,
    win_h: i32,
    snapped_left: bool,
) -> DismissAndSnapMetrics {
    let sf = mon.scale_factor().max(1.0);
    let wa = mon.work_area();
    let wa_x = wa.position.x;
    let wa_y = wa.position.y;
    let wa_w = wa.size.width as i32;
    let wa_h = wa.size.height as i32;

    let circle_w = (48.0 * sf).round();
    let circle_h = (48.0 * sf).round();
    let circle_x = (wa_x as f64) + ((wa_w as f64) - circle_w) * 0.5;
    let circle_y = (wa_y as f64) + (wa_h as f64) - circle_h - 18.0 * sf;
    let pad_8 = (8.0 * sf).round() as i32;
    let overlay_size = (64.0 * sf).round() as i32;
    let overlay_x = (circle_x.round() as i32) - pad_8;
    let overlay_y = (circle_y.round() as i32) - pad_8;

    let (rel_l, rel_t, rel_r, rel_b) =
        mini_visual_widget_rel_bounds(state, win_w, win_h, sf, snapped_left);
    let widget_w_px = (rel_r - rel_l).max(1);
    let widget_cx = (win_x as f64) + ((rel_l + rel_r) as f64) * 0.5;
    let widget_cy = (win_y as f64) + ((rel_t + rel_b) as f64) * 0.5;

    let target_cx = (overlay_x as f64) + (overlay_size as f64) * 0.5;
    let target_cy = (overlay_y as f64) + (overlay_size as f64) * 0.5;

    let dx_dp = (widget_cx - target_cx) / sf;
    let dy_dp = (widget_cy - target_cy) / sf;
    let dist_dp = (dx_dp * dx_dp + dy_dp * dy_dp).sqrt();
    let in_range = dist_dp <= 42.0;

    let edge_inset = (MINI_WIDGET_EDGE_INSET_DP * sf).round() as i32;
    let left_win_x = wa_x;
    let right_win_x = (wa_x + wa_w - win_w).max(left_win_x);
    let (_min_x, _max_x, min_y, max_y) =
        mini_envelope_work_area_bounds(wa_x, wa_y, wa_w, wa_h, sf, win_w, win_h, true);

    let wa_mid_x = (wa_x as f64) + (wa_w as f64) * 0.5;
    let snap_left = widget_cx < wa_mid_x;
    let final_win_x = if snap_left { left_win_x } else { right_win_x };
    let desired_widget_screen_x = if snap_left {
        wa_x + edge_inset
    } else {
        wa_x + wa_w - edge_inset - widget_w_px
    };
    let glide_target_x = desired_widget_screen_x - rel_l;
    let target_y = win_y.clamp(min_y, max_y);

    DismissAndSnapMetrics {
        overlay_x,
        overlay_y,
        overlay_size,
        dist_dp,
        in_range,
        glide_target_x,
        final_win_x,
        target_y,
        left_win_x,
        right_win_x,
        min_y,
        max_y,
        wa_mid_x,
        snap_left,
    }
}

#[tauri::command]
fn mini_dismiss_get_state() -> Value {
    if let Ok(guard) = mini_dismiss_overlay_state().lock() {
        return json!({
            "visible": guard.visible,
            "inRange": guard.in_range,
            "distDp": guard.dist_dp,
        });
    }
    json!({
        "visible": false,
        "inRange": false,
        "distDp": 9999.0,
    })
}

#[tauri::command]
async fn mini_drag_prepare(app: AppHandle) -> Result<bool, String> {
    MINI_GLIDE_ACTIVE.store(false, Ordering::Release);
    let Some(win) = app.get_webview_window("popup-mini") else {
        return Ok(false);
    };
    let pos = win.outer_position().map_err(|e| e.to_string())?;
    let size = win.outer_size().map_err(|e| e.to_string())?;
    let win_w = (size.width as i32).max(1);
    let win_h = (size.height as i32).max(1);
    let (cx, cy, _) = current_cursor_phys().unwrap_or((pos.x + win_w / 2, pos.y + win_h / 2, true));

    if let Ok(mut drag) = mini_drag_state().lock() {
        if !drag.active {
            drag.prepared = true;
            drag.cursor_offset_x = cx - pos.x;
            drag.cursor_offset_y = cy - pos.y;
            drag.current_win_x = pos.x;
            drag.current_win_y = pos.y;
            drag.win_w = win_w;
            drag.win_h = win_h;
            drag.last_in_range = false;
            drag.last_overlay_rect = None;
        }
    }
    let _ = ensure_mini_dismiss_overlay(&app).await;
    Ok(true)
}

#[tauri::command]
async fn mini_drag_start(
    app: AppHandle,
    state: TauriState<'_, Arc<AppState>>,
) -> Result<Value, String> {
    MINI_GLIDE_ACTIVE.store(false, Ordering::Release);
    let dismiss_win_opt = ensure_mini_dismiss_overlay(&app).await;
    let Some(win) = app.get_webview_window("popup-mini") else {
        return Ok(json!({ "ok": false }));
    };
    let pos = win.outer_position().map_err(|e| e.to_string())?;
    let size = win.outer_size().map_err(|e| e.to_string())?;
    let win_w = (size.width as i32).max(1);
    let win_h = (size.height as i32).max(1);
    let (cx, cy, _) = current_cursor_phys().unwrap_or((pos.x + win_w / 2, pos.y + win_h / 2, true));

    let (offset_x, offset_y) = {
        let drag = mini_drag_state()
            .lock()
            .map(|d| d.clone())
            .unwrap_or_default();
        if drag.prepared {
            (drag.cursor_offset_x, drag.cursor_offset_y)
        } else {
            (cx - pos.x, cy - pos.y)
        }
    };

    let win_x = cx - offset_x;
    let win_y = cy - offset_y;
    move_mini_window_pos_only(&win, win_x, win_y);

    MINI_CUSTOM_DRAG_ACTIVE.store(true, Ordering::Release);

    let snapped_left = state
        .mini_popup_geo
        .lock()
        .map(|g| g.snapped_left)
        .unwrap_or(false);
    let sf = win.scale_factor().unwrap_or(1.0).max(1.0);
    let (rel_l, rel_t, rel_r, rel_b) =
        mini_visual_widget_rel_bounds(state.inner(), win_w, win_h, sf, snapped_left);
    let anchor_x = win_x + (rel_l + rel_r) / 2;
    let anchor_y = win_y + (rel_t + rel_b) / 2;

    let active_mon = resolve_mini_popup_monitor(&app, &win, Some((anchor_x, anchor_y)));

    let mut overlay_rect: Option<(i32, i32, i32, i32)> = None;
    let mut in_range = false;
    let mut dist_dp = 9999.0;

    if let Some(ref mon) = active_mon {
        let metrics = compute_dismiss_and_snap_for_monitor(
            state.inner(),
            mon,
            win_x,
            win_y,
            win_w,
            win_h,
            snapped_left,
        );
        in_range = metrics.in_range;
        dist_dp = metrics.dist_dp;
        overlay_rect = Some((
            metrics.overlay_x,
            metrics.overlay_y,
            metrics.overlay_size,
            metrics.overlay_size,
        ));
        if let Some(dismiss_win) = dismiss_win_opt {
            move_mini_window_phys(
                &dismiss_win,
                metrics.overlay_x,
                metrics.overlay_y,
                metrics.overlay_size,
                metrics.overlay_size,
            );
            let _ = dismiss_win.set_size(PhysicalSize::new(
                metrics.overlay_size as u32,
                metrics.overlay_size as u32,
            ));
            let _ = dismiss_win.set_ignore_cursor_events(true);
            emit_mini_dismiss_state(&app, true, in_range, dist_dp);
            let _ = dismiss_win.show();
            bring_window_to_top_noactivate(&win);
        }
    }

    if let Ok(mut drag) = mini_drag_state().lock() {
        drag.active = true;
        drag.prepared = false;
        drag.cursor_offset_x = offset_x;
        drag.cursor_offset_y = offset_y;
        drag.current_win_x = win_x;
        drag.current_win_y = win_y;
        drag.win_w = win_w;
        drag.win_h = win_h;
        drag.last_in_range = in_range;
        drag.last_overlay_rect = overlay_rect;
    }

    Ok(json!({
        "ok": true,
        "inRange": in_range,
        "distDp": dist_dp,
    }))
}

#[tauri::command]
async fn mini_drag_update(app: AppHandle) -> Result<Value, String> {
    let state = app.state::<Arc<AppState>>().inner().clone();
    let snapshot = {
        let Ok(drag) = mini_drag_state().lock() else {
            return Ok(json!({ "active": false }));
        };
        if !drag.active {
            return Ok(json!({ "active": false }));
        }
        drag.clone()
    };

    let Some(win) = app.get_webview_window("popup-mini") else {
        return Ok(json!({ "active": false }));
    };

    let Some((cx, cy, lbutton_down)) = current_cursor_phys() else {
        return Ok(json!({
            "active": true,
            "inRange": snapshot.last_in_range,
            "pointerUp": false,
        }));
    };

    if !lbutton_down {
        return Ok(json!({
            "active": true,
            "inRange": snapshot.last_in_range,
            "pointerUp": true,
        }));
    }

    let nx = cx - snapshot.cursor_offset_x;
    let ny = cy - snapshot.cursor_offset_y;
    move_mini_window_pos_only(&win, nx, ny);

    let mut in_range = snapshot.last_in_range;
    let mut dist_dp = 9999.0;
    let mut new_overlay_rect = snapshot.last_overlay_rect;

    let snapped_left = state
        .mini_popup_geo
        .lock()
        .map(|g| g.snapped_left)
        .unwrap_or(false);

    if let Some(mon) = resolve_mini_popup_monitor(&app, &win, Some((cx, cy))) {
        let metrics = compute_dismiss_and_snap_for_monitor(
            &state,
            &mon,
            nx,
            ny,
            snapshot.win_w,
            snapshot.win_h,
            snapped_left,
        );
        in_range = metrics.in_range;
        dist_dp = metrics.dist_dp;
        let rect = (
            metrics.overlay_x,
            metrics.overlay_y,
            metrics.overlay_size,
            metrics.overlay_size,
        );
        if snapshot.last_overlay_rect != Some(rect) {
            new_overlay_rect = Some(rect);
            if let Some(dismiss_win) = app.get_webview_window("popup-mini-dismiss") {
                move_mini_window_phys(&dismiss_win, rect.0, rect.1, rect.2, rect.3);
                bring_window_to_top_noactivate(&win);
            }
        }
        if in_range != snapshot.last_in_range {
            emit_mini_dismiss_state(&app, true, in_range, dist_dp);
        }
    }

    if let Ok(mut drag) = mini_drag_state().lock() {
        if drag.active {
            drag.current_win_x = nx;
            drag.current_win_y = ny;
            drag.last_in_range = in_range;
            drag.last_overlay_rect = new_overlay_rect;
        }
    }

    Ok(json!({
        "active": true,
        "inRange": in_range,
        "distDp": dist_dp,
        "pointerUp": false,
    }))
}

#[tauri::command]
async fn mini_drag_cancel(app: AppHandle) -> bool {
    MINI_CUSTOM_DRAG_ACTIVE.store(false, Ordering::Release);
    MINI_GLIDE_ACTIVE.store(false, Ordering::Release);
    if let Ok(mut drag) = mini_drag_state().lock() {
        *drag = MiniDragRuntimeState::default();
    }
    let app_m = app.clone();
    let _ = app.run_on_main_thread(move || {
        hide_mini_dismiss_overlay(&app_m);
    });
    true
}

#[tauri::command]
async fn mini_drag_end(app: AppHandle, cancelled: Option<bool>) -> Result<Value, String> {
    let state = app.state::<Arc<AppState>>().inner().clone();
    let is_cancelled = cancelled.unwrap_or(false);
    hide_mini_dismiss_overlay(&app);
    MINI_CUSTOM_DRAG_ACTIVE.store(false, Ordering::Release);

    let drag_snapshot = {
        let Ok(mut drag) = mini_drag_state().lock() else {
            return Ok(json!({ "action": "none" }));
        };
        let copy = drag.clone();
        *drag = MiniDragRuntimeState::default();
        copy
    };

    let Some(win) = app.get_webview_window("popup-mini") else {
        return Ok(json!({ "action": "none" }));
    };

    let (mut win_x, mut win_y) = win
        .outer_position()
        .map(|p| (p.x, p.y))
        .unwrap_or((drag_snapshot.current_win_x, drag_snapshot.current_win_y));
    let (win_w, win_h) = win
        .outer_size()
        .map(|s| ((s.width as i32).max(1), (s.height as i32).max(1)))
        .unwrap_or((drag_snapshot.win_w.max(1), drag_snapshot.win_h.max(1)));

    if drag_snapshot.active {
        if let Some((cx, cy, _)) = current_cursor_phys() {
            win_x = cx - drag_snapshot.cursor_offset_x;
            win_y = cy - drag_snapshot.cursor_offset_y;
            move_mini_window_pos_only(&win, win_x, win_y);
        }
    }

    let snapped_left = state
        .mini_popup_geo
        .lock()
        .map(|g| g.snapped_left)
        .unwrap_or(false);

    let cursor_pt = current_cursor_phys()
        .map(|(cx, cy, _)| (cx, cy))
        .unwrap_or((win_x + win_w / 2, win_y + win_h / 2));

    let Some(mon) = resolve_mini_popup_monitor(&app, &win, Some(cursor_pt)) else {
        return Ok(json!({
            "action": "snap",
            "releaseX": win_x,
            "releaseY": win_y,
            "targetX": win_x,
            "targetY": win_y,
            "finalWinX": win_x,
            "snapSide": if snapped_left { "left" } else { "right" },
            "distDp": 9999.0,
        }));
    };

    let metrics = compute_dismiss_and_snap_for_monitor(
        state.inner(),
        &mon,
        win_x,
        win_y,
        win_w,
        win_h,
        snapped_left,
    );
    if !is_cancelled && metrics.in_range {
        MINI_GLIDE_ACTIVE.store(false, Ordering::Release);
        if let Ok(mut geo) = state.mini_popup_geo.lock() {
            geo.last_rect_phys = None;
            geo.user_moved = false;
            geo.snapped_left = false;
            geo.programmatic_pos_phys = None;
            geo.last_applied_bounds_phys = None;
        }
        let pos_path = mini_pos_file_path(&app);
        let _ = tokio::task::spawn_blocking(move || std::fs::remove_file(pos_path)).await;
        return Ok(json!({
            "action": "dismiss",
            "releaseX": win_x,
            "releaseY": win_y,
            "targetX": win_x,
            "targetY": win_y,
            "finalWinX": win_x,
            "snapSide": "right",
            "distDp": metrics.dist_dp,
        }));
    }

    MINI_GLIDE_ACTIVE.store(true, Ordering::Release);
    if let Ok(mut geo) = state.mini_popup_geo.lock() {
        geo.user_moved = true;
        geo.programmatic_pos_phys = Some((win_x, win_y));
        geo.last_rect_phys = Some((win_x, win_y, win_w, win_h));
    }

    Ok(json!({
        "action": "snap",
        "releaseX": win_x,
        "releaseY": win_y,
        "targetX": metrics.glide_target_x,
        "targetY": metrics.target_y,
        "finalWinX": metrics.final_win_x,
        "snapSide": if metrics.snap_left { "left" } else { "right" },
        "distDp": metrics.dist_dp,
    }))
}

#[tauri::command]
async fn mini_window_set_phys_pos(
    app: AppHandle,
    x: i32,
    y: i32,
    persist: Option<bool>,
    snap_side: Option<String>,
) -> Result<bool, String> {
    let state = app.state::<Arc<AppState>>().inner().clone();
    let Some(win) = app.get_webview_window("popup-mini") else {
        return Ok(false);
    };
    let (w_px, h_px) = win
        .outer_size()
        .map(|s| ((s.width as i32).max(1), (s.height as i32).max(1)))
        .unwrap_or((MINI_ENVELOPE_WIDTH as i32, MINI_ENVELOPE_HEIGHT as i32));
    let mut resolved_snapped_left = state
        .mini_popup_geo
        .lock()
        .map(|g| g.snapped_left)
        .unwrap_or(false);
    if let Some(side) = snap_side.as_deref() {
        resolved_snapped_left = side == "left";
    }
    if let Ok(mut geo) = state.mini_popup_geo.lock() {
        geo.user_moved = true;
        geo.snapped_left = resolved_snapped_left;
        geo.programmatic_pos_phys = Some((x, y));
        geo.last_rect_phys = Some((x, y, w_px, h_px));
        geo.last_applied_bounds_phys = Some((x, y, w_px, h_px));
    }
    if let Ok(mut hit) = state.mini_hit_state.lock() {
        hit.snap_side = if resolved_snapped_left {
            "left".to_string()
        } else {
            "right".to_string()
        };
    }
    move_mini_window_pos_only(&win, x, y);
    if persist.unwrap_or(false) {
        MINI_GLIDE_ACTIVE.store(false, Ordering::Release);
        save_mini_pos(&app, x, y, w_px, h_px, resolved_snapped_left);
    }
    Ok(true)
}

fn enforce_minimized_edge_for_win(
    app: &AppHandle,
    state: &Arc<AppState>,
    win: &WebviewWindow,
) -> Result<bool, String> {
    if MINI_CUSTOM_DRAG_ACTIVE.load(Ordering::Acquire) || MINI_GLIDE_ACTIVE.load(Ordering::Acquire)
    {
        return Ok(false);
    }
    if !state.mini_is_minimized.load(Ordering::Acquire) {
        return Ok(false);
    }
    let pos = win.outer_position().map_err(|e| e.to_string())?;
    let size = win.outer_size().map_err(|e| e.to_string())?;
    let w_px = (size.width as i32).max(1);
    let h_px = (size.height as i32).max(1);
    let Some(mon) = resolve_mini_popup_monitor(app, win, Some((pos.x + w_px / 2, pos.y + h_px / 2)))
    else {
        return Ok(false);
    };
    let snapped_left = state
        .mini_popup_geo
        .lock()
        .map(|g| g.snapped_left)
        .unwrap_or(false);
    let metrics = compute_dismiss_and_snap_for_monitor(
        state.as_ref(),
        &mon,
        pos.x,
        pos.y,
        w_px,
        h_px,
        snapped_left,
    );
    let aligned_left = (pos.x - metrics.left_win_x).abs() <= 2;
    let aligned_right = (pos.x - metrics.right_win_x).abs() <= 2;
    let y_in_bounds = pos.y >= metrics.min_y && pos.y <= metrics.max_y;
    if ((snapped_left && aligned_left) || (!snapped_left && aligned_right)) && y_in_bounds {
        return Ok(false);
    }

    let target_x = if snapped_left {
        metrics.left_win_x
    } else {
        metrics.right_win_x
    };
    let target_y = pos.y.clamp(metrics.min_y, metrics.max_y);

    if let Ok(mut geo) = state.mini_popup_geo.lock() {
        geo.user_moved = true;
        geo.programmatic_pos_phys = Some((target_x, target_y));
        geo.last_rect_phys = Some((target_x, target_y, w_px, h_px));
        geo.last_applied_bounds_phys = Some((target_x, target_y, w_px, h_px));
    }
    move_mini_window_pos_only(win, target_x, target_y);
    save_mini_pos(app, target_x, target_y, w_px, h_px, snapped_left);
    Ok(true)
}

#[tauri::command]
async fn mini_window_enforce_minimized_edge(app: AppHandle) -> Result<bool, String> {
    let state = app.state::<Arc<AppState>>().inner().clone();
    if let Some(win) = app.get_webview_window("popup-mini") {
        return Ok(enforce_minimized_edge_for_win(&app, &state, &win));
    }
    Ok(false)
}

#[tauri::command]
async fn mini_window_send_action(app: AppHandle, action: Value) -> Result<bool, String> {
    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.emit("mini:action", action);
        return Ok(true);
    }
    Ok(false)
}


fn handle_window_close_requested(window: &tauri::Window) -> bool {
    let state = {
        let guard = window.state::<Arc<AppState>>();
        Arc::clone(&*guard)
    };
    if window.label() == "main" {
        if !state.is_quitting.load(Ordering::Relaxed) {
            suspend_telemetry_popup_for_main(window.app_handle(), &state);
            state.flush_store_sync();
            let _ = window.hide();
            return true;
        }
    } else if window.label() == "popup-telemetry" && !state.is_quitting.load(Ordering::Relaxed) {
        hide_telemetry_popup(window.app_handle(), &state);
        if let Some(main_win) = window.app_handle().get_webview_window("main") {
            let _ = main_win.emit("telemetry:action", json!({ "type": "close" }));
        }
        return true;
    } else if window.label() == "popup-mini" && !state.is_quitting.load(Ordering::Relaxed) {
        MINI_CUSTOM_DRAG_ACTIVE.store(false, Ordering::Release);
        MINI_GLIDE_ACTIVE.store(false, Ordering::Release);
        state.mini_is_minimized.store(false, Ordering::Release);
        if let Ok(mut geo) = state.mini_popup_geo.lock() {
            geo.is_minimized = false;
            geo.last_applied_bounds_phys = None;
        }
        hide_mini_dismiss_overlay(window.app_handle());
        if let Ok(mut guard) = state.mini_snapshot.lock() {
            *guard = json!({ "open": false });
        }
        reset_mini_hit_test(&state);
        if let Some(mini_win) = window.app_handle().get_webview_window("popup-mini") {
            let _ = mini_win.set_ignore_cursor_events(false);
        }
        let _ = window.hide();
        if let Some(main_win) = window.app_handle().get_webview_window("main") {
            let _ = main_win.emit("mini:action", json!({ "type": "close" }));
        }
        return true;
    }
    false
}

fn handle_mini_popup_moved(window: &tauri::Window, pos_x: i32, pos_y: i32) {
    if window.label() != "popup-mini" || !window.is_visible().unwrap_or(false) {
        return;
    }
    if MINI_CUSTOM_DRAG_ACTIVE.load(Ordering::Acquire) || MINI_GLIDE_ACTIVE.load(Ordering::Acquire)
    {
        return;
    }
    let state = {
        let guard = window.state::<Arc<AppState>>();
        Arc::clone(&*guard)
    };
    let live_outer_size = window
        .outer_size()
        .ok()
        .map(|s| (s.width as i32, s.height as i32));
    let (is_prog, w_px, h_px) = {
        let Ok(mut geo) = state.mini_popup_geo.lock() else {
            return;
        };
        let is_prog = geo
            .programmatic_pos_phys
            .map(|(px, py)| (pos_x - px).abs() <= 4 && (pos_y - py).abs() <= 4)
            .unwrap_or(false);
        if is_prog {
            return;
        }
        geo.programmatic_pos_phys = None;
        geo.user_moved = true;
        let (w_px, h_px) = match live_outer_size.filter(|&(w, h)| w > 0 && h > 0) {
            Some(sz) => sz,
            None => geo
                .last_rect_phys
                .map(|r| (r.2, r.3))
                .unwrap_or((MINI_ENVELOPE_WIDTH as i32, MINI_ENVELOPE_HEIGHT as i32)),
        };
        geo.last_rect_phys = Some((pos_x, pos_y, w_px, h_px));
        (is_prog, w_px, h_px)
    };

    if is_prog {
        return;
    }

    let app = window.app_handle().clone();
    let Some(popup_win) = app.get_webview_window("popup-mini") else {
        return;
    };
    let mon_opt = resolve_mini_popup_monitor(
        &app,
        &popup_win,
        Some((pos_x + w_px / 2, pos_y + h_px / 2)),
    );
    let Some((wa_x, wa_y, wa_w, wa_h, sf)) = monitor_work_area_rect(mon_opt.as_ref()) else {
        return;
    };

    let is_minimized = state.mini_is_minimized.load(Ordering::Acquire);
    let (min_x, max_x, min_y, max_y) =
        mini_envelope_work_area_bounds(wa_x, wa_y, wa_w, wa_h, sf, w_px, h_px, is_minimized);
    let clamped_x = pos_x.clamp(min_x, max_x);
    let clamped_y = pos_y.clamp(min_y, max_y);

    if clamped_x != pos_x || clamped_y != pos_y {
        if let Ok(mut geo) = state.mini_popup_geo.lock() {
            geo.programmatic_pos_phys = Some((clamped_x, clamped_y));
            geo.last_rect_phys = Some((clamped_x, clamped_y, w_px, h_px));
        }
        move_mini_window_pos_only(&popup_win, clamped_x, clamped_y);

        if !state.mini_clamp_scheduled.swap(true, Ordering::AcqRel) {
            let app_clone = app.clone();
            let state_clone = state.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(90)).await;
                state_clone.mini_clamp_scheduled.store(false, Ordering::Release);
                if let Some(win) = app_clone.get_webview_window("popup-mini") {
                    if win.is_visible().unwrap_or(false) {
                        clamp_mini_popup_to_work_area(&app_clone, &state_clone, &win);
                    }
                }
            });
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app_state = Arc::new(AppState::new());

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            let st = app.state::<Arc<AppState>>().inner().clone();
            let handled_link = handle_cli_launch_args(app, &st, &args, false);
            let bg_arg = args.iter().any(|a| {
                a.eq_ignore_ascii_case("--startup") || a.eq_ignore_ascii_case("--minimized")
            });
            if !handled_link && !bg_arg {
                present_main_window(app);
            }
        }))
        .plugin(tauri_plugin_notification::init())
        .manage(app_state.clone())
        .setup(move |app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| resolve_fluxget_config_dir());
            diagnostics::init_log_dir(&app_data_dir);
            diagnostics::log_event(
                "INFO",
                "app",
                &format!("FluxGet v{} started", env!("CARGO_PKG_VERSION")),
            );
            app_state.init_store(&app_data_dir);
            if let Some(saved) = load_saved_mini_pos(&app_data_dir) {
                // Only reuse saved coordinates matching the static 404x360 envelope scale
                if saved.width >= 380 && saved.height >= 340 {
                    if let Ok(mut geo) = app_state.mini_popup_geo.lock() {
                        geo.last_rect_phys = Some((saved.x, saved.y, saved.width, saved.height));
                        geo.user_moved = true;
                        geo.snapped_left = saved.snapped_left;
                    }
                }
            }
            app_state.init_session_token();
            cleanup_stale_staged_update(app.handle());

            tauri::async_runtime::spawn_blocking(|| {
                register_fluxget_protocol_keys(false, false);
                ensure_autostart_startup_arg();
            });
            let launch_args: Vec<String> = std::env::args().skip(1).collect();
            let startup_background = launch_args.iter().any(|a| {
                a.eq_ignore_ascii_case("--startup") || a.eq_ignore_ascii_case("--minimized")
            });
            handle_cli_launch_args(app.handle(), &app_state, &launch_args, true);

            if let Some(window) = app.get_webview_window("main") {
                apply_window_vibrancy(&window, app_state.popup_theme_dark.load(Ordering::Relaxed));
                if !startup_background {
                    present_main_window(app.handle());
                }
            }

            let open_item =
                MenuItemBuilder::with_id("open", "Open FluxGet").build(app)?;
            let pause_item =
                MenuItemBuilder::with_id("pause_all", "Pause All Downloads").build(app)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit_item =
                MenuItemBuilder::with_id("quit", "Quit FluxGet").build(app)?;

            let tray_menu = MenuBuilder::new(app)
                .items(&[&open_item, &pause_item, &sep, &quit_item])
                .build()?;

            let tray_state = app_state.clone();
            let mut tray_builder = TrayIconBuilder::new()
                .tooltip("FluxGet Download Manager")
                .menu(&tray_menu)
                .show_menu_on_left_click(false);
            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }

            tray_builder
                .on_menu_event(move |app_handle, event| match event.id().as_ref() {
                    "open" => present_main_window(app_handle),
                    "pause_all" => {
                        let _ = app_handle.emit("tray:pause-all", ());
                    }
                    "quit" => {
                        tray_state.is_quitting.store(true, Ordering::Relaxed);
                        diagnostics::log_event("INFO", "app", "Quit requested via tray");
                        let st = tray_state.clone();
                        let ah = app_handle.clone();
                        std::thread::spawn(move || {
                            st.shutdown_all_processes();
                            st.flush_store_sync();
                            ah.exit(0);
                        });
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| match event {
                    TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    }
                    | TrayIconEvent::DoubleClick {
                        button: MouseButton::Left,
                        ..
                    } => {
                        present_main_window(tray.app_handle());
                    }
                    _ => {}
                })
                .build(app)?;

            spawn_local_bridge(app.handle().clone(), app_state.clone());

            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                if handle_window_close_requested(window) {
                    api.prevent_close();
                }
            }
            WindowEvent::Moved(pos) => {
                handle_mini_popup_moved(window, pos.x, pos.y);
                if window.label() == "main" {
                    let st = window.state::<Arc<AppState>>().inner().clone();
                    sync_telemetry_popup_on_main_geometry_change(window.app_handle(), &st);
                }
            }
            WindowEvent::Resized(_) => {
                if window.label() == "main" {
                    let st = window.state::<Arc<AppState>>().inner().clone();
                    sync_telemetry_popup_on_main_geometry_change(window.app_handle(), &st);
                }
            }
            WindowEvent::Focused(true) => {
                let label = window.label();
                if label == "main" {
                    let st = window.state::<Arc<AppState>>().inner().clone();
                    sync_telemetry_popup_on_main_geometry_change(window.app_handle(), &st);
                    let is_open = st.telemetry_geo.lock().map(|g| g.open).unwrap_or(false);
                    if is_open {
                        #[cfg(target_os = "windows")]
                        if let Some(t_win) = window.app_handle().get_webview_window("popup-telemetry") {
                            if t_win.is_visible().unwrap_or(false) {
                                win32::place_above_noactivate(&t_win);
                            }
                        }
                    }
                } else if label == "popup-telemetry" {
                    let st = window.state::<Arc<AppState>>().inner().clone();
                    let is_open = st.telemetry_geo.lock().map(|g| g.open).unwrap_or(false);
                    if is_open {
                        #[cfg(target_os = "windows")]
                        {
                            let app_handle = window.app_handle();
                            if let (Some(t_win), Some(main_win)) = (
                                app_handle.get_webview_window("popup-telemetry"),
                                app_handle.get_webview_window("main"),
                            ) {
                                if t_win.is_visible().unwrap_or(false)
                                    && main_win.is_visible().unwrap_or(false)
                                    && !main_win.is_minimized().unwrap_or(false)
                                {
                                    win32::place_above_noactivate(&t_win);
                                    win32::place_behind_noactivate(&main_win, &t_win);
                                }
                            }
                        }
                    }
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            realm_query_all,
            realm_upsert,
            realm_remove,
            realm_clear,
            realm_export,
            bridge_get_status,
            bridge_consume_pending,
            bridge_sync_state,
            app_get_default_paths,
            app_get_version,
            app_get_staged_update,
            app_download_and_stage_update,
            app_restart_and_apply_update,
            app_present_window,
            app_was_started_in_background,
            app_quit,
            app_open_extension_folder,
            diagnostics_get_logs,
            diagnostics_get_log_path,
            diagnostics_clear_logs,
            disk_check_free_space,
            app_detect_browsers,
            app_launch_extension_setup,
            ext_helper_close,
            app_check_magnet_handler,
            app_register_magnet_handler,
            app_unregister_magnet_handler,
            app_open_default_apps,
            app_get_autostart,
            app_set_autostart,
            app_notify,
            app_apply_proxy,
            select_directory,
            ytdlp_extract,
            net_get_interfaces,
            net_check_simultaneous_connections,
            net_fix_simultaneous_connections,
            net_disable_simultaneous_connections,
            net_probe_url,
            download_start,
            download_update_params,
            download_pause,
            download_cancel,
            torrent_start,
            torrent_stop,
            torrent_fetch_metadata,
            open_downloaded_file,
            shell_open_file,
            shell_open_folder,
            shell_delete_task_files,
            shell_check_file_exists,
            system_post_action,
            clipboard_read_text,
            clipboard_write_text,
            window_set_theme,
            window_get_theme,
            mini_window_set_snapshot,
            mini_window_get_snapshot,
            mini_window_get_active_state,
            mini_window_ready,
            mini_window_set_minimized,
            mini_window_get_snap_side,
            mini_window_clamp_bounds,
            set_mini_window_hit_rect,
            set_mini_window_widget_state,
            set_mini_window_dragging,
            mini_window_send_action,
            mini_dismiss_get_state,
            mini_drag_prepare,
            mini_drag_start,
            mini_drag_update,
            mini_drag_cancel,
            mini_drag_end,
            mini_window_set_phys_pos,
            mini_window_enforce_minimized_edge,
            telemetry_window_open,
            telemetry_window_close,
            telemetry_window_ready,
            telemetry_window_resize,
            telemetry_window_set_snapshot,
            telemetry_window_get_snapshot,
            telemetry_window_send_action,
        ])
        .build(tauri::generate_context!())
        .expect("error while building FluxGet")
        .run(|app_handle, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                let st = app_handle.state::<Arc<AppState>>().inner().clone();
                st.shutdown_all_processes();
                st.flush_store_sync();
            }
        });
}
