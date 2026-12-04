/**
 * `get_runtime_snapshot` 的 IPC payload 类型。
 *
 * 字段名与 Rust `RuntimeSnapshot` 完全一致（snake_case），不在类型层伪装成
 * camelCase 领域模型；转换统一在 `applyRuntimeSnapshot` 中显式完成。
 */

import type { InstanceStatusPayload } from "./events";
import type { Direction } from "./relay";
import type { SystemEventKind, SystemEventTone } from "./views";

export interface RuntimeSnapshotPayload {
  version: number;
  instances: Record<string, InstanceRuntimePayload>;
}

export interface InstanceRuntimePayload {
  data_events: RuntimeDataEventPayload[];
  system_events: RuntimeSystemEventPayload[];
  last_status: InstanceStatusPayload | null;
  started_at_ms: number | null;
  accumulated_ms: number;
  chart_buckets: RuntimeBucketPayload[];
  last_connection_sample_ms: number;
  /** 全量累计计数；旧后端无此字段时由 data_events 兜底。 */
  total_rr?: number;
  total_lr?: number;
  total_bytes?: number;
}

export interface RuntimeDataEventPayload {
  direction: Direction;
  timestamp_ms: number;
  payload_hex: string;
}

export interface RuntimeSystemEventPayload {
  instance_id: string;
  timestamp_ms: number;
  kind: SystemEventKind;
  label: string;
  address: string;
  result: string;
  tone: SystemEventTone;
}

/**
 * 快照桶使用 snake_case，与 `ChartBucket`（camelCase）字段不同，
 * 必须逐字段映射，不能 `as ChartBucket` 直接断言。
 */
export interface RuntimeBucketPayload {
  bucket_start_ms: number;
  rr: number;
  lr: number;
  rr_bytes: number;
  lr_bytes: number;
  connections: number;
  has_connection_sample: boolean;
}
