/**
 * 自动更新闭环状态机回归（不依赖浏览器 / 真实 Tauri）。
 *
 * 覆盖：启动静默检查与开关、用户确认前不下载、progress 累计、成功 relaunch、
 * 失败后重试前必须重新 check、浏览器预览降级（无 IPC / 无 relaunch）。
 * 直接实例化 AutoUpdateController，避免加载整个 prototypeBridge 的启动副作用。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const H = vi.hoisted(() => ({
  invokeCommand: vi.fn(),
  listen: vi.fn(),
  relaunch: vi.fn(),
  progressHandlers: [] as Array<(event: { payload: unknown }) => void>,
}));

vi.mock("@/utils/ipc", () => ({ invokeCommand: H.invokeCommand }));
vi.mock("@tauri-apps/api/event", () => ({ listen: H.listen }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: H.relaunch }));

import { AutoUpdateController } from "../autoUpdate";

interface Ev {
  type: string;
  target: El | null;
  defaultPrevented: boolean;
  stopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

class El {
  tagName: string;
  id = "";
  className = "";
  textContent = "";
  type = "";
  disabled = false;
  checked = false;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  children: El[] = [];
  parent: El | null = null;
  listeners: Record<string, Array<{ fn: (event: Ev) => void; capture: boolean }>> = {};
  private classes = new Set<string>();

  constructor(tagName: string) {
    this.tagName = tagName.toLowerCase();
  }

  classList = {
    add: (...names: string[]): void => names.forEach((name) => this.classes.add(name)),
    remove: (...names: string[]): void => names.forEach((name) => this.classes.delete(name)),
    contains: (name: string): boolean => this.classes.has(name),
    toggle: (name: string, force?: boolean): boolean => {
      const on = force ?? !this.classes.has(name);
      if (on) this.classes.add(name);
      else this.classes.delete(name);
      return on;
    },
  };

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
    if (name === "id") this.id = value;
    if (name.startsWith("data-")) {
      this.dataset[name.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())] = value;
    }
  }

  getAttribute(name: string): string | null {
    return Object.prototype.hasOwnProperty.call(this.attributes, name)
      ? this.attributes[name]
      : null;
  }

  appendChild(child: El): El {
    child.parent = this;
    this.children.push(child);
    return child;
  }

  addEventListener(
    type: string,
    fn: (event: Ev) => void,
    options?: boolean | { capture?: boolean },
  ): void {
    const capture = typeof options === "boolean" ? options : options?.capture === true;
    (this.listeners[type] ??= []).push({ fn, capture });
  }

  remove(): void {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((child) => child !== this);
    this.parent = null;
  }

  closest(selector: string): El | null {
    const parts = selector.split(",").map((part) => part.trim());
    const matches = (node: El): boolean =>
      parts.some((part) => {
        if (part.startsWith("#")) return node.id === part.slice(1);
        if (part.startsWith("[") && part.endsWith("]")) {
          return node.getAttribute(part.slice(1, -1)) !== null;
        }
        return false;
      });
    if (matches(this)) return this;
    let ancestor = this.parent;
    while (ancestor) {
      if (matches(ancestor)) return ancestor;
      ancestor = ancestor.parent;
    }
    return null;
  }

  find(predicate: (element: El) => boolean): El | null {
    if (predicate(this)) return this;
    for (const child of this.children) {
      const hit = child.find(predicate);
      if (hit) return hit;
    }
    return null;
  }
}

class Doc {
  head = new El("head");
  body = new El("body");
  listeners: Record<string, Array<{ fn: (event: Ev) => void; capture: boolean }>> = {};

  createElement(tagName: string): El {
    return new El(tagName);
  }

  getElementById(id: string): El | null {
    const find = (node: El): El | null => {
      if (node.id === id) return node;
      for (const child of node.children) {
        const hit = find(child);
        if (hit) return hit;
      }
      return null;
    };
    return find(this.head) ?? find(this.body);
  }

  querySelectorAll(): El[] {
    return [];
  }

  addEventListener(
    type: string,
    fn: (event: Ev) => void,
    options?: boolean | { capture?: boolean },
  ): void {
    const capture = typeof options === "boolean" ? options : options?.capture === true;
    (this.listeners[type] ??= []).push({ fn, capture });
  }

  /** 简化事件派发：document 捕获 → 目标 → 祖先冒泡（可被 stopPropagation 截断）→ document 冒泡。 */
  emit(type: string, target: El): Ev {
    const event: Ev = {
      type,
      target,
      defaultPrevented: false,
      stopped: false,
      preventDefault(): void {
        event.defaultPrevented = true;
      },
      stopPropagation(): void {
        event.stopped = true;
      },
    };
    for (const { fn, capture } of this.listeners[type] ?? []) {
      if (capture && !event.stopped) fn(event);
    }
    if (!event.stopped) {
      for (const { fn } of target.listeners[type] ?? []) {
        if (!event.stopped) fn(event);
      }
    }
    let ancestor = target.parent;
    while (ancestor && !event.stopped) {
      for (const { fn } of ancestor.listeners[type] ?? []) {
        if (!event.stopped) fn(event);
      }
      ancestor = ancestor.parent;
    }
    if (!event.stopped) {
      for (const { fn, capture } of this.listeners[type] ?? []) {
        if (!capture && !event.stopped) fn(event);
      }
    }
    return event;
  }
}

let doc: Doc;
let queuedTimers: Array<{ id: number; fn: () => void }> = [];
let timerId = 0;

function runTimers(): void {
  const pending = queuedTimers;
  queuedTimers = [];
  for (const timer of pending) timer.fn();
}

async function drain(rounds = 40): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}

function ok<T>(data: T): { code: number; data: T; message: string } {
  return { code: 0, data, message: "" };
}

const UPDATE = { version: "0.2.0", currentVersion: "0.1.5", notes: "修复若干问题" };

function panel(): El {
  const found = doc.getElementById("usoppUpdatePanel");
  if (!found) throw new Error("未注入自动更新浮层");
  return found;
}

function buttonByKey(key: string): El {
  const found = panel().find((el) => el.getAttribute("data-i18n") === key);
  if (!found) throw new Error(`未找到按钮：${key}`);
  return found;
}

function bar(): El {
  const found = panel().find((el) => el.tagName === "i");
  if (!found) throw new Error("未找到进度条");
  return found;
}

/** 是否发起过下载安装（install 命令只带一个参数，故按命令名判断）。 */
function installCalled(): boolean {
  return H.invokeCommand.mock.calls.some((call) => call[0] === "updater_download_and_install");
}

/** 当前 updater_check 的调用参数（含并发加入的 source 字段）。 */
const CHECK_ARGS = { channel: "stable", source: "cnb" };

function makeController(isTauri: boolean, enabled: boolean): AutoUpdateController {
  return new AutoUpdateController({
    isTauri,
    appVersion: "0.1.5",
    readAutoCheckEnabled: async () => enabled,
  });
}

const originalGlobals = {
  window: (globalThis as { window?: unknown }).window,
  document: (globalThis as { document?: unknown }).document,
  navigator: (globalThis as { navigator?: unknown }).navigator,
  localStorage: (globalThis as { localStorage?: unknown }).localStorage,
  HTMLElement: (globalThis as { HTMLElement?: unknown }).HTMLElement,
};

beforeEach(() => {
  doc = new Doc();
  queuedTimers = [];
  timerId = 0;
  H.invokeCommand.mockReset();
  H.listen.mockReset();
  H.relaunch.mockReset();
  H.progressHandlers.length = 0;
  H.listen.mockImplementation((_name: string, handler: (event: { payload: unknown }) => void) => {
    H.progressHandlers.push(handler);
    return Promise.resolve(() => {});
  });
  H.invokeCommand.mockImplementation(async (command: string) =>
    command === "updater_check" ? ok(UPDATE) : ok(null),
  );

  const win = {
    setTimeout: (fn: () => void, ms: number): number => {
      const id = ++timerId;
      if (Number(ms) >= 1000) queuedTimers.push({ id, fn });
      else queueMicrotask(fn);
      return id;
    },
    clearTimeout: (id: number): void => {
      queuedTimers = queuedTimers.filter((timer) => timer.id !== id);
    },
    USOPP_I18N: {
      t: (key: string) => key,
      applyLocale: () => {},
      onLocaleChange: () => () => {},
    },
  };
  const globals = globalThis as unknown as Record<string, unknown>;
  for (const [key, value] of [
    ["window", win],
    ["document", doc],
    ["navigator", { userAgent: "node" }],
    ["localStorage", { getItem: () => null, setItem: () => {} }],
    ["HTMLElement", El],
  ] as Array<[string, unknown]>) {
    Object.defineProperty(globals, key, { value, configurable: true, writable: true });
  }
});

afterEach(() => {
  const globals = globalThis as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(originalGlobals)) {
    if (value === undefined) delete globals[key];
    else Object.defineProperty(globals, key, { value, configurable: true, writable: true });
  }
});

describe("自动更新闭环", () => {
  it("启动检查延迟到 1s 定时器触发，开关关闭时不检查、不提示", async () => {
    const controller = makeController(true, false);
    controller.init();
    await drain();
    expect(H.invokeCommand).not.toHaveBeenCalled();
    runTimers();
    await drain();
    expect(H.invokeCommand).not.toHaveBeenCalled();
    expect(panel().classList.contains("open")).toBe(false);
  });

  it.each([
    ["无更新", () => ok(null)],
    ["检测失败", () => ({ code: 5001, data: null, message: "网络错误" })],
  ])("启动阶段%s静默：不弹浮层、不下载", async (_label, response) => {
    H.invokeCommand.mockImplementation(async () => response());
    const controller = makeController(true, true);
    controller.init();
    runTimers();
    await drain();
    expect(H.invokeCommand).toHaveBeenCalledWith("updater_check", CHECK_ARGS);
    expect(panel().classList.contains("open")).toBe(false);
    expect(installCalled()).toBe(false);
  });

  it("启动有更新：右上角展示版本与说明，用户确认前绝不下载", async () => {
    const controller = makeController(true, true);
    controller.init();
    runTimers();
    await drain();
    const root = panel();
    expect(root.classList.contains("open")).toBe(true);
    expect(root.find((el) => el.getAttribute("data-i18n") === "发现新版本")).not.toBeNull();
    expect(root.find((el) => el.tagName === "b" && el.textContent === "v0.2.0")).not.toBeNull();
    expect(root.find((el) => el.textContent === UPDATE.notes)).not.toBeNull();
    expect(installCalled()).toBe(false);
  });

  it("手动检查 → 确认下载 → progress 累加 → 完成后 relaunch", async () => {
    let finishInstall: (value: unknown) => void = () => {};
    H.invokeCommand.mockImplementation((command: string) => {
      if (command === "updater_download_and_install") {
        return new Promise((resolve) => {
          finishInstall = resolve;
        });
      }
      return Promise.resolve(command === "updater_check" ? ok(UPDATE) : ok(null));
    });
    const controller = makeController(true, false);
    controller.init();
    await controller.runManualCheck();
    expect(panel().classList.contains("open")).toBe(true);
    expect(installCalled()).toBe(false);

    doc.emit("click", buttonByKey("立即更新"));
    await drain();
    expect(H.invokeCommand).toHaveBeenCalledWith("updater_download_and_install");
    expect(buttonByKey("正在更新…").disabled).toBe(true);

    expect(H.progressHandlers).toHaveLength(1);
    H.progressHandlers[0]({ payload: [2 * 1024 * 1024, 8 * 1024 * 1024] });
    expect(bar().style.width).toBe("25%");
    H.progressHandlers[0]({ payload: [6 * 1024 * 1024, 8 * 1024 * 1024] });
    expect(bar().style.width).toBe("100%");

    finishInstall(ok(null));
    await drain();
    expect(buttonByKey("安装完成")).not.toBeNull();
    expect(H.relaunch).not.toHaveBeenCalled();
    runTimers();
    await drain();
    expect(H.relaunch).toHaveBeenCalledTimes(1);
  });

  it("下载失败：展示错误并恢复按钮，重试前必须重新 updater_check", async () => {
    let installCount = 0;
    H.invokeCommand.mockImplementation(async (command: string) => {
      if (command === "updater_download_and_install") {
        installCount += 1;
        return installCount === 1 ? { code: 5001, data: null, message: "网络中断" } : ok(null);
      }
      return command === "updater_check" ? ok(UPDATE) : ok(null);
    });
    const controller = makeController(true, false);
    controller.init();
    await controller.runManualCheck();
    doc.emit("click", buttonByKey("立即更新"));
    await drain();
    expect(panel().find((el) => el.textContent.includes("网络中断"))).not.toBeNull();
    const retry = buttonByKey("重试");
    expect(retry.disabled).toBe(false);

    H.invokeCommand.mockClear();
    doc.emit("click", retry);
    await drain();
    const order = H.invokeCommand.mock.calls.map((call) => call[0]);
    expect(order).toEqual(["updater_check", "updater_download_and_install"]);
  });

  it("浏览器预览降级：启动静默、手动演示更新走模拟进度，不调用 IPC / relaunch", async () => {
    const controller = makeController(false, true);
    controller.init();
    runTimers();
    await drain();
    expect(H.invokeCommand).not.toHaveBeenCalled();
    expect(panel().classList.contains("open")).toBe(false);

    await controller.runManualCheck();
    expect(panel().classList.contains("open")).toBe(true);
    expect(panel().find((el) => el.getAttribute("data-i18n") === "发现新版本")).not.toBeNull();
    doc.emit("click", buttonByKey("立即更新"));
    await drain();
    expect(panel().find((el) => el.getAttribute("data-i18n") === "安装完成")).not.toBeNull();
    expect(bar().style.width).toBe("100%");
    expect(H.invokeCommand).not.toHaveBeenCalled();
    expect(H.relaunch).not.toHaveBeenCalled();
  });
});
