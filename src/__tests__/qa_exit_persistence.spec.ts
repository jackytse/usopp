/**
 * QA 独立验证（严过关 / Yan）：三项前置增量的行为测试。
 *
 * 不依赖工程师报告；测试只读取真实产品代码：
 *  - src/prototypeBridge.ts：退出确认 / 设置弹窗快捷键 / 自动落盘 + wired 恢复；
 *  - index.html 的 taskPersistenceBootstrap wired 区域：启动恢复。
 *
 * 由于 vitest 环境是 node（无 jsdom），这里自建最小 DOM / Tauri / localStorage 假实现，
 * 在 import 真实 bridge 之前安装到 globalThis，用事件派发驱动真实监听器。
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

// ---------------------------------------------------------------------------
// Tauri 模块 mock（hoisted，跨 resetModules 保留）
// ---------------------------------------------------------------------------
const H = vi.hoisted(() => {
  const closeHandlers: Array<(e: { preventDefault: () => void }) => void | Promise<void>> = [];
  const windowApi = {
    // 忠实复刻 @tauri-apps/api v2 的 onCloseRequested：handler 未 preventDefault 时，
    // API 自身会调用 destroy() 强制关闭窗口（这正是 allow-destroy 能力存在的原因）。
    onCloseRequested: vi.fn(async (handler: (e: { preventDefault: () => void }) => void) => {
      closeHandlers.push(handler);
      return () => {};
    }),
    close: vi.fn().mockResolvedValue(undefined),
    destroy: vi.fn().mockResolvedValue(undefined),
    // minimizeToTray 默认 true：close-requested 会调用 hide()/托盘菜单会调用 show/unminimize。
    hide: vi.fn().mockResolvedValue(undefined),
    show: vi.fn().mockResolvedValue(undefined),
    unminimize: vi.fn().mockResolvedValue(undefined),
    setFocus: vi.fn().mockResolvedValue(undefined),
  };
  return {
    windowApi,
    closeHandlers,
    getCurrentWindow: vi.fn(() => windowApi),
    listen: vi.fn().mockResolvedValue(() => {}),
    invoke: vi.fn().mockRejectedValue(new Error("QA: no real Tauri IPC")),
  };
});

/** 复刻 onCloseRequested 包装器的完整语义：派发事件；handler 未 preventDefault 则 destroy()。 */
async function fireCloseRequested(): Promise<FakeEvent> {
  const event = new FakeEvent("close-requested");
  for (const handler of H.closeHandlers) await handler(event);
  if (!event.defaultPrevented) await H.windowApi.destroy();
  return event;
}

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: H.getCurrentWindow,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: H.listen,
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: H.invoke,
}));

// ---------------------------------------------------------------------------
// 最小 DOM 假实现
// ---------------------------------------------------------------------------
type Listener = (event: FakeEvent) => void;

class FakeEvent {
  type: string;
  key?: string;
  code = "";
  metaKey = false;
  ctrlKey = false;
  target: FakeElement | null = null;
  defaultPrevented = false;
  private _immediateStop = false;
  private _propagationStop = false;

  constructor(type: string, props: Partial<FakeEvent> = {}) {
    this.type = type;
    Object.assign(this, props);
  }
  preventDefault(): void {
    this.defaultPrevented = true;
  }
  stopImmediatePropagation(): void {
    this._immediateStop = true;
    this._propagationStop = true;
  }
  stopPropagation(): void {
    this._propagationStop = true;
  }
  get immediateStopped(): boolean {
    return this._immediateStop;
  }
  get propagationStopped(): boolean {
    return this._propagationStop;
  }
}

function camelOf(attr: string): string {
  return attr.replace(/^data-/, "").replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
}

function matches(el: FakeElement, selector: string): boolean {
  const tokens = selector.match(/[a-zA-Z][\w-]*|\.[^\s.[#]+|#[^\s.[#]+|\[[^\]]+\]/g) ?? [];
  return tokens.every((token) => {
    if (token.startsWith(".")) return el.classList.contains(token.slice(1));
    if (token.startsWith("#")) return el.id === token.slice(1);
    if (token.startsWith("[")) {
      const inner = token.slice(1, -1);
      const eq = inner.indexOf("=");
      if (eq < 0) {
        const attr = inner.trim();
        return attr in el.attributes || camelOf(attr) in el.dataset;
      }
      const attr = inner.slice(0, eq).trim();
      const raw = inner
        .slice(eq + 1)
        .trim()
        .replace(/^['"]|['"]$/g, "");
      return el.getAttribute(attr) === raw || el.dataset[camelOf(attr)] === raw;
    }
    return el.tagName === token.toLowerCase();
  });
}

class FakeElement {
  tagName: string;
  textContent = "";
  innerHTML = "";
  type = "";
  title = "";
  attributes: Record<string, string> = {};
  dataset: Record<string, string> = {};
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  isConnected = true;
  style: Record<string, unknown> = {};
  private _classes = new Set<string>();
  private _listeners: Record<string, Array<{ fn: Listener; capture: boolean }>> = {};
  private _doc: FakeDocument;

  constructor(tagName: string, doc: FakeDocument) {
    this.tagName = tagName.toLowerCase();
    this._doc = doc;
  }

  get className(): string {
    return [...this._classes].join(" ");
  }
  set className(value: string) {
    this._classes = new Set(value.split(/\s+/).filter(Boolean));
  }
  get id(): string {
    return this.attributes.id ?? "";
  }
  set id(value: string) {
    this.attributes.id = value;
  }
  get classList() {
    return {
      add: (...names: string[]) => names.forEach((n) => this._classes.add(n)),
      remove: (...names: string[]) => names.forEach((n) => this._classes.delete(n)),
      contains: (name: string) => this._classes.has(name),
      toggle: (name: string, force?: boolean) => {
        const on = force ?? !this._classes.has(name);
        if (on) this._classes.add(name);
        else this._classes.delete(name);
        return on;
      },
    };
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
    if (name.startsWith("data-")) this.dataset[camelOf(name)] = value;
  }
  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }
  appendChild(child: FakeElement): FakeElement {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  append(...kids: FakeElement[]): void {
    kids.forEach((kid) => this.appendChild(kid));
  }
  remove(): void {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
    this.isConnected = false;
  }
  addEventListener(type: string, fn: Listener, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === "boolean" ? options : options?.capture === true;
    (this._listeners[type] ??= []).push({ fn, capture });
  }
  removeEventListener(type: string, fn: Listener): void {
    this._listeners[type] = (this._listeners[type] ?? []).filter((x) => x.fn !== fn);
  }
  dispatchEvent(event: FakeEvent): void {
    if (!event.target) event.target = this;
    const list = this._listeners[event.type] ?? [];
    for (const capture of [true, false]) {
      for (const { fn, capture: c } of list) {
        if (c !== capture) continue;
        if (event.immediateStopped) break;
        fn(event);
      }
    }
  }
  focus(): void {
    this._doc.activeElement = this;
  }
  /** 深度优先查找所有后代中匹配任一选择器的元素。 */
  findAll(selector: string): FakeElement[] {
    const selectors = selector
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const out: FakeElement[] = [];
    const walk = (node: FakeElement) => {
      for (const child of node.children) {
        if (selectors.some((s) => matches(child, s))) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  find(selector: string): FakeElement | null {
    return this.findAll(selector)[0] ?? null;
  }
}

class FakeDocument {
  head: FakeElement;
  body: FakeElement;
  activeElement: FakeElement | null = null;
  visibilityState = "visible";
  private _listeners: Record<string, Array<{ fn: Listener; capture: boolean }>> = {};

  constructor() {
    this.head = new FakeElement("head", this);
    this.body = new FakeElement("body", this);
  }
  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }
  getElementById(id: string): FakeElement | null {
    return this.head.find(`#${id}`) ?? this.body.find(`#${id}`) ?? null;
  }
  querySelector(selector: string): FakeElement | null {
    return this.head.find(selector) ?? this.body.find(selector) ?? null;
  }
  querySelectorAll(selector: string): FakeElement[] {
    return [...this.head.findAll(selector), ...this.body.findAll(selector)];
  }
  addEventListener(type: string, fn: Listener, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === "boolean" ? options : options?.capture === true;
    (this._listeners[type] ??= []).push({ fn, capture });
  }
  removeEventListener(type: string, fn: Listener): void {
    this._listeners[type] = (this._listeners[type] ?? []).filter((x) => x.fn !== fn);
  }
  dispatchEvent(event: FakeEvent): void {
    const list = this._listeners[event.type] ?? [];
    for (const capture of [true, false]) {
      for (const { fn, capture: c } of list) {
        if (c !== capture) continue;
        if (event.immediateStopped) break;
        fn(event);
      }
    }
  }
  listenersOf(type: string, capture?: boolean): Listener[] {
    return (this._listeners[type] ?? [])
      .filter((x) => capture === undefined || x.capture === capture)
      .map((x) => x.fn);
  }
}

class FakeStorage {
  data = new Map<string, string>();
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
}

interface Harness {
  document: FakeDocument;
  window: Record<string, unknown> & {
    __TAURI_INTERNALS__?: Record<string, unknown>;
    __usoppTasks?: unknown[];
    __usoppGetActiveId?: () => string;
  };
  storage: FakeStorage;
  intervals: Array<{ fn: () => void; delay: number }>;
  windowListeners: Record<string, Listener[]>;
  navigator: { userAgent: string };
}

function makeHarness(options: { tauri?: boolean; mac?: boolean } = {}): Harness {
  const document = new FakeDocument();
  const storage = new FakeStorage();
  const intervals: Harness["intervals"] = [];
  const windowListeners: Record<string, Listener[]> = {};
  const window: Harness["window"] = {
    setInterval: vi.fn((fn: () => void, delay: number) => {
      intervals.push({ fn, delay });
      return intervals.length;
    }),
    addEventListener: vi.fn((type: string, fn: Listener) => {
      (windowListeners[type] ??= []).push(fn);
    }),
    removeEventListener: vi.fn(),
  };
  if (options.tauri) window.__TAURI_INTERNALS__ = {};
  return {
    document,
    window,
    storage,
    intervals,
    windowListeners,
    // isWindows() 用 UA 判定；"Win32" 不含 Windows 字样，必须给真实 Windows UA 才能覆盖新分支。
    navigator: { userAgent: options.mac ? "Macintosh" : "Windows NT 10.0" },
  };
}

function install(h: Harness): void {
  const g = globalThis as unknown as Record<string, unknown>;
  // Node 22 的 globalThis.navigator 是只读 getter，需用 defineProperty 覆盖。
  for (const [key, value] of [
    ["window", h.window],
    ["document", h.document],
    ["localStorage", h.storage],
    ["navigator", h.navigator],
    // bridge 里 document.activeElement instanceof HTMLElement 需要该全局构造器。
    ["HTMLElement", FakeElement],
  ] as Array<[string, unknown]>) {
    Object.defineProperty(g, key, { value, configurable: true, writable: true });
  }
}

async function flush(): Promise<void> {
  // bridge 顶部有 listen / import 等异步初始化，放行微任务让监听器注册完成。
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function findByText(root: FakeElement, text: string): FakeElement | null {
  if (root.textContent === text) return root;
  for (const child of root.children) {
    const hit = findByText(child, text);
    if (hit) return hit;
  }
  return null;
}

function exitMask(doc: FakeDocument): FakeElement | null {
  // 标记同时挂在 <style> 与 mask 上；遮罩本体用 .modal-mask 精确定位。
  return doc.querySelector(".modal-mask");
}

/** 当前 Rust CloseRequested 分流弹窗（data-usopp-close-behavior），与原型弹窗区分。 */
function closeBehaviorMask(doc: FakeDocument): FakeElement | null {
  return doc.querySelector("[data-usopp-close-behavior].modal-mask");
}

/** 模拟 bridge 的默认导出（原型通过 window.__usopp 使用）。 */
interface BridgeLike {
  isTauri: boolean;
  isWired(id: string): boolean;
  wiredTaskIds: Set<string>;
  settings: { autoScroll: boolean };
  setAutoScroll(enabled: boolean): void;
  appState: {
    savePersistedConfig: () => Promise<boolean>;
    exportTaskConfigFile: (tabId: string) => Promise<{ path: string | null; cancelled: boolean }>;
  };
  perform(
    task: unknown,
    action: string,
    payload?: unknown,
  ): Promise<{ ok: boolean; message: string }>;
}

async function loadBridge(h: Harness, tauri: boolean, waitForClose = true): Promise<BridgeLike> {
  install(h);
  vi.resetModules();
  const mod = (await import("../prototypeBridge")) as { default: BridgeLike };
  if (tauri && waitForClose) {
    // 当前关闭分流是 Rust emit → 前端 listen；onCloseRequested 已被移除，
    // 等待 listen 注册完成即可驱动后续 load_config / 快捷键用例。
    await vi.waitFor(() => expect(H.listen).toHaveBeenCalled(), {
      timeout: 2000,
      interval: 1,
    });
  } else {
    await flush();
  }
  expect(mod.default.isTauri).toBe(tauri);
  return mod.default;
}

/**
 * 退出确认（off 路径）专用加载器：默认 minimizeToTray=true 会直接 hide()，
 * 本组历史用例断言的是「确认弹窗 → close() 恰好一次」，必须通过 load_config
 * 显式置 false 才能继续验证既有链路，不能靠改弱断言绕过。
 */
/**
 * 非 Tauri 只断言「没有 close 拦截快捷键」：全局 5 条窗口快捷键是 UI 能力，
 * 浏览器预览同样注册，不能再用「零个 keydown 监听器」作为退出链路的判据。
 */
function expectNoCloseShortcut(h: Harness): void {
  for (const listener of h.document.listenersOf("keydown", true)) {
    const ctrlW = new FakeEvent("keydown", { key: "w", ctrlKey: true });
    listener(ctrlW);
    expect(ctrlW.defaultPrevented).toBe(false);
  }
}

async function loadBridgeTrayOff(h: Harness): Promise<BridgeLike> {
  H.invoke.mockImplementation((command: string) => {
    if (command === "load_config") {
      return Promise.resolve({
        code: 0,
        data: {
          version: 1,
          tabs: [],
          activeTabId: "",
          global: { minimizeToTray: false },
          sendHistory: [],
        },
        message: "",
      });
    }
    return Promise.reject(new Error("QA: no real Tauri IPC"));
  });
  const bridge = await loadBridge(h, true);
  expect(bridge).toBeDefined();
  return bridge;
}

// ---------------------------------------------------------------------------
// 每个用例前重置 Tauri mock 调用记录
// ---------------------------------------------------------------------------
beforeEach(() => {
  H.getCurrentWindow.mockClear();
  H.windowApi.onCloseRequested.mockClear();
  H.windowApi.close.mockClear();
  H.windowApi.destroy.mockClear();
  H.closeHandlers.length = 0;
  H.listen.mockClear();
  // 每个用例从默认「无真实 IPC」实现开始，避免上个用例的成功 mock 泄漏。
  H.invoke.mockReset();
  H.invoke.mockRejectedValue(new Error("QA: no real Tauri IPC"));
});

// ===========================================================================
// 1. 退出确认
// ===========================================================================
describe("退出应用二次确认", () => {
  it("非 Tauri：不注入任何弹窗 DOM/CSS、不注册 close 拦截与快捷键", async () => {
    const h = makeHarness({ tauri: false });
    await loadBridge(h, false);

    expect(exitMask(h.document)).toBeNull();
    expect(h.document.getElementById("usopp-exit-confirm-style")).toBeNull();
    expect(H.getCurrentWindow).not.toHaveBeenCalled();
    expect(H.windowApi.onCloseRequested).not.toHaveBeenCalled();
    expectNoCloseShortcut(h);
  });

  it("Tauri：close-requested 先 preventDefault 并打开弹窗，默认聚焦取消", async () => {
    const h = makeHarness({ tauri: true });
    await loadBridgeTrayOff(h);

    expect(H.windowApi.onCloseRequested).toHaveBeenCalledTimes(1);
    const mask = exitMask(h.document);
    expect(mask).not.toBeNull();
    expect(mask!.classList.contains("open")).toBe(false);
    expect(h.document.getElementById("usopp-exit-confirm-style")).not.toBeNull();

    // 前置一个焦点元素，验证打开时聚焦「取消」。
    const before = h.document.createElement("button");
    h.document.body.appendChild(before);
    before.focus();

    const event = await fireCloseRequested();
    expect(event.defaultPrevented).toBe(true);
    expect(H.windowApi.destroy).not.toHaveBeenCalled(); // 取消态不应销毁窗口
    expect(mask!.classList.contains("open")).toBe(true);
    const cancel = findByText(mask!, "取消")!;
    expect(h.document.activeElement).toBe(cancel);
    expect(H.windowApi.close).not.toHaveBeenCalled();
  });

  it.each(["取消", "关闭", "遮罩", "Escape"])("Tauri：%s 均取消且不退出", async (how) => {
    const h = makeHarness({ tauri: true });
    await loadBridgeTrayOff(h);
    const mask = exitMask(h.document)!;
    await fireCloseRequested();
    expect(mask.classList.contains("open")).toBe(true);

    if (how === "取消") findByText(mask, "取消")!.dispatchEvent(new FakeEvent("click"));
    else if (how === "关闭") {
      const x = mask.find(".icon-btn")!;
      x.dispatchEvent(new FakeEvent("click"));
    } else if (how === "遮罩") mask.dispatchEvent(new FakeEvent("click", { target: mask }));
    else h.document.dispatchEvent(new FakeEvent("keydown", { key: "Escape" }));

    expect(mask.classList.contains("open")).toBe(false);
    expect(H.windowApi.close).not.toHaveBeenCalled();
    expect(H.windowApi.destroy).not.toHaveBeenCalled();
  });

  it("Tauri：确认仅 close() 一次；第二次 close-requested 放行后由 API 自动 destroy()", async () => {
    const h = makeHarness({ tauri: true });
    await loadBridgeTrayOff(h);
    const mask = exitMask(h.document)!;
    await fireCloseRequested(); // 第一次：preventDefault + 弹窗
    findByText(mask, "退出应用")!.dispatchEvent(new FakeEvent("click"));

    expect(H.windowApi.close).toHaveBeenCalledTimes(1);
    expect(mask.classList.contains("open")).toBe(false);

    // close() 再次触发 close-requested；exitConfirmed=true → 放行 → onCloseRequested
    // 包装器（未 preventDefault）自动 destroy()。
    const second = await fireCloseRequested();
    expect(second.defaultPrevented).toBe(false);
    expect(mask.classList.contains("open")).toBe(false);
    expect(H.windowApi.close).toHaveBeenCalledTimes(1);
    expect(H.windowApi.destroy).toHaveBeenCalledTimes(1);
  });

  it("Tauri：重复加载不重复注册/注入（HMR 重入保护）", async () => {
    const h = makeHarness({ tauri: true });
    await loadBridge(h, true);
    const firstOnCloseCalls = H.windowApi.onCloseRequested.mock.calls.length;

    await loadBridge(h, true, false); // 同一 DOM 上再次加载模块（已有标记，不再注册）

    expect(H.windowApi.onCloseRequested.mock.calls.length).toBe(firstOnCloseCalls);
    // 标记同时出现在注入的 <style> 与弹窗 mask 上（CSS 作用域所需），各 1 个。
    expect(h.document.querySelectorAll("[data-usopp-exit-confirm]")).toHaveLength(2);
    expect(h.document.querySelectorAll("#usopp-exit-confirm-style")).toHaveLength(1);
  });

  it("capabilities 含 core:window:allow-destroy（静态证据）", () => {
    const raw = readFileSync(
      new URL("../../src-tauri/capabilities/default.json", import.meta.url),
      "utf8",
    );
    expect(JSON.parse(raw).permissions).toContain("core:window:allow-destroy");
  });
});

// ===========================================================================
// 2. Cmd/Ctrl+W 关闭入口
//    Windows：逐层关原型弹窗，无弹窗则走窗口 close()；其它平台：仅设置弹窗消费。
// ===========================================================================
describe("Cmd/Ctrl+W 关闭入口", () => {
  function settingsModal(h: Harness, open: boolean): FakeElement {
    let modal = h.document.getElementById("settingsModal");
    if (!modal) {
      modal = h.document.createElement("div");
      modal.id = "settingsModal";
      h.document.body.appendChild(modal);
    }
    if (open) modal.classList.add("open");
    else modal.classList.remove("open");
    return modal;
  }

  /** 按 index.html 的 DOM 顺序创建弹窗：先创建的在 DOM 中靠前。 */
  function openModal(h: Harness, id: string): FakeElement {
    let modal = h.document.getElementById(id);
    if (!modal) {
      modal = h.document.createElement("div");
      modal.id = id;
      modal.className = "modal-mask";
      h.document.body.appendChild(modal);
    }
    modal.classList.add("open");
    return modal;
  }

  it.each(["Meta", "Ctrl"])(
    "macOS：设置打开时 %s+W 只关设置弹窗，并阻止冒泡与默认行为",
    async (mod) => {
      const h = makeHarness({ tauri: true, mac: true });
      await loadBridge(h, true);
      const modal = settingsModal(h, true);
      const other = openModal(h, "helpModal");

      const bubble = vi.fn();
      h.document.addEventListener("keydown", bubble, false);
      const event = new FakeEvent("keydown", {
        key: "w",
        ...(mod === "Meta" ? { metaKey: true } : { ctrlKey: true }),
      });
      h.document.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(true);
      expect(bubble).not.toHaveBeenCalled();
      expect(modal.classList.contains("open")).toBe(false);
      expect(other.classList.contains("open")).toBe(true);
      expect(H.windowApi.close).not.toHaveBeenCalled();
      expect(closeBehaviorMask(h.document)).toBeNull();
    },
  );

  it("macOS / 其它平台：设置未打开时 Ctrl+W 完全放行给系统", async () => {
    const h = makeHarness({ tauri: true, mac: true });
    await loadBridge(h, true);
    settingsModal(h, false);

    const bubble = vi.fn();
    h.document.addEventListener("keydown", bubble, false);
    const event = new FakeEvent("keydown", { key: "w", ctrlKey: true });
    h.document.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
    expect(bubble).toHaveBeenCalledTimes(1);
    expect(H.windowApi.close).not.toHaveBeenCalled();
  });

  it("Windows：无弹窗时 Ctrl+W 走 getCurrentWindow().close() 并阻止默认与冒泡", async () => {
    const h = makeHarness({ tauri: true });
    await loadBridge(h, true);
    settingsModal(h, false);

    const bubble = vi.fn();
    h.document.addEventListener("keydown", bubble, false);
    const event = new FakeEvent("keydown", { key: "w", ctrlKey: true });
    h.document.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(event.immediateStopped).toBe(true);
    expect(bubble).not.toHaveBeenCalled();
    // 与标题栏 X 同一入口：close() 触发 Rust CloseRequested 分流，不 destroy / 不自行 emit。
    await vi.waitFor(() => expect(H.windowApi.close).toHaveBeenCalledTimes(1));
    expect(H.getCurrentWindow).toHaveBeenCalled();
    expect(H.windowApi.destroy).not.toHaveBeenCalled();
    expect(closeBehaviorMask(h.document)).toBeNull();
  });

  it("Windows：helpModal 打开时 Ctrl+W 只关使用说明，不关窗口也不弹退出确认", async () => {
    const h = makeHarness({ tauri: true });
    await loadBridge(h, true);
    const help = openModal(h, "helpModal");

    const bubble = vi.fn();
    h.document.addEventListener("keydown", bubble, false);
    const event = new FakeEvent("keydown", { key: "w", ctrlKey: true });
    h.document.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(event.immediateStopped).toBe(true);
    expect(bubble).not.toHaveBeenCalled();
    expect(help.classList.contains("open")).toBe(false);
    expect(H.windowApi.close).not.toHaveBeenCalled();
    expect(H.windowApi.destroy).not.toHaveBeenCalled();
    expect(closeBehaviorMask(h.document)).toBeNull();
  });

  it("Windows：settingsModal 与 helpModal 同时打开时只关 DOM 顺序最后一个", async () => {
    const h = makeHarness({ tauri: true });
    await loadBridge(h, true);
    // index.html 中 #helpModal(851) 在 #settingsModal(935) 之前，settings 才是顶层。
    const help = openModal(h, "helpModal");
    const settings = openModal(h, "settingsModal");

    const event = new FakeEvent("keydown", { key: "w", ctrlKey: true });
    h.document.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(settings.classList.contains("open")).toBe(false);
    expect(help.classList.contains("open")).toBe(true);
    expect(H.windowApi.close).not.toHaveBeenCalled();
    expect(closeBehaviorMask(h.document)).toBeNull();
  });

  it("Windows：中文输入法 code=KeyW 且输入框聚焦时仍生效", async () => {
    const h = makeHarness({ tauri: true });
    await loadBridge(h, true);
    const help = openModal(h, "helpModal");
    const input = h.document.createElement("input");
    h.document.body.appendChild(input);
    input.focus();

    const event = new FakeEvent("keydown", {
      key: "Process",
      code: "KeyW",
      ctrlKey: true,
      target: input,
    });
    h.document.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(help.classList.contains("open")).toBe(false);
    expect(H.windowApi.close).not.toHaveBeenCalled();
  });

  it("Windows：Meta+W 不接管，交给系统", async () => {
    const h = makeHarness({ tauri: true });
    await loadBridge(h, true);
    const help = openModal(h, "helpModal");

    const bubble = vi.fn();
    h.document.addEventListener("keydown", bubble, false);
    const event = new FakeEvent("keydown", { key: "w", metaKey: true });
    h.document.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
    expect(bubble).toHaveBeenCalledTimes(1);
    expect(help.classList.contains("open")).toBe(true);
  });

  it("Esc 不受影响：设置打开时 Esc 不会被该快捷键拦截", async () => {
    const h = makeHarness({ tauri: true });
    await loadBridge(h, true);
    const modal = settingsModal(h, true);

    const event = new FakeEvent("keydown", { key: "Escape" });
    h.document.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
    expect(modal.classList.contains("open")).toBe(true);
  });

  it("非 Tauri 不注册该快捷键", async () => {
    const h = makeHarness({ tauri: false });
    await loadBridge(h, false);
    settingsModal(h, true);
    expectNoCloseShortcut(h);
  });
});

// ===========================================================================
// 3. 本地持久化
// ===========================================================================
const STORAGE_KEY = "usopp.prototype.v1";

function makeTaskLike(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: `任务 ${id}`,
    mode: "TCP",
    running: false,
    platformUp: false,
    terminalUp: false,
    platformIp: "10.0.0.1",
    platformPort: 9000,
    localPort: 9100,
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
    ...overrides,
  };
}

/** 从真实 index.html 抽出启动恢复区域，注入种子与 makeTask 后执行。 */
function runBootstrapRegion(
  h: Harness,
  seeds: Array<Record<string, unknown>>,
): { activeId: string } {
  const html = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
  const begin = "/* __USOPP_WIRED_BEGIN__ taskPersistenceBootstrap */";
  const end = "/* __USOPP_WIRED_END__ taskPersistenceBootstrap */";
  const start = html.indexOf(begin);
  const stop = html.indexOf(end);
  expect(start).toBeGreaterThan(-1);
  expect(stop).toBeGreaterThan(start);
  const body = html.slice(start + begin.length, stop);

  const makeTask = (
    id: string,
    name: string,
    mode: string,
    _running: boolean,
    opts: Record<string, unknown> = {},
  ) => ({
    id,
    name,
    mode,
    platformIp: opts.platformIp,
    platformPort: opts.platformPort,
    localPort: opts.localPort,
    terminalIp: opts.terminalIp,
    terminalPort: opts.terminalPort,
    platformUrl: "",
    forward: true,
    hex: false,
    timeout: 3,
    limit: 0,
    protocol: opts.protocol ?? "none",
    isDemo: false,
    sendContents: { platform: "", terminal: "" },
    sendChecked: { platform: false, terminal: false },
    events: [],
    history: [],
  });

  const runner = new Function(
    "localStorage",
    "window",
    "makeTask",
    "tasks",
    `let activeId = 't1';\n${body}\nreturn { activeId };`,
  ) as (
    storage: FakeStorage,
    win: Harness["window"],
    maker: typeof makeTask,
    tasks: Array<Record<string, unknown>>,
  ) => { activeId: string };

  return runner(h.storage, h.window, makeTask, seeds);
}

function sixSeeds(): Array<Record<string, unknown>> {
  return ["t1", "t2", "t3", "t4", "t5", "t6"].map((id) => ({
    ...makeTaskLike(id),
    isDemo: true,
  }));
}

describe("用户任务本地持久化与恢复", () => {
  it("无记录：保留 6 个 seed、activeId=t1，并暴露读取器", () => {
    const h = makeHarness();
    const seeds = sixSeeds();
    const { activeId } = runBootstrapRegion(h, seeds);

    expect(seeds).toHaveLength(6);
    expect(activeId).toBe("t1");
    expect(h.window.__usoppTasks).toBe(seeds);
    expect((h.window.__usoppGetActiveId as () => string)()).toBe("t1");
    // 默认 simDataOn=false 时 seed 都被 visibleTasks() 过滤 → 视觉与冻结原型一致（空任务态）。
    expect(seeds.every((t) => t.isDemo === true)).toBe(true);
  });

  it("有效记录：字段/名称/IP/端口/协议/复选框/发送内容与 activeId 全部恢复", () => {
    const h = makeHarness();
    h.storage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        activeId: "saved-2",
        wiredIds: [],
        tasks: [
          {
            id: "saved-1",
            name: "产线网关 01",
            mode: "TCP",
            platformIp: "192.168.1.50",
            platformPort: 7001,
            localPort: 7002,
            terminalIp: "192.168.4.22",
            terminalPort: 6000,
            platformUrl: "http://x",
            forward: false,
            hex: true,
            timeout: 9,
            limit: 128,
            protocol: "RTU",
            sendContents: { platform: "P-DRAFT", terminal: "T-DRAFT" },
            sendChecked: { platform: true, terminal: false },
          },
          {
            id: "saved-2",
            name: "设备上报",
            mode: "UDP",
            platformIp: "10.0.8.12",
            platformPort: 5000,
            localPort: 5050,
            terminalIp: "10.0.8.13",
            terminalPort: 5001,
            protocol: "none",
            sendContents: { platform: "", terminal: "" },
            sendChecked: { platform: false, terminal: false },
          },
        ],
      }),
    );
    const seeds = sixSeeds();
    const { activeId } = runBootstrapRegion(h, seeds);

    expect(seeds).toHaveLength(2);
    const first = seeds[0] as Record<string, any>;
    expect(first.id).toBe("saved-1");
    expect(first.name).toBe("产线网关 01");
    expect(first.platformIp).toBe("192.168.1.50");
    expect(first.platformPort).toBe(7001);
    expect(first.localPort).toBe(7002);
    expect(first.terminalIp).toBe("192.168.4.22");
    expect(first.terminalPort).toBe(6000);
    expect(first.platformUrl).toBe("http://x");
    expect(first.forward).toBe(false);
    expect(first.hex).toBe(true);
    expect(first.timeout).toBe(9);
    expect(first.limit).toBe(128);
    expect(first.protocol).toBe("RTU");
    expect(first.sendContents).toEqual({ platform: "P-DRAFT", terminal: "T-DRAFT" });
    expect(first.sendChecked).toEqual({ platform: true, terminal: false });
    expect(activeId).toBe("saved-2");
    expect(seeds.every((t) => t.isDemo === false)).toBe(true);
  });

  it("有记录但 tasks 为空：内存仍为 seed，但可见任务为空，不崩溃、不回填可见 seed", () => {
    const h = makeHarness();
    h.storage.setItem(
      STORAGE_KEY,
      JSON.stringify({ version: 1, tasks: [], activeId: "", wiredIds: [] }),
    );
    const seeds = sixSeeds();
    const { activeId } = runBootstrapRegion(h, seeds);

    expect(seeds).toHaveLength(6);
    expect(activeId).toBe("t1");
    // visibleTasks() 口径：simDataOn=false → 仅非 demo 可见 → 空任务态。
    expect(seeds.filter((t) => !t.isDemo)).toHaveLength(0);
  });

  it("坏数据 / 版本不符：安全回退 seed", () => {
    for (const bad of ["{not-json", JSON.stringify({ version: 2, tasks: [] })]) {
      const h = makeHarness();
      h.storage.setItem(STORAGE_KEY, bad);
      const seeds = sixSeeds();
      const { activeId } = runBootstrapRegion(h, seeds);
      expect(seeds).toHaveLength(6);
      expect(activeId).toBe("t1");
    }
  });

  it("wiredIds 只恢复仍存在的 id（脏 id 被过滤）", async () => {
    const h = makeHarness();
    h.storage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        tasks: [{ id: "live-1", name: "存在", mode: "TCP" }],
        activeId: "live-1",
        wiredIds: ["live-1", "dirty-1", "dirty-2"],
      }),
    );
    const bridge = await loadBridge(h, false);
    expect(bridge.isWired("live-1")).toBe(true);
    expect(bridge.isWired("dirty-1")).toBe(false);
    expect(bridge.isWired("dirty-2")).toBe(false);
  });

  it("自动落盘：1s interval / pagehide / visibilitychange；JSON 未变不重复写", async () => {
    const h = makeHarness();
    const bridge = await loadBridge(h, false);
    expect(bridge.isTauri).toBe(false);
    expect(h.intervals.some((t) => t.delay === 1000)).toBe(true);

    const tasks = [makeTaskLike("a-1", { name: "初始", platformIp: "1.2.3.4" })];
    h.window.__usoppTasks = tasks;
    h.window.__usoppGetActiveId = () => "a-1";
    const setItem = vi.spyOn(h.storage, "setItem");

    // 1s interval
    h.intervals.find((t) => t.delay === 1000)!.fn();
    expect(setItem).toHaveBeenCalledTimes(1);
    const snapshot = JSON.parse(h.storage.getItem(STORAGE_KEY)!);
    expect(snapshot).toEqual({
      version: 1,
      tasks: [
        expect.objectContaining({
          id: "a-1",
          name: "初始",
          platformIp: "1.2.3.4",
          sendContents: { platform: "", terminal: "" },
          sendChecked: { platform: false, terminal: false },
        }),
      ],
      activeId: "a-1",
      wiredIds: [],
      autoScroll: true,
    });
    expect(Object.keys(snapshot)).toEqual([
      "version",
      "tasks",
      "activeId",
      "wiredIds",
      "autoScroll",
    ]);

    // 未变化不重复写
    h.intervals.find((t) => t.delay === 1000)!.fn();
    expect(setItem).toHaveBeenCalledTimes(1);

    // 修改落盘
    tasks[0].name = "已修改";
    h.intervals.find((t) => t.delay === 1000)!.fn();
    expect(setItem).toHaveBeenCalledTimes(2);

    // pagehide 未变化不写，改变后写
    h.windowListeners.pagehide.forEach((fn) => fn(new FakeEvent("pagehide")));
    expect(setItem).toHaveBeenCalledTimes(2);
    tasks[0].platformPort = 9999;
    h.windowListeners.pagehide.forEach((fn) => fn(new FakeEvent("pagehide")));
    expect(setItem).toHaveBeenCalledTimes(3);

    // visibilitychange 仅在 hidden 落盘
    h.document.visibilityState = "visible";
    h.document.dispatchEvent(new FakeEvent("visibilitychange"));
    expect(setItem).toHaveBeenCalledTimes(3);
    h.document.visibilityState = "hidden";
    tasks[0].protocol = "RTU";
    h.document.dispatchEvent(new FakeEvent("visibilitychange"));
    expect(setItem).toHaveBeenCalledTimes(4);
  });

  it("自动滚动勾选状态写入快照，并在重启后恢复", async () => {
    const h = makeHarness();
    const bridge = await loadBridge(h, false);
    h.window.__usoppTasks = [makeTaskLike("a-1")];
    h.window.__usoppGetActiveId = () => "a-1";
    const setItem = vi.spyOn(h.storage, "setItem");

    // 用户关闭自动滚动：立即写快照，不必等 1s tick。
    bridge.setAutoScroll(false);
    expect(bridge.settings.autoScroll).toBe(false);
    expect(setItem).toHaveBeenCalled();
    const saved = JSON.parse(h.storage.getItem(STORAGE_KEY)!);
    expect(saved.autoScroll).toBe(false);

    // 模拟重启：新 bridge 从快照恢复 autoScroll，并同步原型 checkbox。
    const applySpy = vi.fn();
    h.window.__usoppApplyAutoScroll = applySpy;
    const restarted = await loadBridge(h, false);
    expect(restarted.settings.autoScroll).toBe(false);
    expect(applySpy).toHaveBeenCalledWith(false);
  });

  it("seed(demo) 不写入 localStorage", async () => {
    const h = makeHarness();
    await loadBridge(h, false);
    h.window.__usoppTasks = [makeTaskLike("s-1", { isDemo: true })];
    h.window.__usoppGetActiveId = () => "s-1";
    const setItem = vi.spyOn(h.storage, "setItem");
    h.intervals.find((t) => t.delay === 1000)!.fn();

    const snapshot = JSON.parse(h.storage.getItem(STORAGE_KEY)!);
    expect(snapshot.tasks).toEqual([]);
    expect(setItem).toHaveBeenCalledTimes(1); // 空快照仍写一次，但不含 demo
  });

  it("保存参数走 appState.exportTaskConfigFile()，localStorage 不写 PersistedConfig", async () => {
    const h = makeHarness();
    const bridge = await loadBridge(h, false);
    const exportSpy = vi.spyOn(bridge.appState, "exportTaskConfigFile");
    const saveSpy = vi.spyOn(bridge.appState, "savePersistedConfig");
    const before = h.storage.data.size;

    await bridge.perform(makeTaskLike("a-1"), "saveParams");
    // 保存参数改为 JSON 文件导出：接线必须命中新方法，且不得再走 savePersistedConfig；
    // 关键断言是：不往 localStorage 写 PersistedConfig。
    expect(exportSpy).toHaveBeenCalledTimes(1);
    expect(exportSpy).toHaveBeenCalledWith("a-1");
    expect(saveSpy).not.toHaveBeenCalled();
    expect(h.storage.data.size).toBe(before);
  });

  it("保存参数：取消导出时 perform 返回 ok=true 且提示「已取消保存」", async () => {
    const h = makeHarness();
    const bridge = await loadBridge(h, false);
    const exportSpy = vi
      .spyOn(bridge.appState, "exportTaskConfigFile")
      .mockResolvedValue({ path: null, cancelled: true });

    const result = await bridge.perform(makeTaskLike("a-cancel"), "saveParams");

    expect(exportSpy).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ ok: true, message: "已取消保存" });
    expect(result.message).toContain("已取消保存");
  });

  it("rename 从 { name } payload 取名称，不把对象字符串化为 [object Object]", async () => {
    const h = makeHarness();
    const bridge = (await loadBridge(h, false)) as BridgeLike & {
      createTask(mode: string, task: unknown): string;
    };
    const task = makeTaskLike("rename-1", { name: "旧名称" });
    bridge.createTask("TCP", task);

    const result = await bridge.perform(task, "rename", { name: "现场 A 通道" });
    // 浏览器 dev 无 IPC，savePersistedConfig 返回 false，但改名本身必须成功，
    // 否则原型 confirmRename 不会 renderAll，界面仍显示旧名称。
    expect(result.ok).toBe(true);
    expect(task.name).toBe("现场 A 通道");

    // 兼容直接传字符串的调用方。
    await bridge.perform(task, "rename", "直传字符串名称");
    expect(task.name).toBe("直传字符串名称");

    // 空名称不覆盖原值。
    await bridge.perform(task, "rename", { name: "   " });
    expect(task.name).toBe("直传字符串名称");
  });

  it("本地快照恢复的 wired 任务（store 无 tab）也能改名", async () => {
    const h = makeHarness();
    // 预置快照让 bridge 恢复 wired 标记，但不创建 store tab。
    h.storage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        activeId: "restored-1",
        wiredIds: ["restored-1"],
        tasks: [
          {
            id: "restored-1",
            name: "恢复的任务",
            mode: "TCP",
            platformIp: "1.2.3.4",
            platformPort: 9000,
            localPort: 9100,
            terminalIp: "",
            terminalPort: 0,
            protocol: "none",
            sendContents: { platform: "", terminal: "" },
            sendChecked: { platform: false, terminal: false },
          },
        ],
      }),
    );
    const bridge = await loadBridge(h, false);
    const task = makeTaskLike("restored-1", { name: "恢复的任务" });
    expect(bridge.isWired(task.id)).toBe(true);
    expect(bridge.appState).toBeDefined();

    const result = await bridge.perform(task, "rename", { name: "改名成功" });
    expect(result.ok).toBe(true);
    // store 无对应 tab 时 renameTab/syncTask 会静默跳过，
    // 必须直接更新原型任务对象，否则界面永远显示旧名。
    expect(task.name).toBe("改名成功");
  });

  it("恢复快照时丢弃旧版本写入的 [object Object] 脏名称", () => {
    const h = makeHarness();
    h.storage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        activeId: "bad-1",
        wiredIds: [],
        tasks: [
          {
            id: "bad-1",
            name: "[object Object]",
            mode: "TCP",
            platformIp: "1.2.3.4",
            platformPort: 9000,
            localPort: 9100,
            terminalIp: "",
            terminalPort: 0,
            protocol: "none",
            sendContents: { platform: "", terminal: "" },
            sendChecked: { platform: false, terminal: false },
          },
        ],
      }),
    );
    const seeds = sixSeeds();
    runBootstrapRegion(h, seeds);

    expect(seeds).toHaveLength(1);
    expect(seeds[0].name).toBe("未命名任务");
  });
});

// ===========================================================================
// 5. 解析协议切换修复（setProtocol 不再是 TCP/UDP 传输模式切换）
// ===========================================================================
interface ToastCall {
  msg: string;
  err: boolean;
}

/** 原文执行 index.html 的 configGridInput wired 区域，驱动真实原型分支。 */
async function runConfigGridInput(opts: {
  task: Record<string, any>;
  key: string;
  val: unknown;
  usopp: {
    isWired(id: string): boolean;
    perform(
      task: unknown,
      action: string,
      payload?: unknown,
    ): Promise<{ ok: boolean; message: string }>;
    updateConfig?(task: unknown, key: string, value: unknown): void;
  } | null;
}): Promise<{
  toasts: ToastCall[];
  seedEventsCalls: unknown[][];
  updateConfigCalls: Array<[string, unknown]>;
}> {
  const html = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
  const begin = "/* __USOPP_WIRED_BEGIN__ configGridInput */";
  const end = "/* __USOPP_WIRED_END__ configGridInput */";
  const start = html.indexOf(begin);
  const stop = html.indexOf(end);
  expect(start).toBeGreaterThan(-1);
  expect(stop).toBeGreaterThan(start);
  // 区域正文尾部含 addEventListener 回调的收尾 `});`，执行前剥离。
  const body = html.slice(start + begin.length, stop).replace(/\}\);\s*$/, "");

  const toasts: ToastCall[] = [];
  const seedEventsCalls: unknown[][] = [];
  const updateConfigCalls: Array<[string, unknown]> = [];
  const noop = () => {};
  const PROTOCOLS: Record<string, string> = {
    none: "不解析（原始报文）",
    jt808_2011: "JT/T 808-2011",
    jt808_2013: "JT/T 808-2013",
    jt808_2019: "JT/T 808-2019",
    jt1078: "JT/T 1078-2016",
    ta200: "EWin TA200 扩展协议",
    bsj2929: "博实结 2929（UDP）",
  };
  const e = { target: { dataset: { cfg: opts.key }, type: "text", value: opts.val } };
  const win = {
    __usopp: opts.usopp
      ? {
          isWired: (id: string) => opts.usopp!.isWired(id),
          perform: (t: unknown, a: string, p?: unknown) => opts.usopp!.perform(t, a, p),
          updateConfig: (t: unknown, k: string, v: unknown) => {
            updateConfigCalls.push([k, v]);
            opts.usopp!.updateConfig?.(t, k, v);
          },
        }
      : null,
  };

  const fn = new Function(
    "e",
    "active",
    "renderTree",
    "renderConsole",
    "renderOverview",
    "renderConfig",
    "toast",
    "PROTOCOLS",
    "seedEvents",
    "countDataMessages",
    "now",
    "$",
    "window",
    body,
  ) as (e: unknown, active: () => Record<string, any>, ...rest: unknown[]) => void;

  fn(
    e,
    () => opts.task,
    noop,
    noop,
    noop,
    noop,
    (msg: string, err?: boolean) => toasts.push({ msg, err: !!err }),
    PROTOCOLS,
    (...args: unknown[]) => {
      seedEventsCalls.push(args);
      return [];
    },
    () => ({ rr: 0, lr: 0 }),
    () => 1000,
    () => ({ checked: false }),
    win,
  );
  await flush(); // perform(...).then(...) 的微任务
  return { toasts, seedEventsCalls, updateConfigCalls };
}

describe("解析协议切换（报文解析协议 ≠ TCP/UDP 传输模式）", () => {
  const VALID = ["none", "jt808_2011", "jt808_2013", "jt808_2019", "jt1078", "ta200", "bsj2929"];

  it.each(VALID)(
    "wired 任务切到合法协议 %s：perform 成功、无「操作失败」、mode 与 protocol 不被覆盖",
    async (protocol) => {
      const h = makeHarness();
      const bridge = (await loadBridge(h, false)) as BridgeLike & {
        markWired(id: string): void;
      };
      // 直接标记接线；task.id 保持确定性，无需 createTask（后者会改写为 UUID）。
      const task = makeTaskLike("proto-1", { name: "解析协议任务", mode: "TCP", protocol: "none" });
      bridge.markWired("proto-1");

      const setModeSpy = vi.spyOn(bridge.appState as any, "setMode");
      const performSpy = vi.spyOn(bridge, "perform");

      // 模拟原型 configGridInput：先写 t.protocol，再走 wired perform 分支。
      const { toasts, seedEventsCalls, updateConfigCalls } = await runConfigGridInput({
        task,
        key: "protocol",
        val: protocol,
        usopp: bridge,
      });

      expect(performSpy).toHaveBeenCalledTimes(1);
      expect(performSpy).toHaveBeenCalledWith(task, "setProtocol", protocol);
      expect(seedEventsCalls).toHaveLength(0); // 不落演示分支
      expect(updateConfigCalls).toHaveLength(0); // protocol 不走 updateConfig
      expect(setModeSpy).not.toHaveBeenCalled(); // 不再误调 setMode

      // 成功 toast，无错误、无「操作失败」。
      expect(toasts).toHaveLength(1);
      expect(toasts[0].err).toBe(false);
      expect(toasts[0].msg).not.toContain("操作失败");
      expect(toasts[0].msg).toMatch(/已切换协议为|已关闭协议解析/);

      // mode 不变、protocol 保留（未被 syncTask 覆盖）。
      expect(task.mode).toBe("TCP");
      expect(task.protocol).toBe(protocol);
      expect(task.name).toBe("解析协议任务");
    },
  );

  it("非法协议值 / TCP-UDP 字符串被拒绝，且绝不调用 setMode", async () => {
    const h = makeHarness();
    const bridge = (await loadBridge(h, false)) as BridgeLike;
    const setModeSpy = vi.spyOn(bridge.appState as any, "setMode");

    for (const bad of ["TCP", "UDP", "bogus", "", 123]) {
      const r = await bridge.perform(makeTaskLike("proto-x"), "setProtocol", bad);
      expect(r.ok).toBe(false);
    }
    expect(setModeSpy).not.toHaveBeenCalled();
  });

  it("seed(demo) 任务切协议仍走演示分支、零 IPC、不调用 bridge.perform", async () => {
    const h = makeHarness();
    const bridge = (await loadBridge(h, false)) as BridgeLike & {
      isWired(id: string): boolean;
    };
    const seed = makeTaskLike("t3", { isDemo: true, mode: "UDP", protocol: "none" });
    expect(bridge.isWired("t3")).toBe(false); // seed 默认未接线

    const performSpy = vi.spyOn(bridge, "perform");
    const invokeBefore = H.invoke.mock.calls.length;
    const { toasts, seedEventsCalls } = await runConfigGridInput({
      task: seed,
      key: "protocol",
      val: "jt808_2019",
      usopp: bridge,
    });

    expect(performSpy).not.toHaveBeenCalled();
    expect(H.invoke.mock.calls.length).toBe(invokeBefore); // 零 IPC
    expect(seedEventsCalls).toHaveLength(1); // seedEvents 演示分支
    expect(seedEventsCalls[0][0]).toBe(18);
    // seedEvents(count, now, platformIp, mode, protocol)：mode 在索引 3。
    expect(seedEventsCalls[0][3]).toBe("UDP"); // 传输模式保持
    expect(seedEventsCalls[0][4]).toBe("jt808_2019");
    expect(seed.protocol).toBe("jt808_2019");
    expect(toasts[0].err).toBe(false);
  });

  it("刷新后恢复：合法协议随快照落盘并回读", async () => {
    const h = makeHarness();
    const bridge = (await loadBridge(h, false)) as BridgeLike & {
      markWired(id: string): void;
    };
    const task = makeTaskLike("proto-2", { mode: "UDP", protocol: "jt1078" });
    bridge.markWired("proto-2");
    h.window.__usoppTasks = [task];
    h.window.__usoppGetActiveId = () => "proto-2";

    h.intervals.find((t) => t.delay === 1000)!.fn();
    const snapshot = JSON.parse(h.storage.getItem(STORAGE_KEY)!);
    expect(snapshot.tasks[0].protocol).toBe("jt1078");

    const seeds = sixSeeds();
    const { activeId } = runBootstrapRegion(h, seeds);
    expect(activeId).toBe("proto-2");
    expect((seeds[0] as Record<string, any>).protocol).toBe("jt1078");
  });
});

// ===========================================================================
// 6. 恢复的 wired 任务连接服务器（修复：「操作失败，请检查当前任务状态」）
// ===========================================================================
function ipcOkFactory(): (command: string, args: Record<string, unknown>) => Promise<any> {
  return async (command: string, args: Record<string, unknown>) => {
    if (command === "create_instance") {
      return { code: 0, data: args.tabId, message: "" };
    }
    return { code: 0, data: null, message: "" };
  };
}

describe("恢复的 wired 任务连接服务器", () => {
  it("保存 wired 任务 → 刷新 → connect 命中同 id tab 且调用 tcp_connect，不再返回通用失败", async () => {
    const h = makeHarness();
    // 模拟持久化快照：含一个已接线的非 demo 任务。
    const savedTask = {
      id: "restored-1",
      name: "恢复任务",
      mode: "TCP",
      platformIp: "10.0.12.30",
      platformPort: 9000,
      localPort: 9100,
      terminalIp: "127.0.0.1",
      terminalPort: 9200,
      platformUrl: "",
      forward: true,
      hex: false,
      timeout: 3,
      limit: 0,
      protocol: "none",
      sendContents: { platform: "", terminal: "" },
      sendChecked: { platform: false, terminal: false },
    };
    h.storage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        tasks: [savedTask],
        activeId: "restored-1",
        wiredIds: ["restored-1"],
      }),
    );

    // 让 create_instance / tcp_connect 都返回成功响应。
    H.invoke.mockImplementation(ipcOkFactory());

    // 「刷新」= 重新 import bridge；模块初始化 restoreWiredTaskIds 会 hydrate + createInstance。
    const bridge = (await loadBridge(h, false)) as BridgeLike & {
      appState: {
        tabs: Array<{ tabId: string }>;
        instances: Record<string, unknown>;
      };
    };

    expect(bridge.isWired("restored-1")).toBe(true);
    // hydrate 重建了同 id 的 TabMeta。
    expect(bridge.appState.tabs.some((t) => t.tabId === "restored-1")).toBe(true);
    // createInstance 已发起（在途 Promise 供 perform 等待）。
    const createCalls = H.invoke.mock.calls.filter((c) => c[0] === "create_instance");
    expect(createCalls.length).toBeGreaterThanOrEqual(1);
    expect(createCalls[0][1]).toMatchObject({ tabId: "restored-1", mode: "TCP" });

    const invokeBefore = H.invoke.mock.calls.length;
    const result = await bridge.perform(makeTaskLike("restored-1", { mode: "TCP" }), "connect");
    expect(result.ok).toBe(true);
    expect(result.message).toBe(""); // 无「操作失败，请检查当前任务状态」

    // perform 命中 tab 并调用 tcp_connect，且配置来自恢复的 tab。
    const connectCalls = H.invoke.mock.calls
      .slice(invokeBefore)
      .filter((c) => c[0] === "tcp_connect");
    expect(connectCalls).toHaveLength(1);
    expect(connectCalls[0][1]).toMatchObject({
      instanceId: "restored-1",
      cfg: { platformIp: "10.0.12.30", platformPort: 9000, localListenPort: 9100 },
    });
    expect(H.invoke.mock.calls.length).toBe(invokeBefore + 1); // 未重复创建实例
  });

  it("监听时后端实例缺失会自动补建，避免「参数无效，实例不存在」", async () => {
    const h = makeHarness({ tauri: true });
    // list_instances 返回空列表（后端实例表为空），create_instance / tcp_listen 成功。
    H.invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
      if (command === "list_instances") return { code: 0, data: [], message: "" };
      if (command === "create_instance") return { code: 0, data: args.tabId, message: "" };
      return { code: 0, data: null, message: "" };
    });

    const bridge = (await loadBridge(h, true)) as BridgeLike & {
      createTask(mode: string, task: unknown): string;
    };
    const task = makeTaskLike("listen-1", { mode: "TCP" });
    bridge.createTask("TCP", task);

    // 清掉 createTask 时的调用记录，只看 listen 动作。
    H.invoke.mockClear();
    const result = await bridge.perform(task, "listen");

    expect(result.ok).toBe(true);
    const listCalls = H.invoke.mock.calls.filter((c) => c[0] === "list_instances");
    const createCalls = H.invoke.mock.calls.filter((c) => c[0] === "create_instance");
    const listenCalls = H.invoke.mock.calls.filter((c) => c[0] === "tcp_listen");
    expect(listCalls).toHaveLength(1);
    expect(createCalls).toHaveLength(1);
    expect(createCalls[0][1]).toMatchObject({ tabId: task.id, mode: "TCP" });
    expect(listenCalls).toHaveLength(1);
    expect(listenCalls[0][1]).toMatchObject({ instanceId: task.id });
  });

  it("seed 任务行为不变：不 hydrate/不 createInstance，connect 仍走零 IPC 演示分支", async () => {
    const h = makeHarness();
    // 无快照：seed 任务保持演示语义。
    H.invoke.mockImplementation(ipcOkFactory());
    const bridge = (await loadBridge(h, false)) as BridgeLike & {
      appState: { tabs: Array<{ tabId: string }> };
    };

    expect(bridge.isWired("t1")).toBe(false);
    expect(bridge.appState.tabs.some((t) => t.tabId === "t1")).toBe(false);
    expect(H.invoke.mock.calls.filter((c) => c[0] === "create_instance")).toHaveLength(0);

    const seed = makeTaskLike("t3", { isDemo: true, mode: "UDP", platformUp: false });
    const performSpy = vi.spyOn(bridge, "perform");
    const invokeBefore = H.invoke.mock.calls.length;
    const { toasts } = await runConfigGridInputClick({
      task: seed,
      action: "connect",
      usopp: bridge,
    });
    expect(performSpy).not.toHaveBeenCalled();
    expect(H.invoke.mock.calls.length).toBe(invokeBefore); // 零 IPC
    expect(seed.platformUp).toBe(true); // 演示分支本地置位
    expect(toasts[0].err).toBe(false);
  });
});

/** 原文执行 index.html 的 configGridClick wired 区域（connect/listen 分支）。 */
async function runConfigGridInputClick(opts: {
  task: Record<string, any>;
  action: "connect" | "listen" | "disconnect" | "stoplisten";
  usopp: {
    isWired(id: string): boolean;
    perform(...args: unknown[]): Promise<{ ok: boolean; message: string }>;
  };
}): Promise<{ toasts: ToastCall[]; performCalls: unknown[][] }> {
  const html = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
  const begin = "/* __USOPP_WIRED_BEGIN__ configGridClick */";
  const end = "/* __USOPP_WIRED_END__ configGridClick */";
  const start = html.indexOf(begin);
  const stop = html.indexOf(end);
  expect(start).toBeGreaterThan(-1);
  expect(stop).toBeGreaterThan(start);
  const body = html.slice(start + begin.length, stop).replace(/\}\);\s*$/, "");

  const toasts: ToastCall[] = [];
  const performCalls: unknown[][] = [];
  const noop = () => {};
  const e = {
    target: {
      closest: (sel: string) =>
        sel === "[data-action]" ? { dataset: { action: opts.action } } : null,
    },
  };
  const win = {
    __usopp: {
      isWired: (id: string) => opts.usopp.isWired(id),
      perform: (...args: unknown[]) => {
        performCalls.push(args);
        return opts.usopp.perform(...args);
      },
    },
  };
  const fn = new Function(
    "e",
    "active",
    "toast",
    "window",
    "toggleRun",
    "renderConfig",
    "renderAll",
    "pushSystem",
    "syncRelay",
    "$",
    body,
  ) as (...args: unknown[]) => void;
  fn(
    e,
    () => opts.task,
    (msg: string, err?: boolean) => toasts.push({ msg, err: !!err }),
    win,
    noop,
    noop,
    noop,
    noop,
    noop,
    () => ({ checked: false }),
  );
  await flush();
  return { toasts, performCalls };
}
