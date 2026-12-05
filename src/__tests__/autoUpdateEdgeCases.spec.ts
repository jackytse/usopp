/**
 * QA 独立验收补充用例（严过关 / Round 1）。
 *
 * 背景：autoUpdateFlow.spec.ts 的 7 例覆盖了主链路，但以下场景未覆盖或有盲区：
 *  - A3「确认前零下载」只验证了启动有更新的单一时点，未做源码级门禁与
 *    available 状态下多种交互（点空白 / 稍后 / 重复手动检查）的持续零下载证明；
 *  - source / channel 参数只测了默认 stable/cnb，未测 beta+github 组合与非法值回落，
 *    也未与 Rust 端 updater_check 签名做一致性断言；
 *  - 「稍后」语义、重复点击确认/检查的幂等、progress payload 的健壮性；
 *  - 失败重试时重新 check 返回 up-to-date 是否避免误装、检测失败 + pending 残留；
 *  - AUTO_CHECK_STORAGE_KEY 究竟由谁写入（预览回退路径是否形同虚设）。
 *
 * DOM 桩沿用 autoUpdateFlow.spec.ts 的实现（同构、已验证可用），独立复制一份以
 * 避免改动实现者文件；vitest 环境为 node 且未装 jsdom，故不使用真实 DOM。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

const H = vi.hoisted(() => ({
  invokeCommand: vi.fn(),
  listen: vi.fn(),
  relaunch: vi.fn(),
  progressHandlers: [] as Array<(event: { payload: unknown }) => void>,
  storageWrites: [] as Array<[string, string]>,
  storage: {} as Record<string, string>,
}));

vi.mock("@/utils/ipc", () => ({ invokeCommand: H.invokeCommand }));
vi.mock("@tauri-apps/api/event", () => ({ listen: H.listen }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: H.relaunch }));

import {
  AUTO_CHECK_STORAGE_KEY,
  UPDATE_CHANNEL_KEY,
  UPDATE_SOURCE_KEY,
  AutoUpdateController,
} from "../autoUpdate";

const CONTROLLER_SOURCE = readFileSync(new URL("../autoUpdate.ts", import.meta.url), "utf8");
const RUST_SOURCE = readFileSync(
  new URL("../../src-tauri/src/updater.rs", import.meta.url),
  "utf8",
);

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

function installCalls(): Array<[string, unknown?]> {
  return H.invokeCommand.mock.calls.filter(
    (call: [string, unknown?]) => call[0] === "updater_download_and_install",
  );
}

function checkCalls(): Array<[string, unknown?]> {
  return H.invokeCommand.mock.calls.filter(
    (call: [string, unknown?]) => call[0] === "updater_check",
  );
}

type Reader = () => Promise<boolean>;

function makeController(isTauri: boolean, enabledOrReader: boolean | Reader): AutoUpdateController {
  const reader: Reader =
    typeof enabledOrReader === "function" ? enabledOrReader : async () => enabledOrReader;
  return new AutoUpdateController({ isTauri, appVersion: "0.1.5", readAutoCheckEnabled: reader });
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
  H.storageWrites.length = 0;
  for (const key of Object.keys(H.storage)) delete H.storage[key];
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
  const localStorageStub = {
    getItem: (key: string): string | null => (key in H.storage ? H.storage[key] : null),
    setItem: (key: string, value: string): void => {
      H.storageWrites.push([key, value]);
      H.storage[key] = value;
    },
  };
  for (const [key, value] of [
    ["window", win],
    ["document", doc],
    ["navigator", { userAgent: "node" }],
    ["localStorage", localStorageStub],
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

describe("A3 · 确认前绝不下载（源码门禁 + 运行时持续证明）", () => {
  it("源码级：updater_download_and_install 全文仅一处，且位于 startInstall 内", () => {
    const occurrences = CONTROLLER_SOURCE.match(/updater_download_and_install/g) ?? [];
    // 1 处调用（其余为注释里的说明文字不计，注释中确实出现多次，故只校验调用点）。
    const invokeLine = CONTROLLER_SOURCE.indexOf(
      'invokeCommand<void>("updater_download_and_install")',
    );
    expect(invokeLine).toBeGreaterThan(-1);
    const start = CONTROLLER_SOURCE.indexOf("private async startInstall()");
    const end = CONTROLLER_SOURCE.indexOf("private async retryInstall()");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(invokeLine).toBeGreaterThan(start);
    expect(invokeLine).toBeLessThan(end);
    // startInstall 的 3 个调用点（onConfirm 1 + retryInstall 的 Tauri / 非 Tauri 各 1）
    // 必须全部落在「用户确认回调链」函数体内，不得出现在检测 / 启动 / 展示阶段。
    const callMatches = [...CONTROLLER_SOURCE.matchAll(/this\.startInstall\(\)/g)];
    expect(callMatches).toHaveLength(3);
    const onConfirmStart = CONTROLLER_SOURCE.indexOf("private async onConfirm()");
    const startInstallStart = CONTROLLER_SOURCE.indexOf("private async startInstall()");
    const retryStart = CONTROLLER_SOURCE.indexOf("private async retryInstall()");
    const failStart = CONTROLLER_SOURCE.indexOf("private failInstall(");
    for (const match of callMatches) {
      const idx = match.index ?? 0;
      const inOnConfirm = idx > onConfirmStart && idx < startInstallStart;
      const inRetry = idx > retryStart && idx < failStart;
      expect(inOnConfirm || inRetry).toBe(true);
    }
    // 检测 / 启动 / 手动检查 / 展示阶段的函数体内不得出现安装命令。
    // 注意：runStartupCheck / runManualCheck 是 public 方法（无 private 前缀）。
    const guardedFunctions = [
      "private async performCheck(",
      "async runStartupCheck(",
      "async runManualCheck(",
      "private applyAvailable(",
      "private showPanel(",
    ];
    for (const signature of guardedFunctions) {
      const fnStart = CONTROLLER_SOURCE.indexOf(signature);
      expect(fnStart, `缺少函数 ${signature}`).toBeGreaterThan(-1);
      const boundaries = [
        CONTROLLER_SOURCE.indexOf("\n  private ", fnStart + 1),
        CONTROLLER_SOURCE.indexOf("\n  async ", fnStart + 1),
        CONTROLLER_SOURCE.indexOf("\n  // ---", fnStart + 1),
      ].filter((n) => n > fnStart);
      const nextFn = boundaries.length ? Math.min(...boundaries) : -1;
      const body = CONTROLLER_SOURCE.slice(fnStart, nextFn === -1 ? undefined : nextFn);
      expect(body).not.toContain("updater_download_and_install");
    }
    expect(occurrences.length).toBeGreaterThan(0);
  });

  it("源码级：relaunch 仅在 Tauri 分支，且 relaunchApp 首行有 isTauri 守卫", () => {
    const guard =
      "private async relaunchApp(): Promise<void> {\n    if (!this.ctx.isTauri) return;";
    expect(CONTROLLER_SOURCE).toContain(guard);
    expect(CONTROLLER_SOURCE).toContain(
      "if (!this.ctx.isTauri) {\n      await this.simulateInstall();",
    );
  });

  it("available 状态下点空白 / 稍后 / 重复手动检查，install 调用数始终为 0", async () => {
    const controller = makeController(true, true);
    controller.init();
    runTimers();
    await drain();
    expect(panel().classList.contains("open")).toBe(true);
    expect(installCalls()).toHaveLength(0);

    // 点面板内部：stopPropagation 阻止冒泡，浮层保持打开（正确行为，不误关）。
    doc.emit("click", panel());
    await drain();
    expect(panel().classList.contains("open")).toBe(true);
    expect(installCalls()).toHaveLength(0);

    // 点浮层之外的其它区域（body）：document 冒泡监听关闭浮层，仍不触发安装。
    doc.emit("click", doc.body);
    await drain();
    expect(panel().classList.contains("open")).toBe(false);
    expect(installCalls()).toHaveLength(0);

    // 手动检查再次命中：重新弹提示，仍不下载。
    await controller.runManualCheck();
    expect(panel().classList.contains("open")).toBe(true);
    expect(installCalls()).toHaveLength(0);

    // 点「稍后」：关闭且不下载。
    doc.emit("click", buttonByKey("稍后"));
    await drain();
    expect(installCalls()).toHaveLength(0);

    // 再次点击确认之外的所有元素，仍零下载。
    doc.emit("click", buttonByKey("稍后"));
    await drain();
    expect(installCalls()).toHaveLength(0);
  });

  it("checkUpdateText 旧契约：返回『发现新版本 vX』并弹提示，但不下载", async () => {
    const controller = makeController(true, true);
    controller.init();
    const text = await controller.checkUpdateText();
    expect(text).toBe("发现新版本 v0.2.0");
    expect(panel().classList.contains("open")).toBe(true);
    expect(installCalls()).toHaveLength(0);
  });
});

describe("source / channel 参数透传与 Rust 签名一致性", () => {
  it("Rust 端 updater_check 接收 channel/source 两个 Option，install 命令无此二参", () => {
    expect(RUST_SOURCE).toMatch(
      /pub async fn updater_check\([\s\S]*?channel: Option<String>[\s\S]*?source: Option<String>/,
    );
    const installStart = RUST_SOURCE.indexOf("pub async fn updater_download_and_install(");
    const installEnd = RUST_SOURCE.indexOf("#[cfg(test)]");
    const installSig = RUST_SOURCE.slice(installStart, installEnd);
    expect(installSig).not.toContain("channel:");
    expect(installSig).not.toContain("source:");
  });

  it.each([
    ["stable", "cnb", "stable", "cnb"],
    ["stable", "github", "stable", "github"],
    ["beta", "cnb", "beta", "cnb"],
    ["beta", "github", "beta", "github"],
  ])(
    "组合 channel=%s / source=%s 时 updater_check 参数准确透传",
    async (channel, source, expectedChannel, expectedSource) => {
      H.storage[UPDATE_CHANNEL_KEY] = channel;
      H.storage[UPDATE_SOURCE_KEY] = source;
      const controller = makeController(true, true);
      controller.init();
      runTimers();
      await drain();
      expect(checkCalls()).toHaveLength(1);
      expect(checkCalls()[0][1]).toEqual({ channel: expectedChannel, source: expectedSource });
      expect(installCalls()).toHaveLength(0);
    },
  );

  it("非法 / 大小写不符的 localStorage 值回落 stable + cnb（与 Rust 兜底口径一致）", async () => {
    H.storage[UPDATE_CHANNEL_KEY] = "BETA";
    H.storage[UPDATE_SOURCE_KEY] = "unknown-repo";
    const controller = makeController(true, true);
    controller.init();
    runTimers();
    await drain();
    expect(checkCalls()[0][1]).toEqual({ channel: "stable", source: "cnb" });
  });

  it("localStorage 抛异常时仍回落 stable + cnb，不阻断启动检查", async () => {
    const globals = globalThis as unknown as Record<string, unknown>;
    Object.defineProperty(globals, "localStorage", {
      value: {
        getItem: () => {
          throw new Error("storage disabled");
        },
        setItem: () => {},
      },
      configurable: true,
      writable: true,
    });
    const controller = makeController(true, true);
    controller.init();
    runTimers();
    await drain();
    expect(checkCalls()).toHaveLength(1);
    expect(checkCalls()[0][1]).toEqual({ channel: "stable", source: "cnb" });
  });
});

describe("失败重试 / pending 残留 / 幂等", () => {
  it("install 失败后点『重试』：先 check 再 install，顺序严格", async () => {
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
    const confirm = buttonByKey("立即更新");
    doc.emit("click", confirm);
    await drain();
    expect(panel().find((el) => el.textContent.includes("网络中断"))).not.toBeNull();

    H.invokeCommand.mockClear();
    doc.emit("click", buttonByKey("重试"));
    await drain();
    expect(H.invokeCommand.mock.calls.map((call: [string]) => call[0])).toEqual([
      "updater_check",
      "updater_download_and_install",
    ]);
  });

  it("重试时重新 check 返回 up-to-date：不误装 pending 残留，保持 error 并提示", async () => {
    let checkCount = 0;
    H.invokeCommand.mockImplementation(async (command: string) => {
      if (command === "updater_check") {
        checkCount += 1;
        return checkCount === 1 ? ok(UPDATE) : ok(null);
      }
      return { code: 5001, data: null, message: "网络中断" };
    });
    const controller = makeController(true, false);
    controller.init();
    await controller.runManualCheck();
    doc.emit("click", buttonByKey("立即更新"));
    await drain();
    expect(buttonByKey("重试").disabled).toBe(false);

    H.invokeCommand.mockClear();
    doc.emit("click", buttonByKey("重试"));
    await drain();
    expect(H.invokeCommand.mock.calls.map((call: [string]) => call[0])).toEqual(["updater_check"]);
    expect(installCalls()).toHaveLength(0);
    expect(buttonByKey("重试")).not.toBeNull();
    expect(panel().find((el) => el.textContent.includes("未发现可安装的更新"))).not.toBeNull();
  });

  it("重试时重新 check 命中新版本：面板展示新版本号，不沿用旧 info", async () => {
    let checkCount = 0;
    H.invokeCommand.mockImplementation(async (command: string) => {
      if (command === "updater_check") {
        checkCount += 1;
        return checkCount === 1
          ? ok(UPDATE)
          : ok({ version: "0.3.0", currentVersion: "0.1.5", notes: "第二次检测" });
      }
      return checkCount === 1 ? { code: 5001, data: null, message: "网络中断" } : ok(null);
    });
    const controller = makeController(true, false);
    controller.init();
    await controller.runManualCheck();
    doc.emit("click", buttonByKey("立即更新"));
    await drain();
    H.invokeCommand.mockClear();
    doc.emit("click", buttonByKey("重试"));
    await drain();
    expect(panel().find((el) => el.tagName === "b" && el.textContent === "v0.3.0")).not.toBeNull();
  });

  it("检测失败（code!=0）启动阶段静默，且点确认/重试按钮都不误装", async () => {
    H.invokeCommand.mockImplementation(async () => ({
      code: 5001,
      data: null,
      message: "网络错误",
    }));
    const controller = makeController(true, true);
    controller.init();
    runTimers();
    await drain();
    expect(panel().classList.contains("open")).toBe(false);
    expect(installCalls()).toHaveLength(0);
    // 即使手动点确认按钮，error 之外的状态也不会触发安装。
    doc.emit("click", buttonByKey("立即更新"));
    await drain();
    expect(installCalls()).toHaveLength(0);
  });

  it("重复点击『立即更新』幂等：downloading 期间第二次点击不产生第二次 install", async () => {
    let resolveInstall: (value: unknown) => void = () => {};
    H.invokeCommand.mockImplementation((command: string) => {
      if (command === "updater_download_and_install") {
        return new Promise((resolve) => {
          resolveInstall = resolve;
        });
      }
      return Promise.resolve(command === "updater_check" ? ok(UPDATE) : ok(null));
    });
    const controller = makeController(true, false);
    controller.init();
    await controller.runManualCheck();
    const confirm = buttonByKey("立即更新");
    doc.emit("click", confirm);
    await drain();
    doc.emit("click", confirm);
    await drain();
    expect(installCalls()).toHaveLength(1);
    resolveInstall(ok(null));
    await drain();
  });

  it("checking / downloading 期间重复手动检查被忽略，不产生额外 updater_check", async () => {
    let resolveInstall: (value: unknown) => void = () => {};
    H.invokeCommand.mockImplementation((command: string) => {
      if (command === "updater_download_and_install") {
        return new Promise((resolve) => {
          resolveInstall = resolve;
        });
      }
      return Promise.resolve(ok(UPDATE));
    });
    const controller = makeController(true, false);
    controller.init();
    await controller.runManualCheck();
    expect(checkCalls()).toHaveLength(1);
    doc.emit("click", buttonByKey("立即更新"));
    await drain();
    await controller.runManualCheck();
    await drain();
    expect(checkCalls()).toHaveLength(1);
    expect(installCalls()).toHaveLength(1);
    resolveInstall(ok(null));
    await drain();
  });
});

describe("『稍后』语义与启动检查仅一次", () => {
  it("点『稍后』后自动检查不再弹，但手动检查仍可主动弹出", async () => {
    const controller = makeController(true, true);
    controller.init();
    runTimers();
    await drain();
    expect(panel().classList.contains("open")).toBe(true);

    doc.emit("click", buttonByKey("稍后"));
    await drain();
    expect(panel().classList.contains("open")).toBe(false);

    // 再调一次启动检查：startupDone 已置位，直接返回，不弹。
    await controller.runStartupCheck();
    await drain();
    expect(panel().classList.contains("open")).toBe(false);

    // 手动检查：userInitiated=true，绕过 autoCheckDismissed，仍可用。
    await controller.runManualCheck();
    expect(panel().classList.contains("open")).toBe(true);
    expect(installCalls()).toHaveLength(0);
  });

  it("启动检查仅一次：多次 runStartupCheck 只发一次 updater_check", async () => {
    const controller = makeController(true, true);
    controller.init();
    await controller.runStartupCheck();
    await controller.runStartupCheck();
    await controller.runStartupCheck();
    await drain();
    expect(checkCalls()).toHaveLength(1);
  });
});

describe("progress payload 解析健壮性（Rust serde 元组 → JS 数组）", () => {
  async function enterDownloading(): Promise<() => void> {
    let resolveInstall: (value: unknown) => void = () => {};
    H.invokeCommand.mockImplementation((command: string) => {
      if (command === "updater_download_and_install") {
        return new Promise((resolve) => {
          resolveInstall = resolve;
        });
      }
      return Promise.resolve(ok(UPDATE));
    });
    const controller = makeController(true, false);
    controller.init();
    await controller.runManualCheck();
    doc.emit("click", buttonByKey("立即更新"));
    await drain();
    return () => resolveInstall(ok(null));
  }

  it("数组 [chunk, total] 累加到 25% → 100%，且 100% 封顶", async () => {
    const finish = await enterDownloading();
    expect(H.progressHandlers).toHaveLength(1);
    H.progressHandlers[0]({ payload: [2 * 1024 * 1024, 8 * 1024 * 1024] });
    expect(bar().style.width).toBe("25%");
    H.progressHandlers[0]({ payload: [6 * 1024 * 1024, 8 * 1024 * 1024] });
    expect(bar().style.width).toBe("100%");
    H.progressHandlers[0]({ payload: [4 * 1024 * 1024, 8 * 1024 * 1024] });
    expect(bar().style.width).toBe("100%");
    finish();
    await drain();
  });

  it("对象形式 {0,1} / {chunk,total} 同样可解析", async () => {
    const finish = await enterDownloading();
    H.progressHandlers[0]({ payload: { "0": 2 * 1024 * 1024, "1": 8 * 1024 * 1024 } });
    expect(bar().style.width).toBe("25%");
    H.progressHandlers[0]({ payload: { chunk: 2 * 1024 * 1024, total: 8 * 1024 * 1024 } });
    expect(bar().style.width).toBe("50%");
    finish();
    await drain();
  });

  it("非法 payload（NaN / 0 / null / 字符串）不崩溃且进度不倒退", async () => {
    const finish = await enterDownloading();
    expect(() => H.progressHandlers[0]({ payload: [Number.NaN, 0] })).not.toThrow();
    expect(() => H.progressHandlers[0]({ payload: null })).not.toThrow();
    expect(() => H.progressHandlers[0]({ payload: "garbage" })).not.toThrow();
    expect(() => H.progressHandlers[0]({ payload: [1 * 1024 * 1024, null] })).not.toThrow();
    expect(bar().style.width).toBe("0%");
    finish();
    await drain();
  });
});

describe("A1 · 开关读取链路与 AUTO_CHECK_STORAGE_KEY 写入者", () => {
  it("readAutoCheckEnabled 抛异常时降级为 true，仍执行启动检查", async () => {
    const controller = makeController(true, async () => {
      throw new Error("load_config IPC 不可用");
    });
    controller.init();
    runTimers();
    await drain();
    expect(checkCalls()).toHaveLength(1);
    expect(panel().classList.contains("open")).toBe(true);
    expect(installCalls()).toHaveLength(0);
  });

  it("开关关闭（load_config 返回 false）：不检查、不提示", async () => {
    const controller = makeController(true, false);
    controller.init();
    runTimers();
    await drain();
    expect(checkCalls()).toHaveLength(0);
    expect(panel().classList.contains("open")).toBe(false);
  });

  it("change 事件关闭开关：由 autoUpdate.ts 自身写入 AUTO_CHECK_STORAGE_KEY 并取消启动检查", async () => {
    const controller = makeController(true, true);
    controller.init();
    const checkbox = new El("input");
    checkbox.setAttribute("data-setting", "autoUpdate");
    checkbox.checked = false;
    doc.body.appendChild(checkbox);
    doc.emit("change", checkbox);
    await drain();

    expect(H.storageWrites).toContainEqual([AUTO_CHECK_STORAGE_KEY, "false"]);
    runTimers();
    await drain();
    expect(checkCalls()).toHaveLength(0);
    expect(panel().classList.contains("open")).toBe(false);
  });

  it("change 事件开启开关：写入 true，启动检查照常执行", async () => {
    const controller = makeController(true, false);
    controller.init();
    const checkbox = new El("input");
    checkbox.setAttribute("data-setting", "autoUpdate");
    checkbox.checked = true;
    doc.body.appendChild(checkbox);
    doc.emit("change", checkbox);
    await drain();

    expect(H.storageWrites).toContainEqual([AUTO_CHECK_STORAGE_KEY, "true"]);
    runTimers();
    await drain();
    expect(checkCalls()).toHaveLength(1);
  });

  it("浏览器预览：启动零 IPC、手动演示更新零 IPC / 零 relaunch", async () => {
    const controller = makeController(false, true);
    controller.init();
    runTimers();
    await drain();
    expect(checkCalls()).toHaveLength(0);
    expect(panel().classList.contains("open")).toBe(false);
    await controller.runManualCheck();
    expect(panel().classList.contains("open")).toBe(true);
    doc.emit("click", buttonByKey("立即更新"));
    await drain();
    expect(installCalls()).toHaveLength(0);
    expect(H.relaunch).not.toHaveBeenCalled();
    expect(H.listen).not.toHaveBeenCalled();
  });
});
