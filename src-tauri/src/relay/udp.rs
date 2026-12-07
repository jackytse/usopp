//! UDP 转发：本地 socket ↔ 平台地址 / 终端地址（转发目标）。
//! 接收字节超限时完整保留并转发，仅发出 4007 提示（1 秒去重）。

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use tokio::net::UdpSocket;
use tokio::task::JoinHandle;

use super::tcp::update_status;
use super::diag_log::RelayDiagLog;
use super::{lock_mutex, resolve_socket_addr, should_emit_limit_alert, RelayContext};
use crate::error::{ErrorCode, RelayError};
use crate::models::config::UdpConfig;
use crate::models::events::{ConnState, Direction, RelayDataEvent};

/// 终端超过该时长未上报即判为未连接（清除转发目标）。
const TERMINAL_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);
/// 终端超时检查间隔。
const TERMINAL_CHECK_INTERVAL: std::time::Duration = std::time::Duration::from_secs(5);
/// 诊断日志周期流量统计间隔（避免逐包写盘拖慢转发）。
const DIAG_STATS_INTERVAL: std::time::Duration = std::time::Duration::from_secs(10);

/// Windows 下 UDP socket 向不可达端口发包后，对端返回的 ICMP Port Unreachable
/// 会被 Winsock 映射为下一次 recv_from / send_to 的 WSAECONNRESET (10054)。
/// 这是瞬态错误：socket 仍然可用，后续报文照常收发。若当成链路故障终止循环，
/// Windows 上只要平台端口暂时不可达，转发就会「自动停止」。
fn is_transient_udp_error(err: &std::io::Error) -> bool {
    err.raw_os_error() == Some(10054) || err.kind() == std::io::ErrorKind::ConnectionReset
}

#[derive(Clone)]
pub struct UdpRelay {
    cfg: UdpConfig,
    socket: Arc<tokio::sync::Mutex<Option<Arc<UdpSocket>>>>,
    platform_addr: Arc<Mutex<Option<SocketAddr>>>,
    terminal_addr: Arc<Mutex<Option<SocketAddr>>>,
    /// 终端最后一次上报时刻；超过 TERMINAL_TIMEOUT 未上报则判为未连接。
    last_terminal_seen: Arc<Mutex<Option<Instant>>>,
    terminal_connected: Arc<AtomicBool>,
    last_alert: Arc<Mutex<Option<Instant>>>,
    tasks: Arc<Mutex<Vec<JoinHandle<()>>>>,
    active: Arc<AtomicBool>,
    /// app_config_dir，启动时派生本任务的独立诊断日志文件。
    log_dir: PathBuf,
}

impl UdpRelay {
    pub fn new(cfg: UdpConfig, log_dir: PathBuf) -> Self {
        Self {
            cfg,
            socket: Arc::new(tokio::sync::Mutex::new(None)),
            platform_addr: Arc::new(Mutex::new(None)),
            terminal_addr: Arc::new(Mutex::new(None)),
            last_terminal_seen: Arc::new(Mutex::new(None)),
            terminal_connected: Arc::new(AtomicBool::new(false)),
            last_alert: Arc::new(Mutex::new(None)),
            tasks: Arc::new(Mutex::new(Vec::new())),
            active: Arc::new(AtomicBool::new(false)),
            log_dir,
        }
    }

    pub async fn start(&mut self, cfg: UdpConfig, ctx: &RelayContext) -> Result<(), RelayError> {
        self.abort_and_wait().await;
        *self.socket.lock().await = None;
        self.active.store(false, Ordering::Relaxed);
        *lock_mutex(&self.last_alert) = None;
        *lock_mutex(&self.last_terminal_seen) = None;
        self.terminal_connected.store(false, Ordering::SeqCst);
        // 重新启动前复位共享监听位：本次绑定失败（端口占用等）时不能让上一轮
        // 残留的 terminal_listening=true 继续上报，前端按钮会误显示「监听中」。
        // 不 emit 状态，成功路径随后会推送完整的 Running 状态。
        lock_mutex(&ctx.status).terminal_listening = false;

        let platform_addr =
            resolve_socket_addr(&cfg.platform_ip, cfg.platform_port, &ctx.instance_id).await?;
        // 终端地址允许为空（表示设备未接入）：本地监听照常开启，收到终端上报后动态学习其地址。
        let terminal_addr = if cfg.terminal_ip.trim().is_empty() || cfg.terminal_port == 0 {
            None
        } else {
            match resolve_socket_addr(&cfg.terminal_ip, cfg.terminal_port, &ctx.instance_id).await {
                Ok(addr) => Some(addr),
                Err(_) => {
                    return Err(RelayError::new(
                        ErrorCode::NoTerminal,
                        "终端 IP/端口无效，无法配置转发目标",
                        &ctx.instance_id,
                    ))
                }
            }
        };

        let socket = match UdpSocket::bind(format!("0.0.0.0:{}", cfg.local_port)).await {
            Ok(socket) => socket,
            Err(err) if err.kind() == std::io::ErrorKind::AddrInUse => {
                return Err(RelayError::port_in_use(&ctx.instance_id))
            }
            Err(err) => return Err(RelayError::io_error(&ctx.instance_id, &err.to_string())),
        };
        let socket = Arc::new(socket);
        *self.socket.lock().await = Some(socket.clone());
        *lock_mutex(&self.platform_addr) = Some(platform_addr);
        *lock_mutex(&self.terminal_addr) = terminal_addr;
        self.cfg = cfg.clone();
        self.active.store(true, Ordering::Relaxed);
        // UDP 只有一个本地 socket：绑定成功即等于「本地监听已开启」。
        // 显式上报监听位，前端配置页才能把按钮切换为「停止监听」并显示监听状态。
        // UDP 无连接：启动时终端尚未上报，terminal_connected 必须为 false；
        // 只有配置了静态终端地址时才视为已接入。收到终端上报后会再上报 true。
        let terminal_ready = terminal_addr.is_some();
        self.terminal_connected.store(terminal_ready, Ordering::SeqCst);
        if terminal_ready {
            *lock_mutex(&self.last_terminal_seen) = Some(Instant::now());
        }
        // 每个任务独立诊断日志：{app_config_dir}/logs/udp-{instance_id}.log
        let diag = RelayDiagLog::new(&self.log_dir, &ctx.instance_id, "udp");
        diag.info(&format!(
            "START platform={}:{} local_port={} terminal={:?} forward={} limit={}",
            cfg.platform_ip,
            cfg.platform_port,
            cfg.local_port,
            terminal_addr,
            ctx.forward_flag.load(Ordering::Relaxed),
            cfg.recv_char_limit
        ));
        update_status(
            ctx,
            ConnState::Running,
            Some(true),
            Some(terminal_ready),
            Some(true),
            "UDP 已开启，等待终端上报",
        );

        let loop_ctx = ctx.clone();
        let loop_socket = socket.clone();
        let loop_terminal_addr = self.terminal_addr.clone();
        let loop_last_terminal_seen = self.last_terminal_seen.clone();
        let loop_terminal_connected = self.terminal_connected.clone();
        let limit = cfg.recv_char_limit;
        let last_alert = self.last_alert.clone();
        let loop_diag = diag.clone();
        let watchdog_diag = diag.clone();
        let task = tokio::spawn(async move {
            let mut buffer = vec![0u8; 65_535];
            // 最近一次 send_to 的目标：Windows 的 10054 是延迟上报的 ICMP 错误，
            // 必须记下它才能知道是哪个方向的转发被对端拒绝。
            let mut last_send_target: Option<SocketAddr> = None;
            let mut stats_start = Instant::now();
            let (mut stats_rr, mut stats_lr, mut stats_rr_bytes, mut stats_lr_bytes) =
                (0u64, 0u64, 0u64, 0u64);
            loop {
                let (size, peer) = match loop_socket.recv_from(&mut buffer).await {
                    Ok(result) => result,
                    Err(err) => {
                        // Windows: ICMP Port Unreachable → 10054。socket 仍可继续接收，
                        // 直接 continue，不报错误事件、不改状态，避免转发被误停。
                        if is_transient_udp_error(&err) {
                            // 10054 是之前某次 send_to 的 ICMP 延迟回执；
                            // 记下最近目标，才算能定位是哪个方向被对端拒绝。
                            loop_diag.warn(&format!(
                                "ICMP_RESET(10054) on recv ignored; last_send_target={:?} raw={:?}",
                                last_send_target,
                                err.raw_os_error()
                            ));
                            continue;
                        }
                        loop_diag.error(&format!(
                            "RECV_FATAL err={err} kind={:?} raw={:?}",
                            err.kind(),
                            err.raw_os_error()
                        ));
                        loop_ctx.sink.emit_error(RelayError::io_error(
                            &loop_ctx.instance_id,
                            &format!("UDP 接收失败: {err}"),
                        ));
                        // 接收循环已退出，socket 不再被读取：显式清掉监听位，
                        // 否则概览显示停止、配置页却仍显示「监听中」，两处状态不一致。
                        update_status(
                            &loop_ctx,
                            ConnState::Error,
                            Some(false),
                            Some(false),
                            Some(false),
                            "UDP 接收失败",
                        );
                        break;
                    }
                };
                if size == 0 {
                    continue;
                }

                // 平台发来的报文 → RR → 转发到终端；其余（终端侧）→ LR → 转发到平台。
                let from_platform = peer == platform_addr;
                let direction = if from_platform {
                    Direction::RR
                } else {
                    Direction::LR
                };
                let bytes = buffer[..size].to_vec();
                // 终端上报（LR）：动态学习地址（设备 IP/端口可能变化），刷新最后上报时间，
                // 并把地址随事件带出供前端回填转发目标。
                if !from_platform {
                    let previous = *lock_mutex(&loop_terminal_addr);
                    if previous != Some(peer) {
                        loop_diag.info(&format!(
                            "TERMINAL_LEARN peer={peer} previous={previous:?}"
                        ));
                    }
                    *lock_mutex(&loop_terminal_addr) = Some(peer);
                    *lock_mutex(&loop_last_terminal_seen) = Some(Instant::now());
                    // 终端从无到有时上报连接状态，前端据此显示「已连接」。
                    if !loop_terminal_connected.swap(true, Ordering::SeqCst) {
                        update_status(
                            &loop_ctx,
                            ConnState::Running,
                            None,
                            Some(true),
                            None,
                            &format!("终端已接入 {peer}"),
                        );
                    }
                }
                let data_event = if from_platform {
                    RelayDataEvent::new(loop_ctx.instance_id.clone(), direction, &bytes)
                } else {
                    RelayDataEvent::with_peer(loop_ctx.instance_id.clone(), direction, &bytes, peer)
                };
                loop_ctx.sink.emit_data(data_event);

                // 周期统计代替逐包写盘：既能看到流量趋势，又不拖慢转发。
                match direction {
                    Direction::RR => {
                        stats_rr += 1;
                        stats_rr_bytes += size as u64;
                    }
                    Direction::LR => {
                        stats_lr += 1;
                        stats_lr_bytes += size as u64;
                    }
                }
                if stats_start.elapsed() >= DIAG_STATS_INTERVAL {
                    loop_diag.info(&format!(
                        "STATS rr={stats_rr} lr={stats_lr} rr_bytes={stats_rr_bytes} lr_bytes={stats_lr_bytes} last_send_target={last_send_target:?}"
                    ));
                    stats_start = Instant::now();
                    stats_rr = 0;
                    stats_lr = 0;
                    stats_rr_bytes = 0;
                    stats_lr_bytes = 0;
                }

                if limit > 0 && size > limit as usize {
                    if should_emit_limit_alert(&mut lock_mutex(&last_alert), Instant::now()) {
                        loop_ctx.sink.emit_error(RelayError::recv_limit_exceeded(
                            &loop_ctx.instance_id,
                            size,
                            limit,
                        ));
                        update_status(
                            &loop_ctx,
                            ConnState::Running,
                            None,
                            None,
                            None,
                            &format!(
                                "报文 {size} 字节超过上限 {limit} 字节（已完整保留，未截断）"
                            ),
                        );
                    }
                }

                if loop_ctx.forward_flag.load(Ordering::Relaxed) {
                    // 平台下发（RR）需要终端地址；终端未接入时跳过转发，避免每包报错刷屏。
                    let target = if from_platform {
                        match *lock_mutex(&loop_terminal_addr) {
                            Some(addr) => addr,
                            None => continue,
                        }
                    } else {
                        platform_addr
                    };
                    last_send_target = Some(target);
                    if let Err(err) = loop_socket.send_to(&bytes, target).await {
                        // 同上：10054 是上一次 ICMP 的延迟副作用，不代表本次转发链路故障。
                        if is_transient_udp_error(&err) {
                            loop_diag.warn(&format!(
                                "ICMP_RESET(10054) on send ignored; target={target}"
                            ));
                            continue;
                        }
                        loop_diag.error(&format!(
                            "SEND_FAIL target={target} dir={:?} bytes={} err={err} raw={:?}",
                            direction,
                            bytes.len(),
                            err.raw_os_error()
                        ));
                        loop_ctx.sink.emit_error(RelayError::io_error(
                            &loop_ctx.instance_id,
                            &format!("UDP 转发失败: {err}"),
                        ));
                        update_status(
                            &loop_ctx,
                            ConnState::Error,
                            Some(false),
                            Some(false),
                            None,
                            "UDP 转发失败",
                        );
                    }
                }
            }
        });
        lock_mutex(&self.tasks).push(task);

        // 终端超时看门狗：每 5s 检查，超过 60s 未上报则清除转发目标并上报「未连接」。
        let watchdog_ctx = ctx.clone();
        let watchdog_addr = self.terminal_addr.clone();
        let watchdog_seen = self.last_terminal_seen.clone();
        let watchdog_connected = self.terminal_connected.clone();
        let watchdog = tokio::spawn(async move {
            let mut ticker = tokio::time::interval(TERMINAL_CHECK_INTERVAL);
            ticker.tick().await; // 首次立即跳过，避免刚启动就误判
            loop {
                ticker.tick().await;
                if !watchdog_connected.load(Ordering::SeqCst) {
                    continue;
                }
                let expired = match *lock_mutex(&watchdog_seen) {
                    Some(at) => at.elapsed() >= TERMINAL_TIMEOUT,
                    None => true,
                };
                if expired {
                    watchdog_diag.warn("TERMINAL_TIMEOUT terminal target cleared after 60s");
                    *lock_mutex(&watchdog_addr) = None;
                    watchdog_connected.store(false, Ordering::SeqCst);
                    update_status(
                        &watchdog_ctx,
                        ConnState::Running,
                        None,
                        Some(false),
                        None,
                        "终端超时未上报，已断开",
                    );
                }
            }
        });
        lock_mutex(&self.tasks).push(watchdog);
        Ok(())
    }

    pub async fn stop(&self, ctx: &RelayContext) {
        RelayDiagLog::new(&self.log_dir, &ctx.instance_id, "udp").info("STOP");
        self.abort_and_wait().await;
        *self.socket.lock().await = None;
        *lock_mutex(&self.platform_addr) = None;
        *lock_mutex(&self.terminal_addr) = None;
        *lock_mutex(&self.last_terminal_seen) = None;
        self.terminal_connected.store(false, Ordering::SeqCst);
        self.active.store(false, Ordering::Relaxed);
        update_status(
            ctx,
            ConnState::Idle,
            Some(false),
            Some(false),
            Some(false),
            "UDP关闭.",
        );
    }

    pub async fn send_to_platform(&self, bytes: Vec<u8>) -> Result<(), RelayError> {
        let socket = self.socket.lock().await.clone();
        let target = *lock_mutex(&self.platform_addr);
        match (socket, target) {
            (Some(socket), Some(target)) => socket
                .send_to(&bytes, target)
                .await
                .map(|_| ())
                .map_err(|err| RelayError::io_error("", &err.to_string())),
            _ => Err(RelayError::not_connected("")),
        }
    }

    pub async fn send_to_terminal(&self, bytes: Vec<u8>) -> Result<(), RelayError> {
        let socket = self.socket.lock().await.clone();
        let target = *lock_mutex(&self.terminal_addr);
        match (socket, target) {
            (Some(socket), Some(target)) => socket
                .send_to(&bytes, target)
                .await
                .map(|_| ())
                .map_err(|err| RelayError::io_error("", &err.to_string())),
            _ => Err(RelayError::no_terminal("")),
        }
    }

    pub fn is_active(&self) -> bool {
        self.active.load(Ordering::Relaxed)
    }

    pub fn has_terminal(&self) -> bool {
        lock_mutex(&self.terminal_addr).is_some()
    }

    /// 同步中止（Drop 使用），不等待任务释放资源。
    fn abort_tasks(&self) {
        let handles: Vec<JoinHandle<()>> = lock_mutex(&self.tasks).drain(..).collect();
        for handle in handles {
            handle.abort();
        }
    }

    /// 停止时等待任务真正结束，确保 socket 释放后端口可立即复用。
    async fn abort_and_wait(&self) {
        let handles: Vec<JoinHandle<()>> = lock_mutex(&self.tasks).drain(..).collect();
        for handle in &handles {
            handle.abort();
        }
        for handle in handles {
            let _ = handle.await;
        }
    }
}

impl Drop for UdpRelay {
    fn drop(&mut self) {
        self.abort_tasks();
    }
}

#[cfg(test)]
mod tests {
    use super::is_transient_udp_error;
    use std::io::{Error, ErrorKind};

    #[test]
    fn wsaeconnreset_is_transient() {
        // Windows 的 WSAECONNRESET；raw_os_error 在任何平台都能构造，便于跨平台验证。
        assert!(is_transient_udp_error(&Error::from_raw_os_error(10054)));
        assert!(is_transient_udp_error(&Error::new(
            ErrorKind::ConnectionReset,
            "connection reset"
        )));
    }

    #[test]
    fn other_io_errors_are_fatal() {
        assert!(!is_transient_udp_error(&Error::new(ErrorKind::Other, "io failure")));
        assert!(!is_transient_udp_error(&Error::from_raw_os_error(10061))); // WSAECONNREFUSED
    }
}
