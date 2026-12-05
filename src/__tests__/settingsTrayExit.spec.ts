/** 关闭分流与托盘退出：Rust prevent_close + 事件驱动确认 / respond_close_choice / 托盘落盘后 destroy。 */
import { afterAll, describe, expect, it, vi } from "vitest";

const H = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  getCurrentWindow: vi.fn(),
  calls: [] as Array<{ command: string; args: Record<string, unknown> }>,
  closeHandlers: [] as Array<(event: CloseEventStub) => void>,
  closeRequestListeners: [] as Array<() => void>,
  trayListeners: [] as Array<() => Promise<void>>,
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: H.invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: () => void) => {
    if (event === "app://close-behavior-request") H.closeRequestListeners.push(handler);
    if (event === "usopp://tray-exit") H.trayListeners.push(handler);
    return Promise.resolve(() => {});
  },
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: H.getCurrentWindow,
}));

const originalGlobals = {
  window: (globalThis as { window?: unknown }).window,
  document: (globalThis as { document?: unknown }).document,
  navigator: (globalThis as { navigator?: unknown }).navigator,
  localStorage: (globalThis as { localStorage?: unknown }).localStorage,
};

interface CloseEventStub {
  defaultPrevented: boolean;
  preventDefault: () => void;
}
interface StubElement {
  textContent: string;
  dataset: Record<string, string>;
  style: Record<string, string>;
  listeners: Record<string, Array<() => void>>;
  classList: {
    add: (name: string) => void;
    remove: (name: string) => void;
    contains: () => boolean;
    toggle: () => void;
  };
  addEventListener: (type: string, fn: () => void) => void;
  appendChild: (child: unknown) => void;
  append: (...children: unknown[]) => void;
  setAttribute: (name: string, value: string) => void;
  getAttribute: () => null;
  click: () => void;
  focus: () => void;
  closest: () => null;
  querySelectorAll: () => unknown[];
  fire: (type: string) => void;
}

function makeElement(): StubElement {
  const listeners: Record<string, Array<() => void>> = {};
  return {
    textContent: "",
    dataset: {},
    style: {},
    listeners,
    classList: {
      add: vi.fn(),
      remove: vi.fn(),
      contains: vi.fn(() => false),
      toggle: vi.fn(),
    },
    addEventListener: vi.fn((type: string, fn: () => void) => {
      (listeners[type] ??= []).push(fn);
    }),
    appendChild: vi.fn(),
    append: vi.fn(),
    setAttribute: vi.fn(),
    getAttribute: vi.fn(() => null),
    click: vi.fn(),
    focus: vi.fn(),
    closest: vi.fn(() => null),
    querySelectorAll: vi.fn(() => []),
    fire: (type: string) => (listeners[type] ?? []).forEach((fn) => fn()),
  };
}

async function importBridge(options: { minimizeToTray?: boolean } = {}) {
  const minimizeToTray = options.minimizeToTray ?? true;
  const created: StubElement[] = [];
  const store = new Map<string, string>();
  const winApi = {
    onCloseRequested: vi.fn(async (handler: (event: CloseEventStub) => void) => {
      H.closeHandlers.push(handler);
      return () => {};
    }),
    close: vi.fn().mockResolvedValue(undefined),
    destroy: vi.fn().mockResolvedValue(undefined),
    hide: vi.fn().mockResolvedValue(undefined),
    show: vi.fn().mockResolvedValue(undefined),
    unminimize: vi.fn().mockResolvedValue(undefined),
    setFocus: vi.fn().mockResolvedValue(undefined),
  };
  const doc = {
    documentElement: makeElement(),
    body: makeElement(),
    head: makeElement(),
    querySelector: vi.fn(() => null),
    querySelectorAll: vi.fn(() => []),
    getElementById: vi.fn(() => null),
    createElement: vi.fn(() => {
      const element = makeElement();
      created.push(element);
      return element;
    }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    visibilityState: "visible",
  };
  const win = {
    __TAURI_INTERNALS__: {},
    USOPP_VERSION: "0.1.4",
    setInterval: vi.fn(() => 1),
    clearInterval: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    __usoppTasks: [
      {
        id: "t1",
        name: "任务",
        mode: "TCP",
        running: false,
        events: [],
        history: [],
        platformIp: "127.0.0.1",
        platformPort: 9000,
        localPort: 9100,
        terminalIp: "",
        terminalPort: 0,
        platformUrl: "",
        forward: true,
        hex: false,
        limit: 0,
        protocol: "none",
      },
    ],
    __usoppApplySettings: vi.fn(),
    __usoppToast: vi.fn(),
  };
  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, "document", { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, "navigator", {
    value: { userAgent: "node" },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: vi.fn((key: string) => store.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => void store.set(key, value)),
    },
    configurable: true,
    writable: true,
  });

  vi.resetModules();
  H.calls.length = 0;
  H.closeHandlers.length = 0;
  H.closeRequestListeners.length = 0;
  H.trayListeners.length = 0;
  H.invoke.mockReset();
  H.invoke.mockImplementation((command: string, args: Record<string, unknown> = {}) => {
    H.calls.push({ command, args });
    if (command === "load_config") {
      return Promise.resolve({
        code: 0,
        data: {
          version: 1,
          tabs: [],
          activeTabId: "",
          global: { theme: "light", minimizeToTray, autoCheckUpdate: false },
          sendHistory: [],
        },
        message: "",
      });
    }
    return Promise.resolve({ code: 0, data: null, message: "" });
  });
  H.getCurrentWindow.mockReset();
  H.getCurrentWindow.mockReturnValue(winApi);
  // listen 在 vi.mock 内只记录 tray 回调，其它事件无需返回 unlisten。
  const bridge = (await import("../prototypeBridge")).default;
  await new Promise((resolve) => setTimeout(resolve, 25));
  return { bridge, winApi, created, store, doc };
}

/** Rust 在 CloseRequested 里 prevent_close 后发来的事件；前端只负责弹窗与 IPC。 */
function fireCloseRequest(): void {
  for (const handler of H.closeRequestListeners) handler();
}

describe("关闭分流与托盘退出", () => {
  afterAll(() => {
    for (const [key, value] of Object.entries(originalGlobals)) {
      Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    }
  });

  it("Rust 关闭询问事件到达后弹确认：选最小化到托盘只回传 mode/remember", async () => {
    const { bridge, winApi, created } = await importBridge({ minimizeToTray: true });
    expect(bridge.getSettings().minimizeToTray).toBe(true);
    // 关闭分流由 Rust prevent_close + app://close-behavior-request 驱动，前端不再注册 onCloseRequested。
    expect(H.closeHandlers).toHaveLength(0);
    expect(H.closeRequestListeners).toHaveLength(1);
    fireCloseRequest();
    const opened = created.some((element) =>
      (element.classList.add as ReturnType<typeof vi.fn>).mock.calls.some(
        (args: string[]) => args[0] === "open",
      ),
    );
    expect(opened).toBe(true);
    const tray = created.find((element) => element.textContent === "最小化到托盘（后台运行）");
    expect(tray).toBeDefined();
    tray?.fire("click");
    await new Promise((resolve) => setTimeout(resolve, 5));
    const respond = H.calls.find((call) => call.command === "respond_close_choice");
    expect(respond?.args).toEqual({ mode: "tray", remember: true });
    // hide/close 由 Rust 按持久化偏好执行，前端不直接操作窗口。
    expect(winApi.hide).not.toHaveBeenCalled();
    expect(winApi.close).not.toHaveBeenCalled();
  });

  it("关闭询问选退出应用：回传 mode=exit，且不重复弹窗", async () => {
    const { bridge, winApi, created } = await importBridge({ minimizeToTray: false });
    expect(bridge.getSettings().minimizeToTray).toBe(false);
    fireCloseRequest();
    fireCloseRequest(); // 连点系统 X 只弹一次
    const masks = created.filter((element) =>
      (element.classList.add as ReturnType<typeof vi.fn>).mock.calls.some(
        (args: string[]) => args[0] === "open",
      ),
    );
    expect(masks).toHaveLength(1);
    const confirm = created.find((element) => element.textContent === "退出应用");
    expect(confirm).toBeDefined();
    confirm?.fire("click");
    await new Promise((resolve) => setTimeout(resolve, 5));
    const respond = H.calls.find((call) => call.command === "respond_close_choice");
    expect(respond?.args).toEqual({ mode: "exit", remember: true });
    expect(winApi.close).not.toHaveBeenCalled();
  });

  it("托盘退出事件先落盘配置与原型任务，再 destroy 一次", async () => {
    const { winApi, store } = await importBridge();
    expect(H.trayListeners).toHaveLength(1);
    await H.trayListeners[0]();
    expect(H.calls.filter((call) => call.command === "save_config")).toHaveLength(1);
    expect(winApi.destroy).toHaveBeenCalledTimes(1);
    expect([...store.keys()]).toContain("usopp.prototype.v1");
  });
});
