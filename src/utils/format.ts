import type { Direction, RelayDataEvent } from "@/types/relay";
import type { SystemEvent } from "@/types/views";

const HEX_UPPER = "0123456789ABCDEF";

/** 十六进制大写两位、空格分隔：5F 8D 52 B6。 */
export function formatHex(bytes: ArrayLike<number>): string {
  const parts: string[] = [];
  for (let index = 0; index < bytes.length; index += 1) {
    const value = bytes[index] & 0xff;
    parts.push(`${HEX_UPPER[value >> 4]}${HEX_UPPER[value & 0x0f]}`);
  }
  return parts.join(" ");
}

/**
 * 把快照中的 hex 字符串还原为字节数组。
 *
 * 容忍空格/小写/奇数长度：去掉空白后每两位一组，最后一半个字节丢弃，
 * 非法字符按 0 处理，保证坏数据不会让刷新恢复流程抛错。
 */
export function hexToBytes(hex: string): number[] {
  if (typeof hex !== "string" || hex.length === 0) return [];
  const compact = hex.replace(/\s+/g, "");
  const pairs = compact.match(/.{2}/g) ?? [];
  return pairs.map((pair) => {
    const value = Number.parseInt(pair, 16);
    return Number.isFinite(value) ? value & 0xff : 0;
  });
}

/** UTF-8 容错解码，非法字节以替换字符显示。 */
export function decodeUtf8(bytes: ArrayLike<number>): string {
  const array = Uint8Array.from(bytes as ArrayLike<number>);
  return new TextDecoder("utf-8", { fatal: false }).decode(array);
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

/** 本地时间 YYYY-MM-DD HH:mm:ss.SSS。 */
export function formatTimestamp(timestampMs: number): string {
  const date = new Date(timestampMs);
  const datePart = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const timePart = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  return `${datePart} ${timePart}.${pad(date.getMilliseconds(), 3)}`;
}

export function formatDirectionLabel(direction: Direction): string {
  return direction === "RR" ? "RR（平台→终端）" : "LR（终端→平台）";
}

export function formatEventContent(event: RelayDataEvent, hexDisplay: boolean): string {
  return hexDisplay ? formatHex(event.payload) : decodeUtf8(event.payload);
}

/** 导出日志的一行：[方向::本地时间] 内容。 */
export function formatLogLine(event: RelayDataEvent, hexDisplay: boolean): string {
  return `[${event.direction}::${formatTimestamp(event.timestampMs)}] ${formatEventContent(event, hexDisplay)}`;
}

export function formatByteCount(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 运行时长：无运行起点返回 "—"，不显示假倒计时。 */
export function formatUptime(durationMs: number | null): string {
  if (durationMs == null || !Number.isFinite(durationMs) || durationMs < 0) return "—";
  const totalSeconds = Math.floor(durationMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours} h ${pad(minutes)} m`;
  if (minutes > 0) return `${minutes} m ${pad(seconds)} s`;
  return `${seconds} s`;
}

/** 报文速率（条/s）：来自真实 1 秒桶计数。 */
export function formatRate(eventsPerSecond: number): string {
  const value = Number.isFinite(eventsPerSecond) && eventsPerSecond > 0 ? eventsPerSecond : 0;
  return `${value.toFixed(value < 10 ? 1 : 0)} 条/s`;
}

/** 应用层转发吞吐：由 payload.length 分桶得到，不冒称系统网卡指标。 */
export function formatThroughput(bytesPerSecond: number): string {
  const value = Number.isFinite(bytesPerSecond) && bytesPerSecond > 0 ? bytesPerSecond : 0;
  // 接近 1 MB 时直接用 MB/s 表达，与监控图的量级读数一致。
  if (value >= 512 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB/s`;
  return `${formatByteCount(value)}/s`;
}

/** 导出日志中的系统事件行（与数据事件共用毫秒时间戳）。 */
export function formatSystemEventLine(event: SystemEvent): string {
  return `[系统事件::${formatTimestamp(event.timestampMs)}] ${event.label} · ${event.address} · ${event.result}`;
}

/**
 * 状态消息是否属于「可反复发生」的连接事件（终端/平台接入、连接、断开、替换）。
 * 这类消息每次发生都应进实时数据区，去重只能用短时间窗去抖，不能永久去重。
 */
export function isRepeatableSystemStatus(message: string): boolean {
  // 「等待终端接入」是监听启动的一次性提示，不算反复连接事件。
  if (/等待终端接入/.test(message)) return false;
  return /(终端|平台).*(接入|连接|断开|替换)/.test(message);
}
