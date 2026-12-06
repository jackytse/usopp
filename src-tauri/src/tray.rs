//! 系统托盘：左键单击切换显示/隐藏（macOS 为左键弹菜单），右键菜单「显示窗口」「退出」。
//!
//! 两种入口语义不同，勿混：
//! - 菜单「显示窗口」= 幂等 Show：无论窗口当前是否可见，都 show + unminimize + set_focus；
//! - 托盘左键单击 = Toggle：可见时隐藏、隐藏时显示。
//! 「退出」只发 `usopp://tray-exit` 事件，由前端落盘配置并 destroy，不绕过持久化。
//!
//! 平台差异（用户决策 ④/⑦）：
//! - macOS 状态栏通常不派发右键事件，改为左键直接弹菜单（`show_menu_on_left_click(true)`），
//!   图标使用专用模板图（透明底 U 剪影）+ `icon_templated(icon)` 适配明暗菜单栏；
//! - Windows / Linux 左键单击 toggle、右键弹菜单（`show_menu_on_left_click(false)`）。
//! - 托盘图标按平台三选一（互斥且穷尽）：macOS 用模板图，Windows 沿用应用主图标
//!   （32x32.png，与 bundle / 窗口图标一致），Linux 保留专用彩色托盘图。

use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder},
    AppHandle, Emitter, Manager, WebviewWindow,
};

/// 托盘菜单 ID（前端不依赖这两个 ID，Rust 内部派发）。
pub const ID_SHOW: &str = "tray_show";
pub const ID_EXIT: &str = "tray_exit";
/// 托盘退出事件名：JS 收到后落盘配置并 destroy()，不经过 close-requested。
pub const EVENT_TRAY_EXIT: &str = "usopp://tray-exit";

const TRAY_ID: &str = "main-tray";
/// 「显示窗口」菜单项 ID：幂等显示，不是 toggle（历史 bug 就出在这里）。
const MENU_SHOW: &str = ID_SHOW;
const MENU_QUIT: &str = ID_EXIT;

/// 实际内嵌的托盘图标，按平台选择（互斥且穷尽，避免未使用常量告警）：
/// - macOS：44x44 模板图（tray-template.png），纯黑 U 描边 + 透明背景，
///   系统按明暗主题自动着色。模板图标只取 alpha 通道，留白必须 alpha=0、
///   笔画 alpha=255；不能复用彩色主图标，否则 U 与背景同为不透明会退化成
///   一整块纯色方块。
/// - Windows：沿用应用主图标 32x32.png（紫色渐变圆角方块 + 白色 U），
///   与 tauri.conf.json 的 bundle.icon 及窗口图标保持视觉一致。
/// - Linux：保留专用彩色托盘图 32x32.png（tray-color.png，蓝色圆角边框 + 蓝色 U）。
/// 模板图与专用彩色托盘图由 scripts/gen-tray-icon.py 生成。
#[cfg(target_os = "macos")]
const TRAY_ICON_BYTES: &[u8] = include_bytes!("../icons/tray-template.png");
#[cfg(target_os = "windows")]
const TRAY_ICON_BYTES: &[u8] = include_bytes!("../icons/32x32.png");
#[cfg(target_os = "linux")]
const TRAY_ICON_BYTES: &[u8] = include_bytes!("../icons/tray-color.png");

/// 托盘交互动作：把「菜单 → 动作」与「左键 → 动作」的判定抽成纯函数，
/// 使「菜单显示窗口 = 幂等显示，不是 toggle」可被单测直接锁定。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TrayMenuAction {
    /// 菜单「显示窗口」：show + unminimize + focus，窗口已可见时保持可见。
    Show,
    /// 托盘左键单击：显示/隐藏切换；菜单事件绝不应产生此动作。
    Toggle,
    /// 菜单「退出」：通知前端落盘后退出。
    Exit,
    /// 未知菜单 ID / 非左键点击：忽略。
    None,
}

/// 菜单 ID → 动作（纯函数）。兼容设计文档常量与时序图里的短名。
fn menu_action_for(id: &str) -> TrayMenuAction {
    match id {
        // 「显示窗口」= 幂等显示；窗口可见时点它不能再隐藏窗口。
        MENU_SHOW | "show_hide" | "toggle_window" => TrayMenuAction::Show,
        MENU_QUIT | "quit" | "quit_app" => TrayMenuAction::Exit,
        _ => TrayMenuAction::None,
    }
}

/// 托盘图标点击 → 动作：仅左键抬起切换，避免按下/抬起各触发一次。
fn tray_click_action(button: MouseButton, button_state: MouseButtonState) -> TrayMenuAction {
    if button == MouseButton::Left && button_state == MouseButtonState::Up {
        TrayMenuAction::Toggle
    } else {
        TrayMenuAction::None
    }
}

/// 构建托盘并注册菜单/单击事件。
///
/// 注意：`TrayIcon` 是引用计数类型，最后一个实例 drop 时托盘会被移除。
/// 因此 build 的返回值必须交给 `app.manage()` 长期持有，不能只在函数内 `let _tray`。
pub fn create_tray(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let show_item = MenuItem::with_id(app, MENU_SHOW, "显示窗口", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, MENU_QUIT, "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &quit])?;

    // 内嵌图标字节，零运行时路径依赖；macOS 模板图 / Windows 应用主图标 / Linux 彩色图。
    let icon = Image::from_bytes(TRAY_ICON_BYTES)?;

    #[cfg(target_os = "macos")]
    {
        // macOS：左键弹菜单（状态栏无可靠右键），模板图标随菜单栏明暗自动反色。
        let tray = TrayIconBuilder::with_id(TRAY_ID)
            .icon_templated(icon)
            .menu(&menu)
            .show_menu_on_left_click(true)
            .on_menu_event(|app, event| on_menu_event(app, event.id().as_ref()))
            .build(app)?;
        app.manage(tray);
    }

    #[cfg(not(target_os = "macos"))]
    {
        use tauri::tray::TrayIconEvent;

        // Windows / Linux：左键走 Click 事件 toggle，右键由系统弹菜单。
        let tray = TrayIconBuilder::with_id(TRAY_ID)
            .icon(icon)
            .menu(&menu)
            .show_menu_on_left_click(false)
            .on_menu_event(|app, event| on_menu_event(app, event.id().as_ref()))
            .on_tray_icon_event(|tray, event| {
                if let TrayIconEvent::Click {
                    button,
                    button_state,
                    ..
                } = event
                {
                    on_tray_click(tray.app_handle(), button, button_state);
                }
            })
            .build(app)?;
        app.manage(tray);
    }

    Ok(())
}

/// 托盘单击分发：仅左键抬起切换窗口，避免按下/抬起各触发一次。
/// macOS 左键用于弹菜单，故此函数在 macOS 构建中不被调用。
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn on_tray_click(app: &AppHandle, button: MouseButton, button_state: MouseButtonState) {
    if tray_click_action(button, button_state) == TrayMenuAction::Toggle {
        toggle_main_window(app);
    }
}

/// 菜单事件分发：先由纯函数 `menu_action_for` 判定动作，再执行。
/// 注意：菜单「显示窗口」走 `show_main_window`（幂等显示），
/// 只有托盘左键单击才走 `toggle_main_window`（显示/隐藏切换）。
fn on_menu_event(app: &AppHandle, id: &str) {
    match menu_action_for(id) {
        TrayMenuAction::Show => show_main_window(app),
        // 菜单不应产生 Toggle；保留此分支仅用于显式区分两种语义，单测会锁定菜单不走这里。
        TrayMenuAction::Toggle => toggle_main_window(app),
        TrayMenuAction::Exit => {
            // 本地语义：先通知前端落盘原型任务与配置，再由前端 destroy 窗口；
            // 事件发送失败时直接退出，避免用户点击「退出」后毫无响应。
            if let Err(err) = app.emit(EVENT_TRAY_EXIT, ()) {
                eprintln!("[usopp] 托盘退出事件发送失败: {err}");
                exit_app(app);
            }
        }
        TrayMenuAction::None => {}
    }
}

/// 主窗口句柄；窗口尚未创建/已销毁时返回 None。
pub fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("main")
}

/// 显示/隐藏切换：仅用于托盘左键单击。隐藏态由托盘或第二实例唤起时 show + focus。
pub fn toggle_main_window(app: &AppHandle) {
    if let Some(window) = main_window(app) {
        if window.is_visible().unwrap_or(false) {
            let _ = window.hide();
        } else {
            show_main_window(app);
        }
    }
}

/// 显示并聚焦主窗口（菜单「显示窗口」 / 托盘恢复 / 第二实例复用同一入口语义）。
/// 幂等：窗口已可见且未最小化时重复调用无副作用，绝不会隐藏窗口。
pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = main_window(app) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// 隐藏主窗口：不销毁 Webview，RelayManager 绑定 AppHandle 继续转发。
pub fn hide_main_window(app: &AppHandle) {
    if let Some(window) = main_window(app) {
        let _ = window.hide();
    }
}

/// 直接退出（用户决策 ③）：不警告、不 shutdown_all；socket 由 OS 回收。
pub fn exit_app(app: &AppHandle) {
    app.exit(0);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 托盘菜单 ID 与退出事件名是前端/测试共同依赖的契约，禁止漂移。
    #[test]
    fn tray_ids_and_event_are_stable() {
        assert_eq!(ID_SHOW, "tray_show");
        assert_eq!(ID_EXIT, "tray_exit");
        assert_eq!(EVENT_TRAY_EXIT, "usopp://tray-exit");
    }

    /// 回归（菜单语义）：「显示窗口」必须幂等显示，不能退回 toggle——
    /// 用户报告的错误行为是窗口已可见时点菜单反而被隐藏。
    /// 覆盖设计文档常量与时序图短名，防止别名绕过修复。
    #[test]
    fn show_window_menu_maps_to_idempotent_show_not_toggle() {
        for id in [ID_SHOW, "show_hide", "toggle_window"] {
            assert_eq!(
                menu_action_for(id),
                TrayMenuAction::Show,
                "菜单 ID {id} 必须映射为幂等 Show"
            );
            assert_ne!(
                menu_action_for(id),
                TrayMenuAction::Toggle,
                "菜单 ID {id} 不能走左键的 Toggle 语义"
            );
        }
    }

    /// 菜单「退出」及其别名仍映射为 Exit，事件契约不变。
    #[test]
    fn quit_menu_ids_map_to_exit() {
        for id in [ID_EXIT, "quit", "quit_app"] {
            assert_eq!(
                menu_action_for(id),
                TrayMenuAction::Exit,
                "菜单 ID {id} 必须映射为 Exit"
            );
        }
    }

    /// 未知菜单 ID 必须被忽略，不能误触显示/隐藏或退出。
    #[test]
    fn unknown_menu_id_is_ignored() {
        for id in ["", "unknown", "tray_exit_extra", "show_window"] {
            assert_eq!(
                menu_action_for(id),
                TrayMenuAction::None,
                "未知菜单 ID {id} 必须被忽略"
            );
        }
    }

    /// 锁定既有交互：托盘左键抬起仍是 Toggle，按下/右键不得触发。
    #[test]
    fn tray_left_click_up_still_toggles() {
        assert_eq!(
            tray_click_action(MouseButton::Left, MouseButtonState::Up),
            TrayMenuAction::Toggle
        );
        assert_eq!(
            tray_click_action(MouseButton::Left, MouseButtonState::Down),
            TrayMenuAction::None
        );
        assert_eq!(
            tray_click_action(MouseButton::Right, MouseButtonState::Up),
            TrayMenuAction::None
        );
    }

    /// 模板图标路径需与 macOS 分支的 include_bytes! 保持一致。
    const TEMPLATE_ICON_BYTES: &[u8] = include_bytes!("../icons/tray-template.png");

    /// 读取 RGBA 行主序图像中指定像素的 alpha 通道。
    fn alpha_at(rgba: &[u8], width: usize, x: usize, y: usize) -> u8 {
        rgba[(y * width + x) * 4 + 3]
    }

    /// 回归测试：模板图标必须是「透明底 + 圆角边框 + 不透明 U 描边」，
    /// 否则 macOS 模板化后只剩色块。图标为 44x44（2x 屏约 22pt，参考 zoro）。
    #[test]
    fn template_icon_alpha_mask_is_a_readable_u() {
        const SIZE: usize = 44;
        let icon = Image::from_bytes(TEMPLATE_ICON_BYTES).expect("模板图标必须可解码");
        assert_eq!((icon.width(), icon.height()), (SIZE as u32, SIZE as u32));
        let rgba = icon.rgba();
        assert_eq!(rgba.len(), SIZE * SIZE * 4);

        // 四角完全透明：模板化后不产生背景色块（圆角外）。
        assert_eq!(alpha_at(rgba, SIZE, 0, 0), 0);
        assert_eq!(alpha_at(rgba, SIZE, 43, 43), 0);

        // 细线圆角边框存在（左右中点，半透明抗锯齿故阈值低）。
        assert!(alpha_at(rgba, SIZE, 4, 22) > 60);
        assert!(alpha_at(rgba, SIZE, 39, 22) > 60);

        // U 的两条竖笔画可见，中间为空：
        // 若中间变不透明，模板化后退化为色块（历史 bug 的核心断言）。
        assert!(alpha_at(rgba, SIZE, 14, 22) > 100);
        assert!(alpha_at(rgba, SIZE, 29, 22) > 100);
        assert!(alpha_at(rgba, SIZE, 22, 22) < 32);

        // 底部弧线可见，保证形状是 U 而不是两条竖线。
        assert!(alpha_at(rgba, SIZE, 22, 30) > 100);

        // 不透明像素占比应落在合理区间：细线描边既不是整块实心，也不是空图。
        let opaque = rgba.chunks_exact(4).filter(|px| px[3] > 128).count();
        assert!(
            (150..=700).contains(&opaque),
            "不透明像素数异常：{opaque}"
        );
    }

    /// 回归测试：Windows 托盘图标必须沿用应用主图标 32x32.png，
    /// 不得退回专用彩色托盘图（与应用主图标视觉不一致）。
    #[cfg(target_os = "windows")]
    #[test]
    fn windows_tray_icon_uses_app_icon_bytes() {
        const APP_ICON_BYTES: &[u8] = include_bytes!("../icons/32x32.png");
        const TRAY_COLOR_BYTES: &[u8] = include_bytes!("../icons/tray-color.png");

        // 与 tauri.conf.json bundle.icon / 窗口图标同源：逐字节一致。
        assert_eq!(
            TRAY_ICON_BYTES, APP_ICON_BYTES,
            "Windows 托盘图标必须逐字节沿用应用主图标 32x32.png"
        );

        // 解码后尺寸为 32x32，防止主图标被换成其他规格。
        let icon = Image::from_bytes(TRAY_ICON_BYTES).expect("Windows 托盘图标必须可解码");
        assert_eq!((icon.width(), icon.height()), (32, 32));
        assert_eq!(icon.rgba().len(), 32 * 32 * 4);

        // 与旧专用托盘图字节不同，防止有人改回 tray-color.png。
        assert_ne!(
            TRAY_ICON_BYTES, TRAY_COLOR_BYTES,
            "Windows 托盘图标不能退回专用 tray-color.png"
        );
    }
}
