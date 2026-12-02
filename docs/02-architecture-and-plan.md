# TCP/UDP 数据中转工具 系统设计与项目计划

| 项目 | 内容 |
| --- | --- |
| 文档名称 | 系统设计与项目计划（Architecture & Plan） |
| 版本 | v2.0（用户确认九项问题后修订） |
| 状态 | 用户已确认，可进入开发阶段 |
| 作者 | 架构师 高见远（Gao / Bob） |
| 上游输入 | 产品经理许清楚《TCP/UDP 数据中转工具 PRD》v1.0（`docs/01-prd.md`） |
| 目标读者 | 用户、研发团队（工程师） |
| 代码仓库 | https://cnb.cool/jackytse/usopp （公开仓库，Owner=megadron，当前为空） |
| 编写日期 | 2026-12-01 |
| 配套图文件 | `docs/class-diagram.mermaid`、`docs/sequence-diagram.mermaid`、`docs/task-dependency.mermaid` |

> 本文档由架构师高见远输出；用户已确认全部九项决策，可进入开发阶段。

---

## Part A：系统设计

### 1. 实现方案

#### 1.1 核心难点分析

| 难点 | 说明 | 设计对策（概要） |
| --- | --- | --- |
| 双链路并发转发 | TCP 需「作为客户端连接平台」+「作为服务端监听本地端口等待终端」，并在两条链路间双向透传；转发开关须即时生效且不打断连接 | Rust 侧每实例一组 Tokio 任务：`connectPlatform` + `listenTerminal` 就绪后建立两个方向独立的读写循环；`Arc<AtomicBool>` 承载转发开关，收发循环每次转发前读取；关闭用 `AbortHandle` 统一取消 |
| 高频数据显示 | 逐字节事件会淹没 IPC 并卡死 UI | Rust 侧按时间窗（默认 32ms）批量打包事件、每批上限 200 条；前端 `requestAnimationFrame` 分帧追加 + 环形缓冲（默认上限 5000 条/标签）；十六进制/文本切换为纯前端格式化，不发 IPC |
| 单实例运行 | 同一机器只能运行一个应用实例，重复启动聚焦已有应用、不新开应用；单窗口；不限进程数（Tauri 默认多进程模型） | `tauri-plugin-single-instance`，在 `Builder::run()` 前注册；回调中对主窗口 `set_focus()` 并阻止第二个应用继续创建窗口 |
| 多标签资源隔离 | 每标签一个中转实例（TCP 或 UDP 二选一，1:1），配置/状态/数据互不串扰；关闭即释放端口 | `instanceId = tabId`（1:1），后端 `RelayManager` 用 `HashMap<String, RelayInstance>` 管理；所有事件 payload 携带 `instanceId`，前端按标签过滤；`disposeInstance` 统一 abort 任务并 drop socket |
| 跨平台网络权限 | Windows/macOS 防火墙、Tauri v2 ACL | 网络 socket 在 Rust 侧创建，不受 WebView ACL 限制；仅需为事件/文件系统插件配置 capabilities；首次监听端口由 OS 弹窗授权（文档提示用户放行） |
| 技术栈兼容性 | 已确定采用 Vite+（vp CLI）+ Nuxt UI v4 最新版非 Nuxt 模式 + Tauri v2；组合集成存在版本边界风险 | M0 保留**一次性兼容性验证作为风险检查**（非选型决策）：验证 `@nuxt/ui/vite` 在 Vite+ 内置 Vite 8 下正常注册、`vp dev/build` 驱动 Tauri；按官方文档处理 `vite` 别名 overrides 与 `vitest` pin |

#### 1.2 技术栈核实与确定选型（截至 2026-12-01，已用 WebSearch 核实，用户已确认）

**A. vite-plus / Vite+（确定采用）**

- `vite-plus` 是 **VoidZero（Vite/Vue 创始人 Evan You 创立）推出的统一 Web 开发工具链**，并非某个 Vite 插件或"增强配置"。它把 **Vite（内置 Vite 8）、Vitest、Oxlint、Oxfmt、Rolldown、tsdown、Vite Task** 统一到一个 `vp` CLI 之后；本地安装形态是 npm 开发依赖 `vite-plus`，全局 CLI 为 `vp`（`vp create/dev/check/test/build/run/pack`）。
- 发布时间线：2026-03-13 alpha → 2026-05-13 v0.1.21 移除 alpha → 最新 v0.1.23。仍处 1.0 之前阶段，核心流程已稳定；用户已明确采用，故作为确定选型。
- 兼容 Vue 3 / React / Svelte 等 Vite 生态；包管理器 pnpm/npm/yarn/bun 均可，Node.js 由它托管（Vite 8 需 Node ≥ 20.19 或 ≥ 22.12）。
- **集成要点（确定方案）**：全局安装 `vp` CLI（`curl -fsSL https://vite.plus | bash` / Windows `irm https://vite.plus/ps1 | iex`），项目内以 `vite-plus` 作为开发依赖；通过 overrides 将 `vite` 别名到 `@voidzero-dev/vite-plus-core` 并 pin `vitest` 版本，避免"两份 Vite 实例"导致 peer/运行时冲突；Tauri 的 `beforeDevCommand` / `beforeBuildCommand` 设为 `vp dev` / `vp build`。
- **用户确认结论**：工程化工具链唯一采用 Vite+（vp CLI），不设备选工具链。

**B. Nuxt UI（确定采用最新版，非 Nuxt 模式）**

- 官方明确支持：**Nuxt UI 附带 Vite 插件，可在任意 Vue 3 项目中使用**，组件/composable 自动导入方式与 Nuxt 一致。当前 v4（MIT，125+ 组件；Nuxt UI Pro 自 v4 起并入开源库），基于 **Reka UI + Tailwind CSS + Tailwind Variants**。用户确认"使用最新版即可，用于 Tauri 中页面编写，不用 Nuxt"。
- **确定接入方式**（官方文档 `ui.nuxt.com/getting-started/installation/vue`）：
  - `pnpm add @nuxt/ui tailwindcss`
  - `vite.config.ts`：`plugins: [vue(), ui()]`（`import ui from '@nuxt/ui/vite'`）
  - `src/main.ts`：`import ui from '@nuxt/ui/vue-plugin'; app.use(ui)`（**需要 vue-router**，采用 `createWebHashHistory`）
  - CSS：`@import "tailwindcss"; @import "@nuxt/ui";`
  - 根元素加 `class="isolate"`；用 `<UApp>` 包裹应用（toast/tooltip/浮层所需）
  - `tsconfig` 加入自动生成的 `auto-imports.d.ts` / `components.d.ts`，以及 `#build/ui` 路径别名
  - 图标走 Iconify，Vue 下由 Vite 插件开箱即用，安装 `@iconify-json/lucide`
- **限制**：Nuxt UI **仅支持 Tailwind CSS，不支持 UnoCSS**（class 命名约定不同）。

**C. 后端（Tauri v2，确定）**

- Tauri 2.x（Rust 侧 `tauri = "2"`），异步运行时 **Tokio 1.x**（`features = ["full"]`）。
- 单实例：`tauri-plugin-single-instance`（v2）；日志导出文件写：`tauri-plugin-fs`（v2）。
- 序列化：`serde` + `serde_json`（JSON 内容写入 `.txt`）；错误：`thiserror`；唯一 ID：`uuid`（v4）；时间：`chrono`（毫秒时间戳）。
- 数据面用 **Tauri Event 推送**（`app.emit` → 前端 `listen`），控制面用 **Tauri Command**（`invoke` → `#[tauri::command]`）。

#### 1.3 架构模式

```
┌──────────────────────────────────────────────────────────────────────┐
│ 前端 (WebView)  MVVM   [Vite+ / vp CLI 构建, Nuxt UI v4 + Tailwind]    │
│   View:  *.vue 组件 (TabBar / RelayPanel / DataViewer ...)             │
│   ViewModel: Pinia Stores (AppState / settings，含发送历史)             │
│   Model: types + utils (格式化 / ID / 节流)                             │
│   ↔ @tauri-apps/api: invoke(控制) / listen(数据)                        │
├──────────────────────────── ━ IPC 边界 ━ ──────────────────────────────┤
│ 后端 (Rust / Tauri Commands)                                           │
│   Commands: 控制面 (create/connect/listen/start/send/save ...)          │
│   RelayManager: 实例注册表 + 配置 + 生命周期                            │
│   RelayInstance: TcpRelay | UdpRelay + ForwardTask + 转发开关            │
│                  + evaluateConnectionState(连接态超时判定)               │
│   EventSink: relay://data | status | error | timeout                   │
│   ConfigStore: usopp-config.txt (JSON 内容, serde, 原子写入)             │
│   single-instance 插件: 单应用实例 + 单窗口                             │
└──────────────────────────────────────────────────────────────────────┘
```

- **请求-响应（控制面）**：前端 `invoke()` → Rust `#[tauri::command]` → `RelayManager` → 统一返回 `{code, data, message}`。
- **事件推送（数据面）**：Rust `app.emit()` → 前端 `listen()`；所有事件带 `instanceId`，前端按标签过滤。
- **任务模型**：每实例每条链路方向一个 Tokio 任务，统一受 `Arc<AtomicBool>`（转发开关）与 `AbortHandle`（生命周期）控制；超时判定不依赖转发任务计时，而由连接态驱动。

#### 1.4 RR / LR 定义（用户已确认）

| 标识 | 定义 | 说明 |
| --- | --- | --- |
| **RR** | 平台 → 终端 | 来自远端平台的数据/发往终端的数据；手动「发送至终端」也标记为 RR |
| **LR** | 终端 → 平台 | 来自本地终端的数据/发往平台的数据；手动「发送至平台」也标记为 LR |

> 该定义已由用户确认，与 PRD 截图方向标识语境一致；全项目按此映射实现，不再变更。

---

### 2. 文件清单

#### 2.1 前端（`src/`）

| 路径 | 职责 |
| --- | --- |
| `index.html` | HTML 入口，根元素加 `class="isolate"` |
| `package.json` | 依赖与脚本声明（`vp dev` / `vp build` / `vp test` / `vp check`） |
| `vite.config.ts` | Vite+ 插件配置：`@vitejs/plugin-vue` + `@nuxt/ui/vite` 注册 |
| `tsconfig.json` / `tsconfig.app.json` / `tsconfig.node.json` | TS 配置，含 `auto-imports.d.ts`、`components.d.ts`、`#build/ui` 别名 |
| `src/main.ts` | 应用入口：注册 Pinia、vue-router(hash)、`@nuxt/ui/vue-plugin`，挂载 `UApp` |
| `src/App.vue` | 根组件（`UApp` 包裹），布局装配 |
| `src/router/index.ts` | 单页路由（`createWebHashHistory`，占位路由） |
| `src/assets/main.css` | 全局样式：`@import "tailwindcss"; @import "@nuxt/ui";` + 数据区等自定义样式 |
| `src/types/relay.ts` | `TabMeta`/`TcpConfig`/`UdpConfig`/`RelayDataEvent`/`InstanceStatus`/`SendHistoryEntry` 等类型 |
| `src/types/events.ts` | 事件名常量与 payload 类型定义 |
| `src/utils/format.ts` | 十六进制/文本格式化、时间戳渲染、RR/LR 文案映射 |
| `src/utils/id.ts` | 基于 `crypto.randomUUID()` 的 tabId 生成 |
| `src/stores/appState.ts` | Pinia 主 store：标签、实例状态、数据缓冲、发送历史、动作 |
| `src/stores/settings.ts` | 全局设置（默认十六进制/转发/超时/自动滚动/发送区显隐） |
| `src/composables/useRelayEvents.ts` | Tauri `listen()` 注册与卸载，按 instanceId 分发 |
| `src/components/TabBar.vue` | 多标签栏：新建/重命名/切换/关闭 |
| `src/components/ToolBar.vue` | TCP/UDP 切换、发送区显隐、保存参数 |
| `src/components/RelayPanel.vue` | 当前标签的配置/数据/发送区装配容器 |
| `src/components/TcpConfig.vue` | 平台连接 + 终端监听配置、状态灯、连接/监听按钮 |
| `src/components/UdpConfig.vue` | UDP 平台/本地/终端配置（终端地址=转发目标）、接收字节上限、启停按钮 |
| `src/components/DataViewer.vue` | 数据展示区：十六进制/文本、时间戳、RR/LR、搜索、自动滚动、超限标记 |
| `src/components/SendPanel.vue` | 发送至平台/终端勾选框、输入框、发送按钮、折叠、发送历史 |
| `src/components/StatusBar.vue` | 状态灯 + 状态栏文字、连接态超时提示 |
| `src/components/ErrorToast.vue` | 统一错误提示（基于 `useToast()`，含 4007 超限提示） |
| `src/__tests__/format.spec.ts` | 格式化逻辑单测占位（Vitest） |
| `src/__tests__/appState.spec.ts` | Store 动作与发送历史上限单测占位（Vitest） |

#### 2.2 后端（`src-tauri/`）

| 路径 | 职责 |
| --- | --- |
| `src-tauri/Cargo.toml` | crate 依赖声明（tauri、tokio、serde、serde_json、uuid、chrono、thiserror、插件） |
| `src-tauri/build.rs` | Tauri 构建脚本 |
| `src-tauri/tauri.conf.json` | 应用标识、窗口、`beforeDevCommand=vp dev` / `beforeBuildCommand=vp build`、bundle 配置 |
| `src-tauri/capabilities/default.json` | ACL：`core:event`、`core:window`、`fs`、`single-instance` 权限 |
| `src-tauri/icons/` | 各平台图标资源 |
| `src-tauri/src/main.rs` | 程序入口：`tauri_app_lib::run()` |
| `src-tauri/src/lib.rs` | Tauri Builder：注册插件/manage 状态/commands，集成单实例（聚焦已有窗口） |
| `src-tauri/src/commands.rs` | 全部 `#[tauri::command]` 实现与统一返回包装 |
| `src-tauri/src/models/mod.rs` | 模型模块导出 |
| `src-tauri/src/models/config.rs` | `TcpConfig`/`UdpConfig`/`TabMeta`/`PersistedConfig`/`GlobalSettings`/`SendHistoryEntry` |
| `src-tauri/src/models/events.rs` | `RelayDataEvent`/`InstanceStatus`/`TimeoutEvent`/事件名常量 |
| `src-tauri/src/error.rs` | `RelayError`/`ErrorCode`（含 4007）+ `{code,data,message}` 响应包装 |
| `src-tauri/src/store.rs` | `ConfigStore`：`usopp-config.txt` 读写（JSON 内容、serde、原子写入，路径 `app_config_dir`） |
| `src-tauri/src/relay/mod.rs` | 转发模块导出 |
| `src-tauri/src/relay/manager.rs` | `RelayManager`：实例注册表、生命周期、配置存取 |
| `src-tauri/src/relay/instance.rs` | `RelayInstance`：持有 TCP/UDP 实现与转发开关、状态、连接态超时判定 |
| `src-tauri/src/relay/tcp.rs` | `TcpRelay`：连接平台、监听终端、读写半流管理 |
| `src-tauri/src/relay/udp.rs` | `UdpRelay`：UDP socket 绑定、收发、转发至终端地址、超限提示 |
| `src-tauri/src/relay/forward.rs` | `ForwardTask`：双向转发循环、开关判定、接收字节上限提示、事件批量推送 |
| `src-tauri/tests/relay_test.rs` | 转发逻辑集成测试占位（本地回环端口验证） |

#### 2.3 文档

`docs/01-prd.md`（上游）、`docs/02-architecture-and-plan.md`（本文）、`docs/class-diagram.mermaid`、`docs/sequence-diagram.mermaid`、`docs/task-dependency.mermaid`。

---

### 3. 数据结构与接口

#### 3.1 类图（完整版见 `docs/class-diagram.mermaid`，以下内容与该文件一致）

```mermaid
classDiagram
    direction LR

    %% ============ 枚举 ============
    class RelayMode {
        <<enumeration>>
        TCP
        UDP
    }

    class ConnState {
        <<enumeration>>
        IDLE
        CONNECTING
        CONNECTED
        LISTENING
        RUNNING
        ERROR
        TIMEOUT
    }

    class Direction {
        <<enumeration>>
        RR
        LR
    }

    class ErrorCode {
        <<enumeration>>
        PORT_IN_USE
        CONNECT_FAILED
        NOT_CONNECTED
        NO_TERMINAL
        INVALID_PARAM
        ALREADY_RUNNING
        RECV_LIMIT_EXCEEDED
        IO_ERROR
    }

    %% ============ 配置数据模型 ============
    class TcpConfig {
        +platformIp: String
        +platformUrl: String
        +platformPort: u16
        +localListenPort: u16
        +forwardEnabled: bool
        +hexDisplay: bool
        +timeoutSeconds: u32
    }

    class UdpConfig {
        +platformIp: String
        +platformUrl: String
        +platformPort: u16
        +localPort: u16
        +terminalIp: String
        +terminalPort: u16
        +recvCharLimit: u32
        +forwardEnabled: bool
        +hexDisplay: bool
        +timeoutSeconds: u32
    }

    class PersistedConfig {
        +version: u32
        +tabs: TabMeta[]
        +activeTabId: String
        +global: GlobalSettings
        +sendHistory: SendHistoryEntry[]
        +toJson() String
        +fromJson(json: String) PersistedConfig
    }

    class GlobalSettings {
        +hexDisplayDefault: bool
        +forwardDefault: bool
        +timeoutSeconds: u32
        +autoScroll: bool
        +sendAreaVisible: bool
    }

    class TabMeta {
        +tabId: String
        +title: String
        +mode: RelayMode
        +tcpConfig: TcpConfig
        +udpConfig: UdpConfig
        +createdAt: i64
    }

    class SendHistoryEntry {
        +instanceId: String
        +target: String
        +content: String
        +timestampMs: i64
    }

    %% ============ 事件与状态模型 ============
    class RelayDataEvent {
        +instanceId: String
        +direction: Direction
        +timestampMs: i64
        +payload: Vec~u8~
        +textPreview: String
    }

    class InstanceStatus {
        +instanceId: String
        +state: ConnState
        +platformConnected: bool
        +terminalConnected: bool
        +message: String
    }

    class TimeoutEvent {
        +instanceId: String
        +target: String
        +state: ConnState
        +message: String
    }

    class RelayError {
        +code: ErrorCode
        +message: String
        +instanceId: String
    }

    %% ============ 后端服务类 ============
    class ConfigStore {
        -path: PathBuf
        +configPath() PathBuf
        +load() Result~PersistedConfig~
        +save(cfg: PersistedConfig) Result~void~
    }

    class RelayManager {
        -instances: HashMap~String, RelayInstance~
        -config: PersistedConfig
        -eventSink: EventSink
        -store: ConfigStore
        +createInstance(tab: TabMeta) Result~String~
        +disposeInstance(instanceId: String) Result~void~
        +getInstance(instanceId: String) Option~RelayInstance~
        +startTcp(instanceId: String, cfg: TcpConfig) Result~void~
        +stopTcp(instanceId: String) Result~void~
        +startUdp(instanceId: String, cfg: UdpConfig) Result~void~
        +stopUdp(instanceId: String) Result~void~
        +sendToPlatform(instanceId: String, bytes: Vec~u8~) Result~void~
        +sendToTerminal(instanceId: String, bytes: Vec~u8~) Result~void~
        +setForward(instanceId: String, enabled: bool) Result~void~
        +shutdownAll() Result~void~
        +loadConfig() Result~PersistedConfig~
        +saveConfig(cfg: PersistedConfig) Result~void~
    }

    class RelayInstance {
        +instanceId: String
        +mode: RelayMode
        +status: InstanceStatus
        -tcpRelay: Option~TcpRelay~
        -udpRelay: Option~UdpRelay~
        -forwardTask: Option~ForwardTask~
        -forwardFlag: Arc~AtomicBool~
        +start(cfg) Result~void~
        +stop() Result~void~
        +status() InstanceStatus
        +evaluateConnectionState() void
        +sendToPlatform(bytes: Vec~u8~) Result~void~
        +sendToTerminal(bytes: Vec~u8~) Result~void~
    }

    class TcpRelay {
        -platformStream: Option~TcpStream~
        -listener: Option~TcpListener~
        -terminalStream: Option~TcpStream~
        -cfg: TcpConfig
        +connectPlatform(cfg: TcpConfig) Result~void~
        +listenTerminal(port: u16) Result~void~
        +disconnectPlatform() Result~void~
        +stopListen() Result~void~
        +isReady() bool
        +takeIoHandles() (ReadHalf, WriteHalf)
    }

    class UdpRelay {
        -platformSocket: Option~UdpSocket~
        -localSocket: Option~UdpSocket~
        -terminalAddr: SocketAddr
        -cfg: UdpConfig
        +start(cfg: UdpConfig) Result~void~
        +stop() Result~void~
        +sendToPlatform(bytes: Vec~u8~) Result~void~
        +sendToTerminal(bytes: Vec~u8~, peer: SocketAddr) Result~void~
    }

    class ForwardTask {
        -forwardFlag: Arc~AtomicBool~
        -recvLimit: u32
        -abortHandle: JoinHandle
        +spawnBidirectional(a, b) ForwardTask
        +applyForwardFlag(enabled: bool) void
        +checkRecvLimit(len: u32) void
        +abort() void
    }

    class EventSink {
        <<interface>>
        +emitData(evt: RelayDataEvent) void
        +emitStatus(st: InstanceStatus) void
        +emitError(err: RelayError) void
        +emitTimeout(evt: TimeoutEvent) void
    }

    class TauriEventSink {
        -appHandle: AppHandle
        +emitData(evt: RelayDataEvent) void
        +emitStatus(st: InstanceStatus) void
        +emitError(err: RelayError) void
        +emitTimeout(evt: TimeoutEvent) void
    }

    %% ============ 前端状态类（Pinia） ============
    class AppState {
        +tabs: TabMeta[]
        +activeTabId: String
        +instances: Record~String, InstanceStatus~
        +dataByTab: Map~String, RelayDataEvent[]~
        +sendHistoryByTab: Map~String, SendHistoryEntry[]~
        +sendAreaVisible: boolean
        +activeInstanceId() String
        +addTab(mode: RelayMode) String
        +removeTab(tabId: String) void
        +switchTab(tabId: String) void
        +appendData(evt: RelayDataEvent) void
        +appendSendHistory(entry: SendHistoryEntry) void
        +clearData(tabId: String) void
        +updateStatus(st: InstanceStatus) void
    }

    %% ============ 关系 ============
    RelayManager "1" *-- "0..*" RelayInstance : 管理
    RelayManager "1" *-- "1" PersistedConfig : 持有配置
    RelayManager "1" o-- "1" ConfigStore : 使用(本机 txt)
    RelayManager ..> EventSink : 依赖(推送)
    RelayManager ..> TabMeta : 使用
    TauriEventSink ..|> EventSink : 实现

    RelayInstance "1" *-- "0..1" TcpRelay : TCP 模式
    RelayInstance "1" *-- "0..1" UdpRelay : UDP 模式
    RelayInstance "1" *-- "0..*" ForwardTask : 转发任务
    RelayInstance "1" *-- "1" InstanceStatus : 状态
    RelayInstance "1" o-- "1" Arc~AtomicBool~ : 转发开关

    TcpRelay ..> TcpConfig : 配置
    UdpRelay ..> UdpConfig : 配置
    ForwardTask ..> EventSink : 推送数据

    ConfigStore "1" *-- "1" PersistedConfig : 读写 usopp-config.txt
    PersistedConfig "1" *-- "0..*" TabMeta : 包含
    PersistedConfig "1" *-- "1" GlobalSettings : 包含
    PersistedConfig "1" *-- "0..*" SendHistoryEntry : 包含(上限 200)
    TabMeta "1" *-- "1" TcpConfig : 持有
    TabMeta "1" *-- "1" UdpConfig : 持有

    RelayDataEvent ..> Direction : 方向
    InstanceStatus ..> ConnState : 状态
    TimeoutEvent ..> ConnState : 连接态
    RelayError ..> ErrorCode : 错误码
    AppState "1" o-- "0..*" TabMeta : 前端镜像
    AppState "1" o-- "0..*" RelayDataEvent : 前端缓存
    AppState "1" o-- "0..*" SendHistoryEntry : 发送历史
```

**关键字段语义（用户确认结论的落地）**

| 字段 | 确定语义 |
| --- | --- |
| `UdpConfig.terminalIp / terminalPort` | UDP 转发的**目标地址**：本地端口收到的报文转发到此地址；「发送至终端」也发往此地址 |
| `UdpConfig.recvCharLimit` | 单位**字节**，默认 0=不限制；超限仅给出明确提示（toast + 状态栏 + 数据区标记），**不截断、不丢弃** |
| `TcpConfig.timeoutSeconds` / `GlobalSettings.timeoutSeconds` | 连接态异常持续阈值（秒）：连接失败/断开/未连接持续超过 N 秒后提示，0=立即提示，默认 3 |
| `SendHistoryEntry` | 每次手动发送（平台/终端）记录一条：`target` 取 `platform`/`terminal`，保存用户填写的报文内容；全局上限 200 条，FIFO 丢弃最旧，避免 txt 无限增长 |
| `PersistedConfig` | 保存范围 = 标签结构 + 复选框状态 + 全局设置 + 发送历史；**不保存**数据区日志内容 |

#### 3.2 Tauri Command 接口表（控制面，`invoke`）

> 所有命令统一返回 `{code: number, data: T | null, message: string}`；`code=0` 为成功。参数命名采用 `snake_case`（serde 默认）。

| 命令名 | 入参 | 返回 data | 主要错误码 | 对应需求 |
| --- | --- | --- | --- | --- |
| `load_config` | — | `PersistedConfig`（含 `send_history`） | 5001 | R-11 |
| `save_config` | `cfg: PersistedConfig` | `null` | 4005 / 5001 | R-11（写 `usopp-config.txt`） |
| `create_instance` | `tab_id: String, mode: RelayMode` | `instance_id: String` | 4006 / 5001 | R-13 |
| `dispose_instance` | `instance_id: String` | `null` | 4005 | R-13 |
| `list_instances` | — | `InstanceStatus[]` | — | R-09 |
| `tcp_connect` | `instance_id: String, cfg: TcpConfig` | `null` | 4002 / 4005 / 5001 | R-01 |
| `tcp_disconnect` | `instance_id: String` | `null` | 4005 | R-01 |
| `tcp_listen` | `instance_id: String, port: u16` | `null` | 4001 / 4005 | R-02 |
| `tcp_stop_listen` | `instance_id: String` | `null` | 4005 | R-02 |
| `udp_start` | `instance_id: String, cfg: UdpConfig` | `null` | 4001 / 4005 / 5001 | R-03（转发目标 = 终端地址） |
| `udp_stop` | `instance_id: String` | `null` | 4005 | R-03 |
| `set_forward` | `instance_id: String, enabled: bool` | `null` | 4005 | R-04 |
| `set_timeout` | `instance_id: String, seconds: u32` | `null` | 4005 | R-14（连接态异常持续 N 秒后提示，0=立即） |
| `send_to_platform` | `instance_id: String, bytes: Vec<u8>` | `null` | 4003 / 4005 | R-07（方向 LR） |
| `send_to_terminal` | `instance_id: String, bytes: Vec<u8>` | `null` | 4004 / 4005 | R-08（发往 `terminalIp:terminalPort` 的用户报文，方向 RR） |
| `shutdown_all` | — | `null` | — | 退出释放 |

#### 3.3 Tauri Event 表（数据面，`listen`）

| 事件名 | payload | 触发时机 | 前端处理 |
| --- | --- | --- | --- |
| `relay://data` | `RelayDataEvent {instance_id, direction, timestamp_ms, payload}` | 任一链路收到字节（按 32ms 批量打包） | `appState.appendData`，按标签过滤、节流渲染 |
| `relay://status` | `InstanceStatus {instance_id, state, platform_connected, terminal_connected, message}` | 连接/断开/监听/启停状态变化 | 更新状态灯与状态栏；连接恢复时清除黄色超时提示（R-09/R-14） |
| `relay://error` | `RelayError {instance_id, code, message}` | 端口占用/连接失败/IO 错误；UDP 报文超过 `recvCharLimit`（code=4007） | `useToast()` 统一错误提示；4007 同时在状态栏/数据区标记，报文完整保留 |
| `relay://timeout` | `TimeoutEvent {instance_id, target, state, message}`（无 `direction`，基于连接态） | 平台/终端连接态异常（连接失败、断开、未连接）持续超过 `set_timeout` 阈值 | 状态灯黄 + 状态栏提示；连接恢复（新 status）后清除（R-14） |

---

### 4. 程序调用流程

完整时序图见 `docs/sequence-diagram.mermaid`，覆盖六大场景：①启动→单实例→恢复配置→创建标签；②TCP 连接+监听+双向转发+数据推送+渲染；③手动发送；④UDP 启停与转发（终端地址=转发目标）；⑤关闭标签/退出释放资源；⑥保存参数/导出日志。主文档内联如下（与独立文件一致）：

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant UI as 前端界面(App/TabBar/DataViewer)
    participant PS as Pinia Store(AppState)
    participant API as Tauri API(invoke/listen)
    participant CMD as Tauri Commands(Rust)
    participant SI as single-instance 插件
    participant MGR as RelayManager
    participant ST as Store(usopp-config.txt)
    participant TR as TcpRelay / ForwardTask
    participant UR as UdpRelay

    Note over U,UR: ===== 场景一：应用启动 → 单实例校验(单窗口/不限进程) → 恢复配置 → 创建标签 =====
    U->>UI: 双击启动应用（第二个应用实例）
    UI->>API: 启动 Tauri App
    API->>SI: single_instance::init 注册
    SI-->>API: 检测到已有应用 → 聚焦已有窗口，不新开应用(单窗口)
    Note right of SI: 首个应用继续(Tauri 默认多进程模型不限进程数)
    API->>CMD: load_config()
    CMD->>MGR: loadConfig()
    MGR->>ST: 读取 usopp-config.txt(JSON 内容)
    ST-->>MGR: PersistedConfig(tabs, activeTabId, global, sendHistory)
    MGR-->>CMD: PersistedConfig
    CMD-->>API: {code:0, data:config}
    API-->>PS: hydrate(tabs, activeTabId, global, sendHistory)
    PS->>UI: 渲染标签栏与配置区
    alt 无历史配置
        U->>UI: 点击「新建标签」
        UI->>PS: addTab(TCP)
        PS->>API: invoke create_instance(tabId, mode)
        API->>CMD: create_instance
        CMD->>MGR: createInstance(tabMeta)
        MGR-->>CMD: instanceId
        CMD-->>PS: {code:0, data:instanceId}
    end

    Note over U,UR: ===== 场景二：启动 TCP 转发 → 连接平台 + 监听终端 → 双向转发 → 推送数据 =====
    U->>UI: 填写平台 IP/端口、本地监听端口
    U->>UI: 点击「启动实例」(或连接服务器 + 开始监听)
    UI->>PS: startTcp(tabId, cfg)
    PS->>API: invoke tcp_connect + tcp_listen
    API->>CMD: tcp_connect / tcp_listen
    CMD->>MGR: startTcp(instanceId, cfg)
    par 连接平台
        MGR->>TR: connectPlatform(cfg.platformIp, port)
        TR-->>MGR: 平台连接成功
    and 监听终端
        MGR->>TR: listenTerminal(cfg.localListenPort)
        TR-->>MGR: 监听已建立(端口占用则回 PORT_IN_USE)
    end
    MGR->>TR: spawnBidirectional(平台流 ↔ 终端流)
    MGR->>API: emit relay://status {instanceId, CONNECTED/LISTENING}
    API-->>PS: listen relay://status → updateStatus
    PS->>UI: 状态灯变绿 + 状态栏文字同步

    loop 双向透传（收到任一链路数据）
        TR->>TR: recv(平台/终端) → bytes
        TR->>API: emit relay://data {instanceId, direction, ts, bytes}
        API-->>PS: listen relay://data → appendData(按 instanceId 过滤)
        PS->>UI: 追加渲染(节流/环形缓冲)
        alt forwardFlag = true
            TR->>TR: send(对端链路) 透传
        else forwardFlag = false
            Note right of TR: 仅本地显示，不转发（R-04 即时生效）
        end
    end
    opt 连接态异常（平台/终端连接失败、断开、未连接，持续超过 set_timeout 阈值）
        MGR->>TR: RelayInstance.evaluateConnectionState()
        TR->>API: emit relay://timeout {instanceId, target, state, message}
        API-->>PS: listen → 状态灯黄 + 状态栏提示(R-14)
        Note right of PS: 不按收包间隔计时；连接恢复后由新 status 清除黄灯
    end

    Note over U,UR: ===== 场景三：手动发送（平台 / 终端）=====
    U->>UI: 勾选「发送至平台」填写内容点击「发送1」
    UI->>PS: sendToPlatform(tabId, text) → 记入 sendHistory(target=platform)
    PS->>API: invoke send_to_platform(instanceId, bytes)
    API->>CMD: send_to_platform
    CMD->>MGR: sendToPlatform(instanceId, bytes)
    alt 平台未连接或未勾选
        MGR-->>CMD: Err(NOT_CONNECTED)
        CMD-->>API: {code:4xxx, message:"平台未连接"}
        API-->>PS: toast 提示，不发送
    else 已连接
        MGR->>TR: send(平台流, bytes)
        TR-->>MGR: 写入完成(方向 LR)
        MGR->>API: emit relay://data {direction: LR, ...}
        MGR-->>CMD: Ok
        CMD-->>API: {code:0, data:null}
    end
    Note right of UI: 「发送至终端」(发送2)= 用户填写的具体报文内容，发往 terminalIp:terminalPort；无终端回 NO_TERMINAL；方向 RR

    Note over U,UR: ===== 场景四：UDP 启停与转发（终端地址 = 转发目标）=====
    U->>UI: 切到 UDP 模式，填写平台/本地端口/终端地址，点击「开启UDP」
    UI->>PS: startUdp(tabId, cfg)
    PS->>API: invoke udp_start(instanceId, cfg)
    API->>CMD: udp_start
    CMD->>MGR: startUdp(instanceId, cfg)
    MGR->>UR: start(cfg) 绑定本地端口 + 解析 terminalIp:terminalPort 为转发目标
    UR-->>MGR: UDP socket ready
    MGR->>UR: spawnBidirectional(本地 socket ↔ 终端地址 terminalIp:terminalPort)
    MGR->>API: emit relay://status {instanceId, RUNNING}
    loop UDP 收发
        UR->>UR: recv_from(bytes, peer)
        UR->>API: emit relay://data {direction, ts, bytes}
        alt forwardFlag = true 且 len ≤ recvCharLimit
            UR->>UR: send_to(终端地址, bytes) 完整转发
        else len > recvCharLimit
            UR->>API: emit relay://error {code:4007, message:"报文 N 字节超过上限 M"}
            API-->>PS: toast + 状态栏/数据区标记（不截断、不丢弃）
        end
    end
    U->>UI: 点击「关闭UDP」
    UI->>PS: stopUdp(tabId)
    PS->>API: invoke udp_stop(instanceId)
    API->>CMD: udp_stop
    CMD->>MGR: stopUdp(instanceId)
    MGR->>UR: abort 任务 + 释放本地端口
    MGR->>API: emit relay://status {IDLE, "UDP关闭."}
    API-->>PS: updateStatus → 状态栏显示「UDP关闭.」

    Note over U,UR: ===== 场景五：关闭标签 / 退出 → 释放资源 =====
    U->>UI: 关闭某标签 / 退出应用
    UI->>PS: removeTab(tabId) / shutdown
    PS->>API: invoke dispose_instance(instanceId) / shutdown_all
    API->>CMD: dispose_instance / shutdown_all
    CMD->>MGR: disposeInstance / shutdownAll
    MGR->>TR: abort ForwardTask + 断开 socket
    MGR->>UR: abort + 释放端口
    MGR-->>CMD: Ok(资源已释放)
    CMD-->>API: {code:0, data:null}
    PS->>UI: 移除标签视图

    Note over U,UR: ===== 场景六：保存参数 / 导出日志 =====
    U->>UI: 点击「保存参数设置」
    UI->>PS: saveConfig()
    PS->>API: invoke save_config(PersistedConfig 快照: 标签结构+复选框状态+发送历史)
    API->>CMD: save_config
    CMD->>MGR: saveConfig(cfg)
    MGR->>ST: 写 usopp-config.txt.tmp → rename 原子替换(JSON 内容)
    ST-->>MGR: 写入成功
    MGR-->>CMD: Ok
    U->>UI: 点击「保存显示区」
    UI->>API: invoke plugin:fs writeTextFile(路径, 格式化日志)
    API-->>UI: 写入成功 toast
```

---

### 5. 已确认决策记录（对应原 PRD 九项问题）

> 用户已逐条确认，以下记录**用户决定**与**对设计的影响**，作为开发需求基线；不再有悬而未决事项。

**Q1. vite-plus 的具体含义与兼容性**
- 用户决定：vite-plus 即 https://viteplus.dev/ 的 Vite+（VoidZero 统一工具链，vp CLI，MIT，底层 Vite/Rolldown/Oxlint/Oxfmt/tsgo/Vitest/tsdown，支持 Vue3），明确采用。
- 对设计的影响：工程化工具链定为 Vite+（`vp dev/build/check/test`）；`tauri.conf.json` 的 dev/build 命令改为 vp；依赖清单新增 `vite-plus` 及 `vite` 别名 overrides、`vitest` pin；M0 保留一次性兼容性验证作为风险检查，工具链不再设备选方案。

**Q2. Nuxt UI 的使用方式**
- 用户决定：使用最新版 Nuxt UI，用于 Tauri 中页面编写，不使用 Nuxt。
- 对设计的影响：确定 Nuxt UI v4 非 Nuxt 模式（`@nuxt/ui/vite` 插件 + `@nuxt/ui/vue-plugin` + `UApp` + Tailwind v4 + vue-router hash + 自动导入声明 + `#build/ui` 别名）；组件库唯一采用 Nuxt UI v4。

**Q3. 单实例语义**
- 用户决定：限制单窗口，不限单进程，应用只能单实例运行，不能同时启动多个应用。
- 对设计的影响：`tauri-plugin-single-instance` 保证同一机器仅一个应用实例，重复启动聚焦已有应用、不新开应用；Tauri 默认多进程模型保持；不采用跨用户会话全局单例。

**Q4. 多标签实例模型**
- 用户决定：每个标签仅承载一个 TCP 或 UDP 中转实例。
- 对设计的影响：`instanceId = tabId`（1:1）锁定；`RelayInstance` 只持有 `TcpRelay` 或 `UdpRelay` 之一；删除"标签内双协议并行"的假设与改动范围描述。

**Q5. UDP「终端」IP/端口的用途**
- 用户决定：终端 IP/端口用于将报文转发到终端；「发送至终端」是用户填写的具体报文内容。
- 对设计的影响：`terminalIp:terminalPort` 为 UDP 转发目标地址；`send_to_terminal` 将用户输入报文发往该地址（方向 RR）；不设第二转发目标。

**Q6. RR/LR 方向标识含义**
- 用户决定：RR = 平台发到终端，LR = 终端发到平台。
- 对设计的影响：`Direction` 枚举与 `format.ts` 文案按此映射；手动发送至平台=LR、发送至终端=RR；不再作为开放问题。

**Q7. 超时提示的具体行为**
- 用户决定：超时判定基于连接态。
- 对设计的影响：由"收包间隔定时器 + 按方向触发"改为"连接态异常（连接失败/断开/未连接）持续超过阈值触发"；`TimeoutEvent` 去掉 `direction`，新增 `target`/`state`/`message`；转发任务不再承担超时计时职责，改由 `RelayInstance.evaluateConnectionState()` 基于连接态判定；黄色状态灯语义=连接态异常/超时，恢复连接后清除。

**Q8. 参数持久化范围**
- 用户决定：包含标签结构、复选框状态、发送内容历史；存储为本机 txt 文件。
- 对设计的影响：`ConfigStore` 写 `app_config_dir()/usopp-config.txt`，内容为格式化 JSON（便于人工查看/编辑且与 serde 零成本互操作），tmp + rename 原子写入；`PersistedConfig` 新增 `sendHistory: SendHistoryEntry[]`，全局上限 200 条 FIFO 防无限增长；不保存数据区日志内容。

**Q9. 接收字符单位与处理**
- 用户决定：UDP「接收字符」指字节数，超限数据给出提示（不截断、不丢弃）。
- 对设计的影响：`recvCharLimit` 单位字节、默认 0=不限制；新增错误码 `4007 RECV_LIMIT_EXCEEDED`；`ForwardTask.checkRecvLimit(len)` 触发 `relay://error`，toast + 状态栏 + 数据区标记，原报文完整保留并转发。

---

## Part B：任务分解

### 6. 依赖包

#### 前端 npm（版本为合理范围，锁定以 lockfile 为准）

| 包 | 版本建议 | 用途 |
| --- | --- | --- |
| `vue` | `^3.5.13` | 前端框架（Composition API + `<script setup>`） |
| `pinia` | `^2.3.0`（或 `^3.x`） | 状态管理（多标签/实例状态/发送历史） |
| `vue-router` | `^4.5.0` | Nuxt UI Vue 插件依赖；hash 模式 |
| `@nuxt/ui` | 最新版（`^4.x`） | UI 组件库（Reka UI + Tailwind） |
| `tailwindcss` | `^4.0.0` | 原子化样式（Nuxt UI 强依赖） |
| `@tauri-apps/api` | `^2.0.0` | `invoke` / `listen` / 窗口 API |
| `@tauri-apps/plugin-fs` | `^2.0.0` | 日志导出写文件 |
| `@iconify-json/lucide` | `^1.2.0` | 图标集 |
| `typescript` | `~5.7.0` | 类型检查 |
| `vite-plus` | `^0.1.23`（确定采用） | Vite+ 统一工具链（项目内 CLI）；配合全局 `vp` |
| `@voidzero-dev/vite-plus-core` | 由 `vp toolchain` 给出的版本 | overrides 中将 `vite` 别名到此包，保证单一 Vite 实例 |
| `vitest` | pin 为 `vp toolchain vitest` 给出的版本 | 单元测试，避免与 Vite+ 内置版本分裂 |
| `vue-tsc` | `^2.2.0` | Vue 类型检查 |

> 工程化命令统一用 `vp`：`vp dev` / `vp build` / `vp check` / `vp test`；不再使用标准 Vite 的 `npm run dev` 作为默认。全局安装 `vp` CLI 是开发启动前置条件之一。

#### Rust crates（`Cargo.toml`）

| crate | 版本建议 | 用途 |
| --- | --- | --- |
| `tauri` | `2` | 桌面应用框架（features 按需） |
| `tauri-plugin-single-instance` | `2` | 单实例（聚焦已有窗口） |
| `tauri-plugin-fs` | `2` | 日志文件写入 |
| `tokio` | `1`（`features = ["full"]`） | 异步运行时与网络 I/O |
| `serde` | `1`（`derive`） | 序列化 |
| `serde_json` | `1` | JSON 内容写入 `.txt` |
| `uuid` | `1`（`v4`） | 实例/标签 ID（前后端约定） |
| `chrono` | `0.4` | 毫秒时间戳/本地时间 |
| `thiserror` | `2`（或 `1`） | 错误类型 |
| `futures` | `0.3` | select / 并发工具 |

---

### 7. 任务列表（按依赖排序，共 5 个任务）

#### T01：项目基础设施 —— P0
- **依赖**：无
- **源文件**（≥3）：`package.json`、`vite.config.ts`、`tsconfig.json`/`tsconfig.app.json`/`tsconfig.node.json`、`index.html`、`src/main.ts`、`src/App.vue`、`src/assets/main.css`、`src/router/index.ts`、`src-tauri/Cargo.toml`、`src-tauri/build.rs`、`src-tauri/tauri.conf.json`、`src-tauri/capabilities/default.json`、`src-tauri/src/main.rs`、`src-tauri/src/lib.rs`
- **验收标准**：`vp dev` 可启动空白窗口；Vite+ 与 `@nuxt/ui/vite` 插件协同正常（`<UButton>` 可渲染）；单实例回调注册骨架就位；`tauri.conf.json` 的 dev/build 命令为 vp。

#### T02：后端模型/状态/事件/usopp-config.txt 存储/命令骨架 —— P0
- **依赖**：T01
- **源文件**（≥3）：`src-tauri/src/models/mod.rs`、`models/config.rs`（含 `SendHistoryEntry`）、`models/events.rs`、`src-tauri/src/error.rs`（含 4007）、`src-tauri/src/store.rs`（`ConfigStore`）、`src-tauri/src/commands.rs`、`src-tauri/src/relay/manager.rs`（骨架）
- **验收标准**：全量 `#[tauri::command]` 可被调用并返回统一 `{code,data,message}`；`usopp-config.txt` 可原子读写（含发送历史、上限 200）；事件可 emit；错误码覆盖端口占用/未连接/超限。

#### T03：TCP/UDP 转发引擎 —— P0
- **依赖**：T02
- **源文件**（≥3）：`src-tauri/src/relay/mod.rs`、`relay/instance.rs`、`relay/tcp.rs`、`relay/udp.rs`、`relay/forward.rs`、`src-tauri/tests/relay_test.rs`
- **验收标准**：回环端口下 TCP 双向透传、UDP 收发并转发至终端地址可用；转发开关即时生效；关闭实例后端口可立即复用；数据事件批量推送且带方向/时间戳；连接态异常触发 `relay://timeout`；UDP 超限时提示且不截断不丢弃。

#### T04：前端界面与多标签交互 —— P1
- **依赖**：T01（可与 T02/T03 并行，用 mock invoke）
- **源文件**（≥3）：`src/types/relay.ts`、`src/types/events.ts`、`src/utils/format.ts`、`src/utils/id.ts`、`src/stores/appState.ts`、`src/stores/settings.ts`、`src/composables/useRelayEvents.ts`、`src/components/TabBar.vue`、`ToolBar.vue`、`RelayPanel.vue`、`TcpConfig.vue`、`UdpConfig.vue`、`DataViewer.vue`、`SendPanel.vue`、`StatusBar.vue`、`ErrorToast.vue`、`src/__tests__/format.spec.ts`、`src/__tests__/appState.spec.ts`
- **验收标准**：标签增删改查与切换正常；TCP/UDP 配置表单、十六进制/文本切换、状态灯、发送区（含发送历史）、数据区渲染符合 PRD 布局；事件按标签隔离；高频数据不卡顿；RR/LR 文案与定义一致。

#### T05：单实例/持久化/日志导出/集成验收 —— P1
- **依赖**：T02、T03、T04
- **源文件**（≥3）：`src-tauri/src/lib.rs`（单实例与生命周期完善）、`src-tauri/src/store.rs`（txt 持久化完善）、`src-tauri/src/commands.rs`（导出日志命令）、`src-tauri/src/relay/manager.rs`（shutdownAll 完善）、`src-tauri/tests/relay_test.rs`（集成用例）、`src/__tests__/appState.spec.ts`（端到端联调用例）
- **验收标准**：重复启动不新开应用并聚焦已有窗口（单窗口）；重启恢复标签结构/复选框状态/发送历史；日志导出内容完整带时间戳；退出释放全部端口；P0/P1 验收清单通过。

> 任务划分原则：按"基础设施 → 后端骨架 → 转发核心 → 前端界面 → 集成验收"分层分组，避免单文件任务；T04 仅依赖 T01，可与 T02/T03 并行，缩短工期。

---

### 8. 共享知识（跨文件约定，工程师必读）

1. **API 响应格式**：所有 Tauri Command 返回 `{code: number, data: T|null, message: string}`；`code=0` 成功，`4xxx` 用户/参数错误，`5xxx` 系统错误。前端统一在 `invoke` 包装函数中解包，非 0 抛错并 `useToast()` 提示。
2. **错误码表**：`4001 PORT_IN_USE`、`4002 CONNECT_FAILED`、`4003 NOT_CONNECTED`、`4004 NO_TERMINAL`、`4005 INVALID_PARAM`、`4006 ALREADY_RUNNING`、`4007 RECV_LIMIT_EXCEEDED`、`5001 IO_ERROR`。错误文案中文、简洁、指明操作对象（如"平台未连接，无法发送"）。
3. **事件命名**：统一 `relay://<type>`（`data`/`status`/`error`/`timeout`）；所有 payload 字段用 `snake_case`；前端在 `useRelayEvents` 中集中注册/卸载监听，组件内不直接 `listen()`。
4. **ID 生成**：`tabId = instanceId`，由前端 `crypto.randomUUID()` 生成（UUID v4 字符串）；后端 `create_instance` 记录该 ID，不自行生成；所有事件以 `instance_id` 作为隔离键。每标签仅一个 TCP 或 UDP 实例（1:1）。
5. **时间格式**：后端 `timestamp_ms: i64`（Unix epoch 毫秒，`chrono::Utc::now().timestamp_millis()`）；前端格式化为本地时间 `YYYY-MM-DD HH:mm:ss.SSS`，展示行形如 `[RR::2026-12-01 16:55:56.674]`。
6. **字节编码**：IPC 中 `Vec<u8>` 序列化为数字数组；前端用 `Uint8Array` 接收；发送文本用 `TextEncoder`，接收文本用 `TextDecoder('utf-8', {fatal:false})`；十六进制为大写两位、空格分隔（如 `5F 8D 52 B6`）。
7. **前端渲染节流**：Rust 侧事件批量窗口 32ms、每批上限 200 条；前端 `requestAnimationFrame` 分帧追加，数据区每标签环形缓冲上限 5000 条；切换十六进制/文本只改变格式化函数，不重新请求数据。
8. **端口占用处理**：`tcp_listen` / `udp_start` 绑定失败统一映射 `4001`，前端在对应配置分组旁显示红色提示并将状态灯置为红；不自动改端口。
9. **标签与实例生命周期**：1 标签 = 1 实例（TCP 或 UDP 二选一）；新建标签→`create_instance`；切换标签→仅切前端视图；关闭标签→`dispose_instance`（abort 任务 + drop socket + 清前端缓冲）；退出→`shutdown_all`。
10. **转发开关**：`Arc<AtomicBool>` 后端持有，`set_forward` 命令即时更新；每条收包循环在 send 前读取；关闭转发不影响连接状态与本地显示。
11. **状态语义与超时**：红=停止/断开（IDLE）、绿=运行中/已连接（CONNECTED/LISTENING/RUNNING）、黄=连接态异常/超时（ERROR/TIMEOUT）；超时**基于连接态**（连接失败/断开/未连接持续超过 `set_timeout` 阈值，0=立即），**不按收包间隔计时**；`relay://timeout` 无方向字段，含 `target`/`state`/`message`；连接恢复由新 `relay://status` 清除黄灯。状态灯与状态栏文字由同一 `InstanceStatus` 驱动，禁止在组件内自行推断。
12. **UDP 终端地址语义**：`terminalIp:terminalPort` = 转发目标地址（本地端口收到的报文转发至此）；「发送至终端」= 用户填写的具体报文内容发往该地址（方向 RR）；「发送至平台」发往 `platformIp:platformPort`（方向 LR）。
13. **接收字节上限**：`recvCharLimit` 单位字节，默认 0=不限制；超限发 `relay://error`（code=4007），toast + 状态栏 + 数据区标记，**不截断、不丢弃**，原报文完整保留与转发；同一实例 1 秒内提示去重，避免刷屏。
14. **持久化文件与格式**：`ConfigStore` 路径为 `app_config_dir()/usopp-config.txt`；内容为格式化 JSON（便于人工查看/编辑且与 serde 零成本互操作）；写入采用 `usopp-config.txt.tmp` + `rename` 原子替换；解析失败时使用默认配置并记录日志。保存范围=标签结构+复选框状态+全局设置+发送历史；发送历史全局上限 200 条 FIFO 丢弃最旧；不保存数据区日志内容。
15. **日志导出格式**：每行 `[方向::时间] 十六进制或文本`，文件 UTF-8、Unix 换行；文件名 `usopp-log-<instanceId>-<yyyyMMddHHmmss>.txt`；导出用 `@tauri-apps/plugin-fs`，需在 capabilities 授权。

---

### 9. 任务依赖图（完整版见 `docs/task-dependency.mermaid`）

```mermaid
graph TD
    T01["T01 项目基础设施<br/>Vite+/vp CLI + Nuxt UI + Tauri 骨架 + 单实例"]
    T02["T02 后端模型/状态/事件/usopp-config.txt 存储/命令骨架"]
    T03["T03 TCP/UDP 转发引擎(含连接态超时与超限提示)"]
    T04["T04 前端界面与多标签交互(含发送历史)"]
    T05["T05 单实例/持久化/日志导出/集成验收"]

    T01 --> T02
    T01 --> T04
    T02 --> T03
    T02 --> T05
    T03 --> T05
    T04 --> T05

    classDef p0 fill:#dbeafe,stroke:#1d4ed8,stroke-width:2px,color:#0f172a;
    classDef p1 fill:#dcfce7,stroke:#15803d,stroke-width:2px,color:#0f172a;
    class T01,T02,T03 p0;
    class T04,T05 p1;
```

---

## Part C：项目计划

### 10. 里程碑与排期（相对周）

| 里程碑 | 周次 | 目标 | 交付物 | 退出条件 |
| --- | --- | --- | --- | --- |
| **M0 Vite+ 兼容性验证** | W1 | 一次性验证 Vite+（vp CLI）与 Nuxt UI 插件、Tauri v2 的集成（**风险检查，选型已定**） | 兼容性验证报告、overrides/vitest pin 配置样例 | `vp dev/build` 驱动 Tauri 正常；`@nuxt/ui/vite` 正常注册；`<UButton>` 可渲染 |
| **M1 基础设施与单实例** | W2 | 完成 T01：可运行空白桌面窗口 + 单实例 | Tauri 工程骨架、vp 配置、Nuxt UI 冒烟页面、单实例骨架 | 双启动只一窗口且聚焦已有应用；UI 组件可渲染 |
| **M2 后端转发核心** | W3–W4 | 完成 T02+T03：命令/事件/txt 持久化骨架 + TCP/UDP 转发引擎 | Rust 模块、单测/回环集成测试 | 回环 TCP/UDP 双向转发通过；开关、端口释放、连接态超时、超限提示通过 |
| **M3 前端界面** | W5–W6 | 完成 T04：多标签 UI 与交互 | Vue 组件全套、Pinia stores、格式化工具、单测 | 标签增删改查、配置表单、数据区、发送区（含历史）、状态栏符合 PRD |
| **M4 联调打包** | W7 | 完成 T05：单实例、txt 持久化、日志导出、三平台构建 | 集成版本 + Windows/macOS 安装包 | 重启恢复标签/复选框/发送历史、日志导出、退出释放资源均通过 |
| **M5 验收交付** | W8 | 验收清单全通过，交付文档与仓库 | 验收报告、README、源码（是否提交由用户决定） | P0 全通过、P1 ≥ 90%、无阻断缺陷；用户验收签字 |

> 九项需求问题已由用户确认并写入本文第 5 节，需求基线锁定；后续变更走需求基线更新流程。

### 11. 风险与缓解（≥6 条）

| # | 风险 | 影响 | 概率 | 缓解措施 |
| --- | --- | --- | --- | --- |
| R1 | Vite+ 与 Nuxt UI 插件/Tauri 集成存在兼容风险（选型已定，非选型未定） | 高 | 中 | M0 一次性 spike 验证；按官方配置 `vite` 别名 overrides 与 `vitest` pin；锁定版本；异常时调整插件顺序而非更换工具链 |
| R2 | Nuxt UI Vue 集成配置繁琐（自动导入声明、`#build/ui` 别名、vue-router、UApp） | 中 | 中 | 严格按官方 Vue 安装文档；封装为 T01 一次性配置并固化为模板 |
| R3 | 单实例重复启动时聚焦异常或残留窗口 | 中 | 低 | `tauri-plugin-single-instance` 回调中 `set_focus()`；双开与多窗口场景走查；单窗口约束写入验收 |
| R4 | 端口占用/冲突导致启动失败或资源泄漏 | 高 | 高 | 绑定失败映射 4001 并明确提示；`disposeInstance`/`shutdownAll` 统一 abort + drop；集成测试覆盖端口复用 |
| R5 | 高频数据导致 UI 卡顿或 IPC 拥塞 | 高 | 高 | Rust 侧批量+限流，前端 rAF 分帧+环形缓冲；压测 1000 字节/10ms 场景 |
| R6 | 跨平台防火墙/权限导致监听被拦截 | 中 | 中 | socket 在 Rust 侧创建（不受 WebView ACL 限制）；README 提示放行；真机验证 Windows/macOS |
| R7 | `usopp-config.txt` 损坏或格式不兼容导致配置丢失 | 中 | 中 | tmp+rename 原子写入；`version` 字段做兼容判断；解析失败时使用默认配置并记录日志，不阻断启动 |
| R8 | 发送历史无限增长导致 txt 膨胀 | 中 | 中 | 全局上限 200 条 FIFO 丢弃最旧；不持久化数据区内容；单测覆盖上限逻辑 |
| R9 | 第三方库维护状态（Vite+ 早期、Nuxt UI 大版本迭代） | 中 | 中 | 锁定 lockfile/Cargo.lock；关注 CHANGELOG；核心转发逻辑不依赖组件库内部 API |
| R10 | 多标签并发下状态串扰 / 事件错投 | 中 | 中 | `instance_id` 贯穿全链路；前端按标签过滤；Store 单测覆盖多标签场景 |
| R11 | UDP 超限提示过于频繁刷屏 | 低 | 中 | 同一实例 1 秒内提示去重；数据区标记合并计数 |

### 12. 验收清单（对应 PRD 需求，开发完成后逐项验证）

**P0（必须全部通过）**
- [ ] R-01 填写平台 IP/端口点击「连接服务器」可连接，状态灯绿、状态栏提示；断开后灯红并提示（手动：本地回环/测试服务器；自动：command 单测）
- [ ] R-02 本地端口「开始监听」可接入终端；「停止监听」释放端口；占用时明确报错（手动 + `relay_test.rs`）
- [ ] R-03 UDP 开启后本地端口收到的报文转发至配置的终端 IP/端口；关闭后显示「UDP关闭.」且释放端口（手动 + 集成测试）
- [ ] R-04 取消「是否转发」后仅本地显示不转发，即时生效且连接不断（手动双终端观察）
- [ ] R-05 十六进制/文本切换即时生效，格式为 `5F 8D 52 B6` 风格（手动 + `format.spec.ts`）
- [ ] R-06 每条数据带毫秒时间戳与 RR/LR 标识（RR=平台→终端、LR=终端→平台），按时间追加（手动截图核对）
- [ ] R-07 勾选「发送至平台」点击「发送1」成功（方向 LR）；未连接/未勾选给提示不发送（手动 + 错误码断言）
- [ ] R-08 「发送至终端」填写具体报文点击「发送2」发往 `terminalIp:terminalPort`（方向 RR）；无终端明确提示（手动 + 错误码断言）
- [ ] R-09 状态灯（红/绿/黄）与状态栏文字一致（手动遍历状态）
- [ ] 非功能：长时间运行不崩溃；异常断开有提示；关闭/退出释放资源（手动 1 小时稳定性 + 端口检查）

**P1（目标 ≥90%）**
- [ ] R-10 「清空显示区」即时清空；「保存显示区」导出文本完整带时间戳（手动）
- [ ] R-11 「保存参数设置」后重启恢复标签结构、复选框状态与发送历史；配置为 `usopp-config.txt`（手动重启验证 + store 单测）
- [ ] R-12 重复启动不新开应用、聚焦已有应用，仅一个窗口（手动双开）
- [ ] R-13 多标签新增/切换/关闭，配置与状态隔离，关闭即释放资源（手动 + Store 单测）
- [ ] R-14 平台/终端连接态异常（连接失败/断开/未连接）持续超阈值时黄灯提示，连接恢复后消除；不依赖收包间隔（手动断链/恢复验证）
- [ ] R-16 TCP/UDP 切换、发送区隐藏/显示且状态保持（手动）
- [ ] 跨平台：Windows 与 macOS 均可构建、安装、运行核心流程（手动真机）

**P2（可选）**
- [ ] R-15 `recvCharLimit` 按字节生效，超限时 toast + 状态栏 + 数据区标记，**报文不截断不丢弃**（手动构造超限报文 + 事件断言）
- [ ] 数据区搜索、自动滚动开关、配置导入导出（PRD 5.3 迭代项）

**验证方式说明**：自动化 = `vp test`（前端格式化/Store 单测）+ Rust 回环集成测试（`cargo test`）；手动 = 按验收标准在 Windows/macOS 真机按场景走查并留存截图；打包验证 = `vp build` 后 `tauri build` 产出的安装包可安装启动。

---

### 13. 下一步

**用户已确认全部九项决策，可进入开发阶段。** 本阶段仅输出文档，未写业务代码、未搭建项目、未提交 Git。

开发启动前置条件：
1. **Node.js** ≥ 20.19 或 ≥ 22.12（Vite+ 内置 Vite 8 要求）；全局安装 `vp` CLI（Linux/macOS `curl -fsSL https://vite.plus | bash`；Windows PowerShell `irm https://vite.plus/ps1 | iex`）。
2. **Rust** 稳定工具链 + Tauri v2 系统依赖（Windows：WebView2 / MSVC Build Tools；macOS：Xcode Command Line Tools）。
3. **M0 兼容性验证通过**：`vp dev/build` 驱动 Tauri、`@nuxt/ui/vite` 正常注册（作为风险检查，不改变已定选型）。
4. **仓库权限就绪**：https://cnb.cool/jackytse/usopp（Owner=megadron，公开仓库）。
5. **需求基线**：本文第 5 节已确认决策 + 产品经理同步更新后的 PRD；后续变更走需求基线更新流程。

满足前置条件后，工程师按 T01 → T02/T03 → T04 → T05 顺序推进（T04 可与后端并行）。

---

*本文档由架构师高见远输出；用户已确认全部九项决策，可进入开发阶段。*
