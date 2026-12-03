import { describe, expect, it } from "vitest";
import {
  decodeUtf8,
  formatDirectionLabel,
  formatHex,
  formatLogLine,
  formatTimestamp,
} from "@/utils/format";
import { mapDataEvent, mapInstanceStatus, RELAY_EVENTS } from "@/types/events";
import type { RelayDataEvent } from "@/types/relay";

/**
 * QA 针对性用例：PRD R-05/R-06 与架构第 8 节约定 3/5/6。
 * 断言以 PRD/设计为准，如失败应判为源码 Bug。
 */
describe("QA - 格式化与方向/事件约定", () => {
  it("十六进制：空数据、非 ASCII 字节、大写两位空格分隔", () => {
    expect(formatHex([])).toBe("");
    expect(formatHex([0x00, 0x0f, 0x10, 0x7f, 0x80, 0xff])).toBe("00 0F 10 7F 80 FF");
    expect(formatHex(new Uint8Array([0x5f, 0x8d, 0x52, 0xb6]))).toBe("5F 8D 52 B6");
  });

  it("UTF-8 容错解码：非法字节以替换字符显示", () => {
    expect(decodeUtf8([0x48, 0x69])).toBe("Hi");
    expect(decodeUtf8([0xff, 0xfe])).toBe("\uFFFD\uFFFD");
  });

  it("时间戳严格为 YYYY-MM-DD HH:mm:ss.SSS（含毫秒补零）", () => {
    expect(formatTimestamp(new Date(2026, 0, 2, 3, 4, 5, 7).getTime())).toBe(
      "2026-01-02 03:04:05.007",
    );
    expect(formatTimestamp(new Date(2026, 11, 1, 16, 55, 56, 674).getTime())).toBe(
      "2026-12-01 16:55:56.674",
    );
  });

  it("RR/LR 文案与用户确认方向一致（RR 平台→终端、LR 终端→平台）", () => {
    expect(formatDirectionLabel("RR")).toBe("RR（平台→终端）");
    expect(formatDirectionLabel("LR")).toBe("LR（终端→平台）");
  });

  it("日志行方向标识与时间戳一致", () => {
    const ts = new Date(2026, 11, 1, 16, 55, 56, 674).getTime();
    const event: RelayDataEvent = {
      instanceId: "t1",
      direction: "RR",
      timestampMs: ts,
      payload: [0x5f],
      textPreview: "",
    };
    expect(formatLogLine(event, true)).toBe("[RR::2026-12-01 16:55:56.674] 5F");
    expect(formatLogLine(event, false)).toBe("[RR::2026-12-01 16:55:56.674] _");
  });

  it("事件名固定为 relay://data|status|error", () => {
    expect({ ...RELAY_EVENTS }).toEqual({
      DATA: "relay://data",
      STATUS: "relay://status",
      ERROR: "relay://error",
    });
  });

  it("snake_case 事件 payload 正确映射为前端模型，方向原样保留", () => {
    const data = mapDataEvent({
      instance_id: "tab-a",
      direction: "LR",
      timestamp_ms: 1234,
      payload: [0x5f, 0x8d],
      text_preview: "ignored",
    });
    expect(data.instanceId).toBe("tab-a");
    expect(data.direction).toBe("LR");
    expect(data.timestampMs).toBe(1234);
    expect(data.payload).toEqual([0x5f, 0x8d]);

    const status = mapInstanceStatus({
      instance_id: "tab-a",
      state: "CONNECTED",
      platform_connected: true,
      terminal_connected: false,
      terminal_listening: false,
      message: "平台服务器已连接",
    });
    expect(status.platformConnected).toBe(true);
    expect(status.terminalConnected).toBe(false);
    expect(status.terminalListening).toBe(false);
    expect(status.state).toBe("CONNECTED");
  });
});
