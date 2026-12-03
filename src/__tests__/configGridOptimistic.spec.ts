/**
 * 回归用例：index.html 的 configGridClick WIRED 分支必须在 perform 完成前
 * 立即乐观更新三态并 renderAll，失败时回滚到点击前的值。
 * 直接原文执行 WIRED 区域，不改动冻结原型文件。
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

interface ToastCall {
  msg: string;
  err: boolean;
}

interface TaskLike {
  id: string;
  name: string;
  mode: string;
  platformIp: string;
  platformPort: number;
  localPort: number;
  platformUp: boolean;
  terminalListening: boolean;
  terminalUp: boolean;
  running: boolean;
  startedAt: number;
  stoppedMs: number;
  [key: string]: unknown;
}

function makeTask(patch: Partial<TaskLike> = {}): TaskLike {
  return {
    id: "wired-1",
    name: "即时反馈任务",
    mode: "TCP",
    platformIp: "10.0.0.1",
    platformPort: 9000,
    localPort: 9100,
    platformUp: false,
    terminalListening: false,
    terminalUp: false,
    running: false,
    startedAt: 0,
    stoppedMs: 0,
    events: [],
    history: [],
    ...patch,
  };
}

function wiredBody(): string {
  const html = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
  const begin = "/* __USOPP_WIRED_BEGIN__ configGridClick */";
  const end = "/* __USOPP_WIRED_END__ configGridClick */";
  const start = html.indexOf(begin);
  const stop = html.indexOf(end);
  expect(start, "configGridClick begin 锚点缺失").toBeGreaterThan(-1);
  expect(stop, "configGridClick end 锚点缺失").toBeGreaterThan(start);
  return html.slice(start + begin.length, stop).replace(/\}\);\s*$/, "");
}

interface Harness {
  fire(action: string): void;
  renderAll: ReturnType<typeof vi.fn>;
  toasts: ToastCall[];
  perform: ReturnType<typeof vi.fn>;
}

function makeHarness(
  task: TaskLike,
  performImpl: (...args: unknown[]) => Promise<{ ok: boolean; message: string }>,
): Harness {
  const body = wiredBody();
  const renderAll = vi.fn();
  const toasts: ToastCall[] = [];
  const perform = vi.fn(performImpl);
  const noop = () => {};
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
    {
      target: {
        closest: (sel: string) => (sel === "[data-action]" ? { dataset: { action: "" } } : null),
      },
    },
    () => task,
    (msg: string, err?: boolean) => toasts.push({ msg, err: !!err }),
    { __usopp: { isWired: () => true, perform } },
    noop,
    noop,
    renderAll,
    noop,
    noop,
    () => ({ checked: false }),
  );
  return {
    fire(action: string) {
      const button = { dataset: { action } };
      fn(
        { target: { closest: (sel: string) => (sel === "[data-action]" ? button : null) } },
        () => task,
        (msg: string, err?: boolean) => toasts.push({ msg, err: !!err }),
        { __usopp: { isWired: () => true, perform } },
        noop,
        noop,
        renderAll,
        noop,
        noop,
        () => ({ checked: false }),
      );
    },
    renderAll,
    toasts,
    perform,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("configGridClick WIRED 三态即时反馈", () => {
  it("listen 点击后立即显示「停止监听 + 等待终端接入」，成功后保持", async () => {
    const task = makeTask();
    const gate = deferred<{ ok: boolean; message: string }>();
    const h = makeHarness(task, () => gate.promise);

    h.fire("listen");

    expect(task.terminalListening).toBe(true);
    expect(task.terminalUp).toBe(false);
    expect(h.renderAll).toHaveBeenCalled();
    expect(h.perform).toHaveBeenCalledWith(task, "listen");

    gate.resolve({ ok: true, message: "" });
    await vi.waitFor(() => expect(h.toasts).toHaveLength(1));
    expect(h.toasts[0]).toEqual({ msg: "已开始监听，等待终端接入", err: false });
  });

  it("stoplisten 点击后立即回「开始监听 + 未开启监听」", async () => {
    const task = makeTask({ terminalListening: true, terminalUp: true });
    const gate = deferred<{ ok: boolean; message: string }>();
    const h = makeHarness(task, () => gate.promise);

    h.fire("stoplisten");

    expect(task.terminalListening).toBe(false);
    expect(task.terminalUp).toBe(false);
    expect(h.renderAll).toHaveBeenCalled();

    gate.resolve({ ok: true, message: "" });
    await vi.waitFor(() => expect(h.toasts).toHaveLength(1));
    expect(h.toasts[0]).toEqual({ msg: "已停止监听", err: true });
  });

  it("listen 失败时回滚点击前的值并 renderAll", async () => {
    const task = makeTask();
    const gate = deferred<{ ok: boolean; message: string }>();
    const h = makeHarness(task, () => gate.promise);
    const rendersBefore = h.renderAll.mock.calls.length;

    h.fire("listen");
    expect(task.terminalListening).toBe(true);
    gate.resolve({ ok: false, message: "后端拒绝监听" });
    await vi.waitFor(() => expect(h.toasts).toHaveLength(1));

    expect(task.terminalListening).toBe(false);
    expect(task.terminalUp).toBe(false);
    expect(h.renderAll.mock.calls.length).toBeGreaterThan(rendersBefore);
    expect(h.toasts[0]).toEqual({ msg: "后端拒绝监听", err: true });
  });

  it("stoplisten 失败时回滚到点击前的监听中状态", async () => {
    const task = makeTask({ terminalListening: true, terminalUp: true });
    const gate = deferred<{ ok: boolean; message: string }>();
    const h = makeHarness(task, () => gate.promise);

    h.fire("stoplisten");
    expect(task.terminalListening).toBe(false);
    expect(task.terminalUp).toBe(false);
    gate.resolve({ ok: false, message: "后端拒绝停止" });
    await vi.waitFor(() => expect(h.toasts).toHaveLength(1));

    expect(task.terminalListening).toBe(true);
    expect(task.terminalUp).toBe(true);
    expect(h.toasts[0]).toEqual({ msg: "后端拒绝停止", err: true });
  });

  it("connect/disconnect 也即时更新 platformUp 并在失败时回滚", async () => {
    const task = makeTask();
    const gate1 = deferred<{ ok: boolean; message: string }>();
    const h1 = makeHarness(task, () => gate1.promise);
    h1.fire("connect");
    expect(task.platformUp).toBe(true);
    gate1.resolve({ ok: false, message: "连接失败" });
    await vi.waitFor(() => expect(h1.toasts).toHaveLength(1));
    expect(task.platformUp).toBe(false);

    const connected = makeTask({ platformUp: true });
    const gate2 = deferred<{ ok: boolean; message: string }>();
    const h2 = makeHarness(connected, () => gate2.promise);
    h2.fire("disconnect");
    expect(connected.platformUp).toBe(false);
    gate2.resolve({ ok: false, message: "断开失败" });
    await vi.waitFor(() => expect(h2.toasts).toHaveLength(1));
    expect(connected.platformUp).toBe(true);
  });
});
