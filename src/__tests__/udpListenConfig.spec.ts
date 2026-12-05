/**
 * 回归用例：UDP 转发配置页的监听控制，以及「接收字符（字节）」已从界面移除。
 *
 * 覆盖两层：
 * 1) 静态断言生产入口 index.html 的 renderConfig 产物与文案；
 * 2) 直接加载 prototypeBridge，验证 UDP 任务的 listen/stoplisten 走 udp_start/udp_stop，
 *    而不是 TCP 的 tcp_listen/tcp_stop_listen，且配置来自当前原型任务。
 */
import { readFileSync } from "node:fs";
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

const HTML = readFileSync(new URL("../../index.html", import.meta.url), "utf8");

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

function udpTask(id: string): StubTask {
  return {
    id,
    name: "UDP 监听验证任务",
    mode: "UDP",
    running: false,
    platformUp: false,
    terminalListening: false,
    terminalUp: false,
    localPort: 9500,
    platformIp: "10.0.0.1",
    platformPort: 9000,
    terminalIp: "127.0.0.1",
    terminalPort: 9200,
    platformUrl: "",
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

interface BridgeLike {
  appState: { addTab: (mode: "TCP" | "UDP") => string };
  markWired: (id: string) => void;
  perform(task: unknown, action: string): Promise<{ ok: boolean; message: string }>;
}

async function loadBridge(): Promise<BridgeLike> {
  installGlobals();
  vi.resetModules();
  const module = (await import("../prototypeBridge")) as { default: BridgeLike };
  return module.default;
}

function commandNames(): string[] {
  return H.invoke.mock.calls.map((call) => String(call[0]));
}

/** 原文执行生产入口的 renderConfig，捕获写入 #configGrid 的 HTML。 */
function renderConfigHtml(task: Record<string, unknown>): string {
  const begin = "  function renderConfig() {";
  const end = "\n  function renderSend() {";
  const start = HTML.indexOf(begin);
  const stop = HTML.indexOf(end, start);
  expect(start, "renderConfig 函数缺失").toBeGreaterThan(-1);
  expect(stop).toBeGreaterThan(start);
  const body = HTML.slice(start + begin.length, stop).replace(/\}\s*$/, "");
  const grid = { innerHTML: "" };
  const sub = { textContent: "" };
  const protocols: Record<string, string> = {
    none: "不解析",
    bsj2929: "博实结 2929（UDP）",
    jt808_2011: "JT/T 808-2011",
    jt808_2013: "JT/T 808-2013",
    jt808_2019: "JT/T 808-2019",
    jt1078: "JT/T 1078-2016",
    ta200: "EWin TA200",
  };
  const fn = new Function("active", "icon", "esc", "PROTOCOLS", "$", body) as (
    ...args: unknown[]
  ) => void;
  fn(
    () => task,
    () => "",
    (value: unknown) => String(value ?? ""),
    protocols,
    (selector: string) => (selector === "#configGrid" ? grid : sub),
  );
  return grid.innerHTML;
}

const udpRenderTask = {
  name: "UDP 链路",
  mode: "UDP",
  protocol: "none",
  platformIp: "10.0.0.1",
  platformUrl: "",
  platformPort: 9000,
  localPort: 9500,
  terminalIp: "127.0.0.1",
  terminalPort: 9200,
  platformUp: false,
  terminalListening: false,
  terminalUp: false,
  running: false,
};

describe("转发配置页渲染（原文执行 renderConfig）", () => {
  it("停止态 UDP 渲染「开始监听」与「未开启监听」", () => {
    const html = renderConfigHtml({ ...udpRenderTask });
    expect(html).toContain('data-action="listen"');
    expect(html).toContain("开始监听");
    expect(html).toContain("未开启监听");
    expect(html).not.toContain('data-action="stoplisten"');
  });

  it("监听中 UDP 渲染「停止监听」与绿灯转发状态", () => {
    const html = renderConfigHtml({
      ...udpRenderTask,
      terminalListening: true,
      platformUp: true,
      running: true,
    });
    expect(html).toContain('data-action="stoplisten"');
    expect(html).toContain("停止监听");
    expect(html).toContain("status-dot on");
    expect(html).toContain("监听中");
  });

  it("UDP 与 TCP 配置页都不再渲染接收字符输入", () => {
    expect(renderConfigHtml({ ...udpRenderTask })).not.toContain('data-cfg="limit"');
    expect(renderConfigHtml({ ...udpRenderTask, mode: "TCP" })).not.toContain('data-cfg="limit"');
  });
});

describe("UDP 配置页监听控制", () => {
  it("UDP 平台卡片含开始/停止监听按钮与状态灯", () => {
    const start = HTML.indexOf("head('平台', '远端 UDP 地址");
    const end = HTML.indexOf("head('终端',");
    expect(start, "UDP 平台卡片渲染代码缺失").toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const block = HTML.slice(start, end);
    expect(block).toContain('data-action="listen"');
    expect(block).toContain('data-action="stoplisten"');
    expect(block).toContain("开始监听");
    expect(block).toContain("停止监听");
    expect(block).toContain("status-line");
    expect(block).toContain("未开启监听");
    expect(block).toContain("监听中");
  });

  it("界面不再出现「接收字符（字节）」相关项", () => {
    expect(HTML).not.toContain("接收字符（字节）");
    expect(HTML).not.toContain("接收字符限制");
    expect(HTML).not.toContain('data-cfg="limit"');
  });

  it("UDP listen 调用 udp_start 并带上当前任务的本地端口", async () => {
    H.invoke.mockResolvedValue({ code: 0, data: null, message: "" });
    const bridge = await loadBridge();
    const id = bridge.appState.addTab("UDP");
    bridge.markWired(id);
    const task = udpTask(id);
    (window as unknown as Record<string, unknown>).__usoppTasks = [task];
    (window as unknown as Record<string, unknown>).__usoppRenderAll = vi.fn();

    H.invoke.mockClear();
    const result = await bridge.perform(task, "listen");

    expect(result.ok).toBe(true);
    const commands = commandNames();
    expect(commands).toContain("udp_start");
    expect(commands).not.toContain("tcp_listen");
    const startCall = H.invoke.mock.calls.find((call) => call[0] === "udp_start");
    const args = startCall?.[1] as { cfg?: { localPort?: number } } | undefined;
    expect(args?.cfg?.localPort).toBe(9500);
    // 状态事件尚未到达时也要乐观切换按钮。
    expect(task.terminalListening).toBe(true);
  });

  it("UDP stoplisten 调用 udp_stop 而非 TCP 停止监听命令", async () => {
    H.invoke.mockResolvedValue({ code: 0, data: null, message: "" });
    const bridge = await loadBridge();
    const id = bridge.appState.addTab("UDP");
    bridge.markWired(id);
    const task = udpTask(id);
    task.terminalListening = true;
    (window as unknown as Record<string, unknown>).__usoppTasks = [task];
    (window as unknown as Record<string, unknown>).__usoppRenderAll = vi.fn();

    H.invoke.mockClear();
    const result = await bridge.perform(task, "stoplisten");

    expect(result.ok).toBe(true);
    const commands = commandNames();
    expect(commands).toContain("udp_stop");
    expect(commands).not.toContain("tcp_stop_listen");
    expect(task.terminalListening).toBe(false);
  });
});
