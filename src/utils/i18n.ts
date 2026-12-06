/**
 * 轻量多语言层：默认简体中文，运行时切换 zh-CN / zh-TW / en-US。
 *
 * 设计约束：
 * - 真实桌面入口是 index.html 的经典 IIFE，文案散落在 HTML 文本、动态 innerHTML
 *   与 toast 中。逐处加 key 成本极高且容易漏，因此以「中文源文」为 key 建词典，
 *   用 DOM 遍历 + MutationObserver 统一翻译文本节点与可见属性。
 * - 每个节点首次翻译前保存原文；切回 zh-CN 时按原文还原，避免累积失真。
 * - 设置字段 language 是唯一真源；prototypeBridge 在启动恢复、单项修改与
 *   恢复默认时调用 setLocale，本模块只负责渲染层，不参与持久化。
 */

export type Locale = "zh-CN" | "zh-TW" | "en-US";

export const SUPPORTED_LOCALES: readonly Locale[] = ["zh-CN", "zh-TW", "en-US"];

const ALIASES: Record<string, Locale> = {
  zh: "zh-CN",
  zh_cn: "zh-CN",
  zhcn: "zh-CN",
  zh_hans: "zh-CN",
  zh_hant: "zh-TW",
  zh_tw: "zh-TW",
  zhtw: "zh-TW",
  "zh-hant": "zh-TW",
  en: "en-US",
  en_us: "en-US",
  enus: "en-US",
};

/** 归一化语言码：未知值一律回退简体中文。 */
export function normalizeLocale(value: unknown): Locale {
  if (typeof value !== "string") return "zh-CN";
  const direct = value.trim();
  if ((SUPPORTED_LOCALES as readonly string[]).includes(direct)) return direct as Locale;
  return ALIASES[direct.toLowerCase().replace(/-/g, "_")] ?? "zh-CN";
}

/** [繁体中文, 英文]。源文统一用界面里的简体中文原文。 */
const RAW: Record<string, [string, string]> = {
  "Usopp · 布局重设计交互原型": ["Usopp · 版面重設計互動原型", "Usopp · Relay Console"],
  布局重设计交互原型: ["版面重設計互動原型", "Relay Console"],
  // 导航与通用动作
  概览: ["概覽", "Overview"],
  实时数据: ["即時數據", "Live Data"],
  转发配置: ["轉發設定", "Relay Config"],
  手动发送: ["手動發送", "Manual Send"],
  发送历史: ["發送歷史", "Send History"],
  运行概览: ["執行概覽", "Overview"],
  功能导航: ["功能導覽", "Navigation"],
  使用帮助: ["使用說明", "Help"],
  打开帮助: ["開啟說明", "Open Help"],
  设置: ["設定", "Settings"],
  中转任务: ["中轉任務", "Relay Tasks"],
  新建任务: ["新建任務", "New Task"],
  "现场 A 通道": ["現場 A 通道", "Site A Channel"],
  新建中转任务: ["新建中轉任務", "New relay task"],
  "新建 TCP 任务": ["新建 TCP 任務", "New TCP task"],
  "新建 UDP 任务": ["新建 UDP 任務", "New UDP task"],
  收起侧栏: ["收起側欄", "Collapse sidebar"],
  "显示 / 隐藏任务栏": ["顯示 / 隱藏任務欄", "Show / hide task list"],
  筛选任务名称: ["篩選任務名稱", "Filter by name"],
  "筛选任务名称 / 地址 / 协议": [
    "篩選任務名稱 / 位址 / 協定",
    "Filter by name / address / protocol",
  ],
  清除筛选: ["清除篩選", "Clear filter"],
  个运行中: ["個執行中", "running"],
  运行中: ["執行中", "Running"],
  已停止: ["已停止", "Stopped"],
  转发中: ["轉發中", "Relaying"],
  未启动: ["未啟動", "Not started"],
  启动转发: ["啟動轉發", "Start Relay"],
  停止转发: ["停止轉發", "Stop Relay"],
  删除: ["刪除", "Delete"],
  删除当前任务: ["刪除當前任務", "Delete current task"],
  取消: ["取消", "Cancel"],
  关闭: ["關閉", "Close"],
  保存名称: ["儲存名稱", "Save Name"],
  保存参数: ["儲存參數", "Export Config"],
  清空: ["清空", "Clear"],
  导出: ["匯出", "Export"],
  检测更新: ["檢查更新", "Check Updates"],
  检测是否有新版本: ["檢查是否有新版本", "Check for a new version"],
  检测中: ["檢查中", "Checking"],
  "正在检测更新…": ["正在檢查更新…", "Checking for updates…"],
  已是最新版本: ["已是最新版本", "You are up to date"],
  "检测完成：": ["檢查完成：", "Update check finished: "],
  检测更新失败: ["檢查更新失敗", "Update check failed"],
  模拟数据: ["模擬數據", "Demo Data"],
  开启后显示模拟报文与图表数据: [
    "開啟後顯示模擬報文與图表數據",
    "Show simulated packets and chart data",
  ],
  模拟数据已开启: ["模擬數據已開啟", "Demo data on"],
  模拟数据已关闭: ["模擬數據已關閉", "Demo data off"],
  "拖动调整任务栏宽度 · 双击复位": [
    "拖動調整任務欄寬度 · 雙擊復位",
    "Drag to resize · double-click to reset",
  ],

  // 概览
  活动: ["活動", "Activity"],
  连接详情: ["連線詳情", "Connection Details"],
  运行时间: ["執行時間", "Uptime"],
  收发报文: ["收發報文", "Packets"],
  转发流量: ["轉發流量", "Relay Traffic"],
  连接状态: ["連線狀態", "Connections"],
  自: ["自", "Since "],
  当前未运行: ["當前未執行", "Not running"],
  "本任务累计，未截断": ["本任務累計，未截斷", "Task total, untruncated"],
  平台与终端均已连接: ["平台與終端均已連線", "Both platform and terminal connected"],
  仅一端连接: ["僅一端連線", "One side connected"],
  两端均未连接: ["兩端均未連線", "Neither side connected"],
  双向透传: ["雙向透傳", "Bidirectional"],
  仅显示不转发: ["僅顯示不轉發", "Display only"],
  平台地址: ["平台位址", "Platform Address"],
  本地监听端口: ["本機監聽埠", "Local Listen Port"],
  终端地址: ["終端位址", "Terminal Address"],
  动态接入: ["動態接入", "Dynamic"],
  "URL（可选）": ["URL（選用）", "URL (optional)"],
  未配置: ["未設定", "Not configured"],
  转发模式: ["轉發模式", "Relay Mode"],
  仅本地显示: ["僅本機顯示", "Local display only"],
  生效中: ["生效中", "Active"],
  已关闭: ["已關閉", "Off"],
  接收超时提示: ["接收逾時提示", "Receive Timeout"],
  基于连接态判定: ["基於連線狀態判定", "Based on connection state"],
  接收字符限制: ["接收字元限制", "Receive Char Limit"],
  不限: ["不限", "Unlimited"],
  "超限仅提示，不截断": ["超限僅提示，不截斷", "Warning only, no truncation"],
  项目: ["項目", "Item"],
  当前值: ["當前值", "Current Value"],
  状态: ["狀態", "Status"],
  已连接: ["已連線", "Connected"],
  未连接: ["未連線", "Disconnected"],
  监听中: ["監聽中", "Listening"],
  未监听: ["未監聽", "Not listening"],
  转发目标: ["轉發目標", "Forward target"],
  已接入: ["已接入", "Connected"],
  等待接入: ["等待接入", "Waiting"],
  秒: ["秒", " s"],
  字节: ["位元組", "bytes"],
  平台: ["平台", "Platform"],
  终端: ["終端", "Terminal"],
  本地: ["本機", "Local"],
  端口: ["埠", "Port"],
  协议: ["協定", "Protocol"],

  // 图表
  报文速率: ["報文速率", "Packet Rate"],
  连接数: ["連線數", "Connections"],
  转发内存: ["轉發記憶體", "Relay Memory"],
  网络吞吐: ["網路吞吐量", "Network Throughput"],
  "RR 平台→终端": ["RR 平台→終端", "RR Platform→Terminal"],
  "LR 终端→平台": ["LR 終端→平台", "LR Terminal→Platform"],
  活动连接: ["活動連線", "Active"],
  "暂无数据源 / 未采集": ["暫無資料來源 / 未採樣", "No data source / not sampled"],
  " 条/s": [" 條/s", " pkt/s"],
  " 个": [" 個", ""],
  " MB": [" MB", " MB"],

  // 实时数据
  搜索报文或: ["搜尋報文或", "Search packets or"],
  "默认开启；向上滚动报文区会自动关闭": [
    "預設開啟；向上捲動報文區會自動關閉",
    "On by default; scroll up in the packet area to turn off",
  ],
  自动滚动: ["自動捲動", "Auto Scroll"],
  滚动: ["捲動", "Scroll"],
  十六进制显示: ["十六進位顯示", "Hex Display"],
  十六进制: ["十六進位", "Hex"],
  清空显示区: ["清空顯示區", "Clear display"],
  导出报文日志: ["匯出報文日誌", "Export packet log"],
  灰色为连接事件: ["灰色為連線事件", "gray = connection events"],
  "条 ·": ["條 ·", "entries ·"],
  报文解析: ["報文解析", "Packet Parser"],
  帧信息: ["訊框資訊", "Frame Info"],
  业务字段: ["業務欄位", "Business Fields"],
  原始报文: ["原始報文", "Raw Packet"],
  复制: ["複製", "Copy"],
  解析: ["解析", "Parse"],

  // 转发配置
  "每个任务独立承载一个中转实例，配置互不影响": [
    "每個任務獨立承載一個中轉實例，設定互不影響",
    "Each task runs its own relay instance; configs are isolated",
  ],
  与平台连接: ["與平台連線", "Connect to Platform"],
  "作为 TCP 客户端连接中转平台": ["作為 TCP 用戶端連線中轉平台", "Connect as a TCP client"],
  与终端连接: ["與終端連線", "Connect to Terminal"],
  "监听本地端口，等待终端接入": ["監聽本機埠，等待終端接入", "Listen locally for terminals"],
  "远端 UDP 地址与本地监听端口": ["遠端 UDP 位址與本機監聽埠", "Remote UDP address and local port"],
  "终端（转发目标）": ["終端（轉發目標）", "Terminal (Forward Target)"],
  本地报文的转发目的地: ["本機報文的轉發目的地", "Destination of local packets"],
  转发与解析: ["轉發與解析", "Relay & Parsing"],
  按传输模式选择协议并设置接收参数: [
    "依傳輸模式選擇協定並設定接收參數",
    "Choose a protocol and receive settings",
  ],
  协议类型: ["協定類型", "Protocol"],
  解析说明: ["解析說明", "Parsing Notes"],
  "接收字符（字节）": ["接收字元（位元組）", "Receive Chars (bytes)"],
  连接服务器: ["連線伺服器", "Connect"],
  断开服务器: ["中斷伺服器", "Disconnect"],
  开始监听: ["開始監聽", "Start Listening"],
  停止监听: ["停止監聽", "Stop Listening"],
  "开启 UDP": ["開啟 UDP", "Start UDP"],
  "关闭 UDP": ["關閉 UDP", "Stop UDP"],
  平台已连接: ["平台已連線", "Platform connected"],
  未开启监听: ["未開啟監聽", "Not listening"],
  等待连接: ["等待連線", "Waiting for connection"],
  已连接平台: ["已連線平台", "Platform connected: "],
  "已开始监听，等待接入": ["已開始監聽，等待接入", "Listening; waiting for a terminal"],
  已断开平台连接: ["已中斷平台連線", "Platform disconnected"],
  已停止监听: ["已停止監聽", "Listening stopped"],
  "IP 或域名": ["IP 或網域名稱", "IP or hostname"],
  "本地收到的报文转发至此地址；「发送至终端」也发往此地址。": [
    "本機收到的報文轉發至此位址；「發送至終端」也發往此位址。",
    'Local packets are forwarded here; "Send to Terminal" uses this address too.',
  ],
  "选择一种协议后，数据区每行右侧会出现解析图标，点击可查看详细解析。": [
    "選擇一種協定後，數據區每行右側會出現解析圖示，點擊可查看詳細解析。",
    "Pick a protocol to show a parse icon on each packet row.",
  ],
  "不解析（原始报文）": ["不解析（原始報文）", "No parsing (raw packets)"],
  "移文 TA200 扩展协议": ["移文 TA200 擴充協定", "Yiwen TA200 extension"],
  "博实结 2929（UDP）": ["博實結 2929（UDP）", "BSJ 2929 (UDP)"],
  "已关闭协议解析，显示原始报文": [
    "已關閉協定解析，顯示原始報文",
    "Parsing disabled; showing raw packets",
  ],
  已切换协议为: ["已切換協定為", "Protocol switched to "],
  "，点击报文解析图标查看详情": [
    "，點擊報文解析圖示查看詳情",
    "; click the parse icon for details",
  ],

  // 手动发送与历史
  "勾选目标后发送 UTF-8 文本；未勾选或内容为空会给出提示": [
    "勾選目標後傳送 UTF-8 文字；未勾選或內容為空會給出提示",
    "Select a target and send UTF-8 text; empty content or no target shows a hint",
  ],
  报文发送: ["報文發送", "Send Packet"],
  "当前任务：": ["當前任務：", "Current task: "],
  发送至平台: ["發送至平台", "Send to Platform"],
  "发往平台的报文，例如：": ["發往平台的報文，例如：", "Packet to platform, e.g. "],
  发送: ["發送", "Send"],
  发送至终端: ["發送至終端", "Send to Terminal"],
  "发往终端的报文，例如：": ["發往終端的報文，例如：", "Packet to terminal, e.g. "],
  "两个目标各自保留报文，不会互相覆盖。TCP 发往已接入终端；UDP 发往所配置的终端 IP / 端口。": [
    "兩個目標各自保留報文，不會互相覆蓋。TCP 發往已接入終端；UDP 發往所設定的終端 IP / 埠。",
    "Each target keeps its own packet. TCP goes to the connected terminal; UDP to the configured IP/port.",
  ],
  "报文草稿（可选）": ["報文草稿（選用）", "Packet Draft (optional)"],
  "长报文或临时内容，可一键填入任一目标": [
    "長報文或臨時內容，可一鍵填入任一目標",
    "Long or temporary content; fill either target in one click",
  ],
  填入平台: ["填入平台", "Fill Platform"],
  填入终端: ["填入終端", "Fill Terminal"],
  "不直接发送，避免误发": ["不直接傳送，避免誤發", "Does not send directly"],
  "最近发送（当前任务）": ["最近傳送（當前任務）", "Recent Sends (Current Task)"],
  "按时间倒序；哪些内容真正发出了一目了然": [
    "依時間倒序；哪些內容真正發出一目瞭然",
    "Newest first; sent items are easy to spot",
  ],
  清空历史: ["清空歷史", "Clear History"],
  清空所有任务的发送记录: ["清空所有任務的傳送記錄", "Clear send records for all tasks"],
  所有任务的发送历史已清空: ["所有任務的發送歷史已清空", "Send history cleared for all tasks"],
  目标: ["目標", "Target"],
  内容: ["內容", "Content"],
  时间: ["時間", "Time"],
  暂无发送记录: ["暫無傳送記錄", "No sends yet"],
  "平台 (LR)": ["平台 (LR)", "Platform (LR)"],
  "终端 (RR)": ["終端 (RR)", "Terminal (RR)"],
  "平台（LR）": ["平台（LR）", "Platform (LR)"],
  "终端（RR）": ["終端（RR）", "Terminal (RR)"],
  已发送至: ["已傳送至", "Sent to "],
  字节数: ["位元組數", " bytes"],
  发送历史已清空: ["發送歷史已清空", "Send history cleared"],

  // 设置
  通用: ["一般", "General"],
  快捷键: ["快速鍵", "Shortcuts"],
  关于: ["關於", "About"],
  连接与转发: ["連線與轉發", "Connection & Relay"],
  界面与显示: ["介面與顯示", "Appearance"],
  更新: ["更新", "Updates"],
  数据与隐私: ["資料與隱私", "Data & Privacy"],
  数据管理: ["資料管理", "Data Management"],
  没有匹配的设置项: ["沒有符合的設定項目", "No matching settings"],
  常规: ["一般", "Common"],
  语言: ["語言", "Language"],
  "选择应用显示语言，切换后立即生效": [
    "選擇應用程式顯示語言，切換後立即生效",
    "Choose the display language; changes apply immediately",
  ],
  界面语言: ["介面語言", "Interface language"],
  界面语言已设为: ["介面語言已設為", "Interface language set to "],
  字体大小: ["字型大小", "Font Size"],
  "即时缩放界面，第 2 档为默认": [
    "即時縮放介面，第 2 階為預設",
    "Scale the UI instantly; level 2 is default",
  ],
  小: ["小", "Small"],
  默认: ["預設", "Default"],
  大: ["大", "Large"],
  开机启动: ["開機啟動", "Start at Login"],
  "登录系统后自动运行 Usopp": ["登入系統後自動執行 Usopp", "Run Usopp automatically after login"],
  关闭时最小化到托盘: ["關閉時最小化到系統托盤", "Minimize to Tray on Close"],
  "关闭窗口不退出应用，托盘图标可重新唤起": [
    "關閉視窗不會離開應用程式，可從托盤圖示重新喚起",
    "Closing the window hides the app; restore it from the tray",
  ],
  权限: ["權限", "Permissions"],
  允许锁屏运行: ["允許鎖屏執行", "Run When Locked"],
  "锁屏运行为记录偏好；Windows 下防休眠在转发中保持唤醒": [
    "鎖屏執行為記錄偏好；Windows 下防休眠在轉發中保持喚醒",
    "Locked-screen run is a saved preference; Windows stays awake during relay",
  ],
  运行时防止系统休眠: ["執行時防止系統休眠", "Prevent Sleep While Running"],
  "Windows 下转发任务运行时保持唤醒；macOS / Linux 记录偏好不生效": [
    "Windows 下轉發任務執行時保持喚醒；macOS / Linux 僅記錄偏好",
    "Keeps Windows awake while relaying; preference-only on macOS/Linux",
  ],
  网络代理: ["網路代理", "Network Proxy"],
  "仅记录偏好；TCP/UDP 透明转发不经代理，当前不改变实际链路": [
    "僅記錄偏好；TCP/UDP 透明轉發不經代理，目前不改變實際鏈路",
    "Preference only; TCP/UDP transparent relay does not use a proxy",
  ],
  直接连接: ["直接連線", "Direct"],
  使用系统代理: ["使用系統代理", "Use System Proxy"],
  自定义代理: ["自訂代理", "Custom Proxy"],
  转发默认: ["轉發預設", "Relay Defaults"],
  新建任务默认协议: ["新建任務預設協定", "Default Protocol for New Tasks"],
  "新建中转任务时预选 TCP 或 UDP": [
    "新建中轉任務時預選 TCP 或 UDP",
    "Preselect TCP or UDP for new tasks",
  ],
  默认开启转发: ["預設開啟轉發", "Enable Relay by Default"],
  "新任务默认勾选「是否转发」": [
    "新任務預設勾選「是否轉發」",
    "New tasks start with forwarding enabled",
  ],
  断线自动重连: ["斷線自動重連", "Auto Reconnect"],
  "当前版本仅记录偏好，断线后请手动重连": [
    "目前版本僅記錄偏好，斷線後請手動重連",
    "Preference only; reconnect manually after a disconnect",
  ],
  数据展示: ["資料顯示", "Data Display"],
  默认十六进制显示: ["預設十六進位顯示", "Hex Display by Default"],
  新建任务默认以十六进制展示报文: [
    "新建任務預設以十六進位顯示報文",
    "New tasks show packets in hex by default",
  ],
  报文自动滚动: ["報文自動捲動", "Auto-scroll Packets"],
  新报文到达时自动滚动到底部: [
    "新報文到達時自動捲動到底部",
    "Scroll to bottom when packets arrive",
  ],
  外观: ["外觀", "Appearance"],
  主题: ["主題", "Theme"],
  "浅色 / 深色 / 跟随系统，即时生效": [
    "淺色 / 深色 / 跟隨系統，立即生效",
    "Light / Dark / System, applied instantly",
  ],
  浅色: ["淺色", "Light"],
  深色: ["深色", "Dark"],
  跟随系统: ["跟隨系統", "System"],
  紧凑模式: ["精簡模式", "Compact Mode"],
  "缩小卡片间距，在一屏内显示更多内容": [
    "縮小卡片間距，在一螢內顯示更多內容",
    "Tighter spacing to fit more on screen",
  ],
  显示连接事件: ["顯示連線事件", "Show Connection Events"],
  "在数据区显示连接、断开等系统事件": [
    "在數據區顯示連線、中斷等系統事件",
    "Show connect/disconnect events in the data view",
  ],
  状态栏显示详细消息: ["狀態列顯示詳細訊息", "Detailed Status Messages"],
  同时给出平台侧与客户端侧的套接字消息: [
    "同時給出平台端與用戶端的通訊端訊息",
    "Show socket messages for both platform and client",
  ],
  任务树默认展开分组: ["任務樹預設展開群組", "Expand Groups by Default"],
  "启动时展开「运行中」和「已停止」": [
    "啟動時展開「執行中」與「已停止」",
    "Expand Running and Stopped at startup",
  ],
  键盘: ["鍵盤", "Keyboard"],
  "快速创建一条 TCP 中转链路": ["快速建立一條 TCP 中轉鏈路", "Create a TCP relay quickly"],
  "快速创建一条 UDP 中转链路": ["快速建立一條 UDP 中轉鏈路", "Create a UDP relay quickly"],
  切换当前任务的转发状态: ["切換當前任務的轉發狀態", "Toggle relay for the current task"],
  "只清报文，不影响活动连接": ["只清報文，不影響活動連線", "Clear packets only; keep connections"],
  在手动发送与实时数据之间切换: [
    "在手動發送與即時數據之間切換",
    "Switch between manual send and live data",
  ],
  "快捷键在当前窗口内生效；输入框/弹窗聚焦时不触发。Windows/Linux 用 Ctrl，macOS 用 ⌘": [
    "快速鍵在目前視窗內生效；輸入框/彈窗聚焦時不觸發。Windows/Linux 用 Ctrl，macOS 用 ⌘",
    "Shortcuts work in this window only; ignored in inputs/dialogs. Ctrl on Windows/Linux, ⌘ on macOS",
  ],
  版本: ["版本", "Version"],
  当前版本: ["目前版本", "Current Version"],
  自动检查更新: ["自動檢查更新", "Auto-check Updates"],
  "启动时检查新版本，也可在工具栏手动检查": [
    "啟動時檢查新版本，也可在工具列手動檢查",
    "Check on startup; also available from the toolbar",
  ],
  更新渠道: ["更新通路", "Update Channel"],
  "稳定版经过完整验证，预览版包含新功能": [
    "穩定版經過完整驗證，預覽版包含新功能",
    "Stable is fully verified; beta includes new features",
  ],
  稳定版: ["穩定版", "Stable"],
  预览版: ["預覽版", "Beta"],
  本地数据: ["本機資料", "Local Data"],
  任务参数: ["任務參數", "Task Parameters"],
  "标签结构、配置与发送历史保存在 usopp-config.txt": [
    "標籤結構、設定與傳送歷史儲存在 usopp-config.txt",
    "Tabs, configs and send history are saved in usopp-config.txt",
  ],
  报文日志: ["報文日誌", "Packet Logs"],
  "清空所有任务的数据区，不影响正在运行的连接": [
    "清空所有任務的數據區，不影響正在執行的連線",
    "Clear data for all tasks without affecting connections",
  ],
  清空日志: ["清空日誌", "Clear Logs"],
  恢复默认设置: ["恢復預設設定", "Restore Defaults"],
  将所有设置恢复为初始值: ["將所有設定恢復為初始值", "Reset all settings to defaults"],
  恢复默认: ["恢復預設", "Reset"],
  "任务参数已导出到 usopp-config.txt": [
    "任務參數已匯出到 usopp-config.txt",
    "Task parameters exported to usopp-config.txt",
  ],
  "TCP/UDP 数据中转工具": ["TCP/UDP 資料中轉工具", "TCP/UDP Data Relay Tool"],
  "TCP/UDP 数据中转工具 · 平台与终端之间的双向透明转发": [
    "TCP/UDP 資料中轉工具 · 平台與終端之間的雙向透明轉發",
    "TCP/UDP relay tool · transparent two-way forwarding between platform and terminal",
  ],
  "基于 Tauri v2 + Vue 3 + Vite+，单实例单窗口": [
    "基於 Tauri v2 + Vue 3 + Vite+，單實例單視窗",
    "Built with Tauri v2 + Vue 3 + Vite+, single instance/window",
  ],
  "查看快速开始、报文方向与常见问题": [
    "查看快速開始、報文方向與常見問題",
    "Quick start, packet directions and FAQ",
  ],
  "偏好会保存到本机配置；受平台限制的项目以文字说明为准。": [
    "偏好會儲存到本機設定；受平台限制的項目以文字說明為準。",
    "Preferences are saved locally; platform-limited items are described in text.",
  ],

  // 弹窗与提示
  重命名中转任务: ["重新命名中轉任務", "Rename Relay Task"],
  重命名当前任务: ["重新命名當前任務", "Rename current task"],
  "起一个易识别的名称，便于在多任务之间快速定位。名称只影响显示，不改变连接参数。": [
    "起一個易識別的名稱，便於在多任務之間快速定位。名稱只影響顯示，不改變連線參數。",
    "Choose a recognizable name. It only affects display, not connection settings.",
  ],
  任务名称: ["任務名稱", "Task Name"],
  "例如：现场 A 通道": ["例如：現場 A 通道", "e.g. Site A Channel"],
  删除中转任务: ["刪除中轉任務", "Delete Relay Task"],
  "删除后将移除任务及其配置、报文和发送历史，此操作不可撤销。": [
    "刪除後將移除任務及其設定、報文和傳送歷史，此操作無法復原。",
    "This removes the task, its config, packets and send history. This cannot be undone.",
  ],
  "任务：": ["任務：", "Task: "],
  删除任务: ["刪除任務", "Delete Task"],
  设置已恢复默认值: ["設定已恢復預設值", "Settings restored to defaults"],
  "设置已恢复默认值，但保存失败，请检查本机配置": [
    "設定已恢復預設值，但儲存失敗，請檢查本機設定",
    "Settings restored, but saving failed; check local config",
  ],
  "设置保存失败，请检查本机配置是否可写": [
    "設定儲存失敗，請檢查本機設定是否可寫",
    "Failed to save settings; check local config permissions",
  ],
  "所有任务的数据区已清空，连接不受影响": [
    "所有任務的數據區已清空，連線不受影響",
    "Data cleared for all tasks; connections unaffected",
  ],
  已开启: ["已開啟", " enabled"],
  已更新: ["已更新", " updated"],
  设置项: ["設定項目", "Setting"],

  // 使用说明与文档页（高频标题与段落片段）
  "Usopp 使用说明": ["Usopp 使用說明", "Usopp Help"],
  设计说明: ["設計說明", "Design Notes"],
  布局映射与设计规范: ["版面映射與設計規範", "Layout Mapping & Design Specs"],
  "快速开始：TCP 转发": ["快速開始：TCP 轉發", "Quick Start: TCP Relay"],
  "UDP 转发": ["UDP 轉發", "UDP Relay"],
  看懂实时数据: ["看懂即時數據", "Understanding Live Data"],
  协议实时解析: ["協定即時解析", "Live Protocol Parsing"],
  手动发送报文: ["手動傳送報文", "Manual Packet Send"],
  多任务与参数: ["多任務與參數", "Multiple Tasks & Parameters"],
  常见问题: ["常見問題", "FAQ"],
  "端口被占用怎么办？": ["埠被佔用怎麼辦？", "Port already in use?"],
  "连不上平台？": ["連不上平台？", "Cannot connect to the platform?"],
  "链路正常但看不到数据？": ["鏈路正常但看不到數據？", "Connected but no data?"],
  "十六进制和文本如何选择？": ["十六進位和文字如何選擇？", "Hex or text display?"],
  "本界面可直接操作；生产版本已隐藏模拟数据开关。": [
    "本介面可直接操作；正式版本已隱藏模擬數據開關。",
    "This screen is interactive; the demo-data switch is hidden in production.",
  ],
  "按钮、输入框与任务树均可点击，操作会即时反馈在界面上。": [
    "按鈕、輸入框與任務樹均可點擊，操作會即時回饋在介面上。",
    "Buttons, inputs and the task tree are clickable with instant feedback.",
  ],
  点击左侧: ["點擊左側", "Click "],
  或顶部: ["或頂部", " or "],
  进入: ["進入", "Open "],
  填写: ["填寫", "Enter "],
  点击: ["點擊", "Click "],
  "两端都连接后，平台与终端之间的报文即双向透传。": [
    "兩端都連線後，平台與終端之間的報文即雙向透傳。",
    "Once both sides are connected, packets flow in both directions.",
  ],
  "不截断、不丢弃": ["不截斷、不丟棄", "never truncated or dropped"],
  不计入报文字节: ["不計入報文字元組", "not counted as packet bytes"],
  时间戳精确到毫秒: ["時間戳精確到毫秒", "timestamps are precise to the millisecond"],
  按时间倒序: ["依時間倒序", "newest first"],
  "按名称、地址、协议筛选": ["依名稱、位址、協定篩選", "filter by name, address or protocol"],

  // ---- 拼接 toast 前缀：toast sink 用公共引擎精确查表，命中不了「前缀 + 变量」的整串；
  // 这里给渲染层子串词典补前缀，让 __usoppI18n 的 MutationObserver 命中并翻掉中文部分 ----
  任务已重命名为: ["任務已重新命名為", 'Task renamed to "'],
  已删除任务: ["已刪除任務", 'Deleted task "'],
  已新建: ["已新建", "Created "],
  已关闭自动滚动: ["已關閉自動捲動", "Auto-scroll disabled "],
  已开启自动滚动: ["已開啟自動捲動", "Auto-scroll enabled "],
  已复制原始报文: ["已複製原始報文", "Copied raw message "],
  "复制失败，请手动选择报文": [
    "複製失敗，請手動選擇報文",
    "Copy failed; please select the message manually",
  ],
  草稿已填入: ["草稿已填入", "Draft filled into "],
  任务栏宽度已复位: ["任務欄寬度已復位", "Taskbar width reset"],
  该报文暂无可解析内容: ["該報文暫無可解析內容", "No parseable content in this message"],
  展示模式已切换为: ["展示模式已切換為", "Display mode switched to "],
  "当前任务显示区已清空，不影响连接": [
    "目前任務顯示區已清空，不影響連線",
    "Current task data area cleared; connections unaffected",
  ],
  " 字节": [" 位元組", " bytes"],
  "任务，请在转发配置中填写参数": [
    "任務，請在轉發設定中填寫參數",
    " task; fill in parameters in Forwarding Config",
  ],
  "目标，尚未发送": ["目標，尚未傳送", " target; not sent yet"],
};

const EN: Record<string, string> = {};
const TW: Record<string, string> = {};
for (const [source, [tw, en]] of Object.entries(RAW)) {
  TW[source] = tw;
  EN[source] = en;
}

/** 少量高频单字/短词，兜住词典未收录的组合文案（无重复键）。 */
const TW_CHARS: Record<string, string> = {
  个: "個",
  为: "為",
  这: "這",
  们: "們",
  说: "說",
  时: "時",
  间: "間",
  对: "對",
  边: "邊",
  会: "會",
  动: "動",
  关: "關",
  开: "開",
  连: "連",
  节: "節",
  过: "過",
  长: "長",
  点: "點",
  处: "處",
  线: "線",
  显: "顯",
  隐: "隱",
  设: "設",
  数: "數",
  据: "據",
  报: "報",
  终: "終",
  获: "獲",
  务: "務",
  实: "實",
  现: "現",
  选: "選",
  择: "擇",
  储: "儲",
  复: "復",
  监: "監",
  听: "聽",
  录: "錄",
  历: "歷",
  闭: "閉",
  发: "發",
  送: "送",
  阅: "閱",
  读: "讀",
  击: "擊",
  浏: "瀏",
  览: "覽",
  顺: "順",
  续: "續",
  随: "隨",
  触: "觸",
  还: "還",
  进: "進",
  运: "運",
  传: "傳",
  输: "輸",
  网: "網",
  络: "絡",
  请: "請",
  检: "檢",
  测: "測",
  尝: "嘗",
  试: "試",
  错: "錯",
  误: "誤",
  帮: "幫",
  助: "助",
  细: "細",
  详: "詳",
  难: "難",
  轻: "輕",
  转: "轉",
  换: "換",
  响: "響",
  应: "應",
  级: "級",
  档: "檔",
  扩: "擴",
  缩: "縮",
  归: "歸",
  并: "並",
  联: "聯",
  产: "產",
  内: "內",
  外: "外",
  写: "寫",
  页: "頁",
  软: "軟",
  盘: "盤",
  岛: "島",
  图: "圖",
  标: "標",
  签: "簽",
  单: "單",
  双: "雙",
  异: "異",
  临: "臨",
  称: "稱",
  败: "敗",
  删: "刪",
  导: "導",
};

const SORTED: Record<Exclude<Locale, "zh-CN">, Array<[string, string]>> = {
  "zh-TW": Object.entries(TW).sort((a, b) => b[0].length - a[0].length),
  "en-US": Object.entries(EN).sort((a, b) => b[0].length - a[0].length),
};

const hasChinese = (text: string): boolean => /[\u3400-\u9fff]/.test(text);

/** 按词典做「整句优先 → 长片段优先」的替换；zh-CN 原样返回。 */
export function translateText(text: string, locale: Locale): string {
  if (locale === "zh-CN" || !text || !hasChinese(text)) return text;
  const dict = locale === "zh-TW" ? TW : EN;
  if (dict[text] !== undefined) return dict[text];
  let result = text;
  for (const [source, replacement] of SORTED[locale]) {
    if (result.includes(source)) result = result.split(source).join(replacement);
  }
  if (locale === "zh-TW") {
    result = result.replace(/[\u3400-\u9fff]/g, (char) => TW_CHARS[char] ?? char);
  }
  return result;
}

/** 供原型 IIFE / 桥接层调用的便捷函数，locale 省略时使用当前语言。 */
let currentLocale: Locale = "zh-CN";

export function getLocale(): Locale {
  return currentLocale;
}

export interface I18nController {
  normalizeLocale(value: unknown): Locale;
  getLocale(): Locale;
  setLocale(value: unknown): Locale;
  t(source: string, locale?: Locale): string;
  apply(root?: ParentNode | null): void;
}

declare global {
  interface Window {
    __usoppI18n?: I18nController;
  }
}

const VISIBLE_ATTRS = [
  "title",
  "placeholder",
  "aria-label",
  "alt",
  "data-label",
  "data-keywords",
] as const;
const originalText = new WeakMap<Text | CharacterData, string>();
const originalAttrs = new WeakMap<Element, Map<string, string>>();
let originalTitle: string | null = null;
let observer: MutationObserver | null = null;
let applying = false;

function textToSource(node: CharacterData): string {
  const saved = originalText.get(node);
  if (saved !== undefined) return saved;
  const source = node.nodeValue ?? "";
  originalText.set(node, source);
  return source;
}

function translateTextNode(node: CharacterData, locale: Locale): void {
  const parent = (node as Node).parentElement;
  if (parent && parent.closest("script, style, [data-no-i18n]")) return;
  const source = textToSource(node);
  const next = translateText(source, locale);
  if (node.nodeValue !== next) node.nodeValue = next;
}

function translateElement(el: Element, locale: Locale): void {
  let saved = originalAttrs.get(el);
  if (!saved) {
    saved = new Map<string, string>();
    originalAttrs.set(el, saved);
  }
  for (const attr of VISIBLE_ATTRS) {
    if (!el.hasAttribute(attr)) continue;
    const value = el.getAttribute(attr) ?? "";
    let source = saved.get(attr);
    if (source === undefined) {
      source = value;
      saved.set(attr, source);
    }
    const next = translateText(source, locale);
    if (next !== value) el.setAttribute(attr, next);
  }
}

function applyToNode(node: Node | null, locale: Locale): void {
  if (!node) return;
  if (node.nodeType === Node.TEXT_NODE) {
    translateTextNode(node as CharacterData, locale);
    return;
  }
  if (node.nodeType === Node.ELEMENT_NODE) {
    const el = node as Element;
    translateElement(el, locale);
    if (el.childNodes) Array.from(el.childNodes).forEach((child) => applyToNode(child, locale));
  }
}

/** 全量/增量翻译入口。文本节点原文保存在 WeakMap，重复调用是幂等的。 */
export function apply(root?: ParentNode | null, locale: Locale = currentLocale): void {
  if (typeof document === "undefined") return;
  applying = true;
  try {
    const target = root ?? document;
    if (target.nodeType === Node.ELEMENT_NODE || target.nodeType === Node.DOCUMENT_NODE) {
      const walker = document.createTreeWalker(target as Node, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        translateTextNode(node as CharacterData, locale);
        node = walker.nextNode();
      }
      const elements = (target as Element).querySelectorAll?.("*") ?? [];
      elements.forEach((el) => translateElement(el, locale));
      if ((target as Element).nodeType === Node.ELEMENT_NODE) {
        translateElement(target as Element, locale);
      }
    } else {
      applyToNode(target as Node, locale);
    }
  } finally {
    applying = false;
  }
}

function observeMutations(): void {
  if (typeof document === "undefined" || observer || typeof MutationObserver === "undefined")
    return;
  observer = new MutationObserver((records) => {
    if (applying) return;
    applying = true;
    try {
      for (const record of records) {
        if (record.type === "childList") {
          record.addedNodes.forEach((node) => apply(node, currentLocale));
        } else if (record.type === "characterData") {
          translateTextNode(record.target as CharacterData, currentLocale);
        } else if (record.type === "attributes" && record.target instanceof Element) {
          const attr = record.attributeName;
          if (attr && (VISIBLE_ATTRS as readonly string[]).includes(attr)) {
            translateElement(record.target, currentLocale);
          }
        }
      }
    } finally {
      applying = false;
    }
  });
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: [...VISIBLE_ATTRS],
  });
}

/** 设置真源变化时调用：归一 → 更新 lang/title → 全量重绘 → 启动增量监听。 */
export function setLocale(value: unknown): Locale {
  currentLocale = normalizeLocale(value);
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.setAttribute("lang", currentLocale);
    if (originalTitle === null) originalTitle = document.title;
    document.title = translateText(originalTitle, currentLocale);
    apply();
    observeMutations();
  }
  return currentLocale;
}

export function t(source: string, locale: Locale = currentLocale): string {
  return translateText(source, locale);
}

export const i18n: I18nController = {
  normalizeLocale,
  getLocale,
  setLocale,
  t,
  apply,
};

if (typeof window !== "undefined") {
  window.__usoppI18n = i18n;
}

/** 模块被入口 HTML 以 module script 加载时立即翻译现有 DOM。 */
if (typeof document !== "undefined" && document.readyState !== "loading") {
  setLocale(currentLocale);
} else if (typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", () => setLocale(currentLocale), { once: true });
}
