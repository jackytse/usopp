//! 运行时数据持久化：环形缓冲、系统事件派生、节流落盘与快照读取。
//!
//! 设计约束（见 docs/system_design.md）：
//! - 快照单文件 `{app_config_dir}/usopp-runtime.txt`，内容为 snake_case JSON；
//! - 记录器挂在 `EventSink` 唯一出口，TCP/UDP 转发循环与 Manager 主动发送均覆盖；
//! - 落盘复用既有 32ms flusher，内部以 dirty + AtomicU64 节流到最多 1 次/秒；
//! - 关键状态（IDLE / ERROR / 连接位 true→false / error 事件）立即写盘；
//! - 不新增任何定时器、不新增依赖、坏数据一律静默回退空快照。

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use chrono::Utc;
use serde::{Deserialize, Serialize};

use crate::error::RelayError;
use crate::models::config::{PersistedConfig, RelayMode};
use crate::models::events::{ConnState, Direction, InstanceStatus, RelayDataEvent, RelayErrorEvent};
use crate::store::atomic_write_text;

use super::lock_mutex;

/// 快照格式版本；非法/缺失版本按 1 处理。
pub const SNAPSHOT_VERSION: u32 = 1;
/// 每实例保留的最近数据事件条数。
pub const MAX_DATA_PER_INSTANCE: usize = 10000;
/// 每实例保留的最近系统事件条数。
pub const MAX_SYSTEM_EVENTS_PER_INSTANCE: usize = 2000;
/// 每实例写入快照的最近图表桶数。
pub const MAX_BUCKETS: usize = 30;
/// 落盘节流窗口：1 秒最多一次（关键状态不受限）。
pub const FLUSH_INTERVAL_MS: u64 = 1000;
/// 快照文件上限，超出时按设计中的阶梯裁剪。
pub const MAX_RUNTIME_FILE_BYTES: usize = 128 * 1024 * 1024;
/// 快照文件名，与 `usopp-config.txt` 同级。
pub const RUNTIME_FILE: &str = "usopp-runtime.txt";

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

fn state_name(state: ConnState) -> &'static str {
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
    pub last_status: Option<InstanceStatus>,
    pub started_at_ms: Option<i64>,
    pub accumulated_ms: i64,
    pub chart_buckets: Vec<RecordedBucket>,
    pub last_connection_sample_ms: i64,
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
    last_status: Option<InstanceStatus>,
    started_at_ms: Option<i64>,
    accumulated_ms: i64,
    connection_samples: VecDeque<(i64, u8)>,
    last_connection_sample_ms: i64,
    seen_status_keys: HashSet<String>,
    last_error_dedupe: Option<(String, i64)>,
}

impl InstanceRuntimeState {
    fn from_snapshot(snapshot: InstanceRuntimeSnapshot) -> Self {
        Self {
            data_events: snapshot.data_events.into_iter().collect(),
            system_events: snapshot.system_events.into_iter().collect(),
            last_status: snapshot.last_status,
            started_at_ms: snapshot.started_at_ms,
            accumulated_ms: snapshot.accumulated_ms,
            connection_samples: VecDeque::new(),
            last_connection_sample_ms: snapshot.last_connection_sample_ms,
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
        let store = RuntimeSnapshotStore::with_path(path);
        let mut recorder = Self {
            state: Mutex::new(RecorderState::default()),
            store,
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
            instance.data_events.push_back(recorded);
            if instance.data_events.len() > MAX_DATA_PER_INSTANCE {
                let overflow = instance.data_events.len() - MAX_DATA_PER_INSTANCE;
                instance.data_events.drain(0..overflow);
            }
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
                if instance.system_events.len() > MAX_SYSTEM_EVENTS_PER_INSTANCE {
                    let overflow = instance.system_events.len() - MAX_SYSTEM_EVENTS_PER_INSTANCE;
                    instance.system_events.drain(0..overflow);
                }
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
                if instance.system_events.len() > MAX_SYSTEM_EVENTS_PER_INSTANCE {
                    let overflow = instance.system_events.len() - MAX_SYSTEM_EVENTS_PER_INSTANCE;
                    instance.system_events.drain(0..overflow);
                }
            }
        }
        self.mark_dirty();
        self.flush_now();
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

    /// 活跃态首次记起点；停止/异常冻结累计时长。
    fn migrate_runtime(&self, instance: &mut InstanceRuntimeState, state: ConnState, now: i64) {
        if is_active_state(state) {
            if instance.started_at_ms.is_none() {
                instance.started_at_ms = Some(now);
            }
        } else if state == ConnState::Idle || state == ConnState::Error {
            if let Some(started) = instance.started_at_ms.take() {
                instance.accumulated_ms = (now - started).max(0);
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

    /// 克隆内存态并生成图表桶；IPC 与落盘共用同一份口径。
    pub fn snapshot(&self) -> RuntimeSnapshot {
        let guard = lock_mutex(&self.state);
        let mut instances = HashMap::new();
        for (instance_id, state) in guard.instances.iter() {
            instances.insert(
                instance_id.clone(),
                InstanceRuntimeSnapshot {
                    data_events: state.data_events.iter().cloned().collect(),
                    system_events: state.system_events.iter().cloned().collect(),
                    last_status: state.last_status.clone(),
                    started_at_ms: state.started_at_ms,
                    accumulated_ms: state.accumulated_ms,
                    chart_buckets: build_buckets(state),
                    last_connection_sample_ms: state.last_connection_sample_ms,
                },
            );
        }
        RuntimeSnapshot {
            version: SNAPSHOT_VERSION,
            instances,
        }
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

    fn status(instance_id: &str, state: ConnState, message: &str) -> InstanceStatus {
        InstanceStatus {
            instance_id: instance_id.to_string(),
            state,
            platform_connected: is_active_state(state),
            terminal_connected: false,
            terminal_listening: state == ConnState::Listening,
            message: message.to_string(),
        }
    }

    #[test]
    fn data_and_system_events_use_ring_eviction() {
        let dir = temp_dir();
        let recorder = RuntimeRecorder::new(dir.join(RUNTIME_FILE));
        for index in 0..(MAX_DATA_PER_INSTANCE + 7) {
            recorder.record_data(&data_event("tab", index, &[index as u8]));
        }
        for index in 0..(MAX_SYSTEM_EVENTS_PER_INSTANCE + 5) {
            recorder.record_status(&status("tab", ConnState::Running, &format!("状态-{index}")));
        }
        let snapshot = recorder.snapshot();
        let instance = snapshot.instances.get("tab").expect("实例应存在");
        assert_eq!(instance.data_events.len(), MAX_DATA_PER_INSTANCE);
        assert_eq!(instance.data_events[0].payload_hex, "07");
        assert_eq!(instance.system_events.len(), MAX_SYSTEM_EVENTS_PER_INSTANCE);
        assert_eq!(instance.system_events[0].label, "状态-5");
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
        for index in 0..MAX_DATA_PER_INSTANCE {
            instance.data_events.push(RecordedDataEvent {
                direction: Direction::RR,
                timestamp_ms: 1_700_000_000_000 + index as i64,
                payload_hex: "AA".to_string(),
            });
        }
        for index in 0..MAX_SYSTEM_EVENTS_PER_INSTANCE {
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
        assert_eq!(parsed.instances["tab"].data_events.len(), 1_000);
        assert_eq!(parsed.instances["tab"].system_events.len(), 250);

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
}
