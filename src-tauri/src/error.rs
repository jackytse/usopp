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
    /// TCP/UDP 链路异常证据链事件：复用 relay://error 通道，不新增事件名。
    AnomalyStop = 5002,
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

    /// 给返回 `Result<T, String>` 的命令套上统一响应结构。
    /// 裸 Result 会让前端 invokeCommand 的解包校验失败（「命令返回格式不正确」），
    /// 更新检测/下载这类命令必须用本方法包装后再返回。
    pub fn from_string_result(result: Result<T, String>) -> Self {
        match result {
            Ok(data) => Self::success(data),
            Err(message) => Self {
                code: ErrorCode::IoError.as_i32(),
                data: None,
                message,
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// 回归守卫：updater 等命令必须返回 {code,data,message}，
    /// 裸 Result 会让前端 invokeCommand 报「命令返回格式不正确」。
    #[test]
    fn string_result_uses_unified_response_contract() {
        let ok = ApiResponse::from_string_result(Ok(Some("0.1.3".to_string())));
        assert_eq!(ok.code, 0);
        assert_eq!(ok.data, Some(Some("0.1.3".to_string())));

        let err: ApiResponse<()> =
            ApiResponse::from_string_result(Err("更新端点不可用".to_string()));
        assert_eq!(err.code, ErrorCode::IoError.as_i32());
        assert!(err.data.is_none());
        assert_eq!(err.message, "更新端点不可用");

        let value = serde_json::to_value(&err).expect("ApiResponse 应可序列化");
        assert_eq!(
            value,
            json!({"code": 5001, "data": null, "message": "更新端点不可用"})
        );
    }
}
