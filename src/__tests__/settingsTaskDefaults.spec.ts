/**
 * 原型新建任务消费默认设置：直接抽取 index.html classic IIFE 的真实函数执行，
 * 显式 opts / 无 bridge 时保持硬编码兜底；同时校验 settingsChange 已收敛。
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const HTML_PATH = new URL("../../index.html", import.meta.url);
const PROTOTYPE_PATH = new URL("../../docs/prototype/usopp-layout-prototype.html", import.meta.url);
const html = readFileSync(HTML_PATH, "utf-8");
const frozenPrototype = readFileSync(PROTOTYPE_PATH, "utf-8");

function slice(from: string, to: string): string {
  const start = html.indexOf(from);
  const end = html.indexOf(to, start + from.length);
  if (start < 0 || end < 0) throw new Error(`原型代码切片缺失：${from}`);
  return html.slice(start, end);
}

interface Defaults {
  forwardDefault: boolean;
  hexDisplayDefault: boolean;
}

type Factory = {
  makeTask: (
    id: string,
    name: string,
    mode: string,
    running: boolean,
    opts: Record<string, unknown>,
  ) => Record<string, unknown>;
  blankTask: () => Record<string, unknown>;
};

function loadFactories(snapshot?: Defaults): Factory {
  const source = slice("  function __usoppDefaults() {", "  const tasks = [");
  const blankSource = slice("  const blankTask = () => {", "  let activeId");
  const fakeWindow = snapshot ? { __usopp: { settings: { snapshot: () => snapshot } } } : {};
  return new Function(
    "window",
    "now",
    "simDataOn",
    "seedEvents",
    "countDataMessages",
    "demoCharts",
    `${source}\n${blankSource}\nreturn { makeTask, blankTask };`,
  )(
    fakeWindow,
    () => 0,
    false,
    () => [],
    () => ({ rr: 0, lr: 0, bytes: 0 }),
    () => ({}),
  ) as Factory;
}

const TEXTS = [
  "本界面可直接操作；生产版本已隐藏模拟数据开关。",
  "选择应用显示语言，切换后立即生效",
  "即时缩放界面，第 2 档为默认",
  "仅记录偏好；TCP/UDP 透明转发不经代理，当前不改变实际链路",
  "当前版本仅记录偏好，断线后请手动重连",
  "浅色 / 深色 / 跟随系统，即时生效",
  "快捷键在当前窗口内生效；输入框/弹窗聚焦时不触发。Windows/Linux 用 Ctrl，macOS 用 ⌘",
  "偏好会保存到本机配置；受平台限制的项目以文字说明为准。",
  "锁屏运行为记录偏好；Windows 下防休眠在转发中保持唤醒",
  "Windows 下转发任务运行时保持唤醒；macOS / Linux 记录偏好不生效",
];

describe("新建任务消费默认设置与原型接线", () => {
  it("bridge 就绪后 makeTask / blankTask 读取 forwardDefault 与 hexDisplayDefault", () => {
    const { makeTask, blankTask } = loadFactories({
      forwardDefault: false,
      hexDisplayDefault: true,
    });
    const task = makeTask("new-1", "新任务", "TCP", false, { events: 0 });
    expect(task.forward).toBe(false);
    expect(task.hex).toBe(true);
    const blank = blankTask();
    expect(blank.forward).toBe(false);
    expect(blank.hex).toBe(true);
  });

  it("显式 opts 与无 bridge 兜底优先，种子任务的硬编码默认不漂移", () => {
    const { makeTask } = loadFactories({ forwardDefault: false, hexDisplayDefault: true });
    const explicit = makeTask("restored", "恢复任务", "TCP", false, {
      forward: true,
      hex: false,
    });
    expect(explicit.forward).toBe(true);
    expect(explicit.hex).toBe(false);

    const preview = loadFactories();
    const seed = preview.makeTask("t1", "现场 A 通道", "TCP", true, { events: 24 });
    expect(seed.forward).toBe(true);
    expect(seed.hex).toBe(false);
  });

  it("settingsChange 只写渲染镜像并调 applySetting，不再批量覆写已有任务", () => {
    const block = slice(
      "/* __USOPP_WIRED_BEGIN__ settingsChange */",
      "/* __USOPP_WIRED_END__ settingsChange */",
    );
    expect(block).toContain("appSettings[key] = value");
    expect(block).toContain("usopp.applySetting(key, value)");
    expect(block).not.toContain("usopp.appState.showSystemEvents");
    expect(block).not.toContain("tasks.forEach((t) => { t.hex = !!value; })");

    const hooks = slice("/* __USOPP_WIRED_BEGIN__ taskPersistenceBootstrap */", "  let subView");
    expect(hooks).toContain("window.__usoppApplySettings = function");
    expect(hooks).toContain("window.__usoppToast = function");
  });

  it("9 组文案在 index.html 与冻结原型中逐字一致", () => {
    for (const text of TEXTS) {
      expect(html).toContain(text);
      expect(frozenPrototype).toContain(text);
    }
    expect(html).not.toContain("本原型界面保持中文演示");
    expect(frozenPrototype).not.toContain("修改后立即生效");
  });
});
