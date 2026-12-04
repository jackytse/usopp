/**
 * 回归：实时数据页「十六进制」勾选必须写回 appState store。
 *
 * 修复前 #hexToggle 的 change 处理器只改 task.hex，store 里的 hexDisplay
 * 仍是 false；随后任意一条 DATA 事件触发 syncTask() 时，store 的旧值会
 * 覆盖 task.hex，renderConsole() 再把 task.hex 写回复选框，用户看到勾选
 * 被自动取消。本用例直接执行 index.html 中真实的 change 处理器，驱动真实
 * bridge 的 updateConfig + DATA 事件同步路径，确保该回归不再出现。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";

import type { PrototypeTaskLike } from "../prototypeBridge";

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
      destroy: vi.fn().mockResolvedValue(undefined),
      setFocus: vi.fn().mockResolvedValue(undefined),
    })),
  };
});

vi.mock("@tauri-apps/api/event", () => ({ listen: H.listen }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: H.invoke }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: H.getCurrentWindow }));

const ENTRY_PATH = fileURLToPath(new URL("../../index.html", import.meta.url));
const FROZEN_PATH = fileURLToPath(
  new URL("../../docs/prototype/usopp-layout-prototype.html", import.meta.url),
);

const originalGlobals = {
  window: (globalThis as { window?: unknown }).window,
  document: (globalThis as { document?: unknown }).document,
  navigator: (globalThis as { navigator?: unknown }).navigator,
  localStorage: (globalThis as { localStorage?: unknown }).localStorage,
};

interface ChangeEvent {
  target: { checked: boolean };
}

type ChangeHandler = (event: ChangeEvent) => void;

interface ToggleHarness {
  toggle: (checked: boolean) => void;
  checkbox: { checked: boolean };
  renderConsole: ReturnType<typeof vi.fn>;
  renderConfig: ReturnType<typeof vi.fn>;
  toast: ReturnType<typeof vi.fn>;
}

function makeElement() {
  return {
    textContent: "",
    innerHTML: "",
    dataset: {},
    style: {},
    isConnected: true,
    classList: { add: vi.fn(), remove: vi.fn(), contains: vi.fn(() => false), toggle: vi.fn() },
    setAttribute: vi.fn(),
    setAttributeNS: vi.fn(),
    appendChild: vi.fn(),
    append: vi.fn(),
    prepend: vi.fn(),
    remove: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    querySelector: vi.fn(() => null),
    querySelectorAll: vi.fn(() => []),
  };
}

function installGlobals(): void {
  const win = {
    __TAURI_INTERNALS__: {},
    setInterval: vi.fn(() => 1),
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

/** 每个用例独立模块实例 / Pinia / 事件监听表 / DOM 桩。 */
async function loadBridge(): Promise<Bridge> {
  installGlobals();
  vi.resetModules();
  H.handlers.clear();
  H.listen.mockClear();
  H.invoke.mockReset();
  H.invoke.mockRejectedValue(new Error("no real Tauri IPC"));
  const bridge = (await import("../prototypeBridge")).default;
  // 导入期用 reject 保护；导入完成后改为成功响应，避免 addTab 的
  // fire-and-forget create_instance 把 lastError 污染成非 null。
  H.invoke.mockReset();
  H.invoke.mockResolvedValue({ code: 0, data: null, message: "" });
  // 等待 registerRelayEvents 的异步 listen() 注册完成。
  await new Promise((resolve) => setTimeout(resolve, 20));
  return bridge;
}

function stubTask(id: string): PrototypeTaskLike {
  return {
    id,
    name: "十六进制勾选回归任务",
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
    forward: false,
    hex: false,
    limit: 0,
    protocol: "none",
    startedAt: 0,
    stoppedMs: 0,
    events: [],
    history: [],
  };
}

function fire(eventName: string, payload: unknown): void {
  const handler = H.handlers.get(eventName);
  if (!handler) throw new Error(`未注册事件监听器：${eventName}`);
  handler({ payload });
}

function dataEvent(instanceId: string, index: number) {
  return {
    instance_id: instanceId,
    direction: "RR",
    timestamp_ms: 1_700_000_000_000 + index,
    payload: [index],
    text_preview: "",
  };
}

function hexToggleLine(html: string): string {
  const line = html
    .split(/\r?\n/)
    .find((item) => item.includes("$('#hexToggle').addEventListener('change'"));
  if (!line) throw new Error("未找到 #hexToggle 的 change 处理器");
  return line.trim();
}

/**
 * 原样执行 index.html 中的 #hexToggle 注册语句。
 * renderConsole 桩复刻 index.html:1791 的 `$('#hexToggle').checked = active().hex`。
 */
function installHexToggle(task: PrototypeTaskLike, win: Record<string, unknown>): ToggleHarness {
  const entryLine = hexToggleLine(readFileSync(ENTRY_PATH, "utf8"));
  const frozenLine = hexToggleLine(readFileSync(FROZEN_PATH, "utf8"));
  // 桌面入口与冻结原型必须逐字节一致。
  expect(entryLine).toBe(frozenLine);

  let captured: ChangeHandler | undefined;
  const $ = vi.fn((selector: string) => {
    if (selector !== "#hexToggle") throw new Error(`意外的选择器：${selector}`);
    return {
      addEventListener: (type: string, cb: ChangeHandler) => {
        if (type !== "change") throw new Error(`意外的事件类型：${type}`);
        captured = cb;
      },
    };
  });
  const checkbox = { checked: false };
  const renderConsole = vi.fn(() => {
    checkbox.checked = task.hex;
  });
  const renderConfig = vi.fn();
  const toast = vi.fn();
  const factory = new Function(
    "$",
    "active",
    "renderConsole",
    "renderConfig",
    "toast",
    "window",
    `return ${entryLine};`,
  ) as (
    $: (selector: string) => { addEventListener: (type: string, cb: ChangeHandler) => void },
    active: () => PrototypeTaskLike,
    renderConsole: () => void,
    renderConfig: () => void,
    toast: (message: string) => void,
    window: Record<string, unknown>,
  ) => void;
  factory($, () => task, renderConsole, renderConfig, toast, win);
  expect($).toHaveBeenCalledWith("#hexToggle");
  const handler = captured as ChangeHandler | undefined;
  if (!handler) throw new Error("未捕获 #hexToggle change 处理器");
  return {
    toggle: (checked: boolean) => handler({ target: { checked } }),
    checkbox,
    renderConsole,
    renderConfig,
    toast,
  };
}

describe("十六进制勾选在实时 DATA 事件后保持稳定", () => {
  afterAll(() => {
    for (const [key, value] of Object.entries(originalGlobals)) {
      Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    }
  });

  it.each(["TCP", "UDP"] as const)(
    "wired %s 任务勾选后经 updateConfig 写入 store，DATA 事件与重绘不回退",
    async (mode) => {
      const bridge = await loadBridge();
      const id = bridge.appState.addTab(mode);
      bridge.markWired(id);
      // 显式把 store 置于 false：若处理器漏掉 updateConfig，下面的 DATA 事件
      // 必然把 task.hex 覆盖回 false，断言不再恒真。
      bridge.appState.updateTcpConfig(id, { hexDisplay: false });
      bridge.appState.updateUdpConfig(id, { hexDisplay: false });
      const task = stubTask(id);
      task.mode = mode;
      const win = window as unknown as Record<string, unknown>;
      win.__usoppTasks = [task];
      const harness = installHexToggle(task, win);
      const renderAll = vi.fn(() => {
        // 复刻 renderAll -> renderConsole 从 task.hex 回填复选框的动作。
        harness.checkbox.checked = task.hex;
      });
      win.__usoppRenderAll = renderAll;
      const updateConfigSpy = vi.spyOn(bridge, "updateConfig");

      // Act：用户勾选「十六进制」，执行的是 index.html 中真实处理器。
      harness.toggle(true);

      expect(task.hex).toBe(true);

      // Act：新报文到达，bridge 走真实 DATA 事件 -> syncTask -> renderAll 路径。
      fire("relay://data", dataEvent(id, 1));

      // 核心回归断言：修复前此处 task.hex 会被 store 旧值覆盖成 false，
      // 复选框随之被 renderConsole 取消勾选。
      expect(task.events).toHaveLength(1);
      expect(task.hex).toBe(true);
      expect(harness.checkbox.checked).toBe(true);
      expect(renderAll).toHaveBeenCalledTimes(1);
      expect(updateConfigSpy).toHaveBeenCalledWith(task, "hex", true);
      const tab = bridge.appState.tabs.find((item) => item.tabId === id);
      expect(tab?.tcpConfig.hexDisplay).toBe(true);
      expect(tab?.udpConfig.hexDisplay).toBe(true);
      expect(harness.renderConsole).toHaveBeenCalledTimes(1);
      expect(harness.renderConfig).toHaveBeenCalledTimes(1);
      expect(harness.toast).toHaveBeenCalledWith("展示模式已切换为十六进制");
      updateConfigSpy.mockRestore();
    },
  );

  it("直接调用 bridge.updateConfig('hex') 后 DATA 事件同样不会覆盖", async () => {
    const bridge = await loadBridge();
    const id = bridge.appState.addTab("TCP");
    bridge.markWired(id);
    bridge.appState.updateTcpConfig(id, { hexDisplay: false });
    bridge.appState.updateUdpConfig(id, { hexDisplay: false });
    const task = stubTask(id);
    const win = window as unknown as Record<string, unknown>;
    win.__usoppTasks = [task];
    win.__usoppRenderAll = vi.fn();

    // Act：与修复后 #hexToggle 处理器内部等价的真实 bridge 调用。
    task.hex = true;
    bridge.updateConfig(task, "hex", true);
    fire("relay://data", dataEvent(id, 7));

    const tab = bridge.appState.tabs.find((item) => item.tabId === id);
    expect(task.hex).toBe(true);
    expect(tab?.tcpConfig.hexDisplay).toBe(true);
    expect(tab?.udpConfig.hexDisplay).toBe(true);
    expect(task.events).toHaveLength(1);
  });

  it("非 wired 演示任务不写 store，DATA 事件也不改动其 hex", async () => {
    const bridge = await loadBridge();
    const id = bridge.appState.addTab("TCP");
    // 故意不 markWired：浏览器预览/seed 任务行为必须与修复前一致。
    expect(bridge.isWired(id)).toBe(false);
    const before = bridge.appState.tabs.find((item) => item.tabId === id)?.tcpConfig.hexDisplay;
    const task = stubTask(id);
    const win = window as unknown as Record<string, unknown>;
    win.__usoppTasks = [task];
    const harness = installHexToggle(task, win);
    const renderAll = vi.fn(() => {
      harness.checkbox.checked = task.hex;
    });
    win.__usoppRenderAll = renderAll;

    harness.toggle(true);

    expect(task.hex).toBe(true);
    expect(bridge.appState.tabs.find((item) => item.tabId === id)?.tcpConfig.hexDisplay).toBe(
      before,
    );
    expect(harness.renderConsole).toHaveBeenCalledTimes(1);
    expect(harness.renderConfig).toHaveBeenCalledTimes(1);

    fire("relay://data", dataEvent(id, 11));

    // 非 wired 任务被 syncPrototypeDataFromEvent 跳过：既不被回写，也不重绘。
    expect(task.hex).toBe(true);
    expect(task.events).toHaveLength(0);
    expect(renderAll).not.toHaveBeenCalled();
    expect(harness.checkbox.checked).toBe(true);
  });

  it("真实报文到达后同步图表 1 秒桶但不在事件上重绘", async () => {
    const bridge = await loadBridge();
    const id = bridge.appState.addTab("TCP");
    bridge.markWired(id);
    const task = stubTask(id);
    const win = window as unknown as Record<string, unknown>;
    win.__usoppTasks = [task];
    const renderCharts = vi.fn();
    win.__usoppRenderCharts = renderCharts;
    win.__usoppRenderAll = vi.fn();

    // 同源 4 条 RR 报文 → 同一秒桶应累计到 4。
    for (let i = 0; i < 4; i++) fire("relay://data", dataEvent(id, i));

    expect(task.charts).toBeDefined();
    expect(task.charts!.rr).toHaveLength(14);
    expect(task.charts!.rr!.slice(-1)[0]).toBe(4);
    expect(task.charts!.lr!.slice(-1)[0]).toBe(0);
    // 网络吞吐保持字节数，由原型 fmtBytes 自适应显示（B/s、KB/s、MB/s），
    // 不能在 bridge 里换算成 MB 再被 toFixed(1) 误显示成几十 MB/s。
    expect(task.charts!.inb!.slice(-1)[0]).toBe(4);
    // 图表重绘统一由原型 1s 时钟驱动，高频 DATA 事件不触发重绘。
    expect(renderCharts).not.toHaveBeenCalled();
  });
});
