/**
 * 后端运行时快照应用语义：替换 data、系统事件按 key 去重、桶映射/重放、
 * 运行起点恢复、demo 守卫，以及 hex 解码容错。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";

import { useAppState } from "@/stores/appState";
import type { PersistedConfig } from "@/types/relay";
import type { RuntimeSnapshotPayload } from "@/types/runtime";
import { hexToBytes } from "@/utils/format";

const H = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: H.invoke }));

function config(): PersistedConfig {
  return {
    version: 1,
    tabs: [
      {
        tabId: "tab-1",
        title: "恢复任务",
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
    activeTabId: "tab-1",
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

function payload(
  overrides: Partial<RuntimeSnapshotPayload["instances"]["tab-1"]> = {},
): RuntimeSnapshotPayload {
  return {
    version: 1,
    instances: {
      "tab-1": {
        data_events: [
          { direction: "RR", timestamp_ms: 1_700_000_000_100, payload_hex: "5F8D52B6" },
          { direction: "LR", timestamp_ms: 1_700_000_000_200, payload_hex: "ff 00" },
        ],
        system_events: [
          {
            instance_id: "tab-1",
            timestamp_ms: 1_700_000_000_050,
            kind: "status",
            label: "平台服务器已连接",
            address: "10.0.0.1:9000",
            result: "连接",
            tone: "ok",
          },
        ],
        last_status: {
          instance_id: "tab-1",
          state: "RUNNING",
          platform_connected: true,
          terminal_connected: true,
          terminal_listening: true,
          message: "双向透传中",
        },
        started_at_ms: 1_699_999_999_000,
        accumulated_ms: 0,
        chart_buckets: [
          {
            bucket_start_ms: 1_700_000_000_000,
            rr: 2,
            lr: 1,
            rr_bytes: 20,
            lr_bytes: 10,
            connections: 2,
            has_connection_sample: true,
          },
        ],
        last_connection_sample_ms: 1_700_000_000_123,
        ...overrides,
      },
    },
  };
}

describe("hexToBytes", () => {
  it("容忍空格、小写与奇数长度，坏数据不抛错", () => {
    expect(hexToBytes("5f 8d 52 B6")).toEqual([95, 141, 82, 182]);
    expect(hexToBytes("5F8D5")).toEqual([95, 141]);
    expect(hexToBytes("")).toEqual([]);
    expect(hexToBytes("ZZ 01")).toEqual([0, 1]);
  });
});

describe("applyRuntimeSnapshot", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    H.invoke.mockReset();
    H.invoke.mockResolvedValue({ code: 0, data: null, message: "" });
  });

  it("用后端全量计数恢复基线，不受快照仅保留 10000 条事件影响", () => {
    const state = useAppState();
    state.hydrate(config());
    state.applyRuntimeSnapshot(
      payload({ total_rr: 15_000, total_lr: 12_000, total_bytes: 330_000 }),
    );
    const counts = state.messageCountsByTab["tab-1"];
    expect(counts).toMatchObject({ rr: 15_000, lr: 12_000, bytes: 330_000 });
    // 快照事件只有 2 条，但累计值必须取后端全量计数而非事件条数。
    expect(state.dataByTab["tab-1"]).toHaveLength(2);
  });

  it("按替换语义写入数据，按去重键合并系统事件，并显式映射 snake_case 桶", () => {
    const state = useAppState();
    state.hydrate(config());
    state.appendData({
      instanceId: "tab-1",
      direction: "RR",
      timestampMs: 1_600_000_000_000,
      payload: [1],
      textPreview: "旧数据",
    });
    state.appendSystemEvent({
      id: "old-unique",
      instanceId: "tab-1",
      timestampMs: 1_700_000_000_050,
      kind: "status",
      label: "平台服务器已连接",
      address: "10.0.0.1:9000",
      result: "连接",
      tone: "ok",
    });
    state.appendSystemEvent({
      id: "old-extra",
      instanceId: "tab-1",
      timestampMs: 1_700_000_000_060,
      kind: "status",
      label: "本地监听已开启",
      address: ":9100",
      result: "监听",
      tone: "ok",
    });
    const revision = state.dataRevision;

    state.applyRuntimeSnapshot(payload());

    expect(state.dataByTab["tab-1"]).toHaveLength(2);
    expect(state.dataByTab["tab-1"][0].payload).toEqual([95, 141, 82, 182]);
    expect(state.dataByTab["tab-1"][1].payload).toEqual([255, 0]);
    expect(state.dataByTab["tab-1"].some((event) => event.textPreview === "旧数据")).toBe(false);

    const labels = state.systemEventsByTab["tab-1"].map((event) => event.id);
    // 快照中的同名事件去重后只保留一份，快照后到达的其它事件保留。
    expect(labels.filter((id) => id.includes("平台服务器已连接"))).toHaveLength(1);
    expect(labels).toContain("old-extra");
    expect(state.systemEventsByTab["tab-1"].map((event) => event.timestampMs)).toEqual([
      1_700_000_000_050, 1_700_000_000_060,
    ]);

    const series = state.chartSeriesByTab["tab-1"];
    expect(series.buckets).toHaveLength(1);
    expect(series.buckets[0]).toEqual({
      bucketStartMs: 1_700_000_000_000,
      rr: 2,
      lr: 1,
      rrBytes: 20,
      lrBytes: 10,
      connections: 2,
      hasConnectionSample: true,
    });
    expect(series.lastConnectionSampleMs).toBe(1_700_000_000_123);
    expect(series.memorySamples).toBeNull();
    expect(state.startedAtByTab["tab-1"]).toBe(1_699_999_999_000);
    expect(state.frozenUptimeByTab["tab-1"]).toBe(0);
    expect(state.instances["tab-1"]?.state).toBe("RUNNING");
    expect(state.dataRevision).toBe(revision + 1);
  });

  it("桶缺失时用 data_events 重放，并恢复冻结时长", () => {
    const state = useAppState();
    state.hydrate(config());
    state.applyRuntimeSnapshot(
      payload({
        chart_buckets: [],
        last_status: {
          instance_id: "tab-1",
          state: "IDLE",
          platform_connected: false,
          terminal_connected: false,
          terminal_listening: false,
          message: "已停止",
        },
        started_at_ms: null,
        accumulated_ms: 12_345,
      }),
    );
    expect(state.chartSeriesByTab["tab-1"].buckets).toHaveLength(1);
    expect(state.chartSeriesByTab["tab-1"].buckets[0].rr).toBe(1);
    expect(state.chartSeriesByTab["tab-1"].buckets[0].lr).toBe(1);
    expect(state.startedAtByTab["tab-1"]).toBeNull();
    expect(state.frozenUptimeByTab["tab-1"]).toBe(12_345);
  });

  it("恢复后的运行起点不会被 applyStatusForMetrics 重置", () => {
    const state = useAppState();
    state.hydrate(config());
    state.applyRuntimeSnapshot(payload());
    state.applyStatusForMetrics("tab-1", {
      instanceId: "tab-1",
      state: "RUNNING",
      platformConnected: true,
      terminalConnected: true,
      terminalListening: true,
      message: "转发中",
    });
    expect(state.startedAtByTab["tab-1"]).toBe(1_699_999_999_000);
  });

  it("demo 模式与非法 payload 静默跳过", () => {
    const state = useAppState();
    state.hydrate(config());
    state.setDemoMode(true);
    const before = state.dataByTab["tab-1"]?.length ?? 0;
    state.applyRuntimeSnapshot(payload());
    expect(state.dataByTab["tab-1"]?.length ?? 0).toBe(before);
    state.setDemoMode(false);

    const revision = state.dataRevision;
    state.applyRuntimeSnapshot({
      version: 1,
      instances: null,
    } as unknown as RuntimeSnapshotPayload);
    expect(state.dataRevision).toBe(revision);
  });
});
