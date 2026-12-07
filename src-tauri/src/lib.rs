//! Tauri 应用装配：单实例、插件、状态管理与命令注册。

pub mod close_behavior;
pub mod commands;
pub mod error;
pub mod memory;
pub mod models;
pub mod relay;
pub mod store;
pub mod system_settings;
mod tray;
mod updater;
pub mod window_state;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Instant;

use tauri::{Emitter, LogicalSize, Manager, WebviewWindow, WindowEvent};

use crate::relay::recorder::RUNTIME_FILE;
use crate::relay::{EventSink, RelayManager};
use crate::store::ConfigStore;
use crate::window_state::{
    is_second_instance, should_flush_after, WindowState, WindowStateStore, MIN_WINDOW_HEIGHT,
    MIN_WINDOW_WIDTH,
};

/// 单调时钟原点：用于 Resized 节流，避免系统时间跳变影响判定。
static MONOTONIC_ORIGIN: OnceLock<Instant> = OnceLock::new();

fn monotonic_ms() -> u64 {
    let origin = MONOTONIC_ORIGIN.get_or_init(Instant::now);
    origin.elapsed().as_millis().max(1) as u64
}

/// 向显示器可用区域兜底；work_area 不可用则回退 Monitor::size()。
/// 可用区域小于下限时以下限为准（PRD 的下限优先）。
fn clamp_to_monitor(window: &WebviewWindow, state: WindowState) -> WindowState {
    let scale = window.scale_factor().unwrap_or(1.0);
    let scale = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };

    let available = window
        .current_monitor()
        .ok()
        .flatten()
        .and_then(|monitor| {
            let rect = monitor.work_area();
            if rect.size.width > 0 && rect.size.height > 0 {
                Some((rect.size.width, rect.size.height))
            } else {
                None
            }
        })
        .or_else(|| {
            window
                .current_monitor()
                .ok()
                .flatten()
                .map(|monitor| (monitor.size().width, monitor.size().height))
        });

    let mut width = state.width.max(MIN_WINDOW_WIDTH) as f64;
    let mut height = state.height.max(MIN_WINDOW_HEIGHT) as f64;
    if let Some((available_width, available_height)) = available {
        width = width.min(available_width as f64 / scale);
        height = height.min(available_height as f64 / scale);
    }
    // 极小显示器场景：下限优先于可用区域。
    WindowState {
        width: width.max(MIN_WINDOW_WIDTH as f64).round() as u32,
        height: height.max(MIN_WINDOW_HEIGHT as f64).round() as u32,
    }
}

/// 冷启动恢复：load → 显示器可用区域兜底 → set_size(LogicalSize) → center()。
fn restore_window_size(app: &tauri::AppHandle, store: &WindowStateStore) {
    // 第二实例既不读也不写尺寸文件，完全不干扰主实例状态。
    if is_second_instance() {
        return;
    }
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let state = clamp_to_monitor(&window, store.load());
    if let Err(err) = window.set_size(LogicalSize::new(state.width as f64, state.height as f64)) {
        eprintln!("[usopp] 恢复窗口尺寸失败: {err}");
        return;
    }
    if let Err(err) = window.center() {
        eprintln!("[usopp] 窗口居中失败: {err}");
    }
}

/// 写入：第二实例 / 非主窗口 / 最大化跳过；Resized 前导节流 300ms，
/// CloseRequested 强制 flush；两者都走 compare-and-skip。
fn flush_window_size(
    window: &WebviewWindow,
    store: &WindowStateStore,
    last_ms: &AtomicU64,
    force: bool,
) {
    if is_second_instance() || window.label() != "main" {
        return;
    }
    let now = monotonic_ms();
    let last = last_ms.load(Ordering::Acquire);
    if !should_flush_after(last, now, force) {
        return;
    }
    last_ms.store(now, Ordering::Release);

    // 最大化时窗口尺寸等于屏幕尺寸，不是用户期望的尺寸，保留上一次正常值。
    if window.is_maximized().unwrap_or(false) {
        return;
    }
    let physical = match window.inner_size() {
        Ok(size) => size,
        Err(err) => {
            eprintln!("[usopp] 读取窗口尺寸失败: {err}");
            return;
        }
    };
    let mut scale = window.scale_factor().unwrap_or(1.0);
    if !scale.is_finite() || scale <= 0.0 {
        scale = 1.0;
    }
    let state = clamp_to_monitor(
        window,
        WindowState::from_physical(physical.width, physical.height, scale),
    );
    let _ = store.save_if_changed(state);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // 第二实例绝不读写窗口尺寸文件：先立护栏，再聚焦主窗口。
            window_state::mark_second_instance();
            // 第二个实例检测到后聚焦已有主窗口，不创建新窗口。
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_fs::init())
        // 导出报文时弹出系统保存对话框，由用户选定目录与文件名。
        .plugin(tauri_plugin_dialog::init())
        // 应用自动更新：检测/下载走自定义命令（src/updater.rs，按通道覆盖端点），
        // 公钥等基础配置在 tauri.conf.json 的 plugins.updater 下。
        .plugin(tauri_plugin_updater::Builder::new().build())
        // 更新安装完成后的重启走 process 插件的 relaunch 命令。
        .plugin(tauri_plugin_process::init())
        // 开机自启：只用 Rust API（自定义命令），JS 侧无需 npm 依赖与插件 ACL。
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .setup(|app| {
            let base_dir = app
                .path()
                .app_config_dir()
                .map_err(|err| Box::new(err) as Box<dyn std::error::Error>)?;

            // 窗口尺寸记忆：可见前恢复历史值，再注册 Rust 侧写入者。
            // 原有 ConfigStore / RelayManager 装配保持完全不变。
            let window_store = WindowStateStore::new(base_dir.clone());
            // 关闭行为偏好独立存储：不新增 PersistedConfig 字段。
            let close_store = close_behavior::CloseBehaviorStore::new(base_dir.clone());
            let close_store_for_event = close_store.clone();
            let app_handle = app.handle().clone();
            restore_window_size(app.handle(), &window_store);
            let last_flush_ms = Arc::new(AtomicU64::new(0));
            if let Some(window) = app.get_webview_window("main") {
                if window.label() == "main" {
                    let writer_window = window.clone();
                    let writer_store = window_store.clone();
                    let writer_last = Arc::clone(&last_flush_ms);
                    window.on_window_event(move |event| match event {
                        WindowEvent::Resized(_) => {
                            flush_window_size(&writer_window, &writer_store, &writer_last, false);
                        }
                        WindowEvent::CloseRequested { api, .. } => {
                            // 顺序强约束：先 flush 尺寸（隐藏也是一次关闭），再拦截，再分派。
                            flush_window_size(&writer_window, &writer_store, &writer_last, true);
                            api.prevent_close();
                            match close_store_for_event.load().mode {
                                close_behavior::CloseMode::Tray => {
                                    tray::hide_main_window(&app_handle);
                                }
                                close_behavior::CloseMode::Exit => tray::exit_app(&app_handle),
                                close_behavior::CloseMode::Ask => {
                                    if let Err(err) = app_handle
                                        .emit(close_behavior::CLOSE_BEHAVIOR_REQUEST_EVENT, ())
                                    {
                                        eprintln!("[usopp] 推送关闭询问失败: {err}");
                                    }
                                }
                            }
                        }
                        _ => {}
                    });
                }
            }
            app.manage(window_store);
            app.manage(close_store);

            // 系统托盘：初始化失败只记日志，不阻断主窗口与转发链路。
            if let Err(err) = tray::create_tray(app.handle()) {
                eprintln!("[usopp] 托盘初始化失败: {err}");
            }

            // 运行时快照与配置同目录：sink 持有记录器，IPC 状态共享同一个 Arc。
            let runtime_path = base_dir.join(RUNTIME_FILE);
            let sink = EventSink::new(app.handle().clone(), runtime_path);
            if let Some(recorder) = sink.recorder() {
                app.manage(recorder);
            }
            let store = ConfigStore::new(base_dir.clone());
            let manager = Arc::new(RelayManager::new(store, sink, base_dir));
            app.manage(manager);

            // 防休眠状态：原生命令按边沿调用，状态对象由 AppHandle 长期持有。
            // 托盘已在 create_tray() 中 app.manage 保活，此处不重复初始化。
            app.manage(system_settings::SleepInhibitor::default());
            Ok(())
        })
        // 更新检测结果（Update 实例）跨命令传递，见 src/updater.rs。
        .manage(updater::PendingUpdate::default())
        .invoke_handler(tauri::generate_handler![
            commands::load_config,
            commands::save_config,
            commands::create_instance,
            commands::dispose_instance,
            commands::list_instances,
            commands::get_runtime_snapshot,
            commands::clear_instance_history,
            commands::get_memory_usage,
            commands::tcp_connect,
            commands::tcp_disconnect,
            commands::tcp_listen,
            commands::tcp_stop_listen,
            commands::udp_start,
            commands::udp_stop,
            commands::set_forward,
            commands::send_to_platform,
            commands::send_to_terminal,
            commands::shutdown_all,
            commands::export_log,
            commands::export_task_config,
            commands::get_close_behavior,
            commands::set_close_behavior,
            commands::respond_close_choice,
            commands::open_source_repo,
            updater::updater_check,
            updater::updater_download_and_install,
            system_settings::autostart_set,
            system_settings::autostart_state,
            system_settings::set_sleep_inhibition,
        ])
        .run(tauri::generate_context!())
        .expect("启动 Tauri 应用失败");
}
