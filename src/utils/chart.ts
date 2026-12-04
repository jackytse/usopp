/**
 * 图表 1 秒桶聚合纯函数。
 *
 * 所有数据均来自真实事件流/连接态：RR/LR 计数与字节由 `appendData` O(1) 累加，
 * 连接数由 `relay://status` 每秒采样。无数据源时不在这里补曲线，
 * 内存占用图由 UI 直接走 UEmpty 空态。
 */

import type { ChartBucket, ChartSeries } from "@/types/views";

/** 一个时间桶的跨度（毫秒）。 */
export const BUCKET_WINDOW_MS = 1000;

/** 每个任务保留的桶数量（最近 30 秒）。 */
export const MAX_BUCKETS = 30;

export type BucketCountKey = "rr" | "lr" | "rrBytes" | "lrBytes" | "connections";

/** 把毫秒时间戳向下对齐到整秒桶起点。 */
export function bucketStartOf(timestampMs: number): number {
  return Math.floor(timestampMs / BUCKET_WINDOW_MS) * BUCKET_WINDOW_MS;
}

/** 创建一个真实 0 值桶（不是演示数据）。 */
export function createChartBucket(bucketStartMs: number): ChartBucket {
  return {
    bucketStartMs,
    rr: 0,
    lr: 0,
    rrBytes: 0,
    lrBytes: 0,
    connections: 0,
    hasConnectionSample: false,
  };
}

/** 在序列中找到或按时间顺序插入一个桶。 */
function locateBucket(series: ChartSeries, start: number): ChartBucket {
  const last = series.buckets[series.buckets.length - 1];
  if (last && last.bucketStartMs === start) return last;

  const existing = series.buckets.find((bucket) => bucket.bucketStartMs === start);
  if (existing) return existing;

  const bucket = createChartBucket(start);
  const insertAt = series.buckets.findIndex((item) => item.bucketStartMs > start);
  if (insertAt < 0) series.buckets.push(bucket);
  else series.buckets.splice(insertAt, 0, bucket);
  return bucket;
}

/** 累加一条真实报文事件：条数 +1、字节 += payload.length。 */
export function upsertBucket(
  series: ChartSeries,
  timestampMs: number,
  direction: "RR" | "LR",
  bytes: number,
): ChartBucket {
  const bucket = locateBucket(series, bucketStartOf(timestampMs));
  const safeBytes = Number.isFinite(bytes) && bytes > 0 ? Math.floor(bytes) : 0;
  if (direction === "RR") {
    bucket.rr += 1;
    bucket.rrBytes += safeBytes;
  } else {
    bucket.lr += 1;
    bucket.lrBytes += safeBytes;
  }
  return bucket;
}

/**
 * 记录一次连接数采样（0/1/2）。
 * 由 `appState.sampleConnections` 按 `lastConnectionSampleMs` 节流到 1s 粒度。
 */
export function upsertConnectionBucket(
  series: ChartSeries,
  timestampMs: number,
  connections: number,
): ChartBucket {
  const bucket = locateBucket(series, bucketStartOf(timestampMs));
  bucket.connections = Math.max(0, Math.min(2, Math.floor(connections)));
  bucket.hasConnectionSample = true;
  return bucket;
}

/**
 * 每秒调用：丢弃超过 30 桶的旧数据，并保证当前秒有真实 0 桶。
 * 缺秒由调用方的采样补点，这里只补当前秒，避免批量伪造历史曲线。
 */
export function pruneBuckets(series: ChartSeries, nowMs: number): void {
  const latest = bucketStartOf(nowMs);
  const lowerBound = latest - (MAX_BUCKETS - 1) * BUCKET_WINDOW_MS;
  while (series.buckets.length > 0 && series.buckets[0].bucketStartMs < lowerBound) {
    series.buckets.shift();
  }
  const last = series.buckets[series.buckets.length - 1];
  if (!last || last.bucketStartMs < latest) {
    // 连接数是状态量（level），不是每秒归零的增量：未采样的占位桶必须沿用最近
    // 一次真实采样值。否则 1s 时钟抖动漏采样时，占位桶的 0 会被 seriesToPoints
    // 当真实活动连接数渲染，曲线在 2/0 之间来回波动（后端快照并无可疑 0）。
    let connections = 0;
    for (let index = series.buckets.length - 1; index >= 0; index -= 1) {
      if (series.buckets[index].hasConnectionSample) {
        connections = series.buckets[index].connections;
        break;
      }
    }
    const bucket = createChartBucket(latest);
    bucket.connections = connections;
    series.buckets.push(bucket);
  }
  if (series.buckets.length > MAX_BUCKETS) {
    series.buckets.splice(0, series.buckets.length - MAX_BUCKETS);
  }
}

/** 把桶序列映射为 SVG 绘图所需的数值数组，最多返回 30 点。 */
export function seriesToPoints(buckets: ChartBucket[], key: BucketCountKey): number[] {
  return buckets.slice(-MAX_BUCKETS).map((bucket) => bucket[key]);
}

/**
 * 计算图表 Y 轴量程。
 *
 * - 默认沿用调用方给定的固定 max（连接数 / 内存 / 吞吐的既有语义不变）。
 * - `autoExpand=true` 时以 max 为下限，数据超过 max 时取 `ceil(dataMax * 1.2)`，
 *   避免固定上限把曲线压平（报文速率图专用）。
 * - 无 max 且非 autoExpand 时按数据自动量程，最小为 1。
 */
export function resolveAxisMax(values: number[], max?: number, autoExpand = false): number {
  let largest = 0;
  for (const value of values) {
    if (Number.isFinite(value)) largest = Math.max(largest, value);
  }
  const auto = Math.max(1, Math.ceil(largest * 1.2));
  if (autoExpand) {
    const floor = max != null && max > 0 ? max : 1;
    // 仅在数据真正超过基准上限时扩展，避免 dataMax=7/8 时量程抖动到 9/10。
    return largest > floor ? auto : floor;
  }
  if (max != null && max > 0) return max;
  return auto;
}
