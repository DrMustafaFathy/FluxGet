use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::watch;

pub const ALL_SCHEMAS: &[&str] = &[
    "DownloadTask",
    "AppSettings",
    "ExclusionRule",
    "ScheduleJob",
    "DataUsage",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeState {
    pub interception_paused: bool,
    pub excluded_domains: Vec<String>,
    pub excluded_extensions: Vec<String>,
    pub auto_capture_torrent_links: bool,
    pub video_button_style: String,
    pub watermark_corner: String,
    pub video_tab_theme: String,
    pub video_overlay_shape: String,
    pub desktop_theme: String,
    pub download_path: String,
    pub organize_by_category: bool,
}

impl Default for BridgeState {
    fn default() -> Self {
        Self {
            interception_paused: false,
            excluded_domains: Vec::new(),
            excluded_extensions: Vec::new(),
            auto_capture_torrent_links: true,
            video_button_style: "watermark".to_string(),
            watermark_corner: "left".to_string(),
            video_tab_theme: "auto".to_string(),
            video_overlay_shape: "circle".to_string(),
            desktop_theme: "dark".to_string(),
            download_path: String::new(),
            organize_by_category: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProxyConfig {
    pub enabled: bool,
    pub proxy_type: String,
    pub host: String,
    pub port: u16,
    pub auth_enabled: bool,
    pub username: String,
    pub password: String,
    pub system_proxy_pac: bool,
    pub pac_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SegmentProgress {
    pub index: usize,
    pub start_byte: u64,
    pub end_byte: u64,
    pub downloaded_bytes: u64,
    pub state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub interface_ip: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub interface_name: Option<String>,
}

pub struct DownloadCtrl {
    pub paused: AtomicBool,
    pub cancelled: AtomicBool,
    pub bandwidth_limit_kbps: AtomicU64,
    pub interface_limits_kbps: Mutex<HashMap<String, u64>>,
    pub child_pid: AtomicU32,
    pub cancel_tx: watch::Sender<bool>,
    pub limiter_next: Mutex<Instant>,
    pub iface_limiters: Mutex<HashMap<String, Instant>>,
    pub meta_flush_state: Mutex<Option<MetaFlushSnapshot>>,
}

#[derive(Clone)]
pub struct MetaFlushSnapshot {
    pub meta_path: PathBuf,
    pub task_id: String,
    pub total_bytes: u64,
    pub accept_ranges: bool,
    pub downloaded_bytes: Arc<AtomicU64>,
    pub segments: Arc<Mutex<Vec<SegmentProgress>>>,
}

impl DownloadCtrl {
    pub fn new(
        initial_limit_kbps: u64,
        initial_interface_limits: HashMap<String, u64>,
    ) -> (Self, watch::Receiver<bool>) {
        let (tx, rx) = watch::channel(false);
        (
            Self {
                paused: AtomicBool::new(false),
                cancelled: AtomicBool::new(false),
                bandwidth_limit_kbps: AtomicU64::new(initial_limit_kbps),
                interface_limits_kbps: Mutex::new(initial_interface_limits),
                child_pid: AtomicU32::new(0),
                cancel_tx: tx,
                limiter_next: Mutex::new(Instant::now()),
                iface_limiters: Mutex::new(HashMap::new()),
                meta_flush_state: Mutex::new(None),
            },
            rx,
        )
    }

    pub fn reset_limiter(&self) {
        if let Ok(mut guard) = self.limiter_next.lock() {
            *guard = Instant::now();
        }
        if let Ok(mut guard) = self.iface_limiters.lock() {
            guard.clear();
        }
    }

    pub fn reserve_bandwidth_delay(
        &self,
        bytes: u64,
        global_kbps: u64,
        interface_ip: Option<&str>,
    ) -> Duration {
        let task_cap = self.bandwidth_limit_kbps.load(Ordering::Relaxed);
        let cap_kbps = match (task_cap > 0, global_kbps > 0) {
            (true, true) => task_cap.min(global_kbps),
            (true, false) => task_cap,
            (false, true) => global_kbps,
            (false, false) => 0,
        };
        let total_delay = if cap_kbps > 0 {
            let bps = (cap_kbps as f64) * 1024.0;
            let duration = Duration::from_secs_f64((bytes as f64) / bps);
            if let Ok(mut guard) = self.limiter_next.lock() {
                let now = Instant::now();
                let scheduled = if *guard > now { *guard } else { now };
                *guard = scheduled + duration;
                scheduled.saturating_duration_since(now)
            } else {
                Duration::ZERO
            }
        } else {
            Duration::ZERO
        };

        let iface_delay = if let Some(ip) = interface_ip {
            let iface_cap = self
                .interface_limits_kbps
                .lock()
                .ok()
                .and_then(|g| g.get(ip).copied())
                .unwrap_or(0);
            if iface_cap > 0 {
                let bps = (iface_cap as f64) * 1024.0;
                let duration = Duration::from_secs_f64((bytes as f64) / bps);
                if let Ok(mut guard) = self.iface_limiters.lock() {
                    let now = Instant::now();
                    let entry = guard.entry(ip.to_string()).or_insert(now);
                    let scheduled = if *entry > now { *entry } else { now };
                    *entry = scheduled + duration;
                    scheduled.saturating_duration_since(now)
                } else {
                    Duration::ZERO
                }
            } else {
                Duration::ZERO
            }
        } else {
            Duration::ZERO
        };

        total_delay.max(iface_delay)
    }

    pub fn flush_meta(&self, app: &AppHandle) {
        let snap_opt = self.meta_flush_state.lock().ok().and_then(|g| g.clone());
        if let Some(snap) = snap_opt {
            let downloaded = snap.downloaded_bytes.load(Ordering::Relaxed);
            let segs = snap
                .segments
                .lock()
                .map(|g| g.clone())
                .unwrap_or_default();
            let meta_json = serde_json::json!({
                "totalBytes": snap.total_bytes,
                "acceptRanges": snap.accept_ranges,
                "segments": segs,
            });
            if let Ok(raw) = serde_json::to_string(&meta_json) {
                let tmp_name = format!(
                    "{}.tmp",
                    snap.meta_path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("meta")
                );
                let tmp_path = snap.meta_path.with_file_name(tmp_name);
                use std::io::Write;
                if let Ok(mut f) = std::fs::OpenOptions::new()
                    .write(true)
                    .create(true)
                    .truncate(true)
                    .open(&tmp_path)
                {
                    if f.write_all(raw.as_bytes())
                        .and_then(|_| f.sync_all())
                        .is_ok()
                    {
                        drop(f);
                        let mut renamed = false;
                        for attempt in 0..4 {
                            if std::fs::rename(&tmp_path, &snap.meta_path).is_ok() {
                                renamed = true;
                                break;
                            }
                            if attempt < 3 {
                                std::thread::sleep(Duration::from_millis(12 * (attempt as u64 + 1)));
                            }
                        }
                        if !renamed {
                            let _ = std::fs::remove_file(&tmp_path);
                        }
                    } else {
                        drop(f);
                        let _ = std::fs::remove_file(&tmp_path);
                    }
                }
            }
            let _ = app.emit(
                "download:progress",
                serde_json::json!({
                    "taskId": snap.task_id,
                    "downloadedBytes": downloaded,
                    "totalBytes": if snap.total_bytes > 0 { snap.total_bytes } else { downloaded },
                    "acceptRanges": snap.accept_ranges,
                    "speedBps": 0,
                    "etaSeconds": 0,
                    "segments": segs,
                }),
            );
        }
    }
}

pub struct TorrentCtrl {
    pub child_pid: AtomicU32,
    pub stop_tx: watch::Sender<bool>,
    pub rpc_port: AtomicU16,
    pub rpc_secret: Mutex<String>,
}

pub struct ExtractCacheEntry {
    pub saved_at: Instant,
    pub data: Value,
}

#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogicalRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl LogicalRect {
    pub fn get_scaled_bounds(self, dpi_scale: f64, margin_px: i32) -> Option<(i32, i32, i32, i32)> {
        if !self.width.is_finite()
            || !self.height.is_finite()
            || self.width <= 0.0
            || self.height <= 0.0
        {
            return None;
        }
        let scale = if dpi_scale.is_finite() && dpi_scale > 0.0 {
            dpi_scale
        } else {
            1.0
        };
        let x = self.x.max(0.0);
        let y = self.y.max(0.0);
        let left = (x * scale).floor() as i32 - margin_px;
        let top = (y * scale).floor() as i32 - margin_px;
        let right = ((x + self.width) * scale).ceil() as i32 + margin_px;
        let bottom = ((y + self.height) * scale).ceil() as i32 + margin_px;
        if right <= left || bottom <= top {
            return None;
        }
        Some((left, top, right, bottom))
    }
}

#[derive(Debug)]
pub struct MiniWindowHitState {
    pub hit_rect: Option<LogicalRect>,
    pub is_minimized: bool,
    pub snap_side: String,
    pub is_dragging: bool,
    pub ignoring_cursor: Option<bool>,
}

impl Default for MiniWindowHitState {
    fn default() -> Self {
        Self {
            hit_rect: None,
            is_minimized: false,
            snap_side: "right".to_string(),
            is_dragging: false,
            ignoring_cursor: None,
        }
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct MiniPopupGeoState {
    pub last_rect_phys: Option<(i32, i32, i32, i32)>,
    pub user_moved: bool,
    pub snapped_left: bool,
    pub programmatic_pos_phys: Option<(i32, i32)>,
    pub is_minimized: bool,
    pub last_applied_bounds_phys: Option<(i32, i32, i32, i32)>,
}

#[derive(Clone, Debug, Default)]
pub struct TelemetryPopupGeo {
    pub open: bool,
    pub suspended_for_main: bool,
    pub main_was_minimized: bool,
    pub direction: String,
    pub side: String,
    pub widget_w_dp: f64,
    pub widget_h_dp: f64,
    pub trigger_top_dp: f64,
    pub last_bounds_phys: Option<(i32, i32, i32, i32)>,
}

#[derive(Clone, Debug)]
pub struct TaskTempInfo {
    pub temp_dir: PathBuf,
    pub resolved_stem: Option<String>,
    pub save_dir: Option<PathBuf>,
}

pub struct AppState {
    pub store_path: Mutex<Option<PathBuf>>,
    pub store_data: Mutex<HashMap<String, Vec<Value>>>,
    pub store_write_lock: Mutex<()>,
    pub flush_pending: AtomicBool,
    pub bridge_state: Mutex<BridgeState>,
    pub bridge_token: Mutex<String>,
    pub proxy_config: Mutex<ProxyConfig>,
    pub local_port_10007_active: AtomicBool,
    pub bridge_port: AtomicU16,
    pub last_extension_seen_ms: AtomicU64,
    pub extension_ever_connected: AtomicBool,
    pub connected_browsers: Mutex<HashMap<String, u64>>,
    pub pending_incoming: Mutex<Vec<Value>>,
    pub extract_cache: Mutex<HashMap<String, ExtractCacheEntry>>,
    pub active_downloads: Mutex<HashMap<String, Arc<DownloadCtrl>>>,
    pub active_probe_pids: Mutex<HashSet<u32>>,
    pub task_io_locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    pub task_temp_dirs: Mutex<HashMap<String, TaskTempInfo>>,
    pub torrent_processes: Mutex<HashMap<String, Arc<TorrentCtrl>>>,
    pub global_bandwidth_limit_kbps: AtomicU64,
    pub is_quitting: AtomicBool,
    pub mini_snapshot: Mutex<Value>,
    pub mini_snapshot_initialized: AtomicBool,
    pub popup_theme_dark: AtomicBool,
    pub mini_popup_geo: Mutex<MiniPopupGeoState>,
    pub mini_clamp_scheduled: AtomicBool,
    pub mini_hit_state: Mutex<MiniWindowHitState>,
    pub mini_hit_poller_started: AtomicBool,
    pub mini_is_minimized: AtomicBool,
    pub telemetry_snapshot: Mutex<Value>,
    pub telemetry_geo: Mutex<TelemetryPopupGeo>,
    pub ytdlp_semaphore: Arc<tokio::sync::Semaphore>,
}

impl AppState {
    pub fn new() -> Self {
        let mut initial = HashMap::new();
        for s in ALL_SCHEMAS {
            initial.insert((*s).to_string(), Vec::new());
        }
        Self {
            store_path: Mutex::new(None),
            store_data: Mutex::new(initial),
            store_write_lock: Mutex::new(()),
            flush_pending: AtomicBool::new(false),
            bridge_state: Mutex::new(BridgeState {
                interception_paused: false,
                excluded_domains: vec!["reddit.com".to_string()],
                excluded_extensions: vec![
                    ".dat".to_string(),
                    ".json".to_string(),
                    ".tmp".to_string(),
                ],
                auto_capture_torrent_links: true,
                video_button_style: "watermark".to_string(),
                watermark_corner: "left".to_string(),
                video_tab_theme: "auto".to_string(),
                video_overlay_shape: "circle".to_string(),
                desktop_theme: "dark".to_string(),
                download_path: String::new(),
                organize_by_category: true,
            }),
            bridge_token: Mutex::new(String::new()),
            proxy_config: Mutex::new(ProxyConfig {
                enabled: false,
                proxy_type: "None".to_string(),
                host: String::new(),
                port: 8080,
                auth_enabled: false,
                username: String::new(),
                password: String::new(),
                system_proxy_pac: false,
                pac_url: String::new(),
            }),
            local_port_10007_active: AtomicBool::new(false),
            bridge_port: AtomicU16::new(0),
            last_extension_seen_ms: AtomicU64::new(0),
            extension_ever_connected: AtomicBool::new(false),
            connected_browsers: Mutex::new(HashMap::new()),
            pending_incoming: Mutex::new(Vec::new()),
            extract_cache: Mutex::new(HashMap::new()),
            active_downloads: Mutex::new(HashMap::new()),
            active_probe_pids: Mutex::new(HashSet::new()),
            task_io_locks: Mutex::new(HashMap::new()),
            task_temp_dirs: Mutex::new(HashMap::new()),
            torrent_processes: Mutex::new(HashMap::new()),
            global_bandwidth_limit_kbps: AtomicU64::new(0),
            is_quitting: AtomicBool::new(false),
            mini_snapshot: Mutex::new(serde_json::json!({ "open": false })),
            mini_snapshot_initialized: AtomicBool::new(false),
            popup_theme_dark: AtomicBool::new(false),
            mini_popup_geo: Mutex::new(MiniPopupGeoState::default()),
            mini_clamp_scheduled: AtomicBool::new(false),
            mini_hit_state: Mutex::new(MiniWindowHitState::default()),
            mini_hit_poller_started: AtomicBool::new(false),
            mini_is_minimized: AtomicBool::new(false),
            telemetry_snapshot: Mutex::new(serde_json::json!({ "open": false })),
            telemetry_geo: Mutex::new(TelemetryPopupGeo::default()),
            ytdlp_semaphore: Arc::new(tokio::sync::Semaphore::new(3)),
        }
    }

    pub fn init_store(&self, app_data_dir: &Path) {
        let _ = std::fs::create_dir_all(app_data_dir);
        let file_path = app_data_dir.join("fluxget_local_store.json");
        if let Ok(mut guard) = self.store_path.lock() {
            *guard = Some(file_path.clone());
        }
        if file_path.exists() {
            if let Ok(raw) = std::fs::read_to_string(&file_path) {
                if let Ok(parsed) = serde_json::from_str::<HashMap<String, Vec<Value>>>(&raw) {
                    if let Ok(mut data) = self.store_data.lock() {
                        for s in ALL_SCHEMAS {
                            if let Some(items) = parsed.get(*s) {
                                data.insert((*s).to_string(), items.clone());
                            }
                        }
                    }
                }
            }
        }
    }

    pub fn task_io_lock(&self, task_id: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut guard = self.task_io_locks.lock().unwrap_or_else(|e| e.into_inner());
        guard.retain(|_, v| Arc::strong_count(v) > 1);
        guard
            .entry(task_id.to_string())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }

    pub fn register_task_temp(
        &self,
        task_id: &str,
        temp_dir: PathBuf,
        resolved_stem: Option<String>,
        save_dir: Option<PathBuf>,
    ) {
        if let Ok(mut g) = self.task_temp_dirs.lock() {
            g.insert(
                task_id.to_string(),
                TaskTempInfo {
                    temp_dir,
                    resolved_stem,
                    save_dir,
                },
            );
        }
    }

    pub fn get_task_temp(&self, task_id: &str) -> Option<TaskTempInfo> {
        self.task_temp_dirs
            .lock()
            .ok()
            .and_then(|g| g.get(task_id).cloned())
    }

    pub fn unregister_task_temp(&self, task_id: &str) -> Option<TaskTempInfo> {
        self.task_temp_dirs
            .lock()
            .ok()
            .and_then(|mut g| g.remove(task_id))
    }

    pub fn remove_active_download_if_same(&self, task_id: &str, ctrl: &Arc<DownloadCtrl>) {
        if let Ok(mut g) = self.active_downloads.lock() {
            if g.get(task_id).map(|cur| Arc::ptr_eq(cur, ctrl)).unwrap_or(false) {
                g.remove(task_id);
            }
        }
    }

    pub fn register_probe_pid(&self, pid: u32) {
        if pid != 0 {
            if let Ok(mut g) = self.active_probe_pids.lock() {
                g.insert(pid);
            }
        }
    }

    pub fn unregister_probe_pid(&self, pid: u32) {
        if pid != 0 {
            if let Ok(mut g) = self.active_probe_pids.lock() {
                g.remove(&pid);
            }
        }
    }

    pub fn shutdown_all_processes(&self) {
        self.is_quitting.store(true, Ordering::Release);
        let mut pids: Vec<u32> = Vec::new();
        if let Ok(mut g) = self.active_downloads.lock() {
            for (_, ctrl) in g.drain() {
                ctrl.paused.store(true, Ordering::Release);
                let _ = ctrl.cancel_tx.send(true);
                let pid = ctrl.child_pid.swap(0, Ordering::AcqRel);
                if pid != 0 {
                    pids.push(pid);
                }
            }
        }
        if let Ok(mut g) = self.torrent_processes.lock() {
            for (_, ctrl) in g.drain() {
                let _ = ctrl.stop_tx.send(true);
                let pid = ctrl.child_pid.swap(0, Ordering::AcqRel);
                if pid != 0 {
                    pids.push(pid);
                }
            }
        }
        if let Ok(mut g) = self.active_probe_pids.lock() {
            for pid in g.drain() {
                if pid != 0 {
                    pids.push(pid);
                }
            }
        }
        for pid in pids {
            kill_process_tree_sync(pid);
        }
    }

    pub fn init_session_token(&self) -> String {
        let token = hex::encode(generate_session_token_bytes());
        if let Ok(mut g) = self.bridge_token.lock() {
            *g = token.clone();
        }
        token
    }

    pub fn get_bridge_token(&self) -> String {
        self.bridge_token
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn current_epoch_ms() -> u64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0)
    }

    pub fn is_extension_connected(&self) -> bool {
        let last = self.last_extension_seen_ms.load(Ordering::Relaxed);
        if last == 0 {
            return false;
        }
        Self::current_epoch_ms().saturating_sub(last) <= 35_000
    }

    pub fn get_connected_browsers(&self) -> Vec<String> {
        let now = Self::current_epoch_ms();
        let mut out = Vec::new();
        if let Ok(mut g) = self.connected_browsers.lock() {
            g.retain(|_, ts| now.saturating_sub(*ts) <= 35_000);
            out.extend(g.keys().cloned());
        }
        out.sort();
        out
    }

    pub fn mark_extension_seen(&self, app: &AppHandle) {
        self.mark_extension_seen_from(app, None);
    }

    pub fn mark_extension_seen_from(&self, app: &AppHandle, browser_id: Option<&str>) {
        let now = Self::current_epoch_ms();
        let prev = self.last_extension_seen_ms.swap(now, Ordering::AcqRel);
        self.extension_ever_connected.store(true, Ordering::Release);

        let clean_browser = browser_id
            .map(|b| b.trim().to_ascii_lowercase())
            .filter(|b| !b.is_empty());
        let mut browser_newly_connected = false;
        if let Some(ref b) = clean_browser {
            if let Ok(mut g) = self.connected_browsers.lock() {
                let prev_b = g.insert(b.clone(), now).unwrap_or(0);
                browser_newly_connected = prev_b == 0 || now.saturating_sub(prev_b) > 35_000;
            }
        }

        let was_connected = prev != 0 && now.saturating_sub(prev) <= 35_000;
        if !was_connected || browser_newly_connected {
            let port = self.bridge_port.load(Ordering::Relaxed);
            let active = self.local_port_10007_active.load(Ordering::Relaxed);
            let connected_browsers = self.get_connected_browsers();
            let _ = app.emit(
                "bridge:status",
                serde_json::json!({
                    "localPort10007Active": active,
                    "bridgePort": if port > 0 { port } else { crate::bridge::BRIDGE_PORT_START },
                    "extensionConnected": true,
                    "extensionEverConnected": true,
                    "connectedBrowsers": connected_browsers,
                }),
            );
        }
    }

    pub fn flush_store_sync(&self) {
        use std::io::Write;
        let _write_guard = self.store_write_lock.lock();
        let path_opt = self.store_path.lock().ok().and_then(|g| g.clone());
        let data_snap = self.store_data.lock().ok().map(|g| g.clone());
        if let (Some(path), Some(data)) = (path_opt, data_snap) {
            if let Ok(raw) = serde_json::to_string(&data) {
                let tmp_path = path.with_file_name("fluxget_local_store.json.tmp");
                if let Ok(mut file) = std::fs::OpenOptions::new()
                    .write(true)
                    .create(true)
                    .truncate(true)
                    .open(&tmp_path)
                {
                    if let Err(err) = file
                        .write_all(raw.as_bytes())
                        .and_then(|_| file.sync_all())
                    {
                        eprintln!(
                            "FluxGet failed to write store temp file {:?}: {}",
                            tmp_path, err
                        );
                    } else {
                        drop(file);
                        let mut last_err = None;
                        for attempt in 0..6 {
                            match std::fs::rename(&tmp_path, &path) {
                                Ok(_) => {
                                    last_err = None;
                                    break;
                                }
                                Err(err) => {
                                    last_err = Some(err);
                                    if attempt < 5 {
                                        std::thread::sleep(Duration::from_millis(20 * (attempt as u64 + 1)));
                                    }
                                }
                            }
                        }
                        if let Some(err) = last_err {
                            eprintln!(
                                "FluxGet failed to persist store {:?} -> {:?}: {}",
                                tmp_path, path, err
                            );
                        }
                    }
                }
            }
        }
    }

    pub fn flush_store_async(self: &Arc<Self>) {
        if self.flush_pending.swap(true, Ordering::AcqRel) {
            return;
        }
        let state = self.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(160)).await;
            state.flush_pending.store(false, Ordering::Release);
            let st_write = state.clone();
            let _ = tokio::task::spawn_blocking(move || {
                st_write.flush_store_sync();
            })
            .await;
        });
    }
}

pub fn resolve_fluxget_config_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            let trimmed = appdata.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed).join("com.fluxget.app");
            }
        }
        std::env::temp_dir().join("com.fluxget.app")
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = std::env::var("HOME") {
            let trimmed = home.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed)
                    .join("Library")
                    .join("Application Support")
                    .join("com.fluxget.app");
            }
        }
        std::env::temp_dir().join("com.fluxget.app")
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME") {
            let trimmed = xdg.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed).join("com.fluxget.app");
            }
        }
        if let Ok(home) = std::env::var("HOME") {
            let trimmed = home.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed)
                    .join(".config")
                    .join("com.fluxget.app");
            }
        }
        std::env::temp_dir().join("com.fluxget.app")
    }
}

fn generate_session_token_bytes() -> [u8; 32] {
    let mut buf = [0u8; 32];
    #[cfg(unix)]
    {
        use std::io::Read;
        if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
            if f.read_exact(&mut buf).is_ok() {
                return buf;
            }
        }
    }
    #[cfg(windows)]
    {
        #[link(name = "bcrypt")]
        extern "system" {
            fn BCryptGenRandom(
                h_algorithm: *mut std::ffi::c_void,
                pb_buffer: *mut u8,
                cb_buffer: u32,
                dw_flags: u32,
            ) -> i32;
        }
        const BCRYPT_USE_SYSTEM_PREFERRED_RNG: u32 = 0x0000_0002;
        let status = unsafe {
            BCryptGenRandom(
                std::ptr::null_mut(),
                buf.as_mut_ptr(),
                buf.len() as u32,
                BCRYPT_USE_SYSTEM_PREFERRED_RNG,
            )
        };
        if status == 0 {
            return buf;
        }
    }
    use sha2::{Digest, Sha256};
    use std::hash::{BuildHasher, Hasher};
    let mut hasher = Sha256::new();
    for round in 0..4u64 {
        let seed_pair = std::thread::spawn(move || {
            let mut h1 = std::collections::hash_map::RandomState::new().build_hasher();
            h1.write_u64(round);
            h1.finish()
        })
        .join()
        .unwrap_or(round);
        hasher.update(seed_pair.to_le_bytes());
    }
    buf.copy_from_slice(&hasher.finalize());
    buf
}

pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    let mut diff: u8 = if a.len() == b.len() { 0 } else { 1 };
    let max_len = a.len().max(b.len());
    for i in 0..max_len {
        let x = a.get(i).copied().unwrap_or(0);
        let y = b.get(i).copied().unwrap_or(0);
        diff |= x ^ y;
    }
    std::hint::black_box(diff) == 0
}

pub fn present_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        let _ = win.emit("telemetry:action", serde_json::json!({ "type": "resync" }));
        let _ = win.emit("app:window-presented", ());
    }
}

pub fn validate_and_prepare_incoming_download(
    state: &Arc<AppState>,
    mut payload: Value,
) -> Result<(String, Value), (u16, String)> {
    static NEXT_INCOMING_SEQ: AtomicU64 = AtomicU64::new(1);

    let Some(obj) = payload.as_object_mut() else {
        return Err((400, "Invalid download payload".to_string()));
    };
    let url_str = obj
        .get("url")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if url_str.is_empty() {
        return Err((400, "Missing download URL".to_string()));
    }
    let lower_url = url_str.to_ascii_lowercase();
    let lower_mime = obj
        .get("mimeType")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let lower_fname = obj
        .get("filename")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let url_path_no_query = lower_url.split(['?', '#']).next().unwrap_or("");
    let is_torrent = obj
        .get("isTorrent")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
        || lower_url.starts_with("magnet:")
        || url_path_no_query.ends_with(".torrent")
        || lower_fname.ends_with(".torrent")
        || lower_mime.contains("bittorrent");
    if is_torrent {
        obj.insert("isTorrent".to_string(), serde_json::json!(true));
        obj.insert("category".to_string(), serde_json::json!("Torrent"));
    }
    let valid_http = lower_url.starts_with("http://") || lower_url.starts_with("https://");
    let valid_torrent_local = is_torrent
        && (url_path_no_query.ends_with(".torrent") || obj.get("torrentBase64").is_some());
    if !valid_http && !lower_url.starts_with("magnet:") && !valid_torrent_local {
        return Err((400, "Unsupported download URL scheme".to_string()));
    }

    let source = obj
        .get("source")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let is_manual_request = matches!(source.as_str(), "sniffed-media" | "context-menu");

    let paused = state
        .bridge_state
        .lock()
        .map(|g| g.interception_paused)
        .unwrap_or(false);
    if paused && !is_manual_request {
        return Err((409, "Interception is paused".to_string()));
    }

    let referer_opt = obj.get("referer").and_then(|v| v.as_str());
    if crate::blocklist::is_blocked_adult_url(&url_str, referer_opt) {
        return Err((403, crate::blocklist::BLOCKED_ADULT_ERROR.to_string()));
    }

    let id = obj
        .get("id")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| {
            let ts = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0);
            let seq = NEXT_INCOMING_SEQ.fetch_add(1, Ordering::Relaxed);
            format!("dl-{}-{}", ts, seq)
        });
    obj.insert("id".to_string(), serde_json::json!(id));

    Ok((id, payload))
}

pub fn enqueue_incoming_download(app: &AppHandle, state: &Arc<AppState>, payload: Value) {
    if let Some(win) = app.get_webview_window("main") {
        if win.emit("ws:incoming-download", &payload).is_ok() {
            return;
        }
    }
    if let Ok(mut q) = state.pending_incoming.lock() {
        q.push(payload);
    }
}

pub fn dispatch_incoming_download(
    app: &AppHandle,
    state: &Arc<AppState>,
    payload: Value,
) -> Result<String, String> {
    let (id, prepared) =
        validate_and_prepare_incoming_download(state, payload).map_err(|(_, msg)| msg)?;
    enqueue_incoming_download(app, state, prepared);
    Ok(id)
}

fn classify_local_file_category(file_name: &str, mime_type: &str) -> &'static str {
    let ext = Path::new(file_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let mime = mime_type.trim().to_ascii_lowercase();

    if matches!(
        ext.as_str(),
        "mp4" | "mkv" | "webm" | "avi" | "mov" | "flv" | "ts" | "m3u8" | "m4v"
    ) || mime.starts_with("video/")
    {
        return "Videos";
    }
    if matches!(
        ext.as_str(),
        "mp3" | "wav" | "flac" | "aac" | "ogg" | "m4a" | "opus"
    ) || mime.starts_with("audio/")
    {
        return "Audio";
    }
    if matches!(
        ext.as_str(),
        "zip" | "rar" | "7z" | "tar" | "gz" | "bz2" | "xz" | "iso"
    ) || mime.contains("zip")
        || mime.contains("compressed")
    {
        return "Compressed";
    }
    if matches!(
        ext.as_str(),
        "pdf" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "txt" | "csv" | "md" | "epub"
    ) || mime.contains("pdf")
        || mime.starts_with("text/")
    {
        return "Documents";
    }
    if matches!(
        ext.as_str(),
        "exe" | "msi" | "dmg" | "pkg" | "deb" | "rpm" | "appimage" | "apk" | "bat" | "sh"
    ) {
        return "Programs";
    }
    "Other"
}

fn is_sensitive_system_path(path: &Path) -> bool {
    let lower = path.to_string_lossy().to_ascii_lowercase();
    let normalized = lower.replace('/', "\\");
    let blocked_prefixes = [
        "\\windows\\",
        "\\program files\\",
        "\\program files (x86)\\",
        "\\programdata\\",
        "\\$recycle.bin\\",
        "/system/",
        "/usr/",
        "/etc/",
        "/bin/",
        "/sbin/",
    ];
    blocked_prefixes
        .iter()
        .any(|p| normalized.contains(p) || normalized.ends_with(p.trim_end_matches('\\')))
}

fn sanitize_local_filename(raw_name: &str, src_path: &Path) -> String {
    let candidate = Path::new(raw_name.trim())
        .file_name()
        .and_then(|n| n.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "." && *s != "..");
    let fallback = src_path
        .file_name()
        .and_then(|n| n.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "." && *s != "..");
    let base = candidate.or(fallback).unwrap_or("download");
    let cleaned: String = base
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_end_matches(&['.', ' '][..]).trim_start_matches('.');
    let mut name = if trimmed.is_empty() {
        "download".to_string()
    } else {
        trimmed.to_string()
    };
    let stem_upper = name
        .split('.')
        .next()
        .unwrap_or(&name)
        .to_ascii_uppercase();
    const RESERVED: &[&str] = &[
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
        "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    if RESERVED.contains(&stem_upper.as_str()) {
        name = format!("_{}", name);
    }
    if name.chars().count() > 180 {
        let p = Path::new(&name);
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .filter(|e| e.chars().count() <= 16)
            .map(|e| format!(".{}", e))
            .unwrap_or_default();
        let max_stem = 180usize.saturating_sub(ext.chars().count());
        let stem: String = p
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("download")
            .chars()
            .take(max_stem)
            .collect();
        name = format!("{}{}", stem.trim_end_matches(&['.', ' '][..]), ext);
    }
    name
}

fn resolve_unique_dest_path(dest_dir: &Path, file_name: &str) -> PathBuf {
    let direct = dest_dir.join(file_name);
    if !direct.exists() {
        return direct;
    }
    let p = Path::new(file_name);
    let stem = p
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("download");
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("");
    for idx in 1..=9999 {
        let cand_name = if ext.is_empty() {
            format!("{} ({})", stem, idx)
        } else {
            format!("{} ({}).{}", stem, idx, ext)
        };
        let cand = dest_dir.join(cand_name);
        if !cand.exists() {
            return cand;
        }
    }
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    if ext.is_empty() {
        dest_dir.join(format!("{}-{}", stem, ts))
    } else {
        dest_dir.join(format!("{}-{}.{}", stem, ts, ext))
    }
}

fn move_file_with_retry(src: &Path, dst: &Path) -> std::io::Result<()> {
    for attempt in 0..6 {
        match std::fs::rename(src, dst) {
            Ok(()) => return Ok(()),
            Err(err) => {
                if attempt < 5 {
                    std::thread::sleep(Duration::from_millis(90));
                    if std::fs::rename(src, dst).is_ok() {
                        return Ok(());
                    }
                }
                if attempt == 5 || err.kind() != std::io::ErrorKind::PermissionDenied {
                    if let Err(copy_err) = std::fs::copy(src, dst) {
                        let _ = std::fs::remove_file(dst);
                        if attempt == 5 {
                            return Err(copy_err);
                        }
                    } else {
                        for rm_try in 0..5 {
                            if std::fs::remove_file(src).is_ok() {
                                return Ok(());
                            }
                            if rm_try < 4 {
                                std::thread::sleep(Duration::from_millis(90));
                            }
                        }
                        return Ok(());
                    }
                }
            }
        }
    }
    Err(std::io::Error::new(
        std::io::ErrorKind::Other,
        "Failed to move local browser download",
    ))
}

pub fn import_browser_local_file(
    app: &AppHandle,
    state: &Arc<AppState>,
    payload: Value,
) -> Result<Value, (u16, String)> {
    static NEXT_LOCAL_IMPORT_SEQ: AtomicU64 = AtomicU64::new(1);

    let Some(obj) = payload.as_object() else {
        return Err((400, "Invalid local import payload".to_string()));
    };
    let url_str = obj
        .get("url")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let lower_url = url_str.to_ascii_lowercase();
    if !(lower_url.starts_with("blob:") || lower_url.starts_with("data:")) {
        return Err((400, "Only blob: or data: local handoffs are supported".to_string()));
    }

    let local_file_str = obj
        .get("localFilePath")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if local_file_str.is_empty() {
        return Err((400, "Missing localFilePath".to_string()));
    }

    let referer_opt = obj
        .get("referer")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if crate::blocklist::is_blocked_adult_url(&url_str, referer_opt.as_deref()) {
        return Err((403, crate::blocklist::BLOCKED_ADULT_ERROR.to_string()));
    }

    let (paused, configured_dir, organize_by_category) = state
        .bridge_state
        .lock()
        .map(|g| (g.interception_paused, g.download_path.clone(), g.organize_by_category))
        .unwrap_or((false, String::new(), true));

    if paused {
        return Err((409, "Interception is paused".to_string()));
    }

    let src_path = PathBuf::from(&local_file_str);
    let mut meta_opt = None;
    for attempt in 0..6 {
        if let Ok(m) = std::fs::symlink_metadata(&src_path) {
            if m.file_type().is_symlink() {
                return Err((400, "Refusing symbolic link source".to_string()));
            }
            if m.is_file() {
                meta_opt = Some(m);
                break;
            }
        }
        if attempt < 5 {
            std::thread::sleep(Duration::from_millis(80));
        }
    }
    let Some(_src_meta) = meta_opt else {
        return Err((404, "Browser download file not found on disk".to_string()));
    };
    if is_sensitive_system_path(&src_path) {
        return Err((403, "Source path is not allowed".to_string()));
    }

    let raw_filename = obj
        .get("filename")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let clean_name = sanitize_local_filename(raw_filename, &src_path);
    let mime_str = obj
        .get("mimeType")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let category = classify_local_file_category(&clean_name, &mime_str);

    let base_dir = if !configured_dir.trim().is_empty() {
        PathBuf::from(configured_dir.trim())
    } else {
        app.path()
            .download_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join("FluxGet")
    };
    let dest_dir = if organize_by_category {
        base_dir.join(category)
    } else {
        base_dir
    };
    if let Err(err) = std::fs::create_dir_all(&dest_dir) {
        return Err((500, format!("Could not prepare FluxGet folder: {}", err)));
    }

    let direct_target = dest_dir.join(&clean_name);
    let already_in_place = match (
        std::fs::canonicalize(&src_path),
        std::fs::canonicalize(&direct_target),
    ) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    };

    let dest_path = if already_in_place {
        direct_target
    } else {
        let target = resolve_unique_dest_path(&dest_dir, &clean_name);
        if let Err(err) = move_file_with_retry(&src_path, &target) {
            return Err((500, format!("Could not move file into FluxGet folder: {}", err)));
        }
        target
    };

    let final_filename = dest_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(&clean_name)
        .to_string();
    let final_size = std::fs::metadata(&dest_path)
        .map(|m| m.len())
        .unwrap_or_else(|_| {
            obj.get("fileSize")
                .and_then(|v| v.as_u64())
                .unwrap_or(0)
        });
    let final_save_path = dest_path.to_string_lossy().to_string();

    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let seq = NEXT_LOCAL_IMPORT_SEQ.fetch_add(1, Ordering::Relaxed);
    let id = format!("dl-{}-{}", ts, seq);

    let prepared = serde_json::json!({
        "id": id,
        "url": url_str,
        "filename": final_filename,
        "savePath": final_save_path,
        "mimeType": mime_str,
        "fileSize": final_size,
        "referer": referer_opt.unwrap_or_default(),
        "category": category,
        "alreadyCompleted": true,
        "source": "browser-local-file",
    });

    enqueue_incoming_download(app, state, prepared.clone());
    Ok(prepared)
}

pub fn resolve_bundled_binary(app: &AppHandle, base_name: &str) -> Result<PathBuf, String> {
    let exe_name = if cfg!(windows) {
        format!("{}.exe", base_name)
    } else {
        base_name.to_string()
    };

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir.join("resources").join("bin").join(&exe_name));
        candidates.push(res_dir.join("bin").join(&exe_name));
    }
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(parent) = exe_path.parent() {
            candidates.push(parent.join("resources").join("bin").join(&exe_name));
            candidates.push(parent.join("bin").join(&exe_name));
        }
    }
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    candidates.push(manifest_dir.join("resources").join("bin").join(&exe_name));

    for candidate in candidates {
        if candidate.is_file() {
            return Ok(candidate);
        }
    }
    Err(format!(
        "Bundled binary '{}' was not found next to the application",
        exe_name
    ))
}

pub fn resolve_extension_folder(app: &AppHandle) -> PathBuf {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir.join("resources").join("browser-extension"));
        candidates.push(res_dir.join("browser-extension"));
    }
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(parent) = exe_path.parent() {
            candidates.push(parent.join("resources").join("browser-extension"));
            candidates.push(parent.join("browser-extension"));
        }
    }
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    candidates.push(manifest_dir.join("resources").join("browser-extension"));
    if let Some(root) = manifest_dir.parent() {
        candidates.push(root.join("browser-extension"));
    }
    for c in candidates {
        if c.exists() {
            return c;
        }
    }
    manifest_dir.join("resources").join("browser-extension")
}

pub fn get_proxy_url(cfg: &ProxyConfig) -> Option<String> {
    if !cfg.enabled || cfg.proxy_type == "None" || cfg.host.trim().is_empty() {
        return None;
    }
    let scheme = if cfg.proxy_type == "SOCKS5" {
        "socks5h"
    } else {
        "http"
    };
    let port = if cfg.port == 0 { 8080 } else { cfg.port };
    if cfg.auth_enabled && !cfg.username.is_empty() {
        let u = url::form_urlencoded::byte_serialize(cfg.username.as_bytes()).collect::<String>();
        let p = url::form_urlencoded::byte_serialize(cfg.password.as_bytes()).collect::<String>();
        Some(format!("{}://{}:{}@{}:{}", scheme, u, p, cfg.host.trim(), port))
    } else {
        Some(format!("{}://{}:{}", scheme, cfg.host.trim(), port))
    }
}

pub fn hide_tokio_cmd_window(cmd: &mut tokio::process::Command) {
    #[cfg(windows)]
    {
        cmd.creation_flags(0x08000000);
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

pub fn kill_process_tree(pid: u32) {
    if pid == 0 {
        return;
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("taskkill")
            .args(["/F", "/T", "/PID", &pid.to_string()])
            .creation_flags(0x08000000)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn();
    }
    #[cfg(not(windows))]
    {
        let pid_str = pid.to_string();
        let _ = std::process::Command::new("pkill")
            .args(["-KILL", "-P", &pid_str])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn();
        let _ = std::process::Command::new("kill")
            .args(["-KILL", &pid_str])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn();
    }
}

pub fn kill_process_tree_sync(pid: u32) {
    if pid == 0 {
        return;
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("taskkill")
            .args(["/F", "/T", "/PID", &pid.to_string()])
            .creation_flags(0x08000000)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
    #[cfg(not(windows))]
    {
        let pid_str = pid.to_string();
        let _ = std::process::Command::new("pkill")
            .args(["-KILL", "-P", &pid_str])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
        let _ = std::process::Command::new("kill")
            .args(["-KILL", &pid_str])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
}

pub async fn kill_process_tree_async(pid: u32) {
    if pid == 0 {
        return;
    }
    #[cfg(windows)]
    {
        let mut cmd = tokio::process::Command::new("taskkill");
        cmd.args(["/F", "/T", "/PID", &pid.to_string()])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        hide_tokio_cmd_window(&mut cmd);
        let _ = tokio::time::timeout(Duration::from_secs(3), cmd.status()).await;
    }
    #[cfg(not(windows))]
    {
        let pid_str = pid.to_string();
        let mut child_kill = tokio::process::Command::new("pkill");
        child_kill
            .args(["-KILL", "-P", &pid_str])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        let _ = tokio::time::timeout(Duration::from_secs(2), child_kill.status()).await;

        let mut parent_kill = tokio::process::Command::new("kill");
        parent_kill
            .args(["-KILL", &pid_str])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        let _ = tokio::time::timeout(Duration::from_secs(2), parent_kill.status()).await;
    }
}

pub fn is_private_or_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_blocked_v4(v4),
        IpAddr::V6(v6) => is_blocked_v6(v6),
    }
}

fn is_blocked_v4(ip: Ipv4Addr) -> bool {
    let oct = ip.octets();
    let [a, b, c, _] = oct;
    a == 0
        || a == 10
        || a == 127
        || a >= 224
        || (a == 169 && b == 254)
        || (a == 172 && (16..=31).contains(&b))
        || (a == 192 && b == 168)
        || (a == 192 && b == 0 && c == 0)
        || (a == 198 && (b == 18 || b == 19))
        || (a == 100 && (64..=127).contains(&b))
        || ip.is_multicast()
        || ip.is_broadcast()
}

fn is_blocked_v6(ip: Ipv6Addr) -> bool {
    if let Some(mapped) = ip.to_ipv4_mapped() {
        return is_blocked_v4(mapped);
    }
    let seg0 = ip.segments()[0];
    ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        || (seg0 & 0xfe00) == 0xfc00
        || (seg0 & 0xffc0) == 0xfe80
        || (seg0 & 0xffc0) == 0xfec0
}

pub async fn resolve_safe_target(
    raw_url: &str,
    required_v4: Option<bool>,
) -> Result<(url::Url, SocketAddr), String> {
    if raw_url.len() > 4096 {
        return Err("Invalid URL format".to_string());
    }
    let parsed = url::Url::parse(raw_url).map_err(|_| "Invalid URL format".to_string())?;
    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return Err("Only HTTP and HTTPS protocols are allowed".to_string());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "Missing host".to_string())?
        .trim_matches(['[', ']'])
        .to_lowercase();
    if host == "localhost" || host.ends_with(".local") || host.ends_with(".internal") {
        return Err("Local or internal hosts are blocked".to_string());
    }
    let port = parsed
        .port_or_known_default()
        .unwrap_or(if scheme == "https" { 443 } else { 80 });

    if let Ok(ip) = host.parse::<IpAddr>() {
        if is_private_or_blocked_ip(ip) {
            return Err("Private network IP addresses are blocked".to_string());
        }
        if let Some(need_v4) = required_v4 {
            if ip.is_ipv4() != need_v4 {
                return Err("Destination IP family mismatch".to_string());
            }
        }
        return Ok((parsed, SocketAddr::new(ip, port)));
    }

    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), port))
        .await
        .map_err(|e| format!("DNS resolution failed: {}", e))?
        .collect();

    if addrs.is_empty() || addrs.iter().any(|a| is_private_or_blocked_ip(a.ip())) {
        return Err("Resolved host IP is restricted".to_string());
    }

    let chosen = if let Some(need_v4) = required_v4 {
        addrs
            .into_iter()
            .find(|a| a.ip().is_ipv4() == need_v4)
            .ok_or_else(|| "Destination IP family mismatch".to_string())?
    } else {
        addrs[0]
    };

    Ok((parsed, chosen))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkInterfaceInfo {
    pub id: String,
    pub name: String,
    pub address: String,
    pub netmask: String,
    pub family: String,
    pub mac: String,
    #[serde(rename = "type")]
    pub iface_type: String,
    pub cidr: Option<String>,
}

fn classify_interface_type(name: &str) -> &'static str {
    let lower = name.to_lowercase();
    if ["rndis", "usb", "tether", "ncm", "ecm", "mobile", "wwan", "rmnet", "iphone", "android", "modem"]
        .iter()
        .any(|k| lower.contains(k))
    {
        return "usb";
    }
    if ["wi-fi", "wifi", "wlan", "wireless", "airport", "802.11"]
        .iter()
        .any(|k| lower.contains(k))
        || lower.starts_with("wl")
    {
        return "wifi";
    }
    if ["eth", "ethernet", "enp", "eno", "ens", "lan", "realtek", "intel", "igb", "nic", "local area"]
        .iter()
        .any(|k| lower.contains(k))
        || lower.starts_with("en")
    {
        return "ethernet";
    }
    "other"
}

fn is_virtual_switch_interface(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    [
        "vethernet",
        "hyper-v",
        "wsl",
        "vmware",
        "virtualbox",
        "vboxnet",
        "docker0",
        "virbr",
        "isatap",
        "teredo",
        "npcap",
    ]
    .iter()
    .any(|k| lower.contains(k))
}

pub fn get_active_network_interfaces() -> Vec<NetworkInterfaceInfo> {
    let Ok(ifaces) = if_addrs::get_if_addrs() else {
        return Vec::new();
    };
    let mut list = Vec::new();
    let mut seen = HashSet::new();

    for iface in ifaces {
        if iface.is_loopback() || is_virtual_switch_interface(&iface.name) {
            continue;
        }
        let (address, netmask, family) = match iface.addr {
            if_addrs::IfAddr::V4(v4) => {
                let s = v4.ip.to_string();
                if s.starts_with("169.254.") {
                    continue;
                }
                (s, v4.netmask.to_string(), "IPv4".to_string())
            }
            if_addrs::IfAddr::V6(v6) => {
                let s = v6.ip.to_string();
                if s.to_lowercase().starts_with("fe80") {
                    continue;
                }
                (s, v6.netmask.to_string(), "IPv6".to_string())
            }
        };
        let key = format!("{}:{}", iface.name, address);
        if !seen.insert(key.clone()) {
            continue;
        }
        let iface_type = classify_interface_type(&iface.name).to_string();
        list.push(NetworkInterfaceInfo {
            id: key,
            name: iface.name,
            address,
            netmask,
            family,
            mac: "00:00:00:00:00:00".to_string(),
            iface_type,
            cidr: None,
        });
    }

    list.sort_by(|a, b| {
        let fam = (a.family != "IPv4").cmp(&(b.family != "IPv4"));
        if fam != std::cmp::Ordering::Equal {
            return fam;
        }
        let ord = |t: &str| match t {
            "wifi" => 0,
            "usb" => 1,
            "ethernet" => 2,
            _ => 3,
        };
        let t_cmp = ord(&a.iface_type).cmp(&ord(&b.iface_type));
        if t_cmp != std::cmp::Ordering::Equal {
            return t_cmp;
        }
        a.name.cmp(&b.name)
    });

    list
}
