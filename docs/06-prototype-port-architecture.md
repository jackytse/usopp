# 原型源码照搬 · 增量架构与任务列表

> **时效说明（Vue 上线收尾）**：本文为历史阶段（原型源码照搬）的架构文档，文中"原型是唯一 UI/视觉/交互 SSOT"及 `check:prototype` 双轨校验均为当时的口径，**该阶段已被 Vue 上线取代，双轨检查立即退役**。原型与 bridge **已归档，仅供回退/参考，不再维护双轨一致性**；**Vue 为当前唯一运行时**。现行方案见 `docs/system_design.md`。

| 项目 | 内容 |
| --- | --- |
| 文档名称 | 原型源码照搬增量架构（Prototype Port Architecture） |
| 版本 | v1.0 |
| 上游基线 | `docs/05-prototype-port-prd.md` v2.0（唯一增量 PRD，推翻 v1.1） |
| 唯一 UI/视觉/交互 SSOT | `docs/prototype/usopp-layout-prototype.html`（2094 行，mtime 12:03:06，**冻结只读**） |
| 作者 | 架构师 高见远（Gao） |
| 目标读者 | 主理人、工程师、QA |
| 硬约束 | 不改产品源码以外的既有实现语义；不改 Rust / IPC 命令名·事件名·payload / 持久化字段；不改 `docs/01`～`docs/05`；不改 `docs/prototype`；不新增 npm 依赖；不执行 git 提交/回滚 |

---

## 0. 已拍板决策摘要（Q1～Q5）

| 编号 | 结论 | 依据 |
| --- | --- | --- |
| **Q1 承载方案** | **直接把原型 HTML 作为 Vite/Tauri 前端入口**（`index.html` 逐字节替换为原型内容，不加载 Vue）。理由见 §1。 | 逐像素一致优先、改动最小、零 DOM/CSS 差异风险 |
| **Q2 截图口径** | QA 在 CDP 用 `Page.addScriptToEvaluateOnNewDocument` 注入确定性 `Math.random` / 冻结时间 / 可控定时器；产品源码零改动、原型零 `qa` 参数。稳定区域逐像素；随机区域在固定种子+冻结时间下逐像素。见 §4。 | 不改产品源码即可复现 |
| **Q3 原型元信息** | 全部原样保留：设计说明、布局说明、`v0.1.0` chip、假「已是最新版本」、状态栏两段文案、toast 演示提示。以当前原型源码为准。 | 用户要求「完全照搬」 |
| **Q4 后端边界** | 本轮不改 Rust、不改 IPC 命令/事件名/payload、不改持久化字段；确需改动列 **P1 评审项**，不在 P0 动。 | PRD 0.3 / 5.2 Q4 |
| **Q5 设置项** | 仅对 `settings`/`appState` 已有字段的项接真实；无真实后端能力者保留演示。若接线影响视觉则保留演示。见 §3.3。 | PRD 5.2 Q5 |

---

## 1. 承载方案结论（Q1）

### 1.1 结论

**采用「原型 HTML 直接作为 Vite 前端入口」。**

具体做法：把 `index.html` 的内容**逐字节替换为** `docs/prototype/usopp-layout-prototype.html` 的完整内容（2094 行：`<head>` 内联 `<style>`、`<svg><symbol>`、`<div class="window">` 全部 DOM、四个 modal、`#toast`、末尾内联 IIFE `<script>`）。原 `index.html` 中的 `<div id="app" class="isolate">` 与 `<script type="module" src="/src/main.ts">` **移除引用**——即 Vue 应用不再被挂载。

- 原型文件 `docs/prototype/...` 本身**不修改**（冻结只读）；`index.html` 是它的「照搬副本」。
- `src/main.ts`、`src/App.vue`、`src/router/`、`src/components/`、`src/stores/`、`src/utils/`、`src/__tests__/` **全部保留、内容不改**，只是不再被 `index.html` 引用（旁路 / 待 P1 复用）。

### 1.2 为什么这样可行：Vite 对内联 classic script 的处理

| 原型片段 | Vite 行为 | 结论 |
| --- | --- | --- |
| `<style>`（第 8–472 行，无 `@import`、无 `url()`） | Vite 原样保留内联样式，不注入、不重排 | 逐像素一致 |
| `<script>`（第 1079–2092 行，**无 `type` 属性 = classic script**） | Vite 只转换 `type="module"` 脚本；classic 内联脚本**原样输出到 dist** | IIFE 逐字节一致 |
| `<svg><symbol>` 与 DOM 结构（476–1077 行） | 纯 HTML，原样透传 | DOM 结构一致 |
| `history.replaceState` / `location.hash` / `Blob` / `TextEncoder` | 浏览器/WebView 原生 API，无需打包 | 行为一致 |

> **禁止**把该 `<script>` 改成 `type="module"` 或抽成 `src/prototype/app.js`：模块脚本是 deferred 执行且作用域变化，会改变 `document.querySelector` 的时序与全局语义，属于行为差异，P0 不允许。

### 1.3 备选方案与否决理由

| 方案 | 否决/保留理由 |
| --- | --- |
| **Vue 壳内原样嵌入**（`index.html` 保留 `#app`，在 Vue `onMounted` 里 `innerHTML` 注入原型 DOM） | **否决**。原型 CSS 使用裸元素选择器（`*`、`html, body`、`button, input, textarea`）与全局 token；Tailwind/Nuxt UI 的 preflight/CSS layer 会参与级联，改变计算样式；且 `innerHTML` 注入后 IIFE 的 `querySelector` 时序与直接解析不同。存在任何 DOM/CSS 差异即不达 P0。 |
| **抽成 `src/prototype/app.js` 并以 `type="module" src=...` 引入** | **否决**（P0）。执行时序/作用域变化，非逐字节照搬。 |
| **Vite 插件在 build 时读取原型文件并设为 HTML 入口** | **保留为备选**，但不如直接复制简单；插件会引入一层转换，增加不可见差异面。只有当未来出现「多入口/多原型」需求时才启用。 |
| **直接复制（本文采用）** | 改动最小、零转换层、dist 可逐字节校验，最符合「视觉一致 > 一切」。 |

### 1.4 四条工程命令的保障

| 命令 | 保障机制 |
| --- | --- |
| `vp dev` | Vite dev server 以 `index.html` 为入口直接serve；dev 会注入 `/@vite/client`（HMR 模块），**不产生可见 DOM/CSS 差异**。QA 截图应对 **build 后的 dist**（见 §4）。 |
| `vp build` | 产出 `dist/index.html`，内联 CSS/JS 原样保留；Tauri `frontendDist: "../dist"` 直接加载。 |
| `vp check` | `src/` 完整保留且类型合法，`vue-tsc` 仍可通过；`index.html` 内联 JS 不参与类型检查。 |
| `vp test` | `vitest.config.ts` 的 `include: ["src/__tests__/**/*.spec.ts"]` 不变；测试针对 store/utils，全部仍在 `src/`，**既有 QA 用例不回归**。不得修改测试断言去迁就原型。 |

### 1.5 `src/main.ts` / `App.vue` / `index.html` 处置

| 文件 | 处置 |
| --- | --- |
| `index.html` | **改为原型逐字节副本**（唯一运行时入口） |
| `src/main.ts` | **保留、不改内容、移除入口引用**（P0 不执行；P1 也不执行，P1 用独立 bridge 模块，见 §3） |
| `src/App.vue` | **保留、不改内容、旁路**（作为历史实现与组件复用资产） |
| `src/router/`、`src/components/`、`src/stores/`、`src/utils/` | **保留、不改内容**（P1 从 bridge 复用，而非反向改造原型） |

### 1.6 落地前必须做的一个 spike（T01 内完成）

1. `vp build` 后打开 `dist/index.html`，确认内联 `<style>` 与 IIFE `<script>` 完整无裁剪、无改写。
2. 计算 `dist/index.html` 中原型区段与冻结源文件的哈希/文本 diff，应为 0（或仅 Vite 注入的 `<script type="module" crossorigin src="/@vite/client">` 之类的 dev-only 标签；build 产物不应有）。
3. **检查 `@nuxt/ui/vite` 插件是否向 dist 注入全局 CSS**（Nuxt UI v4 的 Vite 插件可能注入 CSS layer）。若注入并改变计算样式：**从 `vite.config.ts` 的 `plugins` 数组中移除 `ui()`**——此时入口模块图中没有任何 `.vue`/Nuxt 组件，移除安全；`components.d.ts`/`auto-imports.d.ts` 是生成文件，不要手改。
4. `vp check` / `vp test` 在改动后仍通过。

---

## 2. 原型 IIFE 隔离设计

### 2.1 P0：完全不加载 Vue，因此不存在生命周期冲突

- 原型 IIFE 是**唯一的运行时脚本**。它自执行（`(function(){ 'use strict'; ... })()`）、直接操作 DOM、持有自己的内存状态（`tasks`、`activeId`、`appSettings`、`viewName`、`subView`、`filterText`、`collapsedGroups`）、用 `setInterval(1600ms)` 推随机报文/曲线与 `setInterval(1000ms)` 刷时钟。
- 因为 `src/main.ts` 不再被加载，`createApp`/Pinia/router/Nuxt UI **从未初始化**，所以「IIFE 直接改 DOM」与「Vue 虚拟 DOM diff」不可能争夺同一节点。**冲突面为零。**
- 单窗口 Tauri 应用无需处理 Vue `onUnmounted` 清理定时器；IIFE 的定时器随 WebView 生命周期自然结束。

### 2.2 P1：可选的 `window.__usopp` 桥接（不改原型加载方式）

- P1 通过**新增** `src/prototypeBridge.ts`（`type="module"`）暴露真实能力到 `window.__usopp`；`index.html` 在 IIFE 之后加一行 `<script type="module" src="/src/prototype-bridge.ts"></script>`（仅在启用 P1 时加）。
- 模块脚本是 deferred，classic IIFE 先执行完成 `renderAll()`；所有 handler 在**事件触发时**才读取 `window.__usopp`，因此加载顺序安全。
- P0 阶段 index.html **不含**该 script 标签 → 运行时与原型 100% 一致。

### 2.3 原型状态（内存）与真实状态（appState）的隔离

```
原型 IIFE 内存（P0 唯一数据源，永不写盘）
  tasks[] / activeId / appSettings / viewName / subView / filterText / collapsedGroups
       ↑ 仅供未接线任务使用
window.__usopp（P1 bridge，模块内存）
  ├─ appState   : useAppState()   —— 真实任务/连接/数据/历史
  ├─ settings   : useSettingsStore()
  ├─ wiredTaskIds: Set<string>    —— 已接真实的任务 id 集合（仅内存，不进 PersistedConfig）
  └─ capabilities: invokeCommand / checkUpdate / ...
```

**铁律**：一个任务要么是「演示态」（用原型 IIFE 的 `tasks[i]` + seed 事件 + 1600ms 随机流），要么是「真实态」（用 `appState.dataByTab[tabId]` + `relay://data`），**不得并行写入同一份数据**。当前 6 个 seed 任务（t1–t6）默认全部演示态；只有 P1 通过 `addTab(mode)` 新建的任务才进入 `wiredTaskIds`。

---

## 3. P1 接线架构（不改变 DOM / 文案 / 样式）

### 3.1 桥接层结构（TS 草案）

```ts
// src/prototypeBridge.ts —— P1 引入，P0 不加载
import { createPinia, setActivePinia } from "pinia";
import { useAppState } from "@/stores/appState";
import { useSettingsStore } from "@/stores/settings";
import { invokeCommand } from "@/utils/ipc";

setActivePinia(createPinia());            // 必须在 useAppState() 之前
const appState = useAppState();
const settings = useSettingsStore();

/** 仅内存：已接真实能力的任务 id；不进 PersistedConfig、不写盘 */
const wiredTaskIds = new Set<string>();

export interface UsoppBridge {
  appState: ReturnType<typeof useAppState>;
  settings: ReturnType<typeof useSettingsStore>;
  isWired(taskId: string): boolean;
  markWired(taskId: string): void;
  invoke<T>(command: string, args?: Record<string, unknown>): Promise<{ code: number; data: T | null; message: string }>;
  checkUpdate(): Promise<string>;        // 走 invokeCommand("updater_check", { channel })
}

const bridge: UsoppBridge = {
  appState, settings,
  isWired: (id) => wiredTaskIds.has(id),
  markWired: (id) => { wiredTaskIds.add(id); },
  invoke: invokeCommand,
  checkUpdate: async () => {
    const r = await invokeCommand<{ version: string } | null>("updater_check", { channel: "stable" });
    return r.code === 0 ? (r.data ? `发现新版本 v${r.data.version}` : "已是最新版本") : r.message;
  },
};

declare global { interface Window { __usopp?: UsoppBridge } }
window.__usopp = bridge;
```

> 注意：不要 import `src/main.ts`（会挂载 Vue）；不要直接 import `useUpdater()`（其内部依赖 `useToast()` 需要 Nuxt UI 上下文），改由 bridge 用 `invokeCommand` 直连 `updater_check` 命令。

### 3.2 原型 handler → 真实能力映射表

改造只替换 handler **内部实现 / 数据源**，DOM 结构、文案、样式、交互反馈（toast 格式、红点规则）保持不变。

| 原型 handler（位置） | 真实能力（复用现有资产） | 接线要点 / 产品红线 |
| --- | --- | --- |
| `#toggleRun` / `[data-action=toggleRun]`（L1813/1881） | `appState.toggleActiveRun()` | TCP 同时连接+监听；UDP 启停按模式分发；toast 文本反映真实返回码 |
| `[data-action=connect]` / `disconnect`（L1882/1891） | `startTcp(tabId,cfg)` / `stopTcp(tabId)` | 参数 camelCase |
| `[data-action=listen]` / `stoplisten`（L1882/1891） | `startListen(tabId,port)` / `stopListen(tabId)` | 一任务一实例 |
| `#configGrid input[data-cfg]`（L1864）IP/端口/URL/localPort/terminalIp/terminalPort | `updateTcpConfig` / `updateUdpConfig` | UDP 终端 IP/端口 = 转发目标（红线 2） |
| `data-cfg=timeout` / `limit` / `forward` | `setInstanceTimeout` / `setForward` | 超时基于连接态（红线 3）；超限仅提示不截断（红线 4） |
| `data-cfg=protocol`（L1871） | `appState.setMode(tabId, mode)` | **仅停止态**；内部 `dispose → create` 重建，禁止只改前端字段；切换后即时重放样例报文的演示逻辑仅对演示态任务保留 |
| `data-cfg=hex` / `#hexToggle` / `#parseToggle` | 任务级显示态（原型内存字段即可） | 不涉及后端；保持任务级隔离 |
| `#saveParams` / `#exportConfig`（L1812/2030） | `appState.savePersistedConfig()` | 持久化字段结构不变 |
| `#clearData`（L1852） | `appState.clearData(tabId)` | 只清显示区，不影响连接 |
| `#clearAllLogs`（L2035） | `appState.clearAllData()` | 不影响连接/草稿/历史 |
| `#exportData`（L1853） | `appState.exportLog(tabId, text)` | 真实落盘路径；保留原 toast 文案格式 |
| `[data-send=platform|terminal]`（L1918） | `sendToPlatform` / `sendToTerminal` | UTF-8 bytes；**RR=平台→终端、LR=终端→平台**（红线 1）不可颠倒 |
| `data-fill`（L1910） | 仅原型的草稿填入 | 不直接发送，保持演示 |
| `#clearHistory`（L1934）/ `#clearHistoryAll`（L2031） | `clearSendHistoryForTab` / `clearAllSendHistory` | 均会 `savePersistedConfig` |
| `[data-add]` 新建（L1793） | `appState.addTab(mode)` → 返回真实 tabId → `markWired(tabId)` | 真实 `create_instance`；新任务进入真实态 |
| 四处重命名（L1693/1961/1962/1965） | `appState.renameTab(tabId,name)` + `savePersistedConfig()` | 四处入口共用同一函数 |
| `[data-setting]`（L1978） | 见 §3.3 | 仅已有 store 字段接真实 |
| `#quickUpdateBtn`（L1939）/ `[data-check-update]`（L2025） | `bridge.checkUpdate()`（P1 可选） | **P0 保留 800ms 演示**，不改文案/浮层结构 |
| 1600ms 随机流（L2051） | `useRelayEvents` 的 `relay://data`（P1） | **P0 保留随机流**；接真实后对该 `wiredTaskIds` 任务停用随机流（红线 5） |

### 3.3 设置项真实性边界（Q5）

| 原型 `[data-setting]` | 复用字段 | P1 处理 |
| --- | --- | --- |
| `defaultHex` | `settings.hexDisplayDefault` | 真实：同步 `appState.addTab` 默认值 |
| `defaultForward` | `settings.forwardDefault` | 真实 |
| `defaultTimeout` | `settings.timeoutSeconds` | 真实 |
| `autoScroll` | `settings.autoScroll` | 真实 |
| `autoUpdate` | `settings.autoCheckUpdate` | 真实 |
| `channel` | `useUpdater.setChannel`（localStorage，非 PersistedConfig） | 可选真实；不改字段结构 |
| `showSystemEvents` / `detailedStatus` / `expandGroups` | `appState` 会话态（内存） | 会话级生效，不写盘 |
| `language` / `fontSize` / `autoStart` / `minimizeToTray` / `lockRun` / `noSleep` / `proxy` / `defaultMode` / `autoReconnect` / `theme` / `compactMode` | 无真实后端能力 | **保留演示**（控件可操作 + toast 反馈），不改文案 |
| `#resetSettings` | 无 store reset action | P1 可在内存重置上述已有字段 + `savePersistedConfig`；否则演示 |

### 3.4 演示态 / 真实态隔离数据结构（仅内存）

```ts
// window.__usopp 内部，绝不进 PersistedConfig
interface WiringState {
  wiredTaskIds: Set<string>;       // 已接真实任务
  // 未接线任务：继续用 IIFE 内 tasks[i]（seed events / 随机数 / 1600ms 定时器）
  // 已接线任务：数据来自 appState.dataByTab[tabId] + relay://data，跳过 1600ms 随机流
}
```

`appState` 已有 `demoMode` / `setDemoMode` / `demoGuard` / `RealStateSnapshot` 机制（见 `src/stores/appState.ts` L63–120、L305–342），可作为「全局演示↔真实」开关复用；本轮新增的是**按任务维度**的 `wiredTaskIds`，二者不冲突：seed 任务是演示数据，`wiredTaskIds` 中的任务走真实链路。

---

## 4. 随机数据与截图冻结（Q2）

### 4.1 注入方式（QA 侧，产品源码零改动）

QA 通过 CDP 在**文档脚本执行前**注入：

```
Page.addScriptToEvaluateOnNewDocument({ source: <下列片段> })
```

注入片段职责：
1. **确定性随机**：用 mulberry32 等种子 PRNG 覆盖 `Math.random`，固定种子（建议 `0x5A17F00D`，QA 一经固定全流程不变）。
2. **冻结时间**：覆盖 `Date.now()` 与无参 `new Date()` 为固定时刻（建议 `2025-01-01T09:42:00`，本地时区）；保留 `new Date(ms)` 原语义（`fmtTime`、BCD 组包依赖它）。
3. **可控定时器**：捕获 `setInterval`/`setTimeout` 回调到注册表并**不自动触发**，暴露 `window.__qaAdvance(steps, delay)` 精确推进。这样 1600ms / 1000ms 定时器不会因真实墙钟漂移导致截图不一致；toast 的 2600ms 消失也可控。

> 片段由 QA 以字符串形式持有（或用其既有 CDP 工具注入），**不写入产品源码、不给原型加 `qa` 参数、不新增 npm 依赖**（无需 puppeteer/playwright）。

### 4.2 截图区域口径

| 类别 | 区域 | 比对口径 |
| --- | --- | --- |
| **稳定区域**（直接逐像素） | 全部静态 DOM/CSS：titlebar（含 chip/检测更新按钮）、rail 图标与指示条、sidebar 静态框架、tabbar、五视图骨架、四个 modal 结构与全文案、设置七分区、响应式断点布局、图标集 | 冻结与否都逐像素一致 |
| **冻结区域**（固定种子+冻结时间+可控定时器下逐像素） | ① 概览 4 张图表曲线路径与末点（`seedSeries` / 1600ms `rnd`）；② 概览运行时间与「自 … 起」（`now()` / `startedAt`）；③ seed 事件时间戳与协议样例 BCD 时间字段（`locBody` / `pos2929` 内 `new Date()`）；④ 实时数据 console 时间戳与随机报文序列；⑤ 状态栏 `#barClock`；⑥ 未读红点出现节奏；⑦ toast 出现/消失 | 同一冻结种子 + 同一 `__qaAdvance` 步数下逐像素一致 |

### 4.3 截图执行约定

- 截图对象为 **build 后的 dist**（`vp build` → `vite preview` 或 Tauri 窗口），避免 dev 的 Vite HMR client 注入干扰。
- 两种尺寸：**1180×780** 与 **900×600**（≤900 断点）。
- 每次截图前：重新加载页面 → 注入片段 → 等待 IIFE `renderAll()` → 按需 `__qaAdvance(k, 1600)` 推进 k 步 → 截图。
- 固定种子/时刻/步数写入 QA 脚本常量，跨多次运行与多人一致。

---

## 5. 类图（数据模型与服务）

```mermaid
classDiagram
    class PrototypeTask {
        +string id
        +string name
        +string mode
        +boolean running
        +string platformIp
        +number platformPort
        +number localPort
        +string terminalIp
        +number terminalPort
        +string protocol
        +boolean hex
        +boolean forward
        +number timeout
        +number limit
        +Event[] events
        +HistoryEntry[] history
        +Charts charts
    }
    class PrototypeApp {
        -PrototypeTask[] tasks
        -string activeId
        -string viewName
        -string subView
        -string filterText
        -Set collapsedGroups
        -AppSettings appSettings
        +renderAll() void
        +renderTree() void
        +renderOverview() void
        +renderConsole() void
        +renderConfig() void
        +renderCharts() void
        +setView(name) void
        +selectTask(id) void
        +toggleRun() void
        +confirmRename() void
        +seedEvents() Event[]
        +sampleForProtocol(p, i) string
    }
    class UsoppBridge {
        +AppStateStore appState
        +SettingsStore settings
        +Set wiredTaskIds
        +isWired(taskId) boolean
        +markWired(taskId) void
        +invoke(cmd, args) Promise
        +checkUpdate() Promise
    }
    class AppStateStore {
        +TabMeta[] tabs
        +string activeTabId
        +RelayDataEvent[] dataByTab
        +SendHistoryEntry[] sendHistory
        +boolean demoMode
        +addTab(mode) string
        +toggleActiveRun() Promise
        +startTcp() Promise
        +stopTcp() Promise
        +startListen() Promise
        +stopListen() Promise
        +startUdp() Promise
        +stopUdp() Promise
        +setMode() void
        +savePersistedConfig() Promise
        +sendToPlatform() Promise
        +sendToTerminal() Promise
        +exportLog() Promise
    }
    class SettingsStore {
        +hexDisplayDefault
        +forwardDefault
        +timeoutSeconds
        +autoScroll
        +autoCheckUpdate
        +snapshot() GlobalSettings
    }
    class IpcUtil {
        +invokeCommand(cmd, args) Promise
        +unwrapCommand(cmd, args) Promise
    }
    class QaFreezeHarness {
        +string seed
        +number frozenMs
        +Map timers
        +advance(steps, delay) void
        +inject(source) void
    }

    PrototypeApp "1" o-- "6" PrototypeTask : owns (demo memory)
    PrototypeApp ..> UsoppBridge : P1 reads lazily in handlers
    UsoppBridge --> AppStateStore : delegates real actions
    UsoppBridge --> SettingsStore : reads/writes settings
    UsoppBridge --> IpcUtil : checkUpdate / raw invoke
    AppStateStore --> SettingsStore : uses defaults
    QaFreezeHarness ..> PrototypeApp : CDP inject before load (no source change)
```

---

## 6. 程序调用流（时序图）

### 6.1 P0 启动（原型直接作为入口）

```mermaid
sequenceDiagram
    participant Tauri as Tauri WebView
    participant Vite as Vite build/dist
    participant HTML as index.html (prototype copy)
    participant IIFE as Prototype IIFE
    participant DOM as DOM + setInterval

    Tauri->>Vite: load frontendDist ../dist/index.html
    Vite->>HTML: serve inline <style> + classic <script>
    HTML->>DOM: parse symbols/window/modals/toast
    HTML->>IIFE: execute classic inline script
    IIFE->>IIFE: build tasks[] (seedEvents/seedSeries/rnd)
    IIFE->>DOM: renderAll() → tree/overview/console/config/send/history/status
    IIFE->>DOM: setView(initialHash || overview)
    IIFE->>DOM: setInterval(1600ms) random data + setInterval(1000ms) clock
    Note over IIFE,DOM: 无 Vue / Pinia / router —— 零生命周期冲突
```

### 6.2 P1 已接线 handler（以「启动转发」为例）

```mermaid
sequenceDiagram
    participant User
    participant IIFE as Prototype handler
    participant Bridge as window.__usopp
    participant Store as AppStateStore
    participant IPC as invokeCommand / Tauri

    User->>IIFE: click #toggleRun
    IIFE->>Bridge: isWired(activeId)?
    alt 真实态 (wired)
        IIFE->>Bridge: appState.toggleActiveRun()
        Bridge->>Store: toggleActiveRun (TCP connect+listen / UDP start)
        Store->>IPC: tcp_connect/tcp_listen/udp_start
        IPC-->>Store: ApiResponse{code,data,message}
        Store-->>Bridge: boolean
        Bridge-->>IIFE: result
        IIFE->>IIFE: renderAll() + toast(真实结果)
    else 演示态 (seed)
        IIFE->>IIFE: 原样 t.running=!t.running + pushSystem + renderAll + 演示 toast
    end
```

### 6.3 QA 截图冻结

```mermaid
sequenceDiagram
    participant QA
    participant CDP
    participant Page as WebView Page
    participant IIFE

    QA->>CDP: Page.addScriptToEvaluateOnNewDocument(source)
    Note over CDP,source: 覆盖 Math.random(种子) / Date(冻结) / 捕获定时器
    QA->>Page: navigate(dist/index.html)
    CDP->>Page: source runs BEFORE prototype script
    Page->>IIFE: classic script 执行（确定性 rnd/time）
    IIFE->>Page: renderAll()
    QA->>Page: evaluate window.__qaAdvance(k, 1600)
    Page->>IIFE: 触发 k 次随机流回调（确定性）
    QA->>Page: Page.captureScreenshot (1180x780 / 900x600)
    QA->>QA: 稳定区域逐像素 + 冻结区域逐像素比对
```

---

## 7. 文件清单

| 文件 | 类型 | 本轮操作 | 说明 |
| --- | --- | --- | --- |
| `docs/prototype/usopp-layout-prototype.html` | SSOT | **只读，不修改** | 照搬来源 |
| `index.html` | 运行时入口 | **改为原型逐字节副本** | 唯一前端入口 |
| `vite.config.ts` | 构建配置 | **仅 spike 失败时改**（移除 `ui()`） | 默认不改 |
| `src/main.ts` | 入口（旁路） | 保留、不改、移除引用 | P0 不执行 |
| `src/App.vue` | 组件（旁路） | 保留、不改 | 复用资产 |
| `src/stores/appState.ts` | 复用资产 | 保留、不改 | P1 复用 action |
| `src/stores/settings.ts` | 复用资产 | 保留、不改 | P1 复用字段 |
| `src/utils/ipc.ts` | 复用资产 | 保留、不改 | P1 复用 `invokeCommand` |
| `src/composables/useRelayEvents.ts` / `useUpdater.ts` | 复用资产 | 保留、不改 | P1 可选复用 |
| `src/__tests__/*.spec.ts` | 既有测试 | 保留、不改 | `vp test` 仍运行 |
| `src/prototypeBridge.ts` | **新增（P1）** | 新建 | `window.__usopp` 桥接层 |
| `scripts/prototype-sync-check.mjs` | **新增** | 新建 | 校验 `index.html` 原型区段与冻结源一致（Node 内置 `fs`/`crypto`，无新依赖） |
| `scripts/qa-freeze-injection.js` | **新增** | 新建 | 冻结注入片段文本（QA 读入后传给 CDP；不进产品运行时） |
| `package.json` | 脚本 | 可选追加 `check:prototype` / `qa:freeze` 别名 | 不新增依赖 |
| `src-tauri/tauri.conf.json` | Tauri 配置 | **不改** | `frontendDist`/窗口尺寸沿用 |
| `components.d.ts` / `auto-imports.d.ts` | 生成文件 | **不编辑** | 生成产物 |

---

## 8. 任务列表（按依赖顺序，4 个）

### T01 · 原型入口落地与 Vue 入口旁路（P0，前置）

- **优先级**：P0
- **依赖**：无
- **源文件**：`index.html`（改）、`vite.config.ts`（条件改）、`src/main.ts` / `src/App.vue`（保留旁路，内容不改）
- **工作**：
  1. 用 `docs/prototype/usopp-layout-prototype.html` 完整内容覆盖 `index.html`。
  2. 移除 `<div id="app">` 与 `<script type="module" src="/src/main.ts">`。
  3. 执行 §1.6 spike：校验 dist 内联脚本/样式完整；若 `@nuxt/ui/vite` 注入全局 CSS，则从 `plugins` 移除 `ui()`。
- **验收点**：
  - `vp dev` 打开即原型界面；`vp build` 产出 `dist/index.html`；`vp check` / `vp test` 通过。
  - `dist/index.html` 原型区段与冻结源文本一致；Tauri 窗口（1180×780 / min 900×600）加载正常。
  - 五视图、四个 modal、toast、随机流全部可用（与原型交互一致）。

### T02 · 原型一致性守护 + 截图冻结契约（P0）

- **优先级**：P0
- **依赖**：T01
- **源文件**：`scripts/prototype-sync-check.mjs`（新增）、`scripts/qa-freeze-injection.js`（新增）、`package.json`（可选脚本别名）
- **工作**：
  1. 同步校验脚本：提取 `index.html` 原型区段并与冻结源比对，任何漂移即失败。
  2. 冻结注入片段：seeded `Math.random`、冻结 `Date`、捕获 `setInterval`/`setTimeout` + `window.__qaAdvance`，固定种子/时刻常量。
- **验收点**：
  - 手工改一处 `index.html` 原型文案 → 校验脚本报错；还原后通过。
  - QA 用该片段在两尺寸下截图：稳定区域逐像素一致；冻结区域在同一 `__qaAdvance` 步数下逐像素一致。

### T03 · 真实能力桥接层（P1，可选启用）

- **优先级**：P1
- **依赖**：T01
- **源文件**：`src/prototypeBridge.ts`（新增）、`src/stores/appState.ts` / `settings.ts` / `src/utils/ipc.ts`（只读复用，不改）
- **工作**：`setActivePinia(createPinia())` → 暴露 `window.__usopp`（appState / settings / wiredTaskIds / invoke / checkUpdate）。
- **验收点**：
  - 仅在 `index.html` 追加 bridge script 后才出现 `window.__usopp`；未追加时原型行为与 T01 完全一致（P0 零回归）。
  - `checkUpdate()` 走 `invokeCommand("updater_check")`，命令名/payload 不变。

### T04 · handler 逐项接线与演示/真实隔离（P1）

- **优先级**：P1
- **依赖**：T03
- **源文件**：`index.html`（仅改复制脚本的 handler **内部实现**，DOM/文案/样式不动）、`src/prototypeBridge.ts`（`wiredTaskIds`）、`src/stores/appState.ts`（复用现有 action，不改）
- **工作**：按 §3.2 映射表逐项接线；§3.3 设置项边界；新任务 `markWired`；已接线任务跳过 1600ms 随机流。
- **验收点**：
  - 接线项反映真实状态与返回码，视觉零回退（截图仍逐像素一致）。
  - 演示态任务与真实态任务数据互不污染；`PersistedConfig` 字段结构不变；seed 数据不写盘。
  - 红线 1–5 逐条满足；如需改后端/IPC/持久化字段 → **停止并单列 P1 评审**，不得擅改。

### 任务依赖图

```mermaid
graph LR
    T01[T01 原型入口落地 P0] --> T02[T02 一致性守护+截图冻结 P0]
    T01 --> T03[T03 真实能力桥接层 P1]
    T03 --> T04[T04 handler 接线与隔离 P1]
```

---

## 9. 风险与共享知识

### 9.1 风险与缓解

| 编号 | 风险 | 缓解 |
| --- | --- | --- |
| R1 | Vite 对内联 classic `<script>` 的处理产生裁剪/改写 | 保持无 `type` 属性；T01 spike 校验 dist 文本一致 |
| R2 | `@nuxt/ui/vite` 注入全局 CSS 改变计算样式 | T01 spike 检查；必要时从 `plugins` 移除 `ui()`（入口无 `.vue`，安全） |
| R3 | 原型 IIFE 内无法直接用 `invokeCommand`（ESM） | P0 不调用；P1 经 `window.__usopp` bridge 暴露；命令名/payload 不变 |
| R4 | 随机报文/曲线/时钟导致截图 diff 漂移 | §4 CDP 冻结（种子+时间+可控定时器）；对 build 产物截图 |
| R5 | P1 接线混入演示数据污染时间线 | `wiredTaskIds` 按任务隔离；接线后停用该任务随机流 |
| R6 | 既有 QA 用例回归 | `src/` 完整保留、`vitest.config.ts` 不变；不改测试断言 |
| R7 | 生成文件被误改 | `components.d.ts`/`auto-imports.d.ts`/`dist/` 一律不手改 |
| R8 | 新增依赖 | 同步校验与冻结片段仅用 Node 内置/CDP；不加 puppeteer 等 |
| R9 | 主理人明确禁止 git 提交/回滚 | 全程不执行 git commit/reset/checkout |
| R10 | `vp check` 因 `ui()` 移除后组件类型报错 | 入口无 `.vue` 时移除 `ui()` 不影响；`components.d.ts` 已声明 `UApp` 等，类型仍通过；实测为准 |

### 9.2 共享知识（工程师必读）

1. **唯一事实来源**：视觉/交互 = 冻结原型；运行时入口 = `index.html`（原型副本）。二者必须保持文本一致（T02 守护）。
2. **P0 铁律**：index.html 与原型逐字节一致；任何视觉差异视为缺陷；seed 数据、随机流、假版本号、`v0.1.0` chip、假「已是最新版本」全部保留。
3. **P1 铁律**：只改 handler 内部实现，不动 DOM/文案/样式；不改 IPC 命令名 / 事件名 / payload / 持久化字段结构；确需改动 → 单列 P1 评审。
4. **Tauri 参数约定**：命令参数 camelCase（`tab_id`→`tabId`），事件 payload snake_case；`invokeCommand` 原样透传，不做键名转换。
5. **产品红线**（接真实功能时）：RR=平台→终端、LR=终端→平台；UDP 终端 IP/端口=转发目标；超时基于连接态；超限仅提示不截断；一任务一实例隔离。
6. **时间口径**：照搬原型的 `fmtTime` 本地时间展示（不引入 ISO UTC 改造）；`Date.now()`/`new Date()` 用于运行时间与 BCD 组包。
7. **测试**：`vp test` 跑 `src/__tests__/**`；P0 不新增测试文件、不改断言。
8. **不改文件清单**：`docs/01`～`docs/05`、`docs/prototype/*`、`src-tauri/*`（含 Rust 与 `tauri.conf.json`）、`components.d.ts`、`auto-imports.d.ts`、`dist/`。

---

## 10. 待明确事项

**无。**（Q1～Q5 已由主理人在任务说明中拍板，本文直接作为架构约束落地；§1.6 的 spike 属于实现期验证项，不是待确认决策。）
