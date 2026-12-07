//! RelayManager：实例注册表、配置存取与生命周期管理。

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

use crate::error::RelayError;
use crate::models::config::{PersistedConfig, TabMeta, TcpConfig, UdpConfig};
use crate::models::events::{Direction, InstanceStatus, RelayDataEvent};
use crate::store::ConfigStore;

use super::{EventSink, RelayInstance};

pub struct RelayManager {
    instances: tokio::sync::Mutex<HashMap<String, RelayInstance>>,
    config: tokio::sync::Mutex<PersistedConfig>,
    store: ConfigStore,
    sink: EventSink,
    /// app_config_dir：UDP 诊断日志写在它的 logs/ 子目录下，每任务一个文件。
    log_dir: PathBuf,
}

impl RelayManager {
    pub fn new(store: ConfigStore, sink: EventSink, log_dir: PathBuf) -> Self {
        let config = store.load().unwrap_or_else(|err| {
            eprintln!("[usopp] 读取配置失败，使用默认配置: {}", err.message);
            PersistedConfig::default()
        });
        // 地址簿来自任务配置，构造期用刚读到的配置同步一次，避免在 async 上下文里阻塞取锁。
        sink.update_address_book(&config);
        Self {
            instances: tokio::sync::Mutex::new(HashMap::new()),
            config: tokio::sync::Mutex::new(config),
            store,
            sink,
            log_dir,
        }
    }

    pub async fn create_instance(&self, tab: &TabMeta) -> Result<String, RelayError> {
        let mut instances = self.instances.lock().await;
        if let Some(existing) = instances.get(&tab.tab_id) {
            if existing.is_active() {
                return Err(RelayError::already_running(&tab.tab_id));
            }
            return Ok(tab.tab_id.clone());
        }
        let instance = RelayInstance::new(tab, self.sink.clone(), self.log_dir.clone());
        instances.insert(tab.tab_id.clone(), instance);
        Ok(tab.tab_id.clone())
    }

    pub async fn dispose_instance(&self, instance_id: &str) -> Result<(), RelayError> {
        let mut instance = self.instances.lock().await.remove(instance_id);
        if let Some(relay) = instance.as_mut() {
            relay.stop().await;
        }
        Ok(())
    }

    pub async fn list_instances(&self) -> Vec<InstanceStatus> {
        let instances = self.instances.lock().await;
        instances.values().map(|item| item.status()).collect()
    }

    pub async fn get_instance_status(&self, instance_id: &str) -> Option<InstanceStatus> {
        let instances = self.instances.lock().await;
        instances.get(instance_id).map(|item| item.status())
    }

    pub async fn start_tcp(&self, instance_id: &str, cfg: TcpConfig) -> Result<(), RelayError> {
        let mut instances = self.instances.lock().await;
        let instance = instances
            .get_mut(instance_id)
            .ok_or_else(|| RelayError::invalid_param(instance_id, "实例不存在"))?;
        instance.start_tcp(cfg).await
    }

    pub async fn stop_tcp(&self, instance_id: &str) -> Result<(), RelayError> {
        let mut instances = self.instances.lock().await;
        let instance = instances
            .get_mut(instance_id)
            .ok_or_else(|| RelayError::invalid_param(instance_id, "实例不存在"))?;
        instance.stop_tcp().await
    }

    pub async fn listen_tcp(&self, instance_id: &str, port: u16) -> Result<(), RelayError> {
        let mut instances = self.instances.lock().await;
        let instance = instances
            .get_mut(instance_id)
            .ok_or_else(|| RelayError::invalid_param(instance_id, "实例不存在"))?;
        instance.listen_tcp(port).await
    }

    pub async fn stop_listen_tcp(&self, instance_id: &str) -> Result<(), RelayError> {
        let mut instances = self.instances.lock().await;
        let instance = instances
            .get_mut(instance_id)
            .ok_or_else(|| RelayError::invalid_param(instance_id, "实例不存在"))?;
        instance.stop_listen_tcp().await
    }

    pub async fn start_udp(&self, instance_id: &str, cfg: UdpConfig) -> Result<(), RelayError> {
        let mut instances = self.instances.lock().await;
        let instance = instances
            .get_mut(instance_id)
            .ok_or_else(|| RelayError::invalid_param(instance_id, "实例不存在"))?;
        instance.start_udp(cfg).await
    }

    pub async fn stop_udp(&self, instance_id: &str) -> Result<(), RelayError> {
        let mut instances = self.instances.lock().await;
        let instance = instances
            .get_mut(instance_id)
            .ok_or_else(|| RelayError::invalid_param(instance_id, "实例不存在"))?;
        instance.stop_udp().await
    }

    pub async fn set_forward(&self, instance_id: &str, enabled: bool) -> Result<(), RelayError> {
        let instances = self.instances.lock().await;
        let instance = instances
            .get(instance_id)
            .ok_or_else(|| RelayError::invalid_param(instance_id, "实例不存在"))?;
        instance.set_forward(enabled);
        Ok(())
    }

    pub async fn send_to_platform(
        &self,
        instance_id: &str,
        bytes: Vec<u8>,
    ) -> Result<(), RelayError> {
        {
            let instances = self.instances.lock().await;
            let instance = instances
                .get(instance_id)
                .ok_or_else(|| RelayError::invalid_param(instance_id, "实例不存在"))?;
            instance.send_to_platform(bytes.clone()).await?;
        }
        self.sink.emit_data(RelayDataEvent::new(
            instance_id.to_string(),
            Direction::LR,
            &bytes,
        ));
        Ok(())
    }

    pub async fn send_to_terminal(
        &self,
        instance_id: &str,
        bytes: Vec<u8>,
    ) -> Result<(), RelayError> {
        {
            let instances = self.instances.lock().await;
            let instance = instances
                .get(instance_id)
                .ok_or_else(|| RelayError::invalid_param(instance_id, "实例不存在"))?;
            instance.send_to_terminal(bytes.clone()).await?;
        }
        self.sink.emit_data(RelayDataEvent::new(
            instance_id.to_string(),
            Direction::RR,
            &bytes,
        ));
        Ok(())
    }

    pub async fn shutdown_all(&self) -> Result<(), RelayError> {
        let mut ids: Vec<String> = self.instances.lock().await.keys().cloned().collect();
        ids.sort();
        for id in ids {
            self.dispose_instance(&id).await?;
        }
        Ok(())
    }

    pub async fn load_config(&self) -> PersistedConfig {
        self.config.lock().await.clone()
    }

    pub async fn save_config(&self, cfg: PersistedConfig) -> Result<(), RelayError> {
        self.store.save(&cfg)?;
        let mut current = self.config.lock().await;
        *current = cfg;
        current.normalize();
        self.sink.update_address_book(&current);
        Ok(())
    }

    /// 导出日志的默认文件名：安全 id + 本地时间戳，供保存对话框预填。
    pub fn export_log_file_name(&self, instance_id: &str) -> String {
        let stamp = chrono::Local::now().format("%Y%m%d%H%M%S");
        let safe_id: String = instance_id
            .chars()
            .map(|ch| if ch.is_ascii_alphanumeric() || ch == '-' { ch } else { '_' })
            .collect();
        format!("usopp-log-{safe_id}-{stamp}.log")
    }

    /// 导出日志的默认目录（应用配置目录下的 logs），用作保存对话框起始目录。
    pub fn export_log_directory(&self) -> PathBuf {
        self.store.base_dir().join("logs")
    }

    /// 确保保存对话框的默认目录存在；失败时对话框仍可回落到系统默认目录。
    pub fn ensure_export_log_directory(&self) {
        let _ = fs::create_dir_all(self.export_log_directory());
    }

    /// 把显示区日志按既有口径规范化后写入用户选定路径。
    pub fn export_log_to(
        &self,
        _instance_id: &str,
        content: &str,
        path: PathBuf,
    ) -> Result<PathBuf, RelayError> {
        let mut text = content.replace("\r\n", "\n").replace('\r', "\n");
        if !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
        }
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .map_err(|err| RelayError::io_error("logs", &err.to_string()))?;
        }
        fs::write(&path, text.as_bytes())
            .map_err(|err| RelayError::io_error("logs", &err.to_string()))?;
        Ok(path)
    }

    /// 把当前中转任务 JSON 写入用户在保存对话框中选定的路径。
    /// 与日志导出分开：这里写入 UTF-8 原文，不做换行规范化，也不改动既有 export_log_to。
    pub fn write_export_file(
        &self,
        content: &str,
        path: PathBuf,
    ) -> Result<PathBuf, RelayError> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .map_err(|err| RelayError::io_error("config", &err.to_string()))?;
        }
        fs::write(&path, content.as_bytes())
            .map_err(|err| RelayError::io_error("config", &err.to_string()))?;
        Ok(path)
    }

    /// 兼容旧调用：不经对话框，直接写到默认 logs 目录。
    pub fn export_log(&self, instance_id: &str, content: &str) -> Result<PathBuf, RelayError> {
        let path = self
            .export_log_directory()
            .join(self.export_log_file_name(instance_id));
        self.export_log_to(instance_id, content, path)
    }
}
