//! TCP 转发：作为客户端连接平台、作为服务端监听本地端口，两条链路并发双向透传。

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::tcp::OwnedWriteHalf;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio::task::AbortHandle;

use super::diag_log::RelayDiagLog;
use super::recorder::AnomalyEvent;
use super::{lock_mutex, resolve_socket_addr, FrameSplitter, RelayContext};
use crate::error::RelayError;
use crate::models::config::TcpConfig;
use crate::models::events::{ConnState, Direction, InstanceStatus, RelayDataEvent};

pub type TcpWriterHandle = Arc<tokio::sync::Mutex<Option<OwnedWriteHalf>>>;

/// 统一更新状态并通过同一个 InstanceStatus 推送 relay://status。
/// 新终端抢占旧连接时的系统事件文案。含「终端」让地址列指向本地监听端口，
/// 含「连接」让结果列显示「连接」、语调为 ok（这是正常替换，不是故障）。
pub const TERMINAL_REPLACED_MESSAGE: &str = "终端连接已由新接入替换";

pub(crate) fn update_status(
    ctx: &RelayContext,
    state: ConnState,
    platform: Option<bool>,
    terminal: Option<bool>,
    listening: Option<bool>,
    message: &str,
) {
    let snapshot = {
        let mut status = lock_mutex(&ctx.status);
        status.state = state;
        if let Some(value) = platform {
            status.platform_connected = value;
        }
        if let Some(value) = terminal {
            status.terminal_connected = value;
        }
        if let Some(value) = listening {
            status.terminal_listening = value;
        }
        status.message = message.to_string();
        status.clone()
    };
    ctx.sink.emit_status(snapshot);
}

/// 取变更前的状态快照。所有异常埋点必须在 `update_status()` 之前调用它，
/// 否则 prev_* 会被新状态覆盖，失去「异常前后连接位」这条证据链。
fn capture_prev(ctx: &RelayContext) -> InstanceStatus {
    lock_mutex(&ctx.status).clone()
}

/// 上报一条 TCP 异常：prev 为变更前快照，next 取当前共享状态。
/// 只加可观测性，不改变任何 stop/abort/watchdog/重连行为。
fn emit_tcp_anomaly(
    ctx: &RelayContext,
    prev: &InstanceStatus,
    reason_code: &str,
    source: &str,
    endpoint: &str,
    os_error: Option<i32>,
    message: &str,
) {
    let next = lock_mutex(&ctx.status).clone();
    let event = AnomalyEvent::new(
        &ctx.instance_id,
        reason_code,
        source,
        "TCP",
        endpoint,
        os_error,
        message,
        prev,
        &next,
    );
    ctx.sink.emit_anomaly(event);
}

/// 平台链路断开时的收尾：清活跃标记 + 释放写半流。
///
/// 必须在 reader 检测到 EOF/错误时同步调用。若只上报状态而保留这两项，
/// 终端侧数据会持续写入已死的 socket，Windows 上每次都报 os error 10053
/// （WSAECONNABORTED），且新终端接入会被误判为 Running「双向透传」。
/// 释放写半流后，写入任务拿不到 stream 会静默丢弃，不再刷屏报错；
/// 重新 connect_platform 会重建写半流并重置活跃标记。
async fn clear_platform_link(active: &AtomicBool, writer: &TcpWriterHandle) {
    active.store(false, Ordering::Relaxed);
    *writer.lock().await = None;
}

/// 终端链路断开时的收尾：释放写半流。
/// 与平台侧对称——终端 EOF/读错误后若不释放，平台回复会被写进死 socket，
/// Windows 上触发 os error 10053。释放后写入任务发现无 writer 会静默丢弃并节流记录。
async fn clear_terminal_writer(writer: &TcpWriterHandle) {
    *writer.lock().await = None;
}

/// 平台链路的全部共享句柄。抽出成独立结构，让「断连后的重连 task」能持有
/// 与 connect_platform 相同的能力，而不依赖 &mut self（reader 已在 spawn 闭包里）。
#[derive(Clone)]
struct PlatformLink {
    writer: TcpWriterHandle,
    reader: Arc<Mutex<Option<AbortHandle>>>,
    active: Arc<AtomicBool>,
    connected_at: Arc<Mutex<Option<Instant>>>,
    last_activity: Arc<Mutex<Option<Instant>>>,
    /// 用户是否允许重连：主动 disconnect/stop 时置 false，阻止断连后的自动重连。
    reconnect_enabled: Arc<AtomicBool>,
    /// 当前重连 task 句柄，避免重复拉起。
    reconnect_task: Arc<Mutex<Option<AbortHandle>>>,
    /// 所有 task 句柄（供 stop 统一 abort），首次连接与重连共用。
    tasks: Arc<Mutex<Vec<AbortHandle>>>,
    terminal_tx: mpsc::UnboundedSender<Vec<u8>>,
    diag: RelayDiagLog,
}

#[derive(Clone)]
pub struct TcpRelay {
    cfg: TcpConfig,
    /// 保留 ctx 供 Drop 记录 TCP_DROP_ABORT（实例销毁时的被动中止）。
    ctx: RelayContext,
    platform_writer: TcpWriterHandle,
    terminal_writer: TcpWriterHandle,
    platform_tx: mpsc::UnboundedSender<Vec<u8>>,
    terminal_tx: mpsc::UnboundedSender<Vec<u8>>,
    platform_reader: Arc<Mutex<Option<AbortHandle>>>,
    terminal_reader: Arc<Mutex<Option<AbortHandle>>>,
    listener_task: Arc<Mutex<Option<AbortHandle>>>,
    tasks: Arc<Mutex<Vec<AbortHandle>>>,
    platform_active: Arc<AtomicBool>,
    listening: Arc<AtomicBool>,
    /// 平台连接建立时刻与最后一次数据活动时刻，用于断连时输出存活/空闲时长，
    /// 判断是否为对端空闲超时（诊断日志可读信息，不参与任何控制流）。
    platform_connected_at: Arc<Mutex<Option<Instant>>>,
    platform_last_activity: Arc<Mutex<Option<Instant>>>,
    /// 平台链路共享句柄（供重连 task 使用）。
    link: PlatformLink,
    /// 每任务独立诊断日志：{app_config_dir}/logs/tcp-{instance_id}.log
    diag: RelayDiagLog,
}

impl TcpRelay {
    pub fn new(cfg: TcpConfig, ctx: &RelayContext, log_dir: PathBuf) -> Self {
        let diag = RelayDiagLog::new(&log_dir, &ctx.instance_id, "tcp");
        let platform_writer: TcpWriterHandle = Arc::new(tokio::sync::Mutex::new(None));
        let terminal_writer: TcpWriterHandle = Arc::new(tokio::sync::Mutex::new(None));
        let (platform_tx, mut platform_rx) = mpsc::unbounded_channel::<Vec<u8>>();
        let (terminal_tx, mut terminal_rx) = mpsc::unbounded_channel::<Vec<u8>>();
        // 诊断用时间戳：连接时刻与最后活动时刻，spawn 的任务与 Self 共享同一份。
        let connected_at: Arc<Mutex<Option<Instant>>> = Arc::new(Mutex::new(None));
        let last_activity: Arc<Mutex<Option<Instant>>> = Arc::new(Mutex::new(None));
        let platform_reader: Arc<Mutex<Option<AbortHandle>>> = Arc::new(Mutex::new(None));
        let reconnect_enabled = Arc::new(AtomicBool::new(cfg.auto_reconnect));
        let reconnect_task: Arc<Mutex<Option<AbortHandle>>> = Arc::new(Mutex::new(None));
        let tasks: Arc<Mutex<Vec<AbortHandle>>> = Arc::new(Mutex::new(Vec::new()));
        let link = PlatformLink {
            writer: platform_writer.clone(),
            reader: platform_reader.clone(),
            active: Arc::new(AtomicBool::new(false)),
            connected_at: connected_at.clone(),
            last_activity: last_activity.clone(),
            reconnect_enabled: reconnect_enabled.clone(),
            reconnect_task: reconnect_task.clone(),
            tasks: tasks.clone(),
            terminal_tx: terminal_tx.clone(),
            diag: diag.clone(),
        };

        // 两条长驻写入任务：手动发送与转发都通过 channel 汇入，避免多处同时持有写半流。
        let writer = platform_writer.clone();
        let writer_ctx = ctx.clone();
        let platform_writer_diag = diag.clone();
        let platform_connected_at = connected_at.clone();
        tokio::spawn(async move {
            // 平台写半流已释放（断连后）时数据会被静默丢弃；节流记录首条与每 100 条，
            // 避免用户看到「连接中但无数据」却查不到任何线索。
            let mut dropped = 0u64;
            while let Some(bytes) = platform_rx.recv().await {
                let mut guard = writer.lock().await;
                if guard.is_none() {
                    dropped += 1;
                    if dropped == 1 || dropped % 100 == 0 {
                        platform_writer_diag.warn(&format!(
                            "PLATFORM_WRITE_DROPPED bytes={bytes_len} dropped_total={dropped} (no writer)",
                            bytes_len = bytes.len()
                        ));
                    }
                    continue;
                }
                if let Some(stream) = guard.as_mut() {
                    if let Err(err) = stream.write_all(&bytes).await {
                        let age_ms = lock_mutex(&platform_connected_at)
                            .map(|v| v.elapsed())
                            .map(|d| d.as_millis())
                            .unwrap_or(0);
                        platform_writer_diag.error(&format!(
                            "PLATFORM_WRITE_FAIL bytes={} err={err} raw={:?} age_ms={age_ms}",
                            bytes.len(),
                            err.raw_os_error()
                        ));
                        let prev = capture_prev(&writer_ctx);
                        emit_tcp_anomaly(
                            &writer_ctx,
                            &prev,
                            "TCP_PLATFORM_WRITE_ERROR",
                            "error",
                            "platform",
                            err.raw_os_error(),
                            &format!("写入平台失败: {err}"),
                        );
                    }
                }
            }
        });

        let writer = terminal_writer.clone();
        let writer_ctx = ctx.clone();
        let terminal_writer_diag = diag.clone();
        tokio::spawn(async move {
            // 终端未接入（或已断开）时，平台回复无处可去：静默丢弃并节流记录，
            // 不再往死 socket 写触发 os error 10053 刷屏（与平台写入任务对称）。
            let mut dropped = 0u64;
            while let Some(bytes) = terminal_rx.recv().await {
                let mut guard = writer.lock().await;
                if guard.is_none() {
                    dropped += 1;
                    if dropped == 1 || dropped % 100 == 0 {
                        terminal_writer_diag.warn(&format!(
                            "TERMINAL_WRITE_DROPPED bytes={bytes_len} dropped_total={dropped} (no terminal)",
                            bytes_len = bytes.len()
                        ));
                    }
                    continue;
                }
                if let Some(stream) = guard.as_mut() {
                    if let Err(err) = stream.write_all(&bytes).await {
                        terminal_writer_diag.error(&format!(
                            "TERMINAL_WRITE_FAIL bytes={} err={err} raw={:?}",
                            bytes.len(),
                            err.raw_os_error()
                        ));
                        let prev = capture_prev(&writer_ctx);
                        emit_tcp_anomaly(
                            &writer_ctx,
                            &prev,
                            "TCP_TERMINAL_WRITE_ERROR",
                            "error",
                            "terminal",
                            err.raw_os_error(),
                            &format!("写入终端失败: {err}"),
                        );
                    }
                }
            }
        });

        Self {
            cfg,
            ctx: ctx.clone(),
            platform_writer,
            terminal_writer,
            platform_tx,
            terminal_tx,
            platform_reader,
            terminal_reader: Arc::new(Mutex::new(None)),
            listener_task: Arc::new(Mutex::new(None)),
            tasks,
            platform_active: link.active.clone(),
            listening: Arc::new(AtomicBool::new(false)),
            platform_connected_at: connected_at,
            platform_last_activity: last_activity,
            link,
            diag,
        }
    }

    /// 平台链路被动断开后尝试自动重连。由 reader task 在断连时调用。
    ///
    /// 重连条件：配置开启 auto_reconnect 且用户未主动断开（reconnect_enabled=true）。
    /// 退避：1s → 3s → 5s → 10s → 30s（上限），避免平台故障时高频冲击。
    /// 每次尝试/成功/失败都写诊断日志与异常事件，便于回溯断开原因与恢复过程。
    fn spawn_reconnect_from_link(
        link: &PlatformLink,
        cfg: &TcpConfig,
        ctx: &RelayContext,
        reason: &str,
    ) {
        if !cfg.auto_reconnect {
            link.diag.info(&format!(
                "RECONNECT_SKIP reason={reason} (auto_reconnect=false)"
            ));
            return;
        }
        // 用户主动断开后禁止重连：即使断连事件晚到也不再拉起。
        if !link.reconnect_enabled.load(Ordering::Relaxed) {
            link.diag.info(&format!("RECONNECT_SKIP reason={reason} (user_disabled)"));
            return;
        }
        // 已有重连 task 在跑则不重复拉起。
        {
            let guard = lock_mutex(&link.reconnect_task);
            if guard.is_some() {
                link.diag.info(&format!("RECONNECT_SKIP reason={reason} (already_running)"));
                return;
            }
        }
        let link_for_task = link.clone();
        let cfg = cfg.clone();
        let ctx = ctx.clone();
        let reason = reason.to_string();
        let task = tokio::spawn(async move {
            Self::reconnect_loop(link_for_task, cfg, ctx, reason).await;
        });
        *lock_mutex(&link.reconnect_task) = Some(task.abort_handle());
    }

    /// 重连循环本体（静态：只持有可 clone 的句柄，不依赖 &mut self）。
    async fn reconnect_loop(link: PlatformLink, cfg: TcpConfig, ctx: RelayContext, reason: String) {
        const BACKOFF_MS: &[u64] = &[1_000, 3_000, 5_000, 10_000, 30_000];
        let mut attempt = 0u32;
        link.diag.info(&format!(
            "RECONNECT_BEGIN reason={reason} target={}:{} auto=true",
            cfg.platform_ip, cfg.platform_port
        ));
        loop {
            if !link.reconnect_enabled.load(Ordering::Relaxed) {
                link.diag.info("RECONNECT_ABORT user_disabled");
                break;
            }
            let delay = BACKOFF_MS[(attempt as usize).min(BACKOFF_MS.len() - 1)];
            tokio::time::sleep(Duration::from_millis(delay)).await;
            attempt += 1;
            if !link.reconnect_enabled.load(Ordering::Relaxed) {
                link.diag.info("RECONNECT_ABORT user_disabled_during_backoff");
                break;
            }

            let prev = capture_prev(&ctx);
            link.diag.info(&format!(
                "RECONNECT_TRY attempt={attempt} delay_ms={delay} target={}:{}",
                cfg.platform_ip, cfg.platform_port
            ));

            let addr = match resolve_socket_addr(&cfg.platform_ip, cfg.platform_port, &ctx.instance_id).await {
                Ok(addr) => addr,
                Err(err) => {
                    link.diag.error(&format!("RECONNECT_RESOLVE_FAIL attempt={attempt} err={}", err.message));
                    emit_tcp_anomaly(
                        &ctx,
                        &prev,
                        "TCP_RECONNECT_RESOLVE_FAIL",
                        "error",
                        "platform",
                        None,
                        &format!("重连地址解析失败: {}", err.message),
                    );
                    continue;
                }
            };
            let connect = tokio::time::timeout(Duration::from_secs(5), TcpStream::connect(addr)).await;
            let stream = match connect {
                Ok(Ok(stream)) => stream,
                Ok(Err(err)) => {
                    link.diag.error(&format!(
                        "RECONNECT_FAIL attempt={attempt} err={err} raw={:?}",
                        err.raw_os_error()
                    ));
                    emit_tcp_anomaly(
                        &ctx,
                        &prev,
                        "TCP_RECONNECT_FAIL",
                        "error",
                        "platform",
                        err.raw_os_error(),
                        &format!("自动重连失败: {err}"),
                    );
                    continue;
                }
                Err(_) => {
                    link.diag.error(&format!("RECONNECT_TIMEOUT attempt={attempt}"));
                    emit_tcp_anomaly(
                        &ctx,
                        &prev,
                        "TCP_RECONNECT_TIMEOUT",
                        "error",
                        "platform",
                        None,
                        "自动重连超时",
                    );
                    continue;
                }
            };

            // 连上了：重建读写半流与状态。reader 的注册交给 start_reader_task，
            // 后者会在再次断连时重新拉起本重连循环。
            let (reader, writer) = stream.into_split();
            *link.writer.lock().await = Some(writer);
            link.active.store(true, Ordering::Relaxed);
            let now = Instant::now();
            *lock_mutex(&link.connected_at) = Some(now);
            *lock_mutex(&link.last_activity) = Some(now);
            link.diag.info(&format!(
                "RECONNECT_OK attempt={attempt} peer={addr}"
            ));
            update_status(
                &ctx,
                ConnState::Connected,
                Some(true),
                None,
                None,
                "平台服务器已连接（自动重连）",
            );
            emit_tcp_anomaly(
                &ctx,
                &prev,
                "TCP_RECONNECT_OK",
                "system",
                "platform",
                None,
                &format!("自动重连成功，尝试 {attempt} 次"),
            );
            // 启动新 reader：后续若再断连，会再次触发本重连循环。
            Self::start_reader_task(link.clone(), reader, cfg, &ctx);
            *lock_mutex(&link.reconnect_task) = None;
            return;
        }
        // 循环因用户禁用而退出。
        *lock_mutex(&link.reconnect_task) = None;
    }

    /// 启动平台 reader task；断连时清链路并按配置触发自动重连。
    /// connect_platform 与 reconnect_loop 共用，避免两处重复实现断开语义。
    fn start_reader_task(
        link: PlatformLink,
        mut reader: tokio::net::tcp::OwnedReadHalf,
        cfg: TcpConfig,
        ctx: &RelayContext,
    ) {
        let reader_ctx = ctx.clone();
        let platform_active = link.active.clone();
        let platform_writer = link.writer.clone();
        let platform_connected_at = link.connected_at.clone();
        let platform_last_activity = link.last_activity.clone();
        let reader_diag = link.diag.clone();
        let terminal_tx = link.terminal_tx.clone();
        let reconnect_link = link.clone();
        let reconnect_cfg = cfg.clone();
        let task = tokio::spawn(async move {
            // 断连诊断：存活时长与最后一次读活动距今时长，用于识别对端空闲超时。
            let link_stats = || {
                let age = lock_mutex(&platform_connected_at)
                    .map(|v| v.elapsed())
                    .map(|d| d.as_millis())
                    .unwrap_or(0);
                let idle = lock_mutex(&platform_last_activity)
                    .map(|v| v.elapsed())
                    .map(|d| d.as_millis())
                    .unwrap_or(0);
                (age, idle)
            };
            let mut buffer = vec![0u8; 65_536];
            let mut splitter = FrameSplitter::new();
            loop {
                match reader.read(&mut buffer).await {
                    Ok(0) => {
                        if let Some(pending) = splitter.flush() {
                            reader_ctx.sink.emit_data(RelayDataEvent::new(
                                reader_ctx.instance_id.clone(),
                                Direction::RR,
                                &pending,
                            ));
                        }
                        let (age_ms, idle_ms) = link_stats();
                        reader_diag.warn(&format!(
                            "PLATFORM_EOF peer_closed age_ms={age_ms} idle_ms={idle_ms}"
                        ));
                        let prev = capture_prev(&reader_ctx);
                        clear_platform_link(&platform_active, &platform_writer).await;
                        update_status(
                            &reader_ctx,
                            ConnState::Error,
                            Some(false),
                            None,
                            None,
                            "服务器端 … 已经断开",
                        );
                        emit_tcp_anomaly(
                            &reader_ctx,
                            &prev,
                            "TCP_PLATFORM_EOF",
                            "error",
                            "platform",
                            None,
                            "服务器端 … 已经断开",
                        );
                        // 被动断开：按配置触发自动重连（用户主动断开时 reconnect_enabled=false）。
                        Self::spawn_reconnect_from_link(&reconnect_link, &reconnect_cfg, &reader_ctx, "PLATFORM_EOF");
                        break;
                    }
                    Ok(size) => {
                        *lock_mutex(&platform_last_activity) = Some(Instant::now());
                        let bytes = buffer[..size].to_vec();
                        for frame in splitter.push(&bytes) {
                            reader_ctx.sink.emit_data(RelayDataEvent::new(
                                reader_ctx.instance_id.clone(),
                                Direction::RR,
                                &frame,
                            ));
                        }
                        if reader_ctx.forward_flag.load(Ordering::Relaxed) {
                            let _ = terminal_tx.send(bytes);
                        }
                    }
                    Err(err) => {
                        let (age_ms, idle_ms) = link_stats();
                        reader_diag.error(&format!(
                            "PLATFORM_READ_ERROR err={err} raw={:?} age_ms={age_ms} idle_ms={idle_ms}",
                            err.raw_os_error()
                        ));
                        let prev = capture_prev(&reader_ctx);
                        clear_platform_link(&platform_active, &platform_writer).await;
                        update_status(
                            &reader_ctx,
                            ConnState::Error,
                            Some(false),
                            None,
                            None,
                            "平台连接异常，读取失败",
                        );
                        emit_tcp_anomaly(
                            &reader_ctx,
                            &prev,
                            "TCP_PLATFORM_READ_ERROR",
                            "error",
                            "platform",
                            err.raw_os_error(),
                            &format!("平台读取失败: {err}"),
                        );
                        Self::spawn_reconnect_from_link(&reconnect_link, &reconnect_cfg, &reader_ctx, "PLATFORM_READ_ERROR");
                        break;
                    }
                }
            }
        });
        let handle = task.abort_handle();
        *lock_mutex(&link.reader) = Some(handle.clone());
        lock_mutex(&link.tasks).push(handle);
    }

    /// 连接平台并完成读半流转发循环注册。
    pub async fn connect_platform(
        &mut self,
        cfg: TcpConfig,
        ctx: &RelayContext,
    ) -> Result<(), RelayError> {
        // 显式连接（用户点击/首次启动）表示用户希望保持链路，重新允许自动重连。
        self.link.reconnect_enabled.store(cfg.auto_reconnect, Ordering::Relaxed);
        if let Some(handle) = lock_mutex(&self.platform_reader).take() {
            // 重复 connect 会无声 abort 旧 reader——这是「连接自动断开」的嫌疑路径之一。
            // 记录旧连接存活时长，便于区分「用户重连」与「内部重复调用顶掉连接」。
            let old_age = lock_mutex(&self.platform_connected_at)
                .map(|started| started.elapsed())
                .map(|d| d.as_millis())
                .unwrap_or(0);
            self.diag.warn(&format!(
                "CONNECT_SUPERSEDE old_age_ms={old_age} (old reader aborted)"
            ));
            handle.abort();
        }
        let was_active = self.platform_active.load(Ordering::Relaxed);
        *self.platform_writer.lock().await = None;
        self.platform_active.store(false, Ordering::Relaxed);
        *lock_mutex(&self.platform_connected_at) = None;
        *lock_mutex(&self.platform_last_activity) = None;
        self.diag.info(&format!(
            "CONNECT_BEGIN target={}:{} was_active={}",
            cfg.platform_ip, cfg.platform_port, was_active
        ));

        let addr = resolve_socket_addr(&cfg.platform_ip, cfg.platform_port, &ctx.instance_id).await?;
        let connect = tokio::time::timeout(Duration::from_secs(5), TcpStream::connect(addr)).await;
        let stream = match connect {
            Ok(Ok(stream)) => stream,
            Ok(Err(err)) => {
                self.diag.error(&format!(
                    "CONNECT_FAIL target={addr} err={err} raw={:?}",
                    err.raw_os_error()
                ));
                return Err(RelayError::connect_failed(&ctx.instance_id, &err.to_string()));
            }
            Err(_) => {
                self.diag.error(&format!("CONNECT_TIMEOUT target={addr}"));
                return Err(RelayError::connect_failed(&ctx.instance_id, "连接超时"));
            }
        };
        self.diag.info(&format!("CONNECT_OK peer={addr}"));

        let (reader, writer) = stream.into_split();
        *self.platform_writer.lock().await = Some(writer);
        self.platform_active.store(true, Ordering::Relaxed);
        let now = Instant::now();
        *lock_mutex(&self.platform_connected_at) = Some(now);
        *lock_mutex(&self.platform_last_activity) = Some(now);
        self.cfg = cfg.clone();

        // 统一走 start_reader_task：首次连接与自动重连共用同一套断连语义。
        Self::start_reader_task(self.link.clone(), reader, cfg, ctx);
        Ok(())
    }

    /// 绑定本地监听端口；端口占用统一映射 4001。
    pub async fn listen_terminal(&mut self, port: u16, ctx: &RelayContext) -> Result<(), RelayError> {
        if self.listening.load(Ordering::Relaxed) {
            return Err(RelayError::already_running(&ctx.instance_id));
        }
        if port == 0 {
            self.diag.error("LISTEN_INVALID port=0");
            return Err(RelayError::invalid_param(&ctx.instance_id, "本地监听端口不能为 0"));
        }
        self.diag.info(&format!("LISTEN_BEGIN port={port}"));
        let listener = match TcpListener::bind(("0.0.0.0", port)).await {
            Ok(listener) => listener,
            Err(err) if err.kind() == std::io::ErrorKind::AddrInUse => {
                self.diag.error(&format!("LISTEN_PORT_IN_USE port={port}"));
                let prev = capture_prev(ctx);
                emit_tcp_anomaly(
                    ctx,
                    &prev,
                    "TCP_PORT_IN_USE",
                    "error",
                    "listener",
                    err.raw_os_error(),
                    &format!("本地监听端口 {port} 已被占用"),
                );
                return Err(RelayError::port_in_use(&ctx.instance_id));
            }
            Err(err) => {
                self.diag.error(&format!(
                    "LISTEN_BIND_FAIL port={port} err={err} raw={:?}",
                    err.raw_os_error()
                ));
                let prev = capture_prev(ctx);
                emit_tcp_anomaly(
                    ctx,
                    &prev,
                    "TCP_BIND_ERROR",
                    "error",
                    "listener",
                    err.raw_os_error(),
                    &format!("本地监听端口 {port} 绑定失败: {err}"),
                );
                return Err(RelayError::io_error(&ctx.instance_id, &err.to_string()));
            }
        };
        self.listening.store(true, Ordering::Relaxed);
        self.diag.info(&format!("LISTEN_OK port={port}"));
        // 端口绑定成功即上报独立监听位，无需等终端 accept 才让前端得知监听已开启。
        update_status(
            ctx,
            ConnState::Listening,
            None,
            None,
            Some(true),
            "已开始监听，等待终端接入",
        );

        let accept_ctx = ctx.clone();
        let terminal_writer = self.terminal_writer.clone();
        let terminal_reader = self.terminal_reader.clone();
        let platform_tx = self.platform_tx.clone();
        let platform_active = self.platform_active.clone();
        let task = tokio::spawn(async move {
            loop {
                match listener.accept().await {
                    Ok((stream, _peer)) => {
                        if let Some(old) = lock_mutex(&terminal_reader).take() {
                            // 抢占替换旧终端：先上报系统事件，让前端看到旧连接被顶掉的原因，
                            // 否则旧任务被直接 abort、无任何提示，用户会误以为连接无故断开。
                            update_status(
                                &accept_ctx,
                                if platform_active.load(Ordering::Relaxed) {
                                    ConnState::Running
                                } else {
                                    ConnState::Listening
                                },
                                None,
                                Some(true),
                                None,
                                TERMINAL_REPLACED_MESSAGE,
                            );
                            old.abort();
                        }
                        let (mut reader, writer) = stream.into_split();
                        *terminal_writer.lock().await = Some(writer);
                        let platform_up = platform_active.load(Ordering::Relaxed);
                        let state = if platform_up {
                            ConnState::Running
                        } else {
                            ConnState::Listening
                        };
                        // 平台已断开时不能说「开始双向透传」——此时数据无处可去，
                        // 用户会误以为链路正常（日志里 10053 刷屏即源于此误判）。
                        let message = if platform_up {
                            "终端已接入，开始双向透传"
                        } else {
                            "终端已接入，等待平台连接"
                        };
                        update_status(
                            &accept_ctx,
                            state,
                            None,
                            Some(true),
                            None,
                            message,
                        );

                        let reader_ctx = accept_ctx.clone();
                        let platform_tx = platform_tx.clone();
                        // 终端断开时释放写半流：否则平台回复会写进死 socket 触发 10053。
                        let terminal_writer_for_reader = terminal_writer.clone();
                        let reader_task = tokio::spawn(async move {
                            let mut buffer = vec![0u8; 65_536];
                            // 终端方向同样按 808 帧边界拆帧，转发仍发原始读取块。
                            let mut splitter = FrameSplitter::new();
                            loop {
                                match reader.read(&mut buffer).await {
                                    Ok(0) => {
                                        if let Some(pending) = splitter.flush() {
                                            reader_ctx.sink.emit_data(RelayDataEvent::new(
                                                reader_ctx.instance_id.clone(),
                                                Direction::LR,
                                                &pending,
                                            ));
                                        }
                                        // 终端断开：释放写半流，避免平台回复写进死 socket。
                                        clear_terminal_writer(&terminal_writer_for_reader).await;
                                        let prev = capture_prev(&reader_ctx);
                                        update_status(
                                            &reader_ctx,
                                            ConnState::Listening,
                                            None,
                                            Some(false),
                                            None,
                                            "终端连接已断开，等待重新接入",
                                        );
                                        emit_tcp_anomaly(
                                            &reader_ctx,
                                            &prev,
                                            "TCP_TERMINAL_EOF",
                                            "error",
                                            "terminal",
                                            None,
                                            "终端连接已断开，等待重新接入",
                                        );
                                        break;
                                    }
                                    Ok(size) => {
                                        let bytes = buffer[..size].to_vec();
                                        for frame in splitter.push(&bytes) {
                                            reader_ctx.sink.emit_data(RelayDataEvent::new(
                                                reader_ctx.instance_id.clone(),
                                                Direction::LR,
                                                &frame,
                                            ));
                                        }
                                        if reader_ctx.forward_flag.load(Ordering::Relaxed) {
                                            let _ = platform_tx.send(bytes);
                                        }
                                    }
                                    Err(err) => {
                                        clear_terminal_writer(&terminal_writer_for_reader).await;
                                        let prev = capture_prev(&reader_ctx);
                                        update_status(
                                            &reader_ctx,
                                            ConnState::Error,
                                            None,
                                            Some(false),
                                            None,
                                            "终端连接异常，读取失败",
                                        );
                                        emit_tcp_anomaly(
                                            &reader_ctx,
                                            &prev,
                                            "TCP_TERMINAL_READ_ERROR",
                                            "error",
                                            "terminal",
                                            err.raw_os_error(),
                                            &format!("终端读取失败: {err}"),
                                        );
                                        break;
                                    }
                                }
                            }
                        });
                        *lock_mutex(&terminal_reader) = Some(reader_task.abort_handle());
                    }
                    Err(err) => {
                        // accept 失败此前是「假活」盲点：任务在跑但已无法接入新终端。
                        let prev = capture_prev(&accept_ctx);
                        emit_tcp_anomaly(
                            &accept_ctx,
                            &prev,
                            "TCP_ACCEPT_ERROR",
                            "error",
                            "listener",
                            err.raw_os_error(),
                            &format!("监听终端失败: {err}"),
                        );
                        break;
                    }
                }
            }
        });
        let handle = task.abort_handle();
        *lock_mutex(&self.listener_task) = Some(handle.clone());
        lock_mutex(&self.tasks).push(handle);
        Ok(())
    }

    pub fn disconnect_platform(&self, ctx: &RelayContext) {
        // 用户主动断开：先关掉重连开关并取消在途重连，避免刚断开又自动连上。
        self.link.reconnect_enabled.store(false, Ordering::Relaxed);
        if let Some(handle) = lock_mutex(&self.link.reconnect_task).take() {
            handle.abort();
            self.diag.info("RECONNECT_ABORT user_disconnect");
        }
        let age_ms = lock_mutex(&self.platform_connected_at)
            .map(|v| v.elapsed().as_millis())
            .unwrap_or(0);
        self.diag.info(&format!(
            "PLATFORM_DISCONNECT_USER age_ms={age_ms} (explicit stop)"
        ));
        *lock_mutex(&self.platform_connected_at) = None;
        *lock_mutex(&self.platform_last_activity) = None;
        // source=user：与被动异常区分，便于排查「用户主动停止」不是故障。
        // prev 必须在任何状态变更前取；emit 放到 update_status 之后，next 才是真实终态。
        let prev = capture_prev(ctx);
        if let Some(handle) = lock_mutex(&self.platform_reader).take() {
            handle.abort();
        }
        let writer = self.platform_writer.clone();
        tokio::spawn(async move {
            *writer.lock().await = None;
        });
        self.platform_active.store(false, Ordering::Relaxed);
        // listening=None：断开平台不得抹掉本地监听位，端口仍保持监听。
        update_status(
            ctx,
            ConnState::Idle,
            Some(false),
            None,
            None,
            "服务器端 … 已经断开",
        );
        emit_tcp_anomaly(
            ctx,
            &prev,
            "TCP_STOP_USER",
            "user",
            "platform",
            None,
            "用户主动断开平台连接",
        );
    }

    pub fn stop_listen(&self, ctx: &RelayContext) {
        self.diag.info("LISTEN_STOP_USER");
        // 同上：prev 先取，emit 在 update_status 之后，保证 prev/next 证据链真实。
        let prev = capture_prev(ctx);
        if let Some(handle) = lock_mutex(&self.listener_task).take() {
            handle.abort();
        }
        if let Some(handle) = lock_mutex(&self.terminal_reader).take() {
            handle.abort();
        }
        let writer = self.terminal_writer.clone();
        tokio::spawn(async move {
            *writer.lock().await = None;
        });
        self.listening.store(false, Ordering::Relaxed);
        update_status(
            ctx,
            ConnState::Idle,
            None,
            Some(false),
            Some(false),
            "服务器套接字连接已经关闭.",
        );
        emit_tcp_anomaly(
            ctx,
            &prev,
            "TCP_STOP_USER",
            "user",
            "listener",
            None,
            "用户主动关闭本地监听",
        );
    }

    /// 停止全部链路并释放端口（写入任务随实例销毁自然结束）。
    pub async fn stop(&self, ctx: &RelayContext) {
        self.link.reconnect_enabled.store(false, Ordering::Relaxed);
        if let Some(handle) = lock_mutex(&self.link.reconnect_task).take() {
            handle.abort();
        }
        self.diag.info("STOP");
        // 同上：prev 先取，emit 在 update_status 之后，保证 prev/next 证据链真实。
        let prev = capture_prev(ctx);
        let handles: Vec<AbortHandle> = lock_mutex(&self.tasks).drain(..).collect();
        for handle in handles {
            handle.abort();
        }
        *lock_mutex(&self.platform_reader) = None;
        *lock_mutex(&self.terminal_reader) = None;
        *lock_mutex(&self.listener_task) = None;
        *self.platform_writer.lock().await = None;
        *self.terminal_writer.lock().await = None;
        self.platform_active.store(false, Ordering::Relaxed);
        self.listening.store(false, Ordering::Relaxed);
        update_status(
            ctx,
            ConnState::Idle,
            Some(false),
            Some(false),
            None,
            "中转实例已停止，端口已释放",
        );
        emit_tcp_anomaly(
            ctx,
            &prev,
            "TCP_STOP_USER",
            "user",
            "process",
            None,
            "用户主动停止中转实例",
        );
    }

    pub fn send_to_platform(&self, bytes: Vec<u8>) -> Result<(), RelayError> {
        self.platform_tx
            .send(bytes)
            .map_err(|_| RelayError::not_connected(""))
    }

    pub fn send_to_terminal(&self, bytes: Vec<u8>) -> Result<(), RelayError> {
        self.terminal_tx
            .send(bytes)
            .map_err(|_| RelayError::no_terminal(""))
    }

    pub fn is_active(&self) -> bool {
        self.platform_active.load(Ordering::Relaxed) || self.listening.load(Ordering::Relaxed)
    }

    pub fn is_ready(&self) -> bool {
        self.platform_active.load(Ordering::Relaxed) && self.listening.load(Ordering::Relaxed)
    }

    /// 供上层接管读写半流使用；内部写入任务通过同一句柄工作。
    pub fn take_io_handles(&self) -> (TcpWriterHandle, TcpWriterHandle) {
        (self.platform_writer.clone(), self.terminal_writer.clone())
    }

    pub fn cfg(&self) -> &TcpConfig {
        &self.cfg
    }
}

impl Drop for TcpRelay {
    fn drop(&mut self) {
        // 实例被回收会无声 abort 所有任务（含平台 reader），不会有 EOF/读错误日志。
        // 这是「连接自动断开却查不到原因」的高嫌疑路径，必须留痕。
        let age_ms = lock_mutex(&self.platform_connected_at)
            .map(|v| v.elapsed().as_millis())
            .unwrap_or(0);
        self.diag.warn(&format!(
            "INSTANCE_DROP_ABORT platform_age_ms={age_ms} (tasks aborted, no EOF)"
        ));
        // source=system：实例被回收时任务被动中止，区别于用户显式停止。
        let prev = capture_prev(&self.ctx);
        emit_tcp_anomaly(
            &self.ctx,
            &prev,
            "TCP_DROP_ABORT",
            "system",
            "process",
            None,
            "实例销毁，转发任务被中止",
        );
        let handles: Vec<AbortHandle> = lock_mutex(&self.tasks).drain(..).collect();
        for handle in handles {
            handle.abort();
        }
    }
}

#[cfg(test)]
mod qa_anomaly_tests {
    use super::*;
    use crate::relay::recorder::{ANOMALY_LOG_FILE, RUNTIME_FILE, RuntimeRecorder};
    use crate::relay::EventSink;
    use std::sync::atomic::AtomicBool;

    /// 构造带真实 recorder 的 sink（无 AppHandle 亦可验证落盘证据链）。
    fn sink_with_recorder(dir: &std::path::Path) -> (EventSink, Arc<RuntimeRecorder>) {
        let recorder = Arc::new(RuntimeRecorder::new(dir.join(RUNTIME_FILE)));
        let sink = EventSink {
            app: None,
            pending: Arc::new(Mutex::new(Vec::new())),
            recorder: Some(recorder.clone()),
            status_log: None,
            status_payload_log: None,
        };
        (sink, recorder)
    }

    fn test_ctx(id: &str, sink: EventSink) -> RelayContext {
        RelayContext {
            instance_id: id.to_string(),
            sink,
            status: Arc::new(Mutex::new(InstanceStatus::new(id.to_string()))),
            forward_flag: Arc::new(AtomicBool::new(true)),
        }
    }

    fn temp_dir() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("usopp-tcp-qa-{}", uuid::Uuid::new_v4()));
        let _ = std::fs::create_dir_all(&dir);
        dir
    }

    /// 埋点验证：端口占用分支必须产出结构化 anomaly（原因码/协议/端点/OS 原始码），
    /// 并立即写入 app_config_dir 派生的 JSONL；返回码仍是既有 4001。
    #[tokio::test]
    async fn port_in_use_writes_anomaly_evidence_and_log() {
        let dir = temp_dir();
        let (sink, recorder) = sink_with_recorder(&dir);
        let ctx = test_ctx("qa-port-in-use", sink);

        let blocker = std::net::TcpListener::bind("0.0.0.0:0").expect("占用端口应成功");
        let port = blocker.local_addr().expect("读取端口应成功").port();
        let cfg = TcpConfig {
            local_listen_port: port,
            ..TcpConfig::default()
        };
        let mut relay = TcpRelay::new(cfg, &ctx, std::env::temp_dir());

        let err = relay
            .listen_terminal(port, &ctx)
            .await
            .expect_err("端口被占用应返回错误");
        assert_eq!(err.code, crate::error::ErrorCode::PortInUse.as_i32());

        let snapshot = recorder.snapshot();
        let anomalies = &snapshot
            .instances
            .get("qa-port-in-use")
            .expect("端口占用应创建实例异常记录")
            .anomaly_events;
        let hit = anomalies
            .iter()
            .find(|event| event.reason_code == "TCP_PORT_IN_USE")
            .expect("端口占用必须留下 TCP_PORT_IN_USE anomaly 证据");
        assert_eq!(hit.protocol, "TCP");
        assert_eq!(hit.endpoint, "listener");
        assert_eq!(hit.source, "error");
        assert!(hit.os_error.is_some(), "应保留 WSA/errno 原始错误码");
        assert_eq!(hit.prev_state, "IDLE");
        assert_eq!(hit.next_state, "IDLE", "该分支不改状态，前后应一致");

        let log_path = dir.join(ANOMALY_LOG_FILE);
        assert!(log_path.exists(), "异常日志应写在快照同目录");
        let log = std::fs::read_to_string(&log_path).expect("读取 JSONL 应成功");
        assert!(log.contains("TCP_PORT_IN_USE"), "JSONL 应含原因码");

        drop(relay);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 埋点验证：用户主动停止与实例销毁必须分别产出 user/system 来源的 anomaly，
    /// 且「前后状态/连接位」反映真实迁移（prev=Running/已连接，next=Idle/已断开）。
    #[tokio::test]
    async fn user_stop_and_drop_record_before_after_state() {
        let dir = temp_dir();
        let (sink, recorder) = sink_with_recorder(&dir);
        let ctx = test_ctx("qa-user-stop", sink);

        update_status(
            &ctx,
            ConnState::Running,
            Some(true),
            Some(true),
            None,
            "双向透传中",
        );

        {
            let relay = TcpRelay::new(TcpConfig::default(), &ctx, std::env::temp_dir());
            relay.stop(&ctx).await;

            let anomalies = recorder
                .snapshot()
                .instances
                .get("qa-user-stop")
                .expect("停止后实例应保留异常证据")
                .anomaly_events
                .clone();
            let hit = anomalies
                .iter()
                .find(|event| event.reason_code == "TCP_STOP_USER" && event.endpoint == "process")
                .expect("用户停止必须留下 TCP_STOP_USER anomaly 证据");
            assert_eq!(hit.source, "user");
            assert_eq!(hit.prev_state, "RUNNING");
            assert!(hit.prev_platform && hit.prev_terminal);
            assert_eq!(hit.next_state, "IDLE", "停止后的状态应为 IDLE");
            assert!(!hit.next_platform && !hit.next_terminal, "停止后连接位应全清");
        }

        // TcpRelay 销毁：被动中止需单独留痕，source=system。
        let anomalies = recorder
            .snapshot()
            .instances
            .get("qa-user-stop")
            .expect("实例销毁后异常证据应仍在")
            .anomaly_events
            .clone();
        let dropped = anomalies
            .iter()
            .find(|event| event.reason_code == "TCP_DROP_ABORT")
            .expect("实例销毁必须留下 TCP_DROP_ABORT anomaly 证据");
        assert_eq!(dropped.source, "system");
        assert_eq!(dropped.endpoint, "process");
        assert_eq!(dropped.protocol, "TCP");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
