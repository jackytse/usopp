#!/usr/bin/env bash
# usopp 质量门禁：前端生产构建 + 类型/静态检查 + 前端单测 + Rust 单元测试。
#
# 参考 zoro 的 ci/test.sh，差异点（务必按 usopp 的实际 scripts 调用）：
#   - usopp package.json 的脚本是 vp build / vp check / vp test --run，
#     且没有 npm-run-all2、没有 zoro 那种 build-only + type-check 拆分，
#     所以这里分别调用 pnpm build、pnpm check、pnpm test 三条命令；
#   - 缓存目录改为 /root/usopp-target（zoro 为 /root/zoro-target）。
#   - 原型双轨检查（prototype-sync-check.mjs / check:prototype*）已于 Vue 上线时退役：
#     CI 从未调用它，四步门禁保持不变；不要再把原型一致性检查接回此脚本。
#
# 顺序不能反：`tauri::generate_context!` 在编译期就会读 frontendDist（../dist），
# 所以必须先生成前端产物，cargo 才能编译 lib/main；vp check 也依赖 build
# 阶段生成的 auto-imports.d.ts / components.d.ts。
set -euo pipefail

export PATH="$HOME/.cargo/bin:$PATH"

# 编译产物目录指向数据卷（.cnb.yml 已挂 /root/usopp-target:copy-on-write）：
# 单测是 debug profile，产物跨流水线复用后，二次运行只剩增量编译
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-/root/usopp-target}"

# ---------- 1. 前端生产构建（vp build） ----------
echo "== 前端生产构建 =="
pnpm build

# ---------- 2. 类型 / 静态检查（vp check） ----------
echo "== 前端类型检查 =="
pnpm check

# ---------- 3. 前端单元测试（vp test --run，vitest run 模式） ----------
echo "== 前端单元测试 =="
pnpm test

# ---------- 4. Rust 单元测试 ----------
# --locked 保证 Cargo.lock 与 Cargo.toml 一致（依赖变动必须显式提交 lockfile）
echo "== Rust 单元测试 =="
cargo test --locked --manifest-path src-tauri/Cargo.toml

echo "✓ 质量门禁通过"
