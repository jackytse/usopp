//! 控制面：全部 Tauri Command 统一返回 {code, data, message}。
//! 采用自有 AppHandle 取状态，避免 async command 使用借用参数时必须返回 Result 的限制。

use std::sync::Arc;

use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

use crate::error::{ApiResponse, RelayError};
use crate::models::config::{PersistedConfig, RelayMode, TabMeta, TcpConfig, UdpConfig};
use crate::models::InstanceStatus;
use crate::relay::recorder::RuntimeSnapshot;
use crate::relay::{RelayManager, RuntimeRecorder};

fn manager(app: &AppHandle) -> Arc<RelayManager> {
    app.state::<Arc<RelayManager>>().inner().clone()
}

#[tauri::command]
pub async fn load_config(app: AppHandle) -> ApiResponse<PersistedConfig> {
    ApiResponse::success(manager(&app).load_config().await)
}

#[tauri::command]
pub async fn save_config(app: AppHandle, cfg: PersistedConfig) -> ApiResponse<()> {
    ApiResponse::from_result(manager(&app).save_config(cfg).await)
}

#[tauri::command]
pub async fn create_instance(
    app: AppHandle,
    tab_id: String,
    mode: RelayMode,
) -> ApiResponse<String> {
    let tab = TabMeta::new(tab_id, mode.as_str().to_string(), mode);
    ApiResponse::from_result(manager(&app).create_instance(&tab).await)
}

#[tauri::command]
pub async fn dispose_instance(app: AppHandle, instance_id: String) -> ApiResponse<()> {
    ApiResponse::from_result(manager(&app).dispose_instance(&instance_id).await)
}

#[tauri::command]
pub async fn list_instances(app: AppHandle) -> ApiResponse<Vec<InstanceStatus>> {
    let mut statuses = manager(&app).list_instances().await;
    // 计时由 recorder 维护：合并到实例状态，让前端每秒刷新也能拿到后端真实运行时间。
    let recorder = app.state::<Arc<RuntimeRecorder>>();
    let timings = recorder.timings();
    for status in &mut statuses {
        if let Some((started_at_ms, accumulated_ms)) = timings.get(&status.instance_id) {
            status.started_at_ms = *started_at_ms;
            status.accumulated_ms = *accumulated_ms;
        }
    }
    ApiResponse::success(statuses)
}

/// 前端刷新后恢复运行时数据：返回记录器内存快照（启动期已加载文件）。
/// 空快照 / 坏数据同样是成功响应，前端静默降级由调用方处理。
#[tauri::command]
pub async fn get_runtime_snapshot(app: AppHandle) -> ApiResponse<RuntimeSnapshot> {
    let recorder = app.state::<Arc<RuntimeRecorder>>();
    ApiResponse::success(recorder.snapshot())
}

/// 清空单个实例的运行时历史（报文/系统事件/计数/计时）。前端重启转发或清空显示区时调用，
/// 避免刷新后从持久化快照恢复出已清掉的历史数据。
#[tauri::command]
pub async fn clear_instance_history(
    app: AppHandle,
    instance_id: String,
    keep_timing: bool,
) -> ApiResponse<()> {
    let recorder = app.state::<Arc<RuntimeRecorder>>();
    recorder.clear_instance(&instance_id, keep_timing);
    ApiResponse::success(())
}

#[tauri::command]
pub async fn tcp_connect(
    app: AppHandle,
    instance_id: String,
    cfg: TcpConfig,
) -> ApiResponse<()> {
    ApiResponse::from_result(manager(&app).start_tcp(&instance_id, cfg).await)
}

#[tauri::command]
pub async fn tcp_disconnect(app: AppHandle, instance_id: String) -> ApiResponse<()> {
    ApiResponse::from_result(manager(&app).stop_tcp(&instance_id).await)
}

#[tauri::command]
pub async fn tcp_listen(app: AppHandle, instance_id: String, port: u16) -> ApiResponse<()> {
    ApiResponse::from_result(manager(&app).listen_tcp(&instance_id, port).await)
}

#[tauri::command]
pub async fn tcp_stop_listen(app: AppHandle, instance_id: String) -> ApiResponse<()> {
    ApiResponse::from_result(manager(&app).stop_listen_tcp(&instance_id).await)
}

#[tauri::command]
pub async fn udp_start(app: AppHandle, instance_id: String, cfg: UdpConfig) -> ApiResponse<()> {
    ApiResponse::from_result(manager(&app).start_udp(&instance_id, cfg).await)
}

#[tauri::command]
pub async fn udp_stop(app: AppHandle, instance_id: String) -> ApiResponse<()> {
    ApiResponse::from_result(manager(&app).stop_udp(&instance_id).await)
}

#[tauri::command]
pub async fn set_forward(
    app: AppHandle,
    instance_id: String,
    enabled: bool,
) -> ApiResponse<()> {
    ApiResponse::from_result(manager(&app).set_forward(&instance_id, enabled).await)
}

#[tauri::command]
pub async fn send_to_platform(
    app: AppHandle,
    instance_id: String,
    bytes: Vec<u8>,
) -> ApiResponse<()> {
    ApiResponse::from_result(manager(&app).send_to_platform(&instance_id, bytes).await)
}

#[tauri::command]
pub async fn send_to_terminal(
    app: AppHandle,
    instance_id: String,
    bytes: Vec<u8>,
) -> ApiResponse<()> {
    ApiResponse::from_result(manager(&app).send_to_terminal(&instance_id, bytes).await)
}

#[tauri::command]
pub async fn shutdown_all(app: AppHandle) -> ApiResponse<()> {
    ApiResponse::from_result(manager(&app).shutdown_all().await)
}

#[tauri::command]
pub async fn export_log(
    app: AppHandle,
    instance_id: String,
    content: String,
) -> ApiResponse<String> {
    let relay = manager(&app);
    let file_name = relay.export_log_file_name(&instance_id);
    relay.ensure_export_log_directory();
    let default_dir = relay.export_log_directory();

    // Tauri command 运行在 async runtime 工作线程（非 UI 主线程），可用 blocking API。
    // 默认文件名与目录沿用旧行为，用户可在系统保存对话框里自由改目录与文件名。
    let picked = app
        .dialog()
        .file()
        .add_filter("文本文件", &["txt"])
        .set_title("导出报文日志")
        .set_directory(&default_dir)
        .set_file_name(&file_name)
        .blocking_save_file();

    let Some(file_path) = picked else {
        return ApiResponse::from_error(RelayError::export_cancelled());
    };
    let path = match file_path.into_path() {
        Ok(path) => path,
        Err(err) => return ApiResponse::from_error(RelayError::io_error("logs", &err.to_string())),
    };

    let result = relay
        .export_log_to(&instance_id, &content, path)
        .map(|path| path.to_string_lossy().to_string());
    ApiResponse::from_result(result)
}

/// 保存参数：把当前中转任务序列化后的 JSON 写到用户在系统对话框中选定的位置。
#[tauri::command]
pub async fn export_task_config(
    app: AppHandle,
    tab_id: String,
    file_name: String,
    content: String,
) -> ApiResponse<String> {
    // tab_id 只用于日志上下文，默认文件名由前端按任务标题生成。
    eprintln!("[usopp] 导出任务配置 tab_id={}", tab_id);
    let relay = manager(&app);

    // 与 export_log 一致：Tauri command 运行在 async runtime 工作线程（非 UI 主线程），可用 blocking API。
    let picked = app
        .dialog()
        .file()
        .add_filter("JSON 文件", &["json"])
        .set_title("保存中转任务")
        .set_file_name(&file_name)
        .blocking_save_file();

    let Some(file_path) = picked else {
        return ApiResponse::from_error(RelayError::export_cancelled());
    };
    let path = match file_path.into_path() {
        Ok(path) => path,
        Err(err) => return ApiResponse::from_error(RelayError::io_error("config", &err.to_string())),
    };

    let result = relay
        .write_export_file(&content, path)
        .map(|path| path.to_string_lossy().to_string());
    ApiResponse::from_result(result)
}

/// 估算当前所有中转实例的业务内存，单位 MB。供概览页「转发内存」图表使用。
/// IPC 契约不变：命令名 get_memory_usage、无前端可见入参、返回 ApiResponse<f64>（MB）；
/// AppHandle 由 Tauri 注入，不构成 JS 入参。估算不可用时返回错误码，前端静默保持空态。
#[tauri::command]
pub async fn get_memory_usage(app: AppHandle) -> ApiResponse<f64> {
    let Some(recorder) = app.try_state::<Arc<RuntimeRecorder>>() else {
        return ApiResponse::from_error(RelayError::io_error("memory", "运行时记录器不可用"));
    };
    let Some(instance_manager) = app.try_state::<Arc<RelayManager>>() else {
        return ApiResponse::from_error(RelayError::io_error("memory", "中转实例管理器不可用"));
    };
    let instance_count = instance_manager.list_instances().await.len();
    let counts = recorder.collect_memory_counts(instance_count);
    let bytes = crate::memory::estimate_relay_memory_bytes(&counts);
    ApiResponse::success(crate::memory::bytes_to_mb(bytes))
}
