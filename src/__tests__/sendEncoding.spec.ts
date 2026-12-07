/**
 * 手动发送 ASCII / HEX 双模式契约。
 *
 * 覆盖四层：纯解析函数、编码转换、appState 真实字节与历史格式、bridge 载荷兼容；
 * 另加原型 HTML 静态契约，防止 WIRED 区块回退到「历史存原文」或漏传 encoding。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";

const H = vi.hoisted(() => ({
  invoke: vi.fn(async (_command: string, _args?: Record<string, unknown>) => ({
    code: 0,
    data: null,
    message: "",
  })),
  listen: vi.fn(async () => () => {}),
  getCurrentWindow: vi.fn(() => ({
    onCloseRequested: vi.fn(async () => () => {}),
    close: vi.fn().mockResolvedValue(undefined),
  })),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: H.invoke, Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: H.listen }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: H.getCurrentWindow }));

import { createPinia, setActivePinia } from "pinia";
import { useAppState } from "@/stores/appState";
import { encodeSendPayload, parseHexPayload } from "@/utils/hexPayload";

const HTML_SOURCE = readFileSync(
  fileURLToPath(new URL("../../index.html", import.meta.url)),
  "utf8",
);

function argsFor(command: string): Record<string, unknown> {
  const call = H.invoke.mock.calls.find(([name]) => name === command);
  expect(call, `命令 ${command} 未被调用`).toBeDefined();
  return (call?.[1] ?? {}) as Record<string, unknown>;
}

function installGlobals(): void {
  const win = {
    __TAURI_INTERNALS__: {},
    addEventListener: vi.fn(),
    setInterval: vi.fn(() => 0),
  };
  const element = () => ({
    setAttribute: vi.fn(),
    querySelectorAll: vi.fn(() => []),
    style: {},
    dataset: {},
    classList: { add: vi.fn(), remove: vi.fn(), contains: vi.fn(() => false) },
    appendChild: vi.fn(),
    setAttributeNS: vi.fn(),
  });
  const doc = {
    querySelector: vi.fn(() => element()),
    querySelectorAll: vi.fn(() => []),
    createElement: vi.fn(element),
    createElementNS: vi.fn(element),
    createTextNode: vi.fn(element),
    createComment: vi.fn(element),
    addEventListener: vi.fn(),
    visibilityState: "visible",
    getElementById: vi.fn(() => null),
    documentElement: element(),
    head: element(),
    body: element(),
  };
  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, "document", { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, "navigator", {
    value: { userAgent: "node" },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "localStorage", {
    value: { getItem: vi.fn(() => null), setItem: vi.fn() },
    configurable: true,
    writable: true,
  });
}

describe("parseHexPayload · HEX 严格解析", () => {
  it("支持连续写法、空格分隔、换行/制表符与小写字母", () => {
    const expected = [0x5f, 0x8d, 0x52, 0xb6];
    for (const input of [
      "5F8D52B6",
      "5F 8D 52 B6",
      "5f8d52b6",
      "5F\t8D\n52   B6",
      "  5F 8D 52 B6  ",
    ]) {
      const result = parseHexPayload(input);
      expect(result.ok, input).toBe(true);
      if (result.ok) expect(result.bytes).toEqual(expected);
    }
  });

  it("支持 0x 前缀（每字节或整体）", () => {
    for (const input of ["0x5F 0x8D 0x52", "0x5F8D52", "0X5f8d52"]) {
      const result = parseHexPayload(input);
      expect(result.ok, input).toBe(true);
      if (result.ok) expect(result.bytes).toEqual([0x5f, 0x8d, 0x52]);
    }
  });

  it("奇数位长度明确报错，不静默丢弃半字节", () => {
    const result = parseHexPayload("5F8D5");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("长度必须为偶数");
  });

  it("非法字符明确报错并带回具体字符", () => {
    const result = parseHexPayload("5F GG 52");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("非法字符");
      expect(result.detail).toBe("G");
    }
  });

  it("空输入由底层拒绝，上层也会拦截", () => {
    for (const input of ["", "   ", "\n\t"]) {
      const result = parseHexPayload(input);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toBe("发送内容不能为空");
    }
  });

  it("encodeSendPayload：ascii 走 UTF-8，hex 走字节解析，默认 ascii", () => {
    const ascii = encodeSendPayload("AB");
    expect(ascii.ok).toBe(true);
    if (ascii.ok) expect(ascii.bytes).toEqual([65, 66]);

    const utf8 = encodeSendPayload("中", "ascii");
    expect(utf8.ok).toBe(true);
    if (utf8.ok) expect(utf8.bytes).toEqual(Array.from(new TextEncoder().encode("中")));

    const hex = encodeSendPayload("4142", "hex");
    expect(hex.ok).toBe(true);
    if (hex.ok) expect(hex.bytes).toEqual([0x41, 0x42]);
  });
});

describe("appState · 发送字节与历史格式", () => {
  beforeEach(() => {
    H.invoke.mockClear();
    H.invoke.mockResolvedValue({ code: 0, data: null, message: "" });
    setActivePinia(createPinia());
  });

  it("HEX 模式发送真实字节，历史统一存大写空格分隔的 hex", async () => {
    const state = useAppState();
    const tabId = state.addTab("TCP");
    expect(await state.sendToPlatform(tabId, "5F 8D 52 B6", "hex")).toBe(true);

    expect(argsFor("send_to_platform")).toEqual({
      instanceId: tabId,
      bytes: [0x5f, 0x8d, 0x52, 0xb6],
    });
    expect(state.sendHistory.filter((entry) => entry.instanceId === tabId)).toEqual([
      expect.objectContaining({ target: "platform", content: "5F 8D 52 B6" }),
    ]);
  });

  it("连续写法 HEX 同样解析为字节，终端方向历史也是 hex", async () => {
    const state = useAppState();
    const tabId = state.addTab("TCP");
    expect(await state.sendToTerminal(tabId, "5F8D52B6", "hex")).toBe(true);

    expect(argsFor("send_to_terminal")).toEqual({
      instanceId: tabId,
      bytes: [0x5f, 0x8d, 0x52, 0xb6],
    });
    expect(state.sendHistory[0].content).toBe("5F 8D 52 B6");
  });

  it("ASCII 模式保持 UTF-8 语义，历史仍显示 hex（不再是原文）", async () => {
    const state = useAppState();
    const tabId = state.addTab("TCP");
    expect(await state.sendToPlatform(tabId, "AT+READ?")).toBe(true);

    expect(argsFor("send_to_platform")).toEqual({
      instanceId: tabId,
      bytes: Array.from(new TextEncoder().encode("AT+READ?")),
    });
    expect(state.sendHistory[0].content).toBe("41 54 2B 52 45 41 44 3F");
  });

  it("HEX 非法时不发命令、不写历史，只记明确错误", async () => {
    const state = useAppState();
    const tabId = state.addTab("TCP");
    expect(await state.sendToPlatform(tabId, "5F8D5", "hex")).toBe(false);

    expect(H.invoke.mock.calls.some(([name]) => name === "send_to_platform")).toBe(false);
    expect(state.sendHistory).toHaveLength(0);
    expect(state.lastError?.message).toContain("长度必须为偶数");
  });

  it("演示模式 HEX 发送也用真实字节写数据区、用 hex 写历史", async () => {
    const state = useAppState();
    state.setDemoMode(true);
    const before = H.invoke.mock.calls.length;
    expect(await state.sendToPlatform("demo-tab", "5F 8D 52 B6", "hex")).toBe(true);

    expect(H.invoke.mock.calls.length).toBe(before);
    const event = state.dataByTab["demo-tab"]?.[0];
    expect(event?.payload).toEqual([0x5f, 0x8d, 0x52, 0xb6]);
    const sent = state.sendHistory.find((entry) => entry.instanceId === "demo-tab");
    expect(sent?.content).toBe("5F 8D 52 B6");
  });
});

describe("bridge · readSendPayload 契约", () => {
  it("兼容历史 { target, text }（无 encoding）并默认 ascii", async () => {
    installGlobals();
    vi.resetModules();
    const { readSendPayload } = await import("../prototypeBridge");
    expect(readSendPayload({ target: "platform", text: "AT+READ?" })).toEqual({
      target: "platform",
      text: "AT+READ?",
      encoding: "ascii",
    });
  });

  it("识别新 { target, text, encoding: 'hex' }，非法 encoding 回退 ascii", async () => {
    installGlobals();
    vi.resetModules();
    const { readSendPayload } = await import("../prototypeBridge");
    expect(readSendPayload({ target: "terminal", text: "5F8D52", encoding: "hex" })).toEqual({
      target: "terminal",
      text: "5F8D52",
      encoding: "hex",
    });
    expect(readSendPayload({ target: "platform", text: "AB", encoding: "base64" })?.encoding).toBe(
      "ascii",
    );
  });

  it("缺少合法 target 仍返回 null", async () => {
    installGlobals();
    vi.resetModules();
    const { readSendPayload } = await import("../prototypeBridge");
    expect(readSendPayload({ target: "unknown", text: "AB" })).toBeNull();
    expect(readSendPayload(null)).toBeNull();
  });
});

describe("原型 HTML · 发送区静态契约", () => {
  it("发送区有单一显式 ASCII/HEX 切换控件", () => {
    expect(HTML_SOURCE).toContain('id="sendEncoding"');
    expect(HTML_SOURCE).toContain('<option value="ascii">ASCII</option>');
    expect(HTML_SOURCE).toContain('<option value="hex">HEX</option>');
    expect(HTML_SOURCE).toContain('data-i18n="发送格式"');
  });

  it("send WIRED 区块传 encoding 且历史写 hex，parseHexPayload 在 WIRED 区外", () => {
    const begin = HTML_SOURCE.indexOf("/* __USOPP_WIRED_BEGIN__ send */");
    const end = HTML_SOURCE.indexOf("/* __USOPP_WIRED_END__ send */", begin);
    expect(begin).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(begin);
    const block = HTML_SOURCE.slice(begin, end);
    expect(block).toContain("encoding: encoding");
    expect(block).toContain("parseHexPayload(text)");
    expect(block).toContain("content: hex");
    expect(block).not.toContain("content: text");

    const firstWired = HTML_SOURCE.indexOf("/* __USOPP_WIRED_BEGIN__");
    const parserIndex = HTML_SOURCE.indexOf("function parseHexPayload(input)");
    expect(parserIndex).toBeGreaterThan(0);
    expect(parserIndex).toBeLessThan(firstWired);
  });

  it("HEX 错误文案与切换提示已进三语词表", () => {
    const i18n = readFileSync(
      fileURLToPath(new URL("../../public/i18n.js", import.meta.url)),
      "utf8",
    );
    for (const key of [
      "发送格式",
      "HEX 格式错误：长度必须为偶数",
      "HEX 格式错误：含非法字符",
      "发送格式已切换为 HEX",
      "发送格式已切换为 ASCII",
      "HEX 报文，例如：5F 8D 52 B6",
      "HEX 报文，例如：5F8D52B6",
    ]) {
      // 中文字面量在两张词表各出现一次（key），英文词表还含译文行。
      expect(i18n, key).toContain(key);
    }
  });
});
