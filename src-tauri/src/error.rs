//! 统一错误码与 Command 响应包装。

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorCode {
    /// 用户在导出日志的系统保存对话框中主动取消：不是产品错误。
    ExportCancelled = 1300,
    PortInUse = 4001,
    ConnectFailed = 4002,
    NotConnected = 4003,
    NoTerminal = 4004,
    InvalidParam = 4005,
    AlreadyRunning = 4006,
    RecvLimitExceeded = 4007,
    IoError = 5001,
}

impl ErrorCode {
    pub fn as_i32(self) -> i32 {
        self as i32
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct RelayError {
    pub code: i32,
    pub message: String,
    pub instance_id: String,
}

impl RelayError {
    pub fn new(code: ErrorCode, message: impl Into<String>, instance_id: impl Into<String>) -> Self {
        Self {
            code: code.as_i32(),
            message: message.into(),
            instance_id: instance_id.into(),
        }
    }

    pub fn port_in_use(instance_id: &str) -> Self {
        Self::new(ErrorCode::PortInUse, "端口已被占用，请更换端口", instance_id)
    }

    pub fn connect_failed(instance_id: &str, detail: &str) -> Self {
        Self::new(
            ErrorCode::ConnectFailed,
            format!("连接平台失败: {detail}"),
            instance_id,
        )
    }

    pub fn not_connected(instance_id: &str) -> Self {
        Self::new(
            ErrorCode::NotConnected,
            "平台未连接，无法发送",
            instance_id,
        )
    }

    pub fn no_terminal(instance_id: &str) -> Self {
        Self::new(
            ErrorCode::NoTerminal,
            "终端未连接或未配置终端地址，无法发送",
            instance_id,
        )
    }

    pub fn invalid_param(instance_id: &str, detail: &str) -> Self {
        Self::new(
            ErrorCode::InvalidParam,
            format!("参数无效: {detail}"),
            instance_id,
        )
    }

    pub fn already_running(instance_id: &str) -> Self {
        Self::new(
            ErrorCode::AlreadyRunning,
            "实例已在运行，请勿重复启动",
            instance_id,
        )
    }

    pub fn recv_limit_exceeded(instance_id: &str, size: usize, limit: u32) -> Self {
        Self::new(
            ErrorCode::RecvLimitExceeded,
            format!("报文 {size} 字节超过接收上限 {limit} 字节（已完整保留，未截断）"),
            instance_id,
        )
    }

    pub fn io_error(instance_id: &str, detail: &str) -> Self {
        Self::new(
            ErrorCode::IoError,
            format!("输入输出错误: {detail}"),
            instance_id,
        )
    }

    /// 用户在保存对话框点取消：前端据此提示「已取消导出」，不按失败处理。
    pub fn export_cancelled() -> Self {
        Self::new(ErrorCode::ExportCancelled, "已取消导出", "")
    }
}

impl From<std::io::Error> for RelayError {
    fn from(err: std::io::Error) -> Self {
        if err.kind() == std::io::ErrorKind::AddrInUse {
            Self::new(ErrorCode::PortInUse, "端口已被占用，请更换端口", "")
        } else {
            Self::new(ErrorCode::IoError, err.to_string(), "")
        }
    }
}

/// 所有 Tauri Command 的统一返回结构。
#[derive(Debug, Serialize)]
pub struct ApiResponse<T> {
    pub code: i32,
    pub data: Option<T>,
    pub message: String,
}

impl<T> ApiResponse<T> {
    pub fn success(data: T) -> Self {
        Self {
            code: 0,
            data: Some(data),
            message: String::new(),
        }
    }

    pub fn success_none() -> Self {
        Self {
            code: 0,
            data: None,
            message: String::new(),
        }
    }

    pub fn from_result(result: Result<T, RelayError>) -> Self {
        match result {
            Ok(data) => Self::success(data),
            Err(err) => Self {
                code: err.code,
                data: None,
                message: err.message,
            },
        }
    }

    pub fn from_error(err: RelayError) -> Self {
        Self {
            code: err.code,
            data: None,
            message: err.message,
        }
    }
}
