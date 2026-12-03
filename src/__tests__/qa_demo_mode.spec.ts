import { beforeEach, describe, expect, it, vi } from "vitest";

// QA 临时契约用例：演示模式不得污染持久化快照，不得调用真实 IPC，关闭后精确恢复。
const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  Channel: class {},
}));

import { createPinia, setActivePinia } from "pinia";
import { useAppState } from "@/stores/appState";
import { createTcpConfig, type RelayDataEvent } from "@/types/relay";

const OK = { code: 0, data: null, message: "" };
const event = (tabId: string, index: number): RelayDataEvent => ({
  instanceId: tabId,
  direction: "RR",
  timestampMs: 1_700_000_000_000 + index,
  payload: [index & 0xff],
  textPreview: "",
});

describe("QA - 演示模式契约", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(OK);
    setActivePinia(createPinia());
  });

  it("snapshot() 在演示模式下仍为五字段且不含任何 demo 字段", () => {
    const state = useAppState();
    state.addTab("TCP");
    state.setDemoMode(true);
    expect(state.demoMode).toBe(true);
    expect(Object.keys(state.snapshot()).sort()).toEqual(
      ["activeTabId", "global", "sendHistory", "tabs", "version"].sort(),
    );
    const serialized = JSON.stringify(state.snapshot());
    // demo 任务本身是 tabs 数据，允许出现；禁止的是把开关/通知等模式状态写进快照。
    for (const key of ['"demoMode"', '"demoNotice"', '"demoFixture"']) {
      expect(serialized).not.toContain(key);
    }
  });

  it("默认真实模式不加载任何演示数据，内存图仍为 null", () => {
    const state = useAppState();
    state.addTab("TCP");
    expect(state.demoMode).toBe(false);
    expect(state.tabs.length).toBe(1);
    expect(state.tabs[0].title).not.toContain("现场");
    expect(state.activeChartSeries.memorySamples).toBeNull();
  });

  it("开启演示后载入 6 任务 / 2 运行中，关闭后精确恢复原状态", () => {
    const state = useAppState();
    const realTab = state.addTab("TCP");
    state.renameTab(realTab, "真实任务A");
    state.appendData(event(realTab, 1));
    state.updateDraft(realTab, "platform", { content: "真实草稿" });
    const before = JSON.stringify(state.snapshot());
    const beforeDraft = state.activeSendDraft.platform.content;

    state.setDemoMode(true);
    expect(state.tabs.length).toBe(6);
    expect(state.runningTaskCount).toBe(2);
    expect(state.tabs[0].title).toBe("现场 A 通道");
    expect(state.activeChartSeries.memorySamples).not.toBeNull();

    state.setDemoMode(false);
    expect(state.demoMode).toBe(false);
    expect(JSON.stringify(state.snapshot())).toBe(before);
    expect(state.activeSendDraft.platform.content).toBe(beforeDraft);
    expect(state.tabs.length).toBe(1);
    expect(state.activeChartSeries.memorySamples).toBeNull();
  });

  it("hydrate 强制退出演示模式", () => {
    const state = useAppState();
    state.addTab("TCP");
    state.setDemoMode(true);
    expect(state.demoMode).toBe(true);
    state.hydrate({
      version: 1,
      tabs: [],
      activeTabId: "",
      global: state.snapshot().global,
      sendHistory: [],
    });
    expect(state.demoMode).toBe(false);
    expect(state.tabs.length).toBe(0);
  });

  it("演示模式下关键动作被拦截，不调用真实 IPC", () => {
    const state = useAppState();
    state.setDemoMode(true);
    const callsBefore = invokeMock.mock.calls.length;
    state.savePersistedConfig();
    state.startTcp("t1", createTcpConfig());
    state.sendToPlatform("t1", "AT+READ?");
    expect(invokeMock.mock.calls.length).toBe(callsBefore);
    expect(state.demoNotice?.text).toContain("演示模式");
  });
});
