/**
 * 工程师回归测试：后端异步 STATUS / ERROR 事件必须同步回原型 task 并触发重渲染。
 * 使用最小 Tauri / DOM 假实现驱动真实 prototypeBridge，不依赖浏览器。
 */
import { describe, expect, it, vi } from "vitest";

const H = vi.hoisted(() => {
  const handlers = new Map<string, (event: { payload: unknown }) => void>();
  return {
    handlers,
    listen: vi.fn(async (name: string, cb: (event: { payload: unknown }) => void) => {
      handlers.set(name, cb);
      return () => {};
    }),
    invoke: vi.fn().mockRejectedValue(new Error("no real Tauri IPC")),
    getCurrentWindow: vi.fn(() => ({
      onCloseRequested: vi.fn(async () => () => {}),
      close: vi.fn().mockResolvedValue(undefined),
    })),
  };
});

vi.mock("@tauri-apps/api/event", () => ({ listen: H.listen }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: H.invoke }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: H.getCurrentWindow }));

const dummyElement = {
  setAttribute: vi.fn(),
  querySelectorAll: vi.fn(() => []),
};

function installGlobals(): void {
  const win = {
    __TAURI_INTERNALS__: {},
    addEventListener: vi.fn(),
    setInterval: vi.fn(() => 0),
  };
  const element = () => ({
    ...dummyElement,
    style: {},
    dataset: {},
    classList: { add: vi.fn(), remove: vi.fn(), contains: vi.fn(() => false) },
    appendChild: vi.fn(),
    setAttributeNS: vi.fn(),
  });
  const doc = {
    querySelector: vi.fn(() => dummyElement),
    querySelectorAll: vi.fn(() => []),
    createElement: vi.fn(element),
    createElementNS: vi.fn(element),
    createTextNode: vi.fn(element),
    createComment: vi.fn(element),
    addEventListener: vi.fn(),
    visibilityState: "visible",
    getElementById: vi.fn(() => null),
    documentElement: element(),
    head: element(),
    body: element(),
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

interface StubTask {
  id: string;
  running: boolean;
  platformUp: boolean;
  terminalListening: boolean;
  terminalUp: boolean;
  events: Record<string, unknown>[];
  [key: string]: unknown;
}

function stubTask(id: string): StubTask {
  return {
    id,
    name: "异步验证任务",
    mode: "TCP",
    running: false,
    platformUp: false,
    terminalListening: false,
    terminalUp: false,
    platformIp: "10.0.0.1",
    platformUrl: "",
    platformPort: 9000,
    localPort: 9100,
    terminalIp: "127.0.0.1",
    terminalPort: 9200,
    forward: true,
    hex: false,
    limit: 0,
    protocol: "none",
    startedAt: 0,
    stoppedMs: 0,
    events: [],
    history: [],
  };
}

async function loadBridge() {
  installGlobals();
  vi.resetModules();
  const module = (await import("../prototypeBridge")) as {
    default: {
      appState: {
        addTab: (mode: "TCP" | "UDP") => string;
        updateStatus: (status: {
          instanceId: string;
          state: string;
          platformConnected: boolean;
          terminalConnected: boolean;
          message: string;
        }) => void;
      };
      markWired: (id: string) => void;
    };
  };
  await new Promise((resolve) => setTimeout(resolve, 20));
  return module.default;
}

function fire(eventName: string, payload: unknown): void {
  const handler = H.handlers.get(eventName);
  if (!handler) throw new Error(`未注册事件监听器：${eventName}`);
  handler({ payload });
}

function renderCount(renderAll: () => void): number {
  return (renderAll as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
}

describe("异步状态事件刷新原型 UI", () => {
  it("STATUS RUNNING 同步 wired task 并触发一次重绘；重复事件被节流", async () => {
    const bridge = await loadBridge();
    const id = bridge.appState.addTab("TCP");
    bridge.markWired(id);
    bridge.appState.updateStatus({
      instanceId: id,
      state: "LISTENING",
      platformConnected: true,
      terminalConnected: false,
      message: "等待终端接入",
    });

    const task = stubTask(id);
    const renderAll = vi.fn();
    (window as unknown as Record<string, unknown>).__usoppTasks = [task];
    (window as unknown as Record<string, unknown>).__usoppRenderAll = renderAll;

    fire("relay://status", {
      instance_id: id,
      state: "RUNNING",
      platform_connected: true,
      terminal_connected: true,
      message: "双向透传中",
    });

    expect(task.terminalListening).toBe(true);
    expect(task.terminalUp).toBe(true);
    expect(task.platformUp).toBe(true);
    expect(task.running).toBe(true);
    expect(renderCount(renderAll)).toBe(1);

    fire("relay://status", {
      instance_id: id,
      state: "RUNNING",
      platform_connected: true,
      terminal_connected: true,
      message: "双向透传中（重复）",
    });
    expect(renderCount(renderAll)).toBe(1);
  });

  it("转发中判定只取决于平台连接与监听开启，与终端是否接入无关", async () => {
    const bridge = await loadBridge();
    const id = bridge.appState.addTab("TCP");
    bridge.markWired(id);

    const task = stubTask(id);
    (window as unknown as Record<string, unknown>).__usoppTasks = [task];
    (window as unknown as Record<string, unknown>).__usoppRenderAll = vi.fn();

    // 平台已连接 + 已监听 + 终端未接入：仍为转发中，终端保持「等待终端接入」。
    fire("relay://status", {
      instance_id: id,
      state: "LISTENING",
      platform_connected: true,
      terminal_connected: false,
      message: "等待终端接入",
    });
    expect(task.platformUp).toBe(true);
    expect(task.terminalListening).toBe(true);
    expect(task.terminalUp).toBe(false);
    expect(task.running).toBe(true);

    // 终端接入后 running 保持 true，终端转绿。
    fire("relay://status", {
      instance_id: id,
      state: "RUNNING",
      platform_connected: true,
      terminal_connected: true,
      message: "双向透传中",
    });
    expect(task.running).toBe(true);
    expect(task.terminalUp).toBe(true);

    // 平台断开：即使监听仍在、终端已接入，也判定为未启动转发。
    fire("relay://status", {
      instance_id: id,
      state: "LISTENING",
      platform_connected: false,
      terminal_connected: true,
      message: "等待终端接入",
    });
    expect(task.platformUp).toBe(false);
    expect(task.running).toBe(false);

    // 未开启监听：即使平台已连接，也判定为未启动转发。
    fire("relay://status", {
      instance_id: id,
      state: "IDLE",
      platform_connected: true,
      terminal_connected: false,
      message: "空闲",
    });
    expect(task.platformUp).toBe(true);
    expect(task.terminalListening).toBe(false);
    expect(task.running).toBe(false);
  });

  it("后端 terminal_listening 字段优先于 state 推断，平台断开不抹掉监听态", async () => {
    const bridge = await loadBridge();
    const id = bridge.appState.addTab("TCP");
    bridge.markWired(id);

    const task = stubTask(id);
    (window as unknown as Record<string, unknown>).__usoppTasks = [task];
    (window as unknown as Record<string, unknown>).__usoppRenderAll = vi.fn();

    // 断开平台后 state=IDLE，但端口仍在监听：字段优先，不能回退成「未开启监听」。
    fire("relay://status", {
      instance_id: id,
      state: "IDLE",
      platform_connected: false,
      terminal_connected: false,
      terminal_listening: true,
      message: "服务器端 … 已经断开",
    });
    expect(task.platformUp).toBe(false);
    expect(task.terminalListening).toBe(true);
    expect(task.running).toBe(false);

    // 平台重新连接：两端都开 → running=true，终端仍等待接入。
    fire("relay://status", {
      instance_id: id,
      state: "LISTENING",
      platform_connected: true,
      terminal_connected: false,
      terminal_listening: true,
      message: "已开始监听，等待终端接入",
    });
    expect(task.terminalListening).toBe(true);
    expect(task.terminalUp).toBe(false);
    expect(task.running).toBe(true);

    // 后端明确上报未监听时，即使 state=LISTENING 也必须回退为未开启监听。
    fire("relay://status", {
      instance_id: id,
      state: "LISTENING",
      platform_connected: true,
      terminal_connected: false,
      terminal_listening: false,
      message: "服务器套接字连接已经关闭.",
    });
    expect(task.terminalListening).toBe(false);
    expect(task.running).toBe(false);
  });

  it("DATA 事件逐条同步原型并逐条重绘，批量 payload 合并为一次", async () => {
    const bridge = await loadBridge();
    const id = bridge.appState.addTab("TCP");
    bridge.markWired(id);

    const task = stubTask(id);
    const seed = stubTask("seed-1");
    const renderAll = vi.fn();
    (window as unknown as Record<string, unknown>).__usoppTasks = [task, seed];
    (window as unknown as Record<string, unknown>).__usoppRenderAll = renderAll;

    const dataEvent = (index: number) => ({
      instance_id: id,
      direction: "RR",
      timestamp_ms: 1_700_000_000_000 + index,
      payload: [index],
      text_preview: "",
    });

    fire("relay://data", dataEvent(1));
    expect(task.events).toHaveLength(1);
    expect(renderAll).toHaveBeenCalledTimes(1);
    expect(seed.events).toHaveLength(0);

    fire("relay://data", dataEvent(2));
    expect(task.events).toHaveLength(2);
    expect(renderAll).toHaveBeenCalledTimes(2);

    fire("relay://data", dataEvent(3));
    expect(task.events).toHaveLength(3);
    expect(renderAll).toHaveBeenCalledTimes(3);

    // 一次事件携带一批 payload：全部写入后只重绘一次。
    fire("relay://data", [dataEvent(4), dataEvent(5), dataEvent(6)]);
    expect(task.events).toHaveLength(6);
    expect(renderAll).toHaveBeenCalledTimes(4);
    expect(seed.events).toHaveLength(0);
  });

  it("大数据量下 DATA 事件只追加尾部，不重建全量事件列表", async () => {
    const bridge = await loadBridge();
    const id = bridge.appState.addTab("TCP");
    bridge.markWired(id);
    const task = stubTask(id);
    (window as unknown as Record<string, unknown>).__usoppTasks = [task];
    (window as unknown as Record<string, unknown>).__usoppRenderData = vi.fn();

    // 先灌入 1000 条（用事件分批写入，建立水位）
    const dataEvent = (index: number) => ({
      instance_id: id,
      direction: index % 2 === 0 ? "RR" : "LR",
      timestamp_ms: 1_700_000_000_000 + index,
      payload: [index & 0xff],
      text_preview: "",
    });
    const batch: ReturnType<typeof dataEvent>[] = [];
    for (let i = 0; i < 1000; i += 1) batch.push(dataEvent(i));
    fire("relay://data", batch);
    expect(task.events).toHaveLength(1000);

    // 记录已有事件的对象引用，后续增量追加不应替换它们。
    const oldRefs = task.events.slice();
    const oldFirst = oldRefs[0];

    // 新到一批 10 条
    const more: ReturnType<typeof dataEvent>[] = [];
    for (let i = 1000; i < 1010; i += 1) more.push(dataEvent(i));
    fire("relay://data", more);

    expect(task.events).toHaveLength(1010);
    // 原有事件对象引用保持不变 → 证明是尾部 append 而非全量 map+sort 重建。
    expect(task.events[0]).toBe(oldFirst);
    for (let i = 0; i < 1000; i += 1) expect(task.events[i]).toBe(oldRefs[i]);
    // 新增部分在尾部且内容正确
    expect((task.events[1005] as { hex?: string }).hex).toBeDefined();
  });

  it("ERROR 使状态回退并触发重绘", async () => {
    const bridge = await loadBridge();
    const id = bridge.appState.addTab("TCP");
    bridge.markWired(id);
    bridge.appState.updateStatus({
      instanceId: id,
      state: "RUNNING",
      platformConnected: true,
      terminalConnected: true,
      message: "双向透传中",
    });

    const task = stubTask(id);
    const renderAll = vi.fn();
    (window as unknown as Record<string, unknown>).__usoppTasks = [task];
    (window as unknown as Record<string, unknown>).__usoppRenderAll = renderAll;

    fire("relay://status", {
      instance_id: id,
      state: "ERROR",
      platform_connected: false,
      terminal_connected: true,
      message: "链路异常",
    });

    expect(task.running).toBe(false);
    expect(task.terminalListening).toBe(false);
    // STATUS 保留 terminalConnected；UI 由 terminalListening=false 回落到「未开启监听」。
    expect(task.terminalUp).toBe(true);
    expect(renderCount(renderAll)).toBe(1);
  });

  it("监听后长期未接入终端：重复 STATUS 不回退监听态，旧 timeout 事件无人监听", async () => {
    const bridge = await loadBridge();
    const id = bridge.appState.addTab("TCP");
    bridge.markWired(id);
    bridge.appState.updateStatus({
      instanceId: id,
      state: "LISTENING",
      platformConnected: false,
      terminalConnected: false,
      message: "等待终端接入",
    });

    const task = stubTask(id);
    task.terminalListening = true;
    const renderAll = vi.fn();
    (window as unknown as Record<string, unknown>).__usoppTasks = [task];
    (window as unknown as Record<string, unknown>).__usoppRenderAll = renderAll;

    // 模拟长时间没有终端接入：只有重复 LISTENING，没有任何超时事件。
    for (let index = 0; index < 20; index += 1) {
      fire("relay://status", {
        instance_id: id,
        state: "LISTENING",
        platform_connected: false,
        terminal_connected: false,
        message: `等待终端接入 ${index}`,
      });
    }

    // 即使旧后端进程仍推 relay://timeout，前端也没有对应 listener 可响应。
    expect(H.handlers.has("relay://timeout")).toBe(false);
    expect(task.terminalListening).toBe(true);
    expect(task.terminalUp).toBe(false);
    expect(task.running).toBe(false);
  });

  it("ERROR 只反映真实链路错误，不把已开启监听回退成未开启监听", async () => {
    const bridge = await loadBridge();
    const id = bridge.appState.addTab("TCP");
    bridge.markWired(id);
    bridge.appState.updateStatus({
      instanceId: id,
      state: "LISTENING",
      platformConnected: false,
      terminalConnected: false,
      message: "等待终端接入",
    });

    const task = stubTask(id);
    task.terminalListening = true;
    (window as unknown as Record<string, unknown>).__usoppTasks = [task];
    (window as unknown as Record<string, unknown>).__usoppRenderAll = vi.fn();

    fire("relay://status", {
      instance_id: id,
      state: "ERROR",
      platform_connected: true,
      terminal_connected: false,
      message: "终端连接异常，读取失败",
    });

    // 监听仍在运行：按钮保持「停止监听」，橘色等待终端接入；异常只体现在 terminalUp / 系统事件。
    // 平台已连接 + 已开启监听即视为「转发中」，终端接入与否不改变 running。
    expect(task.terminalListening).toBe(true);
    expect(task.terminalUp).toBe(false);
    expect(task.running).toBe(true);
    expect(task.platformUp).toBe(true);
    const derived = task.events[task.events.length - 1] as Record<string, unknown>;
    expect(derived.action).toBe("异常");
    expect(H.handlers.has("relay://timeout")).toBe(false);
  });

  it("未接线的 seed 任务不触发重绘", async () => {
    const bridge = await loadBridge();
    const id = bridge.appState.addTab("TCP");
    const seed = stubTask("seed-1");
    const renderAll = vi.fn();
    (window as unknown as Record<string, unknown>).__usoppTasks = [seed];
    (window as unknown as Record<string, unknown>).__usoppRenderAll = renderAll;

    fire("relay://status", {
      instance_id: id,
      state: "RUNNING",
      platform_connected: true,
      terminal_connected: true,
      message: "双向透传中",
    });

    expect(renderCount(renderAll)).toBe(0);
    expect(seed.terminalListening).toBe(false);
  });
});
