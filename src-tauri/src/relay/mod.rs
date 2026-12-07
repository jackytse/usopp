//! 转发模块：事件出口、共享上下文与 TCP/UDP/任务实现。

pub mod forward;
pub mod frame;
pub mod instance;
pub mod manager;
pub mod recorder;
pub mod tcp;
pub mod diag_log;
pub mod udp;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter};

use crate::error::{ErrorCode, RelayError};
use crate::models::config::PersistedConfig;
use crate::models::events::{
    InstanceStatus, RelayDataEvent, RelayErrorEvent, EVENT_DATA, EVENT_ERROR, EVENT_STATUS,
};

pub use forward::ForwardTask;
pub use frame::FrameSplitter;
pub use instance::RelayInstance;
pub use manager::RelayManager;
pub use recorder::RuntimeRecorder;
pub use tcp::TcpRelay;
pub use udp::UdpRelay;

use crate::models::config::RelayMode;
use recorder::AnomalyEvent;

/// 数据事件批量窗口：32ms / 每批最多 200 条，避免高频 IPC 淹没 WebView。
pub const DATA_BATCH_WINDOW_MS: u64 = 32;
pub const DATA_BATCH_SIZE: usize = 200;

/// 事件出口：Tauri 模式下向 WebView emit；测试模式为空实现。
#[derive(Clone)]
pub struct EventSink {
    app: Option<AppHandle>,
    pending: Arc<Mutex<Vec<RelayDataEvent>>>,
    /// 运行时记录器：所有 data/status/error 事件都经此出口记录，null() 下为空。
    recorder: Option<Arc<RuntimeRecorder>>,
    /// 测试专用：记录 emit_status 的 message 序列；生产构造下为 None。
    status_log: Option<Arc<Mutex<Vec<String>>>>,
    /// 测试专用：记录回填计时后的完整 status（验证重连事件带真实计时）；生产为 None。
    status_payload_log: Option<Arc<Mutex<Vec<InstanceStatus>>>>,
}

/// 架构文档中的 TauriEventSink 即绑定 AppHandle 的 EventSink。
pub type TauriEventSink = EventSink;

impl EventSink {
    /// 桌面入口：构造记录器并复用既有 32ms flusher 做 1s 节流落盘。
    pub fn new(app: AppHandle, runtime_path: PathBuf) -> Self {
        let sink = Self {
            app: Some(app),
            pending: Arc::new(Mutex::new(Vec::new())),
            recorder: Some(Arc::new(RuntimeRecorder::new(runtime_path))),
            status_log: None,
            status_payload_log: None,
        };
        let flusher = sink.clone();
        // 本方法在 Tauri setup 回调中调用，该上下文没有 Tokio 1.x reactor。
        // 裸 tokio::spawn 会 panic（there is no reactor running），必须改用
        // Tauri 自带的 async runtime（底层为 Tokio），无需 UI 侧 reactor。
        tauri::async_runtime::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_millis(DATA_BATCH_WINDOW_MS));
            loop {
                ticker.tick().await;
                flusher.flush_data();
                flusher.tick_recorder_flush();
            }
        });
        sink
    }

    /// 无窗口的纯逻辑测试使用：不启动 ticker，也不产生文件 I/O。
    pub fn null() -> Self {
        Self {
            app: None,
            pending: Arc::new(Mutex::new(Vec::new())),
            recorder: None,
            status_log: None,
            status_payload_log: None,
        }
    }

    /// 测试专用：构造一个记录 status message 序列的 sink，用于断言系统事件上报。
    pub fn with_status_log() -> (Self, Arc<Mutex<Vec<String>>>) {
        let log = Arc::new(Mutex::new(Vec::new()));
        (
            Self {
                app: None,
                pending: Arc::new(Mutex::new(Vec::new())),
                recorder: None,
                status_log: Some(log.clone()),
                status_payload_log: None,
            },
            log,
        )
    }

    /// 取出与 sink 共享的同一个记录器，供 `app.manage()` 注册 IPC 状态。
    pub fn recorder(&self) -> Option<Arc<RuntimeRecorder>> {
        self.recorder.clone()
    }

    /// 测试专用：构造带记录器的 sink，并返回回填后的 status 快照 log。
    /// 用于验证 emit_status 推送前会把计时字段回填到 status（重连事件带真实计时）。
    pub fn with_recorder_and_status_log(
        recorder: Arc<RuntimeRecorder>,
    ) -> (Self, Arc<Mutex<Vec<InstanceStatus>>>) {
        let log = Arc::new(Mutex::new(Vec::new()));
        (
            Self {
                app: None,
                pending: Arc::new(Mutex::new(Vec::new())),
                recorder: Some(recorder),
                status_log: None,
                status_payload_log: Some(log.clone()),
            },
            log,
        )
    }

    /// 把配置中的地址簿同步给记录器，供系统事件地址列派生。
    pub fn update_address_book(&self, cfg: &PersistedConfig) {
        if let Some(recorder) = &self.recorder {
            recorder.update_address_book(cfg);
        }
    }

    /// 由 32ms flusher 调用；节流逻辑在 recorder 内部，不新增定时器。
    pub fn tick_recorder_flush(&self) {
        if let Some(recorder) = &self.recorder {
            recorder.tick_flush();
        }
    }

    pub fn emit_data(&self, event: RelayDataEvent) {
        // 先落内存环形缓冲，再发 WebView；记录失败不影响既有事件链路。
        if let Some(recorder) = &self.recorder {
            recorder.record_data(&event);
        }
        let batch: Vec<RelayDataEvent> = {
            let mut pending = lock_mutex(&self.pending);
            pending.push(event);
            if pending.len() >= DATA_BATCH_SIZE {
                pending.drain(..).collect()
            } else {
                Vec::new()
            }
        };
        if !batch.is_empty() {
            self.emit_batch(batch);
        }
    }

    /// 由 32ms 定时器调用，把窗口内积累的事件一次性推送。
    pub fn flush_data(&self) {
        let batch: Vec<RelayDataEvent> = lock_mutex(&self.pending).drain(..).collect();
        if !batch.is_empty() {
            self.emit_batch(batch);
        }
    }

    fn emit_batch(&self, batch: Vec<RelayDataEvent>) {
        if let Some(app) = &self.app {
            let _ = app.emit(EVENT_DATA, batch);
        }
    }

    pub fn emit_status(&self, status: InstanceStatus) {
        if let Some(log) = &self.status_log {
            lock_mutex(log).push(status.message.clone());
        }
        let mut status = status;
        if let Some(recorder) = &self.recorder {
            recorder.record_status(&status);
            // 计时由 recorder 维护：推事件前回填真实起点/累计，与 list_instances 同口径。
            // 否则重连瞬间的 Connected 事件不带计时，前端用本地时钟兜底导致运行时间重置。
            fill_status_timings(&mut status, recorder);
        }
        if let Some(log) = &self.status_payload_log {
            lock_mutex(log).push(status.clone());
        }
        if let Some(app) = &self.app {
            let _ = app.emit(EVENT_STATUS, status);
        }
    }

    pub fn emit_error(&self, error: RelayErrorEvent) {
        if let Some(recorder) = &self.recorder {
            recorder.record_error(&error);
        }
        if let Some(app) = &self.app {
            let _ = app.emit(EVENT_ERROR, error);
        }
    }

    /// 异常证据链出口：先由 recorder 独立记录（绕过普通错误去重），
    /// 再复用 relay://error 与 {code,message,instance_id} payload 推送到既有数据区。
    /// code=5002(AnomalyStop) 让前端能与普通错误区分，但不新增事件名/命令名/字段。
    pub fn emit_anomaly(&self, event: AnomalyEvent) {
        if let Some(recorder) = &self.recorder {
            recorder.record_anomaly(&event);
        }
        let message = if event.message.trim().is_empty() {
            event.reason_code.clone()
        } else {
            format!("{} [{}]", event.message.trim(), event.reason_code)
        };
        let payload = RelayError::new(ErrorCode::AnomalyStop, message, &event.instance_id);
        if let Some(app) = &self.app {
            let _ = app.emit(EVENT_ERROR, payload);
        }
    }
}

/// 所有转发组件共享的上下文。
#[derive(Clone)]
pub struct RelayContext {
    pub instance_id: String,
    pub sink: EventSink,
    pub status: Arc<Mutex<InstanceStatus>>,
    pub forward_flag: Arc<std::sync::atomic::AtomicBool>,
}

/// 中毒的 Mutex 视为可恢复：取内部值继续运行，避免单个任务 panic 拖垮应用。
pub(crate) fn lock_mutex<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 超限提示 1 秒去重，避免高频报文刷屏。
pub fn should_emit_limit_alert(last: &mut Option<Instant>, now: Instant) -> bool {
    if let Some(previous) = *last {
        if now.duration_since(previous) < Duration::from_secs(1) {
            return false;
        }
    }
    *last = Some(now);
    true
}

/// 去掉常见的 URL 前缀，得到可用于 DNS 解析的 host。
pub fn normalize_host(input: &str) -> String {
    let trimmed = input.trim();
    let without_scheme = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
        .unwrap_or(trimmed);
    without_scheme
        .split('/')
        .next()
        .unwrap_or("")
        .trim()
        .to_string()
}

/// 把 recorder 维护的运行计时回填到对外推送的 InstanceStatus。
/// 单一口径：状态事件与 list_instances 都走这里，避免某条路径漏带字段导致前端
/// 用本地时钟兜底、重连后运行时间重置。
pub(crate) fn fill_status_timings(status: &mut InstanceStatus, recorder: &RuntimeRecorder) {
    if let Some((started_at_ms, accumulated_ms)) = recorder.timings().get(&status.instance_id).copied() {
        status.started_at_ms = started_at_ms;
        status.accumulated_ms = accumulated_ms;
    }
}

/// 解析平台/终端地址；支持 IP 与域名。
pub async fn resolve_socket_addr(
    host: &str,
    port: u16,
    instance_id: &str,
) -> Result<SocketAddr, RelayError> {
    let normalized = normalize_host(host);
    if normalized.is_empty() || port == 0 {
        return Err(RelayError::invalid_param(
            instance_id,
            "IP/域名与端口不能为空",
        ));
    }
    let mut addresses = tokio::net::lookup_host((normalized.as_str(), port))
        .await
        .map_err(|err| RelayError::connect_failed(instance_id, &err.to_string()))?;
    addresses
        .next()
        .ok_or_else(|| RelayError::connect_failed(instance_id, "地址解析结果为空"))
}

/// 实例运行所需的协议（新建实例时由标签决定）。
pub fn default_mode() -> RelayMode {
    RelayMode::Tcp
}
