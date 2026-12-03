//! UDP 转发：本地 socket ↔ 平台地址 / 终端地址（转发目标）。
//! 接收字节超限时完整保留并转发，仅发出 4007 提示（1 秒去重）。

use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use tokio::net::UdpSocket;
use tokio::task::JoinHandle;

use super::tcp::update_status;
use super::{lock_mutex, resolve_socket_addr, should_emit_limit_alert, RelayContext};
use crate::error::{ErrorCode, RelayError};
use crate::models::config::UdpConfig;
use crate::models::events::{ConnState, Direction, RelayDataEvent};

#[derive(Clone)]
pub struct UdpRelay {
    cfg: UdpConfig,
    socket: Arc<tokio::sync::Mutex<Option<Arc<UdpSocket>>>>,
    platform_addr: Arc<Mutex<Option<SocketAddr>>>,
    terminal_addr: Arc<Mutex<Option<SocketAddr>>>,
    last_alert: Arc<Mutex<Option<Instant>>>,
    tasks: Arc<Mutex<Vec<JoinHandle<()>>>>,
    active: Arc<AtomicBool>,
}

impl UdpRelay {
    pub fn new(cfg: UdpConfig) -> Self {
        Self {
            cfg,
            socket: Arc::new(tokio::sync::Mutex::new(None)),
            platform_addr: Arc::new(Mutex::new(None)),
            terminal_addr: Arc::new(Mutex::new(None)),
            last_alert: Arc::new(Mutex::new(None)),
            tasks: Arc::new(Mutex::new(Vec::new())),
            active: Arc::new(AtomicBool::new(false)),
        }
    }

    pub async fn start(&mut self, cfg: UdpConfig, ctx: &RelayContext) -> Result<(), RelayError> {
        self.abort_and_wait().await;
        *self.socket.lock().await = None;
        self.active.store(false, Ordering::Relaxed);
        *lock_mutex(&self.last_alert) = None;

        let platform_addr =
            resolve_socket_addr(&cfg.platform_ip, cfg.platform_port, &ctx.instance_id).await?;
        let terminal_addr =
            resolve_socket_addr(&cfg.terminal_ip, cfg.terminal_port, &ctx.instance_id)
                .await
                .map_err(|_| {
                    RelayError::new(
                        ErrorCode::NoTerminal,
                        "终端 IP/端口无效，无法配置转发目标",
                        &ctx.instance_id,
                    )
                })?;

        let socket = match UdpSocket::bind(format!("0.0.0.0:{}", cfg.local_port)).await {
            Ok(socket) => socket,
            Err(err) if err.kind() == std::io::ErrorKind::AddrInUse => {
                return Err(RelayError::port_in_use(&ctx.instance_id))
            }
            Err(err) => return Err(RelayError::io_error(&ctx.instance_id, &err.to_string())),
        };
        let socket = Arc::new(socket);
        *self.socket.lock().await = Some(socket.clone());
        *lock_mutex(&self.platform_addr) = Some(platform_addr);
        *lock_mutex(&self.terminal_addr) = Some(terminal_addr);
        self.cfg = cfg.clone();
        self.active.store(true, Ordering::Relaxed);
        update_status(
            ctx,
            ConnState::Running,
            Some(true),
            Some(true),
            None,
            "UDP 已开启，等待报文",
        );

        let loop_ctx = ctx.clone();
        let loop_socket = socket.clone();
        let limit = cfg.recv_char_limit;
        let last_alert = self.last_alert.clone();
        let task = tokio::spawn(async move {
            let mut buffer = vec![0u8; 65_535];
            loop {
                let (size, peer) = match loop_socket.recv_from(&mut buffer).await {
                    Ok(result) => result,
                    Err(err) => {
                        loop_ctx.sink.emit_error(RelayError::io_error(
                            &loop_ctx.instance_id,
                            &format!("UDP 接收失败: {err}"),
                        ));
                        update_status(
                            &loop_ctx,
                            ConnState::Error,
                            Some(false),
                            Some(false),
                            None,
                            "UDP 接收失败",
                        );
                        break;
                    }
                };
                if size == 0 {
                    continue;
                }

                // 平台发来的报文 → RR → 转发到终端；其余（终端侧）→ LR → 转发到平台。
                let from_platform = peer == platform_addr;
                let direction = if from_platform {
                    Direction::RR
                } else {
                    Direction::LR
                };
                let bytes = buffer[..size].to_vec();
                loop_ctx.sink.emit_data(RelayDataEvent::new(
                    loop_ctx.instance_id.clone(),
                    direction,
                    &bytes,
                ));

                if limit > 0 && size > limit as usize {
                    if should_emit_limit_alert(&mut lock_mutex(&last_alert), Instant::now()) {
                        loop_ctx.sink.emit_error(RelayError::recv_limit_exceeded(
                            &loop_ctx.instance_id,
                            size,
                            limit,
                        ));
                        update_status(
                            &loop_ctx,
                            ConnState::Running,
                            None,
                            None,
                            None,
                            &format!(
                                "报文 {size} 字节超过上限 {limit} 字节（已完整保留，未截断）"
                            ),
                        );
                    }
                }

                if loop_ctx.forward_flag.load(Ordering::Relaxed) {
                    let target = if from_platform {
                        terminal_addr
                    } else {
                        platform_addr
                    };
                    if let Err(err) = loop_socket.send_to(&bytes, target).await {
                        loop_ctx.sink.emit_error(RelayError::io_error(
                            &loop_ctx.instance_id,
                            &format!("UDP 转发失败: {err}"),
                        ));
                        update_status(
                            &loop_ctx,
                            ConnState::Error,
                            Some(false),
                            Some(false),
                            None,
                            "UDP 转发失败",
                        );
                    }
                }
            }
        });
        lock_mutex(&self.tasks).push(task);
        Ok(())
    }

    pub async fn stop(&self, ctx: &RelayContext) {
        self.abort_and_wait().await;
        *self.socket.lock().await = None;
        *lock_mutex(&self.platform_addr) = None;
        *lock_mutex(&self.terminal_addr) = None;
        self.active.store(false, Ordering::Relaxed);
        update_status(ctx, ConnState::Idle, Some(false), Some(false), None, "UDP关闭.");
    }

    pub async fn send_to_platform(&self, bytes: Vec<u8>) -> Result<(), RelayError> {
        let socket = self.socket.lock().await.clone();
        let target = *lock_mutex(&self.platform_addr);
        match (socket, target) {
            (Some(socket), Some(target)) => socket
                .send_to(&bytes, target)
                .await
                .map(|_| ())
                .map_err(|err| RelayError::io_error("", &err.to_string())),
            _ => Err(RelayError::not_connected("")),
        }
    }

    pub async fn send_to_terminal(&self, bytes: Vec<u8>) -> Result<(), RelayError> {
        let socket = self.socket.lock().await.clone();
        let target = *lock_mutex(&self.terminal_addr);
        match (socket, target) {
            (Some(socket), Some(target)) => socket
                .send_to(&bytes, target)
                .await
                .map(|_| ())
                .map_err(|err| RelayError::io_error("", &err.to_string())),
            _ => Err(RelayError::no_terminal("")),
        }
    }

    pub fn is_active(&self) -> bool {
        self.active.load(Ordering::Relaxed)
    }

    pub fn has_terminal(&self) -> bool {
        lock_mutex(&self.terminal_addr).is_some()
    }

    /// 同步中止（Drop 使用），不等待任务释放资源。
    fn abort_tasks(&self) {
        let handles: Vec<JoinHandle<()>> = lock_mutex(&self.tasks).drain(..).collect();
        for handle in handles {
            handle.abort();
        }
    }

    /// 停止时等待任务真正结束，确保 socket 释放后端口可立即复用。
    async fn abort_and_wait(&self) {
        let handles: Vec<JoinHandle<()>> = lock_mutex(&self.tasks).drain(..).collect();
        for handle in &handles {
            handle.abort();
        }
        for handle in handles {
            let _ = handle.await;
        }
    }
}

impl Drop for UdpRelay {
    fn drop(&mut self) {
        self.abort_tasks();
    }
}
