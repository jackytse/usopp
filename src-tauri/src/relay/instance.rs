//! RelayInstance：单标签实例，持有 TCP 或 UDP 实现与转发开关。

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use crate::error::RelayError;
use crate::models::config::{RelayMode, TabMeta, TcpConfig, UdpConfig};
use crate::models::events::{ConnState, InstanceStatus};

use super::forward::ForwardTask;
use super::tcp::{update_status, TcpRelay};
use super::udp::UdpRelay;
use super::{lock_mutex, EventSink, RelayContext};

pub struct RelayInstance {
    pub instance_id: String,
    pub mode: RelayMode,
    pub status: Arc<Mutex<InstanceStatus>>,
    pub forward_flag: Arc<AtomicBool>,
    ctx: RelayContext,
    forward_task: ForwardTask,
    tcp: TcpRelay,
    udp: UdpRelay,
}

impl RelayInstance {
    pub fn new(tab: &TabMeta, sink: EventSink, log_dir: PathBuf) -> Self {
        let status = Arc::new(Mutex::new(InstanceStatus::new(tab.tab_id.clone())));
        let initial_forward = match tab.mode {
            RelayMode::Tcp => tab.tcp_config.forward_enabled,
            RelayMode::Udp => tab.udp_config.forward_enabled,
        };
        let forward_flag = Arc::new(AtomicBool::new(initial_forward));
        let ctx = RelayContext {
            instance_id: tab.tab_id.clone(),
            sink,
            status: status.clone(),
            forward_flag: forward_flag.clone(),
        };
        let tcp = TcpRelay::new(tab.tcp_config.clone(), &ctx, log_dir.clone());
        let udp = UdpRelay::new(tab.udp_config.clone(), log_dir);
        let forward_task = ForwardTask::new(forward_flag.clone());

        Self {
            instance_id: tab.tab_id.clone(),
            mode: tab.mode,
            status,
            forward_flag,
            ctx,
            forward_task,
            tcp,
            udp,
        }
    }

    pub async fn start_tcp(&mut self, cfg: TcpConfig) -> Result<(), RelayError> {
        self.mode = RelayMode::Tcp;
        self.set_forward(cfg.forward_enabled);
        self.tcp.connect_platform(cfg.clone(), &self.ctx).await?;
        update_status(
            &self.ctx,
            ConnState::Connected,
            Some(true),
            None,
            None,
            "平台服务器已连接",
        );
        Ok(())
    }

    pub async fn stop_tcp(&mut self) -> Result<(), RelayError> {
        self.tcp.disconnect_platform(&self.ctx);
        Ok(())
    }

    pub async fn listen_tcp(&mut self, port: u16) -> Result<(), RelayError> {
        self.mode = RelayMode::Tcp;
        self.tcp.listen_terminal(port, &self.ctx).await?;
        Ok(())
    }

    pub async fn stop_listen_tcp(&mut self) -> Result<(), RelayError> {
        self.tcp.stop_listen(&self.ctx);
        Ok(())
    }

    pub async fn start_udp(&mut self, cfg: UdpConfig) -> Result<(), RelayError> {
        self.mode = RelayMode::Udp;
        self.set_forward(cfg.forward_enabled);
        self.udp.start(cfg, &self.ctx).await?;
        Ok(())
    }

    pub async fn stop_udp(&mut self) -> Result<(), RelayError> {
        self.udp.stop(&self.ctx).await;
        Ok(())
    }

    pub async fn send_to_platform(&self, bytes: Vec<u8>) -> Result<(), RelayError> {
        let connected = lock_mutex(&self.status).platform_connected;
        if !connected {
            return Err(RelayError::not_connected(&self.instance_id));
        }
        match self.mode {
            RelayMode::Tcp => self.tcp.send_to_platform(bytes).map_err(|mut err| {
                err.instance_id = self.instance_id.clone();
                err
            }),
            RelayMode::Udp => self.udp.send_to_platform(bytes).await.map_err(|mut err| {
                err.instance_id = self.instance_id.clone();
                err
            }),
        }
    }

    pub async fn send_to_terminal(&self, bytes: Vec<u8>) -> Result<(), RelayError> {
        match self.mode {
            RelayMode::Tcp => {
                if !lock_mutex(&self.status).terminal_connected {
                    return Err(RelayError::no_terminal(&self.instance_id));
                }
                self.tcp.send_to_terminal(bytes).map_err(|mut err| {
                    err.instance_id = self.instance_id.clone();
                    err
                })
            }
            RelayMode::Udp => {
                if !self.udp.has_terminal() {
                    return Err(RelayError::no_terminal(&self.instance_id));
                }
                self.udp.send_to_terminal(bytes).await.map_err(|mut err| {
                    err.instance_id = self.instance_id.clone();
                    err
                })
            }
        }
    }

    pub fn set_forward(&self, enabled: bool) {
        self.forward_task.apply_forward_flag(enabled);
        self.forward_flag.store(enabled, Ordering::Relaxed);
    }

    pub fn status(&self) -> InstanceStatus {
        lock_mutex(&self.status).clone()
    }

    pub fn is_active(&self) -> bool {
        self.tcp.is_active() || self.udp.is_active()
    }

    pub async fn stop(&mut self) {
        self.tcp.stop(&self.ctx).await;
        self.udp.stop(&self.ctx).await;
    }
}
