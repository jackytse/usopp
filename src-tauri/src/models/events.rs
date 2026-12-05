//! 事件数据模型：事件名、数据事件、状态与错误。
//! 事件 payload 字段统一 snake_case，与架构文档第 3.3 节一致。

use crate::error::RelayError;
use serde::{Deserialize, Serialize};
use std::net::SocketAddr;

pub const EVENT_DATA: &str = "relay://data";
pub const EVENT_STATUS: &str = "relay://status";
pub const EVENT_ERROR: &str = "relay://error";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum ConnState {
    Idle,
    Connecting,
    Connected,
    Listening,
    Running,
    Error,
}

impl ConnState {
    /// 绿灯语义：连接中/已连接/监听中/运行中。
    pub fn is_green(self) -> bool {
        matches!(
            self,
            ConnState::Connected | ConnState::Listening | ConnState::Running
        )
    }

    /// 黄灯语义：连接态异常。
    pub fn is_warning(self) -> bool {
        matches!(self, ConnState::Error)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Direction {
    #[serde(rename = "RR")]
    RR,
    #[serde(rename = "LR")]
    LR,
}

impl Default for Direction {
    fn default() -> Self {
        Direction::RR
    }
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
    /// 报文发送方地址（UDP 终端上报时为其实际 IP:端口）。旧调用方/旧快照缺字段时为 None。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub peer_addr: Option<String>,
}

impl RelayDataEvent {
    pub fn new(instance_id: String, direction: Direction, bytes: &[u8]) -> Self {
        Self {
            instance_id,
            direction,
            timestamp_ms: chrono::Utc::now().timestamp_millis(),
            payload: bytes.to_vec(),
            text_preview: String::new(),
            peer_addr: None,
        }
    }

    /// 带发送方地址的事件（UDP 收到终端上报时用于自动回填转发目标）。
    pub fn with_peer(instance_id: String, direction: Direction, bytes: &[u8], peer: SocketAddr) -> Self {
        Self {
            peer_addr: Some(peer.to_string()),
            ..Self::new(instance_id, direction, bytes)
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub struct InstanceStatus {
    pub instance_id: String,
    pub state: ConnState,
    pub platform_connected: bool,
    pub terminal_connected: bool,
    /// 本地端口监听位，与平台连接、终端接入彼此独立。
    pub terminal_listening: bool,
    pub message: String,
    /// 本轮运行起点（毫秒时间戳）；运行中由后端记录，前端刷新后据此还原运行时间。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at_ms: Option<i64>,
    /// 已停止任务累计运行时长（毫秒）。
    #[serde(default, skip_serializing_if = "is_zero")]
    pub accumulated_ms: i64,
}

fn is_zero(value: &i64) -> bool {
    *value == 0
}

impl InstanceStatus {
    pub fn new(instance_id: String) -> Self {
        Self {
            instance_id,
            state: ConnState::Idle,
            platform_connected: false,
            terminal_connected: false,
            terminal_listening: false,
            message: "未启动".to_string(),
            started_at_ms: None,
            accumulated_ms: 0,
        }
    }
}

/// `relay://error` 的 payload，错误码为数字。
pub type RelayErrorEvent = RelayError;
