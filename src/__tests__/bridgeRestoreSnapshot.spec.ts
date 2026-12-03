/**
 * 桌面入口刷新恢复顺序：实例 settle → get_runtime_snapshot → apply →
 * 强制 list_instances → syncTask + 一次性 renderAll；失败静默、非 Tauri 不请求。
 */
import { afterAll, describe, expect, it, vi } from "vitest";

const H = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  getCurrentWindow: vi.fn(),
  calls: [] as string[],
  intervals: [] as Array<{ fn: () => void; delay: number }>,
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: H.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: H.listen }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: H.getCurrentWindow }));

const originalGlobals = {
  window: (globalThis as { window?: unknown }).window,
  document: (globalThis as { document?: unknown }).document,
  navigator: (globalThis as { navigator?: unknown }).navigator,
  localStorage: (globalThis as { localStorage?: unknown }).localStorage,
};

function makeElement() {
  return {
    textContent: "",
    innerHTML: "",
    dataset: {},
    style: {},
    isConnected: true,
    classList: { add: vi.fn(), remove: vi.fn(), contains: vi.fn(() => false), toggle: vi.fn() },
    setAttribute: vi.fn(),
    appendChild: vi.fn(),
    append: vi.fn(),
    prepend: vi.fn(),
    remove: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    querySelectorAll: vi.fn(() => []),
  };
}

function installGlobals(tauri: boolean): void {
  const win = {
    ...(tauri ? { __TAURI_INTERNALS__: {} } : {}),
    setInterval: vi.fn((fn: () => void, delay: number) => {
      H.intervals.push({ fn, delay });
      return H.intervals.length;
    }),
    clearInterval: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  const doc = {
    querySelector: vi.fn(() => null),
    querySelectorAll: vi.fn(() => []),
    getElementById: vi.fn(() => null),
    createElement: vi.fn(() => makeElement()),
    createElementNS: vi.fn(() => makeElement()),
    createTextNode: vi.fn(() => makeElement()),
    addEventListener: vi.fn(),
    visibilityState: "visible",
    head: makeElement(),
    body: makeElement(),
    documentElement: makeElement(),
  };
  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, "document", { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, "navigator", {
    value: { userAgent: "node" },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "localStorage", {
    value: { getItem: vi.fn(() => null), setItem: vi.fn() },
    configurable: true,
    writable: true,
  });
}

type Bridge = (typeof import("../prototypeBridge"))["default"];

const runtimeSnapshot = {
  version: 1,
  instances: {
    "restored-1": {
      data_events: [{ direction: "RR", timestamp_ms: 1_700_000_000_100, payload_hex: "0102" }],
      system_events: [
        {
          instance_id: "restored-1",
          timestamp_ms: 1_700_000_000_050,
          kind: "status",
          label: "平台服务器已连接",
          address: "10.0.0.1:9000",
          result: "连接",
          tone: "ok",
        },
      ],
      last_status: {
        instance_id: "restored-1",
        state: "RUNNING",
        platform_connected: true,
        terminal_connected: true,
        terminal_listening: true,
        message: "双向透传中",
      },
      started_at_ms: null,
      accumulated_ms: 3_000,
      chart_buckets: [
        {
          bucket_start_ms: 1_700_000_000_000,
          rr: 1,
          lr: 0,
          rr_bytes: 2,
          lr_bytes: 0,
          connections: 0,
          has_connection_sample: false,
        },
      ],
      last_connection_sample_ms: 0,
    },
  },
};

function installRestoredSnapshot(): void {
  (globalThis.localStorage.getItem as ReturnType<typeof vi.fn>).mockReturnValue(
    JSON.stringify({
      version: 1,
      activeId: "restored-1",
      wiredIds: ["restored-1"],
      tasks: [
        {
          id: "restored-1",
          name: "刷新恢复任务",
          mode: "TCP",
          platformIp: "10.0.0.1",
          platformPort: 9000,
          localPort: 9100,
          terminalIp: "127.0.0.1",
          terminalPort: 9200,
          platformUrl: "",
          forward: true,
          hex: false,
          limit: 0,
          protocol: "none",
          sendContents: { platform: "", terminal: "" },
          sendChecked: { platform: false, terminal: false },
        },
      ],
    }),
  );
}

async function importBridge(
  tauri: boolean,
  snapshotResponse: unknown = { code: 0, data: runtimeSnapshot, message: "" },
): Promise<{ bridge: Bridge; task: Record<string, unknown>; renderAll: ReturnType<typeof vi.fn> }> {
  installGlobals(tauri);
  installRestoredSnapshot();
  vi.resetModules();
  H.calls.length = 0;
  H.intervals.length = 0;
  H.invoke.mockReset();
  H.invoke.mockImplementation((command: string) => {
    H.calls.push(command);
    if (command === "create_instance") {
      return Promise.resolve({ code: 0, data: "restored-1", message: "" });
    }
    if (command === "get_runtime_snapshot") {
      return Promise.resolve(snapshotResponse);
    }
    if (command === "list_instances") {
      return Promise.resolve({
        code: 0,
        data: [
          {
            instance_id: "restored-1",
            state: "RUNNING",
            platform_connected: true,
            terminal_connected: true,
            terminal_listening: true,
            message: "转发中",
          },
        ],
        message: "",
      });
    }
    return Promise.resolve({ code: 0, data: null, message: "" });
  });
  H.listen.mockReset();
  H.listen.mockResolvedValue(() => {});
  H.getCurrentWindow.mockReset();
  H.getCurrentWindow.mockReturnValue({
    onCloseRequested: vi.fn(async () => () => {}),
    close: vi.fn().mockResolvedValue(undefined),
    destroy: vi.fn().mockResolvedValue(undefined),
    setFocus: vi.fn().mockResolvedValue(undefined),
  });

  const task = {
    id: "restored-1",
    name: "刷新恢复任务",
    running: false,
    platformUp: false,
    terminalListening: false,
    terminalUp: false,
    events: [] as Array<{ hex?: string; sys?: string }>,
    history: [] as unknown[],
  };
  const renderAll = vi.fn();
  const win = globalThis.window as unknown as Record<string, unknown>;
  win.__usoppTasks = [task];
  win.__usoppRenderAll = renderAll;

  const bridge = (await import("../prototypeBridge")).default;
  await new Promise((resolve) => setTimeout(resolve, 20));
  return { bridge, task: task as unknown as Record<string, unknown>, renderAll };
}

describe("bridge 刷新恢复顺序与快照应用", () => {
  afterAll(() => {
    for (const [key, value] of Object.entries(originalGlobals)) {
      Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    }
  });

  it("实例 settle 后拉快照，快照先于强制 list_instances，最后一次性 syncTask + renderAll", async () => {
    const { bridge, task, renderAll } = await importBridge(true);

    const createIndex = H.calls.indexOf("create_instance");
    const snapshotIndex = H.calls.indexOf("get_runtime_snapshot");
    const listIndex = H.calls.indexOf("list_instances");
    expect(createIndex).toBeGreaterThanOrEqual(0);
    expect(snapshotIndex).toBeGreaterThan(createIndex);
    expect(listIndex).toBeGreaterThan(snapshotIndex);

    // 快照被应用：数据、系统事件、桶均来自后端。
    expect(bridge.appState.dataByTab["restored-1"]?.[0].payload).toEqual([1, 2]);
    expect(bridge.appState.systemEventsByTab["restored-1"]?.[0].label).toBe("平台服务器已连接");
    expect(bridge.appState.chartSeriesByTab["restored-1"].buckets[0].rrBytes).toBe(2);
    // 活跃态只保存了累计时长时合成起点，实时运行时间不会回退到 0。
    expect(bridge.appState.activeUptime).toBeGreaterThanOrEqual(2_900);

    // 状态同步在快照之后，原型 task 由 syncTask 从 store 一次性写回。
    expect(bridge.appState.instances["restored-1"]?.state).toBe("RUNNING");
    expect(task.running).toBe(true);
    expect(task.platformUp).toBe(true);
    expect((task.events as Array<{ hex?: string }>).some((event) => event.hex === "01 02")).toBe(
      true,
    );
    expect(renderAll).toHaveBeenCalledTimes(1);

    // 唯一 1s 时钟未新增。
    expect(H.intervals.filter((site) => site.delay === 1000)).toHaveLength(1);
  });

  it("快照失败静默降级，但仍继续强制同步与渲染", async () => {
    const { bridge, renderAll } = await importBridge(true, {
      code: 5001,
      data: null,
      message: "后端暂不可用",
    });
    expect(bridge.appState.dataByTab["restored-1"] ?? []).toHaveLength(0);
    expect(bridge.appState.lastError).toBeNull();
    expect(bridge.appState.instances["restored-1"]?.state).toBe("RUNNING");
    expect(H.calls).toContain("list_instances");
    expect(renderAll).toHaveBeenCalledTimes(1);
  });

  it("非 Tauri 浏览器预览不发送快照请求", async () => {
    const { bridge } = await importBridge(false);
    expect(H.calls).not.toContain("get_runtime_snapshot");
    expect(H.calls).not.toContain("list_instances");
    expect(bridge.isTauri).toBe(false);
  });
});
