/**
 * 回归：概览「活动连接」曲线必须稳定反映真实连接数，不能在 2/0 之间波动。
 *
 * 原缺陷链路：
 * 1) sampleConnections 用「距上次采样 ≥1000ms」节流，而唯一 1s 时钟有毫秒抖动，
 *    某些 tick 被跳过，恰好跨入新秒桶时该桶没有真实采样；
 * 2) pruneBuckets 无条件为当前秒补 connections=0 的占位桶；
 * 3) seriesToPoints 不区分 hasConnectionSample，把占位 0 当真实值渲染，
 *    于是原型概览「活动连接」在 2.0 个 / 0.0 个之间来回跳，
 *    而后端 recorder 只在真实采样点写 connections（快照稳定为 2）。
 *
 * 本文件从纯函数与 store 两层锁定修复：占位桶沿用最近真实采样值 + 按整秒桶采样。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";

const H = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: H.invoke }));

import { useAppState } from "@/stores/appState";
import type { InstanceStatus } from "@/types/relay";
import { createChartSeries } from "@/types/views";
import { bucketStartOf, pruneBuckets, seriesToPoints, upsertConnectionBucket } from "@/utils/chart";

type AppState = ReturnType<typeof useAppState>;

/** 构造与真实平台/终端连接位一致的状态。 */
function statusOf(instanceId: string, platform: boolean, terminal: boolean): InstanceStatus {
  const state = platform && terminal ? "RUNNING" : platform ? "CONNECTED" : "IDLE";
  return {
    instanceId,
    state,
    platformConnected: platform,
    terminalConnected: terminal,
    terminalListening: platform,
    message: "活动连接回归测试",
  };
}

/** 复刻唯一 1s 时钟里与连接曲线相关的两步，顺序与生产一致。 */
function tick(state: AppState): void {
  state.sampleConnections();
  state.tickCharts();
}

function pointsOf(state: AppState, tabId: string): number[] {
  return seriesToPoints(state.chartSeriesByTab[tabId].buckets, "connections");
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  setActivePinia(createPinia());
  H.invoke.mockReset();
  H.invoke.mockResolvedValue({ code: 0, data: null, message: "" });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("连接数桶聚合：占位桶不造假 0", () => {
  it("pruneBuckets 补当前秒占位桶时沿用最近一次真实采样值", () => {
    const series = createChartSeries();
    upsertConnectionBucket(series, 1_000_000, 2);

    pruneBuckets(series, 1_001_000);

    const placeholder = series.buckets[series.buckets.length - 1];
    expect(placeholder.bucketStartMs).toBe(1_001_000);
    expect(placeholder.hasConnectionSample).toBe(false);
    expect(placeholder.connections).toBe(2);
    expect(seriesToPoints(series.buckets, "connections").every((value) => value === 2)).toBe(true);
  });

  it("从未采样过的序列仍保持 0，不凭空造出连接", () => {
    const series = createChartSeries();
    pruneBuckets(series, 1_000_000);
    expect(series.buckets[0].connections).toBe(0);
    expect(series.buckets[0].hasConnectionSample).toBe(false);
  });
});

describe("概览活动连接数稳定性", () => {
  it("初次加载后连续刷新，连接数稳定保持真实值 2", () => {
    const state = useAppState();
    const tabId = state.addTab("TCP");
    const both = statusOf(tabId, true, true);
    state.updateStatus(both);
    state.applyStatusForMetrics(tabId, both);

    for (let second = 1; second <= 6; second += 1) {
      vi.setSystemTime(1_000_000 + second * 1_000);
      tick(state);
    }

    const points = pointsOf(state, tabId);
    expect(points.length).toBeGreaterThan(0);
    expect(points.every((value) => value === 2)).toBe(true);
    expect(state.activeConnCount).toBe(2);
  });

  it("时钟抖动导致采样间隔不足 1s 但已跨秒时，仍按真实状态采样，不出现虚假 0", () => {
    const state = useAppState();
    const tabId = state.addTab("TCP");
    const both = statusOf(tabId, true, true);
    // 首次采样落在秒末附近，模拟时钟相对整秒边界的偏移。
    vi.setSystemTime(1_000_900);
    state.updateStatus(both);
    state.applyStatusForMetrics(tabId, both);
    expect(pointsOf(state, tabId)).toEqual([2]);

    // 1s 时钟提前触发：距上次仅 900ms（旧实现会跳过），但已进入新秒桶。
    vi.setSystemTime(1_001_800);
    tick(state);

    expect(pointsOf(state, tabId)).toEqual([2, 2]);
    expect(state.chartSeriesByTab[tabId].lastConnectionSampleMs).toBe(1_001_800);
  });

  it("删除（断开）连接后按真实状态下降，重连后立即回升，不残留波动", () => {
    const state = useAppState();
    const tabId = state.addTab("TCP");
    const both = statusOf(tabId, true, true);
    state.updateStatus(both);
    state.applyStatusForMetrics(tabId, both);
    expect(pointsOf(state, tabId).at(-1)).toBe(2);

    const steps: Array<{ at: number; status: InstanceStatus; expected: number }> = [
      { at: 1_001_000, status: statusOf(tabId, true, false), expected: 1 },
      { at: 1_002_000, status: statusOf(tabId, false, false), expected: 0 },
      { at: 1_003_000, status: statusOf(tabId, true, true), expected: 2 },
    ];
    for (const step of steps) {
      vi.setSystemTime(step.at);
      state.updateStatus(step.status);
      state.applyStatusForMetrics(tabId, step.status);
      tick(state);
      expect(pointsOf(state, tabId).at(-1)).toBe(step.expected);
    }

    expect(pointsOf(state, tabId)).toEqual([2, 1, 0, 2]);
    expect(state.activeConnCount).toBe(2);
  });

  it("删除一个任务后，其余任务的连接曲线保持真实值不受影响", () => {
    const state = useAppState();
    const first = state.addTab("TCP");
    const second = state.addTab("UDP");
    const bothFirst = statusOf(first, true, true);
    const bothSecond = statusOf(second, true, true);
    state.updateStatus(bothFirst);
    state.applyStatusForMetrics(first, bothFirst);
    state.updateStatus(bothSecond);
    state.applyStatusForMetrics(second, bothSecond);

    vi.setSystemTime(1_001_000);
    tick(state);
    state.removeTab(first);
    vi.setSystemTime(1_002_000);
    tick(state);

    expect(state.chartSeriesByTab[first]).toBeUndefined();
    expect(pointsOf(state, second).every((value) => value === 2)).toBe(true);
  });

  it("采样与桶推进共用整秒边界，快速状态事件不会重复刷点", () => {
    const state = useAppState();
    const tabId = state.addTab("TCP");
    const both = statusOf(tabId, true, true);
    state.updateStatus(both);
    state.applyStatusForMetrics(tabId, both);

    // 同一秒内高频重复状态：不应产生新桶。
    for (let index = 0; index < 5; index += 1) {
      vi.setSystemTime(1_000_100 + index * 100);
      state.applyStatusForMetrics(tabId, both);
    }
    expect(pointsOf(state, tabId)).toEqual([2]);
    expect(bucketStartOf(state.chartSeriesByTab[tabId].lastConnectionSampleMs)).toBe(1_000_000);
  });
});
