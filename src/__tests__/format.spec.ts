import { describe, expect, it } from "vitest";
import {
  decodeUtf8,
  formatByteCount,
  formatDirectionLabel,
  formatHex,
  formatLogLine,
  formatTimestamp,
  isRepeatableSystemStatus,
} from "@/utils/format";
import type { RelayDataEvent } from "@/types/relay";

function event(bytes: number[], direction: "RR" | "LR", timestampMs: number): RelayDataEvent {
  return { instanceId: "tab-1", direction, timestampMs, payload: bytes, textPreview: "" };
}

describe("format utils", () => {
  it("formats bytes as uppercase two-digit hex joined by spaces", () => {
    expect(formatHex([0x5f, 0x8d, 0x52, 0xb6])).toBe("5F 8D 52 B6");
    expect(formatHex([])).toBe("");
  });

  it("decodes UTF-8 with replacement for invalid sequences", () => {
    expect(decodeUtf8([0x48, 0x69])).toBe("Hi");
    expect(decodeUtf8([0xff])).toBe("\uFFFD");
  });

  it("renders local time with millisecond precision", () => {
    const timestamp = new Date(2026, 11, 1, 16, 55, 56, 674).getTime();
    expect(formatTimestamp(timestamp)).toBe("2026-12-01 16:55:56.674");
  });

  it("maps RR and LR to confirmed meanings", () => {
    expect(formatDirectionLabel("RR")).toBe("RR（平台→终端）");
    expect(formatDirectionLabel("LR")).toBe("LR（终端→平台）");
  });

  it("formats a complete log line with direction and timestamp", () => {
    const timestamp = new Date(2026, 11, 1, 16, 55, 56, 674).getTime();
    const line = formatLogLine(event([0x5f], "RR", timestamp), true);
    expect(line).toBe("[RR::2026-12-01 16:55:56.674] 5F");
    expect(formatLogLine(event([0x41], "LR", timestamp), false)).toContain("[LR::");
  });

  it("formats byte counts for display", () => {
    expect(formatByteCount(512)).toBe("512 B");
    expect(formatByteCount(2048)).toBe("2.0 KB");
  });

  it("识别反复发生的连接/断开事件，避免永久去重吞掉后续事件", () => {
    expect(isRepeatableSystemStatus("终端已接入，开始双向透传")).toBe(true);
    expect(isRepeatableSystemStatus("终端连接已断开，等待重新接入")).toBe(true);
    expect(isRepeatableSystemStatus("终端连接异常，读取失败")).toBe(true);
    expect(isRepeatableSystemStatus("终端连接已由新接入替换")).toBe(true);
    expect(isRepeatableSystemStatus("平台连接异常，读取失败")).toBe(true);
    expect(isRepeatableSystemStatus("转发中")).toBe(false);
    expect(isRepeatableSystemStatus("已开始监听，等待终端接入")).toBe(false);
  });
});
