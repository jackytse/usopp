import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import {
  useAppState,
  EXPORT_CANCELLED_CODE,
  MAX_DATA_PER_TAB,
  MAX_SEND_HISTORY,
} from "@/stores/appState";
import type { RelayDataEvent } from "@/types/relay";

const H = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: H.invoke }));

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
    H.invoke.mockReset();
    H.invoke.mockResolvedValue({ code: 0, data: null, message: "" });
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

  it("keeps all data events per tab with no cap", () => {
    expect(MAX_DATA_PER_TAB).toBe(0);
    const state = useAppState();
    const tabId = state.addTab("TCP");
    for (let index = 0; index < 1010; index += 1) {
      state.appendData({ ...makeEvent(index), instanceId: tabId });
    }
    expect(state.dataByTab[tabId]).toHaveLength(1010);
    expect(state.dataByTab[tabId][0].timestampMs).toBe(1_700_000_000_000);
    expect(state.dataRevision).toBe(1010);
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

  it("resetForNewRun clears per-run stats including system events, keeps drafts and send history", () => {
    const state = useAppState();
    const id = "reset-run-tab";
    // 造一批本轮数据：报文、计数、系统事件、图表、计时。
    state.appendData({
      instanceId: id,
      direction: "RR",
      timestampMs: Date.now(),
      payload: [1, 2, 3],
      textPreview: "",
    });
    state.appendSystemEvent({
      id: "",
      instanceId: id,
      timestampMs: Date.now(),
      kind: "status",
      label: "已开始监听，等待终端接入",
      address: ":9000",
      result: "监听",
      tone: "ok",
    });
    state.startedAtByTab[id] = Date.now() - 60_000;
    state.frozenUptimeByTab[id] = 60_000;
    state.resetForNewRun(id);

    expect(state.dataByTab[id]).toBeUndefined();
    expect(state.messageCountsByTab[id]).toBeUndefined();
    // 重启转发时旧事件全部清空；新的启动事件在清空后由后端 status 重新写入。
    expect(state.systemEventsByTab[id]).toBeUndefined();
    expect(state.chartSeriesByTab[id]).toBeUndefined();
    expect(state.startedAtByTab[id]).toBeNull();
    expect(state.frozenUptimeByTab[id]).toBe(0);
  });

  it("resetForNewRun 后旧 started_at_ms 不得覆盖本轮新起点", () => {
    const state = useAppState();
    const id = "barrier-tab";
    const oldStart = 1_700_000_000_000;
    state.resetForNewRun(id);
    // 模拟 perform 在新一轮写入的新起点（= barrier 时刻）。
    const newStart = Date.now();
    state.startedAtByTab[id] = newStart;
    // 后端仍带回上一轮旧起点（早于 barrier）时不得回退。
    state.applyStatusForMetrics(id, {
      instanceId: id,
      state: "RUNNING",
      platformConnected: true,
      terminalConnected: true,
      terminalListening: true,
      message: "转发中",
      startedAtMs: oldStart,
      accumulatedMs: 0,
    } as never);
    expect(state.startedAtByTab[id]).toBe(newStart);
  });

  it("uses backend timing from status instead of resetting startedAt locally", () => {
    const state = useAppState();
    const backendStart = Date.now() - 125_000; // 模拟前端刷新前已运行 125 秒
    const running = {
      instanceId: "timing-tab",
      state: "CONNECTED" as const,
      platformConnected: true,
      terminalConnected: true,
      message: "转发中",
      startedAtMs: backendStart,
      accumulatedMs: 0,
    };
    state.applyStatusForMetrics("timing-tab", running);
    expect(state.startedAtByTab["timing-tab"]).toBe(backendStart);

    const stopped = {
      ...running,
      state: "IDLE" as const,
      startedAtMs: null,
      accumulatedMs: 125_000,
    };
    state.applyStatusForMetrics("timing-tab", stopped);
    expect(state.startedAtByTab["timing-tab"]).toBeNull();
    expect(state.frozenUptimeByTab["timing-tab"]).toBe(125_000);
  });

  it("keeps accumulated uptime across an auto reconnect (no reset)", () => {
    const state = useAppState();
    const tabId = state.addTab("TCP");
    const now = Date.now();
    // 第一段：已运行 125s，平台断开（ERROR）带回累计时长。
    state.applyStatusForMetrics(tabId, {
      instanceId: tabId,
      state: "ERROR",
      platformConnected: false,
      terminalConnected: false,
      message: "服务器端已经断开",
      startedAtMs: null,
      accumulatedMs: 125_000,
    });
    expect(state.accumulatedByTab[tabId]).toBe(125_000);

    // 自动重连：新起点，后端仍带回此前累计 125s。
    const restartedAt = now - 3_000;
    state.applyStatusForMetrics(tabId, {
      instanceId: tabId,
      state: "CONNECTED",
      platformConnected: true,
      terminalConnected: false,
      message: "平台服务器已连接（自动重连）",
      startedAtMs: restartedAt,
      accumulatedMs: 125_000,
    });
    state.nowTick = now;
    expect(state.startedAtByTab[tabId]).toBe(restartedAt);
    // 累计时长必须保留：syncPrototypeFromEvent 会据此折算原型 task.startedAt，
    // 使概览页的 now - startedAt 包含重连前的运行时间。
    expect(state.accumulatedByTab[tabId]).toBe(125_000);

    // 事件推送的 status 不带累计字段，不得把已保存的累计清成 0。
    state.applyStatusForMetrics(tabId, {
      instanceId: tabId,
      state: "CONNECTED",
      platformConnected: true,
      terminalConnected: false,
      message: "平台服务器已连接（自动重连）",
    });
    expect(state.accumulatedByTab[tabId]).toBe(125_000);
  });
});

describe("exportTaskConfigFile", () => {
  const TAB_ID = "export-tab-1";

  /** 直接 hydrate 一个任务，避免 addTab 触发的异步 createInstance 干扰 invoke 断言。 */
  function seedExportTab(title: string): void {
    useAppState().hydrate({
      version: 1,
      tabs: [
        {
          tabId: TAB_ID,
          title,
          mode: "TCP",
          tcpConfig: {
            platformIp: "1.2.3.4",
            platformUrl: "",
            platformPort: 9000,
            localListenPort: 9100,
            forwardEnabled: true,
            hexDisplay: false,
          },
          udpConfig: {
            platformIp: "2.3.4.5",
            platformUrl: "http://udp.example.com",
            platformPort: 9200,
            localPort: 9300,
            terminalIp: "6.7.8.9",
            terminalPort: 9400,
            recvCharLimit: 128,
            forwardEnabled: true,
            hexDisplay: false,
          },
          createdAt: 12345,
        },
      ],
      activeTabId: TAB_ID,
      global: {
        hexDisplayDefault: false,
        forwardDefault: true,
        autoScroll: true,
        sendAreaVisible: false,
        autoCheckUpdate: true,
      },
      sendHistory: [],
    });
  }

  it("导出版本化任务 JSON，并按标题清洗默认文件名", async () => {
    const state = useAppState();
    seedExportTab('  A/B:C*D?E"F<G>H|I\u0001  ');
    H.invoke.mockResolvedValue({ code: 0, data: "C:/tmp/task.json", message: "" });

    const result = await state.exportTaskConfigFile(TAB_ID);

    expect(result).toEqual({ path: "C:/tmp/task.json", cancelled: false });
    expect(H.invoke).toHaveBeenCalledTimes(1);
    const [command, args] = H.invoke.mock.calls[0] as [string, Record<string, unknown>];
    expect(command).toBe("export_task_config");
    expect(args.tabId).toBe(TAB_ID);
    expect(args.fileName).toBe("A_B_C_D_E_F_G_H_I_.json");
    const payload = JSON.parse(args.content as string);
    expect(payload.version).toBe(1);
    expect(Object.keys(payload.task)).toEqual(
      expect.arrayContaining(["tabId", "title", "mode", "tcpConfig", "udpConfig", "createdAt"]),
    );
    expect(payload.task.tabId).toBe(TAB_ID);
    expect(payload.task.tcpConfig.platformIp).toBe("1.2.3.4");
    expect(payload.task.tcpConfig.platformPort).toBe(9000);
    // 逐字段校验 udpConfig 被完整序列化，而非仅有一个空壳键。
    expect(payload.task.udpConfig).toEqual({
      platformIp: "2.3.4.5",
      platformUrl: "http://udp.example.com",
      platformPort: 9200,
      localPort: 9300,
      terminalIp: "6.7.8.9",
      terminalPort: 9400,
      recvCharLimit: 128,
      forwardEnabled: true,
      hexDisplay: false,
    });
    expect(payload.task.title).toBe('  A/B:C*D?E"F<G>H|I\u0001  ');
    expect(payload.task.createdAt).toBe(12345);
  });

  it("空标题回退 usopp-task.json", async () => {
    const state = useAppState();
    seedExportTab("   ");
    H.invoke.mockResolvedValue({ code: 0, data: "/tmp/usopp-task.json", message: "" });

    await state.exportTaskConfigFile(TAB_ID);

    const [, args] = H.invoke.mock.calls[0] as [string, Record<string, unknown>];
    expect(args.fileName).toBe("usopp-task.json");
  });

  // 覆盖全部保留名模式（含大小写与带扩展名），确保不是只对 CON 精确匹配特判。
  // Windows 按第一个点之前的 basename 判定：CON.txt / com1.log 仍属保留名。
  it.each([
    "CON",
    "PRN",
    "AUX",
    "NUL",
    "COM1",
    "COM9",
    "LPT1",
    "LPT9",
    "con",
    "lpt9",
    "CON.txt",
    "com1.log",
    "lpt9.bin",
  ])("Windows 保留设备名 %s 加 _task 后缀", async (title) => {
    const state = useAppState();
    seedExportTab(`  ${title}  `);
    H.invoke.mockResolvedValue({ code: 0, data: "/tmp/export.json", message: "" });

    await state.exportTaskConfigFile(TAB_ID);

    const [, args] = H.invoke.mock.calls[0] as [string, Record<string, unknown>];
    expect(args.fileName).toBe(`${title}_task.json`);
  });

  it("取消码只返回 cancelled，不写 lastError", async () => {
    const state = useAppState();
    seedExportTab("任务");
    H.invoke.mockResolvedValue({
      code: EXPORT_CANCELLED_CODE,
      data: null,
      message: "已取消导出",
    });

    const result = await state.exportTaskConfigFile(TAB_ID);

    expect(result).toEqual({ path: null, cancelled: true });
    expect(state.lastError).toBeNull();
  });

  it("其它错误码写入 lastError 并返回失败", async () => {
    const state = useAppState();
    seedExportTab("任务");
    H.invoke.mockResolvedValue({ code: 5001, data: null, message: "磁盘写入失败" });

    const result = await state.exportTaskConfigFile(TAB_ID);

    expect(result).toEqual({ path: null, cancelled: false });
    expect(state.lastError?.code).toBe(5001);
    expect(state.lastError?.message).toBe("磁盘写入失败");
  });
});
