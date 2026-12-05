/** 恢复默认：捕获阶段接管、20 字段一次落盘、副作用全量重放、失败 toast 警告。 */
import { afterAll, describe, expect, it, vi } from "vitest";

import type { GlobalSettings } from "@/types/relay";
import { SETTING_DEFAULTS, uiSnapshotOf } from "@/utils/settings";

const H = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  getCurrentWindow: vi.fn(),
  calls: [] as Array<{ command: string; args: Record<string, unknown> }>,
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
    dataset: {} as Record<string, string>,
    style: {} as Record<string, string>,
    isConnected: true,
    classList: { add: vi.fn(), remove: vi.fn(), contains: vi.fn(() => false), toggle: vi.fn() },
    setAttribute: vi.fn(),
    getAttribute: vi.fn(() => null),
    appendChild: vi.fn(),
    append: vi.fn(),
    remove: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    querySelectorAll: vi.fn(() => []),
    click: vi.fn(),
    closest: vi.fn(() => null),
  };
}

async function importBridge(options: { saveFails?: boolean } = {}) {
  const store = new Map<string, string>([
    ["usopp.update-channel", "beta"],
    [
      "usopp.prototype.v1",
      JSON.stringify({ version: 1, tasks: [], wiredIds: [], autoScroll: true }),
    ],
  ]);
  const root = makeElement();
  const listeners: Array<{
    type: string;
    fn: (event: unknown) => void;
    capture: boolean;
  }> = [];
  const doc = {
    documentElement: root,
    body: makeElement(),
    head: makeElement(),
    querySelector: vi.fn(() => null),
    querySelectorAll: vi.fn(() => []),
    getElementById: vi.fn(() => null),
    createElement: vi.fn(() => makeElement()),
    addEventListener: vi.fn((type: string, fn: (event: unknown) => void, capture?: boolean) => {
      listeners.push({ type, fn, capture: capture === true });
    }),
    removeEventListener: vi.fn(),
    visibilityState: "visible",
  };
  const tasks = [{ id: "t1", name: "已有任务", hex: true, forward: false, running: false }];
  const win = {
    __TAURI_INTERNALS__: {},
    USOPP_VERSION: "0.1.4",
    setInterval: vi.fn(() => 1),
    clearInterval: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    __usoppTasks: tasks,
    __usoppApplySettings: vi.fn(),
    __usoppToast: vi.fn(),
    __usoppRenderAll: vi.fn(),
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
  H.invoke.mockReset();
  H.invoke.mockImplementation((command: string, args: Record<string, unknown> = {}) => {
    H.calls.push({ command, args });
    if (command === "save_config" && options.saveFails) {
      return Promise.resolve({ code: 5001, data: null, message: "磁盘不可写" });
    }
    if (command === "load_config") {
      return Promise.resolve({
        code: 0,
        data: {
          version: 1,
          tabs: [],
          activeTabId: "",
          global: { theme: "dark", fontSize: 2, channel: "beta", autoCheckUpdate: false },
          sendHistory: [],
        },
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
    hide: vi.fn().mockResolvedValue(undefined),
    setFocus: vi.fn().mockResolvedValue(undefined),
  });

  const bridge = (await import("../prototypeBridge")).default;
  await new Promise((resolve) => setTimeout(resolve, 20));
  // 远端 autoUpdate.init() 也注册捕获 click（检查更新按钮），不能按「第一个」猜 handler。
  // 按行为识别：把所有捕获 click 都派发给假事件，只有 reset 守卫会消费 #resetSettings。
  const resetHandlers = listeners
    .filter((item) => item.type === "click" && item.capture)
    .map((item) => item.fn);
  return { bridge, root, win, store, tasks, resetHandlers };
}

function clickReset(handlers: Array<(event: unknown) => void>) {
  const event = {
    target: { closest: vi.fn((selector: string) => (selector === "#resetSettings" ? {} : null)) },
    preventDefault: vi.fn(),
    stopImmediatePropagation: vi.fn(),
  };
  for (const handler of handlers) handler(event);
  return event;
}

describe("设置恢复默认与单一写入入口", () => {
  afterAll(() => {
    for (const [key, value] of Object.entries(originalGlobals)) {
      Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    }
  });

  it("捕获阶段接管 reset：一次落盘 20 字段默认并同步视觉/原型，已有任务不变", async () => {
    const { bridge, root, win, store, tasks, resetHandlers } = await importBridge();
    expect(resetHandlers.length).toBeGreaterThan(0);
    const event = clickReset(resetHandlers);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(event.preventDefault).toHaveBeenCalled();
    expect(event.stopImmediatePropagation).toHaveBeenCalled();
    const defaults = uiSnapshotOf(SETTING_DEFAULTS as GlobalSettings);
    expect(bridge.getSettings()).toEqual(defaults);
    const saves = H.calls.filter((call) => call.command === "save_config");
    expect(saves).toHaveLength(1);
    const savedGlobal = saves[0].args.cfg as { global: Record<string, unknown> };
    expect(Object.keys(savedGlobal.global)).toHaveLength(20);
    expect(savedGlobal.global).toMatchObject({
      hexDisplayDefault: true,
      forwardDefault: true,
      fontSize: 1,
      theme: "light",
      channel: "stable",
      autoStart: false,
      minimizeToTray: true,
    });
    expect(root.dataset.usoppTheme).toBe("light");
    expect(store.get("usopp.update-channel")).toBe("stable");
    expect(win.__usoppApplySettings).toHaveBeenCalledWith(defaults);
    expect(win.__usoppToast).toHaveBeenCalledWith("设置已恢复默认值", false);
    // 恢复默认只改偏好，绝不批量覆写已有任务。
    expect(tasks[0].hex).toBe(true);
    expect(tasks[0].forward).toBe(false);
  });

  it("落盘失败时只 toast 警告，不谎报恢复成功", async () => {
    const { bridge, win, resetHandlers } = await importBridge({ saveFails: true });
    clickReset(resetHandlers);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(bridge.getSettings().theme).toBe("light");
    expect(win.__usoppToast).toHaveBeenCalledWith(expect.stringContaining("保存失败"), true);
    expect(win.__usoppToast).not.toHaveBeenCalledWith("设置已恢复默认值");
  });

  it("applySetting 落盘失败时返回 false 且只 toast 警告，不谎报成功", async () => {
    const { bridge, win } = await importBridge({ saveFails: true });
    const saved = await bridge.applySetting("theme", "dark");
    expect(saved).toBe(false);
    // 运行期真源仍按用户意图生效，但绝不报告保存成功。
    expect(bridge.getSettings().theme).toBe("dark");
    expect(win.__usoppToast).toHaveBeenCalledWith(expect.stringContaining("保存失败"), true);
    expect(win.__usoppToast).not.toHaveBeenCalledWith("设置已恢复默认值");
  });

  it("applySetting 归一后写真源并落盘，坏枚举被白名单兜底", async () => {
    const { bridge, root } = await importBridge();
    expect(await bridge.applySetting("theme", "auto")).toBe(true);
    expect(bridge.getSettings().theme).toBe("light");
    expect(await bridge.applySetting("theme", "dark")).toBe(true);
    expect(bridge.getSettings().theme).toBe("dark");
    expect(root.dataset.usoppTheme).toBe("dark");
    expect(await bridge.applySetting("fontSize", 99)).toBe(true);
    expect(bridge.getSettings().fontSize).toBe(2);
  });
});
