/**
 * 「Cmd+, / Ctrl+, 打开设置」快捷键的真实行为验证。
 *
 * 直接 import 生产入口 src/prototypeBridge.ts，用最小 DOM / Tauri 假实现安装到
 * globalThis 后派发 keydown，验证：冒泡监听在 Tauri 与非 Tauri 下都无条件注册、
 * 中文输入法 code 兜底、弹窗已开幂等、非逗号键不误触，以及既有 Esc / Cmd+W
 * 守卫不受影响。
 *
 * vitest 环境为 node（无 jsdom），故自建监听器可查的 DOM 假实现；
 * Cmd+, 新监听在冒泡阶段（capture=false），与本地捕获阶段窗口快捷键共存。
 */
import { describe, expect, it, vi } from "vitest";

// ---------------------------------------------------------------------------
// Tauri 模块 mock（hoisted，跨 resetModules 保留）
// ---------------------------------------------------------------------------
const H = vi.hoisted(() => ({
  invoke: vi.fn().mockRejectedValue(new Error("spec: no real Tauri IPC")),
  listen: vi.fn().mockResolvedValue(() => {}),
  getCurrentWindow: vi.fn(),
  isTauri: vi.fn(() => false),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: H.invoke, isTauri: H.isTauri }));
vi.mock("@tauri-apps/api/event", () => ({ listen: H.listen }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: H.getCurrentWindow }));

// ---------------------------------------------------------------------------
// 最小 DOM 假实现
// ---------------------------------------------------------------------------
type Listener = (event: FakeEvent) => void;

class FakeEvent {
  type: string;
  key = "";
  code = "";
  metaKey = false;
  ctrlKey = false;
  target: FakeElement | null = null;
  defaultPrevented = false;
  private _immediateStop = false;

  constructor(type: string, props: Partial<FakeEvent> = {}) {
    this.type = type;
    Object.assign(this, props);
  }
  preventDefault(): void {
    this.defaultPrevented = true;
  }
  stopImmediatePropagation(): void {
    this._immediateStop = true;
  }
  stopPropagation(): void {
    // 冒泡在自建 document 上不分层传播，语义由 immediateStop 覆盖即可。
  }
  get immediateStopped(): boolean {
    return this._immediateStop;
  }
}

function camelOf(attr: string): string {
  return attr.replace(/^data-/, "").replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
}

class FakeElement {
  tagName: string;
  attributes: Record<string, string> = {};
  dataset: Record<string, string> = {};
  style: Record<string, unknown> = {};
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  isConnected = true;
  private _classes = new Set<string>();
  private _listeners: Record<string, Array<{ fn: Listener; capture: boolean }>> = {};

  constructor(tagName: string) {
    this.tagName = tagName.toLowerCase();
  }

  get id(): string {
    return this.attributes.id ?? "";
  }
  set id(value: string) {
    this.attributes.id = value;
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
  /** 复刻 element.click()：派发 click 事件触发其上注册的点击监听。 */
  click(): void {
    this.dispatchEvent(new FakeEvent("click"));
  }
  focus(): void {
    // 焦点在无 jsdom 环境无需真实模拟。
  }
  querySelector(): null {
    return null;
  }
  querySelectorAll(): FakeElement[] {
    return [];
  }
  closest(): null {
    return null;
  }
  find(selector: string): FakeElement | null {
    const id = selector.startsWith("#") ? selector.slice(1) : null;
    if (id !== null) {
      if (this.id === id) return this;
      for (const child of this.children) {
        const hit = child.find(selector);
        if (hit) return hit;
      }
      return null;
    }
    return this.children.find((child) => child.tagName === selector.toLowerCase()) ?? null;
  }
}

class FakeDocument {
  head = new FakeElement("head");
  body = new FakeElement("body");
  visibilityState = "visible";
  activeElement: FakeElement | null = null;
  private _listeners: Record<string, Array<{ fn: Listener; capture: boolean }>> = {};

  createElement(tag: string): FakeElement {
    return new FakeElement(tag);
  }
  getElementById(id: string): FakeElement | null {
    return this.head.find(`#${id}`) ?? this.body.find(`#${id}`) ?? null;
  }
  querySelector(): null {
    return null;
  }
  querySelectorAll(): FakeElement[] {
    return [];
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

interface Harness {
  document: FakeDocument;
  settingsModal: FakeElement;
  railSettings: FakeElement;
  openCount(): number;
}

/** 安装全局并 import 真实 bridge；railSettings 的 click 监听复刻 index.html:3016。 */
async function boot(tauri: boolean): Promise<Harness> {
  const document = new FakeDocument();
  const settingsModal = document.createElement("div");
  settingsModal.id = "settingsModal";
  const railSettings = document.createElement("button");
  railSettings.id = "railSettings";
  document.body.append(settingsModal, railSettings);

  let clicks = 0;
  // 与 index.html 的 railSettings 点击入口一致：renderSettings() + 打开弹窗。
  railSettings.addEventListener("click", () => {
    clicks += 1;
    settingsModal.classList.add("open");
  });

  const window = {
    ...(tauri ? { __TAURI_INTERNALS__: {} } : {}),
    setInterval: vi.fn(() => 1),
    clearInterval: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  const globals = globalThis as unknown as Record<string, unknown>;
  for (const [key, value] of [
    ["window", window],
    ["document", document],
    ["navigator", { userAgent: "Macintosh" }],
    ["localStorage", { getItem: vi.fn(() => null), setItem: vi.fn(), removeItem: vi.fn() }],
    ["HTMLElement", FakeElement],
  ] as Array<[string, unknown]>) {
    Object.defineProperty(globals, key, { value, configurable: true, writable: true });
  }

  vi.resetModules();
  await import("../prototypeBridge");
  // 放行 registerRelayEvents / listenCloseRequest 等异步微任务。
  await Promise.resolve();
  await Promise.resolve();

  return { document, settingsModal, railSettings, openCount: () => clicks };
}

function keydown(h: Harness, props: Partial<FakeEvent>): FakeEvent {
  const event = new FakeEvent("keydown", props);
  h.document.dispatchEvent(event);
  return event;
}

// ---------------------------------------------------------------------------
// 用例
// ---------------------------------------------------------------------------
describe("setupOpenSettingsShortcut", () => {
  it.each([false, true])(
    "tauri=%s：Cmd+, 触发 railSettings.click() 打开设置（冒泡监听无条件注册）",
    async (tauri) => {
      const h = await boot(tauri);
      const event = keydown(h, { key: ",", metaKey: true });

      expect(event.defaultPrevented).toBe(true);
      expect(h.openCount()).toBe(1);
      expect(h.settingsModal.classList.contains("open")).toBe(true);
    },
  );

  it.each([false, true])("tauri=%s：Ctrl+, 同样打开设置", async (tauri) => {
    const h = await boot(tauri);
    const event = keydown(h, { key: ",", ctrlKey: true });

    expect(event.defaultPrevented).toBe(true);
    expect(h.openCount()).toBe(1);
  });

  it("中文输入法兜底：code=Comma 且 key 非逗号仍触发", async () => {
    const h = await boot(false);
    const event = keydown(h, { key: "Process", code: "Comma", metaKey: true });

    expect(event.defaultPrevented).toBe(true);
    expect(h.openCount()).toBe(1);
  });

  it("设置弹窗已 open 时幂等：不再 click、不 preventDefault", async () => {
    const h = await boot(false);
    keydown(h, { key: ",", metaKey: true }); // 首次打开
    expect(h.openCount()).toBe(1);

    // 重复按：此时 modal 已 open，应直接返回，不重复 renderSettings() 重置控件。
    const again = keydown(h, { key: ",", metaKey: true });
    expect(again.defaultPrevented).toBe(false);
    expect(h.openCount()).toBe(1);
  });

  it("非逗号键（Cmd+.）不触发", async () => {
    const h = await boot(false);
    const event = keydown(h, { key: ".", code: "Period", metaKey: true });

    expect(event.defaultPrevented).toBe(false);
    expect(h.openCount()).toBe(0);
    expect(h.settingsModal.classList.contains("open")).toBe(false);
  });

  it("Esc 不被新监听消费（守卫行为不受影响）", async () => {
    const h = await boot(true);
    h.settingsModal.classList.add("open");
    const event = keydown(h, { key: "Escape", code: "Escape" });

    expect(event.defaultPrevented).toBe(false);
    expect(h.openCount()).toBe(0);
  });

  it("Tauri 下 Cmd+W 守卫仍生效：设置弹窗打开时被关闭", async () => {
    const h = await boot(true);
    h.settingsModal.classList.add("open");
    const event = keydown(h, { key: "w", metaKey: true });

    expect(event.defaultPrevented).toBe(true);
    expect(h.settingsModal.classList.contains("open")).toBe(false);
    expect(h.openCount()).toBe(0);
  });

  it("快捷键分层共存：捕获阶段窗口快捷键 + 冒泡阶段 Cmd+, 监听同时注册", async () => {
    const h = await boot(false);
    // 本地 src/utils/shortcuts.ts 的窗口快捷键走捕获阶段，Cmd+, 新监听走冒泡阶段；
    // 两套键位不冲突，必须共存而非互相排斥。
    expect(h.document.listenersOf("keydown", true).length).toBeGreaterThanOrEqual(1);
    expect(h.document.listenersOf("keydown", false).length).toBeGreaterThanOrEqual(1);
  });
});
