//! 配置数据模型：标签、TCP/UDP 参数、全局设置与发送历史。
//! 配置 JSON 字段统一使用 camelCase，与前端 TypeScript 类型保持一致。

use serde::{Deserialize, Serialize};

/// 发送历史全局上限，FIFO 丢弃最旧记录。
pub const MAX_SEND_HISTORY: usize = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "UPPERCASE")]
pub enum RelayMode {
    #[default]
    Tcp,
    Udp,
}

impl RelayMode {
    pub fn as_str(self) -> &'static str {
        match self {
            RelayMode::Tcp => "TCP",
            RelayMode::Udp => "UDP",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TcpConfig {
    pub platform_ip: String,
    pub platform_url: String,
    pub platform_port: u16,
    pub local_listen_port: u16,
    pub forward_enabled: bool,
    pub hex_display: bool,
    pub timeout_seconds: u32,
}

impl Default for TcpConfig {
    fn default() -> Self {
        Self {
            platform_ip: String::new(),
            platform_url: String::new(),
            platform_port: 0,
            local_listen_port: 0,
            forward_enabled: true,
            hex_display: false,
            timeout_seconds: 3,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UdpConfig {
    pub platform_ip: String,
    pub platform_url: String,
    pub platform_port: u16,
    pub local_port: u16,
    /// 转发目标 IP；「发送至终端」也发往此地址。
    pub terminal_ip: String,
    pub terminal_port: u16,
    /// 接收字节上限，0 表示不限制。
    pub recv_char_limit: u32,
    pub forward_enabled: bool,
    pub hex_display: bool,
    pub timeout_seconds: u32,
}

impl Default for UdpConfig {
    fn default() -> Self {
        Self {
            platform_ip: String::new(),
            platform_url: String::new(),
            platform_port: 0,
            local_port: 0,
            terminal_ip: String::new(),
            terminal_port: 0,
            recv_char_limit: 0,
            forward_enabled: true,
            hex_display: false,
            timeout_seconds: 3,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabMeta {
    pub tab_id: String,
    pub title: String,
    pub mode: RelayMode,
    pub tcp_config: TcpConfig,
    pub udp_config: UdpConfig,
    pub created_at: i64,
}

impl TabMeta {
    pub fn new(tab_id: String, title: String, mode: RelayMode) -> Self {
        Self {
            tab_id,
            title,
            mode,
            tcp_config: TcpConfig::default(),
            udp_config: UdpConfig::default(),
            created_at: chrono::Utc::now().timestamp_millis(),
        }
    }
}

/// serde 缺字段兜底：应用内自动更新检测默认开启。
/// 旧版 usopp-config.txt 没有 autoCheckUpdate 字段，反序列化时用它回填 true，
/// 与前端 settings.ts hydrate 的 ?? true 容错形成双保险。
fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalSettings {
    pub hex_display_default: bool,
    pub forward_default: bool,
    pub timeout_seconds: u32,
    pub auto_scroll: bool,
    pub send_area_visible: bool,
    /// 启动后自动检测更新；缺省（旧配置）为 true。
    #[serde(default = "default_true")]
    pub auto_check_update: bool,
}

impl Default for GlobalSettings {
    fn default() -> Self {
        Self {
            hex_display_default: false,
            forward_default: true,
            timeout_seconds: 3,
            auto_scroll: true,
            send_area_visible: false,
            auto_check_update: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendHistoryEntry {
    pub instance_id: String,
    /// `platform` 或 `terminal`。
    pub target: String,
    pub content: String,
    pub timestamp_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedConfig {
    pub version: u32,
    pub tabs: Vec<TabMeta>,
    pub active_tab_id: String,
    pub global: GlobalSettings,
    pub send_history: Vec<SendHistoryEntry>,
}

impl Default for PersistedConfig {
    fn default() -> Self {
        Self {
            version: 1,
            tabs: Vec::new(),
            active_tab_id: String::new(),
            global: GlobalSettings::default(),
            send_history: Vec::new(),
        }
    }
}

impl PersistedConfig {
    /// 序列化为格式化 JSON，便于人工查看。
    pub fn to_json(&self) -> Result<String, serde_json::Error> {
        serde_json::to_string_pretty(self)
    }

    /// 解析失败时回退到默认配置，不阻断应用启动。
    pub fn from_json(json: &str) -> Self {
        match serde_json::from_str::<Self>(json) {
            Ok(mut cfg) => {
                cfg.normalize();
                cfg
            }
            Err(err) => {
                eprintln!("[usopp] 配置文件解析失败，使用默认配置: {err}");
                Self::default()
            }
        }
    }

    /// 统一修正上限与活动标签等不变量。
    pub fn normalize(&mut self) {
        if self.version == 0 {
            self.version = 1;
        }
        if self.send_history.len() > MAX_SEND_HISTORY {
            let start = self.send_history.len() - MAX_SEND_HISTORY;
            self.send_history.drain(0..start);
        }
        if !self.tabs.is_empty()
            && !self.tabs.iter().any(|tab| tab.tab_id == self.active_tab_id)
        {
            self.active_tab_id = self.tabs[0].tab_id.clone();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_global_settings_defaults_auto_check_update_to_true() {
        // 旧版 usopp-config.txt 的 global 没有 autoCheckUpdate 字段；
        // serde(default = "default_true") 必须把它回填为 true，保证升级后
        // 自动检测仍默认开启（与前端 hydrate 的 ?? true 容错一致）。
        let legacy = r#"{
            "version": 1,
            "tabs": [],
            "activeTabId": "",
            "global": {
                "hexDisplayDefault": false,
                "forwardDefault": true,
                "timeoutSeconds": 3,
                "autoScroll": true,
                "sendAreaVisible": true
            },
            "sendHistory": []
        }"#;
        let cfg = PersistedConfig::from_json(legacy);
        assert!(cfg.global.auto_check_update);

        // 显式关闭的值不能被默认值覆盖，确保开关可持久化。
        let disabled = legacy.replace(
            "\"sendAreaVisible\": true",
            "\"sendAreaVisible\": true, \"autoCheckUpdate\": false",
        );
        let cfg = PersistedConfig::from_json(&disabled);
        assert!(!cfg.global.auto_check_update);
    }

    #[test]
    fn send_history_is_capped_at_200() {
        let mut cfg = PersistedConfig::default();
        for index in 0..205 {
            cfg.send_history.push(SendHistoryEntry {
                instance_id: "i".to_string(),
                target: "platform".to_string(),
                content: index.to_string(),
                timestamp_ms: index as i64,
            });
        }
        cfg.normalize();
        assert_eq!(cfg.send_history.len(), MAX_SEND_HISTORY);
        assert_eq!(cfg.send_history[0].content, "5");
        assert_eq!(cfg.send_history[199].content, "204");
    }
}
