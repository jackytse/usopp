# USOPP 系统设计：Vue 真正上线（一次性切换 + 原型退役）

> 架构师：高见远（software-architect）
> 基线：`/Users/megadron/Projects/usopp`（Tauri v2 + Vue 3 + Nuxt UI v4 + Pinia + Vite+，pnpm，vitest）
> 输入：产品经理定稿 PRD「Vue 真正上线迁移」+ 主理人转达的**用户四项已拍板决策**（一次性切换 / 归档保留 / 保留浏览器预览 / 双轨检查立即退役）
> 性质：**接线 + 摘除**型迁移。Vue 组件树（App.vue + RelayPanel.vue + 20+ 组件）与 appState/settings store、IPC 层**已完整存在且经过测试**；本设计不重建 UI、不重写 IPC，只做「把 index.html 入口换成 Vue 挂载点 + 移除 prototypeBridge 运行时 + 补齐 bridge 独占的 3 项能力 + 退役双轨检查」。
> 硬约束：命令名 / 事件名 / payload / `PersistedConfig` 字段结构全不变；`usopp-config.txt` 可读；原型备份与冻结原型只归档、不删除、不改动。
> 配套图：`docs/sequence-diagram.mermaid`、`docs/class-diagram.mermaid`
> 历史文档：上一期「运行时快照」设计见 `docs/07-runtime-snapshot-design.md`（已归档，仅供历史参考；其涉及的 `check:prototype` / 双轨同步表述均为当时语境，已随 Vue 上线退役）。

---

## 0. 源码核查结论（设计的事实基础）

以下结论均来自对当前工作区的只读核查，是后续所有决策的依据：

| # | 事实 | 证据 | 对设计的影响 |
|---|---|---|---|
| 1 | `index.html` 是 2813 行 classic IIFE 原型，末尾**只有** `<script type="module" src="/src/prototypeBridge.ts">`，**无** `<div id="app">` | `index.html:2811-2813` | 必须替换入口 HTML 内容；Vite 默认入口就是根 `index.html`，无需改 tauri.conf 的 devUrl/frontendDist |
| 2 | `src/main.ts` 已有完整的 `createApp(App).use(pinia).use(router).use(ui).mount("#app")`，但**无人引用** | `src/main.ts:1-19` | 入口切换只需让 HTML 引它；Vue 组件树零改动 |
| 3 | 所有 Vue 组件**完全不引用** `window.__usopp` / `prototypeBridge` | 对 `src/components/**` 与 `src/App.vue` 的 grep 无任何命中 | 摘除 bridge **不会**造成 Vue 组件白屏；`__usopp*` 全局仅存在于 bridge 与测试 |
| 4 | Vue 侧已有 `useRelayEvents()`：全应用唯一事件监听（DATA/STATUS/ERROR）+ 唯一 1s 时钟（连接采样/桶裁剪/运行时间/状态拉取） | `src/composables/useRelayEvents.ts:15-150` | bridge 的事件转发与刷新职责在 Vue 侧**已有等价更优实现**，删除 bridge 不丢事件链 |
| 5 | `appState` 已覆盖 bridge 调用的**全部**核心 action（增删 tab/配置/收发/清空/history/rename/export/save/hydrate/snapshot/运行时快照） | `src/stores/appState.ts` 全文 + `prototypeBridge.ts:1208-1387` 逐 action 对照 | IPC 层与 store 无需为 Vue 重写，零回退风险主要集中在 bridge 独占的 3 项能力（见 #6） |
| 6 | bridge 独有、Vue 侧**目前缺失**的能力共 3 项：①`get_memory_usage` 每秒采样写 `task.charts.mem`（后端命令真实存在：`commands.rs:221`、`lib.rs:203`）；②退出应用二次确认（`onCloseRequested` 拦截 + 弹窗）；③设置弹窗打开时 ⌘W/Ctrl+W 只关弹窗 | `prototypeBridge.ts:896-923/205-379/385-399`；`ActivityCharts.vue:44-56` 显示内存图真实模式为空态且文案称"后端无系统指标命令"（错误） | **P0/P1 必补**，否则真实桌面端内存图、退出确认、快捷键功能回退。补齐落在 `appState`/新建 composable，不写回 bridge |
| 7 | **CI 从未调用** `check:prototype*`：`ci/test.sh` 只有 build/check/test/cargo test 四步；`.cnb.yml` 全文无 `prototype` 字样；两脚本仅在 `package.json:12-13` 声明 | `ci/test.sh:21-38`、`.cnb.yml` 全文、`package.json:12-13` | 「CI 同步移除门禁」的实际动作是**删 package.json 两条 script + 归档脚本文件**，CI 脚本无需实质改动（建议加一行退役注释以免后人误接线） |
| 8 | 备份 `index.html.bak-2026-12-04` 与冻结原型 `docs/prototype/usopp-layout-prototype.html` 均非 Vite 入口候选（Vite 只认根 `index.html`，`.bak`/`docs/` 下文件不参与） | Vite 约定 + `vite.config.ts` 无自定义 `build.rollupOptions.input` | 归档文件不会干扰构建，也不必加入 `.gitignore`（保留可追溯） |
| 9 | 浏览器预览（非 Tauri）演示模式**已完整存在**：`appState.setDemoMode` + `demoData.ts`（6 任务）+ `AppTopBar` 的"演示模式"按钮 | `appState.ts:429-452`、`demoData.ts:173-311`、`AppTopBar.vue:88-90/126-143` | 用户决策 3「保留浏览器预览」的开关键已具备；只需在入口切换后验证 + 明确非 Tauri 的演示入口引导 |
| 10 | 当前测试约 34 files / 292 tests，其中约 10 个 spec 直接 import bridge 并 mock `window.__usopp*`（如 `qa_exit_persistence.spec.ts`、`bridgeAutoRefresh.spec.ts`） | `src/__tests__/*.spec.ts` | bridge 归档后这些测试会失效：需**保留源文件不物理删除**（满足归档决策），用 `vitest.config.ts` 的 `exclude` 排除 bridge 相关 spec，并新增 Vue 侧等价测试恢复**被排除 spec 的真实行为覆盖**（实施结果：26 files / 181 tests，零覆盖缺口；原「≥290」为迁移前的数字目标，原型镜像类断言随原型归档已失效，不应为凑数重写） |

---

## Part A：系统设计

### 1. 实现方案与框架选型

#### 1.1 核心技术难点与总体思路

迁移的本质不是"写 Vue"，而是"**把一个已经写完并测试过的 Vue 应用，从幕后推到前台，同时让原来的原型运行时安静退场**"。难点有四：

1. **入口原子切换 + 回退安全**：一次性切换（用户决策 1）意味着没有双轨开关兜底，必须保证切换后 `dist` 里既有 Vue 的 `createApp`、又不残留 bridge/原型的执行路径；回退只能靠已备份的 `index.html.bak-2026-12-04`。因此入口切换应是**一次提交内可整体 revert 的最小改动**。
2. **原型与桥接的"归档但不删除"边界**：决策 2 要求保留文件但移出构建、不再维护双轨一致性。需要精确定义"哪些文件动、哪些只加退役标记"，尤其 `prototypeBridge.ts` 被 10 个测试引用，物理删除会造成大面积测试红灯。
3. **bridge 独占能力向 Vue 侧的无损迁移**：核查发现 3 项能力（内存采样、退出确认、设置弹窗快捷键）在 Vue 侧没有等价实现，且后端命令真实存在——这是唯一可能造成"功能回退"的技术缺口，必须补齐并加测试。
4. **测试与门禁体系的平滑退役**：迁移前 292 tests 中有相当比例是为原型/bridge 写的；双轨检查脚本立即退役。实施以应对"归档 spec + 新增 Vue spec"的组合保证**每个被排除 spec 的真实行为都有活跃测试覆盖、零覆盖缺口**为准，而非维持原数字（实施结果 26 files / 181 tests，QA 已补 1 处 displayValue 覆盖缺口）。

#### 1.2 框架与库选型（全部沿用，零新增依赖）

| 层面 | 选型 | 理由 |
|---|---|---|
| 构建 | Vite+（`vite-plus-core@8.3.8001`）+ `@vitejs/plugin-vue@6` | 现状即此；入口切换不改构建工具，只改 HTML 入口和 build 配置 |
| UI | Vue 3.5 + Nuxt UI v4 + Tailwind v4 | `App.vue` 用 `<UApp>`，20+ 组件全部基于 Nuxt UI 组件；无需重建 |
| 状态 | Pinia 3（`appState` + `settings`） | 已覆盖 bridge 的全部数据操作；bridge 本身也只是 store 的薄包装 |
| 路由 | vue-router 4（hash 模式，占位路由） | `main.ts` 已配置，仅作 Nuxt UI Vue 插件基础设施；Vue 视图切换由 `appState.activeView` 驱动，与路由无关 |
| 桌面 | Tauri v2（`@tauri-apps/api` / plugin-fs / process / updater） | `tauri.conf.json` 的 `devUrl=127.0.0.1:1420`、`frontendDist=../dist` **无需改动**，因为 Vite 默认入口仍是根 `index.html`，dev server 端口与产物目录都不变 |
| 测试 | vitest 5 + 纯 TS 契约测试 | 沿用；新增组件挂载测试仍用现有 vitest（node 环境，配合轻量 DOM stub，不引入 jsdom/测试库新依赖） |

**架构模式**：单页组件树 + 集中式 store（Pinia）+ 单一事件监听入口（composable `useRelayEvents`）。视图切换采用 `v-show` 常驻挂载（`RelayPanel.vue:59-103`），保证 DataViewer 滚动位置与图表序列不丢——这是 Vue 版已有的正确设计，迁移中不动。

#### 1.3 入口切换的精确步骤

**（A）`index.html` 内容替换（核心动作）**

- 用最小 Vue 入口 HTML **替换**根 `index.html` 的 2813 行原型内容：
  ```html
  <!DOCTYPE html>
  <html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Usopp · TCP/UDP 数据中转工具</title>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="/src/main.ts"></script>
  </body>
  </html>
  ```
- 原 2813 行原型 IIFE + bridge script **不删**：切换前已由用户备份为 `index.html.bak-2026-12-04`（SHA-256 一致），冻结副本在 `docs/prototype/usopp-layout-prototype.html`，两处即归档载体。
- **验收锚点**：`pnpm build` 后 `dist/index.html` 含 `<div id="app">` 与指向 `/assets/index-*.js` 的 module script；`dist/assets/*.js` 含 `createApp`；全 dist 无 `prototypeBridge`、`__usopp`、`__USOPP_WIRED`、`prototype` 字样。

**（B）`vite.config.ts` 调整**

- 删除 `adaptTitlebarForNativeControls()` 插件（第 52-80 行注册）：该插件专为原型 `.lights` 模拟圆点做桌面适配；Vue 版 `AppTopBar.vue:110-124` 已自带 `data-tauri-drag-region`、`macInset`（78px）、Windows 自定义窗口按钮，**功能已由组件覆盖**，保留插件只会注入无人使用的 `.lights` 样式。
- `build.minify: false`（第 110-116 行）**恢复为 Vite 默认（删除该行或设 `true`）**：原注释理由是"原型 HTML 逐字节透传"，该理由随原型退出构建而消失；恢复压缩可减小产物、加快 WebView 加载。
- 保留 `stableVersionedSourceModules()`、`resolve.alias @`、`server.host=127.0.0.1:1420`、`optimizeDeps.ignoreOutdatedRequests`——这些是 dev 稳定性修复，与原型无关。
- **注意**：`vue()` / `ui()` 插件必须保留，否则 Vue SFC 与 Nuxt UI 自动导入失效。

**（C）`tauri.conf.json`：无需改动**

- `devUrl` / `frontendDist` / `beforeDevCommand` / `beforeBuildCommand` 均指向 Vite 的默认入口与产物目录，入口 HTML 内容变化不影响这些路径。
- `titleBarStyle: Overlay` + `hiddenTitle: true` 与 Vue 版 `AppTopBar` 的原生按钮适配一致，保持不变。

**（D）构建生成物（非手工维护，但需纳入设计）**

- `auto-imports.d.ts`、`components.d.ts`、`tsconfig.app.tsbuildinfo`、`tsconfig.node.tsbuildinfo` 由 `pnpm check` / `pnpm build` 重新生成；入口切换后 Nuxt UI 组件自动导入集合**不应变化**（组件源码未动），工程师需在切换后确认这两个 d.ts 无异常丢失项。

#### 1.4 原型 / 桥接退役方案（逐文件边界）

| 对象 | 处置 | 理由 / 操作细节 |
|---|---|---|
| `index.html` | **替换**为 Vue 入口 | 见 1.3(A) |
| `index.html.bak-2026-12-04` | **原样保留**（不删除、不改动） | 用户已备份且校验一致；是唯一回退源。不加入构建（Vite 不认 `.bak`） |
| `docs/prototype/usopp-layout-prototype.html` | **原样保留**为冻结参考 | 决策 2；加一份归档说明（见 docs 更新任务），不再要求与任何文件同步 |
| `src/prototypeBridge.ts` | **保留源文件，移出构建** | ①决策 2「不物理删除」；②约 10 个 spec 直接 import 它，物理删除会导致测试红灯。操作：不再被任何入口引用（HTML 换掉后自动满足）；文件顶部加醒目的 `@deprecated 已归档` 注释块，说明"仅供历史测试引用，生产构建不打包"。**不做**"保留部分能力被 Vue 复用"——3 项独占能力在 Vue 侧重新实现（见 1.5），避免 Vue 依赖 bridge 导致藕断丝连 |
| `scripts/prototype-sync-check.mjs` | **保留但停用** | 决策 2/4；文件顶部加归档注释，不再被任何 script 调用 |
| `package.json` | **删除** `check:prototype` / `check:prototype:wired` 两条 script（第 12-13 行） | 决策 4「立即退役」；CI 本就未调用（核查 #7），删脚本即完成实质退役 |
| `ci/test.sh` | **仅加一行退役说明注释**（可选但推荐） | 明确"双轨检查已退役，不再接线"，防止后人误加门禁；不改变四步门禁顺序 |
| `.cnb.yml` | **无需改动** | 全文无 prototype 门禁（核查 #7）；不改 CI 拓扑，降低回归风险 |
| `src/__tests__/` 中 bridge 相关 spec | **保留文件 + 从 vitest 执行中排除** | 在 `vitest.config.ts` 的 `test.exclude` 增加这些 spec（约 10 个：bridgeRestoreSnapshot / bridgeAutoRefresh / listenOptimistic / asyncStatusRefresh / exportCancelled / configGridOptimistic / hexTogglePersistence / messageCounters / qa_exit_persistence / singleClock 等，以实际 import bridge 为准），文件本身归档保留。同步新增 Vue 侧等价测试（见任务 T04）恢复真实行为覆盖；数字目标以"零覆盖缺口"为准而非原 ≥290 |
| `src/__tests__/styleSync.spec.ts` | **一并排除或改写** | 该 spec 校验原型 CSS 与 Vue 样式/冻结原型同步（双轨一致性），随决策 4 应停用；保留文件加归档标记 |

#### 1.5 bridge 独占 3 项能力的 Vue 侧落地（关键，防功能回退）

**（1）内存占用采样（P0）**

- 现状：`ActivityCharts.vue:44-56` 的 `memorySamples = activeChartSeries.memorySamples ?? []`，真实模式下 store 从不写 `memorySamples`，图表永远空态，且文案错误声称"后端也无系统指标命令"。
- 后端事实：`commands.rs:221` 提供 `get_memory_usage` → `ApiResponse<f64>`（MB），已在 `lib.rs:203` 注册，命令名/payload 不变。
- 落地：在 `appState.ts` 新增 `sampleMemory(): Promise<void>`，调用 `invokeCommand<number>("get_memory_usage", {})`，`code===0` 且数值有限时把 MB 写入 `chartSeriesByTab[activeTabId].memorySamples`（复用 `MAX_BUCKETS` 裁剪，与 `tickCharts` 同口径）；demo 模式直接跳过。在 `useRelayEvents.ts` 的**唯一 1s 时钟**内调用（与 `refreshInstanceStatuses` 并列，`in-flight` 标记防重入），**不新增第二个定时器**。
- 修正 `ActivityCharts.vue` 内存卡的 subtitle / empty-description 文案（真实模式改为"进程内存 · 每秒采样"口径，采样失败仍显空态不编造数据）。
- 测试：新增 `src/__tests__/memorySampling.spec.ts`，断言命令名、入参为空、非有限值不写入、demo 模式不调用。

**（2）退出应用二次确认（P1）**

- 现状：bridge 的 `setupExitConfirmation()` 通过 `getCurrentWindow().onCloseRequested()` 拦截，弹自定义弹窗，默认聚焦"取消"，确认后放行、再次 close-requested 直接通过。Vue 侧 `AppTopBar.vue:80-86` 的 `closeWindow()` 直接 `appWindow.close()`（且窗口按钮点击会触发 close-requested，但无监听 → 不会弹确认）。
- 落地：新建 `src/composables/useExitConfirmation.ts`，封装 bridge `createExitConfirmDialog()` + `setupExitConfirmation()` 的等价逻辑（复用 Nuxt UI 的 `useConfirmDialog`/`UModal` 或项目既有 `UApp` toast 体系，**优先用 Nuxt UI 组件而非手写 DOM**，符合 Vue 范式）；在 `App.vue` 的 `setup` 中调用一次（应用级单例，早于用户操作）；仅 `isDesktopRuntime()` 且 Tauri 环境注册，浏览器预览不注入。
  - 交互契约不变：Esc / 取消 / 遮罩关闭 = 取消；破坏性操作默认聚焦"取消"；确认后 `getCurrentWindow().close()`；`exitConfirmed` 标志防递归。
  - `AppTopBar.closeWindow()` 保持直接 `appWindow.close()` 即可（它会触发 close-requested，被新 composable 拦截）——这样窗口按钮、系统关闭、⌘Q 走同一条确认路径。
- 测试：新增 `src/__tests__/exitConfirmation.spec.ts`，mock `onCloseRequested` 与弹窗组件，覆盖"取消不关闭 / 确认只关一次 / 二次事件放行 / 非 Tauri 不注册"。

**（3）设置弹窗打开时 ⌘W/Ctrl+W 只关弹窗（P2）**

- 落地：新建 `src/composables/useSettingsShortcuts.ts`（或并入 `useExitConfirmation.ts` 作为应用级键盘守卫），在捕获阶段拦截 `⌘/Ctrl+W`，仅当 `appState.settingsOpen` 为 true 时 `preventDefault + stopImmediatePropagation` 并置 `settingsOpen=false`；非 Tauri 不注册。
- 测试：在 `exitConfirmation.spec.ts` 或独立 spec 中覆盖。

#### 1.6 浏览器预览方案（决策 3）

- Vue 版演示模式已完整：`appState.setDemoMode(true)` 载入 `createDemoFixture()`（6 任务/2 运行中/图表/历史/草稿），所有 action 通过 `demoGuard` 本地模拟、不碰 IPC、不写盘（`appState.ts:429-452` + `qa_demo_mode.spec.ts` 已验证）。
- 入口开关：`AppTopBar.vue:126-143` 的"演示模式 ON/OFF"按钮（始终可见）。
- 入口切换后需验证/补齐的只有一点：**非 Tauri 环境下首屏不能白屏或只显示一个空 TCP 任务**。当前 `App.vue:26-33` 在 `onMounted` 调 `loadPersistedConfig()`，非 Tauri 时 `invokeCommand` 返回 5001 → `pushError`，随后 `addTab("TCP")` 建空任务。建议：在 `App.vue` 的 `onMounted` 中检测 `isDesktopRuntime()`，非桌面且无配置时自动调用 `appState.setDemoMode(true)`（或至少把演示按钮做成首屏引导），使用户打开浏览器 dev server 即刻看到完整示例数据——这与原型"模拟数据开关"等价且更自然。**注意**：自动进入 demo 必须只在非 Tauri 生效，桌面端默认真实模式不变（红线）。

---

### 2. 文件清单（相对路径）

**新增（5 个）**

| 路径 | 用途 |
|---|---|
| `src/composables/useExitConfirmation.ts` | 应用级退出确认（bridge 能力迁移） |
| `src/composables/useSettingsShortcuts.ts` | 设置弹窗 ⌘W/Ctrl+W 守卫（bridge 能力迁移） |
| `src/__tests__/memorySampling.spec.ts` | 内存采样契约测试 |
| `src/__tests__/exitConfirmation.spec.ts` | 退出确认 / 快捷键测试 |
| `src/__tests__/vueEntry.spec.ts` | 入口接线静态契约测试（见 T05） |

**修改（13 个）**

| 路径 | 改动摘要 |
|---|---|
| `index.html` | 2813 行原型 → 最小 Vue 入口（`#app` + `/src/main.ts`） |
| `vite.config.ts` | 删 `adaptTitlebarForNativeControls` 插件；`build.minify` 恢复默认 |
| `package.json` | 删 `check:prototype` / `check:prototype:wired` 两条 script |
| `vitest.config.ts` | `test.exclude` 增加 bridge 相关 spec + styleSync |
| `src/stores/appState.ts` | 新增 `sampleMemory()`；导出到 store 返回对象 |
| `src/composables/useRelayEvents.ts` | 唯一 1s 时钟内调用 `appState.sampleMemory()`（in-flight 防重入） |
| `src/components/ActivityCharts.vue` | 修正内存卡文案；真实模式采样口径 |
| `src/App.vue` | 挂载 `useExitConfirmation()` / `useSettingsShortcuts()`；非 Tauri 引导演示模式 |
| `src/components/SettingsModal.vue` | 快捷键与设置弹窗状态联动（若 composable 需要显式接 `settingsOpen`） |
| `src/prototypeBridge.ts` | 顶部加 `@deprecated 已归档` 注释（不改逻辑，不物理删除） |
| `scripts/prototype-sync-check.mjs` | 顶部加归档停用注释 |
| `ci/test.sh` | 加一行"双轨检查已退役"说明注释（不改门禁步骤） |
| `docs/system_design.md` / `docs/sequence-diagram.mermaid` / `docs/class-diagram.mermaid` | 本设计文档与配套图（覆盖旧版运行时快照设计文档） |

**删除（0 个）**：遵循决策 2，任何文件都不物理删除（含 `.bak`、冻结原型、bridge 源文件、旧 spec）。

---

### 3. 数据结构与接口

**几乎无需新增数据结构**。`PersistedConfig`、`GlobalSettings`、命令名/事件名/payload 全部保持原样（红线）。仅有两处最小新增：

```ts
// appState.ts：仅内存派生，不进入 PersistedConfig / snapshot()
async function sampleMemory(): Promise<void>

// chartSeriesByTab[tabId].memorySamples: number[] | null  —— 字段已存在，
// 真实模式由 sampleMemory 写入（此前仅 demo fixture 写入），不新增字段
```

`useExitConfirmation` / `useSettingsShortcuts` 为纯 UI 行为 composable，无数据模型。

**类关系图**（Mermaid classDiagram，完整版见 `docs/class-diagram.mermaid`）：

```mermaid
classDiagram
    direction LR
    class MainTS {
        +createApp(App)
        +createPinia()
        +createRouter(hash)
        +use(ui)
        +mount("#app")
    }
    class AppVue {
        +activeView: ComputedRef~MainView~
        +onMounted(): loadConfig / demo guide
    }
    class UseRelayEvents {
        +register(): listen DATA/STATUS/ERROR
        +clock1s(): sampleConnections / tickCharts / sampleMemory / refreshStatuses
    }
    class UseExitConfirmation {
        +onCloseRequested(handler)
        +openDialog() / confirm() / cancel()
    }
    class UseSettingsShortcuts {
        +onKeydown(e): close settings on Ctrl+W
    }
    class AppState {
        +tabs / activeTabId / instances / chartSeriesByTab
        +demoMode / setDemoMode(enabled)
        +loadPersistedConfig() / savePersistedConfig()
        +snapshot() / hydrate(cfg)
        +sampleMemory()  «new»
        +...全部既有 action 不变
    }
    class SettingsStore {
        +autoScroll / hexDisplayDefault / forwardDefault
        +snapshot() / hydrate(s)
    }
    class IPC {
        +invokeCommand(cmd, args)
        +listen(event, cb)
    }
    class PrototypeBridge {
        <<archived>> 不打包
    }

    MainTS --> AppVue : mounts
    AppVue --> UseRelayEvents : uses
    AppVue --> UseExitConfirmation : uses
    AppVue --> UseSettingsShortcuts : uses
    AppVue --> AppState : reads/writes
    UseRelayEvents --> AppState : updates via actions
    UseRelayEvents --> IPC : listen/unlisten
    AppState --> IPC : invokeCommand
    AppState --> SettingsStore : defaults
    PrototypeBridge ..> AppState : 仅历史测试引用
```

---

### 4. 程序调用流程

完整时序图见 `docs/sequence-diagram.mermaid`。主链路摘要：

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser/WebView
    participant H as index.html
    participant M as main.ts
    participant A as App.vue
    participant E as useRelayEvents
    participant S as appState (Pinia)
    participant I as utils/ipc.ts
    participant R as Tauri Rust Commands

    B->>H: GET / (dev 1420 或 frontendDist)
    H->>M: <script type=module src=/src/main.ts>
    M->>M: createApp/pinia/router/ui
    M->>A: mount("#app") → App.vue 渲染组件树
    A->>E: setup → onMounted register listeners
    E->>I: listen(relay://data/status/error)
    A->>S: loadPersistedConfig()
    S->>I: invokeCommand("load_config")
    I->>R: invoke("load_config")
    R-->>I: {code:0,data:PersistedConfig}
    I-->>S: hydrate(cfg) + settings.hydrate(global)
    A->>S: if tabs empty → addTab("TCP")
    A->>A: useExitConfirmation() / useSettingsShortcuts()
    Note over A: 非 Tauri → setDemoMode(true) 引导预览

    loop 唯一 1s 时钟 (useRelayEvents)
        E->>S: sampleConnections() / tickCharts()
        E->>S: sampleMemory() → invokeCommand("get_memory_usage")
        S->>I: invokeCommand("get_memory_usage", {})
        I->>R: invoke
        R-->>S: ApiResponse~f64 MB~ → chartSeries.memorySamples
        E->>S: refreshInstanceStatuses() (仅真实模式 & 有运行任务)
    end

    R-->>E: relay://data/status/error push
    E->>S: appendData / updateStatus / pushError → 状态派生
    S-->>A: reactive 更新 → 五视图 v-show 内容刷新

    Note over A,S: 用户操作（以 connect 为例）
    A->>S: startTcp(tabId, cfg)
    S->>I: invokeCommand("tcp_connect", {instanceId, cfg})
    I->>R: invoke → 后端转发链路
    S->>S: savePersistedConfig() → invokeCommand("save_config")
    R-->>E: status 事件 → updateStatus → UI 刷新

    Note over B,A: 关闭窗口
    B->>A: close-requested
    A->>A: useExitConfirmation 拦截 → 弹窗 → 确认后 getCurrentWindow().close()
```

---

### 5. Anything UNCLEAR（待明确事项）

1. **非 Tauri 首屏是否自动进演示模式**：设计建议"非桌面环境自动 `setDemoMode(true)`"；若用户更希望默认空配置 + 手动点按钮（更贴近原型"模拟数据开关"的心智），请主理人拍板。两种都不违反红线，差异只在首屏体验。
2. **bridge 回归 spec 的排除清单**：需在实施时以"实际 import prototypeBridge / 断言 `__usopp*`"为准精确列举（本设计给出约 10 个候选）；若 QA 希望保留其中纯 store 逻辑的用例（可脱离 bridge 运行），也可改为改写而非排除——由工程师与 QA 在现场商定，以保证被排除行为的覆盖不丢失为准（实施结果 181 tests、零覆盖缺口）。
3. **`docs/system_design.md` 旧版内容处置**（已落实）：上一期「运行时快照」设计已由主理人从 git 恢复并保留为 `docs/07-runtime-snapshot-design.md`（属于文档归档，不计入 5 个新增文件预算），本 `system_design.md` 已覆盖为 Vue 上线设计；旧文档仅供历史参考，其中的 `check:prototype` / 双轨同步表述均已随双轨检查退役而失效。
4. **退出确认 UI 风格**：bridge 用原型 CSS 手写弹窗；Vue 版建议用 Nuxt UI `UModal`。若要求像素级还原原型弹窗，需额外说明（当前 PRD 只要求"功能零回退"，未要求视觉一致）。

---

## Part B：任务分解

### 6. Required Packages

**无需新增任何第三方包**。全部沿用现有依赖：`vue@^3.5.13`、`pinia@^3.0.0`、`@nuxt/ui@^4.0.0`、`vue-router@^4.5.0`、`@tauri-apps/api@^2.9.0`、`vite`（vite-plus-core）、`vitest@5.1.1`、`typescript~5.9.3`、`vue-tsc@^3.0.0`。内存采样、退出确认、快捷键均用现有 API 实现；测试不引入 jsdom / testing-library。

### 7. 任务列表（按依赖顺序，共 5 个）

> 并行性：T02 与 T03 互不冲突、**可并行**（前者动构建/脚本/测试配置，后者动 store/composable/组件）；T01 必须先完成；T04 依赖 T03（补能力后补测试）；T05 收尾。

#### T01 — 入口切换与构建配置（P0，基础设施任务，无依赖）

- **源文件**：`index.html`（替换）、`vite.config.ts`（删插件 + 恢复 minify）、`package.json`（删 2 条 script）、`docs/sequence-diagram.mermaid` + `docs/class-diagram.mermaid`（本设计配套图落盘）
- **依赖**：无
- **实施步骤**：
  1. 备份确认：`shasum -a 256 index.html index.html.bak-2026-12-04` 一致，留存输出。
  2. 用 1.3(A) 的最小 HTML 替换 `index.html`。
  3. `vite.config.ts`：删除 `adaptTitlebarForNativeControls` 函数与注册；删除 `build.minify:false`（恢复默认压缩）。
  4. `package.json`：删除 `check:prototype`、`check:prototype:wired`。
  5. 跑 `pnpm build`，检查 `dist/index.html` 与 `dist/assets/*.js`。
- **验收点**：`dist/index.html` 含 `<div id="app">` 与 module script；`dist/assets/*.js` 含 `createApp`；全 `dist` grep 无 `prototypeBridge` / `__usopp` / `__USOPP_WIRED`；`pnpm dev` 浏览器打开无白屏（首屏可有空任务，演示引导由 T03 完善）；`tauri.conf.json` 未改动。

#### T02 — 原型/桥接退役与 CI 对齐（P1，可与 T03 并行）

- **源文件**：`src/prototypeBridge.ts`（加归档注释）、`scripts/prototype-sync-check.mjs`（加归档注释）、`ci/test.sh`（退役说明注释）、`vitest.config.ts`（exclude bridge spec）、`docs/prototype/README-archive.md`（新增归档说明，可并入文档任务）
- **依赖**：T01
- **实施步骤**：按 1.4 表格逐项处置；用 grep 精确列出 import bridge 的 spec 写入 `test.exclude`；`styleSync.spec.ts` 一并排除。
- **验收点**：`pnpm test` 不含被排除的 bridge spec 且无失败；`pnpm check:prototype` 命令已不存在（执行报 command not found 即符合预期）；CI 四步门禁仍能跑通（T05 统一验证）；桥接文件保留且顶部有 `@deprecated` 标记；备份与冻结原型 SHA-256 与切换前一致。

#### T03 — bridge 独占能力补齐 + 浏览器预览（P1，可与 T02 并行）

- **源文件**：`src/stores/appState.ts`（`sampleMemory`）、`src/composables/useRelayEvents.ts`（时钟接线）、`src/components/ActivityCharts.vue`（文案）、`src/composables/useExitConfirmation.ts`（新增）、`src/composables/useSettingsShortcuts.ts`（新增）、`src/App.vue`（挂载两个 composable + 非 Tauri 演示引导）
- **依赖**：T01
- **实施步骤**：按 1.5 + 1.6 实现三项能力与预览引导；严格复用既有 1s 时钟，不新增 `setInterval`。
- **验收点**：真实桌面端内存图每秒采样（命令名 `get_memory_usage`、入参 `{}` 不变）；demo 模式不调用该命令；关闭窗口弹二次确认且取消不退出、确认仅关一次；设置弹窗打开时 ⌘W 只关弹窗；浏览器 dev server 首屏可见示例数据（或按待明确事项 1 的决策）；`PersistedConfig.snapshot()` 五字段不变。

#### T04 — Vue 侧测试补齐与功能零回退核对（P1，依赖 T03）

- **源文件**：`src/__tests__/vueEntry.spec.ts`、`src/__tests__/memorySampling.spec.ts`、`src/__tests__/exitConfirmation.spec.ts`（均新增）、`src/__tests__/qa_ui_v2.spec.ts`（补充入口断言，如需）
- **依赖**：T01、T03
- **实施步骤**：
  1. `vueEntry.spec.ts`：静态读取 `index.html` / `vite.config.ts` / `dist` 产物，断言入口含 `#app` + `/src/main.ts`、无 bridge 引用、build 未强制 `minify:false`。
  2. `memorySampling.spec.ts`、`exitConfirmation.spec.ts`：按 1.5 测试点编写。
  3. 按 PRD 10 项视图清单逐项做人工/契约核对（顶栏/rail/标签栏、概览+图表+连接表、实时数据+解析、TCP/UDP 配置、任务侧栏+重命名、手动发送、历史、设置、帮助、状态栏+错误提示），记录核对表。
- **验收点**：`pnpm test` 全绿且**被排除 spec 的真实行为均有活跃测试覆盖、零覆盖缺口**（实施结果 26 files / 181 tests；排除的是随原型归档失效的镜像类断言，不为凑数重写）；10 项功能核对表无回退项；命令名/事件名/payload 未变（grep 对比 `invokeCommand` 调用点清单）。

#### T05 — 文档更新、备份校验与 CI 全绿收尾（P2，依赖 T02、T04）

- **源文件**：`docs/system_design.md`（本文件定稿）、`docs/sequence-diagram.mermaid`、`docs/class-diagram.mermaid`、`docs/prototype/README-archive.md`、`ci/test.sh`（最终确认）、`docs/01-prd.md` 等涉及"原型是唯一 SSOT"表述的文档（清理过时文案）
- **依赖**：T02、T04
- **实施步骤**：落盘三份设计文档；归档说明写明"原型与 bridge 仅供回退/参考，不再维护双轨一致性"；清理过时注释（如 vite.config 里残留的原型 SSOT 表述、ActivityCharts 错误文案已由 T03 处理）；最终跑全套门禁。
- **验收点**：`pnpm build` + `pnpm check` + `pnpm test` + `vue-tsc` + `cargo test` 全绿，CI 健康；`index.html.bak` 与冻结原型 SHA-256 仍与切换前一致；10 项验收标准逐条打勾。

### 8. Shared Knowledge（跨文件约定）

- **入口唯一性**：生产构建入口只有根 `index.html`（`#app` + `/src/main.ts`）；`index.html.bak-*` 与 `docs/prototype/*.html` 永不是入口、永不参与构建。
- **红线**：`PersistedConfig` 五字段（`version/tabs/activeTabId/global/sendHistory`）、`GlobalSettings` 五字段、所有 Tauri 命令名/事件名/payload、`usopp-config.txt` 读写语义——一律不改；新增能力只写内存派生字段（如 `memorySamples`），不进快照。
- **事件监听唯一入口**：组件内禁止 `listen()`；所有后端事件经 `useRelayEvents.ts`；唯一 1s 时钟在该 composable 的 `onMounted`，新周期任务（如内存采样）必须挂进这个时钟，不得新开 `setInterval`。
- **demo 模式约定**：`appState.demoMode` 是唯一开关；开启时所有 action 走 `demoGuard` 本地模拟，不触碰 IPC、不写盘；`snapshot()` 永不携带 demo 字段；浏览器预览依赖此模式，桌面默认真实模式。
- **bridge 归档约定**：`src/prototypeBridge.ts` 及 bridge 相关 spec 保留但停用；任何生产代码不得 import bridge；`__usopp*` 全局对象不再由生产入口注入。
- **桌面适配**：标题栏拖拽/窗口按钮/macOS inset 由 `AppTopBar.vue` 负责；退出确认由 `useExitConfirmation.ts` 负责；两者都只在 `isDesktopRuntime()` 时注册，浏览器预览不受影响。
- **测试命名**：新增 spec 统一放 `src/__tests__/*.spec.ts`，沿用 `vi.mock("@tauri-apps/api/core")` 的纯 TS 契约测试风格，不引入 DOM 测试库。

### 9. Task Dependency Graph

```mermaid
graph LR
    T01[T01 入口切换与构建配置] --> T02[T02 原型/桥接退役 + CI 对齐]
    T01 --> T03[T03 bridge 能力补齐 + 浏览器预览]
    T03 --> T04[T04 测试补齐 + 功能零回退核对]
    T02 --> T05[T05 文档/备份校验/CI 全绿收尾]
    T04 --> T05
    T02 -.可并行.-> T03
```

**并行说明**：T02 与 T03 文件集合无交集（T02：构建/脚本/测试配置；T03：store/composable/组件），可由两名工程师并行实施；合并后统一跑 T04/T05 的全套门禁。若单人实施，按 T01 → T02 → T03 → T04 → T05 顺序即可。
