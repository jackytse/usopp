//! 窗口尺寸记忆：逻辑像素（CSS px）持久化 + 第二实例护栏。
//!
//! 独立文件 `{app_config_dir}/usopp-window-state.json`，与 `usopp-config.txt`
//! 完全解耦：只有 Rust 侧的 `WindowStateStore` 会写它，前端不参与。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};

use crate::error::RelayError;
use crate::store::atomic_write_text;

pub const DEFAULT_WINDOW_WIDTH: u32 = 900;
pub const DEFAULT_WINDOW_HEIGHT: u32 = 600;
pub const MIN_WINDOW_WIDTH: u32 = 900;
pub const MIN_WINDOW_HEIGHT: u32 = 600;
pub const MAX_WINDOW_DIMENSION: u32 = 8192;
pub const RESIZE_THROTTLE_MS: u64 = 300;
pub const WINDOW_STATE_FILE: &str = "usopp-window-state.json";

/// 逻辑像素（CSS px），与 tauri.conf.json 的 width/height 同单位。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WindowState {
    pub width: u32,
    pub height: u32,
}

impl Default for WindowState {
    fn default() -> Self {
        Self {
            width: DEFAULT_WINDOW_WIDTH,
            height: DEFAULT_WINDOW_HEIGHT,
        }
    }
}

impl WindowState {
    /// JSON 解析失败 / 缺字段 / 非数字 / NaN / 小数 / 负数 → default。
    /// 解析成功后统一走 `normalize`，保证任何入口拿到的都是合法尺寸。
    pub fn from_json(json: &str) -> Self {
        let mut state = serde_json::from_str::<WindowState>(json).unwrap_or_default();
        state.normalize()
    }

    /// 0 / >8192 → 整体回退 default；1..min → 钳到 min；合法区间原样保留。
    pub fn normalize(&mut self) -> Self {
        let out_of_range = self.width == 0
            || self.height == 0
            || self.width > MAX_WINDOW_DIMENSION
            || self.height > MAX_WINDOW_DIMENSION;
        if out_of_range {
            *self = Self::default();
        }
        if self.width < MIN_WINDOW_WIDTH {
            self.width = MIN_WINDOW_WIDTH;
        }
        if self.height < MIN_WINDOW_HEIGHT {
            self.height = MIN_WINDOW_HEIGHT;
        }
        *self
    }

    /// 物理像素 → 逻辑像素（scaleFactor），随后 normalize。
    pub fn from_physical(width: u32, height: u32, scale_factor: f64) -> Self {
        let scale = if scale_factor.is_finite() && scale_factor > 0.0 {
            scale_factor
        } else {
            1.0
        };
        let mut state = Self {
            width: ((width as f64) / scale).round() as u32,
            height: ((height as f64) / scale).round() as u32,
        };
        state.normalize()
    }

    pub fn to_json(&self) -> Result<String, serde_json::Error> {
        serde_json::to_string(self)
    }
}

/// 前导节流判定：首次/强制立即写，之后 300ms 内的 Resized 合并。
pub fn should_flush_after(last_ms: u64, now_ms: u64, force: bool) -> bool {
    if force || last_ms == 0 {
        return true;
    }
    now_ms.saturating_sub(last_ms) >= RESIZE_THROTTLE_MS
}

#[derive(Debug, Clone)]
pub struct WindowStateStore {
    path: PathBuf,
}

impl WindowStateStore {
    pub fn new(base_dir: PathBuf) -> Self {
        Self {
            path: base_dir.join(WINDOW_STATE_FILE),
        }
    }

    /// 便于单元测试指定临时路径。
    pub fn with_path(path: PathBuf) -> Self {
        Self { path }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// 文件缺失 / 读失败 / 解析失败一律返回 default，绝不 panic。
    pub fn load(&self) -> WindowState {
        match fs::read_to_string(&self.path) {
            Ok(content) => WindowState::from_json(&content),
            Err(_) => WindowState::default(),
        }
    }

    /// normalize 后原子写入；序列化失败按 I/O 错误返回。
    pub fn save(&self, state: WindowState) -> Result<(), RelayError> {
        let mut normalized = state;
        normalized.normalize();
        let content = normalized.to_json().map_err(|err| {
            RelayError::io_error(&self.path.to_string_lossy(), &err.to_string())
        })?;
        atomic_write_text(&self.path, &content)
    }

    /// 与磁盘上已有值相同时直接跳过，避免取消退出 / 二次 close 时写盘。
    /// 返回是否真的执行了写入尝试。
    pub fn save_if_changed(&self, state: WindowState) -> bool {
        let mut normalized = state;
        normalized.normalize();
        if self.load() == normalized {
            return false;
        }
        match self.save(normalized) {
            Ok(()) => true,
            Err(err) => {
                eprintln!("[usopp] 保存窗口尺寸失败: {}", err.message);
                false
            }
        }
    }
}

static SECOND_INSTANCE: AtomicBool = AtomicBool::new(false);

/// 单实例回调首行调用：标记当前进程为第二实例，禁止任何尺寸写盘。
pub fn mark_second_instance() {
    SECOND_INSTANCE.store(true, Ordering::SeqCst);
}

pub fn is_second_instance() -> bool {
    SECOND_INSTANCE.load(Ordering::SeqCst)
}

#[cfg(test)]
pub(crate) fn reset_second_instance_for_test() {
    SECOND_INSTANCE.store(false, Ordering::SeqCst);
}

/// 并行单测翻转全局第二实例标志时共用此锁，避免跨模块用例互相干扰。
#[cfg(test)]
pub(crate) static SECOND_INSTANCE_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_store() -> (WindowStateStore, PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "usopp-window-state-test-{}",
            uuid::Uuid::new_v4()
        ));
        let path = dir.join(WINDOW_STATE_FILE);
        (WindowStateStore::with_path(path), dir)
    }

    #[test]
    fn default_is_900x600() {
        assert_eq!(WindowState::default(), WindowState { width: 900, height: 600 });
    }

    #[test]
    fn from_json_valid_preserves_values() {
        let state = WindowState::from_json(r#"{"width":1024,"height":700}"#);
        assert_eq!(state, WindowState { width: 1024, height: 700 });
    }

    #[test]
    fn from_json_bad_shapes_fall_back_to_default() {
        let expected = WindowState::default();
        let cases = [
            "",
            "{broken json",
            "null",
            "[]",
            r#"{"width":1024}"#,
            r#"{"height":700}"#,
            r#"{"width":NaN,"height":700}"#,
            r#"{"width":"1024","height":700}"#,
            r#"{"width":1024.5,"height":700}"#,
            r#"{"width":-1,"height":700}"#,
            r#"{"width":1024,"height":700,"extra":true}"#,
        ];
        for case in cases {
            assert_eq!(WindowState::from_json(case), expected, "非法输入: {case}");
        }
    }

    #[test]
    fn zero_or_oversize_falls_back_entirely() {
        let expected = WindowState::default();
        assert_eq!(WindowState::from_json(r#"{"width":0,"height":700}"#), expected);
        assert_eq!(WindowState::from_json(r#"{"width":9000,"height":700}"#), expected);
        assert_eq!(WindowState::from_json(r#"{"width":1024,"height":0}"#), expected);
        assert_eq!(WindowState::from_json(r#"{"width":1024,"height":9000}"#), expected);
    }

    #[test]
    fn below_minimum_is_clamped() {
        assert_eq!(
            WindowState::from_json(r#"{"width":600,"height":500}"#),
            WindowState::default()
        );
        assert_eq!(
            WindowState::from_json(r#"{"width":1,"height":1}"#),
            WindowState::default()
        );
    }

    #[test]
    fn from_physical_converts_scale_factor() {
        let state = WindowState::from_physical(2048, 1400, 2.0);
        assert_eq!(state, WindowState { width: 1024, height: 700 });
        let rounded = WindowState::from_physical(1535, 899, 1.0);
        assert_eq!(rounded, WindowState { width: 1535, height: 899 });
    }

    #[test]
    fn from_physical_bad_scale_falls_back_to_one() {
        let state = WindowState::from_physical(1200, 800, 0.0);
        assert_eq!(state, WindowState { width: 1200, height: 800 });
        let state = WindowState::from_physical(1200, 800, f64::NAN);
        assert_eq!(state, WindowState { width: 1200, height: 800 });
    }

    #[test]
    fn to_json_is_compact_camel_case() {
        let json = WindowState { width: 1024, height: 700 }
            .to_json()
            .expect("序列化应成功");
        assert_eq!(json, r#"{"width":1024,"height":700}"#);
    }

    #[test]
    fn store_load_missing_file_returns_default() {
        let (store, dir) = temp_store();
        assert_eq!(store.load(), WindowState::default());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn store_save_roundtrip_without_tmp_residue() {
        let (store, dir) = temp_store();
        let state = WindowState { width: 1024, height: 700 };
        store.save(state).expect("原子写入应成功");
        assert_eq!(store.load(), state);
        assert!(!store.path().with_extension("json.tmp").exists());
        assert_eq!(
            fs::read_to_string(store.path()).expect("读取应成功"),
            r#"{"width":1024,"height":700}"#
        );
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn store_save_normalizes_invalid_state() {
        let (store, dir) = temp_store();
        store.save(WindowState { width: 600, height: 500 }).expect("写入应成功");
        assert_eq!(store.load(), WindowState::default());
        store.save(WindowState { width: 0, height: 700 }).expect("写入应成功");
        assert_eq!(store.load(), WindowState::default());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn save_if_changed_skips_equal_value() {
        let (store, dir) = temp_store();
        let state = WindowState { width: 1024, height: 700 };
        assert!(store.save_if_changed(state), "首次应写入");
        let before = fs::read(store.path()).expect("读取应成功");
        let mtime = fs::metadata(store.path())
            .and_then(|m| m.modified())
            .expect("读取 mtime 应成功");
        std::thread::sleep(std::time::Duration::from_millis(20));
        assert!(!store.save_if_changed(state), "相同值应跳过写盘");
        let after = fs::read(store.path()).expect("读取应成功");
        let after_mtime = fs::metadata(store.path())
            .and_then(|m| m.modified())
            .expect("读取 mtime 应成功");
        assert_eq!(before, after);
        assert_eq!(mtime, after_mtime);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn should_flush_after_matrix() {
        assert!(should_flush_after(0, 10, false), "首次立即写");
        assert!(should_flush_after(1000, 1299, true), "强制立即写");
        assert!(!should_flush_after(1000, 1299, false), "300ms 内合并");
        assert!(should_flush_after(1000, 1300, false), "刚好 300ms 放行");
        assert!(should_flush_after(1000, 5000, false), "超时放行");
        assert!(!should_flush_after(9000, 1000, false), "时钟回退不 panic");
    }

    #[test]
    fn second_instance_flag_guard() {
        let _guard = SECOND_INSTANCE_TEST_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        reset_second_instance_for_test();
        assert!(!is_second_instance());
        mark_second_instance();
        assert!(is_second_instance());
        reset_second_instance_for_test();
    }
}
