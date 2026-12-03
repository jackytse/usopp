/**
 * 回归用例：系统保存对话框被取消时，bridge 必须返回明确的「已取消导出」，
 * 不得回落到「操作失败，请检查当前任务状态」，也不得写入产品错误。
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
    invoke: vi.fn(async (_command: string) => ({ code: 0, data: null, message: "" })),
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
  name: string;
  mode: string;
  running: boolean;
  events: Array<Record<string, unknown>>;
  history: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

function stubTask(id: string): StubTask {
  return {
    id,
    name: "导出验证任务",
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
        lastError: { code: number; message: string } | null;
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

describe("导出报文的系统保存对话框取消路径", () => {
  it("perform('exportData') 返回「已取消导出」，不产生产品错误", async () => {
    H.invoke.mockImplementation(async (command: string) =>
      command === "export_log"
        ? { code: 1300, data: null, message: "已取消导出" }
        : { code: 0, data: null, message: "" },
    );
    const bridge = await loadBridge();
    const id = bridge.appState.addTab("TCP");
    bridge.markWired(id);
    const task = stubTask(id);
    (window as unknown as Record<string, unknown>).__usoppTasks = [task];

    const result = await bridge.perform(task, "exportData");

    expect(result).toEqual({ ok: true, message: "已取消导出" });
    expect(result.message).not.toContain("操作失败");
    expect(bridge.appState.lastError).toBeNull();
    expect(H.invoke).toHaveBeenCalledWith("export_log", {
      instanceId: id,
      content: "",
    });
  });
});
