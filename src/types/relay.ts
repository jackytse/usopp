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

export interface GlobalSettings {
  hexDisplayDefault: boolean;
  forwardDefault: boolean;
  autoScroll: boolean;
  sendAreaVisible: boolean;
  /** 启动后自动检测更新（默认开）；旧配置缺该字段时 hydrate 回退为 true */
  autoCheckUpdate: boolean;
}

export interface PersistedConfig {
  version: number;
  tabs: TabMeta[];
  activeTabId: string;
  global: GlobalSettings;
  sendHistory: SendHistoryEntry[];
}

export function createTcpConfig(forwardEnabled = true): TcpConfig {
  return {
    platformIp: "",
    platformUrl: "",
    platformPort: 0,
    localListenPort: 0,
    forwardEnabled,
    hexDisplay: false,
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

export function createDefaultSettings(): GlobalSettings {
  return {
    hexDisplayDefault: true,
    forwardDefault: true,
    autoScroll: true,
    sendAreaVisible: false,
    autoCheckUpdate: true,
  };
}
