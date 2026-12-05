/** Tauri 事件名与 snake_case payload，集中在此处映射为前端模型。 */

import type { ConnState, Direction, InstanceStatus, RelayDataEvent } from "./relay";

export const RELAY_EVENTS = {
  DATA: "relay://data",
  STATUS: "relay://status",
  ERROR: "relay://error",
} as const;

/** 应用生命周期事件：与 relay://* 命名空间隔离，仅 Rust → 前端。 */
export const APP_EVENTS = {
  CLOSE_BEHAVIOR_REQUEST: "app://close-behavior-request",
} as const;

/** 关闭窗口行为偏好：ask=每次询问，tray=隐藏到托盘，exit=直接退出。 */
export type CloseMode = "ask" | "tray" | "exit";

export interface CloseBehaviorPayload {
  mode: CloseMode;
}

/** IPC 边界校验：只接受三种合法值，其余降级为 null 由调用方回退 ask。 */
export function normalizeCloseMode(value: unknown): CloseMode | null {
  return value === "ask" || value === "tray" || value === "exit" ? value : null;
}

/** 最终选择只允许 tray / exit；ask 仅表示"继续询问"，不能作为响应结果。 */
export function isFinalCloseMode(value: unknown): value is "tray" | "exit" {
  return value === "tray" || value === "exit";
}

export interface ApiResponse<T> {
  code: number;
  data: T | null;
  message: string;
}

export interface RelayDataEventPayload {
  instance_id: string;
  direction: Direction;
  timestamp_ms: number;
  payload: number[] | Uint8Array;
  text_preview?: string;
  /** 报文发送方 IP:端口（UDP 终端上报时带出）。 */
  peer_addr?: string;
}

export interface InstanceStatusPayload {
  instance_id: string;
  state: ConnState;
  platform_connected: boolean;
  terminal_connected: boolean;
  /** 后端独立上报的本地监听位；旧后端缺字段时由消费方按 state 回退。 */
  terminal_listening: boolean;
  message: string;
  /** 后端运行计时（旧后端缺字段时为 undefined）。 */
  started_at_ms?: number | null;
  accumulated_ms?: number;
}

export interface RelayErrorPayload {
  code: number;
  message: string;
  instance_id: string;
}

export function toBytes(payload: number[] | Uint8Array): number[] {
  return Array.from(payload);
}

export function mapDataEvent(payload: RelayDataEventPayload): RelayDataEvent {
  const bytes = toBytes(payload.payload);
  return {
    instanceId: payload.instance_id,
    direction: payload.direction,
    timestampMs: payload.timestamp_ms,
    payload: bytes,
    textPreview: payload.text_preview ?? "",
    peerAddr: payload.peer_addr,
  };
}

export function mapInstanceStatus(payload: InstanceStatusPayload): InstanceStatus {
  return {
    instanceId: payload.instance_id,
    state: payload.state,
    platformConnected: payload.platform_connected,
    terminalConnected: payload.terminal_connected,
    terminalListening: payload.terminal_listening,
    message: payload.message,
    startedAtMs: payload.started_at_ms ?? null,
    accumulatedMs: payload.accumulated_ms ?? 0,
  };
}
