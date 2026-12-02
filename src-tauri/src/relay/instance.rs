//! RelayInstance：单标签实例，持有 TCP 或 UDP 实现、转发开关与连接态超时判定。

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::error::RelayError;
use crate::models::config::{RelayMode, TabMeta, TcpConfig, UdpConfig};
use crate::models::events::{ConnState, InstanceStatus, TimeoutEvent};

use super::forward::ForwardTask;
use super::tcp::{update_status, TcpRelay};
use super::udp::UdpRelay;
use super::{lock_mutex, EventSink, RelayContext};

#[derive(Default)]
struct AbnormalTracker {
    since: Option<Instant>,
    reported: bool,
}

pub struct RelayInstance {
    pub instance_id: String,
    pub mode: RelayMode,
    pub status: Arc<Mutex<InstanceStatus>>,
    pub forward_flag: Arc<AtomicBool>,
    ctx: RelayContext,
    timeout_seconds: Arc<AtomicU32>,
    tracker: Arc<Mutex<AbnormalTracker>>,
    expect_platform: Arc<AtomicBool>,
    expect_terminal: Arc<AtomicBool>,
    forward_task: ForwardTask,
    tcp: TcpRelay,
    udp: UdpRelay,
}

impl RelayInstance {
    pub fn new(tab: &TabMeta, sink: EventSink) -> Self {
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
        let tcp = TcpRelay::new(tab.tcp_config.clone(), &ctx);
        let udp = UdpRelay::new(tab.udp_config.clone());
        let forward_task = ForwardTask::new(forward_flag.clone());

        Self {
            instance_id: tab.tab_id.clone(),
            mode: tab.mode,
            status,
            forward_flag,
            ctx,
            timeout_seconds: Arc::new(AtomicU32::new(tab.tcp_config.timeout_seconds)),
            tracker: Arc::new(Mutex::new(AbnormalTracker::default())),
            expect_platform: Arc::new(AtomicBool::new(false)),
            expect_terminal: Arc::new(AtomicBool::new(false)),
            forward_task,
            tcp,
            udp,
        }
    }

    pub async fn start_tcp(&mut self, cfg: TcpConfig) -> Result<(), RelayError> {
        self.mode = RelayMode::Tcp;
        self.set_forward(cfg.forward_enabled);
        self.set_timeout(cfg.timeout_seconds);
        self.expect_platform.store(
            !cfg.platform_ip.trim().is_empty() && cfg.platform_port > 0,
            Ordering::Relaxed,
        );
        self.tcp.connect_platform(cfg.clone(), &self.ctx).await?;
        self.expect_platform.store(true, Ordering::Relaxed);
        self.reset_tracker();
        update_status(
            &self.ctx,
            ConnState::Connected,
            Some(true),
            None,
            "平台服务器已连接",
        );
        Ok(())
    }

    pub async fn stop_tcp(&mut self) -> Result<(), RelayError> {
        self.tcp.disconnect_platform(&self.ctx);
        self.expect_platform.store(false, Ordering::Relaxed);
        self.reset_tracker();
        Ok(())
    }

    pub async fn listen_tcp(&mut self, port: u16) -> Result<(), RelayError> {
        self.mode = RelayMode::Tcp;
        self.tcp.listen_terminal(port, &self.ctx).await?;
        self.expect_terminal.store(true, Ordering::Relaxed);
        self.reset_tracker();
        Ok(())
    }

    pub async fn stop_listen_tcp(&mut self) -> Result<(), RelayError> {
        self.tcp.stop_listen(&self.ctx);
        self.expect_terminal.store(false, Ordering::Relaxed);
        self.reset_tracker();
        Ok(())
    }

    pub async fn start_udp(&mut self, cfg: UdpConfig) -> Result<(), RelayError> {
        self.mode = RelayMode::Udp;
        self.set_forward(cfg.forward_enabled);
        self.set_timeout(cfg.timeout_seconds);
        self.udp.start(cfg, &self.ctx).await?;
        self.expect_platform.store(true, Ordering::Relaxed);
        self.expect_terminal.store(true, Ordering::Relaxed);
        self.reset_tracker();
        Ok(())
    }

    pub async fn stop_udp(&mut self) -> Result<(), RelayError> {
        self.udp.stop(&self.ctx).await;
        self.expect_platform.store(false, Ordering::Relaxed);
        self.expect_terminal.store(false, Ordering::Relaxed);
        self.reset_tracker();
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

    pub fn set_timeout(&self, seconds: u32) {
        self.timeout_seconds.store(seconds, Ordering::Relaxed);
        self.reset_tracker();
    }

    pub fn status(&self) -> InstanceStatus {
        lock_mutex(&self.status).clone()
    }

    pub fn is_active(&self) -> bool {
        self.tcp.is_active() || self.udp.is_active()
    }

    /// 基于连接态判定超时，不按收包间隔计时；0 秒阈值立即触发。
    pub fn evaluate_connection_state(&self) {
        let (expect_platform, expect_terminal) = (
            self.expect_platform.load(Ordering::Relaxed),
            self.expect_terminal.load(Ordering::Relaxed),
        );
        let abnormal = {
            let status = lock_mutex(&self.status);
            if expect_platform && !status.platform_connected {
                Some((
                    "platform",
                    "平台连接异常或未连接，请检查平台服务与网络",
                ))
            } else if expect_terminal && !status.terminal_connected {
                Some(("terminal", "终端连接异常或未接入，请检查终端链路"))
            } else {
                None
            }
        };

        match abnormal {
            Some((target, message)) => {
                let now = Instant::now();
                let threshold = self.timeout_seconds.load(Ordering::Relaxed);
                let mut tracker = lock_mutex(&self.tracker);
                let since = *tracker.since.get_or_insert(now);
                if now.duration_since(since) >= Duration::from_secs(threshold as u64)
                    && !tracker.reported
                {
                    tracker.reported = true;
                    drop(tracker);
                    let event = TimeoutEvent {
                        instance_id: self.instance_id.clone(),
                        target: target.to_string(),
                        state: ConnState::Timeout,
                        message: message.to_string(),
                    };
                    self.ctx.sink.emit_timeout(event);
                    update_status(
                        &self.ctx,
                        ConnState::Timeout,
                        None,
                        None,
                        &format!("[{target}] {message}"),
                    );
                }
            }
            None => {
                let was_reported = {
                    let mut tracker = lock_mutex(&self.tracker);
                    let reported = tracker.reported;
                    tracker.since = None;
                    tracker.reported = false;
                    reported
                };
                if was_reported && self.status().state == ConnState::Timeout {
                    let restored = match self.mode {
                        RelayMode::Tcp => {
                            let status = self.status();
                            if status.platform_connected && status.terminal_connected {
                                ConnState::Running
                            } else if status.platform_connected {
                                ConnState::Connected
                            } else {
                                ConnState::Listening
                            }
                        }
                        RelayMode::Udp => ConnState::Running,
                    };
                    let message = match restored {
                        ConnState::Running => "链路已恢复，双向透传中",
                        ConnState::Connected => "平台服务器已连接",
                        _ => "监听已恢复，等待终端接入",
                    };
                    update_status(&self.ctx, restored, None, None, message);
                }
            }
        }
    }

    pub async fn stop(&mut self) {
        self.tcp.stop(&self.ctx).await;
        self.udp.stop(&self.ctx).await;
        self.expect_platform.store(false, Ordering::Relaxed);
        self.expect_terminal.store(false, Ordering::Relaxed);
        self.reset_tracker();
    }

    fn reset_tracker(&self) {
        let mut tracker = lock_mutex(&self.tracker);
        tracker.since = None;
        tracker.reported = false;
    }
}
