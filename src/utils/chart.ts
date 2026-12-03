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
    series.buckets.push(createChartBucket(latest));
  }
  if (series.buckets.length > MAX_BUCKETS) {
    series.buckets.splice(0, series.buckets.length - MAX_BUCKETS);
  }
}

/** 把桶序列映射为 SVG 绘图所需的数值数组，最多返回 30 点。 */
export function seriesToPoints(buckets: ChartBucket[], key: BucketCountKey): number[] {
  return buckets.slice(-MAX_BUCKETS).map((bucket) => bucket[key]);
}
