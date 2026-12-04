# USOPP 增量系统设计：控制台长文本不破版 + 运行时数据持久化与刷新恢复（P0-1 ~ P0-3）

> 架构师：高见远（software-architect）
> 基线：`C:/Users/Administrator/Projects/usopp`（Tauri v2 + Vue 3 + Pinia + Vite+，pnpm，vitest）
> 输入：team-lead 转达的**定稿 PRD**（控制台长文本不破版 / 后端记录运行时数据 / 前端刷新后自动同步）
> 性质：**增量设计**。不重写既有架构，不回退工作区约 25+ 未提交改动，不改 lockfile / 依赖。所有结论基于对当前源码的只读核查。
> 配套图：`docs/sequence-diagram.mermaid`、`docs/class-diagram.mermaid`

---

## Part A：系统设计

### 1. 实现方案与选型对比

#### 1.0 核心技术难点

| 难点 | 说明 |
|---|---|
| 事件出口唯一但形态不一 | `data` 走 `EventSink` 的 32ms/200 条批量出口（`relay/mod.rs:28-97`），`status`/`error` 直接 `emit`；TCP/UDP 转发循环通过 `RelayContext.sink` 发事件，`Manager::send_*` 也发 `data`。必须找到一个**所有事件都经过**的挂点，否则恢复后数据不全。 |
| 不能新增定时器 | 前端唯一 1s 时钟在 `useRelayEvents.ts:onMounted`；`prototypeBridge.ts:825` 复用它。后端已有 32ms flusher（`tauri::async_runtime::spawn` + `tokio::time::interval`）。落盘节流必须**复用后端既有 32ms tick**，不得新开 1s ticker，更不得在前端加 `setInterval`。 |
| 系统事件字段需要配置才能派生 | `SystemEvent.address` 当前由前端 `addressFor(message, tab配置)` 派生（`useRelayEvents.ts:31-47` + `prototypeBridge.ts` 同款副本）；后端 `InstanceStatus.message` 是泛化文案（如"平台连接异常，读取失败"），本身不含地址。后端要落 `label/address/result/tone`，必须拿到任务配置。 |
| 恢复顺序强约束 | PRD 明确：`restoreWiredTaskIds()` → 实例 settle → 拉快照写入 appState → `refreshActivePrototypeStatuses(true)` 强制 `list_instances` 覆盖 → `syncTask + renderAll` 一次性呈现。顺序错了会导致 `applyStatusForMetrics` 重置运行起点，或原型状态被旧值覆盖。 |
| 长文本 flex 挤压 | `.console-line{display:flex}` + `.dir{flex:none}`；系统事件把 `[长消息::时间]`、`.sys-addr`、`.sys-act` 放成 3 个 flex 子项。≥1000 字符时不可收缩的 `.dir.sys` 撑满宽度，右侧"异常"被 `word-break:break-all` 挤成竖排、地址断裂。 |
| 文件体积与坏数据 | 50 实例 × (10000 数据 + 2000 系统事件) 需控制到 ~128MiB；坏 JSON / 缺字段 / 超限必须回退空快照，绝不 panic、绝不弹错。 |
| 两份 HTML 字节级同步 | `scripts/prototype-sync-check.mjs` 对 CSS 与未登记区域逐字节比对，`renderConsole` **不在** WIRED_REGIONS 白名单内。CSS 修改必须同步到 `index.html` 与 `docs/prototype/usopp-layout-prototype.html` 的完全相同位置，且改后 `pnpm check:prototype` 仍 PASS。 |

#### 1.1 选型对比与结论（逐项）

**（A）快照存储结构：单文件 vs 分实例**

| 方案 | 优点 | 缺点 | 结论 |
|---|---|---|---|
| 每实例一个文件（`usopp-runtime/<id>.json`） | 单实例写入小 | 文件数量随实例增长；删除/新建实例要清理孤儿文件；读取需遍历目录合并；50 实例 = 50 次打开 | ❌ 不采用 |
| **单文件 `usopp-runtime.txt`（内含 `instances` map）** | 一次原子写完成全部实例；读取一次解析；生命周期与 `usopp-config.txt` 对称；易于做全局 128MiB 上限 | 单文件写放大（1s 一次全量写） | ✅ **采用** |

- 路径：`{app_config_dir}/usopp-runtime.txt`（与 `ConfigStore::base_dir()` 同源）。内容是 JSON，扩展名沿用 `.txt`（与 `usopp-config.txt` 一致），**不新增依赖、不新增配置字段**。
- 顶层结构：`{ version: 1, instances: { [instanceId]: InstanceRuntimeSnapshot } }`。
- 上限：`MAX_RUNTIME_FILE_BYTES = 128 * 1024 * 1024`；写前序列化检测，超限按 `data_events` 5000→2500→1000→500→0、`system_events` 1000→500→250→0 逐级裁剪后再写；极端情况只保留状态字段。

**（B）recorder 放在 EventSink 还是 RelayManager**

| 方案 | 覆盖面 | 问题 | 结论 |
|---|---|---|---|
| 放 `RelayManager` 方法内（`send_*` 等） | 仅覆盖 Manager 主动发出的 `data` | **漏掉** tcp.rs/udp.rs 转发循环里由 `RelayContext.sink` 发出的 `data`/`status`/`error`（`grep`：tcp.rs 有 9 处 `ctx.sink.emit_*`，udp.rs 有 4 处），恢复后数据大量缺失 | ❌ 不采用 |
| **放 `EventSink`，新增 `recorder: Option<Arc<RuntimeRecorder>>` 字段** | **唯一出口**：所有 data/status/error 都经过 `emit_data` / `emit_status` / `emit_error`；`EventSink::null()` 天然禁用 | 需给 EventSink 加一个可选字段和 3 行记录调用 | ✅ **采用** |

- `EventSink::new(app)` 注入 `Some(Arc::new(RuntimeRecorder::new(path)))`；`EventSink::null()` 用 `None`，测试模式零文件 I/O。
- 记录动作在 `emit_data`/`emit_status`/`emit_error` 内**先于** `app.emit` 调用（先落内存环形缓冲，再发 WebView），失败不影响既有事件链路。
- 地址簿通过 `EventSink::update_address_book(&cfg)` 由 `RelayManager::new` / `save_config` 同步（见 3.5）。

**（C）落盘节流：复用 1s ticker vs 新 ticker**

| 方案 | 定时器数量 | 风险 | 结论 |
|---|---|---|---|
| 新建 `tokio::time::interval(1000ms)` 专用于落盘 | +1 | 违背"不新增定时器"精神；两个 ticker 时序耦合更难测；`EventSink::null()` 下会空转 | ❌ 不采用 |
| 前端 1s 时钟里 `invoke(flush)` | 前端 +1 IPC/s | 前端不持有后端状态，无法批量；违背"前端时钟唯一且不做持久化" | ❌ 不采用 |
| **在既有 32ms flusher 循环里调用 `recorder.tick_flush()`，内部以 `AtomicU64 last_flush_ms` + `AtomicBool dirty` 门控到 ≤1 次/秒** | +0 | 32ms tick 是 `EventSink::new` 已启动的 async 任务；`null()` 不会启动，天然隔离 | ✅ **采用** |

- `tick_flush()` 每次 32ms 被调用，但只有 `dirty && now - last_flush_ms >= 1000` 才真正写盘；无脏数据零写盘。
- 关键状态（停止/断开/异常）由 `record_status`/`record_error` 内部判定后调 `flush_now()` 绕过节流立即写。
- 写盘在 32ms tick 任务内同步执行（1s 最多 1 次，典型快照 <100KB；若实测 >16ms 可改 `spawn_blocking` + 写盘在途标志，**仍不新增定时器**）。失败保留 dirty，下次 tick 重试；`last_flush_ms` 在尝试时更新，避免高频重试。

**（D）字节编码：hex vs base64**

| 方案 | 体积 | 可读性 | 与现有约定 | 结论 |
|---|---|---|---|---|
| JSON 数字数组（`Vec<u8>` → `[5F,8D,...]` 十进制） | 最大（每字节 2~4 字符 + 逗号） | 差 | 前端 `RelayDataEvent.payload` 是 `number[]`，但 PRD 明确要求 hex | ❌ 不采用 |
| base64 | 最小（4/3 膨胀） | 不可读 | 需引入编解码，仓库无现成 helper | ❌ 不采用 |
| **大写 hex、无分隔（如 `5F8D52B6`）** | 2×（可接受） | 高，可直接 `Get-Content` 检查 | 与 `formatHex()`（`format.ts:3-11`，大写两位 + 空格）同源；前端只需新增 `hexToBytes()` 解码（容忍空格/小写） | ✅ **采用** |

- Rust 侧编码器：每个字节 `format!("{:02X}", b)` 拼接，`payload` 为空 → 空字符串。
- TS 侧新增 `hexToBytes(hex: string): number[]`：`hex.replace(/\s/g,"").match(/.{2}/g)` → `parseInt(pair,16)`；非法奇数长度按前 `floor(n/2)` 字节处理，坏数据不抛错。
- 不存 `text_preview`（PRD 只要求 raw bytes；hex 可从任意字节还原，且避免 UTF-8 非法字节丢失）。

**（E）图表桶是否入快照**

| 方案 | 一致性 | 复杂度 | 结论 |
|---|---|---|---|
| 不入快照，重启后前端从数据事件重放 | 数据桶可还原，但连接数采样丢失（连接事件不在 10000 条数据里） | 低 | ❌ 仅作为缺失兜底 |
| **快照含最近 30 桶（`chart_buckets`）**；缺失/为空时前端用 `data_events` 经既有 `upsertBucket` 重放 | 报文速率/累计流量/网络吞吐/连接数全部可恢复 | 后端需在 snapshot() 时按 `bucketStartMs` 聚合 | ✅ **采用** |

- 后端不维护独立桶状态：以 `data_events` 环形缓冲为唯一数据源，在 `snapshot()` 中按 `floor(ts/1000)*1000` 聚合 `rr/lr/rr_bytes/lr_bytes`；`connection_samples`（按 1s 节流的 `status` 采样，≤30）覆盖 `connections/has_connection_sample`；裁剪到最近 30 桶。
- 前端 `applyRuntimeSnapshot`：`chart_buckets.length > 0` → 直接写入 `series.buckets`；否则用 `data_events` 逐条 `upsertBucket` 重放（PRD P4 兜底），并置 `series.lastConnectionSampleMs = payload.last_connection_sample_ms ?? 0`。

**（F）长文本 CSS 具体策略：flex 子项 min-width/flex 规则 vs 结构化换行**

| 方案 | 改动面 | 校验风险 | 结论 |
|---|---|---|---|
| 改 `renderConsole` DOM：把长消息包进 `.payload`、右侧 addr+act 包进 flex 组 | JS 两处 + CSS 两处；`renderConsole` 不在 WIRED 白名单，必须逐字节同步；引入新 DOM 结构 | 高（原型同步检查 + 复制按钮定位回归） | ❌ 不采用 |
| **纯 CSS：给可换行子项 `min-width:0` + `flex:0 1 auto`，给右侧两项 `flex:0 0 auto; white-space:nowrap`** | 只改两份 HTML 的同一段 CSS（4 条规则），JS/DOM 零改动 | 低（两份同步即可通过 `check:prototype`） | ✅ **采用** |

具体规则（两份 HTML 的 `.console-line` 段同步修改，不新增文案）：

```css
.console-line .dir { color: #8ec5ff; flex: none; }               /* 数据行短标签保持不收缩 */
.console-line .dir.sys { flex: 0 1 auto; min-width: 0; }         /* 【新增】系统事件长消息可收缩+换行 */
.console-line .payload { color: var(--console-fg); flex: 1 1 auto; min-width: 0; } /* 【改】长报文在自身列内换行 */
.console-line .sys-addr { color: #cbd5e1; flex: 0 0 auto; white-space: nowrap; }   /* 【改】地址不拆断 */
.console-line .sys-act { color: #86efac; flex: 0 0 auto; white-space: nowrap; margin-left: auto; } /* 【改】状态单行靠右 */
```

原理：`.console-line` 已有 `white-space: pre-wrap; word-break: break-all`，`.dir.sys` 放开收缩后长消息在剩余宽度内折行；`.sys-addr`/`.sys-act` 不参与收缩且不换行，永远单行；`.console-line` 的 `padding-right: 30px` 为绝对定位的 `.line-copy` 保留空间，复制按钮仍可点击。800px / 1280px 均成立。

#### 1.2 架构模式

- Rust：**状态管理模式**。`RuntimeRecorder` 作为独立状态拥有者，`app.manage()` 注入；`EventSink` 作为事件入口写入者；`store.rs::atomic_write_text` 作为唯一落盘出口。
- 前端：**单一 action 写入 + 单入口桥接**。`applyRuntimeSnapshot` 在 store 内做替换/去重/兜底，`prototypeBridge.ts` 只负责在既定恢复顺序中发一次 IPC。
- 不改既有 MVC/MVVM 结构，遵循"最小增量"。

---

### 2. 完整文件列表（相对路径）及改动性质

| 文件 | 改动性质 | 说明 |
|---|---|---|
| `src-tauri/src/relay/recorder.rs` | **新增** | 常量 + `RuntimeSnapshot` 系列 struct + `RuntimeRecorder` 环形缓冲/节流/立即刷/重放 + `RuntimeSnapshotStore` + `#[cfg(test)]` 单测 |
| `src-tauri/src/relay/mod.rs` | 修改 | `pub mod recorder;`；`EventSink` 新增 `recorder: Option<Arc<RuntimeRecorder>>`；`new()` 注入、`null()` 置 None；`emit_data/status/error` 各加 1 行记录；32ms flusher 内加 `tick_recorder_flush()`；新增 `update_address_book()` |
| `src-tauri/src/relay/manager.rs` | 小改 | `new()` 与 `save_config()` 内调用 `self.sink.update_address_book(&cfg)`；其余（导出、list_instances 等）不变 |
| `src-tauri/src/lib.rs` | 小改 | setup 中构造并 `app.manage(recorder)`；`invoke_handler` 增加 `commands::get_runtime_snapshot`；不得覆盖未提交改动 |
| `src-tauri/src/commands.rs` | 小改 | 新增 `get_runtime_snapshot(app) -> ApiResponse<RuntimeSnapshot>` |
| `src-tauri/src/store.rs` | **不改** | 已有 `pub(crate) atomic_write_text`，直接复用；仅由单测验证复用无回归 |
| `src-tauri/tests/runtime_snapshot_integration.rs` | **新增** | 跨模块集成：文件往返 / 坏数据回退 / 128MiB 裁剪 / 关键状态立即刷 |
| `src/types/runtime.ts` | **新增** | 快照 IPC payload 的 TS 类型（snake_case，与 Rust 对齐） |
| `src/utils/format.ts` | 小改 | 新增 `hexToBytes()`（容忍空格/小写，坏数据不抛错）；既有函数不变 |
| `src/stores/appState.ts` | 修改 | 新增 `applyRuntimeSnapshot(payload)` action；并入 `return` 导出；**不改** `MAX_DATA_PER_TAB`/`hydrate`/1s 逻辑 |
| `src/prototypeBridge.ts` | 小改 | 新增 `restoreRuntimeSnapshot()`；在 `Promise.allSettled(pendingRestores).then(...)` 里插入快照拉取（位于 `refreshActivePrototypeStatuses(true)` 之前）；不改退出确认与落盘 tick |
| `index.html` | 修改 | 仅 `.console-line` 段 4 条 CSS 规则（约 283-297 行）；不新增文案、不改 `renderConsole` |
| `docs/prototype/usopp-layout-prototype.html` | 修改 | 与 `index.html` **逐字节相同**的 CSS 修改（同位置 283-297 行） |
| `src/__tests__/runtimeSnapshot.spec.ts` | **新增** | `applyRuntimeSnapshot` 替换语义 / 去重键 / 桶缺失重放 / 运行起点 / demo 守卫 / `hexToBytes` |
| `src/__tests__/bridgeRestoreSnapshot.spec.ts` | **新增** | 桥接恢复顺序：实例 settle 后调用、先快照后 `list_instances(force)`、失败静默、demo/非 Tauri 不请求 |
| `src/__tests__/consoleLayout.spec.ts` | **新增** | 静态守卫：两份 HTML 的 `.console-line` CSS 块一致且含 `min-width:0` / `white-space:nowrap`；`renderConsole` 无改动 |

**明确不改动（冻结 / 保护清单）**：

- `pnpm-lock.yaml`、`src-tauri/Cargo.toml`、`package.json`（依赖零新增）。
- `src/composables/useRelayEvents.ts`（唯一 1s 时钟，逻辑零改；可选只加边界注释，**本次不加**）。
- `src/App.vue`、`src/components/*`、`src/types/relay.ts`、`src/types/events.ts`、`src/utils/chart.ts`、`src/stores/settings.ts`。
- 工作区已存在的 25+ 未提交文件：只做**增量编辑**，绝不用旧版本覆盖（尤其 `lib.rs` / `manager.rs` / `appState.ts` / `prototypeBridge.ts` / 两份 HTML 均已在未提交列表中）。
- `scripts/prototype-sync-check.mjs`（校验器本身不改）。

---

### 3. 数据结构与接口

#### 3.1 Rust 快照模型（`src-tauri/src/relay/recorder.rs`，全部 `#[serde(rename_all = "snake_case")]`）

```rust
pub const SNAPSHOT_VERSION: u32 = 1;
pub const MAX_DATA_PER_INSTANCE: usize = 10000;
pub const MAX_SYSTEM_EVENTS_PER_INSTANCE: usize = 2000;
pub const MAX_BUCKETS: usize = 30;
pub const FLUSH_INTERVAL_MS: u64 = 1000;
pub const MAX_RUNTIME_FILE_BYTES: usize = 128 * 1024 * 1024;
pub const RUNTIME_FILE: &str = "usopp-runtime.txt";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub struct RuntimeSnapshot {
    #[serde(default = "default_version")]
    pub version: u32,                                    // 默认 1
    #[serde(default)]
    pub instances: HashMap<String, InstanceRuntimeSnapshot>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "snake_case", default)]
pub struct InstanceRuntimeSnapshot {
    pub data_events: Vec<RecordedDataEvent>,             // ≤10000，按时间升序
    pub system_events: Vec<RecordedSystemEvent>,         // ≤2000，按时间升序
    pub last_status: Option<InstanceStatus>,             // 最后状态；None 表示无记录
    pub started_at_ms: Option<i64>,                      // 活跃起点；停止/异常时为 None
    pub accumulated_ms: i64,                             // 冻结累计时长(ms)，默认 0
    pub chart_buckets: Vec<RecordedBucket>,              // ≤30；空则前端重放
    pub last_connection_sample_ms: i64,                  // 默认 0
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub struct RecordedDataEvent {
    pub direction: Direction,        // "RR" | "LR"（复用既有 serde rename）
    pub timestamp_ms: i64,           // Unix 毫秒
    pub payload_hex: String,         // 大写两位无分隔；空字节为空串
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub struct RecordedSystemEvent {
    pub instance_id: String,
    pub timestamp_ms: i64,           // Unix 毫秒（收到 status/error 时取）
    pub kind: String,                // "status" | "error"
    pub label: String,               // status.message.trim() 或 error.message，为空回退 state/"状态更新"
    pub address: String,             // 由地址簿派生；取不到为 "—"
    pub result: String,              // "连接"|"断开"|"监听"|"关闭"|"异常"|"运行"
    pub tone: String,                // "ok" | "off" | "warn"
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "snake_case")]
pub struct RecordedBucket {
    pub bucket_start_ms: i64,        // floor(timestamp_ms / 1000) * 1000
    pub rr: u32,
    pub lr: u32,
    pub rr_bytes: u64,
    pub lr_bytes: u64,
    pub connections: u8,             // 0 | 1 | 2
    pub has_connection_sample: bool,
}
```

> `kind`/`tone` 用 `String` 而非 enum：与 TS 字符串联合类型一一对应，避免前后端枚举序列化口径漂移；取值由 `record_*` 内部固定，单测断言值域。

#### 3.2 录制器与存储（`src-tauri/src/relay/recorder.rs`）

```rust
#[derive(Debug, Clone)]
pub struct RuntimeRecorder {
    state: std::sync::Mutex<RecorderState>,   // 用 relay::lock_mutex 容忍中毒
    store: RuntimeSnapshotStore,
    dirty: AtomicBool,
    last_flush_ms: AtomicU64,
}

#[derive(Default)]
struct RecorderState {
    instances: HashMap<String, InstanceRuntimeState>,
    address_book: HashMap<String, AddressBookEntry>,  // instance_id → (platform_addr, terminal_addr)
}

#[derive(Default)]
struct InstanceRuntimeState {
    data_events: VecDeque<RecordedDataEvent>,          // cap 10000
    system_events: VecDeque<RecordedSystemEvent>,      // cap 2000
    last_status: Option<InstanceStatus>,
    started_at_ms: Option<i64>,
    accumulated_ms: i64,
    connection_samples: VecDeque<(i64, u8)>,           // cap 30，1s 节流采样
    last_connection_sample_ms: i64,
    seen_status_keys: HashSet<String>,                 // "STATE|message" 累积去重（与前端 lastEventAt Map 同口径；文案集合有限，不会无限增长）
    last_error_dedupe: Option<(String, i64)>,          // (message, timestamp_ms)，1s 窗口
}

impl RuntimeRecorder {
    pub fn new(path: PathBuf) -> Self;                 // 构造时 load_snapshot() 入内存（坏数据→空）
    pub fn disabled() -> Self;                         // 仅供测试/占位，不产生文件 I/O
    pub fn update_address_book(&self, cfg: &PersistedConfig);
    pub fn record_data(&self, event: &RelayDataEvent);
    pub fn record_status(&self, status: &InstanceStatus);
    pub fn record_error(&self, error: &RelayErrorEvent);
    pub fn tick_flush(&self);                          // 32ms flusher 调用；dirty && ≥1s 才写
    fn flush_now(&self);                               // 关键状态立即写；失败保留 dirty
    pub fn snapshot(&self) -> RuntimeSnapshot;         // 克隆内存态 + 生成 30 桶
    fn load_snapshot(&self) -> RuntimeSnapshot;        // 坏数据一律 default()
    fn bounded_json(snapshot: &RuntimeSnapshot) -> String; // ≤128MiB 裁剪序列化
}

> **EventSink 构造签名变更**：`EventSink::new(app: AppHandle)` → `EventSink::new(app: AppHandle, runtime_path: PathBuf)`（T03 完成）。`setup()` 中传 `base_dir.join("usopp-runtime.txt")`，`base_dir` 复用既有变量，不重复查询。`EventSink::null()` 签名不变。这是本次**唯一**的既有公开函数签名变更，所有调用点仅 `lib.rs:182` 一处。

#[derive(Debug, Clone)]
pub struct RuntimeSnapshotStore {
    path: PathBuf,   // {base_dir}/usopp-runtime.txt
}
impl RuntimeSnapshotStore {
    pub fn new(base_dir: PathBuf) -> Self;
    pub fn with_path(path: PathBuf) -> Self;           // 单测用
    pub fn load(&self) -> RuntimeSnapshot;             // 绝不返回 Err / panic
    pub fn save(&self, snapshot: &RuntimeSnapshot) -> Result<(), RelayError>; // 复用 atomic_write_text
}
```

#### 3.3 IPC 命令签名（唯一新增命令）

```rust
// src-tauri/src/commands.rs
#[tauri::command]
pub async fn get_runtime_snapshot(app: AppHandle) -> ApiResponse<RuntimeSnapshot> {
    let recorder = app.state::<Arc<RuntimeRecorder>>();
    ApiResponse::success(recorder.snapshot())
}
```

- 注册：`src-tauri/src/lib.rs` 的 `generate_handler![...]` 末尾追加 `commands::get_runtime_snapshot`。
- 响应格式沿用 `{code, data, message}`（`code=0` 成功；坏数据/空文件返回 `code=0, data=空快照`）。
- 命令参数：无；前端调用 `invokeCommand("get_runtime_snapshot", {})`（命令名 snake_case，无参数无需 camelCase 转换）。

#### 3.4 TS 类型（`src/types/runtime.ts`，新增；字段名与 Rust 完全一致 = snake_case）

```ts
import type { InstanceStatusPayload } from "./events";
import type { Direction } from "./relay";
import type { ChartBucket, SystemEventKind, SystemEventTone } from "./views";

export interface RuntimeSnapshotPayload {
  version: number;
  instances: Record<string, InstanceRuntimePayload>;
}
export interface InstanceRuntimePayload {
  data_events: RuntimeDataEventPayload[];
  system_events: RuntimeSystemEventPayload[];
  last_status: InstanceStatusPayload | null;
  started_at_ms: number | null;
  accumulated_ms: number;
  chart_buckets: RuntimeBucketPayload[];
  last_connection_sample_ms: number;
}
export interface RuntimeDataEventPayload {
  direction: Direction;
  timestamp_ms: number;
  payload_hex: string;
}
export interface RuntimeSystemEventPayload {
  instance_id: string;
  timestamp_ms: number;
  kind: SystemEventKind;
  label: string;
  address: string;
  result: string;
  tone: SystemEventTone;
}
export type RuntimeBucketPayload = ChartBucket; // 字段同名：bucket_start_ms→需映射为 bucketStartMs
```

> 注意：`ChartBucket` 是 camelCase（`bucketStartMs` / `rrBytes`），而快照桶是 snake_case。TS 中单独声明 `RuntimeBucketPayload`（`bucket_start_ms/rr_bytes/lr_bytes/has_connection_sample`），在 `applyRuntimeSnapshot` 中映射为 `ChartBucket`，不要直接 `as ChartBucket`。

#### 3.5 appState 新增 action（`src/stores/appState.ts`）

```ts
function applyRuntimeSnapshot(payload: RuntimeSnapshotPayload): void {
  // 前置守卫：demoMode / payload 非法直接返回
  // 遍历 tabs（替换语义，只覆盖本任务存在的 tabId）：
  //   dataByTab[tid]        = data_events.map(hexToBytes → RelayDataEvent)  // 全量替换
  //   systemEventsByTab[tid] = 快照事件映射 + 现有事件中“去重键不在快照内”的项，排序、cap MAX_DATA_PER_TAB
  //   chartSeriesByTab[tid]  = createChartSeries() → buckets 直接写入(30) 或 data_events 重放；lastConnectionSampleMs 赋值
  //   startedAtByTab/frozenUptimeByTab = 依 last_status.state 与 started_at_ms/accumulated_ms 恢复
  //   instances[tid] = last_status ? mapInstanceStatus(last_status) : 保留现值
  // dataRevision += 1
}
```

去重键（与 PRD 一致）：`${instanceId}|${kind}|${timestampMs}|${label}`。快照内部也按该键去重（避免后端 dedupe 与前端 dedupe 窗口不一致导致重复）。

#### 3.6 字段单位与默认值汇总

| 字段 | 单位 | 默认值 / 缺省行为 |
|---|---|---|
| `timestamp_ms` / `started_at_ms` / `last_connection_sample_ms` | Unix 毫秒（`i64` / JS `number`） | 缺失→`0`（时间类）；`started_at_ms` 缺失→`null` |
| `accumulated_ms` | 毫秒 | 缺失→`0` |
| `payload_hex` | 大写 hex 字符串，无分隔 | 缺失→`""`（空报文） |
| `payload`（前端） | `number[]`，0~255 | 由 `hexToBytes` 还原 |
| `direction` | `"RR"`（平台→终端）/ `"LR"` | 后端既有枚举 |
| `kind` | `"status"` / `"error"` | 缺失按 `"status"` 兜底 |
| `tone` | `"ok"` / `"off"` / `"warn"` | 缺失按 `"ok"` 兜底 |
| `result` | 中文结果词（沿用现有文案，不新增） | 缺失按 `"运行"` |
| `address` | `IP:端口` / `:端口` / `"—"` | 取不到→`"—"` |
| `connections` | 0 / 1 / 2 | 无采样→`0` 且 `has_connection_sample=false` |
| `chart_buckets` | 最近 30 个 1 秒桶 | 空/缺失→前端用 data_events 重放 |
| `version` | 整数 | 缺失→`1` |
| `instances` | map | 缺失/坏数据→`{}` |

#### 3.7 系统事件的后端派生规则（与前端 `useRelayEvents.ts` 同口径）

| 前端函数 | 后端 `record_status` / `record_error` 实现 |
|---|---|
| `label = message.trim() || state || "状态更新"` | 同款 |
| `toneFor(state,message)` | `ERROR`/含"异常|失败"→`warn`；含"断开|关闭|停止"或 `IDLE`→`off`；其余→`ok` |
| `resultFor(state,message)` | `ERROR`/含"异常|失败"→`异常`；含"断开"→`断开`；含"关闭|停止"→`关闭`；含"监听"→`监听`；`IDLE`→`关闭`；`CONNECTED`/含"连接"→`连接`；其余→`运行` |
| `addressFor(tab,message)` | 由 `address_book` 派生：`/终端|本地|监听|端口/` 命中取 `terminal_addr`，否则取 `platform_addr`；空→`"—"` |
| status dedupe `state|message`（Infinity） | `seen_status_keys` 含该键则跳过（只更新灯/时钟，不追加系统事件）；否则插入键并追加 |
| error dedupe `message`（1s） | `last_error_dedupe` 同文案且 `now - last_ms < 1000` 则跳过 |

地址簿构建（`update_address_book` 由 `RelayManager::new` 与 `save_config` 调用）：
- TCP：`platform_addr = platform_ip ? "${platform_ip}:${platform_port||'—'}" : "—"`；`terminal_addr = local_listen_port ? ":${local_listen_port}" : "—"`。
- UDP：`platform_addr` 同上；`terminal_addr = terminal_ip ? "${terminal_ip}:${terminal_port||'—'}" : "—"`。

#### 3.8 状态与运行时长迁移（`record_status`）

- 进入活跃态（CONNECTED/LISTENING/RUNNING）且 `started_at_ms == None` → `started_at_ms = now_ms`。
- 进入 `IDLE` 或 `ERROR` 且 `started_at_ms != None` → `accumulated_ms = max(0, now_ms - started_at_ms)`；`started_at_ms = None`。
- `last_status` 每次覆盖（即使被 dedupe 跳过也要覆盖，保证"最后状态"最新）。
- 关键状态立即刷：`state ∈ {IDLE, ERROR}` 或 `platform_connected`/`terminal_connected` 出现 `true→false` 或 error 事件 → `flush_now()`。

---

### 4. 程序调用流程

见 `docs/sequence-diagram.mermaid`，含三段：

1. **场景一**：数据事件记录 + 32ms 批量出口 + 1s 节流落盘。
2. **场景二**：关键状态（停止/断开/异常）立即刷 + 冷启动文件恢复。
3. **场景三**：前端刷新恢复顺序（`hydrate → createInstance settle → get_runtime_snapshot → applyRuntimeSnapshot → refreshActivePrototypeStatuses(true) → syncTask + renderAll`）。

类图见 `docs/class-diagram.mermaid`（含 recorder 状态、快照模型、EventSink、commands、appState、bridge 与关系标注）。

---

### 5. Anything UNCLEAR（含默认决策，不阻塞实施）

| 事项 | 默认决策 |
|---|---|
| 快照是读内存还是读文件 | 读**内存**（`recorder.snapshot()`）。`RuntimeRecorder::new` 启动时已把文件载入内存；坏数据→空。IPC 无需每次读盘。 |
| 关键状态判定范围 | `IDLE`/`ERROR` + 任一连接位 `true→false` + error 事件。`CONNECTING`/普通 `RUNNING` 不立即刷，交 1s 节流。 |
| 停止/断开后数据事件是否清空 | **不清**。环形缓冲按实例 id 保留，前端 `clearData` 是会话操作，不回写快照（PRD 未要求）。 |
| 发送历史 | 不进快照，继续只存 `PersistedConfig`（PRD P1 明确不持久化）。 |
| 快照与实时事件重叠 | 快照按"替换语义"写入 `dataByTab`；快照 IPC 之后到达的实时事件由既有监听追加，天然补齐。系统事件用去重键避免重复。 |
| 任务删除后残留快照 | 保留孤儿实例段（≤128MiB 上限兜底）；不做主动 GC，避免删除时影响其他实例。 |
| 32ms tick 内同步写盘过慢 | 1s 最多一次，典型 <100KB；若实测阻塞 >16ms，改为 `spawn_blocking` + 写盘在途 `AtomicBool`，不新增定时器。 |
| 非 wired 任务 / Vue 预览 | 真实桌面走 `index.html + prototypeBridge.ts`；`restoreWiredTaskIds` 的 `allSettled([])` 也会触发快照拉取（若 `hydrate` 已加载 tabs）。Vue 预览与 demo 模式一律不发 IPC。 |
| `get_runtime_snapshot` 失败 | 静默降级：`console.warn`，不 pushError、不改 appState，继续 `refreshActivePrototypeStatuses(true)`。 |
| hex 坏数据 | `hexToBytes` 容忍空格/小写/奇数长度（截尾），不抛错；后端永不产生非 hex 字符。 |
| 长文本是否改 `renderConsole` | 不改。仅 CSS 修复；`renderConsole` 不在原型白名单，改动会破坏逐字节同步检查。 |
| 128MiB 裁剪是否影响内存态 | 不影响。`bounded_json` 只针对写盘序列化；IPC 返回完整内存态（受 10000/2000 上限自然约束）。 |

---

## Part B：任务分解

### 6. Required Packages

**预计无需新增任何依赖，不改 `pnpm-lock.yaml` / `Cargo.toml` / `package.json`。**

| 依赖 | 现有版本 | 用途 | 是否新增 |
|---|---|---|---|
| `serde` / `serde_json` | `1` | 快照 struct 派生 + JSON 序列化 | ❌ 已存在 |
| `chrono` | `0.4` | `Utc::now().timestamp_millis()` | ❌ 已存在 |
| `tokio`（full） | `1` | 复用既有 32ms `interval` | ❌ 已存在 |
| `tauri` | `2` | `AppHandle` / `Emitter` / `app.manage` | ❌ 已存在 |
| `@tauri-apps/api` | `^2.9.0` | 新增 1 个 invoke 命令，无新 API | ❌ 已存在 |
| `vitest` | `5.1.1` | 新增 3 个 spec | ❌ 已存在 |

> 若编译期发现需要额外的 `std::collections::VecDeque`（标准库）无需依赖；`hex` 自行用 `format!("{:02X}")` 实现，不引入 crate。

---

### 7. 有序任务列表（≤6，按依赖排序）

#### T01 — 项目基础设施：模块骨架 + IPC 入口 + 类型声明 + hex 工具
- **优先级**：P0
- **依赖**：无
- **文件范围**（6 个）：
  - `src-tauri/src/relay/recorder.rs`（**新建**：常量、`RuntimeSnapshot` 系列 struct、`RuntimeRecorder` / `RuntimeSnapshotStore` 骨架、`disabled()`、单测桩）
  - `src-tauri/src/relay/mod.rs`（`pub mod recorder;`；`EventSink` 加 `recorder` 字段与 `new()/null()` 接线；新增 `tick_recorder_flush()` / `update_address_book()` 空实现桩）
  - `src-tauri/src/commands.rs`（新增 `get_runtime_snapshot` 命令，先返回空快照）
  - `src-tauri/src/lib.rs`（`invoke_handler` 增一行注册；**仅加行，不覆盖未提交改动**）
  - `src/types/runtime.ts`（**新建**：全部 TS payload 类型）
  - `src/utils/format.ts`（新增 `hexToBytes()`）
- **验收点**：
  1. `cargo check` 与 `pnpm check` 通过（命令已注册、类型可解析）。
  2. `git diff src-tauri/src/lib.rs` 仅新增模块/命令注册行，既有未提交改动完好。
  3. `hexToBytes("5f 8d 52 B6")` → `[95,141,82,182]`；奇数长度不抛错。

#### T02 — 后端 recorder 核心：环形缓冲 + 系统事件派生 + 地址簿
- **优先级**：P0
- **依赖**：T01
- **文件范围**（4 个）：
  - `src-tauri/src/relay/recorder.rs`（补全 `new/load_snapshot/record_data/record_status/record_error/update_address_book/snapshot`，环形淘汰 10000/2000、dedupe、30 桶聚合、状态时长迁移）
  - `src-tauri/src/relay/manager.rs`（`new()`/`save_config()` 调 `sink.update_address_book(&cfg)`）
  - `src-tauri/src/relay/mod.rs`（`emit_*` 内加记录调用；`update_address_book` 转发）
  - `src-tauri/tests/runtime_snapshot_integration.rs`（**新建**：文件往返、坏数据回退、字段值域）
- **验收点**：
  1. `cargo test` 全绿；新增单测覆盖：10000/2000 环形淘汰、dedupe、hex 往返、地址派生、tone/result 值域、30 桶聚合。
  2. 坏 JSON / 缺字段 / 非法 version → `RuntimeSnapshot::default()`（instances 为空），不 panic。
  3. `cargo check` 通过；既有转发/导出用例不回归。

#### T03 — 后端落盘：1s 节流 + 关键状态立即刷 + IPC 接线
- **优先级**：P0
- **依赖**：T02
- **文件范围**（4 个）：
  - `src-tauri/src/relay/recorder.rs`（`dirty`/`last_flush_ms`、`tick_flush()`、`flush_now()`、`bounded_json()` 128MiB 裁剪、失败保留 dirty）
  - `src-tauri/src/relay/mod.rs`（32ms flusher 内调 `tick_recorder_flush()`；`EventSink::new` 注入 `RuntimeRecorder::new(base_dir.join("usopp-runtime.txt"))`）
  - `src-tauri/src/lib.rs`（setup 中构造 recorder 并 `app.manage`；base_dir 复用既有变量）
  - `src-tauri/src/commands.rs`（命令改为 `ApiResponse::success(recorder.snapshot())`）
- **验收点**：
  1. `cargo test` 全绿；新增单测覆盖：1s 节流（1000ms 内多次 record 只写 1 次）、无脏零写、关键状态立即写、坏数据重试、128MiB 裁剪后 `content.len() <= 128MiB`。
  2. 手动：运行实例产生数据 → 1s 内 `usopp-runtime.txt` mtime 变化 ≤ 1 次/秒；点停止后文件立即更新。
  3. 无新增 `tokio::time::interval`；`EventSink::null()` 下无文件创建。

#### T04 — 前端恢复：appState action + bridge 恢复顺序 + 测试
- **优先级**：P0
- **依赖**：T01（可与 T02/T03 并行，命令桩已存在）
- **文件范围**（4 个）：
  - `src/stores/appState.ts`（新增 `applyRuntimeSnapshot`，并入导出；替换语义 + 去重 + 桶缺失重放 + 运行起点恢复；demo 守卫）
  - `src/prototypeBridge.ts`（新增 `restoreRuntimeSnapshot()`；插入 `Promise.allSettled(pendingRestores).then()` 内、在 `refreshActivePrototypeStatuses(true)` **之前**；失败静默）
  - `src/__tests__/runtimeSnapshot.spec.ts`（**新建**）
  - `src/__tests__/bridgeRestoreSnapshot.spec.ts`（**新建**）
- **验收点**：
  1. `pnpm test` 新增用例全绿：替换语义、去重键 `(instanceId,kind,timestamp_ms,label)`、空桶走 data_events 重放、startedAt/frozenUptime 恢复、demo/非 Tauri 不请求、失败静默。
  2. 顺序断言：快照 IPC 在 `create_instance` settle 之后、`list_instances` 之前；`renderAll` 在最后一次性触发。
  3. 刷新后概览四卡 / 30 桶活动图 / 连接详情 / 实时数据列表（10000+2000 合并）全部复现。

#### T05 — 长文本不破版：两份 HTML 同步 CSS 修复 + 静态守卫
- **优先级**：P0
- **依赖**：无（可与 T02~T04 并行）
- **文件范围**（3 个）：
  - `index.html`（约 283-297 行：`.dir.sys` / `.payload` / `.sys-addr` / `.sys-act` 四条规则）
  - `docs/prototype/usopp-layout-prototype.html`（同位置逐字节相同修改）
  - `src/__tests__/consoleLayout.spec.ts`（**新建**：两份 CSS 块一致性 + 关键规则存在性 + `renderConsole` 未改动）
- **验收点**：
  1. `pnpm check:prototype` PASS（严格模式，非 `--allow-wired`）。
  2. 静态断言：`>=1000` 字符系统事件行，`.sys-act` 为 `white-space:nowrap`、`flex:0 0 auto`；`.sys-addr` 同上；`.dir.sys` 含 `min-width:0`。
  3. 手工：800px / 1280px 下注入 ≥1000 字符系统消息，"异常"单行、地址不拆断、数据行复制按钮可点；两份 HTML 表现一致；无新增文案。

#### T06 — 集成回归与交付检查
- **优先级**：P0
- **依赖**：T03、T04、T05
- **文件范围**：全仓复核（重点 `lib.rs` / `recorder.rs` / `appState.ts` / `prototypeBridge.ts` / 两份 HTML / `src/__tests__/`）
- **验收点**：
  1. `pnpm test`（146+ 用例）、`pnpm check`、`pnpm check:prototype`、`cargo test`、`cargo check` 全部通过。
  2. `git status` 与开工前对比：所有既有未提交文件均未被回退；两份 HTML 除 CSS 段外无新增 diff；`pnpm-lock.yaml`/`Cargo.toml`/`package.json` 零改动。
  3. 手工全链路：启动转发 → 产生数据/系统事件 → 刷新页面 → 四卡/图表/连接/数据列表复现 → 应用完全退出后重启 → 再次刷新仍复现（跨重启恢复）。
  4. 输出简短实现报告给 team-lead。

### 7.1 任务依赖图

```mermaid
graph LR
    T01[T01 基础设施/骨架/类型] --> T02[T02 recorder 核心与环形缓冲]
    T01 --> T04[T04 前端恢复 action + bridge]
    T02 --> T03[T03 落盘节流 + IPC 接线]
    T01 -.命令桩.-> T04
    T05[T05 长文本 CSS 双文件同步] --> T06[T06 集成回归与交付]
    T03 --> T06
    T04 --> T06
```

---

### 8. Shared Knowledge / 跨文件约定

| 主题 | 约定 |
|---|---|
| 快照文件 | `{app_config_dir}/usopp-runtime.txt`，内容是 JSON（单文件、全实例）；只由 Rust `RuntimeSnapshotStore` 写；与 `usopp-config.txt` 互不解析。 |
| 上限 | 数据 10000/实例、系统事件 2000/实例、桶 30/实例、文件 128MiB、裁剪阶梯 data 5000→2500→1000→500→0 / system 1000→500→250→0。 |
| 单位 | 所有 `*ms` 字段为 Unix 毫秒（JS `number` / Rust `i64`）；`accumulated_ms` 为非负毫秒。 |
| 编码 | `payload_hex` 大写两位无分隔；TS `hexToBytes` 容忍空格/小写/奇数长度，坏数据截尾不抛错；`text_preview` 不进快照。 |
| 去重键 | `${instanceId}|${kind}|${timestampMs}|${label}`（前后端统一，快照内部也去重）。 |
| 事件 dedupe | status：`state|message` 持续抑制；error：`message` 1s 窗口；被抑制时仍更新 `last_status`，但不追加系统事件。 |
| 系统事件文案 | 全部复用现有 `label/result/tone` 口径，**不新增任何 UI 文案**；地址取不到为 `"—"`。 |
| 替换语义 | 快照写入 `dataByTab`/`systemEventsByTab`/`chartSeriesByTab`/`startedAtByTab`/`instances` 时以快照为基准；系统事件保留"快照中没有的"现有事件（按去重键）。 |
| 桶缺失兜底 | `chart_buckets` 为空/缺字段 → 用 `data_events` 经 `upsertBucket` 重放；`memorySamples` 恒为 `null`（真实模式无数据源）。 |
| 恢复顺序（强约束） | `hydrate → createInstance settle → get_runtime_snapshot → applyRuntimeSnapshot → refreshActivePrototypeStatuses(true) → syncTask + renderAll`。`applyStatusForMetrics` 不得重置已恢复的 `startedAtByTab`。 |
| 定时器 | 前端唯一 1s 时钟在 `useRelayEvents.ts`；后端复用 32ms flusher 做 1s 落盘节流；**禁止新增任何 `setInterval` / `tokio::time::interval`**。 |
| 错误与降级 | 快照读/解析/命令失败一律静默（`console.warn` / `eprintln!`），不 pushError、不弹窗；坏数据回退空快照；demo / 非 Tauri 不发 IPC。 |
| 原子写 | 复用 `store::atomic_write_text`（tmp → Win 先 remove → rename，失败清理 tmp）；不复制实现。 |
| 响应格式 | 所有命令仍返回 `{code,data,message}`；`get_runtime_snapshot` 成功 `code=0`，空数据也是 `code=0`。 |
| 测试约定 | Rust 单测内联 `#[cfg(test)]`，集成测试放 `src-tauri/tests/`；前端 vitest `environment:node`，静态守卫用 `node:fs` 读源码，不依赖 jsdom。 |
| 原型同步 | CSS 改动必须在 `index.html` 与 `docs/prototype/usopp-layout-prototype.html` 同位置逐字节一致；`renderConsole` 不在 WIRED 白名单，**不得改动**。 |
| 变更保护 | 不回退任何既有未提交改动；不改 lockfile/依赖；`lib.rs`/`manager.rs`/`appState.ts`/`prototypeBridge.ts`/两份 HTML 只做增量编辑。 |

---

### 9. 交付物索引

- 本文档：`docs/system_design.md`
- 时序图：`docs/sequence-diagram.mermaid`（数据记录+落盘 / 关键状态立即刷 / 前端刷新恢复）
- 类图：`docs/class-diagram.mermaid`（快照模型 + recorder + EventSink + commands + 前端）
