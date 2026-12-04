/**
 * 静态守卫：数据刷新的 1s 时钟全应用唯一，且只位于原型桥接层。
 *
 * Vue UI 层（含 useRelayEvents.ts 与 StatusBar.vue 的墙钟）已物理移除，生产入口
 * 是 index.html 的 classic IIFE + prototypeBridge.ts。现存的唯一 1s 定时器在
 * prototypeBridge.ts：复用原型已有的 localStorage 自动落盘 tick，在转发期间
 * 主动拉取状态并同步原型 UI。本测试禁止的是「新增第二个 1s 时钟」。
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const srcRoot = join(repoRoot, "src");

interface TimerSite {
  file: string;
  snippet: string;
}

function collectSourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "__tests__" || entry.name === "node_modules") continue;
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectSourceFiles(fullPath));
    } else if (/\.(ts|vue)$/.test(entry.name)) {
      files.push(fullPath);
    }
  }
  return files;
}

const sourceFiles = collectSourceFiles(srcRoot);
const sourceByFile = new Map<string, string>(
  sourceFiles.map((path) => [
    relative(srcRoot, path).split(sep).join("/"),
    readFileSync(path, "utf8"),
  ]),
);

const oneSecondPattern = /setInterval\s*\([\s\S]{0,800}?,\s*1000\s*\)/g;
const oneSecondSites: TimerSite[] = [];
for (const [file, source] of sourceByFile) {
  for (const match of source.matchAll(oneSecondPattern)) {
    oneSecondSites.push({ file, snippet: match[0] });
  }
}

describe("单时钟守卫（原型桥接层）", () => {
  it("全应用只有一个 1s 定时器，且位于 prototypeBridge.ts", () => {
    expect(oneSecondSites.map((site) => site.file)).toEqual(["prototypeBridge.ts"]);
  });

  it("桥接层复用落盘时钟拉取状态，不新增第二个定时器", () => {
    const bridgeSource = sourceByFile.get("prototypeBridge.ts") ?? "";
    expect(oneSecondSites.filter((site) => site.file === "prototypeBridge.ts")).toHaveLength(1);
    expect(bridgeSource).toContain("persistPrototypeTasks();");
    expect(bridgeSource).toContain("void refreshActivePrototypeStatuses();");
    expect(bridgeSource).toContain("appState.refreshInstanceStatuses()");
    expect(bridgeSource.match(/setInterval\s*\(/g) ?? []).toHaveLength(1);
    // 状态拉取只允许出现在原型桥接层唯一的 tick 中。
    const refreshSites = oneSecondSites.filter((site) =>
      /refresh|list_instances/.test(site.snippet),
    );
    expect(refreshSites.map((site) => site.file).sort()).toEqual(["prototypeBridge.ts"]);
  });

  it("唯一 tick 内完成落盘、状态拉取与图表同步，且不再注册第二个定时器", () => {
    const bridgeSource = sourceByFile.get("prototypeBridge.ts") ?? "";
    const tickStart = bridgeSource.indexOf("window.setInterval(");
    // 跳过开头自身的 `window.setInterval(`，检查回调体内没有嵌套第二个定时器。
    const tickBody = bridgeSource.slice(tickStart + "window.setInterval(".length, tickStart + 800);
    expect(tickBody).toContain("persistPrototypeTasks();");
    expect(tickBody).toContain("void refreshActivePrototypeStatuses();");
    expect(tickBody).toContain("syncPrototypeCharts(task)");
    expect(tickBody).not.toContain("setInterval(");
  });
});
