# 10 · Relay 异常停止日志计划（Windows 场景）

> **状态：计划稿，暂不开发。** 本文档只产出排查与实施计划，不产生任何代码、原型、词表或测试改动。
> 调查基线：`/Users/megadron/Projects/usopp`，Tauri v2 + Rust（`src-tauri/src/relay/`）+ classic IIFE 原型前端（根 `index.html` + `src/prototypeBridge.ts`），版本 0.1.5。
> 用户原话：「Windows 下运行中的终端任务，经常自动停掉，但是没有日志记录，加一个日志功能，记录这类异常操作。」

---

## 0. 调查基线与红线

### 0.1 已核实的既有机制

| 机制 | 位置 | 现状 |
|---|---|---|
| 系统事件模型 | `relay/recorder.rs:146` `RecordedSystemEvent` | 字段 `instance_id / timestamp_ms / kind / label / address / result / tone`，`kind` 目前只有 `"status"`、`"error"` |
| 状态记录 | `recorder.rs:419` `record_status()` | 按 `state|message` 做 `seen_status_keys` 去重；`Idle` / `Error` / 连接位 true→false 时 `flush_now()` 立即落盘 |
| 错误记录 | `recorder.rs:481` `record_error()` | 同文案 1 秒内去重；**无条件 `flush_now()`** |
| 事件唯一出口 | `relay/mod.rs:119-171` `EventSink` | `emit_data` / `emit_status` / `emit_error` 三路都先经 recorder 再 emit WebView；`relay://error` 转发即 `relay/mod.rs:166` |
| 持久化 | `relay/recorder.rs:39` `usopp-runtime.txt` | 全量 JSON 快照，32ms flusher + 1s 节流，重键事件立即写；坏数据回退空快照 |
| 清历史 | `commands.rs:113` `clear_instance_history` → `recorder.rs:610` `clear_instance` | `keepTiming=false` 移除整个实例；`keepTiming=true` 清 `system_events` + 去重键 |
| 前端恢复 | `src/prototypeBridge.ts:929` `restoreRuntimeSnapshot()` | 启动期 `get_runtime_snapshot` → `appState.applyRuntimeSnapshot` |
| 前端实时 | `prototypeBridge.ts:1874/1894` | `relay://status` / `relay://error` 监听 → `appendDerivedEvent` 进数据区 |
| 前端"运行中"判定 | `prototypeBridge.ts:1164` | `running = platformUp && terminalListening`，**不读后端 `state`** |
| 进程退出 | `tray.rs:132` `exit_app()` → `app.exit(0)` | 明确注释「不警告、不 shutdown_all；socket 由 OS 回收」 |
| 更新重启 | `src/autoUpdate.ts:393` `relaunchApp()` | 直接 `relaunch()`，之前无 `shutdown_all` / 无状态记录 |
| 导出日志 | `prototypeBridge.ts:723` `logTextOf()` + `commands.rs:208` `export_log_to()` | 数据区事件（含系统事件）拼文本 → 用户保存对话框 → `.log` |

### 0.2 不可触碰的红线

1. **不改现有命令名、事件名、payload 结构**：`relay://data`、`relay://status`、`relay://error`、`get_runtime_snapshot`、`clear_instance_history`、`export_log_to` 等名称与字段保持不变；不新增 Tauri 事件/命令名。
2. **不动 `PersistedConfig` 五字段**，不新增配置开关。
3. **不改 WIRED 区中文字符串**（`index.html` 27 对 JS + 3 对 HTML 锚点）；锚点注释原样保留。
4. 本阶段**不修行为**，只补可观测性；阶段二修复需以阶段一日志为准。
5. **两类"日志"严格分离（用户补充约束）**：WorkBuddy 工作日志绝不入库；应用运行日志只写应用数据目录，绝不写源码目录/仓库。详见 0.3。

### 0.3 日志存储边界（用户补充约束，两类"日志"必须区分）

| 类别 | 典型产物 | 归属 | 存储位置 | 是否入库 | 治理手段 |
|---|---|---|---|---|---|
| **WorkBuddy 工作日志** | `.workbuddy/memory/*.md`、AI 助手工作记录、本轮排计划的中间产物 | 开发工具/助手运行时产物 | 项目根 `.workbuddy/`（现状已存在） | **绝不入库** | `.gitignore` 显式排除（见 T05 待办；**本轮不改文件**） |
| **应用运行日志** | 用户要的「Windows 下任务异常停止」异常事件、`usopp-runtime.txt` 快照、导出的 `.log` | **产品功能数据** | **应用数据目录**（`app_config_dir` / `app_data_dir`），与 `usopp-runtime.txt`、`close_behavior.json` 同策略 | **绝不入库** | 后端写入路径固定由 `app_config_dir()` 派生；导出 `.log` 走用户保存对话框；不写源码/仓库目录 |

**现状风险（主理人已核实）**：`.gitignore` 当前**未**忽略 `.workbuddy/`；`git status` 显示 `?? .workbuddy/` 未跟踪，`git ls-files .workbuddy` 为空 → 存在被误 `git add .` 提交的风险。本轮**只报备与记入计划，不修改 `.gitignore`**。

**应用运行日志的硬性落点规则**：
- 后端 recorder 的快照与 anomaly 事件一律写 `app_config_dir()`（`lib.rs:155-158` 已有该入口，与 `RUNTIME_FILE`、`close_behavior.json` 同源），**禁止**写 `src/`、`docs/`、项目根等源码/仓库路径。
- 导出 `.log` 由用户保存对话框选定路径（`commands.rs:208` `export_log_to`），默认目录为 `app_config_dir()/logs`（`manager.rs:198` `export_log_directory`），不落入仓库。
- 若将来改选方案 C（独立 anomaly 日志文件），新文件同样必须落在 `app_config_dir()/logs`，不得写源码目录。
- 清理与保留：快照沿用 `MAX_RUNTIME_FILE_BYTES`（128MB）阶梯裁剪；`anomaly_events` 每实例上限 500 条 FIFO（见 3.3.2）；导出的 `.log` 由用户自行保管，应用不自动删除。**本轮不做自动上报/随 release 分发**；若将来增加，须另行规定路径、脱敏与保留期，并同样遵守"不入库、不写源码目录"。

---

## 1. 根因假设清单（按可能性排序）

> 「可能性」基于现有代码路径与 Windows 环境特性判断，需用阶段一日志证实/证伪。

| # | 假设 | 机制（代码位置） | 为何 Windows 更易发生 | 现有日志覆盖 | 如何验证 | 可能性 |
|---|---|---|---|---|---|---|
| 1 | **前端"假停"：后端仍在跑，界面显示停止** | `prototypeBridge.ts:1164` `running = platformUp && terminalListening`；`:1158-1160` `ERROR` 时保留 `terminalListening`，但 `platform_connected` 被 reader 置 false → `running=false`。后端监听任务并未 abort | Windows 休眠/唤醒、Wi-Fi 切换、网卡省电更易触发平台侧 TCP RST/EOF | 前端无 anomaly 行；后端只有 `record_status` 的普通 status 行 | 现象发生时用 `get_runtime_snapshot` 对比 `last_status.state/terminal_listening` 与前端 `task.running` | **最高** |
| 2 | **reader task 异常退出** | TCP `tcp.rs:155-203`：平台 `Ok(0)` → `update_status(Error, platform=false)`；`Err` → `emit_error` + `update_status(Error)`。TCP 终端 `tcp.rs:286-334`；UDP `udp.rs:123-139` `recv_from` 失败 → `emit_error` + `Error` | 休眠/断网/防火墙静默丢包导致对端超时关闭；`WSAECONNRESET(10054)`/`WSAETIMEDOUT(10060)` 常见 | `Ok(0)` 分支**无 emit_error**；`Err` 分支有 error 但 1s 去重且文案不含 OS 错误码明细 | 阶段一 anomaly 行带 `reason_code=READER_EOF/READER_IO_ERROR` + `os_error` + 前后连接位 | **高** |
| 3 | **去重把重复异常吞掉 → "没有日志"** | `recorder.rs:462` `seen_status_keys.insert(key)` 一次性；集合只在 `clear_instance`（`:622`）或重建时清空。前端 `prototypeBridge.ts:1889` `dedupe(statusKey, repeatable ? 1000 : null)`，**非 repeatable 永久去重**；`format.ts:104-108` 只认 `/平台|终端.*接入|连接|断开|替换/`，"服务器端 … 已经断开""UDP关闭.""中转实例已停止，端口已释放"均不匹配 | 与 OS 无关，但 Windows 下断连频次高，第二次起全部静默 | 首次有记录，后续同文案无记录 | 构造同实例两次"平台断开"，观察快照 `system_events` 与数据区是否只有 1 行 | **高** |
| 4 | **清历史把已记录的异常抹掉** | `prototypeBridge.ts:1407-1420` 停靠→重新开启前 `clear_instance_history(keepTiming:false)` → `recorder.rs:627` **移除整个实例**（含全部系统事件）；`:1505` 清空显示区 `keepTiming:true` → `:617` 清 `system_events` | 用户遇到"停了"通常马上重启任务，日志随之消失 | 清零，无任何残留 | 记录一次异常→重启任务→查 `usopp-runtime.txt` 是否还有该行 | **中高** |
| 5 | **UDP 60s 终端超时被误读为任务停止** | `udp.rs:231-256` watchdog 每 5s 检查、60s 未上报 → 清 `terminal_addr`、`terminal_connected=false`，`update_status(Running, "终端超时未上报，已断开")`；`prototypeBridge.ts:1881-1883` 收到 `terminalConnected=false` 即 `clearUdpTerminalTarget`，前端转发目标消失 | Windows 省电/后台节流入睡不发包，60s 极易触发 | 只有 status 行；**无 error、无 anomaly，看不出"这是 watchdog 不是任务停"** | 阶段一 anomaly 行 `reason_code=WATCHDOG_TIMEOUT`，明确区分"清地址"与"停任务" | **中高** |
| 6 | **显式 stop / Drop 静默路径** | `tcp.rs:397` `stop()` 与 `udp.rs:261` `stop()` 只发 `Idle` 普通 status（无来源/原因）；`tcp.rs:449` `Drop`、`udp.rs:333` `Drop` 只 `abort_tasks()`，**无任何 status/error**；`manager.rs:50` `dispose_instance` / `:165` `shutdown_all` 会走 `stop()` 但不记原因 | 与 OS 无直接关系，但托盘退出/窗口关闭是高频操作 | Drop 完全无记录；stop 有状态无原因 | 阶段一对 `Drop`/`stop` 加 `reason_code=STOP_DISPOSE/DROP_ABORT` + `source` | **中** |
| 7 | **进程退出 / 自动更新重启无退出记录** | `tray.rs:95/132` 托盘 Quit 与 `CloseMode::Exit` 直接 `app.exit(0)`；`autoUpdate.ts:390-396` `relaunch()`；两者前均无 `shutdown_all`、无 recorder 事件，socket 由 OS 回收 | Windows 上自动更新、托盘退出后重开更常见；用户重启应用后认为"任务自己停了" | 完全没有进程级退出记录 | 阶段一在退出/重启前经既有 recorder 写 `reason_code=STOP_EXIT/STOP_RELAUNCH` | **中** |
| 8 | **Windows 特有环境导致绑定/端口失败** | `tcp.rs:219-225` `TcpListener::bind` → 4001；`udp.rs:82-88` `UdpSocket::bind` → 4001；`listen_terminal` accept 失败 `tcp.rs:338-344` 仅 `emit_error` 且 `break`，**不改状态**，前端仍显示 LISTENING（"假活"） | Windows 端口被其他进程占用、 TIME_WAIT、防火墙/杀软拦截绑定 | 4001 有 error 行；accept 失败只有 error、无状态 | anomaly 行 `reason_code=PORT_IN_USE/LISTENER_ACCEPT_ERROR` + `os_error` | **中** |
| 9 | 第二实例 single-instance 抢占 | `lib.rs:137-145` 只聚焦主窗口，不触碰实例表 | — | 不适用 | 代码已排除：不 stop 任何任务 | **可排除** |

### 1.1 假设之间的关系（因果链）

最可能是一条组合链，而非单一原因：

```
Windows 休眠/网络切换/防火墙
  → 假设2：平台 reader 收到 EOF 或 IO 错误（tcp.rs:164/187）
  → 平台位 platform_connected=false，state=Error，监听位保留
  → 假设1：前端 running=platformUp && terminalListening 判定为 false → 显示"任务停了"
  → 假设3：该文案第二次起被前后端双重去重 → 数据区看不到任何事件
  → 假设4：用户重启任务时 clear_instance_history 抹掉首次记录 → "完全没有日志"
```

UDP 侧另有等价链：`watchdog 60s 超时（假设5）` → 前端清空终端转发目标 → 用户以为任务停了，而后端任务其实仍在运行。

---

## 2. 现有日志盲点分析

| 路径 | 代码位置 | 是否 update_status | 是否 emit_error | 立即落盘 | 盲点类型 |
|---|---|---|---|---|---|
| `TcpRelay::Drop` | `tcp.rs:449-455` | 否 | 否 | 否 | **完全静默**：实例销毁只 abort，无原因、无来源 |
| `UdpRelay::Drop` | `udp.rs:333-336` | 否 | 否 | 否 | **完全静默**：`abort_tasks()` 无日志 |
| TCP 平台 reader `Ok(0)` | `tcp.rs:156-172` | 是（Error） | **否** | 是 | 只有普通 status 行；无 "异常" 语义；文案被永久去重 |
| TCP 平台 reader `Err` | `tcp.rs:187-200` | 是（Error） | 是 | 是 | 有 error 行但 1s 去重；`io_error` 文案 `{err}` 未结构化保留 `raw_os_error` |
| TCP 终端 reader `Ok(0)` | `tcp.rs:287-303` | 是（Listening） | 否 | 否 | 视为正常断连，不写盘（等 1s tick）；用户可能误判为停 |
| TCP 终端 reader `Err` | `tcp.rs:318-331` | 是（Error） | 是 | 是 | 同上，1s 去重 |
| TCP accept 循环失败 | `tcp.rs:338-344` | **否** | 是 | 是 | listener `break` 后不再接收终端，但状态仍是 LISTENING/RUNNING → **"假活"，前端看不到停** |
| 新终端抢占旧终端 | `tcp.rs:246-262` | 是（Running/Listening + 替换文案） | 否 | 否（非 Idle/Error 且无连接位 dropped 不立即写） | 旧任务 `old.abort()` 本身无行；替换事件可能被 `seen_status_keys` 吞掉第二次 |
| `disconnect_platform` | `tcp.rs:354-372` | 是（Idle） | 否 | 是 | 有状态但**无 source**；文案 "服务器端 … 已经断开" 被永久去重 |
| `stop_listen` | `tcp.rs:374-394` | 是（Idle） | 否 | 是 | 同上 |
| `TcpRelay::stop` | `tcp.rs:397-417` | 是（Idle） | 否 | 是 | 记录"端口已释放"但**不区分用户点击 vs 系统销毁**；同文案第二次被去重 |
| UDP `recv_from` 失败 | `udp.rs:123-139` | 是（Error） | 是 | 是 | 1s 去重；无 OS 错误码字段 |
| UDP 转发失败 | `udp.rs:207-220` | 是（Error） | 是 | 是 | 同上 |
| UDP watchdog 超时 | `udp.rs:231-256` | 是（Running，terminal=false） | 否 | 否（Running 且 terminal true→false → 连接位 dropped **会立即写**） | **语义盲点**：记录的是"终端地址清除"，无 anomaly 标识，前端只清转发目标 |
| `UdpRelay::stop` | `udp.rs:261-277` | 是（Idle） | 否 | 是 | 同 TCP stop |
| `record_status` 去重 | `recorder.rs:462` | — | — | — | `seen_status_keys` 只 insert 一次，**同 key 后续全部抑制**，无计数、无摘要 |
| `record_error` 去重 | `recorder.rs:507-512` | — | — | — | 同文案 1s 去重；高频错误风暴期间只留 1 行 |
| `clear_instance` | `recorder.rs:610-632` | — | — | 立即写 | **先记录后清除**：已写入的异常在重启/清屏时被物理删除 |
| `EventSink::emit_error` | `mod.rs:164-171` | — | — | 由 recorder 决定 | payload 仅 `code/message/instance_id`，无来源、无前后状态、无协议 |
| `tray::exit_app` | `tray.rs:131-134` | 否 | 否 | 否 | 进程级退出**零记录** |
| auto-update relaunch | `src/autoUpdate.ts:390-396` | 否 | 否 | 否 | 重启前零记录 |
| 前端状态监听去重 | `prototypeBridge.ts:1887-1891` | — | — | — | 非 repeatable 文案永久去重；`format.ts:104-108` 白名单不覆盖 "服务器端…断开"/"UDP关闭"/"中转实例已停止" |
| 前端 running 派生 | `prototypeBridge.ts:1164` | — | — | — | 与后端 `state` 脱钩；ERROR 时 `running` 仍可能为 false |
| 前端 1s 刷新门槛 | `prototypeBridge.ts:960-966` | — | — | — | 仅当本地 `task.running===true` 才主动拉后端状态；一旦误判 false 且无事件校正，状态冻结 |

---

## 3. 日志功能设计（目标：异常必有记录、可追溯）

### 3.1 设计原则

1. **零新命令名 / 零新事件名 / 零 payload 结构变更**：新日志走既有 `relay://error`（新增 error code 值，不改字段）与既有 `usopp-runtime.txt` 快照（新增带 `serde(default)` 的可选字段，旧文件兼容）。
2. **异常与常规状态分离**：新增 `kind: "anomaly"` 语义 + `result: "异常"`，独立于 `status/error`，避免与普通连接事件混淆，也不受既有 `seen_status_keys` / `last_error_dedupe` 约束。
3. **保留证据链**：每条异常带原因码、来源、协议、前后状态、连接位、OS 错误码；异常事件**不随清历史被删除**。
4. **不修行为**：阶段一只加记录，不改变任何 stop/abort/watchdog 逻辑。

### 3.2 通道取舍

| 方案 | 做法 | 优点 | 缺点 | 结论 |
|---|---|---|---|---|
| A. 纯复用 `RecordedSystemEvent` | 只把 `kind` 写成 `"anomaly"`，结构化信息塞进 `label` 文案 | 改动最小 | 原因码/前后状态不可查询、不可导出列；仍会被 `clear_instance` 删除 | 不采用 |
| **B. 复用 + 结构化扩展（推荐）** | 扩展 `RecordedSystemEvent` 可选字段；新增 `anomaly_events` 独立 deque（清历史时保留）；实时通道复用 `relay://error` + 新 code | 零新命令/事件/UI；前端数据区与导出日志天然复用；异常不被抹除 | 快照 schema 增加可选字段（serde default 兼容）；需同步前端类型映射 | **采用** |
| C. 独立日志文件 + 新命令 | 新增 `usopp-anomaly.log` + `get_anomaly_log` 命令 + 新 UI 面板 | 与业务数据彻底隔离，保留性强 | 违反"不改命令名/事件名"红线；新权限、新 UI、新 i18n 文案，成本高 | 不采用（作为待确认项备选） |

### 3.3 数据结构与字段（只描述，不实现）

**3.3.1 `RecordedSystemEvent` 扩展字段**（`relay/recorder.rs:146`，全部 `serde(default)` + `skip_serializing_if`，旧快照/旧前端无感）：

| 字段 | 类型 | 含义 |
|---|---|---|
| `reason_code` | `Option<String>` | 异常原因码，见 3.3.3 |
| `source` | `Option<String>` | `user` / `system` / `error` |
| `protocol` | `Option<String>` | `TCP` / `UDP` |
| `prev_state` | `Option<String>` | 变更前 `ConnState` 名（IDLE/RUNNING/ERROR…） |
| `next_state` | `Option<String>` | 变更后 `ConnState` 名 |
| `prev_bits` / `next_bits` | `Option<String>` | `platform/terminal/listening` 三个连接位前后组合，如 `1/1/1 → 0/1/1` |
| `os_error` | `Option<i32>` | `std::io::Error::raw_os_error()`（Windows 上为 WSA 错误码，如 10054） |

**3.3.2 `InstanceRuntimeState` / `InstanceRuntimeSnapshot` 各新增一个 `anomaly_events` 队列**（`recorder.rs:187` / `recorder.rs:116`）：
- 与 `system_events` 并列，`snapshot()` 合并输出；前端 `applyRuntimeSnapshot` 合并进事件流。
- `clear_instance()` 的两个分支**都不清 `anomaly_events`**（只清普通 `system_events` 与去重键），解决盲点"先记录后被抹除"。
- 设上限（建议每实例 500 条，FIFO 覆盖），避免快照无限增长；`MAX_RUNTIME_FILE_BYTES` 阶梯裁剪逻辑不变。

**3.3.3 原因码表**（字符串常量，集中定义在 `relay/recorder.rs` 或 `error.rs`）：

| reason_code | 触发点 | source | 语义 |
|---|---|---|---|
| `STOP_USER` | 用户点击停止（stop_tcp/stop_udp/stop_listen/disconnect） | user | 显式停止 |
| `STOP_DISPOSE` | `dispose_instance` / `shutdown_all` | system | 实例销毁 |
| `DROP_ABORT` | `TcpRelay::Drop` / `UdpRelay::Drop` 的 abort | system | 静默销毁（本次补上） |
| `STOP_EXIT` | 托盘退出 / 关闭窗口=退出 | system | 进程退出 |
| `STOP_RELAUNCH` | 自动更新 relaunch 前 | system | 更新重启 |
| `READER_EOF` | 平台/终端 reader `Ok(0)` | error | 对端关闭 |
| `READER_IO_ERROR` | 平台/终端 reader `Err` | error | IO 异常，带 `os_error` |
| `LISTENER_ACCEPT_ERROR` | TCP accept 循环失败 break | error | 监听中断（当前"假活"） |
| `WATCHDOG_TIMEOUT` | UDP 60s 终端超时 | system | **只清地址，非停任务** |
| `UDP_RECV_ERROR` / `UDP_SEND_ERROR` | UDP 收发失败 | error | 带 `os_error` |
| `PORT_IN_USE` | bind 返回 4001 | error | 端口占用，带 `os_error` |
| `TERMINAL_REPLACED` | 新终端抢占旧终端 | system | 正常替换，不算故障但留痕 |

**3.3.4 实时通道**：复用 `relay://error`（`EVENT_ERROR`），在 `error.rs` 新增一个 error code 值（如 `5002 AnomalyStop`），payload 仍为 `{code, message, instance_id}`。`EventSink::emit_error`（`mod.rs:164`）按 code 分流：普通错误走 `record_error`，anomaly code 走 `record_anomaly`。**不新增事件名、不改字段**。

### 3.4 埋点矩阵

| 埋点位置 | reason_code | 前/后状态 | 备注 |
|---|---|---|---|
| `tcp.rs` `stop()`、`disconnect_platform()`、`stop_listen()` 入口 | `STOP_USER` | 从 `ctx.status` 读 prev | 显式用户操作 |
| `tcp.rs` `Drop::drop()`、`udp.rs` `Drop::drop()` | `DROP_ABORT` | prev=当前 `ctx.status`（Drop 里可取到 `Arc<Mutex<InstanceStatus>>` 的快照） | 原本完全静默；不改 abort 行为 |
| `tcp.rs` 平台 reader `Ok(0)` / `Err`、`tcp.rs` 终端 reader `Ok(0)` / `Err` | `READER_EOF` / `READER_IO_ERROR` | prev=Running/Connected，next=Error/Listening | `Err` 分支带 `raw_os_error()` |
| `tcp.rs` accept 循环 `Err` break | `LISTENER_ACCEPT_ERROR` | prev=Listening，next 不变 | 消除"假活"，必须 anomaly |
| `udp.rs` `recv_from` `Err`、`send_to` `Err` | `UDP_RECV_ERROR` / `UDP_SEND_ERROR` | prev=Running → next=Error | 带 `os_error` |
| `udp.rs` watchdog expired 分支 | `WATCHDOG_TIMEOUT` | prev=Running(terminal=true) → next=Running(terminal=false) | 明确标注"仅清地址" |
| `udp.rs` `start()` 中 4001 分支、`tcp.rs` `listen_terminal()` 4001 分支 | `PORT_IN_USE` | prev=Idle → next=Idle | 带 `os_error` |
| `manager.rs` `dispose_instance()` / `shutdown_all()` | `STOP_DISPOSE` | prev=当前 status → next=Idle | 与 `STOP_USER` 区分来源 |
| `tray.rs` `exit_app()`、窗口 `CloseMode::Exit` 分支 | `STOP_EXIT` | prev=当前 status | 退出前经 `app.state::<Arc<RuntimeRecorder>>()` 直接记录并 `flush_now` |
| `src/autoUpdate.ts` `relaunchApp()` | `STOP_RELAUNCH` | prev=当前 status | 复用既有 `shutdown_all` 命令后再 `relaunch()`；命令名不变 |
| `tcp.rs:246` 抢占替换 | `TERMINAL_REPLACED` | prev=Running → next=Running | 正常替换留痕，tone=ok |

### 3.5 去重与刷盘策略

1. **异常事件完全绕过** `seen_status_keys` 与 `last_error_dedupe`（recorder.rs:462 / :507）——第一条必记。
2. **独立限流**：按 `instance_id|reason_code` 建 `anomaly_dedupe: HashMap<String, (Instant, u32)>`，1 秒窗口内只写首条并累计被抑制次数；窗口结束时追加**一条摘要 anomaly**（`reason_code` 相同、`label` 带"另有 N 次同类事件被抑制"）。既防风暴又不丢"发生过 N 次"的事实。
3. **每条 anomaly 立即 `flush_now()`**（`recorder.rs:588`），不等 1s 节流，保证进程退出/崩溃前已在 `usopp-runtime.txt` 中。
4. `raw_os_error()` 写入 `os_error` 字段；`io_error` 的中文 `message` 文案保持原样，便于与既有词表兼容。

### 3.6 持久化与展示（推荐最低成本方案）

- **主通道**：复用 `usopp-runtime.txt` 的 `anomaly_events` + 既有数据区系统事件渲染（`prototypeBridge.ts:1191-1199` 的 `sys/addr/action` 映射）。异常行 `result="异常"`、`tone="warn"`（WATCHDOG_TIMEOUT / TERMINAL_REPLACED 可用 `tone="info"`）。
- **实时性**：`relay://error` + 新 code 5002 → `prototypeBridge.ts:1894` 监听 → `appendDerivedEvent` 立即进数据区；**该 code 绕过前端永久 dedupe**（改为 1s 时间窗，与 repeatable 状态一致），避免第 2 次异常看不到。
- **导出 .log**：**复用现有 `exportData`**，无需新命令/新 UI。`logTextOf`（`prototypeBridge.ts:723`）把 anomaly 行按既有格式 `[label::time] addr action` 输出，`action` 即"异常"，并可在 label 内带原因码与 OS 错误码。`export_log_to`（`commands.rs:208`）逻辑不变。
- **不新增独立日志文件、不新增自动上报**；如用户坚持独立文件，作为待确认项再评估（见第 5 节 Q1/Q2）。
- **落点合规（用户补充约束）**：上述快照与异常日志只写 `app_config_dir()/usopp-runtime.txt`（`lib.rs:155-158`、`recorder.rs:39`），导出 `.log` 只写 `app_config_dir()/logs`（`manager.rs:198`）或用户对话框选定路径；**一律不写 `src/`、`docs/`、项目根，不进 git**。与 WorkBuddy 工作日志（`.workbuddy/`，靠 `.gitignore` 排除）彻底分离，详见 0.3 与 T05。
- **与本约束无冲突**：本文推荐"不做独立日志文件、复用 `RecordedSystemEvent` + `usopp-runtime.txt`"的方案（3.2 方案 B / 3.6 主通道）与该落点约束**一致而非冲突**——两者都落在应用数据目录、都不进 git；"绝不入库"约束的是 WorkBuddy 工作日志与任何源码目录写入，并不要求为应用日志另建独立文件。

### 3.7 i18n 兼容

- 新增异常文案若出现在前端：**优先"零改动"策略**——后端 reason code 用英文常量，前端 `result="异常"` 走既有词表 key；详细原因码作为数据串（像 `TCP`/`UDP`/`IP` 一样按术语白名单不翻译）。
- 若需把 `reason_code` 映射成中/英/繁可读标签：在 `public/i18n.js` 的 `en-US` / `zh-TW` 词表新增 key，**不在 `index.html` WIRED 区内写死新中文**；`toast` 保持 sink 翻译（`tr()`），被 spec 抽取执行的 WIRED 区零改动。
- 校验：`grep -c '__USOPP_WIRED'` 仍为 49；跑 `i18n-coverage.spec.ts` / `i18n-dictionary.spec.ts` 门禁。

---

## 4. 分阶段实施计划

### 4.1 阶段一：可观测优先（本阶段交付，仍不修行为）

> 目标：让用户在 Windows 上抓到真实停因。全部改动为"加记录 + 加字段"，不改任何 stop/abort/watchdog 行为。

| 任务 | 名称 | 源文件（≥3） | 依赖 | 验收点 | 工作量 | 风险 |
|---|---|---|---|---|---|---|
| **T01** | 异常事件数据通道 | `src-tauri/src/relay/recorder.rs`（扩展 `RecordedSystemEvent`、新增 `anomaly_events`/`record_anomaly`/独立限流）、`src-tauri/src/models/events.rs`（无需改 payload，仅确认）、`src-tauri/src/error.rs`（新增 `AnomalyStop` code + 常量）、`src-tauri/src/relay/mod.rs`（`emit_error` 分流） | 无 | 旧 `usopp-runtime.txt` 可被解析（serde default 兼容）；新 anomaly 行立即落盘；1s 内同因只 1 条 + 1 条摘要 | 1.5 人日 | 快照 schema 变更影响 `runtimeSnapshot.spec.ts` 断言；需补旧格式兼容测试 |
| **T02** | 全路径埋点 | `src-tauri/src/relay/tcp.rs`、`src-tauri/src/relay/udp.rs`、`src-tauri/src/relay/manager.rs`、`src-tauri/src/tray.rs`、`src-tauri/src/lib.rs`、`src/autoUpdate.ts` | T01 | 3.4 矩阵每个分支都能在快照里找到对应 `reason_code`；`Drop`/退出/relaunch 三条原本静默路径有记录 | 1.5 人日 | `Drop` 中取状态需避免锁竞争；`lib.rs` 退出回调拿 recorder 的时机；`relaunch` 前复用 `shutdown_all` 可能延长退出耗时 |
| **T03** | 前端可见与导出 | `src/prototypeBridge.ts`（anomaly code 绕过永久 dedupe、快照合并 `anomaly_events`、UI 映射）、`src/types/runtime.ts`、`src/types/events.ts`、`public/i18n.js`（仅必要时补词表 key）、`src/utils/format.ts` | T01 | 异常行实时出现在数据区；重启任务/清显示区后异常行仍在；导出 `.log` 含异常行；`grep -c '__USOPP_WIRED'`=49 | 1 人日 | WIRED 区约束；`applyRuntimeSnapshot` 合并策略需幂等；词表门禁 |
| **T04** | 复现与验收脚本 | `docs/10-relay-abnormal-stop-plan.md`（追加采集步骤附录）、`scripts/`（可选采集脚本）、`src/__tests__/`（针对 T01/T03 的最小回归） | T01-T03 | 提供 Windows 复现步骤：断网/休眠/占用端口/托盘退出/更新重启，每种都能拿到对应 anomaly 行；单测全绿 | 0.5 人日 | 无 Windows 实机时只能做代码级验证，需用户配合采集 |
| **T05** | 仓库卫生：排除 WorkBuddy 工作日志（用户补充约束，**本轮只记不做**） | `.gitignore`（新增 `.workbuddy/` 及其它 WorkBuddy 运行时产物，如有）、`docs/10-relay-abnormal-stop-plan.md`（0.3 约束留档，已在本文档）；随附校验：应用日志落点仅在 `app_config_dir()` | 无（与 T01-T04 独立，可与任意任务并行） | `git check-ignore .workbuddy/memory/*.md` 命中；`git status` 不再显示 `?? .workbuddy/`；`git ls-files .workbuddy` 仍为空；应用日志/导出 `.log` 路径均在 `app_config_dir()`，仓库内无新增日志产物 | 0.1 人日 | 仅加忽略规则不影响功能；若历史存在误提交需另行 `git rm --cached`（本轮不动）；**用户明确"先排计划、暂不开发"，本任务本轮不执行** |

**阶段一小计：约 4.6 人日（含 T05 仓库卫生 0.1 人日，T05 本轮不执行）。**

### 4.2 阶段二：按日志定位后修根因（本阶段不拍板）

> **前置条件：必须拿到阶段一在 Windows 实机采集的 anomaly 日志。** 以下只是候选方向，拿到日志后按出现频次排序选 1-2 个修，不现在定。

| 方向 | 触发条件（日志证据） | 候选修复 | 涉及文件 | 预估 | 风险 |
|---|---|---|---|---|---|
| F1 前端"假停"消除 | 日志显示后端 `state=ERROR` 但 `terminal_listening=true`，前端 `task.running=false` | 让 `running` 以后端 `state`/连接位为准；`ERROR` 且平台断但监听在时显示"等待平台重连"而非"已停止" | `prototypeBridge.ts:1164`、`appState.ts` | 0.5-1 人日 | 改动影响"停止"按钮语义，需回归 `toggleRun`/`listenOptimistic` 等 spec |
| F2 reader 断线自动重连 | 大量 `READER_EOF` / `READER_IO_ERROR(10054/10060)` | 平台 reader 退出后按退避策略重连，期间保留监听位；重连成功写一条恢复 anomaly | `tcp.rs:121-209`、`manager.rs` | 1-2 人日 | 引入新行为，需明确用户是否允许自动重连（待确认） |
| F3 去重/清历史保真 | 日志首次有、后续无；或重启任务后日志消失 | 阶段一已通过 `anomaly_events` + 独立限流解决；如需普通 status 也保真，再调整 `clear_instance` 清理范围 | `recorder.rs:462/507/610` | 0.5 人日 | 普通事件清理口径变化可能影响内存指标 spec |
| F4 watchdog 语义修正 | `WATCHDOG_TIMEOUT` 频繁但任务实际在跑 | 明确"终端地址过期 ≠ 任务停止"；前端把该状态显示为"终端未上报"而非"任务停止" | `udp.rs:231-256`、`prototypeBridge.ts:1881` | 0.5 人日 | 不改变 60s 阈值（除非用户确认） |

**阶段二小计：0.5-2 人日/方向，按日志结论择 1-2 项。**

### 4.3 任务依赖图

```mermaid
graph LR
  T01[T01 异常事件数据通道] --> T02[T02 全路径埋点]
  T01 --> T03[T03 前端可见与导出]
  T02 --> T04[T04 复现与验收]
  T03 --> T04
  T04 -->|拿到 Windows 日志后| F1[F1 假停消除]
  T04 -->|拿到 Windows 日志后| F2[F2 断线重连]
  T04 -->|拿到 Windows 日志后| F3[F3 去重保真]
  T04 -->|拿到 Windows 日志后| F4[F4 watchdog 语义]
  T05[T05 仓库卫生/排除 WorkBuddy 日志·本轮不执行] -.独立于功能链路.-> T04
```

### 4.4 明确声明

- 本文档为**计划**，阶段一/二均**未开发**；未修改任何 `.rs` / `.ts` / `index.html` / 词表 / 测试 / `.gitignore` 文件。
- 阶段一完成后需先由用户在 Windows 实机复现并回传日志，再进入阶段二。
- **WorkBuddy 工作日志不入库**：现状 `.gitignore` 未忽略 `.workbuddy/`，本轮仅报备并列入 T05 待办，**不改 `.gitignore`**；后续开发阶段由 T05 补上忽略规则。
- **应用运行日志不写源码目录/不进 git**：异常事件与导出 `.log` 只落 `app_config_dir()`，与 WorkBuddy 工作日志彻底分离（见 0.3）。

---

## 5. 待用户确认的问题（最多 3 个）

| # | 问题 | 选项与建议 |
|---|---|---|
| **Q1** | 日志落点：只复用现有"数据区系统事件 + `usopp-runtime.txt` 快照"，还是还要独立 `.log` 文件？ | **建议 A**：复用现有通道（零新命令/事件/UI，异常行不随清历史消失）。B：另建 append-only `usopp-anomaly.log`（保留性更强，但需新命令与 UI，成本高）。 |
| **Q2** | "日志功能"是否包含导出与自动上报？ | **建议**：导出复用现有 `exportData` → `.log`（含异常行）；**不做自动上报**（无网络出口、无用户授权）。若需自动上报需另立需求。 |
| **Q3** | 是否先按阶段一提供 Windows 日志采集步骤，拿到真实停因后再定阶段二修复方向？ | **建议：是**。阶段二 4 个方向互相排斥，无日志时选错会引入无效行为变更；阶段一本身不改行为，可安全先行。 |

---

## 附：阶段一完成后的 Windows 采集步骤（草案，待 T04 填充）

1. 升级到含阶段一埋点的构建，保持默认配置。
2. 复现场景各做一次并记录时间点：①正常停止；②断开网络 30s 后恢复；③终端进程被杀；④本地端口被占用后启动；⑤托盘菜单退出再打开；⑥自动更新重启。
3. 每次复现后：从应用配置目录取 `usopp-runtime.txt`，在数据区用「导出数据」导出 `.log`。
4. 回传两类文件，重点看 `kind="anomaly"` 行的 `reason_code` / `source` / `prev_state→next_state` / `os_error` 与发生时刻。
