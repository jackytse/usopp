/**
 * 回归：概览「收发报文」使用独立累计计数，与事件列表长度解耦。
 * Vue store 与原型任务各维护一份计数；wired 任务由 bridge 从 store 同步。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

const H = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: H.invoke }));

import { createPinia, setActivePinia } from "pinia";
import { useAppState } from "@/stores/appState";
import type { PersistedConfig } from "@/types/relay";
import type { RuntimeSnapshotPayload } from "@/types/runtime";
import type { RelayDataEvent } from "@/types/relay";

const ENTRY_PATH = fileURLToPath(new URL("../../index.html", import.meta.url));
const FROZEN_PATH = fileURLToPath(
  new URL("../../docs/prototype/usopp-layout-prototype.html", import.meta.url),
);
const BRIDGE_PATH = fileURLToPath(new URL("../prototypeBridge.ts", import.meta.url));

const BASE_TIME = 1_700_000_000_000;

function dataEvent(tabId: string, index: number): RelayDataEvent {
  return {
    instanceId: tabId,
    direction: index % 3 === 0 ? "LR" : "RR",
    timestampMs: BASE_TIME + index,
    payload: [index & 0xff],
    textPreview: "",
  };
}

function config(tabId: string): PersistedConfig {
  return {
    version: 1,
    tabs: [
      {
        tabId,
        title: "计数任务",
        mode: "TCP",
        tcpConfig: {
          platformIp: "10.0.0.1",
          platformUrl: "",
          platformPort: 9000,
          localListenPort: 9100,
          forwardEnabled: true,
          hexDisplay: false,
        },
        udpConfig: {
          platformIp: "",
          platformUrl: "",
          platformPort: 0,
          localPort: 0,
          terminalIp: "",
          terminalPort: 0,
          recvCharLimit: 0,
          forwardEnabled: true,
          hexDisplay: false,
        },
        createdAt: 1,
      },
    ],
    activeTabId: tabId,
    global: {
      hexDisplayDefault: false,
      forwardDefault: true,
      autoScroll: true,
      sendAreaVisible: false,
      autoCheckUpdate: true,
    },
    sendHistory: [],
  };
}

function snapshotPayload(tabId: string): RuntimeSnapshotPayload {
  return {
    version: 1,
    instances: {
      [tabId]: {
        data_events: [
          { direction: "RR", timestamp_ms: BASE_TIME + 1, payload_hex: "0102" },
          { direction: "LR", timestamp_ms: BASE_TIME + 2, payload_hex: "03" },
        ],
        system_events: [],
        last_status: null,
        started_at_ms: null,
        accumulated_ms: 0,
        chart_buckets: [],
        last_connection_sample_ms: 0,
      },
    },
  };
}

describe("概览收发报文累计计数", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    H.invoke.mockReset();
    H.invoke.mockResolvedValue({ code: 0, data: null, message: "" });
  });

  it("Vue store 无条数上限，累计计数与事件列表同步增长", () => {
    const state = useAppState();
    const tabId = state.addTab("TCP");
    for (let index = 0; index < 1205; index += 1) {
      state.appendData(dataEvent(tabId, index));
    }

    // index % 3 === 0 → LR，共 402 条；RR 共 803 条。
    expect(state.dataByTab[tabId]).toHaveLength(1205);
    expect(state.activeMessageCounts).toEqual({
      rr: 803,
      lr: 402,
      bytes: 1205,
      rrBytes: 803,
      lrBytes: 402,
    });
    expect(state.activeTotalBytes).toBe(1205);

    // 清空显示区不影响累计口径；删除任务时才清理。
    state.clearData(tabId);
    expect(state.dataByTab[tabId]).toHaveLength(0);
    expect(state.activeMessageCounts.rr).toBe(803);
    state.removeTab(tabId);
    expect(state.messageCountsByTab[tabId]).toBeUndefined();
  });

  it("刷新恢复以运行时快照补齐累计基线，不重复累加也不倒退", () => {
    const state = useAppState();
    const tabId = "tab-counter";
    state.hydrate(config(tabId));
    expect(state.activeMessageCounts).toEqual({
      rr: 0,
      lr: 0,
      bytes: 0,
      rrBytes: 0,
      lrBytes: 0,
    });

    state.applyRuntimeSnapshot(snapshotPayload(tabId));
    // RR 载荷 2 字节、LR 载荷 1 字节。
    expect(state.activeMessageCounts).toEqual({
      rr: 1,
      lr: 1,
      bytes: 3,
      rrBytes: 2,
      lrBytes: 1,
    });

    state.appendData({ ...dataEvent(tabId, 9), payload: [7, 8] });
    // index=9 满足 9 % 3 === 0，是一条 LR（2 字节）。
    expect(state.activeMessageCounts).toEqual({
      rr: 1,
      lr: 2,
      bytes: 5,
      rrBytes: 2,
      lrBytes: 3,
    });
    // 再次拉到同一份快照时逐字段取较大值，累计数字不倒退、也不重复累加。
    state.applyRuntimeSnapshot(snapshotPayload(tabId));
    expect(state.activeMessageCounts).toEqual({
      rr: 1,
      lr: 2,
      bytes: 5,
      rrBytes: 2,
      lrBytes: 3,
    });
  });

  it("原型双轨：任务计数默认、累计写入与概览读取均到位", () => {
    for (const path of [ENTRY_PATH, FROZEN_PATH]) {
      const html = readFileSync(path, "utf8");
      expect(html).toContain(
        "msgRR: seedCounts.rr, msgLR: seedCounts.lr, msgBytes: seedCounts.bytes,",
      );
      // 冻结原型仍是旧写法，生产入口新增了分方向字段；用两边共有的子串断言。
      expect(html).toContain("msgRR: 0, msgLR: 0, msgBytes: 0,");
      expect(html).toContain("t.msgRR = (t.msgRR || 0) + 1;");
      expect(html).toContain("t.msgLR = (t.msgLR || 0) + 1;");
      // S4 派生字段缓存：index.html 的 pushEvent 改用 _bytes 缓存加速单条字节计算，
      // 但 msgBytes 仍是只增累计口径（不随环形裁剪回退）；冻结原型保持原写法。
      const bytesExpr =
        path === ENTRY_PATH
          ? "t.msgBytes = (t.msgBytes || 0) + size;"
          : "t.msgBytes = (t.msgBytes || 0) + hexToBytes(e.hex).length;";
      expect(html).toContain(bytesExpr);
      if (path === ENTRY_PATH) {
        expect(html).toContain("(e._bytes ??= hexToBytes(e.hex).length)");
      }
      // 主数值取累计计数而非被裁剪的事件数组长度。
      expect(html).toContain("['收发报文', String(rr + lr)");
      expect(html).toContain("fmtBytes(totalBytes)");
    }
    const entry = readFileSync(ENTRY_PATH, "utf8");
    expect(entry).toContain("typeof t.msgRR === 'number' ? t.msgRR :");
    expect(entry).toContain("__t.msgRR = Number(s.msgRR) || 0;");
    expect(entry).toContain("__t.msgBytes = Number(s.msgBytes) || 0;");
  });

  it("收发报文指标卡 hint 只显示 RR / LR，不再显示连接事件数", () => {
    const expectedHint = "'RR ' + rr + ' · LR ' + lr]";
    for (const [label, path] of [
      ["index.html", ENTRY_PATH],
      ["冻结原型", FROZEN_PATH],
    ] as const) {
      const line = readFileSync(path, "utf8")
        .split("\n")
        .find((text) => text.includes("['收发报文'"));
      if (!line) throw new Error(`${label} 缺少「收发报文」指标卡定义`);
      expect(line, `${label} 主数值应仍为 rr + lr`).toContain("['收发报文', String(rr + lr)");
      expect(line, `${label} hint 应为 RR / LR`).toContain(expectedHint);
      expect(line, `${label} hint 仍显示连接事件数`).not.toContain("连接事件");
    }
  });

  it("原型 pushEvent 无上限，计数与事件列表同步增长", () => {
    const html = readFileSync(ENTRY_PATH, "utf8");
    const start = html.indexOf("  const MAX_EVENTS_PER_TASK = 0; // 0 = 无上限");
    const end = html.indexOf("  function pushSystem", start);
    const factory = new Function(
      "hexToBytes",
      `${html.slice(start, end)}\nreturn { pushEvent };`,
    ) as (decode: (hex: string) => number[]) => {
      pushEvent: (
        task: {
          events: Array<{ t: number; dir?: string; sys?: string; hex?: string }>;
          msgRR?: number;
          msgLR?: number;
          msgBytes?: number;
        },
        event: { t: number; dir?: string; sys?: string; hex?: string },
      ) => void;
    };
    const { pushEvent } = factory(
      (hex) =>
        hex
          .replace(/\s+/g, "")
          .match(/.{2}/g)
          ?.map((pair) => Number.parseInt(pair, 16)) ?? [],
    );
    const task: {
      events: Array<{ t: number; dir?: string; sys?: string; hex?: string }>;
      msgRR?: number;
      msgLR?: number;
      msgBytes?: number;
      msgRRBytes?: number;
      msgLRBytes?: number;
    } = { events: [], msgRR: 0, msgLR: 0, msgBytes: 0, msgRRBytes: 0, msgLRBytes: 0 };
    for (let index = 0; index < 1200; index += 1) {
      pushEvent(task, { t: index, dir: index % 2 === 0 ? "RR" : "LR", hex: "0102" });
    }
    pushEvent(task, { t: 1200, sys: "与平台连接", hex: "FF" });
    expect(task.events).toHaveLength(1201);
    expect(task.msgRR).toBe(600);
    expect(task.msgLR).toBe(600);
    // 系统事件的 hex 不计入流量；msgRR/msgLR/msgBytes 均为「本任务累计」口径，
    // 无条数上限：1200 条数据 + 1 条系统事件全部保留；累计计数同步。
    // S4 的 _bytes 缓存仅加速单条字节计算，不改变累计语义。
    expect(task.msgBytes).toBe(2400);
    expect(task.msgRRBytes).toBe(1200);
    expect(task.msgLRBytes).toBe(1200);
  });

  it("bridge 同步 wired 任务的累计计数并写入本地快照", () => {
    const bridge = readFileSync(BRIDGE_PATH, "utf8");
    expect(bridge).toContain("appState.messageCountsByTab[task.id]");
    expect(bridge).toContain("task.msgRR = counts ? counts.rr :");
    expect(bridge).toContain("task.msgLR = counts ? counts.lr :");
    expect(bridge).toContain("msgRR: toNumber(task.msgRR),");
    expect(bridge).toContain("msgLR: toNumber(task.msgLR),");
    expect(bridge).toContain("msgBytes: toNumber(task.msgBytes),");
    expect(bridge).toContain("task.msgBytes = counts");
    expect(bridge).toContain("msgBytes?: number;");
    expect(bridge).toContain("task.msgRRBytes = counts?.rrBytes");
    expect(bridge).toContain("task.msgLRBytes = counts?.lrBytes");
    expect(bridge).toContain("msgRRBytes: toNumber(task.msgRRBytes),");
  });

  it("转发流量卡片在下方分别显示 RR / LR 流量", () => {
    const html = readFileSync(ENTRY_PATH, "utf8");
    expect(html).toContain("'RR ' + fmtBytes(rrBytes) + ' · LR ' + fmtBytes(lrBytes)");
    expect(html).toContain("msgRRBytes: seedCounts.rrBytes, msgLRBytes: seedCounts.lrBytes");
  });
});
