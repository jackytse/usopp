import { beforeEach, describe, expect, it } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { useAppState, MAX_DATA_PER_TAB, MAX_SEND_HISTORY } from "@/stores/appState";
import type { RelayDataEvent } from "@/types/relay";

function makeEvent(index: number): RelayDataEvent {
  return {
    instanceId: "tab-test",
    direction: index % 2 === 0 ? "RR" : "LR",
    timestampMs: 1_700_000_000_000 + index,
    payload: [index & 0xff],
    textPreview: "",
  };
}

describe("appState store", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it("creates, switches, renames and removes tabs", () => {
    const state = useAppState();
    const first = state.addTab("TCP");
    const second = state.addTab("UDP");
    expect(state.tabs).toHaveLength(2);
    expect(state.activeTabId).toBe(second);

    state.switchTab(first);
    expect(state.activeTabId).toBe(first);
    state.renameTab(first, "自定义标签");
    expect(state.tabs[0].title).toBe("自定义标签");
    state.setMode(second, "TCP");
    expect(state.tabs[1].mode).toBe("TCP");

    state.removeTab(second);
    expect(state.tabs).toHaveLength(1);
    expect(state.sendHistoryForActive).toBeDefined();
  });

  it("keeps only the newest 5000 data events per tab", () => {
    const state = useAppState();
    const tabId = state.addTab("TCP");
    for (let index = 0; index < MAX_DATA_PER_TAB + 10; index += 1) {
      state.appendData({ ...makeEvent(index), instanceId: tabId });
    }
    expect(state.dataByTab[tabId]).toHaveLength(MAX_DATA_PER_TAB);
    expect(state.dataByTab[tabId][0].timestampMs).toBe(1_700_000_000_000 + 10);
    expect(state.dataRevision).toBe(MAX_DATA_PER_TAB + 10);
  });

  it("caps send history at 200 entries FIFO", () => {
    const state = useAppState();
    const tabId = state.addTab("TCP");
    for (let index = 0; index < MAX_SEND_HISTORY + 5; index += 1) {
      state.appendSendHistory({
        instanceId: tabId,
        target: index % 2 === 0 ? "platform" : "terminal",
        content: `msg-${index}`,
        timestampMs: index,
      });
    }
    expect(state.sendHistory).toHaveLength(MAX_SEND_HISTORY);
    expect(state.sendHistory[0].content).toBe("msg-5");
    expect(state.sendHistoryForActive.at(-1)?.content).toBe(`msg-${MAX_SEND_HISTORY + 4}`);
  });

  it("hydrates and snapshots tabs, settings and history", () => {
    const state = useAppState();
    state.hydrate({
      version: 1,
      tabs: [
        {
          tabId: "restore-1",
          title: "恢复的标签",
          mode: "UDP",
          tcpConfig: {
            platformIp: "1.2.3.4",
            platformUrl: "",
            platformPort: 100,
            localListenPort: 200,
            forwardEnabled: false,
            hexDisplay: true,
          },
          udpConfig: {
            platformIp: "1.2.3.4",
            platformUrl: "",
            platformPort: 100,
            localPort: 300,
            terminalIp: "5.6.7.8",
            terminalPort: 400,
            recvCharLimit: 64,
            forwardEnabled: false,
            hexDisplay: true,
          },
          createdAt: 123,
        },
      ],
      activeTabId: "restore-1",
      global: {
        hexDisplayDefault: true,
        forwardDefault: false,
        autoScroll: false,
        sendAreaVisible: false,
        autoCheckUpdate: true,
      },
      sendHistory: [
        {
          instanceId: "restore-1",
          target: "terminal",
          content: "AA",
          timestampMs: 9,
        },
      ],
    });
    expect(state.tabs[0].udpConfig.terminalIp).toBe("5.6.7.8");
    expect(state.activeTabId).toBe("restore-1");
    expect(state.sendAreaVisible).toBe(false);
    const snapshot = state.snapshot();
    expect(snapshot.tabs[0].title).toBe("恢复的标签");
    expect(snapshot.global.autoCheckUpdate).toBe(true);
    expect(snapshot.sendHistory[0].content).toBe("AA");
  });

  it("updates status from event payloads and freezes uptime on ERROR", () => {
    const state = useAppState();
    const connected = {
      instanceId: "tab-test",
      state: "CONNECTED" as const,
      platformConnected: true,
      terminalConnected: false,
      message: "平台已连接",
    };
    state.updateStatus(connected);
    state.applyStatusForMetrics("tab-test", connected);
    expect(state.instances["tab-test"].state).toBe("CONNECTED");
    expect(state.startedAtByTab["tab-test"]).not.toBeNull();

    const failed = { ...connected, state: "ERROR" as const, message: "链路异常" };
    state.updateStatus(failed);
    state.applyStatusForMetrics("tab-test", failed);
    expect(state.instances["tab-test"].state).toBe("ERROR");
    expect(state.instances["tab-test"].message).toBe("链路异常");
    expect(state.startedAtByTab["tab-test"]).toBeNull();
  });
});
