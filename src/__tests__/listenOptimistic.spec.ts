/**
 * 回归用例：wired 任务开始/停止监听时，后端状态事件异步到达前必须先乐观
 * 更新原型三态并触发重绘，避免配置页按钮/文案滞后一拍。
 */
import { describe, expect, it, vi } from "vitest";

const H = vi.hoisted(() => ({
  listen: vi.fn(async (_name: string, _cb: (event: { payload: unknown }) => void) => () => {}),
  invoke: vi.fn(async (_command: string) => ({ code: 0, data: null, message: "" })),
  getCurrentWindow: vi.fn(() => ({
    onCloseRequested: vi.fn(async () => () => {}),
    close: vi.fn().mockResolvedValue(undefined),
  })),
}));

vi.mock("@tauri-apps/api/event", () => ({ listen: H.listen }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: H.invoke }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: H.getCurrentWindow }));

const dummyElement = { setAttribute: vi.fn(), querySelectorAll: vi.fn(() => []) };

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
  name: string;
  mode: string;
  running: boolean;
  platformUp: boolean;
  terminalListening: boolean;
  terminalUp: boolean;
  localPort: number;
  events: Array<Record<string, unknown>>;
  history: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

function stubTask(id: string): StubTask {
  return {
    id,
    name: "监听验证任务",
    mode: "TCP",
    running: false,
    platformUp: false,
    terminalListening: false,
    terminalUp: false,
    localPort: 9100,
    platformIp: "10.0.0.1",
    platformPort: 9000,
    terminalIp: "127.0.0.1",
    terminalPort: 9200,
    forward: true,
    hex: false,
    timeout: 3,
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
      perform(
        task: unknown,
        action: string,
        payload?: unknown,
      ): Promise<{ ok: boolean; message: string }>;
    };
  };
  return module.default;
}

describe("配置页监听三态即时反馈", () => {
  it("listen 成功但状态事件未到达时，立即置 terminalListening=true", async () => {
    H.invoke.mockResolvedValue({ code: 0, data: null, message: "" });
    const bridge = await loadBridge();
    const id = bridge.appState.addTab("TCP");
    bridge.markWired(id);
    const task = stubTask(id);
    const renderAll = vi.fn();
    (window as unknown as Record<string, unknown>).__usoppTasks = [task];
    (window as unknown as Record<string, unknown>).__usoppRenderAll = renderAll;

    const result = await bridge.perform(task, "listen");

    expect(result.ok).toBe(true);
    expect(task.terminalListening).toBe(true);
    expect(task.terminalUp).toBe(false);
    expect(task.running).toBe(false);
    expect(renderAll).toHaveBeenCalled();
  });

  it("stoplisten 成功但 store 仍是 LISTENING 时，立即置 terminalListening=false", async () => {
    H.invoke.mockResolvedValue({ code: 0, data: null, message: "" });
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

    const result = await bridge.perform(task, "stoplisten");

    expect(result.ok).toBe(true);
    expect(task.terminalListening).toBe(false);
    expect(task.terminalUp).toBe(false);
    expect(renderAll).toHaveBeenCalled();
  });
});
