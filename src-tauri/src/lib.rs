//! Tauri 应用装配：单实例、插件、状态管理与命令注册。

pub mod commands;
pub mod error;
pub mod models;
pub mod relay;
pub mod store;
mod updater;

use std::sync::Arc;
use std::time::Duration;

use tauri::Manager;

use crate::relay::{EventSink, RelayManager};
use crate::store::ConfigStore;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // 第二个实例检测到后聚焦已有主窗口，不创建新窗口。
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_fs::init())
        // 应用自动更新：检测/下载走自定义命令（src/updater.rs，按通道覆盖端点），
        // 公钥等基础配置在 tauri.conf.json 的 plugins.updater 下。
        .plugin(tauri_plugin_updater::Builder::new().build())
        // 更新安装完成后的重启走 process 插件的 relaunch 命令。
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            let base_dir = app
                .path()
                .app_config_dir()
                .map_err(|err| Box::new(err) as Box<dyn std::error::Error>)?;
            let store = ConfigStore::new(base_dir);
            let sink = EventSink::new(app.handle().clone());
            let manager = Arc::new(RelayManager::new(store, sink.clone()));
            app.manage(manager.clone());

            let watcher_manager = manager.clone();
            let watcher_sink = sink.clone();
            tauri::async_runtime::spawn(async move {
                let mut ticker = tokio::time::interval(Duration::from_millis(500));
                loop {
                    ticker.tick().await;
                    watcher_manager.evaluate_all(&watcher_sink).await;
                }
            });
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
            commands::tcp_connect,
            commands::tcp_disconnect,
            commands::tcp_listen,
            commands::tcp_stop_listen,
            commands::udp_start,
            commands::udp_stop,
            commands::set_forward,
            commands::set_timeout,
            commands::send_to_platform,
            commands::send_to_terminal,
            commands::shutdown_all,
            commands::export_log,
            updater::updater_check,
            updater::updater_download_and_install,
        ])
        .run(tauri::generate_context!())
        .expect("启动 Tauri 应用失败");
}
