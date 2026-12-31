use reqwest::Client;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::net::TcpListener;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

static TOKEN_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone)]
pub struct Aria2RpcClient {
    endpoint: String,
    token_param: String,
    http: Client,
}

#[derive(Debug, Clone)]
pub struct Aria2FileStatus {
    pub index: usize,
    pub path: String,
    pub length: u64,
    pub completed_bytes: u64,
    pub selected: bool,
    pub status: &'static str,
}

#[derive(Debug, Clone)]
pub struct Aria2TaskStatus {
    pub gid: String,
    pub status: String,
    pub total_length: u64,
    pub completed_length: u64,
    pub upload_length: u64,
    pub download_speed: u64,
    pub upload_speed: u64,
    pub connections: u64,
    pub num_seeders: u64,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
    pub files: Vec<Aria2FileStatus>,
}

pub fn pick_ephemeral_port() -> Option<u16> {
    let listener = TcpListener::bind("127.0.0.1:0").ok()?;
    let port = listener.local_addr().ok()?.port();
    drop(listener);
    if port > 0 {
        Some(port)
    } else {
        None
    }
}

pub fn generate_rpc_secret() -> String {
    let mut hasher = Sha256::new();
    let seq = TOKEN_COUNTER.fetch_add(1, Ordering::Relaxed);
    hasher.update(seq.to_le_bytes());
    hasher.update(std::process::id().to_le_bytes());
    if let Ok(d) = SystemTime::now().duration_since(UNIX_EPOCH) {
        hasher.update(d.as_nanos().to_le_bytes());
    }
    for _ in 0..4 {
        let mut h = RandomState::new().build_hasher();
        h.write_u64(seq);
        hasher.update(h.finish().to_le_bytes());
    }
    hex::encode(hasher.finalize())[..32].to_string()
}

fn parse_u64_field(v: Option<&Value>) -> u64 {
    match v {
        Some(Value::Number(n)) => n.as_u64().unwrap_or(0),
        Some(Value::String(s)) => s.trim().parse::<u64>().unwrap_or(0),
        _ => 0,
    }
}

fn parse_bool_field(v: Option<&Value>, default: bool) -> bool {
    match v {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => match s.trim().to_ascii_lowercase().as_str() {
            "true" | "1" => true,
            "false" | "0" => false,
            _ => default,
        },
        _ => default,
    }
}

impl Aria2RpcClient {
    pub fn new(port: u16, secret: &str) -> Result<Self, String> {
        let http = Client::builder()
            .connect_timeout(Duration::from_secs(2))
            .timeout(Duration::from_secs(4))
            .no_proxy()
            .build()
            .map_err(|e| format!("Failed to build aria2 RPC client: {}", e))?;
        Ok(Self {
            endpoint: format!("http://127.0.0.1:{}/jsonrpc", port),
            token_param: format!("token:{}", secret),
            http,
        })
    }

    pub fn from_port_secret(port: u16, secret: String) -> Option<Self> {
        Self::new(port, &secret).ok()
    }

    async fn call(&self, method: &str, mut params: Vec<Value>) -> Result<Value, String> {
        params.insert(0, Value::String(self.token_param.clone()));
        let payload = json!({
            "jsonrpc": "2.0",
            "id": "fluxget",
            "method": method,
            "params": params,
        });
        let body = serde_json::to_vec(&payload).map_err(|e| e.to_string())?;
        let resp = self
            .http
            .post(&self.endpoint)
            .header("content-type", "application/json")
            .body(body)
            .send()
            .await
            .map_err(|e| format!("aria2 RPC {} failed: {}", method, e))?;
        let status = resp.status();
        let text = resp
            .text()
            .await
            .map_err(|e| format!("aria2 RPC {} read error: {}", method, e))?;
        if !status.is_success() {
            return Err(format!("aria2 RPC {} HTTP {}: {}", method, status, text));
        }
        let parsed: Value = serde_json::from_str(&text)
            .map_err(|e| format!("aria2 RPC {} invalid JSON: {}", method, e))?;
        if let Some(err) = parsed.get("error") {
            let msg = err
                .get("message")
                .and_then(|m| m.as_str())
                .unwrap_or("unknown RPC error");
            return Err(format!("aria2 RPC {} error: {}", method, msg));
        }
        Ok(parsed.get("result").cloned().unwrap_or(Value::Null))
    }

    pub async fn tell_active(&self) -> Result<Vec<Aria2TaskStatus>, String> {
        let keys = json!([
            "gid",
            "status",
            "totalLength",
            "completedLength",
            "uploadLength",
            "downloadSpeed",
            "uploadSpeed",
            "connections",
            "numSeeders",
            "errorCode",
            "errorMessage",
            "files"
        ]);
        let res = self.call("aria2.tellActive", vec![keys]).await?;
        let Some(arr) = res.as_array() else {
            return Ok(Vec::new());
        };
        Ok(arr.iter().filter_map(parse_task_status).collect())
    }

    pub async fn tell_stopped(&self, offset: i64, num: i64) -> Result<Vec<Aria2TaskStatus>, String> {
        let keys = json!([
            "gid",
            "status",
            "totalLength",
            "completedLength",
            "uploadLength",
            "downloadSpeed",
            "uploadSpeed",
            "connections",
            "numSeeders",
            "errorCode",
            "errorMessage",
            "files"
        ]);
        let res = self
            .call("aria2.tellStopped", vec![json!(offset), json!(num), keys])
            .await?;
        let Some(arr) = res.as_array() else {
            return Ok(Vec::new());
        };
        Ok(arr.iter().filter_map(parse_task_status).collect())
    }

    pub async fn tell_waiting(&self, offset: i64, num: i64) -> Result<Vec<Aria2TaskStatus>, String> {
        let keys = json!([
            "gid",
            "status",
            "totalLength",
            "completedLength",
            "uploadLength",
            "downloadSpeed",
            "uploadSpeed",
            "connections",
            "numSeeders",
            "errorCode",
            "errorMessage",
            "files"
        ]);
        let res = self
            .call("aria2.tellWaiting", vec![json!(offset), json!(num), keys])
            .await?;
        let Some(arr) = res.as_array() else {
            return Ok(Vec::new());
        };
        Ok(arr.iter().filter_map(parse_task_status).collect())
    }

    pub async fn pause_all(&self) {
        let _ = self.call("aria2.pauseAll", vec![]).await;
    }

    pub async fn shutdown(&self) {
        let _ = self.call("aria2.shutdown", vec![]).await;
    }

    pub async fn force_shutdown(&self) {
        let _ = self.call("aria2.forceShutdown", vec![]).await;
    }
}

fn parse_task_status(v: &Value) -> Option<Aria2TaskStatus> {
    let gid = v.get("gid")?.as_str()?.to_string();
    let status = v
        .get("status")
        .and_then(|s| s.as_str())
        .unwrap_or("")
        .to_string();
    let total_length = parse_u64_field(v.get("totalLength"));
    let completed_length = parse_u64_field(v.get("completedLength"));
    let upload_length = parse_u64_field(v.get("uploadLength"));
    let download_speed = parse_u64_field(v.get("downloadSpeed"));
    let upload_speed = parse_u64_field(v.get("uploadSpeed"));
    let connections = parse_u64_field(v.get("connections"));
    let num_seeders = parse_u64_field(v.get("numSeeders"));
    let error_code = v
        .get("errorCode")
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty() && *s != "0")
        .map(|s| s.to_string());
    let error_message = v
        .get("errorMessage")
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());

    let mut files = Vec::new();
    if let Some(arr) = v.get("files").and_then(|f| f.as_array()) {
        for (idx0, f) in arr.iter().enumerate() {
            let index = parse_u64_field(f.get("index")) as usize;
            let index = if index > 0 { index } else { idx0 + 1 };
            let path = f
                .get("path")
                .and_then(|p| p.as_str())
                .unwrap_or("")
                .to_string();
            let length = parse_u64_field(f.get("length"));
            let raw_completed = parse_u64_field(f.get("completedLength"));
            let completed_bytes = if length > 0 {
                raw_completed.min(length)
            } else {
                raw_completed
            };
            let selected = parse_bool_field(f.get("selected"), true);
            let file_status = if !selected {
                "skipped"
            } else if length > 0 && completed_bytes >= length {
                "complete"
            } else if completed_bytes > 0 {
                "downloading"
            } else {
                "pending"
            };
            files.push(Aria2FileStatus {
                index,
                path,
                length,
                completed_bytes,
                selected,
                status: file_status,
            });
        }
    }

    Some(Aria2TaskStatus {
        gid,
        status,
        total_length,
        completed_length,
        upload_length,
        download_speed,
        upload_speed,
        connections,
        num_seeders,
        error_code,
        error_message,
        files,
    })
}

pub fn files_to_json(files: &[Aria2FileStatus]) -> Vec<Value> {
    files
        .iter()
        .map(|f| {
            let pct = if f.length > 0 {
                ((f.completed_bytes as f64) * 100.0 / (f.length as f64)).clamp(0.0, 100.0)
            } else if f.selected && f.status == "complete" {
                100.0
            } else {
                0.0
            };
            json!({
                "index": f.index,
                "path": f.path,
                "length": f.length,
                "completedBytes": f.completed_bytes,
                "selected": f.selected,
                "status": f.status,
                "pct": pct,
            })
        })
        .collect()
}

pub fn pick_primary_torrent_status(
    active: &[Aria2TaskStatus],
    waiting: &[Aria2TaskStatus],
    stopped: &[Aria2TaskStatus],
) -> Option<Aria2TaskStatus> {
    // Prefer the real torrent payload download over the short metadata fetch item
    active
        .iter()
        .max_by_key(|s| (s.total_length > 0, s.files.len(), s.total_length))
        .cloned()
        .or_else(|| {
            waiting
                .iter()
                .max_by_key(|s| (s.total_length > 0, s.files.len(), s.total_length))
                .cloned()
        })
        .or_else(|| {
            stopped
                .iter()
                .max_by_key(|s| (s.total_length > 0, s.files.len(), s.total_length))
                .cloned()
        })
}
