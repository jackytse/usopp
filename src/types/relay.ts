/** 前端领域模型，字段命名采用 camelCase，与后端配置 JSON 一致。 */

export type RelayMode = "TCP" | "UDP";

export type ConnState =
  | "IDLE"
  | "CONNECTING"
  | "CONNECTED"
  | "LISTENING"
  | "RUNNING"
  | "ERROR"
  | "TIMEOUT";

/** RR = 平台 → 终端；LR = 终端 → 平台。 */
export type Direction = "RR" | "LR";

export interface TcpConfig {
  platformIp: string;
  platformUrl: string;
  platformPort: number;
  localListenPort: number;
  forwardEnabled: boolean;
  hexDisplay: boolean;
  timeoutSeconds: number;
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
  timeoutSeconds: number;
}

export interface TabMeta {
  tabId: string;
  title: string;
  mode: RelayMode;
  tcpConfig: TcpConfig;
  udpConfig: UdpConfig;
  createdAt: number;
}

export interface RelayDataEvent {
  instanceId: string;
  direction: Direction;
  timestampMs: number;
  payload: number[];
  textPreview: string;
}

export interface InstanceStatus {
  instanceId: string;
  state: ConnState;
  platformConnected: boolean;
  terminalConnected: boolean;
  message: string;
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
  timeoutSeconds: number;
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

export function createTcpConfig(forwardEnabled = true, timeoutSeconds = 3): TcpConfig {
  return {
    platformIp: "",
    platformUrl: "",
    platformPort: 0,
    localListenPort: 0,
    forwardEnabled,
    hexDisplay: false,
    timeoutSeconds,
  };
}

export function createUdpConfig(forwardEnabled = true, timeoutSeconds = 3): UdpConfig {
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
    timeoutSeconds,
  };
}

export function createDefaultSettings(): GlobalSettings {
  return {
    hexDisplayDefault: false,
    forwardDefault: true,
    timeoutSeconds: 3,
    autoScroll: true,
    sendAreaVisible: false,
    autoCheckUpdate: true,
  };
}
