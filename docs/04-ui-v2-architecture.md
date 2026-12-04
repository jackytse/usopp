# Usopp 新版 UI（v2）增量系统设计与任务分解

> **时效说明（Vue 上线收尾）**：本文为历史阶段（UI v2 组件化）的架构文档，其"上游唯一 SSOT"指需求来源文档。原型与 bridge **已归档，仅供回退/参考，不再维护双轨一致性**；**Vue 为当前唯一运行时**。现行方案见 `docs/system_design.md`。

| 项目 | 内容 |
| --- | --- |
| 文档名称 | Usopp 新版 UI 增量系统设计与任务分解 |
| 版本 | v1.1（对齐 PRD v1.1：新增 Nuxt UI v4 组件化硬约束，供实现与验收） |
| 作者 | 架构师 高见远（Gao / Bob） |
| 上游唯一增量 SSOT | `docs/03-ui-v2-prd.md`（v1.1，417 行；新增 3.4 组件映射、6.1 组件化验收、第 7 节约束、第 9 节交接摘要） |
| 设计基线 | `docs/prototype/usopp-layout-prototype.html`（1710 行单文件交互原型） |
| 既有红线 | `docs/01-prd.md`、`docs/02-architecture-and-plan.md`（不改动） |
| 变更范围 | 仅新增本文；不改产品源码、不执行 git 提交/回滚、不清理工作树已有未提交改动 |
| 技术栈 | Vue 3 + Tauri v2 + Nuxt UI v4（`@nuxt/ui@4.13.1`，非 Nuxt 模式）+ Vite+（`vp` CLI）；不新增 npm 依赖 |
| 后端策略 | **本轮默认零改动**：IPC 命令名、事件名、payload、持久化字段全部保持不变 |

> 本文的两张 Mermaid 图内联在正文（第 3、4 节）。既有 `docs/class-diagram.mermaid`、`docs/sequence-diagram.mermaid`、`docs/task-dependency.mermaid` 属于 v1 基线，**不覆盖、不改写**。

---

## 0. 设计基线与约束速览

### 0.1 五个视图常驻

`overview`（概览）/ `data`（实时数据）/ `config`（转发配置）/ `send`（手动发送）/ `history`（发送历史）。

- 新增 `overview`、`history` 视图类型；`MainView` 不再包含 `settings`（设置中心改为浮层）。
- `sendAreaVisible` **字段保留兼容**（`GlobalSettings` 第六字段不变、`appState.sendAreaVisible` provider 保留），但**不再门控任何视图**。设置中心该项的文案改为「保留字段，v2 不影响视图常驻」或标注为兼容项，禁止把它做成会「隐藏页面」的开关。
- 原型中的 rail 五入口与顶部视图标签**指向同一 `activeView`**，高亮同步；rail 的任务栏开关是**独立的 sidebar 开合状态**，使用中性高亮，不参与 `activeView`。

### 0.2 状态归属总表（架构落点）

| 状态 | 归属 | 存储位置 | 切任务 | 切视图 |
| --- | --- | --- | --- | --- |
| `activeView`、概览子标签 `overviewSubTab`、侧栏折叠 `sidebarCollapsed`、任务筛选 `taskFilter`、数据搜索 `dataSearch`、设置搜索 `settingsSearch`、会话级开关（设置弹窗 / 帮助弹窗 / 显示系统事件）、任务树分组折叠、数据页未读点 | 会话级 | `appState` 新增 `ref`，**不进 `PersistedConfig`** | 保持 | 按各自规则保持 |
| 连接状态、事件流、发送历史、图表序列、运行起点与冻结时长、双目标草稿、十六进制（既有任务级字段） | 任务级 | 按 `tabId` 索引的 `appState` 内存 Map / 既有字段 | 切到目标任务自己的数据 | 保持，数据按当前任务渲染 |
| 六个 `GlobalSettings` 字段（含 `autoScroll`、`sendAreaVisible`） | 全局持久化 | `settings` store（既有结构不变） | 保持 | 保持 |

> `autoScroll` 物理上仍是 `GlobalSettings` 的持久化字段（红线 3：六字段不变，U-55 要求保存后持久化）；「会话级」在此处仅表示**非任务级、切任务不重置**，不需要新内存字段。
> 真正新增的会话级状态一律放内存，重启即回到默认值，不扩展 `PersistedConfig`。

### 0.3 真实性红线（贯彻到每一行代码）

1. 报文速率 = 最近 30 个 1 秒桶内 RR/LR 条数；连接数 = 每秒采样 `platformConnected + terminalConnected`；网络吞吐 = 同桶 `payload.length` 按方向累加，**标题保留「网络吞吐」、副标题注明应用层口径**，不冒称网卡指标。
2. 内存占用图**无数据源**：P0 显示 `UEmpty`「暂无数据源 / 未采集」，**不画 0 曲线、不画灰假线**。P1 后端指标命令（5.5）仅列为未来项，本轮不实现。
3. 系统事件由既有 `relay://status|error|timeout` 前端派生，**不计入**报文字数、字节、速率、吞吐；导出日志**包含**系统事件行。
4. 原型 `seedEvents` / `seedSeries` / `samplePayloads` / 1.6s 随机定时器 / 假版本 v0.1.0 / 假地址一律不进入源码；无任务时显示空态引导新建。
5. 所有可见按钮必须可用；不可用控件禁用并注明原因（「需后端能力 / 需系统权限 / 需新增持久化字段」），或直接从界面移除。

### 0.4 Nuxt UI v4 组件化硬约束（PRD v1.1 第 3.4 / 6.1 / 7 / 9 节；用户约束优先级高于原型原生 HTML 结构）

> 视觉可贴近原型，但**实现必须组件化、可访问、可主题化**；原型里的原生 `<div>/<table>/<input>` 结构仅作视觉参考，**不作为实现结构**。

1. **根组件必须是 `UApp`**（`App.vue` 现有，保持）；toast / tooltip / overlay 统一由其容器渲染。
2. **语义色强制**：颜色用 `text-default` / `text-highlighted` / `text-muted` / `text-dimmed` / `bg-default` / `bg-elevated` / `bg-accented` / `border-muted` / `border-default` / `bg-primary/10` 等 Nuxt UI 语义 token，**不用裸 Tailwind 色板写死颜色**（如 `bg-gray-100`、`text-slate-500`）。唯一例外是深色报文控制台的受控 token（`--console-*`，见 `main.css`，属自定义渲染白名单）。
3. **图标统一 `i-lucide-*`**（`@iconify-json/lucide` 已在依赖）；不使用原型内联 `<symbol>` 图标或自绘 SVG 图标。
4. **组件优先级**：按 PRD 3.4 映射表，凡是 Nuxt UI 已有对应能力的（标签/菜单/折叠/输入/数字/开关/表格/弹窗/空态/toast/进度/tooltip/badge），一律用组件；组件 API 以 `node_modules/.nuxt-ui/ui/*.ts` 生成主题与运行时类型为准，不凭印象猜参数。
5. **自定义组件白名单（仅两类，需团队确认才可新增第三类）**：
   - **内联 SVG 折线图**（`ChartCard.vue`）：Nuxt UI 无图表能力。
   - **深色报文控制台逐行渲染**（`DataViewer.vue` 的控制台行区域）：需 RR 蓝 / LR 红 / 系统事件灰的高对比逐行控制，属于 PRD 6.1 明确豁免；其**工具栏控件仍须用 `UInput`/`UCheckbox`/`UBadge`/`UButton`**，仅"行渲染"本身自定义。
   - 除以上两类外，**不新增手写等价 HTML/CSS 组件**；空态、表格、分组头、开关、菜单等原型原生结构一律替换为 Nuxt UI 组件。
6. **可访问性与可主题化**：组件须键盘可达、焦点可见（`focus-visible` 由组件主题保证），不覆盖禁用组件的焦点样式；不写死像素色值，保持语义色随亮/暗主题切换。

---

## Part A：系统设计

### 1. 实现方案

#### 1.1 核心难点与对策

| 难点 | 说明 | 设计对策 |
| --- | --- | --- |
| 视图与任务两个正交维度 | 「切任务不切视图、切视图不切任务」，且高频数据渲染不能被切页打断 | `activeView` 与 `activeTabId` 均为 `appState` 顶层独立状态；五个视图面板用 `v-show` 常驻挂载（**不用 `v-if` 卸载**），`DataViewer` 的滚动位置、`UTabs` 子标签与图表序列不因切视图丢失 |
| 五视图导航落地且优先复用 Nuxt UI | 需要 rail + 顶部标签双入口、新建菜单、未读红点 | rail 用 `UTooltip + UButton`；顶部视图标签用 **`UTabs :content="false"`**（只要 tablist，不要它自带的 content panel），配合面板自行 `v-show`；`#list-trailing` 插槽放 `UDropdownMenu` 新建菜单；`#trailing` 插槽放未读 `UBadge` |
| 系统事件无独立 IPC 类型 | 只有 `relay://data|status|error|timeout` 四种事件，`RelayDataEvent` 无系统字段 | 在**唯一监听入口** `useRelayEvents` 中按 `(state, message)` 去重派生内存 `SystemEvent`，追加到 `systemEventsByTab[tabId]`；渲染时与 `RelayDataEvent` 合并按 `timestampMs` 排序；导出时复用同一时间线 |
| 图表真实派生且不引依赖 | 四图口径不同，其中两个无数据源 | 新增纯函数模块 `utils/chart.ts`（1 秒桶聚合）+ `appState` 任务级 `chartSeriesByTab`；`ChartCard.vue` 用**内联 SVG**（改写原型 `chartSVG`）渲染；内存图走 `UEmpty` 空态 |
| 高频事件下的统计开销 | 5000 条/任务缓冲，逐条 reduce 会卡 | 桶聚合在 `appendData` 内 **O(1)** 增量更新；统计卡与图表的 computed 只读桶序列（≤30 点），不遍历 5000 条事件；沿用 `dataRevision` + `requestAnimationFrame` 节流渲染 |
| 草稿与历史清空的持久化语义 | 草稿不能进配置；清空历史必须重启后仍为空 | 草稿存 `sendDraftsByTab[tabId]` 内存；清空单任务历史 = 过滤 `sendHistory` → `savePersistedConfig()`；设置中心「清空全部历史/日志」为 P1，若展示必须同样落盘 |
| 900×600 小窗口 | rail 56px + 任务树 + 主区 + 状态栏，图表 2×2 | rail `w-14`；任务树 `w-[220px] lg:w-72`；统计卡 `grid-cols-2 2xl:grid-cols-4`；图表 `grid-cols-1 2xl:grid-cols-2`；弹窗 `max-h-[88vh]` 内部滚动；主区 `min-w-0 overflow-x-hidden`；视图标签 `overflow-x-auto` 且 `+` 固定在 `flex-none` 插槽 |

#### 1.2 Nuxt UI v4 组件映射（优先复用，已核对 `node_modules/.nuxt-ui/ui/*.ts` 与 `@nuxt/ui@4.13.1` 运行时源码）

| 原型能力 / 需求 | 首选 Nuxt UI 组件 | 落地要点（以实际类型为准） |
| --- | --- | --- |
| 五视图标签、概览子标签 | `UTabs` | `items: {label, icon, value, badge?}[]`；`v-model` 绑字符串。主视图用 **`:content="false"`** 关闭自带面板，面板由父级 `v-show` 控制；概览子标签可用默认 content + `:unmount-on-hide="false"` 保留状态。`variant="link"` 更贴近原型的下划线高亮；`size="sm"`/`xs` 适配 900×600 |
| 新建菜单 TCP / UDP | `UDropdownMenu` | `items: [{label, icon, onSelect}]`；触发按钮放在 `UTabs` 的 `#list-trailing`；onSelect 调 `addTab(mode)` 后 `setActiveView("config")` |
| 任务树分组 | `UCollapsible`（或 `UAccordion`）；侧栏 categories 可用 `UNavigationMenu orientation="vertical"` | 组头 `v-model:open`，组内任务项自绘（状态点 + 地址 + 协议徽标）；分组折叠状态存会话级 `collapsedGroups` |
| 任务筛选 / 数据搜索 / 设置搜索 | `UInput`（`icon="i-lucide-filter"` / `i-lucide-search`） | `v-model` 直接绑 `appState.taskFilter` / `appState.dataSearch` / 会话级 `settingsSearch`；清除按钮 `UButton`，不手写 `.filter-input` / `.search-box` |
| 数字配置、开关 | `UInputNumber` + `UFormField`、`USwitch` / `UCheckbox` | `UInputNumber` 的 `modelValue: number \| null`，`min=0`；`UFormField` 提供 label/description/单位；既有 `UCheckbox` 逻辑保留，新增开关优先 `USwitch`，不手写 `.check` / `.switch` |
| 历史 / 连接详情表 | `UTable` | `columns` + `data`；单元格用 `cell` 插槽渲染方向色/时间；空态用 `empty` prop；不手写 `<table>` |
| 设置中心、帮助 | `UModal`（`scrollable`，`:ui="{ content: 'max-h-[88vh]' }"`）或 `USlideover`；左分类 `UNavigationMenu`，表单 `UForm` + `UFormField` | `v-model:open` 绑 `appState.settingsOpen` / `helpOpen`；`UApp` 已在根挂载，toast/tooltip/overlay 可用；弹窗内滚动用组件方案 |
| 空态 | `UEmpty` | 数据区、任务树、历史、无匹配、内存图统一用 `UEmpty`，不手写空态 div |
| 反馈 / 进度 / 提示 / 状态 / 快捷键 | `useToast()`、`UProgress`、`UTooltip`、`UBadge`、`defineShortcuts`（或 `UKbd` 仅展示已绑定键） | 错误 toast 沿用 `ErrorToast` 的 `lastError` watch；更新下载进度复用 `useUpdater.progress` + `UProgress`；状态徽标用语义色；**快捷键只展示实际绑定键位，未绑定不展示** |
| **自定义白名单 ① 图表 SVG** | 无对应 Nuxt UI 能力 → `ChartCard.vue` 内联 SVG + `UEmpty` 空态 | 改写原型 `chartSVG`，**不新增图表库** |
| **自定义白名单 ② 报文控制台逐行渲染** | 无对应能力 → `DataViewer.vue` 控制台行区域 | RR 蓝 / LR 红 / 系统事件灰逐行渲染；其工具栏控件仍用 `UInput`/`UCheckbox`/`UBadge`/`UButton`；**只有"行渲染"自定义** |

> 组件 API 一律以 `node_modules/.nuxt-ui/ui/*.ts` 生成主题与运行时 `defineProps` 为准；不要照抄原型自建控件。`components.d.ts` / `auto-imports.d.ts` 是生成器产物，**禁止手工编辑**，组件用起来后由 `vp dev/build` 自动补全。
> **除白名单两类外不新增手写等价 HTML/CSS 组件**；原型 `.rail` / `.add-menu` / `.group-head` / `.switch` / `.check` / `<table>` / `#toast` 等原生结构一律用上表组件替换。语义色 + `i-lucide-*` 图标 + `UApp` 根节点为强制规范。

#### 1.3 架构模式与分层

```
┌──────────────────────────────────────────────────────────────────────┐
│ View（Vue 3 <script setup>）                                          │
│  App > AppTopBar / ViewRail / TaskSidebar / RelayPanel(5 views)        │
│         StatusBar / ErrorToast / SettingsModal / HelpModal            │
│  UTabs · UDropdownMenu · UCollapsible · UTable · UModal · UEmpty ...   │
├──────────────────────────────────────────────────────────────────────┤
│ ViewModel（Pinia）                                                    │
│  appState：会话级 + 任务级内存状态、派生 computed、actions             │
│  settings：既有六字段（持久化快照来源）                                │
├──────────────────────────────────────────────────────────────────────┤
│ Model / 纯函数                                                        │
│  types/{relay,events,views}.ts · utils/{format,chart}.ts              │
│  useRelayEvents（唯一 listen + 系统事件派生）· useUpdater（不变）      │
├──────────────────────────── ━ IPC 边界（不变） ━ ─────────────────────┤
│ Tauri Commands（invoke） / Tauri Events（listen） / PersistedConfig    │
└──────────────────────────────────────────────────────────────────────┘
```

沿用 v1 的 MVVM + 事件推送模型；v2 是**前端增量**：只调整 View 层装配、ViewModel 内存状态与纯函数派生，IPC 层零改动。

---

### 2. 现状盘点（相对路径，按职责）

#### 2.1 可复用（保持接口 / 小幅调整即可）

| 文件 | 现状职责 | v2 处理 |
| --- | --- | --- |
| `src/main.ts` | Pinia + hash router + `@nuxt/ui/vue-plugin` + `UApp` 挂载 | **不动**（`UApp` 已在，toast/overlay 前提满足） |
| `src/stores/settings.ts` | 六个 `GlobalSettings` 字段、`snapshot()` / `hydrate()` | **不动**；`sendAreaVisible` 保留但不门控视图 |
| `src/types/relay.ts` | `TabMeta`/`TcpConfig`/`UdpConfig`/`RelayDataEvent`/`InstanceStatus`/`SendHistoryEntry`/`PersistedConfig` | **字段不动**；仅在 `types/views.ts` 新增内存类型，避免污染持久化模型 |
| `src/types/events.ts` | 事件名常量 + snake_case payload → 前端模型映射 | **不动**（不改 IPC payload） |
| `src/utils/ipc.ts` | `invokeCommand` 统一解包 `{code,data,message}` | **不动** |
| `src/utils/platform.ts` | `isDesktopRuntime()` / `isMacOS()` | **不动**；标题栏窗口控制继续复用 |
| `src/components/RenameTaskDialog.vue` | `UModal + UFormField + UInput` 重命名 | **复用**，调用方由 `TabBar` 迁到 `TaskSidebar`，双击任务项打开 |
| `src/components/TcpConfig.vue` / `src/components/UdpConfig.vue` | 平台/终端/本地端口表单、状态灯、hex/forward/timeout | **复用**，由配置视图装配；补「运行中切换协议需重建实例」守卫（P1，见 6.6/共享知识 11） |
| `src/components/StatusBar.vue` | 状态点 + 文案 + 平台/终端徽标 | **小幅改**：加每秒本地时钟；文案继续由 `InstanceStatus` 生成 |
| `src/components/ErrorToast.vue` | watch `lastError` → `useToast()` | **复用**；错误必须来自真实返回码 |
| `src/composables/useUpdater.ts` | 更新状态机 + channel localStorage | **不动**；设置中心「更新」分区直接接它，版本号用 `getVersion()` |
| `src/router/index.ts` / `src/assets/main.css` | 占位路由 / Tailwind + 语义 token + 控制台配色 | 路由**不动**；CSS **小幅改**：补图表 token、`UEmpty` 空态与 900×600 布局辅助类 |

#### 2.2 需要改造

| 文件 | 现状职责 | v2 改造要点 |
| --- | --- | --- |
| `src/App.vue` | 本地 `activeView=ref("config")`；`sendAreaVisible` watch 门控 send；装配顶栏/rail/sidebar/panel/status/toast | `activeView` 迁入 `appState` 并初值 `overview`；**删除 sendAreaVisible watch**；装配 `ViewRail`（v-model）、`TaskSidebar`、`RelayPanel`、常驻 `StatusBar`、浮层 `SettingsModal`/`HelpModal`；`useRelayEvents()` 与 `useStartupUpdateCheck()` 保持 |
| `src/components/AppTopBar.vue` | 标题 + `TabBar`（任务标签）+ `ToolBar` + 窗口控制；原型 chip 待清理 | 移除任务标签 `TabBar`（职责并入侧栏）；移除「布局重设计 · 交互原型」chip 与「设计说明」按钮；保留真实版本/更新状态与窗口控制；帮助/设置入口由 rail 承担，顶栏不重复 |
| `src/components/ViewRail.vue` | 48px，config/data（+条件 send）+ settings | 改 56px（`w-14`）；五视图入口 + 任务栏开关（中性高亮）+ 帮助 + 设置；`v-model` 绑 `appState.activeView`；`sendAreaVisible` 不再参与 |
| `src/components/TaskSidebar.vue` | 平铺任务列表、标题/协议筛选、重命名、关闭、保存参数 | 改「运行中 / 已停止」分组 + `UCollapsible` 折叠计数；筛选扩展到**任务名/平台或终端地址/协议**并自动展开分组；状态点复用 `statusDotClass` 语义；无数据 `UEmpty` 引导；宽度 `w-[220px] lg:w-72`；承接重命名与关闭；保留「保存参数」 |
| `src/components/TabBar.vue` | 顶部**任务标签**（重命名/关闭） | **职责改为视图标签**：`UTabs :content="false"`，五标签 + 未读红点 + `#list-trailing` 的 `UDropdownMenu`（TCP/UDP 新建）；任务标签能力全部移交 `TaskSidebar` |
| `src/components/RelayPanel.vue` | config/data/send 三页 + settings 视图 | 改为五视图容器：`UTabs`（视图标签，与 rail 同步）+ 五个 `v-show` 面板；`settings` 从视图改为 `UModal` 浮层；无任务显示 `UEmpty`；主区 `min-w-0 overflow-x-hidden` |
| `src/components/DataViewer.vue` | 搜索/自动滚动/hex/计数/清空/导出，RR/LR 显示 | 搜索改绑 `appState.dataSearch`；合并 `SystemEvent` 时间线（RR 蓝 / LR 红 / 系统事件灰）；条数字节徽标排除系统事件；导出包含系统事件；空态文案按 PRD；计数上限提示用 `MAX_DATA_PER_TAB=5000`；`dataRevision + rAF` 节流保留 |
| `src/components/SendPanel.vue` | 单一 `message` + 两个勾选 + 内联历史 | 双目标**独立草稿**（`sendDraftsByTab`）+ 独立勾选 + 「填入平台/填入终端」只填不发送 + 最近 4 条 `sendHistoryForActive`；校验失败 toast 不调 IPC |
| `src/components/SettingsPane.vue` | 内嵌视图形态的偏好设置 | **重构为 `SettingsModal.vue`**：`UModal` + 左 `UNavigationMenu` 七分区 + 右分组 `UCard`/`UForm`，搜索、分区徽标、`≤88vh` 滚动；旧文件删除或改为转发壳 |
| `src/stores/appState.ts` | 标签/状态/数据/历史/动作 | **只增不改**：保留全部既有导出与 `dataRevision` 递增语义（QA 用例依赖）；新增会话级与任务级内存状态、computed、actions（第 3 节） |
| `src/types/views.ts` | `MainView = config\|data\|send\|settings` | 扩为五视图；新增 `SystemEvent`/`ChartSeries`/`SendDrafts`/`OverviewSubTab` 等**纯内存类型** |
| `src/utils/format.ts` | hex/文本/时间/方向/字节格式化 | 新增 `formatUptime`、`formatRate`、`formatThroughput`、`formatSystemEventLine`；既有函数签名不动 |
| `src/components/ToolBar.vue` | 顶栏 TCP/UDP 段切 + 新建 + 更新 | 精简：协议切换与新建统一由 `+` 菜单/配置页承担，避免重复入口；保留更新入口（或并入设置中心「更新」分区，二者都真实可用） |

#### 2.3 新增

| 文件 | 职责 |
| --- | --- |
| `src/components/OverviewView.vue` | 概览页：标题/副标题/徽标、刷新、启停总控、四统计卡、子标签、活动/连接详情装配 |
| `src/components/ActivityCharts.vue` | 「活动」子标签下四图容器（2×2 → 单列）；内存图走 `UEmpty` 空态 |
| `src/components/ChartCard.vue` | **【自定义白名单①】** 单图卡片：内联 SVG 折线 + 图例 + 实时值 + 空态；无图表依赖（Nuxt UI 无图表能力） |
| `src/components/ConnectionDetailTable.vue` | 「连接详情」子标签：`UTable` 呈现真实配置 + 状态，状态列随 `InstanceStatus` 变化 |
| `src/components/HistoryView.vue` | 发送历史页：`UTable` 倒序 200 条 + 清空当前任务历史 + `UEmpty` 空态 |
| `src/components/SettingsModal.vue` | 设置中心浮层（替代 `SettingsPane` 视图形态）：`UModal`/`USlideover` + `UNavigationMenu` + `UForm`/`UFormField` + `UInput` 搜索 |
| `src/components/HelpModal.vue` | 使用帮助浮层（`UModal`），静态真实文案（按 PRD 口径改写） |
| `src/utils/chart.ts` | 1 秒桶纯函数：`bucketStartOf` / `upsertBucket` / `pruneBuckets` / `seriesToPoints` / `formatThroughput` 辅助 |

> **组件化职责约束（PRD v1.1）**：除 `ChartCard.vue`（白名单①：SVG 折线）与 `DataViewer.vue` 控制台**行渲染区**（白名单②）外，上表所有新增/改造组件的内部 UI 必须由 `@nuxt/ui` v4 组件构成，语义色 + `i-lucide-*` 图标 + `UApp` 根节点；不得手写等价 `<table>` / `<input>` / 开关 / 菜单 / 空态 / toast 等 HTML/CSS。

#### 2.4 明确不落地 / 清除

- 原型 `notesBtn`「布局设计说明」弹窗（U-62）与所有 `seed*` 数据 / 随机定时器：删除，不进入产品。
- 原型假版本号 `v0.1.0` / 假「已是最新版本」：改用 `getVersion()` 与真实 `updater_check` 结果。
- 原型设置项（语言/字体/开机启动/托盘/锁屏/防休眠/代理/主题/紧凑/自动重连/保留条数等）：禁用并标注原因或不展示。
- 顶栏任务标签（重命名/关闭）与 `sendAreaVisible` 门控逻辑：删除。

---

### 3. 数据结构与接口

#### 3.1 新增 TypeScript 类型草案（全部为**内存**类型，放在 `src/types/views.ts`）

```ts
// ===== 会话级视图枚举 =====
export type MainView = "overview" | "data" | "config" | "send" | "history";
export type OverviewSubTab = "activity" | "detail";

// ===== 系统事件（前端从 relay://status|error|timeout 派生） =====
export type SystemEventKind = "status" | "error" | "timeout";
export type SystemEventTone = "ok" | "off" | "warn";

export interface SystemEvent {
  /** 渲染/去重 id：`${tabId}-${seq}` */
  id: string;
  instanceId: string;
  /** 派生时刻（收到事件时的 Date.now()，毫秒） */
  timestampMs: number;
  kind: SystemEventKind;
  /** 动作文案，来自真实 state/message，不编造「连接成功」 */
  label: string;
  /** 平台 `IP:端口` / 本地 `:端口` / UDP 终端 `IP:端口`；取不到为 "—" */
  address: string;
  /** 结果词：连接 / 断开 / 监听 / 关闭 / 超时 / 异常 等 */
  result: string;
  /** 展示色：ok=绿、off=灰（断开/关闭）、warn=黄（异常/超时） */
  tone: SystemEventTone;
}

// ===== 1 秒桶与图表序列（按 tabId 隔离，重启即空） =====
export interface ChartBucket {
  /** floor(timestampMs / 1000) * 1000 */
  bucketStartMs: number;
  rr: number;
  lr: number;
  rrBytes: number;
  lrBytes: number;
  /** 每秒采样一次：0 | 1 | 2；状态未到达为 0 */
  connections: number;
  hasConnectionSample: boolean;
}

export interface ChartSeries {
  /** 最近 30 个 1 秒桶，FIFO（最多 30） */
  buckets: ChartBucket[];
  /** 连接数采样的节流时间戳，避免 status 高频重复事件刷点 */
  lastConnectionSampleMs: number;
  /** 内存占用：P0 恒为 null → UEmpty「暂无数据源 / 未采集」；P1 后端指标命令再扩展 */
  memorySamples: null;
}

// ===== 双目标草稿（按 tabId 存内存，不扩展 PersistedConfig） =====
export interface SendTargetDraft {
  checked: boolean;
  content: string;
}

export interface SendDrafts {
  platform: SendTargetDraft;
  terminal: SendTargetDraft;
  /** 原型「报文草稿」大文本框，仅用于填入，不进历史 */
  scratch: string;
}

export function createChartSeries(): ChartSeries {
  return { buckets: [], lastConnectionSampleMs: 0, memorySamples: null };
}

export function createSendDrafts(): SendDrafts {
  return {
    platform: { checked: false, content: "" },
    terminal: { checked: false, content: "" },
    scratch: "",
  };
}
```

> `RelayDataEvent`、`InstanceStatus`、`SendHistoryEntry`、`PersistedConfig`、`GlobalSettings` 一律**沿用 `types/relay.ts` 原样**。系统事件与数据事件在时间线里用联合类型 `TimelineEntry = ({ kind: "data" } & RelayDataEvent) | ({ kind: "system" } & SystemEvent)`，只在组件层构造，不改既有类型。

#### 3.2 类图（Mermaid；与本文内联一致，不覆盖既有 `docs/class-diagram.mermaid`）

```mermaid
classDiagram
    direction LR

    %% ===== 既有持久化模型（不变） =====
    class PersistedConfig {
        +version: number
        +tabs: TabMeta[]
        +activeTabId: string
        +global: GlobalSettings
        +sendHistory: SendHistoryEntry[]
    }
    class GlobalSettings {
        +hexDisplayDefault: boolean
        +forwardDefault: boolean
        +timeoutSeconds: number
        +autoScroll: boolean
        +sendAreaVisible: boolean
        +autoCheckUpdate: boolean
    }
    class TabMeta {
        +tabId: string
        +title: string
        +mode: RelayMode
        +tcpConfig: TcpConfig
        +udpConfig: UdpConfig
        +createdAt: number
    }
    class RelayDataEvent {
        +instanceId: string
        +direction: Direction
        +timestampMs: number
        +payload: number[]
        +textPreview: string
    }
    class InstanceStatus {
        +instanceId: string
        +state: ConnState
        +platformConnected: boolean
        +terminalConnected: boolean
        +message: string
    }
    class SendHistoryEntry {
        +instanceId: string
        +target: string
        +content: string
        +timestampMs: number
    }

    %% ===== v2 新增内存模型 =====
    class MainView {
        <<enumeration>>
        overview
        data
        config
        send
        history
    }
    class SystemEvent {
        +id: string
        +instanceId: string
        +timestampMs: number
        +kind: SystemEventKind
        +label: string
        +address: string
        +result: string
        +tone: SystemEventTone
    }
    class ChartSeries {
        +buckets: ChartBucket[]
        +lastConnectionSampleMs: number
        +memorySamples: null
    }
    class ChartBucket {
        +bucketStartMs: number
        +rr: number
        +lr: number
        +rrBytes: number
        +lrBytes: number
        +connections: number
        +hasConnectionSample: boolean
    }
    class SendDrafts {
        +platform: SendTargetDraft
        +terminal: SendTargetDraft
        +scratch: string
    }

    %% ===== Store =====
    class AppState {
        %% --- 既有（不删改） ---
        +tabs: TabMeta[]
        +activeTabId: string
        +instances: Record~string, InstanceStatus~
        +dataByTab: Record~string, RelayDataEvent[]~
        +sendHistory: SendHistoryEntry[]
        +lastError: AppError
        +limitExceeded: Record~string, number~
        +dataRevision: number
        +sendAreaVisible: computed~boolean~
        +activeTab: computed~TabMeta~
        +activeData: computed~RelayDataEvent[]~
        +sendHistoryForActive: computed~SendHistoryEntry[]~
        +appendData(evt: RelayDataEvent) void
        +clearData(tabId?: string) void
        +savePersistedConfig() Promise~boolean~
        %% --- 会话级新增（内存） ---
        +activeView: MainView
        +overviewSubTab: OverviewSubTab
        +sidebarCollapsed: boolean
        +taskFilter: string
        +dataSearch: string
        +settingsSearch: string
        +settingsOpen: boolean
        +helpOpen: boolean
        +showSystemEvents: boolean
        +collapsedGroups: string[]
        +unreadData: boolean
        %% --- 任务级新增（内存，按 tabId） ---
        +systemEventsByTab: Record~string, SystemEvent[]~
        +chartSeriesByTab: Record~string, ChartSeries~
        +startedAtByTab: Record~string, number~
        +frozenUptimeByTab: Record~string, number~
        +sendDraftsByTab: Record~string, SendDrafts~
        %% --- 新增 computed ---
        +activeSystemEvents: computed~SystemEvent[]~
        +activeTimeline: computed~TimelineEntry[]~
        +activeChartSeries: computed~ChartSeries~
        +activeUptime: computed~number~
        +activeConnCount: computed~number~
        +activeSendDraft: computed~SendDrafts~
        +runningTaskCount: computed~number~
        %% --- 新增 actions ---
        +setActiveView(view: MainView) void
        +setOverviewSubTab(tab: OverviewSubTab) void
        +toggleSidebar() void
        +setTaskFilter(value: string) void
        +setDataSearch(value: string) void
        +appendSystemEvent(evt: SystemEvent) void
        +applyStatusForMetrics(tabId: string, st: InstanceStatus) void
        +sampleConnections() void
        +tickCharts() void
        +updateDraft(tabId: string, target: string, patch: Partial~SendTargetDraft~) void
        +setScratch(tabId: string, text: string) void
        +clearSendHistoryForTab(tabId: string) Promise~boolean~
        +markDataRead() void
    }
    class SettingsStore {
        +hexDisplayDefault: boolean
        +forwardDefault: boolean
        +timeoutSeconds: number
        +autoScroll: boolean
        +sendAreaVisible: boolean
        +autoCheckUpdate: boolean
        +snapshot() GlobalSettings
        +hydrate(g: GlobalSettings) void
    }
    class UseRelayEvents {
        <<composable>>
        +listen() void
        +deriveSystemEvent(payload) SystemEvent
        +dedupe(tabId, key) boolean
    }
    class ChartUtils {
        <<module>>
        +bucketStartOf(ts) number
        +upsertBucket(series, ts) ChartBucket
        +pruneBuckets(series) void
        +seriesToPoints(buckets, key) number
    }

    %% ===== 关系 =====
    PersistedConfig "1" *-- "0..*" TabMeta
    PersistedConfig "1" *-- "1" GlobalSettings
    PersistedConfig "1" *-- "0..*" SendHistoryEntry
    TabMeta "1" *-- "1" RelayDataEvent : 逻辑关联(按 tabId)
    AppState "1" o-- "0..*" PersistedConfig : snapshot/hydrate
    AppState "1" o-- "0..*" RelayDataEvent : dataByTab
    AppState "1" o-- "0..*" SystemEvent : systemEventsByTab
    AppState "1" o-- "0..*" ChartSeries : chartSeriesByTab
    AppState "1" o-- "0..*" SendDrafts : sendDraftsByTab
    AppState "1" o-- "1" SettingsStore : 既有 sendAreaVisible provider
    ChartSeries "1" *-- "0..30" ChartBucket
    UseRelayEvents ..> AppState : appendData / appendSystemEvent
    UseRelayEvents ..> SystemEvent : 派生
    ChartUtils ..> ChartSeries : 聚合
    MainView <.. AppState : activeView
```

#### 3.3 `appState` 暴露的 computed / actions 增量（**只增不改**）

> **兼容性契约**：`qa_appState.spec.ts` 与 `appState.spec.ts` 依赖既有导出与 `dataRevision` 每条 +1 的语义。所有新增字段以「追加」方式加入 `return { ... }`，不重命名、不删除、不改变既有函数签名；只在其内部追加副作用。

**新增 computed**

| 名称 | 返回 | 说明 |
| --- | --- | --- |
| `activeSystemEvents` | `SystemEvent[]` | 当前任务系统事件，`slice()` 后按 `timestampMs` 排序 |
| `activeTimeline` | `TimelineEntry[]` | 数据事件 + 系统事件合并排序；`DataViewer` 与导出共用唯一口径 |
| `activeChartSeries` | `ChartSeries` | 当前任务图表序列；无任务时返回空序列常量 |
| `activeUptime` | `number \| null` | 运行中=`Date.now()-startedAt`；已停止且冻结过=冻结毫秒；从未运行=`null`（展示 `—`） |
| `activeConnCount` | `number` | `platformConnected + terminalConnected`，状态未到达为 `0`，上限 2 |
| `activeSendDraft` | `SendDrafts` | 当前任务草稿；无任务时返回空草稿常量 |
| `runningTaskCount` | `number` | 用于侧栏「N 个运行中」 |

**新增 actions**

| 名称 | 签名 | 说明 |
| --- | --- | --- |
| `setActiveView` / `setOverviewSubTab` | `(v: MainView)` / `(v: OverviewSubTab)` | rail 与视图标签共用入口；进入 data 时 `markDataRead()` |
| `toggleSidebar` / `setTaskFilter` / `setDataSearch` / `setSettingsSearch` | `()` / `(s: string)` / `(s: string)` / `(s: string)` | 会话级状态；筛选非空时侧栏分组自动展开（由组件读 `taskFilter` 决定）；设置搜索过滤 `UNavigationMenu` 导航项 |
| `appendSystemEvent` | `(evt: SystemEvent)` | 每任务上限 5000（与数据缓冲一致），`dataRevision += 1` 触发重绘 |
| `applyStatusForMetrics` | `(tabId: string, st: InstanceStatus)` | 首次进入 `CONNECTED/LISTENING/RUNNING` 记 `startedAtByTab`；转 `IDLE` 冻结并清起点；调用 `sampleConnections` |
| `sampleConnections` / `tickCharts` | `()` | 连接数每秒采样；`tickCharts` 每秒 prune 到最近 30 桶并补空桶（时钟由 `useRelayEvents` 的 1s interval 驱动） |
| `updateDraft` / `setScratch` | `(tabId, target, patch)` / `(tabId, text)` | 任务级草稿；`fill` 操作写 `content`，**不发送** |
| `clearSendHistoryForTab` | `(tabId) => Promise<boolean>` | 过滤 `sendHistory` 后 `savePersistedConfig()`；最近发送与历史页同源同步 |
| `clearAllSendHistory` / `clearAllData` | `() => Promise<boolean>` / `()` | P1 设置中心入口；必须真实生效，否则不展示入口 |
| `markDataRead` | `()` | 清 `unreadData` |

**既有 actions 的内部增量**

- `appendData(evt)`：在原有 push/裁剪/`dataRevision += 1` 之后，追加 `upsertBucket` 更新该任务 `rr/lr/rrBytes/lrBytes`，若 `activeView !== "data" && activeTabId === evt.instanceId` 则置 `unreadData = true`。**不改变返回值与 `dataRevision` 递增次数**。
- `clearData(tabId)`：额外清空该任务的 `systemEventsByTab` 与 `chartSeriesByTab`（保持「显示区/图表同源」），保留连接态、运行起点、草稿、发送历史。
- `removeTab(tabId)`：额外 delete 六个新 Map 的该任务键；若被删的是当前任务，会话级状态（视图/子标签/筛选/搜索）**保持不变**。
- `hydrate(config)`：重置所有内存状态到初始值（启动期调用，不影响持久化快照字段）。
- `snapshot()`：**不加入任何新字段**，QA 用例断言 `JSON.stringify(snapshot)` 不含 `payload`，同理也不得含草稿/系统事件/图表。

---

### 4. 时序与事件流

#### 4.1 ① relay 事件 → 系统事件派生 → 数据区 / 概览 / 图表

```mermaid
sequenceDiagram
    autonumber
    participant BE as Tauri EventSink(Rust, 不变)
    participant H as useRelayEvents(唯一 listen)
    participant S as appState(Pinia 内存)
    participant C as utils/chart(纯函数)
    participant V as DataViewer / OverviewView / ActivityCharts

    BE->>H: relay://data {instance_id,direction,timestamp_ms,payload}
    H->>S: appendData(mapDataEvent(payload))
    S->>S: dataByTab push + 5000 环形裁剪 + dataRevision+=1
    S->>C: upsertBucket(series, ts) → rr/lr +1, rrBytes/lrBytes += payload.length
    S->>S: activeView≠data 且属当前任务 → unreadData=true
    S-->>V: dataRevision 变化 → rAF 节流重绘

    BE->>H: relay://status {instance_id,state,platform_connected,terminal_connected,message}
    H->>S: updateStatus(mapInstanceStatus(payload))
    S->>S: applyStatusForMetrics：首入 CONNECTED/LISTENING/RUNNING 记 startedAt；IDLE 冻结时长
    H->>H: dedupe(状态) = key `${state}|${message}`，同键不追加
    alt state/message 变化
        H->>H: deriveSystemEvent：label 取真实 message，address 取当前任务配置(缺失为 —)
        H->>S: appendSystemEvent(SystemEvent{ok/warn/off})
        S-->>V: activeTimeline 合并排序后渲染（系统事件灰）
    end
    H->>S: sampleConnections()（并有 1s 节流）
    S->>C: 当前桶 connections = 两布尔量之和(0/1/2)

    BE->>H: relay://error / relay://timeout
    H->>S: pushError / markLimitExceeded / handleTimeout（既有链路不变）
    H->>H: dedupe(错误/超时) = key `${kind}|${message}`，1s 窗口内同键不追加
    H->>S: appendSystemEvent(SystemEvent{tone=warn/off})

    loop 每秒
        H->>S: tickCharts()
        S->>C: pruneBuckets 至最近 30 桶 + 补空桶(真实 0)
        S-->>V: 报表速率 / 连接数 / 网络吞吐刷新；内存图恒为 UEmpty 空态
    end
```

**要点**：`relay://status` 高频重复相同 `state+message` 只用于更新状态灯/连接采样，**不追加**系统事件；系统事件与数据事件都进 `activeTimeline`，字节统计只遍历数据事件。

#### 4.2 ② 视图切换与任务切换（两个正交维度）

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant R as ViewRail / UTabs(视图标签)
    participant T as TaskSidebar(任务树)
    participant S as appState
    participant V as RelayPanel(5 个 v-show 面板)

    Note over U,V: 切视图：只动 activeView，当前任务与全部任务级数据不变
    U->>R: 点击 rail 图标或视图标签（如 history）
    R->>S: setActiveView("history")
    S->>S: 若 view=history 不改 activeTabId；若 view=data 则 markDataRead()
    S-->>V: v-show 切换面板，其余面板保持挂载（DataViewer 滚动/缓冲不丢）

    Note over U,V: 切任务：只动 activeTabId，会话级状态全部保持
    U->>T: 点击任务项（如任务 B）
    T->>S: switchTab(tabIdB)
    S->>S: activeTabId=B；activeView / overviewSubTab / taskFilter / dataSearch / sidebarCollapsed 均不变
    S-->>V: activeData / activeSystemEvents / activeChartSeries / activeSendDraft 切换到 B
    Note right of S: 禁止显示上一任务的报文/草稿/历史；切回 A 时其数据仍在内存
```

#### 4.3 ③ 发送与历史清空

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant P as SendPanel / HistoryView
    participant S as appState
    participant I as invokeCommand(不变)
    participant CFG as usopp-config.txt

    U->>P: 勾选平台/终端、各自输入内容、点击「发送 1/2」
    P->>P: 校验：未勾选 或 内容为空 → pushError(4005) → toast，return
    P->>S: sendToPlatform(tabId, draft.platform.content) / sendToTerminal(...)
    S->>I: invoke send_to_platform / send_to_terminal(UTF-8 bytes)
    I-->>S: {code,data,message}
    alt code=0
        S->>S: appendSendHistory(target platform=LR / terminal=RR, 毫秒时间戳)
        S-->>P: 最近 4 条与历史页同步；草稿保留不清
    else code≠0
        S->>S: pushError(code, message) → ErrorToast 显示真实错误
    end

    U->>P: 在草稿框输入，点「填入平台 / 填入终端」
    P->>S: updateDraft(tabId, target, {content: scratch})
    S-->>P: toast「已填入，尚未发送」；不调用 IPC、不写历史

    U->>P: 历史页点「清空当前任务历史」
    P->>S: clearSendHistoryForTab(tabId)
    S->>S: sendHistory = filter(instanceId !== tabId)
    S->>I: invoke save_config(snapshot())
    I->>CFG: tmp + rename 原子写入
    S-->>P: 最近发送与历史页同为空，重启后仍为空
```

#### 4.4 ④ 设置变更与持久化

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant M as SettingsModal / HelpModal
    participant SS as settings store
    participant S as appState
    participant UP as useUpdater
    participant I as invokeCommand

    U->>M: rail 设置图标 → settingsOpen=true（会话级）
    M->>M: UNavigationMenu 切七分区；settingsSearch 过滤导航（会话级）
    U->>M: 改默认转发/默认 hex/默认超时/自动滚动/自动检查更新
    M->>SS: v-model 直接写既有六字段（即时生效）
    Note right of M: sendAreaVisible 作为兼容项展示但不再控制视图常驻
    U->>M: 点「保存参数」
    M->>S: savePersistedConfig()
    S->>I: invoke save_config({version,tabs,activeTabId,global,sendHistory})
    I-->>M: toast 真实结果（成功/错误码）

    U->>M: 更新分区「检查更新」
    M->>UP: checkForUpdate() → phase=checking/latest/available/error
    UP-->>M: 版本号来自 getVersion()，阶段文案来自真实状态机
    U->>M: 切更新渠道
    M->>UP: setChannel(next) → localStorage（不作为配置新字段）

    U->>M: 数据管理「恢复默认 / 清空全部历史 / 清空全部日志」(P1)
    alt 入口保留
        M->>SS: hydrate(createDefaultSettings()) 或 S.clearAllSendHistory()/clearAllData()
        M->>S: savePersistedConfig()（涉及持久化的操作必须落盘）
    else 能力不具备
        Note right of M: 入口不展示或禁用并标注「需后端能力」，禁止死按钮
    end
    U->>M: 关闭（X / 遮罩 / Esc）
    M->>S: settingsOpen=false；已改的会话级设置不丢失
```

---

### 5. 组件树与契约

#### 5.1 组件层级（`v-show` 保活是关键）

```
App.vue  (UApp 根容器，toast/tooltip/overlay 依赖)
├── AppTopBar.vue                 标题 / 版本 / 更新状态 / 真实窗口控制
├── div.flex.min-h-0.flex-1
│   ├── ViewRail.vue              56px：任务栏开关 + 五视图 + 帮助 + 设置
│   ├── TaskSidebar.vue           220–288px，可折叠：任务树（分组/筛选/重命名/关闭/保存）
│   │   └── RenameTaskDialog.vue  复用（双击任务项）
│   └── RelayPanel.vue            主区（min-w-0）
│       ├── UTabs :content=false  五视图标签 + 未读点 + UDropdownMenu(+)
│       ├── OverviewView.vue      v-show，常驻挂载
│       │   ├── 四张统计卡（UCard + 语义色）
│       │   ├── UTabs             子标签「活动 / 连接详情」（会话级）
│       │   ├── ActivityCharts.vue
│       │   │   └── ChartCard.vue ×4（内联 SVG；内存图 → UEmpty 空态）
│       │   └── ConnectionDetailTable.vue（UTable）
│       ├── DataViewer.vue        v-show，常驻挂载（滚动位置/缓冲不丢）
│       ├── TcpConfig / UdpConfig v-show（由 config 视图装配）
│       ├── SendPanel.vue         v-show，双目标草稿
│       └── HistoryView.vue       v-show，UTable 倒序 200 条
├── StatusBar.vue                 常驻状态栏 + 每秒时钟
├── ErrorToast.vue                watch lastError → useToast()
├── SettingsModal.vue             UModal，七分区 + 搜索 + ≤88vh 滚动
├── HelpModal.vue                 UModal，静态真实文案
```

> 五个视图面板与 `DataViewer` **一律 `v-show` 常驻**。若工程师改用 `UTabs` 默认 content 承载面板，必须显式 `:unmount-on-hide="false"`，否则切页会丢失高频缓冲与滚动状态。
> **组件化契约**：每个节点内的可见 UI 均由 `@nuxt/ui` v4 组件构成（标签 `UTabs`、菜单 `UDropdownMenu`、分组 `UCollapsible`/`UNavigationMenu`、输入 `UInput`/`UInputNumber`+`UFormField`、开关 `USwitch`/`UCheckbox`、表格 `UTable`、弹窗 `UModal`/`USlideover`+`UForm`、空态 `UEmpty`、反馈 `useToast()`、进度 `UProgress`、提示 `UTooltip`、状态 `UBadge`）；根节点 `UApp`、语义色、`i-lucide-*` 图标。仅 `ChartCard.vue`（SVG 折线）与 `DataViewer.vue` 控制台行渲染为白名单自定义，其余禁止手写等价 HTML/CSS。

#### 5.2 关键 props / emits / v-model 签名

| 组件 | props | emits / v-model | 说明 |
| --- | --- | --- | --- |
| `ViewRail` | — | `v-model`（`MainView`）、`toggle-sidebar`、`open-help`、`open-settings` | 任务栏开关独立 emit，不写 `activeView` |
| `TabBar`（视图标签） | `activeView: MainView`、`unreadData: boolean` | `update:activeView`、`create: [mode: RelayMode]` | 内部 `UTabs :content="false"` + `UDropdownMenu` |
| `TaskSidebar` | `collapsed: boolean` | `update:collapsed`、`switch: [tabId]`、`rename: [tabId]`、`close: [tabId]` | 也可直读 store；建议 props/emits 保持可测试 |
| `RelayPanel` | `activeView: MainView` | `update:activeView` | 与 rail 双向同步同一 store 值 |
| `OverviewView` | `tabId: string`（可选，默认读当前任务） | `refresh`、`toggle-run` | 刷新只重算前端派生，不发假请求 |
| `ChartCard` | `title: string`、`series: {label,color,values:number[]}[]`、`unit: string`、`max: number`、`empty?: string` | — | `values` 来自最近 30 桶；`empty` 非空时渲染 `UEmpty` |
| `DataViewer` | — | — | 搜索/自动滚动/hex 直接绑 store/settings；无对外 v-model |
| `SendPanel` | — | — | 草稿由 `activeSendDraft` 提供；发送走 store actions |
| `HistoryView` | — | `clear: [tabId]` | 使用 `sendHistoryForActive`，与最近发送同源 |
| `SettingsModal` | — | `v-model:open`（`appState.settingsOpen`） | 七分区、搜索、更新、数据管理 |
| `HelpModal` | — | `v-model:open`（`appState.helpOpen`） | 静态文案 |

#### 5.3 `DataViewer` 扩展细节（系统事件 + 颜色口径）

**统一时间线**：`activeTimeline` = `activeData`（映射 `kind:"data"`）+ `activeSystemEvents`（映射 `kind:"system"`）按 `timestampMs` 稳定排序；渲染再按会话级 `dataSearch` 过滤。

| 行类型 | 前缀 | 颜色 token（沿用 `main.css` 控制台 token） | 字节/条数计数 |
| --- | --- | --- | --- |
| RR（平台→终端） | `[RR::本地时间.毫秒]` | `--console-direction` 蓝（`console-hex` 用于 hex 正文） | 计入，`payload.length` |
| LR（终端→平台） | `[LR::本地时间.毫秒]` | `--console-direction` 红（新增 `.dir.lr`） | 计入，`payload.length` |
| 系统事件 | `[系统事件::本地时间.毫秒]` | `--console-muted` 灰；地址浅灰、结果按 tone 绿/灰/黄 | **不计入** |

- 搜索覆盖报文内容（hex/文本两种形态）、方向 `RR/LR`、系统事件 `label/result/address`；清空搜索恢复全量，条数/字节徽标随过滤结果同步。
- 会话级 `showSystemEvents`（设置中心 P1「显示连接事件」开关，默认 `true`）关闭时时间线过滤掉系统事件；该开关**不影响导出**（导出始终含系统事件，符合 U-31）。
- 图例与脚注：「RR 平台 → 终端 · LR 终端 → 平台 · 系统事件不计入字节 · 报文原文不截断 · 最多保留 5000 条」。
- 超限徽标沿用 `limitExceeded`，文案「超限提示 N 次（报文未截断）」。
- 导出：复用 `formatLogLine`，新增 `formatSystemEventLine(evt)` → `[系统事件::时间] {label} · {address} · {result}`；系统事件插回原时间位置，保持毫秒时间戳与方向。

---

### 6. 派生算法

#### 6.1 1 秒桶聚合（`utils/chart.ts` + `appendData`）

```ts
export const BUCKET_WINDOW_MS = 1000;
export const MAX_BUCKETS = 30;

export function bucketStartOf(ts: number): number {
  return Math.floor(ts / BUCKET_WINDOW_MS) * BUCKET_WINDOW_MS;
}

/** O(1) 更新：优先命中当前桶，乱序事件在既有桶中找到后原地累加。 */
export function upsertBucket(series: ChartSeries, ts: number, direction: "RR" | "LR", bytes: number): ChartBucket {
  const start = bucketStartOf(ts);
  let bucket = series.buckets[series.buckets.length - 1];
  if (!bucket || bucket.bucketStartMs < start) {
    bucket = { bucketStartMs: start, rr: 0, lr: 0, rrBytes: 0, lrBytes: 0, connections: 0, hasConnectionSample: false };
    series.buckets.push(bucket);
  } else if (bucket.bucketStartMs > start) {
    bucket = series.buckets.find((b) => b.bucketStartMs === start) ?? bucket; // 乱序兜底
  }
  if (direction === "RR") { bucket.rr += 1; bucket.rrBytes += bytes; }
  else { bucket.lr += 1; bucket.lrBytes += bytes; }
  return bucket;
}

/** 每秒调用：只保留最近 30 个整秒桶；缺失秒补真实 0 桶（不是假数据）。 */
export function pruneBuckets(series: ChartSeries, nowMs: number): void {
  const latest = bucketStartOf(nowMs);
  while (series.buckets.length > 0 && series.buckets[0].bucketStartMs < latest - (MAX_BUCKETS - 1) * 1000) {
    series.buckets.shift();
  }
  const last = series.buckets[series.buckets.length - 1];
  if (!last || last.bucketStartMs < latest) {
    series.buckets.push({ bucketStartMs: latest, rr: 0, lr: 0, rrBytes: 0, lrBytes: 0, connections: 0, hasConnectionSample: false });
  }
}
```

- **报文速率**：每桶 `rr / 1s`、`lr / 1s`（条/s），无事件桶为真实 0。
- **网络吞吐**：每桶 `rrBytes / 1s`、`lrBytes / 1s`，按 `formatByteCount` 自动 B/s → KB/s → MB/s；副标题固定「应用层转发吞吐（RR / LR）」。
- **连接数**：每秒采样一次 `Number(platformConnected) + Number(terminalConnected)` 写当前桶；`status` 高频事件用 `lastConnectionSampleMs` 节流到 1s 粒度；状态未到达为 0。
- **内存占用**：`memorySamples === null` → `ChartCard` 渲染 `UEmpty`「暂无数据源 / 未采集」，**不调用 SVG 绘制**。

#### 6.2 运行时间冻结

```ts
const ACTIVE_STATES = new Set(["CONNECTED", "LISTENING", "RUNNING"]);

function applyStatusForMetrics(tabId: string, st: InstanceStatus): void {
  if (ACTIVE_STATES.has(st.state)) {
    if (startedAtByTab[tabId] == null) startedAtByTab[tabId] = Date.now(); // 首次进入记起点
    frozenUptimeByTab[tabId] = 0;                                        // 重新运行清冻结
  } else if (st.state === "IDLE" || st.state === "ERROR" || st.state === "TIMEOUT") {
    const start = startedAtByTab[tabId];
    if (start != null) { frozenUptimeByTab[tabId] = Date.now() - start; startedAtByTab[tabId] = null; }
  }
}

// activeUptime：运行中 → now - start；已停止且冻结过 → frozen；从未运行 → null（显示 "—"）
```

- 时钟刷新由概览页本地 `setInterval`（1s）驱动 `nowTick`，`activeUptime` computed 读它；停止后立即冻结，不随墙钟继续走。
- 起点与冻结时长均为内存，重启归零；无起点显示 `—`，不显示假倒计时。

#### 6.3 字节统计与条数口径

- 统计卡「转发流量」与配置页「本任务累计」= `activeData.reduce((sum, e) => sum + e.payload.length, 0)`（全量事件，非仅最近 30 桶）。
- 数据区条数/字节徽标 = **过滤后**时间线中的**数据事件**数量与 `payload.length` 之和；系统事件既不计条数也不计字节。
- 收发报文 = 数据事件按 `direction` 分 RR/LR 计数；连接状态 x/2 = `activeConnCount`；连接事件数单独作为统计卡 hint 展示，不混入 RR/LR。

#### 6.4 系统事件去重规则

| 来源 | 去重 key | 窗口 | 说明 |
| --- | --- | --- | --- |
| `relay://status` | `${tabId}\|${state}\|${message}` | 无（持续相同一直抑制） | 高频重复同一状态不追加；`updateStatus` 与连接采样仍执行 |
| `relay://error` | `${tabId}\|error\|${message}` | 1s | 与既有 4007「同实例 1s 内提示去重」约定一致 |
| `relay://timeout` | `${tabId}\|timeout\|${message}` | 1s | 超时恢复后由新 status 清黄灯，再超时可重新追加 |

- 地址来源：平台 `platformIp:platformPort`、本地 `:localListenPort/:localPort`、UDP 终端 `terminalIp:terminalPort`，按事件 `message` 语义择一；取不到显示 `—`，**不编造连接成功**。
- 文案只用真实 `state/message` 映射（如「平台已连接」「终端已断开」「监听中」「UDP 已关闭」「连接态超时」），不写死原型「服务器套接字连接已经连接」。

#### 6.5 900×600 布局策略

| 区域 | 约束 | 实现 |
| --- | --- | --- |
| 标题栏 | 40–42px | `AppTopBar` 现有 `h-10` 保留；隐藏非必要 chip |
| rail | 56px 常驻 | `w-14`；图标 `size="sm"` + `UTooltip placement="right"` |
| 任务树 | ≤900px 时 220px | `w-[220px] lg:w-72`；会话级折叠到 0；列表 `overflow-y-auto` |
| 视图标签 | 可横向滚动且 `+` 始终可点 | `UTabs` list `overflow-x-auto`；`#list-trailing` 中 `UDropdownMenu` 用 `shrink-0` |
| 统计卡 | 2×2 | `grid-cols-2 2xl:grid-cols-4` |
| 图表 | 单列 | `grid-cols-1 2xl:grid-cols-2`；每卡 SVG `viewBox` 自适应宽度、`h-32` |
| 弹窗 | ≤88vh 可滚动 | `UModal scrollable :ui="{ content: 'max-h-[88vh] overflow-y-auto' }"`；左分类固定、右内容滚动 |
| 主区 | 无横向溢出 | `min-w-0 overflow-x-hidden`；报文 `break-all`；表格 `overflow-x-auto` 局部滚动 |

---

## Part B：任务分解

### 7. 依赖包

**无新增依赖**。沿用 `package.json` 现有：`@nuxt/ui@^4.0.0`（实际 4.13.1）、`tailwindcss@^4.1.0`、`vue@^3.5.13`、`pinia@^3.0.0`、`vue-router@^4.5.0`、`@tauri-apps/api@^2.9.0`、`@iconify-json/lucide@^1.2.0`、`vite-plus@^1.8.0`、`vitest@5.1.1`、`vue-tsc@^3.0.0`。图表用内联 SVG，图标用 `i-lucide-*`，不引第三方图表库/UI 库。

### 8. 任务列表（5 个任务，按依赖与实现顺序）

#### T01：应用外壳 + 状态/类型契约基线 —— P0

- **依赖**：无
- **源文件**（≥3）：`src/App.vue`、`src/types/views.ts`、`src/stores/appState.ts`、`src/utils/format.ts`、`src/utils/chart.ts`（新建）、`src/assets/main.css`
- **要点**：`activeView` 迁入 store 并改五视图初值 `overview`；删除 `sendAreaVisible` 门控 watch；落地第 3 节全部内存状态类型、`appState` computed/actions 增量（只增不改既有导出与 `dataRevision` 语义）；`ChartSeries`/`SendDrafts` 工厂函数；`chart.ts` 桶纯函数；`formatUptime/formatRate/formatThroughput/formatSystemEventLine`。
- **验收**：`vp check` / `vp test` 通过（尤其 `qa_appState.spec.ts`、`appState.spec.ts` 全绿）；`snapshot()` 不含任何新增内存字段；切任务/切视图的 store 层状态保持可通过单测断言；`App.vue` 根节点保持 `UApp`，`main.css` 语义色 token 与 `i-lucide-*` 图标规范就位。

#### T02：导航外壳与任务树 —— P0

- **依赖**：T01
- **源文件**（≥3）：`src/components/ViewRail.vue`、`src/components/TabBar.vue`、`src/components/TaskSidebar.vue`、`src/components/AppTopBar.vue`、`src/components/ToolBar.vue`、`src/components/RenameTaskDialog.vue`
- **要点**：rail 56px 五入口 + 任务栏中性开关 + 帮助/设置入口；`TabBar` 改 `UTabs :content="false"` 视图标签 + 未读点 + `UDropdownMenu` 新建 TCP/UDP（新建后跳 `config`）；任务树分组/折叠/地址筛选/状态点/双击重命名/关闭/保存参数；顶栏清理原型 chip 与任务标签；`+` 不预填假地址。
- **验收**：rail 与视图标签高亮同步；任务栏开关不影响 `activeView`；筛选支持名称/地址/协议并有清除与空态；900×600 下标签可滚且 `+` 可点；无任务时引导新建；**组件化**：视图标签由 `UTabs`、新建菜单由 `UDropdownMenu`、任务树分组由 `UCollapsible`/`UAccordion`/`UNavigationMenu`、筛选框由 `UInput`、状态点/协议徽标由 `UBadge`（语义色）实现，无手写 `.add-menu`/`.group-head`/原生 `<table>`；图标均 `i-lucide-*`。

#### T03：概览与真实图表 —— P0

- **依赖**：T01
- **源文件**（≥3）：`src/components/RelayPanel.vue`、`src/components/OverviewView.vue`（新建）、`src/components/ActivityCharts.vue`（新建）、`src/components/ChartCard.vue`（新建）、`src/components/ConnectionDetailTable.vue`（新建）
- **要点**：五视图 `v-show` 容器；概览标题/副标题/徽标（真实配置与状态）、刷新、按模式启停总控；四统计卡口径见 6.2/6.3；子标签「活动/连接详情」会话级；四图内联 SVG；内存图 `UEmpty`；连接详情 `UTable` 状态不写死。
- **验收**：无起点显示 `—`；报文速率/连接数/吞吐随真实事件与状态变化；内存图明确「暂无数据源 / 未采集」；2×2/单列响应式；切任务图表切到该任务序列且切视图不重置；**组件化**：子标签用 `UTabs`、四张统计卡用 `UCard`、连接详情表用 `UTable`（不手写 `<table>`）、内存空态用 `UEmpty`；**仅 `ChartCard.vue` 内联 SVG 折线属白名单①**，其余 UI 由 Nuxt UI 组件构成，颜色为语义色、图标 `i-lucide-*`。

#### T04：实时数据、系统事件与发送/历史 —— P0

- **依赖**：T01
- **源文件**（≥3）：`src/composables/useRelayEvents.ts`、`src/components/DataViewer.vue`、`src/components/SendPanel.vue`、`src/components/HistoryView.vue`（新建）、`src/types/views.ts`（`SystemEvent` 落地微调）
- **要点**：`useRelayEvents` 保持唯一 `listen` 入口，追加系统事件派生/去重与 1s 图表时钟；`DataViewer` 合并时间线、RR 蓝/LR 红/系统灰、搜索、`dataSearch` 会话级、导出含系统事件、字节排除系统事件；`SendPanel` 双目标独立草稿与「填入不发送」；`HistoryView` 200 条倒序 + 清空当前任务历史后落盘。
- **验收**：连接/断开/超时由真实状态变化产生且去重；系统事件不计字节；清空只清当前任务显示区且不影响连接/草稿/历史；草稿切任务独立、重启为空；清空历史重启后仍为空；导出含毫秒时间戳与方向；**组件化**：历史表用 `UTable`（不手写 `<table>`）、开关用 `USwitch`/`UCheckbox`（不手写 `.check`/`.switch`）、数字输入用 `UInputNumber`+`UFormField`、空态用 `UEmpty`、搜索用 `UInput`；**仅 `DataViewer.vue` 控制台行渲染属白名单②**（工具栏仍须 Nuxt UI 组件），i-lucide 图标 + 语义色。

#### T05：设置中心/帮助/状态栏与全局集成验收 —— P1

- **依赖**：T01、T02、T04
- **源文件**（≥3）：`src/components/SettingsModal.vue`（新建，替代 `SettingsPane.vue`）、`src/components/HelpModal.vue`（新建）、`src/components/StatusBar.vue`、`src/components/ErrorToast.vue`、`src/components/SettingsPane.vue`（删除或改转发壳）、`src/assets/main.css`
- **要点**：`UModal` 七分区 + 左分类 + 搜索 + 分区徽标 + `≤88vh` 滚动；六个真实设置项绑定 `settings`；更新分区接 `useUpdater`/`getVersion()`；数据管理 P1 入口必须真实生效否则不展示；帮助文案按 PRD 口径；状态栏加每秒时钟；全量走查 PRD 第 6 节 checklist、`vp check`/`vp test`/`vp build`、浏览器 dev 无 IPC 降级。
- **验收**：900×600 主区无横向溢出；弹窗可滚动；关闭弹窗不丢会话级设置；无死按钮；无原型假数据与随机定时器残留；所有 toast 对应真实操作结果；**组件化**：设置/帮助弹窗用 `UModal`（或 `USlideover`）+ `UNavigationMenu` + `UForm`/`UFormField`，设置搜索用 `UInput`，下载进度用 `UProgress`，快捷键用 `defineShortcuts` 实际绑定且只展示已绑定键（macOS ⌘ / 其它 Ctrl）；全量走查 PRD 6.1 组件化与语义色/图标三条 checklist：根节点 `UApp`、无裸 Tailwind 色板、图标 `i-lucide-*`、除白名单两类外无手写等价 HTML/CSS 组件、键盘可达且焦点可见。

> 分组原则：T01 基础设施/契约 → T02 导航层 → T03 概览层 → T04 数据/发送层 → T05 浮层与集成。T02/T03/T04 只依赖 T01，可并行推进；T05 收口。

### 9. 任务依赖图

```mermaid
graph TD
    T01["T01 应用外壳 + 状态/类型契约基线<br/>App.vue / views.ts / appState.ts / chart.ts"]
    T02["T02 导航外壳与任务树<br/>ViewRail / TabBar / TaskSidebar / AppTopBar"]
    T03["T03 概览与真实图表<br/>RelayPanel / OverviewView / ActivityCharts / ChartCard"]
    T04["T04 实时数据/系统事件/发送/历史<br/>useRelayEvents / DataViewer / SendPanel / HistoryView"]
    T05["T05 设置中心/帮助/状态栏与集成验收<br/>SettingsModal / HelpModal / StatusBar"]

    T01 --> T02
    T01 --> T03
    T01 --> T04
    T02 --> T05
    T04 --> T05

    classDef p0 fill:#dbeafe,stroke:#1d4ed8,stroke-width:2px,color:#0f172a;
    classDef p1 fill:#dcfce7,stroke:#15803d,stroke-width:2px,color:#0f172a;
    class T01,T02,T03,T04 p0;
    class T05 p1;
```

---

### 10. 共享知识 / 风险（工程师必读）

1. **API 响应格式不变**：所有 Command 返回 `{code, data, message}`，`code=0` 成功；前端统一走 `invokeCommand`，非 0 由 `ErrorToast` 呈现真实错误码/文案，禁止伪造成功。
2. **IPC 零改动**：不改命令名、事件名、payload、持久化字段。事件 payload 仍是 `snake_case`，命令参数仍是 `camelCase`（Rust `#[tauri::command]` 默认行为）；`useRelayEvents` 是唯一 `listen()` 入口，组件内禁止直接 `listen()`。
3. **持久化快照纯净**：`PersistedConfig` 仍为 `{version,tabs,activeTabId,global,sendHistory}`；`snapshot()` 不得含 `payload`/草稿/系统事件/图表/运行起点；既有 QA 用例会断言。
4. **Store 只增不改**：`dataRevision` 每条数据事件恰好 +1；`appendData` 的新副作用不得改变该计数；`removeTab`/`hydrate` 必须清理全部新 Map；`sendAreaVisible` computed provider 保留但不再门控视图。
5. **时间格式**：事件 `timestampMs` 为 Unix 毫秒；展示统一 `formatTimestamp` → `YYYY-MM-DD HH:mm:ss.SSS`；行格式 `[RR|LR|系统事件::时间] 内容`；RR=平台→终端、LR=终端→平台 固定不变。
6. **Nuxt UI 组件化硬约束（PRD v1.1，用户约束高于原型原生 HTML）**：根组件 `UApp`；优先 `UTabs`/`UDropdownMenu`/`UCollapsible`/`UAccordion`/`UNavigationMenu`/`UInput`/`UInputNumber`/`UFormField`/`USwitch`/`UCheckbox`/`UTable`/`UModal`/`USlideover`/`UForm`/`UEmpty`/`useToast()`/`UProgress`/`UTooltip`/`UBadge`；颜色只用语义色（`text-default`/`text-highlighted`/`text-muted`/`bg-default`/`bg-elevated`/`bg-accented`/`border-muted`…），**不写裸 Tailwind 色板**；图标统一 `i-lucide-*`。**自定义组件仅限白名单两类**：① `ChartCard.vue` 的 SVG 折线；② `DataViewer.vue` 控制台逐行渲染（工具栏仍用组件）。除这两类外**不新增手写等价 HTML/CSS 组件**，原型 `.rail`/`.add-menu`/`.group-head`/`.switch`/`.check`/`<table>`/`#toast` 等一律替换。`useToast` 沿用现有 `import { useToast } from "@nuxt/ui/composables"` 写法与自动导入均可，保持文件内风格一致。
6.1 `UTabs` 关键 API（已核对运行时源码）：`:content="false"` 只渲染 tablist（主视图用）；`#list-trailing` 放 `+` 菜单；`#trailing` 放未读徽标；`:unmount-on-hide="false"` 保留面板实例。`UModal` 用 `scrollable` + `:ui="{ content: 'max-h-[88vh]' }"`。`UDropdownMenu` 的 `items` 支持 `{label,icon,onSelect}`。组件须键盘可达、焦点可见，不覆盖禁用组件焦点样式；组件 API 以 `node_modules/.nuxt-ui/ui/*.ts` 生成主题与运行时类型为准，不凭印象猜参数。
7. **生成文件不要编辑**：`components.d.ts`、`auto-imports.d.ts`、`node_modules/.nuxt-ui/ui/*.ts`、`dist/` 均由工具生成；新增组件后由 `vp dev/build` 自动补全声明。不要手动补 `UTabs`/`UDropdownMenu` 等声明。
8. **工具链**：命令统一 `vp dev` / `vp check` / `vp test` / `vp build`（脚本已封装）；格式化用项目现有 oxfmt 配置（`.oxfmtignore`），提交前跑 `vp check`，不要混用 prettier 规则大改既有文件。
9. **浏览器 dev 无 Tauri IPC 的降级**：`invokeCommand` 在 `invoke` 失败时返回 `{code:5001}`；`useRelayEvents` 监听注册失败仅 `console.warn`（已有）；窗口控制在 `isDesktopRuntime()===false` 时不显示（`AppTopBar` 已有）；`getVersion()` 失败静默留空。浏览器预览下配置保存/发送会失败属预期，不要为「看起来能用」而造 mock 数据或假 toast。
10. **无死按钮**：不可用控件禁用并写明原因（需后端能力/系统权限/新持久化字段），或直接移除。设置中心 P1「清空全部历史 / 全部日志 / 恢复默认」若保留必须真实生效并保存；更新渠道用 localStorage（非配置字段）。
11. **运行中切协议**：P1 U-43——仅停止态允许切协议；切换必须 `dispose_instance` → `create_instance`（同 tabId、新 mode）并清理该任务内存状态，**禁止只改前端 `mode`** 造成前后端不一致。
12. **P1 后端项仅记录不实现**：`get_app_metrics`（内存占用）与扩展 `relay://status` payload 属 5.5 未来项；本轮内存图保持空态，不改 Rust。
13. **工作树纪律**：当前已有 Tiny RDM 布局的未提交改动，本次实现在其上增量改造；不要清理、不要 `git add`/`git commit`/回滚；不改动 `docs/01-prd.md`、`docs/02-architecture-and-plan.md`。
14. **主要风险与缓解**：
    - R1 `UTabs :content=false` + 自行 `v-show` 与 rail 双入口同步易出错 → 统一走 `setActiveView` 单一 action，单测覆盖。
    - R2 高频事件下系统事件派生刷屏 → 严格按 6.4 去重；1s 时钟统一在 `useRelayEvents` 驱动，`onUnmounted` 清理 interval。
    - R3 桶序列乱序/跨任务串扰 → `upsertBucket` 按 `bucketStartMs` 定位；所有 Map 以 `tabId` 为键，`removeTab` 全清理。
    - R4 900×600 溢出 → 每完成一个视图即在该尺寸下走查；表格/代码区局部滚动，主区 `min-w-0`。
    - R5 既有 QA 用例回归 → T01 完成后先跑 `vp test`，任何快照字段变化都视为破坏红线。

### 11. 待明确事项

无。PRD `docs/03-ui-v2-prd.md` 已给出全部决策（第 8 节明确「无」）；原型中演示数据按 PRD 第 4.9 / 5.1 / 5.4 节降级处理，本文已给出对应空态与禁用策略。

**一处由架构自行收敛的语义**（不改变 PRD 结论）：「清空当前任务显示区」同时清该任务的数据事件、系统事件与图表桶，使显示区与概览图表同源；不影响连接态、运行起点、草稿与发送历史。若产品希望图表保留历史桶，可在验收时提出，改动点仅限 `clearData` 一处。
