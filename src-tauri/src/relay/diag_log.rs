//! TCP / UDP 每任务独立诊断日志。
//!
//! 位置：`{app_config_dir}/logs/{protocol}-{instance_id}.log`，与
//! `usopp-runtime.txt` / `usopp-anomaly.log` 同属应用配置目录，绝不写源码或仓库。
//! 每个配置（标签）每个协议一个文件，跨重启追加，便于回溯链路变化。
//!
//! 设计约束：
//! - 只追加、不缓冲，崩溃前已写的行不会丢；
//! - 单文件超过 4MiB 轮转为 `.old`，避免长期运行撑爆磁盘；
//! - 写失败只打 stderr，绝不中断转发链路；
//! - instance_id 做字符白名单清洗，避免路径穿越/非法文件名。

use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};

use chrono::Local;

/// 单文件上限，超过后轮转为 `.old`。
const MAX_LOG_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Clone, Debug)]
pub struct RelayDiagLog {
    path: PathBuf,
}

impl RelayDiagLog {
    /// 由 app_config_dir、任务 id 与协议（tcp/udp）派生日志文件路径（不在此处创建文件）。
    pub fn new(log_dir: &Path, instance_id: &str, protocol: &str) -> Self {
        let safe_protocol: String = protocol
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
            .collect();
        let safe_id: String = instance_id
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let safe_id = if safe_id.is_empty() {
            "unknown".to_string()
        } else {
            safe_id
        };
        Self {
            path: log_dir
                .join("logs")
                .join(format!("{safe_protocol}-{safe_id}.log")),
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// 追加一行 `[时间] [级别] 消息`。日志失败绝不影响调用方。
    pub fn log(&self, level: &str, message: &str) {
        if let Some(parent) = self.path.parent() {
            if let Err(err) = std::fs::create_dir_all(parent) {
                eprintln!("[usopp] 诊断日志目录创建失败: {err}");
                return;
            }
        }
        // 轮转：先删旧 `.old`，再把当前文件改名，保持最多两份。
        if let Ok(metadata) = std::fs::metadata(&self.path) {
            if metadata.len().saturating_add(512) > MAX_LOG_BYTES {
                let old = self.path.with_extension("log.old");
                if let Err(err) = std::fs::remove_file(&old) {
                    if err.kind() != std::io::ErrorKind::NotFound {
                        eprintln!("[usopp] 删除旧诊断日志失败: {err}");
                    }
                }
                if let Err(err) = std::fs::rename(&self.path, &old) {
                    eprintln!("[usopp] 诊断日志轮转失败: {err}");
                }
            }
        }
        let line = format!(
            "[{}] [{}] {}\n",
            Local::now().format("%Y-%m-%d %H:%M:%S%.3f"),
            level,
            message
        );
        match OpenOptions::new().create(true).append(true).open(&self.path) {
            Ok(mut file) => {
                if let Err(err) = file.write_all(line.as_bytes()) {
                    eprintln!("[usopp] 诊断日志写入失败: {err}");
                }
            }
            Err(err) => eprintln!("[usopp] 诊断日志打开失败: {err}"),
        }
    }

    pub fn info(&self, message: &str) {
        self.log("INFO", message);
    }

    pub fn warn(&self, message: &str) {
        self.log("WARN", message);
    }

    pub fn error(&self, message: &str) {
        self.log("ERROR", message);
    }
}

#[cfg(test)]
mod tests {
    use super::RelayDiagLog;

    #[test]
    fn per_instance_and_protocol_file_appends_and_sanitizes_id() {
        let dir = std::env::temp_dir().join(format!("usopp-diag-log-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let udp = RelayDiagLog::new(&dir, "tab/../evil:1", "udp");
        assert_eq!(
            udp.path().file_name().unwrap().to_string_lossy(),
            "udp-tab____evil_1.log"
        );
        let tcp = RelayDiagLog::new(&dir, "tab/../evil:1", "tcp");
        assert_eq!(
            tcp.path().file_name().unwrap().to_string_lossy(),
            "tcp-tab____evil_1.log"
        );
        assert_ne!(udp.path(), tcp.path());

        udp.info("START local_port=9000");
        udp.warn("ICMP 10054 ignored");
        let content = std::fs::read_to_string(udp.path()).expect("日志文件应已创建");
        assert!(content.contains("[INFO] START local_port=9000"));
        assert!(content.contains("[WARN] ICMP 10054 ignored"));
        assert_eq!(content.lines().count(), 2);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn empty_id_falls_back_to_unknown() {
        let log = RelayDiagLog::new(std::path::Path::new("/tmp"), "", "udp");
        assert!(log.path().file_name().unwrap().to_string_lossy() == "udp-unknown.log");
    }
}
