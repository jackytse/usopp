import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 回归用例：Tauri v2 的 #[tauri::command] 参数键默认 camelCase，
 * Rust 的 `tab_id` / `instance_id` 必须以 `tabId` / `instanceId` 传入，
 * 否则运行期报 code=5001 "missing required key tabId"。
 * 事件 payload 是相反的规则（serde snake_case），不在本用例覆盖范围。
 */
const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(async (_command: string, _args?: Record<string, unknown>) => ({
    code: 0,
    data: null,
    message: "",
  })),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import { createPinia, setActivePinia } from "pinia";
import { useAppState } from "@/stores/appState";
import { invokeCommand } from "@/utils/ipc";
import { createTcpConfig, createUdpConfig } from "@/types/relay";

function argsFor(command: string): Record<string, unknown> {
  const call = invokeMock.mock.calls.find(([name]) => name === command);
  expect(call, `命令 ${command} 未被调用`).toBeDefined();
  return (call?.[1] ?? {}) as Record<string, unknown>;
}

function expectNoSnakeCaseKeys(args: Record<string, unknown>): void {
  for (const key of Object.keys(args)) {
    expect(key, `参数键 ${key} 不是 camelCase`).not.toContain("_");
  }
}

describe("invokeCommand 命令参数键命名（Tauri v2 camelCase）", () => {
  beforeEach(() => {
    invokeMock.mockClear();
    setActivePinia(createPinia());
  });

  it("create_instance 传 tabId，不传 tab_id", async () => {
    const state = useAppState();
    await state.createInstance("tab-1", "TCP");

    expect(argsFor("create_instance")).toEqual({ tabId: "tab-1", mode: "TCP" });
    expect(argsFor("create_instance")).not.toHaveProperty("tab_id");
  });

  it("所有实例命令统一传 instanceId，单字键与嵌套 cfg 保持不变", async () => {
    const state = useAppState();
    const tabId = "tab-args";
    const tcp = createTcpConfig();
    const udp = createUdpConfig();

    await state.disposeInstance(tabId);
    await state.startTcp(tabId, tcp);
    await state.stopTcp(tabId);
    await state.startListen(tabId, 1420);
    await state.stopListen(tabId);
    await state.startUdp(tabId, udp);
    await state.stopUdp(tabId);
    await state.setForward(tabId, true);
    await state.sendToPlatform(tabId, "AB");
    await state.sendToTerminal(tabId, "CD");
    await state.exportLog(tabId, "log");

    const expected: Array<[string, Record<string, unknown>]> = [
      ["dispose_instance", { instanceId: tabId }],
      ["tcp_connect", { instanceId: tabId, cfg: tcp }],
      ["tcp_disconnect", { instanceId: tabId }],
      ["tcp_listen", { instanceId: tabId, port: 1420 }],
      ["tcp_stop_listen", { instanceId: tabId }],
      ["udp_start", { instanceId: tabId, cfg: udp }],
      ["udp_stop", { instanceId: tabId }],
      ["set_forward", { instanceId: tabId, enabled: true }],
      ["send_to_platform", { instanceId: tabId, bytes: [65, 66] }],
      ["send_to_terminal", { instanceId: tabId, bytes: [67, 68] }],
      ["export_log", { instanceId: tabId, content: "log" }],
    ];

    for (const [command, args] of expected) {
      expect(argsFor(command), `命令 ${command} 参数不匹配`).toEqual(args);
      expectNoSnakeCaseKeys(argsFor(command));
    }
  });

  it("export_log 取消时返回 cancelled，不写 lastError", async () => {
    invokeMock.mockResolvedValueOnce({
      code: 1300,
      data: null,
      message: "已取消导出",
    });
    const state = useAppState();
    const result = await state.exportLog("tab-cancelled", "log");

    expect(result).toEqual({ path: null, cancelled: true });
    expect(state.lastError).toBeNull();
    expect(invokeMock).toHaveBeenCalledWith("export_log", {
      instanceId: "tab-cancelled",
      content: "log",
    });
  });

  it("invokeCommand 原样透传 camelCase 键，不改写嵌套对象", async () => {
    const payload = { tabId: "tab-x", cfg: { hexDisplay: true } };
    await invokeCommand("create_instance", payload);

    expect(invokeMock).toHaveBeenCalledWith("create_instance", payload);
    expectNoSnakeCaseKeys(argsFor("create_instance"));
  });

  it("所有命令调用都没有 snake_case 顶层键", async () => {
    const state = useAppState();
    await state.createInstance("tab-x", "UDP");
    await state.setForward("tab-x", false);
    await state.savePersistedConfig();
    await state.loadPersistedConfig();

    for (const [, args] of invokeMock.mock.calls) {
      expectNoSnakeCaseKeys((args ?? {}) as Record<string, unknown>);
    }
  });
});
