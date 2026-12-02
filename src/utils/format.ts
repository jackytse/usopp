import type { Direction, RelayDataEvent } from "@/types/relay";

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
