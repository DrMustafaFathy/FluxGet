use crate::state::{is_private_or_blocked_ip, NetworkInterfaceInfo};
use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpSocket, TcpStream};
use tokio::sync::{watch, Semaphore};

const MAX_CONCURRENT_TUNNELS: usize = 256;
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const RELAY_BUF_SIZE: usize = 64 * 1024;
const IDLE_ZERO_TICKS: usize = 3;

fn canonical_iface_key(name: &str, iface_type: &str) -> String {
    format!(
        "{}:{}",
        iface_type.trim().to_ascii_lowercase(),
        name.trim().to_ascii_lowercase()
    )
}

pub struct BondAdapterState {
    pub uid: u64,
    pub key: String,
    ip: Mutex<IpAddr>,
    pub name: String,
    pub iface_type: String,
    pub online: AtomicBool,
    pub active_peers: AtomicUsize,
    pub rx_bytes: AtomicU64,
    pub tx_bytes: AtomicU64,
    pub limit_kbps: AtomicU64,
    limiter_next: Mutex<Instant>,
    consecutive_failures: AtomicUsize,
    cooldown_until: Mutex<Option<Instant>>,
    speed_ewma_bps: Mutex<f64>,
    idle_ticks: AtomicUsize,
}

impl BondAdapterState {
    fn current_ip(&self) -> IpAddr {
        self.ip
            .lock()
            .map(|g| *g)
            .unwrap_or(IpAddr::V4(Ipv4Addr::UNSPECIFIED))
    }

    fn set_ip(&self, next_ip: IpAddr) {
        if let Ok(mut g) = self.ip.lock() {
            *g = next_ip;
        }
    }

    fn is_in_cooldown(&self, now: Instant) -> bool {
        self.cooldown_until
            .lock()
            .ok()
            .and_then(|g| *g)
            .map(|until| until > now)
            .unwrap_or(false)
    }

    fn mark_success(&self) {
        self.consecutive_failures.store(0, Ordering::Relaxed);
        if let Ok(mut g) = self.cooldown_until.lock() {
            *g = None;
        }
    }

    fn mark_failure(&self) {
        let fails = self.consecutive_failures.fetch_add(1, Ordering::Relaxed) + 1;
        let secs = (4u64.saturating_mul(1u64 << (fails.saturating_sub(1).min(3) as u32))).min(30);
        if let Ok(mut g) = self.cooldown_until.lock() {
            *g = Some(Instant::now() + Duration::from_secs(secs));
        }
    }

    fn clear_cooldown(&self) {
        self.consecutive_failures.store(0, Ordering::Relaxed);
        if let Ok(mut g) = self.cooldown_until.lock() {
            *g = None;
        }
    }

    fn reserve_rx_delay(&self, bytes: u64) -> Duration {
        let cap = self.limit_kbps.load(Ordering::Relaxed);
        if cap == 0 || bytes == 0 {
            return Duration::ZERO;
        }
        let bps = (cap as f64) * 1024.0;
        let step = Duration::from_secs_f64((bytes as f64) / bps);
        if let Ok(mut guard) = self.limiter_next.lock() {
            let now = Instant::now();
            let scheduled = if *guard > now { *guard } else { now };
            *guard = scheduled + step;
            scheduled.saturating_duration_since(now)
        } else {
            Duration::ZERO
        }
    }
}

pub struct Socks5BondProxy {
    pub listen_addr: SocketAddr,
    pub adapters: Arc<Mutex<Vec<Arc<BondAdapterState>>>>,
    allowed_ips: HashSet<String>,
    allowed_keys: HashSet<String>,
    rr_counter: Arc<AtomicUsize>,
    stop_tx: watch::Sender<bool>,
}

impl Socks5BondProxy {
    pub async fn start(
        ifaces: Vec<NetworkInterfaceInfo>,
        limits_kbps: &HashMap<String, u64>,
    ) -> Result<Self, String> {
        let mut built: Vec<Arc<BondAdapterState>> = Vec::new();
        let mut allowed_ips: HashSet<String> = HashSet::new();
        let mut allowed_keys: HashSet<String> = HashSet::new();

        let mut next_uid = 1u64;
        for info in ifaces {
            if let Ok(ip) = info.address.parse::<IpAddr>() {
                let key = canonical_iface_key(&info.name, &info.iface_type);
                allowed_ips.insert(info.address.clone());
                allowed_keys.insert(key.clone());
                let cap = limits_kbps.get(&info.address).copied().unwrap_or(0);
                let uid = next_uid;
                next_uid += 1;
                built.push(Arc::new(BondAdapterState {
                    uid,
                    key,
                    ip: Mutex::new(ip),
                    name: info.name,
                    iface_type: info.iface_type,
                    online: AtomicBool::new(true),
                    active_peers: AtomicUsize::new(0),
                    rx_bytes: AtomicU64::new(0),
                    tx_bytes: AtomicU64::new(0),
                    limit_kbps: AtomicU64::new(cap),
                    limiter_next: Mutex::new(Instant::now()),
                    consecutive_failures: AtomicUsize::new(0),
                    cooldown_until: Mutex::new(None),
                    speed_ewma_bps: Mutex::new(0.0),
                    idle_ticks: AtomicUsize::new(0),
                }));
            }
        }
        if built.is_empty() {
            return Err("No valid network interface IPs available for bonding".to_string());
        }

        // Bind strictly to loopback so LAN/external hosts can never use this proxy.
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("Failed binding local SOCKS5 bond proxy: {}", e))?;
        let listen_addr = listener
            .local_addr()
            .map_err(|e| format!("Failed reading proxy local addr: {}", e))?;

        let adapters = Arc::new(Mutex::new(built));
        let rr_counter = Arc::new(AtomicUsize::new(0));
        let (stop_tx, mut stop_rx) = watch::channel(false);
        let sem = Arc::new(Semaphore::new(MAX_CONCURRENT_TUNNELS));

        let adapters_task = adapters.clone();
        let rr_task = rr_counter.clone();
        tokio::spawn(async move {
            loop {
                let accepted = tokio::select! {
                    res = listener.accept() => res,
                    _ = stop_rx.changed() => break,
                };
                let Ok((client, peer_addr)) = accepted else {
                    break;
                };
                if !peer_addr.ip().is_loopback() {
                    continue;
                }
                let Ok(permit) = sem.clone().try_acquire_owned() else {
                    continue;
                };
                let adapters_c = adapters_task.clone();
                let rr_c = rr_task.clone();
                tokio::spawn(async move {
                    let _permit = permit;
                    let _ = handle_socks5_client(client, adapters_c, rr_c).await;
                });
            }
        });

        Ok(Self {
            listen_addr,
            adapters,
            allowed_ips,
            allowed_keys,
            rr_counter,
            stop_tx,
        })
    }

    pub fn proxy_url(&self) -> String {
        format!("socks5://{}", self.listen_addr)
    }

    pub fn shutdown(&self) {
        let _ = self.stop_tx.send(true);
    }

    /// Reconciles active bonded adapters against live OS interfaces so disconnects
    /// immediately stop stalling new peers and reconnects (even with a renewed DHCP IP)
    /// resume bonding cleanly without losing byte/usage counters.
    pub fn sync_adapters(
        &self,
        live_ifaces: &[NetworkInterfaceInfo],
        limits_kbps: &HashMap<String, u64>,
    ) {
        let Ok(mut guard) = self.adapters.lock() else {
            return;
        };

        let mut seen_adapter_keys: HashSet<String> = HashSet::new();
        let live_ips: HashSet<IpAddr> = live_ifaces
            .iter()
            .filter_map(|i| i.address.parse::<IpAddr>().ok())
            .collect();

        // First mark any adapter whose IP disappeared as offline.
        for adapter in guard.iter() {
            let cur_ip = adapter.current_ip();
            if !live_ips.contains(&cur_ip) {
                adapter.online.store(false, Ordering::Relaxed);
            }
        }

        for info in live_ifaces {
            let Ok(live_ip) = info.address.parse::<IpAddr>() else {
                continue;
            };
            let key = canonical_iface_key(&info.name, &info.iface_type);
            let allowed = self.allowed_ips.contains(&info.address) || self.allowed_keys.contains(&key);
            if !allowed {
                continue;
            }
            let cap = limits_kbps.get(&info.address).copied().unwrap_or(0);

            // Match by exact IP first.
            if let Some(existing) = guard.iter().find(|a| a.current_ip() == live_ip) {
                let was_offline = !existing.online.swap(true, Ordering::Relaxed);
                if was_offline {
                    existing.clear_cooldown();
                    existing.idle_ticks.store(0, Ordering::Relaxed);
                }
                existing.limit_kbps.store(cap, Ordering::Relaxed);
                seen_adapter_keys.insert(existing.key.clone());
                continue;
            }

            // Next match offline adapter with the same canonical (type, name) to handle DHCP renewals.
            if let Some(existing) = guard.iter().find(|a| {
                a.key == key
                    && !a.online.load(Ordering::Relaxed)
                    && !seen_adapter_keys.contains(&a.key)
                    && a.current_ip().is_ipv4() == live_ip.is_ipv4()
            }) {
                existing.set_ip(live_ip);
                existing.online.store(true, Ordering::Relaxed);
                existing.clear_cooldown();
                existing.idle_ticks.store(0, Ordering::Relaxed);
                existing.limit_kbps.store(cap, Ordering::Relaxed);
                seen_adapter_keys.insert(existing.key.clone());
                continue;
            }

            // Otherwise register as a newly available bonded adapter (e.g. plugged in after start).
            let uid = guard.iter().map(|a| a.uid).max().unwrap_or(0) + 1;
            guard.push(Arc::new(BondAdapterState {
                uid,
                key: key.clone(),
                ip: Mutex::new(live_ip),
                name: info.name.clone(),
                iface_type: info.iface_type.clone(),
                online: AtomicBool::new(true),
                active_peers: AtomicUsize::new(0),
                rx_bytes: AtomicU64::new(0),
                tx_bytes: AtomicU64::new(0),
                limit_kbps: AtomicU64::new(cap),
                limiter_next: Mutex::new(Instant::now()),
                consecutive_failures: AtomicUsize::new(0),
                cooldown_until: Mutex::new(None),
                speed_ewma_bps: Mutex::new(0.0),
                idle_ticks: AtomicUsize::new(0),
            }));
            seen_adapter_keys.insert(key);
        }
    }

    pub fn snapshot_stats(
        &self,
        prev_bytes: &mut HashMap<String, u64>,
        elapsed_secs: f64,
        zero_speed: bool,
    ) -> Vec<serde_json::Value> {
        let dt = elapsed_secs.max(0.2);
        let snapshot: Vec<Arc<BondAdapterState>> = self
            .adapters
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();

        let mut total_rx: u64 = 0;
        let mut rows: Vec<(IpAddr, String, String, bool, u64, u64)> = Vec::new();
        for adapter in snapshot.iter() {
            let ip = adapter.current_ip();
            let online = adapter.online.load(Ordering::Relaxed);
            let rx = adapter.rx_bytes.load(Ordering::Relaxed);
            let stat_key = adapter.uid.to_string();
            let prev = prev_bytes.insert(stat_key, rx).unwrap_or(0);
            let delta = rx.saturating_sub(prev);

            let speed_bps = if zero_speed || !online {
                if let Ok(mut e) = adapter.speed_ewma_bps.lock() {
                    *e = 0.0;
                }
                adapter.idle_ticks.store(0, Ordering::Relaxed);
                0
            } else {
                let inst = (delta as f64) / dt;
                let mut ewma_val = 0.0;
                if let Ok(mut e) = adapter.speed_ewma_bps.lock() {
                    if inst > 0.0 {
                        adapter.idle_ticks.store(0, Ordering::Relaxed);
                        if *e <= 1.0 {
                            *e = inst;
                        } else if inst > *e {
                            *e = (*e) * 0.35 + inst * 0.65;
                        } else {
                            *e = (*e) * 0.55 + inst * 0.45;
                        }
                    } else {
                        let idle = adapter.idle_ticks.fetch_add(1, Ordering::Relaxed) + 1;
                        if idle >= IDLE_ZERO_TICKS {
                            *e = 0.0;
                        } else {
                            *e = (*e) * 0.55;
                        }
                    }
                    ewma_val = *e;
                }
                ewma_val.round().max(0.0) as u64
            };

            total_rx = total_rx.saturating_add(rx);
            rows.push((
                ip,
                adapter.name.clone(),
                adapter.iface_type.clone(),
                online,
                rx,
                speed_bps,
            ));
        }

        let mut list: Vec<(u64, serde_json::Value)> = rows
            .into_iter()
            .map(|(ip, name, itype, online, rx, speed_bps)| {
                let share_pct = if total_rx > 0 {
                    (((rx as f64) / (total_rx as f64)) * 1000.0).round() / 10.0
                } else {
                    0.0
                };
                (
                    rx,
                    serde_json::json!({
                        "ip": ip.to_string(),
                        "name": name,
                        "type": itype,
                        "online": online,
                        "speedBps": speed_bps,
                        "downloadedBytes": rx,
                        "sharePct": share_pct,
                    }),
                )
            })
            .collect();
        list.sort_by(|a, b| b.0.cmp(&a.0));
        list.into_iter().map(|(_, v)| v).collect()
    }

    #[allow(dead_code)]
    pub fn total_rx_bytes(&self) -> u64 {
        self.adapters
            .lock()
            .map(|g| g.iter().map(|a| a.rx_bytes.load(Ordering::Relaxed)).sum())
            .unwrap_or(0)
    }

    #[allow(dead_code)]
    pub fn total_active_peers(&self) -> usize {
        self.adapters
            .lock()
            .map(|g| g.iter().map(|a| a.active_peers.load(Ordering::Relaxed)).sum())
            .unwrap_or(0)
    }
}

impl Drop for Socks5BondProxy {
    fn drop(&mut self) {
        let _ = self.stop_tx.send(true);
    }
}

struct PeerGuard(Arc<BondAdapterState>);
impl Drop for PeerGuard {
    fn drop(&mut self) {
        self.0.active_peers.fetch_sub(1, Ordering::Relaxed);
    }
}

async fn read_exact_timeout(stream: &mut TcpStream, buf: &mut [u8]) -> Result<(), ()> {
    tokio::time::timeout(HANDSHAKE_TIMEOUT, stream.read_exact(buf))
        .await
        .map_err(|_| ())?
        .map(|_| ())
        .map_err(|_| ())
}

async fn send_socks5_reply(stream: &mut TcpStream, rep: u8) {
    let reply = [0x05, rep, 0x00, 0x01, 0, 0, 0, 0, 0, 0];
    let _ = stream.write_all(&reply).await;
}

fn order_adapters_for_target(
    adapters: &[Arc<BondAdapterState>],
    target_ip: IpAddr,
    rr: &AtomicUsize,
) -> Vec<(Arc<BondAdapterState>, IpAddr)> {
    if adapters.is_empty() {
        return Vec::new();
    }
    let want_v4 = target_ip.is_ipv4();
    let now = Instant::now();
    let start_rr = rr.fetch_add(1, Ordering::Relaxed);

    let matching: Vec<(usize, Arc<BondAdapterState>, IpAddr)> = adapters
        .iter()
        .enumerate()
        .filter_map(|(idx, a)| {
            let ip = a.current_ip();
            if ip.is_ipv4() == want_v4 {
                Some((idx, a.clone(), ip))
            } else {
                None
            }
        })
        .collect();

    if matching.is_empty() {
        return Vec::new();
    }

    let len = matching.len();
    let mut ranked: Vec<(u8, usize, usize, Arc<BondAdapterState>, IpAddr)> = matching
        .into_iter()
        .map(|(idx, a, ip)| {
            let online = a.online.load(Ordering::Relaxed);
            let in_cooldown = a.is_in_cooldown(now);
            // Tier 0: online & healthy; Tier 1: online & cooling down; Tier 2: offline fallback.
            let tier = if online && !in_cooldown {
                0
            } else if online {
                1
            } else {
                2
            };
            let peers = a.active_peers.load(Ordering::Relaxed);
            let tie = (idx + adapters.len() - (start_rr % len.max(1))) % adapters.len().max(1);
            (tier, peers, tie, a, ip)
        })
        .collect();

    ranked.sort_by_key(|(tier, peers, tie, _, _)| (*tier, *peers, *tie));
    ranked.into_iter().map(|(_, _, _, a, ip)| (a, ip)).collect()
}

async fn connect_bound(target: SocketAddr, local_ip: IpAddr) -> Result<TcpStream, ()> {
    let socket = if target.is_ipv4() {
        TcpSocket::new_v4().map_err(|_| ())?
    } else {
        TcpSocket::new_v6().map_err(|_| ())?
    };
    let _ = socket.set_nodelay(true);
    socket.bind(SocketAddr::new(local_ip, 0)).map_err(|_| ())?;
    tokio::time::timeout(CONNECT_TIMEOUT, socket.connect(target))
        .await
        .map_err(|_| ())?
        .map_err(|_| ())
}

async fn handle_socks5_client(
    mut client: TcpStream,
    adapters_mutex: Arc<Mutex<Vec<Arc<BondAdapterState>>>>,
    rr: Arc<AtomicUsize>,
) -> Result<(), ()> {
    let _ = client.set_nodelay(true);

    // 1. Greeting: VER, NMETHODS, METHODS...
    let mut hdr = [0u8; 2];
    read_exact_timeout(&mut client, &mut hdr).await?;
    if hdr[0] != 0x05 {
        return Err(());
    }
    let nmethods = hdr[1] as usize;
    let mut methods = vec![0u8; nmethods];
    read_exact_timeout(&mut client, &mut methods).await?;
    if !methods.contains(&0x00) {
        let _ = client.write_all(&[0x05, 0xFF]).await;
        return Err(());
    }
    client.write_all(&[0x05, 0x00]).await.map_err(|_| ())?;

    // 2. Request: VER, CMD, RSV, ATYP, DST.ADDR, DST.PORT
    let mut req = [0u8; 4];
    read_exact_timeout(&mut client, &mut req).await?;
    if req[0] != 0x05 || req[1] != 0x01 {
        send_socks5_reply(&mut client, 0x07).await; // Command not supported
        return Err(());
    }

    let targets: Vec<SocketAddr> = match req[3] {
        0x01 => {
            let mut raw = [0u8; 6];
            read_exact_timeout(&mut client, &mut raw).await?;
            let ip = IpAddr::V4(Ipv4Addr::new(raw[0], raw[1], raw[2], raw[3]));
            let port = u16::from_be_bytes([raw[4], raw[5]]);
            if port == 0 || is_private_or_blocked_ip(ip) {
                send_socks5_reply(&mut client, 0x02).await;
                return Err(());
            }
            vec![SocketAddr::new(ip, port)]
        }
        0x04 => {
            let mut raw = [0u8; 18];
            read_exact_timeout(&mut client, &mut raw).await?;
            let mut ip_bytes = [0u8; 16];
            ip_bytes.copy_from_slice(&raw[..16]);
            let ip = IpAddr::V6(Ipv6Addr::from(ip_bytes));
            let port = u16::from_be_bytes([raw[16], raw[17]]);
            if port == 0 || is_private_or_blocked_ip(ip) {
                send_socks5_reply(&mut client, 0x02).await;
                return Err(());
            }
            vec![SocketAddr::new(ip, port)]
        }
        0x03 => {
            let mut len_buf = [0u8; 1];
            read_exact_timeout(&mut client, &mut len_buf).await?;
            let dlen = len_buf[0] as usize;
            if dlen == 0 {
                send_socks5_reply(&mut client, 0x08).await;
                return Err(());
            }
            let mut raw = vec![0u8; dlen + 2];
            read_exact_timeout(&mut client, &mut raw).await?;
            let domain = std::str::from_utf8(&raw[..dlen]).map_err(|_| ())?.to_lowercase();
            let port = u16::from_be_bytes([raw[dlen], raw[dlen + 1]]);
            if port == 0
                || domain == "localhost"
                || domain.ends_with(".local")
                || domain.ends_with(".internal")
            {
                send_socks5_reply(&mut client, 0x02).await;
                return Err(());
            }
            let resolved: Vec<SocketAddr> = tokio::net::lookup_host((domain.as_str(), port))
                .await
                .map_err(|_| ())?
                .collect();
            if resolved.is_empty() || resolved.iter().any(|a| is_private_or_blocked_ip(a.ip())) {
                send_socks5_reply(&mut client, 0x02).await;
                return Err(());
            }
            resolved
        }
        _ => {
            send_socks5_reply(&mut client, 0x08).await;
            return Err(());
        }
    };

    // Snapshot adapters without holding Mutex across await points.
    let adapters_snapshot: Vec<Arc<BondAdapterState>> = adapters_mutex
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();

    // 3. Pick healthiest online adapter with fewest active peers (with fast failover).
    let mut connected: Option<(TcpStream, Arc<BondAdapterState>)> = None;
    'outer: for target in targets {
        let candidates = order_adapters_for_target(&adapters_snapshot, target.ip(), &rr);
        for (adapter, local_ip) in candidates {
            match connect_bound(target, local_ip).await {
                Ok(stream) => {
                    adapter.mark_success();
                    connected = Some((stream, adapter));
                    break 'outer;
                }
                Err(_) => {
                    adapter.mark_failure();
                }
            }
        }
    }

    let Some((upstream, adapter)) = connected else {
        send_socks5_reply(&mut client, 0x05).await; // Connection refused
        return Err(());
    };

    let _ = upstream.set_nodelay(true);
    adapter.active_peers.fetch_add(1, Ordering::Relaxed);
    let _guard = PeerGuard(adapter.clone());

    client
        .write_all(&[0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
        .await
        .map_err(|_| ())?;

    // 4. Bidirectional relay with per-adapter byte metering and RX rate limiting.
    let (mut c_rd, mut c_wr) = client.into_split();
    let (mut u_rd, mut u_wr) = upstream.into_split();

    let tx_adapter = adapter.clone();
    let c_to_u = async move {
        let mut buf = vec![0u8; RELAY_BUF_SIZE];
        loop {
            let n = match c_rd.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => n,
            };
            if u_wr.write_all(&buf[..n]).await.is_err() {
                break;
            }
            tx_adapter.tx_bytes.fetch_add(n as u64, Ordering::Relaxed);
        }
        let _ = u_wr.shutdown().await;
    };

    let rx_adapter = adapter.clone();
    let u_to_c = async move {
        let mut buf = vec![0u8; RELAY_BUF_SIZE];
        loop {
            let n = match u_rd.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => n,
            };
            let delay = rx_adapter.reserve_rx_delay(n as u64);
            if !delay.is_zero() {
                tokio::time::sleep(delay).await;
            }
            if c_wr.write_all(&buf[..n]).await.is_err() {
                break;
            }
            rx_adapter.rx_bytes.fetch_add(n as u64, Ordering::Relaxed);
        }
        let _ = c_wr.shutdown().await;
    };

    tokio::join!(c_to_u, u_to_c);
    Ok(())
}
