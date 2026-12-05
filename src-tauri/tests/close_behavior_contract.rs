//! QA 独立验证：关闭行为偏好与三命令契约。
//!
//! 本文件不复用 `close_behavior.rs` 内的 `#[cfg(test)]` 钩子，只通过公开 API
//! 复核命令层的入参决策、响应结构与磁盘读写，作为工程师自测之外的独立证据。

use std::fs;
use std::path::PathBuf;

use serde_json::json;
use usopp_lib::close_behavior::{
    CloseBehavior, CloseBehaviorStore, CloseMode, CLOSE_BEHAVIOR_FILE,
    CLOSE_BEHAVIOR_REQUEST_EVENT,
};
use usopp_lib::error::{ApiResponse, RelayError};

fn temp_store(tag: &str) -> (CloseBehaviorStore, PathBuf, PathBuf) {
    let dir = std::env::temp_dir().join(format!(
        "usopp-qa-close-contract-{}-{}",
        tag,
        uuid::Uuid::new_v4()
    ));
    let path = dir.join(CLOSE_BEHAVIOR_FILE);
    (
        CloseBehaviorStore::with_path(path.clone()),
        path,
        dir,
    )
}

#[test]
fn qa_event_name_matches_frontend_contract() {
    // 前端 events.ts 与 prototypeBridge.ts 必须监听同名事件。
    assert_eq!(
        CLOSE_BEHAVIOR_REQUEST_EVENT,
        "app://close-behavior-request"
    );
}

#[test]
fn qa_set_command_accepts_all_three_modes_including_ask() {
    // set_close_behavior 用 parse()（非宽容 from_str）：ask 合法，用于「恢复每次询问」。
    for raw in ["ask", "tray", "exit"] {
        assert!(
            CloseMode::parse(raw).is_some(),
            "set_close_behavior 应接受 {raw}"
        );
    }
}

#[test]
fn qa_respond_command_rejects_ask_and_invalid_values() {
    // respond_close_choice 的核心是 parse(...).filter(is_final)：ask / 非法值一律 4005。
    for raw in ["ask", "", "Ask", "tray ", "minimize", "null"] {
        assert!(
            CloseMode::parse(raw).filter(|mode| mode.is_final()).is_none(),
            "{raw} 不应成为 respond_close_choice 的最终选择"
        );
    }
    assert_eq!(
        CloseMode::parse("tray").filter(|mode| mode.is_final()),
        Some(CloseMode::Tray)
    );
    assert_eq!(
        CloseMode::parse("exit").filter(|mode| mode.is_final()),
        Some(CloseMode::Exit)
    );
}

#[test]
fn qa_invalid_param_uses_4005_with_unified_response_shape() {
    let resp: ApiResponse<()> = ApiResponse::from_error(RelayError::invalid_param(
        "close behavior",
        "bogus",
    ));
    let value = serde_json::to_value(&resp).expect("响应应可序列化");
    assert_eq!(value["code"], json!(4005));
    assert!(value["data"].is_null());
    assert!(value["message"].as_str().unwrap().contains("bogus"));
}

#[test]
fn qa_get_command_response_shape_carries_mode() {
    let resp = ApiResponse::success(CloseBehavior {
        mode: CloseMode::Tray,
    });
    let value = serde_json::to_value(&resp).expect("响应应可序列化");
    assert_eq!(value["code"], json!(0));
    assert_eq!(value["data"]["mode"], json!("tray"));
    assert_eq!(value["message"], json!(""));
}

#[test]
fn qa_missing_file_defaults_to_ask() {
    let (store, _path, dir) = temp_store("missing");
    assert_eq!(store.load().mode, CloseMode::Ask);
    // 缺失文件场景目录从未创建，清理需幂等。
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn qa_store_roundtrip_is_atomic_without_tmp_residue() {
    let (store, path, dir) = temp_store("roundtrip");
    store
        .save(CloseBehavior {
            mode: CloseMode::Exit,
        })
        .expect("原子写入应成功");
    assert_eq!(fs::read_to_string(&path).expect("读取应成功"), r#"{"mode":"exit"}"#);
    assert_eq!(store.load().mode, CloseMode::Exit);
    let tmp = PathBuf::from(format!("{}.tmp", path.to_string_lossy()));
    assert!(!tmp.exists(), "原子写后不得残留 .tmp");
    fs::remove_dir_all(dir).expect("清理临时目录");
}

#[test]
fn qa_corrupt_file_and_unknown_mode_fall_back_to_ask() {
    let (store, path, dir) = temp_store("corrupt");
    fs::create_dir_all(&dir).expect("创建临时目录");
    for content in ["{broken", r#"{"mode":"weird"}"#, r#"{"mode":"Ask"}"#, ""] {
        fs::write(&path, content).expect("写入测试内容");
        assert_eq!(store.load().mode, CloseMode::Ask, "内容: {content}");
    }
    fs::remove_dir_all(dir).expect("清理临时目录");
}

#[test]
fn qa_set_ask_restores_default_for_next_close() {
    let (store, _path, dir) = temp_store("reset");
    store
        .save(CloseBehavior {
            mode: CloseMode::Tray,
        })
        .expect("写入 tray 应成功");
    store
        .save(CloseBehavior {
            mode: CloseMode::Ask,
        })
        .expect("写回 ask 应成功");
    assert_eq!(store.load().mode, CloseMode::Ask);
    fs::remove_dir_all(dir).expect("清理临时目录");
}
