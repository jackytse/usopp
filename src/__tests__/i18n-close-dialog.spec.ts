/**
 * P1-2 / P2-2 回归：Tauri-only 注入 DOM 的文案在真实 i18n 引擎下的翻译行为。
 *
 * 浏览器预览不注入关闭询问弹窗与 Windows 窗口按钮，无法浏览器实测；
 * 这里用 node DOM stub 原文加载 public/i18n.js 与 src/prototypeBridge.ts，
 * 触发 CloseRequested 事件后断言弹窗/按钮文案随 locale 变化。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { APP_EVENTS, type CloseMode } from "@/types/events";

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
      isMaximized: vi.fn(async () => false),
      toggleMaximize: vi.fn(async () => undefined),
      minimize: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
      onCloseRequested: vi.fn(async () => () => {}),
    })),
  };
});

vi.mock("@tauri-apps/api/event", () => ({ listen: H.listen }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: H.invoke }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: H.getCurrentWindow }));

const ENGINE_SOURCE = readFileSync(
  fileURLToPath(new URL("../../public/i18n.js", import.meta.url)),
  "utf8",
);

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
}

class FakeTextNode {
  nodeType = 3;
  nodeValue: string;
  constructor(value: string) {
    this.nodeValue = value;
  }
}

class FakeElement {
  tagName: string;
  isConnected = true;
  id = "";
  type = "";
  value = "";
  checked = false;
  parentElement: FakeElement | null = null;
  children: FakeElement[] = [];
  attributes: Record<string, string> = {};
  dataset: Record<string, string> = {};
  private _text = new FakeTextNode("");
  private _classes = new Set<string>();
  private _listeners: Record<string, Listener[]> = {};
  private _doc: FakeDocument;

  constructor(tagName: string, doc: FakeDocument) {
    this.tagName = tagName.toLowerCase();
    this._doc = doc;
  }

  get textContent(): string {
    return this._text.nodeValue;
  }
  set textContent(value: string) {
    this._text.nodeValue = String(value);
  }

  get childNodes(): Array<FakeElement | FakeTextNode> {
    return this._text.nodeValue === "" ? [...this.children] : [...this.children, this._text];
  }

  get innerHTML(): string {
    return this._innerHTML;
  }
  set innerHTML(value: string) {
    this._innerHTML = value;
    this.children = [];
    // 窗口控制按钮是运行时 innerHTML 注入；最小解析 <button ...> 的属性供断言。
    for (const match of value.matchAll(/<button\b([^>]*)>/g)) {
      const button = this._doc.createElement("button");
      for (const attr of match[1].matchAll(/([\w-]+)="([^"]*)"/g)) {
        button.setAttribute(attr[1], attr[2]);
      }
      this.appendChild(button);
    }
  }
  private _innerHTML = "";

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

  get title(): string {
    return this.attributes["title"] ?? "";
  }
  set title(value: string) {
    this.setAttribute("title", value);
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = String(value);
    if (name === "id") this.id = String(value);
    if (name.startsWith("data-")) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      this.dataset[key] = String(value);
    }
  }
  getAttribute(name: string): string | null {
    return Object.prototype.hasOwnProperty.call(this.attributes, name)
      ? this.attributes[name]
      : null;
  }
  appendChild(child: FakeElement): FakeElement {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  append(...kids: FakeElement[]): void {
    kids.forEach((kid) => this.appendChild(kid));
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
  matches(selector: string): boolean {
    if (selector.startsWith(".")) return this._classes.has(selector.slice(1));
    if (selector.startsWith("#")) return this.id === selector.slice(1);
    const bracket = selector.indexOf("[");
    if (bracket > 0) {
      return (
        this.tagName === selector.slice(0, bracket).toLowerCase() &&
        this.matches(selector.slice(bracket))
      );
    }
    if (selector.startsWith("[")) {
      const inner = selector.slice(1, -1);
      const eq = inner.search(/[=~]/);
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
  findText(selector: string): string {
    return this.find(selector)?.textContent ?? "";
  }
  findDeepText(selector: string): string {
    const parts = selector.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return this.textContent;
    let node: FakeElement | null = this.find(parts[0]);
    for (const part of parts.slice(1)) {
      node = node?.find(part) ?? null;
    }
    return node?.textContent ?? "";
  }
  querySelector(selector: string): FakeElement | null {
    for (const part of selector.split(",")) {
      const hit = this.find(part.trim());
      if (hit) return hit;
    }
    return null;
  }
  querySelectorAll(selector: string): FakeElement[] {
    return selector.split(",").flatMap((part) => this.findAll(part.trim()));
  }
}

class FakeDocument {
  head: FakeElement;
  body: FakeElement;
  activeElement: FakeElement | null = null;
  documentElement = { lang: "zh-CN" };
  private _listeners: Record<string, Listener[]> = {};

  constructor() {
    this.head = new FakeElement("head", this);
    this.body = new FakeElement("body", this);
  }
  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }
  createTreeWalker(root: FakeElement) {
    const nodes: FakeTextNode[] = [];
    const walk = (node: FakeElement | FakeTextNode): void => {
      if (node instanceof FakeTextNode) {
        nodes.push(node);
        return;
      }
      node.childNodes.forEach(walk);
    };
    walk(root);
    let index = -1;
    return { nextNode: () => (index + 1 < nodes.length ? nodes[++index] : null) };
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  querySelectorAll(selector: string): FakeElement[] {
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
    return roots;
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

interface I18nApi {
  setLocale(locale: string): boolean;
  getLocale(): string;
  t(key: string): string;
  applyLocale(root?: unknown): void;
}

interface Harness {
  doc: FakeDocument;
  i18n: I18nApi;
}

function buildDom(locale: string): Harness {
  const doc = new FakeDocument();
  const settingsModal = doc.createElement("div");
  settingsModal.setAttribute("id", "settingsModal");
  const select = doc.createElement("select");
  select.setAttribute("data-setting", "minimizeToTray");
  settingsModal.appendChild(select);
  const titlebar = doc.createElement("header");
  titlebar.className = "titlebar";
  doc.body.append(settingsModal, titlebar);

  const store = new Map<string, string>();
  store.set("usopp.prototype.v1", JSON.stringify({ language: locale }));
  const win: Record<string, unknown> = {
    __TAURI_INTERNALS__: {},
    USOPP_VERSION: "0.1.5",
    document: doc,
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, String(value));
      },
    },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    setInterval: vi.fn(() => 0),
    clearInterval: vi.fn(),
    __usoppRenderData: vi.fn(),
    __usoppRenderAll: vi.fn(),
  };
  // 真实 i18n 引擎原文注入；bridge 读取的 window.USOPP_I18N 即此对象。
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  new Function("window", ENGINE_SOURCE)(win);
  const i18n = win.USOPP_I18N as I18nApi;

  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, "document", { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, "HTMLElement", {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "navigator", {
    value: { userAgent: "Windows NT 10.0" },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "localStorage", {
    value: win.localStorage,
    configurable: true,
    writable: true,
  });
  H.invoke.mockImplementation(async (command: string) => {
    if (command === "get_close_behavior") {
      return { code: 0, data: { mode: "ask" as CloseMode }, message: "" };
    }
    return { code: 0, data: null, message: "" };
  });
  return { doc, i18n };
}

async function loadBridge(locale: string): Promise<Harness> {
  const harness = buildDom(locale);
  vi.resetModules();
  await import("../prototypeBridge");
  await vi.waitFor(
    () => {
      expect(H.listen).toHaveBeenCalledWith(
        APP_EVENTS.CLOSE_BEHAVIOR_REQUEST,
        expect.any(Function),
      );
    },
    { timeout: 2000, interval: 1 },
  );
  await Promise.resolve();
  await Promise.resolve();
  return harness;
}

function emitCloseRequest(): void {
  const handlers = H.listeners[APP_EVENTS.CLOSE_BEHAVIOR_REQUEST] ?? [];
  expect(handlers.length).toBeGreaterThan(0);
  for (const handler of handlers) handler({ payload: null });
}

function closeMask(doc: FakeDocument): FakeElement {
  const mask = doc.querySelector(".modal-mask");
  if (!mask) throw new Error("关闭询问弹窗未注入");
  return mask;
}

beforeEach(() => {
  H.listen.mockClear();
  H.invoke.mockClear();
  H.getCurrentWindow.mockClear();
  for (const key of Object.keys(H.listeners)) delete H.listeners[key];
});

describe("Tauri 注入 DOM 的 i18n（关闭询问弹窗 + Windows 窗口按钮）", () => {
  it("en-US：首次打开弹窗全英文，关闭按钮是 Close 而非 Off", async () => {
    const { doc } = await loadBridge("en-US");
    emitCloseRequest();
    const mask = closeMask(doc);

    expect(mask.findText("h2")).toBe("Close Usopp");
    expect(mask.findDeepText(".modal-body p")).toBe("How should Usopp handle closing the window?");
    expect(mask.findAll("button").map((b) => b.textContent)).toEqual([
      "", // 右上 X 是图标按钮，无文本节点；文案在 title / aria-label。
      "Minimize to tray (run in background)",
      "Quit application",
    ]);
    expect(mask.find("label")?.findText("span")).toBe("Don't ask again");
    const iconButton = mask.find(".icon-btn");
    expect(iconButton?.getAttribute("title")).toBe("Close");
    expect(iconButton?.getAttribute("aria-label")).toBe("Close");
    expect(iconButton?.getAttribute("data-i18n-title")).toBe("关闭#按钮");
  });

  it("切语言后弹窗即时跟随；关闭再打开也保持目标语言", async () => {
    const { doc, i18n } = await loadBridge("en-US");
    emitCloseRequest();
    const mask = closeMask(doc);
    expect(mask.findText("h2")).toBe("Close Usopp");

    expect(i18n.setLocale("zh-TW")).toBe(true);
    expect(mask.findText("h2")).toBe("關閉 Usopp");
    expect(mask.findDeepText(".modal-body p")).toBe("關閉視窗後希望 Usopp 如何處理？");
    expect(mask.findAll("button").map((b) => b.textContent)).toEqual([
      "",
      "最小化到托盤（背景執行）",
      "結束應用程式",
    ]);
    expect(mask.find(".icon-btn")?.getAttribute("title")).toBe("關閉");
    expect(mask.find(".icon-btn")?.getAttribute("aria-label")).toBe("關閉");

    doc.dispatchEvent(new FakeEvent("keydown", { key: "Escape" }));
    expect(mask.classList.contains("open")).toBe(false);
    expect(i18n.setLocale("zh-CN")).toBe(true);
    emitCloseRequest();
    expect(mask.findText("h2")).toBe("关闭 Usopp");
    expect(mask.findDeepText(".modal-body p")).toBe("关闭窗口后希望 Usopp 如何处理？");
    expect(mask.find("label")?.findText("span")).toBe("不再询问");
  });

  it("zh-TW 首次打开即繁体；Windows 窗口按钮 title/aria 同样翻译", async () => {
    const { doc } = await loadBridge("zh-TW");
    const minimize = doc.querySelector('button[data-win-action="minimize"]');
    const maximize = doc.querySelector('button[data-win-action="maximize"]');
    const winClose = doc.querySelector('button[data-win-action="close"]');
    expect(minimize?.getAttribute("title")).toBe("最小化視窗");
    expect(minimize?.getAttribute("aria-label")).toBe("最小化視窗");
    expect(maximize?.getAttribute("title")).toBe("最大化視窗");
    expect(winClose?.getAttribute("title")).toBe("關閉視窗");
    expect(winClose?.getAttribute("data-i18n-title")).toBe("关闭窗口");

    emitCloseRequest();
    const mask = closeMask(doc);
    expect(mask.findText("h2")).toBe("關閉 Usopp");
    expect(mask.find("label")?.findText("span")).toBe("不再詢問");
  });
});
