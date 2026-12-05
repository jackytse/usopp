/**
 * 原型行为等价契约（保留纯可验证部分）。
 *
 * 原 spec 以「Vue 侧等价恢复」为目标，混入了大量读取被删 UI 组件 / utils/status.ts
 * 源码的静态断言。Vue UI 层物理移除后，仅保留与 UI 层无关的纯逻辑与冻结原型文案：
 *   - 概览累计计数与事件列表长度解耦（appState 逻辑，原型与 UI 共用口径）；
 *   - 报文速率图 Y 轴量程自适应（utils/chart 纯函数）；
 *   - 根 index.html 与冻结原型「收发报文」hint 文案一致（冻结快照只读守卫）。
 * 终端三态映射、组件接线、CSS 变量等断言随对应 UI 文件一并移除。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

const H = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: H.invoke, Channel: class {} }));

import { createPinia, setActivePinia } from "pinia";
import { useAppState } from "@/stores/appState";
import type { RelayDataEvent } from "@/types/relay";
import { resolveAxisMax } from "@/utils/chart";

const read = (path: string): string =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

const BASE_TIME = 1_700_000_000_000;

function dataEvent(tabId: string, index: number): RelayDataEvent {
  return {
    instanceId: tabId,
    direction: index % 3 === 0 ? "LR" : "RR",
    timestampMs: BASE_TIME + index,
    payload: [index & 0xff],
    textPreview: "",
  };
}

describe("概览累计计数", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    H.invoke.mockReset();
    H.invoke.mockResolvedValue({ code: 0, data: null, message: "" });
  });

  it("无条数上限，事件全部保留且累计 RR/LR/字节同步增长", () => {
    const state = useAppState();
    const tabId = state.addTab("TCP");
    for (let index = 0; index < 1205; index += 1) {
      state.appendData(dataEvent(tabId, index));
    }

    expect(state.dataByTab[tabId]).toHaveLength(1205);
    expect(state.dataByTab[tabId][0].timestampMs).toBe(BASE_TIME);
    expect(state.activeMessageCounts).toEqual({
      rr: 803,
      lr: 402,
      bytes: 1205,
      rrBytes: 803,
      lrBytes: 402,
    });
    expect(state.activeTotalBytes).toBe(1205);

    // 清空显示区不动累计口径；删除任务才清理。
    state.clearData(tabId);
    expect(state.dataByTab[tabId]).toHaveLength(0);
    expect(state.activeMessageCounts.rr).toBe(803);
    state.removeTab(tabId);
    expect(state.messageCountsByTab[tabId]).toBeUndefined();
  });

  it("收发报文 hint 只显示 RR / LR，两份原型文案一致", () => {
    for (const [label, path] of [
      ["index.html", "../../index.html"],
      ["冻结原型", "../../docs/prototype/usopp-layout-prototype.html"],
    ] as const) {
      const line = read(path)
        .split("\n")
        .find((text) => text.includes("['收发报文'"));
      if (!line) throw new Error(`${label} 缺少「收发报文」指标卡定义`);
      expect(line, `${label} 主数值应仍为 rr + lr`).toContain("['收发报文', String(rr + lr");
      expect(line, `${label} hint 应为 RR / LR`).toContain("'RR ' + rr + ' · LR ' + lr]");
      expect(line, `${label} hint 仍显示连接事件数`).not.toContain("连接事件");
    }
  });
});

describe("报文速率图量程", () => {
  it("8 为下限，数据超限才扩展；其它图保持固定量程语义", () => {
    expect(resolveAxisMax([12, 3], 8, true)).toBe(15);
    expect(resolveAxisMax([9], 8, true)).toBe(11);
    expect(resolveAxisMax([8], 8, true)).toBe(8);
    expect(resolveAxisMax([7], 8, true)).toBe(8);
    expect(resolveAxisMax([0, 0], 8, true)).toBe(8);
    expect(resolveAxisMax([12], 8)).toBe(8);
    expect(resolveAxisMax([12])).toBe(15);
  });
});
