import { beforeEach, describe, expect, it, vi } from "vitest";

// 独立 QA 用例：验证 v2 新增内存状态契约，不触碰持久化字段。
// 用 mock 的 invokeCommand 返回成功，避免 createInstance / save_config 触发真实 IPC。
const invokeCommandMock = vi.hoisted(() => vi.fn());
vi.mock("@/utils/ipc", () => ({ invokeCommand: invokeCommandMock }));

import { createPinia, setActivePinia } from "pinia";
import { useAppState } from "@/stores/appState";
import { createChartSeries, createSendDrafts } from "@/types/views";
import type { RelayDataEvent } from "@/types/relay";
import type { SystemEvent } from "@/types/views";
import { bucketStartOf, MAX_BUCKETS, pruneBuckets, upsertBucket } from "@/utils/chart";

const OK = { code: 0, data: null, message: "" };

function dataEvent(tabId: string, index: number, direction: "RR" | "LR" = "RR"): RelayDataEvent {
  return {
    instanceId: tabId,
    direction,
    timestampMs: 1_700_000_000_000 + index,
    payload: [index & 0xff, (index >> 8) & 0xff],
    textPreview: "",
  };
}

function systemEvent(tabId: string, index: number): SystemEvent {
  return {
    id: "",
    instanceId: tabId,
    timestampMs: 1_700_000_000_000 + index,
    kind: "status",
    label: "平台已连接",
    address: "1.2.3.4:9000",
    result: "连接",
    tone: "ok",
  };
}

const NEW_MEMORY_KEYS = [
  "payload",
  "systemEventsByTab",
  "chartSeriesByTab",
  "startedAtByTab",
  "frozenUptimeByTab",
  "sendDraftsByTab",
  "activeView",
  "scratch",
  "memorySamples",
  "unreadData",
];

describe("QA - v2 Store 契约与内存隔离", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    invokeCommandMock.mockResolvedValue(OK);
    setActivePinia(createPinia());
  });

  it("snapshot() 顶层仍为五字段且不含任何新增内存数据", () => {
    const state = useAppState();
    const tab = state.addTab("TCP");
    state.appendData(dataEvent(tab, 1));
    state.appendSystemEvent(systemEvent(tab, 2));
    state.updateDraft(tab, "platform", { content: "草稿A", checked: true });
    state.setScratch(tab, "待填入");
    state.applyStatusForMetrics(tab, {
      instanceId: tab,
      state: "CONNECTED",
      platformConnected: true,
      terminalConnected: false,
      message: "平台已连接",
    });

    const snapshot = state.snapshot();
    expect(Object.keys(snapshot).sort()).toEqual(
      ["activeTabId", "global", "sendHistory", "tabs", "version"].sort(),
    );
    const serialized = JSON.stringify(snapshot);
    for (const key of NEW_MEMORY_KEYS) expect(serialized).not.toContain(key);
  });

  it("appendData 每条数据事件恰好令 dataRevision +1（系统事件另计）", () => {
    const state = useAppState();
    const tab = state.addTab("UDP");
    const base = state.dataRevision;
    for (let index = 0; index < 5; index += 1) {
      const before = state.dataRevision;
      state.appendData(dataEvent(tab, index));
      expect(state.dataRevision).toBe(before + 1);
    }
    expect(state.dataRevision).toBe(base + 5);
    state.appendSystemEvent(systemEvent(tab, 99));
    expect(state.dataRevision).toBe(base + 6);
  });

  it("removeTab 清理全部新 Map 且保持会话级状态不变", () => {
    const state = useAppState();
    const tab = state.addTab("TCP");
    state.appendData(dataEvent(tab, 1));
    state.markLimitExceeded(tab);
    state.appendSystemEvent(systemEvent(tab, 2));
    state.applyStatusForMetrics(tab, {
      instanceId: tab,
      state: "CONNECTED",
      platformConnected: true,
      terminalConnected: false,
      message: "平台已连接",
    });
    state.updateDraft(tab, "terminal", { content: "草稿B" });
    state.setActiveView("history");
    state.setDataSearch("关键字");

    for (const map of [
      state.systemEventsByTab,
      state.chartSeriesByTab,
      state.startedAtByTab,
      state.frozenUptimeByTab,
      state.sendDraftsByTab,
    ]) {
      expect(map[tab]).toBeDefined();
    }

    state.removeTab(tab);
    for (const map of [
      state.systemEventsByTab,
      state.chartSeriesByTab,
      state.startedAtByTab,
      state.frozenUptimeByTab,
      state.sendDraftsByTab,
    ]) {
      expect(map[tab]).toBeUndefined();
    }
    expect(state.dataByTab[tab]).toBeUndefined();
    expect(state.instances[tab]).toBeUndefined();
    expect(state.limitExceeded[tab]).toBeUndefined();
    expect(state.activeView).toBe("history");
    expect(state.dataSearch).toBe("关键字");
  });

  it("hydrate 清空全部新 Map 并重置会话级状态", () => {
    const state = useAppState();
    const tab = state.addTab("TCP");
    state.appendData(dataEvent(tab, 1));
    state.markLimitExceeded(tab);
    state.appendSystemEvent(systemEvent(tab, 2));
    state.updateDraft(tab, "platform", { content: "草稿" });
    state.setActiveView("send");
    state.setDataSearch("过滤词");

    state.hydrate({
      version: 1,
      tabs: [{ ...state.tabs[0] }],
      activeTabId: tab,
      global: state.snapshot().global,
      sendHistory: [],
    });

    expect(Object.keys(state.systemEventsByTab)).toHaveLength(0);
    expect(Object.keys(state.chartSeriesByTab)).toHaveLength(0);
    expect(Object.keys(state.startedAtByTab)).toHaveLength(0);
    expect(Object.keys(state.frozenUptimeByTab)).toHaveLength(0);
    expect(Object.keys(state.sendDraftsByTab)).toHaveLength(0);
    expect(Object.keys(state.instances)).toHaveLength(0);
    expect(Object.keys(state.limitExceeded)).toHaveLength(0);
    expect(state.dataByTab[tab]).toEqual([]);
    expect(state.dataRevision).toBe(0);
    expect(state.activeView).toBe("overview");
    expect(state.dataSearch).toBe("");
  });

  it("1 秒桶 FIFO：最多保留 30 桶，旧桶被裁剪且真实 0 值不被伪造为曲线", () => {
    const series = createChartSeries();
    const base = 1_700_000_000_000;
    for (let index = 0; index < 45; index += 1) {
      upsertBucket(series, base + index * 1000, index % 2 === 0 ? "RR" : "LR", 4);
      pruneBuckets(series, base + index * 1000);
    }
    expect(series.buckets.length).toBeLessThanOrEqual(MAX_BUCKETS);
    expect(series.buckets).toHaveLength(MAX_BUCKETS);
    expect(series.buckets[0].bucketStartMs).toBe(bucketStartOf(base + 15_000));
    expect(series.buckets.at(-1)?.bucketStartMs).toBe(bucketStartOf(base + 44_000));
    expect(series.memorySamples).toBeNull();
  });

  it("activeTimeline 合并数据与系统事件并按时间排序，系统事件不占字节", () => {
    const state = useAppState();
    const tab = state.addTab("TCP");
    state.appendData(dataEvent(tab, 3000));
    state.appendSystemEvent(systemEvent(tab, 1000));
    state.appendData(dataEvent(tab, 2000));

    const timeline = state.activeTimeline;
    expect(timeline).toHaveLength(3);
    expect(timeline.map((entry) => entry.timestampMs)).toEqual([
      1_700_000_001_000, 1_700_000_002_000, 1_700_000_003_000,
    ]);
    expect(timeline.filter((entry) => entry.entryKind === "system")).toHaveLength(1);
    expect(timeline[0].entryKind).toBe("system");
  });

  it("clearData 只清当前任务显示区，不影响其他任务/草稿/历史/连接", () => {
    const state = useAppState();
    const tabA = state.addTab("TCP");
    const tabB = state.addTab("UDP");
    state.appendData(dataEvent(tabA, 1));
    state.appendData(dataEvent(tabB, 2));
    state.appendSystemEvent(systemEvent(tabA, 3));
    state.updateDraft(tabA, "platform", { content: "保留草稿" });
    state.appendSendHistory({
      instanceId: tabA,
      target: "platform",
      content: "保留历史",
      timestampMs: 4,
    });
    state.updateStatus({
      instanceId: tabA,
      state: "CONNECTED",
      platformConnected: true,
      terminalConnected: true,
      message: "平台已连接",
    });

    state.clearData(tabA);
    expect(state.dataByTab[tabA]).toEqual([]);
    expect(state.systemEventsByTab[tabA]).toEqual([]);
    expect(state.chartSeriesByTab[tabA]).toBeUndefined();
    expect(state.dataByTab[tabB]).toHaveLength(1);
    expect(state.sendDraftsByTab[tabA].platform.content).toBe("保留草稿");
    expect(state.sendHistoryForActive).toHaveLength(0); // 当前任务是 B，不是历史被清
    state.switchTab(tabA);
    expect(state.sendHistoryForActive).toHaveLength(1);
    expect(state.instances[tabA].state).toBe("CONNECTED");
  });

  it("双目标草稿按任务隔离，填入不发送", () => {
    const state = useAppState();
    const tabA = state.addTab("TCP");
    const tabB = state.addTab("UDP");
    state.updateDraft(tabA, "platform", { content: "平台内容", checked: true });
    state.updateDraft(tabA, "terminal", { content: "终端内容", checked: false });
    state.setScratch(tabA, "报文草稿");
    // addTab(B) 后当前任务是 B；先切回 A 才能断言 A 的草稿。
    state.switchTab(tabA);

    expect(state.activeSendDraft.platform).toEqual({ content: "平台内容", checked: true });
    expect(state.activeSendDraft.terminal).toEqual({ content: "终端内容", checked: false });
    expect(state.activeSendDraft.scratch).toBe("报文草稿");
    expect(state.activeSendDraft.platform.content).not.toBe(state.activeSendDraft.terminal.content);
    expect(state.sendHistory).toHaveLength(0);
    expect(invokeCommandMock).not.toHaveBeenCalledWith("send_to_platform", expect.anything());

    state.switchTab(tabB);
    expect(state.activeSendDraft).toEqual(createSendDrafts());
    state.switchTab(tabA);
    expect(state.activeSendDraft.platform.content).toBe("平台内容");
  });

  it("清空当前任务历史只过滤该任务且调用 save_config 落盘", async () => {
    const state = useAppState();
    const tabA = state.addTab("TCP");
    const tabB = state.addTab("UDP");
    state.appendSendHistory({
      instanceId: tabA,
      target: "platform",
      content: "A",
      timestampMs: 1,
    });
    state.appendSendHistory({
      instanceId: tabB,
      target: "terminal",
      content: "B",
      timestampMs: 2,
    });
    invokeCommandMock.mockClear();

    await expect(state.clearSendHistoryForTab(tabA)).resolves.toBe(true);
    expect(state.sendHistory).toHaveLength(1);
    expect(state.sendHistory[0].content).toBe("B");
    expect(invokeCommandMock).toHaveBeenCalledWith("save_config", {
      cfg: expect.objectContaining({
        version: 1,
        sendHistory: [expect.objectContaining({ content: "B" })],
      }),
    });
  });

  it("运行中禁止切协议；停止态切协议走 dispose → create 重建实例", async () => {
    const state = useAppState();
    const tab = state.addTab("TCP");
    state.updateStatus({
      instanceId: tab,
      state: "CONNECTED",
      platformConnected: true,
      terminalConnected: false,
      message: "平台已连接",
    });
    state.setMode(tab, "UDP");
    expect(state.tabs[0].mode).toBe("TCP");
    expect(state.lastError?.code).toBe(4005);

    state.updateStatus({
      instanceId: tab,
      state: "IDLE",
      platformConnected: false,
      terminalConnected: false,
      message: "已停止",
    });
    invokeCommandMock.mockClear();
    state.setMode(tab, "UDP");
    expect(state.tabs[0].mode).toBe("UDP");
    expect(state.instances[tab]).toBeUndefined();
    // setMode 在 disposeInstance().then() 里异步创建实例，需等微任务落地。
    await vi.waitFor(() => {
      const calls = invokeCommandMock.mock.calls.map((call) => call[0]);
      expect(calls).toContain("dispose_instance");
      expect(calls).toContain("create_instance");
      expect(calls.indexOf("dispose_instance")).toBeLessThan(calls.indexOf("create_instance"));
    });
  });
});
