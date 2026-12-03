//! usopp-config.txt 持久化：格式化 JSON，tmp + rename 原子写入。

use std::fs;
use std::path::{Path, PathBuf};

use crate::error::RelayError;
use crate::models::PersistedConfig;

/// tmp + rename 原子文本写入，供 ConfigStore 与窗口状态共用。
///
/// 任一步失败都会清理 `.tmp`；Windows 上目标已存在时先删除旧文件，
/// 因为 `fs::rename` 在该平台不会覆盖已存在的文件。
pub(crate) fn atomic_write_text(path: &Path, content: &str) -> Result<(), RelayError> {
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent).map_err(|err| {
        RelayError::io_error(&parent.to_string_lossy(), &err.to_string())
    })?;

    let tmp_path = PathBuf::from(format!("{}.tmp", path.to_string_lossy()));
    let label = path.to_string_lossy();
    fs::write(&tmp_path, content.as_bytes()).map_err(|err| {
        let _ = fs::remove_file(&tmp_path);
        RelayError::io_error(&label, &err.to_string())
    })?;

    // Windows 上 rename 目标已存在会失败，先移除旧文件；Unix 上直接覆盖即可。
    if cfg!(windows) && path.exists() {
        let _ = fs::remove_file(path);
    }
    fs::rename(&tmp_path, path).map_err(|err| {
        let _ = fs::remove_file(&tmp_path);
        RelayError::io_error(&label, &err.to_string())
    })?;
    Ok(())
}

#[derive(Debug, Clone)]
pub struct ConfigStore {
    path: PathBuf,
}

impl ConfigStore {
    pub fn new(base_dir: PathBuf) -> Self {
        Self {
            path: base_dir.join("usopp-config.txt"),
        }
    }

    /// 便于单元测试指定临时路径。
    pub fn with_path(path: PathBuf) -> Self {
        Self { path }
    }

    pub fn config_path(&self) -> PathBuf {
        self.path.clone()
    }

    pub fn base_dir(&self) -> PathBuf {
        self.path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."))
            .to_path_buf()
    }

    pub fn load(&self) -> Result<PersistedConfig, RelayError> {
        match fs::read_to_string(&self.path) {
            Ok(content) => Ok(PersistedConfig::from_json(&content)),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(PersistedConfig::default()),
            Err(err) => Err(RelayError::io_error(
                &self.path.to_string_lossy(),
                &err.to_string(),
            )),
        }
    }

    pub fn save(&self, cfg: &PersistedConfig) -> Result<(), RelayError> {
        let mut normalized = cfg.clone();
        normalized.normalize();
        let content = normalized
            .to_json()
            .map_err(|err| RelayError::io_error("usopp-config.txt", &err.to_string()))?;
        atomic_write_text(&self.path, &content)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{SendHistoryEntry, TabMeta, RelayMode};

    #[test]
    fn save_and_load_roundtrip() {
        let dir = std::env::temp_dir().join(format!("usopp-store-test-{}", uuid::Uuid::new_v4()));
        let store = ConfigStore::new(dir.clone());
        let mut cfg = PersistedConfig::default();
        cfg.tabs.push(TabMeta::new(
            "tab-1".to_string(),
            "TCP 测试".to_string(),
            RelayMode::Tcp,
        ));
        cfg.active_tab_id = "tab-1".to_string();
        cfg.global.auto_scroll = false;
        cfg.send_history.push(SendHistoryEntry {
            instance_id: "tab-1".to_string(),
            target: "platform".to_string(),
            content: "AA BB".to_string(),
            timestamp_ms: 1_700_000_000_000,
        });

        store.save(&cfg).expect("保存配置应成功");
        let loaded = store.load().expect("读取配置应成功");
        assert_eq!(loaded.tabs.len(), 1);
        assert_eq!(loaded.active_tab_id, "tab-1");
        assert!(!loaded.global.auto_scroll);
        assert_eq!(loaded.send_history[0].content, "AA BB");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn broken_config_falls_back_to_default() {
        let dir = std::env::temp_dir().join(format!("usopp-broken-test-{}", uuid::Uuid::new_v4()));
        let store = ConfigStore::new(dir.clone());
        fs::create_dir_all(&dir).expect("创建临时目录应成功");
        fs::write(store.config_path(), "{broken json").expect("写入坏配置应成功");
        let loaded = store.load().expect("解析失败应回退默认配置而不是报错");
        assert!(loaded.tabs.is_empty());
        let _ = fs::remove_dir_all(dir);
    }
}
