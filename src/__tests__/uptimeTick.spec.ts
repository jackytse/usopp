/**
 * 回归：概览「运行时间」必须每秒重算。
 *
 * index.html 经典的 1s 时钟原先只更新 #barClock（和已移除的刷新提示），
 * 不调用 renderOverview()，因此 running 任务的 up = now() - startedAt
 * 只在事件/交互触发 renderAll() 时才更新。本用例原样抽取 index.html 中的
 * renderOverview / fmtUptime / 1s 定时器代码，用可控时钟驱动，断言运行时间
 * 文本随时间前进；缺少 renderOverview() 调用时用例必然失败。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

const ENTRY_PATH = fileURLToPath(new URL("../../index.html", import.meta.url));
const FROZEN_PATH = fileURLToPath(
  new URL("../../docs/prototype/usopp-layout-prototype.html", import.meta.url),
);

interface DomStub {
  textContent: string;
  innerHTML: string;
  disabled: boolean;
  style: Record<string, string>;
  classList: { add: () => void; remove: () => void; toggle: () => void };
}

interface TaskStub {
  id: string;
  name: string;
  mode: string;
  platformIp: string;
  platformPort: number;
  localPort: number;
  terminalIp: string;
  terminalPort: number;
  platformUrl: string;
  running: boolean;
  startedAt: number;
  stoppedMs: number;
  forward: boolean;
  hex: boolean;
  limit: number;
  events: unknown[];
  platformUp: boolean;
  terminalListening: boolean;
  terminalUp: boolean;
}

function makeDomStub(): DomStub {
  return {
    textContent: "",
    innerHTML: "",
    disabled: false,
    style: {},
    classList: { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() },
  };
}

function sliceBlock(html: string, start: string, end: string): string {
  const from = html.indexOf(start);
  if (from < 0) throw new Error(`缺少代码起点：${start.slice(0, 40)}`);
  const to = html.indexOf(end, from + start.length);
  if (to < 0) throw new Error(`缺少代码终点：${end.slice(0, 40)}`);
  return html.slice(from, to + end.length);
}

function fmtUptimeSource(html: string): string {
  return sliceBlock(html, "  const fmtUptime = (ms) => {\n", "\n  };");
}

function renderOverviewSource(html: string): string {
  return sliceBlock(html, "  function renderOverview() {\n", "\n  }");
}

function clockTickSource(html: string): string {
  const clockLine = "    $('#barClock').textContent = fmtTime(now()).slice(11);\n";
  const at = html.indexOf(clockLine);
  if (at < 0) throw new Error("未找到 1s barClock 定时器");
  const from = html.lastIndexOf("  setInterval(() => {\n", at);
  const end = "\n  }, 1000);";
  const to = html.indexOf(end, at);
  if (from < 0 || to < 0) throw new Error("未找到完整的 1s 定时器边界");
  return html.slice(from, to + end.length);
}

function uptimeOf(statRowHtml: string): string | null {
  return statRowHtml.match(/<div class="value">([^<]*)<\/div>/)?.[1] ?? null;
}

interface Harness {
  task: TaskStub;
  $: (selector: string) => DomStub;
  now: () => number;
  setTime: (value: number) => void;
  renderOverview: () => void;
}

/** 用可控时钟与原型的真实 renderOverview 建立隔离执行环境。 */
function loadOverview(html: string): Harness {
  const elements = new Map<string, DomStub>();
  const $ = (selector: string): DomStub => {
    let element = elements.get(selector);
    if (!element) {
      element = makeDomStub();
      elements.set(selector, element);
    }
    return element;
  };
  const task: TaskStub = {
    id: "t1",
    name: "运行时间回归任务",
    mode: "TCP",
    platformIp: "10.0.0.1",
    platformPort: 9000,
    localPort: 9100,
    terminalIp: "127.0.0.1",
    terminalPort: 9200,
    platformUrl: "",
    running: true,
    startedAt: 1000,
    stoppedMs: 0,
    forward: true,
    hex: false,
    limit: 0,
    events: [],
    platformUp: true,
    terminalListening: true,
    terminalUp: true,
  };
  let currentTime = 2000;
  const now = (): number => currentTime;
  const pad = (value: number, width = 2): string => String(value).padStart(width, "0");
  const fmtTime = (ms: number): string => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
  const fmtBytes = (): string => "0 B";
  const bytesOf = (): number => 0;
  const connCount = (): number => 2;
  const subView = "stats";
  const renderDetail = vi.fn();
  const renderCharts = vi.fn();
  const icon = (name: string): string => `<svg>${name}</svg>`;
  const esc = (value: unknown): string => String(value);
  // 兼容未修复版本：旧代码仍会调用它，但不影响运行时间断言。
  const renderAutoRefreshHint = vi.fn();

  const factory = new Function(
    "$",
    "active",
    "now",
    "pad",
    "fmtTime",
    "fmtBytes",
    "bytesOf",
    "connCount",
    "renderDetail",
    "renderCharts",
    "subView",
    "icon",
    "esc",
    "renderAutoRefreshHint",
    `${fmtUptimeSource(html)}\n${renderOverviewSource(html)}\nreturn renderOverview;`,
  ) as (
    $: (selector: string) => DomStub,
    active: () => TaskStub,
    now: () => number,
    pad: (value: number, width?: number) => string,
    fmtTime: (ms: number) => string,
    fmtBytes: () => string,
    bytesOf: () => number,
    connCount: () => number,
    renderDetail: () => void,
    renderCharts: () => void,
    subView: string,
    icon: (name: string) => string,
    esc: (value: unknown) => string,
    renderAutoRefreshHint: (running: boolean) => void,
  ) => () => void;

  const renderOverview = factory(
    $,
    () => task,
    now,
    pad,
    fmtTime,
    fmtBytes,
    bytesOf,
    connCount,
    renderDetail,
    renderCharts,
    subView,
    icon,
    esc,
    renderAutoRefreshHint,
  );
  return {
    task,
    $,
    now,
    setTime: (value: number) => {
      currentTime = value;
    },
    renderOverview,
  };
}

function mountClock(
  html: string,
  harness: Harness,
): { tick: () => void; renderOverview: ReturnType<typeof vi.fn> } {
  let tick: (() => void) | undefined;
  const setInterval = vi.fn((fn: () => void, delay: number) => {
    if (delay !== 1000) throw new Error(`意外的定时间隔：${delay}`);
    tick = fn;
    return 1;
  });
  const renderOverview = vi.fn(harness.renderOverview);
  const renderAutoRefreshHint = vi.fn();
  const factory = new Function(
    "$",
    "visibleTasks",
    "activeId",
    "renderOverview",
    "now",
    "fmtTime",
    "renderAutoRefreshHint",
    "setInterval",
    `return ${clockTickSource(html)};`,
  ) as (
    $: (selector: string) => DomStub,
    visibleTasks: () => TaskStub[],
    activeId: string,
    renderOverview: () => void,
    now: () => number,
    fmtTime: (ms: number) => string,
    renderAutoRefreshHint: (running: boolean) => void,
    setInterval: (fn: () => void, delay: number) => number,
  ) => void;
  factory(
    harness.$,
    () => [harness.task],
    harness.task.id,
    renderOverview,
    harness.now,
    (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " "),
    renderAutoRefreshHint,
    setInterval,
  );
  expect(setInterval).toHaveBeenCalledTimes(1);
  if (!tick) throw new Error("未捕获 1s 定时器回调");
  return { tick, renderOverview };
}

describe("概览运行时间随 1s 时钟刷新", () => {
  it("运行中任务每 tick 重绘概览，运行时间从 1 s 变为 2 s", () => {
    const entry = readFileSync(ENTRY_PATH, "utf8");
    const frozen = readFileSync(FROZEN_PATH, "utf8");
    // 桌面入口与冻结原型的 1s 定时器必须逐字节一致。
    expect(clockTickSource(entry)).toBe(clockTickSource(frozen));

    const harness = loadOverview(entry);
    harness.renderOverview();
    const statRow = harness.$("#statRow");
    expect(uptimeOf(statRow.innerHTML)).toBe("1 s");

    const { tick, renderOverview } = mountClock(entry, harness);

    harness.setTime(3000);
    tick();

    // 修复前 1s 定时器不调用 renderOverview，此处仍是 1 s。
    expect(uptimeOf(statRow.innerHTML)).toBe("2 s");
    expect(renderOverview).toHaveBeenCalledTimes(1);
    expect(harness.$("#barClock").textContent).toBe("00:00:03");

    harness.setTime(4000);
    tick();
    expect(uptimeOf(statRow.innerHTML)).toBe("3 s");
    expect(renderOverview).toHaveBeenCalledTimes(2);
  });

  it("已停止任务不因 1s 时钟重绘概览，运行时间保持停止时的值", () => {
    const entry = readFileSync(ENTRY_PATH, "utf8");
    const harness = loadOverview(entry);
    harness.task.running = false;
    harness.task.stoppedMs = 5000;
    harness.renderOverview();
    const statRow = harness.$("#statRow");
    const before = statRow.innerHTML;
    expect(uptimeOf(before)).toBe("5 s");

    const { tick, renderOverview } = mountClock(entry, harness);
    harness.setTime(9000);
    tick();

    expect(renderOverview).not.toHaveBeenCalled();
    expect(statRow.innerHTML).toBe(before);
  });
});
