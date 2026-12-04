//! 转发业务内存估算：按当前中转实例的数据结构规模推算占用，单位 MB。
//!
//! 口径与进程 RSS 无关：统计活跃转发持有/产生的数据结构（实例基础开销、数据事件环形缓冲、
//! hex 负载、系统事件、连接采样、图表桶近似、去重集合、地址簿）。
//! 终端未连接且非 Running（断开/等待接入/停止）时，该实例的数据/事件/采样属于历史留存，
//! 不计入瞬时估算——数值随活跃转发增长、终端断开后回落到基础开销，前端图表单位仍为 MB。
//!
//! 本模块只放可解释、可单测的纯估算公式；状态遍历由 `RuntimeRecorder` 的只读方法完成，
//! 不改动事件/快照逻辑，不新增持久化字段，不读系统进程表。

use crate::relay::recorder::MAX_BUCKETS;

/// 单实例基础开销（配置、socket 句柄、状态结构、HashMap 表项），估算值，单位字节。
pub const PER_INSTANCE_BYTES: u64 = 32 * 1024;
/// 每条数据事件的固定开销（记录结构体 + 环形缓冲槽位），单位字节。
pub const PER_DATA_EVENT_BYTES: u64 = 64;
/// 每条系统事件的固定开销（记录结构体 + 环形缓冲槽位），单位字节。
pub const PER_SYSTEM_EVENT_BYTES: u64 = 160;
/// 每个 String 在字符长度之外的堆分配开销，单位字节。
pub const STRING_ALLOC_BYTES: u64 = 16;
/// 每条连接采样（i64 时间戳 + u8 连接数）的开销，单位字节。
pub const PER_CONNECTION_SAMPLE_BYTES: u64 = 32;
/// 每个图表桶的开销，单位字节。
pub const PER_BUCKET_BYTES: u64 = 64;
/// 地址簿每个实例的固定开销，单位字节。
pub const PER_ADDRESS_ENTRY_BYTES: u64 = 64;
/// 字节到 MB 的换算基数，与前端图表既有单位一致。
const BYTES_PER_MB: f64 = 1024.0 * 1024.0;

/// 单个 String 的堆占用：内容字节数 + 分配器固定开销。
pub fn string_bytes(value: &str) -> u64 {
    (value.len() as u64).saturating_add(STRING_ALLOC_BYTES)
}

/// 由记录器只读遍历得到的业务内存计数；`instance_count` 取 manager 活跃实例数，
/// `recorded_instances` 为记录器中已有数据的实例数，两者取较大值避免恢复快照时低估。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RelayMemoryCounts {
    pub instance_count: usize,
    pub recorded_instances: usize,
    pub data_events: usize,
    /// 数据事件 hex 负载对应的原始字节数（hex 长度 / 2）。
    pub payload_bytes: u64,
    pub system_events: usize,
    /// 系统事件 6 个字符串字段的占用之和（已含每个字符串的分配开销）。
    pub system_string_bytes: u64,
    /// 最近状态的 instance_id + message 占用（已含分配开销）。
    pub status_string_bytes: u64,
    pub connection_samples: usize,
    /// 状态去重键与错误去重键的字符串占用（已含分配开销）。
    pub dedupe_string_bytes: u64,
    /// 有图表数据的实例数：快照生成时仅按 data_events / connection_samples 物化最多
    /// MAX_BUCKETS 个桶。系统事件（连接/断开等）不产生图表桶，不得计入——否则终端断开
    /// 时新增的系统事件会让实例被误判为"有图表数据"，Relay 估算值反而跳升。
    pub instances_with_data: usize,
    pub address_book_entries: usize,
    /// 地址簿平台/终端地址的字符串占用（已含分配开销）。
    pub address_book_string_bytes: u64,
}

/// 按计数估算转发业务内存，单位字节。所有累加使用饱和运算，极端输入不会溢出。
pub fn estimate_relay_memory_bytes(counts: &RelayMemoryCounts) -> u64 {
    let instances = counts.instance_count.max(counts.recorded_instances) as u64;
    let base = instances.saturating_mul(PER_INSTANCE_BYTES);
    let data = (counts.data_events as u64)
        .saturating_mul(PER_DATA_EVENT_BYTES)
        .saturating_add(counts.payload_bytes);
    let system = (counts.system_events as u64)
        .saturating_mul(PER_SYSTEM_EVENT_BYTES)
        .saturating_add(counts.system_string_bytes);
    let status = counts.status_string_bytes;
    let samples = (counts.connection_samples as u64).saturating_mul(PER_CONNECTION_SAMPLE_BYTES);
    // 图表桶不在内存常驻，仅在 IPC 快照时按数据事件/连接采样物化；这里按上限保守计入。
    let buckets = (counts.instances_with_data as u64)
        .saturating_mul(MAX_BUCKETS as u64)
        .saturating_mul(PER_BUCKET_BYTES);
    let dedupe = counts.dedupe_string_bytes;
    let address = (counts.address_book_entries as u64)
        .saturating_mul(PER_ADDRESS_ENTRY_BYTES)
        .saturating_add(counts.address_book_string_bytes);
    base.saturating_add(data)
        .saturating_add(system)
        .saturating_add(status)
        .saturating_add(samples)
        .saturating_add(buckets)
        .saturating_add(dedupe)
        .saturating_add(address)
}

/// 字节换算为 MB（f64，有限且非负），与 `ApiResponse<f64>` 及图表单位一致。
pub fn bytes_to_mb(bytes: u64) -> f64 {
    bytes as f64 / BYTES_PER_MB
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_counts_estimate_zero() {
        assert_eq!(estimate_relay_memory_bytes(&RelayMemoryCounts::default()), 0);
        assert_eq!(bytes_to_mb(0), 0.0);
    }

    #[test]
    fn instance_count_sets_base_overhead() {
        let counts = RelayMemoryCounts {
            instance_count: 3,
            recorded_instances: 1,
            ..RelayMemoryCounts::default()
        };
        assert_eq!(estimate_relay_memory_bytes(&counts), 3 * PER_INSTANCE_BYTES);
    }

    #[test]
    fn recorded_instances_can_exceed_manager_count() {
        let counts = RelayMemoryCounts {
            instance_count: 0,
            recorded_instances: 5,
            ..RelayMemoryCounts::default()
        };
        assert_eq!(estimate_relay_memory_bytes(&counts), 5 * PER_INSTANCE_BYTES);
    }

    #[test]
    fn payload_bytes_and_events_grow_estimate() {
        let base = RelayMemoryCounts {
            instance_count: 1,
            ..RelayMemoryCounts::default()
        };
        let with_events = RelayMemoryCounts {
            data_events: 10,
            payload_bytes: 512,
            ..base.clone()
        };
        let with_more_payload = RelayMemoryCounts {
            data_events: 10,
            payload_bytes: 1024,
            ..base.clone()
        };
        assert_eq!(
            estimate_relay_memory_bytes(&with_events),
            estimate_relay_memory_bytes(&base) + 10 * PER_DATA_EVENT_BYTES + 512
        );
        assert!(
            estimate_relay_memory_bytes(&with_more_payload)
                > estimate_relay_memory_bytes(&with_events)
        );
    }

    #[test]
    fn system_events_samples_and_buckets_grow_estimate() {
        let base = RelayMemoryCounts {
            instance_count: 1,
            ..RelayMemoryCounts::default()
        };
        let with_events = RelayMemoryCounts {
            system_events: 4,
            system_string_bytes: 200,
            connection_samples: 12,
            instances_with_data: 1,
            ..base.clone()
        };
        assert!(estimate_relay_memory_bytes(&with_events) > estimate_relay_memory_bytes(&base));
        let with_string = RelayMemoryCounts {
            system_string_bytes: 400,
            ..with_events.clone()
        };
        assert!(
            estimate_relay_memory_bytes(&with_string) > estimate_relay_memory_bytes(&with_events)
        );
    }

    #[test]
    fn mb_conversion_and_saturation_are_safe() {
        let counts = RelayMemoryCounts {
            instance_count: usize::MAX,
            ..RelayMemoryCounts::default()
        };
        let bytes = estimate_relay_memory_bytes(&counts);
        assert_eq!(bytes, u64::MAX);
        let mb = bytes_to_mb(bytes);
        assert!(mb.is_finite() && mb >= 0.0);
    }

    #[test]
    fn string_bytes_includes_allocation_overhead() {
        assert_eq!(string_bytes("abc"), 3 + STRING_ALLOC_BYTES);
    }
}
