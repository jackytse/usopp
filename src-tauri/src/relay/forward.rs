//! ForwardTask：双向转发循环的生命周期与开关控制。
//! 实际读写循环位于 tcp.rs / udp.rs，本结构统一持有 AbortHandle 与转发开关。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::task::AbortHandle;

#[derive(Clone)]
pub struct ForwardTask {
    pub forward_flag: Arc<AtomicBool>,
    handles: Arc<std::sync::Mutex<Vec<AbortHandle>>>,
}

impl ForwardTask {
    pub fn new(forward_flag: Arc<AtomicBool>) -> Self {
        Self {
            forward_flag,
            handles: Arc::new(std::sync::Mutex::new(Vec::new())),
        }
    }

    /// 注册一个转发任务句柄。
    pub fn spawn_bidirectional(&self, handle: AbortHandle) {
        let mut handles = self
            .handles
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        handles.push(handle);
    }

    /// 转发开关即时生效：读写循环在每次转发前读取该标志。
    pub fn apply_forward_flag(&self, enabled: bool) {
        self.forward_flag.store(enabled, Ordering::Relaxed);
    }

    pub fn is_forwarding(&self) -> bool {
        self.forward_flag.load(Ordering::Relaxed)
    }

    pub fn check_recv_limit(&self, len: usize, limit: u32) -> bool {
        limit > 0 && len > limit as usize
    }

    pub fn abort(&self) {
        let mut handles = self
            .handles
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        for handle in handles.drain(..) {
            handle.abort();
        }
    }
}
