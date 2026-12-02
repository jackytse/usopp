//! 事件数据模型：事件名、数据事件、状态、错误与超时。
//! 事件 payload 字段统一 snake_case，与架构文档第 3.3 节一致。

use crate::error::RelayError;
use serde::{Deserialize, Serialize};

pub const EVENT_DATA: &str = "relay://data";
pub const EVENT_STATUS: &str = "relay://status";
pub const EVENT_ERROR: &str = "relay://error";
pub const EVENT_TIMEOUT: &str = "relay://timeout";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum ConnState {
    Idle,
    Connecting,
    Connected,
    Listening,
    Running,
    Error,
    Timeout,
}

impl ConnState {
    /// 绿灯语义：连接中/已连接/监听中/运行中。
    pub fn is_green(self) -> bool {
        matches!(
            self,
            ConnState::Connected | ConnState::Listening | ConnState::Running
        )
    }

    /// 黄灯语义：连接态异常或超时。
    pub fn is_warning(self) -> bool {
        matches!(self, ConnState::Error | ConnState::Timeout)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Direction {
    #[serde(rename = "RR")]
    RR,
    #[serde(rename = "LR")]
    LR,
}

impl Direction {
    pub fn as_str(self) -> &'static str {
        match self {
            Direction::RR => "RR",
            Direction::LR => "LR",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct RelayDataEvent {
    pub instance_id: String,
    pub direction: Direction,
    pub timestamp_ms: i64,
    pub payload: Vec<u8>,
    pub text_preview: String,
}

impl RelayDataEvent {
    pub fn new(instance_id: String, direction: Direction, bytes: &[u8]) -> Self {
        Self {
            instance_id,
            direction,
            timestamp_ms: chrono::Utc::now().timestamp_millis(),
            payload: bytes.to_vec(),
            text_preview: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct InstanceStatus {
    pub instance_id: String,
    pub state: ConnState,
    pub platform_connected: bool,
    pub terminal_connected: bool,
    pub message: String,
}

impl InstanceStatus {
    pub fn new(instance_id: String) -> Self {
        Self {
            instance_id,
            state: ConnState::Idle,
            platform_connected: false,
            terminal_connected: false,
            message: "未启动".to_string(),
        }
    }
}

/// `relay://error` 的 payload，错误码为数字。
pub type RelayErrorEvent = RelayError;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct TimeoutEvent {
    pub instance_id: String,
    pub target: String,
    pub state: ConnState,
    pub message: String,
}
