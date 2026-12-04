# Usopp 原型源码照搬增量 PRD

> **时效说明（Vue 上线收尾）**：本文为历史阶段（原型源码照搬）的需求文档，文中"原型是唯一 SSOT/视觉 SSOT"均为当时的口径，**该阶段已被 Vue 上线取代**。原型 `docs/prototype/usopp-layout-prototype.html` 与 bridge **已归档，仅供回退/参考，不再维护双轨一致性**；**Vue 为当前唯一运行时**。现行方案见 `docs/system_design.md`。

| 项目 | 内容 |
| --- | --- |
| 文档名称 | 原型源码照搬（Prototype Port）增量 PRD |
| 版本 | v2.0（推翻 v1.1 的组件化 / 无假数据约束，以本文为准） |
| 状态 | 供架构评审与实现使用；本轮 UI/视觉与交互的唯一增量 SSOT |
| 作者 | 产品经理 许清楚（Xu） |
| 目标读者 | 架构师高见远及研发团队 |
| 原始需求 | 「我推翻之前的要求，你把原型的源码照搬过来在此基础上开发吧，务必要和原型样式完全一致。」澄清中明确选择「完全照搬原型源码」。 |
| 唯一视觉 SSOT | `docs/prototype/usopp-layout-prototype.html`（当前 2094 行单文件，mtime 12:03:06，已冻结，本轮不得改动） |
| 工程基线 | 现有 Vue 3 + Tauri v2 + Vite+（`vp`）工程；沿用 `src/` 目录与依赖，不新增 npm 依赖 |
| 变更边界 | 仅新增本文档；不改 `docs/01`～`docs/04`、不改 `docs/prototype`、不执行 git 提交/回滚 |
| 核心目标 | **视觉与原型完全一致 > 组件化 / 工程整洁 / 数据真实性** |

---

## 0. 新基线声明（推翻旧约束）

### 0.1 被推翻的旧约束（v1.1 作废，全部不再适用）

| 旧约束（出自 docs/03 v1.1 / docs/04 v1.1） | 本轮处理 |
| --- | --- |
| 「优先复用 `@nuxt/ui` v4 组件、不为原型原生 HTML/CSS 重复造轮子」 | **作废**。允许、并优先照搬原型原生 HTML/CSS/JS，不强求 Nuxt UI 组件化 |
| 「Nuxt UI 组件白名单仅两类、禁止手写等价 HTML/CSS」 | **作废**。原型原生结构即为实现结构 |
| 「真实模式禁止假数据 / seed 数据、随机曲线、随机定时器严禁进入」 | **作废**。原型 seed 示例任务、随机报文、随机曲线、假状态**允许保留**作为演示数据 |
| 「语义色强制、图标统一 `i-lucide-*`、根组件必须 `UApp`」 | **降级为建议**。若照搬原型可达成视觉一致，以原型配色 token 与内联 `<symbol>` 图标为准 |
| 「内存图 P0 空态、假版本号改 `getVersion()`」 | **作废**。原型随机曲线与 `v0.1.0` 假版本号按原样保留 |

### 0.2 唯一 SSOT

- 本轮 UI/视觉/交互的**唯一事实来源**是 `docs/prototype/usopp-layout-prototype.html` 当前源码。`docs/03`、`docs/04` 仅作背景参考，**其组件化、无假数据、白名单等结论不再约束本轮**。
- 原型文件已冻结，**不得修改**；实现方以只读方式照搬其内容。

### 0.3 仍然保留、审慎对待的约束（不可推翻）

- **Tauri 后端默认零改动**：不改 Rust 源码、不改 IPC 命令名 / 事件名 / 事件 payload / 持久化字段结构。
- 既有产品红线在**接入真实功能时**仍须遵守（照搬演示阶段因不涉及后端，自然满足）：
  1. RR = 平台 → 终端，LR = 终端 → 平台（方向定义固定）。
  2. UDP 终端 IP / 端口 = 转发目标地址。
  3. 超时基于连接态判定，不按收包间隔。
  4. 接收字符（UDP）超限**仅提示，不截断、不丢弃**。
  5. 一任务一实例，任务间配置 / 连接 / 数据 / 草稿隔离。
- 若接真实功能时必须改动后端 / IPC / 持久化字段，**一律列为 P1 并单独说明**，不得在 P0 阶段擅自改动。

### 0.4 入口承载目标（只给目标，架构师细化并拍板）

PRD 不指定技术实现方案，只明确以下目标，由架构师决定并落地：

1. 原型 HTML 的 `<style>`、`<body>` DOM 结构、`<script>`（含 IIFE 状态机、seed 数据、render 函数、事件绑定、定时器）作为应用前端基础**原样承载**，视觉与交互不得因承载方式产生差异。
2. Vite 入口（`index.html` / `src/main.ts` / `vite.config.ts`）与 Tauri `frontendDist` 能正常产出可被 WebView 加载的 `dist`，`vp dev` / `vp build` / `vp check` / `vp test` 通过。
3. 承载方案需在「直接作为前端入口」与「作为 Vue 壳内的原样嵌入」等选项中由架构师权衡：优先选改动最小、最易保证逐像素一致、且后续可在原型 JS handler 内逐步接 IPC 的方案。
4. 现有 `src/` 下的 store、composable、组件可作为**后续接线**的复用资产，但不得反过来改造原型以适配它们。

---

## 1. 照搬范围

### 1.1 必须原样保留（P0，逐像素对齐）

| 类别 | 具体内容（均取自原型当前源码） |
| --- | --- |
| CSS token | `:root` 全部变量（8–39 行）：`--bg`～`--chart-net`、`--console-*` 系列、`--radius`、`--font`、`--mono` |
| 字体 / 排版 | `--font`（-apple-system / PingFang SC …）、`--mono`（JetBrains Mono …）；正文 14px、标签 12px、数值 25px、图标栏 56px、任务栏 288px、圆角 10px |
| 图标 | `<svg><symbol>` 图标集（476–503 行，i-grid / i-boxes / i-activity / i-terminal / i-history / i-settings / i-help / i-search / i-plus / i-chevron / i-zap / i-radio / i-refresh / i-play / i-stop / i-trash / i-download / i-sliders / i-send / i-plug / i-monitor / i-x / i-pencil / i-clock / i-info / i-panel）与全部 `.icon` 用法 |
| 布局结构 | titlebar、rail（五视图 + 任务栏开关 + 帮助/设置）、sidebar（任务树 + 筛选 + 布局说明 + 可拖动 resizer）、tabbar（五视图标签 + 未读红点 + 新建菜单）、五个 view、statusbar |
| Seed 数据 | `samplePayloads`、`makeTask`、`tasks`（t1–t6 六个示例任务与假地址）、`seedEvents`、`seedSeries` |
| 协议演示 | `PROTOCOLS`、`sampleForProtocol`、`build808/2929`、`parse808Frames`、`parseMessage`、`MSG_NAMES`（协议切换后即时重放样例报文 + 解析块） |
| 随机曲线 / 数据流 | `setInterval` 1600ms 随机报文 + 随机曲线推进、1000ms 时钟、`rnd()` |
| 弹窗 / 浮层 | `notesModal`（布局映射与设计规范 / 设计说明）、`helpModal`（使用说明全文）、`settingsModal`（七分区左导航 + 右分组卡片 + 搜索 + 快捷键 + 更新 + 数据管理 + 关于）、`renameModal`、`updatePopover`（右上角检测更新）、`#toast` 提示 |
| 交互 | 视图 / 任务切换、任务栏开关与拖动、筛选、新建 TCP/UDP、启停、配置输入、协议切换、十六进制 / 解析 / 自动滚动开关、清空 / 导出、双目标手动发送、草稿填入、历史清空、重命名（四处入口）、设置项改动、Esc 关闭弹窗、hash 路由 |
| 响应式 | `@media` 1100 / 1000 / 900 / 700 断点（含 ≤900px 任务栏 220px、指标 2×2、图表单列、弹窗 88vh） |
| 演示文案 | chip `v0.1.0`、「检测更新」、「已是最新版本 v0.1.0」、状态栏两段套接字文案、`#toast` 演示提示 |

> 原则：P0 阶段上述内容以「照搬」为准，**不主动删减、不替换、不美化**。任何视觉差异都视为缺陷。

### 1.2 可改造为真实功能（P1，在照搬基础上接线，不改变视觉）

> 改造仅替换 handler 内部实现 / 数据源，**保持 DOM 结构、文案、样式与交互反馈不变**；优先复用 `appState` 现有 action 与 `invokeCommand` 命令，不改 IPC 契约。

| 原型 handler | 接线目标（复用现有能力） |
| --- | --- |
| `toggleRun` / `data-action=toggleRun` | `toggleActiveRun()`（TCP 连接 + 监听、UDP 启停按模式分发） |
| `connect/disconnect/listen/stoplisten` | `startTcp` / `stopTcp` / `startListen` / `stopListen` / `startUdp` / `stopUdp` |
| `configGrid input`（IP/端口/hex/forward/timeout/limit/protocol） | `updateTcpConfig` / `updateUdpConfig` / `setForward` / `setInstanceTimeout`；协议切换按「仅停止态，先 dispose 再 create」守卫 |
| `saveParams` / `#exportConfig` | `savePersistedConfig()` |
| `#clearData` / `#clearAllLogs` | `clearData()` / `clearAllData()` |
| `#exportData` | `exportLog()` |
| `[data-send]` 双目标发送 | `sendToPlatform()` / `sendToTerminal()`（UTF-8 bytes，方向映射不变） |
| `#clearHistory` / `#clearHistoryAll` | `clearSendHistoryForTab()` / `clearAllSendHistory()` |
| `addMenu` 新建任务 | `addTab(mode)`（真实 `create_instance`） |
| 重命名（四处入口） | `renameTab()` + `savePersistedConfig()` |
| 设置项 `[data-setting]` | 绑定 `settings` store 既有字段；有真实后端能力者生效，其余保持演示并如实提示 |
| `quickUpdateBtn` / `[data-check-update]` | 可选接 `useUpdater` 真实检查；P0 保留原型 800ms 演示 |
| 数据区 1600ms 随机流 | 替换为 `useRelayEvents` 的 `relay://data` 真实事件；**P0 保留随机流** |

### 1.3 明确不在本轮范围

- 不把原型改造成 Nuxt UI 组件化实现（除非架构师为达成视觉一致而主动选择，且不影响 1.1）。
- 不修改 `docs/01`～`docs/04`、不改原型文件、不新增 npm 依赖、不改 Rust / IPC / 持久化字段（P1 确需改动者单列说明）。

---

## 2. 演示数据与真实数据的关系

1. **默认展示 seed（建议，采纳）**：首次启动即呈现原型的 6 个示例任务、随机报文与随机曲线，以对齐视觉基线。本轮不重新引入「无假数据」约束。
2. **先照搬、再逐步替换**：P0 完全使用原型内存数据；P1 按 1.2 的映射把 handler 逐个接到真实 IPC / store / 持久化。替换时保持同一 DOM 与文案，避免视觉回退。
3. **避免冲突的准则**：
   - 演示态与真实态**不混用**：接真实 IPC 的任务，其报文 / 曲线来自 `relay://data`；未接线的任务继续用 seed。二者按任务维度隔离，不并行写入同一份 `events` / `charts`。
   - 接真实功能时不得为了「看起来能用」而保留假 toast；toast 文案反映真实操作结果。
   - 持久化字段结构不变：seed 数据只存在于内存，不写入 `PersistedConfig`；真实配置保存仍走 `save_config`。
   - 接真实事件后，随机 1600ms 定时器需对该任务停用（避免随机报文污染真实时间线）；P0 阶段全部保留。

---

## 3. 功能接线优先级

| 优先级 | 范围 | 验收含义 |
| --- | --- | --- |
| **P0（必须）** | ① 视觉与原型**完全一致**（CSS token / 字体 / 图标 / 布局 / 五视图 / 弹窗 / toast / 响应式全部照搬）；② 应用能启动（`vp dev` / `vp build` / Tauri 窗口加载正常）；③ 原型交互全部可用（seed 数据 + 随机流 + 所有按钮 / 弹窗 / 快捷键行为与原型一致） | 以截图逐像素对照 + 交互走查为准，允许演示数据 |
| **P1（应该）** | 把原型交互逐步接到真实 IPC / store / 持久化（范围见 1.2）；演示态与真实态按任务隔离；确需改后端 / IPC / 持久化字段者单列说明并评审 | 接线部分反映真实状态与返回码，视觉不回退 |
| **P2（可选）** | 工程整洁度、组件化重构、可访问性增强、更新渠道真实化等 | 不影响视觉一致与功能的前提下择优 |

> 排序铁律：**P0 视觉一致优先于一切**。若 P1 接线与视觉一致冲突，以视觉一致为先，并把接线降级 / 单列。

---

## 4. 验收标准

### 4.1 视觉（主要手段：截图逐像素对照）

- [ ] 在 **1180×780**（Tauri 默认窗口）与 **900×600**（最小窗口）两种尺寸下，五视图（概览 / 实时数据 / 转发配置 / 手动发送 / 发送历史）截图与原型对照，布局、间距、颜色、字体、图标、边框、圆角一致。
- [ ] 关键弹窗截图一致：`notesModal`（设计说明）、`helpModal`（使用说明全文）、`settingsModal` 七分区（通用 / 快捷键 / 关于 / 连接与转发 / 界面与显示 / 更新 / 数据管理）、`renameModal`、`updatePopover`、`#toast`。
- [ ] titlebar（含 `v0.1.0` chip、检测更新按钮）、rail（任务栏开关中性高亮 + 五视图蓝色指示条）、sidebar（运行中 / 已停止分组、状态点、筛选、可拖动 resizer）、tabbar（五标签 + 未读红点 + 新建菜单）、statusbar（两段套接字文案 + 平台/终端徽标 + 时钟）逐项一致。
- [ ] 图表四卡（报文速率 / 连接数 / 内存占用 / 网络吞吐）、深色控制台（RR 蓝 / LR 红 / 灰色系统事件 + 解析块）渲染一致。
- [ ] ≤900px 断点生效：任务栏收至 220px、指标 2×2、图表单列、标签紧凑、弹窗 ≤88vh 可滚动、主区无横向溢出。

### 4.2 交互（P0 全部可用）

- [ ] 视图 / 任务切换、任务栏开关与拖动 / 双击复位、筛选与清除、新建 TCP/UDP、启停、配置输入、协议切换即时重放与解析、hex / 解析 / 自动滚动开关、清空 / 导出、双目标发送与草稿填入、历史清空、四处重命名入口、设置项改动、Esc 关闭弹窗、hash 路由——行为与原型一致。
- [ ] 随机流 1600ms 推进报文与曲线，时钟 1000ms 更新，未读红点按规则出现 / 消失。

### 4.3 构建与测试

- [ ] `vp dev` 启动无致命错误；`vp build` 产出可被 Tauri WebView 加载的 `dist`；`vp check`、`vp test` 通过（既有 QA 用例不回归）。
- [ ] Tauri 窗口标题、尺寸（1180×780 / min 900×600）沿用 `tauri.conf.json`，不做无谓改动。

---

## 5. 风险与待确认

### 5.1 主要风险

| 编号 | 风险 | 缓解方向 |
| --- | --- | --- |
| R1 | 原型 JS 是自执行 IIFE、直接操作 DOM，与 Vue 生命周期 / 响应式可能冲突 | 架构师评估承载方式；P0 保持其独立运行，避免与 Vue 双向状态耦合 |
| R2 | 原型 JS 内没有 Tauri IPC 调用（全是本地内存 + setTimeout） | P0 保留演示；P1 在对应 handler 内调用 `invokeCommand`，不改命令 / payload |
| R3 | 随机报文 / 随机曲线 / 时间戳导致截图 diff 不稳定 | 验收时约定：对随机区域采用容差比对或冻结随机种子 / 时间；或仅对稳定区域逐像素、随机区域定性对照（见待确认 Q2） |
| R4 | 承载方式选择不当导致视觉偏差或后续接线困难 | 由架构师先做最小技术验证（spike），再定方案 |
| R5 | P1 接线混入演示数据造成时间线污染 | 按任务维度隔离演示态与真实态，接真实事件后停用该任务随机流 |

### 5.2 待确认问题（请主理人 / 架构师拍板）

1. **Q1｜承载方案**：原型以「直接作为前端入口」还是「Vue 壳内原样嵌入」承载？需架构师给出结论与理由（P0 前置）。
2. **Q2｜随机区域截图验收口径**：随机报文 / 曲线 / 时钟如何比对？是否接受「冻结随机种子 + 冻结时间」的截图模式，还是仅稳定区域逐像素？
3. **Q3｜原型元信息是否原样保留**：`notesModal`「设计说明 / 布局映射与设计规范」、侧栏「布局说明」入口、chip `v0.1.0`、假「已是最新版本」——用户说「完全照搬」，**默认全部保留**；若产品希望去掉，请显式说明（否则按保留执行）。
   - 补充核对：当前原型 titlebar（511–512 行）只有 `v0.1.0` chip 与「检测更新」按钮，**未见旧 PRD 所述的「布局重设计 · 交互原型」chip**；以当前源码为准。
4. **Q4｜P1 接线的后端边界**：若接真实功能时需要扩展 IPC / 持久化字段，是列 P1 单列评审，还是本轮一律不改？默认「一律不改，确需改动列 P1」。
5. **Q5｜设置项真实性**：设置中心多数项目前为演示（语言 / 字体 / 开机启动 / 托盘 / 主题等无真实后端能力）。是否接受 P1 仅对已有 store 字段的项接线、其余保留演示？默认接受。

---

## 6. 给架构师的交接摘要

- **SSOT 变更**：本轮视觉 / 交互唯一依据是 `docs/prototype/usopp-layout-prototype.html`（2094 行，已冻结，只读照搬）。`docs/03`、`docs/04` 的 Nuxt UI 组件化、无假数据、白名单约束**已作废**，仅作背景。
- **P0 目标**：视觉逐像素一致 + 应用能启动 + 原型交互全部可用；seed 数据、随机流、弹窗、toast、快捷键、设计说明全部保留。
- **P1 目标**：在照搬基础上，把 handler 逐个接到真实 `appState` action / `invokeCommand` / `save_config`；演示态与真实态按任务隔离；不改 IPC 命令 / 事件 / payload / 持久化字段（确需改动单列 P1）。
- **技术决策待你拍板**：入口承载方案（Q1，P0 前置）；原型 IIFE 与 Vue 生命周期的隔离（R1）；随机区域截图比对口径（Q2）。
- **工程约束**：沿用现有 Vue 3 + Tauri v2 + Vite+ 工程与依赖，不新增 npm 依赖；不改 Rust；不改 docs/01～04 与原型文件；不执行 git 提交 / 回滚。
- **验收主线**：1180×780 与 900×600 双尺寸截图逐像素对照 + 交互全走查 + `vp dev/build/check/test` 通过。
