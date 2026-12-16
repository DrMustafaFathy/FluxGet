#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use serde_json::json;
use std::env;
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const SETUP_VERSION: &str = env!("CARGO_PKG_VERSION");
const SFX_MAGIC: &[u8; 8] = b"FXGTPKG1";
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

    InstallerInspectInfo {
        mode,
        new_version: SETUP_VERSION.to_string(),
        existing_version,
        install_dir: install_dir.to_string_lossy().to_string(),
        running_pid_count: count_running_fluxget(),
        has_payload,
    }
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

fn write_uninstall_registry(install_dir: &Path) {
    #[cfg(target_os = "windows")]
    {
        let exe_str = install_dir.join("FluxGet.exe").to_string_lossy().to_string();
        let uninst_exe = install_dir
            .join("FluxGet-Uninstaller.exe")
            .to_string_lossy()
            .to_string();
        let uninst_cmd = format!("\"{}\" --uninstall", uninst_exe);
        let dir_str = install_dir.to_string_lossy().to_string();

        let sz_entries: [(&str, &str); 7] = [
            ("DisplayName", "FluxGet"),
            ("DisplayVersion", SETUP_VERSION),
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
        let _ = install_dir;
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

#[tauri::command]
async fn installer_run(
    app: AppHandle,
    install_dir: String,
    create_desktop_shortcut: bool,
    create_start_menu_shortcut: bool,
) -> Result<bool, String> {
    let target_dir = PathBuf::from(install_dir.trim());
    if target_dir.as_os_str().is_empty() {
        return Err("Install directory cannot be empty".to_string());
    }

    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<bool, String> {
        emit_progress(&app_clone, 10, "stopping", "FluxGet.exe");
        kill_running_fluxget();
        std::thread::sleep(std::time::Duration::from_millis(450));

        let exe_path = env::current_exe().map_err(|e| format!("current_exe failed: {e}"))?;
        let (zip_start, zip_len) = read_sfx_footer(&exe_path).ok_or_else(|| {
            "Embedded FluxGet package payload was not found inside this setup executable."
                .to_string()
        })?;

        fs::create_dir_all(&target_dir)
            .map_err(|e| format!("Failed to create target directory: {e}"))?;

        emit_progress(&app_clone, 20, "extracting", "FluxGet package...");
        let temp_zip = env::temp_dir().join(format!("fluxget-setup-{}.zip", std::process::id()));

        {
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
        }

        let extract_res: Result<(), String> = (|| {
            let zip_file = File::open(&temp_zip).map_err(|e| e.to_string())?;
            let mut archive =
                zip::ZipArchive::new(zip_file).map_err(|e| format!("Invalid package ZIP: {e}"))?;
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
                    let mut out_file = File::create(&out_path).map_err(|e| {
                        format!("Failed writing {}: {e}", rel.display())
                    })?;
                    io::copy(&mut entry, &mut out_file).map_err(|e| e.to_string())?;
                }

                if i % 3 == 0 || i + 1 == total {
                    let pct = 24 + ((i + 1) * 54 / total) as u32;
                    let name_str = rel.to_string_lossy().to_string();
                    emit_progress(&app_clone, pct, "extracting", &name_str);
                }
            }
            Ok(())
        })();

        let _ = fs::remove_file(&temp_zip);
        extract_res?;

        emit_progress(&app_clone, 82, "uninstaller", "FluxGet-Uninstaller.exe");
        let uninst_dest = target_dir.join("FluxGet-Uninstaller.exe");
        if exe_path != uninst_dest {
            let mut src = File::open(&exe_path).map_err(|e| e.to_string())?;
            let mut dst = File::create(&uninst_dest).map_err(|e| e.to_string())?;
            let mut remaining = zip_start;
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

        emit_progress(&app_clone, 90, "shortcuts", "FluxGet.lnk");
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

        emit_progress(&app_clone, 96, "registry", "Windows Apps & Features");
        write_uninstall_registry(&target_dir);
        register_native_messaging_hosts_for_install(&target_dir);

        emit_progress(&app_clone, 100, "done", "");
        Ok(true)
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
