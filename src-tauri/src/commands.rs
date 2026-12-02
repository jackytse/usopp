//! 控制面：全部 Tauri Command 统一返回 {code, data, message}。
//! 采用自有 AppHandle 取状态，避免 async command 使用借用参数时必须返回 Result 的限制。

use std::sync::Arc;

use tauri::{AppHandle, Manager};

use crate::error::ApiResponse;
use crate::models::config::{PersistedConfig, RelayMode, TabMeta, TcpConfig, UdpConfig};
use crate::models::InstanceStatus;
use crate::relay::RelayManager;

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
    ApiResponse::success(manager(&app).list_instances().await)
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
pub async fn set_timeout(
    app: AppHandle,
    instance_id: String,
    seconds: u32,
) -> ApiResponse<()> {
    ApiResponse::from_result(manager(&app).set_timeout(&instance_id, seconds).await)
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
    let result = manager(&app)
        .export_log(&instance_id, &content)
        .map(|path| path.to_string_lossy().to_string());
    ApiResponse::from_result(result)
}
