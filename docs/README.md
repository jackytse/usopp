# 文档索引

本目录收录 Usopp 的研发与设计资料。**01–10 为内部研发设计文档，非使用文档**：它们记录需求、架构与任务分解过程，部分文档带有「历史阶段口径」的时效说明，不代表当前运行方案的唯一依据。

使用者请先看仓库根目录的 [README.md](../README.md)（中文门面）或 [README.en.md](../README.en.md)（英文版）；贡献者请先看 [CONTRIBUTING.md](../CONTRIBUTING.md) 与 [CHANGELOG.md](../CHANGELOG.md)。

## 01–10 设计文档

| 文档 | 用途 |
| --- | --- |
| [01-prd.md](01-prd.md) | 项目原始 PRD：TCP/UDP 中转工具的产品需求与验收范围。 |
| [02-architecture-and-plan.md](02-architecture-and-plan.md) | 初始系统设计与项目计划：模块划分、任务依赖与实施顺序。 |
| [03-ui-v2-prd.md](03-ui-v2-prd.md) | 历史阶段 UI v2 增量 PRD（已归档口径，仅供回溯）。 |
| [04-ui-v2-architecture.md](04-ui-v2-architecture.md) | 历史阶段 UI v2 增量架构与任务分解（已归档口径）。 |
| [05-prototype-port-prd.md](05-prototype-port-prd.md) | 历史阶段「原型源码照搬」增量 PRD（已被 Vue 上线取代）。 |
| [06-prototype-port-architecture.md](06-prototype-port-architecture.md) | 历史阶段原型照搬架构与任务列表（双轨检查已退役）。 |
| [07-runtime-snapshot-design.md](07-runtime-snapshot-design.md) | 运行时数据持久化与刷新恢复、控制台长文本不破版设计。 |
| [08-tray-background-design.md](08-tray-background-design.md) | 系统托盘图标与关闭窗口后后台运行的增量设计。 |
| [09-i18n-design.md](09-i18n-design.md) | 三语言真实切换的 i18n 系统设计、抽取规则与约束。 |
| [10-relay-abnormal-stop-plan.md](10-relay-abnormal-stop-plan.md) | Windows 下 Relay 异常停止日志的排查计划稿（暂不开发）。 |

## 现行系统设计与图

- [system_design.md](system_design.md)：Vue 真正上线（一次性切换 + 原型退役）的最终系统设计；与上述阶段文档冲突时以本文为准。
- [class-diagram.mermaid](class-diagram.mermaid)：现行模块 / 数据模型类图。
- [sequence-diagram.mermaid](sequence-diagram.mermaid)：启动 → 挂载 → 配置/快照 → IPC → UI 刷新的时序图。
- [task-dependency.mermaid](task-dependency.mermaid)：初始任务依赖关系图。

## i18n 与托盘专题

- [i18n-glossary.md](i18n-glossary.md)：`zh-TW` / `en-US` 词表的术语约定与翻译红线。
- [i18n-dynamic-map.md](i18n-dynamic-map.md)：动态文案的三条翻译路径与改造台账。
- [i18n-class-diagram.mermaid](i18n-class-diagram.mermaid) / [i18n-sequence-diagram.mermaid](i18n-sequence-diagram.mermaid)：i18n 引擎结构与语言切换时序。
- [tray-class-diagram.mermaid](tray-class-diagram.mermaid) / [tray-sequence-diagram.mermaid](tray-sequence-diagram.mermaid)：托盘与关闭行为的结构 / 时序图。

## 协议归档

- [protocols/README.md](protocols/README.md)：**报文解析的权威基准**。列出 6 份协议原件（JT/T 808-2011/2013/2019、JT/T 1078-2016、EWin TA200 V1.3、博实结 2929）、SHA-256 校验值与解析实现对应关系；来源路径已脱敏，校验值用于确认原件完整性。
- [protocols/解析算法核对报告-2026-12-04.md](protocols/解析算法核对报告-2026-12-04.md)：基于协议原件对解析算法的逐项核对报告。

算法与测试数据一律以协议原件的字段定义为准，不以现有实现为准；协议升级时新增版本文件并更新清单，不覆盖旧版。

## 归档资料

- [prototype/README-archive.md](prototype/README-archive.md)：冻结原型与 HTML 布局原型的归档说明（仅供回退 / 参考，不再维护双轨一致性）。
