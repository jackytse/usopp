/**
 * 回归用例：设置页支持选择更新源（CNB / GitHub，默认 CNB），
 * 且 updater_check 必须把当前 source 一并传给 Rust 端。
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const H = vi.hoisted(() => ({
  invoke: vi.fn(async () => ({ code: 0, data: null, message: "" })),
  listen: vi.fn(async () => () => {}),
  relaunch: vi.fn(async () => {}),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: H.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: H.listen }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: H.relaunch }));

import { AutoUpdateController, UPDATE_SOURCE_KEY } from "@/autoUpdate";

const HTML = readFileSync(new URL("../../index.html", import.meta.url), "utf8");

function installLocalStorage(values: Record<string, string>): void {
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: vi.fn((key: string) => values[key] ?? null),
      setItem: vi.fn(),
    },
    configurable: true,
    writable: true,
  });
}

async function checkWith(values: Record<string, string>): Promise<void> {
  installLocalStorage(values);
  const controller = new AutoUpdateController({
    isTauri: true,
    appVersion: "0.1.5",
    readAutoCheckEnabled: async () => true,
  });
  // performCheck 是内部方法：直接调用避免 init()/showPanel 的 DOM 副作用，
  // 这里只验证 IPC 参数契约。
  await (controller as unknown as { performCheck(): Promise<unknown> }).performCheck();
}

describe("更新源选择", () => {
  beforeEach(() => {
    H.invoke.mockReset();
    H.invoke.mockResolvedValue({ code: 0, data: null, message: "" });
  });

  it("设置页更新面板提供 CNB / GitHub 两个选项，默认为 CNB", () => {
    const start = HTML.indexOf('<section class="settings-pane" data-pane="update">');
    const end = HTML.indexOf("</section>", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const pane = HTML.slice(start, end);
    expect(pane).toContain('data-setting="source"');
    expect(pane).toContain('<option value="cnb"');
    expect(pane).toContain('<option value="github"');
    expect(HTML).toContain("channel: 'stable', source: 'cnb'");
    expect(HTML).toContain("localStorage.setItem('usopp.update-source', String(value))");
  });

  it("未选过更新源时 updater_check 默认传 cnb", async () => {
    await checkWith({});
    expect(H.invoke).toHaveBeenCalledWith("updater_check", {
      channel: "stable",
      source: "cnb",
    });
  });

  it("切到 GitHub 后 updater_check 传 github，渠道保持原值", async () => {
    await checkWith({ [UPDATE_SOURCE_KEY]: "github", "usopp.update-channel": "beta" });
    expect(H.invoke).toHaveBeenCalledWith("updater_check", {
      channel: "beta",
      source: "github",
    });
  });

  it("非法 source 值回落 cnb", async () => {
    await checkWith({ [UPDATE_SOURCE_KEY]: "arbitrary" });
    expect(H.invoke).toHaveBeenCalledWith("updater_check", {
      channel: "stable",
      source: "cnb",
    });
  });
});
