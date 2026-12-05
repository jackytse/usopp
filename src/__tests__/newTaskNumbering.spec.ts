/**
 * 回归用例：生产构建隐藏 8 个预置模拟任务，新建任务的显示序号不能再按
 * 原始 tasks 数组长度计算（否则首个新建任务叫「新任务 9」）。
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const HTML = readFileSync(new URL("../../index.html", import.meta.url), "utf8");

function nextTaskNumberFn(): (visibleTasks: () => Array<{ name?: string }>) => number {
  const begin = "  function nextTaskNumber() {";
  const end = "\n  const blankTask = ";
  const start = HTML.indexOf(begin);
  const stop = HTML.indexOf(end, start);
  expect(start, "nextTaskNumber 函数缺失").toBeGreaterThan(-1);
  expect(stop).toBeGreaterThan(start);
  const body = HTML.slice(start + begin.length, stop).replace(/\}\s*$/, "");
  return new Function("visibleTasks", body) as (
    visibleTasks: () => Array<{ name?: string }>,
  ) => number;
}

function addMenuBody(): string {
  const begin = "/* __USOPP_WIRED_BEGIN__ addMenu */";
  const end = "/* __USOPP_WIRED_END__ addMenu */";
  const start = HTML.indexOf(begin);
  const stop = HTML.indexOf(end, start);
  expect(start, "addMenu 锚点缺失").toBeGreaterThan(-1);
  expect(stop).toBeGreaterThan(start);
  return HTML.slice(start + begin.length, stop);
}

describe("新建任务命名", () => {
  it("release 首个新建任务编号为 1，不受隐藏预置任务影响", () => {
    const nextTaskNumber = nextTaskNumberFn();
    // 生产构建：8 个 isDemo 任务仍在 tasks 数组里，但 visibleTasks() 把它们过滤掉。
    expect(nextTaskNumber(() => [])).toBe(1);
    expect(
      nextTaskNumber(() => [
        { name: "现场 A 通道" },
        { name: "设备上报模拟" },
        { name: "大数据量 · 3000 条" },
      ]),
    ).toBe(1);
  });

  it("已有「新任务 N」时取最大序号 + 1，删除中间项不重名", () => {
    const nextTaskNumber = nextTaskNumberFn();
    expect(
      nextTaskNumber(() => [{ name: "新任务 1" }, { name: "新任务 3" }, { name: "自定义" }]),
    ).toBe(4);
  });

  it("addMenu 用 nextTaskNumber() 命名，id 与默认端口仍按 tasks 数组取值", () => {
    const body = addMenuBody();
    expect(body).toContain("'新任务 ' + nextTaskNumber()");
    expect(body).toContain("'t' + (tasks.length + 1)");
    expect(body).not.toContain("'新任务 ' + (tasks.length + 1)");
  });
});
