use std::fs::{self, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_LOG_BYTES: u64 = 2 * 1024 * 1024;
const DISK_SAFETY_MARGIN_BYTES: u64 = 64 * 1024 * 1024;

static LOG_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static LOG_PATH_OVERRIDE: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();

fn lock() -> &'static Mutex<()> {
    LOG_LOCK.get_or_init(|| Mutex::new(()))
}

fn path_slot() -> &'static Mutex<Option<PathBuf>> {
    LOG_PATH_OVERRIDE.get_or_init(|| Mutex::new(None))
}

pub fn init_log_dir(config_dir: &Path) {
    let dir = config_dir.join("logs");
    let _ = fs::create_dir_all(&dir);
    let path = dir.join("fluxget.log");
    if let Ok(mut g) = path_slot().lock() {
        *g = Some(path);
    }
}

pub fn log_file_path() -> PathBuf {
    if let Ok(g) = path_slot().lock() {
        if let Some(ref p) = *g {
            return p.clone();
        }
    }
    let fallback_dir = crate::state::resolve_fluxget_config_dir().join("logs");
    let _ = fs::create_dir_all(&fallback_dir);
    fallback_dir.join("fluxget.log")
}

fn format_unix_ts() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.subsec_millis())
        .unwrap_or(0);
    format!("{}.{:03}", secs, millis)
}

fn sanitize_log_line(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(2048));
    for ch in raw.chars().take(2048) {
        if ch == '\n' || ch == '\r' || ch == '\0' {
            out.push(' ');
        } else {
            out.push(ch);
        }
    }
    out
}

pub fn log_event(level: &str, component: &str, message: &str) {
    let line = format!(
        "[{}] [{}] [{}] {}\n",
        format_unix_ts(),
        level.to_ascii_uppercase(),
        component,
        sanitize_log_line(message)
    );
    let path = log_file_path();
    let Ok(_guard) = lock().lock() else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(meta) = fs::metadata(&path) {
        if meta.len() >= MAX_LOG_BYTES {
            let rotated = path.with_file_name("fluxget.log.1");
            let _ = fs::remove_file(&rotated);
            let _ = fs::rename(&path, &rotated);
        }
    }
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
        let _ = file.write_all(line.as_bytes());
    }
}

pub fn read_recent_logs(max_bytes: usize) -> String {
    let cap = max_bytes.clamp(1024, 512 * 1024) as u64;
    let path = log_file_path();
    let Ok(_guard) = lock().lock() else {
        return String::new();
    };
    let mut combined = String::new();
    let rotated = path.with_file_name("fluxget.log.1");
    let current_len = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);

    if current_len < cap && rotated.exists() {
        let need_from_old = cap - current_len;
        if let Ok(s) = read_tail_file(&rotated, need_from_old) {
            if !s.is_empty() {
                combined.push_str(&s);
                if !combined.ends_with('\n') {
                    combined.push('\n');
                }
            }
        }
    }
    if let Ok(s) = read_tail_file(&path, cap) {
        combined.push_str(&s);
    }
    combined
}

fn read_tail_file(path: &Path, max_bytes: u64) -> std::io::Result<String> {
    let mut f = fs::File::open(path)?;
    let len = f.metadata()?.len();
    let start = len.saturating_sub(max_bytes);
    f.seek(SeekFrom::Start(start))?;
    let mut buf = Vec::with_capacity((len - start) as usize);
    f.read_to_end(&mut buf)?;
    let mut text = String::from_utf8_lossy(&buf).into_owned();
    if start > 0 {
        if let Some(pos) = text.find('\n') {
            text = text[pos + 1..].to_string();
        }
    }
    Ok(text)
}

pub fn clear_logs() -> bool {
    let path = log_file_path();
    let Ok(_guard) = lock().lock() else {
        return false;
    };
    let rotated = path.with_file_name("fluxget.log.1");
    let _ = fs::remove_file(&rotated);
    if path.exists() {
        fs::write(&path, b"").is_ok()
    } else {
        true
    }
}

fn existing_ancestor(target: &Path) -> PathBuf {
    let mut cur = target.to_path_buf();
    loop {
        if cur.exists() {
            return cur;
        }
        match cur.parent() {
            Some(p) if !p.as_os_str().is_empty() && p != cur => cur = p.to_path_buf(),
            _ => return PathBuf::from("."),
        }
    }
}

#[cfg(target_os = "windows")]
pub fn free_disk_bytes(target: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetDiskFreeSpaceExW(
            lp_directory_name: *const u16,
            lp_free_bytes_available_to_caller: *mut u64,
            lp_total_number_of_bytes: *mut u64,
            lp_total_number_of_free_bytes: *mut u64,
        ) -> i32;
    }
    let dir = existing_ancestor(target);
    let mut wide: Vec<u16> = dir.as_os_str().encode_wide().collect();
    wide.push(0);
    let mut free_avail: u64 = 0;
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut free_avail,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if ok != 0 {
        Some(free_avail)
    } else {
        None
    }
}

#[cfg(not(target_os = "windows"))]
pub fn free_disk_bytes(target: &Path) -> Option<u64> {
    let dir = existing_ancestor(target);
    let out = std::process::Command::new("df")
        .args(["-Pk"])
        .arg(&dir)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let line = text.lines().nth(1)?;
    let avail_kb = line.split_whitespace().nth(3)?.parse::<u64>().ok()?;
    avail_kb.checked_mul(1024)
}

fn format_bytes_human(bytes: u64) -> String {
    const GIB: f64 = 1024.0 * 1024.0 * 1024.0;
    const MIB: f64 = 1024.0 * 1024.0;
    if (bytes as f64) >= GIB {
        format!("{:.2} GB", (bytes as f64) / GIB)
    } else {
        format!("{:.1} MB", (bytes as f64) / MIB)
    }
}

pub fn check_free_disk_space(target_dir: &Path, required_bytes: u64) -> Result<Option<u64>, String> {
    if required_bytes == 0 {
        return Ok(free_disk_bytes(target_dir));
    }
    let Some(avail) = free_disk_bytes(target_dir) else {
        return Ok(None);
    };
    let needed = required_bytes.saturating_add(DISK_SAFETY_MARGIN_BYTES);
    if avail < needed {
        let msg = format!(
            "Insufficient disk space at '{}': need ~{}, only {} available",
            target_dir.display(),
            format_bytes_human(needed),
            format_bytes_human(avail)
        );
        log_event("WARN", "disk", &msg);
        return Err(msg);
    }
    Ok(Some(avail))
}
