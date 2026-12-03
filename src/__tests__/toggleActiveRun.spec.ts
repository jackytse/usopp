/**
 * 回归用例：概览页组合启停把平台连接与本地监听当作两个独立开关。
 * 启动时只补齐尚未开启的一端；关闭时两端同时停止。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import type { InstanceStatus } from "@/types/relay";

const H = vi.hoisted(() => ({
  invoke: vi.fn(async (_command: string, _args?: unknown) => ({
    code: 0,
    data: null,
    message: "",
  })),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: H.invoke, Channel: class {} }));

import { useAppState } from "@/stores/appState";

function status(tabId: string, patch: Partial<InstanceStatus> = {}): InstanceStatus {
  return {
    instanceId: tabId,
    state: "IDLE",
    platformConnected: false,
    terminalConnected: false,
    terminalListening: false,
    message: "",
    ...patch,
  };
}

function commands(): string[] {
  return H.invoke.mock.calls.map((call) => call[0] as string);
}

describe("概览页组合启停", () => {
  beforeEach(() => {
    H.invoke.mockClear();
    setActivePinia(createPinia());
  });

  it("平台与监听都已开时，关闭转发同时停监听与平台", async () => {
    const state = useAppState();
    const id = state.addTab("TCP");
    state.updateStatus(
      status(id, {
        state: "LISTENING",
        platformConnected: true,
        terminalListening: true,
      }),
    );
    H.invoke.mockClear();

    expect(await state.toggleActiveRun()).toBe(true);
    expect(commands()).toContain("tcp_stop_listen");
    expect(commands()).toContain("tcp_disconnect");
  });

  it("仅平台已连时，启动转发只补开监听", async () => {
    const state = useAppState();
    const id = state.addTab("TCP");
    state.updateStatus(status(id, { state: "CONNECTED", platformConnected: true }));
    H.invoke.mockClear();

    expect(await state.toggleActiveRun()).toBe(true);
    expect(commands()).toContain("tcp_listen");
    expect(commands()).not.toContain("tcp_connect");
  });

  it("仅监听已开时，启动转发只补连平台", async () => {
    const state = useAppState();
    const id = state.addTab("TCP");
    state.updateStatus(status(id, { state: "LISTENING", terminalListening: true }));
    H.invoke.mockClear();

    expect(await state.toggleActiveRun()).toBe(true);
    expect(commands()).toContain("tcp_connect");
    expect(commands()).not.toContain("tcp_listen");
  });

  it("两端都未开时，启动转发同时连平台并开监听", async () => {
    const state = useAppState();
    state.addTab("TCP");
    H.invoke.mockClear();

    expect(await state.toggleActiveRun()).toBe(true);
    expect(commands()).toContain("tcp_connect");
    expect(commands()).toContain("tcp_listen");
  });
});
