/** Tauri 事件名与 snake_case payload，集中在此处映射为前端模型。 */

import type { ConnState, Direction, InstanceStatus, RelayDataEvent } from "./relay";

export const RELAY_EVENTS = {
  DATA: "relay://data",
  STATUS: "relay://status",
  ERROR: "relay://error",
} as const;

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
