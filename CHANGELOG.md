# Changelog

本项目所有重要变更均记录于此文件。格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [Semantic Versioning](https://semver.org/spec/v2.0.0.html)。

## [Unreleased]

暂无未发布变更。

## [0.1.9] - 2026-12-06

### Added

- 多语言补齐：新增约 74 个词表 key（EN/TW 各 601→675），覆盖后端 relay status/error 消息、RelayError toast、结果列 `#语境` key、控制台 title / 空态 / 单位与桥接层通知；带 `{size}` / `{limit}` / `{detail}` 等占位符的整句 key 保留占位符原样。

### Changed

- Windows 托盘图标沿用应用主图标（32x32.png）；托盘菜单「显示窗口」改为幂等显示（show + unminimize + focus），不再误隐藏。

### Fixed

- Windows `Ctrl+W` 按「关闭当前窗口」处理：有弹窗（含使用说明 `helpModal`）时按 DOM 顺序关闭最上一层，无弹窗时走 `getCurrentWindow().close()` 触发 Rust `CloseRequested` 的询问 / 托盘 / 退出分流；macOS 与非 Tauri 行为不变。

## [0.1.8] - 2026-12-06

### Added

- Windows TCP 异常终端结构化日志：记录原因码、Windows WSA/OS 原始错误码与变更前后连接状态，异常事件经 `relay://error`（code=5002 AnomalyStop）进入既有数据区；日志以 JSONL 追加到 `app_config_dir/usopp-anomaly.log`，与快照同目录，4MiB 超限自动轮转 `.old`，同实例 1 秒内同类事件限流并补记摘要。

### Changed

- 合并 main 的 CI / 发布改造：新增 GitHub Actions CI 与 Release 工作流，GitHub Actions 升级至 Node 24，发布脚本与更新清单生成逻辑同步。

### Fixed

- 合并后 10 个互斥用例全部通过，消除并行合并引入的测试冲突。
- 修复 channel 镜像键为 `undefined` 的缺陷，确保前后端通道映射稳定。
- 补齐用户停止路径（TCP_STOP_USER）的 `next_state` 证据链，停止后状态正确落为 IDLE。

## [0.1.7] - 2026-12-05

### Added

- GitHub Actions 发布产物补齐：构建脚本无条件收集 `release-assets/`，GitHub Release 提供 7 个安装包与 sha256 校验文件。

### Changed

- GitHub 发布对齐 zoro 模式：不要求签名私钥与 `.sig` 清单，应用内更新统一走 CNB 的更新清单。
- 双平台同步发 Release：同一 tag 同时推送 CNB 与 GitHub，两侧流水线与 Release 均跟进到终态（CNB 12 产物含签名 + 清单）。

### Fixed

- 修复 GitHub Actions 构建脚本：`REF` 兼容 `GITHUB_REF_NAME`（原仅读 `CNB_BRANCH`，导致 `REF=unknown` 不产出产物）。
- 修复 macOS bash 3.2 下全角括号并入变量名导致的 `set -u` 崩溃；`workflow_dispatch` 时 checkout `main` 以使用修复后的脚本。
- 图表与帮助文案的 i18n 补齐，动态文案切语言不回退中文。

## [0.1.6] - 2026-12-05

### Added

- 系统托盘图标与「关闭窗口后后台运行」：首次关闭可选择最小化到托盘或退出，托盘菜单可显示窗口 / 退出。
- `Cmd + ,`（Windows / Linux 为 `Ctrl + ,`）快捷键打开设置。
- 真正多语言切换：简体中文 / 繁体中文 / English，设置 → 通用 → 语言即时生效；双语词表各 537 条。
- TA200 `0x0F02` 假关机心跳的电量字段解析。

### Changed

- 使用帮助弹窗更新，并修复标题栏随正文滚动的滚动条问题。
- 协议厂商名「移文」统一改为 **EWin**（内部协议 key `ta200` 不变，快照兼容）。
- 帮助文案与词表同步三语，静态文本指纹基线随之更新。

> 注：该版本仅 CNB 发布成功；GitHub 因当时脚本依赖 `CNB_BRANCH` 与 macOS bash 3.2 全角括号问题未发布，用户决定不补跑 0.1.6，改由 0.1.7 双平台重新发布。

## [0.1.5] - 2026-12-04

### Added

- 协议文档原件归档到 `docs/protocols/`（JT/T 808-2011/2013/2019、JT/T 1078-2016、TA200 V1.3、博实结 2929），附 SHA-256 清单与核对报告，作为报文解析的权威基准。
- 运行时快照与配置持久化：刷新后恢复任务、报文与统计。

### Fixed

- 报文解析算法全量修复：808 帧头按 bit14 区分 2011/2013 与 2019、心跳 `0x0002` 终端号定位、0x0200 字段偏移、经纬度与时间解析错位。
- 实时数据性能与交互：虚拟滚动、每秒统一刷新、自动滚动内容锚定、RR/LR 分方向流量与速率图量程修正。

## [0.1.4] - 2026-12-04

- 修复版本号不一致、正式包模拟数据残留与检测更新失败。

## [0.1.3] - 2026-12-04

- 运行时快照、实时数据性能与交互体验全面优化；移除临时 Vue UI 层，回归原型直出架构。

## [0.1.2] - 2026-12-04

- 修复 Windows 发版 NSIS 打包与便携 zip 失败。

## [0.1.1] - 2026-12-04

- 完善窗口状态、运行时快照与实时数据体验。

## [0.1.0] - 2026-12-02

- 首个可用版本：TCP/UDP 双向中转、单实例、配置持久化与日志导出，打通 CNB 三端构建与 Release。

[Unreleased]: https://github.com/jackytse/usopp/compare/v0.1.9...main
[0.1.9]: https://github.com/jackytse/usopp/compare/v0.1.8...v0.1.9
[0.1.8]: https://github.com/jackytse/usopp/compare/v0.1.7...v0.1.8
[0.1.7]: https://github.com/jackytse/usopp/compare/v0.1.6...v0.1.7
[0.1.6]: https://github.com/jackytse/usopp/compare/v0.1.5...v0.1.6
[0.1.5]: https://github.com/jackytse/usopp/compare/v0.1.4...v0.1.5
[0.1.4]: https://github.com/jackytse/usopp/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/jackytse/usopp/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/jackytse/usopp/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/jackytse/usopp/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/jackytse/usopp/releases/tag/v0.1.0
