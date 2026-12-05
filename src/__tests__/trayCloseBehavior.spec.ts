/**
 * 托盘 / 关闭后后台运行：前端契约与行为回归。
 *
 * 覆盖：事件名与命令参数、非法 mode 降级、非 Tauri 降级、首次询问重入守卫、
 * 关闭弹窗（X/遮罩/Esc）不写偏好、设置开关写盘与「恢复每次询问」重置。
 * vitest 环境为 node，这里自建最小 DOM 与 Tauri mock，不引入新依赖。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { APP_EVENTS, isFinalCloseMode, normalizeCloseMode, type CloseMode } from "@/types/events";

const H = vi.hoisted(() => {
  const listeners: Record<string, Array<(event: { payload: unknown }) => void>> = {};
  return {
    listeners,
    listen: vi.fn(async (name: string, cb: (event: { payload: unknown }) => void) => {
      (listeners[name] ??= []).push(cb);
      return () => {};
    }),
    invoke: vi.fn(async (_command: string, _args?: Record<string, unknown>) => ({
      code: 0,
      data: null,
      message: "",
    })),
    getCurrentWindow: vi.fn(() => ({
      onCloseRequested: vi.fn(async () => () => {}),
      close: vi.fn().mockResolvedValue(undefined),
    })),
  };
});

vi.mock("@tauri-apps/api/event", () => ({ listen: H.listen }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: H.invoke }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: H.getCurrentWindow }));

type Listener = (event: FakeEvent) => void;

class FakeEvent {
  type: string;
  key = "";
  target: FakeElement | null = null;
  defaultPrevented = false;
  constructor(type: string, props: Record<string, unknown> = {}) {
    this.type = type;
    Object.assign(this, props);
  }
  preventDefault(): void {
    this.defaultPrevented = true;
  }
  stopPropagation(): void {
    // 原型可能调用；此处无需真实冒泡语义。
  }
  stopImmediatePropagation(): void {
    // 同上。
  }
}

class FakeElement {
  tagName: string;
  id = "";
  textContent = "";
  innerHTML = "";
  type = "";
  title = "";
  value = "";
  checked = false;
  parentElement: FakeElement | null = null;
  children: FakeElement[] = [];
  attributes: Record<string, string> = {};
  dataset: Record<string, string> = {};
  private _classes = new Set<string>();
  private _listeners: Record<string, Listener[]> = {};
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

  get classList() {
    return {
      add: (...names: string[]) => names.forEach((name) => this._classes.add(name)),
      remove: (...names: string[]) => names.forEach((name) => this._classes.delete(name)),
      contains: (name: string) => this._classes.has(name),
    };
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
    if (name === "id") this.id = value;
    if (name.startsWith("data-")) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      this.dataset[key] = value;
    }
  }
  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }
  appendChild(child: FakeElement): FakeElement {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  append(...kids: FakeElement[]): void {
    kids.forEach((kid) => this.appendChild(kid));
  }
  remove(): void {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
    this.parentElement = null;
  }
  addEventListener(type: string, fn: Listener): void {
    (this._listeners[type] ??= []).push(fn);
  }
  removeEventListener(type: string, fn: Listener): void {
    this._listeners[type] = (this._listeners[type] ?? []).filter((f) => f !== fn);
  }
  dispatchEvent(event: FakeEvent): void {
    if (!event.target) event.target = this;
    for (const fn of this._listeners[event.type] ?? []) fn(event);
    // 简易冒泡：委托监听挂在 document 上（设置页 change 正是这种用法）。
    let node = this.parentElement;
    while (node) {
      for (const fn of node._listeners[event.type] ?? []) fn(event);
      node = node.parentElement;
    }
    this._doc.dispatchEvent(event);
  }
  focus(): void {
    this._doc.activeElement = this;
  }
  closest(selector: string): FakeElement | null {
    let hit = false;
    if (selector.startsWith(".")) hit = this.classList.contains(selector.slice(1));
    else if (selector.startsWith("#")) hit = this.id === selector.slice(1);
    return hit ? this : (this.parentElement?.closest(selector) ?? null);
  }
  matches(selector: string): boolean {
    if (selector.startsWith(".")) return this.classList.contains(selector.slice(1));
    if (selector.startsWith("#")) return this.id === selector.slice(1);
    // 支持 `button[data-...]` 这种标签 + 属性组合。
    const bracket = selector.indexOf("[");
    if (bracket > 0) {
      return (
        this.tagName === selector.slice(0, bracket).toLowerCase() &&
        this.matches(selector.slice(bracket))
      );
    }
    if (selector.startsWith("[")) {
      const inner = selector.slice(1, -1);
      const eq = inner.indexOf("=");
      if (eq < 0) return inner in this.attributes;
      const key = inner.slice(0, eq).trim();
      const value = inner
        .slice(eq + 1)
        .trim()
        .replace(/^['"]|['"]$/g, "");
      return this.getAttribute(key) === value;
    }
    return this.tagName === selector.toLowerCase();
  }
  find(selector: string): FakeElement | null {
    for (const child of this.children) {
      if (child.matches(selector)) return child;
      const hit = child.find(selector);
      if (hit) return hit;
    }
    return null;
  }
  findAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}

class FakeDocument {
  head: FakeElement;
  body: FakeElement;
  activeElement: FakeElement | null = null;
  visibilityState = "visible";
  private _listeners: Record<string, Listener[]> = {};

  constructor() {
    this.head = new FakeElement("head", this);
    this.body = new FakeElement("body", this);
  }
  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }
  createElementNS(_ns: string, tag: string): FakeElement {
    return this.createElement(tag);
  }
  getElementById(id: string): FakeElement | null {
    return this.head.find(`#${id}`) ?? this.body.find(`#${id}`) ?? null;
  }
  /** 支持 `#settingsModal [data-setting="..."]` 这种两段后代选择器。 */
  querySelector(selector: string): FakeElement | null {
    const parts = selector.trim().split(/\s+/);
    let roots: FakeElement[] = [this.head, this.body];
    for (const part of parts) {
      const next: FakeElement[] = [];
      for (const root of roots) {
        if (root.matches(part)) next.push(root);
        next.push(...root.findAll(part));
      }
      roots = next;
    }
    return roots[0] ?? null;
  }
  querySelectorAll(selector: string): FakeElement[] {
    const result: FakeElement[] = [];
    const seen = new Set<FakeElement>();
    const parts = selector.trim().split(/\s+/);
    let roots: FakeElement[] = [this.head, this.body];
    for (const part of parts) {
      const next: FakeElement[] = [];
      for (const root of roots) {
        if (root.matches(part) && !seen.has(root)) {
          next.push(root);
          seen.add(root);
        }
        for (const child of root.findAll(part)) {
          if (!seen.has(child)) {
            next.push(child);
            seen.add(child);
          }
        }
      }
      roots = next;
    }
    result.push(...roots);
    return result;
  }
  addEventListener(type: string, fn: Listener): void {
    (this._listeners[type] ??= []).push(fn);
  }
  removeEventListener(type: string, fn: Listener): void {
    this._listeners[type] = (this._listeners[type] ?? []).filter((f) => f !== fn);
  }
  dispatchEvent(event: FakeEvent): void {
    if (!event.target) event.target = this.body;
    for (const fn of this._listeners[event.type] ?? []) fn(event);
  }
}

interface Harness {
  doc: FakeDocument;
  win: Record<string, unknown>;
}

function buildDom(tauri: boolean, mode: CloseMode = "ask"): Harness {
  const doc = new FakeDocument();
  const win: Record<string, unknown> = {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    setInterval: vi.fn(() => 0),
    clearInterval: vi.fn(),
    __usoppRenderData: vi.fn(),
    __usoppRenderAll: vi.fn(),
  };
  if (tauri) win.__TAURI_INTERNALS__ = {};

  const settingsModal = doc.createElement("div");
  settingsModal.setAttribute("id", "settingsModal");
  const row = doc.createElement("div");
  row.className = "setting-row";
  const select = doc.createElement("select");
  select.setAttribute("data-setting", "minimizeToTray");
  select.value = mode;
  row.appendChild(select);
  settingsModal.appendChild(row);
  doc.body.appendChild(settingsModal);

  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, "document", { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, "HTMLElement", {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "navigator", {
    value: { userAgent: "node" },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "localStorage", {
    value: { getItem: vi.fn(() => null), setItem: vi.fn(), removeItem: vi.fn() },
    configurable: true,
    writable: true,
  });

  H.invoke.mockImplementation(async (command: string) => {
    if (command === "get_close_behavior") {
      return { code: 0, data: { mode }, message: "" };
    }
    return { code: 0, data: null, message: "" };
  });
  return { doc, win };
}

interface BridgeLike {
  isTauri: boolean;
  getCloseBehavior(): Promise<CloseMode>;
  setCloseBehavior(mode: CloseMode): Promise<void>;
  respondCloseChoice(mode: "tray" | "exit"): Promise<void>;
}

async function loadBridge(tauri: boolean, mode: CloseMode = "ask"): Promise<BridgeLike> {
  buildDom(tauri, mode);
  vi.resetModules();
  const mod = (await import("../prototypeBridge")) as { default: BridgeLike };
  await vi.waitFor(
    () => {
      if (tauri) {
        expect(H.listen).toHaveBeenCalledWith(
          APP_EVENTS.CLOSE_BEHAVIOR_REQUEST,
          expect.any(Function),
        );
      }
    },
    { timeout: 2000, interval: 1 },
  );
  await Promise.resolve();
  await Promise.resolve();
  return mod.default;
}

function emitCloseRequest(): void {
  const handlers = H.listeners[APP_EVENTS.CLOSE_BEHAVIOR_REQUEST] ?? [];
  expect(handlers.length).toBeGreaterThan(0);
  for (const handler of handlers) handler({ payload: null });
}

function closeMask(doc: FakeDocument): FakeElement | null {
  return doc.querySelector(".modal-mask");
}

function buttonByText(mask: FakeElement, text: string): FakeElement {
  const hit = mask.find("button") && mask.findAll("button").find((b) => b.textContent === text);
  if (!hit) throw new Error(`找不到按钮: ${text}`);
  return hit;
}

beforeEach(() => {
  H.listen.mockClear();
  H.invoke.mockClear();
  H.getCurrentWindow.mockClear();
  for (const key of Object.keys(H.listeners)) delete H.listeners[key];
});

describe("关闭行为类型契约", () => {
  it("只接受 ask/tray/exit，非法值降级", () => {
    expect(normalizeCloseMode("ask")).toBe("ask");
    expect(normalizeCloseMode("tray")).toBe("tray");
    expect(normalizeCloseMode("exit")).toBe("exit");
    for (const invalid of ["", "Ask", "minimize", null, 42, undefined]) {
      expect(normalizeCloseMode(invalid)).toBeNull();
    }
    expect(APP_EVENTS.CLOSE_BEHAVIOR_REQUEST).toBe("app://close-behavior-request");
  });

  it("ask 不能作为首次询问的最终响应", () => {
    expect(isFinalCloseMode("tray")).toBe(true);
    expect(isFinalCloseMode("exit")).toBe(true);
    expect(isFinalCloseMode("ask")).toBe(false);
    expect(isFinalCloseMode("bogus")).toBe(false);
  });
});

describe("非 Tauri 降级", () => {
  it("不注册事件、不注入弹窗/重置按钮、IPC 封装静默降级", async () => {
    const bridge = await loadBridge(false);
    expect(bridge.isTauri).toBe(false);
    expect(H.listen).not.toHaveBeenCalled();
    expect(closeMask(document as unknown as FakeDocument)).toBeNull();
    expect(document.querySelector("button[data-usopp-close-behavior-reset]")).toBeNull();
    expect(await bridge.getCloseBehavior()).toBe("ask");
    await bridge.setCloseBehavior("tray");
    await bridge.respondCloseChoice("exit");
    expect(H.invoke).not.toHaveBeenCalled();
  });
});

describe("Tauri 关闭询问与偏好接线", () => {
  it("首次事件打开唯一弹窗；连点只弹一次，选 tray 写偏好", async () => {
    const bridge = await loadBridge(true);
    const doc = document as unknown as FakeDocument;
    emitCloseRequest();
    emitCloseRequest();

    expect(doc.querySelectorAll("[data-usopp-close-behavior]").length).toBe(2); // style + mask
    const mask = closeMask(doc)!;
    expect(mask.classList.contains("open")).toBe(true);
    expect(mask.find("h2")?.textContent).toBe("关闭 Usopp");
    expect(buttonByText(mask, "最小化到托盘（后台运行）")).toBeTruthy();
    expect(buttonByText(mask, "退出应用")).toBeTruthy();
    expect(mask.findAll("button").some((b) => b.textContent === "取消")).toBe(false);
    expect(H.invoke).not.toHaveBeenCalledWith("respond_close_choice", expect.anything());

    buttonByText(mask, "最小化到托盘（后台运行）").dispatchEvent(new FakeEvent("click"));
    expect(mask.classList.contains("open")).toBe(false);
    await Promise.resolve();
    expect(H.invoke).toHaveBeenCalledWith("respond_close_choice", { mode: "tray", remember: true });
    expect(typeof bridge.getCloseBehavior).toBe("function");
  });

  it.each(["关闭", "遮罩", "Escape"])("%s 只关弹窗、不写偏好", async (how) => {
    await loadBridge(true);
    const doc = document as unknown as FakeDocument;
    emitCloseRequest();
    const mask = closeMask(doc)!;

    if (how === "关闭") mask.find(".icon-btn")!.dispatchEvent(new FakeEvent("click"));
    else if (how === "遮罩") mask.dispatchEvent(new FakeEvent("click", { target: mask }));
    else doc.dispatchEvent(new FakeEvent("keydown", { key: "Escape" }));

    expect(mask.classList.contains("open")).toBe(false);
    expect(H.invoke).not.toHaveBeenCalledWith("respond_close_choice", expect.anything());
  });

  it("选 exit 直接响应退出；非法 mode 一律不落盘", async () => {
    const bridge = await loadBridge(true);
    const doc = document as unknown as FakeDocument;
    emitCloseRequest();
    buttonByText(closeMask(doc)!, "退出应用").dispatchEvent(new FakeEvent("click"));
    await Promise.resolve();
    expect(H.invoke).toHaveBeenCalledWith("respond_close_choice", { mode: "exit", remember: true });

    H.invoke.mockClear();
    await bridge.setCloseBehavior("bogus" as CloseMode);
    await bridge.respondCloseChoice("ask" as "exit");
    expect(H.invoke).not.toHaveBeenCalled();
  });

  it("启动回填：ask/tray/exit 通过下拉显示且不写盘", async () => {
    await loadBridge(true, "ask");
    const select = document.querySelector<HTMLSelectElement>(
      '#settingsModal [data-setting="minimizeToTray"]',
    )!;
    expect(select.value).toBe("ask");
    expect(H.invoke).not.toHaveBeenCalledWith("set_close_behavior", expect.anything());

    await loadBridge(true, "exit");
    const select2 = document.querySelector<HTMLSelectElement>(
      '#settingsModal [data-setting="minimizeToTray"]',
    )!;
    expect(select2.value).toBe("exit");
  });

  it("设置下拉写 ask/tray/exit，不再注入恢复按钮", async () => {
    await loadBridge(true, "tray");
    const doc = document as unknown as FakeDocument;
    const select = doc.querySelector<HTMLSelectElement>(
      '#settingsModal [data-setting="minimizeToTray"]',
    )!;

    select.value = "exit";
    select.dispatchEvent(new FakeEvent("change"));
    await Promise.resolve();
    expect(H.invoke).toHaveBeenCalledWith("set_close_behavior", { mode: "exit" });

    select.value = "ask";
    select.dispatchEvent(new FakeEvent("change"));
    await Promise.resolve();
    expect(H.invoke).toHaveBeenCalledWith("set_close_behavior", { mode: "ask" });

    expect(doc.querySelector("button[data-usopp-close-behavior-reset]")).toBeNull();
  });

  it("弹窗不勾选「不再询问」时只执行本次动作、不写偏好", async () => {
    await loadBridge(true);
    emitCloseRequest();
    const mask = closeMask(document as unknown as FakeDocument)!;
    const checkbox = mask.find("input")!;
    expect(checkbox.checked).toBe(true); // 默认勾选
    checkbox.checked = false;
    buttonByText(mask, "最小化到托盘（后台运行）").dispatchEvent(new FakeEvent("click"));
    await Promise.resolve();
    expect(H.invoke).toHaveBeenCalledWith("respond_close_choice", {
      mode: "tray",
      remember: false,
    });
  });
});
