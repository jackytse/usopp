/** 前端领域模型，字段命名采用 camelCase，与后端配置 JSON 一致。 */

export type RelayMode = "TCP" | "UDP";

/**
 * 数据区报文解析协议。TCP 可选 808 / 1078 / TA200，UDP 可选 2929；
 * 仅前端展示使用，不参与后端 IPC 参数（见 TabMeta.protocol 注释）。
 */
export type ParseProtocol =
  | "none"
  | "jt808_2011"
  | "jt808_2013"
  | "jt808_2019"
  | "jt1078"
  | "ta200"
  | "bsj2929";

export type ConnState = "IDLE" | "CONNECTING" | "CONNECTED" | "LISTENING" | "RUNNING" | "ERROR";

/** RR = 平台 → 终端；LR = 终端 → 平台。 */
export type Direction = "RR" | "LR";

export interface TcpConfig {
  platformIp: string;
  platformUrl: string;
  platformPort: number;
  localListenPort: number;
  forwardEnabled: boolean;
  hexDisplay: boolean;
  /** 平台链路异常断开后自动重连，默认开启。 */
  autoReconnect: boolean;
}

export interface UdpConfig {
  platformIp: string;
  platformUrl: string;
  platformPort: number;
  localPort: number;
  terminalIp: string;
  terminalPort: number;
  recvCharLimit: number;
  forwardEnabled: boolean;
  hexDisplay: boolean;
}

export interface TabMeta {
  tabId: string;
  title: string;
  mode: RelayMode;
  tcpConfig: TcpConfig;
  udpConfig: UdpConfig;
  createdAt: number;
  /**
   * 报文解析协议。放在任务层而非 tcpConfig/udpConfig，避免进入 tcp_connect /
   * udp_start 的 IPC cfg 参数（后端配置结构体不认识该字段）。缺省视为 none。
   */
  protocol?: ParseProtocol;
}

export interface RelayDataEvent {
  instanceId: string;
  direction: Direction;
  timestampMs: number;
  payload: number[];
  textPreview: string;
  /** 报文发送方 IP:端口（UDP 终端上报时带出）。 */
  peerAddr?: string;
}

export interface InstanceStatus {
  instanceId: string;
  state: ConnState;
  platformConnected: boolean;
  terminalConnected: boolean;
  /** 后端独立上报的本地监听位；旧后端缺字段时由调用方按 state 回退。 */
  terminalListening?: boolean;
  message: string;
  /** 后端运行计时：本轮起点（毫秒时间戳）。每次刷新由 status 带回，避免前端重置。 */
  startedAtMs?: number | null;
  /** 后端运行计时：已停止任务的累计时长（毫秒）。 */
  accumulatedMs?: number;
}

export interface SendHistoryEntry {
  instanceId: string;
  target: "platform" | "terminal";
  content: string;
  timestampMs: number;
}

/** 开机自启 / 代理 / 主题等枚举字段统一用字符串承载，坏值由归一层白名单兜底。 */
export type SettingsLanguage = "zh-CN" | "zh-TW" | "en-US";
export type SettingsLockRun = "off" | "on";
export type SettingsProxy = "direct" | "system" | "custom";
export type SettingsTheme = "light" | "dark" | "system";
export type SettingsChannel = "stable" | "beta";

/**
 * 全局设置：20 字段，与 Rust GlobalSettings（serde camelCase）一一对应。
 * 新增字段全部按「缺省即默认」处理，旧配置可逐字段升级。
 */
export interface GlobalSettings {
  hexDisplayDefault: boolean;
  forwardDefault: boolean;
  autoScroll: boolean;
  sendAreaVisible: boolean;
  /** 启动后自动检测更新（默认开）；旧配置缺该字段时 hydrate 回退为 true */
  autoCheckUpdate: boolean;
  language: SettingsLanguage | string;
  /** 字体档位 0/1/2，分别对应 zoom 0.9/1/1.1。 */
  fontSize: number;
  autoStart: boolean;
  minimizeToTray: boolean;
  lockRun: SettingsLockRun | string;
  noSleep: boolean;
  proxy: SettingsProxy | string;
  defaultMode: RelayMode | string;
  autoReconnect: boolean;
  theme: SettingsTheme | string;
  compactMode: boolean;
  showSystemEvents: boolean;
  detailedStatus: boolean;
  expandGroups: boolean;
  channel: SettingsChannel | string;
}

/**
 * 原型 appSettings 的镜像结构：3 个 UI 别名沿用原型 data-setting 名称。
 * 与 GlobalSettings 的字段一一对应，只是键名不同。
 */
export interface UiSettingsSnapshot {
  defaultHex: boolean;
  defaultForward: boolean;
  autoScroll: boolean;
  autoUpdate: boolean;
  language: string;
  fontSize: number;
  autoStart: boolean;
  minimizeToTray: boolean;
  lockRun: string;
  noSleep: boolean;
  proxy: string;
  defaultMode: string;
  autoReconnect: boolean;
  theme: string;
  compactMode: boolean;
  showSystemEvents: boolean;
  detailedStatus: boolean;
  expandGroups: boolean;
  channel: string;
  sendAreaVisible: boolean;
}

/** UI data-setting 键与 GlobalSettings 键的并集（含 3 个历史别名）。 */
export type SettingsUIKey = keyof UiSettingsSnapshot | keyof GlobalSettings;
export type SettingsValue = boolean | number | string;

export interface PersistedConfig {
  version: number;
  tabs: TabMeta[];
  activeTabId: string;
  global: GlobalSettings;
  sendHistory: SendHistoryEntry[];
}

export function createTcpConfig(forwardEnabled = true, autoReconnect = true): TcpConfig {
  return {
    platformIp: "",
    platformUrl: "",
    platformPort: 0,
    localListenPort: 0,
    forwardEnabled,
    hexDisplay: false,
    autoReconnect,
  };
}

export function createUdpConfig(forwardEnabled = true): UdpConfig {
  return {
    platformIp: "",
    platformUrl: "",
    platformPort: 0,
    localPort: 0,
    terminalIp: "",
    terminalPort: 0,
    recvCharLimit: 0,
    forwardEnabled,
    hexDisplay: false,
  };
}

/**
 * 全局设置唯一默认值来源（TS 侧）；Rust 侧对应 GlobalSettings::default()。
 * 任何新增代码都不得复制这里的字面量。
 */
export function createDefaultSettings(): GlobalSettings {
  return {
    hexDisplayDefault: true,
    forwardDefault: true,
    autoScroll: true,
    sendAreaVisible: false,
    autoCheckUpdate: true,
    language: "zh-CN",
    fontSize: 1,
    autoStart: false,
    minimizeToTray: true,
    lockRun: "off",
    noSleep: true,
    proxy: "direct",
    defaultMode: "TCP",
    autoReconnect: true,
    theme: "light",
    compactMode: false,
    showSystemEvents: true,
    detailedStatus: true,
    expandGroups: true,
    channel: "stable",
  };
}
