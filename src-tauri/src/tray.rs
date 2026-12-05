//! 系统托盘：左键单击切换显示/隐藏（macOS 为左键弹菜单），右键菜单「显示窗口」「退出」。
//! 「退出」只发 `usopp://tray-exit` 事件，由前端落盘配置并 destroy，不绕过持久化。
//!
//! 平台差异（用户决策 ④/⑦）：
//! - macOS 状态栏通常不派发右键事件，改为左键直接弹菜单（`show_menu_on_left_click(true)`），
//!   图标使用专用模板图（透明底 U 剪影）+ `icon_templated(icon)` 适配明暗菜单栏；
//! - Windows / Linux 左键单击 toggle、右键弹菜单（`show_menu_on_left_click(false)`）。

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
const MENU_TOGGLE: &str = ID_SHOW;
const MENU_QUIT: &str = ID_EXIT;

/// 实际内嵌的托盘图标（参考 zoro 的双平台风格）：
/// - macOS：44x44 模板图，纯黑 U 描边 + 透明背景，系统按明暗主题自动着色。
///   模板图标只取 alpha 通道，留白必须 alpha=0、笔画 alpha=255；不能复用彩色
///   主图标（32x32.png），否则 U 与背景同为不透明会退化成一整块纯色方块。
/// - Windows/Linux：32x32 彩色图，紫色圆角方块 + 白色 U 描边，
///   比直接沿用缩小的应用主图标更醒目。
/// 两份图标均由 scripts/gen-tray-icon.py 生成。
#[cfg(target_os = "macos")]
const TRAY_ICON_BYTES: &[u8] = include_bytes!("../icons/tray-template.png");
#[cfg(not(target_os = "macos"))]
const TRAY_ICON_BYTES: &[u8] = include_bytes!("../icons/tray-color.png");

/// 构建托盘并注册菜单/单击事件。
///
/// 注意：`TrayIcon` 是引用计数类型，最后一个实例 drop 时托盘会被移除。
/// 因此 build 的返回值必须交给 `app.manage()` 长期持有，不能只在函数内 `let _tray`。
pub fn create_tray(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let toggle = MenuItem::with_id(app, MENU_TOGGLE, "显示窗口", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, MENU_QUIT, "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&toggle, &quit])?;

    // 内嵌图标字节，零运行时路径依赖；按平台选择模板图 / 彩色图。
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
    if button == MouseButton::Left && button_state == MouseButtonState::Up {
        toggle_main_window(app);
    }
}

/// 菜单事件分发：兼容设计文档常量与时序图里的短名。
fn on_menu_event(app: &AppHandle, id: &str) {
    match id {
        MENU_TOGGLE | "show_hide" | "toggle_window" => toggle_main_window(app),
        MENU_QUIT | "quit" | "quit_app" => {
            // 本地语义：先通知前端落盘原型任务与配置，再由前端 destroy 窗口；
            // 事件发送失败时直接退出，避免用户点击「退出」后毫无响应。
            if let Err(err) = app.emit(EVENT_TRAY_EXIT, ()) {
                eprintln!("[usopp] 托盘退出事件发送失败: {err}");
                exit_app(app);
            }
        }
        _ => {}
    }
}

/// 主窗口句柄；窗口尚未创建/已销毁时返回 None。
pub fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("main")
}

/// 显示/隐藏切换：隐藏态由托盘或第二实例唤起时 show + focus。
pub fn toggle_main_window(app: &AppHandle) {
    if let Some(window) = main_window(app) {
        if window.is_visible().unwrap_or(false) {
            let _ = window.hide();
        } else {
            show_main_window(app);
        }
    }
}

/// 显示并聚焦主窗口（托盘恢复 / 第二实例复用同一入口语义）。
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
}