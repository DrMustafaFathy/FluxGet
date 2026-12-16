#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use futures_util::future::join_all;
use futures_util::StreamExt;
use reqwest::header::{ACCEPT, ACCEPT_RANGES, CONTENT_LENGTH, CONTENT_RANGE, RANGE};
use serde::Serialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::env;
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tokio::io::AsyncWriteExt;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const SETUP_VERSION: &str = env!("CARGO_PKG_VERSION");
const SFX_MAGIC: &[u8; 8] = b"FXGTPKG1";
const GITHUB_REPO: &str = "DrMustafaFathy/FluxGet";
const BUILD_PAYLOAD_TAG: Option<&str> = option_env!("FLUXGET_PAYLOAD_TAG");
const BUILD_PAYLOAD_ASSET: Option<&str> = option_env!("FLUXGET_PAYLOAD_ASSET");
const WEB_CONNECTIONS: usize = 8;
const UNINSTALL_REG_KEY: &str =
    r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\FluxGet";
const UNINSTALL_REG_KEY_HKLM: &str =
    r"HKLM\Software\Microsoft\Windows\CurrentVersion\Uninstall\FluxGet";
const PINNED_EXTENSION_ID: &str = "fnjdkdlomcibgjgomifipnhghfeohblf";
const FIREFOX_EXTENSION_ID: &str = "fluxget@fluxget.app";
const NATIVE_HOST_NAME: &str = "com.fluxget.bridge";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct InstallerInspectInfo {
    mode: String,
    new_version: String,
    existing_version: Option<String>,
    install_dir: String,
    running_pid_count: usize,
    has_payload: bool,
    is_evergreen: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LatestReleaseInfo {
    version: String,
    tag_name: String,
}

#[derive(Debug, Clone)]
struct ResolvedPayloadTarget {
    version: String,
    tag_name: String,
    url: String,
    sha256: Option<String>,
}

fn hidden_cmd(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

#[cfg(target_os = "windows")]
fn encode_ps_base64(script: &str) -> String {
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

fn is_protected_system_root(path: &Path) -> bool {
    if path.parent().is_none() {
        return true;
    }
    let norm = path
        .to_string_lossy()
        .trim_end_matches(['\\', '/'])
        .to_ascii_lowercase();
    if norm.is_empty() || norm.ends_with(':') {
        return true;
    }
    for env_key in [
        "SystemDrive",
        "SystemRoot",
        "WINDIR",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "ProgramData",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "HOME",
    ] {
        if let Ok(val) = env::var(env_key) {
            let v_norm = val.trim().trim_end_matches(['\\', '/']).to_ascii_lowercase();
            if !v_norm.is_empty() && norm == v_norm {
                return true;
            }
        }
    }
    matches!(
        norm.as_str(),
        "/" | "/usr" | "/bin" | "/sbin" | "/etc" | "/var" | "/home" | "/users" | "/applications" | r"c:\users"
    )
}

fn apply_installer_vibrancy(window: &WebviewWindow, dark: bool) {
    #[cfg(target_os = "windows")]
    {
        if window_vibrancy::apply_mica(window, Some(dark)).is_err() {
            let tint = if dark {
                Some((18, 20, 32, 178))
            } else {
                Some((245, 247, 255, 192))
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

/// Reads the trailing `[zip_len: u64 LE][FXGTPKG1: 8 bytes]` SFX footer if present.
/// Returns `Some((zip_start_offset, zip_len))`.
fn read_sfx_footer(exe_path: &Path) -> Option<(u64, u64)> {
    let mut file = File::open(exe_path).ok()?;
    let total_len = file.metadata().ok()?.len();
    if total_len < 16 {
        return None;
    }
    file.seek(SeekFrom::End(-16)).ok()?;
    let mut footer = [0u8; 16];
    file.read_exact(&mut footer).ok()?;
    if &footer[8..16] != SFX_MAGIC {
        return None;
    }
    let len_bytes: [u8; 8] = footer[0..8].try_into().ok()?;
    let zip_len = u64::from_le_bytes(len_bytes);
    if zip_len == 0 || zip_len + 16 > total_len {
        return None;
    }
    let zip_start = total_len - 16 - zip_len;
    Some((zip_start, zip_len))
}

#[cfg(target_os = "windows")]
fn query_reg_sz(key: &str, value_name: &str) -> Option<String> {
    let out = if value_name.is_empty() {
        hidden_cmd("reg.exe").args(["query", key, "/ve"]).output().ok()?
    } else {
        hidden_cmd("reg.exe")
            .args(["query", key, "/v", value_name])
            .output()
            .ok()?
    };
    if !out.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    for line in stdout.lines() {
        let trimmed = line.trim();
        let matches_name =
            value_name.is_empty() || trimmed.to_ascii_lowercase().contains(&value_name.to_ascii_lowercase());
        if matches_name {
            if let Some(pos) = trimmed.find("REG_SZ") {
                let val = trimmed[pos + "REG_SZ".len()..].trim();
                if !val.is_empty() {
                    return Some(val.to_string());
                }
            }
        }
    }
    None
}

#[cfg(not(target_os = "windows"))]
fn query_reg_sz(_key: &str, _value_name: &str) -> Option<String> {
    None
}

fn default_install_dir() -> PathBuf {
    if let Ok(local) = env::var("LOCALAPPDATA") {
        if !local.trim().is_empty() {
            return PathBuf::from(local).join("FluxGet");
        }
    }
    env::temp_dir().join("FluxGet")
}

fn detect_existing_installation() -> (Option<String>, PathBuf, bool) {
    let mut reg_dir: Option<PathBuf> = None;
    let mut reg_ver: Option<String> = None;

    for key in [UNINSTALL_REG_KEY, UNINSTALL_REG_KEY_HKLM] {
        if let Some(loc) = query_reg_sz(key, "InstallLocation") {
            let p = PathBuf::from(loc.trim().trim_matches('"'));
            if p.join("FluxGet.exe").exists() {
                reg_dir = Some(p);
                reg_ver = query_reg_sz(key, "DisplayVersion");
                break;
            }
        }
    }

    if let Some(dir) = reg_dir {
        return (reg_ver, dir, true);
    }

    let candidate_default = default_install_dir();
    if candidate_default.join("FluxGet.exe").exists() {
        return (None, candidate_default, true);
    }

    if let Ok(pf) = env::var("ProgramFiles") {
        let pf_dir = PathBuf::from(pf).join("FluxGet");
        if pf_dir.join("FluxGet.exe").exists() {
            return (None, pf_dir, true);
        }
    }

    (None, candidate_default, false)
}

fn count_running_fluxget() -> usize {
    #[cfg(target_os = "windows")]
    {
        if let Ok(out) = hidden_cmd("tasklist.exe")
            .args(["/FI", "IMAGENAME eq FluxGet.exe", "/NH"])
            .output()
        {
            let text = String::from_utf8_lossy(&out.stdout);
            return text
                .lines()
                .filter(|line| line.to_ascii_lowercase().contains("fluxget.exe"))
                .count();
        }
    }
    0
}

fn kill_running_fluxget() {
    #[cfg(target_os = "windows")]
    {
        for exe in ["FluxGet.exe", "yt-dlp.exe", "ffmpeg.exe", "deno.exe", "aria2c.exe"] {
            let _ = hidden_cmd("taskkill.exe")
                .args(["/IM", exe, "/F", "/T"])
                .output();
        }
    }
}

fn emit_progress(app: &AppHandle, pct: u32, step: &str, detail: &str) {
    let _ = app.emit(
        "installer:progress",
        json!({
            "pct": pct,
            "step": step,
            "detail": detail,
        }),
    );
}

#[tauri::command]
fn installer_set_theme(app: AppHandle, dark: bool) -> bool {
    if let Some(win) = app.get_webview_window("main") {
        apply_installer_vibrancy(&win, dark);
        return true;
    }
    false
}

#[tauri::command]
fn installer_inspect() -> InstallerInspectInfo {
    let args: Vec<String> = env::args().collect();
    let uninstall_flag = args.iter().any(|a| a.eq_ignore_ascii_case("--uninstall"));
    let explicit_dir = args
        .iter()
        .find_map(|a| a.strip_prefix("--dir="))
        .map(|s| PathBuf::from(s.trim().trim_matches('"')));

    let exe_path = env::current_exe().unwrap_or_default();
    let has_payload = read_sfx_footer(&exe_path).is_some();
    let is_uninstaller_name = exe_path
        .file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.to_ascii_lowercase().contains("uninstaller"))
        .unwrap_or(false);

    let (existing_version, detected_dir, exists_on_disk) = detect_existing_installation();
    let install_dir = explicit_dir.unwrap_or_else(|| {
        if (uninstall_flag || is_uninstaller_name) && !has_payload {
            exe_path
                .parent()
                .map(|p| p.to_path_buf())
                .unwrap_or(detected_dir)
        } else {
            detected_dir
        }
    });

    let mode = if uninstall_flag || (is_uninstaller_name && !has_payload) {
        "uninstall".to_string()
    } else if exists_on_disk {
        "update".to_string()
    } else {
        "install".to_string()
    };

    let is_pinned = BUILD_PAYLOAD_TAG
        .map(str::trim)
        .map(|s| !s.is_empty())
        .unwrap_or(false);

    InstallerInspectInfo {
        mode,
        new_version: SETUP_VERSION.to_string(),
        existing_version,
        install_dir: install_dir.to_string_lossy().to_string(),
        running_pid_count: count_running_fluxget(),
        has_payload,
        is_evergreen: !has_payload && !is_pinned && !is_uninstaller_name && !uninstall_flag,
    }
}

#[tauri::command]
async fn installer_check_latest() -> Result<LatestReleaseInfo, String> {
    let client = reqwest::Client::builder()
        .user_agent(format!("FluxGet-WebInstaller/{SETUP_VERSION}"))
        .connect_timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| format!("Failed to initialize HTTP client: {e}"))?;
    let target = resolve_payload_target(&client).await?;
    Ok(LatestReleaseInfo {
        version: target.version,
        tag_name: target.tag_name,
    })
}

#[tauri::command]
async fn installer_select_dir() -> Result<Option<String>, String> {
    let picked = tauri::async_runtime::spawn_blocking(|| {
        rfd::FileDialog::new()
            .set_title("Select FluxGet Install Location")
            .pick_folder()
            .map(|p| p.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(picked)
}

fn create_windows_shortcut(lnk_path: &Path, target_exe: &Path, work_dir: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        if let Some(parent) = lnk_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let esc = |p: &Path| p.to_string_lossy().replace('\'', "''");
        let ps_script = format!(
            "$ws = New-Object -ComObject WScript.Shell; \
             $s = $ws.CreateShortcut('{}'); \
             $s.TargetPath = '{}'; \
             $s.WorkingDirectory = '{}'; \
             $s.IconLocation = '{},0'; \
             $s.Description = 'FluxGet Smart Download Manager'; \
             $s.Save()",
            esc(lnk_path),
            esc(target_exe),
            esc(work_dir),
            esc(target_exe),
        );
        let out = hidden_cmd("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", &ps_script])
            .output()
            .map_err(|e| format!("Failed to invoke PowerShell: {e}"))?;
        if !out.status.success() {
            return Err(format!(
                "Shortcut error: {}",
                String::from_utf8_lossy(&out.stderr)
            ));
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (lnk_path, target_exe, work_dir);
    }
    Ok(())
}

fn write_uninstall_registry(install_dir: &Path, installed_version: &str) {
    #[cfg(target_os = "windows")]
    {
        let exe_str = install_dir.join("FluxGet.exe").to_string_lossy().to_string();
        let uninst_exe = install_dir
            .join("FluxGet-Uninstaller.exe")
            .to_string_lossy()
            .to_string();
        let uninst_cmd = format!("\"{}\" --uninstall", uninst_exe);
        let dir_str = install_dir.to_string_lossy().to_string();
        let version_clean = installed_version.trim().trim_start_matches(['v', 'V']);
        let display_ver = if version_clean.is_empty() {
            SETUP_VERSION
        } else {
            version_clean
        };

        let sz_entries: [(&str, &str); 7] = [
            ("DisplayName", "FluxGet"),
            ("DisplayVersion", display_ver),
            ("Publisher", "FluxGet"),
            ("InstallLocation", &dir_str),
            ("DisplayIcon", &exe_str),
            ("UninstallString", &uninst_cmd),
            ("URLInfoAbout", "https://github.com/DrMustafaFathy/FluxGet"),
        ];

        for (name, val) in sz_entries {
            let _ = hidden_cmd("reg.exe")
                .args(["add", UNINSTALL_REG_KEY, "/v", name, "/t", "REG_SZ", "/d", val, "/f"])
                .output();
        }
        for dword_name in ["NoModify", "NoRepair"] {
            let _ = hidden_cmd("reg.exe")
                .args([
                    "add",
                    UNINSTALL_REG_KEY,
                    "/v",
                    dword_name,
                    "/t",
                    "REG_DWORD",
                    "/d",
                    "1",
                    "/f",
                ])
                .output();
        }

        // Register FluxGet as magnet: URL protocol & .torrent handler
        let icon_val = format!("\"{}\",0", exe_str);
        let cmd_val = format!("\"{}\" \"%1\"", exe_str);
        let proto_entries: [(&str, Option<&str>, &str); 17] = [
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
            (r"HKCU\Software\FluxGet\Capabilities\URLAssociations", Some("magnet"), "FluxGet.Magnet"),
            (r"HKCU\Software\FluxGet\Capabilities\FileAssociations", Some(".torrent"), "FluxGet.Torrent"),
            (r"HKCU\Software\RegisteredApplications", Some("FluxGet"), r"Software\FluxGet\Capabilities"),
            (r"HKCU\Software\Classes\magnet", None, "URL:Magnet Protocol"),
            (r"HKCU\Software\Classes\magnet", Some("URL Protocol"), ""),
            (r"HKCU\Software\Classes\magnet\DefaultIcon", None, &icon_val),
            (r"HKCU\Software\Classes\magnet\shell\open\command", None, &cmd_val),
            (r"HKCU\Software\Classes\.torrent", None, "FluxGet.Torrent"),
        ];
        for (key, val_name, data) in proto_entries {
            match val_name {
                Some(vn) => {
                    let _ = hidden_cmd("reg.exe")
                        .args(["add", key, "/v", vn, "/t", "REG_SZ", "/d", data, "/f"])
                        .output();
                }
                None => {
                    let _ = hidden_cmd("reg.exe")
                        .args(["add", key, "/ve", "/t", "REG_SZ", "/d", data, "/f"])
                        .output();
                }
            }
        }
        let _ = hidden_cmd("reg.exe")
            .args([
                "delete",
                r"HKCU\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\magnet\UserChoice",
                "/f",
            ])
            .output();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (install_dir, installed_version);
    }
}

fn register_native_messaging_hosts_for_install(install_dir: &Path) {
    #[cfg(target_os = "windows")]
    {
        let Ok(appdata) = env::var("APPDATA") else {
            return;
        };
        if appdata.trim().is_empty() {
            return;
        }
        let config_dir = PathBuf::from(appdata).join("com.fluxget.app");
        let _ = fs::create_dir_all(&config_dir);

        let exe_str = install_dir.join("FluxGet.exe").to_string_lossy().to_string();
        let chromium_manifest = json!({
            "name": NATIVE_HOST_NAME,
            "description": "FluxGet Local Bridge Token Host",
            "path": exe_str,
            "type": "stdio",
            "allowed_origins": [format!("chrome-extension://{}/", PINNED_EXTENSION_ID)],
        });
        let firefox_manifest = json!({
            "name": NATIVE_HOST_NAME,
            "description": "FluxGet Local Bridge Token Host",
            "path": exe_str,
            "type": "stdio",
            "allowed_extensions": [FIREFOX_EXTENSION_ID],
        });

        let chrome_path = config_dir.join("com.fluxget.bridge.json");
        let firefox_path = config_dir.join("com.fluxget.bridge.firefox.json");
        if let Ok(raw) = serde_json::to_string_pretty(&chromium_manifest) {
            let _ = fs::write(&chrome_path, raw);
        }
        if let Ok(raw) = serde_json::to_string_pretty(&firefox_manifest) {
            let _ = fs::write(&firefox_path, raw);
        }

        let chrome_str = chrome_path.to_string_lossy().to_string();
        let firefox_str = firefox_path.to_string_lossy().to_string();
        for key in [
            r"HKCU\Software\Google\Chrome\NativeMessagingHosts\com.fluxget.bridge",
            r"HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.fluxget.bridge",
            r"HKCU\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\com.fluxget.bridge",
            r"HKCU\Software\Vivaldi\NativeMessagingHosts\com.fluxget.bridge",
        ] {
            let _ = hidden_cmd("reg.exe")
                .args(["add", key, "/ve", "/t", "REG_SZ", "/d", &chrome_str, "/f"])
                .output();
        }
        let _ = hidden_cmd("reg.exe")
            .args([
                "add",
                r"HKCU\Software\Mozilla\NativeMessagingHosts\com.fluxget.bridge",
                "/ve",
                "/t",
                "REG_SZ",
                "/d",
                &firefox_str,
                "/f",
            ])
            .output();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = install_dir;
    }
}

fn format_bytes(bytes: u64) -> String {
    const KB: f64 = 1024.0;
    const MB: f64 = 1024.0 * 1024.0;
    const GB: f64 = 1024.0 * 1024.0 * 1024.0;
    let b = bytes as f64;
    if b >= GB {
        format!("{:.2} GB", b / GB)
    } else if b >= MB {
        format!("{:.1} MB", b / MB)
    } else if b >= KB {
        format!("{:.0} KB", b / KB)
    } else {
        format!("{} B", bytes)
    }
}

fn format_speed(bytes_per_sec: f64) -> String {
    const KB: f64 = 1024.0;
    const MB: f64 = 1024.0 * 1024.0;
    if bytes_per_sec >= MB {
        format!("{:.1} MB/s", bytes_per_sec / MB)
    } else if bytes_per_sec >= KB {
        format!("{:.0} KB/s", bytes_per_sec / KB)
    } else {
        format!("{:.0} B/s", bytes_per_sec.max(0.0))
    }
}

fn is_trusted_github_url(raw: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(raw.trim()) else {
        return false;
    };
    if parsed.scheme() != "https" {
        return false;
    }
    matches!(
        parsed.host_str().map(|h| h.to_ascii_lowercase()).as_deref(),
        Some(
            "github.com"
                | "objects.githubusercontent.com"
                | "github-releases.githubusercontent.com"
                | "release-assets.githubusercontent.com"
        )
    )
}

fn parse_content_range_total(val: &str) -> Option<u64> {
    let (_, total_str) = val.rsplit_once('/')?;
    let trimmed = total_str.trim();
    if trimmed == "*" {
        return None;
    }
    trimmed.parse::<u64>().ok()
}

fn extract_sha256_digest(asset: &serde_json::Value) -> Option<String> {
    asset
        .get("digest")
        .and_then(|d| d.as_str())
        .and_then(|raw| {
            let cleaned = raw
                .trim()
                .strip_prefix("sha256:")
                .or_else(|| raw.trim().strip_prefix("SHA256:"))
                .unwrap_or(raw.trim())
                .trim()
                .to_ascii_lowercase();
            if cleaned.len() == 64 && cleaned.bytes().all(|b| b.is_ascii_hexdigit()) {
                Some(cleaned)
            } else {
                None
            }
        })
}

fn clean_version_from_tag(tag: &str) -> String {
    let trimmed = tag.trim().trim_start_matches(['v', 'V']);
    if trimmed.is_empty() {
        SETUP_VERSION.to_string()
    } else {
        trimmed.to_string()
    }
}

fn extract_version_from_payload_name(name: &str) -> Option<String> {
    let trimmed = name.trim();
    let lower = trimmed.to_ascii_lowercase();
    if let Some(rest) = lower.strip_prefix("fluxget-payload-v") {
        if let Some(ver) = rest.strip_suffix("-win64.zip") {
            let v = ver.trim();
            if !v.is_empty() {
                return Some(v.to_string());
            }
        }
    }
    None
}

async fn resolve_latest_tag_via_redirect(client: &reqwest::Client) -> Option<String> {
    let latest_web_url = format!("https://github.com/{GITHUB_REPO}/releases/latest");
    for use_head in [true, false] {
        let req = if use_head {
            client.head(&latest_web_url)
        } else {
            client.get(&latest_web_url)
        };
        if let Ok(resp) = req.timeout(Duration::from_secs(12)).send().await {
            let final_url = resp.url().clone();
            if is_trusted_github_url(final_url.as_str()) {
                if let Some((_, tag)) = final_url.path().rsplit_once("/releases/tag/") {
                    let clean = tag.trim().trim_matches('/');
                    if !clean.is_empty() {
                        return Some(clean.to_string());
                    }
                }
            }
        }
    }
    None
}

async fn resolve_payload_target(client: &reqwest::Client) -> Result<ResolvedPayloadTarget, String> {
    let pinned_tag = BUILD_PAYLOAD_TAG
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    let pinned_asset = BUILD_PAYLOAD_ASSET
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());

    let api_url = match &pinned_tag {
        Some(tag) => format!("https://api.github.com/repos/{GITHUB_REPO}/releases/tags/{tag}"),
        None => format!("https://api.github.com/repos/{GITHUB_REPO}/releases/latest"),
    };

    if let Ok(resp) = client
        .get(&api_url)
        .header(ACCEPT, "application/vnd.github+json")
        .timeout(Duration::from_secs(12))
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(body_bytes) = resp.bytes().await {
                if let Ok(release) = serde_json::from_slice::<serde_json::Value>(&body_bytes) {
                    let release_tag = release
                        .get("tag_name")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(|s| s.to_string())
                        .or_else(|| pinned_tag.clone())
                        .unwrap_or_else(|| format!("v{SETUP_VERSION}"));

                    if let Some(assets) = release.get("assets").and_then(|v| v.as_array()) {
                        let chosen = if let Some(ref pref) = pinned_asset {
                            assets.iter().find(|a| {
                                a.get("name")
                                    .and_then(|n| n.as_str())
                                    .map(|n| n.eq_ignore_ascii_case(pref))
                                    .unwrap_or(false)
                            })
                        } else {
                            let expected_name = format!(
                                "FluxGet-Payload-v{}-win64.zip",
                                clean_version_from_tag(&release_tag)
                            );
                            assets.iter().find(|a| {
                                a.get("name")
                                    .and_then(|n| n.as_str())
                                    .map(|n| n.eq_ignore_ascii_case(&expected_name))
                                    .unwrap_or(false)
                            })
                        }
                        .or_else(|| {
                            assets.iter().find(|a| {
                                a.get("name")
                                    .and_then(|n| n.as_str())
                                    .map(|n| {
                                        let lower = n.trim().to_ascii_lowercase();
                                        lower.starts_with("fluxget-payload-")
                                            && lower.ends_with(".zip")
                                    })
                                    .unwrap_or(false)
                            })
                        });

                        if let Some(asset) = chosen {
                            if let Some(dl_url) =
                                asset.get("browser_download_url").and_then(|u| u.as_str())
                            {
                                if is_trusted_github_url(dl_url) {
                                    let ver_from_asset = asset
                                        .get("name")
                                        .and_then(|n| n.as_str())
                                        .and_then(extract_version_from_payload_name);
                                    let version = ver_from_asset
                                        .unwrap_or_else(|| clean_version_from_tag(&release_tag));
                                    return Ok(ResolvedPayloadTarget {
                                        version,
                                        tag_name: release_tag,
                                        url: dl_url.to_string(),
                                        sha256: extract_sha256_digest(asset),
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Fallback (avoids GitHub API unauthenticated rate limits): follow /releases/latest HTML redirect
    let fallback_tag = if let Some(tag) = pinned_tag {
        tag
    } else {
        resolve_latest_tag_via_redirect(client)
            .await
            .ok_or_else(|| {
                "Could not reach GitHub Releases to check the latest FluxGet version.".to_string()
            })?
    };

    let clean_ver = clean_version_from_tag(&fallback_tag);
    let fallback_asset = pinned_asset
        .unwrap_or_else(|| format!("FluxGet-Payload-v{clean_ver}-win64.zip"));
    let fallback_url = format!(
        "https://github.com/{GITHUB_REPO}/releases/download/{fallback_tag}/{fallback_asset}"
    );

    Ok(ResolvedPayloadTarget {
        version: clean_ver,
        tag_name: fallback_tag,
        url: fallback_url,
        sha256: None,
    })
}

async fn probe_download(
    client: &reqwest::Client,
    url: &str,
) -> Result<(String, Option<u64>, bool), String> {
    let mut final_url = url.to_string();
    let mut total_len: Option<u64> = None;
    let mut supports_range = false;

    if let Ok(head_resp) = client.head(url).timeout(Duration::from_secs(20)).send().await {
        if head_resp.status().is_success() {
            let redirected = head_resp.url().to_string();
            if !is_trusted_github_url(&redirected) {
                return Err(format!(
                    "Refusing redirect to untrusted host: {}",
                    head_resp.url()
                ));
            }
            final_url = redirected;
            total_len = head_resp
                .headers()
                .get(CONTENT_LENGTH)
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.trim().parse::<u64>().ok())
                .or_else(|| head_resp.content_length());
            supports_range = head_resp
                .headers()
                .get(ACCEPT_RANGES)
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_ascii_lowercase().contains("bytes"))
                .unwrap_or(false);
        }
    }

    if total_len.is_none() || !supports_range {
        let probe_resp = client
            .get(&final_url)
            .header(RANGE, "bytes=0-0")
            .timeout(Duration::from_secs(20))
            .send()
            .await
            .map_err(|e| format!("Failed to reach FluxGet release server: {e}"))?;

        if !probe_resp.status().is_success()
            && probe_resp.status() != reqwest::StatusCode::PARTIAL_CONTENT
        {
            return Err(format!(
                "Release package request returned HTTP {}",
                probe_resp.status()
            ));
        }

        let probe_final = probe_resp.url().to_string();
        if !is_trusted_github_url(&probe_final) {
            return Err(format!(
                "Refusing redirect to untrusted host: {}",
                probe_resp.url()
            ));
        }
        final_url = probe_final;

        if probe_resp.status() == reqwest::StatusCode::PARTIAL_CONTENT {
            supports_range = true;
            if total_len.is_none() {
                total_len = probe_resp
                    .headers()
                    .get(CONTENT_RANGE)
                    .and_then(|v| v.to_str().ok())
                    .and_then(parse_content_range_total);
            }
        } else if total_len.is_none() {
            total_len = probe_resp
                .headers()
                .get(CONTENT_LENGTH)
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.trim().parse::<u64>().ok())
                .or_else(|| probe_resp.content_length());
        }
    }

    Ok((final_url, total_len, supports_range))
}

async fn download_segment_with_retry(
    client: reqwest::Client,
    url: String,
    start: u64,
    end: u64,
    part_path: PathBuf,
    downloaded: Arc<AtomicU64>,
    cancel_flag: Arc<AtomicBool>,
) -> Result<(), String> {
    let expected_len = end - start + 1;
    let range_header = format!("bytes={start}-{end}");
    let mut last_err = String::from("segment download failed");

    for attempt in 0..3 {
        if cancel_flag.load(Ordering::Relaxed) {
            return Err("Download cancelled".to_string());
        }
        if attempt > 0 {
            tokio::time::sleep(Duration::from_millis(450 * attempt as u64)).await;
        }

        let mut seg_written: u64 = 0;
        let res: Result<(), String> = async {
            let resp = client
                .get(&url)
                .header(RANGE, &range_header)
                .timeout(Duration::from_secs(120))
                .send()
                .await
                .map_err(|e| format!("Connection error: {e}"))?;

            if resp.status() != reqwest::StatusCode::PARTIAL_CONTENT {
                return Err(format!("Unexpected HTTP status {} for range", resp.status()));
            }

            let file = tokio::fs::File::create(&part_path)
                .await
                .map_err(|e| format!("Temp file error: {e}"))?;
            let mut writer = tokio::io::BufWriter::with_capacity(262_144, file);
            let mut stream = resp.bytes_stream();

            while let Some(chunk_res) = stream.next().await {
                if cancel_flag.load(Ordering::Relaxed) {
                    return Err("Download cancelled".to_string());
                }
                let chunk = chunk_res.map_err(|e| format!("Stream read error: {e}"))?;
                let len = chunk.len() as u64;
                writer
                    .write_all(&chunk)
                    .await
                    .map_err(|e| format!("Disk write error: {e}"))?;
                seg_written += len;
                downloaded.fetch_add(len, Ordering::Relaxed);
            }

            writer
                .flush()
                .await
                .map_err(|e| format!("Disk flush error: {e}"))?;

            if seg_written != expected_len {
                return Err(format!(
                    "Incomplete segment: expected {expected_len} bytes, got {seg_written}"
                ));
            }
            Ok(())
        }
        .await;

        match res {
            Ok(()) => return Ok(()),
            Err(e) => {
                if seg_written > 0 {
                    downloaded.fetch_sub(seg_written, Ordering::Relaxed);
                }
                last_err = e;
            }
        }
    }

    cancel_flag.store(true, Ordering::Relaxed);
    Err(last_err)
}

async fn download_payload_multi_segment(app: &AppHandle, dest_zip: &Path) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .user_agent(format!("FluxGet-WebInstaller/{SETUP_VERSION}"))
        .connect_timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| format!("Failed to initialize HTTP client: {e}"))?;

    emit_progress(app, 6, "downloading", "");
    let target = resolve_payload_target(&client).await?;
    let resolved_version = target.version;
    let initial_url = target.url;
    let expected_sha256 = target.sha256;
    let (final_url, total_opt, supports_range) = probe_download(&client, &initial_url).await?;

    let total_size = total_opt.unwrap_or(0);
    let use_multi = supports_range && total_size >= 2 * 1024 * 1024;
    let conn_count = if use_multi { WEB_CONNECTIONS } else { 1 };

    let downloaded = Arc::new(AtomicU64::new(0));
    let done_flag = Arc::new(AtomicBool::new(false));
    let cancel_flag = Arc::new(AtomicBool::new(false));

    let app_ticker = app.clone();
    let dl_ticker = Arc::clone(&downloaded);
    let done_ticker = Arc::clone(&done_flag);
    let ticker_handle = tokio::spawn(async move {
        let mut last_bytes: u64 = 0;
        let mut last_tick = Instant::now();
        let mut smoothed_speed: f64 = 0.0;

        while !done_ticker.load(Ordering::Relaxed) {
            tokio::time::sleep(Duration::from_millis(160)).await;
            if done_ticker.load(Ordering::Relaxed) {
                break;
            }

            let cur = dl_ticker.load(Ordering::Relaxed);
            let dt = last_tick.elapsed().as_secs_f64().max(0.05);
            let delta = cur.saturating_sub(last_bytes);
            let inst_speed = delta as f64 / dt;
            smoothed_speed = if smoothed_speed <= 0.0 {
                inst_speed
            } else {
                smoothed_speed * 0.65 + inst_speed * 0.35
            };
            last_bytes = cur;
            last_tick = Instant::now();

            let (pct, detail) = if total_size > 0 {
                let capped = cur.min(total_size);
                let pct = 6 + ((capped * 58) / total_size) as u32;
                let detail = format!(
                    "{} / {} · {} ({}x)",
                    format_bytes(capped),
                    format_bytes(total_size),
                    format_speed(smoothed_speed),
                    conn_count
                );
                (pct, detail)
            } else {
                (
                    24,
                    format!("{} · {}", format_bytes(cur), format_speed(smoothed_speed)),
                )
            };
            emit_progress(&app_ticker, pct, "downloading", &detail);
        }
    });

    let download_result: Result<(), String> = if use_multi {
        let pid = std::process::id();
        let tmp_dir = env::temp_dir();
        let chunk_size = total_size / WEB_CONNECTIONS as u64;
        let mut part_paths = Vec::with_capacity(WEB_CONNECTIONS);
        let mut handles = Vec::with_capacity(WEB_CONNECTIONS);

        for idx in 0..WEB_CONNECTIONS {
            let start = idx as u64 * chunk_size;
            let end = if idx + 1 == WEB_CONNECTIONS {
                total_size - 1
            } else {
                (idx as u64 + 1) * chunk_size - 1
            };
            let part_path = tmp_dir.join(format!("fluxget-setup-{pid}-part-{idx}.tmp"));
            part_paths.push(part_path.clone());

            handles.push(tokio::spawn(download_segment_with_retry(
                client.clone(),
                final_url.clone(),
                start,
                end,
                part_path,
                Arc::clone(&downloaded),
                Arc::clone(&cancel_flag),
            )));
        }

        let results = join_all(handles).await;
        done_flag.store(true, Ordering::Relaxed);
        let _ = ticker_handle.await;

        let mut first_err: Option<String> = None;
        for r in results {
            match r {
                Ok(Ok(())) => {}
                Ok(Err(e)) => {
                    if first_err.is_none() {
                        first_err = Some(e);
                    }
                }
                Err(join_err) => {
                    if first_err.is_none() {
                        first_err = Some(join_err.to_string());
                    }
                }
            }
        }

        if let Some(err) = first_err {
            for p in &part_paths {
                let _ = fs::remove_file(p);
            }
            Err(err)
        } else {
            let dest_owned = dest_zip.to_path_buf();
            let parts_owned = part_paths.clone();
            let merge_res = tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
                let mut out = File::create(&dest_owned).map_err(|e| e.to_string())?;
                for part in &parts_owned {
                    {
                        let mut src = File::open(part).map_err(|e| e.to_string())?;
                        io::copy(&mut src, &mut out).map_err(|e| e.to_string())?;
                    }
                    let _ = fs::remove_file(part);
                }
                out.flush().map_err(|e| e.to_string())?;
                Ok(())
            })
            .await
            .map_err(|e| e.to_string())?;

            for p in &part_paths {
                let _ = fs::remove_file(p);
            }
            merge_res
        }
    } else {
        let single_res: Result<(), String> = async {
            let resp = client
                .get(&final_url)
                .timeout(Duration::from_secs(300))
                .send()
                .await
                .map_err(|e| format!("Download request failed: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!("Download returned HTTP {}", resp.status()));
            }
            let file = tokio::fs::File::create(dest_zip)
                .await
                .map_err(|e| format!("Temp file error: {e}"))?;
            let mut writer = tokio::io::BufWriter::with_capacity(262_144, file);
            let mut stream = resp.bytes_stream();
            while let Some(chunk_res) = stream.next().await {
                let chunk = chunk_res.map_err(|e| format!("Stream read error: {e}"))?;
                let len = chunk.len() as u64;
                writer
                    .write_all(&chunk)
                    .await
                    .map_err(|e| format!("Disk write error: {e}"))?;
                downloaded.fetch_add(len, Ordering::Relaxed);
            }
            writer
                .flush()
                .await
                .map_err(|e| format!("Disk flush error: {e}"))?;
            Ok(())
        }
        .await;

        done_flag.store(true, Ordering::Relaxed);
        let _ = ticker_handle.await;
        single_res
    };

    if let Err(e) = download_result {
        let _ = fs::remove_file(dest_zip);
        return Err(e);
    }

    emit_progress(app, 65, "verifying", "SHA-256 & ZIP");
    let dest_verify = dest_zip.to_path_buf();
    let verify_res = tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        if let Some(expected_hex) = expected_sha256 {
            let mut f = File::open(&dest_verify).map_err(|e| e.to_string())?;
            let mut hasher = Sha256::new();
            let mut buf = vec![0u8; 262_144];
            loop {
                let n = f.read(&mut buf).map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                hasher.update(&buf[..n]);
            }
            let actual_hex = hex::encode(hasher.finalize());
            if !actual_hex.eq_ignore_ascii_case(&expected_hex) {
                return Err(format!(
                    "Downloaded package checksum mismatch (expected {expected_hex}, got {actual_hex})"
                ));
            }
        }

        let zip_file = File::open(&dest_verify).map_err(|e| e.to_string())?;
        let _archive =
            zip::ZipArchive::new(zip_file).map_err(|e| format!("Invalid package ZIP: {e}"))?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?;

    if let Err(e) = verify_res {
        let _ = fs::remove_file(dest_zip);
        return Err(e);
    }

    Ok(resolved_version)
}

fn write_first_launch_language_pref(app_language: Option<&str>) {
    let Some(lang_raw) = app_language else {
        return;
    };
    let lang = lang_raw.trim().to_ascii_lowercase();
    if lang != "ar" && lang != "en" {
        return;
    }
    #[cfg(target_os = "windows")]
    let cfg_dir = env::var("APPDATA")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(|s| PathBuf::from(s).join("com.fluxget.app"))
        .unwrap_or_else(|| env::temp_dir().join("com.fluxget.app"));
    #[cfg(not(target_os = "windows"))]
    let cfg_dir = env::temp_dir().join("com.fluxget.app");

    // Never override language if an existing user database already stores AppSettings.
    let store_path = cfg_dir.join("fluxget_local_store.json");
    if store_path.is_file() {
        if let Ok(raw) = fs::read_to_string(&store_path) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                if val
                    .get("AppSettings")
                    .and_then(|v| v.as_array())
                    .map(|arr| !arr.is_empty())
                    .unwrap_or(false)
                {
                    return;
                }
            }
        }
    }

    let _ = fs::create_dir_all(&cfg_dir);
    let pref_path = cfg_dir.join("installer_prefs.json");
    let _ = fs::write(
        pref_path,
        json!({ "language": lang }).to_string(),
    );
}

#[tauri::command]
async fn installer_run(
    app: AppHandle,
    install_dir: String,
    create_desktop_shortcut: bool,
    create_start_menu_shortcut: bool,
    app_language: Option<String>,
) -> Result<String, String> {
    let target_dir = PathBuf::from(install_dir.trim());
    if target_dir.as_os_str().is_empty() {
        return Err("Install directory cannot be empty".to_string());
    }
    let chosen_app_language = app_language;

    let exe_path = env::current_exe().map_err(|e| format!("current_exe failed: {e}"))?;
    let sfx_footer = read_sfx_footer(&exe_path);
    let temp_zip = env::temp_dir().join(format!("fluxget-setup-{}.zip", std::process::id()));

    let is_web_mode = sfx_footer.is_none();
    let installed_version = if is_web_mode {
        download_payload_multi_segment(&app, &temp_zip).await?
    } else {
        SETUP_VERSION.to_string()
    };

    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let res: Result<String, String> = (|| {
            let stop_pct = if is_web_mode { 67 } else { 10 };
            emit_progress(&app_clone, stop_pct, "stopping", "FluxGet.exe");
            kill_running_fluxget();
            std::thread::sleep(std::time::Duration::from_millis(450));

            fs::create_dir_all(&target_dir)
                .map_err(|e| format!("Failed to create target directory: {e}"))?;

            let uninstaller_copy_len = if let Some((zip_start, zip_len)) = sfx_footer {
                emit_progress(&app_clone, 20, "extracting", "FluxGet package...");
                let mut src = File::open(&exe_path).map_err(|e| e.to_string())?;
                src.seek(SeekFrom::Start(zip_start))
                    .map_err(|e| e.to_string())?;
                let mut tmp = File::create(&temp_zip).map_err(|e| e.to_string())?;
                let mut remaining = zip_len;
                let mut buf = vec![0u8; 262_144];
                while remaining > 0 {
                    let to_read = (remaining as usize).min(buf.len());
                    let n = src.read(&mut buf[..to_read]).map_err(|e| e.to_string())?;
                    if n == 0 {
                        break;
                    }
                    tmp.write_all(&buf[..n]).map_err(|e| e.to_string())?;
                    remaining -= n as u64;
                }
                tmp.flush().map_err(|e| e.to_string())?;
                zip_start
            } else {
                emit_progress(&app_clone, 70, "extracting", "FluxGet package...");
                fs::metadata(&exe_path).map(|m| m.len()).unwrap_or(0)
            };

            let (base_extract, extract_span) = if is_web_mode { (70, 18) } else { (24, 54) };
            {
                let zip_file = File::open(&temp_zip).map_err(|e| e.to_string())?;
                let mut archive = zip::ZipArchive::new(zip_file)
                    .map_err(|e| format!("Invalid package ZIP: {e}"))?;
                let total = archive.len().max(1);

                for i in 0..archive.len() {
                    let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
                    let Some(rel) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
                        continue;
                    };
                    let out_path = target_dir.join(&rel);
                    if entry.is_dir() {
                        fs::create_dir_all(&out_path).map_err(|e| e.to_string())?;
                    } else {
                        if let Some(parent) = out_path.parent() {
                            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                        }
                        let mut out_file = File::create(&out_path)
                            .map_err(|e| format!("Failed writing {}: {e}", rel.display()))?;
                        io::copy(&mut entry, &mut out_file).map_err(|e| e.to_string())?;
                    }

                    if i % 3 == 0 || i + 1 == total {
                        let pct = base_extract + ((i + 1) * extract_span / total) as u32;
                        let name_str = rel.to_string_lossy().to_string();
                        emit_progress(&app_clone, pct, "extracting", &name_str);
                    }
                }
            }

            emit_progress(
                &app_clone,
                if is_web_mode { 90 } else { 82 },
                "uninstaller",
                "FluxGet-Uninstaller.exe",
            );
            let uninst_dest = target_dir.join("FluxGet-Uninstaller.exe");
            if exe_path != uninst_dest {
                let mut src = File::open(&exe_path).map_err(|e| e.to_string())?;
                let mut dst = File::create(&uninst_dest).map_err(|e| e.to_string())?;
                let mut remaining = uninstaller_copy_len;
                let mut buf = vec![0u8; 262_144];
                while remaining > 0 {
                    let to_read = (remaining as usize).min(buf.len());
                    let n = src.read(&mut buf[..to_read]).map_err(|e| e.to_string())?;
                    if n == 0 {
                        break;
                    }
                    dst.write_all(&buf[..n]).map_err(|e| e.to_string())?;
                    remaining -= n as u64;
                }
                dst.flush().map_err(|e| e.to_string())?;
            }

            emit_progress(
                &app_clone,
                if is_web_mode { 94 } else { 90 },
                "shortcuts",
                "FluxGet.lnk",
            );
            let main_exe = target_dir.join("FluxGet.exe");
            if create_start_menu_shortcut {
                if let Ok(appdata) = env::var("APPDATA") {
                    let start_lnk = PathBuf::from(appdata)
                        .join("Microsoft")
                        .join("Windows")
                        .join("Start Menu")
                        .join("Programs")
                        .join("FluxGet.lnk");
                    let _ = create_windows_shortcut(&start_lnk, &main_exe, &target_dir);
                }
            }
            if create_desktop_shortcut {
                if let Ok(profile) = env::var("USERPROFILE") {
                    let desktop_lnk = PathBuf::from(profile)
                        .join("Desktop")
                        .join("FluxGet.lnk");
                    let _ = create_windows_shortcut(&desktop_lnk, &main_exe, &target_dir);
                }
            }

            emit_progress(
                &app_clone,
                if is_web_mode { 97 } else { 96 },
                "registry",
                &format!("FluxGet v{}", installed_version),
            );
            write_uninstall_registry(&target_dir, &installed_version);
            register_native_messaging_hosts_for_install(&target_dir);
            write_first_launch_language_pref(chosen_app_language.as_deref());

            emit_progress(&app_clone, 100, "done", "");
            Ok(installed_version)
        })();

        let _ = fs::remove_file(&temp_zip);
        res
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn installer_uninstall(
    app: AppHandle,
    install_dir: String,
    remove_user_data: bool,
) -> Result<bool, String> {
    let target_dir = PathBuf::from(install_dir.trim());
    let canonical = fs::canonicalize(&target_dir)
        .map_err(|_| "Invalid installation directory".to_string())?;
    let canonical_clean = strip_verbatim_prefix(&canonical);
    if canonical_clean.parent().is_none() || is_protected_system_root(&canonical_clean) {
        return Err("Refusing to uninstall from a protected or root directory".to_string());
    }
    if !canonical.join("FluxGet.exe").is_file() {
        return Err("FluxGet.exe was not found in the specified installation directory".to_string());
    }

    let app_clone = app.clone();

    tauri::async_runtime::spawn_blocking(move || -> Result<bool, String> {
        emit_progress(&app_clone, 18, "stopping", "FluxGet.exe");
        kill_running_fluxget();
        std::thread::sleep(std::time::Duration::from_millis(450));

        emit_progress(&app_clone, 48, "cleaning", "Shortcuts & binaries...");
        if let Ok(profile) = env::var("USERPROFILE") {
            let _ = fs::remove_file(
                PathBuf::from(profile)
                    .join("Desktop")
                    .join("FluxGet.lnk"),
            );
        }
        if let Ok(appdata) = env::var("APPDATA") {
            let _ = fs::remove_file(
                PathBuf::from(&appdata)
                    .join("Microsoft")
                    .join("Windows")
                    .join("Start Menu")
                    .join("Programs")
                    .join("FluxGet.lnk"),
            );
            if remove_user_data {
                let _ = fs::remove_dir_all(PathBuf::from(&appdata).join("com.fluxget.app"));
                let _ = fs::remove_dir_all(PathBuf::from(&appdata).join("FluxGet"));
            } else {
                let cfg_dir = PathBuf::from(&appdata).join("com.fluxget.app");
                let _ = fs::remove_file(cfg_dir.join("com.fluxget.bridge.json"));
                let _ = fs::remove_file(cfg_dir.join("com.fluxget.bridge.firefox.json"));
            }
        }
        if remove_user_data {
            if let Ok(local) = env::var("LOCALAPPDATA") {
                let _ = fs::remove_dir_all(PathBuf::from(local).join("com.fluxget.app"));
            }
        }

        emit_progress(&app_clone, 76, "cleaning", &canonical_clean.to_string_lossy());
        let self_exe = env::current_exe()
            .ok()
            .and_then(|p| fs::canonicalize(&p).ok().or(Some(p)));
        if canonical.exists() {
            if let Ok(entries) = fs::read_dir(&canonical) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    let p_canon = fs::canonicalize(&p).unwrap_or_else(|_| p.clone());
                    if self_exe.as_ref().map(|s| s == &p_canon).unwrap_or(false) {
                        continue;
                    }
                    if p.is_dir() {
                        let _ = fs::remove_dir_all(&p);
                    } else {
                        let _ = fs::remove_file(&p);
                    }
                }
            }
        }

        #[cfg(target_os = "windows")]
        {
            emit_progress(&app_clone, 90, "registry", UNINSTALL_REG_KEY);
            let _ = hidden_cmd("reg.exe")
                .args(["delete", UNINSTALL_REG_KEY, "/f"])
                .output();
            for key in [
                r"HKCU\Software\FluxGet",
                r"HKCU\Software\Classes\FluxGet.Magnet",
                r"HKCU\Software\Classes\FluxGet.Torrent",
                r"HKCU\Software\Google\Chrome\NativeMessagingHosts\com.fluxget.bridge",
                r"HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.fluxget.bridge",
                r"HKCU\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\com.fluxget.bridge",
                r"HKCU\Software\Vivaldi\NativeMessagingHosts\com.fluxget.bridge",
                r"HKCU\Software\Mozilla\NativeMessagingHosts\com.fluxget.bridge",
            ] {
                let _ = hidden_cmd("reg.exe").args(["delete", key, "/f"]).output();
            }
            let _ = hidden_cmd("reg.exe")
                .args(["delete", r"HKCU\Software\RegisteredApplications", "/v", "FluxGet", "/f"])
                .output();
            if query_reg_sz(r"HKCU\Software\Classes\magnet\shell\open\command", "")
                .map(|v| v.to_ascii_lowercase().contains("fluxget"))
                .unwrap_or(false)
            {
                let _ = hidden_cmd("reg.exe")
                    .args(["delete", r"HKCU\Software\Classes\magnet", "/f"])
                    .output();
            }

            // Schedule cleanup of the running uninstaller binary & empty install folder on exit
            if canonical.exists() {
                let ps_path = canonical_clean.to_string_lossy().replace('\'', "''");
                let ps_script = format!(
                    "Start-Sleep -Seconds 2; if (Test-Path -LiteralPath '{}') {{ Remove-Item -LiteralPath '{}' -Recurse -Force -ErrorAction SilentlyContinue }}",
                    ps_path, ps_path
                );
                let encoded = encode_ps_base64(&ps_script);
                let _ = hidden_cmd("powershell.exe")
                    .current_dir(env::temp_dir())
                    .args(["-NoProfile", "-WindowStyle", "Hidden", "-EncodedCommand", &encoded])
                    .spawn();
            }
        }

        emit_progress(&app_clone, 100, "done", "");
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn installer_launch_app(install_dir: String) -> Result<bool, String> {
    let exe = PathBuf::from(install_dir.trim()).join("FluxGet.exe");
    if !exe.exists() {
        return Err(format!("FluxGet.exe not found at {}", exe.display()));
    }
    Command::new(&exe)
        .current_dir(exe.parent().unwrap_or_else(|| Path::new(".")))
        .spawn()
        .map_err(|e| format!("Failed to launch FluxGet: {e}"))?;
    Ok(true)
}

#[tauri::command]
fn installer_quit(app: AppHandle) {
    app.exit(0);
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            if let Some(win) = app.get_webview_window("main") {
                apply_installer_vibrancy(&win, true);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            installer_inspect,
            installer_check_latest,
            installer_set_theme,
            installer_select_dir,
            installer_run,
            installer_uninstall,
            installer_launch_app,
            installer_quit,
        ])
        .run(tauri::generate_context!())
        .expect("error while running FluxGet Setup");
}
