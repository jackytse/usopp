//! 窗口状态跨模块集成测试：校验矩阵、原子写、compare-and-skip、单实例护栏。
use std::fs;

use usopp_lib::window_state::{
    is_second_instance, mark_second_instance, WindowState, WindowStateStore, WINDOW_STATE_FILE,
};

fn temp_dir() -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "usopp-window-integration-{}",
        uuid::Uuid::new_v4()
    ));
    let _ = fs::create_dir_all(&dir);
    dir
}

#[test]
fn validation_matrix_from_disk() {
    let expected = WindowState::default();
    let cases = [
        ("missing", None),
        ("broken", Some("{broken json".to_string())),
        ("missing-field", Some(r#"{"width":1024}"#.to_string())),
        ("nan", Some(r#"{"width":NaN,"height":700}"#.to_string())),
        ("string", Some(r#"{"width":"1024","height":700}"#.to_string())),
        ("decimal", Some(r#"{"width":1024.5,"height":700}"#.to_string())),
        ("negative", Some(r#"{"width":-1,"height":700}"#.to_string())),
        ("zero", Some(r#"{"width":0,"height":700}"#.to_string())),
        ("oversize", Some(r#"{"width":9000,"height":700}"#.to_string())),
        ("below-min", Some(r#"{"width":600,"height":500}"#.to_string())),
    ];
    for (name, content) in cases {
        let dir = temp_dir();
        let path = dir.join(WINDOW_STATE_FILE);
        if let Some(content) = content {
            fs::write(&path, content).expect("写入测试夹具应成功");
        }
        let store = WindowStateStore::with_path(path);
        assert_eq!(store.load(), expected, "用例 {name} 应回退默认尺寸");
        let _ = fs::remove_dir_all(dir);
    }
}

#[test]
fn valid_state_survives_roundtrip() {
    let dir = temp_dir();
    let store = WindowStateStore::new(dir.clone());
    let state = WindowState {
        width: 1024,
        height: 700,
    };
    assert!(store.save_if_changed(state));
    assert_eq!(store.load(), state);
    assert_eq!(
        fs::read_to_string(dir.join(WINDOW_STATE_FILE)).expect("读取应成功"),
        r#"{"width":1024,"height":700}"#
    );
    assert!(!dir.join(format!("{WINDOW_STATE_FILE}.tmp")).exists());
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn corrupt_file_is_healed_by_next_save() {
    let dir = temp_dir();
    let store = WindowStateStore::new(dir.clone());
    fs::write(dir.join(WINDOW_STATE_FILE), "not-json").expect("写入坏文件应成功");
    assert_eq!(store.load(), WindowState::default());
    let state = WindowState {
        width: 1280,
        height: 820,
    };
    store.save(state).expect("保存应成功");
    assert_eq!(store.load(), state);
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn equal_state_does_not_touch_disk() {
    let dir = temp_dir();
    let store = WindowStateStore::new(dir.clone());
    let state = WindowState {
        width: 1024,
        height: 700,
    };
    assert!(store.save_if_changed(state));
    let before = fs::read(dir.join(WINDOW_STATE_FILE)).expect("读取应成功");
    let before_mtime = fs::metadata(dir.join(WINDOW_STATE_FILE))
        .and_then(|m| m.modified())
        .expect("读取 mtime 应成功");
    std::thread::sleep(std::time::Duration::from_millis(20));

    assert!(!store.save_if_changed(state), "相同值应被 compare-and-skip 跳过");
    assert_eq!(before, fs::read(dir.join(WINDOW_STATE_FILE)).expect("读取应成功"));
    assert_eq!(
        before_mtime,
        fs::metadata(dir.join(WINDOW_STATE_FILE))
            .and_then(|m| m.modified())
            .expect("读取 mtime 应成功")
    );
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn second_instance_marker_is_process_wide() {
    assert!(!is_second_instance(), "默认应为主实例");
    mark_second_instance();
    assert!(is_second_instance(), "第二实例标记应在进程内可见");
}

#[test]
fn max_dimension_boundary_is_enforced() {
    // 8192 恰好等于上限，应原样保留而非回退。
    let at_max = WindowState::from_json(r#"{"width":8192,"height":8192}"#);
    assert_eq!(at_max, WindowState { width: 8192, height: 8192 });
    // 8193 超出上限，整体回退默认（不是单轴回退）。
    let over_max = WindowState::from_json(r#"{"width":8193,"height":700}"#);
    assert_eq!(over_max, WindowState::default());
}

#[test]
fn partial_below_minimum_clamps_only_invalid_axis() {
    let state = WindowState::from_json(r#"{"width":700,"height":800}"#);
    assert_eq!(state, WindowState { width: 900, height: 800 }, "只钳制低于下限的轴");
}

#[test]
fn save_if_changed_normalizes_before_compare() {
    let dir = temp_dir();
    let store = WindowStateStore::new(dir.clone());
    let base = WindowState { width: 1024, height: 700 };
    assert!(store.save_if_changed(base), "首次非默认值应写入");

    // 传入 600×500：归一化后 900×600 ≠ 磁盘 1024×700，应写入并落盘归一化值。
    assert!(store.save_if_changed(WindowState { width: 600, height: 500 }));
    assert_eq!(store.load(), WindowState::default());

    // 再传相同非法值：归一化后与磁盘相同，应跳过写盘（mtime 不变）。
    let path = dir.join(WINDOW_STATE_FILE);
    let before = fs::metadata(&path).and_then(|m| m.modified()).expect("mtime 应可读");
    std::thread::sleep(std::time::Duration::from_millis(20));
    assert!(!store.save_if_changed(WindowState { width: 600, height: 500 }));
    let after = fs::metadata(&path).and_then(|m| m.modified()).expect("mtime 应可读");
    assert_eq!(before, after, "归一化后相等应跳过写盘");
    let _ = fs::remove_dir_all(dir);
}
