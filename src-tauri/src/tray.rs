//! 系统托盘：显示主窗口 / 退出。退出只发事件，落盘由 JS 完成后再 destroy。

use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    tray::{MouseButton, TrayIcon, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, Runtime,
};

/// 托盘菜单 ID（前端不依赖这两个 ID，Rust 内部派发）。
pub const ID_SHOW: &str = "tray_show";
pub const ID_EXIT: &str = "tray_exit";
/// 托盘退出事件名：JS 收到后落盘配置并 destroy()，不经过 close-requested。
pub const EVENT_TRAY_EXIT: &str = "usopp://tray-exit";

/// 装配托盘图标与菜单；TrayIcon 由调用方 app.manage 保活。
pub fn setup_tray<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<TrayIcon<R>> {
    let show_item = MenuItem::with_id(app, ID_SHOW, "显示主窗口", true, None::<&str>)?;
    let exit_item = MenuItem::with_id(app, ID_EXIT, "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &exit_item])?;
    let icon = Image::from_bytes(include_bytes!("../icons/32x32.png"))?;

    TrayIconBuilder::new()
        .icon(icon)
        .tooltip("Usopp · TCP/UDP 数据中转工具")
        .title("Usopp")
        .menu(&menu)
        .on_menu_event(|app, event| match event.id().as_ref() {
            ID_SHOW => show_main_window(app),
            ID_EXIT => {
                if let Err(err) = app.emit(EVENT_TRAY_EXIT, ()) {
                    eprintln!("[usopp] 托盘退出事件发送失败: {err}");
                }
            }
            _ => {}
        })
        .on_tray_icon_event(|_tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                ..
            } = event
            {
                show_main_window(_tray.app_handle());
            }
        })
        .build(app)
}

/// 显示、取消最小化并聚焦主窗口；托盘点击忽略失败（窗口可能正在销毁）。
fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tray_ids_and_event_are_stable() {
        assert_eq!(ID_SHOW, "tray_show");
        assert_eq!(ID_EXIT, "tray_exit");
        assert_eq!(EVENT_TRAY_EXIT, "usopp://tray-exit");
    }
}
