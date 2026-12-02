import { beforeEach, describe, expect, it, vi } from "vitest";

// 纯逻辑单测不依赖真实 Tauri invoke；返回成功响应避免 createInstance 报错污染。
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => ({ code: 0, data: null, message: "" })),
}));

import { createPinia, setActivePinia } from "pinia";
import { useAppState, MAX_DATA_PER_TAB, MAX_SEND_HISTORY } from "@/stores/appState";
import { createDefaultSettings } from "@/types/relay";
import type { RelayDataEvent } from "@/types/relay";

function evt(instanceId: string, direction: "RR" | "LR", index: number): RelayDataEvent {
  return {
    instanceId,
    direction,
    timestampMs: 1_700_000_000_000 + index,
    payload: [index & 0xff],
    textPreview: "",
  };
}

/**
 * QA 针对性用例：PRD R-11/R-13、架构第 8 节约定 4/7/13。
 */
describe("QA - 多标签隔离 / 历史上限 / 4007 链路", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it("tabId 与 instanceId 1:1，且各标签数据缓冲按 instance_id 隔离", () => {
    const state = useAppState();
    const tabA = state.addTab("TCP");
    const tabB = state.addTab("UDP");
    expect(tabA).not.toBe(tabB);
    expect(state.activeInstanceId).toBe(tabB);

    state.appendData(evt(tabA, "RR", 1));
    state.appendData(evt(tabA, "LR", 2));
    state.appendData(evt(tabB, "RR", 3));

    expect(state.dataByTab[tabA].map((e) => e.payload[0])).toEqual([1, 2]);
    expect(state.dataByTab[tabB].map((e) => e.payload[0])).toEqual([3]);
    // 当前活动视图只显示当前标签数据，不串扰。
    expect(state.activeData.map((e) => e.payload[0])).toEqual([3]);
    state.switchTab(tabA);
    expect(state.activeInstanceId).toBe(tabA);
    expect(state.activeData.map((e) => e.payload[0])).toEqual([1, 2]);
  });

  it("关闭标签清除该实例的数据缓冲与历史；其他标签不受影响", () => {
    const state = useAppState();
    const tabA = state.addTab("TCP");
    const tabB = state.addTab("UDP");
    state.appendData(evt(tabA, "RR", 1));
    state.appendData(evt(tabB, "RR", 2));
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

    state.removeTab(tabA);
    expect(state.dataByTab[tabA]).toBeUndefined();
    expect(state.sendHistory.filter((e) => e.instanceId === tabA)).toHaveLength(0);
    expect(state.dataByTab[tabB]).toHaveLength(1);
    expect(state.sendHistory.filter((e) => e.instanceId === tabB)).toHaveLength(1);
  });

  it("环形缓冲上限 5000/标签，FIFO 丢弃最旧", () => {
    const state = useAppState();
    const tab = state.addTab("TCP");
    for (let i = 0; i < MAX_DATA_PER_TAB + 20; i += 1) {
      state.appendData(evt(tab, "RR", i));
    }
    expect(state.dataByTab[tab]).toHaveLength(MAX_DATA_PER_TAB);
    expect(state.dataByTab[tab][0].payload[0]).toBe(20);
  });

  it("发送历史 200 上限 FIFO；hydrate 时超额同样裁剪到 200", () => {
    const state = useAppState();
    for (let i = 0; i < MAX_SEND_HISTORY + 10; i += 1) {
      state.appendSendHistory({
        instanceId: "x",
        target: i % 2 === 0 ? "platform" : "terminal",
        content: `m${i}`,
        timestampMs: i,
      });
    }
    expect(state.sendHistory).toHaveLength(MAX_SEND_HISTORY);
    expect(state.sendHistory[0].content).toBe("m10");
    expect(state.sendHistory.at(-1)?.content).toBe(`m${MAX_SEND_HISTORY + 9}`);

    state.hydrate({
      version: 1,
      tabs: [],
      activeTabId: "",
      global: createDefaultSettings(),
      sendHistory: Array.from({ length: 205 }, (_, i) => ({
        instanceId: "x",
        target: "terminal" as const,
        content: `h${i}`,
        timestampMs: i,
      })),
    });
    expect(state.sendHistory).toHaveLength(MAX_SEND_HISTORY);
    expect(state.sendHistory[0].content).toBe("h5");
  });

  it("错误码 4007 驱动超限标记与 error 数据链路（文案含未截断）", () => {
    const state = useAppState();
    const tab = state.addTab("UDP");
    state.pushError(4007, "报文 10 字节超过接收上限 4 字节（已完整保留，未截断）", tab);
    state.markLimitExceeded(tab);
    state.markLimitExceeded(tab);

    expect(state.lastError?.code).toBe(4007);
    expect(state.lastError?.message).toContain("未截断");
    expect(state.lastError?.instanceId).toBe(tab);
    expect(state.limitExceeded[tab]).toBe(2);
  });

  it("快照保存标签结构/复选框/发送历史，不含数据区日志", () => {
    const state = useAppState();
    const tab = state.addTab("UDP");
    state.updateUdpConfig(tab, { hexDisplay: true, forwardEnabled: false, recvCharLimit: 64 });
    state.appendData(evt(tab, "RR", 1));
    state.appendSendHistory({
      instanceId: tab,
      target: "terminal",
      content: "AA BB",
      timestampMs: 9,
    });

    const snapshot = state.snapshot();
    expect(snapshot.tabs[0].udpConfig.hexDisplay).toBe(true);
    expect(snapshot.tabs[0].udpConfig.forwardEnabled).toBe(false);
    expect(snapshot.tabs[0].udpConfig.recvCharLimit).toBe(64);
    expect(snapshot.sendHistory[0].content).toBe("AA BB");
    expect(JSON.stringify(snapshot)).not.toContain("payload");
  });
});
