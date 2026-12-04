/**
 * 主动状态刷新（appState.refreshInstanceStatuses）的纯逻辑契约。
 *
 * 原 spec 通过 useRelayEvents 的 1s 时钟驱动轮询；Vue UI 层移除后，composable
 * 不复存在，时钟行为已由 bridgeAutoRefresh.spec.ts 在原型唯一 tick 上完整覆盖
 * （拉取门槛/回写/停拉/防并发/静默降级）。本文件只保留与时钟无关的 store 断言：
 * 成功标记、状态映射回写、失败静默降级、demo 模式不发 IPC。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";

interface InvokeResult {
  code: number;
  data: unknown;
  message: string;
}

const H = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: H.invoke }));

import { useAppState } from "@/stores/appState";

function mockIpcByCommand(listResponse: InvokeResult): void {
  H.invoke.mockImplementation(async (command: string) => {
    if (command === "list_instances") return listResponse;
    return { code: 0, data: null, message: "" } satisfies InvokeResult;
  });
}

function statusPayload(instanceId: string, message = "后端主动拉取状态") {
  return {
    instance_id: instanceId,
    state: "RUNNING",
    platform_connected: true,
    terminal_connected: true,
    terminal_listening: true,
    message,
  };
}

function setRunning(state: ReturnType<typeof useAppState>, instanceId: string): void {
  state.updateStatus({
    instanceId,
    state: "RUNNING",
    platformConnected: true,
    terminalConnected: true,
    terminalListening: true,
    message: "转发中",
  });
}

beforeEach(() => {
  setActivePinia(createPinia());
  H.invoke.mockReset();
  mockIpcByCommand({ code: 0, data: null, message: "" });
});

describe("refreshInstanceStatuses：纯 store 语义", () => {
  it("拉取成功返回 true，且把后端状态映射回写概览", async () => {
    const state = useAppState();
    const tabId = state.addTab("TCP");
    mockIpcByCommand({ code: 0, data: [statusPayload(tabId)], message: "" });

    await expect(state.refreshInstanceStatuses()).resolves.toBe(true);
    expect(H.invoke).toHaveBeenCalledWith("list_instances", {});
    expect(state.instances[tabId]).toMatchObject({
      instanceId: tabId,
      state: "RUNNING",
      platformConnected: true,
      terminalConnected: true,
      terminalListening: true,
      message: "后端主动拉取状态",
    });
    // 主动刷新不得伪造成系统事件，避免与 relay://status 监听重复。
    expect(state.systemEventsByTab[tabId]).toBeUndefined();
  });

  it("返回失败标记供调用方决定提示推进时机", async () => {
    const state = useAppState();
    state.addTab("TCP");
    mockIpcByCommand({ code: 0, data: [], message: "" });

    await expect(state.refreshInstanceStatuses()).resolves.toBe(true);
    mockIpcByCommand({ code: 5001, data: null, message: "后端暂不可用" });
    await expect(state.refreshInstanceStatuses()).resolves.toBe(false);
    expect(state.lastError).toBeNull();
  });

  it("IPC 失败与异常静默降级：不写 lastError 也不覆盖现有状态", async () => {
    const state = useAppState();
    const tabId = state.addTab("TCP");
    setRunning(state, tabId);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    mockIpcByCommand({ code: 5001, data: null, message: "后端暂不可用" });
    await expect(state.refreshInstanceStatuses()).resolves.toBe(false);
    expect(state.lastError).toBeNull();
    expect(state.instances[tabId]?.message).toBe("转发中");

    H.invoke.mockRejectedValue(new Error("IPC 断开"));
    await expect(state.refreshInstanceStatuses()).resolves.toBe(false);
    expect(state.lastError).toBeNull();
    warnSpy.mockRestore();
  });

  it("demo 模式零调用且返回 false", async () => {
    const state = useAppState();
    state.addTab("TCP");
    state.setDemoMode(true);
    // addTab 触发 create_instance，清掉后只断言状态拉取通道。
    H.invoke.mockClear();

    await expect(state.refreshInstanceStatuses()).resolves.toBe(false);
    expect(H.invoke).not.toHaveBeenCalled();
  });

  it("上一次 IPC 未完成时不会并发重复发起", async () => {
    const state = useAppState();
    state.addTab("TCP");
    H.invoke.mockClear();
    let resolveInvoke: ((value: InvokeResult) => void) | null = null;
    H.invoke.mockImplementation(
      () =>
        new Promise<InvokeResult>((resolve) => {
          resolveInvoke = resolve;
        }),
    );

    const first = state.refreshInstanceStatuses();
    const second = state.refreshInstanceStatuses();
    await Promise.resolve();
    expect(H.invoke.mock.calls.filter(([name]) => name === "list_instances")).toHaveLength(1);

    (resolveInvoke as ((value: InvokeResult) => void) | null)?.({
      code: 0,
      data: [],
      message: "",
    });
    await Promise.all([first, second]);

    mockIpcByCommand({ code: 0, data: [], message: "" });
    await state.refreshInstanceStatuses();
    expect(H.invoke.mock.calls.filter(([name]) => name === "list_instances")).toHaveLength(2);
  });
});
