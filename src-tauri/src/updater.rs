//! 应用内自动更新（参考 zoro 双命令架构，按 usopp 需求简化）。
//!
//! 检测与下载安装都放在 Rust 端：JS 端 @tauri-apps/plugin-updater 的 check()
//! 只能读 tauri.conf.json 的固定端点，无法按通道切换清单文件。这里用
//! updater_builder().endpoints() 覆盖端点，公钥仍从配置读取：
//!   - CNB 源（默认）：https://cnb.cool/jackytse/usopp/-/releases/download/updater-manifest/{latest.json|latest-beta.json}
//!   - GitHub 源：https://github.com/jackytse/usopp/releases/download/updater-manifest/{latest.json|latest-beta.json}
//! 两份清单托管在固定 tag「updater-manifest」的 Release 附件上（匿名可下载），
//! 发版时覆盖上传同名附件，客户端端点永不变化。source 未知时回落 CNB，兼容旧客户端。
//!
//! 检测结果（Update 对象）留在 PendingUpdate 全局状态里，前端只拿到只读摘要；
//! 下载分块进度经 updater://progress 事件推回前端状态机。
//!
//! 注意：tauri.conf.json 里的 pubkey 必须与发版用的 minisign 私钥配对，
//! 否则签名校验必然失败（见 ci 脚本注释）。

use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::error::ApiResponse;

/// 待安装的更新：updater_check 命中时写入，updater_download_and_install 消费。
/// Update 内部记录了目标版本、下载地址与签名，检测/下载必须复用同一个实例
/// （相当于 JS 插件把 Update 传回给 downloadAndInstall 的角色）。
#[derive(Default)]
pub struct PendingUpdate(Mutex<Option<Update>>);

/// 检测结果摘要：前端只需要「有没有新版本、是什么版本」，不持有连接细节。
/// 字段名与 serde camelCase 对齐，对应前端 useUpdater.ts 的 UpdateInfo。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    version: String,
    current_version: String,
    notes: Option<String>,
}

/// 更新源 + 更新通道 → 清单 URL。
/// - source：仅 "github" 走 GitHub releases，其余（含缺省、非法值）回落 CNB；
/// - channel：仅 "beta" 走预览清单，其余（含缺省、非法值）回落 stable。
/// 两端都做兜底，前端误传参数不会 500，只是查不到对应内容。
pub fn manifest_endpoint(source: &str, channel: &str) -> Result<url::Url, String> {
    let file = if channel == "beta" {
        "latest-beta.json"
    } else {
        "latest.json"
    };
    let base = if source == "github" {
        "https://github.com/jackytse/usopp/releases/download/updater-manifest"
    } else {
        "https://cnb.cool/jackytse/usopp/-/releases/download/updater-manifest"
    };
    format!("{base}/{file}")
        .parse()
        .map_err(|e| format!("更新端点 URL 无效: {e}"))
}

/// 检测更新：按通道请求清单并与当前版本比对（插件内部按 semver 比较）。
/// 命中写入 pending 并返回版本摘要；未命中（已是最新/清单回滚/切换通道）
/// 清空 pending，避免跨命令共享状态里留着过期通道的 Update。
///
/// Tauri v2 约束：async command 带 State<'_> 引用参数时返回类型必须是 Result，
/// 因此这里用 Result<ApiResponse<_>, String> 同时满足框架约束和前端统一响应契约；
/// 业务错误全部装进 Ok(ApiResponse)，不会走 IPC rejection。
#[tauri::command]
pub async fn updater_check(
    app: AppHandle,
    pending: State<'_, PendingUpdate>,
    channel: Option<String>,
    source: Option<String>,
) -> Result<ApiResponse<Option<UpdateInfo>>, String> {
    Ok(ApiResponse::from_string_result(
        check_update(
            &app,
            &*pending,
            channel.as_deref().unwrap_or("stable"),
            source.as_deref().unwrap_or("cnb"),
        )
        .await,
    ))
}

/// 实际检测逻辑：独立成普通 async 函数，避开 command 宏对返回类型的限制。
async fn check_update(
    app: &AppHandle,
    pending: &PendingUpdate,
    channel: &str,
    source: &str,
) -> Result<Option<UpdateInfo>, String> {
    let url = manifest_endpoint(source, channel)?;

    // endpoints() 覆盖 tauri.conf.json 的默认端点；公钥仍从配置读取。
    // build() 把配置固化为 Updater 实例（会先解析并校验公钥）。
    let update = app
        .updater_builder()
        .endpoints(vec![url])
        .map_err(|e| e.to_string())?
        .build()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;

    let info = match update {
        Some(u) => {
            let info = UpdateInfo {
                version: u.version.clone(),
                current_version: u.current_version.clone(),
                notes: u.body.clone(),
            };
            // 同一时间只保留一个待安装更新：重复检测直接覆盖旧实例。
            *pending.0.lock().unwrap() = Some(u);
            Some(info)
        }
        None => {
            *pending.0.lock().unwrap() = None;
            None
        }
    };
    Ok(info)
}

/// 下载并安装待更新包：Windows NSIS 静默安装、macOS 替换 .app、Linux AppImage 原地替换。
/// 安装完成后前端走 process 插件 relaunch 重启。分块进度经 updater://progress
/// 事件推给前端（payload = [本块字节增量, 总大小]）。
#[tauri::command]
pub async fn updater_download_and_install(
    app: AppHandle,
    pending: State<'_, PendingUpdate>,
) -> Result<ApiResponse<()>, String> {
    Ok(ApiResponse::from_string_result(
        install_update(&app, &*pending).await,
    ))
}

async fn install_update(app: &AppHandle, pending: &PendingUpdate) -> Result<(), String> {
    let update = pending
        .0
        .lock()
        .unwrap()
        .take()
        .ok_or_else(|| "没有待安装的更新（请先检测更新）".to_string())?;

    // emit 的 AppHandle 克隆一份进 FnMut 闭包（原 app 在命令结束后释放）。
    let app_for_progress = app.clone();
    update
        .download_and_install(
            move |chunk: usize, total: Option<u64>| {
                let _ = app_for_progress.emit("updater://progress", (chunk as u64, total));
            },
            || {},
        )
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::manifest_endpoint;

    #[test]
    fn manifest_endpoint_covers_both_sources_and_channels() {
        assert_eq!(
            manifest_endpoint("cnb", "stable").unwrap().as_str(),
            "https://cnb.cool/jackytse/usopp/-/releases/download/updater-manifest/latest.json"
        );
        assert_eq!(
            manifest_endpoint("cnb", "beta").unwrap().as_str(),
            "https://cnb.cool/jackytse/usopp/-/releases/download/updater-manifest/latest-beta.json"
        );
        assert_eq!(
            manifest_endpoint("github", "stable").unwrap().as_str(),
            "https://github.com/jackytse/usopp/releases/download/updater-manifest/latest.json"
        );
        assert_eq!(
            manifest_endpoint("github", "beta").unwrap().as_str(),
            "https://github.com/jackytse/usopp/releases/download/updater-manifest/latest-beta.json"
        );
    }

    #[test]
    fn manifest_endpoint_falls_back_to_cnb_for_unknown_values() {
        assert_eq!(
            manifest_endpoint("unknown", "stable").unwrap(),
            manifest_endpoint("cnb", "stable").unwrap()
        );
        assert_eq!(
            manifest_endpoint("", "beta").unwrap(),
            manifest_endpoint("cnb", "beta").unwrap()
        );
    }
}
