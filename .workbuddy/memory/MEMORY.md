# Usopp 项目长期笔记

## 项目定位
TCP/UDP 数据中转工具，Tauri v2 + Vue/TS 前端，版本 v0.1.9（2026-12-06 发布；v0.1.8 同日早些时候发布）。原型 `index.html` 是当前 UI 的唯一设计基准；曾尝试迁移到 Vue UI 层后**回退**，现以原型为准同步。CNB 仓库 jackytse/usopp（origin），GitHub 仓库 jackytse/usopp（remote `github`，凭据走 Windows credential manager）；updater 清单由 CNB 生成，GitHub Actions 三端发普通安装包。

## 架构与关键约定
- 前端 UI 主体在 `index.html`（含 WIRED 锚点，测试按锚点序列守卫）；状态同步/桥接在 `src/prototypeBridge.ts`，全局状态 `src/stores/appState.ts`，设置 `src/types/relay.ts` 的 `createDefaultSettings()`。
- 后端 Rust 在 `src-tauri/src/relay/`（tcp.rs / udp.rs）；UDP 无连接，靠 LR 报文动态学习终端地址 + 60s 超时清除。
- 数据快照/持久化有测试守卫（qa_exit_persistence 等）：**改显示名不要改内部 key**（如协议 key `ta200`），改数据模型字段要保留兼容。
- 静态区（`<body>` 到首个 `<script>`）文本有 sha256 指纹守卫（i18n-coverage.spec.ts）：改静态文案须同步更新 `BASELINE_STATIC_TEXT_SHA256`；脚本区文案改动不影响指纹。
- 多语言字典在 `public/i18n.js`（zh-CN / zh-TW / en-US），新增/改文案要同步三语 + i18n-dictionary 测试。

## 用户偏好（明确表达过）
- UDP 一律用「配置/上报」语义，**不用连接语义**（无连接）：已配置/已上报、监听中，不用"已连接/待接入"。
- 文案要**简洁且人能看懂**：拒绝符号替代（平台✓·终端○ 被否），用短文字（平台已配·终端已报）。
- 协议厂商名用 EWin（非"移文"）；英文译名 EWin、繁体亦 EWin。
- 冗余控件/提示一律移除（发送区勾选框、交互原型免责声明）。
- Windows 拉镜像优先 `docker.1ms.run/<原镜像>`；排查 kubectl 显式指定 `--context`。
- 发版默认只升小版本（0.1.x → 0.1.x+1），不需每次询问次版本号。
- **提交代码与发 release 必须双平台同步**：同时推 CNB（origin）与 GitHub（remote `github`），两边 release 一起发，不要单边。
- v0.1.8 起 Windows TCP 异常终端有结构化日志：`{app_config_dir}/usopp-anomaly.log`（JSONL，含 reason_code / os_error / 前后状态），清历史不抹除；排查"任务自己停了"先看它。

## 易踩坑（已修，勿回退）
- 新建任务时原型模板的 `hex=false` 会经 `copyConfigToStore` 反向覆盖 store 默认值——`createTask` 已改为以 store 默认值为准。
- UDP 终端状态由 `terminalIp` 驱动而非 `terminalUp`；后端上报 `terminalConnected=false` 时必须同时清空地址，否则概览卡在"已上报"。
- STATUS 与 DATA 事件顺序不定：终端地址由后端在状态消息里内嵌 `IP:Port` 带出，前端正则提取，避免依赖回填时机。
- `titleBarStyle: Overlay` 是 macOS 特性，Windows 用它会导致 WebView2 延伸进 DWM 非客户区出现黑边；已加 `backgroundColor: #e9edf3`。
- "重新开启转发"要清干净本轮 store/后端历史/旧系统事件，否则统计与运行时间错乱。
- 自动滚动关闭要用内容锚定，不能冻结视图；1s 时钟统一驱动图表刷新，避免多处重绘。

## 验证套路
`pnpm check --fix && pnpm check && pnpm test && pnpm build`，Rust 侧 `cd src-tauri && cargo check/test`。浏览器验证用本地 `python3 -m http.server` + headless Chrome CDP（mock `window.__TAURI_INTERNALS__`），验完停掉后台进程。测试数会随其他会话增加，以全绿为准。
