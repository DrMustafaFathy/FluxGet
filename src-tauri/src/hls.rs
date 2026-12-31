//! HLS engine v2.
//!
//! The previous engine re-implemented HLS in Rust (parsing playlists, downloading segments,
//! rewriting local playlists) and broke on fMP4/CMAF streams (Dailymotion & co). This one
//! delegates the real work to the bundled, battle-tested tools:
//!
//!   1. yt-dlp  - extractors (Dailymotion, generic .m3u8), master playlists, variants, fMP4 init
//!                segments, separate audio groups, AES-128, retries, parallel fragments, merge.
//!   2. ffmpeg  - (a) video playlist + audio playlist pair  (b) fallback for direct playlists.
//!
//! The finished file is validated (demux test) before the task is reported as done.
//! YouTube / TikTok / Facebook never reach this module: see `is_protected_platform`
//! (the routing in downloader.rs is unchanged).

use crate::downloader::{
    app_private_temp_dir, build_headers, build_http_client, compute_file_sha256,
    escape_ytdlp_config_value, is_redirect_status, is_same_http_origin, move_file_with_fallback,
    random_uuid_v4, remove_dir_all_with_retry, resolve_task_temp_dir, resolve_ytdlp_final_output,
    strip_sensitive_redirect_headers, unique_non_colliding_path, write_private_temp_file,
    StartNativeDownloadParams, TempSecretFile,
};
use crate::state::{
    get_proxy_url, hide_tokio_cmd_window, kill_process_tree_async, resolve_bundled_binary,
    resolve_safe_target, AppState, DownloadCtrl,
};
use futures_util::StreamExt;
use reqwest::header::LOCATION;
use regex::Regex;
use serde_json::json;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::Ordering;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::watch;

// ---------------------------------------------------------------------------
// Platform guards (unchanged behaviour)
// ---------------------------------------------------------------------------

pub fn is_protected_platform(url: &str, referer: Option<&str>) -> bool {
    let check = |s: &str| {
        let low = s.to_lowercase();
        low.contains("youtube.com")
            || low.contains("youtu.be")
            || low.contains("googlevideo.com")
            || low.contains("tiktok.com")
            || low.contains("tiktokcdn")
            || low.contains("tiktokv")
            || low.contains("facebook.com")
            || low.contains("fb.watch")
            || low.contains("fbcdn.net")
            || low.contains("instagram.com")
            || low.contains("cdninstagram.com")
            || low.contains("vk.com")
            || low.contains("vkvideo.ru")
            || low.contains("vk.ru")
            || low.contains("vkuservideo.net")
            || low.contains("vkuser.net")
    };
    check(url) || referer.map(check).unwrap_or(false)
}

pub fn is_dailymotion_url(url: &str) -> bool {
    let low = url.to_lowercase();
    low.contains("dailymotion.com") || low.contains("dai.ly")
}

pub fn extract_dailymotion_id(raw: &str) -> Option<String> {
    let parsed = url::Url::parse(raw).ok()?;
    let host = parsed.host_str()?.to_lowercase();
    let path = parsed.path();
    if let Some(rest) = path.split("/video/").nth(1) {
        let id = rest.split(['/', '?', '#']).next().unwrap_or("").trim();
        if !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric()) {
            return Some(id.to_string());
        }
    }
    if host == "dai.ly" && path.len() > 1 {
        let id = path.trim_start_matches('/').split('/').next().unwrap_or("").trim();
        if !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric()) {
            return Some(id.to_string());
        }
    }
    if let Some((_, qv)) = parsed.query_pairs().find(|(k, _)| k == "video") {
        let trimmed = qv.trim();
        if trimmed.len() >= 5 && trimmed.chars().all(|c| c.is_ascii_alphanumeric()) {
            return Some(trimmed.to_string());
        }
    }
    None
}

// ---------------------------------------------------------------------------
// URL helpers
// ---------------------------------------------------------------------------

/// `#cell=cf2` style fragments are client-side only: never send them to a server.
/// (Only the fragment is removed; the path - which carries signed tokens - is kept byte-for-byte.)
fn strip_fragment(raw: &str) -> String {
    raw.split('#').next().unwrap_or(raw).trim().to_string()
}

/// Path part of a URL in lowercase (no query, no fragment).
fn url_path_lower(raw: &str) -> String {
    let no_frag = raw.split('#').next().unwrap_or(raw);
    no_frag.split('?').next().unwrap_or(no_frag).to_lowercase()
}

fn is_playlist_url(raw: &str) -> bool {
    let p = url_path_lower(raw);
    p.ends_with(".m3u8") || p.ends_with(".m3u") || p.contains(".m3u8") || p.ends_with(".mpd")
}

/// A URL that points to a media file / playlist itself (not to an HTML page).
fn has_media_ext(raw: &str) -> bool {
    let p = url_path_lower(raw);
    [".m3u8", ".m3u", ".mpd", ".mp4", ".m4v", ".m4a", ".webm", ".mkv", ".mov", ".ts", ".m4s"]
        .iter()
        .any(|e| p.ends_with(e))
}

fn is_drm_error(msg: &str) -> bool {
    let low = msg.to_ascii_lowercase();
    low.contains("drm") || low.contains("widevine") || low.contains("playready")
}

/// 403 / 407 / 429 / NTLM: the server dislikes parallel connections -> retry gently.
fn needs_backoff(msg: &str) -> bool {
    let low = msg.to_ascii_lowercase();
    low.contains("403")
        || low.contains("407")
        || low.contains("429")
        || low.contains("forbidden")
        || low.contains("too many requests")
        || low.contains("proxy authentication")
        || low.contains("ntlm")
}

fn origin_of(raw: &str) -> Option<String> {
    let u = url::Url::parse(raw).ok()?;
    let host = u.host_str()?;
    Some(match u.port() {
        Some(p) => format!("{}://{}:{}", u.scheme(), host, p),
        None => format!("{}://{}", u.scheme(), host),
    })
}

/// Which URLs may be handed to yt-dlp, in order, and whether the first one is a direct playlist.
/// Dailymotion page / embed / iframe URLs are normalised to the canonical watch URL.
fn candidate_sources(params: &StartNativeDownloadParams) -> (Vec<String>, bool) {
    let url = strip_fragment(&params.url);
    let id_from_url = if is_dailymotion_url(&url) {
        extract_dailymotion_id(&params.url)
    } else {
        None
    };
    let dm_id = id_from_url.or_else(|| {
        params
            .referer
            .as_deref()
            .filter(|r| is_dailymotion_url(r))
            .and_then(extract_dailymotion_id)
    });
    let dm_page = dm_id.map(|id| format!("https://www.dailymotion.com/video/{}", id));

    if is_playlist_url(&url) {
        let mut v = vec![url.clone()];
        if let Some(p) = dm_page {
            v.push(p);
        }
        // Expired token (403 / 410)? The page the stream came from gives a FRESH manifest through
        // yt-dlp's extractors, so it is tried last.
        if let Some(r) = params.referer.as_deref() {
            let r = strip_fragment(r);
            if r.starts_with("http") && !is_playlist_url(&r) && !is_protected_platform(&r, None) && !v.contains(&r) {
                v.push(r);
            }
        }
        (v, true)
    } else if is_dailymotion_url(&url) {
        match dm_page {
            Some(p) => (vec![p], false),
            None => (vec![url], false),
        }
    } else {
        (vec![url], false)
    }
}

// ---------------------------------------------------------------------------
// Request headers (browser headers captured by the extension)
// ---------------------------------------------------------------------------

struct HlsHeaders {
    user_agent: String,
    referer: Option<String>,
    origin: Option<String>,
    cookie: Option<String>,
    authorization: Option<String>,
    extra: Vec<(String, String)>,
}

fn clean_header_value(v: &str) -> String {
    v.chars()
        .filter(|c| *c != '\r' && *c != '\n')
        .collect::<String>()
        .trim()
        .to_string()
}

fn collect_hls_headers(params: &StartNativeDownloadParams, target: &str) -> HlsHeaders {
    let map = build_headers(
        params.referer.as_deref(),
        params.cookies_json.as_deref(),
        params.headers_json.as_deref(),
    );
    let mut h = HlsHeaders {
        user_agent: String::new(),
        referer: None,
        origin: None,
        cookie: None,
        authorization: None,
        extra: Vec::new(),
    };
    for (name, value) in map.iter() {
        let n = name.as_str().to_ascii_lowercase();
        let v = match value.to_str() {
            Ok(s) => clean_header_value(s),
            Err(_) => continue,
        };
        if v.is_empty() {
            continue;
        }
        match n.as_str() {
            "user-agent" => h.user_agent = v,
            "referer" => h.referer = Some(v),
            "origin" => h.origin = Some(v),
            "cookie" => {
                // keep the Cookie header reasonably small (servers answer 400 to huge ones)
                h.cookie = Some(v.chars().take(8000).collect());
            }
            "authorization" => h.authorization = Some(v),
            "host" | "content-length" | "range" | "accept-encoding" | "connection"
            | "content-type" | "transfer-encoding" => {}
            _ => h.extra.push((name.as_str().to_string(), v)),
        }
    }
    if h.referer.is_none() && target.to_lowercase().contains("dmcdn.net") {
        h.referer = Some("https://www.dailymotion.com/".to_string());
    }
    if h.origin.is_none() {
        h.origin = params
            .origin
            .as_deref()
            .map(clean_header_value)
            .filter(|s| !s.is_empty())
            .or_else(|| h.referer.as_deref().and_then(origin_of));
    }
    if h.user_agent.is_empty() {
        h.user_agent = params
            .user_agent
            .as_deref()
            .map(clean_header_value)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36".to_string()
            });
    }
    h
}

/// "Key: Value\r\n" blob for ffmpeg's -headers option.
fn ffmpeg_header_blob(h: &HlsHeaders) -> String {
    let mut s = String::new();
    if let Some(v) = &h.referer {
        s.push_str(&format!("Referer: {}\r\n", v));
    }
    if let Some(v) = &h.origin {
        s.push_str(&format!("Origin: {}\r\n", v));
    }
    if let Some(v) = &h.cookie {
        s.push_str(&format!("Cookie: {}\r\n", v));
    }
    if let Some(v) = &h.authorization {
        s.push_str(&format!("Authorization: {}\r\n", v));
    }
    for (k, v) in &h.extra {
        s.push_str(&format!("{}: {}\r\n", k, v));
    }
    s
}

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

fn cleanup_active_task(state: &AppState, task_id: &str, ctrl: &Arc<DownloadCtrl>) {
    state.remove_active_download_if_same(task_id, ctrl);
}

fn emit_error(app: &AppHandle, task_id: &str, msg: String) {
    let _ = app.emit("download:progress", json!({ "taskId": task_id, "error": msg }));
}

/// yt-dlp is tried in up to three ways: the tuned one, then plain "out of the box"
/// (`yt-dlp <url>` + output template), then with ffmpeg as the HLS downloader.
#[derive(Clone, Copy, PartialEq)]
enum YtMode {
    Full,
    /// same as Full but one connection and pauses between requests (403 / 407 / 429 / NTLM)
    Gentle,
    Minimal,
    FfmpegDl,
}

impl YtMode {
    fn label(self) -> &'static str {
        match self {
            YtMode::Full => "yt-dlp",
            YtMode::Gentle => "yt-dlp gentle",
            YtMode::Minimal => "yt-dlp plain",
            YtMode::FfmpegDl => "yt-dlp+ffmpeg",
        }
    }
}

enum RunOutcome {
    Done(PathBuf),
    Failed(String),
    /// paused or cancelled by the user (nothing to report)
    Stopped,
}

async fn cleanup_if_cancelled(
    state: &AppState,
    ctrl: &DownloadCtrl,
    task_id: &str,
    task_temp_dir: &Path,
) {
    if ctrl.cancelled.load(Ordering::Acquire)
        && !ctrl.paused.load(Ordering::Acquire)
        && !state.is_quitting.load(Ordering::Acquire)
    {
        remove_dir_all_with_retry(task_temp_dir).await;
        state.unregister_task_temp(task_id);
    }
}

fn ytdlp_selector(format_id: Option<&str>, quality: Option<&str>, audio_only: bool) -> String {
    match (format_id, audio_only) {
        (Some(fid), true) => fid.to_string(),
        // muxed format -> as is; video-only format -> merge with the best audio
        (Some(fid), false) => format!("{fid}[acodec!=none]/{fid}+ba/{fid}"),
        (None, true) => "ba/b".to_string(),
        (None, false) => {
            if let Some(h) = crate::downloader::parse_quality_height(quality) {
                format!("bv*[height<={h}]+ba/b[height<={h}]/bv*+ba/b")
            } else {
                "bv*+ba/b".to_string()
            }
        }
    }
}

fn effective_rate_cap_kbps(state: &AppState, ctrl: &DownloadCtrl) -> u64 {
    let task_cap = ctrl.bandwidth_limit_kbps.load(Ordering::Relaxed);
    let global_cap = state.global_bandwidth_limit_kbps.load(Ordering::Relaxed);
    match (task_cap > 0, global_cap > 0) {
        (true, true) => task_cap.min(global_cap),
        _ => task_cap.max(global_cap),
    }
}

async fn stderr_tail(stderr: Option<tokio::process::ChildStderr>) -> Vec<String> {
    let Some(err) = stderr else {
        return Vec::new();
    };
    let mut lines = BufReader::new(err).lines();
    let mut tail: Vec<String> = Vec::new();
    while let Ok(Some(l)) = lines.next_line().await {
        let t = l.trim();
        if t.is_empty() {
            continue;
        }
        tail.push(t.to_string());
        if tail.len() > 6 {
            tail.remove(0);
        }
    }
    tail
}

fn tail_message(tail: &[String], fallback: String) -> String {
    let joined = tail.join(" | ");
    if joined.is_empty() {
        fallback
    } else {
        joined.chars().take(600).collect()
    }
}

// ---------------------------------------------------------------------------
// Pipeline 1: yt-dlp
// ---------------------------------------------------------------------------

async fn run_ytdlp_pipeline(
    app: &AppHandle,
    state: &Arc<AppState>,
    ctrl: &Arc<DownloadCtrl>,
    cancel_rx: &mut watch::Receiver<bool>,
    params: &StartNativeDownloadParams,
    source: &str,
    mode: YtMode,
    headers: &HlsHeaders,
    final_dest_dir: &Path,
    rel_stem: &str,
    task_temp_dir: &Path,
) -> RunOutcome {
    if ctrl.paused.load(Ordering::Relaxed)
        || ctrl.cancelled.load(Ordering::Relaxed)
        || state.is_quitting.load(Ordering::Relaxed)
    {
        return RunOutcome::Stopped;
    }
    if let Err(e) = validate_http_media_url(source) {
        return RunOutcome::Failed(e);
    }
    if let Err(e) = resolve_safe_target(source, None).await {
        return RunOutcome::Failed(e);
    }
    if is_playlist_url(source) {
        if let Err(e) = validate_playlist_targets(state, source, params).await {
            return RunOutcome::Failed(e);
        }
    }
    if ctrl.paused.load(Ordering::Relaxed)
        || ctrl.cancelled.load(Ordering::Relaxed)
        || state.is_quitting.load(Ordering::Relaxed)
    {
        return RunOutcome::Stopped;
    }
    let ytdlp_bin = match resolve_bundled_binary(app, "yt-dlp") {
        Ok(p) => p,
        Err(err) => return RunOutcome::Failed(err),
    };
    let ffmpeg_bin = resolve_bundled_binary(app, "ffmpeg").ok();
    let audio_only = params.is_audio_only.unwrap_or(false);
    let conns = if mode == YtMode::Gentle { 1 } else { params.connections.clamp(4, 8) };
    let _ = std::fs::create_dir_all(task_temp_dir);
    let _ = std::fs::create_dir_all(final_dest_dir);

    let mut args: Vec<String> = vec![
        "--newline".into(),
        "--no-playlist".into(),
        "--no-warnings".into(),
        "--continue".into(),
        "--retries".into(),
        "10".into(),
        "--fragment-retries".into(),
        "10".into(),
        "--concurrent-fragments".into(),
        conns.to_string(),
        "--progress-template".into(),
        "download:FGPROG|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(progress.fragment_index)s|%(progress.fragment_count)s|%(progress._percent_str)s".into(),
        "-P".into(),
        format!("temp:{}", task_temp_dir.to_string_lossy()),
        "-P".into(),
        format!("home:{}", final_dest_dir.to_string_lossy()),
        "-o".into(),
        format!("{}.%(ext)s", rel_stem.replace('%', "%%")),
    ];
    if params.allow_overwrite.unwrap_or(false) {
        args.push("--force-overwrites".into());
    }
    if mode != YtMode::Minimal {
        // a format id only means something for the page URL it was extracted from, or a DASH MPD
        let is_dash = source.to_lowercase().contains(".mpd")
            || params.stream_type.as_deref() == Some("dash");
        let use_format_id = !is_playlist_url(source) || is_dash;
        args.push("-f".into());
        args.push(ytdlp_selector(
            if use_format_id { params.format_id.as_deref() } else { None },
            params.quality.as_deref(),
            audio_only,
        ));
        if !audio_only {
            args.push("--merge-output-format".into());
            args.push("mp4".into());
        }
    }
    if mode == YtMode::FfmpegDl {
        args.push("--hls-prefer-ffmpeg".into());
    }
    if mode == YtMode::Gentle {
        args.push("--sleep-requests".into());
        args.push("1".into());
    }
    if mode != YtMode::Minimal && !audio_only {
        // subtitle tracks found in the manifest (HLS subtitle groups, DASH text sets): side files
        args.push("--write-subs".into());
        args.push("--sub-langs".into());
        args.push("all,-live_chat".into());
    }
    if let Some(ref ffb) = ffmpeg_bin {
        if let Some(dir) = ffb.parent() {
            args.push("--ffmpeg-location".into());
            args.push(dir.to_string_lossy().to_string());
        }
    }
    if mode != YtMode::Minimal {
        args.push("--user-agent".into());
        args.push(headers.user_agent.clone());
        if let Some(r) = &headers.referer {
            args.push("--referer".into());
            args.push(r.clone());
        }
        if let Some(o) = &headers.origin {
            args.push("--add-header".into());
            args.push(format!("Origin:{}", o));
        }
        for (k, v) in &headers.extra {
            args.push("--add-header".into());
            args.push(format!("{}:{}", k, v));
        }
    }
    let cap = effective_rate_cap_kbps(state, ctrl);
    if cap > 0 {
        args.push("--limit-rate".into());
        args.push(format!("{}K", cap));
    }

    // Secrets never go on the command line (other local processes can read it);
    // proxy credentials go via HTTP_PROXY/HTTPS_PROXY environment variables.
    let mut secrets: Vec<(&str, String)> = Vec::new();
    if let Some(c) = &headers.cookie {
        secrets.push(("--add-header", format!("Cookie:{}", c)));
    }
    if let Some(a) = &headers.authorization {
        secrets.push(("--add-header", format!("Authorization:{}", a)));
    }
    let proxy_env: Option<String> = state
        .proxy_config
        .lock()
        .ok()
        .and_then(|cfg| get_proxy_url(&cfg));
    let mut _secret_guard = TempSecretFile(None);
    if !secrets.is_empty() {
        let safe_task: String = params
            .task_id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .collect();
        let priv_temp = app_private_temp_dir(app);
        let cfg_name = format!("fluxget_ytcfg_hls_{}_{}.conf", safe_task, random_uuid_v4());
        let body = secrets
            .iter()
            .map(|(flag, value)| format!("{} \"{}\"", flag, escape_ytdlp_config_value(value)))
            .collect::<Vec<_>>()
            .join("\n");
        if let Some(cfg_path) = write_private_temp_file(&priv_temp, &cfg_name, body.as_bytes()) {
            args.push("--config-locations".into());
            args.push(cfg_path.to_string_lossy().to_string());
            _secret_guard = TempSecretFile(Some(cfg_path));
        } else {
            for (flag, value) in secrets.iter() {
                args.push((*flag).to_string());
                args.push(value.clone());
            }
        }
    }
    args.push("--".into());
    args.push(source.to_string());

    let mut cmd = Command::new(&ytdlp_bin);
    cmd.args(&args)
        .env("PYTHONUNBUFFERED", "1")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    if let Some(ref proxy_url) = proxy_env {
        cmd.env("HTTP_PROXY", proxy_url)
            .env("HTTPS_PROXY", proxy_url)
            .env("http_proxy", proxy_url)
            .env("https_proxy", proxy_url);
    }
    hide_tokio_cmd_window(&mut cmd);
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => return RunOutcome::Failed(format!("Could not start yt-dlp: {}", e)),
    };
    if let Some(pid) = child.id() {
        ctrl.child_pid.store(pid, Ordering::Release);
        if ctrl.paused.load(Ordering::Acquire)
            || ctrl.cancelled.load(Ordering::Acquire)
            || state.is_quitting.load(Ordering::Acquire)
        {
            kill_process_tree_async(pid).await;
            let _ = child.kill().await;
            let _ = child.wait().await;
            ctrl.child_pid.store(0, Ordering::Release);
            return RunOutcome::Stopped;
        }
    }
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let app_c = app.clone();
    let task_id = params.task_id.clone();
    let initial_total = params.total_bytes.unwrap_or(0);
    let stdout_task = tokio::spawn(async move {
        let mut detected: Option<PathBuf> = None;
        let (mut base_dl, mut base_total, mut cur_dl, mut cur_total) = (0u64, 0u64, 0u64, 0u64);
        let mut cur_exact = false;
        let Some(out) = stdout else {
            return (detected, 0u64, 0u64);
        };
        static RE_DEST: OnceLock<Option<Regex>> = OnceLock::new();
        static RE_MERGE: OnceLock<Option<Regex>> = OnceLock::new();
        static RE_ALREADY: OnceLock<Option<Regex>> = OnceLock::new();
        let re_dest = RE_DEST
            .get_or_init(|| Regex::new(r"(?i)^\[download\] Destination:\s*(.+)$").ok())
            .as_ref();
        let re_merge = RE_MERGE
            .get_or_init(|| Regex::new(r#"(?i)^\[Merger\] Merging formats into "([^"]+)""#).ok())
            .as_ref();
        let re_already = RE_ALREADY
            .get_or_init(|| {
                Regex::new(r"(?i)^\[download\]\s+(.+?)\s+has already been downloaded").ok()
            })
            .as_ref();
        let mut lines = BufReader::new(out).lines();
        let mut speed_win = crate::downloader::SpeedEtaWindow::new();
        let mut prev_dl_for_speed: u64 = 0;
        let mut prev_speed_at = Instant::now();
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(rest) = line.strip_prefix("FGPROG|") {
                // downloaded | total | total_estimate | speed | eta | frag_idx | frag_count | percent_str
                let parts: Vec<&str> = rest.split('|').collect();
                if parts.len() >= 5 {
                    let parse_f = |idx: usize| -> f64 {
                        parts
                            .get(idx)
                            .and_then(|p| p.trim().trim_end_matches('%').parse::<f64>().ok())
                            .filter(|v| v.is_finite())
                            .unwrap_or(0.0)
                    };
                    let parse_u = |idx: usize| -> u64 {
                        parts
                            .get(idx)
                            .map(|p| p.trim().parse::<u64>().unwrap_or(0))
                            .unwrap_or(0)
                    };
                    cur_dl = parse_f(0).max(0.0) as u64;
                    let exact_total = parse_f(1).max(0.0) as u64;
                    let est_total = parse_f(2).max(0.0) as u64;
                    if exact_total > 0 {
                        cur_total = exact_total;
                        cur_exact = true;
                    } else if est_total > 0 && !cur_exact {
                        cur_total = est_total;
                    }

                    let frag_idx = parse_u(5);
                    let frag_count = parse_u(6);
                    let raw_pct = parse_f(7).clamp(0.0, 100.0);
                    let cur_frac_opt = if frag_count > 0 && frag_idx > 0 {
                        Some(((frag_idx.min(frag_count) as f64) / (frag_count as f64)).clamp(0.0, 0.99))
                    } else if raw_pct > 0.0 {
                        Some((raw_pct / 100.0).clamp(0.0, 0.99))
                    } else {
                        None
                    };
                    if !cur_exact {
                        if let Some(cur_frac) = cur_frac_opt {
                            if cur_frac >= 0.02 && cur_dl > 0 {
                                let implied_cur = ((cur_dl as f64) / cur_frac).round() as u64;
                                cur_total = cur_total.max(implied_cur);
                            }
                        }
                    }

                    let total_dl = base_dl.saturating_add(cur_dl);
                    let stream_total = base_total.saturating_add(cur_total.max(cur_dl));
                    let mut emit_total = if stream_total > 0 {
                        stream_total.max(total_dl)
                    } else {
                        initial_total.max(total_dl)
                    };
                    if total_dl > 0 {
                        let min_total_for_99 = total_dl.saturating_add((total_dl / 99).max(1));
                        emit_total = emit_total.max(min_total_for_99);
                    }
                    let emit_dl = if emit_total > 0 {
                        total_dl.min(((emit_total as u128 * 99) / 100) as u64)
                    } else {
                        total_dl
                    };

                    let mut raw_speed = parse_f(3).max(0.0) as u64;
                    if raw_speed == 0 && total_dl > prev_dl_for_speed {
                        let dt = prev_speed_at.elapsed().as_secs_f64().max(0.05);
                        raw_speed = (((total_dl - prev_dl_for_speed) as f64) / dt).round().max(1.0) as u64;
                    }
                    if total_dl > prev_dl_for_speed {
                        prev_dl_for_speed = total_dl;
                        prev_speed_at = Instant::now();
                    }
                    let remaining = emit_total.saturating_sub(emit_dl);
                    let (mut speed_bps, eta_secs) = speed_win.push(
                        raw_speed,
                        remaining,
                        parse_f(4).max(0.0) as u64,
                    );
                    if speed_bps == 0 && (total_dl > 0 || frag_idx > 0) {
                        speed_bps = raw_speed.max(1);
                    }
                    let _ = app_c.emit(
                        "download:progress",
                        json!({
                            "taskId": task_id,
                            "downloadedBytes": emit_dl,
                            "totalBytes": emit_total,
                            "speedBps": speed_bps,
                            "etaSeconds": eta_secs,
                        }),
                    );
                }
                continue;
            }
            if let Some(c) = re_dest.as_ref().and_then(|r| r.captures(&line)) {
                let is_subtitle = c
                    .get(1)
                    .map(|m| {
                        let l = m.as_str().trim().to_lowercase();
                        [".vtt", ".srt", ".ttml", ".json3", ".lrc", ".ass"].iter().any(|e| l.ends_with(e))
                    })
                    .unwrap_or(false);
                if !is_subtitle {
                    // a new stream starts (video, then audio): keep the bytes of the finished one
                    base_dl += cur_dl;
                    base_total += cur_total.max(cur_dl);
                    cur_dl = 0;
                    cur_total = 0;
                    cur_exact = false;
                    if let Some(m) = c.get(1) {
                        detected = Some(PathBuf::from(m.as_str().trim()));
                    }
                }
            }
            if let Some(c) = re_merge.as_ref().and_then(|r| r.captures(&line)) {
                if let Some(m) = c.get(1) {
                    detected = Some(PathBuf::from(m.as_str().trim()));
                }
            }
            if let Some(c) = re_already.as_ref().and_then(|r| r.captures(&line)) {
                if let Some(m) = c.get(1) {
                    detected = Some(PathBuf::from(m.as_str().trim()));
                }
            }
        }
        (detected, base_total + cur_total.max(cur_dl), base_dl + cur_dl)
    });
    let stderr_task = tokio::spawn(stderr_tail(stderr));

    let status_res = tokio::select! {
        st = child.wait() => st,
        _ = cancel_rx.changed() => {
            if let Some(pid) = child.id() {
                kill_process_tree_async(pid).await;
            }
            let _ = child.kill().await;
            let _ = child.wait().await;
            ctrl.child_pid.store(0, Ordering::Release);
            let _ = stdout_task.await;
            let _ = stderr_task.await;
            return RunOutcome::Stopped;
        }
    };
    ctrl.child_pid.store(0, Ordering::Release);
    let (detected, _total, _dl) = stdout_task.await.unwrap_or((None, 0, 0));
    let tail = stderr_task.await.unwrap_or_default();

    if ctrl.paused.load(Ordering::Relaxed) || ctrl.cancelled.load(Ordering::Relaxed) {
        return RunOutcome::Stopped;
    }
    match status_res {
        Ok(st) if st.success() => {
            match resolve_ytdlp_final_output(final_dest_dir, rel_stem, task_temp_dir, detected) {
                Some(p) => RunOutcome::Done(p),
                None => RunOutcome::Failed("yt-dlp finished but no output file was found".to_string()),
            }
        }
        Ok(st) => RunOutcome::Failed(tail_message(
            &tail,
            format!("yt-dlp exited with code {}", st.code().unwrap_or(-1)),
        )),
        Err(e) => RunOutcome::Failed(e.to_string()),
    }
}

// ---------------------------------------------------------------------------
// Pipeline 2: ffmpeg (video playlist [+ audio playlist] -> mp4)
// ---------------------------------------------------------------------------

const MAX_MANIFEST_BYTES: usize = 2 * 1024 * 1024;

async fn fetch_playlist_text(
    state: &Arc<AppState>,
    url: &str,
    params: &StartNativeDownloadParams,
) -> Option<String> {
    let proxy_cfg = state
        .proxy_config
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    let mut map = build_headers(
        params.referer.as_deref(),
        params.cookies_json.as_deref(),
        params.headers_json.as_deref(),
    );
    let mut current_url = url.to_string();
    for hop in 0..=3 {
        if crate::blocklist::is_blocked_adult_url(&current_url, params.referer.as_deref()) {
            return None;
        }
        let (parsed, addr) = resolve_safe_target(&current_url, None).await.ok()?;
        let host = parsed.host_str().unwrap_or("");
        let client = build_http_client(&proxy_cfg, None, Some((host, addr))).ok()?;
        let resp = client
            .get(parsed.clone())
            .headers(map.clone())
            .timeout(Duration::from_secs(12))
            .send()
            .await
            .ok()?;
        let status = resp.status().as_u16();
        if is_redirect_status(status) && hop < 3 {
            if let Some(loc) = resp.headers().get(LOCATION).and_then(|v| v.to_str().ok()) {
                if let Ok(next) = parsed.join(loc) {
                    if !is_same_http_origin(&parsed, &next) {
                        strip_sensitive_redirect_headers(&mut map);
                    }
                    current_url = next.to_string();
                    continue;
                }
            }
            return None;
        }
        if !resp.status().is_success() {
            return None;
        }
        if resp
            .content_length()
            .map(|len| len > MAX_MANIFEST_BYTES as u64)
            .unwrap_or(false)
        {
            return None;
        }
        let mut stream = resp.bytes_stream();
        let mut buf = Vec::new();
        while let Some(chunk_res) = stream.next().await {
            let chunk = chunk_res.ok()?;
            if buf.len().saturating_add(chunk.len()) > MAX_MANIFEST_BYTES {
                return None;
            }
            buf.extend_from_slice(&chunk);
        }
        return Some(String::from_utf8_lossy(&buf).into_owned());
    }
    None
}

fn extract_m3u8_embedded_uris(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = line;
    while let Some(idx) = rest.find("URI=\"") {
        let after = &rest[idx + 5..];
        if let Some(end) = after.find('"') {
            let uri = after[..end].trim();
            if !uri.is_empty() {
                out.push(uri.to_string());
            }
            rest = &after[end + 1..];
        } else {
            break;
        }
    }
    out
}

async fn validate_playlist_urls_text(
    base_url: &str,
    text: &str,
    referer: Option<&str>,
) -> Result<Vec<String>, String> {
    let base = url::Url::parse(base_url).map_err(|_| "Invalid playlist base URL".to_string())?;
    let mut seen_origins: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut variant_urls: Vec<String> = Vec::new();
    let mut expect_variant = false;

    for raw_line in text.lines() {
        let l = raw_line.trim();
        if l.is_empty() {
            continue;
        }
        if l.starts_with('#') {
            if l.starts_with("#EXT-X-STREAM-INF") {
                expect_variant = true;
            }
            for raw_uri in extract_m3u8_embedded_uris(l) {
                let resolved = base
                    .join(&raw_uri)
                    .map_err(|_| "Invalid embedded playlist URI".to_string())?;
                if resolved.scheme() != "http" && resolved.scheme() != "https" {
                    return Err("Disallowed non-HTTP URI in playlist".to_string());
                }
                let resolved_str = resolved.to_string();
                if crate::blocklist::is_blocked_adult_url(&resolved_str, referer) {
                    return Err(crate::blocklist::BLOCKED_ADULT_ERROR.to_string());
                }
                let origin_key = format!(
                    "{}://{}:{:?}",
                    resolved.scheme(),
                    resolved.host_str().unwrap_or(""),
                    resolved.port_or_known_default()
                );
                if seen_origins.insert(origin_key) {
                    let _ = resolve_safe_target(&resolved_str, None).await?;
                }
            }
            continue;
        }

        let resolved = base
            .join(l)
            .map_err(|_| "Invalid playlist entry URL".to_string())?;
        if resolved.scheme() != "http" && resolved.scheme() != "https" {
            return Err("Disallowed non-HTTP segment or variant URL in playlist".to_string());
        }
        let resolved_str = resolved.to_string();
        if crate::blocklist::is_blocked_adult_url(&resolved_str, referer) {
            return Err(crate::blocklist::BLOCKED_ADULT_ERROR.to_string());
        }
        let origin_key = format!(
            "{}://{}:{:?}",
            resolved.scheme(),
            resolved.host_str().unwrap_or(""),
            resolved.port_or_known_default()
        );
        if seen_origins.insert(origin_key) {
            let _ = resolve_safe_target(&resolved_str, None).await?;
        }
        if expect_variant {
            variant_urls.push(resolved_str);
            expect_variant = false;
        }
    }

    Ok(variant_urls)
}

async fn validate_playlist_targets(
    state: &Arc<AppState>,
    url: &str,
    params: &StartNativeDownloadParams,
) -> Result<(), String> {
    let _ = resolve_safe_target(url, None).await?;
    let Some(text) = fetch_playlist_text(state, url, params).await else {
        return Ok(());
    };
    if !text.trim_start().starts_with("#EXTM3U") {
        return Ok(());
    }
    let variants = validate_playlist_urls_text(url, &text, params.referer.as_deref()).await?;
    let checks = variants.into_iter().take(3).map(|v_url| async move {
        if let Some(v_text) = fetch_playlist_text(state, &v_url, params).await {
            if v_text.trim_start().starts_with("#EXTM3U") {
                validate_playlist_urls_text(&v_url, &v_text, params.referer.as_deref()).await?;
            }
        }
        Ok::<(), String>(())
    });
    for res in futures_util::future::join_all(checks).await {
        res?;
    }
    Ok(())
}

/// Total duration (seconds) of a playlist; for a master playlist the best variant is used.
async fn playlist_duration_secs(
    state: &Arc<AppState>,
    url: &str,
    params: &StartNativeDownloadParams,
) -> f64 {
    let Some(mut text) = fetch_playlist_text(state, url, params).await else {
        return 0.0;
    };
    if text.contains("#EXT-X-STREAM-INF") {
        let mut best_bw = 0u64;
        let mut best_uri: Option<String> = None;
        let mut pending_bw: Option<u64> = None;
        for line in text.lines() {
            let l = line.trim();
            if let Some(attrs) = l.strip_prefix("#EXT-X-STREAM-INF:") {
                pending_bw = attrs
                    .split(',')
                    .find_map(|kv| kv.trim().strip_prefix("BANDWIDTH="))
                    .and_then(|v| v.parse::<u64>().ok())
                    .or(Some(0));
            } else if !l.is_empty() && !l.starts_with('#') {
                if let Some(bw) = pending_bw.take() {
                    if best_uri.is_none() || bw > best_bw {
                        best_bw = bw;
                        best_uri = Some(l.to_string());
                    }
                }
            }
        }
        let Some(uri) = best_uri else {
            return 0.0;
        };
        let Some(base) = url::Url::parse(url).ok() else {
            return 0.0;
        };
        let Ok(variant) = base.join(&uri) else {
            return 0.0;
        };
        match fetch_playlist_text(state, variant.as_str(), params).await {
            Some(t) => text = t,
            None => return 0.0,
        }
    }
    text.lines()
        .filter_map(|l| l.trim().strip_prefix("#EXTINF:"))
        .filter_map(|rest| rest.split(',').next())
        .filter_map(|d| d.trim().parse::<f64>().ok())
        .sum()
}

fn validate_http_media_url(raw: &str) -> Result<String, String> {
    if raw.is_empty() || raw.starts_with('-') || raw.chars().any(|c| c.is_whitespace()) {
        return Err("Invalid media URL: disallowed leading character or whitespace".to_string());
    }
    let parsed = url::Url::parse(raw).map_err(|_| "Invalid media URL format".to_string())?;
    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return Err("Only HTTP and HTTPS media URLs are allowed".to_string());
    }
    if parsed.host_str().is_none() {
        return Err("Media URL is missing host".to_string());
    }
    if crate::blocklist::is_blocked_adult_url(raw, None) {
        return Err(crate::blocklist::BLOCKED_ADULT_ERROR.to_string());
    }
    Ok(raw.to_string())
}

async fn run_ffmpeg_pipeline(
    app: &AppHandle,
    state: &Arc<AppState>,
    ctrl: &Arc<DownloadCtrl>,
    cancel_rx: &mut watch::Receiver<bool>,
    params: &StartNativeDownloadParams,
    video_url: &str,
    audio_url: Option<&str>,
    headers: &HlsHeaders,
    final_dest_dir: &Path,
    rel_stem: &str,
    task_temp_dir: &Path,
) -> RunOutcome {
    if ctrl.paused.load(Ordering::Relaxed)
        || ctrl.cancelled.load(Ordering::Relaxed)
        || state.is_quitting.load(Ordering::Relaxed)
    {
        return RunOutcome::Stopped;
    }
    if let Err(e) = validate_http_media_url(video_url) {
        return RunOutcome::Failed(e);
    }
    if let Err(e) = resolve_safe_target(video_url, None).await {
        return RunOutcome::Failed(e);
    }
    if let Err(e) = validate_playlist_targets(state, video_url, params).await {
        return RunOutcome::Failed(e);
    }
    if let Some(aud) = audio_url {
        if let Err(e) = validate_http_media_url(aud) {
            return RunOutcome::Failed(e);
        }
        if let Err(e) = resolve_safe_target(aud, None).await {
            return RunOutcome::Failed(e);
        }
        if let Err(e) = validate_playlist_targets(state, aud, params).await {
            return RunOutcome::Failed(e);
        }
    }
    if ctrl.paused.load(Ordering::Relaxed)
        || ctrl.cancelled.load(Ordering::Relaxed)
        || state.is_quitting.load(Ordering::Relaxed)
    {
        return RunOutcome::Stopped;
    }
    let ffmpeg_bin = match resolve_bundled_binary(app, "ffmpeg") {
        Ok(p) => p,
        Err(err) => return RunOutcome::Failed(err),
    };
    let audio_only = params.is_audio_only.unwrap_or(false);
    let ext = if audio_only { "m4a" } else { "mp4" };
    let _ = std::fs::create_dir_all(task_temp_dir);
    let _ = std::fs::create_dir_all(final_dest_dir);
    let temp_out_path = task_temp_dir.join(format!("{}.{}", rel_stem, ext));
    let final_out_path = final_dest_dir.join(format!("{}.{}", rel_stem, ext));
    let blob = ffmpeg_header_blob(headers);
    let duration = playlist_duration_secs(state, video_url, params).await;

    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-nostdin".into(),
        "-y".into(),
        "-loglevel".into(),
        "error".into(),
        "-progress".into(),
        "pipe:1".into(),
        "-nostats".into(),
    ];
    let mut inputs: Vec<&str> = vec![video_url];
    if let Some(a) = audio_url {
        inputs.push(a);
    }
    for input in &inputs {
        args.extend([
            "-protocol_whitelist".to_string(),
            "http,https,tcp,tls,crypto".to_string(),
            "-user_agent".to_string(),
            headers.user_agent.clone(),
            "-headers".to_string(),
            blob.clone(),
            "-allowed_extensions".to_string(),
            "ALL".to_string(),
            "-reconnect".to_string(),
            "1".to_string(),
            "-reconnect_streamed".to_string(),
            "1".to_string(),
            "-reconnect_delay_max".to_string(),
            "5".to_string(),
            "-i".to_string(),
            input.to_string(),
        ]);
    }
    if audio_url.is_some() {
        args.extend(["-map", "0:v:0", "-map", "1:a:0"].map(String::from));
    } else if audio_only {
        args.push("-vn".into());
    }
    args.extend(["-c", "copy", "-bsf:a", "aac_adtstoasc"].map(String::from));
    if !audio_only {
        args.extend(["-movflags", "+faststart"].map(String::from));
    }
    args.push(temp_out_path.to_string_lossy().to_string());

    let mut cmd = Command::new(&ffmpeg_bin);
    cmd.args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    if let Ok(cfg) = state.proxy_config.lock() {
        if let Some(proxy_url) = get_proxy_url(&cfg) {
            let low = proxy_url.to_ascii_lowercase();
            // ffmpeg natively supports HTTP/HTTPS proxy env vars
            if low.starts_with("http://") || low.starts_with("https://") {
                cmd.env("HTTP_PROXY", &proxy_url)
                    .env("HTTPS_PROXY", &proxy_url)
                    .env("http_proxy", &proxy_url)
                    .env("https_proxy", &proxy_url);
            }
        }
    }
    hide_tokio_cmd_window(&mut cmd);
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => return RunOutcome::Failed(format!("Could not start ffmpeg: {}", e)),
    };
    if let Some(pid) = child.id() {
        ctrl.child_pid.store(pid, Ordering::Release);
        if ctrl.paused.load(Ordering::Acquire)
            || ctrl.cancelled.load(Ordering::Acquire)
            || state.is_quitting.load(Ordering::Acquire)
        {
            kill_process_tree_async(pid).await;
            let _ = child.kill().await;
            let _ = child.wait().await;
            ctrl.child_pid.store(0, Ordering::Release);
            let _ = std::fs::remove_file(&temp_out_path);
            return RunOutcome::Stopped;
        }
    }
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let app_c = app.clone();
    let task_id = params.task_id.clone();
    let initial_total = params.total_bytes.unwrap_or(0);
    let stdout_task = tokio::spawn(async move {
        let Some(out) = stdout else { return };
        let mut lines = BufReader::new(out).lines();
        let (mut out_secs, mut size, mut speed_x) = (0.0f64, 0u64, 0.0f64);
        let (mut win_size, mut win_out_secs, mut win_at) = (0u64, 0.0f64, Instant::now());
        let (mut cached_speed_bps, mut cached_eta) = (0u64, 0u64);
        let mut live_total: u64 = 0;
        let started_at = Instant::now();
        while let Ok(Some(line)) = lines.next_line().await {
            let Some((k, v)) = line.split_once('=') else {
                continue;
            };
            let v = v.trim();
            match k {
                "out_time_us" | "out_time_ms" => {
                    if let Ok(us) = v.parse::<f64>() {
                        out_secs = (us / 1_000_000.0).max(0.0);
                    }
                }
                "total_size" => size = v.parse::<u64>().unwrap_or(size),
                "speed" => speed_x = v.trim_end_matches('x').trim().parse::<f64>().unwrap_or(0.0),
                "progress" => {
                    let win_dt = win_at.elapsed().as_secs_f64();
                    if win_dt >= 2.0 {
                        cached_speed_bps =
                            ((size.saturating_sub(win_size) as f64) / win_dt).round() as u64;
                        let avg_speed_x = ((out_secs - win_out_secs).max(0.0) / win_dt).max(0.0);
                        cached_eta = if duration > 0.0 && avg_speed_x > 0.0 {
                            ((duration - out_secs).max(0.0) / avg_speed_x).ceil() as u64
                        } else if duration > 0.0 && speed_x > 0.0 {
                            ((duration - out_secs).max(0.0) / speed_x).ceil() as u64
                        } else {
                            0
                        };
                        win_size = size;
                        win_out_secs = out_secs;
                        win_at = Instant::now();
                    } else if cached_speed_bps == 0 && size > 0 {
                        let dt = started_at.elapsed().as_secs_f64().max(0.05);
                        cached_speed_bps = ((size as f64) / dt).round().max(1.0) as u64;
                        if duration > 0.0 && speed_x > 0.0 {
                            cached_eta = ((duration - out_secs).max(0.0) / speed_x).ceil() as u64;
                        }
                    }
                    let frac = if duration > 0.0 {
                        (out_secs / duration).clamp(0.0, 0.99)
                    } else {
                        0.0
                    };
                    if frac >= 0.05 && size > 0 {
                        let est = ((size as f64) / frac).round() as u64;
                        live_total = live_total.max(est);
                    }
                    let base_total = if live_total > 0 {
                        live_total.max(size)
                    } else {
                        initial_total.max(size)
                    };
                    let emit_total = if size > 0 {
                        base_total.max(size.saturating_add((size / 99).max(1)))
                    } else {
                        base_total
                    };
                    let emit_dl = if emit_total > 0 {
                        size.min(((emit_total as u128 * 99) / 100) as u64)
                    } else {
                        size
                    };
                    let _ = app_c.emit(
                        "download:progress",
                        json!({
                            "taskId": task_id,
                            "downloadedBytes": emit_dl,
                            "totalBytes": emit_total,
                            "speedBps": cached_speed_bps,
                            "etaSeconds": cached_eta,
                        }),
                    );
                }
                _ => {}
            }
        }
    });
    let stderr_task = tokio::spawn(stderr_tail(stderr));

    let status_res = tokio::select! {
        st = child.wait() => st,
        _ = cancel_rx.changed() => {
            if let Some(pid) = child.id() {
                kill_process_tree_async(pid).await;
            }
            let _ = child.kill().await;
            let _ = child.wait().await;
            ctrl.child_pid.store(0, Ordering::Release);
            let _ = stdout_task.await;
            let _ = stderr_task.await;
            let _ = std::fs::remove_file(&temp_out_path);
            return RunOutcome::Stopped;
        }
    };
    ctrl.child_pid.store(0, Ordering::Release);
    let _ = stdout_task.await;
    let tail = stderr_task.await.unwrap_or_default();

    if ctrl.paused.load(Ordering::Relaxed) || ctrl.cancelled.load(Ordering::Relaxed) {
        let _ = std::fs::remove_file(&temp_out_path);
        return RunOutcome::Stopped;
    }
    match status_res {
        Ok(st) if st.success() && temp_out_path.exists() => {
            if let Err(e) = move_file_with_fallback(&temp_out_path, &final_out_path) {
                let _ = std::fs::remove_file(&temp_out_path);
                return RunOutcome::Failed(format!("Failed to move output file: {}", e));
            }
            RunOutcome::Done(final_out_path)
        }
        Ok(st) => {
            let _ = std::fs::remove_file(&temp_out_path);
            RunOutcome::Failed(tail_message(
                &tail,
                format!("ffmpeg exited with code {}", st.code().unwrap_or(-1)),
            ))
        }
        Err(e) => {
            let _ = std::fs::remove_file(&temp_out_path);
            RunOutcome::Failed(e.to_string())
        }
    }
}

// ---------------------------------------------------------------------------
// Validation + diagnostics
// ---------------------------------------------------------------------------

/// Demux-only test (no decoding => fast): the file must contain readable media.
async fn validate_output(
    app: &AppHandle,
    ctrl: &Arc<DownloadCtrl>,
    cancel_rx: &mut watch::Receiver<bool>,
    path: &Path,
) -> Result<bool, String> {
    if ctrl.paused.load(Ordering::Relaxed) || ctrl.cancelled.load(Ordering::Relaxed) {
        return Ok(false);
    }
    let size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    if size < 1024 {
        return Err(format!("The downloaded file is only {} bytes", size));
    }
    let Ok(ffmpeg_bin) = resolve_bundled_binary(app, "ffmpeg") else {
        return Ok(true);
    };
    let mut cmd = Command::new(&ffmpeg_bin);
    cmd.args([
        "-v", "error", "-nostdin", "-i",
    ])
    .arg(path)
    .args(["-map", "0:v?", "-map", "0:a?", "-c", "copy", "-f", "null", "-"])
    .stdout(Stdio::null())
    .stderr(Stdio::piped())
    .kill_on_drop(true);
    hide_tokio_cmd_window(&mut cmd);
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(_) => return Ok(true),
    };
    if let Some(pid) = child.id() {
        ctrl.child_pid.store(pid, Ordering::Relaxed);
    }
    let stderr_task = tokio::spawn(stderr_tail(child.stderr.take()));
    let status_res = tokio::select! {
        res = tokio::time::timeout(Duration::from_secs(240), child.wait()) => res,
        _ = cancel_rx.changed() => {
            if let Some(pid) = child.id() {
                kill_process_tree_async(pid).await;
            }
            let _ = child.kill().await;
            let _ = child.wait().await;
            let _ = stderr_task.await;
            ctrl.child_pid.store(0, Ordering::Release);
            return Ok(false);
        }
    };
    ctrl.child_pid.store(0, Ordering::Relaxed);
    let tail = stderr_task.await.unwrap_or_default();
    if ctrl.paused.load(Ordering::Relaxed) || ctrl.cancelled.load(Ordering::Relaxed) {
        return Ok(false);
    }
    match status_res {
        Ok(Ok(st)) if st.success() => Ok(true),
        Ok(Ok(_)) => Err(format!(
            "Media validation failed: {}",
            tail_message(&tail, "invalid media stream".to_string())
        )),
        _ => Ok(true), // timeout / spawn trouble: do not fail a probably-fine download
    }
}

/// HTTP status + first bytes of the playlist: makes expired tokens / blocked requests obvious.
async fn probe_diagnostics(
    state: &Arc<AppState>,
    url: &str,
    params: &StartNativeDownloadParams,
) -> String {
    let proxy_cfg = state
        .proxy_config
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    let mut map = build_headers(
        params.referer.as_deref(),
        params.cookies_json.as_deref(),
        params.headers_json.as_deref(),
    );
    let mut current_url = url.to_string();
    for hop in 0..=3 {
        if crate::blocklist::is_blocked_adult_url(&current_url, params.referer.as_deref()) {
            return format!(" [playlist blocked: {}]", crate::blocklist::BLOCKED_ADULT_ERROR);
        }
        let (parsed, addr) = match resolve_safe_target(&current_url, None).await {
            Ok(v) => v,
            Err(e) => return format!(" [playlist blocked: {}]", e),
        };
        let host = parsed.host_str().unwrap_or("");
        let client = match build_http_client(&proxy_cfg, None, Some((host, addr))) {
            Ok(c) => c,
            Err(_) => return String::new(),
        };
        match client
            .get(parsed.clone())
            .headers(map.clone())
            .timeout(Duration::from_secs(10))
            .send()
            .await
        {
            Ok(resp) => {
                let status = resp.status();
                if is_redirect_status(status.as_u16()) && hop < 3 {
                    if let Some(loc) = resp.headers().get(LOCATION).and_then(|v| v.to_str().ok()) {
                        if let Ok(next) = parsed.join(loc) {
                            if !is_same_http_origin(&parsed, &next) {
                                strip_sensitive_redirect_headers(&mut map);
                            }
                            current_url = next.to_string();
                            continue;
                        }
                    }
                }
                const MAX_DIAG_BYTES: usize = 4096;
                let mut stream = resp.bytes_stream();
                let mut buf = Vec::with_capacity(MAX_DIAG_BYTES);
                while let Some(chunk_res) = stream.next().await {
                    let Ok(chunk) = chunk_res else { break };
                    let remaining = MAX_DIAG_BYTES.saturating_sub(buf.len());
                    if remaining == 0 {
                        break;
                    }
                    let take = chunk.len().min(remaining);
                    buf.extend_from_slice(&chunk[..take]);
                    if buf.len() >= MAX_DIAG_BYTES {
                        break;
                    }
                }
                let body = String::from_utf8_lossy(&buf);
                let head: String = body.chars().take(160).collect::<String>().replace('\n', " ");
                return if status.is_success() && body.trim_start().starts_with("#EXTM3U") {
                    String::new()
                } else {
                    format!(" [playlist HTTP {}: {}]", status.as_u16(), head)
                };
            }
            Err(e) => return format!(" [playlist request failed: {}]", e),
        }
    }
    String::new()
}

// ---------------------------------------------------------------------------
// Entry point (same signature as before; called from downloader.rs)
// ---------------------------------------------------------------------------

pub async fn run_native_hls_download(
    app: AppHandle,
    state: Arc<AppState>,
    ctrl: Arc<DownloadCtrl>,
    mut cancel_rx: watch::Receiver<bool>,
    params: StartNativeDownloadParams,
) {
    let io_lock = state.task_io_lock(&params.task_id);
    let _io_guard = io_lock.lock().await;
    if !(ctrl.paused.load(Ordering::Relaxed) || ctrl.cancelled.load(Ordering::Relaxed)) {
        run_hls_inner(&app, &state, &ctrl, &mut cancel_rx, &params).await;
    }
    cleanup_active_task(&state, &params.task_id, &ctrl);
}

async fn run_hls_inner(
    app: &AppHandle,
    state: &Arc<AppState>,
    ctrl: &Arc<DownloadCtrl>,
    cancel_rx: &mut watch::Receiver<bool>,
    params: &StartNativeDownloadParams,
) {
    let task_id = params.task_id.clone();

    if crate::blocklist::is_blocked_adult_url(&params.url, params.referer.as_deref())
        || params
            .hls_audio_url
            .as_deref()
            .map(|a| crate::blocklist::is_blocked_adult_url(a, params.referer.as_deref()))
            .unwrap_or(false)
    {
        cleanup_active_task(state, &task_id, ctrl);
        emit_error(app, &task_id, crate::blocklist::BLOCKED_ADULT_ERROR.to_string());
        return;
    }

    let mut resolved_save = PathBuf::from(&params.save_path);
    if !params.allow_overwrite.unwrap_or(false) && resolved_save.exists() {
        resolved_save = unique_non_colliding_path(&resolved_save);
    }
    let final_dest_dir = resolved_save
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| app_private_temp_dir(app));
    let _ = std::fs::create_dir_all(&final_dest_dir);
    let base_no_ext = match resolved_save.extension() {
        Some(_) => resolved_save.with_extension(""),
        None => resolved_save.clone(),
    };
    let rel_stem = base_no_ext
        .file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.to_string())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "download".to_string());
    let task_temp_dir = resolve_task_temp_dir(app, &params.temp_dir, &task_id);
    state.register_task_temp(
        &task_id,
        task_temp_dir.clone(),
        Some(rel_stem.clone()),
        Some(final_dest_dir.clone()),
    );

    let (sources, direct_playlist) = candidate_sources(params);
    if sources.is_empty() {
        cleanup_active_task(state, &task_id, ctrl);
        emit_error(app, &task_id, "Missing media URL".to_string());
        return;
    }
    if let Err(e) = validate_http_media_url(&sources[0]) {
        cleanup_active_task(state, &task_id, ctrl);
        emit_error(app, &task_id, e);
        return;
    }
    let headers = collect_hls_headers(params, &sources[0]);
    let raw_audio_url: Option<String> = params
        .hls_audio_url
        .as_deref()
        .filter(|raw| !raw.is_empty())
        .filter(|_| direct_playlist || has_media_ext(&sources[0]))
        .map(strip_fragment);
    let audio_url: Option<String> = match raw_audio_url {
        Some(aud) => {
            if let Err(e) = validate_http_media_url(&aud) {
                cleanup_active_task(state, &task_id, ctrl);
                emit_error(app, &task_id, e);
                return;
            }
            Some(aud)
        }
        None => None,
    };
    let sources: Vec<String> = sources
        .into_iter()
        .filter(|s| {
            validate_http_media_url(s).is_ok()
                && !crate::blocklist::is_blocked_adult_url(s, params.referer.as_deref())
        })
        .collect();
    if sources.is_empty() {
        cleanup_active_task(state, &task_id, ctrl);
        emit_error(app, &task_id, crate::blocklist::BLOCKED_ADULT_ERROR.to_string());
        return;
    }
    let mut last_error = String::new();
    let mut skip_direct_in_ytdlp = false;

    // A) a video-only variant with its own audio playlist: only ffmpeg can mux that pair
    if let Some(aud) = audio_url.as_deref() {
        match run_ffmpeg_pipeline(
            app,
            state,
            ctrl,
            cancel_rx,
            params,
            &sources[0],
            Some(aud),
            &headers,
            &final_dest_dir,
            &rel_stem,
            &task_temp_dir,
        )
        .await
        {
            RunOutcome::Done(p) => {
                return finish(app, state, ctrl, cancel_rx, params, p, &task_temp_dir).await;
            }
            RunOutcome::Stopped => {
                cleanup_if_cancelled(state, ctrl, &task_id, &task_temp_dir).await;
                return;
            }
            RunOutcome::Failed(e) => {
                last_error = e;
                // a plain yt-dlp run on the video-only playlist would give a SILENT video
                skip_direct_in_ytdlp = true;
            }
        }
    }

    // B) yt-dlp (page URL / master playlist / any playlist)
    for (i, src) in sources.iter().enumerate() {
        if i == 0 && skip_direct_in_ytdlp {
            continue;
        }
        let mut prev_err = String::new();
        for mode in [YtMode::Full, YtMode::Gentle, YtMode::Minimal, YtMode::FfmpegDl] {
            if mode == YtMode::Gentle && !needs_backoff(&prev_err) {
                continue;
            }
            match run_ytdlp_pipeline(
                app,
                state,
                ctrl,
                cancel_rx,
                params,
                src,
                mode,
                &headers,
                &final_dest_dir,
                &rel_stem,
                &task_temp_dir,
            )
            .await
            {
                RunOutcome::Done(p) => {
                    return finish(app, state, ctrl, cancel_rx, params, p, &task_temp_dir).await;
                }
                RunOutcome::Stopped => {
                    cleanup_if_cancelled(state, ctrl, &task_id, &task_temp_dir).await;
                    return;
                }
                RunOutcome::Failed(e) => {
                    if is_drm_error(&e) {
                        cleanup_active_task(state, &task_id, ctrl);
                        emit_error(
                            app,
                            &task_id,
                            "This stream is DRM-protected and cannot be downloaded.".to_string(),
                        );
                        return;
                    }
                    prev_err = e.clone();
                    let short: String = e.chars().take(220).collect();
                    last_error = if last_error.is_empty() {
                        format!("{}: {}", mode.label(), short)
                    } else {
                        format!("{} | {}: {}", last_error, mode.label(), short)
                    };
                }
            }
        }
    }

    // C) direct playlist: let ffmpeg try it as is (it picks the best variant by itself)
    if direct_playlist && audio_url.is_none() {
        match run_ffmpeg_pipeline(
            app,
            state,
            ctrl,
            cancel_rx,
            params,
            &sources[0],
            None,
            &headers,
            &final_dest_dir,
            &rel_stem,
            &task_temp_dir,
        )
        .await
        {
            RunOutcome::Done(p) => {
                return finish(app, state, ctrl, cancel_rx, params, p, &task_temp_dir).await;
            }
            RunOutcome::Stopped => {
                cleanup_if_cancelled(state, ctrl, &task_id, &task_temp_dir).await;
                return;
            }
            RunOutcome::Failed(e) => {
                if last_error.is_empty() {
                    last_error = e;
                } else {
                    last_error = format!("{} | ffmpeg: {}", last_error, e);
                }
            }
        }
    }

    let diag = if direct_playlist {
        probe_diagnostics(state, &sources[0], params).await
    } else {
        String::new()
    };
    cleanup_active_task(state, &task_id, ctrl);
    emit_error(
        app,
        &task_id,
        format!(
            "HLS download failed: {}{}",
            if last_error.is_empty() { "unknown error".to_string() } else { last_error },
            diag
        ),
    );
}

async fn finish(
    app: &AppHandle,
    state: &Arc<AppState>,
    ctrl: &Arc<DownloadCtrl>,
    cancel_rx: &mut watch::Receiver<bool>,
    params: &StartNativeDownloadParams,
    path: PathBuf,
    task_temp_dir: &Path,
) {
    match validate_output(app, ctrl, cancel_rx, &path).await {
        Ok(true) => {}
        Ok(false) => {
            if ctrl.cancelled.load(Ordering::Relaxed)
                && !ctrl.paused.load(Ordering::Relaxed)
                && !state.is_quitting.load(Ordering::Relaxed)
            {
                let _ = std::fs::remove_file(&path);
                remove_dir_all_with_retry(task_temp_dir).await;
                state.unregister_task_temp(&params.task_id);
            }
            cleanup_active_task(state, &params.task_id, ctrl);
            return;
        }
        Err(msg) => {
            let _ = std::fs::remove_file(&path);
            remove_dir_all_with_retry(task_temp_dir).await;
            state.unregister_task_temp(&params.task_id);
            cleanup_active_task(state, &params.task_id, ctrl);
            emit_error(app, &params.task_id, msg);
            return;
        }
    }
    crate::downloader::download_external_subtitles(state, params, &path).await;
    remove_dir_all_with_retry(task_temp_dir).await;
    state.unregister_task_temp(&params.task_id);
    let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    let fp = path.clone();
    let sha256 = tokio::task::spawn_blocking(move || compute_file_sha256(&fp).ok())
        .await
        .ok()
        .flatten();
    cleanup_active_task(state, &params.task_id, ctrl);
    let _ = app.emit(
        "download:progress",
        json!({
            "taskId": params.task_id,
            "done": true,
            "savePath": path.to_string_lossy(),
            "fileName": path
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| params.file_name.clone()),
            "downloadedBytes": size,
            "totalBytes": size,
            "sha256": sha256,
        }),
    );
}
