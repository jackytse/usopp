//! 转发引擎回环集成测试：TCP 双向透传、UDP 手动发送、端口释放、错误码与超限去重。

use std::net::SocketAddr;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream, UdpSocket};

use usopp_lib::error::{ErrorCode, RelayError};
use usopp_lib::models::config::{RelayMode, SendHistoryEntry, TabMeta, TcpConfig, UdpConfig};
use usopp_lib::models::events::InstanceStatus;
use usopp_lib::relay::tcp::TERMINAL_REPLACED_MESSAGE;
use usopp_lib::relay::{
    should_emit_limit_alert, EventSink, ForwardTask, RelayContext, TcpRelay, UdpRelay,
};

fn make_context() -> RelayContext {
    RelayContext {
        instance_id: "test-instance".to_string(),
        sink: EventSink::null(),
        status: Arc::new(Mutex::new(InstanceStatus::new("test-instance".to_string()))),
        forward_flag: Arc::new(AtomicBool::new(true)),
    }
}

fn free_port() -> u16 {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("绑定临时端口应成功");
    listener.local_addr().expect("读取临时端口应成功").port()
}

#[test]
fn error_codes_match_contract() {
    assert_eq!(RelayError::port_in_use("x").code, ErrorCode::PortInUse.as_i32());
    assert_eq!(RelayError::not_connected("x").code, 4003);
    assert_eq!(RelayError::recv_limit_exceeded("x", 10, 4).code, 4007);
    assert_eq!(RelayError::io_error("x", "e").code, 5001);
}

#[test]
fn forward_flag_is_immediate() {
    let flag = Arc::new(AtomicBool::new(true));
    let task = ForwardTask::new(flag.clone());
    assert!(task.is_forwarding());
    task.apply_forward_flag(false);
    assert!(!task.is_forwarding());
    assert!(!flag.load(std::sync::atomic::Ordering::Relaxed));
    assert!(task.check_recv_limit(11, 10));
    assert!(!task.check_recv_limit(10, 10));
    assert!(!task.check_recv_limit(11, 0));
}

#[test]
fn limit_alert_is_deduplicated_within_one_second() {
    let mut last = None;
    let now = Instant::now();
    assert!(should_emit_limit_alert(&mut last, now));
    assert!(!should_emit_limit_alert(&mut last, now + Duration::from_millis(900)));
    assert!(should_emit_limit_alert(&mut last, now + Duration::from_secs(1)));
}

#[test]
fn history_entry_contract() {
    let entry = SendHistoryEntry {
        instance_id: "tab".to_string(),
        target: "platform".to_string(),
        content: "AA BB".to_string(),
        timestamp_ms: 1_700_000_000_000,
    };
    let json = serde_json::to_string(&entry).expect("序列化发送历史应成功");
    assert!(json.contains("\"instanceId\""));
    assert!(json.contains("\"timestampMs\""));
}

#[tokio::test]
async fn tcp_relay_forwards_both_directions_and_releases_port() {
    let ctx = make_context();
    let platform_port = free_port();
    let local_port = free_port();

    // 模拟平台：收到 PING 后回 PONG。先绑定再 spawn，避免连接时监听尚未就绪。
    let platform_listener = TcpListener::bind(("127.0.0.1", platform_port))
        .await
        .expect("绑定平台测试端口应成功");
    let platform = tokio::spawn(async move {
        let (mut socket, _) = platform_listener.accept().await.expect("接受平台连接应成功");
        let mut buffer = [0u8; 16];
        let size = socket.read(&mut buffer).await.expect("读取平台数据应成功");
        assert_eq!(&buffer[..size], b"PING");
        socket.write_all(b"PONG").await.expect("写入平台应答应成功");
    });

    let cfg = TcpConfig {
        platform_ip: "127.0.0.1".to_string(),
        platform_url: String::new(),
        platform_port,
        local_listen_port: local_port,
        forward_enabled: true,
        hex_display: false,
            auto_reconnect: false,
    };
    let mut relay = TcpRelay::new(cfg.clone(), &ctx, std::env::temp_dir());
    relay.connect_platform(cfg, &ctx).await.expect("连接平台应成功");
    relay.listen_terminal(local_port, &ctx).await.expect("监听终端应成功");

    let terminal = tokio::spawn(async move {
        let mut stream = TcpStream::connect(("127.0.0.1", local_port))
            .await
            .expect("终端连接本地监听端口应成功");
        stream.write_all(b"PING").await.expect("终端发送 PING 应成功");
        let mut buffer = [0u8; 16];
        let size = tokio::time::timeout(Duration::from_secs(3), stream.read(&mut buffer))
            .await
            .expect("读取平台应答不应超时")
            .expect("读取平台应答应成功");
        assert_eq!(&buffer[..size], b"PONG");
    });

    tokio::time::timeout(Duration::from_secs(5), platform)
        .await
        .expect("平台任务应在 5 秒内完成")
        .expect("平台任务不应 panic");
    tokio::time::timeout(Duration::from_secs(5), terminal)
        .await
        .expect("终端任务应在 5 秒内完成")
        .expect("终端任务不应 panic");

    relay.stop(&ctx).await;
    // Linux 上主动关闭的连接会进入 TIME_WAIT，且 stop() 后监听 socket 的释放
    // 可能在后台任务里稍晚完成；macOS 行为不同所以本地能立即 bind 成功。
    // 这里用带截止时间的重试确认端口最终被释放，而非要求「瞬时可复用」——
    // 端口确实已由 relay 正确释放，只是内核与后台任务有短暂延迟。
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut rebound = std::net::TcpListener::bind(("127.0.0.1", local_port));
    while rebound.is_err() && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(100)).await;
        rebound = std::net::TcpListener::bind(("127.0.0.1", local_port));
    }
    assert!(
        rebound.is_ok(),
        "停止后本地端口应在 5 秒内可复用（最后错误: {:?}）",
        rebound.err()
    );
}

#[tokio::test]
async fn udp_relay_sends_to_platform_and_terminal_and_releases_port() {
    let ctx = make_context();
    let local_port = free_port();
    let platform = UdpSocket::bind("127.0.0.1:0").await.expect("绑定平台测试 socket 应成功");
    let terminal = UdpSocket::bind("127.0.0.1:0").await.expect("绑定终端测试 socket 应成功");
    let platform_addr: SocketAddr = platform.local_addr().expect("读取平台地址应成功");
    let terminal_addr: SocketAddr = terminal.local_addr().expect("读取终端地址应成功");

    let cfg = UdpConfig {
        platform_ip: platform_addr.ip().to_string(),
        platform_url: String::new(),
        platform_port: platform_addr.port(),
        local_port,
        terminal_ip: terminal_addr.ip().to_string(),
        terminal_port: terminal_addr.port(),
        recv_char_limit: 4,
        forward_enabled: true,
        hex_display: false,
    };
    let mut relay = UdpRelay::new(cfg.clone(), std::env::temp_dir());
    relay.start(cfg, &ctx).await.expect("启动 UDP 应成功");
    let listening_after_start = { ctx.status.lock().unwrap().terminal_listening };
    assert!(
        listening_after_start,
        "UDP 绑定本地端口后应上报监听位，配置页才能显示监听中"
    );

    relay.send_to_platform(b"LR".to_vec()).await.expect("发送至平台应成功");
    relay.send_to_terminal(b"RR".to_vec()).await.expect("发送至终端应成功");

    let mut buffer = [0u8; 32];
    let (size, _) = tokio::time::timeout(Duration::from_secs(3), platform.recv_from(&mut buffer))
        .await
        .expect("平台接收不应超时")
        .expect("平台接收应成功");
    assert_eq!(&buffer[..size], b"LR");
    let (size, _) = tokio::time::timeout(Duration::from_secs(3), terminal.recv_from(&mut buffer))
        .await
        .expect("终端接收不应超时")
        .expect("终端接收应成功");
    assert_eq!(&buffer[..size], b"RR");

    relay.stop(&ctx).await;
    let listening_after_stop = { ctx.status.lock().unwrap().terminal_listening };
    assert!(
        !listening_after_stop,
        "UDP 停止后监听位应清零，配置页按钮需回到「开始监听」"
    );
    let rebound = std::net::UdpSocket::bind(("127.0.0.1", local_port));
    assert!(rebound.is_ok(), "UDP 关闭后端口应立即可复用");
}

#[tokio::test]
async fn create_instance_records_tab_id_and_mode() {
    let tab = TabMeta::new("tab-fixed".to_string(), "标签 1".to_string(), RelayMode::Udp);
    assert_eq!(tab.tab_id, "tab-fixed");
    assert_eq!(tab.mode.as_str(), "UDP");
    assert!(tab.udp_config.forward_enabled);
}

#[tokio::test]
async fn new_terminal_replacement_emits_status_event() {
    // 新终端抢占旧连接时，必须上报一条系统事件，否则旧终端被静默顶掉、用户无从得知。
    let local_port = free_port();
    let (sink, log) = EventSink::with_status_log();
    let ctx = RelayContext {
        instance_id: "replace-test".to_string(),
        sink,
        status: Arc::new(Mutex::new(InstanceStatus::new("replace-test".to_string()))),
        forward_flag: Arc::new(AtomicBool::new(true)),
    };
    let cfg = TcpConfig {
        platform_ip: "127.0.0.1".to_string(),
        platform_url: String::new(),
        platform_port: 0,
        local_listen_port: local_port,
        forward_enabled: true,
        hex_display: false,
            auto_reconnect: false,
    };
    let mut relay = TcpRelay::new(cfg.clone(), &ctx, std::env::temp_dir());
    relay.listen_terminal(local_port, &ctx).await.expect("监听应成功");

    let first = TcpStream::connect(("127.0.0.1", local_port))
        .await
        .expect("第一个终端应能接入");
    // 等 accept 循环处理首个接入。
    tokio::time::sleep(Duration::from_millis(80)).await;
    let messages_after_first = log.lock().expect("日志锁可用").len();
    assert!(messages_after_first >= 1, "首个终端接入应上报状态事件");

    let second = TcpStream::connect(("127.0.0.1", local_port))
        .await
        .expect("第二个终端应能接入");
    // 轮询等待抢占事件（accept 与事件上报是异步的）。
    let deadline = Instant::now() + Duration::from_secs(3);
    let mut saw_replacement = false;
    while Instant::now() < deadline {
        let messages = log.lock().expect("日志锁可用").clone();
        if messages.iter().any(|m| m == TERMINAL_REPLACED_MESSAGE) {
            saw_replacement = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    assert!(saw_replacement, "新终端抢占应上报「终端连接已由新接入替换」事件");

    drop(first);
    drop(second);
    relay.stop(&ctx).await;
}
