//! 系统级偏好命令：开机自启（tauri-plugin-autostart Rust API）与防休眠。
//!
//! 前端只发送意图，平台差异全部收敛在此模块；非 Windows 的防休眠为空实现，
//! 保证设置保存流程在所有平台都返回成功，不阻断转发功能。

// Ordering / AtomicBool / thread 仅用于 Windows 防休眠心跳线程；
// 非 Windows 下 apply_windows 整段不参与编译，故一并条件编译，避免 unused 警告。
#[cfg(windows)]
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(windows)]
use std::sync::Arc;
use std::sync::Mutex;
#[cfg(windows)]
use std::thread;
use std::thread::JoinHandle;
use std::time::Duration;

use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_autostart::ManagerExt;

use crate::error::{ApiResponse, ErrorCode};

/// 防休眠心跳周期：ES_CONTINUOUS 需周期性刷新，30s 是兼顾可靠与开销的间隔。
pub const SLEEP_HEARTBEAT: Duration = Duration::from_secs(30);

/// 受 Tauri 管理的防休眠状态；持有心跳线程句柄，保证幂等启停。
pub struct SleepInhibitor {
    handle: Mutex<Option<JoinHandle<()>>>,
    #[cfg(windows)]
    stop: Arc<AtomicBool>,
}

impl Default for SleepInhibitor {
    fn default() -> Self {
        Self {
            handle: Mutex::new(None),
            #[cfg(windows)]
            stop: Arc::new(AtomicBool::new(false)),
        }
    }
}

impl SleepInhibitor {
    /// 当前是否已有心跳线程（非 Windows 永远为 false：空实现）。
    pub fn is_active(&self) -> bool {
        self.handle
            .lock()
            .map(|guard| guard.is_some())
            .unwrap_or(false)
    }

    /// 幂等应用：重复 enable 不重复起线程；disable 即使未启用也安全。
    pub fn apply(&self, active: bool) {
        #[cfg(windows)]
        self.apply_windows(active);
        #[cfg(not(windows))]
        {
            let _ = active;
        }
    }

    #[cfg(windows)]
    fn apply_windows(&self, active: bool) {
        use windows_sys::Win32::System::Power::{
            SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED,
        };

        let mut guard = match self.handle.lock() {
            Ok(guard) => guard,
            Err(err) => {
                eprintln!("[usopp] 防休眠状态锁不可用: {err}");
                return;
            }
        };
        if active {
            if guard.is_some() {
                return; // 已启用：幂等返回。
            }
            self.stop.store(false, Ordering::Release);
            let stop = Arc::clone(&self.stop);
            let handle = thread::spawn(move || {
                // 1s 粒度检查停止信号，实际唤醒保持调用仍严格每 30s 刷新一次。
                loop {
                    unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) };
                    for _ in 0..SLEEP_HEARTBEAT.as_secs() {
                        if stop.load(Ordering::Acquire) {
                            unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
                            return;
                        }
                        thread::sleep(Duration::from_secs(1));
                    }
                }
            });
            *guard = Some(handle);
        } else {
            self.stop.store(true, Ordering::Release);
            // 取出句柄即释放所有权：线程最迟 1s 内自行退出并调用 ES_CONTINUOUS 释放。
            *guard = None;
        }
    }
}

/// 开机自启开关：错误统一包装为 5001 + 中文 message。
#[tauri::command]
pub fn autostart_set<R: Runtime>(app: AppHandle<R>, enabled: bool) -> ApiResponse<()> {
    let result = if enabled {
        app.autolaunch().enable()
    } else {
        app.autolaunch().disable()
    };
    match result {
        Ok(()) => ApiResponse::success_none(),
        Err(err) => ApiResponse {
            code: ErrorCode::IoError.as_i32(),
            data: None,
            message: format!("设置开机自启失败：{err}"),
        },
    }
}

/// 读取系统真实自启状态；开发环境下允许失败（前端保留配置值并静默降级）。
#[tauri::command]
pub fn autostart_state<R: Runtime>(app: AppHandle<R>) -> ApiResponse<bool> {
    match app.autolaunch().is_enabled() {
        Ok(enabled) => ApiResponse::success(enabled),
        Err(err) => ApiResponse {
            code: ErrorCode::IoError.as_i32(),
            data: None,
            message: format!("读取开机自启状态失败：{err}"),
        },
    }
}

/// 防休眠意图命令：非 Windows 空实现直接成功。
#[tauri::command]
pub fn set_sleep_inhibition<R: Runtime>(
    app: AppHandle<R>,
    active: bool,
) -> ApiResponse<()> {
    app.state::<SleepInhibitor>().apply(active);
    ApiResponse::success_none()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sleep_inhibition_is_idempotent() {
        let inhibitor = SleepInhibitor::default();
        inhibitor.apply(true);
        inhibitor.apply(true);
        inhibitor.apply(false);
        inhibitor.apply(false);
        #[cfg(windows)]
        assert!(!inhibitor.is_active(), "关闭后不应保留心跳线程");
        #[cfg(not(windows))]
        assert!(!inhibitor.is_active(), "非 Windows 为空实现");
    }

    #[test]
    fn non_windows_platform_is_a_noop() {
        let inhibitor = SleepInhibitor::default();
        inhibitor.apply(true);
        #[cfg(not(windows))]
        {
            assert!(!inhibitor.is_active());
            assert_eq!(SLEEP_HEARTBEAT.as_secs(), 30);
        }
        #[cfg(windows)]
        assert!(inhibitor.is_active());
        inhibitor.apply(false);
    }

    #[test]
    fn autostart_failure_is_wrapped_as_5001() {
        let response: ApiResponse<()> =
            ApiResponse::from_string_result(Err("系统不支持开机自启".to_string()));
        assert_eq!(response.code, ErrorCode::IoError.as_i32());
        assert_eq!(response.code, 5001);
        assert!(response.message.contains("开机自启"));
    }
}
