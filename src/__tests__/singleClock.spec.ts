/**
 * 静态守卫：概览/数据刷新的 1s 时钟全应用唯一，且禁止组件内轮询。
 *
 * 说明：仓库中另有两处历史 1s 定时器，均与“转发启动后的数据刷新”无关，
 * 且属于不可改动的现有链路，因此作为显式白名单列在这里：
 *  - components/StatusBar.vue：状态栏墙钟显示（仅格式化 Date.now，不采样转发数据）；
 *  - prototypeBridge.ts：原型已有的 localStorage 自动落盘 1s 时钟；桌面端转发期间
 *    复用同一 tick 主动拉取状态并同步原型 UI，允许该时钟内出现状态拉取/渲染调用，
 *    但不允许它再注册第二个定时器。
 * 本测试禁止的是“新增第三个 1s 时钟”或“在组件里直接轮询数据”。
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

const DATA_REFRESH_CALLS = ["sampleConnections(", "tickCharts("];
const isDataRefreshClock = (site: TimerSite): boolean =>
  DATA_REFRESH_CALLS.some((call) => site.snippet.includes(call));
// 组件里手动点「刷新」调用 tickCharts() 是一次性动作，不是轮询；sampleConnections 只允许时钟调用。
const COMPONENT_POLL_CALL = "sampleConnections(";

function componentHasDataPolling(source: string): boolean {
  const start = source.indexOf("setInterval(");
  if (start < 0) return false;
  const nearTimer = source.slice(start, start + 800);
  return DATA_REFRESH_CALLS.some((call) => nearTimer.includes(call));
}

describe("概览刷新单时钟守卫", () => {
  it("数据刷新时钟只有一个，且位于 useRelayEvents.ts", () => {
    const dataClocks = oneSecondSites.filter(isDataRefreshClock);
    expect(dataClocks).toHaveLength(1);
    expect(dataClocks[0]?.file).toBe("composables/useRelayEvents.ts");
  });

  it("没有新增的白名单外 1s 定时器", () => {
    const allowlist = new Set([
      "composables/useRelayEvents.ts", // Vue 侧数据刷新时钟（唯一）
      "components/StatusBar.vue", // 历史墙钟，不采样转发数据
      "prototypeBridge.ts", // 桌面端实际入口：复用落盘时钟主动拉取状态
    ]);
    const unexpected = oneSecondSites.filter((site) => !allowlist.has(site.file));
    expect(unexpected.map((site) => site.file)).toEqual([]);
  });

  it("桥接层只复用已有落盘时钟拉取状态，不新增第二个定时器", () => {
    const bridgeSource = sourceByFile.get("prototypeBridge.ts") ?? "";
    expect(oneSecondSites.filter((site) => site.file === "prototypeBridge.ts")).toHaveLength(1);
    expect(bridgeSource).toContain("persistPrototypeTasks();");
    expect(bridgeSource).toContain("void refreshActivePrototypeStatuses();");
    expect(bridgeSource).toContain("appState.refreshInstanceStatuses()");
    expect(bridgeSource.match(/setInterval\s*\(/g) ?? []).toHaveLength(1);
    // 状态拉取只允许出现在 Vue 唯一时钟或桥接层复用 tick 中。
    const refreshSites = oneSecondSites.filter((site) =>
      /refresh|list_instances/.test(site.snippet),
    );
    expect(refreshSites.map((site) => site.file).sort()).toEqual([
      "composables/useRelayEvents.ts",
      "prototypeBridge.ts",
    ]);
  });

  it("组件内不直接 listen()，也不直接轮询数据", () => {
    const componentFiles = [...sourceByFile].filter(([file]) => file.endsWith(".vue"));
    expect(componentFiles.length).toBeGreaterThan(0);
    for (const [file, source] of componentFiles) {
      expect(source.includes("listen("), `${file} 不应直接订阅 Tauri 事件`).toBe(false);
      expect(
        source.includes(COMPONENT_POLL_CALL),
        `${file} 不应直接调用 ${COMPONENT_POLL_CALL}`,
      ).toBe(false);
      expect(componentHasDataPolling(source), `${file} 不应内置数据刷新轮询`).toBe(false);
    }
  });

  it("唯一数据时钟在卸载时清理", () => {
    const source = sourceByFile.get("composables/useRelayEvents.ts") ?? "";
    expect(source).toContain("clockId = window.setInterval(");
    expect(source).toContain("window.clearInterval(clockId)");
    expect(source).toContain("}, 1000);");
  });
});
