/**
 * v2 视图层纯内存类型。
 *
 * 这里的类型只描述会话状态与前端派生数据，禁止写入 `PersistedConfig`
 * （红线：持久化字段结构不变，新增 UI 状态只放内存）。
 */

import type { RelayDataEvent } from "./relay";

/** 主内容区常驻的五个视图（设置中心改为浮层，不再是视图）。 */
export type MainView = "overview" | "data" | "config" | "send" | "history";

/** 概览页的两个子标签。 */
export type OverviewSubTab = "activity" | "detail";

/** 双目标草稿的目标键。 */
export type SendTargetKey = "platform" | "terminal";

/** 系统事件来源：由 relay://status / relay://error 前端派生。 */
export type SystemEventKind = "status" | "error";

/** 系统事件展示色：ok=绿、off=灰、warn=黄。 */
export type SystemEventTone = "ok" | "off" | "warn";

/** 一条由真实状态/错误事件派生的系统事件。 */
export interface SystemEvent {
  /** 渲染/去重 id：`${tabId}-${seq}`。 */
  id: string;
  instanceId: string;
  /** 派生时刻（收到事件时的 Date.now()，毫秒）。 */
  timestampMs: number;
  kind: SystemEventKind;
  /** 动作文案，来自真实 state/message，不编造「连接成功」。 */
  label: string;
  /** 平台 `IP:端口` / 本地 `:端口` / UDP 终端 `IP:端口`；取不到为 "—"。 */
  address: string;
  /** 结果词：连接 / 断开 / 监听 / 关闭 / 异常 等。 */
  result: string;
  /** 展示色：ok=绿、off=灰（断开/关闭）、warn=黄（异常）。 */
  tone: SystemEventTone;
}

/** 1 秒时间桶，按 tabId 隔离，应用重启即空。 */
export interface ChartBucket {
  /** floor(timestampMs / 1000) * 1000。 */
  bucketStartMs: number;
  rr: number;
  lr: number;
  rrBytes: number;
  lrBytes: number;
  /** 每秒采样一次：0 | 1 | 2；状态未到达为 0。 */
  connections: number;
  hasConnectionSample: boolean;
}

/** 单任务的图表序列，最近 30 个 1 秒桶 FIFO。 */
export interface ChartSeries {
  buckets: ChartBucket[];
  /** 连接数采样的节流时间戳，避免 status 高频重复事件刷点。 */
  lastConnectionSampleMs: number;
  /**
   * 内存占用采样点（MB）：真实模式恒为 null → UEmpty「暂无数据源 / 未采集」；
   * 仅显式开启演示模式时才会填入确定性的示意序列，不写持久化。
   */
  memorySamples: number[] | null;
}

/** 单个发送目标的草稿。 */
export interface SendTargetDraft {
  checked: boolean;
  content: string;
}

/** 双目标草稿，按 tabId 存内存，不扩展 PersistedConfig。 */
export interface SendDrafts {
  platform: SendTargetDraft;
  terminal: SendTargetDraft;
  /** 原型「报文草稿」大文本框，仅用于填入，不进历史。 */
  scratch: string;
}

/**
 * 数据区统一时间线条目；系统事件不计入报文字节与速率。
 * 判别字段用 `entryKind`：`SystemEvent` 自身已有 `kind`（status/error），
 * 若再用 `kind` 作判别会产生不可能满足的交叉类型。
 */
export type TimelineEntry =
  | ({ entryKind: "data"; id: string } & RelayDataEvent)
  | ({ entryKind: "system" } & SystemEvent);

export function createChartSeries(): ChartSeries {
  return { buckets: [], lastConnectionSampleMs: 0, memorySamples: null };
}

export function createSendDrafts(): SendDrafts {
  return {
    platform: { checked: false, content: "" },
    terminal: { checked: false, content: "" },
    scratch: "",
  };
}
