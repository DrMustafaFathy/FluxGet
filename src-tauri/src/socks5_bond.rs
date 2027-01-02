use crate::state::{is_private_or_blocked_ip, NetworkInterfaceInfo};
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpSocket, TcpStream};
use tokio::sync::{watch, Semaphore};

const MAX_CONCURRENT_TUNNELS: usize = 256;
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const RELAY_BUF_SIZE: usize = 64 * 1024;

pub struct BondAdapterState {
    pub ip: IpAddr,
    pub name: String,
    pub iface_type: String,
    pub active_peers: AtomicUsize,
    pub rx_bytes: AtomicU64,
    pub tx_bytes: AtomicU64,
    pub limit_kbps: u64,
    pub limiter_next: Mutex<Instant>,
}

impl BondAdapterState {
    fn reserve_rx_delay(&self, bytes: u64) -> Duration {
        if self.limit_kbps == 0 || bytes == 0 {
            return Duration::ZERO;
        }
        let bps = (self.limit_kbps as f64) * 1024.0;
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
    pub adapters: Arc<Vec<Arc<BondAdapterState>>>,
    rr_counter: Arc<AtomicUsize>,
    stop_tx: watch::Sender<bool>,
}

impl Socks5BondProxy {
    pub async fn start(
        ifaces: Vec<NetworkInterfaceInfo>,
        limits_kbps: &HashMap<String, u64>,
    ) -> Result<Self, String> {
        let mut built: Vec<Arc<BondAdapterState>> = Vec::new();
        for info in ifaces {
            if let Ok(ip) = info.address.parse::<IpAddr>() {
                let cap = limits_kbps.get(&info.address).copied().unwrap_or(0);
                built.push(Arc::new(BondAdapterState {
                    ip,
                    name: info.name,
                    iface_type: info.iface_type,
                    active_peers: AtomicUsize::new(0),
                    rx_bytes: AtomicU64::new(0),
                    tx_bytes: AtomicU64::new(0),
                    limit_kbps: cap,
                    limiter_next: Mutex::new(Instant::now()),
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

        let adapters = Arc::new(built);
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

    pub fn snapshot_stats(
        &self,
        prev_bytes: &mut HashMap<IpAddr, u64>,
        elapsed_secs: f64,
        zero_speed: bool,
    ) -> Vec<serde_json::Value> {
        let dt = elapsed_secs.max(0.1);
        let mut total_rx: u64 = 0;
        let mut rows: Vec<(IpAddr, String, String, u64, u64)> = Vec::new();
        for adapter in self.adapters.iter() {
            let rx = adapter.rx_bytes.load(Ordering::Relaxed);
            let prev = prev_bytes.insert(adapter.ip, rx).unwrap_or(0);
            let delta = rx.saturating_sub(prev);
            let speed_bps = if zero_speed {
                0
            } else {
                ((delta as f64) / dt).round() as u64
            };
            total_rx = total_rx.saturating_add(rx);
            rows.push((
                adapter.ip,
                adapter.name.clone(),
                adapter.iface_type.clone(),
                rx,
                speed_bps,
            ));
        }

        let mut list: Vec<(u64, serde_json::Value)> = rows
            .into_iter()
            .map(|(ip, name, itype, rx, speed_bps)| {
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
            .iter()
            .map(|a| a.rx_bytes.load(Ordering::Relaxed))
            .sum()
    }

    #[allow(dead_code)]
    pub fn total_active_peers(&self) -> usize {
        self.adapters
            .iter()
            .map(|a| a.active_peers.load(Ordering::Relaxed))
            .sum()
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
) -> Vec<Arc<BondAdapterState>> {
    if adapters.is_empty() {
        return Vec::new();
    }
    let want_v4 = target_ip.is_ipv4();
    let start_rr = rr.fetch_add(1, Ordering::Relaxed);
    let mut ranked: Vec<(usize, usize, Arc<BondAdapterState>)> = adapters
        .iter()
        .enumerate()
        .filter(|(_, a)| a.ip.is_ipv4() == want_v4)
        .map(|(idx, a)| {
            let peers = a.active_peers.load(Ordering::Relaxed);
            let tie = (idx + adapters.len() - (start_rr % adapters.len())) % adapters.len();
            (peers, tie, a.clone())
        })
        .collect();
    ranked.sort_by_key(|(peers, tie, _)| (*peers, *tie));
    ranked.into_iter().map(|(_, _, a)| a).collect()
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
    adapters: Arc<Vec<Arc<BondAdapterState>>>,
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

    // 3. Pick compatible selected adapter with fewest active peers (with failover).
    let mut connected: Option<(TcpStream, Arc<BondAdapterState>)> = None;
    'outer: for target in targets {
        let candidates = order_adapters_for_target(&adapters, target.ip(), &rr);
        for adapter in candidates {
            if let Ok(stream) = connect_bound(target, adapter.ip).await {
                connected = Some((stream, adapter));
                break 'outer;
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
