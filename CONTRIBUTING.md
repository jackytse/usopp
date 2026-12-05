# 贡献指南

感谢您参与 Usopp 的开发。Usopp 是基于 Tauri v2 的 TCP/UDP 数据中转工具，前端入口为根目录下的经典 IIFE 原型 `index.html`，后端为 `src-tauri/src/relay/` 下的 tokio TCP/UDP 转发实现。提交前请通读本文的约定与门禁。

## 1. 环境要求

- **Node.js ≥ 22.12.0**（`package.json` 的 `engines.node`）。
- **pnpm**：仓库为 pnpm workspace（`pnpm-workspace.yaml`），请使用 pnpm 安装依赖，不要混用 npm/yarn 生成 lockfile。
- **Rust ≥ 1.77.2**（`src-tauri/Cargo.toml` 的 `rust-version`），包含 `cargo` 与 `rustup`。
- **Tauri v2 系统依赖**：macOS 安装 Xcode Command Line Tools；Windows 安装 WebView2 与 MSVC Build Tools；Linux 安装 webkit2gtk 等，详见 [Tauri v2 前置要求](https://v2.tauri.app/start/prerequisites/)。

## 2. 开发命令

```bash
pnpm install              # 安装前端依赖（首次或依赖变更后）
pnpm tauri dev            # 启动桌面应用开发模式（vp dev + Tauri 窗口）
pnpm dev                  # 仅浏览器预览，不依赖 Tauri 窗口
pnpm build                # 生产构建前端产物到 dist/
pnpm check                # 类型 / 静态检查（vp check）
pnpm test                 # 前端单元测试（vitest run）
cargo test --locked --manifest-path src-tauri/Cargo.toml   # Rust 单元测试
```

注意：`pnpm tauri ...` 经 `scripts/tauri.js` 调用 Tauri CLI；修改前端静态区文案会触发指纹守卫（见第 4 节），请在提交前同步处理。

## 3. 测试门禁

`ci/test.sh` 定义了四步门禁，顺序不可颠倒：`tauri::generate_context!` 在编译期读取 `frontendDist`（`../dist`），`vp check` 依赖 build 生成的 `auto-imports.d.ts` / `components.d.ts`。

```bash
pnpm build
pnpm check
pnpm test
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

- `pnpm test` 当前覆盖约 36 个 spec 文件 / 264 个用例（含 i18n 覆盖、持久化兼容、托盘行为、协议解析等），测试数会随改动增长，以**全绿**为准。
- `--locked` 保证 `Cargo.lock` 与 `Cargo.toml` 一致；依赖或版本变动必须显式提交 lockfile，否则 CI 必失败。
- 原型双轨检查已在 Vue 上线时退役，不要把它接回门禁。

## 4. 代码约定

### 4.1 `index.html` 冻结原型与 WIRED 锚点

- `index.html` 是经典的 `<script>` IIFE 原型，**不要重构成模块或组件树**。测试通过 WIRED 锚点抽取受保护代码片段执行断言，锚点形如 `<!-- __USOPP_WIRED_BEGIN__ <name> -->` / `<!-- __USOPP_WIRED_END__ <name> -->`（例如 `helpMultiTaskText`）。**不要删除、移动、改名或改变锚点区间结构**。
- `<body>` 到首个 `<script>` 之间的静态文本受 SHA-256 指纹守卫：`src/__tests__/i18n-coverage.spec.ts` 中的 `BASELINE_STATIC_TEXT_SHA256`。修改该区内的任何静态文案，都必须在同一 PR 中重算并更新该常量，并在测试注释中说明变更原因；脚本区文案不受此指纹影响。
- 新增功能尽量沿用现有模式（render 函数 + store + i18n 标记），避免大范围结构改写。

### 4.2 i18n 三语同步

- 词表位于 `public/i18n.js`，包含 `zh-CN` / `zh-TW` / `en-US` 三张表，`key` 就是简体中文原文。新增或修改界面文案时，必须**三语同步**，并更新 `src/__tests__/i18n-dictionary.spec.ts` 的相关断言/词条，保证运行 `pnpm test` 全绿。
- 术语按 `docs/i18n-glossary.md` 执行（术语白名单禁改、占位符原样保留、拿不准 fallback 中文）；动态文案的翻译路径见 `docs/i18n-dynamic-map.md`。
- 持久化状态中的语言值不能被快照覆盖（`savePrototypeSnapshot` 整包 `setItem` 会抹掉 `language`）；改动快照逻辑时要保留语言读改写。

### 4.3 持久化红线

- **改显示名不改内部 key**：例如 TA200 厂商显示名从「移文」改为 EWin 时，协议内部 key 仍是 `ta200`。`usopp-config.txt` / `usopp-runtime.txt` 的内部 key、事件名、命令名、payload 字段一律视为契约。
- **字段保留兼容**：调整数据模型字段只能新增并保持旧字段可读，确保旧快照/旧配置仍可恢复；`qa_exit_persistence` 等测试会守卫这一点。
- UDP 一律使用「配置 / 上报」语义（无连接），不要写「已连接 / 待接入」；文案要短而易懂，避免符号替代。

## 5. 升版约定（四处同步）

发布新版本时，以下四处必须同步为同一版本号（当前为 `0.1.7`）：

1. `package.json` → `version`
2. `src-tauri/tauri.conf.json` → `version`
3. `src-tauri/Cargo.toml` → `[package].version`
4. `src-tauri/Cargo.lock` → `[[package]] name = "usopp"` 的 `version`（`cargo test --locked` 会校验）

升版后更新 `CHANGELOG.md`，提交版本变更 commit，再按第 6 节打 tag 并发版。

## 6. PR 流程与双平台发版

1. 从 `main` 切分支开发；保持改动聚焦，文档与代码分开提交更易于回溯。
2. 提交前跑完第 3 节四条门禁，并在 PR 描述中说明改动范围、验证命令与结果；涉及文案/i18n/持久化时，注明是否触碰 WIRED 锚点、指纹、词表或内部 key。
3. 用户已明确：**后续所有发版必须 CNB + GitHub 双平台同时发 Release**，不能只发一侧。本地同时配置 `origin`（`https://cnb.cool/jackytse/usopp.git`）与 `github`（`https://github.com/jackytse/usopp.git`）。
4. 同一版本 tag（如 `v0.1.7`）同时推送到两侧：`git push origin main --tags` 与 `git push github main --tags`，分别触发 CNB `tag_push` 与 GitHub `release.yml` 流水线。
5. 两侧 Release 都要跟进到终态：CNB 产物含签名与 `latest.json` 更新清单；GitHub 为免签名安装包 + sha256（更新走 CNB，无需签名密钥）。任一流水线失败需修复后重跑，不能只留一侧成功。
6. 禁止 force push、禁止删除已发布 tag；历史版本（如 v0.1.6 仅 CNB 发布成功）不补跑，修脚本后发布新版本。

文档改动同样提交到双平台 `main`，不需要打 tag 或触发发版流水线。
