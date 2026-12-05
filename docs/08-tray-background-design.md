# 08 · 系统托盘图标 + 关闭后后台运行：增量架构设计与任务分解

> 版本：v0.1.5 之后的增量设计（简单增量，不做 PRD）。
> 本文是**增量设计文档**，不覆盖 `docs/system_design.md`（v1 全局架构）。
> 配套图：`docs/tray-class-diagram.mermaid`、`docs/tray-sequence-diagram.mermaid`（独立文件，不覆盖同名全局图）。
> 语言约定：命令名 / 事件名 / payload 字段名沿用现有契约，只**新增**，不修改已有 22 个命令与 `relay://*` 事件。

---

## 0. 现状核对（含两处与任务说明不一致的事实，直接影响方案）

已逐行核查 `src-tauri/src/lib.rs`、`commands.rs`、`store.rs`、`window_state.rs`、`models/config.rs`、`error.rs`、`src/prototypeBridge.ts`、`index.html`、`scripts/prototype-sync-check.mjs`。确认如下：

| 项 | 任务说明 | 实际核查结果 | 对设计的影响 |
|---|---|---|---|
| Rust `CloseRequested` | 只 flush 尺寸，不拦截不关闭 | ✅ 属实（lib.rs:172-175） | 改造点明确 |
| 命令数 | 21 个 | 实为 **22 个**（含 `get_memory_usage`） | 新增命令从 22 起编号，不改既有 |
| 前端关闭拦截 | grep 零命中，无显式关闭调用 | ❌ **不属实**：`prototypeBridge.ts:348-393` 已有 `setupExitConfirmation`，用 `getCurrentWindow().onCloseRequested` + `event.preventDefault()` 拦截并弹「退出应用？」确认框；`:191` Windows 自绘关闭按钮调 `appWindow.close()`；`:373` 确认后 `getCurrentWindow().close()` | **关键**：方案 A 必须**移除旧 JS 拦截**，否则 Rust `prevent_close` 与前端 `preventDefault` 双拦截 + 双弹窗 |
| 设置页偏好开关 | 需在原型 modal 新增 | ❌ **已存在**：`index.html:967-970` 有「关闭时最小化到托盘」开关 `data-setting="minimizeToTray"`；`index.html:1844` 默认 `true`；但 `settingsChange` wired 区（3042-3079）**未处理该 key**，改了只存原型内存 `appSettings`、不落盘不 IPC | 复用现成 UI，只需在 bridge 里接线到新 IPC；**不得**改 index.html 非 wired 区（受 `prototype-sync-check` 保护） |
| PersistedConfig 字段 | 五字段为红线 | ✅ 属实（config.rs:149-155） | 偏好走**独立 JSON 文件**，绝不加字段 |
| 单实例聚焦 | 已 show + 隐藏态需确认 | ✅ lib.rs:139-142 已 `show()`+`set_focus()`，对隐藏窗口有效 | 无需改动，仅补说明 |
| 托盘图标 | 可直接用 | ✅ `icons/32x32.png` 等齐全 | 用 `include_bytes!` 内嵌，零运行时路径依赖 |

其他确认：`RelayManager` 经 `app.manage(manager)`（lib.rs:190）注册，生命周期绑定 `AppHandle`，**窗口 hide 不销毁实例、不断开 socket**；`atomic_write_text`（store.rs:13）为 `pub(crate)`，新模块可复用；事件名风格 `relay://data|status|error`（events.ts:5-9），新增事件用 `app://` 前缀避免污染 relay 命名空间。

---

## Part A · 系统设计

### 1. 实现方案

#### 1.1 核心难点

1. **双拦截冲突**：JS `onCloseRequested` 已存在且会弹「退出确认」框。Rust 侧改用 `api.prevent_close()` 后，若保留旧 JS 拦截 → 两套机制叠加、弹两个框、`prevent_close` 与 `preventDefault` 互相干扰。**必须先拆旧再上新。**
2. **系统 X 的权威决策点**：原生 `CloseRequested` 由 OS 触发，JS 只能被动 `preventDefault`，无法保证在 webview 未就绪时拦截；Rust 侧 `on_window_event` 是可靠权威点。
3. **偏好存储要绕开红线**：`PersistedConfig` 五字段禁止新增；偏好必须独立文件，且要与前端设置开关双向同步（展示 + 回写）。
4. **首次询问时序**：偏好默认 `ask` → Rust 拦截后 `emit` 事件让前端弹窗 → 用户选择 → IPC 回写 + 执行 hide/exit。需要防重入（连点 X 只弹一次）。
5. **跨平台托盘**：macOS 状态栏限制右键事件、深色菜单栏图标适配；Windows/Linux 右键菜单正常。

#### 1.2 方案对比与推荐

| 维度 | 方案 A：Rust 权威 + 独立偏好文件（**推荐**） | 方案 B：前端权威 + localStorage |
|---|---|---|
| 拦截可靠性 | `WindowEvent::CloseRequested` + `api.prevent_close()`，OS 级可靠，与 webview 就绪无关 | 依赖 webview 已加载且 JS 监听已注册；早点击/页面卡死时不可靠 |
| 决策速度 | Rust 直接 hide/exit，无 IPC 往返 | 每次关闭都要 Rust→前端→Rust 往返 |
| 偏好一致性 | 单一权威文件，托盘/设置/关闭三处共用 | localStorage 与 Rust 需双写，易漂移 |
| 与现有代码契合 | 照搬 `WindowStateStore` 独立文件模式；托盘逻辑天然在 Rust | 需保留并改造前端 `setupExitConfirmation`，且 Rust 托盘退出仍要单独实现 |
| 改动代价 | 需移除旧 JS 拦截（一次性），新增 2 Rust 模块 + 3 命令 | 保留 JS 拦截，但要在 Rust 侧再实现一遍托盘 + 偏好查询 |
| 红线风险 | 低：独立文件，不碰 PersistedConfig | 中：偏好若塞进 save_config 会破五字段红线 |

**推荐方案 A**。理由：关闭行为属于应用生命周期决策，权威应在持有 `AppHandle` 的 Rust 侧；偏好文件与 `usopp-window-state.json` 同构，已被验证的成熟模式；托盘 `TrayIconBuilder` 只能在 Rust 创建，天然同处一层。

#### 1.3 架构模式

- **Rust 侧**：事件驱动 + 单一权威状态。`CloseBehaviorStore` 是偏好唯一真相源（single source of truth）；`CloseRequestHandler` 是关闭决策的唯一入口；`TrayService` 封装所有托盘/窗口动作。
- **前端侧**：`prototypeBridge.ts` 作为 classic IIFE 与 Tauri 的适配层，负责三件事：① 监听 `app://close-behavior-request` 弹首次询问框；② 把设置页开关接到 `get/set_close_behavior`；③ **移除旧退出确认拦截**。
- **不引入新框架**：沿用 Tauri 2 原生 `tray-icon` feature + `tauri::menu`，无新 npm 依赖、`@tauri-apps/api` 已装。

#### 1.4 关键代码结构（精确到函数与位置）

**① `Cargo.toml`（:21）启用 feature**

```toml
tauri = { version = "2", features = ["tray-icon"] }
```

**② 新增 `src-tauri/src/close_behavior.rs`** —— 照搬 `window_state.rs` 模式

```rust
//! 关闭行为偏好：独立文件，绝不写入 PersistedConfig 五字段。
use std::fs;
use std::path::{Path, PathBuf};
use serde::{Deserialize, Serialize};
use crate::error::RelayError;
use crate::store::atomic_write_text;

pub const CLOSE_BEHAVIOR_FILE: &str = "usopp-close-behavior.json";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]          // ask / tray / exit
pub enum CloseMode { Ask, Tray, Exit }

impl Default for CloseMode { fn default() -> Self { CloseMode::Ask } }
impl CloseMode {
    /// 非法字符串（含 "ask" 之外的任意值）一律回退 Ask，绝不 panic。
    pub fn from_str(value: &str) -> Self {
        match value { "tray" => CloseMode::Tray, "exit" => CloseMode::Exit, _ => CloseMode::Ask }
    }
    pub fn as_str(self) -> &'static str {
        match self { CloseMode::Ask => "ask", CloseMode::Tray => "tray", CloseMode::Exit => "exit" }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CloseBehavior { pub mode: CloseMode }

impl Default for CloseBehavior {
    fn default() -> Self { Self { mode: CloseMode::Ask } }
}
impl CloseBehavior {
    pub fn from_json(json: &str) -> Self {
        serde_json::from_str::<Self>(json).unwrap_or_default()
    }
    pub fn to_json(&self) -> Result<String, serde_json::Error> { serde_json::to_string(self) }
}

#[derive(Debug, Clone)]
pub struct CloseBehaviorStore { path: PathBuf }

impl CloseBehaviorStore {
    pub fn new(base_dir: PathBuf) -> Self { Self { path: base_dir.join(CLOSE_BEHAVIOR_FILE) } }
    pub fn with_path(path: PathBuf) -> Self { Self { path } }   // 单测钩子
    pub fn path(&self) -> &Path { &self.path }
    /// 文件缺失/坏 JSON/未知 mode 一律回退 Ask（首次询问）。
    pub fn load(&self) -> CloseBehavior {
        fs::read_to_string(&self.path).map(|s| CloseBehavior::from_json(&s)).unwrap_or_default()
    }
    /// 原子写；第二实例禁止写（护栏，与 window_state 一致）。
    pub fn save(&self, behavior: CloseBehavior) -> Result<(), RelayError> {
        if crate::window_state::is_second_instance() { return Ok(()); }
        let content = behavior.to_json()
            .map_err(|e| RelayError::io_error(&self.path.to_string_lossy(), &e.to_string()))?;
        atomic_write_text(&self.path, &content)
    }
}
```

**③ 新增 `src-tauri/src/tray.rs`** —— 托盘构建与动作

```rust
//! 系统托盘：左键单击切换显示/隐藏，右键菜单「显示/隐藏」「退出」。
use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager,
};

const TRAY_ID: &str = "main-tray";
const MENU_TOGGLE: &str = "toggle_window";
const MENU_QUIT: &str = "quit_app";

pub fn create_tray(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let toggle = MenuItem::with_id(app, MENU_TOGGLE, "显示 / 隐藏窗口", true, None::<&str>)?;
    let quit   = MenuItem::with_id(app, MENU_QUIT, "退出", true, None::<&str>)?;
    let menu   = Menu::with_items(app, &[&toggle, &quit])?;
    // 内嵌 32x32 图标，零运行时路径依赖；macOS 深色菜单栏用 icon_as_template(true)。
    let icon = Image::from_bytes(include_bytes!("../icons/32x32.png"))?;

    let builder = TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .menu(&menu)
        .show_menu_on_left_click(false)   // 关键：左键走 Click 事件而非弹菜单
        .on_menu_event(|app, event| match event.id().as_ref() {
            MENU_TOGGLE => toggle_main_window(app),
            MENU_QUIT   => exit_app(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up, ..
            } = event {
                toggle_main_window(tray.app_handle());
            }
        });
    #[cfg(target_os = "macos")]
    let builder = builder.icon_as_template(true);
    let _tray = builder.build(app)?;   // 必须持有返回值，否则托盘被 drop
    Ok(())
}

pub fn main_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    app.get_webview_window("main")
}
pub fn toggle_main_window(app: &AppHandle) {
    if let Some(w) = main_window(app) {
        if w.is_visible().unwrap_or(false) { let _ = w.hide(); }
        else { show_main_window(app); }
    }
}
pub fn show_main_window(app: &AppHandle) {
    if let Some(w) = main_window(app) { let _ = w.show(); let _ = w.set_focus(); }
}
pub fn hide_main_window(app: &AppHandle) {
    if let Some(w) = main_window(app) { let _ = w.hide(); }
}
pub fn exit_app(app: &AppHandle) { app.exit(0); }   // 直接退出，不警告、不 shutdown_all
```

**④ 修改 `src-tauri/src/lib.rs`**

- `:10` 附近新增 `mod close_behavior; mod tray;`
- `:16` 的 `use tauri::{...}` 增补 `CloseRequestedApi` 需要的能力（实际用 `WindowEvent::CloseRequested { api, .. }`，`api.prevent_close()` 无需额外 import）。
- `setup`（:152）内，在 `app.manage(window_store)`（:180）之后追加：

```rust
let close_store = close_behavior::CloseBehaviorStore::new(base_dir.clone());
app.manage(close_store.clone());
if let Err(err) = tray::create_tray(app.handle()) {
    eprintln!("[usopp] 托盘初始化失败: {err}");   // 失败不阻断主流程
}
```

- `on_window_event`（:168）改造 `CloseRequested` 分支：

```rust
WindowEvent::CloseRequested { api, .. } => {
    // 顺序强约束：先 flush 尺寸（隐藏也要保存），再拦截，再决策。
    flush_window_size(&writer_window, &writer_store, &writer_last, true);
    api.prevent_close();
    let mode = close_store_for_event.load().mode;   // setup 里 clone 一个 store 进闭包
    match mode {
        close_behavior::CloseMode::Tray => tray::hide_main_window(app_handle_for_event),
        close_behavior::CloseMode::Exit => tray::exit_app(app_handle_for_event),
        close_behavior::CloseMode::Ask => {
            use tauri::Emitter;
            if let Err(err) = app_handle_for_event.emit("app://close-behavior-request", ()) {
                eprintln!("[usopp] 推送关闭询问失败: {err}");
            }
        }
    }
}
```

  > 闭包需要 `app_handle.clone()` 与 `close_store.clone()` 两个额外捕获变量（`setup` 中提前 `let app_handle = app.handle().clone();`）。

- `invoke_handler`（:195）末尾追加三项（既有 22 项原样保留）：

```rust
commands::get_close_behavior,
commands::set_close_behavior,
commands::respond_close_choice,
```

**⑤ 修改 `src-tauri/src/commands.rs`** —— 新增 3 命令，全部返回 `ApiResponse<T>`

```rust
#[tauri::command]
pub fn get_close_behavior(app: AppHandle) -> ApiResponse<CloseBehavior> {
    let store = app.state::<CloseBehaviorStore>();
    ApiResponse::success(store.load())
}

/// 入参用 String 而非 enum：非法值回退 ask，避免 IPC 层直接抛错。
#[tauri::command]
pub fn set_close_behavior(app: AppHandle, mode: String) -> ApiResponse<()> {
    let store = app.state::<CloseBehaviorStore>();
    let behavior = CloseBehavior { mode: CloseMode::from_str(&mode) };
    ApiResponse::from_result(store.save(behavior))
}

/// 首次询问后前端调用：写偏好 + 立即执行 hide/exit。
#[tauri::command]
pub fn respond_close_choice(app: AppHandle, mode: String) -> ApiResponse<()> {
    let mode = CloseMode::from_str(&mode);
    if mode == CloseMode::Ask {
        return ApiResponse::from_error(RelayError::invalid_param("close behavior", "ask 不能作为最终选择"));
    }
    let store = app.state::<CloseBehaviorStore>();
    if let Err(err) = store.save(CloseBehavior { mode }) {
        return ApiResponse::from_error(err);
    }
    match mode {
        CloseMode::Tray => crate::tray::hide_main_window(&app),
        CloseMode::Exit => crate::tray::exit_app(&app),   // 进程立即退出，响应可能来不及回
    }
    ApiResponse::success(())
}
```

#### 1.5 前端改造要点（`src/prototypeBridge.ts`）

1. **删除旧拦截**：整体移除 `setupExitConfirmation`（:348-393）及其调用（:1660），删除 `EXIT_CONFIRM_MARKER` / `EXIT_CONFIRM_STYLE_ID` / `ExitConfirmDialog` / `createExitConfirmDialog` / `_exitConfirmationUnlisten`。这是方案 A 的前置条件。
2. **保留 Windows 自绘关闭按钮**：`setupWindowsWindowControls`（:123-217）不动；其 `data-win-action="close"` → `appWindow.close()` 自然触发 Rust `CloseRequested`，链路自动接管。注释（:119）更新为「关闭按钮走 Rust 关闭行为决策」。
3. **新增首次询问弹窗**：仿 `createExitConfirmDialog` 的 DOM/CSS 运行时注入方式（复用 `.modal-mask/.modal/.btn`，HMR 重入保护、Esc/遮罩/X 取消、取消时默认聚焦安全项），三按钮：`最小化到托盘（后台运行）` / `退出应用` / `取消`。取消 = 关弹窗、不写偏好、窗口保持显示（下次点 X 再问）。
4. **新增事件监听**：`listen("app://close-behavior-request", () => dialog.open())`，在 `bridge` 构造后、`if (isTauri)` 块内**尽早注册**（与 `registerRelayEvents` 同级）。加 `isOpen` 守卫防连点重入。
5. **新增 IPC 封装**：在 `UsoppBridge` 上暴露 `getCloseBehavior() / setCloseBehavior(mode) / respondCloseChoice(mode)`，内部走既有 `invokeCommand<T>`（`@/utils/ipc`），不新增依赖。
6. **设置开关接线**：在 `settingsChange`（index.html:3042-3079）wired 区新增一行 `if (key === 'minimizeToTray' && usopp.isTauri) void usopp.setCloseBehavior(value ? 'tray' : 'exit');`；并在启动时 `getCloseBehavior()` 回填 checkbox 勾选态（`mode === 'tray'`）。**注意**：该改动必须落在 `/* __USOPP_WIRED_BEGIN__ settingsChange */ … END */` 之间，且需同步更新冻结快照或跑 `scripts/prototype-sync-check.mjs` 校验；若校验要求快照一致，优先改为**在 bridge 内自行绑定该 checkbox 的 change 监听**（用 `document.querySelector('#settingsModal [data-setting="minimizeToTray"]')`），从而**零改 index.html**。
7. **非 Tauri 降级**：`isTauri === false` 时不注册事件监听、不注入弹窗、不接线 IPC；浏览器预览的窗口关闭行为完全不变（无拦截）。

#### 1.6 事件与命令契约（新增项）

| 类型 | 名称 | 方向 | 入参 | 返回 |
|---|---|---|---|---|
| 事件 | `app://close-behavior-request` | Rust→前端 | 无 payload（`()`） | — |
| 命令 | `get_close_behavior` | 前端→Rust | 无 | `ApiResponse<{ mode: "ask"\|"tray"\|"exit" }>` |
| 命令 | `set_close_behavior` | 前端→Rust | `mode: string` | `ApiResponse<null>` |
| 命令 | `respond_close_choice` | 前端→Rust | `mode: "tray"\|"exit"` | `ApiResponse<null>` |

> 所有命令沿用 `{code, data, message}`（`error.rs:118-175`）；非法 mode 用 `RelayError::invalid_param` 包装，**不返回裸 Result**。

### 2. 文件清单（相对 `/Users/megadron/Projects/usopp`）

| 文件 | 改动类型 | 说明 |
|---|---|---|
| `src-tauri/Cargo.toml` | 修改 | `tauri` 增加 `features = ["tray-icon"]` |
| `src-tauri/src/close_behavior.rs` | **新增** | `CloseMode` / `CloseBehavior` / `CloseBehaviorStore` + `#[cfg(test)]` 单测 |
| `src-tauri/src/tray.rs` | **新增** | 托盘构建、菜单、单击切换、hide/show/exit 辅助函数 |
| `src-tauri/src/lib.rs` | 修改 | mod 声明、setup 装配 store+tray、`CloseRequested` 拦截分派、注册 3 命令 |
| `src-tauri/src/commands.rs` | 修改 | 新增 3 个 IPC 命令 |
| `src/types/events.ts` | 修改 | 新增 `APP_EVENTS = { CLOSE_BEHAVIOR_REQUEST: "app://close-behavior-request" }` |
| `src/prototypeBridge.ts` | 修改 | 移除旧退出确认；新增询问弹窗/事件监听/IPC 封装/设置开关接线 |
| `index.html` | **尽量不改** | 复用现有 `minimizeToTray` 开关；接线优先放 bridge 内。若必须改，仅限 `settingsChange` wired 区 |
| `src/__tests__/trayCloseBehavior.spec.ts` | **新增** | 前端单测：偏好封装、降级、重入守卫 |
| `scripts/prototype-sync-check.mjs` | 只读验收 | 用来确认原型 wired 区未被破坏，不修改脚本 |

设计文档（本次产出）：`docs/08-tray-background-design.md`、`docs/tray-class-diagram.mermaid`、`docs/tray-sequence-diagram.mermaid`。

### 3. 数据结构与接口（classDiagram）

> 图源文件：`docs/tray-class-diagram.mermaid`

```mermaid
classDiagram
    class CloseMode {
        <<enumeration>>
        Ask
        Tray
        Exit
    }
    class CloseBehavior {
        +mode: CloseMode
        +from_json(json: str) CloseBehavior
        +to_json() Result~str, RelayError~
    }
    class CloseBehaviorStore {
        -path: PathBuf
        +new(base_dir: PathBuf) CloseBehaviorStore
        +with_path(path: PathBuf) CloseBehaviorStore
        +load() CloseBehavior
        +save(behavior: CloseBehavior) Result~void, RelayError~
    }
    class TrayService {
        <<service: tray.rs>>
        +create_tray(app: AppHandle) Result
        +toggle_main_window(app: AppHandle) void
        +hide_main_window(app: AppHandle) void
        +show_main_window(app: AppHandle) void
        +exit_app(app: AppHandle) void
    }
    class CloseRequestHandler {
        <<service: lib.rs setup>>
        +handle(api: CloseRequestedApi) void
        +dispatch(mode: CloseMode) void
    }
    class Commands {
        <<tauri commands>>
        +get_close_behavior(app) ApiResponse~CloseBehavior~
        +set_close_behavior(app, mode: String) ApiResponse~void~
        +respond_close_choice(app, mode: String) ApiResponse~void~
    }
    class WindowStateStore {
        <<existing>>
        +flush_window_size(force: bool) void
    }
    class RelayManager {
        <<existing: 生命周期绑定 AppHandle>>
        +shutdown_all() void
    }
    class CloseBehaviorBridge {
        <<frontend>>
        +listenCloseRequest() void
        +respond(mode: String) Promise
        +setMode(mode: String) Promise
        +readMode() Promise~String~
        +syncSettingToggle() Promise~void~
    }
    class CloseBehaviorDialog {
        <<frontend: 运行时注入>>
        -isOpen: boolean
        +open() void
        +close() void
        +onChoice(mode: String) void
        +onCancel() void
    }
    class WindowsWindowControls {
        <<existing>>
        +close() void
    }

    CloseBehavior "1" --> "1" CloseMode
    CloseBehaviorStore "1" --> "0..1" CloseBehavior : 原子读写 JSON
    CloseRequestHandler --> CloseBehaviorStore : load()
    CloseRequestHandler --> TrayService : hide/exit
    CloseRequestHandler --> WindowStateStore : flush(force=true) 保留
    CloseRequestHandler ..> CloseBehaviorBridge : emit app://close-behavior-request (Ask)
    Commands --> CloseBehaviorStore : save
    Commands --> TrayService : respond 执行 hide/exit
    CloseBehaviorBridge ..> Commands : IPC
    CloseBehaviorBridge --> CloseBehaviorDialog : open()/close()
    CloseBehaviorDialog --> CloseBehaviorBridge : onChoice → respond(mode)
    WindowsWindowControls ..> CloseRequestHandler : close() 触发 CloseRequested
    TrayService ..> RelayManager : exit 时进程退出，socket 由 OS 回收
```

### 4. 程序调用流（sequenceDiagram）

> 图源文件：`docs/tray-sequence-diagram.mermaid`，覆盖 7 个场景：首次询问 / 已存 tray / 已存 exit / 托盘左键 / 托盘右键 / 设置开关 / 单实例恢复。

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant W as main 窗口
    participant B as prototypeBridge.ts
    participant R as Rust on_window_event
    participant S as CloseBehaviorStore
    participant T as TrayService

    Note over U,R: 场景一：首次点关闭（ask）
    U->>W: 点系统 X / 自绘关闭
    W->>R: WindowEvent::CloseRequested { api }
    R->>R: flush_window_size(force=true)
    R->>R: api.prevent_close()
    R->>S: load() → Ask
    R-->>B: emit app://close-behavior-request
    B->>B: dialog.open()（isOpen 守卫）
    B-->>U: 弹窗「最小化到托盘 / 退出应用」
    U->>B: 选「最小化到托盘」
    B->>R: invoke respond_close_choice("tray")
    R->>S: save(tray)
    R->>T: hide_main_window()
    Note over W: 窗口隐藏，转发继续运行

    Note over U,R: 场景二：后续点关闭（tray）— 无弹窗直接 hide
    U->>W: 点系统 X
    W->>R: CloseRequested
    R->>R: flush + prevent_close()
    R->>S: load() → Tray
    R->>T: hide_main_window()

    Note over U,R: 场景三：偏好 exit
    U->>W: 点系统 X
    W->>R: CloseRequested
    R->>S: load() → Exit
    R->>T: exit_app() → app.exit(0)

    Note over U,T: 场景四：托盘左键单击切换
    U->>T: TrayIconEvent::Click { Left, Up }
    T->>T: toggle_main_window()
    alt 可见
        T-->>W: hide()
    else 隐藏
        T-->>W: show() + set_focus()
    end

    Note over U,T: 场景五：托盘右键菜单
    U->>T: 菜单「显示/隐藏窗口」→ toggle_main_window()
    U->>T: 菜单「退出」→ exit_app()

    Note over B,S: 场景六：设置开关
    B->>R: invoke get_close_behavior()
    R->>S: load()
    R-->>B: ApiResponse{mode}
    B->>B: 回填 minimizeToTray 勾选态
    U->>B: 拨动开关
    B->>R: invoke set_close_behavior("tray"/"exit")
    R->>S: save()（只写偏好）

    Note over U,R: 场景七：单实例恢复隐藏窗口
    U->>R: 第二实例启动
    R->>R: mark_second_instance()
    R-->>W: show() + set_focus()
```

### 5. 风险与边界

1. **双拦截（最高优先级）**：旧 `setupExitConfirmation` 的 `onCloseRequested` + `preventDefault` 必须先移除，否则与 `api.prevent_close()` 双弹窗。**T02 必须在 T01 上线前/同时完成**，不可分批发布中间态。
2. **Tauri 2 feature 与平台差异**：
   - `tray-icon` feature 必加（Cargo.toml），否则 `TrayIconBuilder` 不存在。
   - `show_menu_on_left_click(false)` 是实现「左键单击 toggle」的关键；不设则左键弹菜单。
   - **macOS 状态栏通常不派发右键 Click 事件**，用户决策 2 的「右键菜单」在 macOS 上可能无法触发（Windows/Linux 正常）。macOS 深色菜单栏需 `icon_as_template(true)`。
   - 托盘 builder 返回值必须持有（`let _tray = ...build()?`），否则托盘立即被 drop。
3. **`prevent_close` 与尺寸 flush 协调**：`flush_window_size(force=true)` **必须保留且先行**——窗口隐藏也是一次"关闭"，尺寸仍应落盘；顺序为 `flush → prevent_close → dispatch`。现有 :172-175 的 force flush 逻辑原样搬入新分支。
4. **隐藏后转发继续**：`RelayManager` 由 `app.manage` 持有，生命周期绑定 `AppHandle`，与窗口可见性无关；`window.hide()` 不 drop 实例、不断开 TCP/UDP。**无需额外保活代码**。
5. **非 Tauri 降级**：无 Tauri 时不注册事件、不注入弹窗、不接线 IPC，浏览器关闭行为不变；`invokeCommand` 在非 Tauri 下已有错误返回机制，封装函数需吞掉错误不抛未捕获异常。
6. **退出清理**：按用户决策 3，`app.exit(0)` **直接退出、不调用 `shutdown_all`、不警告**。`tauri-plugin-single-instance` 锁与 updater 无后台常驻任务，进程退出即释放；socket 由 OS 回收。
7. **首次询问时序竞态**：`emit` 若发生在前端 `listen` 注册前，事件丢失 → 窗口被 prevent 但无弹窗（卡在可见态）。缓解：bridge 顶层尽早注册监听（与 relay 事件同级、不依赖 await 其它初始化）。极端竞态窗口极小（用户点 X 必在 UI 就绪之后）；如需绝对可靠，可加 `pending_ask: AtomicBool` + 前端就绪后 `get_close_behavior` 拉取补救（列为可选增强，本次不做）。
8. **原型同步校验**：任何 `index.html` 改动都落在 `__USOPP_WIRED_*` 保护区，必须跑 `node scripts/prototype-sync-check.mjs`。**设计上优先零改 index.html**，把开关接线放 bridge 内，规避此风险。
9. **`respond_close_choice("exit")` 的 IPC 响应**：`app.exit(0)` 会立即终止进程，前端 `invoke` 的 Promise 可能 reject。前端调用后应直接关弹窗、不在 `.then` 里做关键状态更新。

### 6. Anything UNCLEAR（待主理人/用户拍板）

1. **macOS 右键菜单**：macOS 状态栏对右键事件支持有限，决策 2 的「右键菜单含显示/隐藏、退出」在 macOS 上可能无法原生触发。是否接受「macOS 左键 toggle + 右键尽力而为」？是否需要在 macOS 改为左键弹菜单（与决策 2 有偏差）？**建议：先按 Windows/Linux 完整实现，macOS 以左键 toggle 为主，实机验证后再定。**
2. **设置开关的 ask 态展示**：默认偏好 `ask`，而设置页开关是布尔且原型默认 `true`。启动时若 `mode === "ask"`， checkbox 显示勾选（tray）还是不勾选（exit）？**建议显示勾选（与原型默认一致），不主动写盘**；用户首次点 X 后由询问框决定真实值。
3. **是否提供「重置为每次询问」**：设计未暴露写回 `ask` 的入口。如需在设置页提供「每次询问」，需 `set_close_behavior("ask")` 并明确 UI 位置。
4. **托盘图标样式**：是否用 `icon_as_template(true)`（macOS 黑色/白色模板图标，适配深色菜单栏）？设计默认**开启**；若品牌要求彩色图标需关闭。
5. **退出是否优雅停转发**：决策 3 明确直接退出（不 `shutdown_all`）。若有数据落盘完整性要求需重新确认；设计按"直接退出"实现。
6. **`prevent_close` 在窗口被其他途径关闭时**：如 `app.exit(0)`（托盘退出）不经过 `CloseRequested`，不受影响；`shutdown_all` 也不关窗口。无遗漏。

---

## Part B · 任务分解

### 7. Required Packages

```
- tauri (已有 v2) : 启用 features = ["tray-icon"]，提供 TrayIconBuilder / tauri::menu / tauri::image
- @tauri-apps/api (已有) : listen / invoke，无需新增 npm 包
- serde / serde_json (已有) : CloseBehavior 序列化
```
> 说明：本增量**不引入任何新第三方包**，仅启用 Tauri 既有 crate feature。

### 8. 任务列表（按依赖排序，4 个任务）

#### T01 · 项目基础设施：Rust 托盘与偏好内核
- **优先级**：P0
- **依赖**：无
- **源文件**：
  - `src-tauri/Cargo.toml`（启用 `tray-icon` feature）
  - `src-tauri/src/close_behavior.rs`（**新增**：`CloseMode`/`CloseBehavior`/`CloseBehaviorStore`）
  - `src-tauri/src/tray.rs`（**新增**：`create_tray`/`toggle`/`hide`/`show`/`exit`）
  - `src-tauri/src/lib.rs`（`mod` 声明、setup 装配 store+tray、注册 3 命令的 handler 列表位）
- **验收点**：
  - `cargo check` / `cargo build` 通过，`tray-icon` feature 生效；
  - 应用启动后系统托盘出现图标（Windows/Linux 验证），左键切换窗口、右键菜单两项可见；
  - `usopp-close-behavior.json` 首次不存在时 `load()` 返回 `ask`（单测覆盖）；
  - 现有 22 个命令与窗口尺寸逻辑不受影响。

#### T02 · 关闭拦截分派与 IPC 命令
- **优先级**：P0
- **依赖**：T01
- **源文件**：
  - `src-tauri/src/lib.rs`（`CloseRequested` 分支改造：`flush → prevent_close → dispatch`，闭包捕获 `app_handle`/`close_store`）
  - `src-tauri/src/commands.rs`（新增 `get_close_behavior`/`set_close_behavior`/`respond_close_choice`）
  - `src-tauri/src/tray.rs`（补 `hide_main_window` 供命令复用、错误分支处理）
- **验收点**：
  - 点系统 X 不再直接退出（窗口保持或被隐藏），首次 `emit` 事件可被前端收到；
  - `ask` → emit、`tray` → hide、`exit` → app.exit(0) 三分支行为正确；
  - 3 个命令返回 `{code,data,message}`，非法 mode 返回 4005 而非 panic；
  - 尺寸 flush 在隐藏前仍执行（对比 `usopp-window-state.json` mtime/内容）。

#### T03 · 前端桥接：移除旧拦截 + 首次询问弹窗 + 设置开关
- **优先级**：P0
- **依赖**：T01（命令/事件契约）
- **源文件**：
  - `src/prototypeBridge.ts`（删除 `setupExitConfirmation` 及相关符号；新增 `CloseBehaviorDialog`、事件监听、IPC 封装、设置开关接线、非 Tauri 降级）
  - `src/types/events.ts`（新增 `APP_EVENTS.CLOSE_BEHAVIOR_REQUEST`）
  - `index.html`（**尽量零改**；如接线必须落入 `settingsChange` wired 区并过同步校验）
- **验收点**：
  - 首次点 X 只弹**一个**「最小化到托盘 / 退出应用」框（旧的「退出应用？」确认框不再出现）；
  - 选 tray → 写偏好 + 隐藏；选 exit → 写偏好 + 直接退出；取消 → 不写、窗口保持；
  - 连点 X 只弹一次（`isOpen` 守卫）；
  - 设置页开关与偏好双向同步；浏览器预览下无任何拦截、无异常；
  - `node scripts/prototype-sync-check.mjs` 通过；`npm run build`/类型检查通过。

#### T04 · 测试与集成验收
- **优先级**：P1
- **依赖**：T02、T03
- **源文件**：
  - `src-tauri/src/close_behavior.rs`（`#[cfg(test)]`：默认 ask、坏 JSON 回退、未知 mode 回退、原子写无 tmp 残留、第二实例不写）
  - `src/__tests__/trayCloseBehavior.spec.ts`（新增：IPC 封装参数、非法值降级、非 Tauri 不注册、重入守卫）
  - `scripts/prototype-sync-check.mjs`（只读执行，确认原型 wired 区完整）
- **验收点**：
  - Rust `cargo test` 与前端单测全绿；
  - 端到端：首次询问 → 保存 → 后续免问 → 托盘恢复 → 托盘退出，全链路通过；
  - 隐藏窗口期间转发任务持续运行（发报文验证不中断）。

### 9. Shared Knowledge（跨任务约定，工程师必读）

- **命令契约**：所有 Tauri 命令返回 `{code, data, message}`（`error.rs` 的 `ApiResponse`）；禁止裸 `Result`；非法参数用 `RelayError::invalid_param`（code 4005）。
- **命名红线**：既有 22 个命令名、`relay://data|status|error` 事件名与 payload 一律不改；新增事件用 `app://` 前缀；新增字段只出现在独立 JSON。
- **持久化红线**：`PersistedConfig` 五字段（`version/tabs/activeTabId/global/sendHistory`）**禁止新增**；偏好写入独立文件 `usopp-close-behavior.json`，与 `usopp-window-state.json` 同目录（`app_config_dir`），复用 `atomic_write_text`。
- **第二实例护栏**：偏好 store 的 `save` 必须检查 `is_second_instance()`，第二实例绝不写盘。
- **前端入口事实**：生产入口是 classic IIFE `index.html` + `src/prototypeBridge.ts`；Vue UI 已删除；不要在 `src/` 下挂载 Vue 组件。
- **原型同步**：`index.html` 的 `/* __USOPP_WIRED_BEGIN__ … */ … END */` 是保护区，改动后必须跑 `node scripts/prototype-sync-check.mjs`；优先把逻辑放 bridge 内实现零改 HTML。
- **降级**：非 Tauri（浏览器预览）不注册监听、不注入弹窗、不接线 IPC；所有 IPC 封装吞错不抛。
- **发布顺序**：T01 与 T03 不可拆成两个版本单独发布——中间态会出现 Rust 拦截但前端无弹窗（卡死）。必须同一版本发布。

### 10. 任务依赖图

```mermaid
graph TD
    T01["T01 · 基础设施<br/>Rust 托盘与偏好内核<br/>(Cargo.toml / close_behavior.rs / tray.rs / lib.rs)"]
    T02["T02 · 关闭拦截分派与 IPC<br/>(lib.rs / commands.rs / tray.rs)"]
    T03["T03 · 前端桥接<br/>移除旧拦截 + 询问弹窗 + 开关<br/>(prototypeBridge.ts / events.ts / index.html)"]
    T04["T04 · 测试与集成验收<br/>(close_behavior.rs tests / spec.ts / sync-check)"]

    T01 --> T02
    T01 --> T03
    T02 --> T04
    T03 --> T04

    note1["⚠ 发布约束：T01 + T03 必须同版发布<br/>否则中间态出现 Rust 拦截但无前端弹窗"]
    T01 -.-> note1
    T03 -.-> note1
```
