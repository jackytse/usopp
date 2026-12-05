//! 关闭行为偏好：独立文件，绝不写入 PersistedConfig 五字段。
//!
//! 与 `window_state.rs` 同构：唯一真相源是 `{app_config_dir}/usopp-close-behavior.json`，
//! 只有 Rust 侧的 `CloseBehaviorStore` 会写它；前端通过 IPC 读写，不直接接触文件。

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::RelayError;
use crate::store::atomic_write_text;
use crate::window_state::is_second_instance;

/// 偏好文件名；与 `usopp-window-state.json` 同目录（app_config_dir）。
pub const CLOSE_BEHAVIOR_FILE: &str = "usopp-close-behavior.json";

/// Rust → 前端事件名：偏好为 ask 时请求前端弹「最小化到托盘 / 退出」询问框。
pub const CLOSE_BEHAVIOR_REQUEST_EVENT: &str = "app://close-behavior-request";

/// 关闭窗口时的三种行为：首次询问 / 隐藏到托盘 / 直接退出。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CloseMode {
    Ask,
    Tray,
    Exit,
}

impl Default for CloseMode {
    fn default() -> Self {
        CloseMode::Ask
    }
}

impl CloseMode {
    /// 严格解析 IPC 入参：仅 ask / tray / exit 合法，其余（含大小写不符）返回 None。
    /// Command 层据此返回 4005 invalid_param；解析磁盘内容时另行使用宽容的 `from_str`。
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "ask" => Some(CloseMode::Ask),
            "tray" => Some(CloseMode::Tray),
            "exit" => Some(CloseMode::Exit),
            _ => None,
        }
    }

    /// 宽容解析：未知值一律回退 Ask（首次询问），绝不 panic。
    /// 用于读磁盘 / 历史数据兼容，不用于校验用户显式选择。
    pub fn from_str(value: &str) -> Self {
        Self::parse(value).unwrap_or_default()
    }

    pub fn as_str(self) -> &'static str {
        match self {
            CloseMode::Ask => "ask",
            CloseMode::Tray => "tray",
            CloseMode::Exit => "exit",
        }
    }

    /// 是否为最终选择（可立即执行 hide/exit）；ask 只是"继续询问"，不是最终动作。
    pub fn is_final(self) -> bool {
        self != CloseMode::Ask
    }
}

/// 落盘结构固定为 `{"mode":"ask"|"tray"|"exit"}`；未知字段/未知 mode 一律回退默认。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CloseBehavior {
    pub mode: CloseMode,
}

impl Default for CloseBehavior {
    fn default() -> Self {
        Self {
            mode: CloseMode::Ask,
        }
    }
}

impl CloseBehavior {
    pub fn from_json(json: &str) -> Self {
        serde_json::from_str::<Self>(json).unwrap_or_default()
    }

    pub fn to_json(&self) -> Result<String, serde_json::Error> {
        serde_json::to_string(self)
    }
}

/// 偏好存储：持有文件路径，clone 后可供 setup 闭包与 AppState 共用。
#[derive(Debug, Clone)]
pub struct CloseBehaviorStore {
    path: PathBuf,
}

impl CloseBehaviorStore {
    pub fn new(base_dir: PathBuf) -> Self {
        Self {
            path: base_dir.join(CLOSE_BEHAVIOR_FILE),
        }
    }

    /// 便于单元测试指定临时路径。
    pub fn with_path(path: PathBuf) -> Self {
        Self { path }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// 文件缺失 / 读失败 / 坏 JSON / 未知 mode 一律回退 Ask（首次询问）。
    pub fn load(&self) -> CloseBehavior {
        match fs::read_to_string(&self.path) {
            Ok(content) => CloseBehavior::from_json(&content),
            Err(_) => CloseBehavior::default(),
        }
    }

    /// 原子写；第二实例禁止写（护栏，与窗口尺寸/配置一致）。
    /// 第二实例调用视为成功但完全不落盘，绝不干扰主实例偏好。
    pub fn save(&self, behavior: CloseBehavior) -> Result<(), RelayError> {
        if is_second_instance() {
            return Ok(());
        }
        let content = behavior
            .to_json()
            .map_err(|err| RelayError::io_error(&self.path.to_string_lossy(), &err.to_string()))?;
        atomic_write_text(&self.path, &content)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::window_state::{
        mark_second_instance, reset_second_instance_for_test, SECOND_INSTANCE_TEST_LOCK,
    };

    fn temp_store() -> (CloseBehaviorStore, PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "usopp-close-behavior-test-{}",
            uuid::Uuid::new_v4()
        ));
        let path = dir.join(CLOSE_BEHAVIOR_FILE);
        (CloseBehaviorStore::with_path(path), dir)
    }

    #[test]
    fn default_mode_is_ask() {
        assert_eq!(CloseMode::default(), CloseMode::Ask);
        assert_eq!(CloseBehavior::default().mode, CloseMode::Ask);
    }

    #[test]
    fn strict_parse_accepts_only_three_modes() {
        assert_eq!(CloseMode::parse("ask"), Some(CloseMode::Ask));
        assert_eq!(CloseMode::parse("tray"), Some(CloseMode::Tray));
        assert_eq!(CloseMode::parse("exit"), Some(CloseMode::Exit));
        for invalid in ["", "Ask", "TRAY", "minimize", "null", " tray"] {
            assert_eq!(CloseMode::parse(invalid), None, "非法输入: {invalid}");
        }
    }

    #[test]
    fn tolerant_from_str_falls_back_to_ask() {
        assert_eq!(CloseMode::from_str("tray"), CloseMode::Tray);
        assert_eq!(CloseMode::from_str("exit"), CloseMode::Exit);
        assert_eq!(CloseMode::from_str("unknown"), CloseMode::Ask);
        assert_eq!(CloseMode::from_str(""), CloseMode::Ask);
    }

    #[test]
    fn from_json_valid_preserves_mode() {
        assert_eq!(
            CloseBehavior::from_json(r#"{"mode":"tray"}"#),
            CloseBehavior {
                mode: CloseMode::Tray
            }
        );
        assert_eq!(
            CloseBehavior::from_json(r#"{"mode":"exit"}"#),
            CloseBehavior {
                mode: CloseMode::Exit
            }
        );
    }

    #[test]
    fn broken_json_and_unknown_mode_fall_back_to_ask() {
        let cases = [
            "",
            "{broken json",
            "null",
            "[]",
            r#"{"mode":"unknown"}"#,
            r#"{"mode":"Ask"}"#,
            r#"{"mode":"tray","extra":true}"#,
            r#"{"mode":1}"#,
        ];
        for case in cases {
            assert_eq!(
                CloseBehavior::from_json(case),
                CloseBehavior::default(),
                "非法输入: {case}"
            );
        }
    }

    #[test]
    fn to_json_is_compact_camel_case() {
        let json = CloseBehavior {
            mode: CloseMode::Exit,
        }
        .to_json()
        .expect("序列化应成功");
        assert_eq!(json, r#"{"mode":"exit"}"#);
    }

    #[test]
    fn store_load_missing_file_returns_ask() {
        let (store, dir) = temp_store();
        assert_eq!(store.load(), CloseBehavior::default());
        assert!(!store.path().exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn store_save_roundtrip_without_tmp_residue() {
        let _guard = SECOND_INSTANCE_TEST_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let (store, dir) = temp_store();
        let behavior = CloseBehavior {
            mode: CloseMode::Tray,
        };
        store.save(behavior).expect("原子写入应成功");
        assert_eq!(store.load(), behavior);
        assert_eq!(
            fs::read_to_string(store.path()).expect("读取应成功"),
            r#"{"mode":"tray"}"#
        );
        assert!(!store.path().with_extension("json.tmp").exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn store_save_overwrites_previous_mode() {
        let _guard = SECOND_INSTANCE_TEST_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let (store, dir) = temp_store();
        store
            .save(CloseBehavior {
                mode: CloseMode::Tray,
            })
            .expect("首次写入应成功");
        store
            .save(CloseBehavior {
                mode: CloseMode::Exit,
            })
            .expect("覆盖写入应成功");
        assert_eq!(store.load().mode, CloseMode::Exit);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn second_instance_never_writes_preference() {
        // 与 window_state 的护栏测试共用锁，避免并行测试互相翻转全局标志。
        let _guard = SECOND_INSTANCE_TEST_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let (store, dir) = temp_store();
        reset_second_instance_for_test();
        mark_second_instance();
        store
            .save(CloseBehavior {
                mode: CloseMode::Exit,
            })
            .expect("第二实例写入应被静默跳过而不是报错");
        assert!(!store.path().exists(), "第二实例绝不能创建偏好文件");
        assert_eq!(store.load().mode, CloseMode::Ask);
        reset_second_instance_for_test();
        let _ = fs::remove_dir_all(dir);
    }
}
