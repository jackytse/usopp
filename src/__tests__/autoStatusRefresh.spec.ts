/**
 * 转发期间概览每秒主动刷新：复用唯一 1s 时钟，不新增定时器。
 * 通过捕获真实 useRelayEvents 注册的时钟回调来驱动轮询，避免改造生产代码。
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";

interface InvokeResult {
  code: number;
  data: unknown;
  message: string;
}

const H = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  intervals: [] as Array<{ fn: () => void; delay: number }>,
  mounted: [] as Array<() => void>,
  unmounted: [] as Array<() => void>,
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: H.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: H.listen }));
vi.mock("vue", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vue")>();
  return {
    ...actual,
    onMounted: (callback: () => void) => {
      H.mounted.push(callback);
    },
    onUnmounted: (callback: () => void) => {
      H.unmounted.push(callback);
    },
  };
});

import { useRelayEvents } from "@/composables/useRelayEvents";
import { useAppState } from "@/stores/appState";

const originalWindow = (globalThis as { window?: unknown }).window;

function installClockWindow(): void {
  const win = {
    setInterval: vi.fn((fn: () => void, delay: number) => {
      H.intervals.push({ fn, delay });
      return H.intervals.length;
    }),
    clearInterval: vi.fn(),
  };
  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true });
}

/** 每个用例独立 Pinia、独立时钟记录；清掉 addTab 触发的 create_instance 调用。 */
function setup(): ReturnType<typeof useAppState> {
  setActivePinia(createPinia());
  H.invoke.mockReset();
  H.invoke.mockResolvedValue({ code: 0, data: null, message: "" } satisfies InvokeResult);
  H.listen.mockReset();
  H.listen.mockResolvedValue(() => {});
  H.intervals.length = 0;
  H.mounted.length = 0;
  H.unmounted.length = 0;
  installClockWindow();
  const state = useAppState();
  return state;
}

/** 挂载 composable 并返回唯一 1s 时钟的回调。 */
function mountClock(): () => void {
  useRelayEvents();
  for (const callback of H.mounted) callback();
  expect(H.intervals).toHaveLength(1);
  expect(H.intervals[0]?.delay).toBe(1000);
  return H.intervals[0]?.fn as () => void;
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function statusPayload(instanceId: string, message = "后端主动拉取状态") {
  return {
    instance_id: instanceId,
    state: "RUNNING",
    platform_connected: true,
    terminal_connected: true,
    terminal_listening: true,
    message,
  };
}

function setRunning(state: ReturnType<typeof useAppState>, instanceId: string): void {
  state.updateStatus({
    instanceId,
    state: "RUNNING",
    platformConnected: true,
    terminalConnected: true,
    terminalListening: true,
    message: "转发中",
  });
}

describe("转发期间每秒主动拉取实例状态", () => {
  beforeEach(() => setup());

  afterAll(() => {
    Object.defineProperty(globalThis, "window", {
      value: originalWindow,
      configurable: true,
      writable: true,
    });
  });

  it("转发运行时每秒调用一次 list_instances，并映射状态更新概览", async () => {
    const state = useAppState();
    const tabId = state.addTab("TCP");
    setRunning(state, tabId);
    const tick = mountClock();
    H.invoke.mockClear();
    H.invoke.mockResolvedValue({
      code: 0,
      data: [statusPayload(tabId)],
      message: "",
    } satisfies InvokeResult);

    for (let index = 0; index < 3; index += 1) {
      tick();
      await flush();
    }

    expect(H.invoke).toHaveBeenCalledTimes(3);
    expect(H.invoke).toHaveBeenCalledWith("list_instances", {});
    expect(state.instances[tabId]).toMatchObject({
      instanceId: tabId,
      state: "RUNNING",
      platformConnected: true,
      terminalConnected: true,
      terminalListening: true,
      message: "后端主动拉取状态",
    });
    expect(state.activeUptime).not.toBeNull();
    // 主动刷新不得伪造成系统事件，避免与 relay://status 监听重复。
    expect(state.systemEventsByTab[tabId]).toBeUndefined();
  });

  it("没有转发中任务或演示模式下不调用 list_instances", async () => {
    const state = useAppState();
    const tabId = state.addTab("TCP");
    state.updateStatus({
      instanceId: tabId,
      state: "IDLE",
      platformConnected: false,
      terminalConnected: false,
      message: "已停止",
    });
    const tick = mountClock();
    H.invoke.mockClear();
    H.invoke.mockResolvedValue({ code: 0, data: [], message: "" } satisfies InvokeResult);

    tick();
    await flush();
    expect(H.invoke).not.toHaveBeenCalled();

    setRunning(state, tabId);
    state.setDemoMode(true);
    tick();
    await flush();
    expect(H.invoke).not.toHaveBeenCalled();
  });

  it("停止转发后时钟继续运行但不再拉取", async () => {
    const state = useAppState();
    const tabId = state.addTab("UDP");
    setRunning(state, tabId);
    const tick = mountClock();
    H.invoke.mockClear();
    H.invoke.mockResolvedValue({ code: 0, data: [], message: "" } satisfies InvokeResult);

    tick();
    await flush();
    expect(H.invoke).toHaveBeenCalledTimes(1);

    state.updateStatus({
      instanceId: tabId,
      state: "IDLE",
      platformConnected: false,
      terminalConnected: false,
      message: "已停止",
    });
    tick();
    await flush();
    expect(H.invoke).toHaveBeenCalledTimes(1);
    expect(H.intervals).toHaveLength(1);
  });

  it("上一次 IPC 未完成时不会并发重复发起", async () => {
    const state = useAppState();
    const tabId = state.addTab("TCP");
    setRunning(state, tabId);
    const tick = mountClock();
    H.invoke.mockClear();
    let resolveInvoke: ((value: InvokeResult) => void) | null = null;
    H.invoke.mockImplementation(
      () =>
        new Promise<InvokeResult>((resolve) => {
          resolveInvoke = resolve;
        }),
    );

    tick();
    await flush();
    tick();
    await flush();
    expect(H.invoke).toHaveBeenCalledTimes(1);

    resolveInvoke?.({ code: 0, data: [], message: "" });
    await flush();
    tick();
    await flush();
    expect(H.invoke).toHaveBeenCalledTimes(2);
  });

  it("主动刷新返回成功标记供桥接层决定何时推进提示时间", async () => {
    const state = useAppState();
    state.addTab("TCP");
    H.invoke.mockClear();
    H.invoke.mockResolvedValue({ code: 0, data: [], message: "" } satisfies InvokeResult);
    await expect(state.refreshInstanceStatuses()).resolves.toBe(true);

    H.invoke.mockResolvedValue({
      code: 5001,
      data: null,
      message: "后端暂不可用",
    } satisfies InvokeResult);
    await expect(state.refreshInstanceStatuses()).resolves.toBe(false);
    expect(state.lastError).toBeNull();
  });

  it("IPC 失败静默降级，不写 lastError 也不覆盖现有状态", async () => {
    const state = useAppState();
    const tabId = state.addTab("TCP");
    setRunning(state, tabId);
    const tick = mountClock();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    H.invoke.mockClear();
    H.invoke.mockResolvedValue({
      code: 5001,
      data: null,
      message: "后端暂不可用",
    } satisfies InvokeResult);

    tick();
    await flush();
    expect(H.invoke).toHaveBeenCalledTimes(1);
    expect(state.lastError).toBeNull();
    expect(state.instances[tabId]?.message).toBe("转发中");

    H.invoke.mockRejectedValue(new Error("IPC 断开"));
    tick();
    await flush();
    expect(state.lastError).toBeNull();
    warnSpy.mockRestore();
  });
});
