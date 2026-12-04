# USOPP 系统设计：设置页全功能实现（增量接线 + 原生能力）

> 架构师：高见远（software-architect）
> 输入：产品经理定稿「设置页全功能」增量 PRD + 主理人转达的已拍板决策
> 基线工作区：`C:/Users/Administrator/Projects/usopp`（Tauri v2 + 经典 IIFE `index.html` + `src/prototypeBridge.ts` 为真实桌面入口；Pinia store 仅预览/测试；pnpm + vitest + cargo test）
> 性质：**增量接线**，不换入口、不重写原型、不改命令名/事件名/持久化文件结构。
> 硬约束：`vite.config.ts` 现有未提交改动**原样保留**；Vitest 157 例 + Rust 32 单测 / 5 集成保持绿；不回退任何既有功能。
> 配套图：`docs/class-diagram.mermaid`、`docs/sequence-diagram.mermaid`（均已按本期设计重写）。

---

## 0. 只读核查补充（设计的事实基础）

产品核查给出的事实全部采纳。本轮只读核查**新增**以下 7 条关键事实，直接决定实现方案：

| # | 事实 | 证据 | 对设计的影响 |
|---|---|---|---|
| A | 桌面入口**从未调用 `load_config`**：`loadPersistedConfig()` 只存在于 store 与单测，bridge 的启动恢复只用 `usopp.prototype.v1` localStorage 快照 + `settings.snapshot()` 默认值 hydrate | `src/prototypeBridge.ts:729-806`、`src/stores/appState.ts:1027-1038` 全库 grep 仅测试命中 | 设置持久化"落盘有了、回读没接"。必须新增**启动读配置**步骤，且顺序必须在 `restoreWiredTaskIds()` 的 `appState.hydrate(...)` **之前**，否则磁盘上的偏好会被默认值覆盖 |
| B | Tauri 2.13 的 `tray-icon` 与 `image-png` **都不是默认 feature**；`Image::from_bytes` 只在 `image-ico`/`image-png` 开启时编译 | `~/.cargo/registry/.../tauri-2.13.0/Cargo.toml:79-86,122,217-232` | `Cargo.toml` 必须写 `tauri = { version = "2", features = ["tray-icon", "image-png"] }`，否则 `TrayIconBuilder` 编译失败 |
| C | autostart 插件 2.7.0 已在本地 cargo 缓存；Rust 侧通过 `ManagerExt::autolaunch()` 取 `AutoLaunchManager`，方法为 `enable()/disable()/is_enabled()`；`init(macos_launcher, args)` | `tauri-plugin-autostart-2.7.0/src/lib.rs:82-113,117-126,281-292` | 用 **Rust 自定义命令包一层**，JS 侧零新增 npm 依赖、零插件 ACL；启动读真实状态回填也能统一走 `invokeCommand` 契约 |
| D | `windows-sys 0.59.0` 已在缓存，`SetThreadExecutionState` 位于 `Win32_System_Power`，常量 `ES_CONTINUOUS/ES_SYSTEM_REQUIRED` 齐备 | `windows-sys-0.59.0/src/Windows/Win32/System/Power/mod.rs:137,258-260` | Windows  target 专用依赖 `features = ["Win32_Foundation", "Win32_System_Power"]`；该 API **按线程生效**，必须在专用线程上周期性刷新，不能在主线程随手调一次 |
| E | 原型有约 30 处硬编码 `#fff` / `#f8fafc` / `#e9edf3` / `#e8edf4` 等浅色值，仅覆盖 CSS 变量不足以得到可用深色主题 | `index.html:8-42`、全文色值统计 | 深色实现 = **CSS 变量覆盖 + `html[data-usopp-theme="dark"]` 作用域下的硬编码色补丁**，注入在 bridge 的 `<style>` 中，原型 CSS 零改动 |
| F | `sendAreaVisible` 只在 store 中存取，原型没有对应控件；"切换发送区"在原型里等于切换 `data`/`send` 视图 | `src/stores/appState.ts:267-270`、`index.html:613-615,702` | `Ctrl/⌘+Shift+S` 用点击 `.view-tab[data-view]` 复用 IIFE 的 `setView()`，同时把 `sendAreaVisible` 写回 store 保持一致 |
| G | `makeTask()` 在经典 IIFE 中执行，早于 module 脚本 `prototypeBridge.ts`；种子任务与 localStorage 恢复任务都调用它 | `index.html:1742-1818,3262` | 默认值读取必须写成"**bridge 存在则读 store，否则用硬编码兜底**"，保证种子任务的 `forward:true/hex:false` 不漂移；显式 `opts` / localStorage 值优先 |

补充：`checkUpdate()` 确实只在按钮点击与 bridge 定义处出现，无启动调用点；`appState.showSystemEvents` 是 ref 死写（原型直接读 `appSettings.showSystemEvents`，`index.html:2052/2079`）。两项均按 PRD 处理。

---

## Part A：系统设计

### 1. 选型与边界（Implementation Approach）

#### 1.1 核心技术难点

1. **设置真源的收敛**：目前同一个偏好散落在 4 处——原型 `appSettings`（渲染真源）、Pinia `settings`（持久化真源）、Rust `GlobalSettings`（磁盘真源）、`localStorage` 的 `usopp.update-channel`（更新通道遗留真源）。设计选择：**Rust `GlobalSettings` 是跨启动真源；Pinia `settings` 是运行期真源；原型 `appSettings` 是渲染镜像；`localStorage` 通道键降级为兼容镜像**。所有写操作只有一个入口 `bridge.applySetting()`，杜绝多写点互相覆盖。
2. **副作用多平台**：autostart 需要系统注册且启动要读真实状态；托盘需要保持 TrayIcon 生命周期并分流关闭语义；防休眠需要按线程持续刷新且只在"有运行中转发任务"时生效。三者都放 Rust，前端只发意图命令；平台差异在 Rust 内 `cfg` 降级。
3. **不碰冻结原型结构**：UI 文案属于冻结原型与 `index.html` 双份同步的最小范围；功能逻辑通过 `index.html` 的 `__USOPP_WIRED_*` 区 + bridge 运行时注入完成，原型 CSS/DOM 结构不动。
4. **旧配置兼容**：`usopp-config.txt` 已在用户机器上存在，20 字段中 15 个是新增的。Rust 必须逐字段 `#[serde(default=...)]`（不能整个 struct `#[serde(default)]` 依赖缺字段失败回退到全默认），TS hydrate 逐字段 `?? default` + 枚举归一，避免一条坏枚举值把整个配置打回出厂。

#### 1.2 框架与库选择

| 场景 | 选择 | 理由 |
|---|---|---|
| 设置状态 | 扩展既有 `GlobalSettings` / Pinia `settings`，不引入新状态库 | 与 `save_config`/`load_config`/`PersistedConfig` 零摩擦；不改造 IIFE |
| 副作用收敛 | `window.__usopp.applySetting(key,value)` 单一入口 | 使 `settingsChange` 从" scattered handler "变成"写镜像 + 调入口"；reset 由 bridge 捕获阶段接管，零 index.html 改动 |
| 开机自启 | `tauri-plugin-autostart = "2"`（Rust API），JS 经自定义命令 | 不新增 npm 依赖；启动状态回填走同一 IPC 契约，便于单测 mock |
| 托盘 | Tauri 内置 `TrayIconBuilder` + `tauri::menu::Menu`（启用 `tray-icon`,`image-png` feature） | 无需插件；菜单事件在 Rust 侧处理，ACL 零变更 |
| 防休眠 | `windows-sys 0.59` `SetThreadExecutionState`（仅 Windows target），macOS/Linux 空实现 | 线程级状态，需专用线程 + 30s 心跳 + `ES_CONTINUOUS` 释放 |
| 快捷键 | bridge 捕获阶段 `window.addEventListener("keydown", handler, true)` | 只做窗口内；不做 global-shortcut 插件，避免权限与误触风险 |
| 深色/紧凑 | bridge 注入 `<style>` + `html[data-usopp-theme]` / `html.usopp-compact` | 不修改原型 CSS 源文件，浏览器预览与桌面端一致 |
| 字体缩放 | CSS `zoom: 0.9/1/1.1` 施加在 `documentElement` | WebView2/Chromium 原生支持；若 `CSS.supports` 为假则降级为 `body.style.fontSize`（12.6/14/15.4px），不改布局盒模型 |

#### 1.3 zoom 兼容风险与备选

- **主方案**：`document.documentElement.style.zoom = "0.9|1|1.1"`。风险：窗口固定 900×600 且 `minWidth/minHeight=900/600`，1.1 档可能出现横向滚动或标题栏按钮被挤出；注入样式追加 `html { overflow: hidden }` 已存在，需在 QA 中按 3 档截图核对 `#toggleRun`、`#addMenu`、设置弹窗底部按钮不被裁切。
- **备选 A**（若 zoom 影响 `data-tauri-drag-region` 命中或出现滚动条）：改为 `body.style.fontSize` + `--radius`/间距按档缩放的 limited scale，保证布局盒不变。
- **备选 B**（最后手段）：只缩放数据区 `#console` 与设置弹窗 `.settings-main` 的字体，不动全局。默认交付主方案，QA 失败时按 A→B 降级，不需改 Rust。

#### 1.4 文案最小改动范围（两份同步，非阻塞门禁）

只改**会真实误导用户**的文案；`index.html` 与 `docs/prototype/usopp-layout-prototype.html` 同时改，只改 `<div class="setting-desc">` / `.help-callout` 文本，不改任何 DOM 结构、ID、data-setting、`__USOPP_WIRED_*` 锚点：

| 位置 | 原文要点 | 改为（要点） |
|---|---|---|
| 帮助页 callout | "这是一份可交互原型…模拟数据默认开启" | "本界面可直接操作；生产版本已隐藏模拟数据开关" |
| 语言 | "本原型界面保持中文演示" | "当前版本保持中文界面，记录语言偏好" |
| 字体大小 | "原型中仅演示档位选择" | "即时缩放界面，第 2 档为默认" |
| 网络代理 | "修改后立即生效" | "仅记录偏好；TCP/UDP 透明转发不经代理，当前不改变实际链路" |
| 断线自动重连 | "链路异常断开后自动尝试恢复连接" | "当前版本仅记录偏好，断线后请手动重连" |
| 主题 | "原型固定为浅色主题，深色仅记录选项" | "浅色 / 深色 / 跟随系统，即时生效" |
| 快捷键 callout | "快捷键为原型演示项" | "快捷键在当前窗口内生效；输入框/弹窗聚焦时不触发。Windows/Linux 用 Ctrl，macOS 用 ⌘" |
| 设置页 about callout | "除标注项外不会写入真实系统配置" | "偏好会保存到本机配置；受平台限制的项目以文字说明为准" |
| 锁屏运行 / 防休眠 | "保障转发链路持续工作" | "锁屏运行为记录偏好；Windows 下防休眠在转发中保持唤醒" |

不改：`defaultTimeout`（冻结原型保留但运行版已移除的字段）、三个语言选项、版本占位符 `__USOPP_VERSION__`、按钮文案、按键 `<span class="keycap">⌘</span>` 静态文本（由 bridge 运行时按平台改写为 `Ctrl`/`⌘`，不产生 HTML 差异）。

#### 1.5 明确不做

- 不做 i18n、不做全局快捷键、不做自定义代理实现、不做真正的断线自动重连、不做 macOS 防休眠原生实现、不引入 `global-shortcut` / npm autostart 包。
- 不启用 `scripts/prototype-sync-check.mjs`（已归档）；双份同步靠人工评审，不进 CI。

---

### 2. 完整文件列表（相对路径）

| 文件 | 性质 | 说明 |
|---|---|---|
| `src/types/relay.ts` | 修改 | `GlobalSettings` 5 → 20 字段；`createDefaultSettings()` 补全；新增 `SettingsUIKey` / `UiSettingsSnapshot` 类型声明（实现在 `src/utils/settings.ts`） |
| `src/stores/settings.ts` | 修改 | 20 个 ref；`snapshot()` 全量输出；`hydrate()` 调用 `normalizeSettings()` 逐字段兜底 + 枚举归一 |
| `src/utils/settings.ts` | **新增** | `SETTING_KEY_MAP`（20 项 + 3 别名）、`SETTING_DEFAULTS`、`normalizeSettings()`、`uiSnapshotOf()`、`normalizeUiValue()` |
| `src/stores/appState.ts` | 修改 | `hydrate()` 移除 `showSystemEvents.value = true` 的死写语义改为"预览态初始化"，保留 ref 供非原型预览；`snapshot()` 不改结构（`settings.snapshot()` 自动带 20 字段） |
| `src/prototypeBridge.ts` | 修改 | `UsoppBridge` 契约扩展（`applySetting` / `applyAllSettings` / `resetSettings` / `getSettings`）；启动加载配置 → 应用全部设置 → autostart 回填 → autoupdate 检查；`applySetting` 副作用分派；关闭时托盘分流；快捷键与 `usopp://tray-exit` 监听；`checkUpdate` 改读真源 |
| `src/utils/visualSettings.ts` | **新增** | 深色 CSS 变量与硬编码色补丁、`compact` 样式、`zoom` 应用与降级、`matchMedia` 主题监听 |
| `src/utils/shortcuts.ts` | **新增** | 平台修饰键判定、输入框/弹窗聚焦守卫、5 条映射表与 DOM 点击派发 |
| `src/utils/platform.ts` | 不改 | 已有 `isWindows()`；macOS 判定沿用 bridge 内 `isMacOS` |
| `index.html` | 修改（仅 WIRED 区 + 文案） | `__usoppApplySettings` / `__usoppToast` 钩子；`makeTask` / `blankTask` 消费默认设置；`settingsChange` 收敛为"写 appSettings + 调 applySetting"；`resetSettings` 交给 bridge 捕获接管；`defaultHex` 批量覆写删除 |
| `docs/prototype/usopp-layout-prototype.html` | 修改（**双份同步**，仅文案） | 同步 1.4 表格所列 9 组文案；结构、锚点、版本占位符一律不动 |
| `src-tauri/src/models/config.rs` | 修改 | `GlobalSettings` 20 字段 + 逐字段 `#[serde(default=...)]`；`normalize()` 归一枚举/数值；旧配置兼容单测扩充 |
| `src-tauri/src/system_settings.rs` | **新增** | autostart 包装命令、`SleepInhibitor` 与 `set_sleep_inhibition` 命令、平台降级实现与单测 |
| `src-tauri/src/tray.rs` | **新增** | `TrayIconBuilder` 装配、菜单 ID 常量、点击事件、退出事件发射 |
| `src-tauri/src/lib.rs` | 修改 | 注册 autostart 插件 / 新命令 / 托盘；`TrayIcon` 放入 `app.manage` 保活 |
| `src-tauri/Cargo.toml` | 修改 | `tauri` 开 `tray-icon`,`image-png`；新增 `tauri-plugin-autostart = "2"`；`[target.'cfg(windows)'.dependencies] windows-sys = { version = "0.59", features = [...] }` |
| `src-tauri/Cargo.lock` | 修改（cargo 生成） | 新增 autostart 及其传递依赖；`windows-sys 0.59` 已有条目复用；`cargo test --locked` 必须通过 |
| `src-tauri/capabilities/default.json` | 修改 | 增加 `core:window:allow-hide` / `allow-show` / `allow-unminimize`；**不增加** autostart 插件权限（只用 Rust API） |
| `src-tauri/src/updater.rs` | 不改 | 通道参数已由 `updater_check(channel)` 接收；启动检查在 bridge 调同一命令 |
| `src-tauri/src/commands.rs` / `store.rs` / `error.rs` | 不改 | 复用 `save_config` / `load_config` / `ApiResponse` |
| `src-tauri/tauri.conf.json` | 不改 | 托盘图标复用 `icons/32x32.png`，无需配置变更 |
| `vite.config.ts` | **不改** | 保留工作区已有未提交改动，工程师不得 `git checkout` / 格式化覆盖 |
| `package.json` / `pnpm-lock.yaml` / `vitest.config.ts` | 不改 | 无新增 npm 依赖；现有 157 例排除清单不动 |
| `scripts/prototype-sync-check.mjs` / `docs/prototype/README-archive.md` | 不改 | 保持归档停用状态 |
| `src/__tests__/settingsModel.spec.ts` | **新增** | 字段默认值、映射、枚举归一、旧配置 hydrate |
| `src/__tests__/settingsStartup.spec.ts` | **新增** | 启动读配置 → 应用全部设置 → autostart 回填 → 自动更新检查 |
| `src/__tests__/settingsShortcuts.spec.ts` | **新增** | 5 条快捷键 + 平台修饰键 + 输入框/弹窗守卫 |
| `src/__tests__/settingsReset.spec.ts` | **新增** | 捕获接管、全量默认落盘、UI/副作用同步、失败 toast |
| `src/__tests__/settingsTaskDefaults.spec.ts` | **新增** | 新建任务消费默认 forward/hex；已有任务不被覆写 |
| `src/__tests__/settingsTrayExit.spec.ts` | **新增** | 关闭分流（on=hide 无确认 / off=确认后 close 一次） |
| `docs/system_design.md` / `docs/class-diagram.mermaid` / `docs/sequence-diagram.mermaid` | 修改 | 本期设计交付物（覆盖上一期已过时的"Vue 上线"设计稿） |

---

### 3. 数据结构与接口（Data Structures and Interfaces）

完整类图见 `docs/class-diagram.mermaid`。核心字段表如下。

#### 3.1 `GlobalSettings` 20 字段（TS camelCase = Rust serde camelCase）

| # | TS 字段 | UI key | 类型/枚举 | 默认 | 生效方式 | Rust serde default |
|---|---|---|---|---|---|---|
| 1 | `hexDisplayDefault` | `defaultHex` | boolean | `false` | 仅新建任务 `hex` | `default_false` |
| 2 | `forwardDefault` | `defaultForward` | boolean | `true` | 仅新建任务 `forward` | `default_true` |
| 3 | `autoScroll` | `autoScroll` | boolean | `true` | checkbox + 上滚联动（既有链路） | `default_true` |
| 4 | `sendAreaVisible` | （无控件，快捷键同步） | boolean | `false` | store + 视图切换 | `default_false` |
| 5 | `autoCheckUpdate` | `autoUpdate` | boolean | `true` | 启动检查 | `default_true` |
| 6 | `language` | `language` | `zh-CN｜zh-TW｜en-US` | `zh-CN` | 记录偏好 | `default_language` |
| 7 | `fontSize` | `fontSize` | `0｜1｜2` | `1` | zoom 0.9/1/1.1 | `default_font_size` |
| 8 | `autoStart` | `autoStart` | boolean | `false` | autostart 插件 + 启动读真实状态回填 | `default_false` |
| 9 | `minimizeToTray` | `minimizeToTray` | boolean | `true` | 关闭分流 + 托盘菜单 | `default_true` |
| 10 | `lockRun` | `lockRun` | `off｜on` | `off` | 记录偏好（文案说明） | `default_lock_run` |
| 11 | `noSleep` | `noSleep` | boolean | `true` | Windows 防休眠（需有运行中任务） | `default_true` |
| 12 | `proxy` | `proxy` | `direct｜system｜custom` | `direct` | 记录偏好（文案说明） | `default_proxy` |
| 13 | `defaultMode` | `defaultMode` | `TCP｜UDP` | `TCP` | 记录偏好；菜单按钮点击语义不变 | `default_mode` |
| 14 | `autoReconnect` | `autoReconnect` | boolean | `false` | 记录偏好（文案说明） | `default_false` |
| 15 | `theme` | `theme` | `light｜dark｜system` | `light` | CSS 变量补丁 + matchMedia | `default_theme` |
| 16 | `compactMode` | `compactMode` | boolean | `false` | `.compact` 样式类 | `default_false` |
| 17 | `showSystemEvents` | `showSystemEvents` | boolean | `true` | 原型直接读 `appSettings` | `default_true` |
| 18 | `detailedStatus` | `detailedStatus` | boolean | `true` | `renderStatusbar()` 直接读 | `default_true` |
| 19 | `expandGroups` | `expandGroups` | boolean | `true` | 启动初始化 `collapsedGroups` | `default_true` |
| 20 | `channel` | `channel` | `stable｜beta` | `stable` | `updater_check` 参数 + localStorage 镜像 | `default_channel` |

**serde 策略**：枚举字段用 `String` 而非 Rust enum——坏值（如 `theme:"auto"`）只会归一到默认，不会让 `PersistedConfig::from_json` 整体失败回退出厂配置；`normalize()` 里对每个枚举做白名单归一，`fontSize` 做 `clamp(0,2)`。`default_true/default_false/default_language/...` 为具名函数，逐字段标注。显式 `false` 不会被默认覆盖（与现有 `autoCheckUpdate` 单测同构）。

#### 3.2 `src/utils/settings.ts` 契约

```ts
export const SETTING_KEY_MAP: Record<SettingsUIKey, keyof GlobalSettings>;
// 含 3 个别名：defaultHex→hexDisplayDefault, defaultForward→forwardDefault, autoUpdate→autoCheckUpdate
// 其余 17 项同名
export const SETTING_DEFAULTS: Readonly<GlobalSettings>;
export function normalizeSettings(raw?: Partial<GlobalSettings> | null): GlobalSettings;
export function normalizeUiValue(key: SettingsUIKey, value: unknown): boolean | number | string;
export function uiSnapshotOf(settings: GlobalSettings): UiSettingsSnapshot; // 20 个 UI key
```

#### 3.3 `UsoppBridge` 扩展契约（本地调用，非 IPC）

| 方法 | 签名 | 契约 |
|---|---|---|
| `applySetting` | `(key: SettingsUIKey, value: unknown) => Promise<boolean>` | 归一 → 写 `settings` store → `appState.savePersistedConfig()` → 分派副作用 → 返回落盘成功与否；失败由 bridge toast 警告 |
| `applyAllSettings` | `(partial?: Partial<UiSettingsSnapshot>) => Promise<UiSettingsSnapshot>` | 批量归一 + 一次落盘 + 幂等应用全部副作用；返回 UI 快照供原型镜像赋值 |
| `resetSettings` | `() => Promise<UiSettingsSnapshot>` | = `applyAllSettings(SETTING_DEFAULTS 的 UI 快照)`；只改设置，**不改已有任务**；失败 toast 警告 |
| `getSettings` | `() => UiSettingsSnapshot` | 只读快照，供测试与启动镜像 |
| `applyVisualAll` | `() => void` | 单独重放 theme/fontSize/compactMode/noSleep 三/四项副作用（启动恢复用） |

`window.__usoppApplySettings(snapshot)` 与 `window.__usoppToast(message, warn?)` 是新增的两个原型挂钩（在 `taskPersistenceBootstrap` WIRED 区追加），前者负责 `Object.assign(appSettings, snapshot)` + `renderSettings()` + `#fontSizeLabel` + `collapsedGroups` 初始化 + `renderConsole/renderStatusbar/renderTree`。

#### 3.4 Rust 命令契约（全部复用 `ApiResponse {code,data,message}`，参数 camelCase）

| 命令 | 参数 | 返回 | 失败处理 |
|---|---|---|---|
| `load_config` | `{}` | `ApiResponse<PersistedConfig>` | 既有；bridge 只接受 `code===0 && data` |
| `save_config` | `{ cfg: PersistedConfig }` | `ApiResponse<()>` | 既有；`applySetting` 返回 false 时 toast |
| `autostart_set` | `{ enabled: boolean }` | `ApiResponse<()>` | `app.autolaunch().enable()/disable()`；错误码 5001 + 中文 message |
| `autostart_state` | `{}` | `ApiResponse<boolean>` | `is_enabled()`；失败时 bridge 保留配置值并 console.warn |
| `set_sleep_inhibition` | `{ active: boolean }` | `ApiResponse<()>` | 非 Windows 直接成功空实现；Windows 幂等启停心跳线程 |
| `updater_check` | `{ channel: "stable"｜"beta" }` | `ApiResponse<Option<UpdateInfo>>` | 既有，不改 Rust |

**事件**：`usopp://tray-exit`（Rust → JS，无 payload）。托盘"退出"菜单只发此事件；JS 收到后 `persistPrototypeTasks()`（内部函数，由 bridge 直接调用）→ `await appState.savePersistedConfig()` → `getCurrentWindow().destroy()`。`destroy()` 不触发 `close-requested`，因此不会重入托盘分流或退出确认。

**托盘菜单**：ID `tray_show`（显示主窗口）、`tray_exit`（退出）；左键单击/双击图标同样走"显示+聚焦"。TrayIcon 存进 `app.manage(tray)` 防提前 drop。

#### 3.5 快捷键映射表（窗口内，捕获阶段）

| 按键（Win/Linux / macOS） | 动作 | 实现（复用 IIFE 语义） |
|---|---|---|
| `Ctrl+Shift+T` / `⌘+Shift+T` | 新建 TCP 任务 | `#addMenu [data-add="TCP"]`.click() |
| `Ctrl+Shift+U` / `⌘+Shift+U` | 新建 UDP 任务 | `#addMenu [data-add="UDP"]`.click() |
| `Ctrl+Enter` / `⌘+Enter` | 切换当前任务转发 | `#toggleRun`.click() |
| `Ctrl+K` / `⌘+K` | 清空数据区 | `#clearData`.click() |
| `Ctrl+Shift+S` / `⌘+Shift+S` | 切换发送区 | `.view-tab[data-view="send"｜"data"]`.click() + `applySetting("sendAreaVisible", …)` |

守卫顺序：`event.isComposing` → `event.repeat` → `altKey` → 修饰键精确匹配（macOS 只认 `metaKey`，其他只认 `ctrlKey`）→ `shiftKey` 精确匹配 → `target.closest("input, textarea, select, [contenteditable='true']")` → 任一 `.modal-mask.open` 存在 → 才派发。`preventDefault()` + `stopImmediatePropagation()` 仅在实际命中快捷键时调用；与既有 `⌘W` 设置弹窗处理器互不干扰。keycap 文本由 bridge 在启动时按 `isMacOS` 改为 `Ctrl`/`⌘`。

---

### 4. 程序调用时序（Program Call Flow）

完整 Mermaid 见 `docs/sequence-diagram.mermaid`，含三段：设置变更落盘与副作用、启动恢复与自动更新检查、关闭时托盘分流。核心要点：

1. **设置变更**：IIFE handler 写 `appSettings[key]` → `applySetting` → `settings` store → `save_config` → 副作用；UI 重绘仍由 IIFE handler 完成（bridge 只负责数据/系统层），`showSystemEvents` 的 store 死写被移除。
2. **启动**：`load_config` → `settings.hydrate(normalizeSettings(...))` → `applyAllSettings` → `autostart_state` 系统真值回填（不一致则纠正配置并落盘）→ `restoreWiredTaskIds()` → 运行时快照/状态同步 → 若 `autoCheckUpdate` 则 `checkUpdate()` → toast（失败静默 console.warn）。localStorage 的 `autoScroll` 仅当 `load_config` 不可用时兜底。
3. **关闭分流**：`minimizeToTray===true` → `preventDefault()` + `hide()`，不弹确认；`false` → 既有确认弹窗 → 确认后 `close()` 恰好一次；两种情况下 Rust `on_window_event(CloseRequested)` 都只 flush 窗口尺寸。托盘退出走 `destroy()` 旁路。

---

### 5. Anything UNCLEAR（已给默认决策，不阻塞）

| # | 不明确点 | 默认决策 |
|---|---|---|
| U1 | `lockRun` 与 `noSleep` 如何"联动" | `noSleep` 生效条件严格按 PRD：`noSleep && 存在 wired 且 running===true`；`lockRun` 只持久化并在文案中与防休眠并列说明，不改变电源策略。若主理人要求"lockRun=off 时禁止防休眠"，只需在 `syncSleepInhibition()` 加一个与条件，不影响结构 |
| U2 | `autoStart` 配置值与系统真实状态冲突谁优先 | **系统真实状态优先**：启动时 `autostart_state` 回填 store + 配置并落盘，不擅自改写系统注册；用户下次在设置里改开关才写系统 |
| U3 | 自动更新检查失败是否提示 | 启动自动检查失败**静默**（console.warn），手动点击失败 toast 警告；避免每次启动弹窗打扰 |
| U4 | `theme=system` 的深色判定 | `matchMedia("(prefers-color-scheme: dark)")`，监听 change 事件；配置仍存 `"system"` 原始值 |
| U5 | 快捷键 keycap 静态文本 | bridge 运行时改写为平台修饰键；双份 HTML 的 `⌘` 文本保持不变以避免冻结原型结构差异 |
| U6 | 新增字段是否升 `PersistedConfig.version` | 不升：Rust 逐字段 `default` + TS 归一已足够兼容；version 仍为 1，避免旧配置被误判为不兼容 |
| U7 | `proxy/language/autoReconnect/defaultMode` 是否要禁用控件 | 不禁用：PRD 允许"记录偏好 + 诚实文案"，禁用会让用户以为功能缺失 |
| U8 | 托盘退出时 JS 未响应 | bridge 与托盘在同一进程生命周期内注册，入口脚本加载后即就绪；不做 Rust 侧超时强杀，避免丢失配置写入 |

---

## Part B：任务分解

### 6. Required Packages / 锁文件变更清单

**Rust（`src-tauri/Cargo.toml`）**
```
- tauri 2：features 从 [] 改为 ["tray-icon", "image-png"]   # 托盘与 PNG 图标解码（核查事实 B）
- tauri-plugin-autostart = "2"                              # 全平台开机自启，缓存版本 2.7.0；Rust API 直连
- [target.'cfg(windows)'.dependencies]
  windows-sys = { version = "0.59", features = ["Win32_Foundation", "Win32_System_Power"] }
                                                            # SetThreadExecutionState 防休眠；0.59 已在 Cargo.lock
```
理由：`tauri-plugin-autostart` 原生支持 Windows 注册表 / macOS LaunchAgent / Linux XDG autostart，比手写注册表更稳；`windows-sys` 只按 Windows target 引入，其他平台不增加二进制体积；不引入 global-shortcut、不引入 npm autostart 包。

**`src-tauri/Cargo.lock`**：`cargo test --manifest-path src-tauri/Cargo.toml` 重新生成；预期新增 `tauri-plugin-autostart 2.7.0` 与 `auto-launch` 等传递依赖，`windows-sys 0.59.0` 复用既有条目。提交 lockfile，CI 用 `--locked` 校验。

**JS/npm**：无新增，`package.json` / `pnpm-lock.yaml` 不变。

**不影响**：`vite.config.ts` 未提交改动、`vitest.config.ts` 排除清单、`ci/test.sh` 四步门禁。

---

### 7. 有序任务列表（5 个任务，按依赖排序）

#### T01 · 设置数据模型与持久化契约（P0）
- **源文件**：`src/types/relay.ts`、`src/stores/settings.ts`、`src/stores/appState.ts`、`src/utils/settings.ts`（新增）、`src-tauri/src/models/config.rs`、`src/__tests__/settingsModel.spec.ts`（新增）
- **依赖**：无（承接既有基础设施；不得触碰 `vite.config.ts`）
- **验收点**：
  - 20 字段 TS/Rust 一一对应，`createDefaultSettings()` / `GlobalSettings::default()` 默认值与本文 3.1 表完全一致；
  - Rust 旧配置 JSON（只含旧 5 字段 + 无关 `timeoutSeconds`）反序列化后 15 个新字段取默认，显式 `false` 不被覆盖，坏枚举值归一而非整包回退；TS `hydrate()` 等价；
  - `SETTING_KEY_MAP` 20 项 + 3 别名单测通过；`pnpm test` 既有 157 例不回归。

#### T02 · Rust 原生能力：autostart / TrayIcon / 防休眠（P0）
- **源文件**：`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`src-tauri/capabilities/default.json`、`src-tauri/src/lib.rs`、`src-tauri/src/tray.rs`（新增）、`src-tauri/src/system_settings.rs`（新增）
- **依赖**：T01（字段名与默认值）
- **验收点**：
  - `cargo test --locked` 通过（32 单测 + 5 集成基线不回退），新增 `config.rs` 旧配置兼容断言与 `system_settings.rs` 幂等/降级单测；
  - `autostart_set/state`、`set_sleep_inhibition` 注册并返回 `ApiResponse`；托盘菜单两项事件发射 `usopp://tray-exit`；TrayIcon 保活；
  - `cargo check` 在无 tray feature 的平台不误用、`windows-sys` 仅 Windows target 编译。

#### T03 · bridge 单一副作用入口、启动恢复与快捷键（P0）
- **源文件**：`src/prototypeBridge.ts`、`src/utils/visualSettings.ts`（新增）、`src/utils/shortcuts.ts`（新增）、`src/__tests__/settingsStartup.spec.ts`、`src/__tests__/settingsShortcuts.spec.ts`、`src/__tests__/settingsReset.spec.ts`（均新增）
- **依赖**：T01、T02（命令契约）
- **验收点**：
  - `applySetting/applyAllSettings/resetSettings/getSettings` 可用；`resetSettings` 在捕获阶段接管 `#resetSettings`，零 index.html 改动；
  - 启动顺序：`load_config` → hydrate → applyAllSettings → `autostart_state` → restoreWiredTaskIds → 快照 → 自动更新检查；`load_config` 失败静默回落 localStorage 的 autoScroll；
  - 5 条快捷键在输入/下拉/弹窗聚焦时不触发；`checkUpdate` 读 `settings.channel` 并同步 localStorage 镜像；`noSleep` 仅在边沿调用命令；
  - 现有 `bridgeRestoreSnapshot.spec.ts` 的调用顺序断言保持绿。

#### T04 · 原型 UI 接线与双份文案同步（P0）
- **源文件**：`index.html`（仅 `__USOPP_WIRED_*` 区 + 1.4 表格文案）、`docs/prototype/usopp-layout-prototype.html`（仅同批文案）、`src/__tests__/settingsTaskDefaults.spec.ts`、`src/__tests__/settingsTrayExit.spec.ts`（新增）
- **依赖**：T01、T03（bridge 契约）
- **验收点**：
  - `settingsChange` 只写 `appSettings` 并调 `applySetting`；`defaultHex` 批量覆写与 `appState.showSystemEvents` 死写移除；
  - `makeTask/blankTask` 在 bridge 就绪后读取 `forwardDefault/hexDisplayDefault`，种子任务与显式 opts / localStorage 值不受影响；
  - `__usoppApplySettings` / `__usoppToast` 挂钩就位；关闭分流 on=hide 不弹窗、off=确认后 `close()` 恰好一次（qa_exit_persistence 同步断言语义不破）；
  - 两份 HTML 的 9 组文案逐字一致，结构/ID/锚点零差异。

#### T05 · 全量回归与交付（P0）
- **源文件**：全部新增/修改文件；必要时微调上述新增 spec（不改产品行为）
- **依赖**：T01–T04
- **验收点**：
  - `pnpm build` / `pnpm check` / `pnpm test`（157 + 新增用例全绿）/ `cargo test --locked`（32 单测 + 5 集成 + 新增全绿）；
  - 手动冒烟：3 档字体、3 种主题、紧凑模式、开机自启开关读回、托盘隐藏/唤出/退出、断网手动重连提示、导出/清空三项、恢复默认、自动更新检查；
  - `git status` 中 `vite.config.ts` 仍是原有未提交改动，未被回退或重排。

---

### 8. Shared Knowledge（工程师共享约定）

1. **响应契约**：所有 IPC 返回 `{ code, data, message }`；`code===0` 为成功；命令参数 camelCase，事件 payload snake_case（沿用既有约定）。
2. **Key 映射**：UI `data-setting` → GlobalSettings：`defaultHex→hexDisplayDefault`、`defaultForward→forwardDefault`、`autoUpdate→autoCheckUpdate`，其余同名；`sendAreaVisible` 无 UI 控件，由快捷键写入。
3. **枚举取值**：`language: zh-CN|zh-TW|en-US`；`lockRun: off|on`；`proxy: direct|system|custom`；`defaultMode: TCP|UDP`；`theme: light|dark|system`；`channel: stable|beta`；`fontSize: 0|1|2`。非法值一律归一到默认，不抛错。
4. **默认值**：见 3.1 表；任何新代码不得写第二份默认值字面量，统一引用 `SETTING_DEFAULTS` / `GlobalSettings::default()`。
5. **持久化**：只走 `appState.savePersistedConfig()` → `save_config` → `usopp-config.txt`（tmp+rename 原子写）；`localStorage['usopp.update-channel']` 只是兼容镜像，写真源时必须同步镜像；`usopp.prototype.v1` 只存任务/滚动偏好，不重复存 20 字段。
6. **错误与降级**：非 Tauri 浏览器预览跳过所有原生命令与托盘/自动更新副作用；**窗口内快捷键（capture 阶段 keydown）在桌面端与浏览器预览端均注册**，全局快捷键不注册（不引入 global-shortcut）；原生命令失败一律 `console.warn` + 保留当前值，只有用户显式操作（手动检查更新、恢复默认、设置保存失败）才 toast；不允许因为设置失败阻断转发功能。
7. **测试约定**：bridge 相关 spec 用 `vi.mock("@tauri-apps/api/core")`、`vi.hoisted` 记录调用顺序，仿 `bridgeRestoreSnapshot.spec.ts` 的 window/document/localStorage 安装方式；不得向 `vitest.config.ts` 的 `ARCHIVED_PROTOTYPE_SPECS` 增删条目；Rust 旧配置兼容测试放 `config.rs` 的 `#[cfg(test)] mod tests`。
8. **冻结纪律**：`docs/prototype/usopp-layout-prototype.html` 只同步文案，不改结构/锚点/版本占位符；`scripts/prototype-sync-check.mjs` 仍停用，不接 CI。
9. **不回退清单**：`qa_exit_persistence` off 路径的 `close()` 只调用一次；`bridgeRestoreSnapshot` 的 `create_instance → get_runtime_snapshot → list_instances → 单次 renderAll` 顺序；唯一 1s 时钟；`vite.config.ts` 未提交改动。

### 9. 任务依赖图

```mermaid
graph LR
    T01[T01 数据模型与持久化契约] --> T02[T02 Rust 原生能力]
    T01 --> T03[T03 bridge 单一入口与启动恢复]
    T02 --> T03
    T01 --> T04[T04 原型 UI 接线与双份文案]
    T03 --> T04
    T02 --> T05[T05 全量回归与交付]
    T03 --> T05
    T04 --> T05
```

---

## 10. 新增测试清单（必须新增）

| 文件 | 关键用例 |
|---|---|
| `src/__tests__/settingsModel.spec.ts` | 20 字段默认值；3 别名映射；枚举/数值归一；旧配置 hydrate 逐字段兜底；`resetSettings` 不触碰任务 |
| `src/__tests__/settingsStartup.spec.ts` | `load_config` 先于 `restoreWiredTaskIds`；配置值覆盖 localStorage 默认值；`autostart_state` 回填纠正；`autoCheckUpdate=true` 才调 `updater_check` 且带真源通道；`load_config` 失败静默降级 |
| `src/__tests__/settingsShortcuts.spec.ts` | 5 条按键映射到对应 DOM click；macOS/非 macOS 修饰键；Shift 精确匹配；input/select/textarea/contenteditable 与 `.modal-mask.open` 不触发；`isComposing`/`repeat` 不触发 |
| `src/__tests__/settingsReset.spec.ts` | 捕获阶段 `stopImmediatePropagation`；一次 `save_config` 写入 20 字段默认；DOM/`__usoppApplySettings` 同步；保存失败 toast warn；已有任务 hex/forward 不变 |
| `src/__tests__/settingsTaskDefaults.spec.ts` | bridge 就绪后新建任务取 `forwardDefault/hexDisplayDefault`；显式 opts 与 localStorage 恢复值优先；改 `defaultHex` 不批量覆写已有任务 |
| `src/__tests__/settingsTrayExit.spec.ts` | `minimizeToTray=true`：close-requested → preventDefault + `hide()`、无确认弹窗；`=false`：确认弹窗 → `close()` 一次；`usopp://tray-exit` → 落盘 + `destroy()` |
| `src-tauri/src/models/config.rs`（扩充） | 旧 5 字段配置兼容；显式 false 保留；坏枚举归一；`fontSize` clamp；未提交 `vite.config.ts` 无关 |
| `src-tauri/src/system_settings.rs`（新增） | `set_sleep_inhibition(true)` 幂等；`false` 释放；非 Windows 空实现返回成功；autostart 命令错误包装为 5001 |

---

## 11. 风险与回退

| 风险 | 缓解 |
|---|---|
| 启动新增 `load_config` 改变既有测试调用顺序 | 单测先行；`bridgeRestoreSnapshot.spec.ts` 的相对顺序断言（create→snapshot→list）不变，新增的 `load_config` 在最前且 mock 默认返回 data=null |
| 托盘 on 时关闭不弹确认，改变用户肌肉记忆 | 严格按产品决策；托盘菜单提供"显示主窗口/退出"；off 路径完全保留旧链路 |
| 深色主题硬编码色遗漏 | 以 9 个高频浅色值为首轮补丁，QA 逐页截图；遗漏项追加选择器即可，不改 Rust/数据模型 |
| autostart 在开发环境（未安装包）`is_enabled()` 失败 | 返回 5001，bridge 保留配置值并 console.warn；不影响启动主流程 |
| `window.USOPP_PROD` 在单测环境未定义 | 设置副作用不读生产标志；托盘/自动更新只在 `isTauri` 时注册；窗口内快捷键在桌面端与预览端均注册，全局快捷键不注册 |
