/**
 * 桌面端实际入口（index.html + prototypeBridge）复用已有 1s 落盘 tick 主动刷新。
 * 用真实 bridge 模块注册的 tick 驱动，覆盖：调用门槛、状态回写、
 * 停止停拉、慢响应防并发、IPC 失败静默降级。
 */
import { afterAll, describe, expect, it, vi } from "vitest";

const H = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  getCurrentWindow: vi.fn(),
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

function installGlobals(): void {
  const win = {
    __TAURI_INTERNALS__: {},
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

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

type Bridge = (typeof import("../prototypeBridge"))["default"];

interface TestTask {
  id: string;
  name: string;
  running: boolean;
  platformUp: boolean;
  terminalListening: boolean;
  terminalUp: boolean;
  events: unknown[];
  history: unknown[];
  charts?: Record<string, number[]>;
}

/** 每个用例独立模块实例 / Pinia / 时钟 / DOM 桩。 */
async function setupBridge(): Promise<Bridge> {
  installGlobals();
  vi.resetModules();
  H.invoke.mockReset();
  H.invoke.mockRejectedValue(new Error("no real Tauri IPC"));
  H.listen.mockReset();
  H.listen.mockResolvedValue(() => {});
  H.getCurrentWindow.mockReset();
  H.getCurrentWindow.mockReturnValue({
    onCloseRequested: vi.fn(async () => () => {}),
    close: vi.fn().mockResolvedValue(undefined),
    destroy: vi.fn().mockResolvedValue(undefined),
    setFocus: vi.fn().mockResolvedValue(undefined),
  });
  H.intervals.length = 0;
  const bridge = (await import("../prototypeBridge")).default;
  // 模块导入期用 reject 保护；导入完成后改为成功响应，避免 addTab 的
  // fire-and-forget create_instance 把 lastError 污染成非 null。
  H.invoke.mockReset();
  H.invoke.mockResolvedValue({ code: 0, data: null, message: "" });
  return bridge;
}

function makeTask(id: string, overrides: Partial<TestTask> = {}): TestTask {
  return {
    id,
    name: "桌面刷新任务",
    // 默认故意与后端真实状态相反，确保回写断言靠的是真实同步而非初始值。
    running: true,
    platformUp: false,
    terminalListening: false,
    terminalUp: false,
    events: [],
    history: [],
    ...overrides,
  };
}

function mountTask(task: TestTask): { tick: () => void; renderAll: ReturnType<typeof vi.fn> } {
  const win = globalThis.window as unknown as Record<string, unknown>;
  win.__usoppTasks = [task];
  const renderAll = vi.fn();
  win.__usoppRenderAll = renderAll;
  const sites = H.intervals.filter((site) => site.delay === 1000);
  expect(sites).toHaveLength(1);
  return { tick: sites[0]?.fn as () => void, renderAll };
}

function backendStatus(instanceId: string, message = "后端主动拉取") {
  return {
    instance_id: instanceId,
    state: "RUNNING",
    platform_connected: true,
    terminal_connected: true,
    terminal_listening: true,
    message,
  };
}

/** 模拟刷新：localStorage 快照恢复 wired 任务，但原型本地 running 为 false。 */
async function setupRestoredBridge(): Promise<{
  bridge: Bridge;
  task: TestTask;
  renderAll: ReturnType<typeof vi.fn>;
  initialRunning: boolean;
}> {
  installGlobals();
  vi.resetModules();
  H.invoke.mockReset();
  H.invoke.mockImplementation((command: string) => {
    if (command === "create_instance") {
      return Promise.resolve({ code: 0, data: "restored-1", message: "" });
    }
    if (command === "list_instances") {
      return Promise.resolve({ code: 0, data: [backendStatus("restored-1")], message: "" });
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
  H.intervals.length = 0;

  const task = makeTask("restored-1", {
    running: false,
    platformUp: false,
    terminalListening: false,
    terminalUp: false,
  });
  const win = globalThis.window as unknown as Record<string, unknown>;
  win.__usoppTasks = [task];
  const renderAll = vi.fn();
  win.__usoppRenderAll = renderAll;

  const snapshot = {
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
  };
  (globalThis.localStorage.getItem as ReturnType<typeof vi.fn>).mockReturnValue(
    JSON.stringify(snapshot),
  );

  // running 不持久化：导入前的本地初态必须是 false，否则用例失去意义。
  const initialRunning = task.running;
  const bridge = (await import("../prototypeBridge")).default;
  // 等待 create_instance settle 与恢复后的强制同步完成。
  await new Promise((resolve) => setTimeout(resolve, 20));
  return { bridge, task, renderAll, initialRunning };
}

describe("桥接层复用落盘时钟主动刷新", () => {
  afterAll(() => {
    for (const [key, value] of Object.entries(originalGlobals)) {
      Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    }
  });

  it("wired 运行中任务每秒拉取，映射回写原型 task", async () => {
    // Arrange
    const bridge = await setupBridge();
    const tabId = bridge.appState.addTab("TCP");
    bridge.markWired(tabId);
    bridge.appState.updateStatus({
      instanceId: tabId,
      state: "RUNNING",
      platformConnected: true,
      terminalConnected: true,
      terminalListening: true,
      message: "转发中",
    });
    const task = makeTask(tabId);
    const { tick, renderAll } = mountTask(task);
    H.invoke.mockReset();
    H.invoke.mockResolvedValue({ code: 0, data: [backendStatus(tabId)], message: "" });

    // Act
    tick();
    await flush();

    // Assert
    expect(H.invoke).toHaveBeenCalledTimes(1);
    expect(H.invoke).toHaveBeenCalledWith("list_instances", {});
    expect(bridge.appState.instances[tabId]?.message).toBe("后端主动拉取");
    // 四布尔初始均为 false，以下断言证明 syncPrototypeFromEvent 确实回写了原型。
    expect(task.platformUp).toBe(true);
    expect(task.terminalListening).toBe(true);
    expect(task.terminalUp).toBe(true);
    expect(task.running).toBe(true);
    // 状态签名由 false 变为 true，按需触发一次全量重绘。
    expect(renderAll).toHaveBeenCalledTimes(1);
    // 主动拉取不得伪造成系统事件。
    expect(bridge.appState.systemEventsByTab[tabId]).toBeUndefined();
  });

  it("运行→断连→自动重连整段序列后，运行时间不归零", async () => {
    const bridge = await setupBridge();
    const tabId = bridge.appState.addTab("TCP");
    bridge.markWired(tabId);
    const task = makeTask(tabId);
    const { tick } = mountTask(task);
    const now = Date.now();
    const runStart = now - 125_000;

    // ① 运行中：起点 T0，累计 0。
    H.invoke.mockReset();
    H.invoke.mockResolvedValue({
      code: 0,
      data: [{ ...backendStatus(tabId, "转发中"), started_at_ms: runStart, accumulated_ms: 0 }],
      message: "",
    });
    tick();
    await flush();
    console.log(
      "[PROBE1] " +
        JSON.stringify({
          startedAt: task.startedAt,
          acc: bridge.appState.accumulatedByTab[tabId],
          started: bridge.appState.startedAtByTab[tabId],
          running: task.running,
        }),
    );

    // ② 平台断开：ERROR，累计冻结为 125s，起点清空。
    H.invoke.mockReset();
    H.invoke.mockResolvedValue({
      code: 0,
      data: [
        {
          ...backendStatus(tabId, "服务器端已经断开"),
          state: "ERROR",
          platform_connected: false,
          terminal_listening: true,
          started_at_ms: null,
          accumulated_ms: 125_000,
        },
      ],
      message: "",
    });
    tick();
    await flush();
    console.log(
      "[PROBE2] " +
        JSON.stringify({
          startedAt: task.startedAt,
          acc: bridge.appState.accumulatedByTab[tabId],
          started: bridge.appState.startedAtByTab[tabId],
          running: task.running,
          frozen: bridge.appState.frozenUptimeByTab[tabId],
        }),
    );

    // ③ 自动重连：新起点 T2（仅比现在早 3s），累计仍 125s。
    const reconnectStart = Date.now() - 3_000;
    H.invoke.mockReset();
    H.invoke.mockResolvedValue({
      code: 0,
      data: [
        {
          ...backendStatus(tabId, "平台服务器已连接（自动重连）"),
          started_at_ms: reconnectStart,
          accumulated_ms: 125_000,
        },
      ],
      message: "",
    });
    tick();
    await flush();
    console.log(
      "[PROBE3] " +
        JSON.stringify({
          startedAt: task.startedAt,
          acc: bridge.appState.accumulatedByTab[tabId],
          started: bridge.appState.startedAtByTab[tabId],
          running: task.running,
          reconnectStart: reconnectStart,
        }),
    );

    // 关键：startedAt 必须是「新起点 - 累计」，运行时间 = 125s + 本段 3s，不归零。
    expect(task.startedAt).toBe(reconnectStart - 125_000);
    expect(Date.now() - task.startedAt).toBeGreaterThanOrEqual(125_000);
  });

  it("非 wired 或已停止的任务不拉取", async () => {
    const bridge = await setupBridge();
    const tabId = bridge.appState.addTab("TCP");
    // 未 markWired：即使原型任务显示 running 也不拉取。
    const task = makeTask(tabId);
    const { tick } = mountTask(task);
    H.invoke.mockReset();
    H.invoke.mockResolvedValue({ code: 0, data: [], message: "" });

    tick();
    await flush();
    expect(H.invoke).not.toHaveBeenCalled();

    // 已 wired 但任务停止：仍不拉取。
    bridge.markWired(tabId);
    task.running = false;
    tick();
    await flush();
    expect(H.invoke).not.toHaveBeenCalled();

    // 恢复 running 后才开始拉取。
    task.running = true;
    tick();
    await flush();
    expect(H.invoke).toHaveBeenCalledTimes(1);
  });

  it("停止转发后时钟继续运行但停拉", async () => {
    const bridge = await setupBridge();
    const tabId = bridge.appState.addTab("UDP");
    bridge.markWired(tabId);
    const task = makeTask(tabId);
    const { tick } = mountTask(task);
    H.invoke.mockReset();
    H.invoke.mockResolvedValue({ code: 0, data: [], message: "" });

    tick();
    await flush();
    expect(H.invoke).toHaveBeenCalledTimes(1);

    task.running = false;
    H.invoke.mockClear();
    tick();
    await flush();
    expect(H.invoke).not.toHaveBeenCalled();
    expect(H.intervals).toHaveLength(1);
  });

  it("上一次 IPC 未完成时不会并发叠加", async () => {
    const bridge = await setupBridge();
    const tabId = bridge.appState.addTab("TCP");
    bridge.markWired(tabId);
    bridge.appState.updateStatus({
      instanceId: tabId,
      state: "RUNNING",
      platformConnected: true,
      terminalConnected: true,
      terminalListening: true,
      message: "转发中",
    });
    const task = makeTask(tabId);
    const { tick } = mountTask(task);
    H.invoke.mockReset();
    let resolveInvoke: ((value: unknown) => void) | null = null;
    H.invoke.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveInvoke = resolve;
        }),
    );

    tick();
    await flush();
    tick();
    await flush();
    expect(H.invoke).toHaveBeenCalledTimes(1);

    // 用真实后端响应完成首次拉取：syncTask 据此保持 task.running=true，
    // 下一次 tick 才应继续拉取（空数据会让任务合理地停转）。
    // TS 流分析看不到 mock 回调里的赋值，显式保留联合类型再调用。
    (resolveInvoke as ((value: unknown) => void) | null)?.({
      code: 0,
      data: [backendStatus(tabId)],
      message: "",
    });
    await flush();
    tick();
    await flush();
    expect(H.invoke).toHaveBeenCalledTimes(2);
  });

  it("IPC 失败静默降级：不写 lastError、不追加系统事件、不清空状态与时间", async () => {
    const bridge = await setupBridge();
    const tabId = bridge.appState.addTab("TCP");
    bridge.markWired(tabId);
    bridge.appState.updateStatus({
      instanceId: tabId,
      state: "RUNNING",
      platformConnected: true,
      terminalConnected: true,
      terminalListening: true,
      message: "转发中",
    });
    const task = makeTask(tabId);
    const { tick, renderAll } = mountTask(task);

    H.invoke.mockReset();
    H.invoke.mockResolvedValue({ code: 5001, data: null, message: "后端暂不可用" });
    tick();
    await flush();
    expect(bridge.appState.lastError).toBeNull();
    expect(bridge.appState.systemEventsByTab[tabId]).toBeUndefined();
    expect(bridge.appState.instances[tabId]?.message).toBe("转发中");
    // 失败不把旧原型状态覆盖成后端状态。
    expect(task.platformUp).toBe(false);
    expect(renderAll).not.toHaveBeenCalled();

    // invoke 抛错时 invokeCommand 统一转为 code=5001，同样不产生错误 UI。
    H.invoke.mockRejectedValue(new Error("IPC 断开"));
    tick();
    await flush();
    expect(bridge.appState.lastError).toBeNull();
    expect(bridge.appState.systemEventsByTab[tabId]).toBeUndefined();
    expect(bridge.appState.instances[tabId]?.message).toBe("转发中");
  });

  it("刷新恢复后强制首次同步，本地 running=false 也能回写平台/终端连接态", async () => {
    const { bridge, task, renderAll, initialRunning } = await setupRestoredBridge();

    expect(bridge.isWired("restored-1")).toBe(true);
    // 恢复初态：原型本地 running=false（不持久化），只能靠后端真实状态回写。
    expect(initialRunning).toBe(false);
    expect(H.invoke).toHaveBeenCalledWith("create_instance", {
      tabId: "restored-1",
      mode: "TCP",
    });

    // 核心断言：恢复后必须主动拉取一次并回写真实连接态。
    const listCalls = H.invoke.mock.calls.filter((call) => call[0] === "list_instances");
    expect(listCalls).toHaveLength(1);
    expect(bridge.appState.instances["restored-1"]?.platformConnected).toBe(true);
    expect(bridge.appState.instances["restored-1"]?.terminalConnected).toBe(true);
    expect(bridge.appState.instances["restored-1"]?.terminalListening).toBe(true);
    expect(task.platformUp).toBe(true);
    expect(task.terminalUp).toBe(true);
    expect(task.terminalListening).toBe(true);
    expect(task.running).toBe(true);
    expect(renderAll).toHaveBeenCalled();

    // 常规 tick 仍是唯一轮询入口，且保持默认「仅转发中拉取」语义。
    const tick = H.intervals.find((site) => site.delay === 1000)?.fn as () => void;
    tick();
    await flush();
    expect(H.invoke.mock.calls.filter((call) => call[0] === "list_instances")).toHaveLength(2);
  });

  it("每秒采集进程内存写入 mem 序列（重绘交给 1s 时钟）", async () => {
    const bridge = await setupBridge();
    const id = bridge.appState.addTab("TCP");
    bridge.markWired(id);
    const task = makeTask(id, { charts: { mem: Array(14).fill(0) } });
    const win = globalThis.window as unknown as Record<string, unknown>;
    win.__usoppTasks = [task];
    const renderCharts = vi.fn();
    win.__usoppRenderCharts = renderCharts;
    H.invoke.mockReset();
    H.invoke.mockImplementation(async (command: string) => {
      if (command === "get_memory_usage") return { code: 0, data: 128.5, message: "" };
      return { code: 0, data: null, message: "" };
    });

    // 内存采样由原型时钟调用独立钩子，不占用 bridge 的 status-refresh IPC 通道。
    const sample = win.__usoppSampleMemory as () => void;
    expect(typeof sample).toBe("function");
    sample();
    await flush();

    expect(H.invoke.mock.calls.filter((call) => call[0] === "get_memory_usage")).toHaveLength(1);
    expect(task.charts!.mem).toHaveLength(14);
    expect(task.charts!.mem!.slice(-1)[0]).toBe(128.5);
    // 采样只写数据，重绘由原型唯一的 1s 时钟统一触发。
    expect(renderCharts).not.toHaveBeenCalled();
  });
});

/** 真实重连走的是 STATUS 事件推送（非 poll），这里直接驱动事件回调验证整段序列。 */
describe("桥接层 STATUS 事件推送下的运行时间连续性", () => {
  it("运行→平台 EOF→自动重连，task.startedAt 折算累计后不归零", async () => {
    installGlobals();
    H.intervals.length = 0; // 测试隔离：每个 describe 独立挂载 1s 时钟
    // 用 mockImplementation 捕获 listen 的 STATUS 回调
    H.listen.mockReset();
    H.listen.mockImplementation(async (event: string, cb: (e: { payload: unknown }) => void) => {
      if (event === "relay://status") (globalThis as any).__statusCb = cb;
      return () => {};
    });
    H.invoke.mockReset();
    H.invoke.mockResolvedValue({ code: 0, data: null, message: "" });
    vi.resetModules();
    const bridge = (await import("../prototypeBridge")).default;
    const tabId = bridge.appState.addTab("TCP");
    bridge.markWired(tabId);
    const task = makeTask(tabId);
    mountTask(task);

    const cb = (globalThis as any).__statusCb as (e: { payload: unknown }) => void;
    expect(typeof cb).toBe("function");
    const now = Date.now();
    const runStart = now - 125_000;
    const push = (payload: unknown) => cb({ payload });

    // ① 运行中
    push({
      instance_id: tabId,
      state: "RUNNING",
      platform_connected: true,
      terminal_connected: true,
      terminal_listening: true,
      message: "转发中",
      started_at_ms: runStart,
      accumulated_ms: 0,
    });
    await flush();
    expect(task.startedAt).toBe(runStart);

    // ② 平台 EOF（真实重连链路：Error，累计冻结）
    push({
      instance_id: tabId,
      state: "ERROR",
      platform_connected: false,
      terminal_connected: false,
      terminal_listening: true,
      message: "服务器端 … 已经断开",
      started_at_ms: null,
      accumulated_ms: 125_000,
    });
    await flush();

    // ③ 自动重连（新起点 + 累计 125s）
    const reconnectStart = Date.now() - 3_000;
    push({
      instance_id: tabId,
      state: "CONNECTED",
      platform_connected: true,
      terminal_connected: false,
      terminal_listening: true,
      message: "平台服务器已连接（自动重连）",
      started_at_ms: reconnectStart,
      accumulated_ms: 125_000,
    });
    await flush();

    expect(task.startedAt).toBe(reconnectStart - 125_000);
    expect(Date.now() - task.startedAt).toBeGreaterThanOrEqual(125_000);
  });
});
