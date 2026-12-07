# Usopp

> **Usopp — TCP/UDP data relay tool (English)**  
> Usopp is a desktop TCP/UDP relay built with Tauri v2 that transparently forwards traffic between a platform server and field terminals.  
> It provides live bidirectional traffic view, protocol-aware message parsing, isolated multi-task instances, tray background mode, auto-update, and a zh-CN / zh-TW / English interface.  
> Available for Windows, macOS and Linux. MIT licensed. Full English version: [README.en.md](README.en.md).

Usopp 是一款基于 Tauri v2 的桌面端 TCP/UDP 数据中转工具，在平台服务器与终端/设备之间做双向透明转发。每个任务独立运行一个 TCP 或 UDP 实例，适用于协议联调、设备接入与报文排障。当前版本：**v0.1.11**。

![Usopp 主界面：任务树、标签栏、运行概览与活动图表](docs/screenshots/overview.png)

> 图中为演示数据；实时 RR/LR 报文视图见 [docs/screenshots/data.png](docs/screenshots/data.png)。

## 目录

- [核心功能](#核心功能)
- [界面导览](#界面导览)
- [下载与安装](#下载与安装)
- [快速开始](#快速开始)
- [数据与持久化](#数据与持久化)
- [协议支持](#协议支持)
- [从源码构建](#从源码构建)
- [常见问题](#常见问题)
- [文档索引](#文档索引)
- [许可证与社区](#许可证与社区)

## 核心功能

- **TCP/UDP 双向中转**：每个任务一个独立转发实例；TCP 端平台连接与本地监听相互独立，两端就绪后开始透传；UDP 端监听本地端口，按终端上报地址回传平台数据。
- **实时数据与报文解析**：RR（平台 → 终端）/ LR（终端 → 平台）分方向着色展示，毫秒级时间戳、十六进制/文本切换、内容或方向过滤；报文历史不设条数上限，采用虚拟滚动，可导出为 log。选中协议后，报文行右侧出现解析图标，浮动面板展示「帧信息 / 业务字段」。
- **系统托盘后台运行**：首次关闭窗口可选择最小化到托盘或退出；隐藏后点击托盘图标或托盘菜单「显示窗口」唤回，菜单「退出」结束应用。
- **自动更新**：设置中可检测更新，默认读取 CNB 更新清单；更新源可在设置中切换（CNB / GitHub，默认 CNB）。
- **三语言切换**：设置 → 通用 → 语言，可在简体中文、繁体中文、English 间即时切换；macOS 使用 `Cmd + ,`，Windows / Linux 使用 `Ctrl + ,` 打开设置。
- **多任务与参数管理**：左侧任务树按「运行中 / 已停止」分组，可按名称、地址、协议筛选；每个标签页只承载一个实例，配置与运行状态互相隔离；支持导出任务参数为 JSON、手动发送报文与发送历史。

## 界面导览

应用窗口默认 900 × 600，主要由四部分组成：

| 区域               | 内容                                                                                      |
| ------------------ | ----------------------------------------------------------------------------------------- |
| 左侧任务树         | 按「运行中 / 已停止」分组的任务列表；顶部可筛选名称、地址、协议，`+` 新建任务。           |
| 标签栏             | 每个任务一组平级视图：概览、实时数据、转发配置、手动发送、发送历史。                      |
| 概览页             | 运行状态、收发报文计数、转发流量、连接 / 终端数与图表；标题区可重命名，右上角可删除任务。 |
| 底部状态栏与图标栏 | 显示平台 / 终端状态与当前时间；左侧细图标栏切换视图，齿轮打开设置，`?` 打开使用说明。     |

所有操作提示与常见问题都内置在「使用说明」弹窗中（`?` 按钮），界面语言随设置即时切换。

## 下载与安装

按操作系统任选一个平台下载即可，两处产物同源同版本。

| 平台   | 仓库                                                           | v0.1.11 Release                                                   | 产物说明                                                                  |
| ------ | -------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------- |
| CNB    | [cnb.cool/jackytse/usopp](https://cnb.cool/jackytse/usopp)     | [v0.1.11](https://cnb.cool/jackytse/usopp/-/releases/tag/v0.1.11) | Windows / macOS / Linux 安装包，含 minisign 签名与 `latest.json` 更新清单 |
| GitHub | [github.com/jackytse/usopp](https://github.com/jackytse/usopp) | [v0.1.11](https://github.com/jackytse/usopp/releases/tag/v0.1.11) | Windows / macOS / Linux 免签名安装包 + sha256 校验文件                    |

说明：GitHub 包为**免签名安装包**，与 zoro 模式一致；客户端应用内更新默认走 **CNB** 的更新清单，建议保持默认 CNB 更新源。若系统对未签名应用有安全提示，请按操作系统指引放行，或改用 CNB 的签名产物。

## 快速开始

### TCP 转发

1. 点击左侧 `+` 或顶部「新建任务」→ 选择 TCP，任务出现在「已停止」分组。
2. 进入「转发配置」，填写**平台地址**与**端口**（URL 可选），点击「连接服务器」。
3. 填写**本地监听端口**，点击「开始监听」等待终端接入。平台连接与终端监听相互独立，可单独连接或断开；两端都在线时才开始转发。
4. 两端就绪后，平台与终端之间的报文双向透传，可在「实时数据」查看 RR / LR 报文。
5. 调试完成后点击「断开服务器 / 停止监听」释放端口，或关闭该任务标签。

### UDP 转发

1. 新建 UDP 任务，在「转发配置」填写平台 IP / 端口与本地端口。
2. **终端地址**由终端上报自动回填、只读显示，1 分钟未上报自动清除（UDP 无连接，界面使用「配置 / 上报」语义）。
3. 点击「开始监听」绑定本地端口：终端报文转发到平台，平台回包按终端地址转发回去。
4. 点击「停止监听」后端口立即释放，状态回到「未开启监听」。

### 实时数据、解析与手动发送

- 鼠标移入报文行，末尾出现解析图标与复制图标；点击解析图标查看详细解析，复制图标复制原始报文。
- 勾选「十六进制显示」切换显示格式；搜索框支持按内容或 RR / LR 过滤；「清空」只清显示区，「导出」保存全部事件为 log。
- 「手动发送」提供「发送至平台」与「发送至终端」两个互不覆盖的输入框，支持报文草稿填入与发送历史；每次发送进入按时间倒序的历史列表。

## 数据与持久化

- 任务配置保存在应用配置目录的 `usopp-config.txt`（格式化 JSON，原子写入）；旧配置缺少的新字段会按默认值回填，升级后可继续读取。
- 运行时数据快照保存在同目录的 `usopp-runtime.txt`：任务状态、报文与统计在刷新或重启后自动恢复；「重新开启转发」会清理本轮历史，避免统计与计时错乱。
- 窗口状态单独存放在 `usopp-window-state.json`，语言选择随快照读改写保存，不会被任务快照覆盖。
- 「保存参数」将当前任务导出为 JSON 文件（系统对话框选择保存位置）；「导出」将当前任务全部事件（含连接事件）保存为 log 文件。
- 注意：删除任务会同时移除该任务的报文与历史，操作前需确认。

## 协议支持

在「转发配置 → 转发与解析」中选择协议，切换后立即按新协议重新解析当前报文；选择「不解析」则显示原始报文。

| 协议                        | 适用任务  | 主要解析内容                                          |
| --------------------------- | --------- | ----------------------------------------------------- |
| JT/T 808-2011 / 2013 / 2019 | TCP       | 消息头、转义还原、校验、0x0200 位置信息               |
| JT/T 1078-2016              | TCP       | 0x9101 / 0x9102 音视频信令                            |
| EWin TA200 扩展协议         | TCP       | 录音相关指令、扩展 0x0200 字段、0x0F02 假关机心跳电量 |
| 博实结 2929（超长待机）     | UDP       | 2929 包头、主信令、伪 IP 与 BCD 编码位置数据          |
| 不解析（原始报文）          | TCP / UDP | 仅展示原始十六进制 / 文本                             |

协议原件按版本归档于 `docs/protocols/`，作为报文解析算法的权威基准（清单与 SHA-256 见 [协议文档归档](docs/protocols/README.md)）。

## 从源码构建

环境要求：

- Node.js **≥ 22.12.0**
- pnpm（推荐使用仓库同代的 pnpm 版本）
- Rust **≥ 1.77.2**（见 `src-tauri/Cargo.toml` 的 `rust-version`）
- Tauri v2 的平台系统依赖（macOS Xcode Command Line Tools、Windows WebView2 / MSVC Build Tools、Linux webkit2gtk 等，按 [Tauri 官方前置要求](https://v2.tauri.app/start/prerequisites/) 安装）

```bash
# 1. 安装前端依赖
pnpm install

# 2. 启动桌面应用开发模式（Vite dev server + Tauri 窗口）
pnpm tauri dev

# 仅浏览器预览（不依赖 Tauri 窗口）
pnpm dev

# 3. 生产构建前端产物到 dist/
pnpm build
```

开发命令与门禁详见 [CONTRIBUTING.md](CONTRIBUTING.md)。仓库为 pnpm workspace，`vite-plus`（`vp`）承担 check / test / build 三条脚本。

主要源码位置：

```text
index.html                  前端入口：经典 IIFE 冻结原型（含 WIRED 锚点）
public/i18n.js              zh-CN / zh-TW / en-US 三语词表（零依赖）
src/prototypeBridge.ts      Tauri IPC 与前端状态桥接
src/stores/                 Pinia 全局状态（appState / settings）
src-tauri/src/relay/        Rust 转发引擎（tcp.rs / udp.rs / recorder.rs）
src-tauri/src/store.rs      配置持久化（usopp-config.txt）
docs/                       设计文档与协议归档（见 docs/README.md）
```

## 常见问题

- **端口被占用怎么办？** 停止监听或关闭占用该端口的程序后再启动。
- **连不上平台？** 核对平台 IP / 域名与端口、URL 是否填写正确，检查对端服务是否启动以及防火墙是否放行。
- **链路正常但看不到数据？** 确认平台连接与终端监听均已启动、终端已接入，并检查数据区搜索框是否残留过滤关键字。
- **十六进制与文本如何选择？** 在数据区工具栏勾选「十六进制显示」，切换即时生效，不影响已接收的原始数据。
- **UDP 终端地址为什么是只读的？** 地址由终端上报自动回填；UDP 无连接，1 分钟未上报会自动清除，不需要手动填写。
- **macOS / Windows 安装被系统拦截？** GitHub 包为免签名安装包，可按系统提示放行，或改用 CNB 的签名产物。

## 文档索引

- [docs/README.md](docs/README.md)：全部研发与设计文档的分类索引；**01–10 为内部研发设计文档，非使用文档**，普通用户阅读本 README 即可。
- [docs/system_design.md](docs/system_design.md)：现行系统设计（Vue 真正上线后的最终方案）。
- [docs/protocols/README.md](docs/protocols/README.md)：协议原件归档清单、解析实现对应关系与 SHA-256 校验方法。
- [CHANGELOG.md](CHANGELOG.md)：版本变更记录。

## 许可证与社区

- 许可证：[MIT License](LICENSE)，Copyright (c) 2026 Jacky Tse。
- CNB 仓库：<https://cnb.cool/jackytse/usopp> ｜ Releases：<https://cnb.cool/jackytse/usopp/-/releases>
- GitHub 仓库：<https://github.com/jackytse/usopp> ｜ Releases：<https://github.com/jackytse/usopp/releases>
- 应用内「设置 → 关于」也提供 CNB / GitHub 源码链接。

欢迎通过 Issue 反馈问题与建议；代码贡献流程见 [CONTRIBUTING.md](CONTRIBUTING.md)。
