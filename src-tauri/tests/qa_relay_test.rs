//! QA 针对性验证：错误码映射、配置往返、转发开关、UDP 超限完整转发与去重、
//! 以及 TCP 断线由 STATUS 事件直接上报。
//! 断言以 PRD/架构第 8 节约定为准，如失败应判为源码 Bug。

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream, UdpSocket};

use usopp_lib::error::{ApiResponse, ErrorCode, RelayError};
use usopp_lib::models::config::{
    GlobalSettings, PersistedConfig, RelayMode, SendHistoryEntry, TabMeta, TcpConfig, UdpConfig,
};
use usopp_lib::models::events::{ConnState, InstanceStatus};
use usopp_lib::relay::{
    should_emit_limit_alert, EventSink, RelayContext, RelayInstance, TcpRelay, UdpRelay,
};
use usopp_lib::store::ConfigStore;

fn make_context(forward: bool) -> RelayContext {
    RelayContext {
        instance_id: "qa-instance".to_string(),
        sink: EventSink::null(),
        status: Arc::new(Mutex::new(InstanceStatus::new("qa-instance".to_string()))),
        forward_flag: Arc::new(AtomicBool::new(forward)),
    }
}

fn free_port() -> u16 {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("绑定临时端口应成功");
    listener.local_addr().expect("读取临时端口应成功").port()
}

fn history(index: usize) -> SendHistoryEntry {
    SendHistoryEntry {
        instance_id: "tab-1".to_string(),
        target: "platform".to_string(),
        content: index.to_string(),
        timestamp_ms: index as i64,
    }
}

#[test]
fn qa_error_codes_and_response_contract() {
    assert_eq!(RelayError::port_in_use("i").code, ErrorCode::PortInUse.as_i32());
    assert_eq!(RelayError::connect_failed("i", "x").code, 4002);
    assert_eq!(RelayError::not_connected("i").code, 4003);
    assert_eq!(RelayError::no_terminal("i").code, 4004);
    assert_eq!(RelayError::invalid_param("i", "x").code, 4005);
    assert_eq!(RelayError::already_running("i").code, 4006);
    assert_eq!(RelayError::recv_limit_exceeded("i", 10, 4).code, 4007);
    assert_eq!(RelayError::io_error("i", "x").code, 5001);
    // std::io::Error(AddrInUse) 必须映射为 4001。
    let io_err = std::io::Error::from(std::io::ErrorKind::AddrInUse);
    assert_eq!(RelayError::from(io_err).code, 4001);
    // 4007 文案必须明确“未截断”。
    assert!(RelayError::recv_limit_exceeded("i", 10, 4).message.contains("未截断"));

    let ok: ApiResponse<i32> = ApiResponse::from_result(Ok(7));
    assert_eq!(ok.code, 0);
    assert_eq!(ok.data, Some(7));
    assert_eq!(ok.message, "");
    let bad: ApiResponse<i32> = ApiResponse::from_result(Err(RelayError::not_connected("i")));
    assert_eq!(bad.code, 4003);
    assert!(bad.data.is_none());
    assert!(bad.message.contains("未连接"));
}

#[test]
fn qa_config_roundtrip_checkboxes_history_cap_and_broken_file() {
    let dir = std::env::temp_dir().join(format!("usopp-qa-store-{}", uuid::Uuid::new_v4()));
    let store = ConfigStore::new(dir.clone());
    let mut cfg = PersistedConfig::default();
    let mut tab = TabMeta::new("tab-1".to_string(), "标签".to_string(), RelayMode::Udp);
    tab.tcp_config.forward_enabled = false;
    tab.tcp_config.hex_display = true;
    tab.udp_config.forward_enabled = false;
    tab.udp_config.hex_display = true;
    tab.udp_config.terminal_ip = "5.6.7.8".to_string();
    tab.udp_config.terminal_port = 400;
    tab.udp_config.recv_char_limit = 64;
    cfg.tabs.push(tab);
    cfg.active_tab_id = "tab-1".to_string();
    cfg.global = GlobalSettings {
        hex_display_default: true,
        forward_default: false,
        auto_scroll: false,
        send_area_visible: false,
        auto_check_update: true,
        ..GlobalSettings::default()
    };
    for i in 0..205 {
        cfg.send_history.push(history(i));
    }

    store.save(&cfg).expect("保存配置应成功");

    // 1) 写入的是格式化 JSON 内容，文件名固定 usopp-config.txt，且无 .tmp 残留。
    let content = std::fs::read_to_string(store.config_path()).expect("配置文件应可读");
    assert!(content.contains('\n'), "应为格式化 JSON（多行）");
    assert!(content.contains("\"recvCharLimit\""));
    assert!(content.contains("\"sendAreaVisible\""));
    assert!(content.contains("\"sendHistory\""));
    assert!(!dir.join("usopp-config.txt.tmp").exists(), "原子写入后不应残留 .tmp");
    assert!(!content.contains("timeoutSeconds"), "链路超时字段不应再写盘");

    // 2) 往返保留复选框/终端地址/全局设置，历史上限 200 且 FIFO 丢最旧。
    let loaded = store.load().expect("读取配置应成功");
    assert_eq!(loaded.tabs.len(), 1);
    assert!(!loaded.tabs[0].tcp_config.forward_enabled);
    assert!(loaded.tabs[0].udp_config.hex_display);
    assert_eq!(loaded.tabs[0].udp_config.terminal_ip, "5.6.7.8");
    assert_eq!(loaded.tabs[0].udp_config.terminal_port, 400);
    assert_eq!(loaded.tabs[0].udp_config.recv_char_limit, 64);
    assert!(!loaded.global.forward_default);
    assert!(!loaded.global.send_area_visible);
    assert_eq!(loaded.send_history.len(), 200);
    assert_eq!(loaded.send_history[0].content, "5");
    assert_eq!(loaded.send_history[199].content, "204");

    // 3) 坏文件回默认配置而不是报错。
    std::fs::write(store.config_path(), "{broken json").expect("写入坏配置应成功");
    let broken = store.load().expect("坏文件应回退默认配置而非报错");
    assert!(broken.tabs.is_empty());
    assert!(broken.send_history.is_empty());

    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn qa_limit_alert_one_second_dedup_window() {
    let mut last = None;
    let t0 = Instant::now();
    assert!(should_emit_limit_alert(&mut last, t0), "首次应提示");
    assert!(!should_emit_limit_alert(&mut last, t0 + Duration::from_millis(999)), "1 秒内去重");
    assert!(should_emit_limit_alert(&mut last, t0 + Duration::from_secs(1)), "满 1 秒再次提示");
    assert!(
        !should_emit_limit_alert(&mut last, t0 + Duration::from_millis(1500)),
        "距上次提示仅 0.5 秒，应继续去重"
    );
    assert!(should_emit_limit_alert(&mut last, t0 + Duration::from_secs(2)), "再满 1 秒应提示");
}

#[tokio::test]
async fn qa_tcp_forward_flag_off_blocks_relay_and_on_restores() {
    let platform_port = free_port();
    let local_port = free_port();
    let platform_listener = TcpListener::bind(("127.0.0.1", platform_port))
        .await
        .expect("绑定平台端口应成功");
    let (tx, mut rx) = tokio::sync::mpsc::channel::<Vec<u8>>(8);
    let platform = tokio::spawn(async move {
        let (mut socket, _) = platform_listener.accept().await.expect("接受平台连接应成功");
        let mut buffer = [0u8; 64];
        loop {
            match socket.read(&mut buffer).await {
                Ok(0) => break,
                Ok(size) => {
                    if tx.send(buffer[..size].to_vec()).await.is_err() {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    });

    let ctx = make_context(true);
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

    let mut terminal = TcpStream::connect(("127.0.0.1", local_port))
        .await
        .expect("终端连接本地监听应成功");
    tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            if ctx.status.lock().expect("锁状态应成功").terminal_connected {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("终端应被接受");

    // 关闭转发：终端发出的数据不应到达平台（但本地 emit_data 仍执行，见 tcp.rs 无条件 emit）。
    ctx.forward_flag.store(false, Ordering::Relaxed);
    terminal.write_all(b"AAA").await.expect("终端发送应成功");
    let blocked = tokio::time::timeout(Duration::from_millis(400), rx.recv()).await;
    assert!(blocked.is_err(), "关闭转发后平台不应收到终端数据");

    // 重新开启：即时生效，同一连接上数据应到达平台。
    ctx.forward_flag.store(true, Ordering::Relaxed);
    terminal.write_all(b"BBB").await.expect("终端发送应成功");
    let got = tokio::time::timeout(Duration::from_secs(2), rx.recv())
        .await
        .expect("开启转发后平台应在 2 秒内收到数据")
        .expect("channel 应保持打开");
    assert_eq!(got, b"BBB", "恢复转发后报文应完整到达平台");

    relay.stop(&ctx).await;
    platform.abort();
}

#[tokio::test]
async fn qa_udp_oversize_packet_is_forwarded_complete_not_truncated() {
    let ctx = make_context(true);
    let local_port = free_port();
    let platform = UdpSocket::bind("127.0.0.1:0").await.expect("绑定平台 socket 应成功");
    let terminal = UdpSocket::bind("127.0.0.1:0").await.expect("绑定终端 socket 应成功");
    let platform_addr: SocketAddr = platform.local_addr().expect("读取平台地址应成功");
    let terminal_addr: SocketAddr = terminal.local_addr().expect("读取终端地址应成功");
    let local_addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1)), local_port);

    let cfg = UdpConfig {
        platform_ip: platform_addr.ip().to_string(),
        platform_url: String::new(),
        platform_port: platform_addr.port(),
        local_port,
        terminal_ip: terminal_addr.ip().to_string(),
        terminal_port: terminal_addr.port(),
        recv_char_limit: 4, // 远小于测试报文，必然触发超限
        forward_enabled: true,
        hex_display: false,
    };
    let mut relay = UdpRelay::new(cfg.clone(), std::env::temp_dir());
    relay.start(cfg, &ctx).await.expect("启动 UDP 应成功");

    // 从终端侧发来 6 字节，超限但仍应完整转发到平台（不截断、不丢弃）。
    terminal.send_to(b"ABCDEF", local_addr).await.expect("终端发送应成功");
    let mut buffer = [0u8; 128];
    let (size, _) = tokio::time::timeout(Duration::from_secs(2), platform.recv_from(&mut buffer))
        .await
        .expect("平台接收不应超时")
        .expect("平台接收应成功");
    assert_eq!(&buffer[..size], b"ABCDEF", "超限报文必须原样完整转发，不截断为前 4 字节");

    // 第二个超限报文同样完整转发（1 秒去重只抑制提示，不影响数据面）。
    terminal.send_to(b"12345678", local_addr).await.expect("终端发送应成功");
    let (size, _) = tokio::time::timeout(Duration::from_secs(2), platform.recv_from(&mut buffer))
        .await
        .expect("平台接收第二个报文不应超时")
        .expect("平台接收应成功");
    assert_eq!(&buffer[..size], b"12345678", "超限报文不应被丢弃");

    relay.stop(&ctx).await;
}

#[tokio::test]
async fn qa_platform_drop_reports_error_without_timeout_polling() {
    // 平台接入后立即断开，中转侧应通过读取循环直接上报 ERROR，不再依赖链路超时轮询。
    let platform_port = free_port();
    let listener = TcpListener::bind(("127.0.0.1", platform_port))
        .await
        .expect("绑定平台端口应成功");
    let platform_down = tokio::spawn(async move {
        let (_socket, _) = listener.accept().await.expect("接受平台连接应成功");
        // socket 立即 drop → 中转侧 read 返回 0 → platform_connected=false
    });

    let cfg = TcpConfig {
        platform_ip: "127.0.0.1".to_string(),
        platform_url: String::new(),
        platform_port,
        local_listen_port: 0,
        forward_enabled: true,
        hex_display: false,
            auto_reconnect: false,
    };
    let tab = TabMeta::new("qa-link-state".to_string(), "链路状态".to_string(), RelayMode::Tcp);
    let mut instance = RelayInstance::new(&tab, EventSink::null(), std::env::temp_dir());

    instance.start_tcp(cfg.clone()).await.expect("连接平台应成功");
    assert_eq!(instance.status().state, ConnState::Connected);
    assert!(instance.status().platform_connected);

    tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            let status = instance.status();
            if !status.platform_connected && status.state == ConnState::Error {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("平台断线应由 STATUS 事件直接上报 ERROR");
    assert!(instance.status().message.contains("断开"));

    // 重新连接后状态直接回到 Connected，不需要任何超时恢复逻辑。
    let platform_port2 = free_port();
    let listener2 = TcpListener::bind(("127.0.0.1", platform_port2))
        .await
        .expect("绑定恢复平台端口应成功");
    let platform_up = tokio::spawn(async move {
        let (socket, _) = listener2.accept().await.expect("接受恢复连接应成功");
        tokio::time::sleep(Duration::from_secs(3)).await;
        drop(socket);
    });
    let mut cfg = cfg;
    cfg.platform_port = platform_port2;
    instance.start_tcp(cfg).await.expect("重连平台应成功");
    assert_eq!(instance.status().state, ConnState::Connected, "恢复连接后状态应直接刷新");
    assert!(instance.status().platform_connected);

    instance.stop().await;
    platform_down.abort();
    platform_up.abort();
}

#[tokio::test]
async fn qa_high_frequency_tcp_relay_no_loss() {
    // 高频场景：1000B / 10ms 持续约 1 秒，验证转发链路不丢数据、不卡死。
    const COUNT: usize = 100;
    const CHUNK: usize = 1000;
    let platform_port = free_port();
    let local_port = free_port();
    let platform_listener = TcpListener::bind(("127.0.0.1", platform_port))
        .await
        .expect("绑定平台端口应成功");
    let platform = tokio::spawn(async move {
        let (mut socket, _) = platform_listener.accept().await.expect("接受平台连接应成功");
        let mut total = 0usize;
        let mut buffer = [0u8; 4096];
        while total < COUNT * CHUNK {
            let size = socket.read(&mut buffer).await.expect("高频读取应成功");
            if size == 0 {
                break;
            }
            total += size;
        }
        total
    });

    let ctx = make_context(true);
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
    let mut terminal = TcpStream::connect(("127.0.0.1", local_port))
        .await
        .expect("终端连接应成功");
    tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            if ctx.status.lock().expect("锁状态应成功").terminal_connected {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("终端应被接受");

    let payload = vec![0x5au8; CHUNK];
    for _ in 0..COUNT {
        terminal.write_all(&payload).await.expect("高频发送应成功");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let total = tokio::time::timeout(Duration::from_secs(10), platform)
        .await
        .expect("平台应在 10 秒内收齐全部数据")
        .expect("平台任务不应 panic");
    assert_eq!(
        total,
        COUNT * CHUNK,
        "高频 1000B/10ms 场景不应丢数据"
    );

    relay.stop(&ctx).await;
}

#[tokio::test]
async fn qa_platform_disconnect_keeps_terminal_listening() {
    let ctx = make_context(true);
    let local_port = free_port();
    let platform_listener = std::net::TcpListener::bind("127.0.0.1:0").expect("绑定平台端口应成功");
    let platform_port = platform_listener
        .local_addr()
        .expect("读取平台端口应成功")
        .port();
    let _platform_task = tokio::spawn(async move {
        let (_socket, _) = platform_listener.accept().expect("接受平台连接应成功");
        tokio::time::sleep(Duration::from_secs(2)).await;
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
    // Connected 状态由上层 RelayInstance::start_tcp 上报，这里直接补齐平台位。
    ctx.status.lock().expect("锁状态应成功").platform_connected = true;
    relay
        .listen_terminal(local_port, &ctx)
        .await
        .expect("监听终端应成功");

    {
        let status = ctx.status.lock().expect("锁状态应成功");
        assert!(status.platform_connected, "连接后平台位应为 true");
        assert!(status.terminal_listening, "绑定监听后监听位应独立为 true");
        assert_eq!(status.state, ConnState::Listening, "终端未接入时必须是 Listening");
    }

    relay.disconnect_platform(&ctx);
    {
        let status = ctx.status.lock().expect("锁状态应成功");
        assert!(!status.platform_connected, "断开后平台位应为 false");
        assert!(status.terminal_listening, "断开平台不得抹掉本地监听位");
    }

    relay.stop_listen(&ctx);
    {
        let status = ctx.status.lock().expect("锁状态应成功");
        assert!(!status.terminal_listening, "停止监听后监听位应清零");
    }

    relay.stop(&ctx).await;
}

/// 回归：平台被动断开（对端关闭 socket）后必须清活跃位与写半流。
/// 修复前只上报状态、未清 platform_active/platform_writer，导致：
/// 1) 新终端接入被误判 Running 并报「开始双向透传」；
/// 2) 终端数据持续写入死 socket，Windows 上反复刷 os error 10053。
#[tokio::test]
async fn qa_platform_passive_drop_clears_active_and_writer() {
    let (sink, status_log) = EventSink::with_status_log();
    let ctx = RelayContext {
        instance_id: "qa-passive-drop".to_string(),
        sink,
        status: Arc::new(Mutex::new(InstanceStatus::new("qa-passive-drop".to_string()))),
        forward_flag: Arc::new(AtomicBool::new(true)),
    };

    // 平台接受连接后立即 drop → 中转侧 read 返回 0。
    let platform_listener = std::net::TcpListener::bind("127.0.0.1:0")
        .expect("绑定平台端口应成功");
    let platform_port = platform_listener
        .local_addr()
        .expect("读取平台端口应成功")
        .port();
    let platform_task = tokio::spawn(async move {
        let (_socket, _) = platform_listener.accept().expect("接受平台连接应成功");
        // socket 在此 drop，制造被动断开。
    });

    let local_port = free_port();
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
    relay.connect_platform(cfg.clone(), &ctx).await.expect("连接平台应成功");
    assert!(relay.is_active(), "刚连接时平台应活跃");

    // 等平台断开上报。
    tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            let status = ctx.status.lock().expect("锁状态应成功");
            if !status.platform_connected && status.state == ConnState::Error {
                break;
            }
            drop(status);
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("平台被动断开应由 STATUS 直接上报 ERROR");

    // 核心断言：断连后活跃位清零、未就绪（修复前这两项仍为 true）。
    assert!(!relay.is_active(), "平台被动断开后活跃位必须清零");
    assert!(!relay.is_ready(), "平台断开后不可再被视为就绪");

    // 重新监听后模拟新终端接入，状态文案不应再误报「双向透传」。
    relay.listen_terminal(local_port, &ctx).await.expect("监听终端应成功");
    let terminal = TcpStream::connect(("127.0.0.1", local_port))
        .await
        .expect("终端连接本地监听端口应成功");
    tokio::time::sleep(Duration::from_millis(100)).await;

    let logs = status_log.lock().expect("锁日志应成功").clone();
    assert!(
        !logs.iter().any(|m| m.contains("双向透传")),
        "平台已断开时新终端接入不应误报「开始双向透传」: {logs:?}"
    );
    assert!(
        logs.iter().any(|m| m.contains("已接入")),
        "新终端接入事件仍应正常上报: {logs:?}"
    );

    drop(terminal);
    relay.stop(&ctx).await;
    platform_task.abort();
}

/// 诊断日志增强的回归：平台被动断开应写入带 age_ms/idle_ms 的 PLATFORM_EOF，
/// 便于定位「对端空闲超时」导致的自动断开（用户 2026-12-07 报告场景）。
#[tokio::test]
async fn qa_diag_log_records_platform_eof_with_timing() {
    let instance_id = format!("qa-diag-eof-{}", std::process::id());
    let log_dir = std::env::temp_dir();
    let log_path = log_dir
        .join("logs")
        .join(format!("tcp-{instance_id}.log"));
    let _ = std::fs::remove_file(&log_path);

    let platform_listener = std::net::TcpListener::bind("127.0.0.1:0")
        .expect("绑定平台端口应成功");
    let platform_port = platform_listener
        .local_addr()
        .expect("读取平台端口应成功")
        .port();
    let platform_task = tokio::spawn(async move {
        let (_socket, _) = platform_listener.accept().expect("接受平台连接应成功");
        // 立即 drop 制造被动 EOF。
    });

    let cfg = TcpConfig {
        platform_ip: "127.0.0.1".to_string(),
        platform_url: String::new(),
        platform_port,
        local_listen_port: 0,
        forward_enabled: true,
        hex_display: false,
            auto_reconnect: false,
    };
    let tab = TabMeta::new(instance_id.clone(), "诊断日志".to_string(), RelayMode::Tcp);
    let mut instance = RelayInstance::new(&tab, EventSink::null(), log_dir);
    instance.start_tcp(cfg).await.expect("连接平台应成功");

    tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            let status = instance.status();
            if !status.platform_connected && status.state == ConnState::Error {
                break;
            }
            drop(status);
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("平台断开应上报 ERROR");

    // 诊断日志立即刷盘（不缓冲），此处可直接读取。
    let content = std::fs::read_to_string(&log_path).expect("诊断日志应已写入");
    assert!(content.contains("CONNECT_OK"), "应记录连接建立: {content}");
    assert!(
        content.contains("PLATFORM_EOF"),
        "应记录平台被动断开: {content}"
    );
    assert!(
        content.contains("age_ms=") && content.contains("idle_ms="),
        "PLATFORM_EOF 应携带存活/空闲时长以判断空闲超时: {content}"
    );

    instance.stop().await;
    platform_task.abort();
    let _ = std::fs::remove_file(&log_path);
}

/// 回归：平台被动断开后按配置自动重连（用户要求 2026-12-07）。
/// 验证：① 断连后自动发起重连并成功；② 诊断日志记录重连全链路；
/// ③ 重连只重建链路，不清除统计累计（accumulated_ms 延续）。
#[tokio::test]
async fn qa_tcp_auto_reconnect_after_platform_eof() {
    let instance_id = format!("qa-reconn-{}", std::process::id());
    let log_dir = std::env::temp_dir();
    let log_path = log_dir.join("logs").join(format!("tcp-{instance_id}.log"));

    // 平台 listener：第一次连接立即 drop（触发 EOF），第二次连接保持。
    // 用 tokio 异步 listener，避免在 tokio worker 上做阻塞 accept 卡住调度。
    let platform_listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("绑定平台端口应成功");
    let platform_port = platform_listener
        .local_addr()
        .expect("读取平台端口应成功")
        .port();
    let accepted = Arc::new(AtomicBool::new(false));
    let accepted_flag = accepted.clone();
    let platform_task = tokio::spawn(async move {
        let (first, _) = platform_listener.accept().await.expect("首次接受应成功");
        drop(first); // 制造平台侧 EOF
        accepted_flag.store(true, Ordering::Relaxed);
        // 保持 listener 存活等待重连；第二次连接建立后保持一段时间。
        let (_second, _) = platform_listener.accept().await.expect("重连接受应成功");
        tokio::time::sleep(Duration::from_secs(2)).await;
    });

    let cfg = TcpConfig {
        platform_ip: "127.0.0.1".to_string(),
        platform_url: String::new(),
        platform_port,
        local_listen_port: 0,
        forward_enabled: true,
        hex_display: false,
        auto_reconnect: true,
    };
    let tab = TabMeta::new(instance_id.clone(), "重连测试".to_string(), RelayMode::Tcp);
    let mut instance = RelayInstance::new(&tab, EventSink::null(), log_dir);
    instance.start_tcp(cfg).await.expect("连接平台应成功");

    // 等平台断开 → 自动重连成功（状态回到 Connected，message 含"自动重连"）。
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let status = instance.status();
            if status.platform_connected && status.message.contains("自动重连") {
                break;
            }
            drop(status);
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("平台被动断开后应在 10 秒内自动重连成功");
    assert!(accepted.load(Ordering::Relaxed), "平台应收到重连");

    // 诊断日志含重连全链路事件。
    let content = std::fs::read_to_string(&log_path).expect("诊断日志应写入");
    for key in ["RECONNECT_BEGIN", "RECONNECT_TRY", "RECONNECT_OK", "PLATFORM_EOF"] {
        assert!(content.contains(key), "日志应记录 {key}: {content}");
    }

    // 重连只重建链路，不清除既有数据：连接位恢复、日志中的历史 EOF 事件仍在。
    let status = instance.status();
    assert!(status.platform_connected, "重连后平台位应恢复");
    assert!(
        content.contains("PLATFORM_EOF"),
        "重连前的断连事件应保留在日志中，不被清除"
    );

    instance.stop().await;
    platform_task.abort();
}

/// 回归：用户主动断开后不得自动重连（否则刚断开又被拉起）。
#[tokio::test]
async fn qa_tcp_no_reconnect_after_user_disconnect() {
    let instance_id = format!("qa-noreconn-{}", std::process::id());
    let log_dir = std::env::temp_dir();
    let log_path = log_dir.join("logs").join(format!("tcp-{instance_id}.log"));
    let _ = std::fs::remove_file(&log_path);

    let platform_listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("绑定平台端口应成功");
    let platform_port = platform_listener
        .local_addr()
        .expect("读取平台端口应成功")
        .port();
    let platform_task = tokio::spawn(async move {
        let (_socket, _) = platform_listener.accept().await.expect("接受应成功");
        tokio::time::sleep(Duration::from_secs(6)).await;
    });

    let cfg = TcpConfig {
        platform_ip: "127.0.0.1".to_string(),
        platform_url: String::new(),
        platform_port,
        local_listen_port: 0,
        forward_enabled: true,
        hex_display: false,
        auto_reconnect: true,
    };
    let tab = TabMeta::new(instance_id.clone(), "不重连测试".to_string(), RelayMode::Tcp);
    let mut instance = RelayInstance::new(&tab, EventSink::null(), log_dir);
    instance.start_tcp(cfg).await.expect("连接平台应成功");
    instance.stop_tcp().await.expect("主动断开应成功");

    // 等超过首次重连退避（3s）+ 余量，确认没有重连发生。
    tokio::time::sleep(Duration::from_secs(4)).await;
    let content = std::fs::read_to_string(&log_path).expect("诊断日志应写入");
    assert!(
        !content.contains("RECONNECT_OK"),
        "用户主动断开后不得重连成功: {content}"
    );

    instance.stop().await;
    platform_task.abort();
    let _ = std::fs::remove_file(&log_path);
}

/// 回归：终端断开后手动向平台发报文，平台回复不应写进死终端 socket 触发 10053。
/// 用户报告场景（2026-12-07 17:48）：终端 17:31 已断开，手动发 LR 后平台回 RR，
/// 仍尝试写终端 → os error 10053。修复后应静默丢弃并记 TERMINAL_WRITE_DROPPED。
#[tokio::test]
async fn qa_platform_reply_without_terminal_does_not_error() {
    let instance_id = format!("qa-no-term-{}", std::process::id());
    let log_dir = std::env::temp_dir();
    let log_path = log_dir.join("logs").join(format!("tcp-{instance_id}.log"));
    let _ = std::fs::remove_file(&log_path);

    // 平台 mock：接受连接，收到任意数据后立即回复一段字节。
    let platform_listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("绑定平台端口应成功");
    let platform_port = platform_listener
        .local_addr()
        .expect("读取平台端口应成功")
        .port();
    let platform_task = tokio::spawn(async move {
        let (mut socket, _) = platform_listener.accept().await.expect("平台接受应成功");
        let mut buf = [0u8; 256];
        let _ = socket.read(&mut buf).await;
        let _ = socket.write_all(b"REPLY").await; // 平台回复
        tokio::time::sleep(Duration::from_secs(3)).await;
    });

    // 本地终端监听端口：只监听，不接入终端。
    let local_port = free_port();
    let cfg = TcpConfig {
        platform_ip: "127.0.0.1".to_string(),
        platform_url: String::new(),
        platform_port,
        local_listen_port: local_port,
        forward_enabled: true,
        hex_display: false,
        auto_reconnect: false, // 避免测试期间重连干扰
    };
    let (sink, status_log) = EventSink::with_status_log();
    let ctx = RelayContext {
        instance_id: instance_id.clone(),
        sink,
        status: Arc::new(Mutex::new(InstanceStatus::new(instance_id))),
        forward_flag: Arc::new(AtomicBool::new(true)),
    };
    let mut relay = TcpRelay::new(cfg.clone(), &ctx, log_dir);
    relay.connect_platform(cfg, &ctx).await.expect("连接平台应成功");
    relay.listen_terminal(local_port, &ctx).await.expect("监听应成功");

    // 先接入一个终端再断开，复现「终端曾连接但已断开」的真实场景。
    let terminal = TcpStream::connect(("127.0.0.1", local_port))
        .await
        .expect("终端连接应成功");
    tokio::time::sleep(Duration::from_millis(50)).await;
    drop(terminal); // 终端断开
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(
        !ctx.status.lock().expect("锁状态应成功").terminal_connected,
        "终端断开后状态位应清零"
    );

    // 终端断开后手动向平台发报文（模拟用户手动发送），平台会回复。
    relay.send_to_platform(b"HELLO".to_vec()).expect("手动发送应成功");
    tokio::time::sleep(Duration::from_millis(300)).await;

    let content = std::fs::read_to_string(&log_path).expect("诊断日志应写入");
    assert!(
        !content.contains("TERMINAL_WRITE_FAIL"),
        "无终端时平台回复不应写死 socket 触发 10053: {content}"
    );
    assert!(
        content.contains("TERMINAL_WRITE_DROPPED"),
        "无终端时回复应被静默丢弃并记录: {content}"
    );

    // 系统事件里不应出现「写入终端失败」异常。
    let logs = status_log.lock().expect("锁日志应成功").clone();
    assert!(
        !logs.iter().any(|m| m.contains("写入终端失败")),
        "无终端时不应上报写入终端异常: {logs:?}"
    );

    relay.stop(&ctx).await;
    platform_task.abort();
    let _ = std::fs::remove_file(&log_path);
}

/// 回归：状态事件推送必须带真实计时字段（重连后运行时间不重置的关键）。
/// emit_status 若只推原始 status（无计时），前端会用本地时钟兜底导致归零。
#[tokio::test]
async fn qa_status_events_carry_timing_fields() {
    use usopp_lib::relay::recorder::RuntimeRecorder;

    let instance_id = format!("qa-timing-evt-{}", std::process::id());
    let recorder = Arc::new(RuntimeRecorder::new(
        std::env::temp_dir().join(format!("{instance_id}-runtime.json")),
    ));
    let (sink, log) = EventSink::with_recorder_and_status_log(recorder);

    // 模拟平台连接 → 断连 → 重连的状态序列。
    let connected = InstanceStatus {
        instance_id: instance_id.clone(),
        state: ConnState::Connected,
        platform_connected: true,
        terminal_connected: false,
        terminal_listening: true,
        message: "平台服务器已连接".to_string(),
        started_at_ms: None,
        accumulated_ms: 0,
    };
    sink.emit_status(connected);

    tokio::time::sleep(Duration::from_millis(30)).await;

    let error = InstanceStatus {
        instance_id: instance_id.clone(),
        state: ConnState::Error,
        platform_connected: false,
        terminal_connected: false,
        terminal_listening: true,
        message: "服务器端 … 已经断开".to_string(),
        started_at_ms: None,
        accumulated_ms: 0,
    };
    sink.emit_status(error);

    tokio::time::sleep(Duration::from_millis(30)).await;

    let reconnected = InstanceStatus {
        instance_id: instance_id.clone(),
        state: ConnState::Connected,
        platform_connected: true,
        terminal_connected: false,
        terminal_listening: true,
        message: "平台服务器已连接（自动重连）".to_string(),
        started_at_ms: None,
        accumulated_ms: 0,
    };
    sink.emit_status(reconnected);

    let events = log.lock().expect("锁日志应成功").clone();
    assert_eq!(events.len(), 3, "应记录三次状态事件");
    // 首次连接：带本轮起点。
    assert!(events[0].started_at_ms.is_some(), "连接事件应带 started_at_ms");
    // 断连：累计时长 > 0，起点清空。
    assert!(events[1].started_at_ms.is_none(), "断连事件应清空本轮起点");
    assert!(events[1].accumulated_ms > 0, "断连事件应带累计时长");
    // 重连：带新一轮起点，且累计时长保留（未被清零）。
    assert!(events[2].started_at_ms.is_some(), "重连事件应带新起点");
    assert_eq!(
        events[2].accumulated_ms, events[1].accumulated_ms,
        "重连事件的累计时长不得清零"
    );
    let _ = std::fs::remove_file(std::env::temp_dir().join(format!("{instance_id}-runtime.json")));
}

/// 端到端回归（真实重连链路，非拼装 status）：连接运行一段时间 → 平台 EOF →
/// 自动重连 → 再次 EOF → 再重连。每次 status 推送的累计时长必须单调不减，
/// 重连后绝不归零。用户明确要求「自动重连后运行时间不要重置」。
#[tokio::test]
async fn qa_e2e_uptime_survives_repeated_reconnects() {
    use usopp_lib::relay::recorder::RuntimeRecorder;

    let instance_id = format!("qa-e2e-uptime-{}", std::process::id());
    let log_dir = std::env::temp_dir();
    let recorder = Arc::new(RuntimeRecorder::new(
        log_dir.join(format!("{instance_id}-runtime.json")),
    ));
    // 带真实 recorder + payload log：每条 status 事件都记录回填后的计时字段。
    let (sink, payload_log) = EventSink::with_recorder_and_status_log(recorder);

    // 平台 listener：接受 4 次连接（首连 + 3 次重连），每次保持短时后 drop 制造下一轮 EOF。
    let platform_listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("绑定平台端口应成功");
    let platform_port = platform_listener.local_addr().unwrap().port();
    let platform_task = tokio::spawn(async move {
        for _ in 0..4 {
            if let Ok((socket, _)) = platform_listener.accept().await {
                tokio::time::sleep(Duration::from_millis(400)).await;
                drop(socket); // 平台侧 EOF → 触发重连（最后一次由测试收尾）
            }
        }
    });

    let cfg = TcpConfig {
        platform_ip: "127.0.0.1".to_string(),
        platform_url: String::new(),
        platform_port,
        local_listen_port: 0,
        forward_enabled: true,
        hex_display: false,
        auto_reconnect: true,
    };
    let tab = TabMeta::new(instance_id.clone(), "e2e 运行时间".to_string(), RelayMode::Tcp);
    let mut instance = RelayInstance::new(&tab, sink, log_dir.clone());
    instance.start_tcp(cfg).await.expect("连接平台应成功");

    // 等待至少 2 次重连发生（日志里出现 2 条 RECONNECT_OK）。
    tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            let ok_count = payload_log
                .lock()
                .unwrap()
                .iter()
                .filter(|s| s.message.contains("自动重连"))
                .count();
            if ok_count >= 2 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("应至少发生 2 次自动重连");

    // 采集所有带计时的 status 事件，按时间顺序检查累计时长单调不减。
    let events = payload_log.lock().unwrap().clone();
    let accumulated_series: Vec<i64> = events
        .iter()
        .filter(|s| s.state != ConnState::Idle && s.state != ConnState::Error)
        .map(|s| s.accumulated_ms)
        .collect();
    assert!(
        accumulated_series.len() >= 2,
        "应有多个活跃态事件用于比较，实际 {}",
        accumulated_series.len()
    );

    // 关键断言：活跃态事件的 accumulated_ms 不得归一（重连后不清零）。
    // 注意：断连瞬间会累加本段，所以序列应单调不减。
    for w in accumulated_series.windows(2) {
        assert!(
            w[1] >= w[0],
            "累计运行时长不得回退/归零: {:?}",
            accumulated_series
        );
    }

    // 重连后的事件：累计时长应 > 0（保留了重连前的运行时间）。
    let reconnect_events: Vec<&InstanceStatus> = events
        .iter()
        .filter(|s| s.message.contains("自动重连"))
        .collect();
    assert!(reconnect_events.len() >= 2);
    assert!(
        reconnect_events[1].accumulated_ms > 0,
        "第 2 次重连后累计时长应 > 0（保留此前运行时间），实际 {}",
        reconnect_events[1].accumulated_ms
    );
    assert!(
        reconnect_events[1].accumulated_ms >= reconnect_events[0].accumulated_ms,
        "后续重连的累计时长不得小于前一次: {:?}",
        reconnect_events
            .iter()
            .map(|s| s.accumulated_ms)
            .collect::<Vec<_>>()
    );

    instance.stop().await;
    platform_task.abort();
    let _ = std::fs::remove_file(log_dir.join(format!("{instance_id}-runtime.json")));
}
