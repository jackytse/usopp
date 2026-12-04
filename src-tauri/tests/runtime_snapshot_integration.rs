//! 运行时快照跨模块集成测试：文件往返 / 坏数据回退 / 128MiB 裁剪 / 关键状态立即刷。
//!
//! 只使用 recorder 的公开 API，验证 `commands::get_runtime_snapshot` 返回的内存态
//! 在冷启动后能从 `usopp-runtime.txt` 完整恢复。

use std::path::PathBuf;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;

use usopp_lib::models::config::{PersistedConfig, RelayMode, TabMeta};
use usopp_lib::models::events::{ConnState, Direction, InstanceStatus, RelayDataEvent};
use usopp_lib::relay::recorder::{RuntimeRecorder, RuntimeSnapshot, RuntimeSnapshotStore};
use usopp_lib::error::RelayError;

fn temp_dir() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("usopp-runtime-it-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).expect("创建临时目录应成功");
    dir
}

fn data_event(instance_id: &str, bytes: &[u8]) -> RelayDataEvent {
    RelayDataEvent::new(instance_id.to_string(), Direction::RR, bytes)
}

fn status(instance_id: &str, state: ConnState, platform: bool, message: &str) -> InstanceStatus {
    InstanceStatus {
        instance_id: instance_id.to_string(),
        state,
        platform_connected: platform,
        terminal_connected: false,
        terminal_listening: false,
        message: message.to_string(),
        started_at_ms: None,
        accumulated_ms: 0,
    }
}

#[test]
fn snapshot_survives_cold_start_with_hex_data_and_system_events() {
    let dir = temp_dir();
    let path = dir.join("usopp-runtime.txt");
    let clock = Arc::new(AtomicI64::new(1_700_000_000_000));
    let recorder = RuntimeRecorder::with_clock(path.clone(), Arc::new(move || clock.load(Ordering::Relaxed)));

    let mut tab = TabMeta::new("tab-1".to_string(), "集成任务".to_string(), RelayMode::Tcp);
    tab.tcp_config.platform_ip = "192.168.1.10".to_string();
    tab.tcp_config.platform_port = 9000;
    tab.tcp_config.local_listen_port = 9100;
    let mut cfg = PersistedConfig::default();
    cfg.tabs.push(tab);
    recorder.update_address_book(&cfg);

    recorder.record_data(&data_event("tab-1", &[0x5f, 0x8d, 0x52, 0xb6]));
    recorder.record_status(&status("tab-1", ConnState::Connected, true, "平台服务器已连接"));
    recorder.record_status(&status("tab-1", ConnState::Idle, false, "平台连接断开"));

    let before = recorder.snapshot();
    let instance = before.instances.get("tab-1").expect("实例应被记录");
    assert_eq!(instance.data_events[0].payload_hex, "5F8D52B6");
    assert_eq!(instance.system_events[0].address, "192.168.1.10:9000");
    assert_eq!(instance.system_events[1].result, "断开");
    assert_eq!(instance.system_events[1].tone, "off");
    assert_eq!(instance.started_at_ms, None);
    assert_eq!(instance.accumulated_ms, 0);

    let restored = RuntimeRecorder::new(path).snapshot();
    assert_eq!(restored.instances["tab-1"].data_events, instance.data_events);
    assert_eq!(restored.instances["tab-1"].system_events, instance.system_events);
    assert_eq!(restored.instances["tab-1"].last_status, instance.last_status);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn broken_file_and_missing_fields_fall_back_to_empty_snapshot() {
    let dir = temp_dir();
    let store = RuntimeSnapshotStore::new(dir.clone());
    let path = store.path();
    std::fs::write(&path, "{ definitely not json").expect("写入坏数据应成功");
    assert!(RuntimeSnapshotStore::new(dir.clone()).load().instances.is_empty());

    std::fs::write(&path, r#"{"version":1,"instances":{"tab":{"data_events":"bad"}}}"#)
        .expect("写入缺字段快照应成功");
    let loaded = RuntimeRecorder::new(path.clone()).snapshot();
    assert!(loaded.instances.is_empty() || loaded.instances["tab"].data_events.is_empty());

    std::fs::write(&path, "[]").expect("写入非对象 JSON 应成功");
    assert!(RuntimeSnapshotStore::new(dir.clone()).load().instances.is_empty());
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn bounded_json_with_limit_trims_and_persists() {
    let mut snapshot = RuntimeSnapshot::default();
    for index in 0..3 {
        let mut instance = usopp_lib::relay::recorder::InstanceRuntimeSnapshot::default();
        for event in 0..20 {
            instance.data_events.push(usopp_lib::relay::recorder::RecordedDataEvent {
                direction: Direction::LR,
                timestamp_ms: 1_700_000_000_000 + event as i64,
                payload_hex: "BB".repeat(6_000),
            });
        }
        snapshot
            .instances
            .insert(format!("tab-{index}"), instance);
    }

    // 用小额 limit 验证裁剪阶梯，避免构造 128MiB 样本。
    let limit = 16 * 1024;
    let content = RuntimeRecorder::bounded_json_with_limit(&snapshot, limit);
    assert!(content.len() <= limit);
    let parsed = RuntimeSnapshot::from_json(&content);
    assert!(parsed
        .instances
        .values()
        .all(|instance| instance.data_events.is_empty()));

    let dir = temp_dir();
    let store = RuntimeSnapshotStore::new(dir.clone());
    store
        .save_with_limit(&snapshot, limit)
        .expect("超限时仍应可保存");
    let persisted = std::fs::metadata(store.path()).expect("文件应存在").len();
    assert!(persisted <= limit as u64);
    // 文件往返：读回的就是裁剪后的快照。
    assert_eq!(RuntimeSnapshotStore::new(dir.clone()).load(), parsed);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn idle_error_and_error_event_flush_immediately() {
    let dir = temp_dir();
    let path = dir.join("usopp-runtime.txt");
    let recorder = RuntimeRecorder::new(path.clone());

    recorder.record_status(&status("tab-1", ConnState::Running, true, "转发中"));
    // 普通状态交给节流，1s 窗口内不落盘。
    assert!(!path.exists());

    recorder.record_status(&status("tab-1", ConnState::Idle, false, "已停止"));
    assert!(path.exists());
    let saved = RuntimeSnapshotStore::with_path(path.clone()).load();
    assert_eq!(
        saved.instances["tab-1"].last_status.as_ref().map(|item| item.state),
        Some(ConnState::Idle)
    );

    recorder.record_error(&RelayError::io_error("tab-1", "读取失败"));
    let saved = RuntimeSnapshotStore::with_path(path).load();
    assert!(saved.instances["tab-1"]
        .system_events
        .iter()
        .any(|event| event.kind == "error" && event.label == "输入输出错误: 读取失败"));
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn status_dedupe_and_error_dedupe_are_applied_to_system_events() {
    let dir = temp_dir();
    let recorder = RuntimeRecorder::new(dir.join("usopp-runtime.txt"));
    for _ in 0..3 {
        recorder.record_status(&status("tab-1", ConnState::Running, true, "转发中"));
    }
    for _ in 0..3 {
        recorder.record_error(&RelayError::io_error("tab-1", "读取失败"));
    }
    let events = &recorder.snapshot().instances["tab-1"].system_events;
    assert_eq!(events.len(), 2);
    assert_eq!(events[0].kind, "status");
    assert_eq!(events[1].kind, "error");
    let _ = std::fs::remove_dir_all(dir);
}
