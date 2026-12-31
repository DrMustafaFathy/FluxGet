use crate::state::{
    get_active_network_interfaces, get_proxy_url, hide_tokio_cmd_window, kill_process_tree,
    kill_process_tree_async, resolve_bundled_binary, resolve_safe_target, AppState, DownloadCtrl,
    ExtractCacheEntry, MetaFlushSnapshot, ProxyConfig, SegmentProgress, TorrentCtrl,
};
use base64::Engine;
use futures_util::StreamExt;
use regex::Regex;
use reqwest::header::{
    HeaderMap, HeaderName, HeaderValue, ACCEPT_RANGES, AUTHORIZATION, CONTENT_DISPOSITION,
    CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE, COOKIE, LOCATION, PROXY_AUTHORIZATION, RANGE,
    REFERER, USER_AGENT,
};
use reqwest::{Client, Method};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet, VecDeque};
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::watch;

const CHROME_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeResult {
    pub ok: bool,
    pub status: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub final_url: Option<String>,
    pub total_bytes: u64,
    pub accept_ranges: bool,
    pub content_type: String,
    pub file_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartNativeDownloadParams {
    pub task_id: String,
    pub url: String,
    pub file_name: String,
    pub save_path: String,
    pub temp_dir: String,
    pub connections: usize,
    pub bandwidth_limit_kbps: u64,
    pub global_bandwidth_limit_kbps: u64,
    pub total_bytes: Option<u64>,
    pub referer: Option<String>,
    pub cookies_json: Option<String>,
    pub headers_json: Option<String>,
    pub format_id: Option<String>,
    pub is_audio_only: Option<bool>,
    pub is_hls: Option<bool>,
    pub hls_audio_url: Option<String>,
    pub subtitle_urls: Option<Vec<String>>,
    pub stream_type: Option<String>,
    pub quality: Option<String>,
    pub user_agent: Option<String>,
    pub origin: Option<String>,
    pub convert_to_mp4: Option<bool>,
    pub segments: Option<Vec<SegmentProgress>>,
    pub bound_interface_ips: Option<Vec<String>>,
    pub interface_limits_kbps: Option<HashMap<String, u64>>,
    pub allow_overwrite: Option<bool>,
    pub expected_sha256: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDownloadParams {
    pub task_id: Option<String>,
    pub bandwidth_limit_kbps: Option<u64>,
    pub global_bandwidth_limit_kbps: Option<u64>,
    pub interface_limits_kbps: Option<HashMap<String, u64>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartTorrentParams {
    pub task_id: String,
    pub source_uri: String,
    pub save_dir: String,
    pub parent_dir: Option<String>,
    pub torrent_name: Option<String>,
    pub torrent_base64: Option<String>,
    pub bandwidth_limit_kbps: Option<u64>,
    pub selected_file_indexes: Option<Vec<usize>>,
    pub sequential: Option<bool>,
    pub seed_after_complete: Option<bool>,
    pub upload_limit_kbps: Option<u64>,
    #[serde(default)]
    pub bound_interface_ips: Option<Vec<String>>,
}

pub(crate) fn clean_hdr(s: &str) -> String {
    s.chars()
        .filter(|c| *c != '\r' && *c != '\n' && *c != '\0')
        .collect::<String>()
        .trim()
        .to_string()
}

pub(crate) struct SpeedEtaWindow {
    window_start: Instant,
    speed_sum: u128,
    speed_samples: u64,
    cached_speed: u64,
    cached_eta: u64,
    initialized: bool,
}

impl SpeedEtaWindow {
    pub(crate) fn new() -> Self {
        Self {
            window_start: Instant::now(),
            speed_sum: 0,
            speed_samples: 0,
            cached_speed: 0,
            cached_eta: 0,
            initialized: false,
        }
    }

    pub(crate) fn push(
        &mut self,
        instant_speed: u64,
        remaining_bytes: u64,
        fallback_eta: u64,
    ) -> (u64, u64) {
        self.speed_sum = self.speed_sum.saturating_add(instant_speed as u128);
        self.speed_samples = self.speed_samples.saturating_add(1);
        let elapsed = self.window_start.elapsed().as_secs_f64();
        if elapsed >= 2.0 {
            let avg = if self.speed_samples > 0 {
                (self.speed_sum / (self.speed_samples as u128)) as u64
            } else {
                0
            };
            self.cached_speed = avg;
            self.cached_eta = if avg > 0 && remaining_bytes > 0 {
                (remaining_bytes + avg - 1) / avg
            } else if avg > 0 {
                fallback_eta
            } else {
                0
            };
            self.speed_sum = 0;
            self.speed_samples = 0;
            self.window_start = Instant::now();
            self.initialized = true;
        }
        if !self.initialized {
            let avg = if self.speed_samples > 0 {
                (self.speed_sum / (self.speed_samples as u128)) as u64
            } else {
                0
            };
            let eta = if avg > 0 && remaining_bytes > 0 {
                (remaining_bytes + avg - 1) / avg
            } else if avg > 0 {
                fallback_eta
            } else {
                0
            };
            (avg, eta)
        } else {
            (self.cached_speed, self.cached_eta)
        }
    }
}

pub(crate) fn build_headers(
    referer: Option<&str>,
    cookies_json: Option<&str>,
    headers_json: Option<&str>,
) -> HeaderMap {
    let mut map = HeaderMap::new();
    map.insert(USER_AGENT, HeaderValue::from_static(CHROME_UA));
    if let Some(r) = referer {
        let cr = clean_hdr(r);
        if cr.starts_with("http://") || cr.starts_with("https://") {
            if let Ok(val) = HeaderValue::from_str(&cr) {
                map.insert(REFERER, val);
            }
        }
    }
    if let Some(c) = cookies_json {
        let trimmed = clean_hdr(c);
        if !trimmed.is_empty() {
            if let Ok(val) = HeaderValue::from_str(&trimmed) {
                map.insert(COOKIE, val);
            }
        }
    }
    if let Some(raw_json) = headers_json {
        if let Ok(parsed) = serde_json::from_str::<HashMap<String, Value>>(raw_json) {
            for (k, v) in parsed {
                let ck = clean_hdr(&k);
                let low = ck.to_lowercase();
                if ck.is_empty()
                    || matches!(
                        low.as_str(),
                        "host"
                            | "content-length"
                            | "connection"
                            | "transfer-encoding"
                            | "upgrade"
                            | "keep-alive"
                            | "te"
                            | "proxy-authorization"
                    )
                {
                    continue;
                }
                if let Some(s) = v.as_str() {
                    let cs = clean_hdr(s);
                    if cs.is_empty() {
                        continue;
                    }
                    if let (Ok(hn), Ok(hv)) = (
                        HeaderName::from_bytes(ck.as_bytes()),
                        HeaderValue::from_str(&cs),
                    ) {
                        map.insert(hn, hv);
                    }
                }
            }
        }
    }
    map
}

#[derive(Hash, PartialEq, Eq, Clone)]
struct HttpClientCacheKey {
    proxy_url: Option<String>,
    bound_ip: Option<IpAddr>,
    resolved_host: Option<String>,
    resolved_addr: Option<std::net::SocketAddr>,
}

fn http_client_cache() -> &'static Mutex<HashMap<HttpClientCacheKey, Client>> {
    static CACHE: OnceLock<Mutex<HashMap<HttpClientCacheKey, Client>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn build_http_client(
    proxy_cfg: &ProxyConfig,
    bound_ip: Option<IpAddr>,
    resolved_override: Option<(&str, std::net::SocketAddr)>,
) -> Result<Client, String> {
    let proxy_url = get_proxy_url(proxy_cfg);
    let proxy_is_loopback = proxy_url
        .as_deref()
        .and_then(|u| url::Url::parse(u).ok())
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
        .map(|h| h == "127.0.0.1" || h == "localhost" || h == "::1" || h == "[::1]")
        .unwrap_or(false);
    let effective_ip = bound_ip.filter(|ip| !proxy_is_loopback || ip.is_loopback());
    let (resolved_host, resolved_addr) = if proxy_url.is_none() {
        match resolved_override {
            Some((h, a)) => (Some(h.to_ascii_lowercase()), Some(a)),
            None => (None, None),
        }
    } else {
        (None, None)
    };
    let key = HttpClientCacheKey {
        proxy_url: proxy_url.clone(),
        bound_ip: effective_ip,
        resolved_host: resolved_host.clone(),
        resolved_addr,
    };
    if let Ok(guard) = http_client_cache().lock() {
        if let Some(cached) = guard.get(&key) {
            return Ok(cached.clone());
        }
    }

    let mut builder = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(15))
        .tcp_nodelay(true)
        .tcp_keepalive(Some(Duration::from_secs(30)))
        .pool_max_idle_per_host(32);
    if let Some(ip) = effective_ip {
        builder = builder.local_address(ip);
    }
    if let Some(ref p_url) = proxy_url {
        let proxy = reqwest::Proxy::all(p_url).map_err(|e| format!("Invalid proxy: {}", e))?;
        builder = builder.proxy(proxy);
    } else if let (Some(ref host), Some(addr)) = (&resolved_host, resolved_addr) {
        builder = builder.resolve(host, addr);
    }
    let client = builder
        .build()
        .map_err(|e| format!("Failed to construct HTTP client: {}", e))?;
    if let Ok(mut guard) = http_client_cache().lock() {
        if guard.len() >= 64 {
            guard.clear();
        }
        guard.insert(key, client.clone());
    }
    Ok(client)
}

pub(crate) fn is_redirect_status(status: u16) -> bool {
    matches!(status, 301 | 302 | 303 | 307 | 308)
}

fn percent_decode_utf8(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex_str) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex_str, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn sanitize_leaf_filename(raw: &str) -> String {
    let leaf = raw
        .trim()
        .trim_matches(|c| c == '"' || c == '\'')
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .trim();
    let cleaned: String = leaf
        .chars()
        .map(|c| {
            if matches!(c, '<' | '>' | ':' | '"'| '/' | '\\' | '|' | '?' | '*') || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    let mut name = cleaned.trim().trim_end_matches(['.', ' ']).to_string();
    if name.is_empty() || name == "." || name == ".." {
        return String::new();
    }
    let stem_upper = name.split('.').next().unwrap_or(&name).to_ascii_uppercase();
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
        name = format!("{}{}", stem.trim_end_matches(['.', ' ']), ext);
    }
    name
}

fn re_file_ext() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\.[a-zA-Z0-9]{1,8}$").unwrap())
}

fn re_hex_name() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[a-fA-F0-9-]{20,}$").unwrap())
}

fn re_tok_name() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[a-zA-Z0-9_-]{24,}$").unwrap())
}

fn re_cd_star() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"(?i)filename\*\s*=\s*(?:utf-8'')?["']?([^"';\r\n]+)"#).unwrap())
}

fn re_cd_plain() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"(?i)filename\s*=\s*["']?([^"';\r\n]+)"#).unwrap())
}

fn is_hash_or_generic_filename(name: &str) -> bool {
    let clean = name.trim();
    if clean.is_empty() {
        return true;
    }
    let low = clean.to_lowercase();
    if matches!(
        low.as_str(),
        "download" | "download.bin" | "file.bin" | "blob" | "index.html"
    ) {
        return true;
    }
    let has_ext = re_file_ext().is_match(clean);
    if !has_ext {
        if re_hex_name().is_match(clean) || re_tok_name().is_match(clean) {
            return true;
        }
    }
    false
}

fn parse_content_disposition_filename(disp: &str) -> Option<String> {
    if let Some(caps) = re_cd_star().captures(disp) {
        if let Some(m) = caps.get(1) {
            let decoded = percent_decode_utf8(m.as_str().trim());
            let clean = sanitize_leaf_filename(&decoded);
            if !clean.is_empty() {
                return Some(clean);
            }
        }
    }
    if let Some(caps) = re_cd_plain().captures(disp) {
        if let Some(m) = caps.get(1) {
            let raw = m.as_str().trim();
            let decoded = if raw.contains('%') {
                percent_decode_utf8(raw)
            } else {
                raw.to_string()
            };
            let clean = sanitize_leaf_filename(&decoded);
            if !clean.is_empty() {
                return Some(clean);
            }
        }
    }
    None
}

fn extension_from_content_type(ct: &str) -> Option<&'static str> {
    let base = ct.split(';').next().unwrap_or("").trim().to_lowercase();
    match base.as_str() {
        "application/zip" | "application/x-zip-compressed" => Some("zip"),
        "application/x-7z-compressed" => Some("7z"),
        "application/x-rar-compressed" | "application/vnd.rar" => Some("rar"),
        "application/gzip" | "application/x-gzip" => Some("gz"),
        "application/pdf" => Some("pdf"),
        "application/x-msdownload" | "application/vnd.microsoft.portable-executable" => Some("exe"),
        "application/x-msi" => Some("msi"),
        "application/x-bittorrent" => Some("torrent"),
        "video/mp4" => Some("mp4"),
        "video/webm" => Some("webm"),
        "video/x-matroska" => Some("mkv"),
        "audio/mpeg" => Some("mp3"),
        "audio/mp4" => Some("m4a"),
        "image/png" => Some("png"),
        "image/jpeg" => Some("jpg"),
        _ => None,
    }
}

fn extract_filename(headers: &HeaderMap, parsed: &url::Url, content_type: &str) -> String {
    if let Some(disp) = headers
        .get(CONTENT_DISPOSITION)
        .and_then(|v| v.to_str().ok())
    {
        if let Some(name) = parse_content_disposition_filename(disp) {
            if !is_hash_or_generic_filename(&name) {
                return name;
            }
        }
    }

    for (k, v) in parsed.query_pairs() {
        let lk = k.to_lowercase();
        if matches!(
            lk.as_str(),
            "rscd" | "response-content-disposition" | "content-disposition"
        ) {
            if let Some(name) = parse_content_disposition_filename(&v) {
                if !is_hash_or_generic_filename(&name) {
                    return name;
                }
            }
        } else if matches!(lk.as_str(), "filename" | "file" | "name" | "download")
            && !v.starts_with("http")
        {
            let clean = sanitize_leaf_filename(&v);
            if !clean.is_empty() && !is_hash_or_generic_filename(&clean) {
                return clean;
            }
        }
    }

    let fallback_raw = parsed
        .path_segments()
        .and_then(|segs| segs.filter(|s| !s.is_empty()).last())
        .unwrap_or("download.bin");
    let decoded = sanitize_leaf_filename(&percent_decode_utf8(fallback_raw));

    let has_ext = re_file_ext().is_match(&decoded);
    if !has_ext {
        if let Some(ext) = extension_from_content_type(content_type) {
            if is_hash_or_generic_filename(&decoded) {
                let prefix: String = decoded.chars().take(8).collect();
                return format!("download_{}.{}", prefix, ext);
            }
            return format!("{}.{}", decoded, ext);
        }
    }

    if decoded.is_empty() {
        "download.bin".to_string()
    } else {
        decoded
    }
}

pub(crate) fn is_same_http_origin(a: &url::Url, b: &url::Url) -> bool {
    let scheme_eq = a.scheme().eq_ignore_ascii_case(b.scheme());
    let host_eq = match (a.host_str(), b.host_str()) {
        (Some(ha), Some(hb)) => ha.eq_ignore_ascii_case(hb),
        _ => false,
    };
    let port_eq = a.port_or_known_default() == b.port_or_known_default();
    scheme_eq && host_eq && port_eq
}

pub(crate) fn strip_sensitive_redirect_headers(headers: &mut HeaderMap) {
    headers.remove(COOKIE);
    headers.remove(AUTHORIZATION);
    headers.remove(PROXY_AUTHORIZATION);
}

pub async fn probe_url_internal(
    state: &Arc<AppState>,
    raw_url: &str,
    referer: Option<&str>,
    cookies_json: Option<&str>,
    headers_json: Option<&str>,
) -> Result<ProbeResult, String> {
    probe_url_internal_with_interfaces(state, raw_url, referer, cookies_json, headers_json, &[]).await
}

pub async fn probe_url_internal_with_interfaces(
    state: &Arc<AppState>,
    raw_url: &str,
    referer: Option<&str>,
    cookies_json: Option<&str>,
    headers_json: Option<&str>,
    bound_ips: &[IpAddr],
) -> Result<ProbeResult, String> {
    if crate::blocklist::is_blocked_adult_url(raw_url, referer) {
        return Err(crate::blocklist::BLOCKED_ADULT_ERROR.to_string());
    }
    if bound_ips.is_empty() {
        return probe_url_single_route(state, raw_url, referer, cookies_json, headers_json, None).await;
    }
    let mut last_err: Option<String> = None;
    // Try default route first (fast path), then each selected interface if default fails
    let mut candidates: Vec<Option<IpAddr>> = Vec::with_capacity(bound_ips.len() + 1);
    candidates.push(None);
    for ip in bound_ips {
        candidates.push(Some(*ip));
    }
    for cand_ip in candidates {
        match probe_url_single_route(state, raw_url, referer, cookies_json, headers_json, cand_ip).await {
            Ok(p) => return Ok(p),
            Err(e) => {
                if e == crate::blocklist::BLOCKED_ADULT_ERROR {
                    return Err(e);
                }
                last_err = Some(e);
            }
        }
    }
    Err(last_err.unwrap_or_else(|| "Probe failed on all interfaces".to_string()))
}

async fn probe_url_single_route(
    state: &Arc<AppState>,
    raw_url: &str,
    referer: Option<&str>,
    cookies_json: Option<&str>,
    headers_json: Option<&str>,
    bound_ip: Option<IpAddr>,
) -> Result<ProbeResult, String> {
    if crate::blocklist::is_blocked_adult_url(raw_url, referer) {
        return Err(crate::blocklist::BLOCKED_ADULT_ERROR.to_string());
    }
    let proxy_cfg = state
        .proxy_config
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    let mut headers = build_headers(referer, cookies_json, headers_json);
    let mut current_url = raw_url.to_string();
    let need_v4 = bound_ip.map(|ip| ip.is_ipv4());

    for hop in 0..=6 {
        if crate::blocklist::is_blocked_adult_url(&current_url, referer) {
            return Err(crate::blocklist::BLOCKED_ADULT_ERROR.to_string());
        }
        let (parsed, addr) = resolve_safe_target(&current_url, need_v4).await?;
        let host = parsed.host_str().unwrap_or("");
        let client = build_http_client(&proxy_cfg, bound_ip, Some((host, addr)))?;

        let head_attempt = tokio::time::timeout(
            Duration::from_secs(5),
            client
                .request(Method::HEAD, parsed.clone())
                .headers(headers.clone())
                .send(),
        )
        .await;

        let mut status: u16 = 0;
        let mut resp_headers = HeaderMap::new();
        let mut need_range_fallback = true;

        if let Ok(Ok(resp)) = head_attempt {
            status = resp.status().as_u16();
            resp_headers = resp.headers().clone();

            if is_redirect_status(status) && hop < 6 {
                if let Some(loc) = resp_headers.get(LOCATION).and_then(|v| v.to_str().ok()) {
                    if let Ok(next) = parsed.join(loc) {
                        if !is_same_http_origin(&parsed, &next) {
                            strip_sensitive_redirect_headers(&mut headers);
                        }
                        current_url = next.to_string();
                        continue;
                    }
                }
            }

            let head_has_ranges = resp_headers
                .get(ACCEPT_RANGES)
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_lowercase().contains("bytes"))
                .unwrap_or(false);
            let head_len = resp_headers.get(CONTENT_LENGTH).is_some();
            let head_ct = resp_headers
                .get(CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("application/octet-stream");
            let head_has_disp = resp_headers.get(CONTENT_DISPOSITION).is_some();
            let head_candidate_name = extract_filename(&resp_headers, &parsed, head_ct);

            need_range_fallback = matches!(status, 405 | 501 | 403 | 400)
                || ((200..300).contains(&status)
                    && (!head_has_ranges
                        || !head_len
                        || (!head_has_disp && is_hash_or_generic_filename(&head_candidate_name))));
        }

        if need_range_fallback {
            let mut range_headers = headers.clone();
            range_headers.insert(RANGE, HeaderValue::from_static("bytes=0-0"));
            match tokio::time::timeout(
                Duration::from_secs(6),
                client
                    .request(Method::GET, parsed.clone())
                    .headers(range_headers)
                    .send(),
            )
            .await
            {
                Ok(Ok(r_resp)) => {
                    let r_status = r_resp.status().as_u16();
                    let r_headers = r_resp.headers().clone();
                    if is_redirect_status(r_status) && hop < 6 {
                        if let Some(loc) = r_headers.get(LOCATION).and_then(|v| v.to_str().ok()) {
                            if let Ok(next) = parsed.join(loc) {
                                if !is_same_http_origin(&parsed, &next) {
                                    strip_sensitive_redirect_headers(&mut headers);
                                }
                                current_url = next.to_string();
                                continue;
                            }
                        }
                    }
                    if r_status == 206 || (200..300).contains(&r_status) || status == 0 {
                        status = r_status;
                        resp_headers = r_headers;
                    }
                }
                Ok(Err(e)) if status == 0 => return Err(e.to_string()),
                Err(_) if status == 0 => return Err("Probe timed out".to_string()),
                _ => {}
            }
        }

        let content_range = resp_headers
            .get(CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        let total_from_range = content_range
            .rsplit('/')
            .next()
            .and_then(|s| s.trim().parse::<u64>().ok());
        let total_from_len = resp_headers
            .get(CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.trim().parse::<u64>().ok());
        let total_bytes = total_from_range.or(total_from_len).unwrap_or(0);

        let accept_ranges = status == 206
            || resp_headers
                .get(ACCEPT_RANGES)
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_lowercase().contains("bytes"))
                .unwrap_or(false);

        let content_type = resp_headers
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("application/octet-stream")
            .to_string();

        let file_name = extract_filename(&resp_headers, &parsed, &content_type);

        return Ok(ProbeResult {
            ok: (200..300).contains(&status) || status == 206,
            status,
            final_url: Some(parsed.to_string()),
            total_bytes,
            accept_ranges,
            content_type,
            file_name,
            error: None,
        });
    }

    Err("Too many redirects".to_string())
}

pub fn is_video_page_url(raw_url: &str) -> bool {
    let re = Regex::new(
        r"(?i)(?:youtube\.com/(?:watch|shorts|playlist)|youtu\.be/|vimeo\.com/(?:.*/)?\d+|(?:geo\.)?dailymotion\.com/(?:embed/)?(?:video|player)|dai\.ly/|twitch\.tv/|tiktok\.com/(?:@[^/]+/video/\d+|video/\d+|t/\w+)|(?:vm|vt)\.tiktok\.com/\w+|facebook\.com/.*(?:video|reel|watch)|fb\.watch/|instagram\.com/(?:reel|reels|p|tv)/|(?:x|twitter)\.com/.*/status|reddit\.com/r/.*/comments|streamable\.com/|rumble\.com/|bilibili\.com/video|ok\.ru/(?:video|videoembed|live)|(?:vk\.com|vkvideo\.ru|vk\.ru)/(?:video|clip|video_ext\.php|playlist/.*video|.*[?&]z=(?:video|clip))|rutube\.ru/(?:video|play/embed)|my\.mail\.ru/)",
    );
    re.map(|r| r.is_match(raw_url)).unwrap_or(false)
}

// ---------------------------------------------------------------------------
// yt-dlp speed helpers
// ---------------------------------------------------------------------------

/// Set to false to disable re-using the extraction result when downloading.
const YTDLP_REUSE_INFO: bool = true;

/// yt-dlp needs an external JS runtime (Deno) to solve YouTube's JS challenges.
/// Without it yt-dlp falls back to a slow deprecated path and may miss formats.
fn ytdlp_js_runtime_args(app: &AppHandle) -> Vec<String> {
    match resolve_bundled_binary(app, "deno") {
        Ok(deno) => vec![
            "--js-runtimes".to_string(),
            format!("deno:{}", deno.to_string_lossy()),
        ],
        Err(_) => Vec::new(),
    }
}

fn ytdlp_info_cache_path(app: &AppHandle, url: &str) -> PathBuf {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    url.hash(&mut h);
    app_private_temp_dir(app).join(format!("fluxget_ytinfo_{:016x}.json", h.finish()))
}

fn fresh_ytdlp_info_path(app: &AppHandle, url: &str, max_age_secs: u64) -> Option<PathBuf> {
    let p = ytdlp_info_cache_path(app, url);
    let meta = std::fs::metadata(&p).ok()?;
    let age = meta.modified().ok()?.elapsed().ok()?;
    if age.as_secs() <= max_age_secs {
        Some(p)
    } else {
        None
    }
}

/// Deletes a temp file that holds secrets when it goes out of scope (every exit path).
pub(crate) struct TempSecretFile(pub(crate) Option<PathBuf>);
impl Drop for TempSecretFile {
    fn drop(&mut self) {
        if let Some(p) = self.0.take() {
            let _ = std::fs::remove_file(p);
        }
    }
}

/// Quote a value for a yt-dlp config file line (shlex rules inside double quotes).
pub(crate) fn escape_ytdlp_config_value(v: &str) -> String {
    v.replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\r', "")
        .replace('\n', "")
}

pub(crate) fn random_uuid_v4() -> String {
    use std::hash::{BuildHasher, Hasher};
    let s1 = std::collections::hash_map::RandomState::new();
    let mut h1 = s1.build_hasher();
    h1.write_u64(0x9e37_79b9_7f4a_7c15);
    let a = h1.finish();
    let s2 = std::collections::hash_map::RandomState::new();
    let mut h2 = s2.build_hasher();
    h2.write_u64(0xbf58_476d_1ce4_e5b9);
    let b = h2.finish();
    let mut bytes = [0u8; 16];
    bytes[..8].copy_from_slice(&a.to_le_bytes());
    bytes[8..].copy_from_slice(&b.to_le_bytes());
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[0], bytes[1], bytes[2], bytes[3],
        bytes[4], bytes[5], bytes[6], bytes[7],
        bytes[8], bytes[9], bytes[10], bytes[11],
        bytes[12], bytes[13], bytes[14], bytes[15]
    )
}

pub(crate) fn app_private_temp_dir(app: &AppHandle) -> PathBuf {
    let dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("temp");
    let _ = std::fs::create_dir_all(&dir);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
    }
    dir
}

pub(crate) fn write_private_temp_file(dir: &Path, name: &str, contents: &[u8]) -> Option<PathBuf> {
    use std::io::Write;
    let path = dir.join(name);
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts.open(&path).ok()?;
    if file.write_all(contents).is_err() {
        drop(file);
        let _ = std::fs::remove_file(&path);
        return None;
    }
    Some(path)
}

pub(crate) fn sanitize_task_id(task_id: &str) -> String {
    let sanitized: String = task_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if sanitized.is_empty() {
        format!("task_{}", random_uuid_v4())
    } else {
        sanitized
    }
}

pub(crate) fn resolve_task_temp_dir(
    app: &AppHandle,
    configured_temp_dir: &str,
    task_id: &str,
) -> PathBuf {
    let trimmed = configured_temp_dir.trim();
    let base = if !trimmed.is_empty() {
        PathBuf::from(trimmed)
    } else {
        app_private_temp_dir(app)
    };
    let dir = base.join(sanitize_task_id(task_id));
    let _ = std::fs::create_dir_all(&dir);
    dir
}

pub(crate) async fn remove_dir_all_with_retry(dir: &Path) {
    if !dir.exists() {
        return;
    }
    for attempt in 0..6 {
        match std::fs::remove_dir_all(dir) {
            Ok(()) => return,
            Err(_) if attempt < 5 => {
                tokio::time::sleep(Duration::from_millis(80)).await;
            }
            Err(_) => return,
        }
    }
}

pub(crate) fn move_file_with_fallback(src: &Path, dst: &Path) -> std::io::Result<()> {
    if src == dst {
        return Ok(());
    }
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent)?;
    }
    if std::fs::rename(src, dst).is_ok() {
        return Ok(());
    }
    let stage_name = format!(
        ".fluxget_stage_{}_{}",
        random_uuid_v4(),
        dst.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("output")
    );
    let stage_path = dst
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(stage_name);
    if let Err(e) = std::fs::copy(src, &stage_path) {
        let _ = std::fs::remove_file(&stage_path);
        return Err(e);
    }
    if let Err(e) = std::fs::rename(&stage_path, dst) {
        let _ = std::fs::remove_file(&stage_path);
        return Err(e);
    }
    let _ = std::fs::remove_file(src);
    Ok(())
}

pub(crate) fn is_temp_or_sidecar_name(lower_name: &str) -> bool {
    lower_name.ends_with(".part")
        || lower_name.contains(".part-frag")
        || lower_name.contains(".part.")
        || lower_name.ends_with(".ytdl")
        || lower_name.ends_with(".aria2")
        || lower_name.ends_with(".vtt")
        || lower_name.ends_with(".srt")
        || lower_name.ends_with(".ttml")
        || lower_name.ends_with(".json3")
        || lower_name.ends_with(".lrc")
        || lower_name.ends_with(".ass")
}

fn is_in_dir(path: &Path, dir: &Path) -> bool {
    if let (Ok(p_can), Ok(d_can)) = (std::fs::canonicalize(path), std::fs::canonicalize(dir)) {
        return p_can.starts_with(&d_can);
    }
    path.parent().map(|p| p == dir).unwrap_or(false)
}

fn find_non_temp_by_stem(dir: &Path, rel_stem: &str) -> Option<PathBuf> {
    const MEDIA_EXTS: &[&str] = &[
        "mp4", "mkv", "webm", "m4a", "mp3", "ts", "opus", "ogg", "m4v", "mov", "flv", "aac", "wav",
    ];
    for ext in MEDIA_EXTS {
        let cand = dir.join(format!("{}.{}", rel_stem, ext));
        if cand.is_file() {
            return Some(cand);
        }
    }
    let entries = std::fs::read_dir(dir).ok()?;
    let mut best: Option<(u64, PathBuf)> = None;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let fname = entry.file_name().to_string_lossy().to_string();
        let matches_stem = fname == rel_stem
            || fname
                .strip_prefix(rel_stem)
                .map(|rest| rest.starts_with('.'))
                .unwrap_or(false);
        if !matches_stem {
            continue;
        }
        let low = fname.to_ascii_lowercase();
        if is_temp_or_sidecar_name(&low) {
            continue;
        }
        let len = entry.metadata().map(|m| m.len()).unwrap_or(0);
        if best.as_ref().map(|(b_len, _)| len > *b_len).unwrap_or(true) {
            best = Some((len, path));
        }
    }
    best.map(|(_, p)| p)
}

pub(crate) fn resolve_ytdlp_final_output(
    final_dest_dir: &Path,
    rel_stem: &str,
    task_temp_dir: &Path,
    detected: Option<PathBuf>,
) -> Option<PathBuf> {
    if let Some(ref det) = detected {
        if det.is_file() && is_in_dir(det, final_dest_dir) {
            let low = det
                .file_name()
                .and_then(|n| n.to_str())
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            if !is_temp_or_sidecar_name(&low) {
                return Some(det.clone());
            }
        }
    }
    if let Some(found) = find_non_temp_by_stem(final_dest_dir, rel_stem) {
        return Some(found);
    }
    if let Some(ref det) = detected {
        if det.is_file() && is_in_dir(det, task_temp_dir) {
            if let Some(fname) = det.file_name() {
                let low = fname.to_string_lossy().to_ascii_lowercase();
                if !is_temp_or_sidecar_name(&low) {
                    let dst = final_dest_dir.join(fname);
                    if move_file_with_fallback(det, &dst).is_ok() && dst.is_file() {
                        return Some(dst);
                    }
                }
            }
        }
    }
    if let Some(temp_found) = find_non_temp_by_stem(task_temp_dir, rel_stem) {
        if let Some(fname) = temp_found.file_name() {
            let dst = final_dest_dir.join(fname);
            if move_file_with_fallback(&temp_found, &dst).is_ok() && dst.is_file() {
                return Some(dst);
            }
        }
    }
    None
}

/// Remove leftover temp files (old extraction results / secret config files).
fn purge_stale_ytdlp_temp_files(app: &AppHandle) {
    let dirs = [app_private_temp_dir(app), std::env::temp_dir()];
    for dir in dirs {
        if let Ok(rd) = std::fs::read_dir(dir) {
            for entry in rd.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                let limit_secs: u64 = if name.starts_with("fluxget_ytinfo_") && name.ends_with(".json") {
                    900
                } else if (name.starts_with("fluxget_ytcfg_") && name.ends_with(".conf"))
                    || (name.starts_with("fluxget_ytcookies_") && name.ends_with(".txt"))
                {
                    3600
                } else {
                    continue;
                };
                let stale = entry
                    .metadata()
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.elapsed().ok())
                    .map(|age| age.as_secs() > limit_secs)
                    .unwrap_or(false);
                if stale {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
        }
    }
}

pub async fn run_ytdlp_extract(
    app: &AppHandle,
    state: &Arc<AppState>,
    target_url: &str,
) -> Result<Value, String> {
    run_ytdlp_extract_with_auth(app, state, target_url, None, None).await
}

pub async fn run_ytdlp_extract_with_auth(
    app: &AppHandle,
    state: &Arc<AppState>,
    target_url: &str,
    cookies_txt: Option<&str>,
    referer: Option<&str>,
) -> Result<Value, String> {
    if state.is_quitting.load(Ordering::Acquire) {
        return Err("Application is shutting down".to_string());
    }
    if crate::blocklist::is_blocked_adult_url(target_url, referer) {
        return Err(crate::blocklist::BLOCKED_ADULT_ERROR.to_string());
    }
    let lower = target_url.to_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return Err("Only HTTP/HTTPS URLs are allowed".to_string());
    }
    let _ = resolve_safe_target(target_url, None).await?;

    purge_stale_ytdlp_temp_files(app);

    let is_youtube = lower.contains("youtube.com") || lower.contains("youtu.be");
    let effective_cookies = if is_youtube {
        None
    } else {
        cookies_txt.map(|s| s.trim()).filter(|s| !s.is_empty())
    };
    let effective_referer = if is_youtube {
        None
    } else {
        referer.map(|s| s.trim()).filter(|s| !s.is_empty())
    };

    let cache_key = if effective_cookies.is_none() && effective_referer.is_none() {
        target_url.to_string()
    } else {
        let mut hasher = Sha256::new();
        hasher.update(effective_cookies.unwrap_or("").as_bytes());
        hasher.update(b"|");
        hasher.update(effective_referer.unwrap_or("").as_bytes());
        let auth_hash = hex::encode(hasher.finalize());
        format!("{}|auth:{}", target_url, &auth_hash[..16])
    };

    // One extraction per URL+auth context at a time (prefetch + real request share the result).
    static EXTRACT_LOCKS: std::sync::OnceLock<
        Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    > = std::sync::OnceLock::new();
    let url_lock = {
        let map = EXTRACT_LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
        let mut guard = map.lock().unwrap_or_else(|e| e.into_inner());
        guard.retain(|_, v| Arc::strong_count(v) > 1);
        guard
            .entry(cache_key.clone())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    };
    let _url_guard = url_lock.lock().await;

    if state.is_quitting.load(Ordering::Acquire) {
        return Err("Application is shutting down".to_string());
    }

    if let Ok(cache) = state.extract_cache.lock() {
        if let Some(entry) = cache.get(&cache_key) {
            if entry.saved_at.elapsed() < Duration::from_secs(300) {
                return Ok(entry.data.clone());
            }
        }
    }

    let ytdlp_bin = resolve_bundled_binary(app, "yt-dlp")?;
    let ffmpeg_bin = resolve_bundled_binary(app, "ffmpeg").ok();
    let looks_like_playlist = lower.contains("list=") || lower.contains("/playlist");

    let mut args: Vec<String> = if looks_like_playlist {
        vec![
            "--skip-download".into(),
            "--dump-single-json".into(),
            "--flat-playlist".into(),
            "--no-warnings".into(),
        ]
    } else {
        vec![
            "--skip-download".into(),
            "--dump-single-json".into(),
            "--no-warnings".into(),
            "--no-playlist".into(),
        ]
    };

    args.extend(ytdlp_js_runtime_args(app));

    if !looks_like_playlist {
        if let Some(ref ffb) = ffmpeg_bin {
            if let Some(dir) = ffb.parent() {
                args.push("--ffmpeg-location".into());
                args.push(dir.to_string_lossy().to_string());
            }
        }
    }

    let proxy_env: Option<String> = state
        .proxy_config
        .lock()
        .ok()
        .and_then(|cfg| get_proxy_url(&cfg));

    let _cookie_temp = if let Some(cookies_body) = effective_cookies {
        let priv_temp = app_private_temp_dir(app);
        let cname = format!("fluxget_ytcookies_{}.txt", random_uuid_v4());
        if let Some(cpath) = write_private_temp_file(&priv_temp, &cname, cookies_body.as_bytes()) {
            args.push("--cookies".into());
            args.push(cpath.to_string_lossy().to_string());
            TempSecretFile(Some(cpath))
        } else {
            TempSecretFile(None)
        }
    } else {
        TempSecretFile(None)
    };

    if let Some(ref_url) = effective_referer {
        args.push("--referer".into());
        args.push(ref_url.to_string());
    }

    args.push("--".into());
    args.push(target_url.to_string());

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

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("yt-dlp failed: {}", e))?;
    let child_pid = child.id().unwrap_or(0);
    if child_pid != 0 {
        state.register_probe_pid(child_pid);
        if state.is_quitting.load(Ordering::Acquire) {
            state.unregister_probe_pid(child_pid);
            kill_process_tree_async(child_pid).await;
            let _ = child.kill().await;
            let _ = child.wait().await;
            return Err("Application is shutting down".to_string());
        }
    }
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let stdout_fut = async move {
        use tokio::io::AsyncReadExt;
        let mut buf = Vec::new();
        if let Some(mut out) = stdout_pipe {
            let _ = out.read_to_end(&mut buf).await;
        }
        buf
    };
    let stderr_fut = async move {
        use tokio::io::AsyncReadExt;
        let mut buf = Vec::new();
        if let Some(mut err) = stderr_pipe {
            let _ = err.read_to_end(&mut buf).await;
        }
        buf
    };
    let wait_res = tokio::time::timeout(Duration::from_secs(60), async {
        tokio::join!(child.wait(), stdout_fut, stderr_fut)
    })
    .await;
    if child_pid != 0 {
        state.unregister_probe_pid(child_pid);
    }
    let (status_res, stdout_bytes, stderr_bytes) = match wait_res {
        Ok(tuple) => tuple,
        Err(_) => {
            if child_pid != 0 {
                kill_process_tree_async(child_pid).await;
            }
            let _ = child.kill().await;
            let _ = child.wait().await;
            return Err("yt-dlp timed out".to_string());
        }
    };
    let status = status_res.map_err(|e| format!("yt-dlp failed: {}", e))?;

    if !status.success() {
        let err_msg = String::from_utf8_lossy(&stderr_bytes).trim().to_string();
        return Err(if err_msg.is_empty() {
            "yt-dlp extraction failed".to_string()
        } else {
            err_msg
        });
    }

    let parsed: Value = serde_json::from_slice(&stdout_bytes)
        .map_err(|_| "Failed to parse yt-dlp metadata".to_string())?;

    if crate::blocklist::is_blocked_ytdlp_metadata(&parsed) {
        return Err(crate::blocklist::BLOCKED_ADULT_ERROR.to_string());
    }

    // Keep the raw extraction so the download can skip a second (slow) extraction.
    if YTDLP_REUSE_INFO && !looks_like_playlist {
        let info_path = ytdlp_info_cache_path(app, target_url);
        let _ = std::fs::write(&info_path, &stdout_bytes);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&info_path, std::fs::Permissions::from_mode(0o600));
        }
    }

    let out = if parsed.get("_type").and_then(|v| v.as_str()) == Some("playlist")
        && parsed.get("entries").and_then(|v| v.as_array()).is_some()
    {
        let entries: Vec<Value> = parsed["entries"]
            .as_array()
            .unwrap()
            .iter()
            .take(60)
            .filter_map(|e| {
                let id = e.get("id").and_then(|v| v.as_str()).unwrap_or("");
                let raw_u = e.get("url").and_then(|v| v.as_str()).unwrap_or("");
                let web_u = e.get("webpage_url").and_then(|v| v.as_str()).unwrap_or("");
                let url_val = if raw_u.starts_with("http") {
                    raw_u.to_string()
                } else if !web_u.is_empty() {
                    web_u.to_string()
                } else if !id.is_empty() {
                    format!("https://www.youtube.com/watch?v={}", id)
                } else {
                    String::new()
                };
                if url_val.is_empty() || crate::blocklist::is_blocked_adult_url(&url_val, referer) {
                    return None;
                }
                let title = e
                    .get("title")
                    .and_then(|v| v.as_str())
                    .unwrap_or(if id.is_empty() { "Video" } else { id });
                Some(json!({
                    "id": id,
                    "title": title,
                    "url": url_val,
                    "duration": e.get("duration").and_then(|v| v.as_f64()),
                }))
            })
            .collect();

        json!({
            "isPlaylist": true,
            "title": parsed.get("title").and_then(|v| v.as_str()).unwrap_or("Playlist"),
            "entries": entries,
        })
    } else {
        let top_duration = parsed.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let mut norm: Vec<Value> = parsed
            .get("formats")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|f| {
                        let f_url = f.get("url").and_then(|v| v.as_str());
                        let f_id = f.get("format_id").and_then(|v| v.as_str());
                        if f_url.is_none() && f_id.is_none() {
                            return None;
                        }
                        let ext = f
                            .get("ext")
                            .and_then(|v| v.as_str())
                            .unwrap_or("mp4")
                            .to_lowercase();
                        if ext == "mhtml" {
                            return None;
                        }
                        let has_video = f
                            .get("vcodec")
                            .and_then(|v| v.as_str())
                            .map(|s| s != "none")
                            .unwrap_or(false);
                        let has_audio = f
                            .get("acodec")
                            .and_then(|v| v.as_str())
                            .map(|s| s != "none")
                            .unwrap_or(false);
                        let raw_filesize = f
                            .get("filesize")
                            .or_else(|| f.get("filesize_approx"))
                            .and_then(|v| v.as_u64())
                            .unwrap_or(0);
                        let tbr_kbps = f.get("tbr").and_then(|v| v.as_f64()).unwrap_or(0.0);
                        let vbr_kbps = f.get("vbr").and_then(|v| v.as_f64()).unwrap_or(0.0);
                        let abr_kbps = f.get("abr").and_then(|v| v.as_f64()).unwrap_or(0.0);
                        let eff_kbps = if tbr_kbps > 0.0 {
                            tbr_kbps
                        } else {
                            vbr_kbps + abr_kbps
                        };
                        let f_duration = f
                            .get("duration")
                            .and_then(|v| v.as_f64())
                            .filter(|d| *d > 0.0)
                            .unwrap_or(top_duration);
                        let filesize = if raw_filesize > 0 {
                            raw_filesize
                        } else if eff_kbps > 0.0 && f_duration > 0.0 {
                            ((eff_kbps * 1000.0 / 8.0) * f_duration).round() as u64
                        } else {
                            0
                        };
                        let height = f.get("height").and_then(|v| v.as_u64()).unwrap_or(0);
                        let proto = f.get("protocol").and_then(|v| v.as_str()).unwrap_or("");
                        let is_hls = ext == "m3u8"
                            || proto.contains("m3u8")
                            || f_url.unwrap_or("").contains(".m3u8");
                        Some(json!({
                            "format_id": f_id.unwrap_or(""),
                            "ext": ext,
                            "height": height,
                            "filesize": filesize,
                            "filesizeExact": raw_filesize > 0,
                            "duration": f_duration,
                            "url": f_url.unwrap_or(target_url),
                            "hasVideo": has_video,
                            "hasAudio": has_audio,
                            "isAudioOnly": !has_video && has_audio,
                            "isHls": is_hls,
                            "tbr": tbr_kbps,
                        }))
                    })
                    .collect()
            })
            .unwrap_or_default();

        norm.sort_by(|a, b| {
            let ao = a["isAudioOnly"].as_bool().unwrap_or(false);
            let bo = b["isAudioOnly"].as_bool().unwrap_or(false);
            if ao != bo {
                return if ao {
                    std::cmp::Ordering::Greater
                } else {
                    std::cmp::Ordering::Less
                };
            }
            let ah = a["height"].as_u64().unwrap_or(0);
            let bh = b["height"].as_u64().unwrap_or(0);
            if ah != bh {
                return bh.cmp(&ah);
            }
            let aa = a["hasAudio"].as_bool().unwrap_or(false);
            let ba = b["hasAudio"].as_bool().unwrap_or(false);
            if aa != ba {
                return if aa {
                    std::cmp::Ordering::Less
                } else {
                    std::cmp::Ordering::Greater
                };
            }
            b["filesize"]
                .as_u64()
                .unwrap_or(0)
                .cmp(&a["filesize"].as_u64().unwrap_or(0))
        });

        // For non-protected platforms, attach companion HLS audio stream URL if a video-only HLS variant exists
        if !crate::hls::is_protected_platform(target_url, referer) {
            let best_hls_audio_url: Option<String> = norm
                .iter()
                .find(|f| {
                    f["isAudioOnly"].as_bool().unwrap_or(false)
                        && f["isHls"].as_bool().unwrap_or(false)
                        && f["url"].as_str().map(|u| u != target_url).unwrap_or(false)
                })
                .and_then(|f| f["url"].as_str().map(|s| s.to_string()));
            if let Some(ref aud_url) = best_hls_audio_url {
                for f in &mut norm {
                    if f["isHls"].as_bool().unwrap_or(false)
                        && f["hasVideo"].as_bool().unwrap_or(false)
                        && !f["hasAudio"].as_bool().unwrap_or(false)
                    {
                        if let Some(obj) = f.as_object_mut() {
                            obj.insert("hlsAudioUrl".into(), json!(aud_url));
                        }
                    }
                }
            }
        }

        let mut deduped_video = Vec::new();
        let mut deduped_audio = Vec::new();
        let mut seen = HashSet::new();
        for f in norm {
            let is_audio = f["isAudioOnly"].as_bool().unwrap_or(false);
            let key = if is_audio {
                format!("audio:{}", f["ext"].as_str().unwrap_or(""))
            } else {
                format!(
                    "{}p:{}:{}",
                    f["height"].as_u64().unwrap_or(0),
                    f["ext"].as_str().unwrap_or(""),
                    f["hasAudio"].as_bool().unwrap_or(false)
                )
            };
            if !seen.insert(key) {
                continue;
            }
            if is_audio {
                if deduped_audio.len() < 3 {
                    deduped_audio.push(f);
                }
            } else if deduped_video.len() < 12 {
                deduped_video.push(f);
            }
        }
        let mut deduped = deduped_video;
        deduped.extend(deduped_audio);

        let mut out_obj = parsed.clone();
        if let Some(map) = out_obj.as_object_mut() {
            map.insert("isPlaylist".into(), json!(false));
            map.insert(
                "title".into(),
                json!(parsed.get("title").and_then(|v| v.as_str()).unwrap_or("Video")),
            );
            map.insert("formats".into(), json!(deduped));
        }
        out_obj
    };

    if let Ok(mut cache) = state.extract_cache.lock() {
        cache.retain(|_, entry| entry.saved_at.elapsed() < Duration::from_secs(300));
        while cache.len() >= 256 {
            let oldest_key = cache
                .iter()
                .min_by_key(|(_, entry)| entry.saved_at)
                .map(|(k, _)| k.clone());
            if let Some(k) = oldest_key {
                cache.remove(&k);
            } else {
                break;
            }
        }
        cache.insert(
            cache_key,
            ExtractCacheEntry {
                saved_at: Instant::now(),
                data: out.clone(),
            },
        );
    }
    Ok(out)
}

fn write_all_at(file: &std::fs::File, data: &[u8], offset: u64) -> std::io::Result<()> {
    let mut written = 0;
    while written < data.len() {
        #[cfg(windows)]
        let n = {
            use std::os::windows::fs::FileExt;
            file.seek_write(&data[written..], offset + written as u64)?
        };
        #[cfg(unix)]
        let n = {
            use std::os::unix::fs::FileExt;
            file.write_at(&data[written..], offset + written as u64)?
        };
        if n == 0 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::WriteZero,
                "Failed to write bytes to disk",
            ));
        }
        written += n;
    }
    Ok(())
}

pub fn compute_file_sha256(path: &Path) -> Result<String, String> {
    use std::io::Read;
    let mut file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = file.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn parse_unit_mult(unit: &str) -> f64 {
    match unit.to_lowercase().as_str() {
        "tib" => 1024_f64.powi(4),
        "gib" => 1024_f64.powi(3),
        "mib" => 1024_f64.powi(2),
        "kib" => 1024_f64,
        "tb" => 1000_f64.powi(4),
        "gb" => 1000_f64.powi(3),
        "mb" => 1000_f64.powi(2),
        "kb" => 1000_f64,
        _ => 1.0,
    }
}

pub fn unique_non_colliding_path(path: &Path) -> PathBuf {
    if !path.exists() {
        return path.to_path_buf();
    }
    let parent = path.parent().unwrap_or_else(|| Path::new(""));
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("download");
    let ext = path.extension().and_then(|s| s.to_str());
    for i in 1..1000 {
        let candidate_name = match ext {
            Some(e) if !e.is_empty() => format!("{} ({}).{}", stem, i, e),
            _ => format!("{} ({})", stem, i),
        };
        let cand = parent.join(candidate_name);
        if !cand.exists() {
            return cand;
        }
    }
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let fallback_name = match ext {
        Some(e) if !e.is_empty() => format!("{}_{}.{}", stem, ts, e),
        _ => format!("{}_{}", stem, ts),
    };
    parent.join(fallback_name)
}

pub(crate) async fn run_native_ytdlp_download(
    app: AppHandle,
    state: Arc<AppState>,
    ctrl: Arc<DownloadCtrl>,
    mut cancel_rx: watch::Receiver<bool>,
    params: StartNativeDownloadParams,
) {
    let io_lock = state.task_io_lock(&params.task_id);
    let _io_guard = io_lock.lock().await;
    if ctrl.paused.load(Ordering::Relaxed)
        || ctrl.cancelled.load(Ordering::Relaxed)
        || state.is_quitting.load(Ordering::Relaxed)
    {
        if ctrl.cancelled.load(Ordering::Relaxed)
            && !ctrl.paused.load(Ordering::Relaxed)
            && !state.is_quitting.load(Ordering::Relaxed)
        {
            if let Some(info) = state.unregister_task_temp(&params.task_id) {
                remove_dir_all_with_retry(&info.temp_dir).await;
            }
        }
        state.remove_active_download_if_same(&params.task_id, &ctrl);
        return;
    }
    if crate::blocklist::is_blocked_adult_url(&params.url, params.referer.as_deref()) {
        state.remove_active_download_if_same(&params.task_id, &ctrl);
        let _ = app.emit(
            "download:progress",
            json!({ "taskId": params.task_id, "error": crate::blocklist::BLOCKED_ADULT_ERROR }),
        );
        return;
    }
    let url_lower = params.url.trim().to_lowercase();
    if params.url.trim().starts_with('-')
        || (!url_lower.starts_with("http://") && !url_lower.starts_with("https://"))
    {
        state.remove_active_download_if_same(&params.task_id, &ctrl);
        let _ = app.emit(
            "download:progress",
            json!({ "taskId": params.task_id, "error": "Only HTTP/HTTPS URLs are allowed" }),
        );
        return;
    }
    if let Err(err) = resolve_safe_target(&params.url, None).await {
        state.remove_active_download_if_same(&params.task_id, &ctrl);
        let _ = app.emit(
            "download:progress",
            json!({ "taskId": params.task_id, "error": err }),
        );
        return;
    }

    let ytdlp_bin = match resolve_bundled_binary(&app, "yt-dlp") {
        Ok(p) => p,
        Err(err) => {
            state.remove_active_download_if_same(&params.task_id, &ctrl);
            let _ = app.emit(
                "download:progress",
                json!({ "taskId": params.task_id, "error": err }),
            );
            return;
        }
    };
    let ffmpeg_bin = resolve_bundled_binary(&app, "ffmpeg").ok();
    let mut resolved_save = PathBuf::from(&params.save_path);
    if !params.allow_overwrite.unwrap_or(false) && resolved_save.exists() {
        resolved_save = unique_non_colliding_path(&resolved_save);
    }
    let final_dest_dir = resolved_save
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| app_private_temp_dir(&app));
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
    let task_temp_dir = resolve_task_temp_dir(&app, &params.temp_dir, &params.task_id);
    state.register_task_temp(
        &params.task_id,
        task_temp_dir.clone(),
        Some(rel_stem.clone()),
        Some(final_dest_dir.clone()),
    );
    let out_template = format!("{}.%(ext)s", rel_stem.replace('%', "%%"));
    let is_youtube = url_lower.contains("youtube.com") || url_lower.contains("youtu.be");
    // Secrets (cookies, private auth headers) go through a private temp config file;
    // proxy credentials go via HTTP_PROXY/HTTPS_PROXY environment variables, never CLI args.
    let mut secret_args: Vec<(&str, String)> = Vec::new();

    let format_selector = if let Some(ref fid) = params.format_id {
        if params.is_audio_only.unwrap_or(false) {
            fid.clone()
        } else {
            format!(
                "{fid}[acodec!=none]/{fid}+bestaudio[ext=m4a]/{fid}+bestaudio/{fid}",
                fid = fid
            )
        }
    } else if let Some(h) = parse_quality_height(params.quality.as_deref()) {
        if params.is_audio_only.unwrap_or(false) {
            "bestaudio/best".to_string()
        } else {
            format!("bestvideo[height<={}]+bestaudio/best[height<={}]/best", h, h)
        }
    } else if params.is_hls.unwrap_or(false) {
        "best".to_string()
    } else {
        "bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best".to_string()
    };

    let frag_conns = params.connections.clamp(4, 8);
    let mut args = vec![
        "--newline".into(),
        "--no-playlist".into(),
        "--continue".into(),
        "--no-warnings".into(),
        "--concurrent-fragments".into(),
        frag_conns.to_string(),
        "-f".into(),
        format_selector,
        "-P".into(),
        format!("temp:{}", task_temp_dir.to_string_lossy()),
        "-P".into(),
        format!("home:{}", final_dest_dir.to_string_lossy()),
        "-o".into(),
        out_template,
    ];

    if params.allow_overwrite.unwrap_or(false) {
        args.push("--force-overwrites".into());
    }

    let wants_mp3 = params.is_audio_only.unwrap_or(false)
        && resolved_save
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("mp3"))
            .unwrap_or(false);
    if wants_mp3 {
        args.push("-x".into());
        args.push("--audio-format".into());
        args.push("mp3".into());
        args.push("--audio-quality".into());
        args.push("0".into());
    }

    if !params.is_audio_only.unwrap_or(false)
        && (params.convert_to_mp4.unwrap_or(false)
            || params.format_id.is_some()
            || is_video_page_url(&params.url))
    {
        args.push("--merge-output-format".into());
        args.push("mp4".into());
    }
    if let Some(ref ffb) = ffmpeg_bin {
        if let Some(dir) = ffb.parent() {
            args.push("--ffmpeg-location".into());
            args.push(dir.to_string_lossy().to_string());
        }
    }
    // For YouTube let yt-dlp use its own per-client headers (a forced UA / browser cookies
    // can cause 403s or missing formats).
    let mut custom_ua_provided = false;
    let mut custom_referer_provided = false;
    let mut custom_cookie_provided = false;
    if let Some(raw_headers_json) = params.headers_json.as_ref().filter(|_| !is_youtube) {
        if let Ok(parsed_headers) = serde_json::from_str::<HashMap<String, Value>>(raw_headers_json) {
            for (k, v) in parsed_headers {
                let ck = clean_hdr(&k);
                let low = ck.to_lowercase();
                if ck.is_empty()
                    || matches!(
                        low.as_str(),
                        "host"
                            | "content-length"
                            | "range"
                            | "connection"
                            | "transfer-encoding"
                            | "upgrade"
                            | "keep-alive"
                            | "te"
                            | "proxy-authorization"
                    )
                {
                    continue;
                }
                if let Some(val_str) = v.as_str() {
                    let trimmed = clean_hdr(val_str);
                    if trimmed.is_empty() {
                        continue;
                    }
                    if low == "user-agent" {
                        custom_ua_provided = true;
                        args.push("--user-agent".into());
                        args.push(trimmed);
                    } else if low == "referer" {
                        custom_referer_provided = true;
                        args.push("--referer".into());
                        args.push(trimmed);
                    } else if low == "cookie" {
                        custom_cookie_provided = true;
                        secret_args.push(("--add-header", format!("Cookie:{}", trimmed)));
                    } else if low == "authorization" || low.starts_with("x-") {
                        secret_args.push(("--add-header", format!("{}:{}", ck, trimmed)));
                    } else {
                        args.push("--add-header".into());
                        args.push(format!("{}:{}", ck, trimmed));
                    }
                }
            }
        }
    }
    if !is_youtube && !custom_ua_provided {
        args.push("--user-agent".into());
        args.push("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36".into());
    }
    if let Some(ref_url) = params.referer.as_ref().filter(|_| !is_youtube && !custom_referer_provided) {
        let trimmed_ref = clean_hdr(ref_url);
        if !trimmed_ref.is_empty() {
            args.push("--referer".into());
            args.push(trimmed_ref.clone());
            if let Ok(u) = url::Url::parse(&trimmed_ref) {
                if let Some(host) = u.host_str() {
                    let origin = format!("{}://{}", u.scheme(), host);
                    args.push("--add-header".into());
                    args.push(format!("Origin:{}", origin));
                }
            }
        }
    }
    if let Some(raw_cookies) = params.cookies_json.as_ref().filter(|_| !is_youtube && !custom_cookie_provided) {
        let trimmed_c = clean_hdr(raw_cookies);
        if !trimmed_c.is_empty() {
            let cookie_header = if trimmed_c.starts_with('{') {
                serde_json::from_str::<HashMap<String, String>>(&trimmed_c)
                    .map(|map| {
                        map.into_iter()
                            .map(|(k, v)| format!("{}={}", clean_hdr(&k), clean_hdr(&v)))
                            .collect::<Vec<_>>()
                            .join("; ")
                    })
                    .unwrap_or_else(|_| trimmed_c.clone())
            } else {
                trimmed_c
            };
            if !cookie_header.is_empty() {
                secret_args.push(("--add-header", format!("Cookie:{}", cookie_header)));
            }
        }
    }
    let proxy_env: Option<String> = state
        .proxy_config
        .lock()
        .ok()
        .and_then(|cfg| get_proxy_url(&cfg));
    let task_cap = ctrl.bandwidth_limit_kbps.load(Ordering::Relaxed);
    let global_cap = state.global_bandwidth_limit_kbps.load(Ordering::Relaxed);
    let eff_cap = match (task_cap > 0, global_cap > 0) {
        (true, true) => task_cap.min(global_cap),
        _ => task_cap.max(global_cap),
    };
    if eff_cap > 0 {
        args.push("--limit-rate".into());
        args.push(format!("{}K", eff_cap));
    }
    args.extend(ytdlp_js_runtime_args(&app));
    // Re-use the extraction done a moment ago (skips the slow second extraction).
    // yt-dlp itself falls back to re-extracting from the page URL if the saved info fails.
    let reuse_info = if YTDLP_REUSE_INFO && is_video_page_url(&params.url) {
        fresh_ytdlp_info_path(&app, &params.url, 900)
    } else {
        None
    };

    // Write the secrets to a temp config file that is deleted when this function ends.
    // If that is impossible, fall back to the old behaviour so the download never breaks.
    let mut _secret_cfg_guard = TempSecretFile(None);
    if !secret_args.is_empty() {
        let safe_task: String = params
            .task_id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .collect();
        let priv_temp = app_private_temp_dir(&app);
        let cfg_name = format!("fluxget_ytcfg_{}_{}.conf", safe_task, random_uuid_v4());
        let body = secret_args
            .iter()
            .map(|(flag, value)| format!("{} \"{}\"", flag, escape_ytdlp_config_value(value)))
            .collect::<Vec<_>>()
            .join("\n");
        if let Some(cfg_path) = write_private_temp_file(&priv_temp, &cfg_name, body.as_bytes()) {
            args.push("--config-locations".into());
            args.push(cfg_path.to_string_lossy().to_string());
            _secret_cfg_guard = TempSecretFile(Some(cfg_path));
        } else {
            for (flag, value) in secret_args.iter() {
                args.push((*flag).to_string());
                args.push(value.clone());
            }
        }
    }

    match reuse_info {
        Some(info_path) => {
            args.push("--load-info-json".into());
            args.push(info_path.to_string_lossy().to_string());
        }
        None => {
            args.push("--".into());
            args.push(params.url.clone());
        }
    }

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
        Err(e) => {
            state.remove_active_download_if_same(&params.task_id, &ctrl);
            let _ = app.emit(
                "download:progress",
                json!({ "taskId": params.task_id, "error": e.to_string() }),
            );
            return;
        }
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
            if ctrl.cancelled.load(Ordering::Acquire)
                && !ctrl.paused.load(Ordering::Acquire)
                && !state.is_quitting.load(Ordering::Acquire)
            {
                remove_dir_all_with_retry(&task_temp_dir).await;
                state.unregister_task_temp(&params.task_id);
            }
            state.remove_active_download_if_same(&params.task_id, &ctrl);
            return;
        }
    }

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let detected_file: Arc<Mutex<Option<PathBuf>>> = Arc::new(Mutex::new(None));
    let last_total = Arc::new(AtomicU64::new(params.total_bytes.unwrap_or(0)));
    let last_dl = Arc::new(AtomicU64::new(0));

    let det_clone = detected_file.clone();
    let app_clone = app.clone();
    let tid_clone = params.task_id.clone();
    let lt_clone = last_total.clone();
    let ld_clone = last_dl.clone();

    let stdout_task = tokio::spawn(async move {
        let Some(out) = stdout else { return };
        let mut lines = BufReader::new(out).lines();
        let re_dest = Regex::new(r"(?i)^\[download\] Destination:\s*(.+)$").ok();
        let re_merge = Regex::new(r#"(?i)^\[Merger\] Merging formats into "([^"]+)""#).ok();
        let re_extract_audio = Regex::new(r"(?i)^\[ExtractAudio\] Destination:\s*(.+)$").ok();
        let re_already = Regex::new(r"(?i)^\[download\]\s+(.+?)\s+has already been downloaded").ok();
        let re_prog = Regex::new(
            r"(?i)\[download\]\s+([\d.]+)%\s+of\s+(~?)\s*([\d.]+)\s*(B|KiB|MiB|GiB|TiB|KB|MB|GB|TB)(?:\s+at\s+([\d.]+)\s*(B|KiB|MiB|GiB|TiB|KB|MB|GB|TB)/s)?(?:\s+ETA\s+(\d+):(\d+))?(?:.*?\(frag\s+(\d+)/(\d+)\))?",
        )
        .ok();
        let initial_total = lt_clone.load(Ordering::Relaxed);
        let mut base_dl: u64 = 0;
        let mut base_total: u64 = 0;
        let mut cur_dl: u64 = 0;
        let mut cur_total: u64 = 0;
        let mut cur_exact: bool = false;
        let mut speed_win = SpeedEtaWindow::new();
        let mut prev_dl_for_speed: u64 = 0;
        let mut prev_speed_at = Instant::now();

        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(c) = re_dest.as_ref().and_then(|r| r.captures(&line)) {
                let is_subtitle = c
                    .get(1)
                    .map(|m| {
                        let l = m.as_str().trim().to_lowercase();
                        [".vtt", ".srt", ".ttml", ".json3", ".lrc", ".ass"]
                            .iter()
                            .any(|e| l.ends_with(e))
                    })
                    .unwrap_or(false);
                if !is_subtitle {
                    base_dl = base_dl.saturating_add(cur_dl);
                    base_total = base_total.saturating_add(cur_total.max(cur_dl));
                    cur_dl = 0;
                    cur_total = 0;
                    cur_exact = false;
                    if let Some(m) = c.get(1) {
                        if let Ok(mut g) = det_clone.lock() {
                            *g = Some(PathBuf::from(m.as_str().trim()));
                        }
                    }
                }
            }
            if let Some(c) = re_merge.as_ref().and_then(|r| r.captures(&line)) {
                if let Some(m) = c.get(1) {
                    if let Ok(mut g) = det_clone.lock() {
                        *g = Some(PathBuf::from(m.as_str().trim()));
                    }
                }
            }
            if let Some(c) = re_extract_audio.as_ref().and_then(|r| r.captures(&line)) {
                if let Some(m) = c.get(1) {
                    if let Ok(mut g) = det_clone.lock() {
                        *g = Some(PathBuf::from(m.as_str().trim()));
                    }
                }
            }
            if let Some(c) = re_already.as_ref().and_then(|r| r.captures(&line)) {
                if let Some(m) = c.get(1) {
                    if let Ok(mut g) = det_clone.lock() {
                        *g = Some(PathBuf::from(m.as_str().trim()));
                    }
                }
            }
            if let Some(c) = re_prog.as_ref().and_then(|r| r.captures(&line)) {
                let pct = c.get(1).and_then(|m| m.as_str().parse::<f64>().ok()).unwrap_or(0.0).clamp(0.0, 100.0);
                let is_approx = c.get(2).map(|m| m.as_str() == "~").unwrap_or(false);
                let tot_val = c.get(3).and_then(|m| m.as_str().parse::<f64>().ok()).unwrap_or(0.0);
                let tot_unit = c.get(4).map(|m| m.as_str()).unwrap_or("B");
                let parsed_total = (tot_val * parse_unit_mult(tot_unit)).round() as u64;
                let downloaded = ((parsed_total as f64) * pct / 100.0).round() as u64;
                let frag_idx = c.get(9).and_then(|m| m.as_str().parse::<u64>().ok()).unwrap_or(0);
                let frag_count = c.get(10).and_then(|m| m.as_str().parse::<u64>().ok()).unwrap_or(0);
                cur_dl = downloaded;
                if !is_approx && parsed_total > 0 && frag_count == 0 {
                    cur_total = parsed_total;
                    cur_exact = true;
                } else if parsed_total > 0 && !cur_exact {
                    cur_total = cur_total.max(parsed_total);
                }
                if !cur_exact && frag_count > 0 && frag_idx > 0 && cur_dl > 0 {
                    let frag_frac = ((frag_idx.min(frag_count) as f64) / (frag_count as f64)).clamp(0.0, 0.99);
                    if frag_frac >= 0.02 {
                        let implied_cur = ((cur_dl as f64) / frag_frac).round() as u64;
                        cur_total = cur_total.max(implied_cur);
                    }
                }
                let total_dl = base_dl.saturating_add(cur_dl);
                let raw_stream_total = base_total.saturating_add(cur_total.max(cur_dl));
                let mut emit_total = if raw_stream_total > 0 {
                    raw_stream_total.max(total_dl)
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
                let mut raw_speed = match (c.get(5), c.get(6)) {
                    (Some(sv), Some(su)) => {
                        (sv.as_str().parse::<f64>().unwrap_or(0.0) * parse_unit_mult(su.as_str())).round() as u64
                    }
                    _ => 0,
                };
                if raw_speed == 0 && total_dl > prev_dl_for_speed {
                    let dt = prev_speed_at.elapsed().as_secs_f64().max(0.05);
                    raw_speed = (((total_dl - prev_dl_for_speed) as f64) / dt).round().max(1.0) as u64;
                }
                if total_dl > prev_dl_for_speed {
                    prev_dl_for_speed = total_dl;
                    prev_speed_at = Instant::now();
                }
                let raw_eta = match (c.get(7), c.get(8)) {
                    (Some(mm), Some(ss)) => {
                        mm.as_str().parse::<u64>().unwrap_or(0) * 60
                            + ss.as_str().parse::<u64>().unwrap_or(0)
                    }
                    _ => 0,
                };
                let remaining = emit_total.saturating_sub(emit_dl);
                let (mut speed, eta) = speed_win.push(raw_speed, remaining, raw_eta);
                if speed == 0 && (total_dl > 0 || frag_idx > 0) {
                    speed = raw_speed.max(1);
                }
                lt_clone.store(emit_total, Ordering::Relaxed);
                ld_clone.store(total_dl, Ordering::Relaxed);
                let _ = app_clone.emit(
                    "download:progress",
                    json!({
                        "taskId": tid_clone,
                        "downloadedBytes": emit_dl,
                        "totalBytes": emit_total,
                        "speedBps": speed,
                        "etaSeconds": eta,
                    }),
                );
            }
        }
    });

    let stderr_task = tokio::spawn(async move {
        let Some(err) = stderr else {
            return String::new();
        };
        let mut lines = BufReader::new(err).lines();
        let mut last = String::new();
        while let Ok(Some(l)) = lines.next_line().await {
            if !l.trim().is_empty() {
                last = l;
            }
        }
        last
    });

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
            if ctrl.cancelled.load(Ordering::Acquire)
                && !ctrl.paused.load(Ordering::Acquire)
                && !state.is_quitting.load(Ordering::Acquire)
            {
                remove_dir_all_with_retry(&task_temp_dir).await;
                state.unregister_task_temp(&params.task_id);
            }
            state.remove_active_download_if_same(&params.task_id, &ctrl);
            return;
        }
    };
    ctrl.child_pid.store(0, Ordering::Release);

    let _ = stdout_task.await;
    let err_tail = stderr_task.await.unwrap_or_default();

    state.remove_active_download_if_same(&params.task_id, &ctrl);

    if ctrl.paused.load(Ordering::Relaxed)
        || ctrl.cancelled.load(Ordering::Relaxed)
        || state.is_quitting.load(Ordering::Relaxed)
    {
        if ctrl.cancelled.load(Ordering::Acquire)
            && !ctrl.paused.load(Ordering::Acquire)
            && !state.is_quitting.load(Ordering::Acquire)
        {
            remove_dir_all_with_retry(&task_temp_dir).await;
            state.unregister_task_temp(&params.task_id);
        }
        return;
    }

    match status_res {
        Ok(st) if st.success() => {
            let detected_opt = detected_file.lock().ok().and_then(|g| g.clone());
            let final_path = resolve_ytdlp_final_output(
                &final_dest_dir,
                &rel_stem,
                &task_temp_dir,
                detected_opt,
            )
            .unwrap_or_else(|| {
                let mut cand = resolved_save.clone();
                if !cand.exists() {
                    for ext in ["mp4", "mkv", "webm", "m4a", "mp3", "ts"] {
                        let c = final_dest_dir.join(format!("{}.{}", rel_stem, ext));
                        if c.exists() {
                            cand = c;
                            break;
                        }
                    }
                }
                cand
            });
            let mut final_size = last_total
                .load(Ordering::Relaxed)
                .max(last_dl.load(Ordering::Relaxed));
            let mut sha256: Option<String> = None;
            if final_path.exists() {
                if let Ok(meta) = std::fs::metadata(&final_path) {
                    final_size = meta.len();
                }
                let fp = final_path.clone();
                sha256 = tokio::task::spawn_blocking(move || compute_file_sha256(&fp).ok())
                    .await
                    .ok()
                    .flatten();
            }
            download_external_subtitles(&state, &params, &final_path).await;
            remove_dir_all_with_retry(&task_temp_dir).await;
            state.unregister_task_temp(&params.task_id);
            let _ = app.emit(
                "download:progress",
                json!({
                    "taskId": params.task_id,
                    "done": true,
                    "savePath": final_path.to_string_lossy(),
                    "fileName": final_path.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| params.file_name.clone()),
                    "downloadedBytes": final_size,
                    "totalBytes": final_size,
                    "sha256": sha256,
                }),
            );
        }
        Ok(st) => {
            let msg = if err_tail.is_empty() {
                format!("yt-dlp exited with code {}", st.code().unwrap_or(-1))
            } else {
                err_tail
            };
            let _ = app.emit(
                "download:progress",
                json!({ "taskId": params.task_id, "error": msg }),
            );
        }
        Err(e) => {
            let _ = app.emit(
                "download:progress",
                json!({ "taskId": params.task_id, "error": e.to_string() }),
            );
        }
    }
}

struct StreamRangeOutcome {
    status: u16,
    bytes_written: u64,
}

const WRITE_BUF_CAP: usize = 512 * 1024;

async fn flush_write_buf(
    file: &Arc<std::fs::File>,
    pending: &mut Vec<u8>,
    pending_offset: &mut u64,
    on_disk_bytes: &(impl Fn(u64) + Send + Sync),
) -> Result<(), (Option<u16>, String)> {
    if pending.is_empty() {
        return Ok(());
    }
    let chunk = std::mem::replace(pending, Vec::with_capacity(WRITE_BUF_CAP));
    let len = chunk.len() as u64;
    let offset = *pending_offset;
    *pending_offset += len;
    let f_clone = file.clone();
    tokio::task::spawn_blocking(move || write_all_at(&f_clone, &chunk, offset))
        .await
        .map_err(|e| (None, e.to_string()))?
        .map_err(|e| (None, e.to_string()))?;
    on_disk_bytes(len);
    Ok(())
}

async fn stream_url_range_to_file(
    ctrl: &Arc<DownloadCtrl>,
    state: &Arc<AppState>,
    cancel_rx: &mut watch::Receiver<bool>,
    raw_url: &str,
    start: u64,
    end: Option<u64>,
    dynamic_end: Option<Arc<AtomicU64>>,
    headers: &HeaderMap,
    bound_ip: Option<IpAddr>,
    file: Arc<std::fs::File>,
    on_net_bytes: impl Fn(u64) + Send + Sync,
    on_disk_bytes: impl Fn(u64) + Send + Sync,
) -> Result<StreamRangeOutcome, (Option<u16>, String)> {
    let initial_end = dynamic_end
        .as_ref()
        .map(|a| a.load(Ordering::Acquire))
        .or(end);
    if let Some(seg_end) = initial_end {
        if start > seg_end {
            return Ok(StreamRangeOutcome {
                status: 206,
                bytes_written: 0,
            });
        }
    }

    let proxy_cfg = state
        .proxy_config
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    let mut req_headers = headers.clone();
    let is_range_request = end.is_some() || start > 0;
    if let Some(e) = end {
        if let Ok(v) = HeaderValue::from_str(&format!("bytes={}-{}", start, e)) {
            req_headers.insert(RANGE, v);
        }
    } else if start > 0 {
        if let Ok(v) = HeaderValue::from_str(&format!("bytes={}-", start)) {
            req_headers.insert(RANGE, v);
        }
    }

    let mut current_url = raw_url.to_string();
    let need_v4 = bound_ip.map(|ip| ip.is_ipv4());
    let bound_ip_str = bound_ip.map(|ip| ip.to_string());
    let referer_hdr = headers.get(REFERER).and_then(|v| v.to_str().ok());

    let mut bytes_written: u64 = 0;

    for hop in 0..=6 {
        if ctrl.paused.load(Ordering::Relaxed) || ctrl.cancelled.load(Ordering::Relaxed) {
            return Ok(StreamRangeOutcome {
                status: 0,
                bytes_written,
            });
        }
        if crate::blocklist::is_blocked_adult_url(&current_url, referer_hdr) {
            return Err((Some(403), crate::blocklist::BLOCKED_ADULT_ERROR.to_string()));
        }
        let (parsed, addr) = resolve_safe_target(&current_url, need_v4)
            .await
            .map_err(|e| (None, e))?;
        let host = parsed.host_str().unwrap_or("");
        let client =
            build_http_client(&proxy_cfg, bound_ip, Some((host, addr))).map_err(|e| (None, e))?;

        let send_fut = client
            .request(Method::GET, parsed.clone())
            .headers(req_headers.clone())
            .send();

        let resp = tokio::select! {
            r = tokio::time::timeout(Duration::from_secs(20), send_fut) => {
                match r {
                    Ok(Ok(res)) => res,
                    Ok(Err(e)) => return Err((None, e.to_string())),
                    Err(_) => return Err((None, "Connection timed out".to_string())),
                }
            }
            _ = cancel_rx.changed() => {
                return Ok(StreamRangeOutcome {
                    status: 0,
                    bytes_written,
                });
            }
        };

        let status = resp.status().as_u16();
        if is_redirect_status(status) && hop < 6 {
            if let Some(loc) = resp.headers().get(LOCATION).and_then(|v| v.to_str().ok()) {
                if let Ok(next) = parsed.join(loc) {
                    if !is_same_http_origin(&parsed, &next) {
                        strip_sensitive_redirect_headers(&mut req_headers);
                    }
                    current_url = next.to_string();
                    continue;
                }
            }
        }

        if status == 410 {
            return Ok(StreamRangeOutcome {
                status: 410,
                bytes_written: 0,
            });
        }
        if is_range_request && (start > 0 || end.is_some()) && status == 200 {
            return Err((
                Some(200),
                "Server ignored Range request (HTTP 200) — refresh URL or use single connection"
                    .to_string(),
            ));
        }
        if !((200..300).contains(&status) || status == 206) {
            return Err((Some(status), format!("HTTP {}", status)));
        }

        let mut pending: Vec<u8> = Vec::with_capacity(WRITE_BUF_CAP);
        let mut pending_offset: u64 = start;
        let mut stream = resp.bytes_stream();

        loop {
            if ctrl.paused.load(Ordering::Relaxed) || ctrl.cancelled.load(Ordering::Relaxed) {
                if !ctrl.cancelled.load(Ordering::Relaxed) {
                    let flushed = pending.len() as u64;
                    if flush_write_buf(&file, &mut pending, &mut pending_offset, &on_disk_bytes)
                        .await
                        .is_ok()
                    {
                        bytes_written = bytes_written.saturating_add(flushed);
                    }
                }
                return Ok(StreamRangeOutcome {
                    status: 0,
                    bytes_written,
                });
            }
            let next_chunk = tokio::select! {
                c = tokio::time::timeout(Duration::from_secs(30), stream.next()) => c,
                _ = cancel_rx.changed() => {
                    if !ctrl.cancelled.load(Ordering::Relaxed) {
                        let flushed = pending.len() as u64;
                        if flush_write_buf(&file, &mut pending, &mut pending_offset, &on_disk_bytes)
                            .await
                            .is_ok()
                        {
                            bytes_written = bytes_written.saturating_add(flushed);
                        }
                    }
                    return Ok(StreamRangeOutcome {
                        status: 0,
                        bytes_written,
                    });
                }
            };

            match next_chunk {
                Ok(Some(Ok(bytes))) => {
                    if ctrl.paused.load(Ordering::Relaxed) || ctrl.cancelled.load(Ordering::Relaxed)
                    {
                        if !ctrl.cancelled.load(Ordering::Relaxed) {
                            let flushed = pending.len() as u64;
                            if flush_write_buf(&file, &mut pending, &mut pending_offset, &on_disk_bytes)
                                .await
                                .is_ok()
                            {
                                bytes_written = bytes_written.saturating_add(flushed);
                            }
                        }
                        return Ok(StreamRangeOutcome {
                            status: 0,
                            bytes_written,
                        });
                    }
                    let active_end = dynamic_end
                        .as_ref()
                        .map(|a| a.load(Ordering::Acquire))
                        .or(end);
                    let slice: &[u8] = if let Some(seg_end) = active_end {
                        let current_offset = pending_offset + (pending.len() as u64);
                        if current_offset > seg_end {
                            &[]
                        } else {
                            let remaining_in_seg = (seg_end - current_offset).saturating_add(1);
                            let take = (bytes.len() as u64).min(remaining_in_seg) as usize;
                            &bytes[..take]
                        }
                    } else {
                        &bytes
                    };
                    if slice.is_empty() {
                        let flushed = pending.len() as u64;
                        flush_write_buf(&file, &mut pending, &mut pending_offset, &on_disk_bytes)
                            .await?;
                        bytes_written = bytes_written.saturating_add(flushed);
                        return Ok(StreamRangeOutcome {
                            status,
                            bytes_written,
                        });
                    }
                    let len = slice.len() as u64;
                    on_net_bytes(len);
                    pending.extend_from_slice(slice);

                    let reached_seg_end = active_end
                        .map(|seg_end| pending_offset + (pending.len() as u64) > seg_end)
                        .unwrap_or(false);

                    if pending.len() >= WRITE_BUF_CAP || reached_seg_end {
                        let flushed = pending.len() as u64;
                        flush_write_buf(&file, &mut pending, &mut pending_offset, &on_disk_bytes)
                            .await?;
                        bytes_written = bytes_written.saturating_add(flushed);
                    }
                    if reached_seg_end {
                        return Ok(StreamRangeOutcome {
                            status,
                            bytes_written,
                        });
                    }

                    let g_kbps = state.global_bandwidth_limit_kbps.load(Ordering::Relaxed);
                    let wait = ctrl.reserve_bandwidth_delay(len, g_kbps, bound_ip_str.as_deref());
                    if wait > Duration::from_millis(12) {
                        tokio::select! {
                            _ = tokio::time::sleep(wait) => {},
                            _ = cancel_rx.changed() => {
                                if !ctrl.cancelled.load(Ordering::Relaxed) {
                                    let flushed = pending.len() as u64;
                                    if flush_write_buf(&file, &mut pending, &mut pending_offset, &on_disk_bytes)
                                        .await
                                        .is_ok()
                                    {
                                        bytes_written = bytes_written.saturating_add(flushed);
                                    }
                                }
                                return Ok(StreamRangeOutcome {
                                    status: 0,
                                    bytes_written,
                                });
                            }
                        }
                    }
                }
                Ok(Some(Err(e))) => {
                    if !ctrl.cancelled.load(Ordering::Relaxed) {
                        let _ = flush_write_buf(&file, &mut pending, &mut pending_offset, &on_disk_bytes)
                            .await;
                    }
                    if ctrl.paused.load(Ordering::Relaxed) || ctrl.cancelled.load(Ordering::Relaxed)
                    {
                        return Ok(StreamRangeOutcome {
                            status: 0,
                            bytes_written,
                        });
                    }
                    return Err((None, e.to_string()));
                }
                Ok(None) => {
                    let flushed = pending.len() as u64;
                    flush_write_buf(&file, &mut pending, &mut pending_offset, &on_disk_bytes)
                        .await?;
                    bytes_written = bytes_written.saturating_add(flushed);
                    return Ok(StreamRangeOutcome {
                        status,
                        bytes_written,
                    });
                }
                Err(_) => {
                    if !ctrl.cancelled.load(Ordering::Relaxed) {
                        let _ = flush_write_buf(&file, &mut pending, &mut pending_offset, &on_disk_bytes)
                            .await;
                    }
                    return Err((None, "Stream timed out".to_string()));
                }
            }
        }
    }

    Err((None, "Too many redirects".to_string()))
}

pub fn start_native_download_cmd(
    app: AppHandle,
    state: Arc<AppState>,
    mut params: StartNativeDownloadParams,
) -> Value {
    let trimmed_url = clean_hdr(&params.url);
    let low_scheme = trimmed_url.to_lowercase();
    if !(low_scheme.starts_with("http://") || low_scheme.starts_with("https://")) {
        let _ = app.emit(
            "download:progress",
            json!({ "taskId": params.task_id, "error": "Only HTTP and HTTPS URLs are supported" }),
        );
        return json!({ "ok": false, "error": "Only HTTP and HTTPS URLs are supported" });
    }
    params.url = trimmed_url;

    if crate::blocklist::is_blocked_adult_url(&params.url, params.referer.as_deref())
        || params
            .hls_audio_url
            .as_deref()
            .map(|a| crate::blocklist::is_blocked_adult_url(a, params.referer.as_deref()))
            .unwrap_or(false)
    {
        let _ = app.emit(
            "download:progress",
            json!({ "taskId": params.task_id, "error": crate::blocklist::BLOCKED_ADULT_ERROR }),
        );
        return json!({ "ok": false, "error": crate::blocklist::BLOCKED_ADULT_ERROR });
    }

    if let Ok(g) = state.active_downloads.lock() {
        if g.contains_key(&params.task_id) {
            return json!({ "ok": true, "alreadyRunning": true });
        }
    }

    state
        .global_bandwidth_limit_kbps
        .store(params.global_bandwidth_limit_kbps, Ordering::Relaxed);

    let (ctrl, cancel_rx) = DownloadCtrl::new(
        params.bandwidth_limit_kbps,
        params.interface_limits_kbps.clone().unwrap_or_default(),
    );
    let ctrl = Arc::new(ctrl);

    if let Ok(mut g) = state.active_downloads.lock() {
        g.insert(params.task_id.clone(), ctrl.clone());
    }

    let url_lower = params.url.to_lowercase();
    let is_protected = crate::hls::is_protected_platform(&params.url, params.referer.as_deref());
    let is_hls_target = !is_protected
        && (params.is_hls.unwrap_or(false)
            || url_lower.contains(".m3u8")
            || url_lower.contains(".mpd")
            || crate::hls::is_dailymotion_url(&params.url));
    if is_hls_target {
        let app_c = app.clone();
        let state_c = state.clone();
        let ctrl_c = ctrl.clone();
        let params_c = params.clone();
        tauri::async_runtime::spawn(async move {
            crate::hls::run_native_hls_download(app_c, state_c, ctrl_c, cancel_rx, params_c).await;
        });
        return json!({ "ok": true, "engine": "rust-hls" });
    }

    let is_manifest_stream = url_lower.contains(".m3u8") || url_lower.contains(".mpd");
    if params.format_id.is_some()
        || params.is_hls.unwrap_or(false)
        || is_manifest_stream
        || is_video_page_url(&params.url)
    {
        let app_c = app.clone();
        let state_c = state.clone();
        let ctrl_c = ctrl.clone();
        let params_c = params.clone();
        tauri::async_runtime::spawn(async move {
            run_native_ytdlp_download(app_c, state_c, ctrl_c, cancel_rx, params_c).await;
        });
        return json!({ "ok": true, "engine": "yt-dlp" });
    }

    tauri::async_runtime::spawn(async move {
        let task_id = params.task_id.clone();
        let safe_temp_dir = PathBuf::from(if params.temp_dir.trim().is_empty() {
            std::env::temp_dir().to_string_lossy().to_string()
        } else {
            params.temp_dir.clone()
        });
        let safe_id: String = task_id
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let temp_file_path = safe_temp_dir.join(format!("{}.part", safe_id));
        let meta_file_path = safe_temp_dir.join(format!("{}.part.meta.json", safe_id));

        let selected_ifaces: Vec<IpAddr> = params
            .bound_interface_ips
            .as_deref()
            .unwrap_or(&[])
            .iter()
            .filter_map(|s| s.trim().parse::<IpAddr>().ok())
            .collect();

        let probe = match probe_url_internal_with_interfaces(
            &state,
            &params.url,
            params.referer.as_deref(),
            params.cookies_json.as_deref(),
            params.headers_json.as_deref(),
            &selected_ifaces,
        )
        .await
        {
            Ok(p) => p,
            Err(err) => {
                state.remove_active_download_if_same(&task_id, &ctrl);
                let _ = app.emit(
                    "download:progress",
                    json!({ "taskId": task_id, "error": err }),
                );
                return;
            }
        };

        if ctrl.paused.load(Ordering::Relaxed) || ctrl.cancelled.load(Ordering::Relaxed) {
            state.remove_active_download_if_same(&task_id, &ctrl);
            return;
        }

        if (probe.status == 403 || probe.status == 410)
            && !is_video_page_url(&params.url)
        {
            if let Some(ref page_url) = params.referer {
                let page_trim = page_url.trim();
                if page_trim != params.url.trim()
                    && (page_trim.starts_with("http://") || page_trim.starts_with("https://"))
                {
                    let mut refresh_params = params.clone();
                    refresh_params.url = page_trim.to_string();
                    refresh_params.convert_to_mp4 = Some(true);
                    run_native_ytdlp_download(app, state, ctrl, cancel_rx, refresh_params).await;
                    return;
                }
            }
        }

        if probe.status == 410 {
            state.remove_active_download_if_same(&task_id, &ctrl);
            let _ = app.emit(
                "download:progress",
                json!({ "taskId": task_id, "errorCode": 410, "error": "HTTP 410 Gone" }),
            );
            return;
        }
        if !probe.ok {
            state.remove_active_download_if_same(&task_id, &ctrl);
            let _ = app.emit(
                "download:progress",
                json!({ "taskId": task_id, "error": format!("HTTP {}", probe.status) }),
            );
            return;
        }

        // Guard against extensionless playlist/manifest URLs mistakenly saved as tiny .mp4 files
        let ct_low = probe.content_type.to_lowercase();
        if ct_low.contains("mpegurl")
            && !crate::hls::is_protected_platform(&params.url, params.referer.as_deref())
        {
            let mut hls_params = params.clone();
            hls_params.is_hls = Some(true);
            crate::hls::run_native_hls_download(app, state, ctrl, cancel_rx, hls_params).await;
            return;
        }
        if ct_low.contains("mpegurl") || ct_low.contains("dash+xml") {
            let mut hls_params = params.clone();
            hls_params.is_hls = Some(true);
            run_native_ytdlp_download(app, state, ctrl, cancel_rx, hls_params).await;
            return;
        }

        let io_lock = state.task_io_lock(&task_id);
        let _io_guard = io_lock.lock().await;
        if ctrl.paused.load(Ordering::Relaxed) || ctrl.cancelled.load(Ordering::Relaxed) {
            state.remove_active_download_if_same(&task_id, &ctrl);
            return;
        }

        let target_url = probe.final_url.unwrap_or_else(|| params.url.clone());
        let total_bytes = if probe.total_bytes > 0 {
            probe.total_bytes
        } else {
            params.total_bytes.unwrap_or(0)
        };
        let accept_ranges = probe.accept_ranges && total_bytes > 0;
        let final_save_path = PathBuf::from(&params.save_path);
        if let Some(p) = final_save_path.parent() {
            let _ = std::fs::create_dir_all(p);
        }
        let _ = std::fs::create_dir_all(&safe_temp_dir);

        let part_exists = temp_file_path.exists();
        let disk_meta: Option<Value> = if part_exists && meta_file_path.exists() {
            std::fs::read_to_string(&meta_file_path)
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
        } else {
            None
        };

        let std_file = match std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .open(&temp_file_path)
        {
            Ok(f) => {
                if accept_ranges && !part_exists && total_bytes > 0 {
                    if let Err(disk_msg) =
                        crate::diagnostics::check_free_disk_space(&safe_temp_dir, total_bytes)
                    {
                        state.remove_active_download_if_same(&task_id, &ctrl);
                        let _ = app.emit(
                            "download:progress",
                            json!({
                                "taskId": task_id,
                                "error": disk_msg
                            }),
                        );
                        return;
                    }
                    if let Err(e) = f.set_len(total_bytes) {
                        crate::diagnostics::log_event(
                            "ERROR",
                            "http",
                            &format!("set_len({}) failed for {}: {}", total_bytes, task_id, e),
                        );
                        state.remove_active_download_if_same(&task_id, &ctrl);
                        let _ = app.emit(
                            "download:progress",
                            json!({
                                "taskId": task_id,
                                "error": format!("Insufficient disk space or cannot preallocate file: {}", e)
                            }),
                        );
                        return;
                    }
                }
                Arc::new(f)
            }
            Err(e) => {
                state.remove_active_download_if_same(&task_id, &ctrl);
                let _ = app.emit(
                    "download:progress",
                    json!({ "taskId": task_id, "error": e.to_string() }),
                );
                return;
            }
        };

        let headers = build_headers(
            params.referer.as_deref(),
            params.cookies_json.as_deref(),
            params.headers_json.as_deref(),
        );
        let active_ifaces: Vec<IpAddr> = params
            .bound_interface_ips
            .as_deref()
            .unwrap_or(&[])
            .iter()
            .filter_map(|s| s.trim().parse::<IpAddr>().ok())
            .collect();

        let mut effective_conns = if accept_ranges {
            params.connections.clamp(1, 32)
        } else {
            1
        };

        let is_valid_segs = |segs: &[SegmentProgress]| -> bool {
            !segs.is_empty()
                && total_bytes > 0
                && segs
                    .iter()
                    .map(|x| x.end_byte.saturating_sub(x.start_byte) + 1)
                    .sum::<u64>()
                    == total_bytes
        };

        let meta_segs: Option<Vec<SegmentProgress>> = disk_meta
            .as_ref()
            .and_then(|m| m.get("segments"))
            .and_then(|v| serde_json::from_value(v.clone()).ok())
            .filter(|s: &Vec<SegmentProgress>| is_valid_segs(s));
        let param_segs: Option<Vec<SegmentProgress>> = params
            .segments
            .clone()
            .filter(|s| is_valid_segs(s));

        let segments: Vec<SegmentProgress> = if accept_ranges {
            let meta_dl = meta_segs
                .as_ref()
                .map(|v| v.iter().map(|s| s.downloaded_bytes).sum::<u64>())
                .unwrap_or(0);
            let param_dl = param_segs
                .as_ref()
                .map(|v| v.iter().map(|s| s.downloaded_bytes).sum::<u64>())
                .unwrap_or(0);

            if part_exists && (meta_dl > 0 || param_dl > 0) {
                let chosen = match (meta_segs, param_segs) {
                    (Some(ms), _) => ms,
                    (None, Some(ps)) => ps,
                    (None, None) => unreachable!(),
                };
                effective_conns = chosen.len();
                chosen
                    .into_iter()
                    .map(|mut s| {
                        let len = s.end_byte.saturating_sub(s.start_byte) + 1;
                        s.state = if s.downloaded_bytes >= len {
                            "done".into()
                        } else {
                            "idle".into()
                        };
                        s
                    })
                    .collect()
            } else {
                let chunk = total_bytes / (effective_conns as u64);
                (0..effective_conns)
                    .map(|i| {
                        let start = (i as u64) * chunk;
                        let end = if i == effective_conns - 1 {
                            total_bytes.saturating_sub(1)
                        } else {
                            ((i + 1) as u64) * chunk - 1
                        };
                        SegmentProgress {
                            index: i,
                            start_byte: start,
                            end_byte: end,
                            downloaded_bytes: 0,
                            state: "idle".into(),
                            interface_ip: None,
                            interface_name: None,
                        }
                    })
                    .collect()
            }
        } else {
            let disk_tot: u64 = disk_meta
                .as_ref()
                .and_then(|m| m.get("segments"))
                .and_then(|v| serde_json::from_value::<Vec<SegmentProgress>>(v.clone()).ok())
                .map(|v| v.iter().map(|s| s.downloaded_bytes).sum())
                .unwrap_or(0);
            let param_tot: u64 = params
                .segments
                .as_ref()
                .map(|v| v.iter().map(|s| s.downloaded_bytes).sum())
                .unwrap_or(0);
            if part_exists && disk_tot.max(param_tot) > 0 {
                // Non-Range servers cannot resume mid-stream; cleanly truncate and restart from byte 0
                let _ = std_file.set_len(0);
                let _ = std::fs::remove_file(&meta_file_path);
            }
            vec![SegmentProgress {
                index: 0,
                start_byte: 0,
                end_byte: total_bytes.saturating_sub(1),
                downloaded_bytes: 0,
                state: "active".into(),
                interface_ip: None,
                interface_name: None,
            }]
        };

        let mut iface_meta_map: HashMap<String, (String, String)> = HashMap::new();
        for info in get_active_network_interfaces() {
            iface_meta_map.insert(info.address, (info.name, info.iface_type));
        }

        let mut init_iface_totals: HashMap<String, (u64, u64)> = HashMap::new();
        for ip in &active_ifaces {
            init_iface_totals.insert(ip.to_string(), (0, 0));
        }
        for s in &segments {
            if let Some(ref ip) = s.interface_ip {
                let entry = init_iface_totals.entry(ip.clone()).or_insert((0, 0));
                entry.1 = entry.1.saturating_add(s.downloaded_bytes);
            }
        }
        let iface_stats_map = Arc::new(Mutex::new(init_iface_totals));

        let init_downloaded: u64 = segments.iter().map(|s| s.downloaded_bytes).sum();
        let downloaded_bytes = Arc::new(AtomicU64::new(init_downloaded));
        let bytes_since_tick = Arc::new(AtomicU64::new(0));
        let segments_arc = Arc::new(Mutex::new(segments));

        if let Ok(mut g) = ctrl.meta_flush_state.lock() {
            *g = Some(MetaFlushSnapshot {
                meta_path: meta_file_path.clone(),
                task_id: task_id.clone(),
                total_bytes,
                accept_ranges,
                downloaded_bytes: downloaded_bytes.clone(),
                segments: segments_arc.clone(),
            });
        }

        let (tick_stop_tx, mut tick_stop_rx) = watch::channel(false);
        let tick_app = app.clone();
        let tick_tid = task_id.clone();
        let tick_dl = downloaded_bytes.clone();
        let tick_since = bytes_since_tick.clone();
        let tick_segs = segments_arc.clone();
        let tick_ctrl = ctrl.clone();
        let tick_meta = meta_file_path.clone();
        let tick_iface_stats = iface_stats_map.clone();
        let tick_iface_meta = iface_meta_map.clone();

        let tick_handle = tokio::spawn(async move {
            let mut speed_win_start = Instant::now();
            let mut speed_win_bytes: u64 = 0;
            let mut iface_win_bytes: HashMap<String, u64> = HashMap::new();
            let mut cached_speed_bps: u64 = 0;
            let mut cached_eta: u64 = 0;
            let mut cached_iface_speeds: HashMap<String, u64> = HashMap::new();
            let mut was_paused = false;

            let mut interval = tokio::time::interval(Duration::from_millis(400));
            interval.tick().await;
            loop {
                tokio::select! {
                    _ = interval.tick() => {
                        if tick_ctrl.paused.load(Ordering::Relaxed) || tick_ctrl.cancelled.load(Ordering::Relaxed) {
                            was_paused = true;
                            continue;
                        }
                        if was_paused {
                            was_paused = false;
                            tick_since.swap(0, Ordering::Relaxed);
                            if let Ok(mut guard) = tick_iface_stats.lock() {
                                for (_, (since, _)) in guard.iter_mut() {
                                    *since = 0;
                                }
                            }
                            speed_win_start = Instant::now();
                            speed_win_bytes = 0;
                            iface_win_bytes.clear();
                            cached_speed_bps = 0;
                            cached_eta = 0;
                            cached_iface_speeds.clear();
                            continue;
                        }

                        let b = tick_since.swap(0, Ordering::Relaxed);
                        speed_win_bytes = speed_win_bytes.saturating_add(b);
                        let dl_now = tick_dl.load(Ordering::Relaxed);
                        let segs_snap = tick_segs.lock().map(|g| g.clone()).unwrap_or_default();

                        let mut iface_entries: Vec<(String, u64)> = Vec::new();
                        let mut tot_iface_bytes: u64 = 1;
                        if let Ok(mut guard) = tick_iface_stats.lock() {
                            tot_iface_bytes = guard.values().map(|(_, t)| *t).sum::<u64>().max(1);
                            for (ip, (since, tot)) in guard.iter_mut() {
                                let tick_b = *since;
                                *since = 0;
                                if tick_b > 0 || *tot > 0 || tick_iface_meta.len() > 1 {
                                    let entry = iface_win_bytes.entry(ip.clone()).or_insert(0);
                                    *entry = entry.saturating_add(tick_b);
                                    iface_entries.push((ip.clone(), *tot));
                                }
                            }
                        }

                        let win_elapsed = speed_win_start.elapsed().as_secs_f64();
                        if win_elapsed >= 2.0 {
                            cached_speed_bps = ((speed_win_bytes as f64) / win_elapsed).round() as u64;
                            cached_iface_speeds.clear();
                            for (ip, _) in &iface_entries {
                                let wb = iface_win_bytes.get(ip).copied().unwrap_or(0);
                                cached_iface_speeds.insert(
                                    ip.clone(),
                                    ((wb as f64) / win_elapsed).round() as u64,
                                );
                            }
                            speed_win_bytes = 0;
                            iface_win_bytes.clear();
                            speed_win_start = Instant::now();

                            let known_total = if total_bytes > 0 { total_bytes } else { dl_now.max(1) };
                            let remaining = known_total.saturating_sub(dl_now);
                            cached_eta = if total_bytes > 0 && cached_speed_bps > 0 {
                                (remaining + cached_speed_bps - 1) / cached_speed_bps
                            } else {
                                0
                            };
                        }

                        let mut list: Vec<(u64, Value)> = iface_entries
                            .into_iter()
                            .map(|(ip, tot)| {
                                let i_speed = cached_iface_speeds.get(&ip).copied().unwrap_or(0);
                                let (name, itype) = tick_iface_meta
                                    .get(&ip)
                                    .cloned()
                                    .unwrap_or_else(|| (ip.clone(), "other".to_string()));
                                let share_pct = ((tot as f64) * 100.0 / (tot_iface_bytes as f64)).round() as u64;
                                (
                                    tot,
                                    json!({
                                        "ip": ip,
                                        "name": name,
                                        "type": itype,
                                        "speedBps": i_speed,
                                        "downloadedBytes": tot,
                                        "sharePct": share_pct,
                                    }),
                                )
                            })
                            .collect();
                        list.sort_by(|a, b| b.0.cmp(&a.0));
                        let iface_stats_snap: Vec<Value> = list.into_iter().map(|(_, v)| v).collect();

                        if accept_ranges {
                            let meta_val = json!({
                                "totalBytes": total_bytes,
                                "acceptRanges": accept_ranges,
                                "segments": segs_snap,
                            });
                            if let Ok(raw) = serde_json::to_string(&meta_val) {
                                let tmp_name = format!(
                                    "{}.tmp",
                                    tick_meta
                                        .file_name()
                                        .and_then(|n| n.to_str())
                                        .unwrap_or("meta")
                                );
                                let tmp_path = tick_meta.with_file_name(tmp_name);
                                if tokio::fs::write(&tmp_path, raw).await.is_ok() {
                                    let _ = tokio::fs::rename(&tmp_path, &tick_meta).await;
                                }
                            }
                        }

                        let _ = tick_app.emit(
                            "download:progress",
                            json!({
                                "taskId": tick_tid,
                                "downloadedBytes": dl_now,
                                "totalBytes": total_bytes,
                                "acceptRanges": accept_ranges,
                                "speedBps": cached_speed_bps,
                                "etaSeconds": cached_eta,
                                "segments": segs_snap,
                                "interfaceStats": iface_stats_snap,
                            }),
                        );
                    }
                    _ = tick_stop_rx.changed() => break,
                }
            }
        });

        let download_result: Result<(), (Option<u16>, String)> = if accept_ranges {
            let init_dyn_ends: Vec<Arc<AtomicU64>> = segments_arc
                .lock()
                .map(|g| g.iter().map(|s| Arc::new(AtomicU64::new(s.end_byte))).collect())
                .unwrap_or_default();
            let seg_count = init_dyn_ends.len();
            let workers = effective_conns.min(seg_count.max(1)).max(1);
            let work_queue: Arc<Mutex<VecDeque<usize>>> =
                Arc::new(Mutex::new((0..seg_count).collect()));
            let seg_retries: Arc<Mutex<Vec<u32>>> = Arc::new(Mutex::new(vec![0u32; seg_count]));
            let seg_dyn_ends: Arc<Mutex<Vec<Arc<AtomicU64>>>> =
                Arc::new(Mutex::new(init_dyn_ends));
            // Tracks per-interface consecutive failures and temporary cooldown deadline
            let iface_health: Arc<Mutex<HashMap<String, (u32, Option<Instant>)>>> =
                Arc::new(Mutex::new(HashMap::new()));
            let fatal_err: Arc<Mutex<Option<(Option<u16>, String)>>> = Arc::new(Mutex::new(None));
            const MAX_SEG_RETRIES: u32 = 6;
            const MIN_SPLIT_REMAINING: u64 = 6 * 1024 * 1024;
            const MAX_DYNAMIC_SEGMENTS: usize = 64;

            fn try_steal_midpoint_segment(
                segs_arc: &Arc<Mutex<Vec<SegmentProgress>>>,
                dyn_ends_arc: &Arc<Mutex<Vec<Arc<AtomicU64>>>>,
                retries_arc: &Arc<Mutex<Vec<u32>>>,
            ) -> Option<usize> {
                let mut segs = segs_arc.lock().ok()?;
                if segs.len() >= MAX_DYNAMIC_SEGMENTS {
                    return None;
                }
                let mut best: Option<(usize, u64, u64, u64)> = None;
                for (i, s) in segs.iter().enumerate() {
                    if s.state != "active" || s.end_byte < s.start_byte {
                        continue;
                    }
                    let len = s.end_byte.saturating_sub(s.start_byte) + 1;
                    let cursor = s.start_byte.saturating_add(s.downloaded_bytes.min(len));
                    if cursor >= s.end_byte {
                        continue;
                    }
                    let remaining = s.end_byte.saturating_sub(cursor) + 1;
                    if remaining >= MIN_SPLIT_REMAINING {
                        if best.map(|(_, r, _, _)| remaining > r).unwrap_or(true) {
                            best = Some((i, remaining, cursor, s.end_byte));
                        }
                    }
                }
                let (victim_idx, remaining, cursor, old_end) = best?;
                // Split well ahead of the active worker's 512KB write buffer to avoid overlap
                let mid = cursor.saturating_add(remaining / 2);
                if mid <= cursor.saturating_add(2 * 1024 * 1024) || mid >= old_end {
                    return None;
                }
                let new_start = mid.saturating_add(1);
                if new_start > old_end {
                    return None;
                }
                let new_idx = segs.len();
                segs[victim_idx].end_byte = mid;
                segs.push(SegmentProgress {
                    index: new_idx,
                    start_byte: new_start,
                    end_byte: old_end,
                    downloaded_bytes: 0,
                    state: "idle".into(),
                    interface_ip: None,
                    interface_name: None,
                });
                drop(segs);
                if let Ok(mut ends) = dyn_ends_arc.lock() {
                    if let Some(victim_end) = ends.get(victim_idx) {
                        victim_end.fetch_min(mid, Ordering::AcqRel);
                    }
                    ends.push(Arc::new(AtomicU64::new(old_end)));
                }
                if let Ok(mut rt) = retries_arc.lock() {
                    rt.push(0);
                }
                Some(new_idx)
            }

            fn pick_healthy_iface(
                preferred: Option<IpAddr>,
                all: &[IpAddr],
                health: &Arc<Mutex<HashMap<String, (u32, Option<Instant>)>>>,
                avoid: Option<IpAddr>,
            ) -> Option<IpAddr> {
                if all.is_empty() {
                    return None;
                }
                let now = Instant::now();
                let is_healthy = |ip: IpAddr, h: &HashMap<String, (u32, Option<Instant>)>| {
                    match h.get(&ip.to_string()) {
                        Some((_, Some(until))) => now >= *until,
                        _ => true,
                    }
                };
                if let Ok(guard) = health.lock() {
                    if let Some(p) = preferred {
                        if Some(p) != avoid && is_healthy(p, &guard) {
                            return Some(p);
                        }
                    }
                    if let Some(alt) = all
                        .iter()
                        .copied()
                        .find(|ip| Some(*ip) != avoid && is_healthy(*ip, &guard))
                    {
                        return Some(alt);
                    }
                    // Fall back to unbound OS default route when all bound interfaces are unhealthy
                    return None;
                }
                preferred
            }

            let mut handles: Vec<tokio::task::JoinHandle<()>> = Vec::with_capacity(workers);
            for w_idx in 0..workers {
                let preferred_ip = if active_ifaces.is_empty() {
                    None
                } else {
                    Some(active_ifaces[w_idx % active_ifaces.len()])
                };
                let all_ifaces_w = active_ifaces.clone();
                let health_w = iface_health.clone();
                let queue_w = work_queue.clone();
                let retries_w = seg_retries.clone();
                let dyn_ends_w = seg_dyn_ends.clone();
                let fatal_w = fatal_err.clone();
                let ctrl_w = ctrl.clone();
                let state_w = state.clone();
                let mut rx_w = cancel_rx.clone();
                let url_w = target_url.clone();
                let hdrs_w = headers.clone();
                let file_w = std::fs::OpenOptions::new()
                    .read(true)
                    .write(true)
                    .open(&temp_file_path)
                    .map(Arc::new)
                    .unwrap_or_else(|_| std_file.clone());
                let dl_w = downloaded_bytes.clone();
                let since_w = bytes_since_tick.clone();
                let segs_w = segments_arc.clone();
                let iface_stats_w = iface_stats_map.clone();
                let iface_meta_w = iface_meta_map.clone();

                handles.push(tokio::spawn(async move {
                    let mut avoid_ip: Option<IpAddr> = None;
                    loop {
                        if ctrl_w.paused.load(Ordering::Relaxed)
                            || ctrl_w.cancelled.load(Ordering::Relaxed)
                        {
                            break;
                        }
                        if fatal_w.lock().ok().and_then(|g| g.clone()).is_some() {
                            break;
                        }
                        let idx_opt = queue_w
                            .lock()
                            .ok()
                            .and_then(|mut q| q.pop_front())
                            .or_else(|| {
                                try_steal_midpoint_segment(&segs_w, &dyn_ends_w, &retries_w)
                            });
                        let Some(idx) = idx_opt else {
                            break;
                        };

                        let chosen_ip =
                            pick_healthy_iface(preferred_ip, &all_ifaces_w, &health_w, avoid_ip);
                        let iface_ip_str = chosen_ip.map(|ip| ip.to_string());
                        let iface_name_w = iface_ip_str
                            .as_ref()
                            .and_then(|s| iface_meta_w.get(s).map(|x| x.0.clone()));

                        let (seg_start, seg_end, seg_dl, is_done) =
                            if let Ok(mut guard) = segs_w.lock() {
                                let seg = &mut guard[idx];
                                if seg.state == "done" {
                                    (0, 0, 0, true)
                                } else {
                                    seg.state = "active".into();
                                    seg.interface_ip = iface_ip_str.clone();
                                    seg.interface_name = iface_name_w.clone();
                                    (seg.start_byte, seg.end_byte, seg.downloaded_bytes, false)
                                }
                            } else {
                                (0, 0, 0, true)
                            };
                        if is_done {
                            continue;
                        }

                        let seg_len = seg_end.saturating_sub(seg_start) + 1;
                        let start_cursor = seg_start + seg_dl.min(seg_len);
                        if start_cursor > seg_end {
                            if let Ok(mut guard) = segs_w.lock() {
                                guard[idx].downloaded_bytes = seg_len;
                                guard[idx].state = "done".into();
                            }
                            continue;
                        }

                        let seg_dyn_end = dyn_ends_w
                            .lock()
                            .ok()
                            .and_then(|g| g.get(idx).cloned());

                        let attempt_res = stream_url_range_to_file(
                            &ctrl_w,
                            &state_w,
                            &mut rx_w,
                            &url_w,
                            start_cursor,
                            Some(seg_end),
                            seg_dyn_end,
                            &hdrs_w,
                            chosen_ip,
                            file_w.clone(),
                            |n| {
                                since_w.fetch_add(n, Ordering::Relaxed);
                                if let Some(ref ip_s) = iface_ip_str {
                                    if let Ok(mut g) = iface_stats_w.lock() {
                                        let entry = g.entry(ip_s.clone()).or_insert((0, 0));
                                        entry.0 = entry.0.saturating_add(n);
                                        entry.1 = entry.1.saturating_add(n);
                                    }
                                }
                            },
                            |n| {
                                if let Ok(mut guard) = segs_w.lock() {
                                    if let Some(seg) = guard.get_mut(idx) {
                                        let cur_len =
                                            seg.end_byte.saturating_sub(seg.start_byte) + 1;
                                        seg.downloaded_bytes =
                                            seg.downloaded_bytes.saturating_add(n).min(cur_len);
                                    }
                                    let total_dl: u64 =
                                        guard.iter().map(|s| s.downloaded_bytes).sum();
                                    dl_w.store(total_dl, Ordering::Relaxed);
                                }
                            },
                        )
                        .await;

                        if ctrl_w.paused.load(Ordering::Relaxed)
                            || ctrl_w.cancelled.load(Ordering::Relaxed)
                        {
                            break;
                        }

                        match attempt_res {
                            Ok(res) => {
                                if let Some(ref ip_s) = iface_ip_str {
                                    if let Ok(mut h) = health_w.lock() {
                                        h.remove(ip_s);
                                    }
                                }
                                avoid_ip = None;
                                if res.status == 410 {
                                    if let Ok(mut f) = fatal_w.lock() {
                                        if f.is_none() {
                                            *f = Some((Some(410), "HTTP 410 Gone".to_string()));
                                        }
                                    }
                                    let _ = ctrl_w.cancel_tx.send(true);
                                    break;
                                }
                                let (seg_dl_after, seg_len_now) = segs_w
                                    .lock()
                                    .ok()
                                    .and_then(|g| {
                                        g.get(idx).map(|s| {
                                            let l = s.end_byte.saturating_sub(s.start_byte) + 1;
                                            (s.downloaded_bytes, l)
                                        })
                                    })
                                    .unwrap_or((seg_dl.saturating_add(res.bytes_written), seg_len));
                                if seg_dl_after >= seg_len_now {
                                    if let Ok(mut guard) = segs_w.lock() {
                                        if let Some(s) = guard.get_mut(idx) {
                                            s.downloaded_bytes = seg_len_now;
                                            s.state = "done".into();
                                        }
                                        let total_dl: u64 =
                                            guard.iter().map(|s| s.downloaded_bytes).sum();
                                        dl_w.store(total_dl, Ordering::Relaxed);
                                    }
                                } else {
                                    // Server closed connection early before seg_end; retry remaining bytes
                                    let attempt = if let Ok(mut rt) = retries_w.lock() {
                                        rt[idx] += 1;
                                        rt[idx]
                                    } else {
                                        MAX_SEG_RETRIES + 1
                                    };
                                    if attempt <= MAX_SEG_RETRIES {
                                        if let Ok(mut guard) = segs_w.lock() {
                                            guard[idx].state = "idle".into();
                                        }
                                        let backoff = Duration::from_millis((400 * attempt as u64).min(4000));
                                        tokio::select! {
                                            _ = tokio::time::sleep(backoff) => {},
                                            _ = rx_w.changed() => break,
                                        }
                                        if let Ok(mut q) = queue_w.lock() {
                                            q.push_back(idx);
                                        }
                                    } else {
                                        let msg = format!(
                                            "Segment {} ended prematurely ({}/{})",
                                            idx, seg_dl_after, seg_len
                                        );
                                        if let Ok(mut f) = fatal_w.lock() {
                                            if f.is_none() {
                                                *f = Some((None, msg));
                                            }
                                        }
                                        let _ = ctrl_w.cancel_tx.send(true);
                                        break;
                                    }
                                }
                            }
                            Err((code_opt, msg)) => {
                                let msg_low = msg.to_ascii_lowercase();
                                let is_fatal_http = matches!(
                                    code_opt,
                                    Some(401 | 403 | 404 | 410 | 416 | 451 | 200)
                                );
                                let is_disk_err = msg_low.contains("space")
                                    || msg_low.contains("permission denied")
                                    || msg_low.contains("read-only")
                                    || msg_low.contains("disk full");

                                if is_fatal_http || is_disk_err {
                                    if let Ok(mut f) = fatal_w.lock() {
                                        if f.is_none() {
                                            *f = Some((code_opt, msg));
                                        }
                                    }
                                    let _ = ctrl_w.cancel_tx.send(true);
                                    break;
                                }

                                let is_family_mismatch = msg_low.contains("family mismatch");
                                if let Some(failed_ip) = chosen_ip {
                                    if let Ok(mut h) = health_w.lock() {
                                        let entry = h.entry(failed_ip.to_string()).or_insert((0, None));
                                        entry.0 = entry.0.saturating_add(1);
                                        if is_family_mismatch || entry.0 >= 2 {
                                            let secs = (8 * entry.0 as u64).min(30);
                                            entry.1 = Some(Instant::now() + Duration::from_secs(secs));
                                        }
                                    }
                                    avoid_ip = Some(failed_ip);
                                }

                                let attempt = if let Ok(mut rt) = retries_w.lock() {
                                    rt[idx] += 1;
                                    rt[idx]
                                } else {
                                    MAX_SEG_RETRIES + 1
                                };
                                if attempt <= MAX_SEG_RETRIES {
                                    if let Ok(mut guard) = segs_w.lock() {
                                        guard[idx].state = "idle".into();
                                    }
                                    let backoff =
                                        Duration::from_millis((400 * attempt as u64).min(4000));
                                    tokio::select! {
                                        _ = tokio::time::sleep(backoff) => {},
                                        _ = rx_w.changed() => break,
                                    }
                                    if let Ok(mut q) = queue_w.lock() {
                                        q.push_back(idx);
                                    }
                                } else {
                                    if let Ok(mut f) = fatal_w.lock() {
                                        if f.is_none() {
                                            *f = Some((code_opt, msg));
                                        }
                                    }
                                    let _ = ctrl_w.cancel_tx.send(true);
                                    break;
                                }
                            }
                        }
                    }
                }));
            }

            let mut agg: Result<(), (Option<u16>, String)> = Ok(());
            for h in handles {
                if let Err(e) = h.await {
                    if agg.is_ok() {
                        agg = Err((None, e.to_string()));
                    }
                }
            }
            if let Ok(f) = fatal_err.lock() {
                if let Some(err) = f.clone() {
                    agg = Err(err);
                }
            }
            agg
        } else {
            downloaded_bytes.store(0, Ordering::Relaxed);
            let mut rx_s = cancel_rx.clone();
            let iface_ip = active_ifaces.first().copied();
            let iface_ip_str = iface_ip.map(|ip| ip.to_string());
            if let Some(ref ip_s) = iface_ip_str {
                if let Ok(mut guard) = segments_arc.lock() {
                    if let Some(s0) = guard.get_mut(0) {
                        s0.interface_ip = Some(ip_s.clone());
                        s0.interface_name = iface_meta_map.get(ip_s).map(|x| x.0.clone());
                    }
                }
            }
            let segs_s = segments_arc.clone();
            let dl_s = downloaded_bytes.clone();
            let since_s = bytes_since_tick.clone();
            let iface_stats_s = iface_stats_map.clone();

            let res = stream_url_range_to_file(
                &ctrl,
                &state,
                &mut rx_s,
                &target_url,
                0,
                None,
                None,
                &headers,
                iface_ip,
                std_file.clone(),
                |n| {
                    since_s.fetch_add(n, Ordering::Relaxed);
                    if let Some(ref ip_s) = iface_ip_str {
                        if let Ok(mut g) = iface_stats_s.lock() {
                            let entry = g.entry(ip_s.clone()).or_insert((0, 0));
                            entry.0 = entry.0.saturating_add(n);
                            entry.1 = entry.1.saturating_add(n);
                        }
                    }
                },
                |n| {
                    let tot = dl_s.fetch_add(n, Ordering::Relaxed) + n;
                    if let Ok(mut guard) = segs_s.lock() {
                        if let Some(s0) = guard.get_mut(0) {
                            s0.downloaded_bytes = tot;
                            if total_bytes == 0 {
                                s0.end_byte = tot.saturating_sub(1);
                            }
                        }
                    }
                },
            )
            .await;

            match res {
                Ok(o) if o.status == 410 => Err((Some(410), "HTTP 410 Gone".to_string())),
                Ok(_) => {
                    if !ctrl.paused.load(Ordering::Relaxed)
                        && !ctrl.cancelled.load(Ordering::Relaxed)
                    {
                        if let Ok(mut guard) = segments_arc.lock() {
                            if let Some(s0) = guard.get_mut(0) {
                                s0.state = "done".into();
                            }
                        }
                    }
                    Ok(())
                }
                Err(e) => Err(e),
            }
        };

        let _ = tick_stop_tx.send(true);
        let _ = tick_handle.await;

        if ctrl.paused.load(Ordering::Relaxed) {
            ctrl.flush_meta(&app);
        }
        drop(std_file);

        state.remove_active_download_if_same(&task_id, &ctrl);

        if ctrl.paused.load(Ordering::Relaxed) || ctrl.cancelled.load(Ordering::Relaxed) {
            if ctrl.cancelled.load(Ordering::Relaxed) {
                let _ = tokio::fs::remove_file(&temp_file_path).await;
                let _ = tokio::fs::remove_file(&meta_file_path).await;
            }
            return;
        }

        match download_result {
            Ok(()) => {
                let mut final_dest = final_save_path.clone();
                if params.allow_overwrite.unwrap_or(false) {
                    if final_dest.exists() {
                        let _ = tokio::fs::remove_file(&final_dest).await;
                    }
                } else if final_dest.exists() {
                    final_dest = unique_non_colliding_path(&final_dest);
                }

                if tokio::fs::rename(&temp_file_path, &final_dest)
                    .await
                    .is_err()
                {
                    let _ = tokio::fs::copy(&temp_file_path, &final_dest).await;
                    let _ = tokio::fs::remove_file(&temp_file_path).await;
                }
                let _ = tokio::fs::remove_file(&meta_file_path).await;

                let final_size = tokio::fs::metadata(&final_dest)
                    .await
                    .map(|m| m.len())
                    .unwrap_or_else(|_| downloaded_bytes.load(Ordering::Relaxed));
                let fp = final_dest.clone();
                let sha256 = tokio::task::spawn_blocking(move || compute_file_sha256(&fp).ok())
                    .await
                    .ok()
                    .flatten();
                if let Some(expected_raw) = params.expected_sha256.as_deref() {
                    let trimmed = expected_raw.trim();
                    let expected = trimmed
                        .strip_prefix("sha256:")
                        .or_else(|| trimmed.strip_prefix("SHA256:"))
                        .unwrap_or(trimmed)
                        .trim()
                        .to_ascii_lowercase();
                    if !expected.is_empty() {
                        let actual = sha256.as_deref().unwrap_or("").to_ascii_lowercase();
                        if actual != expected {
                            let _ = tokio::fs::remove_file(&final_dest).await;
                            let _ = app.emit(
                                "download:progress",
                                json!({
                                    "taskId": task_id,
                                    "error": format!(
                                        "SHA-256 verification failed (expected {}, got {})",
                                        expected,
                                        if actual.is_empty() { "none" } else { &actual }
                                    ),
                                }),
                            );
                            return;
                        }
                    }
                }
                let final_segs: Vec<SegmentProgress> = segments_arc
                    .lock()
                    .map(|g| {
                        g.iter()
                            .cloned()
                            .map(|mut s| {
                                s.state = "done".into();
                                s
                            })
                            .collect()
                    })
                    .unwrap_or_default();

                let final_file_name = final_dest
                    .file_name()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_else(|| params.file_name.clone());

                let final_iface_stats: Vec<Value> = if let Ok(guard) = iface_stats_map.lock() {
                    let tot_iface_bytes: u64 = guard.values().map(|(_, t)| *t).sum::<u64>().max(1);
                    let mut list: Vec<(u64, Value)> = guard
                        .iter()
                        .filter(|(_, (_, tot))| *tot > 0)
                        .map(|(ip, (_, tot))| {
                            let (name, itype) = iface_meta_map
                                .get(ip)
                                .cloned()
                                .unwrap_or_else(|| (ip.clone(), "other".to_string()));
                            let share_pct = ((*tot as f64) * 100.0 / (tot_iface_bytes as f64)).round() as u64;
                            (
                                *tot,
                                json!({
                                    "ip": ip,
                                    "name": name,
                                    "type": itype,
                                    "speedBps": 0,
                                    "downloadedBytes": *tot,
                                    "sharePct": share_pct,
                                }),
                            )
                        })
                        .collect();
                    list.sort_by(|a, b| b.0.cmp(&a.0));
                    list.into_iter().map(|(_, v)| v).collect()
                } else {
                    Vec::new()
                };

                download_external_subtitles(&state, &params, &final_dest).await;
                let _ = app.emit(
                    "download:progress",
                    json!({
                        "taskId": task_id,
                        "done": true,
                        "savePath": final_dest.to_string_lossy(),
                        "fileName": final_file_name,
                        "totalBytes": final_size,
                        "downloadedBytes": final_size,
                        "sha256": sha256,
                        "segments": final_segs,
                        "interfaceStats": final_iface_stats,
                    }),
                );
            }
            Err((code_opt, err_msg)) => {
                let is_410 = code_opt == Some(410) || err_msg.contains("410");
                let _ = app.emit(
                    "download:progress",
                    json!({
                        "taskId": task_id,
                        "errorCode": if is_410 { Some(410) } else { code_opt },
                        "error": err_msg,
                    }),
                );
            }
        }
    });

    json!({ "ok": true, "engine": "rust-native" })
}

pub fn update_download_params_cmd(state: &Arc<AppState>, params: UpdateDownloadParams) -> bool {
    if let Some(g_kbps) = params.global_bandwidth_limit_kbps {
        state
            .global_bandwidth_limit_kbps
            .store(g_kbps, Ordering::Relaxed);
        if let Ok(guard) = state.active_downloads.lock() {
            for ctrl in guard.values() {
                ctrl.reset_limiter();
            }
        }
    }
    if let Some(ref tid) = params.task_id {
        if let Ok(guard) = state.active_downloads.lock() {
            if let Some(ctrl) = guard.get(tid) {
                let mut changed = false;
                if let Some(t_kbps) = params.bandwidth_limit_kbps {
                    ctrl.bandwidth_limit_kbps.store(t_kbps, Ordering::Relaxed);
                    changed = true;
                }
                if let Some(ref iface_limits) = params.interface_limits_kbps {
                    if let Ok(mut map_guard) = ctrl.interface_limits_kbps.lock() {
                        *map_guard = iface_limits.clone();
                    }
                    changed = true;
                }
                if changed {
                    ctrl.reset_limiter();
                }
            }
        }
    }
    true
}

pub fn pause_native_download_cmd(app: &AppHandle, state: &Arc<AppState>, task_id: &str) -> bool {
    let ctrl_opt = state
        .active_downloads
        .lock()
        .ok()
        .and_then(|mut g| g.remove(task_id));
    if let Some(ctrl) = ctrl_opt {
        ctrl.paused.store(true, Ordering::Relaxed);
        ctrl.flush_meta(app);
        let _ = ctrl.cancel_tx.send(true);
        let pid = ctrl.child_pid.load(Ordering::Relaxed);
        if pid != 0 {
            kill_process_tree(pid);
        }
        return true;
    }
    false
}

pub fn cancel_native_download_cmd(state: &Arc<AppState>, task_id: &str) -> bool {
    let ctrl_opt = state
        .active_downloads
        .lock()
        .ok()
        .and_then(|mut g| g.remove(task_id));
    if let Some(ctrl) = ctrl_opt {
        ctrl.cancelled.store(true, Ordering::Relaxed);
        let _ = ctrl.cancel_tx.send(true);
        let pid = ctrl.child_pid.load(Ordering::Relaxed);
        if pid != 0 {
            kill_process_tree(pid);
        }
        return true;
    }
    false
}

fn base32_to_hex(b32: &str) -> Option<String> {
    const ALPHA: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let mut bits: u32 = 0;
    let mut bit_count: u8 = 0;
    let mut bytes = Vec::new();
    for ch in b32.to_uppercase().bytes() {
        if ch == b'=' {
            continue;
        }
        let val = ALPHA.iter().position(|&c| c == ch)? as u32;
        bits = (bits << 5) | val;
        bit_count += 5;
        if bit_count >= 8 {
            bytes.push(((bits >> (bit_count - 8)) & 0xff) as u8);
            bit_count -= 8;
        }
    }
    Some(hex::encode(bytes))
}

fn re_magnet_btih() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)xt=urn:btih:([a-zA-Z0-9]+)").unwrap())
}

fn extract_magnet_info_hash_hex(uri: &str) -> Option<String> {
    let trimmed = uri.trim();
    if !trimmed.to_ascii_lowercase().starts_with("magnet:") {
        return None;
    }
    let caps = re_magnet_btih().captures(trimmed)?;
    let raw = caps.get(1)?.as_str();
    if raw.len() == 40 && raw.chars().all(|c| c.is_ascii_hexdigit()) {
        return Some(raw.to_lowercase());
    }
    if raw.len() == 32 {
        return base32_to_hex(raw).map(|h| h.to_lowercase());
    }
    None
}

fn copy_torrent_meta_if_ready(
    dir_file: Option<&PathBuf>,
    cache_file: Option<&PathBuf>,
    retained_file: Option<&PathBuf>,
) {
    if let Some(dt) = dir_file {
        if dt.exists() && std::fs::metadata(dt).map(|m| m.len() > 0).unwrap_or(false) {
            if let Some(cm) = cache_file {
                if !cm.exists() {
                    let _ = std::fs::copy(dt, cm);
                }
            }
            if let Some(rf) = retained_file {
                if !rf.exists() {
                    let _ = std::fs::copy(dt, rf);
                }
            }
        }
    }
}

fn sanitize_torrent_folder_name(raw: &str) -> String {
    let trimmed = raw.trim();
    let without_ext = if trimmed.len() >= 8 && trimmed[trimmed.len() - 8..].eq_ignore_ascii_case(".torrent") {
        trimmed[..trimmed.len() - 8].trim()
    } else {
        trimmed
    };
    let cleaned: String = without_ext
        .chars()
        .map(|c| {
            if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect::<String>()
        .trim_end_matches(|c| c == '.' || c == ' ')
        .trim()
        .to_string();
    let mut name = if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        "torrent_download".to_string()
    } else {
        cleaned.chars().take(180).collect()
    };
    let stem_upper = name.split('.').next().unwrap_or(&name).to_ascii_uppercase();
    const RESERVED: &[&str] = &[
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
        "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    if RESERVED.contains(&stem_upper.as_str()) {
        name = format!("_{}", name);
    }
    name
}

enum BencodeVal<'a> {
    Int(i64),
    Bytes(&'a [u8]),
    List(Vec<BencodeVal<'a>>),
    Dict(Vec<(&'a [u8], BencodeVal<'a>)>),
}

fn parse_bencode_val<'a>(buf: &'a [u8], pos: &mut usize, depth: usize) -> Option<BencodeVal<'a>> {
    if depth > 32 || *pos >= buf.len() {
        return None;
    }
    match buf[*pos] {
        b'i' => {
            *pos += 1;
            let start = *pos;
            while *pos < buf.len() && buf[*pos] != b'e' {
                *pos += 1;
            }
            if *pos >= buf.len() {
                return None;
            }
            let num_str = std::str::from_utf8(&buf[start..*pos]).ok()?;
            *pos += 1;
            Some(BencodeVal::Int(num_str.parse::<i64>().ok()?))
        }
        b'l' => {
            *pos += 1;
            let mut items = Vec::new();
            while *pos < buf.len() && buf[*pos] != b'e' {
                items.push(parse_bencode_val(buf, pos, depth + 1)?);
            }
            if *pos >= buf.len() {
                return None;
            }
            *pos += 1;
            Some(BencodeVal::List(items))
        }
        b'd' => {
            *pos += 1;
            let mut entries = Vec::new();
            while *pos < buf.len() && buf[*pos] != b'e' {
                let key = match parse_bencode_val(buf, pos, depth + 1)? {
                    BencodeVal::Bytes(b) => b,
                    _ => return None,
                };
                let val = parse_bencode_val(buf, pos, depth + 1)?;
                entries.push((key, val));
            }
            if *pos >= buf.len() {
                return None;
            }
            *pos += 1;
            Some(BencodeVal::Dict(entries))
        }
        b'0'..=b'9' => {
            let start = *pos;
            while *pos < buf.len() && buf[*pos] != b':' {
                *pos += 1;
            }
            if *pos >= buf.len() {
                return None;
            }
            let len_str = std::str::from_utf8(&buf[start..*pos]).ok()?;
            let len = len_str.parse::<usize>().ok()?;
            *pos += 1;
            let Some(end) = pos.checked_add(len) else {
                return None;
            };
            if end > buf.len() {
                return None;
            }
            let slice = &buf[*pos..end];
            *pos = end;
            Some(BencodeVal::Bytes(slice))
        }
        _ => None,
    }
}

fn sanitize_rel_component(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| {
            if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        "file".to_string()
    } else {
        cleaned
    }
}

fn parse_torrent_layout(bytes: &[u8]) -> Option<(String, bool, Vec<String>)> {
    let mut pos = 0usize;
    let root = parse_bencode_val(bytes, &mut pos, 0)?;
    let root_entries = match root {
        BencodeVal::Dict(e) => e,
        _ => return None,
    };
    let info_entries = root_entries
        .into_iter()
        .find(|(k, _)| *k == b"info")
        .and_then(|(_, v)| match v {
            BencodeVal::Dict(e) => Some(e),
            _ => None,
        })?;

    let mut info_name = String::new();
    let mut files_list: Option<&Vec<BencodeVal<'_>>> = None;

    for (k, v) in &info_entries {
        if *k == b"name.utf-8" {
            if let BencodeVal::Bytes(b) = v {
                info_name = String::from_utf8_lossy(b).to_string();
            }
        } else if *k == b"name" && info_name.is_empty() {
            if let BencodeVal::Bytes(b) = v {
                info_name = String::from_utf8_lossy(b).to_string();
            }
        } else if *k == b"files" {
            if let BencodeVal::List(l) = v {
                files_list = Some(l);
            }
        }
    }

    if let Some(entries) = files_list {
        let mut rel_paths = Vec::with_capacity(entries.len());
        for entry in entries {
            if let BencodeVal::Dict(f_dict) = entry {
                let mut utf8_parts: Option<&Vec<BencodeVal<'_>>> = None;
                let mut std_parts: Option<&Vec<BencodeVal<'_>>> = None;
                for (fk, fv) in f_dict {
                    if *fk == b"path.utf-8" {
                        if let BencodeVal::List(l) = fv {
                            utf8_parts = Some(l);
                        }
                    } else if *fk == b"path" {
                        if let BencodeVal::List(l) = fv {
                            std_parts = Some(l);
                        }
                    }
                }
                let chosen = utf8_parts.or(std_parts);
                let mut segs = Vec::new();
                if let Some(list) = chosen {
                    for part in list {
                        if let BencodeVal::Bytes(pb) = part {
                            let s = sanitize_rel_component(&String::from_utf8_lossy(pb));
                            if !s.is_empty() {
                                segs.push(s);
                            }
                        }
                    }
                }
                if segs.is_empty() {
                    rel_paths.push(format!("file_{}.bin", rel_paths.len() + 1));
                } else {
                    rel_paths.push(segs.join("/"));
                }
            }
        }
        Some((info_name, true, rel_paths))
    } else {
        let single_name = if info_name.is_empty() {
            "download.bin".to_string()
        } else {
            sanitize_rel_component(&info_name)
        };
        Some((info_name, false, vec![single_name]))
    }
}

fn extract_magnet_dn(uri: &str) -> Option<String> {
    let parsed = url::Url::parse(uri).ok()?;
    for (k, v) in parsed.query_pairs() {
        if k.eq_ignore_ascii_case("dn") {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn extract_bencode_info_slice(buf: &[u8]) -> Option<&[u8]> {
    if buf.first().copied()? != b'd' {
        return None;
    }
    let mut pos = 1usize;
    while pos < buf.len() && buf[pos] != b'e' {
        let key = match parse_bencode_val(buf, &mut pos, 1)? {
            BencodeVal::Bytes(b) => b,
            _ => return None,
        };
        let val_start = pos;
        parse_bencode_val(buf, &mut pos, 1)?;
        let val_end = pos;
        if key == b"info" {
            return Some(&buf[val_start..val_end]);
        }
    }
    None
}

fn extract_source_torrent_filename(source_uri: &str) -> Option<String> {
    let trimmed = source_uri.trim();
    if trimmed.is_empty() || trimmed.to_ascii_lowercase().starts_with("magnet:") {
        return None;
    }
    if let Ok(parsed) = url::Url::parse(trimmed) {
        if let Some(seg) = parsed.path_segments().and_then(|s| s.last()) {
            let clean = seg.trim();
            if clean.to_ascii_lowercase().ends_with(".torrent") {
                return Some(clean.to_ascii_lowercase());
            }
        }
    }
    let p = Path::new(trimmed);
    let fname = p.file_name()?.to_string_lossy().to_string();
    if fname.to_ascii_lowercase().ends_with(".torrent") {
        Some(fname.to_ascii_lowercase())
    } else {
        None
    }
}

fn snapshot_existing_torrent_files(dirs: &[&PathBuf]) -> std::collections::HashSet<PathBuf> {
    let mut set = std::collections::HashSet::new();
    for dir in dirs {
        if let Ok(entries) = std::fs::read_dir(dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.extension()
                    .and_then(|e| e.to_str())
                    .map(|e| {
                        e.eq_ignore_ascii_case("torrent") || e.eq_ignore_ascii_case("aria2")
                    })
                    .unwrap_or(false)
                {
                    set.insert(p);
                }
            }
        }
    }
    set
}

fn cleanup_completed_torrent_files(
    resolved_dir: &Path,
    task_save_dir: &Path,
    parent_dir: &Path,
    meta_cache_dir: &Path,
    retained_torrent_file: &Path,
    dir_torrent_file: Option<&PathBuf>,
    parent_torrent_file: Option<&PathBuf>,
    cached_meta_file: Option<&PathBuf>,
    initial_bytes: Option<&[u8]>,
    info_hash_hex: Option<&str>,
    source_uri: &str,
    pre_existing_torrents: &std::collections::HashSet<PathBuf>,
) {
    // 1. Ensure the retained <TorrentName>.torrent inside resolved_dir exists before removing duplicate <infoHash>.torrent
    if !retained_torrent_file.exists() {
        if let Some(bytes) = initial_bytes {
            let _ = std::fs::write(retained_torrent_file, bytes);
        } else if let Some(dt) = dir_torrent_file.filter(|p| p.exists()) {
            let _ = std::fs::copy(dt, retained_torrent_file);
        } else if let Some(cm) = cached_meta_file.filter(|p| p.exists()) {
            let _ = std::fs::copy(cm, retained_torrent_file);
        }
    }

    if let Some(dt) = dir_torrent_file {
        if dt.as_path() != retained_torrent_file && retained_torrent_file.exists() {
            let _ = std::fs::remove_file(dt);
        }
    }
    if let Some(pt) = parent_torrent_file {
        if pt.as_path() != retained_torrent_file && pt.parent() != Some(resolved_dir) {
            let _ = std::fs::remove_file(pt);
        }
    }

    // 2. Load reference torrent bytes (either passed at start or saved by aria2c)
    let fallback_bytes = if initial_bytes.is_none() {
        cached_meta_file.and_then(|cm| std::fs::read(cm).ok())
    } else {
        None
    };
    let ref_bytes_opt = initial_bytes.or(fallback_bytes.as_deref());
    let ref_info_slice = ref_bytes_opt.and_then(extract_bencode_info_slice);
    let src_torrent_name = extract_source_torrent_filename(source_uri);
    let target_hash_torrent = info_hash_hex.map(|h| format!("{}.torrent", h.to_ascii_lowercase()));

    // 3. Collect unique user-facing download folders (never meta_cache_dir)
    let mut candidate_dirs: Vec<PathBuf> = Vec::new();
    let mut push_unique_dir = |p: PathBuf| {
        if p != meta_cache_dir && !candidate_dirs.iter().any(|x| x == &p) {
            candidate_dirs.push(p);
        }
    };
    push_unique_dir(resolved_dir.to_path_buf());
    push_unique_dir(task_save_dir.to_path_buf());
    push_unique_dir(parent_dir.to_path_buf());
    if let Some(grand) = parent_dir.parent() {
        push_unique_dir(grand.to_path_buf());
    }
    if let Ok(profile) = std::env::var("USERPROFILE") {
        let dl = PathBuf::from(profile).join("Downloads");
        if dl.exists() {
            push_unique_dir(dl);
        }
    } else if let Ok(home) = std::env::var("HOME") {
        let dl = PathBuf::from(home).join("Downloads");
        if dl.exists() {
            push_unique_dir(dl);
        }
    }

    let in_task_dirs = |dir: &Path| dir == resolved_dir || dir == task_save_dir || dir == parent_dir;

    for dir in &candidate_dirs {
        let Ok(entries) = std::fs::read_dir(dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let p = entry.path();
            if !p.is_file() {
                continue;
            }
            let Some(fname) = p.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            let fname_lower = fname.to_ascii_lowercase();

            if fname_lower.ends_with(".aria2") && in_task_dirs(dir) {
                let hash_aria2 = info_hash_hex
                    .map(|h| fname_lower == format!("{}.aria2", h.to_ascii_lowercase()))
                    .unwrap_or(false);
                let retained_stem_aria2 = retained_torrent_file
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .map(|s| {
                        let stem_low = s.to_ascii_lowercase();
                        fname_lower == format!("{}.aria2", stem_low)
                            || fname_lower.starts_with(&format!("{}.", stem_low))
                    })
                    .unwrap_or(false);
                let dir_own_aria2 =
                    dir == resolved_dir && !pre_existing_torrents.contains(&p);
                if hash_aria2 || retained_stem_aria2 || dir_own_aria2 {
                    let _ = std::fs::remove_file(&p);
                }
                continue;
            }

            if !fname_lower.ends_with(".torrent") {
                continue;
            }

            // Never delete the retained .torrent metadata file inside this task's subfolder
            if p.as_path() == retained_torrent_file {
                continue;
            }

            // Inside resolved_dir, only remove duplicate <infoHash>.torrent if retained_torrent_file exists
            if dir.as_path() == resolved_dir {
                if let Some(ref th) = target_hash_torrent {
                    if &fname_lower == th && retained_torrent_file.exists() {
                        let _ = std::fs::remove_file(&p);
                    }
                }
                continue;
            }

            let mut should_delete = false;
            if let Some(ref th) = target_hash_torrent {
                if &fname_lower == th {
                    should_delete = true;
                }
            }
            if !should_delete && dir.as_path() == parent_dir {
                if let Some(ref stn) = src_torrent_name {
                    if &fname_lower == stn {
                        should_delete = true;
                    }
                }
            }
            if !should_delete {
                if let Some(ref_slice) = ref_info_slice {
                    if std::fs::metadata(&p).map(|m| m.len() <= 16 * 1024 * 1024).unwrap_or(false) {
                        if let Ok(cand_bytes) = std::fs::read(&p) {
                            if extract_bencode_info_slice(&cand_bytes) == Some(ref_slice) {
                                should_delete = true;
                            }
                        }
                    }
                }
            }

            if should_delete {
                let _ = std::fs::remove_file(&p);
            }
        }
    }
}

fn parse_torrent_total_bytes(bytes: &[u8], selected_indexes: Option<&[usize]>) -> u64 {
    let mut pos = 0usize;
    let Some(root) = parse_bencode_val(bytes, &mut pos, 0) else {
        return 0;
    };
    let BencodeVal::Dict(root_entries) = root else {
        return 0;
    };
    let Some((_, BencodeVal::Dict(info_entries))) =
        root_entries.into_iter().find(|(k, _)| *k == b"info")
    else {
        return 0;
    };
    let selected_set: Option<HashSet<usize>> = selected_indexes
        .filter(|s| !s.is_empty())
        .map(|s| s.iter().copied().collect());
    for (k, v) in &info_entries {
        if *k == b"length" {
            if let BencodeVal::Int(n) = v {
                return (*n).max(0) as u64;
            }
        }
        if *k == b"files" {
            if let BencodeVal::List(items) = v {
                let mut sum: u64 = 0;
                for (idx0, item) in items.iter().enumerate() {
                    let idx1 = idx0 + 1;
                    if let Some(ref set) = selected_set {
                        if !set.contains(&idx1) {
                            continue;
                        }
                    }
                    if let BencodeVal::Dict(fields) = item {
                        if let Some((_, BencodeVal::Int(n))) =
                            fields.iter().find(|(fk, _)| *fk == b"length")
                        {
                            sum = sum.saturating_add((*n).max(0) as u64);
                        }
                    }
                }
                return sum;
            }
        }
    }
    0
}

pub async fn start_torrent_download_cmd(
    app: AppHandle,
    state: Arc<AppState>,
    params: StartTorrentParams,
) -> Value {
    if crate::blocklist::is_blocked_adult_url(&params.source_uri, None) {
        return json!({
            "ok": false,
            "engine": "blocked",
            "error": crate::blocklist::BLOCKED_ADULT_ERROR
        });
    }
    // Atomically reserve task_id before spawning to prevent duplicate aria2c processes on double-click
    let (stop_tx, mut stop_rx) = watch::channel(false);
    let rpc_port_opt = crate::aria2_rpc::pick_ephemeral_port();
    let rpc_secret = if rpc_port_opt.is_some() {
        crate::aria2_rpc::generate_rpc_secret()
    } else {
        String::new()
    };
    let t_ctrl = Arc::new(TorrentCtrl {
        child_pid: AtomicU32::new(0),
        stop_tx,
        rpc_port: AtomicU16::new(rpc_port_opt.unwrap_or(0)),
        rpc_secret: Mutex::new(rpc_secret.clone()),
    });
    if let Ok(mut g) = state.torrent_processes.lock() {
        if g.contains_key(&params.task_id) {
            return json!({ "ok": true, "alreadyRunning": true, "engine": "aria2c" });
        }
        g.insert(params.task_id.clone(), t_ctrl.clone());
    }
    let release_slot = |st: &Arc<AppState>, tid: &str, mine: &Arc<TorrentCtrl>| {
        if let Ok(mut g) = st.torrent_processes.lock() {
            if let Some(cur) = g.get(tid) {
                if Arc::ptr_eq(cur, mine) {
                    g.remove(tid);
                }
            }
        }
    };

    let aria_bin = match resolve_bundled_binary(&app, "aria2c") {
        Ok(p) => p,
        Err(err) => {
            release_slot(&state, &params.task_id, &t_ctrl);
            return json!({
                "ok": false,
                "engine": "fallback",
                "error": err
            });
        }
    };

    let task_save_dir = PathBuf::from(&params.save_dir);
    let parent_dir = params
        .parent_dir
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            task_save_dir
                .parent()
                .map(|p| p.to_path_buf())
                .unwrap_or_else(|| task_save_dir.clone())
        });

    let app_data = app.path().app_data_dir().unwrap_or_else(|_| std::env::temp_dir());
    let meta_cache_dir = app_data.join("torrent-meta");
    let _ = std::fs::create_dir_all(&meta_cache_dir);

    let info_hash_hex = extract_magnet_info_hash_hex(&params.source_uri);
    let cached_meta_file = info_hash_hex
        .as_ref()
        .map(|h| meta_cache_dir.join(format!("{}.torrent", h)));

    let magnet_dn = extract_magnet_dn(&params.source_uri);
    let folder_name = sanitize_torrent_folder_name(
        params
            .torrent_name
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or(magnet_dn.as_deref())
            .or_else(|| {
                task_save_dir
                    .file_name()
                    .and_then(|n| n.to_str())
                    .filter(|n| !n.eq_ignore_ascii_case("Torrent"))
            })
            .or(info_hash_hex.as_deref())
            .unwrap_or("torrent_download"),
    );

    // Always route into dedicated subfolder <BaseDownloadDir>/Torrent/<Sanitized_Torrent_Task_Name>/
    let resolved_dir = if task_save_dir == parent_dir
        || task_save_dir
            .file_name()
            .and_then(|n| n.to_str())
            .map(|n| n.eq_ignore_ascii_case("Torrent") || n.to_ascii_lowercase().ends_with(".torrent"))
            .unwrap_or(false)
    {
        parent_dir.join(&folder_name)
    } else {
        task_save_dir.clone()
    };
    let _ = std::fs::create_dir_all(&resolved_dir);

    let dir_torrent_file = info_hash_hex
        .as_ref()
        .map(|h| resolved_dir.join(format!("{}.torrent", h)));
    let parent_torrent_file = info_hash_hex
        .as_ref()
        .map(|h| parent_dir.join(format!("{}.torrent", h)));
    let retained_torrent_file = resolved_dir.join(format!("{}.torrent", folder_name));

    let mut input_arg = params.source_uri.clone();
    let mut input_from_local_file = false;
    let mut torrent_bytes_opt: Option<Vec<u8>> = None;

    if let Some(ref b64) = params.torrent_base64 {
        if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(b64) {
            if let Some(ref cm) = cached_meta_file {
                let _ = std::fs::write(cm, &bytes);
                input_arg = cm.to_string_lossy().to_string();
                input_from_local_file = true;
            } else {
                let safe_id: String = params
                    .task_id
                    .chars()
                    .map(|c| {
                        if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                            c
                        } else {
                            '_'
                        }
                    })
                    .collect();
                let tmp_t = meta_cache_dir.join(format!("{}.torrent", safe_id));
                let _ = std::fs::write(&tmp_t, &bytes);
                input_arg = tmp_t.to_string_lossy().to_string();
                input_from_local_file = true;
            }
            torrent_bytes_opt = Some(bytes);
        }
    } else if let Some(ref cm) = cached_meta_file {
        if cm.exists() && std::fs::metadata(cm).map(|m| m.len() > 0).unwrap_or(false) {
            if let Ok(bytes) = std::fs::read(cm) {
                torrent_bytes_opt = Some(bytes);
            }
            input_arg = cm.to_string_lossy().to_string();
            input_from_local_file = true;
        } else if let Some(dt) = dir_torrent_file.as_ref().or(parent_torrent_file.as_ref()) {
            if dt.exists() && std::fs::metadata(dt).map(|m| m.len() > 0).unwrap_or(false) {
                let _ = std::fs::copy(dt, cm);
                if let Ok(bytes) = std::fs::read(cm) {
                    torrent_bytes_opt = Some(bytes);
                }
                input_arg = cm.to_string_lossy().to_string();
                input_from_local_file = true;
            }
        }
    } else {
        let local_pb = PathBuf::from(params.source_uri.trim());
        if local_pb.is_file()
            && local_pb
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("torrent"))
                .unwrap_or(false)
            && std::fs::metadata(&local_pb)
                .map(|m| m.len() <= 16 * 1024 * 1024)
                .unwrap_or(false)
        {
            if let Ok(bytes) = std::fs::read(&local_pb) {
                torrent_bytes_opt = Some(bytes);
            }
        }
    }

    if let Some(ref bytes) = torrent_bytes_opt {
        if !retained_torrent_file.exists() {
            let _ = std::fs::write(&retained_torrent_file, bytes);
        }
    }

    let layout = torrent_bytes_opt.as_deref().and_then(parse_torrent_layout);
    if resolved_dir != parent_dir {
        if let Some(ref h) = info_hash_hex {
            let aria_name = format!("{}.aria2", h);
            let old_aria = parent_dir.join(&aria_name);
            let new_aria = resolved_dir.join(&aria_name);
            if old_aria.exists() && !new_aria.exists() {
                let _ = std::fs::copy(&old_aria, &new_aria);
            }
        }
    }

    let expected_total_bytes = torrent_bytes_opt
        .as_deref()
        .map(|b| parse_torrent_total_bytes(b, params.selected_file_indexes.as_deref()))
        .unwrap_or(0);
    if expected_total_bytes > 0 {
        if let Err(disk_msg) =
            crate::diagnostics::check_free_disk_space(&resolved_dir, expected_total_bytes)
        {
            release_slot(&state, &params.task_id, &t_ctrl);
            return json!({
                "ok": false,
                "engine": "disk",
                "error": disk_msg
            });
        }
    }

    let seed_after_complete = params.seed_after_complete.unwrap_or(false);
    // Sequential torrent download defaults to ON per user preference
    let sequential_mode = params.sequential.unwrap_or(true);
    let dht_file_path = meta_cache_dir.join("dht.dat");
    let mut args = vec![
        if seed_after_complete {
            "--seed-ratio=1.0".into()
        } else {
            "--seed-time=0".into()
        },
        "--summary-interval=1".into(),
        "--show-console-readout=true".into(),
        "--truncate-console-readout=false".into(),
        "--console-log-level=warn".into(),
        "--human-readable=true".into(),
        "--auto-file-renaming=false".into(),
        "--follow-torrent=true".into(),
        "--continue=true".into(),
        "--file-allocation=none".into(),
        "--enable-dht=true".into(),
        "--dht-entry-point=router.bittorrent.com:6881".into(),
        "--dht-file-path".into(),
        dht_file_path.to_string_lossy().to_string(),
        "--listen-port=6881-6999".into(),
        "--dht-listen-port=6881-6999".into(),
        "--bt-enable-lpd=true".into(),
        "--enable-peer-exchange=true".into(),
        "--bt-max-peers=120".into(),
        "--bt-request-peer-speed-limit=20M".into(),
        "--max-connection-per-server=16".into(),
        "--split=16".into(),
        "--min-split-size=1M".into(),
        "--disk-cache=64M".into(),
        "--bt-tracker-connect-timeout=10".into(),
        "--bt-tracker-timeout=10".into(),
        "--dir".into(),
        resolved_dir.to_string_lossy().to_string(),
    ];
    if let Some(port) = rpc_port_opt {
        args.push("--enable-rpc=true".into());
        args.push("--rpc-listen-all=false".into());
        args.push(format!("--rpc-listen-port={}", port));
        args.push(format!("--rpc-secret={}", rpc_secret));
    }
    // aria2c only supports binding to one network adapter via --interface (no multi-NIC striping).
    if let Some(primary_ip) = params
        .bound_interface_ips
        .as_ref()
        .and_then(|list| list.iter().find(|ip| ip.parse::<IpAddr>().is_ok()))
    {
        args.push(format!("--interface={}", primary_ip.trim()));
        crate::diagnostics::log_event(
            "INFO",
            "torrent",
            &format!(
                "Task {} binding aria2c to primary interface {} (single-NIC limit; totalBytes={})",
                params.task_id,
                primary_ip.trim(),
                expected_total_bytes
            ),
        );
    } else {
        crate::diagnostics::log_event(
            "INFO",
            "torrent",
            &format!(
                "Task {} starting aria2c (sequential={}, expectedBytes={}, rpcPort={})",
                params.task_id,
                sequential_mode,
                expected_total_bytes,
                rpc_port_opt.unwrap_or(0)
            ),
        );
    }
    if !input_from_local_file {
        args.push("--bt-save-metadata=true".into());
    }

    if sequential_mode {
        args.push("--bt-prioritize-piece=head,tail".into());
    }
    if let Some(up_cap) = params.upload_limit_kbps.filter(|&v| v > 0) {
        args.push("--max-upload-limit".into());
        args.push(format!("{}K", up_cap));
    }

    if let Some((_, true, ref rel_files)) = layout {
        let mut arg_chars: usize = args.iter().map(|s| s.len() + 3).sum();
        for (idx0, rel_path) in rel_files.iter().enumerate() {
            let entry = format!("--index-out={}={}", idx0 + 1, rel_path);
            if arg_chars + entry.len() + 3 > 20_000 {
                break;
            }
            arg_chars += entry.len() + 3;
            args.push(entry);
        }
    }

    if let Some(ref idxs) = params.selected_file_indexes {
        let joined = idxs
            .iter()
            .filter(|&&i| i > 0)
            .map(|i| i.to_string())
            .collect::<Vec<_>>()
            .join(",");
        if !joined.is_empty() {
            args.push(format!("--select-file={}", joined));
            args.push("--bt-remove-unselected-file=true".into());
        }
    }

    let task_cap = params.bandwidth_limit_kbps.unwrap_or(0);
    let global_cap = state.global_bandwidth_limit_kbps.load(Ordering::Relaxed);
    let effective_cap = match (task_cap > 0, global_cap > 0) {
        (true, true) => task_cap.min(global_cap),
        _ => task_cap.max(global_cap),
    };
    if effective_cap > 0 {
        args.push("--max-download-limit".into());
        args.push(format!("{}K", effective_cap));
    }
    if let Ok(cfg) = state.proxy_config.lock() {
        if let Some(proxy_url) = get_proxy_url(&cfg) {
            let low = proxy_url.to_ascii_lowercase();
            // aria2c only supports HTTP/HTTPS proxies for --all-proxy, never SOCKS5
            if low.starts_with("http://") || low.starts_with("https://") {
                args.push("--all-proxy".into());
                args.push(proxy_url);
            }
        }
    }
    if !input_from_local_file {
        let trimmed_input = input_arg.trim().to_string();
        if trimmed_input.is_empty() || trimmed_input.starts_with('-') {
            release_slot(&state, &params.task_id, &t_ctrl);
            return json!({
                "ok": false,
                "engine": "invalid",
                "error": "Invalid torrent source URI"
            });
        }
        let lower_input = trimmed_input.to_ascii_lowercase();
        if lower_input.starts_with("magnet:") {
            if info_hash_hex.is_none() {
                release_slot(&state, &params.task_id, &t_ctrl);
                return json!({
                    "ok": false,
                    "engine": "invalid",
                    "error": "Invalid magnet infoHash"
                });
            }
        } else if lower_input.starts_with("http://") || lower_input.starts_with("https://") {
            if resolve_safe_target(&trimmed_input, None).await.is_err() {
                release_slot(&state, &params.task_id, &t_ctrl);
                return json!({
                    "ok": false,
                    "engine": "blocked",
                    "error": "Blocked or invalid torrent source URL"
                });
            }
        } else {
            let pb = PathBuf::from(&trimmed_input);
            let is_torrent_ext = pb
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("torrent"))
                .unwrap_or(false);
            if !is_torrent_ext || !pb.is_file() {
                release_slot(&state, &params.task_id, &t_ctrl);
                return json!({
                    "ok": false,
                    "engine": "invalid",
                    "error": "Unsupported torrent source URI"
                });
            }
        }
        input_arg = trimmed_input;
    }
    args.push("--".into());
    args.push(input_arg);

    let mut cmd = Command::new(&aria_bin);
    cmd.args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_tokio_cmd_window(&mut cmd);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            release_slot(&state, &params.task_id, &t_ctrl);
            return json!({
                "ok": false,
                "engine": "fallback",
                "error": e.to_string()
            })
        }
    };

    let pid = child.id().unwrap_or(0);
    t_ctrl.child_pid.store(pid, Ordering::Release);

    let pre_existing_torrents =
        snapshot_existing_torrent_files(&[&resolved_dir, &task_save_dir, &parent_dir]);

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let stderr_tail: Arc<Mutex<VecDeque<String>>> = Arc::new(Mutex::new(VecDeque::with_capacity(12)));
    let app_c = app.clone();
    let state_c = state.clone();
    let tid = params.task_id.clone();
    let resolved_dir_c = resolved_dir.clone();
    let task_save_dir_c = task_save_dir.clone();
    let parent_dir_c = parent_dir.clone();
    let meta_cache_dir_c = meta_cache_dir.clone();
    let retained_torrent_file_c = retained_torrent_file.clone();
    let dir_torrent_file_c = dir_torrent_file.clone();
    let parent_torrent_file_c = parent_torrent_file.clone();
    let cached_meta_file_c = cached_meta_file.clone();
    let torrent_bytes_c = torrent_bytes_opt.clone();
    let info_hash_c = info_hash_hex.clone();
    let source_uri_c = params.source_uri.clone();
    let t_ctrl_c = t_ctrl.clone();

    tokio::spawn(async move {
        let err_tail_r = stderr_tail.clone();
        let err_task = tokio::spawn(async move {
            let Some(err_stream) = stderr else { return };
            let mut lines = BufReader::new(err_stream).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let t = line.trim();
                if !t.is_empty() {
                    if let Ok(mut tail) = err_tail_r.lock() {
                        if tail.len() >= 10 {
                            tail.pop_front();
                        }
                        tail.push_back(t.to_string());
                    }
                }
            }
        });

        let rpc_active = Arc::new(AtomicBool::new(false));
        let (rpc_stop_tx, mut rpc_stop_rx) = watch::channel(false);
        let rpc_task = tokio::spawn({
            let app_r = app_c.clone();
            let tid_r = tid.clone();
            let dt_r = dir_torrent_file.clone();
            let cm_r = cached_meta_file.clone();
            let rf_r = retained_torrent_file.clone();
            let rpc_active_r = rpc_active.clone();
            let rpc_secret_r = rpc_secret.clone();
            async move {
                let Some(port) = rpc_port_opt else { return };
                let Some(rpc) = crate::aria2_rpc::Aria2RpcClient::from_port_secret(port, rpc_secret_r)
                else {
                    return;
                };
                let mut speed_win = SpeedEtaWindow::new();
                let mut tick = tokio::time::interval(Duration::from_millis(1000));
                loop {
                    tokio::select! {
                        _ = tick.tick() => {
                            copy_torrent_meta_if_ready(dt_r.as_ref(), cm_r.as_ref(), Some(&rf_r));
                            let active = rpc.tell_active().await;
                            let Ok(active_list) = active else {
                                continue;
                            };
                            let waiting_list = rpc.tell_waiting(0, 16).await.unwrap_or_default();
                            let stopped_list = rpc.tell_stopped(0, 16).await.unwrap_or_default();
                            let Some(st) = crate::aria2_rpc::pick_primary_torrent_status(
                                &active_list,
                                &waiting_list,
                                &stopped_list,
                            ) else {
                                continue;
                            };
                            rpc_active_r.store(true, Ordering::Release);
                            let remaining = st.total_length.saturating_sub(st.completed_length);
                            let (speed_bps, eta_seconds) =
                                speed_win.push(st.download_speed, remaining, 0);
                            let share_ratio = if st.completed_length > 0 {
                                (st.upload_length as f64) / (st.completed_length as f64)
                            } else {
                                0.0
                            };
                            let files_json = crate::aria2_rpc::files_to_json(&st.files);
                            let _ = app_r.emit(
                                "torrent:progress",
                                json!({
                                    "taskId": tid_r,
                                    "downloadedBytes": st.completed_length,
                                    "totalBytes": st.total_length,
                                    "speedBps": speed_bps,
                                    "etaSeconds": eta_seconds,
                                    "peersCount": st.connections,
                                    "seedsCount": st.num_seeders,
                                    "uploadSpeedBps": st.upload_speed,
                                    "uploadedBytes": st.upload_length,
                                    "shareRatio": share_ratio,
                                    "files": files_json,
                                }),
                            );
                        }
                        _ = rpc_stop_rx.changed() => break,
                    }
                }
            }
        });

        let out_task = tokio::spawn({
            let app_o = app_c.clone();
            let tid_o = tid.clone();
            let dt_o = dir_torrent_file.clone();
            let cm_o = cached_meta_file.clone();
            let rf_o = retained_torrent_file.clone();
            let rpc_active_o = rpc_active.clone();
            async move {
                let Some(out) = stdout else { return };
                let mut lines = BufReader::new(out).lines();
                let re_dl = Regex::new(
                    r"(?i)([\d.]+)(B|KiB|MiB|GiB|TiB|KB|MB|GB|TB)/([\d.]+)(B|KiB|MiB|GiB|TiB|KB|MB|GB|TB)",
                )
                .ok();
                let re_spd = Regex::new(r"(?i)DL:([\d.]+)(B|KiB|MiB|GiB|TiB|KB|MB|GB|TB)").ok();
                let re_up = Regex::new(r"(?i)UP:([\d.]+)(B|KiB|MiB|GiB|TiB|KB|MB|GB|TB)").ok();
                let re_up_total = Regex::new(r"(?i)UP:[\d.]+(?:B|KiB|MiB|GiB|TiB|KB|MB|GB|TB)\(([\d.]+)(B|KiB|MiB|GiB|TiB|KB|MB|GB|TB)\)").ok();
                let re_cn = Regex::new(r"(?i)CN:(\d+)").ok();
                let re_sd = Regex::new(r"(?i)SD:(\d+)").ok();
                let mut speed_win = SpeedEtaWindow::new();
                let mut last_dl_bytes: u64 = 0;
                let mut last_tot_bytes: u64 = 0;
                let mut uploaded_bytes: u64 = 0;
                let mut last_up_tick = Instant::now();

                while let Ok(Some(line)) = lines.next_line().await {
                    copy_torrent_meta_if_ready(dt_o.as_ref(), cm_o.as_ref(), Some(&rf_o));
                    if rpc_active_o.load(Ordering::Acquire) {
                        continue;
                    }
                    let dl_cap = re_dl.as_ref().and_then(|r| r.captures(&line));
                    let is_seed_line = dl_cap.is_none() && line.contains("SEED(");
                    if dl_cap.is_some() || is_seed_line {
                        if let Some(c) = dl_cap {
                            let dl_v = c.get(1).and_then(|m| m.as_str().parse::<f64>().ok()).unwrap_or(0.0);
                            let dl_u = c.get(2).map(|m| m.as_str()).unwrap_or("B");
                            let tot_v = c.get(3).and_then(|m| m.as_str().parse::<f64>().ok()).unwrap_or(0.0);
                            let tot_u = c.get(4).map(|m| m.as_str()).unwrap_or("B");
                            last_dl_bytes = (dl_v * parse_unit_mult(dl_u)).round() as u64;
                            last_tot_bytes = (tot_v * parse_unit_mult(tot_u)).round() as u64;
                        } else if last_tot_bytes > 0 {
                            last_dl_bytes = last_tot_bytes;
                        }

                        let raw_speed_bps = re_spd
                            .as_ref()
                            .and_then(|r| r.captures(&line))
                            .map(|sc| {
                                let sv = sc.get(1).and_then(|m| m.as_str().parse::<f64>().ok()).unwrap_or(0.0);
                                let su = sc.get(2).map(|m| m.as_str()).unwrap_or("B");
                                (sv * parse_unit_mult(su)).round() as u64
                            })
                            .unwrap_or(0);
                        let remaining = last_tot_bytes.saturating_sub(last_dl_bytes);
                        let (speed_bps, eta_seconds) = speed_win.push(raw_speed_bps, remaining, 0);

                        let upload_speed_bps = re_up
                            .as_ref()
                            .and_then(|r| r.captures(&line))
                            .map(|uc| {
                                let uv = uc.get(1).and_then(|m| m.as_str().parse::<f64>().ok()).unwrap_or(0.0);
                                let uu = uc.get(2).map(|m| m.as_str()).unwrap_or("B");
                                (uv * parse_unit_mult(uu)).round() as u64
                            })
                            .unwrap_or(0);

                        if let Some(utc) = re_up_total.as_ref().and_then(|r| r.captures(&line)) {
                            let uv = utc.get(1).and_then(|m| m.as_str().parse::<f64>().ok()).unwrap_or(0.0);
                            let uu = utc.get(2).map(|m| m.as_str()).unwrap_or("B");
                            let reported_up = (uv * parse_unit_mult(uu)).round() as u64;
                            uploaded_bytes = uploaded_bytes.max(reported_up);
                            last_up_tick = Instant::now();
                        } else {
                            let dt = last_up_tick.elapsed().as_secs_f64().clamp(0.0, 5.0);
                            last_up_tick = Instant::now();
                            uploaded_bytes = uploaded_bytes
                                .saturating_add(((upload_speed_bps as f64) * dt).round() as u64);
                        }

                        let peers = re_cn
                            .as_ref()
                            .and_then(|r| r.captures(&line))
                            .and_then(|cc| cc.get(1))
                            .and_then(|m| m.as_str().parse::<u64>().ok())
                            .unwrap_or(0);
                        let seeds = re_sd
                            .as_ref()
                            .and_then(|r| r.captures(&line))
                            .and_then(|sc| sc.get(1))
                            .and_then(|m| m.as_str().parse::<u64>().ok())
                            .unwrap_or(0);
                        let share_ratio = if last_dl_bytes > 0 {
                            (uploaded_bytes as f64) / (last_dl_bytes as f64)
                        } else {
                            0.0
                        };

                        let _ = app_o.emit(
                            "torrent:progress",
                            json!({
                                "taskId": tid_o,
                                "downloadedBytes": last_dl_bytes,
                                "totalBytes": last_tot_bytes,
                                "speedBps": speed_bps,
                                "etaSeconds": eta_seconds,
                                "peersCount": peers,
                                "seedsCount": seeds,
                                "uploadSpeedBps": upload_speed_bps,
                                "uploadedBytes": uploaded_bytes,
                                "shareRatio": share_ratio,
                            }),
                        );
                    }
                }
            }
        });

        let code_res = tokio::select! {
            st = child.wait() => Some(st),
            _ = stop_rx.changed() => {
                // Request graceful RPC pause + shutdown so aria2c flushes its .aria2 resume file
                if let Some(port) = rpc_port_opt {
                    if let Some(rpc) = crate::aria2_rpc::Aria2RpcClient::from_port_secret(port, rpc_secret.clone()) {
                        rpc.pause_all().await;
                        rpc.shutdown().await;
                    }
                }
                let exited = tokio::time::timeout(Duration::from_millis(1800), child.wait()).await;
                if exited.is_err() {
                    if let Some(p) = child.id() {
                        kill_process_tree(p);
                    }
                    let _ = child.kill().await;
                }
                None
            }
        };
        let _ = rpc_stop_tx.send(true);
        let _ = rpc_task.await;
        let _ = out_task.await;
        let _ = err_task.await;
        copy_torrent_meta_if_ready(
            dir_torrent_file_c.as_ref(),
            cached_meta_file_c.as_ref(),
            Some(&retained_torrent_file_c),
        );
        if let Ok(mut g) = state_c.torrent_processes.lock() {
            if let Some(cur) = g.get(&tid) {
                if Arc::ptr_eq(cur, &t_ctrl_c) {
                    g.remove(&tid);
                }
            }
        }

        if let Some(st) = code_res {
            let code = st.map(|s| s.code().unwrap_or(-1)).unwrap_or(-1);
            if code == 0 {
                let rd = resolved_dir_c.clone();
                let tsd = task_save_dir_c.clone();
                let pd = parent_dir_c.clone();
                let mcd = meta_cache_dir_c.clone();
                let rtf = retained_torrent_file_c.clone();
                let dtf = dir_torrent_file_c.clone();
                let ptf = parent_torrent_file_c.clone();
                let cmf = cached_meta_file_c.clone();
                let tbytes = torrent_bytes_c.clone();
                let ih = info_hash_c.clone();
                let su = source_uri_c.clone();
                let pet = pre_existing_torrents.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    cleanup_completed_torrent_files(
                        &rd,
                        &tsd,
                        &pd,
                        &mcd,
                        &rtf,
                        dtf.as_ref(),
                        ptf.as_ref(),
                        cmf.as_ref(),
                        tbytes.as_deref(),
                        ih.as_deref(),
                        &su,
                        &pet,
                    );
                })
                .await;
            }
            let err_detail = if code == 0 {
                crate::diagnostics::log_event(
                    "INFO",
                    "torrent",
                    &format!("Task {} completed successfully", tid),
                );
                Value::Null
            } else {
                let tail_str = stderr_tail
                    .lock()
                    .ok()
                    .map(|t| t.iter().cloned().collect::<Vec<_>>().join(" | "))
                    .unwrap_or_default();
                let msg = if tail_str.is_empty() {
                    format!("aria2c exited with code {}", code)
                } else {
                    format!("aria2c exited with code {}: {}", code, tail_str)
                };
                crate::diagnostics::log_event(
                    "ERROR",
                    "torrent",
                    &format!("Task {} failed: {}", tid, msg),
                );
                json!(msg)
            };
            let _ = app_c.emit(
                "torrent:progress",
                json!({
                    "taskId": tid,
                    "done": code == 0,
                    "error": err_detail,
                }),
            );
        }
    });

    json!({ "ok": true, "engine": "aria2c" })
}

pub fn stop_torrent_download_cmd(state: &Arc<AppState>, task_id: &str) -> bool {
    let ctrl_opt = state
        .torrent_processes
        .lock()
        .ok()
        .and_then(|mut g| g.remove(task_id));
    if let Some(ctrl) = ctrl_opt {
        let _ = ctrl.stop_tx.send(true);
        // If RPC is not configured, kill immediately; otherwise the torrent task flushes via RPC first.
        if ctrl.rpc_port.load(Ordering::Relaxed) == 0 {
            let pid = ctrl.child_pid.load(Ordering::Relaxed);
            if pid != 0 {
                kill_process_tree(pid);
            }
        }
        return true;
    }
    false
}

pub async fn torrent_fetch_metadata_cmd(
    app: AppHandle,
    state: Arc<AppState>,
    source_uri: String,
) -> Value {
    let trimmed = source_uri.trim().to_string();
    if trimmed.is_empty() {
        return json!({ "ok": false, "error": "Empty torrent URI" });
    }
    if crate::blocklist::is_blocked_adult_url(&trimmed, None) {
        return json!({ "ok": false, "error": crate::blocklist::BLOCKED_ADULT_ERROR });
    }

    // 1. Direct HTTP/HTTPS .torrent URL download
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        let proxy_cfg = state
            .proxy_config
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let mut headers = build_headers(None, None, None);
        let mut current = trimmed.clone();
        for hop in 0..=5 {
            if crate::blocklist::is_blocked_adult_url(&current, None) {
                return json!({ "ok": false, "error": crate::blocklist::BLOCKED_ADULT_ERROR });
            }
            let Ok((parsed, addr)) = resolve_safe_target(&current, None).await else {
                return json!({ "ok": false, "error": "Invalid torrent URL" });
            };
            let host = parsed.host_str().unwrap_or("");
            let Ok(client) = build_http_client(&proxy_cfg, None, Some((host, addr))) else {
                return json!({ "ok": false, "error": "Failed to create HTTP client" });
            };
            let Ok(Ok(resp)) = tokio::time::timeout(
                Duration::from_secs(15),
                client.request(Method::GET, parsed.clone()).headers(headers.clone()).send(),
            )
            .await
            else {
                return json!({ "ok": false, "error": "Failed to fetch .torrent file" });
            };
            let status = resp.status().as_u16();
            if is_redirect_status(status) && hop < 5 {
                if let Some(loc) = resp.headers().get(LOCATION).and_then(|v| v.to_str().ok()) {
                    if let Ok(next) = parsed.join(loc) {
                        if !is_same_http_origin(&parsed, &next) {
                            strip_sensitive_redirect_headers(&mut headers);
                        }
                        current = next.to_string();
                        continue;
                    }
                }
            }
            if !(200..300).contains(&status) {
                return json!({ "ok": false, "error": format!("HTTP {}", status) });
            }
            if let Ok(bytes) = resp.bytes().await {
                if bytes.len() <= 16 * 1024 * 1024 && bytes.starts_with(b"d") {
                    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
                    return json!({ "ok": true, "torrentBase64": b64 });
                }
            }
            return json!({ "ok": false, "error": "Invalid .torrent response payload" });
        }
        return json!({ "ok": false, "error": "Too many redirects" });
    }

    // 2. Magnet URI metadata fetch via aria2c (with local torrent-meta disk cache)
    let Some(info_hash_hex) = extract_magnet_info_hash_hex(&trimmed) else {
        return json!({ "ok": false, "error": "Invalid magnet infoHash" });
    };

    let app_data = app.path().app_data_dir().unwrap_or_else(|_| std::env::temp_dir());
    let meta_cache_dir = app_data.join("torrent-meta");
    let _ = tokio::fs::create_dir_all(&meta_cache_dir).await;
    let cached_meta_file = meta_cache_dir.join(format!("{}.torrent", info_hash_hex));
    let dht_file_path = meta_cache_dir.join("dht.dat");

    if let Ok(bytes) = tokio::fs::read(&cached_meta_file).await {
        if bytes.starts_with(b"d") {
            return json!({
                "ok": true,
                "infoHash": info_hash_hex,
                "torrentBase64": base64::engine::general_purpose::STANDARD.encode(&bytes),
            });
        }
    }

    let aria_bin = match resolve_bundled_binary(&app, "aria2c") {
        Ok(p) => p,
        Err(err) => {
            return json!({ "ok": false, "error": err });
        }
    };

    let mut args = vec![
        "--bt-metadata-only=true".into(),
        "--bt-save-metadata=true".into(),
        "--bt-stop-timeout=45".into(),
        "--console-log-level=warn".into(),
        "--enable-dht=true".into(),
        "--dht-entry-point=router.bittorrent.com:6881".into(),
        "--dht-file-path".into(),
        dht_file_path.to_string_lossy().to_string(),
        "--listen-port=6881-6999".into(),
        "--dht-listen-port=6881-6999".into(),
        "--bt-enable-lpd=true".into(),
        "--enable-peer-exchange=true".into(),
        "--seed-time=0".into(),
        "--dir".into(),
        meta_cache_dir.to_string_lossy().to_string(),
    ];
    if let Ok(cfg) = state.proxy_config.lock() {
        if let Some(proxy_url) = get_proxy_url(&cfg) {
            let low = proxy_url.to_ascii_lowercase();
            // aria2c only supports HTTP/HTTPS proxies for --all-proxy, never SOCKS5
            if low.starts_with("http://") || low.starts_with("https://") {
                args.push("--all-proxy".into());
                args.push(proxy_url);
            }
        }
    }
    if trimmed.starts_with('-') {
        return json!({ "ok": false, "error": "Invalid magnet URI" });
    }
    args.push("--".into());
    args.push(trimmed);

    let mut cmd = Command::new(&aria_bin);
    cmd.args(&args)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    hide_tokio_cmd_window(&mut cmd);

    let out_res = tokio::time::timeout(Duration::from_secs(50), cmd.output()).await;

    if let Ok(bytes) = tokio::fs::read(&cached_meta_file).await {
        if bytes.starts_with(b"d") {
            return json!({
                "ok": true,
                "infoHash": info_hash_hex,
                "torrentBase64": base64::engine::general_purpose::STANDARD.encode(&bytes),
            });
        }
    }

    let err_hint = match out_res {
        Ok(Ok(out)) => {
            let s = String::from_utf8_lossy(&out.stderr);
            s.lines()
                .rev()
                .map(str::trim)
                .find(|l| !l.is_empty())
                .unwrap_or("")
                .to_string()
        }
        Ok(Err(e)) => e.to_string(),
        Err(_) => "Timed out waiting for DHT/peers (check firewall ports 6881-6999)".to_string(),
    };

    json!({
        "ok": false,
        "error": if err_hint.is_empty() {
            "Could not retrieve torrent file tree from peers/DHT yet".to_string()
        } else {
            format!("Could not retrieve torrent metadata: {}", err_hint)
        }
    })
}

pub fn parse_quality_height(quality: Option<&str>) -> Option<u64> {
    let raw = quality?.trim();
    let digits: String = raw.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        return None;
    }
    digits.parse::<u64>().ok().filter(|&h| h >= 144 && h <= 4320)
}

pub async fn download_external_subtitles(
    state: &AppState,
    params: &StartNativeDownloadParams,
    video_path: &Path,
) {
    if params.is_audio_only.unwrap_or(false)
        || crate::blocklist::is_blocked_adult_url(&params.url, params.referer.as_deref())
    {
        return;
    }
    let Some(urls) = params.subtitle_urls.as_ref() else {
        return;
    };
    if urls.is_empty() {
        return;
    }
    let Some(parent) = video_path.parent() else {
        return;
    };
    let stem = video_path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("video");
    let proxy_cfg = state
        .proxy_config
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();

    for (idx, sub_url) in urls.iter().take(12).enumerate() {
        let trimmed = clean_hdr(sub_url);
        if !(trimmed.starts_with("http://") || trimmed.starts_with("https://")) {
            continue;
        }
        if crate::blocklist::is_blocked_adult_url(&trimmed, params.referer.as_deref()) {
            continue;
        }
        let path_part = trimmed.split(&['?', '#'][..]).next().unwrap_or(&trimmed).to_lowercase();
        let ext = ["vtt", "srt", "ttml", "ass", "lrc"]
            .iter()
            .find(|e| path_part.ends_with(&format!(".{}", e)))
            .copied()
            .unwrap_or("vtt");
        let out_name = if urls.len() == 1 {
            format!("{}.{}", stem, ext)
        } else {
            format!("{}.sub{}.{}", stem, idx + 1, ext)
        };
        let out_path = parent.join(out_name);
        if out_path.exists() {
            continue;
        }

        let mut sub_headers = HeaderMap::new();
        if let Some(ref ua) = params.user_agent {
            let clean_ua = clean_hdr(ua);
            if !clean_ua.is_empty() {
                if let Ok(hv) = HeaderValue::from_str(&clean_ua) {
                    sub_headers.insert(USER_AGENT, hv);
                }
            }
        }
        if let Some(ref r) = params.referer {
            let clean_r = clean_hdr(r);
            if !clean_r.is_empty() {
                if let Ok(hv) = HeaderValue::from_str(&clean_r) {
                    sub_headers.insert(REFERER, hv);
                }
            }
        }
        if let Some(ref o) = params.origin {
            let clean_o = clean_hdr(o);
            if !clean_o.is_empty() {
                if let Ok(hv) = HeaderValue::from_str(&clean_o) {
                    sub_headers.insert(HeaderName::from_static("origin"), hv);
                }
            }
        }

        let mut current_url = trimmed;
        for hop in 0..=3 {
            if crate::blocklist::is_blocked_adult_url(&current_url, params.referer.as_deref()) {
                break;
            }
            let Ok((parsed, addr)) = resolve_safe_target(&current_url, None).await else {
                break;
            };
            let host = parsed.host_str().unwrap_or("");
            let Ok(client) = build_http_client(&proxy_cfg, None, Some((host, addr))) else {
                break;
            };
            let Ok(resp) = client
                .get(parsed.clone())
                .headers(sub_headers.clone())
                .timeout(Duration::from_secs(15))
                .send()
                .await
            else {
                break;
            };
            let status = resp.status().as_u16();
            if is_redirect_status(status) && hop < 3 {
                if let Some(loc) = resp.headers().get(LOCATION).and_then(|v| v.to_str().ok()) {
                    if let Ok(next) = parsed.join(loc) {
                        if !is_same_http_origin(&parsed, &next) {
                            strip_sensitive_redirect_headers(&mut sub_headers);
                        }
                        current_url = next.to_string();
                        continue;
                    }
                }
                break;
            }
            if resp.status().is_success() {
                if let Ok(bytes) = resp.bytes().await {
                    if !bytes.is_empty() && bytes.len() <= 10 * 1024 * 1024 {
                        let _ = std::fs::write(&out_path, &bytes);
                    }
                }
            }
            break;
        }
    }
}
