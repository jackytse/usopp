// 程序入口：所有逻辑位于库 crate 中，便于纯逻辑单元测试。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    usopp_lib::run()
}
