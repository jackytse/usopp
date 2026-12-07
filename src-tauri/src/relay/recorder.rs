//! 运行时数据持久化：环形缓冲、系统事件派生、节流落盘与快照读取。
//!
//! 设计约束（见 docs/system_design.md）：
//! - 快照单文件 `{app_config_dir}/usopp-runtime.txt`，内容为 snake_case JSON；
//! - 记录器挂在 `EventSink` 唯一出口，TCP/UDP 转发循环与 Manager 主动发送均覆盖；
//! - 落盘复用既有 32ms flusher，内部以 dirty + AtomicU64 节流到最多 1 次/秒；
//! - 关键状态（IDLE / ERROR / 连接位 true→false / error 事件）立即写盘；
//! - 不新增任何定时器、不新增依赖、坏数据一律静默回退空快照。

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use chrono::Utc;
use serde::{Deserialize, Serialize};

use crate::error::RelayError;
use crate::models::config::{PersistedConfig, RelayMode};
use crate::memory::{string_bytes, RelayMemoryCounts};
use crate::models::events::{ConnState, Direction, InstanceStatus, RelayDataEvent, RelayErrorEvent};
use crate::store::atomic_write_text;

use super::lock_mutex;

/// 快照格式版本；非法/缺失版本按 1 处理。
pub const SNAPSHOT_VERSION: u32 = 1;
/// 每实例保留的最近数据事件条数。
pub const MAX_DATA_PER_INSTANCE: usize = 0; // 0 = 无上限
/// 每实例保留的最近系统事件条数。
pub const MAX_SYSTEM_EVENTS_PER_INSTANCE: usize = 0; // 0 = 无上限
/// 每实例写入快照的最近图表桶数。
pub const MAX_BUCKETS: usize = 30;
/// 落盘节流窗口：1 秒最多一次（关键状态不受限）。
pub const FLUSH_INTERVAL_MS: u64 = 1000;
/// 快照文件上限，超出时按设计中的阶梯裁剪。
pub const MAX_RUNTIME_FILE_BYTES: usize = 128 * 1024 * 1024;
/// 快照文件名，与 `usopp-config.txt` 同级。
pub const RUNTIME_FILE: &str = "usopp-runtime.txt";
/// 异常日志 JSONL：与快照同目录（app_config_dir 派生），绝不写源码/仓库。
pub const ANOMALY_LOG_FILE: &str = "usopp-anomaly.log";
/// JSONL 上限 4MiB；超限后先轮转为 .old 再写新文件。
pub const MAX_ANOMALY_LOG_BYTES: u64 = 4 * 1024 * 1024;
/// 每实例异常条数上限（FIFO），避免快照无限增长。
pub const MAX_ANOMALY_EVENTS_PER_INSTANCE: usize = 500;
/// 异常独立限流窗口：同 instance_id|reason_code|endpoint 1 秒内只写首条。
pub const ANOMALY_DEDUPE_WINDOW_MS: i64 = 1000;
/// 被抑制次数的摘要原因码。
pub const ANOMALY_SUMMARY_REASON: &str = "ANOMALY_SUMMARY";

const MS_PER_BUCKET: i64 = 1000;
const UNKNOWN_ADDRESS: &str = "—";

fn system_now_ms() -> i64 {
    Utc::now().timestamp_millis().max(0)
}

fn default_version() -> u32 {
    SNAPSHOT_VERSION
}

fn default_direction() -> Direction {
    Direction::RR
}

pub(crate) fn state_name(state: ConnState) -> &'static str {
    match state {
        ConnState::Idle => "IDLE",
        ConnState::Connecting => "CONNECTING",
        ConnState::Connected => "CONNECTED",
        ConnState::Listening => "LISTENING",
        ConnState::Running => "RUNNING",
        ConnState::Error => "ERROR",
    }
}

fn is_active_state(state: ConnState) -> bool {
    matches!(state, ConnState::Connected | ConnState::Listening | ConnState::Running)
}

/// 顶层运行时快照：一次原子写覆盖全部实例。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub struct RuntimeSnapshot {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub instances: HashMap<String, InstanceRuntimeSnapshot>,
}

impl Default for RuntimeSnapshot {
    fn default() -> Self {
        Self {
            version: SNAPSHOT_VERSION,
            instances: HashMap::new(),
        }
    }
}

impl RuntimeSnapshot {
    /// 解析快照；坏 JSON / 非法结构一律回退空快照，绝不 panic。
    pub fn from_json(json: &str) -> Self {
        match serde_json::from_str::<Self>(json) {
            Ok(mut snapshot) => {
                if snapshot.version == 0 {
                    snapshot.version = SNAPSHOT_VERSION;
                }
                snapshot
            }
            Err(err) => {
                eprintln!("[usopp] 运行时快照解析失败，使用空快照: {err}");
                Self::default()
            }
        }
    }

    /// 序列化为紧凑 JSON，供测试与诊断使用。
    pub fn to_json(&self) -> Result<String, serde_json::Error> {
        serde_json::to_string(self)
    }
}

/// 单实例快照；缺字段由 serde 默认值兜底。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "snake_case", default)]
pub struct InstanceRuntimeSnapshot {
    pub data_events: Vec<RecordedDataEvent>,
    pub system_events: Vec<RecordedSystemEvent>,
    /// 结构化异常日志；旧快照缺该字段时反序列化为空。
    #[serde(default)]
    pub anomaly_events: Vec<AnomalyEvent>,
    pub last_status: Option<InstanceStatus>,
    pub started_at_ms: Option<i64>,
    pub accumulated_ms: i64,
    pub chart_buckets: Vec<RecordedBucket>,
    pub last_connection_sample_ms: i64,
    /// 全量累计计数：不受 data_events 环形缓冲（10000 条）裁剪，
    /// 刷新恢复时概览「收发报文」用它重建基线，避免数字卡在 10000。
    pub total_rr: u64,
    pub total_lr: u64,
    pub total_bytes: u64,
}

/// 数据事件只留原始字节的 hex（大写两位、无分隔），不存 text_preview。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "snake_case")]
pub struct RecordedDataEvent {
    #[serde(default = "default_direction")]
    pub direction: Direction,
    #[serde(default)]
    pub timestamp_ms: i64,
    #[serde(default)]
    pub payload_hex: String,
}

/// 系统事件字段与前端 `SystemEvent` 一一对应。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "snake_case", default)]
pub struct RecordedSystemEvent {
    pub instance_id: String,
    pub timestamp_ms: i64,
    pub kind: String,
    pub label: String,
    pub address: String,
    pub result: String,
    pub tone: String,
}

/// 结构化异常事件：阶段一「异常必有记录」的最小证据链。
///
/// `timestamp_ms` 由 recorder 覆盖为记录的时刻（调用方传 0）；
/// `prev_*` / `next_*` 是变更前后状态与三个连接位，`os_error` 是 Windows WSA 原始码。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "snake_case", default)]
pub struct AnomalyEvent {
    pub instance_id: String,
    pub timestamp_ms: i64,
    pub reason_code: String,
    /// user / system / error。
    pub source: String,
    /// TCP / UDP。
    pub protocol: String,
    /// platform / terminal / listener / process。
    pub endpoint: String,
    pub os_error: Option<i32>,
    pub message: String,
    pub prev_state: String,
    pub next_state: String,
    pub prev_platform: bool,
    pub prev_terminal: bool,
    pub prev_listening: bool,
    pub next_platform: bool,
    pub next_terminal: bool,
    pub next_listening: bool,
}

impl AnomalyEvent {
    /// 构造新异常；时间戳交给 recorder 统一填写，避免调用方时钟漂移。
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        instance_id: &str,
        reason_code: &str,
        source: &str,
        protocol: &str,
        endpoint: &str,
        os_error: Option<i32>,
        message: &str,
        prev: &InstanceStatus,
        next: &InstanceStatus,
    ) -> Self {
        Self {
            instance_id: instance_id.to_string(),
            timestamp_ms: 0,
            reason_code: reason_code.to_string(),
            source: source.to_string(),
            protocol: protocol.to_string(),
            endpoint: endpoint.to_string(),
            os_error,
            message: message.to_string(),
            prev_state: state_name(prev.state).to_string(),
            next_state: state_name(next.state).to_string(),
            prev_platform: prev.platform_connected,
            prev_terminal: prev.terminal_connected,
            prev_listening: prev.terminal_listening,
            next_platform: next.platform_connected,
            next_terminal: next.terminal_connected,
            next_listening: next.terminal_listening,
        }
    }
}

/// 1 秒图表桶，快照时由 data_events + connection_samples 聚合得到。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "snake_case", default)]
pub struct RecordedBucket {
    pub bucket_start_ms: i64,
    pub rr: u32,
    pub lr: u32,
    pub rr_bytes: u64,
    pub lr_bytes: u64,
    pub connections: u8,
    pub has_connection_sample: bool,
}

/// 实例地址簿：由 PersistedConfig 派生，供系统事件地址列复用。
#[derive(Debug, Clone, PartialEq)]
pub struct AddressBookEntry {
    pub platform_addr: String,
    pub terminal_addr: String,
}

impl Default for AddressBookEntry {
    fn default() -> Self {
        Self {
            platform_addr: UNKNOWN_ADDRESS.to_string(),
            terminal_addr: UNKNOWN_ADDRESS.to_string(),
        }
    }
}

/// 单实例内存态；dedupe 集合不进快照，重启后重新积累。
#[derive(Debug, Clone, Default)]
struct InstanceRuntimeState {
    data_events: VecDeque<RecordedDataEvent>,
    system_events: VecDeque<RecordedSystemEvent>,
    /// 异常证据链：清历史不清除，只在 FIFO 超限时淘汰最旧记录。
    anomaly_events: VecDeque<AnomalyEvent>,
    /// instance_id|reason_code|endpoint → (窗口起点, 被抑制次数)。
    anomaly_dedupe: HashMap<String, (i64, u32)>,
    last_status: Option<InstanceStatus>,
    started_at_ms: Option<i64>,
    accumulated_ms: i64,
    connection_samples: VecDeque<(i64, u8)>,
    last_connection_sample_ms: i64,
    total_rr: u64,
    total_lr: u64,
    total_bytes: u64,
    seen_status_keys: HashSet<String>,
    last_error_dedupe: Option<(String, i64)>,
}

impl InstanceRuntimeState {
    fn from_snapshot(snapshot: InstanceRuntimeSnapshot) -> Self {
        // 旧版快照无 total_* 字段（反序列化为 0）：用事件条数兜底，避免恢复后计数倒退。
        let data_events: VecDeque<RecordedDataEvent> = snapshot.data_events.into_iter().collect();
        let total_rr = if snapshot.total_rr == 0 {
            data_events.iter().filter(|e| e.direction == Direction::RR).count() as u64
        } else {
            snapshot.total_rr
        };
        let total_lr = if snapshot.total_lr == 0 {
            data_events.iter().filter(|e| e.direction == Direction::LR).count() as u64
        } else {
            snapshot.total_lr
        };
        let total_bytes = if snapshot.total_bytes == 0 {
            data_events
                .iter()
                .map(|e| (e.payload_hex.len() / 2) as u64)
                .sum()
        } else {
            snapshot.total_bytes
        };
        Self {
            data_events,
            system_events: snapshot.system_events.into_iter().collect(),
            anomaly_events: snapshot
                .anomaly_events
                .into_iter()
                .take(MAX_ANOMALY_EVENTS_PER_INSTANCE)
                .collect(),
            anomaly_dedupe: HashMap::new(),
            last_status: snapshot.last_status,
            started_at_ms: snapshot.started_at_ms,
            accumulated_ms: snapshot.accumulated_ms,
            connection_samples: VecDeque::new(),
            last_connection_sample_ms: snapshot.last_connection_sample_ms,
            total_rr,
            total_lr,
            total_bytes,
            seen_status_keys: HashSet::new(),
            last_error_dedupe: None,
        }
    }
}

#[derive(Debug, Clone, Default)]
struct RecorderState {
    instances: HashMap<String, InstanceRuntimeState>,
    address_book: HashMap<String, AddressBookEntry>,
}

/// 运行时记录器：环形缓冲 + 节流落盘 + 快照读取。
///
/// `disabled()` 用于测试占位，不产生任何文件 I/O；`with_clock()` 是测试注入时钟的入口，
/// 生产路径使用 SystemTime（UTC 毫秒），不需要调用方关心时钟细节。
pub struct RuntimeRecorder {
    state: Mutex<RecorderState>,
    store: RuntimeSnapshotStore,
    /// 异常 JSONL 路径，由快照父目录派生；disabled() 下为 None。
    anomaly_log: Option<PathBuf>,
    dirty: AtomicBool,
    last_flush_ms: AtomicU64,
    enabled: bool,
    clock: Arc<dyn Fn() -> i64 + Send + Sync>,
    writes: AtomicU64,
}

impl Clone for RuntimeRecorder {
    fn clone(&self) -> Self {
        Self {
            state: Mutex::new(lock_mutex(&self.state).clone()),
            store: self.store.clone(),
            anomaly_log: self.anomaly_log.clone(),
            dirty: AtomicBool::new(self.dirty.load(Ordering::Acquire)),
            last_flush_ms: AtomicU64::new(self.last_flush_ms.load(Ordering::Acquire)),
            enabled: self.enabled,
            clock: Arc::clone(&self.clock),
            writes: AtomicU64::new(self.writes.load(Ordering::Acquire)),
        }
    }
}

impl std::fmt::Debug for RuntimeRecorder {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("RuntimeRecorder")
            .field("store", &self.store)
            .field("anomaly_log", &self.anomaly_log)
            .field("dirty", &self.dirty.load(Ordering::Acquire))
            .field("last_flush_ms", &self.last_flush_ms.load(Ordering::Acquire))
            .field("enabled", &self.enabled)
            .field("writes", &self.writes.load(Ordering::Acquire))
            .finish()
    }
}

impl RuntimeRecorder {
    /// 生产构造：启动时先把文件快照载入内存，坏数据回退空快照。
    pub fn new(path: PathBuf) -> Self {
        Self::with_clock(path, Arc::new(system_now_ms))
    }

    /// 测试注入时钟的构造入口；时间单位与快照一致（Unix 毫秒）。
    pub fn with_clock(
        path: PathBuf,
        clock: Arc<dyn Fn() -> i64 + Send + Sync>,
    ) -> Self {
        let anomaly_log = path.parent().map(|parent| parent.join(ANOMALY_LOG_FILE));
        let store = RuntimeSnapshotStore::with_path(path);
        let mut recorder = Self {
            state: Mutex::new(RecorderState::default()),
            store,
            anomaly_log,
            dirty: AtomicBool::new(false),
            last_flush_ms: AtomicU64::new(0),
            enabled: true,
            clock,
            writes: AtomicU64::new(0),
        };
        let loaded = recorder.load_snapshot();
        let mut instances = HashMap::new();
        for (instance_id, snapshot) in loaded.instances {
            instances.insert(instance_id, InstanceRuntimeState::from_snapshot(snapshot));
        }
        recorder.state = Mutex::new(RecorderState {
            instances,
            address_book: HashMap::new(),
        });
        recorder
    }

    /// 纯逻辑测试占位：不读文件、不写文件。
    pub fn disabled() -> Self {
        Self {
            state: Mutex::new(RecorderState::default()),
            store: RuntimeSnapshotStore::with_path(PathBuf::new()),
            anomaly_log: None,
            dirty: AtomicBool::new(false),
            last_flush_ms: AtomicU64::new(0),
            enabled: false,
            clock: Arc::new(system_now_ms),
            writes: AtomicU64::new(0),
        }
    }

    /// 成功写盘次数，供测试验证节流与立即刷，不参与业务语义。
    pub fn flush_count(&self) -> u64 {
        self.writes.load(Ordering::Acquire)
    }

    fn now_ms(&self) -> i64 {
        let value = (self.clock)();
        if value <= 0 { 0 } else { value }
    }

    fn now_u64_ms(&self) -> u64 {
        self.now_ms() as u64
    }

    fn mark_dirty(&self) {
        self.dirty.store(true, Ordering::Release);
    }

    /// 由 RelayManager::new / save_config 同步地址簿，供系统事件地址列派生。
    pub fn update_address_book(&self, cfg: &PersistedConfig) {
        let mut book = HashMap::new();
        for tab in &cfg.tabs {
            let (platform_ip, platform_port, terminal_addr) = match tab.mode {
                RelayMode::Tcp => {
                    let port = tab.tcp_config.local_listen_port;
                    let terminal = if port == 0 {
                        UNKNOWN_ADDRESS.to_string()
                    } else {
                        format!(":{port}")
                    };
                    (
                        tab.tcp_config.platform_ip.as_str(),
                        tab.tcp_config.platform_port,
                        terminal,
                    )
                }
                RelayMode::Udp => (
                    tab.udp_config.platform_ip.as_str(),
                    tab.udp_config.platform_port,
                    address_of(&tab.udp_config.terminal_ip, tab.udp_config.terminal_port),
                ),
            };
            let platform_addr = address_of(platform_ip, platform_port);
            book.insert(
                tab.tab_id.clone(),
                AddressBookEntry {
                    platform_addr,
                    terminal_addr,
                },
            );
        }
        lock_mutex(&self.state).address_book = book;
    }

    /// 记录一条数据事件；输入为 EventSink 收到的原始事件，先落内存环形缓冲。
    pub fn record_data(&self, event: &RelayDataEvent) {
        if !self.enabled || event.instance_id.is_empty() {
            return;
        }
        let recorded = RecordedDataEvent {
            direction: event.direction,
            timestamp_ms: event.timestamp_ms,
            payload_hex: encode_hex(&event.payload),
        };
        {
            let mut guard = lock_mutex(&self.state);
            let instance = guard
                .instances
                .entry(event.instance_id.clone())
                .or_default();
            // 累计计数先加，再裁剪环形缓冲：总数永不随 10000 条上限回退。
            if event.direction == Direction::RR {
                instance.total_rr = instance.total_rr.saturating_add(1);
            } else {
                instance.total_lr = instance.total_lr.saturating_add(1);
            }
            instance.total_bytes = instance
                .total_bytes
                .saturating_add(event.payload.len() as u64);
            instance.data_events.push_back(recorded);
        }
        self.mark_dirty();
    }

    /// 记录一条状态事件：覆盖 last_status、迁移运行起点、派生系统事件。
    pub fn record_status(&self, status: &InstanceStatus) {
        if !self.enabled || status.instance_id.is_empty() {
            return;
        }
        let now = self.now_ms();
        let state = state_name(status.state);
        let message = status.message.trim();
        let key = format!("{state}|{message}");
        let label = if message.is_empty() {
            if state.is_empty() {
                "状态更新".to_string()
            } else {
                state.to_string()
            }
        } else {
            message.to_string()
        };
        let immediate = status.state == ConnState::Idle
            || status.state == ConnState::Error
            || self.connection_bit_dropped(status);

        let address = {
            let guard = lock_mutex(&self.state);
            guard
                .address_book
                .get(&status.instance_id)
                .map(|entry| address_for(entry, message))
                .unwrap_or_else(|| UNKNOWN_ADDRESS.to_string())
        };
        let tone = tone_for(state, message);
        let result = result_for(state, message);

        {
            let mut guard = lock_mutex(&self.state);
            let instance = guard
                .instances
                .entry(status.instance_id.clone())
                .or_default();
            // last_status 每次都覆盖，即使系统事件被 dedupe 抑制。
            instance.last_status = Some(status.clone());
            self.migrate_runtime(instance, status.state, now);
            self.sample_connection(instance, status, now);

            if instance.seen_status_keys.insert(key) {
                instance.system_events.push_back(RecordedSystemEvent {
                    instance_id: status.instance_id.clone(),
                    timestamp_ms: now,
                    kind: "status".to_string(),
                    label,
                    address,
                    result,
                    tone,
                });
            }
        }
        self.mark_dirty();
        if immediate {
            self.flush_now();
        }
    }

    /// 记录一条错误事件：同文案 1 秒内去重，错误总走立即刷。
    pub fn record_error(&self, error: &RelayErrorEvent) {
        if !self.enabled || error.instance_id.is_empty() {
            return;
        }
        let now = self.now_ms();
        let message = error.message.trim();
        let label = if message.is_empty() {
            "状态更新".to_string()
        } else {
            message.to_string()
        };
        let address = {
            let guard = lock_mutex(&self.state);
            guard
                .address_book
                .get(&error.instance_id)
                .map(|entry| address_for(entry, message))
                .unwrap_or_else(|| UNKNOWN_ADDRESS.to_string())
        };

        {
            let mut guard = lock_mutex(&self.state);
            let instance = guard
                .instances
                .entry(error.instance_id.clone())
                .or_default();
            let suppressed = match &instance.last_error_dedupe {
                Some((previous, previous_ms)) => {
                    previous == message && (now - *previous_ms).max(0) < FLUSH_INTERVAL_MS as i64
                }
                None => false,
            };
            if !suppressed {
                instance.last_error_dedupe = Some((message.to_string(), now));
                instance.system_events.push_back(RecordedSystemEvent {
                    instance_id: error.instance_id.clone(),
                    timestamp_ms: now,
                    kind: "error".to_string(),
                    label,
                    address,
                    result: "异常".to_string(),
                    tone: "warn".to_string(),
                });
            }
        }
        self.mark_dirty();
        self.flush_now();
    }

    /// 记录一条异常：完全绕开 seen_status_keys / last_error_dedupe。
    ///
    /// 同 `instance_id|reason_code|endpoint` 1 秒内只写首条，被抑制次数在
    /// 下一条同类事件（或快照读取时）以摘要 anomaly 补记，既防风暴又不丢事实。
    pub fn record_anomaly(&self, event: &AnomalyEvent) {
        if !self.enabled || event.instance_id.is_empty() {
            return;
        }
        let now = self.now_ms();
        let key = format!(
            "{}|{}|{}",
            event.instance_id, event.reason_code, event.endpoint
        );
        let mut suppressed = 0;
        let should_write;
        {
            let mut guard = lock_mutex(&self.state);
            let instance = guard
                .instances
                .entry(event.instance_id.clone())
                .or_default();
            match instance.anomaly_dedupe.get(&key) {
                Some((last_ms, count)) if (now - *last_ms).max(0) < ANOMALY_DEDUPE_WINDOW_MS => {
                    let next = count.saturating_add(1);
                    instance.anomaly_dedupe.insert(key.clone(), (now, next));
                    should_write = false;
                }
                Some((_, count)) => {
                    suppressed = *count;
                    instance.anomaly_dedupe.insert(key.clone(), (now, 0));
                    should_write = true;
                }
                None => {
                    instance.anomaly_dedupe.insert(key.clone(), (now, 0));
                    should_write = true;
                }
            }
        }
        if !should_write {
            return;
        }

        let mut rows = Vec::with_capacity(2);
        if suppressed > 0 {
            let mut summary = event.clone();
            summary.reason_code = ANOMALY_SUMMARY_REASON.to_string();
            summary.message = format!(
                "{} · 另有 {suppressed} 次同类事件被抑制",
                event.reason_code
            );
            rows.push(summary);
        }
        let mut fresh = event.clone();
        fresh.timestamp_ms = now;
        rows.push(fresh);

        for row in &rows {
            self.append_anomaly_jsonl(row);
        }
        {
            let mut guard = lock_mutex(&self.state);
            let instance = guard
                .instances
                .entry(event.instance_id.clone())
                .or_default();
            for row in rows {
                instance.anomaly_events.push_back(row);
                if instance.anomaly_events.len() > MAX_ANOMALY_EVENTS_PER_INSTANCE {
                    let overflow =
                        instance.anomaly_events.len() - MAX_ANOMALY_EVENTS_PER_INSTANCE;
                    instance.anomaly_events.drain(0..overflow);
                }
            }
        }
        self.mark_dirty();
        self.flush_now();
    }

    /// 追加一行 JSONL 到 app_config_dir/usopp-anomaly.log；4MiB 超限轮转 .old。
    /// 写失败只记录到 stderr，绝不中断转发链路。
    fn append_anomaly_jsonl(&self, event: &AnomalyEvent) {
        let Some(path) = &self.anomaly_log else {
            return;
        };
        let line = match serde_json::to_string(event) {
            Ok(line) => line,
            Err(err) => {
                eprintln!("[usopp] 异常日志序列化失败: {err}");
                return;
            }
        };
        if let Ok(metadata) = std::fs::metadata(path) {
            if metadata.len().saturating_add(line.len() as u64 + 1) > MAX_ANOMALY_LOG_BYTES {
                let old = path.with_file_name(format!("{ANOMALY_LOG_FILE}.old"));
                if let Err(err) = std::fs::remove_file(&old) {
                    if err.kind() != std::io::ErrorKind::NotFound {
                        eprintln!("[usopp] 删除旧异常日志失败: {err}");
                    }
                }
                if let Err(err) = std::fs::rename(path, &old) {
                    eprintln!("[usopp] 异常日志轮转失败: {err}");
                }
            }
        }
        match OpenOptions::new().create(true).append(true).open(path) {
            Ok(mut file) => {
                if let Err(err) = writeln!(file, "{line}") {
                    eprintln!("[usopp] 异常日志写入失败: {err}");
                }
            }
            Err(err) => eprintln!("[usopp] 异常日志打开失败: {err}"),
        }
    }

    /// 连接位 true→false 时立即写盘；首次收到状态不算断开。
    fn connection_bit_dropped(&self, status: &InstanceStatus) -> bool {
        let guard = lock_mutex(&self.state);
        guard
            .instances
            .get(&status.instance_id)
            .and_then(|instance| instance.last_status.as_ref())
            .map(|previous| {
                (previous.platform_connected && !status.platform_connected)
                    || (previous.terminal_connected && !status.terminal_connected)
            })
            .unwrap_or(false)
    }

    /// 活跃态首次记起点；停止/异常把本段时长累加进总时长（不覆盖）。
    ///
    /// 自动重连会多次经历 Running→Error→Connected：若用覆盖，第二次断连会把
    /// 第一次断连前累计的时长抹掉，用户看到运行时间「回退/重置」。
    /// 改为累加后，多次断连重连的运行时间持续累计；主动清数据/重启转发
    /// 仍由 clear_instance(keep_timing=false) 显式清零，两条路径互不干扰。
    fn migrate_runtime(&self, instance: &mut InstanceRuntimeState, state: ConnState, now: i64) {
        if is_active_state(state) {
            if instance.started_at_ms.is_none() {
                instance.started_at_ms = Some(now);
            }
        } else if state == ConnState::Idle || state == ConnState::Error {
            if let Some(started) = instance.started_at_ms.take() {
                instance.accumulated_ms = instance
                    .accumulated_ms
                    .saturating_add((now - started).max(0));
            }
        }
    }

    /// 连接数按 1 秒节流采样，供快照图表桶还原连接曲线。
    fn sample_connection(&self, instance: &mut InstanceRuntimeState, status: &InstanceStatus, now: i64) {
        if now - instance.last_connection_sample_ms < FLUSH_INTERVAL_MS as i64 {
            return;
        }
        instance.last_connection_sample_ms = now;
        let connections = (status.platform_connected as u8) + (status.terminal_connected as u8);
        instance.connection_samples.push_back((now, connections));
        if instance.connection_samples.len() > MAX_BUCKETS {
            let overflow = instance.connection_samples.len() - MAX_BUCKETS;
            instance.connection_samples.drain(0..overflow);
        }
    }

    /// 由既有 32ms flusher 调用；dirty 且距上次落盘 ≥1s 才真正写盘。
    pub fn tick_flush(&self) {
        if !self.enabled || !self.dirty.load(Ordering::Acquire) {
            return;
        }
        let now = self.now_u64_ms();
        if now.saturating_sub(self.last_flush_ms.load(Ordering::Acquire)) < FLUSH_INTERVAL_MS {
            return;
        }
        // 先更新时间戳：写盘失败时保留 dirty，但避免下一个 tick 高频重试。
        self.last_flush_ms.store(now, Ordering::Release);
        if let Err(err) = self.save_current() {
            eprintln!("[usopp] 运行时快照落盘失败（下次 tick 重试）: {}", err.message);
        }
    }

    /// 关键状态立即写盘：不等待 1s 节流窗口。
    fn flush_now(&self) {
        if !self.enabled {
            return;
        }
        self.last_flush_ms.store(self.now_u64_ms(), Ordering::Release);
        if let Err(err) = self.save_current() {
            eprintln!("[usopp] 运行时快照立即落盘失败（下次 tick 重试）: {}", err.message);
        }
    }

    fn save_current(&self) -> Result<(), RelayError> {
        let snapshot = self.snapshot();
        let content = Self::bounded_json(&snapshot);
        self.store.save_content(&content)?;
        self.writes.fetch_add(1, Ordering::AcqRel);
        self.dirty.store(false, Ordering::Release);
        Ok(())
    }

    /// 清空单个实例的运行时历史：报文/系统事件/累计计数/计时/连接采样/去重键。
    /// 用于「停止→重启转发」与「清空显示区」：前端清了内存，后端快照也必须同步清，
    /// 否则应用刷新后快照又把旧数据带回来。地址簿属于配置，保留不动。
    pub fn clear_instance(&self, instance_id: &str, keep_timing: bool) {
        {
            let mut guard = lock_mutex(&self.state);
            if keep_timing {
                // 清空显示区：保留运行起点/累计时长，只清普通事件与计数；异常证据链保留。
                if let Some(state) = guard.instances.get_mut(instance_id) {
                    state.data_events.clear();
                    state.system_events.clear();
                    state.total_rr = 0;
                    state.total_lr = 0;
                    state.total_bytes = 0;
                    state.connection_samples.clear();
                    state.seen_status_keys.clear();
                    state.last_error_dedupe = None;
                }
            } else {
                // 转发重启：连计时一起清；但异常日志必须留档，不能随历史一起抹掉。
                let has_anomalies = guard
                    .instances
                    .get(instance_id)
                    .is_some_and(|state| !state.anomaly_events.is_empty());
                if !has_anomalies {
                    guard.instances.remove(instance_id);
                } else if let Some(state) = guard.instances.get_mut(instance_id) {
                    state.data_events.clear();
                    state.system_events.clear();
                    state.last_status = None;
                    state.started_at_ms = None;
                    state.accumulated_ms = 0;
                    state.total_rr = 0;
                    state.total_lr = 0;
                    state.total_bytes = 0;
                    state.connection_samples.clear();
                    state.seen_status_keys.clear();
                    state.last_error_dedupe = None;
                }
            }
        }
        self.mark_dirty();
        self.flush_now();
    }

    /// 轻量读取所有实例的运行时计时（起点 / 累计毫秒），不克隆报文与图表桶。
    pub fn timings(&self) -> HashMap<String, (Option<i64>, i64)> {
        lock_mutex(&self.state)
            .instances
            .iter()
            .map(|(id, state)| (id.clone(), (state.started_at_ms, state.accumulated_ms)))
            .collect()
    }

    /// 克隆内存态并生成图表桶；IPC 与落盘共用同一份口径。
    pub fn snapshot(&self) -> RuntimeSnapshot {
        let mut guard = lock_mutex(&self.state);
        let now = self.now_ms();
        // 被抑制次数跨越窗口后仍未遇到同类事件：读取快照时补一条摘要，保证「发生过 N 次」不丢。
        let mut pending_summaries: Vec<(String, AnomalyEvent)> = Vec::new();
        for (instance_id, state) in guard.instances.iter_mut() {
            let keys: Vec<String> = state
                .anomaly_dedupe
                .iter()
                .filter(|(_, (last_ms, count))| {
                    *count > 0 && (now - *last_ms).max(0) >= ANOMALY_DEDUPE_WINDOW_MS
                })
                .map(|(key, _)| key.clone())
                .collect();
            for key in keys {
                if let Some((_, count)) = state.anomaly_dedupe.get(&key).copied() {
                    state.anomaly_dedupe.insert(key.clone(), (now, 0));
                    let reason = key.split('|').nth(1).unwrap_or("").to_string();
                    let endpoint = key.split('|').nth(2).unwrap_or("").to_string();
                    let status = state
                        .last_status
                        .clone()
                        .unwrap_or_else(|| InstanceStatus::new(instance_id.clone()));
                    let next = status.clone();
                    let mut summary = AnomalyEvent::new(
                        instance_id,
                        ANOMALY_SUMMARY_REASON,
                        "system",
                        "TCP",
                        &endpoint,
                        None,
                        &format!("{reason} · 另有 {count} 次同类事件被抑制"),
                        &status,
                        &next,
                    );
                    summary.timestamp_ms = now;
                    pending_summaries.push((instance_id.clone(), summary));
                }
            }
        }
        for (instance_id, summary) in &pending_summaries {
            self.append_anomaly_jsonl(summary);
            if let Some(state) = guard.instances.get_mut(instance_id) {
                state.anomaly_events.push_back(summary.clone());
            }
        }

        let mut instances = HashMap::new();
        for (instance_id, state) in guard.instances.iter() {
            // 异常行映射成既有系统事件结构：零新增命令/事件/字段即可在数据区与 .log 中可见。
            let mut system_events: Vec<RecordedSystemEvent> = state.system_events.iter().cloned().collect();
            for anomaly in &state.anomaly_events {
                system_events.push(RecordedSystemEvent {
                    instance_id: instance_id.clone(),
                    timestamp_ms: anomaly.timestamp_ms,
                    kind: "anomaly".to_string(),
                    label: if anomaly.message.trim().is_empty() {
                        anomaly.reason_code.clone()
                    } else {
                        format!("{} [{}]", anomaly.message.trim(), anomaly.reason_code)
                    },
                    address: guard
                        .address_book
                        .get(instance_id)
                        .map(|entry| address_for(entry, &anomaly.message))
                        .unwrap_or_else(|| UNKNOWN_ADDRESS.to_string()),
                    result: "异常".to_string(),
                    tone: "warn".to_string(),
                });
            }
            instances.insert(
                instance_id.clone(),
                InstanceRuntimeSnapshot {
                    data_events: state.data_events.iter().cloned().collect(),
                    system_events,
                    anomaly_events: state.anomaly_events.iter().cloned().collect(),
                    last_status: state.last_status.clone(),
                    started_at_ms: state.started_at_ms,
                    accumulated_ms: state.accumulated_ms,
                    chart_buckets: build_buckets(state),
                    last_connection_sample_ms: state.last_connection_sample_ms,
                    total_rr: state.total_rr,
                    total_lr: state.total_lr,
                    total_bytes: state.total_bytes,
                },
            );
        }
        RuntimeSnapshot {
            version: SNAPSHOT_VERSION,
            instances,
        }
    }

    /// 只读遍历内存态，收集转发业务内存估算所需的计数。
    /// 不克隆事件、不改动状态、不写盘；与 `snapshot()` 的持久化口径互不影响。
    pub fn collect_memory_counts(&self, instance_count: usize) -> RelayMemoryCounts {
        let guard = lock_mutex(&self.state);
        let mut counts = RelayMemoryCounts {
            instance_count,
            recorded_instances: guard.instances.len(),
            ..RelayMemoryCounts::default()
        };
        for state in guard.instances.values() {
            // 终端未连接（断开/等待接入）时该实例无活跃转发负载，其数据/系统事件/采样
            // 是历史留存，不计入 Relay 瞬时估算——让指标随转发停止回落到基础开销。
            // 否则终端一断开就记录一条系统事件，估算值反而上升，违背「空闲回落」口径。
            // 终端未连接且非 Running（断开/等待接入/停止）→ 无活跃转发负载，排除。
            // 无状态（快照恢复初期）或 terminal_connected=true 或 Running 仍正常计入。
            // UDP 停止后是 Idle+false，TCP 断开后是 Listening+false，两者都回落。
            let terminal_detached = state
                .last_status
                .as_ref()
                .is_some_and(|status| !status.terminal_connected && status.state != ConnState::Running);
            if !terminal_detached {
                counts.data_events = counts.data_events.saturating_add(state.data_events.len());
                // hex 两位表示原始 1 字节，按当前实际积累的原始字节数估算负载。
                counts.payload_bytes = counts.payload_bytes.saturating_add(
                    state
                        .data_events
                        .iter()
                        .map(|event| (event.payload_hex.len() / 2) as u64)
                        .sum::<u64>(),
                );
                counts.system_events = counts.system_events.saturating_add(state.system_events.len());
                for event in &state.system_events {
                    counts.system_string_bytes = counts
                        .system_string_bytes
                        .saturating_add(string_bytes(&event.instance_id))
                        .saturating_add(string_bytes(&event.kind))
                        .saturating_add(string_bytes(&event.label))
                        .saturating_add(string_bytes(&event.address))
                        .saturating_add(string_bytes(&event.result))
                        .saturating_add(string_bytes(&event.tone));
                }
                counts.connection_samples = counts
                    .connection_samples
                    .saturating_add(state.connection_samples.len());
                for key in &state.seen_status_keys {
                    counts.dedupe_string_bytes = counts
                        .dedupe_string_bytes
                        .saturating_add(string_bytes(key));
                }
                if let Some((key, _)) = &state.last_error_dedupe {
                    counts.dedupe_string_bytes = counts
                        .dedupe_string_bytes
                        .saturating_add(string_bytes(key));
                }
                // 与 build_buckets 口径一致：只有数据事件/连接采样会物化图表桶。
                if !state.data_events.is_empty() || !state.connection_samples.is_empty() {
                    counts.instances_with_data = counts.instances_with_data.saturating_add(1);
                }
            }
            if let Some(status) = &state.last_status {
                counts.status_string_bytes = counts
                    .status_string_bytes
                    .saturating_add(string_bytes(&status.instance_id))
                    .saturating_add(string_bytes(&status.message));
            }
        }
        counts.address_book_entries = guard.address_book.len();
        for entry in guard.address_book.values() {
            counts.address_book_string_bytes = counts
                .address_book_string_bytes
                .saturating_add(string_bytes(&entry.platform_addr))
                .saturating_add(string_bytes(&entry.terminal_addr));
        }
        counts
    }

    /// 序列化并裁剪到 128MiB 以内；内存态不受影响。
    pub fn bounded_json(snapshot: &RuntimeSnapshot) -> String {
        Self::bounded_json_with_limit(snapshot, MAX_RUNTIME_FILE_BYTES)
    }

    /// 按指定字节上限裁剪序列化；小 limit 供测试验证阶梯，不产生超大样本。
    ///
    /// 阶梯：data 5000→2500→1000→500→0，system 1000→500→250→0；
    /// 仍超限则只保留状态字段，最后按实例剔除，极端情况回退空快照。
    pub fn bounded_json_with_limit(snapshot: &RuntimeSnapshot, limit: usize) -> String {
        if let Ok(json) = serde_json::to_string(snapshot) {
            if json.len() <= limit {
                return json;
            }
        }
        for (data_cap, system_cap) in [
            (5000usize, 1000usize),
            (2500, 500),
            (1000, 250),
            (500, 0),
            (0, 0),
        ] {
            let mut trimmed = snapshot.clone();
            for instance in trimmed.instances.values_mut() {
                truncate_vec_front(&mut instance.data_events, data_cap);
                truncate_vec_front(&mut instance.system_events, system_cap);
                if instance.chart_buckets.len() > MAX_BUCKETS {
                    let overflow = instance.chart_buckets.len() - MAX_BUCKETS;
                    instance.chart_buckets.drain(0..overflow);
                }
            }
            if let Ok(json) = serde_json::to_string(&trimmed) {
                if json.len() <= limit {
                    return json;
                }
            }
        }

        let mut minimal = snapshot.clone();
        for instance in minimal.instances.values_mut() {
            instance.data_events.clear();
            instance.system_events.clear();
            instance.chart_buckets.clear();
        }
        if let Ok(json) = serde_json::to_string(&minimal) {
            if json.len() <= limit {
                return json;
            }
        }

        // 状态字段本身异常巨大时逐个剔除实例，最终回退空快照兜底。
        let mut keys: Vec<String> = minimal.instances.keys().cloned().collect();
        keys.sort();
        while !keys.is_empty() {
            let key = keys.pop().unwrap_or_default();
            minimal.instances.remove(&key);
            if let Ok(json) = serde_json::to_string(&minimal) {
                if json.len() <= limit {
                    return json;
                }
            }
        }
        serde_json::to_string(&RuntimeSnapshot::default())
            .unwrap_or_else(|_| "{\"version\":1,\"instances\":{}}".to_string())
    }

    /// 启动时加载（仅在构造阶段调用），坏数据一律空快照。
    fn load_snapshot(&self) -> RuntimeSnapshot {
        self.store.load()
    }
}

/// 快照文件的唯一读写出口，复用 store.rs 的 tmp + rename 原子写。
#[derive(Debug, Clone)]
pub struct RuntimeSnapshotStore {
    path: PathBuf,
}

impl RuntimeSnapshotStore {
    /// 以配置目录作为基准构造快照路径。
    pub fn new(base_dir: PathBuf) -> Self {
        Self::with_path(base_dir.join(RUNTIME_FILE))
    }

    /// 单测 / RuntimeRecorder 直接指定完整文件路径。
    pub fn with_path(path: PathBuf) -> Self {
        Self { path }
    }

    /// 当前快照文件路径。
    pub fn path(&self) -> PathBuf {
        self.path.clone()
    }

    /// 读取快照；文件不存在 / 坏 JSON / 超限均返回空快照，不抛错。
    pub fn load(&self) -> RuntimeSnapshot {
        match std::fs::metadata(&self.path) {
            Ok(metadata) if metadata.len() > MAX_RUNTIME_FILE_BYTES as u64 => {
                eprintln!("[usopp] 运行时快照超过上限，使用空快照");
                return RuntimeSnapshot::default();
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                return RuntimeSnapshot::default();
            }
            Err(err) => {
                eprintln!("[usopp] 读取运行时快照元数据失败: {err}");
                return RuntimeSnapshot::default();
            }
            _ => {}
        }
        match std::fs::read_to_string(&self.path) {
            Ok(content) => RuntimeSnapshot::from_json(&content),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => RuntimeSnapshot::default(),
            Err(err) => {
                eprintln!("[usopp] 读取运行时快照失败，使用空快照: {err}");
                RuntimeSnapshot::default()
            }
        }
    }

    /// 写入快照，序列化统一走 128MiB 裁剪。
    pub fn save(&self, snapshot: &RuntimeSnapshot) -> Result<(), RelayError> {
        self.save_with_limit(snapshot, MAX_RUNTIME_FILE_BYTES)
    }

    /// 按指定上限裁剪后写入；小 limit 仅供测试验证裁剪与落盘一致性。
    pub fn save_with_limit(
        &self,
        snapshot: &RuntimeSnapshot,
        limit: usize,
    ) -> Result<(), RelayError> {
        let content = RuntimeRecorder::bounded_json_with_limit(snapshot, limit);
        self.save_content(&content)
    }

    /// 写入已经裁剪好的文本，避免重复序列化。
    pub(crate) fn save_content(&self, content: &str) -> Result<(), RelayError> {
        atomic_write_text(&self.path, content)
    }
}

/// 每个字节输出大写两位 hex，空字节输出空字符串。
fn encode_hex(bytes: &[u8]) -> String {
    const UPPER: &[u8; 16] = b"0123456789ABCDEF";
    let mut result = String::with_capacity(bytes.len().saturating_mul(2));
    for byte in bytes {
        result.push(UPPER[(byte >> 4) as usize] as char);
        result.push(UPPER[(byte & 0x0f) as usize] as char);
    }
    result
}

fn address_of(ip: &str, port: u16) -> String {
    if ip.trim().is_empty() {
        return UNKNOWN_ADDRESS.to_string();
    }
    if port == 0 {
        format!("{}:{}", ip.trim(), UNKNOWN_ADDRESS)
    } else {
        format!("{}:{}", ip.trim(), port)
    }
}

/// 与前端 addressFor 同口径：提到终端/本地/监听/端口就取终端地址。
fn address_for(entry: &AddressBookEntry, message: &str) -> String {
    let mentions_terminal =
        message.contains("终端") || message.contains("本地") || message.contains("监听") || message.contains("端口");
    if mentions_terminal {
        entry.terminal_addr.clone()
    } else {
        entry.platform_addr.clone()
    }
}

fn tone_for(state: &str, message: &str) -> String {
    if state == "ERROR" || message.contains("异常") || message.contains("失败") {
        "warn".to_string()
    } else if message.contains("断开") || message.contains("关闭") || message.contains("停止") || state == "IDLE" {
        "off".to_string()
    } else {
        "ok".to_string()
    }
}

fn result_for(state: &str, message: &str) -> String {
    if state == "ERROR" || message.contains("异常") || message.contains("失败") {
        "异常".to_string()
    } else if message.contains("断开") {
        "断开".to_string()
    } else if message.contains("关闭") || message.contains("停止") {
        "关闭".to_string()
    } else if message.contains("监听") {
        "监听".to_string()
    } else if state == "IDLE" {
        "关闭".to_string()
    } else if state == "CONNECTED" || message.contains("连接") {
        "连接".to_string()
    } else {
        "运行".to_string()
    }
}

fn bucket_start_ms(timestamp_ms: i64) -> i64 {
    timestamp_ms.div_euclid(MS_PER_BUCKET) * MS_PER_BUCKET
}

/// 以 data_events 为唯一数据源按秒聚合，叠加 1s 节流的连接数采样。
fn build_buckets(state: &InstanceRuntimeState) -> Vec<RecordedBucket> {
    let mut buckets: BTreeMap<i64, RecordedBucket> = BTreeMap::new();
    for event in &state.data_events {
        let start = bucket_start_ms(event.timestamp_ms);
        let bucket = buckets.entry(start).or_insert_with(|| RecordedBucket {
            bucket_start_ms: start,
            ..RecordedBucket::default()
        });
        let bytes = (event.payload_hex.len() / 2) as u64;
        if event.direction == Direction::RR {
            bucket.rr = bucket.rr.saturating_add(1);
            bucket.rr_bytes = bucket.rr_bytes.saturating_add(bytes);
        } else {
            bucket.lr = bucket.lr.saturating_add(1);
            bucket.lr_bytes = bucket.lr_bytes.saturating_add(bytes);
        }
    }
    for (timestamp_ms, connections) in &state.connection_samples {
        let start = bucket_start_ms(*timestamp_ms);
        let bucket = buckets.entry(start).or_insert_with(|| RecordedBucket {
            bucket_start_ms: start,
            ..RecordedBucket::default()
        });
        bucket.connections = *connections;
        bucket.has_connection_sample = true;
    }
    let mut recent: Vec<RecordedBucket> = buckets.into_values().rev().take(MAX_BUCKETS).collect();
    recent.reverse();
    recent
}

fn truncate_vec_front<T>(items: &mut Vec<T>, cap: usize) {
    if items.len() > cap {
        let overflow = items.len() - cap;
        items.drain(0..overflow);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::config::TabMeta;
    use std::sync::atomic::AtomicI64;

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("usopp-recorder-{}", uuid::Uuid::new_v4()));
        let _ = std::fs::create_dir_all(&dir);
        dir
    }

    fn recorder_with_clock(path: PathBuf, clock: Arc<AtomicI64>) -> RuntimeRecorder {
        RuntimeRecorder::with_clock(path, Arc::new(move || clock.load(Ordering::Relaxed)))
    }

    fn data_event(instance_id: &str, index: usize, bytes: &[u8]) -> RelayDataEvent {
        let mut event = RelayDataEvent::new(
            instance_id.to_string(),
            Direction::RR,
            bytes,
        );
        event.timestamp_ms = 1_700_000_000_000 + index as i64;
        event
    }

    #[test]
    fn terminal_disconnect_falls_back_to_base_memory() {
        let dir = temp_dir();
        let recorder = RuntimeRecorder::new(dir.join(RUNTIME_FILE));
        // 终端连接中：数据事件 + 活跃状态，Relay 估算包含负载。
        for i in 0..10 { recorder.record_data(&data_event("tab", i, &[0xAA; 32])); }
        let mut running = status("tab", ConnState::Running, "双向透传中");
        running.terminal_connected = true;
        recorder.record_status(&running);
        let connected = recorder.collect_memory_counts(1);
        let connected_bytes = crate::memory::estimate_relay_memory_bytes(&connected);
        assert!(connected.data_events > 0);

        // 终端断开：状态变 Listening + terminal_connected=false，负载应回落，不再因
        // 新增的断开事件/连接采样而升高。
        recorder.record_status(&status("tab", ConnState::Listening, "终端连接已断开，等待重新接入"));
        let detached = recorder.collect_memory_counts(1);
        let detached_bytes = crate::memory::estimate_relay_memory_bytes(&detached);
        assert_eq!(detached.data_events, 0);
        assert_eq!(detached.system_events, 0);
        assert_eq!(detached.instances_with_data, 0);
        assert!(detached_bytes < connected_bytes);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn memory_counts_grow_with_injected_data_events() {
        let recorder = RuntimeRecorder::new(temp_dir().join(RUNTIME_FILE));
        let before = recorder.collect_memory_counts(1);
        let before_bytes = crate::memory::estimate_relay_memory_bytes(&before);
        assert_eq!(before.data_events, 0);
        assert_eq!(before.payload_bytes, 0);

        recorder.record_data(&data_event("tab", 0, &[0xAA; 16]));
        let after = recorder.collect_memory_counts(1);
        let after_bytes = crate::memory::estimate_relay_memory_bytes(&after);
        assert_eq!(after.data_events, 1);
        assert_eq!(after.payload_bytes, 16);
        assert_eq!(after.instances_with_data, 1);
        assert!(after_bytes > before_bytes);

        recorder.record_data(&data_event("tab", 1, &[0xBB; 128]));
        let larger = recorder.collect_memory_counts(1);
        let larger_bytes = crate::memory::estimate_relay_memory_bytes(&larger);
        assert_eq!(larger.payload_bytes, 144);
        assert!(larger_bytes > after_bytes);

        // 空闲实例只保留基础开销，不会凭空产生负载估算。
        let idle = RuntimeRecorder::new(temp_dir().join(RUNTIME_FILE)).collect_memory_counts(1);
        assert_eq!(idle.payload_bytes, 0);
    }

    fn status(instance_id: &str, state: ConnState, message: &str) -> InstanceStatus {
        InstanceStatus {
            instance_id: instance_id.to_string(),
            state,
            platform_connected: is_active_state(state),
            terminal_connected: false,
            terminal_listening: state == ConnState::Listening,
            message: message.to_string(),
            started_at_ms: None,
            accumulated_ms: 0,
        }
    }

    #[test]
    fn data_and_system_events_keep_all_history() {
        let dir = temp_dir();
        let recorder = RuntimeRecorder::new(dir.join(RUNTIME_FILE));
        for index in 0..1200 {
            recorder.record_data(&data_event("tab", index, &[index as u8]));
        }
        for index in 0..120 {
            recorder.record_status(&status("tab", ConnState::Running, &format!("状态-{index}")));
        }
        let snapshot = recorder.snapshot();
        let instance = snapshot.instances.get("tab").expect("实例应存在");
        assert_eq!(instance.data_events.len(), 1200);
        assert_eq!(instance.data_events[0].payload_hex, "00");
        assert_eq!(instance.system_events.len(), 120);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn status_dedupe_keeps_latest_status_but_skips_system_event() {
        let dir = temp_dir();
        let recorder = RuntimeRecorder::new(dir.join(RUNTIME_FILE));
        recorder.record_status(&status("tab", ConnState::Connecting, "连接中"));
        recorder.record_status(&status("tab", ConnState::Connecting, "连接中"));
        let instance = recorder.snapshot().instances.get("tab").cloned().unwrap();
        assert_eq!(instance.system_events.len(), 1);
        assert_eq!(instance.last_status.map(|item| item.message), Some("连接中".to_string()));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn error_dedupe_uses_one_second_window() {
        let dir = temp_dir();
        let clock = Arc::new(AtomicI64::new(1_700_000_000_000));
        let recorder = recorder_with_clock(dir.join(RUNTIME_FILE), clock.clone());
        let error = RelayError::connect_failed("tab", "测试");
        recorder.record_error(&error);
        clock.store(1_700_000_000_500, Ordering::Relaxed);
        recorder.record_error(&error);
        clock.store(1_700_000_001_000, Ordering::Relaxed);
        recorder.record_error(&error);
        let instance = recorder.snapshot().instances.get("tab").cloned().unwrap();
        assert_eq!(instance.system_events.len(), 2);
        assert!(instance.system_events.iter().all(|event| event.kind == "error" && event.tone == "warn" && event.result == "异常"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn hex_is_uppercase_without_separator_and_roundtrips() {
        let dir = temp_dir();
        let path = dir.join(RUNTIME_FILE);
        let recorder = RuntimeRecorder::new(path.clone());
        recorder.record_data(&data_event("tab", 0, &[0x5f, 0x8d, 0x52, 0xb6]));
        recorder.record_status(&status("tab", ConnState::Connected, "平台服务器已连接"));
        let expected = recorder.snapshot();
        assert_eq!(expected.instances["tab"].data_events[0].payload_hex, "5F8D52B6");
        let store = RuntimeSnapshotStore::with_path(path.clone());
        store.save(&expected).expect("保存应成功");
        let loaded = RuntimeRecorder::new(path).snapshot();
        assert_eq!(loaded.instances["tab"].data_events, expected.instances["tab"].data_events);
        assert_eq!(loaded.instances["tab"].last_status, expected.instances["tab"].last_status);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn runtime_origin_freezes_on_idle_and_error() {
        let dir = temp_dir();
        let clock = Arc::new(AtomicI64::new(1_700_000_000_000));
        let recorder = recorder_with_clock(dir.join(RUNTIME_FILE), clock.clone());
        recorder.record_status(&status("tab", ConnState::Running, "转发中"));
        clock.store(1_700_000_003_500, Ordering::Relaxed);
        recorder.record_status(&status("tab", ConnState::Idle, "已停止"));
        let instance = recorder.snapshot().instances.get("tab").cloned().unwrap();
        assert_eq!(instance.started_at_ms, None);
        assert_eq!(instance.accumulated_ms, 3_500);
        // 重新开启转发：新一轮必须记新起点，不能沿用上一轮的起点（否则运行时间不清零）。
        let restart_at = 1_700_000_010_000;
        clock.store(restart_at, Ordering::Relaxed);
        recorder.record_status(&status("tab", ConnState::Running, "转发中"));
        let restarted = recorder.snapshot().instances.get("tab").cloned().unwrap();
        assert_eq!(restarted.started_at_ms, Some(restart_at));
        assert_eq!(restarted.accumulated_ms, 3_500);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// 自动重连会反复 Running→Error→Connected：运行时间必须持续累加，
    /// 不能因多次断连把之前累计的时长覆盖掉（用户 2026-12-07 明确要求）。
    #[test]
    fn runtime_accumulates_across_auto_reconnects() {
        let dir = temp_dir();
        let clock = Arc::new(AtomicI64::new(1_700_000_000_000));
        let recorder = recorder_with_clock(dir.join(RUNTIME_FILE), clock.clone());

        // 第一段：运行 2s 后平台断开（Error）。
        recorder.record_status(&status("tab", ConnState::Running, "转发中"));
        clock.store(1_700_000_002_000, Ordering::Relaxed);
        recorder.record_status(&status("tab", ConnState::Error, "服务器端已经断开"));
        assert_eq!(
            recorder.snapshot().instances["tab"].accumulated_ms,
            2_000
        );

        // 自动重连：新起点，再运行 3s 后第二次断开。
        clock.store(1_700_000_010_000, Ordering::Relaxed);
        recorder.record_status(&status("tab", ConnState::Connected, "自动重连成功"));
        clock.store(1_700_000_013_000, Ordering::Relaxed);
        recorder.record_status(&status("tab", ConnState::Error, "服务器端已经断开"));
        let snap = recorder.snapshot();
        assert_eq!(
            snap.instances["tab"].accumulated_ms,
            5_000,
            "两次断连的运行时间应累加（2s+3s），不能覆盖为 3s"
        );

        // 再次重连后，累计时长仍在（前端据此还原，运行时间不重置）。
        clock.store(1_700_000_020_000, Ordering::Relaxed);
        recorder.record_status(&status("tab", ConnState::Connected, "自动重连成功"));
        let snap = recorder.snapshot();
        assert_eq!(snap.instances["tab"].accumulated_ms, 5_000);
        assert!(snap.instances["tab"].started_at_ms.is_some());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn tick_flush_is_throttled_to_at_most_once_per_second() {
        let dir = temp_dir();
        let path = dir.join(RUNTIME_FILE);
        let base = 1_700_000_000_000;
        let clock = Arc::new(AtomicI64::new(base));
        let recorder = recorder_with_clock(path.clone(), clock.clone());

        for index in 0..20 {
            recorder.record_data(&data_event("tab", index, &[index as u8]));
        }
        for _ in 0..20 {
            recorder.tick_flush();
        }
        assert_eq!(recorder.flush_count(), 1);

        clock.store(base + 999, Ordering::Relaxed);
        recorder.record_data(&data_event("tab", 30, &[1]));
        for _ in 0..5 {
            recorder.tick_flush();
        }
        assert_eq!(recorder.flush_count(), 1);

        clock.store(base + 1_000, Ordering::Relaxed);
        recorder.tick_flush();
        assert_eq!(recorder.flush_count(), 2);
        assert!(path.exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn no_dirty_means_no_disk_write() {
        let dir = temp_dir();
        let path = dir.join(RUNTIME_FILE);
        let recorder = recorder_with_clock(path.clone(), Arc::new(AtomicI64::new(1_700_000_000_000)));
        for _ in 0..50 {
            recorder.tick_flush();
        }
        assert_eq!(recorder.flush_count(), 0);
        assert!(!path.exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn critical_states_flush_immediately() {
        let dir = temp_dir();
        let path = dir.join(RUNTIME_FILE);
        let clock = Arc::new(AtomicI64::new(1_700_000_000_000));
        let recorder = recorder_with_clock(path, clock.clone());

        let mut connected = status("tab", ConnState::Running, "转发中");
        connected.platform_connected = true;
        recorder.record_status(&connected);
        assert_eq!(recorder.flush_count(), 0);

        let mut dropped = status("tab", ConnState::Running, "平台断开");
        dropped.platform_connected = false;
        recorder.record_status(&dropped);
        assert_eq!(recorder.flush_count(), 1);

        recorder.record_status(&status("tab", ConnState::Idle, "已停止"));
        assert_eq!(recorder.flush_count(), 2);

        recorder.record_error(&RelayError::io_error("tab", "读取失败"));
        assert_eq!(recorder.flush_count(), 3);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn broken_snapshot_falls_back_to_empty() {
        let dir = temp_dir();
        let path = dir.join(RUNTIME_FILE);
        std::fs::write(&path, "{broken json").expect("写入坏数据应成功");
        let snapshot = RuntimeRecorder::new(path.clone()).snapshot();
        assert!(snapshot.instances.is_empty());
        assert_eq!(snapshot.version, SNAPSHOT_VERSION);

        std::fs::write(&path, r#"{"version":9,"instances":{"tab":{}}}"#).expect("写入快照应成功");
        let snapshot = RuntimeRecorder::new(path).snapshot();
        assert_eq!(snapshot.instances["tab"].data_events.len(), 0);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn bounded_json_trims_down_to_file_limit() {
        let mut snapshot = RuntimeSnapshot::default();
        let mut instance = InstanceRuntimeSnapshot::default();
        for index in 0..1000 {
            instance.data_events.push(RecordedDataEvent {
                direction: Direction::RR,
                timestamp_ms: 1_700_000_000_000 + index as i64,
                payload_hex: "AA".to_string(),
            });
        }
        for index in 0..2000 {
            instance.system_events.push(RecordedSystemEvent {
                instance_id: "tab".to_string(),
                timestamp_ms: 1_700_000_000_000 + index as i64,
                kind: "status".to_string(),
                label: "x".repeat(60),
                address: "10.0.0.1:9000".to_string(),
                result: "连接".to_string(),
                tone: "ok".to_string(),
            });
        }
        snapshot.instances.insert("tab".to_string(), instance);

        // 小 limit 触发阶梯裁剪，无需构造 128MiB 样本。
        let limit = 200_000;
        let json = RuntimeRecorder::bounded_json_with_limit(&snapshot, limit);
        assert!(json.len() <= limit);
        let parsed = RuntimeSnapshot::from_json(&json);
        // 阶梯裁剪按文件大小生效，保留条数随样本大小变化，只断言确实被裁剪且数据未超上限。
        assert!(parsed.instances["tab"].data_events.len() <= 1_000);
        assert!(parsed.instances["tab"].system_events.len() < 2_000);
        assert!(parsed.instances["tab"].data_events.len() > 0);

        let full = RuntimeRecorder::bounded_json(&snapshot);
        assert!(full.len() <= MAX_RUNTIME_FILE_BYTES);
    }

    #[test]
    fn buckets_aggregate_data_events_and_connection_samples() {
        let dir = temp_dir();
        let base = 1_700_000_000_000;
        let recorder = recorder_with_clock(
            dir.join(RUNTIME_FILE),
            Arc::new(AtomicI64::new(base)),
        );
        recorder.record_data(&data_event("tab", 0, &[0x01, 0x02]));
        recorder.record_status(&status("tab", ConnState::Running, "转发中"));
        let snapshot = recorder.snapshot();
        let buckets = &snapshot.instances["tab"].chart_buckets;
        assert_eq!(buckets.len(), 1);
        assert_eq!(buckets[0].rr, 1);
        assert_eq!(buckets[0].rr_bytes, 2);
        assert_eq!(buckets[0].connections, 1);
        assert!(buckets[0].has_connection_sample);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn address_book_derives_platform_and_terminal_addresses() {
        let dir = temp_dir();
        let recorder = RuntimeRecorder::new(dir.join(RUNTIME_FILE));
        let mut tab = TabMeta::new("tab".to_string(), "测试".to_string(), RelayMode::Tcp);
        tab.tcp_config.platform_ip = "10.0.0.1".to_string();
        tab.tcp_config.platform_port = 9000;
        tab.tcp_config.local_listen_port = 9100;
        let mut cfg = PersistedConfig::default();
        cfg.tabs.push(tab);
        recorder.update_address_book(&cfg);

        recorder.record_status(&status("tab", ConnState::Connected, "平台服务器已连接"));
        recorder.record_status(&status("tab", ConnState::Listening, "本地监听已开启"));
        let events = recorder.snapshot().instances.get("tab").cloned().unwrap().system_events;
        assert_eq!(events[0].address, "10.0.0.1:9000");
        assert_eq!(events[1].address, ":9100");
        assert_eq!(events[0].tone, "ok");
        assert_eq!(events[0].result, "连接");
        assert_eq!(events[1].result, "监听");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn disabled_recorder_never_writes() {
        let recorder = RuntimeRecorder::disabled();
        recorder.record_data(&data_event("tab", 0, &[1]));
        recorder.record_status(&status("tab", ConnState::Idle, "停止"));
        for _ in 0..10 {
            recorder.tick_flush();
        }
        assert_eq!(recorder.flush_count(), 0);
    }

    #[test]
    fn clear_instance_removes_history_and_optionally_keeps_timing() {
        let dir = temp_dir();
        let recorder = RuntimeRecorder::new(dir.join(RUNTIME_FILE));
        recorder.record_data(&data_event("tab", 0, &[1, 2, 3]));
        recorder.record_status(&status("tab", ConnState::Running, "转发中"));

        // 清空显示区：事件/计数清零，但运行起点保留（刷新后运行时间不丢）。
        recorder.clear_instance("tab", true);
        let snapshot = recorder.snapshot();
        let state = snapshot.instances.get("tab").expect("实例应保留");
        assert!(state.data_events.is_empty());
        assert_eq!(state.total_rr, 0);
        assert!(state.last_status.is_some());
        assert!(state.started_at_ms.is_some());

        // 转发重启：连计时一起清，快照里不再有该实例。
        recorder.clear_instance("tab", false);
        assert!(!recorder.snapshot().instances.contains_key("tab"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn total_counts_survive_data_ring_eviction() {
        // 无条数上限时全部保留；累计计数仍独立递增。
        let dir = temp_dir();
        let recorder = RuntimeRecorder::new(dir.join(RUNTIME_FILE));
        let total = 1250;
        for index in 0..total {
            recorder.record_data(&data_event("tab", index, &[1, 2, 3]));
        }
        let snapshot = recorder.snapshot();
        let instance = snapshot.instances.get("tab").expect("实例应存在");
        assert_eq!(instance.data_events.len(), total);
        assert_eq!(instance.total_rr, total as u64);
        assert_eq!(instance.total_lr, 0);
        assert_eq!(instance.total_bytes, total as u64 * 3);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn load_snapshot_uses_store() {
        let dir = temp_dir();
        let path = dir.join(RUNTIME_FILE);
        let store = RuntimeSnapshotStore::with_path(path.clone());
        let mut snapshot = RuntimeSnapshot::default();
        snapshot.instances.insert("tab".to_string(), InstanceRuntimeSnapshot::default());
        store.save(&snapshot).expect("保存应成功");
        let recorder = RuntimeRecorder::new(path);
        assert!(recorder.load_snapshot().instances.contains_key("tab"));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// 构造一条带完整前后连接位的异常，供 anomaly 测试复用。
    fn anomaly(instance_id: &str, reason: &str, os_error: Option<i32>) -> AnomalyEvent {
        AnomalyEvent::new(
            instance_id,
            reason,
            "error",
            "TCP",
            "terminal",
            os_error,
            "终端连接已断开，等待重新接入",
            &status(instance_id, ConnState::Running, "双向透传中"),
            &status(instance_id, ConnState::Listening, "终端连接已断开，等待重新接入"),
        )
    }

    #[test]
    fn anomaly_jsonl_written_to_temp_dir_with_reason_and_os_error() {
        let dir = temp_dir();
        let path = dir.join(RUNTIME_FILE);
        let clock = Arc::new(AtomicI64::new(1_700_000_000_000));
        let recorder = recorder_with_clock(path, clock);
        recorder.record_anomaly(&anomaly("tab", "TCP_TERMINAL_READ_ERROR", Some(10053)));

        let jsonl_path = dir.join(ANOMALY_LOG_FILE);
        assert!(jsonl_path.exists(), "异常日志应写在快照同目录");
        assert!(jsonl_path.starts_with(std::env::temp_dir()), "绝不能写源码/仓库目录");
        let content = std::fs::read_to_string(&jsonl_path).expect("读取异常日志应成功");
        let line = content.lines().next().expect("应有一行 JSONL");
        let value: serde_json::Value = serde_json::from_str(line).expect("JSONL 应可解析");
        assert_eq!(value["reason_code"], "TCP_TERMINAL_READ_ERROR");
        assert_eq!(value["os_error"], 10053);
        assert_eq!(value["protocol"], "TCP");
        assert_eq!(value["endpoint"], "terminal");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn anomaly_record_flushes_immediately_without_waiting_for_ticker() {
        // 异常必须在进程崩溃/退出前已落盘：record_anomaly 自身立即写，
        // 不能依赖 32ms flusher + 1s 节流窗口。
        let dir = temp_dir();
        let path = dir.join(RUNTIME_FILE);
        let recorder = recorder_with_clock(path.clone(), Arc::new(AtomicI64::new(1_700_000_000_000)));
        assert_eq!(recorder.flush_count(), 0);

        recorder.record_anomaly(&anomaly("tab", "TCP_TERMINAL_EOF", None));
        assert_eq!(recorder.flush_count(), 1, "异常记录应立即落盘，不等 tick");
        let on_disk = RuntimeSnapshotStore::with_path(path).load();
        assert_eq!(
            on_disk.instances["tab"].anomaly_events.len(),
            1,
            "磁盘快照应已含异常，无需后续 tick"
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn legacy_snapshot_without_anomaly_events_parses() {
        // 旧版本 usopp-runtime.txt 没有 anomaly_events 字段，必须能无损解析为空。
        let json = r#"{"version":1,"instances":{"tab":{"data_events":[],"system_events":[],"last_status":null,"started_at_ms":null,"accumulated_ms":0,"chart_buckets":[],"last_connection_sample_ms":0,"total_rr":0,"total_lr":0,"total_bytes":0}}}"#;
        let snapshot = RuntimeSnapshot::from_json(json);
        let instance = snapshot.instances.get("tab").expect("旧快照应可解析");
        assert!(instance.anomaly_events.is_empty());
        let _ = serde_json::from_str::<AnomalyEvent>("{}").expect("AnomalyEvent 全字段可缺省");
    }

    #[test]
    fn clear_instance_keeps_anomaly_evidence() {
        let dir = temp_dir();
        let path = dir.join(RUNTIME_FILE);
        let clock = Arc::new(AtomicI64::new(1_700_000_000_000));
        let recorder = recorder_with_clock(path, clock);
        recorder.record_data(&data_event("tab", 0, &[1, 2, 3]));
        recorder.record_anomaly(&anomaly("tab", "TCP_TERMINAL_EOF", None));

        // 清空显示区：普通事件清零，异常证据链仍在。
        recorder.clear_instance("tab", true);
        let snapshot = recorder.snapshot();
        let instance = snapshot.instances.get("tab").expect("实例应保留");
        assert!(instance.data_events.is_empty());
        assert_eq!(instance.anomaly_events.len(), 1);

        // 转发重启：计时清零但异常仍留档，不随历史一起抹掉。
        recorder.clear_instance("tab", false);
        let instance = recorder.snapshot().instances.get("tab").cloned().unwrap();
        assert_eq!(instance.started_at_ms, None);
        assert_eq!(instance.accumulated_ms, 0);
        assert_eq!(instance.anomaly_events.len(), 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn anomaly_dedupe_within_one_second_and_summary_on_read() {
        let dir = temp_dir();
        let path = dir.join(RUNTIME_FILE);
        let base = 1_700_000_000_000;
        let clock = Arc::new(AtomicI64::new(base));
        let recorder = recorder_with_clock(path, clock.clone());
        let event = anomaly("tab", "TCP_TERMINAL_EOF", None);

        recorder.record_anomaly(&event);
        clock.store(base + 500, Ordering::Relaxed);
        recorder.record_anomaly(&event); // 抑制 1
        clock.store(base + 800, Ordering::Relaxed);
        recorder.record_anomaly(&event); // 抑制 2
        let instance = recorder.snapshot().instances.get("tab").cloned().unwrap();
        assert_eq!(instance.anomaly_events.len(), 1, "1 秒内同因只写首条");

        // 窗口过后仍未遇到同类事件：读取快照时补一条摘要，保证「被抑制 N 次」不丢。
        clock.store(base + 1_900, Ordering::Relaxed);
        let instance = recorder.snapshot().instances.get("tab").cloned().unwrap();
        assert_eq!(instance.anomaly_events.len(), 2);
        assert_eq!(instance.anomaly_events[1].reason_code, ANOMALY_SUMMARY_REASON);
        assert!(instance.anomaly_events[1].message.contains("2"));

        // 摘要只补一次，不能每次 snapshot 都重复输出。
        let again = recorder.snapshot().instances.get("tab").cloned().unwrap();
        assert_eq!(again.anomaly_events.len(), 2);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn anomaly_mapped_into_system_events() {
        let dir = temp_dir();
        let path = dir.join(RUNTIME_FILE);
        let clock = Arc::new(AtomicI64::new(1_700_000_000_000));
        let recorder = recorder_with_clock(path, clock);
        recorder.record_anomaly(&anomaly("tab", "TCP_PLATFORM_EOF", None));

        let instance = recorder.snapshot().instances.get("tab").cloned().unwrap();
        let anomaly_event = instance
            .system_events
            .iter()
            .find(|event| event.kind == "anomaly")
            .expect("anomaly 应映射进 system_events");
        assert_eq!(anomaly_event.result, "异常");
        assert_eq!(anomaly_event.tone, "warn");
        assert!(anomaly_event.label.contains("TCP_PLATFORM_EOF"));
        assert_eq!(anomaly_event.instance_id, "tab");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn disabled_recorder_anomaly_never_writes_jsonl() {
        let recorder = RuntimeRecorder::disabled();
        recorder.record_anomaly(&anomaly("tab", "TCP_TERMINAL_EOF", None));
        assert_eq!(recorder.flush_count(), 0);
        assert!(recorder.snapshot().instances.is_empty());
    }
}
