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
    /// 平台链路异常断开后是否自动重连（默认开启；老配置缺省值兼容为 true）。
    #[serde(default = "default_auto_reconnect")]
    pub auto_reconnect: bool,
}

fn default_auto_reconnect() -> bool {
    true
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
            auto_reconnect: true,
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

/// serde 逐字段缺字段兜底函数：只影响缺失字段，坏枚举由 normalize() 单独归一。
fn default_true() -> bool {
    true
}
fn default_false() -> bool {
    false
}
fn default_language() -> String {
    "zh-CN".to_string()
}
fn default_font_size() -> u8 {
    1
}
fn default_lock_run() -> String {
    "off".to_string()
}
fn default_proxy() -> String {
    "direct".to_string()
}
fn default_mode() -> String {
    "TCP".to_string()
}
fn default_theme() -> String {
    "light".to_string()
}
fn default_channel() -> String {
    "stable".to_string()
}

/// 全局设置：与前端 GlobalSettings 的 20 字段一一对应（serde camelCase）。
/// 每个字段都带独立 default：旧配置缺某字段时只回填该字段，不去整包回退到出厂配置。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalSettings {
    #[serde(default = "default_false")]
    pub hex_display_default: bool,
    #[serde(default = "default_true")]
    pub forward_default: bool,
    #[serde(default = "default_true")]
    pub auto_scroll: bool,
    #[serde(default = "default_false")]
    pub send_area_visible: bool,
    /// 启动后自动检测更新；缺省（旧配置）为 true。
    #[serde(default = "default_true")]
    pub auto_check_update: bool,
    #[serde(default = "default_language")]
    pub language: String,
    #[serde(default = "default_font_size")]
    pub font_size: u8,
    #[serde(default = "default_false")]
    pub auto_start: bool,
    #[serde(default = "default_true")]
    pub minimize_to_tray: bool,
    #[serde(default = "default_lock_run")]
    pub lock_run: String,
    #[serde(default = "default_true")]
    pub no_sleep: bool,
    #[serde(default = "default_proxy")]
    pub proxy: String,
    #[serde(default = "default_mode")]
    pub default_mode: String,
    #[serde(default = "default_true")]
    pub auto_reconnect: bool,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_false")]
    pub compact_mode: bool,
    #[serde(default = "default_true")]
    pub show_system_events: bool,
    #[serde(default = "default_true")]
    pub detailed_status: bool,
    #[serde(default = "default_true")]
    pub expand_groups: bool,
    #[serde(default = "default_channel")]
    pub channel: String,
}

impl Default for GlobalSettings {
    fn default() -> Self {
        Self {
            hex_display_default: false,
            forward_default: true,
            auto_scroll: true,
            send_area_visible: false,
            auto_check_update: true,
            language: default_language(),
            font_size: default_font_size(),
            auto_start: false,
            minimize_to_tray: true,
            lock_run: default_lock_run(),
            no_sleep: true,
            proxy: default_proxy(),
            default_mode: default_mode(),
            auto_reconnect: true,
            theme: default_theme(),
            compact_mode: false,
            show_system_events: true,
            detailed_status: true,
            expand_groups: true,
            channel: default_channel(),
        }
    }
}

impl GlobalSettings {
    /// 枚举白名单归一 + 字体档位 clamp；显式 false 不会被默认覆盖。
    pub fn normalize(&mut self) {
        self.font_size = self.font_size.min(2);
        if !matches!(self.language.as_str(), "zh-CN" | "zh-TW" | "en-US") {
            self.language = default_language();
        }
        if !matches!(self.lock_run.as_str(), "off" | "on") {
            self.lock_run = default_lock_run();
        }
        if !matches!(self.proxy.as_str(), "direct" | "system" | "custom") {
            self.proxy = default_proxy();
        }
        if !matches!(self.default_mode.as_str(), "TCP" | "UDP") {
            self.default_mode = default_mode();
        }
        if !matches!(self.theme.as_str(), "light" | "dark" | "system") {
            self.theme = default_theme();
        }
        if !matches!(self.channel.as_str(), "stable" | "beta") {
            self.channel = default_channel();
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

    /// 统一修正上限、活动标签与全局设置不变量。
    pub fn normalize(&mut self) {
        self.global.normalize();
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
        // 旧配置里的 timeoutSeconds 由 serde 默认行为忽略；snapshot 不再写出该字段。
        assert!(!cfg.to_json().expect("配置可序列化").contains("timeoutSeconds"));

        // 显式关闭的值不能被默认值覆盖，确保开关可持久化。
        let disabled = legacy.replace(
            "\"sendAreaVisible\": true",
            "\"sendAreaVisible\": true, \"autoCheckUpdate\": false",
        );
        let cfg = PersistedConfig::from_json(&disabled);
        assert!(!cfg.global.auto_check_update);
    }

    #[test]
    fn legacy_config_fills_fifteen_new_fields_individually() {
        // 旧 5 字段配置 + 无关的 timeoutSeconds：15 个新字段必须逐字段取默认值，
        // 且旧配置里显式 false 不能被默认 true 覆盖。
        let legacy = r#"{
            "version": 1,
            "tabs": [],
            "activeTabId": "",
            "global": {
                "hexDisplayDefault": false,
                "forwardDefault": true,
                "autoScroll": true,
                "sendAreaVisible": false,
                "autoCheckUpdate": false,
                "timeoutSeconds": 3
            },
            "sendHistory": []
        }"#;
        let cfg = PersistedConfig::from_json(legacy);
        let defaults = GlobalSettings::default();
        assert!(!cfg.global.auto_check_update, "显式 false 不被默认覆盖");
        assert_eq!(cfg.global.language, defaults.language);
        assert_eq!(cfg.global.font_size, defaults.font_size);
        assert_eq!(cfg.global.auto_start, defaults.auto_start);
        assert_eq!(cfg.global.minimize_to_tray, defaults.minimize_to_tray);
        assert_eq!(cfg.global.lock_run, defaults.lock_run);
        assert_eq!(cfg.global.no_sleep, defaults.no_sleep);
        assert_eq!(cfg.global.proxy, defaults.proxy);
        assert_eq!(cfg.global.default_mode, defaults.default_mode);
        assert_eq!(cfg.global.auto_reconnect, defaults.auto_reconnect);
        assert_eq!(cfg.global.theme, defaults.theme);
        assert_eq!(cfg.global.compact_mode, defaults.compact_mode);
        assert_eq!(cfg.global.show_system_events, defaults.show_system_events);
        assert_eq!(cfg.global.detailed_status, defaults.detailed_status);
        assert_eq!(cfg.global.expand_groups, defaults.expand_groups);
        assert_eq!(cfg.global.channel, defaults.channel);
        assert!(!cfg.to_json().expect("配置可序列化").contains("timeoutSeconds"));
    }

    #[test]
    fn bad_enum_values_are_normalized_without_resetting_other_fields() {
        let raw = r#"{
            "version": 1,
            "tabs": [],
            "activeTabId": "",
            "global": {
                "theme": "auto",
                "fontSize": 9,
                "channel": "nightly",
                "language": "fr-FR",
                "lockRun": "maybe",
                "proxy": "vpn",
                "defaultMode": "HTTP",
                "forwardDefault": false,
                "autoScroll": false
            },
            "sendHistory": []
        }"#;
        let cfg = PersistedConfig::from_json(raw);
        assert_eq!(cfg.global.theme, "light");
        assert_eq!(cfg.global.font_size, 2);
        assert_eq!(cfg.global.channel, "stable");
        assert_eq!(cfg.global.language, "zh-CN");
        assert_eq!(cfg.global.lock_run, "off");
        assert_eq!(cfg.global.proxy, "direct");
        assert_eq!(cfg.global.default_mode, "TCP");
        // 坏枚举只归一自身，不把同包其它字段打回默认。
        assert!(!cfg.global.forward_default);
        assert!(!cfg.global.auto_scroll);
    }

    #[test]
    fn font_size_is_clamped_to_zero_two_range() {
        let mut settings = GlobalSettings::default();
        settings.font_size = 200;
        settings.normalize();
        assert_eq!(settings.font_size, 2);
        settings.font_size = 0;
        settings.normalize();
        assert_eq!(settings.font_size, 0);
        let parsed = PersistedConfig::from_json(
            r#"{"version":1,"tabs":[],"activeTabId":"","global":{"fontSize":99},"sendHistory":[]}"#,
        );
        assert_eq!(parsed.global.font_size, 2);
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
