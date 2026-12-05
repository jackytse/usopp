/**
 * 桌面启动恢复：load_config 必须在 restoreWiredTaskIds 的 appState.hydrate 之前，
 * 且启动应用 20 字段偏好、回填自启系统真值、按真源通道检查更新。
 */
import { afterAll, describe, expect, it, vi } from "vitest";

const H = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  getCurrentWindow: vi.fn(),
  calls: [] as Array<{ command: string; args: Record<string, unknown> }>,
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
    dataset: {} as Record<string, string>,
    style: {} as Record<string, string>,
    isConnected: true,
    classList: {
      add: vi.fn(),
      remove: vi.fn(),
      contains: vi.fn(() => false),
      toggle: vi.fn(),
    },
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

type LoadResponse = Record<string, unknown>;
type ImportOptions = {
  config?: LoadResponse | null;
  autostart?: boolean;
  autoScrollMirror?: boolean;
  channelMirror?: string;
};

async function importBridge(options: ImportOptions = {}) {
  const store = new Map<string, string>();
  if (typeof options.autoScrollMirror === "boolean") {
    store.set(
      "usopp.prototype.v1",
      JSON.stringify({
        version: 1,
        tasks: [
          {
            id: "task-1",
            name: "恢复任务",
            mode: "TCP",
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
            sendContents: { platform: "", terminal: "" },
            sendChecked: { platform: false, terminal: false },
          },
        ],
        activeId: "task-1",
        wiredIds: ["task-1"],
        autoScroll: options.autoScrollMirror,
      }),
    );
  }
  if (options.channelMirror) store.set("usopp.update-channel", options.channelMirror);

  const root = makeElement();
  const doc = {
    documentElement: root,
    body: makeElement(),
    head: makeElement(),
    querySelector: vi.fn(() => null),
    querySelectorAll: vi.fn(() => []),
    getElementById: vi.fn(() => null),
    createElement: vi.fn(() => makeElement()),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    visibilityState: "visible",
  };
  const win = {
    __TAURI_INTERNALS__: {},
    USOPP_VERSION: "0.1.4",
    setInterval: vi.fn((fn: () => void, delay: number) => {
      H.intervals.push({ fn, delay });
      return H.intervals.length;
    }),
    clearInterval: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    __usoppTasks: [
      {
        id: "task-1",
        name: "恢复任务",
        mode: "TCP",
        running: false,
        events: [],
        history: [],
      },
    ],
    __usoppApplySettings: vi.fn(),
    __usoppToast: vi.fn(),
    __usoppRenderAll: vi.fn(),
    __usoppI18n: { setLocale: vi.fn() },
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
  H.intervals.length = 0;
  H.invoke.mockReset();
  H.invoke.mockImplementation((command: string, args: Record<string, unknown> = {}) => {
    H.calls.push({ command, args });
    switch (command) {
      case "load_config":
        return Promise.resolve(
          options.config === undefined
            ? {
                code: 0,
                data: {
                  version: 1,
                  tabs: [],
                  activeTabId: "",
                  global: { theme: "dark", fontSize: 2, channel: "beta", autoCheckUpdate: false },
                  sendHistory: [],
                },
                message: "",
              }
            : { code: 0, data: options.config, message: "" },
        );
      case "autostart_state":
        return Promise.resolve({ code: 0, data: options.autostart ?? false, message: "" });
      case "create_instance":
        return Promise.resolve({ code: 0, data: "task-1", message: "" });
      case "get_runtime_snapshot":
        return Promise.resolve({ code: 0, data: null, message: "" });
      case "updater_check":
        return Promise.resolve({ code: 0, data: null, message: "" });
      default:
        return Promise.resolve({ code: 0, data: null, message: "" });
    }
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
  await new Promise((resolve) => setTimeout(resolve, 25));
  return { bridge, root, doc, win, store };
}

function indexOf(command: string): number {
  return H.calls.findIndex((call) => call.command === command);
}

describe("设置启动恢复顺序与启动应用", () => {
  afterAll(() => {
    for (const [key, value] of Object.entries(originalGlobals)) {
      Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    }
  });

  it("load_config 先于 autostart_state 与任务恢复，磁盘偏好覆盖默认值", async () => {
    const { bridge, root, win, store } = await importBridge({
      autostart: true,
      autoScrollMirror: true,
    });

    expect(indexOf("load_config")).toBe(0);
    expect(indexOf("autostart_state")).toBeGreaterThan(indexOf("load_config"));
    expect(indexOf("create_instance")).toBeGreaterThan(indexOf("autostart_state"));

    const settings = bridge.getSettings();
    expect(settings.theme).toBe("dark");
    expect(settings.fontSize).toBe(2);
    expect(settings.channel).toBe("beta");
    expect(settings.autoStart).toBe(true);
    expect(settings.autoUpdate).toBe(false);
    expect(root.dataset.usoppTheme).toBe("dark");
    expect(store.get("usopp.update-channel")).toBe("beta");
    expect(win.__usoppApplySettings).toHaveBeenCalled();
    const applied = win.__usoppApplySettings.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(applied.theme).toBe("dark");
    // 自动检查关闭时不得调用更新命令。
    expect(indexOf("updater_check")).toBe(-1);
  });

  it("autoCheckUpdate=true 时按真源通道检查更新（不读 localStorage）", async () => {
    const { bridge } = await importBridge({
      config: {
        version: 1,
        tabs: [],
        activeTabId: "",
        global: { autoCheckUpdate: true, channel: "beta", theme: "light", language: "en-US" },
        sendHistory: [],
      },
      channelMirror: "stable",
    });
    expect(bridge.getSettings().channel).toBe("beta");
    const updateCall = H.calls.find((call) => call.command === "updater_check");
    // 远端 AutoUpdateController 同时按更新源选端点，payload 仍复用既有 updater_check 命令。
    expect(updateCall?.args).toEqual({ channel: "beta", source: "cnb" });
  });

  it("磁盘语言偏好在启动恢复时下发到多语言渲染层", async () => {
    const { bridge, win } = await importBridge({
      config: {
        version: 1,
        tabs: [],
        activeTabId: "",
        global: { language: "zh-TW" },
        sendHistory: [],
      },
    });
    expect(bridge.getSettings().language).toBe("zh-TW");
    expect(win.__usoppI18n.setLocale).toHaveBeenCalledWith("zh-TW");
  });

  it("语言单项切换立即下发渲染层并落盘", async () => {
    const { bridge, win } = await importBridge();
    win.__usoppI18n.setLocale.mockClear();
    await bridge.applySetting("language", "en-US");
    expect(win.__usoppI18n.setLocale).toHaveBeenCalledWith("en-US");
    const saveCall = H.calls.filter((call) => call.command === "save_config").at(-1);
    expect(saveCall).toBeDefined();
    expect((saveCall!.args.cfg as { global: { language: string } }).global.language).toBe("en-US");
  });

  it("系统自启真值与配置不一致时回填并落盘纠正", async () => {
    const { bridge, win } = await importBridge({
      config: {
        version: 1,
        tabs: [],
        activeTabId: "",
        global: { autoStart: false, theme: "light" },
        sendHistory: [],
      },
      autostart: true,
    });
    expect(bridge.getSettings().autoStart).toBe(true);
    const saveCall = H.calls.find((call) => call.command === "save_config");
    expect(saveCall).toBeDefined();
    expect((saveCall!.args.cfg as { global: { autoStart: boolean } }).global.autoStart).toBe(true);
    const applied = win.__usoppApplySettings.mock.calls.at(-1)?.[0] as { autoStart: boolean };
    expect(applied.autoStart).toBe(true);
  });

  it("load_config 失败时静默降级：localStorage 偏好兜底，不写默认配置", async () => {
    const store = new Map<string, string>();
    store.set(
      "usopp.prototype.v1",
      JSON.stringify({ version: 1, tasks: [], wiredIds: [], autoScroll: false }),
    );
    store.set("usopp.update-channel", "beta");
    const { bridge } = await importBridge({
      config: null,
      autoScrollMirror: false,
      channelMirror: "beta",
    });
    expect(bridge.getSettings().autoScroll).toBe(false);
    expect(bridge.getSettings().channel).toBe("beta");
    expect(H.calls.filter((call) => call.command === "save_config")).toHaveLength(0);
    expect(store.get("usopp.prototype.v1")).toContain("autoScroll");
  });
});
