/**
 * USOPP 多语言引擎（classic script，零依赖、零 fetch）。
 *
 * 设计依据：docs/09-i18n-design.md §3 API / §4 持久化 / §7 启动时序 / §11 必翻清单。
 * - 中文原文即 key；zh-CN 不建表，t() 未命中回退 key 自身 = 天然默认中文。
 * - 词表内联在 JS 对象里（T01 建空表骨架，T03 填充翻译），规避 Tauri WebView 的 fetch/CORS 风险。
 * - 读-改-写 localStorage 的 language 字段，保留 tasks/version/activeId 等其它字段。
 * - applyLocale 幂等：只替换「恰好是词表 key」的节点，译文不会二次命中。
 *
 * 词表约定（详见 docs/i18n-glossary.md）：
 * - key 永远是简体中文原文；同文不同义用「原文#语境」消歧，fallback 剥离 #语境回退基础 key。
 * - 带变量文案用 {param} 占位符，值里保留同名占位符。
 * - 术语白名单（TCP/UDP/JT/T/TA200/BSJ/2929/IP/HEX/0xNN/bitN/版本号）在两种目标语言中保持原样。
 * - 长尾解析专业字段（报警位/状态位/经纬度等）按用户拍板 fallback 中文，不进词表。
 */
(function (global) {
  "use strict";

  var STORAGE_KEY = "usopp.prototype.v1";
  var SUPPORTED_LOCALES = Object.freeze(["zh-CN", "zh-TW", "en-US"]);
  var DEFAULT_LOCALE = "zh-CN";

  // ============================================================================
  // 词表。key = 简体中文原文；en-US / zh-TW 各一份；zh-CN 不建表（原文即结果）。
  // 按 §11：静态 UI / 属性 / 设置 / 下拉 / 高频动态 toast / 状态栏 / 解析弹窗结构标签全翻；
  // 解析专业字段 fallback 中文；数据性内容不翻。
  // ============================================================================
  var DICTS = {
    "en-US": {
      // ---- 导航 / 设置页：分组、标题、说明、下拉 ----
      功能: "Features",
      数据与隐私: "Data & Privacy",
      设置: "Settings",
      常规: "General",
      关于: "About",
      版本: "Version",
      外观: "Appearance",
      数据展示: "Data Display",
      本地数据: "Local Data",
      权限: "Permissions",
      状态: "Status",
      键盘: "Keyboard",
      语言: "Language",
      界面与显示: "Interface & Display",
      连接与转发: "Connection & Forwarding",
      更新渠道: "Update Channel",
      主题: "Theme",
      字体大小: "Font Size",
      紧凑模式: "Compact Mode",
      状态栏显示详细消息: "Show detailed status bar messages",
      任务树默认展开分组: "Default expanded task tree groups",
      报文自动滚动: "Auto-scroll messages",
      显示连接事件: "Show connection events",
      开机启动: "Start on boot",
      允许锁屏运行: "Allow running while locked",
      运行时防止系统休眠: "Prevent system sleep while running",
      关闭时最小化到托盘: "Minimize to tray on close",
      关闭窗口时: "On window close",
      选择关闭窗口后的处理方式: "Choose what happens when the window is closed",
      每次询问: "Ask every time",
      退出应用: "Quit application",
      不再询问: "Don't ask again",
      网络代理: "Network Proxy",
      断线自动重连: "Auto-reconnect on disconnect",
      自动检查更新: "Auto-check for updates",
      使用帮助: "Help",
      检查更新: "Check for Updates",
      恢复默认设置: "Restore Defaults",
      当前版本: "Current Version",
      任务参数: "Task Parameters",
      任务名称: "Task Name",
      新建任务默认协议: "Default protocol for new tasks",
      默认开启转发: "Enable forwarding by default",
      默认十六进制显示: "Default hexadecimal display",
      新任务默认协议: "Default protocol for new tasks",
      任务栏: "Taskbar",
      小: "Small",
      默认: "Default",
      大: "Large",
      浅色: "Light",
      深色: "Dark",
      跟随系统: "Follow System",
      直接连接: "Direct Connection",
      使用系统代理: "Use System Proxy",
      自定义代理: "Custom Proxy",
      稳定版: "Stable",
      预览版: "Preview",
      开启: "On",
      关闭: "Off",
      运行概览: "Runtime Overview",
      自动滚动: "Auto-scroll",
      详细状态消息: "Detailed Status Messages",
      防止系统休眠: "Prevent System Sleep",
      默认协议: "Default Protocol",
      默认展开分组: "Default Expanded Groups",
      最小化到托盘: "Minimize to Tray",
      界面语言: "Interface Language",
      使用说明: "User Guide",
      搜索设置项: "Search settings",
      没有匹配的设置项: "No matching settings",

      // 设置页说明文案（.setting-desc，多为静态 UI）
      "原型固定为浅色主题，深色仅记录选项":
        "The prototype uses a fixed light theme; dark is recorded as an option only",
      "缩小卡片间距，在一屏内显示更多内容":
        "Reduce card spacing to show more content on one screen",
      "状态始终可见，不随视图切换消失":
        "Status stays visible and does not disappear when switching views",
      "启动时展开「运行中」和「已停止」": 'Expand "Running" and "Stopped" on startup',
      新报文到达时自动滚动到底部: "Auto-scroll to the bottom when new messages arrive",
      "在数据区显示连接、断开等系统事件":
        "Show system events such as connect/disconnect in the data area",
      "登录系统后自动运行 Usopp": "Run Usopp automatically after login",
      "选择锁屏后的运行方式，保障转发链路持续工作":
        "Choose how to run after screen lock to keep the forwarding link alive",
      转发任务运行时保持电脑唤醒状态: "Keep the computer awake while forwarding tasks run",
      "关闭窗口不退出应用，托盘图标可重新唤起":
        "Closing the window does not quit the app; the tray icon can bring it back",
      "网络异常时可切换连接方式，修改后立即生效":
        "Switch connection mode when the network fails; changes take effect immediately",
      "稳定版经过完整验证，预览版包含新功能":
        "Stable is fully verified; preview includes new features",
      "启动时检查新版本，也可在工具栏手动检查":
        "Check for updates on startup; can also be checked manually in the toolbar",
      "立即生效；Windows/Linux 为 Ctrl+,": "Takes effect immediately; Ctrl+, on Windows/Linux",
      "查看快速开始、报文方向与常见问题": "View quick start, message directions, and FAQ",
      "第 3 档为默认；原型中仅演示档位选择":
        "Level 3 is the default; the prototype only demonstrates level selection",
      将所有设置恢复为初始值: "Restore all settings to their defaults",
      清空所有任务的发送记录: "Clear send records for all tasks",
      "标签结构、配置与发送历史保存在 usopp-config.txt":
        "Tab structure, configuration, and send history are saved in usopp-config.txt",
      "快速创建一条 TCP 中转链路": "Quickly create a TCP relay link",
      "快速创建一条 UDP 中转链路": "Quickly create a UDP relay link",
      "新建中转任务时预选 TCP 或 UDP": "Preselect TCP or UDP when creating a relay task",
      "新任务默认勾选「是否转发」": 'New tasks check "Forwarding" by default',
      新建任务默认以十六进制展示报文: "New tasks display messages in hexadecimal by default",
      切换当前任务的转发状态: "Toggle forwarding status of the current task",
      "启动 / 停止转发": "Start / Stop Forwarding",
      在手动发送与实时数据之间切换: "Switch between Manual Send and Live Data",
      "只清报文，不影响活动连接": "Clears messages only, without affecting active connections",
      "清空所有任务的数据区，不影响正在运行的连接":
        "Clear the data area of all tasks without affecting running connections",
      选择应用显示语言: "Select the application display language",

      // ---- 主视图 / 导航 ----
      布局重设计交互原型: "Layout Redesign Interactive Prototype",
      "TCP/UDP 数据中转工具": "TCP/UDP Data Relay Tool",
      概览: "Overview",
      实时数据: "Live Data",
      转发配置: "Forwarding Configuration",
      手动发送: "Manual Send",
      发送历史: "Send History",
      中转任务: "Relay Tasks",
      暂无中转任务: "No relay tasks yet",
      新建任务: "New Task",
      新建中转任务: "New Relay Task",
      "新建 TCP 任务": "New TCP Task",
      "新建 UDP 任务": "New UDP Task",
      删除任务: "Delete Task",
      重命名任务: "Rename Task",
      删除中转任务: "Delete Relay Task",
      重命名中转任务: "Rename Relay Task",
      "任务：": "Task:",
      "当前任务：": "Current Task:",
      "运行中 / 已停止": "Running / Stopped",
      运行中: "Running",
      已停止: "Stopped",
      没有匹配的任务: "No matching tasks",
      "筛选任务名称 / 地址 / 协议": "Filter by task name / address / protocol",
      清除筛选: "Clear Filter",

      // 侧栏 / 任务栏开关
      收起侧栏: "Collapse Sidebar",
      "显示 / 隐藏任务栏": "Show / Hide Taskbar",
      "拖动调整任务栏宽度 · 双击复位": "Drag to adjust taskbar width · double-click to reset",
      "任务栏开关 + 概览 / 实时数据 / 转发配置 / 手动发送 / 发送历史":
        "Taskbar toggle + Overview / Live Data / Forwarding Config / Manual Send / Send History",
      "视图导航与侧栏开关分离，互不干扰高亮":
        "View navigation and sidebar toggle are separate and do not interfere with highlighting",
      最左侧细图标栏: "Leftmost slim icon bar",

      // 概览 / 指标
      运行时间: "Uptime",
      报文速率: "Message Rate",
      转发流量: "Forwarded Traffic",
      连接状态: "Connection Status",
      连接数: "Connections",
      网络吞吐: "Network Throughput",
      活动连接: "Active Connections",
      报文日志: "Message Log",
      连接事件: "Connection Events",
      "数据区记录平台/终端连接与断开":
        "The data area records platform/terminal connections and disconnections",
      "在数据中显示连接、断开等系统事件":
        "Show system events such as connect/disconnect in the data area",

      // 转发配置（表单标签）
      平台: "Platform",
      终端: "Terminal",
      平台地址: "Platform Address",
      平台端口: "Platform Port",
      本地端口: "Local Port",
      本地监听端口: "Local Listen Port",
      终端地址: "Terminal Address",
      "终端 IP/端口": "Terminal IP/Port",
      端口: "Port",
      "TCP 端口": "TCP Port",
      "UDP 端口": "UDP Port",
      协议类型: "Protocol Type",
      "URL（可选）": "URL (optional)",
      "IP 或域名": "IP or domain name",
      解析说明: "Parsing Notes",
      "平台 → 终端": "Platform → Terminal",
      "终端 → 平台": "Terminal → Platform",
      "平台 → 终端（RR）": "Platform → Terminal (RR)",
      "终端 → 平台（LR）": "Terminal → Platform (LR)",
      "平台 (LR)": "Platform (LR)",
      "终端 (RR)": "Terminal (RR)",
      "平台（LR）": "Platform (LR)",
      "终端（RR）": "Terminal (RR)",
      "终端（转发目标）": "Terminal (Forwarding Target)",
      "远端 UDP 地址、本地监听端口与监听控制":
        "Remote UDP address, local listen port, and listen controls",
      "监听本地端口，等待终端接入": "Listen on the local port and wait for terminal connection",
      "作为 TCP 客户端连接中转平台": "Connect to the relay platform as a TCP client",
      按传输模式选择报文解析协议: "Select the message parsing protocol by transport mode",
      等待终端上报: "Waiting for terminal report",
      等待接入: "Waiting for connection",
      "终端已接入 · 自动识别": "Terminal connected · auto-detected",
      "终端上报首条报文后自动填入地址；1 分钟未上报将自动清除。":
        "The terminal address is filled in after its first message and cleared after 1 minute without reports.",
      "终端上报的报文自动识别地址，1 分钟未上报将自动置为未连接。":
        "Terminal addresses are auto-detected from reported messages; after 1 minute without reports the terminal is marked disconnected.",

      // 协议下拉（协议代号与版本保持原样）
      "不解析（原始报文）": "No parsing (raw message)",
      "EWin TA200 扩展协议": "EWin TA200 Extension Protocol",
      "博实结 2929（UDP）": "BSJ 2929 (UDP)",
      "TCP/UDP 数据中转工具 · 平台与终端之间的双向透明转发":
        "TCP/UDP Data Relay Tool · Bidirectional transparent forwarding between platform and terminal",

      // 解析说明长文案（协议代号 0xNN / JT/T 保持原样）
      "UDP 协议：解析 29 29 包头、主信令、伪 IP 与 BCD 编码的位置数据。":
        "UDP protocol: parses the 29 29 header, main signaling, pseudo IP, and BCD-encoded location data.",
      "基于 JT/T 808-2013 的扩展协议，支持录音指令与扩展 0x0200 字段。":
        "An extension protocol based on JT/T 808-2013, supporting recording commands and extended 0x0200 fields.",
      "支持消息头、转义还原、校验及 0x0200 位置信息等常用消息体。":
        "Supports common message bodies including headers, escape restoration, checksum, and 0x0200 location info.",
      "支持 0x9101 / 0x9102 / 0x9201 音视频信令解析。":
        "Supports parsing of 0x9101 / 0x9102 / 0x9201 audio/video signaling.",
      "选择一种协议后，数据区每行右侧会出现解析图标，点击可查看详细解析。":
        "After choosing a protocol, a parse icon appears at the right of each data row; click it for detailed parsing.",
      "切换后数据区会立即按新协议重新解析当前报文，报文行尾显示解析图标；选择「不解析」时不显示。":
        'After switching, the data area immediately re-parses the current messages with the new protocol and shows a parse icon at the end of each row; hidden when "No parsing" is selected.',

      // 手动发送
      发送格式: "Send Format",
      切换后同时作用于平台与终端输入框:
        "Applies to both platform and terminal inputs after switching",
      "HEX 报文，例如：5F 8D 52 B6": "HEX message, e.g. 5F 8D 52 B6",
      "HEX 报文，例如：5F8D52B6": "HEX message, e.g. 5F8D52B6",
      "发送格式已切换为 ASCII": "Send format switched to ASCII",
      "发送格式已切换为 HEX": "Send format switched to HEX",
      "HEX 格式错误：长度必须为偶数": "Invalid HEX: even number of hex digits required",
      "HEX 格式错误：含非法字符": "Invalid HEX: illegal character",
      报文草稿: "Message Draft",
      "报文草稿（可选）": "Message Draft (optional)",
      发送至平台: "Send to Platform",
      发送至终端: "Send to Terminal",
      填入平台: "Fill Platform",
      填入终端: "Fill Terminal",
      "发送 1": "Send 1",
      "发送 2": "Send 2",
      十六进制: "Hexadecimal",
      切换发送区域: "Switch Send Area",
      "不直接发送，避免误发": "Does not send directly, avoiding accidental sends",
      长报文可先写入: "Long messages can be written into",
      可切换为: "can be switched to",
      两个目标各有独立报文输入框: "Each target has its own message input box",
      "两个目标各自保留报文，不会互相覆盖。TCP 发往已接入终端；UDP 发往所配置的终端 IP / 端口。":
        "Each target keeps its own message without overwriting the other. TCP sends to the connected terminal; UDP sends to the configured terminal IP / port.",
      "平台 / 终端各自保留内容，互不覆盖；大草稿区可一键填入任一目标但不直接发送":
        "Platform / terminal each keep their own content without overwriting; the large draft area can fill either target with one click but does not send directly",
      "长报文或临时内容，可一键填入任一目标":
        "Long or temporary content can be filled into either target with one click",
      "勾选目标后发送 UTF-8 文本；未勾选或内容为空会给出提示":
        "Check a target to send UTF-8 text; a hint appears if none is checked or the content is empty",

      // 数据区 / 工具栏
      清空显示区: "Clear Display",
      清空历史: "Clear History",
      清空日志: "Clear Log",
      十六进制显示: "Hexadecimal Display",
      解析图标: "Parse Icon",
      复制图标: "Copy Icon",
      滚动: "Scroll",
      "搜索报文或 RR / LR": "Search messages or RR / LR",
      灰色的: "gray",
      "两端都连接后，平台与终端之间的报文即双向透传。":
        "Once both ends are connected, messages between platform and terminal are forwarded bidirectionally.",
      "双向透传中 · 平台与终端均已连接":
        "Bidirectional forwarding · platform and terminal both connected",
      "点击解析图标打开浮动面板，分「帧信息 / 业务字段」两段展示消息名称、校验结果、原始报文与关键字段。":
        'Click the parse icon to open a floating panel showing message name, checksum result, raw message, and key fields in two sections: "Frame Info / Business Fields".',
      "在数据区工具栏勾选「十六进制显示」，切换即时生效，不影响已接收的原始数据。":
        'Check "Hexadecimal display" in the data area toolbar; the change takes effect immediately without affecting already received raw data.',
      "只清显示区不影响连接；": "Clearing the display does not affect connections;",

      // 状态栏连接态 / 徽标
      已连接: "Connected",
      未连接: "Not Connected",
      等待连接: "Waiting for Connection",
      未开启监听: "Not Listening",
      监听中: "Listening",
      "监听中 · 双向透传中": "Listening · Bidirectional Forwarding",
      "监听中 · 等待报文": "Listening · Waiting for Messages",
      转发中: "Forwarding",
      平台已连接: "Platform Connected",
      平台未连接: "Platform Not Connected",
      两端均未连接: "Neither End Connected",
      仅一端连接: "Only One End Connected",
      平台与终端均已连接: "Platform and Terminal Both Connected",
      双向透传: "Bidirectional Forwarding",
      "双向转发中 ·": "Bidirectional Forwarding ·",
      基于连接态判定: "Based on Connection Status",
      仅本地显示: "Local Display Only",
      仅显示不转发: "Display Only, No Forwarding",
      当前未运行: "Not Currently Running",
      "已停止 · 未建立转发链路": "Stopped · No Forwarding Link",
      "已停止 · 未开启监听": "Stopped · Not Listening",
      监听: "Listen",
      连接: "Connect",
      断开: "Disconnect",
      服务器: "Server",
      "服务器 IP": "Server IP",
      开始监听: "Start Listening",
      停止监听: "Stop Listening",
      连接服务器: "Connect Server",
      断开服务器: "Disconnect Server",
      启动转发: "Start Forwarding",
      停止转发: "Stop Forwarding",

      // 状态栏两段具体消息（§6.3，含 {param} 插值）
      "平台 {ip}:{port} 已配置.": "Platform {ip}:{port} configured.",
      "UDP 服务已开启，终端 {ip}:{port} 已上报.":
        "UDP service started; terminal {ip}:{port} reported.",
      "等待终端上报.": "Waiting for terminal report.",
      终端已上报: "Terminal reported",
      等待上报: "Waiting for report",
      未配置: "Not configured",
      "服务器 {ip}:{port} 套接字连接已经连接.": "Server {ip}:{port} socket connected.",
      "服务器 {ip} 已经断开，套接字连接已经关闭.":
        "Server {ip} disconnected; socket connection closed.",
      "客户端套接字连接成功，可以发送数据至目标服务器.":
        "Client socket connected; you can send data to the target server.",
      "UDP 服务已开启，终端 {ip}:{port} 就绪.": "UDP service started; terminal {ip}:{port} ready.",
      "客户端套接字连接已经关闭.": "Client socket connection closed.",
      "UDP 服务已开启，": "UDP service started, ",
      "UDP 监听已停止.": "UDP listening stopped.",
      UDP关闭: "UDP Closed",
      UDP开启: "UDP Enabled",
      "套接字连接已经连接.": "socket connected.",
      "已经断开，套接字连接已经关闭.": "disconnected; socket connection closed.",
      "平台地址未生效.": "Platform address not effective.",
      "等待上报.": "Waiting for report.",
      "已配置.": "Configured.",

      // ---- toast / 高频动态文案（sink/walker/tr）含插值 ----
      "已加载 {n} 条": "Loaded {n} items",
      "已复制原始报文（{n} 字节）": "Copied raw message ({n} bytes)",
      "{label} 已开启": "{label} enabled",
      "界面语言已设为 {name}": "Interface language set to {name}",
      界面语言已设为: "Interface language set to",
      "任务参数已导出到 usopp-config.txt": "Task parameters exported to usopp-config.txt",
      任务名称不能为空: "Task name cannot be empty",
      "任务已重命名为「": 'Task renamed to "',
      任务栏宽度已复位: "Taskbar width reset",
      保存失败: "Save failed",
      发送内容不能为空: "Message content cannot be empty",
      发送历史已清空: "Send history cleared",
      "复制失败，请手动选择报文": "Copy failed; please select the message manually",
      "已保存为 JSON 文件": "Saved as JSON file",
      "已保存为 JSON 文件（演示）": "Saved as JSON file (demo)",
      "已关闭协议解析，显示原始报文": "Protocol parsing disabled; showing raw messages",
      已切换协议为: "Protocol switched to",
      "，点击报文解析图标查看详情": ", click the parse icon for details",
      "已删除任务「": 'Task "',
      "」已删除": '" deleted',
      已导出: "Exported",
      已开启: "Enabled",
      "已开启自动滚动（已滚动到最底部）": "Auto-scroll enabled (scrolled to the bottom)",
      "已关闭自动滚动（": "Auto-scroll disabled (",
      "已开始监听，等待接入": "Started listening, waiting for connection",
      "已复制原始报文（": "Copied raw message (",
      已断开平台连接: "Platform connection disconnected",
      已新建: "Created",
      "已是最新版本 v__USOPP_VERSION__": "Already the latest version v__USOPP_VERSION__",
      已更新: "Updated",
      已连接平台: "Connected to platform",
      已配置: "Configured",
      已上报: "Reported",
      已接入: "Connected",
      已停止监听: "Listening stopped",
      已停止转发: "Forwarding stopped",
      已启动转发: "Forwarding started",
      已开启监听: "Listening enabled",
      已发送至: "Sent to",
      已关闭: "Closed",
      展示模式已切换为: "Display mode switched to",
      "当前任务显示区已清空，不影响连接": "Current task display cleared; connections unaffected",
      草稿已填入: "Draft filled in",
      模拟数据已关闭: "Simulated data disabled",
      模拟数据已开启: "Simulated data enabled",
      检测更新失败: "Update check failed",
      "检测更新失败：": "Update check failed: ",
      "检测中…": "Checking…",
      "检测完成：": "Check complete: ",
      检测更新: "Check for Updates",
      "正在检测更新…": "Checking for updates…",
      // ---- 自动更新确认浮层（src/autoUpdate.ts 运行时注入，中文原文即 key）----
      发现新版本: "New version available",
      新版本: "New version",
      更新说明: "Release notes",
      立即更新: "Update now",
      稍后: "Later",
      重试: "Retry",
      "正在下载更新…": "Downloading update…",
      "正在更新…": "Updating…",
      正在更新: "Updating",
      更新失败: "Update failed",
      "更新失败：": "Update failed: ",
      安装完成: "Installed",
      "安装完成，即将重启…": "Installation complete, restarting…",
      "安装完成（演示模式，不会重启）": "Installation complete (demo mode, no restart)",
      已是最新版本: "Already the latest version",
      暂无更新说明: "No release notes available",
      "未发现可安装的更新，请重新检查": "No installable update found, please check again",
      未知错误: "Unknown error",
      立即下载并安装更新: "Download and install the update now",
      稍后再提醒: "Remind me later",
      "演示模式：这是浏览器预览下的模拟更新，不会真实下载或安装。":
        "Demo mode: this is a simulated update in browser preview; nothing is downloaded or installed.",
      更新源: "Update source",
      "从 CNB 或 GitHub 获取更新清单，默认 CNB":
        "Fetch the update manifest from CNB or GitHub (CNB by default)",
      CNB: "CNB",
      GitHub: "GitHub",
      设置已恢复默认值: "Settings restored to defaults",
      所有任务的发送历史已清空: "Send history of all tasks cleared",
      "所有任务的数据区已清空，连接不受影响":
        "Data areas of all tasks cleared; connections unaffected",
      请先填写报文草稿: "Please fill in the message draft first",
      "未勾选「发送至平台」，无法发送": '"Send to Platform" is not checked; cannot send',
      "未勾选「发送至终端」，无法发送": '"Send to Terminal" is not checked; cannot send',
      检测是否有新版本: "Check for a new version",
      新任务: "New Task",

      // 数据区空态
      "暂无数据。启动转发后，收发报文与连接事件将实时显示在这里。":
        "No data yet. After forwarding starts, messages and connection events will appear here in real time.",
      暂无发送记录: "No send history",
      "暂无发送记录，前往「手动发送」试一条报文。":
        'No send history. Go to "Manual Send" to try a message.',
      收发报文: "Messages",

      // ---- 解析弹窗结构标签（外层标签全翻；专业字段 fallback 中文）----
      帧信息: "Frame Info",
      业务字段: "Business Fields",
      原始长度: "Raw Length",
      原始报文: "Raw Message",
      方向: "Direction",
      时间: "Time",
      校验结果: "Checksum Result",
      报文头: "Message Header",
      "消息 ID": "Message ID",
      消息体: "Message Body",
      "消息体 HEX": "Message Body HEX",
      消息体长度: "Message Body Length",
      流水号: "Sequence Number",
      应答流水号: "Reply Sequence No.",
      "应答 ID": "Reply ID",
      应答结果: "Reply Result",
      校验码: "Checksum",
      包序号: "Packet No.",
      当前包序号: "Current Packet No.",
      总包个数: "Total Packets",
      分包: "Fragment",
      属性位: "Attribute Bits",
      "版本标识 bit14": "Version Flag bit14",
      "起始 / 结束符": "Start / End Delimiter",
      校验: "Checksum",
      数据截断: "Data Truncated",
      扩展数据截断: "Extended Data Truncated",
      该报文暂无可解析内容: "No parsable content in this message",
      项目: "Item",
      当前值: "Current Value",
      内容: "Content",
      目标: "Target",
      值: "Value",
      错误: "Error",
      成功: "Success",
      失败: "Failure",
      通过: "Pass",
      不符: "Mismatch",
      不支持: "Unsupported",
      未知: "Unknown",
      无: "None",
      是: "Yes",
      否: "No",
      正常: "Normal",
      保留: "Reserved",

      // ---- 属性（title / placeholder / aria-label）----
      "例如：现场 A 通道": "E.g.: Field A Channel",
      删除当前任务: "Delete Current Task",
      功能导航: "Feature Navigation",
      "发往平台的报文，例如：AT+READ?": "Message sent to the platform, e.g.: AT+READ?",
      "发往终端的报文，例如：SERVER,1,TEST.COM,7561":
        "Message sent to the terminal, e.g.: SERVER,1,TEST.COM,7561",
      导出报文日志: "Export Message Log",
      开启后显示模拟报文与图表数据: "When on, shows simulated messages and chart data",
      重命名当前任务: "Rename Current Task",
      "默认开启；向上滚动报文区会自动关闭":
        "On by default; scrolling up in the message area turns it off automatically",

      // ---- 使用帮助 / 布局映射（静态说明文案）----
      "Usopp 使用说明": "Usopp User Guide",
      "Usopp 原型中的对应": "Counterpart in the Usopp Prototype",
      "参考布局 → Usopp 映射": "Reference Layout → Usopp Mapping",
      设计意图: "Design Intent",
      "设计 Token": "Design Tokens",
      "UI 原型": "UI Prototype",
      "主强调色 · 按钮/激活态": "Primary accent · buttons/active state",
      "次级表面 · 导航/表头": "Secondary surface · navigation/header",
      "描边 · 卡片/分隔线": "Stroke · cards/dividers",
      "正文 · 对比度 > 4.5:1": "Body text · contrast > 4.5:1",
      "Activity 2×2 图表": "Activity 2×2 Chart",
      "RR 蓝色、LR 红色的方向配色": "Direction colors: RR blue, LR red",
      "LR 数据系列 · 与 RR 蓝色区分": "LR data series · distinct from RR blue",
      "控制台方向标签与图例改为 RR 蓝 / LR 红，和参考图一致":
        "Console direction labels and legend changed to RR blue / LR red to match the reference",
      "保留四栏大数字节奏，换成中转业务指标":
        "Keeps the four large-number columns, replaced with relay metrics",
      "运行时间 / 报文数 / 转发流量 / 连接状态":
        "Uptime / messages / forwarded traffic / connection status",
      "报文速率 / 连接数 / 累计流量 / 网络吞吐":
        "Message rate / connections / total traffic / network throughput",
      "成功 · 运行中/已连接": "Success · Running/Connected",
      "警告 · 超时/异常": "Warning · timeout/error",
      "LR 终端→平台": "LR Terminal→Platform",
      "RR 平台→终端": "RR Platform→Terminal",
      "终端 → 平台 · 灰色为连接事件": "Terminal → Platform · gray indicates connection events",
      "0 条 · 0 B": "0 items · 0 B",
      "2 个运行中": "2 Running",
      "当前任务：现场 A 通道": "Current Task: Field A Channel",
      "现场 A 通道": "Field A Channel",
      截图中的位置: "Position in the Screenshot",
      参考图中的细节: "Details in the Reference Image",
      与功能参考图对照后的补强: "Enhancements After Comparing with the Functional Reference",
      "把原有纵向堆叠改为平级视图，减少滚动":
        "Changed the original vertical stacking to a flat view to reduce scrolling",
      状态栏两段具体消息: "Two Detailed Status Bar Messages",
      "分别给出平台侧与客户端侧的套接字连接消息，不再是笼统的「已连接」":
        'Shows separate socket messages for the platform and client sides instead of a generic "Connected"',
      同时给出平台侧与客户端侧的套接字消息:
        "Shows socket messages for both platform and client sides",
      静态监控改为随转发实时更新的活动视图:
        "Static monitoring changed to an active view that updates live with forwarding",
      多个任务: "Multiple Tasks",
      "每个任务独立承载一个中转实例，配置互不影响":
        "Each task holds one independent relay instance; configurations do not affect each other",
      "可新建多个标签，每个标签只承载一个实例，配置与运行状态互相隔离。":
        "You can create multiple tabs, each holding one isolated instance with its own config and runtime state.",
      "多标签实例的快速定位，状态点一眼可辨":
        "Quickly locate multi-tab instances; status dots are easy to tell apart",
      "按「运行中 / 已停止」分组的中转任务树 + 关键字筛选":
        'Relay task tree grouped by "Running / Stopped" + keyword filter',
      "分组；点分组标题可折叠，顶部输入框可按名称、地址、协议筛选。":
        "Grouped; click a group title to collapse, and use the top input to filter by name, address, or protocol.",
      "最小窗口 800×600：任务栏收至 220px、顶部标签紧凑排布、指标改为 2×2，弹窗高度限 88vh 并可滚动。":
        "Minimum window 800×600: taskbar shrinks to 220px, top tabs are compact, metrics become 2×2, modal height capped at 88vh and scrollable.",
      "报文历史不设条数上限；数据区采用虚拟滚动，仅渲染视口附近的报文，向上滚动可查看任意早先报文；新报文每秒统一刷新一次，计数器显示当前筛选结果条数。":
        "There is no cap on message history. The data area uses virtual scrolling and renders only rows near the viewport; scroll up to view any earlier messages. New messages refresh once per second, and the counter shows the number of currently filtered results.",
      "基于 Tauri v2 + Vue 3 + Vite+，单实例单窗口":
        "Built on Tauri v2 + Vue 3 + Vite+, single instance, single window",
      "配置页补「保存参数」按钮；TCP / UDP 均可在配置页直接开始或停止监听":
        'Added a "Save Parameters" button on the config page; TCP / UDP can start or stop listening directly there',
      平台连接与终端监听相互独立: "Platform connection and terminal listening are independent",
      "连接态文案 + 平台/终端连接徽标 + 时钟":
        "Connection status text + platform/terminal badges + clock",
      "顶部 Status / Console 等标签": "Top tabs such as Status / Console",
      底部状态栏: "Bottom Status Bar",
      右侧内容区: "Right Content Area",
      "左侧连接树 + Filter": "Left Connection Tree + Filter",
      左侧任务树按: "Left Task Tree by",

      // 帮助正文（静态问答）
      "① 快速开始：TCP 转发": "① Quick start: TCP forwarding",
      "② UDP 转发": "② UDP forwarding",
      "③ 看懂实时数据": "③ Understanding live data",
      "④ 手动发送报文": "④ Manually sending messages",
      "⑤ 多任务与参数": "⑤ Multiple tasks and parameters",
      在: "In ",
      填写: "Fill in",
      "（URL 可选），点击": "(URL optional), click",
      "，再用「填入平台 / 填入终端」放入目标框，不会直接发出。":
        ', then use "Fill Platform / Fill Terminal" to put it into the target box; it will not be sent directly.',
      "，在「发送至平台」与「发送至终端」两个输入框分别填写内容，互不覆盖。":
        ', fill in the "Send to Platform" and "Send to Terminal" boxes separately; each target keeps its own content without overwriting the other.',
      "鼠标移入报文行，末尾会出现": "Hover over a message row and a ... appears at the end",
      "，点击": ", click",
      "：点击解析图标打开浮动面板查看详细解析，点击复制图标复制该条原始报文。":
        ": click the parse icon to open the floating panel for detailed parsing, or the copy icon to copy the raw message.",
      "十六进制和文本如何选择？": "How to choose between hexadecimal and text?",
      "：绑定本地端口，本地收到的终端报文转发到平台，平台回包按终端地址转发回去；状态灯显示监听中。":
        ": binds a local port, forwards terminal messages received locally to the platform, and forwards platform replies back to the terminal address; the status light shows Listening.",
      "端口被占用怎么办？": "What if the port is in use?",
      "停止监听或关闭占用该端口的程序后再启动。":
        "Stop listening or close the program using the port, then start again.",
      "释放端口，或关闭该任务标签。": "Release the port, or close that task tab.",
      "连不上平台？": "Cannot connect to the platform?",
      "核对平台 IP/域名与端口、URL 是否填写正确，检查对端服务是否启动以及防火墙是否放行。":
        "Check that the platform IP/domain, port, and URL are correct, and that the peer service is running and the firewall allows traffic.",
      "链路正常但看不到数据？": "Link is fine but no data?",
      "确认平台连接与终端监听均已启动、终端已接入，并检查数据区搜索框是否残留了过滤关键字。":
        "Make sure both the platform connection and terminal listening are started and the terminal is connected, and check that no filter keyword remains in the data area search box.",
      "起一个易识别的名称，便于在多任务之间快速定位。名称只影响显示，不改变连接参数。":
        "Pick an easy-to-recognize name for quick identification among tasks. The name only affects display, not connection parameters.",
      "删除后将移除任务及其配置、报文和发送历史，此操作不可撤销。":
        "Deleting removes the task with its configuration, messages, and send history. This cannot be undone.",
      "概览页标题区可重命名，右上角「删除」需确认，会同时移除该任务的报文与历史。":
        'The overview title can be renamed; "Delete" in the upper right asks for confirmation and also removes the task\'s messages and history.',
      每次发送都会进入: "Every send goes into",
      "按时间倒序；哪些内容真正发出了一目了然": "Newest first; it is clear what was actually sent",
      "格式；搜索框支持按内容或 RR / LR 过滤。":
        "format; the search box supports filtering by content or RR / LR.",
      "，按时间倒序排列。": ", sorted newest first.",
      "（平台 / LR）或": "(Platform / LR) or",
      "（终端 / RR）；内容为空会给出明确提示。":
        "(Terminal / RR); a clear hint appears when the content is empty.",
      "，可单独连接或断开；两端都在线时才开始转发。":
        ", can be connected or disconnected independently; forwarding starts only when both ends are online.",
      打开设置: "Open Settings",
      打开帮助: "Open Help",
      "「打开设置」已实现，立即生效；其余快捷键为原型演示项，当前窗口内可直接点击对应功能完成同样操作。":
        '"Open Settings" is implemented and takes effect immediately; the other shortcuts are prototype demos—you can click the corresponding function in this window to do the same.',
      "开启右上角「模拟数据」即可查看演示任务":
        'Turn on "Simulated Data" in the upper right to view demo tasks',
      调试完成后点: "After debugging, click",
      "本设置窗口为交互原型：控件可操作，但除标注项外不会写入真实系统配置。":
        "This settings window is an interactive prototype: controls work, but except for marked items they do not write real system configuration.",
      原型中的处理: "Handling in the Prototype",
      与: "and",
      点击: "Click",
      点击左侧: "Click the left",
      进入: "Enter",
      或顶部: "or the top",
      可新建多个标签: "You can create multiple tabs",
      点击解析图标: "Click the parse icon",
      "等待终端/设备接入。": "Waiting for terminal/device connection.",
      保存参数: "Save Parameters",
      保存参数设置: "Save Parameter Settings",
      删除: "Delete",
      取消: "Cancel",
      更新: "Update",
      状态栏: "Status Bar",
      点击左侧设置: "Click Settings on the left",
      当用户: "When the user",

      // 数据说明
      "记录连接、断开、监听等动作，带地址和结果，不计入报文字节。":
        "Records actions such as connect, disconnect, and listen, with address and result, not counted as message bytes.",
      "会把当前任务全部事件（含连接事件）保存为 log。":
        "Saves all events of the current task (including connection events) as a log.",
      "会把当前任务导出为 JSON 文件，并在系统对话框中由你选择保存位置与文件名。":
        "Exports the current task as a JSON file and lets you choose the location and filename in a system dialog.",
      "新增系统事件行，灰色标识、带地址与动作，不计入报文字节；导出日志同样包含":
        "Added system event rows, shown in gray with address and action, not counted as message bytes; exported logs include them too",
      "本任务累计，未截断": "Cumulative for this task, not truncated",
      "事件流不含内存字段，后端也无系统指标命令。":
        "The event stream contains no memory fields, and the backend has no system metrics command.",

      // 语言名称（按设计 §5.1 <option> 语言名不翻译，但静态出现时给中性译法）
      "这是一份纯前端交互稿，不改动 usopp 现有源码。可尝试：筛选任务、切换视图与任务、启停转发观察图表和状态变化、\n        勾选十六进制显示、手动发送报文、清空与导出日志。点击「新建任务」可验证多实例树。":
        'This is a front-end-only interactive mockup; it does not change the existing usopp source. Try filtering tasks, switching views and tasks, and starting/stopping forwarding to watch the charts and status change.\n        Check hexadecimal display, send a message manually, and clear/export logs. Click "New Task" to verify the multi-instance tree.',
      "Usopp 在平台服务器与终端/设备之间做双向透明转发。每个任务独立运行一个 TCP 或 UDP 实例；\n        左侧任务树负责组织任务，顶部标签负责查看状态、报文、配置与发送记录。":
        "Usopp performs bidirectional transparent forwarding between the platform server and the terminal/device. Each task runs an independent TCP or UDP instance;\n        the task tree on the left organizes tasks, and the tabs on top let you view status, messages, configuration, and send history.",
      "808 系列解析消息头、转义还原、校验与 0x0200 位置信息；1078 解析 0x9101 / 0x9102 音视频信令；TA200 解析录音相关指令与 0x0F02 假关机心跳电量；2929 按 UDP 包头与 BCD 位置数据解析。":
        "The 808 family parses message headers, escape restoration, checksums, and 0x0200 location info; 1078 parses 0x9101 / 0x9102 audio/video signaling; TA200 parses recording-related commands and the 0x0F02 fake-shutdown heartbeat battery level; 2929 parses by UDP header and BCD location data.",
      "这是一份可交互原型：上面的按钮、输入框与任务树均可点击，操作会即时反馈在界面上。\n        右上角「模拟数据」默认开启，关闭后演示任务与报文会隐藏；生产构建不显示该开关。":
        'This is an interactive prototype: the buttons, inputs, and task tree above are all clickable, and actions are reflected in the UI immediately.\n        "Simulated Data" in the upper right is on by default; turning it off hides demo tasks and messages. Production builds do not show this toggle.',
      简体中文: "Simplified Chinese",
      "Usopp · 布局重设计交互原型": "Usopp · Layout Redesign Interactive Prototype",
      模拟数据: "Simulated Data",
      "TCP · 平台 10.0.12.30:9000 → 本地 :9100": "TCP · Platform 10.0.12.30:9000 → Local :9100",
      活动: "Activity",
      连接详情: "Connection Details",
      清空: "Clear",
      导出: "Export",
      "平台 → 终端 ·": "Platform → Terminal ·",
      报文解析: "Message Parsing",
      报文发送: "Message Sending",
      "终端 → 平台 ·": "Terminal → Platform ·",
      "最近发送（当前任务）": "Recently Sent (Current Task)",
      布局映射与设计规范: "Layout Mapping and Design Guidelines",
      "概览 / 实时数据 / 转发配置 / 手动发送 / 发送历史":
        "Overview / Live Data / Forwarding Config / Manual Send / Send History",
      "正文 · 对比度 &gt; 4.5:1": "Body text · contrast > 4.5:1",
      "报文控制台 · 沿用现有深色": "Message Console · Keeps the Existing Dark Theme",
      排版与栅格: "Layout and Grid",
      "v__USOPP_VERSION__ · TCP/UDP 数据中转工具": "v__USOPP_VERSION__ · TCP/UDP Data Relay Tool",
      "→ 选择 TCP，任务会出现在「已停止」分组。": '→ Select TCP; the task appears under "Stopped".',
      "：填写": ": fill in",
      "断开服务器 / 停止监听": "Disconnect Server / Stop Listening",
      "新建 UDP 任务，在": "New UDP task, in",
      "中填写平台 IP/端口、本地端口；": ", enter the platform IP/port and local port; ",
      "由终端上报自动回填，只读显示，1 分钟未上报自动清除。":
        "is filled in automatically from the first terminal report, shown read-only, and cleared after 1 minute without a report.",
      "后端口立即释放，状态灯回到「未开启监听」，底部状态栏显示「已停止 · 未开启监听」。":
        'Afterwards the port is released immediately, the status light returns to "Not Listening", and the bottom status bar shows "Stopped · Not Listening".',
      "平台 → 终端；": "Platform → Terminal;",
      "终端 → 平台。时间戳精确到毫秒。":
        "Terminal → Platform. Timestamps are precise to the millisecond.",
      勾选: "Check",
      协议实时解析: "Live Protocol Parsing",
      "转发配置 → 转发与解析": "Forwarding Config → Forwarding & Parsing",
      按: "by",
      "⑥ 窗口与语言": "⑥ Window and Language",
      "按 Cmd + ,（Windows / Linux 为 Ctrl + ,）打开设置；设置 → 通用 → 语言可切换简体中文、繁体中文与 English，立即生效。":
        "Press Cmd + , (Ctrl + , on Windows / Linux) to open Settings; in Settings → General → Language, switch between Simplified Chinese, Traditional Chinese, and English, effective immediately.",
      "首次关闭窗口可选择最小化到托盘或退出（之后按选择执行）；隐藏后点击托盘图标或托盘菜单「显示窗口」可重新唤起，菜单「退出」直接退出应用。":
        'On first close, choose Minimize to Tray or Quit (later closes follow that choice); while hidden, click the tray icon or choose "Show / Hide Window" from the tray menu to restore, and "Quit" exits the app.',
      常见问题: "FAQ",
      通用: "General",
      快捷键: "Shortcuts",
      数据管理: "Data Management",
      "选择应用显示语言，立即生效": "Select the display language; changes take effect immediately",
      转发默认: "Forwarding Defaults",
      链路异常断开后自动尝试恢复连接:
        "Automatically attempt to reconnect after an abnormal link disconnect",
      已实现: "Implemented",
      "Usopp v__USOPP_VERSION__ · 已是最新版本": "Usopp v__USOPP_VERSION__ · Up to date",
      恢复默认: "Restore Defaults",
      "当前已是最新版本 v__USOPP_VERSION__": "Already the latest version v__USOPP_VERSION__",
      保存名称: "Save Name",
      设计说明: "Design Notes",
      繁體中文: "Traditional Chinese",

      // ---- i18n 审计补齐 P1/P2：源码链接、关闭询问弹窗、帮助协议段、排版说明、配置页标签、窗口按钮 ----
      "源码 · CNB": "Source · CNB",
      "源码 · GitHub": "Source · GitHub",
      "Usopp v__USOPP_VERSION__ · 检查更新请前往「更新」页":
        "Usopp v__USOPP_VERSION__ · Check for updates in the Update page",
      "关闭 Usopp": "Close Usopp",
      "关闭窗口后希望 Usopp 如何处理？": "How should Usopp handle closing the window?",
      "最小化到托盘（后台运行）": "Minimize to tray (run in background)",
      "关闭#按钮": "Close",
      "中选择协议：TCP 任务可选 JT/T 808-2011 / 2013 / 2019、JT/T 1078-2016、EWin TA200 扩展；UDP 任务可选博实结 2929；两者均可选择不解析。":
        ", select protocol: TCP tasks can choose JT/T 808-2011 / 2013 / 2019, JT/T 1078-2016, EWin TA200 extension; UDP tasks can choose BSJ 2929; both can choose no parsing.",
      "正文 14px / 标签 12px / 数值 25px；图标栏 56px，任务栏 288px（可拖动 200–360px，双击复位），圆角 10px；\n        页面内边距 20–24px，卡片间距 16px。字体：-apple-system / PingFang SC；报文区等宽字体。":
        "Body 14px / labels 12px / values 25px; icon bar 56px, task bar 288px (draggable 200–360px, double-click to reset), radius 10px;\n        Page padding 20–24px, card gap 16px. Font: -apple-system / PingFang SC; monospace for message area.",
      与平台连接: "Connect to Platform",
      与终端连接: "Connect to Terminal",
      转发与解析: "Forwarding & Parsing",
      动态接入: "Dynamic ingress",
      转发模式: "Forward Mode",
      生效中: "Active",
      接收超时提示: "Receive timeout notice",
      最小化窗口: "Minimize window",
      最大化窗口: "Maximize window",
      还原窗口: "Restore window",
      关闭窗口: "Close window",
      // ---- 图表单位 / 空态：unit 含前导空格（数值拼接用），key 必须逐字含该空格 ----
      " 条/s": " msg/s",
      " 个": " conns",
      " MB": " MB",
      转发内存: "Forwarding Memory",
      "暂无数据源 / 未采集": "No data source / Not collected",

      // ---- 补齐：后端 relay://status / relay://error 消息（前端按 message 原文查表）----
      "服务器端 … 已经断开": "Server … disconnected",
      "平台连接异常，读取失败": "Platform connection error; read failed",
      "已开始监听，等待终端接入": "Listening started; waiting for terminal connection",
      终端连接已由新接入替换: "Terminal connection replaced by a new one",
      "终端已接入，开始双向透传": "Terminal connected; bidirectional forwarding started",
      "终端已接入，等待平台连接": "Terminal connected; waiting for platform connection",
      "终端连接已断开，等待重新接入": "Terminal disconnected; waiting for reconnection",
      "终端连接异常，读取失败": "Terminal connection error; read failed",
      终端已接入: "Terminal connected",
      "服务器套接字连接已经关闭.": "Server socket connection closed.",
      "中转实例已停止，端口已释放": "Relay instance stopped; port released",
      "UDP 已开启，等待终端上报": "UDP started; waiting for terminal report",
      "UDP 接收失败": "UDP receive failed",
      "UDP 转发失败": "UDP forwarding failed",
      "终端超时未上报，已断开": "Terminal timed out without a report; disconnected",
      "UDP关闭.": "UDP closed.",
      双向透传中: "Bidirectional forwarding",
      "报文 {size} 字节超过上限 {limit} 字节（已完整保留，未截断）":
        "Message of {size} bytes exceeds the {limit}-byte limit (retained in full, not truncated)",
      "报文 {size} 字节超过接收上限 {limit} 字节（已完整保留，未截断）":
        "Message of {size} bytes exceeds the receive limit of {limit} bytes (retained in full, not truncated)",
      "本地监听端口 {port} 已被占用": "Local listen port {port} is already in use",
      "本地监听端口 {port} 绑定失败: {err}": "Failed to bind local listen port {port}: {err}",
      "本地监听端口不能为 0": "Local listen port cannot be 0",
      "UDP 接收失败: {err}": "UDP receive failed: {err}",
      "UDP 转发失败: {err}": "UDP forwarding failed: {err}",
      "写入平台失败: {err}": "Failed to write to platform: {err}",
      "写入终端失败: {err}": "Failed to write to terminal: {err}",
      "平台读取失败: {err}": "Failed to read from platform: {err}",
      "终端读取失败: {err}": "Failed to read from terminal: {err}",
      "监听终端失败: {err}": "Failed to listen for terminal: {err}",
      用户主动断开平台连接: "User disconnected the platform connection",
      用户主动关闭本地监听: "User stopped the local listener",
      "{reason} · 另有 {count} 次同类事件被抑制":
        "{reason} · {count} more similar events suppressed",

      // ---- 补齐：结果列/状态标签（#语境 消歧，避免把状态译成动词）----
      "异常#结果": "Error",
      "断开#结果": "Disconnected",
      "关闭#结果": "Closed",
      "监听#结果": "Listening",
      "连接#结果": "Connected",
      "运行#结果": "Running",
      状态更新: "Status Update",
      异常: "Error",
      运行: "Running",
      停止: "Stop",

      // ---- 补齐：RelayError / ApiResponse 用户可见错误 ----
      "端口已被占用，请更换端口": "Port is already in use; please choose another port",
      "平台未连接，无法发送": "Platform not connected; cannot send",
      "终端未连接或未配置终端地址，无法发送":
        "Terminal not connected or terminal address not configured; cannot send",
      "实例已在运行，请勿重复启动": "Instance is already running; do not start it again",
      "参数无效: {detail}": "Invalid parameter: {detail}",
      "输入输出错误: {detail}": "I/O error: {detail}",
      "连接平台失败: {detail}": "Failed to connect to platform: {detail}",
      已取消导出: "Export cancelled",
      不支持的源码地址: "Unsupported source URL",
      "打开浏览器失败: {err}": "Failed to open browser: {err}",
      更新端点不可用: "Update endpoint unavailable",
      "设置开机自启失败：{err}": "Failed to enable launch at login: {err}",
      "读取开机自启状态失败：{err}": "Failed to read launch-at-login status: {err}",
      系统不支持开机自启: "Launch at login is not supported on this system",
      运行时记录器不可用: "Runtime recorder unavailable",
      中转实例管理器不可用: "Relay instance manager unavailable",
      "最终选择只能是 tray 或 exit": "The final choice must be 'tray' or 'exit'",

      // ---- 补齐：桥接层通知/错误 + 控制台 UI ----
      "设置保存失败，请检查本机配置是否可写":
        "Failed to save settings; check whether the local config is writable",
      "设置已恢复默认值，但保存失败，请检查本机配置":
        "Settings restored to defaults, but saving failed; check the local config",
      "已保存为 JSON 文件：{path}": "Saved as JSON file: {path}",
      "操作失败，请检查当前任务状态": "Operation failed; check the current task status",
      "任务不存在，无法导出配置": "Task not found; cannot export configuration",
      "运行中不允许切换协议，请先停止转发":
        "Cannot change the protocol while running; stop forwarding first",
      查看报文解析: "View message parsing",
      复制原始报文: "Copy raw message",
      "点击折叠 / 展开": "Click to collapse / expand",
      "单击切换 · 双击重命名": "Single-click to switch · double-click to rename",
      "RR（平台→终端）": "RR (Platform → Terminal)",
      "LR（终端→平台）": "LR (Terminal → Platform)",
      " 条 · ": " items · ",
      "共 ": "Total ",
      " 条": " items",
    },

    "zh-TW": {
      // ---- 导航 / 设置页：分组、标题、说明、下拉（key 始终为简体原文，value 为繁体）----
      功能: "功能",
      数据与隐私: "資料與隱私",
      设置: "設定",
      常规: "一般",
      关于: "關於",
      版本: "版本",
      外观: "外觀",
      数据展示: "資料展示",
      本地数据: "本機資料",
      权限: "權限",
      状态: "狀態",
      键盘: "鍵盤",
      语言: "語言",
      界面与显示: "介面與顯示",
      连接与转发: "連線與轉發",
      更新渠道: "更新頻道",
      主题: "主題",
      字体大小: "字型大小",
      紧凑模式: "緊湊模式",
      状态栏显示详细消息: "顯示詳細狀態列訊息",
      任务树默认展开分组: "任務樹預設展開分組",
      报文自动滚动: "報文自動捲動",
      显示连接事件: "顯示連線事件",
      开机启动: "開機啟動",
      允许锁屏运行: "允許鎖屏時運行",
      运行时防止系统休眠: "運行時防止系統休眠",
      关闭时最小化到托盘: "關閉時最小化到托盤",
      关闭窗口时: "關閉視窗時",
      选择关闭窗口后的处理方式: "選擇關閉視窗後的處理方式",
      每次询问: "每次詢問",
      退出应用: "結束應用程式",
      不再询问: "不再詢問",
      网络代理: "網路代理",
      断线自动重连: "斷線自動重連",
      自动检查更新: "自動檢查更新",
      使用帮助: "使用說明",
      检查更新: "檢查更新",
      恢复默认设置: "還原預設設定",
      当前版本: "目前版本",
      任务参数: "任務參數",
      任务名称: "任務名稱",
      新建任务默认协议: "新任務預設協定",
      默认开启转发: "預設開啟轉發",
      默认十六进制显示: "預設十六進位顯示",
      新任务默认协议: "新任務預設協定",
      任务栏: "任務欄",
      小: "小",
      默认: "預設",
      大: "大",
      浅色: "淺色",
      深色: "深色",
      跟随系统: "跟隨系統",
      直接连接: "直接連線",
      使用系统代理: "使用系統代理",
      自定义代理: "自訂代理",
      稳定版: "穩定版",
      预览版: "預覽版",
      开启: "開啟",
      关闭: "關閉",
      运行概览: "運行概覽",
      自动滚动: "自動捲動",
      详细状态消息: "詳細狀態訊息",
      防止系统休眠: "防止系統休眠",
      默认协议: "預設協定",
      默认展开分组: "預設展開分組",
      最小化到托盘: "最小化到托盤",
      界面语言: "介面語言",
      使用说明: "使用說明",
      搜索设置项: "搜尋設定項目",
      没有匹配的设置项: "沒有符合的設定項目",

      // 设置页说明文案
      "原型固定为浅色主题，深色仅记录选项": "原型固定為淺色主題，深色僅記錄選項",
      "缩小卡片间距，在一屏内显示更多内容": "縮小卡片間距，在一螢幕內顯示更多內容",
      "状态始终可见，不随视图切换消失": "狀態始終可見，不隨檢視切換消失",
      "启动时展开「运行中」和「已停止」": "啟動時展開「運行中」和「已停止」",
      新报文到达时自动滚动到底部: "新報文到達時自動捲動到底部",
      "在数据区显示连接、断开等系统事件": "在資料區顯示連線、斷開等系統事件",
      "登录系统后自动运行 Usopp": "登入系統後自動執行 Usopp",
      "选择锁屏后的运行方式，保障转发链路持续工作": "選擇鎖屏後的運行方式，保障轉發鏈路持續運作",
      转发任务运行时保持电脑唤醒状态: "轉發任務運行時保持電腦喚醒狀態",
      "关闭窗口不退出应用，托盘图标可重新唤起": "關閉視窗不會結束應用程式，托盤圖示可重新喚起",
      "网络异常时可切换连接方式，修改后立即生效": "網路異常時可切換連線方式，修改後立即生效",
      "稳定版经过完整验证，预览版包含新功能": "穩定版經過完整驗證，預覽版包含新功能",
      "启动时检查新版本，也可在工具栏手动检查": "啟動時檢查新版本，也可在工具列手動檢查",
      "立即生效；Windows/Linux 为 Ctrl+,": "立即生效；Windows/Linux 為 Ctrl+,",
      "查看快速开始、报文方向与常见问题": "查看快速開始、報文方向與常見問題",
      "第 3 档为默认；原型中仅演示档位选择": "第 3 檔為預設；原型中僅演示檔位選擇",
      将所有设置恢复为初始值: "將所有設定還原為初始值",
      清空所有任务的发送记录: "清空所有任務的傳送記錄",
      "标签结构、配置与发送历史保存在 usopp-config.txt":
        "標籤結構、設定與傳送歷史儲存在 usopp-config.txt",
      "快速创建一条 TCP 中转链路": "快速建立一條 TCP 中轉鏈路",
      "快速创建一条 UDP 中转链路": "快速建立一條 UDP 中轉鏈路",
      "新建中转任务时预选 TCP 或 UDP": "新建中轉任務時預選 TCP 或 UDP",
      "新任务默认勾选「是否转发」": "新任務預設勾選「是否轉發」",
      新建任务默认以十六进制展示报文: "新任務預設以十六進位顯示報文",
      切换当前任务的转发状态: "切換目前任務的轉發狀態",
      "启动 / 停止转发": "啟動 / 停止轉發",
      在手动发送与实时数据之间切换: "在手動傳送與即時資料之間切換",
      "只清报文，不影响活动连接": "只清報文，不影響活動連線",
      "清空所有任务的数据区，不影响正在运行的连接": "清空所有任務的資料區，不影響正在運行的連線",
      选择应用显示语言: "選擇應用程式顯示語言",

      // ---- 主视图 / 导航 ----
      布局重设计交互原型: "版面重新設計互動原型",
      "TCP/UDP 数据中转工具": "TCP/UDP 資料中轉工具",
      概览: "概覽",
      实时数据: "即時資料",
      转发配置: "轉發設定",
      手动发送: "手動傳送",
      发送历史: "傳送歷史",
      中转任务: "中轉任務",
      暂无中转任务: "暫無中轉任務",
      新建任务: "新建任務",
      新建中转任务: "新建中轉任務",
      "新建 TCP 任务": "新建 TCP 任務",
      "新建 UDP 任务": "新建 UDP 任務",
      删除任务: "刪除任務",
      重命名任务: "重新命名任務",
      删除中转任务: "刪除中轉任務",
      重命名中转任务: "重新命名中轉任務",
      "任务：": "任務：",
      "当前任务：": "目前任務：",
      "运行中 / 已停止": "運行中 / 已停止",
      运行中: "運行中",
      已停止: "已停止",
      没有匹配的任务: "沒有符合的任務",
      "筛选任务名称 / 地址 / 协议": "依任務名稱 / 位址 / 協定篩選",
      清除筛选: "清除篩選",

      收起侧栏: "收起側欄",
      "显示 / 隐藏任务栏": "顯示 / 隱藏任務欄",
      "拖动调整任务栏宽度 · 双击复位": "拖動調整任務欄寬度 · 雙擊復位",
      "任务栏开关 + 概览 / 实时数据 / 转发配置 / 手动发送 / 发送历史":
        "任務欄開關 + 概覽 / 即時資料 / 轉發設定 / 手動傳送 / 傳送歷史",
      "视图导航与侧栏开关分离，互不干扰高亮": "檢視導覽與側欄開關分離，互不干擾反白",
      最左侧细图标栏: "最左側細圖示欄",

      运行时间: "運行時間",
      报文速率: "報文速率",
      转发流量: "轉發流量",
      连接状态: "連線狀態",
      连接数: "連線數",
      网络吞吐: "網路吞吐",
      活动连接: "活動連線",
      报文日志: "報文日誌",
      连接事件: "連線事件",
      "数据区记录平台/终端连接与断开": "資料區記錄平台/終端連線與斷開",
      "在数据中显示连接、断开等系统事件": "在資料中顯示連線、斷開等系統事件",

      // 转发配置
      平台: "平台",
      终端: "終端",
      平台地址: "平台位址",
      平台端口: "平台連接埠",
      本地端口: "本機連接埠",
      本地监听端口: "本機監聽連接埠",
      终端地址: "終端位址",
      "终端 IP/端口": "終端 IP/連接埠",
      端口: "連接埠",
      "TCP 端口": "TCP 連接埠",
      "UDP 端口": "UDP 連接埠",
      协议类型: "協定類型",
      "URL（可选）": "URL（選填）",
      "IP 或域名": "IP 或網域名稱",
      解析说明: "解析說明",
      "平台 → 终端": "平台 → 終端",
      "终端 → 平台": "終端 → 平台",
      "平台 → 终端（RR）": "平台 → 終端（RR）",
      "终端 → 平台（LR）": "終端 → 平台（LR）",
      "平台 (LR)": "平台 (LR)",
      "终端 (RR)": "終端 (RR)",
      "平台（LR）": "平台（LR）",
      "终端（RR）": "終端（RR）",
      "终端（转发目标）": "終端（轉發目標）",
      "远端 UDP 地址、本地监听端口与监听控制": "遠端 UDP 位址、本機監聽連接埠與監聽控制",
      "监听本地端口，等待终端接入": "監聽本機連接埠，等待終端接入",
      "作为 TCP 客户端连接中转平台": "作為 TCP 用戶端連線中轉平台",
      按传输模式选择报文解析协议: "依傳輸模式選擇報文解析協定",
      等待终端上报: "等待終端回報",
      等待接入: "等待接入",
      "终端已接入 · 自动识别": "終端已接入 · 自動識別",
      "终端上报首条报文后自动填入地址；1 分钟未上报将自动清除。":
        "終端上報首條報文後自動填入位址；1 分鐘未上報將自動清除。",
      "终端上报的报文自动识别地址，1 分钟未上报将自动置为未连接。":
        "終端上報的報文自動識別位址，1 分鐘未上報將自動設為未連線。",

      // 协议下拉（代号与版本保持原样）
      "不解析（原始报文）": "不解析（原始報文）",
      "EWin TA200 扩展协议": "EWin TA200 擴充協定",
      "博实结 2929（UDP）": "博實結 2929（UDP）",
      "TCP/UDP 数据中转工具 · 平台与终端之间的双向透明转发":
        "TCP/UDP 資料中轉工具 · 平台與終端之間的雙向透明轉發",

      "UDP 协议：解析 29 29 包头、主信令、伪 IP 与 BCD 编码的位置数据。":
        "UDP 協定：解析 29 29 包頭、主信令、偽 IP 與 BCD 編碼的位置資料。",
      "基于 JT/T 808-2013 的扩展协议，支持录音指令与扩展 0x0200 字段。":
        "基於 JT/T 808-2013 的擴充協定，支援錄音指令與擴充 0x0200 欄位。",
      "支持消息头、转义还原、校验及 0x0200 位置信息等常用消息体。":
        "支援訊息頭、逃脫還原、校驗及 0x0200 位置資訊等常用訊息體。",
      "支持 0x9101 / 0x9102 / 0x9201 音视频信令解析。":
        "支援 0x9101 / 0x9102 / 0x9201 影音信令解析。",
      "选择一种协议后，数据区每行右侧会出现解析图标，点击可查看详细解析。":
        "選擇一種協定後，資料區每行右側會出現解析圖示，點擊可查看詳細解析。",
      "切换后数据区会立即按新协议重新解析当前报文，报文行尾显示解析图标；选择「不解析」时不显示。":
        "切換後資料區會立即以新協定重新解析目前報文，報文行尾顯示解析圖示；選擇「不解析」時不顯示。",

      // 手动发送
      发送格式: "傳送格式",
      切换后同时作用于平台与终端输入框: "切換後同時作用於平台與終端輸入框",
      "HEX 报文，例如：5F 8D 52 B6": "HEX 報文，例如：5F 8D 52 B6",
      "HEX 报文，例如：5F8D52B6": "HEX 報文，例如：5F8D52B6",
      "发送格式已切换为 ASCII": "傳送格式已切換為 ASCII",
      "发送格式已切换为 HEX": "傳送格式已切換為 HEX",
      "HEX 格式错误：长度必须为偶数": "HEX 格式錯誤：十六進位位數必須為偶數",
      "HEX 格式错误：含非法字符": "HEX 格式錯誤：含非法字元",
      报文草稿: "報文草稿",
      "报文草稿（可选）": "報文草稿（選填）",
      发送至平台: "傳送至平台",
      发送至终端: "傳送至終端",
      填入平台: "填入平台",
      填入终端: "填入終端",
      "发送 1": "傳送 1",
      "发送 2": "傳送 2",
      十六进制: "十六進位",
      切换发送区域: "切換傳送區域",
      "不直接发送，避免误发": "不直接傳送，避免誤發",
      长报文可先写入: "長報文可先寫入",
      可切换为: "可切換為",
      两个目标各有独立报文输入框: "兩個目標各有獨立報文輸入框",
      "两个目标各自保留报文，不会互相覆盖。TCP 发往已接入终端；UDP 发往所配置的终端 IP / 端口。":
        "兩個目標各自保留報文，不會互相覆蓋。TCP 傳送至已接入終端；UDP 傳送至所設定的終端 IP / 連接埠。",
      "平台 / 终端各自保留内容，互不覆盖；大草稿区可一键填入任一目标但不直接发送":
        "平台 / 終端各自保留內容，互不覆蓋；大草稿區可一鍵填入任一目標但不直接傳送",
      "长报文或临时内容，可一键填入任一目标": "長報文或臨時內容，可一鍵填入任一目標",
      "勾选目标后发送 UTF-8 文本；未勾选或内容为空会给出提示":
        "勾選目標後傳送 UTF-8 文字；未勾選或內容為空會給出提示",

      // 数据区 / 工具栏
      清空显示区: "清空顯示區",
      清空历史: "清空歷史",
      清空日志: "清空日誌",
      十六进制显示: "十六進位顯示",
      解析图标: "解析圖示",
      复制图标: "複製圖示",
      滚动: "捲動",
      "搜索报文或 RR / LR": "搜尋報文或 RR / LR",
      灰色的: "灰色的",
      "两端都连接后，平台与终端之间的报文即双向透传。":
        "兩端都連線後，平台與終端之間的報文即雙向透傳。",
      "双向透传中 · 平台与终端均已连接": "雙向透傳中 · 平台與終端均已連線",
      "点击解析图标打开浮动面板，分「帧信息 / 业务字段」两段展示消息名称、校验结果、原始报文与关键字段。":
        "點擊解析圖示開啟浮動面板，分「訊框資訊 / 業務欄位」兩段顯示訊息名稱、校驗結果、原始報文與關鍵欄位。",
      "在数据区工具栏勾选「十六进制显示」，切换即时生效，不影响已接收的原始数据。":
        "在資料區工具列勾選「十六進位顯示」，切換即時生效，不影響已接收的原始資料。",
      "只清显示区不影响连接；": "只清顯示區不影響連線；",

      // 状态栏连接态 / 徽标
      已连接: "已連線",
      未连接: "未連線",
      等待连接: "等待連線",
      未开启监听: "未開啟監聽",
      监听中: "監聽中",
      "监听中 · 双向透传中": "監聽中 · 雙向透傳中",
      "监听中 · 等待报文": "監聽中 · 等待報文",
      转发中: "轉發中",
      平台已连接: "平台已連線",
      平台未连接: "平台未連線",
      两端均未连接: "兩端均未連線",
      仅一端连接: "僅一端連線",
      平台与终端均已连接: "平台與終端均已連線",
      双向透传: "雙向透傳",
      "双向转发中 ·": "雙向轉發中 ·",
      基于连接态判定: "基於連線狀態判定",
      仅本地显示: "僅本機顯示",
      仅显示不转发: "僅顯示不轉發",
      当前未运行: "目前未運行",
      "已停止 · 未建立转发链路": "已停止 · 未建立轉發鏈路",
      "已停止 · 未开启监听": "已停止 · 未開啟監聽",
      监听: "監聽",
      连接: "連線",
      断开: "斷開",
      服务器: "伺服器",
      "服务器 IP": "伺服器 IP",
      开始监听: "開始監聽",
      停止监听: "停止監聽",
      连接服务器: "連線伺服器",
      断开服务器: "斷開伺服器",
      启动转发: "啟動轉發",
      停止转发: "停止轉發",

      // 状态栏两段具体消息（含 {param} 插值）
      "平台 {ip}:{port} 已配置.": "平台 {ip}:{port} 已設定.",
      "UDP 服务已开启，终端 {ip}:{port} 已上报.": "UDP 服務已開啟，終端 {ip}:{port} 已回報.",
      "等待终端上报.": "等待終端回報.",
      终端已上报: "終端已回報",
      等待上报: "等待回報",
      未配置: "未設定",
      "服务器 {ip}:{port} 套接字连接已经连接.": "伺服器 {ip}:{port} 通訊端已連線.",
      "服务器 {ip} 已经断开，套接字连接已经关闭.": "伺服器 {ip} 已斷開，通訊端連線已關閉.",
      "客户端套接字连接成功，可以发送数据至目标服务器.":
        "用戶端通訊端連線成功，可傳送資料至目標伺服器.",
      "UDP 服务已开启，终端 {ip}:{port} 就绪.": "UDP 服務已開啟，終端 {ip}:{port} 就緒.",
      "客户端套接字连接已经关闭.": "用戶端通訊端連線已關閉.",
      "UDP 服务已开启，": "UDP 服務已開啟，",
      "UDP 监听已停止.": "UDP 監聽已停止.",
      UDP关闭: "UDP 關閉",
      UDP开启: "UDP 開啟",
      "套接字连接已经连接.": "通訊端已連線.",
      "已经断开，套接字连接已经关闭.": "已斷開，通訊端連線已關閉.",
      "平台地址未生效.": "平台位址未生效.",
      "等待上报.": "等待回報.",
      "已配置.": "已設定.",

      // ---- toast / 高频动态文案（含插值）----
      "已加载 {n} 条": "已載入 {n} 條",
      "已复制原始报文（{n} 字节）": "已複製原始報文（{n} 位元組）",
      "{label} 已开启": "{label} 已開啟",
      "界面语言已设为 {name}": "介面語言已設為 {name}",
      界面语言已设为: "介面語言已設為",
      "任务参数已导出到 usopp-config.txt": "任務參數已匯出到 usopp-config.txt",
      任务名称不能为空: "任務名稱不能為空",
      "任务已重命名为「": "任務已重新命名為「",
      任务栏宽度已复位: "任務欄寬度已復位",
      保存失败: "儲存失敗",
      发送内容不能为空: "傳送內容不能為空",
      发送历史已清空: "傳送歷史已清空",
      "复制失败，请手动选择报文": "複製失敗，請手動選擇報文",
      "已保存为 JSON 文件": "已儲存為 JSON 檔案",
      "已保存为 JSON 文件（演示）": "已儲存為 JSON 檔案（演示）",
      "已关闭协议解析，显示原始报文": "已關閉協定解析，顯示原始報文",
      已切换协议为: "已切換協定為",
      "，点击报文解析图标查看详情": "，點擊報文解析圖示查看詳情",
      "已删除任务「": "已刪除任務「",
      "」已删除": "」已刪除",
      已导出: "已匯出",
      已开启: "已開啟",
      "已开启自动滚动（已滚动到最底部）": "已開啟自動捲動（已捲動到最底部）",
      "已关闭自动滚动（": "已關閉自動捲動（",
      "已开始监听，等待接入": "已開始監聽，等待接入",
      "已复制原始报文（": "已複製原始報文（",
      已断开平台连接: "已斷開平台連線",
      已新建: "已新建",
      "已是最新版本 v__USOPP_VERSION__": "已是最新版本 v__USOPP_VERSION__",
      已更新: "已更新",
      已连接平台: "已連線平台",
      已配置: "已設定",
      已上报: "已回報",
      已接入: "已接入",
      已停止监听: "已停止監聽",
      已停止转发: "已停止轉發",
      已启动转发: "已啟動轉發",
      已开启监听: "已開啟監聽",
      已发送至: "已傳送至",
      已关闭: "已關閉",
      展示模式已切换为: "展示模式已切換為",
      "当前任务显示区已清空，不影响连接": "目前任務顯示區已清空，不影響連線",
      草稿已填入: "草稿已填入",
      模拟数据已关闭: "模擬資料已關閉",
      模拟数据已开启: "模擬資料已開啟",
      检测更新失败: "檢測更新失敗",
      "检测更新失败：": "檢測更新失敗：",
      "检测中…": "檢測中…",
      "检测完成：": "檢測完成：",
      检测更新: "檢測更新",
      "正在检测更新…": "正在檢測更新…",
      // ---- 自動更新確認浮層（src/autoUpdate.ts 執行階段注入，中文原文即 key）----
      发现新版本: "發現新版本",
      新版本: "新版本",
      更新说明: "更新說明",
      立即更新: "立即更新",
      稍后: "稍後",
      重试: "重試",
      "正在下载更新…": "正在下載更新…",
      "正在更新…": "正在更新…",
      正在更新: "正在更新",
      更新失败: "更新失敗",
      "更新失败：": "更新失敗：",
      安装完成: "安裝完成",
      "安装完成，即将重启…": "安裝完成，即將重新啟動…",
      "安装完成（演示模式，不会重启）": "安裝完成（展示模式，不會重新啟動）",
      已是最新版本: "已是最新版本",
      暂无更新说明: "暫無更新說明",
      "未发现可安装的更新，请重新检查": "未發現可安裝的更新，請重新檢查",
      未知错误: "未知錯誤",
      立即下载并安装更新: "立即下載並安裝更新",
      稍后再提醒: "稍後再提醒",
      "演示模式：这是浏览器预览下的模拟更新，不会真实下载或安装。":
        "展示模式：這是瀏覽器預覽下的模擬更新，不會真實下載或安裝。",
      更新源: "更新來源",
      "从 CNB 或 GitHub 获取更新清单，默认 CNB": "從 CNB 或 GitHub 取得更新清單，預設 CNB",
      CNB: "CNB",
      GitHub: "GitHub",
      设置已恢复默认值: "設定已還原為預設值",
      所有任务的发送历史已清空: "所有任務的傳送歷史已清空",
      "所有任务的数据区已清空，连接不受影响": "所有任務的資料區已清空，連線不受影響",
      请先填写报文草稿: "請先填寫報文草稿",
      "未勾选「发送至平台」，无法发送": "未勾選「傳送至平台」，無法傳送",
      "未勾选「发送至终端」，无法发送": "未勾選「傳送至終端」，無法傳送",
      检测是否有新版本: "檢測是否有新版本",
      新任务: "新任務",

      // 数据区空态
      "暂无数据。启动转发后，收发报文与连接事件将实时显示在这里。":
        "暫無資料。啟動轉發後，收發報文與連線事件將即時顯示在這裡。",
      暂无发送记录: "暫無傳送記錄",
      "暂无发送记录，前往「手动发送」试一条报文。": "暫無傳送記錄，前往「手動傳送」試一條報文。",
      收发报文: "收發報文",

      // ---- 解析弹窗结构标签 ----
      帧信息: "訊框資訊",
      业务字段: "業務欄位",
      原始长度: "原始長度",
      原始报文: "原始報文",
      方向: "方向",
      时间: "時間",
      校验结果: "校驗結果",
      报文头: "報文頭",
      "消息 ID": "訊息 ID",
      消息体: "訊息體",
      "消息体 HEX": "訊息體 HEX",
      消息体长度: "訊息體長度",
      流水号: "流水號",
      应答流水号: "應答流水號",
      "应答 ID": "應答 ID",
      应答结果: "應答結果",
      校验码: "校驗碼",
      包序号: "包序號",
      当前包序号: "目前包序號",
      总包个数: "總包個數",
      分包: "分包",
      属性位: "屬性位",
      "版本标识 bit14": "版本標識 bit14",
      "起始 / 结束符": "起始 / 結束符",
      校验: "校驗",
      数据截断: "資料截斷",
      扩展数据截断: "擴充資料截斷",
      该报文暂无可解析内容: "該報文暫無可解析內容",
      项目: "項目",
      当前值: "目前值",
      内容: "內容",
      目标: "目標",
      值: "值",
      错误: "錯誤",
      成功: "成功",
      失败: "失敗",
      通过: "通過",
      不符: "不符",
      不支持: "不支援",
      未知: "未知",
      无: "無",
      是: "是",
      否: "否",
      正常: "正常",
      保留: "保留",

      // ---- 属性 ----
      "例如：现场 A 通道": "例如：現場 A 通道",
      删除当前任务: "刪除目前任務",
      功能导航: "功能導覽",
      "发往平台的报文，例如：AT+READ?": "發往平台的報文，例如：AT+READ?",
      "发往终端的报文，例如：SERVER,1,TEST.COM,7561":
        "發往終端的報文，例如：SERVER,1,TEST.COM,7561",
      导出报文日志: "匯出報文日誌",
      开启后显示模拟报文与图表数据: "開啟後顯示模擬報文與圖表資料",
      重命名当前任务: "重新命名目前任務",
      "默认开启；向上滚动报文区会自动关闭": "預設開啟；向上捲動報文區會自動關閉",

      // ---- 使用帮助 / 布局映射 ----
      "Usopp 使用说明": "Usopp 使用說明",
      "Usopp 原型中的对应": "Usopp 原型中的對應",
      "参考布局 → Usopp 映射": "參考版面 → Usopp 對應",
      设计意图: "設計意圖",
      "设计 Token": "設計 Token",
      "UI 原型": "UI 原型",
      "主强调色 · 按钮/激活态": "主強調色 · 按鈕/啟用狀態",
      "次级表面 · 导航/表头": "次級表面 · 導覽/表頭",
      "描边 · 卡片/分隔线": "描邊 · 卡片/分隔線",
      "正文 · 对比度 > 4.5:1": "正文 · 對比度 > 4.5:1",
      "Activity 2×2 图表": "Activity 2×2 圖表",
      "RR 蓝色、LR 红色的方向配色": "方向配色：RR 藍、LR 紅",
      "LR 数据系列 · 与 RR 蓝色区分": "LR 資料系列 · 與 RR 藍色區分",
      "控制台方向标签与图例改为 RR 蓝 / LR 红，和参考图一致":
        "控制台方向標籤與圖例改為 RR 藍 / LR 紅，與參考圖一致",
      "保留四栏大数字节奏，换成中转业务指标": "保留四欄大數字節奏，換成中轉業務指標",
      "运行时间 / 报文数 / 转发流量 / 连接状态": "運行時間 / 報文數 / 轉發流量 / 連線狀態",
      "报文速率 / 连接数 / 累计流量 / 网络吞吐": "報文速率 / 連線數 / 累計流量 / 網路吞吐",
      "成功 · 运行中/已连接": "成功 · 運行中/已連線",
      "警告 · 超时/异常": "警告 · 逾時/異常",
      "LR 终端→平台": "LR 終端→平台",
      "RR 平台→终端": "RR 平台→終端",
      "终端 → 平台 · 灰色为连接事件": "終端 → 平台 · 灰色為連線事件",
      "0 条 · 0 B": "0 條 · 0 B",
      "2 个运行中": "2 個運行中",
      "当前任务：现场 A 通道": "目前任務：現場 A 通道",
      "现场 A 通道": "現場 A 通道",
      截图中的位置: "截圖中的位置",
      参考图中的细节: "參考圖中的細節",
      与功能参考图对照后的补强: "與功能參考圖對照後的補強",
      "把原有纵向堆叠改为平级视图，减少滚动": "把原有縱向堆疊改為平行檢視，減少捲動",
      状态栏两段具体消息: "狀態列兩段具體訊息",
      "分别给出平台侧与客户端侧的套接字连接消息，不再是笼统的「已连接」":
        "分別給出平台側與用戶端側的通訊端連線訊息，不再是籠統的「已連線」",
      同时给出平台侧与客户端侧的套接字消息: "同時給出平台側與用戶端側的通訊端訊息",
      静态监控改为随转发实时更新的活动视图: "靜態監控改為隨轉發即時更新的活動檢視",
      多个任务: "多個任務",
      "每个任务独立承载一个中转实例，配置互不影响": "每個任務獨立承載一個中轉實例，設定互不影響",
      "可新建多个标签，每个标签只承载一个实例，配置与运行状态互相隔离。":
        "可建立多個標籤，每個標籤只承載一個實例，設定與運行狀態互相隔離。",
      "多标签实例的快速定位，状态点一眼可辨": "多標籤實例的快速定位，狀態點一眼可辨",
      "按「运行中 / 已停止」分组的中转任务树 + 关键字筛选":
        "依「運行中 / 已停止」分組的中轉任務樹 + 關鍵字篩選",
      "分组；点分组标题可折叠，顶部输入框可按名称、地址、协议筛选。":
        "分組；點分組標題可摺疊，頂部輸入框可依名稱、位址、協定篩選。",
      "最小窗口 800×600：任务栏收至 220px、顶部标签紧凑排布、指标改为 2×2，弹窗高度限 88vh 并可滚动。":
        "最小視窗 800×600：任務欄收至 220px、頂部標籤緊湊排列、指標改為 2×2，彈窗高度限 88vh 並可捲動。",
      "报文历史不设条数上限；数据区采用虚拟滚动，仅渲染视口附近的报文，向上滚动可查看任意早先报文；新报文每秒统一刷新一次，计数器显示当前筛选结果条数。":
        "報文歷史不設條數上限；資料區採用虛擬捲動，僅渲染可視範圍附近的報文，向上捲動可查看更早報文；新報文每秒統一更新一次，計數器顯示目前篩選結果條數。",
      "基于 Tauri v2 + Vue 3 + Vite+，单实例单窗口": "基於 Tauri v2 + Vue 3 + Vite+，單實例單視窗",
      "配置页补「保存参数」按钮；TCP / UDP 均可在配置页直接开始或停止监听":
        "設定頁補「儲存參數」按鈕；TCP / UDP 均可在設定頁直接開始或停止監聽",
      平台连接与终端监听相互独立: "平台連線與終端監聽相互獨立",
      "连接态文案 + 平台/终端连接徽标 + 时钟": "連線狀態文案 + 平台/終端連線標誌 + 時鐘",
      "顶部 Status / Console 等标签": "頂部 Status / Console 等標籤",
      底部状态栏: "底部狀態列",
      右侧内容区: "右側內容區",
      "左侧连接树 + Filter": "左側連線樹 + Filter",
      左侧任务树按: "左側任務樹依",

      // 帮助正文
      "① 快速开始：TCP 转发": "① 快速開始：TCP 轉發",
      "② UDP 转发": "② UDP 轉發",
      "③ 看懂实时数据": "③ 看懂即時資料",
      "④ 手动发送报文": "④ 手動傳送報文",
      "⑤ 多任务与参数": "⑤ 多任務與參數",
      在: "在",
      填写: "填寫",
      "（URL 可选），点击": "（URL 選填），點擊",
      "，再用「填入平台 / 填入终端」放入目标框，不会直接发出。":
        "，再用「填入平台 / 填入終端」放入目標框，不會直接發出。",
      "，在「发送至平台」与「发送至终端」两个输入框分别填写内容，互不覆盖。":
        "，在「傳送至平台」與「傳送至終端」兩個輸入框分別填寫內容，互不覆蓋。",
      "鼠标移入报文行，末尾会出现": "滑鼠移入報文行，末尾會出現",
      "，点击": "，點擊",
      "：点击解析图标打开浮动面板查看详细解析，点击复制图标复制该条原始报文。":
        "：點擊解析圖示開啟浮動面板查看詳細解析，點擊複製圖示複製該條原始報文。",
      "十六进制和文本如何选择？": "十六進位和文字如何選擇？",
      "：绑定本地端口，本地收到的终端报文转发到平台，平台回包按终端地址转发回去；状态灯显示监听中。":
        "：綁定本機連接埠，本機收到的終端報文轉發到平台，平台回包依終端位址轉發回去；狀態燈顯示監聽中。",
      "端口被占用怎么办？": "連接埠被佔用怎麼辦？",
      "停止监听或关闭占用该端口的程序后再启动。": "停止監聽或關閉佔用該連接埠的程式後再啟動。",
      "释放端口，或关闭该任务标签。": "釋放連接埠，或關閉該任務標籤。",
      "连不上平台？": "連不上平台？",
      "核对平台 IP/域名与端口、URL 是否填写正确，检查对端服务是否启动以及防火墙是否放行。":
        "核對平台 IP/網域名稱與連接埠、URL 是否填寫正確，檢查對端服務是否啟動以及防火牆是否放行。",
      "链路正常但看不到数据？": "鏈路正常但看不到資料？",
      "确认平台连接与终端监听均已启动、终端已接入，并检查数据区搜索框是否残留了过滤关键字。":
        "確認平台連線與終端監聽均已啟動、終端已接入，並檢查資料區搜尋方塊是否殘留了篩選關鍵字。",
      "起一个易识别的名称，便于在多任务之间快速定位。名称只影响显示，不改变连接参数。":
        "取一個易識別的名稱，便於在多任務之間快速定位。名稱只影響顯示，不改變連線參數。",
      "删除后将移除任务及其配置、报文和发送历史，此操作不可撤销。":
        "刪除後將移除任務及其設定、報文和傳送歷史，此操作無法復原。",
      "概览页标题区可重命名，右上角「删除」需确认，会同时移除该任务的报文与历史。":
        "概覽頁標題區可重新命名，右上角「刪除」需確認，會同時移除該任務的報文與歷史。",
      每次发送都会进入: "每次傳送都會進入",
      "按时间倒序；哪些内容真正发出了一目了然": "依時間倒序；哪些內容真正發出了一目瞭然",
      "格式；搜索框支持按内容或 RR / LR 过滤。": "格式；搜尋方塊支援依內容或 RR / LR 篩選。",
      "，按时间倒序排列。": "，依時間倒序排列。",
      "（平台 / LR）或": "（平台 / LR）或",
      "（终端 / RR）；内容为空会给出明确提示。": "（終端 / RR）；內容為空會給出明確提示。",
      "，可单独连接或断开；两端都在线时才开始转发。":
        "，可單獨連線或斷開；兩端都在線時才開始轉發。",
      打开设置: "開啟設定",
      打开帮助: "開啟說明",
      "「打开设置」已实现，立即生效；其余快捷键为原型演示项，当前窗口内可直接点击对应功能完成同样操作。":
        "「開啟設定」已實作，立即生效；其餘快速鍵為原型演示項目，可在目前視窗直接點擊對應功能完成相同操作。",
      "开启右上角「模拟数据」即可查看演示任务": "開啟右上角「模擬資料」即可查看演示任務",
      调试完成后点: "除錯完成後點",
      "本设置窗口为交互原型：控件可操作，但除标注项外不会写入真实系统配置。":
        "本設定視窗為互動原型：控制項可操作，但除標註項目外不會寫入真實系統設定。",
      原型中的处理: "原型中的處理",
      与: "與",
      点击: "點擊",
      点击左侧: "點擊左側",
      进入: "進入",
      或顶部: "或頂部",
      可新建多个标签: "可建立多個標籤",
      点击解析图标: "點擊解析圖示",
      "等待终端/设备接入。": "等待終端/裝置接入。",
      保存参数: "儲存參數",
      保存参数设置: "儲存參數設定",
      删除: "刪除",
      取消: "取消",
      更新: "更新",
      状态栏: "狀態列",
      点击左侧设置: "點擊左側設定",
      当用户: "當使用者",

      // 数据说明
      "记录连接、断开、监听等动作，带地址和结果，不计入报文字节。":
        "記錄連線、斷開、監聽等動作，附位址與結果，不計入報文位元組。",
      "会把当前任务全部事件（含连接事件）保存为 log。":
        "會把目前任務的全部事件（含連線事件）儲存為 log。",
      "会把当前任务导出为 JSON 文件，并在系统对话框中由你选择保存位置与文件名。":
        "會把目前任務匯出為 JSON 檔案，並在系統對話框中由你選擇儲存位置與檔名。",
      "新增系统事件行，灰色标识、带地址与动作，不计入报文字节；导出日志同样包含":
        "新增系統事件行，灰色標示、附位址與動作，不計入報文位元組；匯出日誌同樣包含",
      "本任务累计，未截断": "本任務累計，未截斷",
      "事件流不含内存字段，后端也无系统指标命令。": "事件流不含記憶體欄位，後端也無系統指標命令。",

      // 语言名称
      "这是一份纯前端交互稿，不改动 usopp 现有源码。可尝试：筛选任务、切换视图与任务、启停转发观察图表和状态变化、\n        勾选十六进制显示、手动发送报文、清空与导出日志。点击「新建任务」可验证多实例树。":
        "這是一份純前端互動稿，不改動 usopp 現有原始碼。可嘗試：篩選任務、切換檢視與任務、启停轉發觀察圖表和狀態變化、\n        勾選十六進位顯示、手動傳送報文、清空與匯出日誌。點擊「新建任務」可驗證多實例樹。",
      "Usopp 在平台服务器与终端/设备之间做双向透明转发。每个任务独立运行一个 TCP 或 UDP 实例；\n        左侧任务树负责组织任务，顶部标签负责查看状态、报文、配置与发送记录。":
        "Usopp 在平台伺服器與終端/裝置之間做雙向透明轉發。每個任務獨立運行一個 TCP 或 UDP 實例；\n        左側任務樹負責組織任務，頂部標籤負責查看狀態、報文、設定與傳送記錄。",
      "808 系列解析消息头、转义还原、校验与 0x0200 位置信息；1078 解析 0x9101 / 0x9102 音视频信令；TA200 解析录音相关指令与 0x0F02 假关机心跳电量；2929 按 UDP 包头与 BCD 位置数据解析。":
        "808 系列解析訊息頭、逃脫還原、校驗與 0x0200 位置資訊；1078 解析 0x9101 / 0x9102 影音信令；TA200 解析錄音相關指令與 0x0F02 假關機心跳電量；2929 依 UDP 包頭與 BCD 位置資料解析。",
      "这是一份可交互原型：上面的按钮、输入框与任务树均可点击，操作会即时反馈在界面上。\n        右上角「模拟数据」默认开启，关闭后演示任务与报文会隐藏；生产构建不显示该开关。":
        "這是一份可互動原型：上面的按鈕、輸入框與任務樹均可點擊，操作會即時回饋在介面上。\n        右上角「模擬資料」預設開啟，關閉後演示任務與報文會隱藏；生產構建不顯示該開關。",
      简体中文: "簡體中文",
      "Usopp · 布局重设计交互原型": "Usopp · 版面重新設計互動原型",
      模拟数据: "模擬資料",
      "TCP · 平台 10.0.12.30:9000 → 本地 :9100": "TCP · 平台 10.0.12.30:9000 → 本機 :9100",
      活动: "活動",
      连接详情: "連線詳情",
      清空: "清空",
      导出: "匯出",
      "平台 → 终端 ·": "平台 → 終端 ·",
      报文解析: "報文解析",
      报文发送: "報文傳送",
      "终端 → 平台 ·": "終端 → 平台 ·",
      "最近发送（当前任务）": "最近傳送（目前任務）",
      布局映射与设计规范: "版面對應與設計規範",
      "概览 / 实时数据 / 转发配置 / 手动发送 / 发送历史":
        "概覽 / 即時資料 / 轉發設定 / 手動傳送 / 傳送歷史",
      "正文 · 对比度 &gt; 4.5:1": "正文 · 對比度 > 4.5:1",
      "报文控制台 · 沿用现有深色": "報文控制台 · 沿用現有深色",
      排版与栅格: "排版與格線",
      "v__USOPP_VERSION__ · TCP/UDP 数据中转工具": "v__USOPP_VERSION__ · TCP/UDP 資料中轉工具",
      "→ 选择 TCP，任务会出现在「已停止」分组。": "→ 選擇 TCP，任務會出現在「已停止」分組。",
      "：填写": "：填寫",
      "断开服务器 / 停止监听": "斷開伺服器 / 停止監聽",
      "新建 UDP 任务，在": "新建 UDP 任務，在",
      "中填写平台 IP/端口、本地端口；": "中填寫平台 IP/連接埠、本機連接埠；",
      "由终端上报自动回填，只读显示，1 分钟未上报自动清除。":
        "由終端上報自動回填，唯讀顯示，1 分鐘未上報自動清除。",
      "后端口立即释放，状态灯回到「未开启监听」，底部状态栏显示「已停止 · 未开启监听」。":
        "後連接埠立即釋放，狀態燈回到「未開啟監聽」，底部狀態列顯示「已停止 · 未開啟監聽」。",
      "平台 → 终端；": "平台 → 終端；",
      "终端 → 平台。时间戳精确到毫秒。": "終端 → 平台。時間戳精確到毫秒。",
      勾选: "勾選",
      协议实时解析: "協定即時解析",
      "转发配置 → 转发与解析": "轉發設定 → 轉發與解析",
      按: "按",
      "⑥ 窗口与语言": "⑥ 視窗與語言",
      "按 Cmd + ,（Windows / Linux 为 Ctrl + ,）打开设置；设置 → 通用 → 语言可切换简体中文、繁体中文与 English，立即生效。":
        "按 Cmd + ,（Windows / Linux 為 Ctrl + ,）開啟設定；設定 → 通用 → 語言可切換簡體中文、繁體中文與 English，立即生效。",
      "首次关闭窗口可选择最小化到托盘或退出（之后按选择执行）；隐藏后点击托盘图标或托盘菜单「显示窗口」可重新唤起，菜单「退出」直接退出应用。":
        "首次關閉視窗時可選擇最小化到托盤或退出（之後依選擇執行）；隱藏後點擊托盤圖示或托盤選單「顯示 / 隱藏視窗」可重新喚起，選單「退出」直接結束應用程式。",
      常见问题: "常見問題",
      通用: "通用",
      快捷键: "快速鍵",
      数据管理: "資料管理",
      "选择应用显示语言，立即生效": "選擇顯示語言，立即生效",
      转发默认: "轉發預設",
      链路异常断开后自动尝试恢复连接: "鏈路異常斷開後自動嘗試恢復連線",
      已实现: "已實作",
      "Usopp v__USOPP_VERSION__ · 已是最新版本": "Usopp v__USOPP_VERSION__ · 已是最新版本",
      恢复默认: "還原預設",
      "当前已是最新版本 v__USOPP_VERSION__": "目前已是最新版本 v__USOPP_VERSION__",
      保存名称: "儲存名稱",
      设计说明: "設計說明",
      繁體中文: "繁體中文",

      // ---- i18n 审计补齐 P1/P2：源码链接、关闭询问弹窗、帮助协议段、排版说明、配置页标签、窗口按钮 ----
      "源码 · CNB": "原始碼 · CNB",
      "源码 · GitHub": "原始碼 · GitHub",
      "Usopp v__USOPP_VERSION__ · 检查更新请前往「更新」页":
        "Usopp v__USOPP_VERSION__ · 請至「更新」頁檢查更新",
      "关闭 Usopp": "關閉 Usopp",
      "关闭窗口后希望 Usopp 如何处理？": "關閉視窗後希望 Usopp 如何處理？",
      "最小化到托盘（后台运行）": "最小化到托盤（背景執行）",
      "关闭#按钮": "關閉",
      "中选择协议：TCP 任务可选 JT/T 808-2011 / 2013 / 2019、JT/T 1078-2016、EWin TA200 扩展；UDP 任务可选博实结 2929；两者均可选择不解析。":
        "，選擇協定：TCP 任務可選 JT/T 808-2011 / 2013 / 2019、JT/T 1078-2016、EWin TA200 擴充；UDP 任務可選博實結 2929；兩者均可選擇不解析。",
      "正文 14px / 标签 12px / 数值 25px；图标栏 56px，任务栏 288px（可拖动 200–360px，双击复位），圆角 10px；\n        页面内边距 20–24px，卡片间距 16px。字体：-apple-system / PingFang SC；报文区等宽字体。":
        "正文 14px / 標籤 12px / 數值 25px；圖示列 56px，任務列 288px（可拖曳 200–360px，按兩下重設），圓角 10px；\n        頁面內邊距 20–24px，卡片間距 16px。字型：-apple-system / PingFang SC；報文區等寬字型。",
      与平台连接: "與平台連線",
      与终端连接: "與終端連線",
      转发与解析: "轉發與解析",
      动态接入: "動態接入",
      转发模式: "轉發模式",
      生效中: "生效中",
      接收超时提示: "接收逾時提示",
      最小化窗口: "最小化視窗",
      最大化窗口: "最大化視窗",
      还原窗口: "還原視窗",
      关闭窗口: "關閉視窗",
      // ---- 图表单位 / 空态：unit 含前导空格（数值拼接用），key 必须逐字含该空格 ----
      " 条/s": " 則/s",
      " 个": " 個",
      " MB": " MB",
      转发内存: "轉發記憶體",
      "暂无数据源 / 未采集": "無資料來源 / 未採集",

      // ---- 補齊：後端 relay://status / relay://error 訊息（前端按 message 原文查表）----
      "服务器端 … 已经断开": "伺服器 … 已斷線",
      "平台连接异常，读取失败": "平台連線異常，讀取失敗",
      "已开始监听，等待终端接入": "已開始監聽，等待終端接入",
      终端连接已由新接入替换: "終端連線已由新接入取代",
      "终端已接入，开始双向透传": "終端已接入，開始雙向透傳",
      "终端已接入，等待平台连接": "終端已接入，等待平台連線",
      "终端连接已断开，等待重新接入": "終端連線已斷開，等待重新接入",
      "终端连接异常，读取失败": "終端連線異常，讀取失敗",
      终端已接入: "終端已接入",
      "服务器套接字连接已经关闭.": "伺服器通訊端連線已關閉.",
      "中转实例已停止，端口已释放": "中轉實例已停止，連接埠已釋放",
      "UDP 已开启，等待终端上报": "UDP 已開啟，等待終端回報",
      "UDP 接收失败": "UDP 接收失敗",
      "UDP 转发失败": "UDP 轉發失敗",
      "终端超时未上报，已断开": "終端逾時未回報，已斷開",
      "UDP关闭.": "UDP 已關閉.",
      双向透传中: "雙向透傳中",
      "报文 {size} 字节超过上限 {limit} 字节（已完整保留，未截断）":
        "報文 {size} 位元組超過上限 {limit} 位元組（已完整保留，未截斷）",
      "报文 {size} 字节超过接收上限 {limit} 字节（已完整保留，未截断）":
        "報文 {size} 位元組超過接收上限 {limit} 位元組（已完整保留，未截斷）",
      "本地监听端口 {port} 已被占用": "本機監聽連接埠 {port} 已被佔用",
      "本地监听端口 {port} 绑定失败: {err}": "本機監聽連接埠 {port} 綁定失敗: {err}",
      "本地监听端口不能为 0": "本機監聽連接埠不能為 0",
      "UDP 接收失败: {err}": "UDP 接收失敗: {err}",
      "UDP 转发失败: {err}": "UDP 轉發失敗: {err}",
      "写入平台失败: {err}": "寫入平台失敗: {err}",
      "写入终端失败: {err}": "寫入終端失敗: {err}",
      "平台读取失败: {err}": "平台讀取失敗: {err}",
      "终端读取失败: {err}": "終端讀取失敗: {err}",
      "监听终端失败: {err}": "監聽終端失敗: {err}",
      用户主动断开平台连接: "使用者主動中斷平台連線",
      用户主动关闭本地监听: "使用者主動關閉本機監聽",
      "{reason} · 另有 {count} 次同类事件被抑制": "{reason} · 另有 {count} 次同類事件被抑制",

      // ---- 補齊：結果欄/狀態標籤（#語境 消歧，避免把狀態譯成動詞）----
      "异常#结果": "異常",
      "断开#结果": "已斷開",
      "关闭#结果": "已關閉",
      "监听#结果": "監聽中",
      "连接#结果": "已連線",
      "运行#结果": "運行中",
      状态更新: "狀態更新",
      异常: "異常",
      运行: "運行",
      停止: "停止",

      // ---- 補齊：RelayError / ApiResponse 使用者可見錯誤 ----
      "端口已被占用，请更换端口": "連接埠已被佔用，請更換連接埠",
      "平台未连接，无法发送": "平台未連線，無法傳送",
      "终端未连接或未配置终端地址，无法发送": "終端未連線或未設定終端位址，無法傳送",
      "实例已在运行，请勿重复启动": "實例已在運行，請勿重複啟動",
      "参数无效: {detail}": "參數無效: {detail}",
      "输入输出错误: {detail}": "輸入輸出錯誤: {detail}",
      "连接平台失败: {detail}": "連線平台失敗: {detail}",
      已取消导出: "已取消匯出",
      不支持的源码地址: "不支援的原始碼位址",
      "打开浏览器失败: {err}": "開啟瀏覽器失敗: {err}",
      更新端点不可用: "更新端點不可用",
      "设置开机自启失败：{err}": "設定開機自啟失敗：{err}",
      "读取开机自启状态失败：{err}": "讀取開機自啟狀態失敗：{err}",
      系统不支持开机自启: "系統不支援開機自啟",
      运行时记录器不可用: "運行時記錄器不可用",
      中转实例管理器不可用: "中轉實例管理器不可用",
      "最终选择只能是 tray 或 exit": "最終選擇只能是 tray 或 exit",

      // ---- 補齊：橋接層通知/錯誤 + 主控台 UI ----
      "设置保存失败，请检查本机配置是否可写": "設定儲存失敗，請檢查本機設定是否可寫入",
      "设置已恢复默认值，但保存失败，请检查本机配置":
        "設定已還原為預設值，但儲存失敗，請檢查本機設定",
      "已保存为 JSON 文件：{path}": "已儲存為 JSON 檔案：{path}",
      "操作失败，请检查当前任务状态": "操作失敗，請檢查目前任務狀態",
      "任务不存在，无法导出配置": "任務不存在，無法匯出設定",
      "运行中不允许切换协议，请先停止转发": "運行中不可切換協定，請先停止轉發",
      查看报文解析: "查看報文解析",
      复制原始报文: "複製原始報文",
      "点击折叠 / 展开": "點擊摺疊 / 展開",
      "单击切换 · 双击重命名": "單擊切換 · 雙擊重新命名",
      "RR（平台→终端）": "RR（平台 → 終端）",
      "LR（终端→平台）": "LR（終端 → 平台）",
      " 条 · ": " 條 · ",
      "共 ": "共 ",
      " 条": " 條",
    },
  };

  var currentLocale = DEFAULT_LOCALE;
  var listeners = [];

  /** 合法 locale 判断；非法值一律回退 zh-CN。 */
  function isValidLocale(locale) {
    return typeof locale === "string" && SUPPORTED_LOCALES.indexOf(locale) >= 0;
  }

  /** 去掉「#语境」后缀得到基础 key。 */
  function baseKey(key) {
    var idx = key.indexOf("#");
    return idx >= 0 ? key.slice(0, idx) : key;
  }

  /** 读取整包快照；localStorage 不可用/损坏一律返回 null。 */
  function readStore() {
    try {
      var storage = global.localStorage;
      var raw = storage && storage.getItem(STORAGE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  /** 内部：从 localStorage 读取并校验语言偏好。 */
  function _readStoredLocale() {
    var store = readStore();
    var locale = store ? store.language : null;
    return isValidLocale(locale) ? locale : DEFAULT_LOCALE;
  }

  /** 内部：读-改-写持久化语言偏好，绝不覆盖 tasks 等其它字段。 */
  function _persistLocale(locale) {
    if (!isValidLocale(locale)) return;
    try {
      var storage = global.localStorage;
      if (!storage) return;
      var store = readStore() || {};
      store.language = locale;
      storage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch {
      // 隐私模式 / 配额耗尽：静默降级，不阻断语言切换。
    }
  }

  /** 内部：{name} 占位符插值；未提供的参数保留原占位符。 */
  function _interpolate(str, params) {
    if (!params) return str;
    return String(str).replace(/\{(\w+)\}/g, function (match, name) {
      return Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match;
    });
  }

  /** 查词表：先查完整 key，再回退去掉 #语境 的基础 key；未命中返回 null。 */
  function lookup(locale, key) {
    var dict = DICTS[locale];
    if (!dict) return null;
    if (Object.prototype.hasOwnProperty.call(dict, key)) return dict[key];
    var base = baseKey(key);
    if (base !== key && Object.prototype.hasOwnProperty.call(dict, base)) return dict[base];
    return null;
  }

  /**
   * 把译文里的版本占位符换成 Vite 注入的真实版本号（window.USOPP_VERSION）。
   * 词表 key / value 必须保留 token 才能跨版本命中；只有输出时才插值。
   * 无 window.USOPP_VERSION（如 node 单测）时原样返回，避免把 token 变成空串。
   */
  function resolveVersion(value) {
    if (typeof value !== "string" || value.indexOf("__USOPP_VERSION__") < 0) return value;
    var version = global.USOPP_VERSION;
    if (typeof version !== "string" || !version) return value;
    return value.split("__USOPP_VERSION__").join(version);
  }

  /**
   * 翻译。查找链：DICTS[locale][key] → DICTS[locale][baseKey] → baseKey 自身。
   * 未命中仍插值并返回基础 key，永不空白；已是译文的串不命中中文 key，可安全重复调用。
   */
  function t(key, params) {
    if (key === null || key === undefined) return "";
    var str = String(key);
    var translated = lookup(currentLocale, str);
    if (translated === null) translated = baseKey(str);
    return resolveVersion(_interpolate(translated, params));
  }

  /**
   * 切换语言：校验 → 持久化 → 设 <html lang> → 通知监听器 → applyLocale(document)。
   * 非法 locale 返回 false 且无任何副作用。
   */
  function setLocale(locale) {
    if (!isValidLocale(locale)) return false;
    currentLocale = locale;
    _persistLocale(locale);
    try {
      if (global.document && global.document.documentElement) {
        global.document.documentElement.lang = locale;
      }
    } catch {
      // 无 DOM 环境（如 node 单测）忽略。
    }
    listeners.slice().forEach(function (cb) {
      try {
        cb(locale);
      } catch {
        // 单个监听器异常不影响其它监听器。
      }
    });
    applyLocale(global.document);
    return true;
  }

  /** 注册语言变更回调，返回取消订阅函数。 */
  function onLocaleChange(cb) {
    if (typeof cb !== "function") return function () {};
    listeners.push(cb);
    return function () {
      var i = listeners.indexOf(cb);
      if (i >= 0) listeners.splice(i, 1);
    };
  }

  function queryAll(scope, selector) {
    if (!scope || typeof scope.querySelectorAll !== "function") return [];
    return Array.prototype.slice.call(scope.querySelectorAll(selector));
  }

  /** 收集 root 子树内的文本节点：优先 TreeWalker，缺失时递归兜底。 */
  function collectTextNodes(doc, root) {
    var out = [];
    if (doc && typeof doc.createTreeWalker === "function") {
      var walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */, null, false);
      var node = walker.nextNode();
      while (node) {
        out.push(node);
        node = walker.nextNode();
      }
    } else {
      (function walk(node) {
        if (!node) return;
        if (node.nodeType === 3) {
          out.push(node);
          return;
        }
        var children = node.childNodes || [];
        for (var i = 0; i < children.length; i++) walk(children[i]);
      })(root);
    }
    return out;
  }

  /**
   * 动态 scope 内文本节点的原始 key（WeakMap<Text,key>）。设计 §5.3 要求「每次从原始 key 重算」：
   * 首次命中词表 key 时记下 key，后续 locale 切换据此重算，避免译文不再等于中文 key 而卡在旧语言。
   * 用 WeakMap：节点被 innerHTML 重建后自动失效，下次命中重新记录；不污染 DOM 属性。
   * 数据性文本（IP/数值/术语/任务名）永不命中词表 key，不会被记录，天然不误翻。
   */
  var scopeNodeKeys = new WeakMap();

  /** 计算「保留节点首尾空白 + 当前译文」的最终文本。 */
  function valueWithWhitespace(node, translated) {
    var raw = node.nodeValue;
    var leading = /^\s*/.exec(raw)[0];
    var trailing = /\s*$/.exec(raw)[0];
    return leading + translated + trailing;
  }

  /** scope 文本节点：仅当 trim 后恰好命中词表 key 才返回替换值（保留前后空白）。 */
  function translateScopeText(raw) {
    if (raw === null || raw === undefined) return null;
    var trimmed = String(raw).trim();
    if (!trimmed) return null;
    var translated = lookup(currentLocale, trimmed);
    if (translated === null) return null;
    var leading = /^\s*/.exec(raw)[0];
    var trailing = /\s*$/.exec(raw)[0];
    return leading + resolveVersion(translated) + trailing;
  }

  /**
   * 批量应用翻译到 DOM。三类标记：
   *  1) [data-i18n]              → 读属性原始 key，每次 t(key) 重算写回，保留子元素与首尾空白
   *  2) [data-i18n-title|placeholder|aria-label] / 通用 [data-i18n-attr="attr:key"] → 属性
   *  3) [data-i18n-scope] 子树   → TreeWalker：首次 trim 命中记 key，此后按 key 重算
   * 末尾同步 document.documentElement.lang。可安全重复调用（幂等）。
   */
  function applyLocale(root) {
    var doc = global.document;
    if (!doc) return;
    var scope = root || doc;

    // 1) 文本标记：原始 key 就在属性里（T02 已存中文原文），每次从 key 重算，
    //    不再依赖「当前文本 === key」。只写直接文本节点，混合内容中的 <svg>/<span> 保留。
    queryAll(scope, "[data-i18n]").forEach(function (el) {
      var key = el.getAttribute("data-i18n");
      if (key === null) return;
      var value = t(key);
      var children = el.childNodes || [];
      for (var i = 0; i < children.length; i++) {
        var node = children[i];
        // 仅直接文本节点（T02 保证每个 [data-i18n] 至多一个），<svg>/<span> 子元素保留。
        // 无条件从属性 key 重算写回，不依赖当前文本是否为 key，保证反复切换不卡旧语言。
        if (node.nodeType === 3) node.nodeValue = valueWithWhitespace(node, value);
      }
    });

    // 2) 属性标记（设计 §3.1 的三个专用标记）。
    var attrMarkers = ["title", "placeholder", "aria-label"];
    attrMarkers.forEach(function (attr) {
      var marker = "data-i18n-" + attr;
      queryAll(scope, "[" + marker + "]").forEach(function (el) {
        var key = el.getAttribute(marker);
        if (key === null) return;
        el.setAttribute(attr, t(key));
      });
    });

    // 2b) 通用属性标记兼容：[data-i18n-attr="attr:key"]，多个用 | 分隔。
    queryAll(scope, "[data-i18n-attr]").forEach(function (el) {
      var spec = el.getAttribute("data-i18n-attr");
      if (!spec) return;
      spec.split("|").forEach(function (pair) {
        var sep = pair.indexOf(":");
        if (sep <= 0) return;
        var attr = pair.slice(0, sep).trim();
        var key = pair.slice(sep + 1).trim();
        if (attr && key) el.setAttribute(attr, t(key));
      });
    });

    // 3) 动态作用域：TreeWalker 遍历文本节点。首次 trim 命中词表 key 时用 WeakMap 记住 key，
    //    此后每次从该 key 重算（设计 §5.3），避免译文不再是中文 key 而卡在旧语言。
    //    节点被 innerHTML 重建后 WeakMap 条目自然失效，下次命中重新记录。术语/数据永不命中，天然不误伤。
    queryAll(scope, "[data-i18n-scope]").forEach(function (container) {
      var pending = [];
      collectTextNodes(doc, container).forEach(function (node) {
        var rememberedKey = scopeNodeKeys.get(node);
        if (typeof rememberedKey === "string") {
          // 已记录：从原始 key 重算当前 locale 译文（保留首尾空白）。
          pending.push([node, valueWithWhitespace(node, t(rememberedKey))]);
          return;
        }
        var value = translateScopeText(node.nodeValue);
        if (value !== null) {
          // 首次命中：记下 trim 后的原始 key。
          scopeNodeKeys.set(node, String(node.nodeValue).trim());
          pending.push([node, value]);
        }
      });
      // 先收集后写入，避免遍历过程中文本节点被 splinter 影响。
      pending.forEach(function (item) {
        item[0].nodeValue = item[1];
      });
    });

    try {
      if (doc.documentElement) doc.documentElement.lang = currentLocale;
    } catch {
      // 无 DOM 环境忽略。
    }
  }

  var api = {
    SUPPORTED_LOCALES: SUPPORTED_LOCALES,
    DEFAULT_LOCALE: DEFAULT_LOCALE,
    getLocale: function () {
      return currentLocale;
    },
    setLocale: setLocale,
    t: t,
    applyLocale: applyLocale,
    onLocaleChange: onLocaleChange,
    dictionaries: DICTS,
    // 内部方法（下划线前缀，测试可 stub，业务勿用）：
    _readStoredLocale: _readStoredLocale,
    _persistLocale: _persistLocale,
    _interpolate: _interpolate,
  };

  // head 同步读取偏好（此时 body 尚未解析，不触碰 DOM 文本）。
  currentLocale = _readStoredLocale();
  try {
    if (global.document && global.document.documentElement) {
      global.document.documentElement.lang = currentLocale;
    }
  } catch {
    // 无 DOM 环境忽略。
  }

  global.USOPP_I18N = api;
})(window);
