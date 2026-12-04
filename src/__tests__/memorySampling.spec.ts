/**
 * T03 内存采样的行为契约（Vue 侧等价覆盖）。
 *
 * 唯一 1s 时钟每拍调用 appState.sampleMemory()：真实模式调用后端命令
 * get_memory_usage（入参固定 {}），结果以 MB 写入当前任务 14 点滑窗；
 * demo 模式零调用；IPC 慢时不叠加请求；失败/非法值静默降级；采样结果
 * 只存在内存派生字段，绝不进入 snapshot()/PersistedConfig。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const H = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: H.invoke, Channel: class {} }));

import { createPinia, setActivePinia } from "pinia";
import { useAppState } from "@/stores/appState";
import type { PersistedConfig } from "@/types/relay";

const OK = { code: 0, data: null, message: "" };
const TAB = "mem-tab";

interface MemoryResponse {
  code: number;
  data: number | null;
  message: string;
}

function memoryResponse(megabytes: number): MemoryResponse {
  return { code: 0, data: megabytes, message: "" };
}

function config(): PersistedConfig {
  return {
    version: 1,
    tabs: [
      {
        tabId: TAB,
        title: "内存采样任务",
        mode: "TCP",
        tcpConfig: {
          platformIp: "10.0.0.1",
          platformUrl: "",
          platformPort: 9000,
          localListenPort: 9100,
          forwardEnabled: true,
          hexDisplay: false,
        },
        udpConfig: {
          platformIp: "",
          platformUrl: "",
          platformPort: 0,
          localPort: 0,
          terminalIp: "",
          terminalPort: 0,
          recvCharLimit: 0,
          forwardEnabled: true,
          hexDisplay: false,
        },
        createdAt: 1,
      },
    ],
    activeTabId: TAB,
    global: {
      hexDisplayDefault: false,
      forwardDefault: true,
      autoScroll: true,
      sendAreaVisible: false,
      autoCheckUpdate: true,
    },
    sendHistory: [],
  };
}

function memoryCalls(): Array<unknown[]> {
  return H.invoke.mock.calls.filter((call) => call[0] === "get_memory_usage");
}

function stateWithTab() {
  const state = useAppState();
  state.hydrate(config());
  return state;
}

describe("sampleMemory：真实模式采样契约", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    H.invoke.mockReset();
    H.invoke.mockImplementation(async (command: string) =>
      command === "get_memory_usage" ? memoryResponse(64.5) : OK,
    );
  });

  it("调用 get_memory_usage，命令名与空入参 {} 均不变", async () => {
    const state = stateWithTab();
    await state.sampleMemory();

    expect(memoryCalls()).toHaveLength(1);
    expect(H.invoke).toHaveBeenCalledWith("get_memory_usage", {});
    expect(state.chartSeriesByTab[TAB]?.memorySamples).toEqual([64.5]);
  });

  it("MB 值写入 14 点滑窗，超出后只丢弃最旧的点", async () => {
    let n = 0;
    H.invoke.mockImplementation(async (command: string) =>
      command === "get_memory_usage" ? memoryResponse(++n) : OK,
    );
    const state = stateWithTab();
    for (let tick = 0; tick < 16; tick += 1) {
      await state.sampleMemory();
    }

    expect(memoryCalls()).toHaveLength(16);
    expect(state.chartSeriesByTab[TAB]?.memorySamples).toEqual([
      3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
    ]);
  });

  it("负值被夹到 0，非法/非有限值不写入", async () => {
    const state = stateWithTab();
    H.invoke.mockResolvedValueOnce(memoryResponse(-12));
    await state.sampleMemory();
    expect(state.chartSeriesByTab[TAB]?.memorySamples).toEqual([0]);

    H.invoke.mockResolvedValueOnce({ code: 0, data: Number.NaN, message: "" });
    await state.sampleMemory();
    expect(state.chartSeriesByTab[TAB]?.memorySamples).toEqual([0]);
  });

  it("刷新恢复不把采样写进 snapshot()，PersistedConfig 字段结构不变", async () => {
    const state = stateWithTab();
    await state.sampleMemory();

    const snap = state.snapshot();
    expect(Object.keys(snap).sort()).toEqual(
      ["activeTabId", "global", "sendHistory", "tabs", "version"].sort(),
    );
    const serialized = JSON.stringify(snap);
    expect(serialized).not.toContain("memorySamples");
    expect(serialized).not.toContain("64.5");
  });
});

describe("sampleMemory：守卫与降级", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    H.invoke.mockReset();
    H.invoke.mockImplementation(async (command: string) =>
      command === "get_memory_usage" ? memoryResponse(64.5) : OK,
    );
  });

  it("demo 模式零调用，演示曲线不被真实采样污染", async () => {
    const state = stateWithTab();
    state.setDemoMode(true);
    const fixtureSamples = state.activeChartSeries.memorySamples;
    expect(fixtureSamples).not.toBeNull();
    const callsBefore = memoryCalls().length;

    await state.sampleMemory();

    expect(memoryCalls()).toHaveLength(callsBefore);
    expect(state.activeChartSeries.memorySamples).toBe(fixtureSamples);
  });

  it("await 期间切入 demo：本次采样被丢弃，关闭 demo 后恢复原状态", async () => {
    let release!: (response: MemoryResponse) => void;
    const pending = new Promise<MemoryResponse>((resolve) => {
      release = resolve;
    });
    H.invoke.mockImplementation(async (command: string) =>
      command === "get_memory_usage" ? pending : OK,
    );
    const state = stateWithTab();

    const sampling = state.sampleMemory();
    state.setDemoMode(true);
    release(memoryResponse(999));
    await sampling;
    state.setDemoMode(false);

    expect(state.chartSeriesByTab[TAB]?.memorySamples ?? null).toBeNull();
  });

  it("IPC 慢时不叠加请求：在途期间第二次调用直接返回", async () => {
    let release!: (response: MemoryResponse) => void;
    const pending = new Promise<MemoryResponse>((resolve) => {
      release = resolve;
    });
    H.invoke.mockImplementation(async (command: string) =>
      command === "get_memory_usage" ? pending : OK,
    );
    const state = stateWithTab();

    const first = state.sampleMemory();
    const second = state.sampleMemory();
    expect(memoryCalls()).toHaveLength(1);

    release(memoryResponse(72));
    await Promise.all([first, second]);

    expect(memoryCalls()).toHaveLength(1);
    expect(state.chartSeriesByTab[TAB]?.memorySamples).toEqual([72]);
  });

  it("命令失败静默降级：不写 lastError，也不编造采样点", async () => {
    const state = stateWithTab();
    H.invoke.mockResolvedValueOnce({ code: 5001, data: null, message: "后端暂不可用" });

    await state.sampleMemory();

    expect(state.chartSeriesByTab[TAB]?.memorySamples ?? null).toBeNull();
    expect(state.lastError).toBeNull();
    // 后续成功调用仍可继续写入，失败不把采样通道永久卡死。
    await state.sampleMemory();
    expect(state.chartSeriesByTab[TAB]?.memorySamples).toEqual([64.5]);
  });

  it("没有活动任务时不调用后端", async () => {
    const state = useAppState();
    state.hydrate({ ...config(), tabs: [], activeTabId: "" });
    await state.sampleMemory();
    expect(memoryCalls()).toHaveLength(0);
  });
});
