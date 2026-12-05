/**
 * TA200 0x0F02 假关机心跳「电量百分比」解析回归。
 *
 * 从根 index.html 抽取自包含的 classic 原型代码段（pad … parseMessage）在 Node 中原文执行，
 * 确保测的是用户实际运行的解析函数，而不是另写一份镜像实现。抽取区间仅含纯函数/常量与数据，
 * 无 DOM / window 依赖；build808 为通用组帧函数，可直接生成自造合规样例帧。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ENTRY_PATH = fileURLToPath(new URL("../../index.html", import.meta.url));
const html = readFileSync(ENTRY_PATH, "utf8");

type Parsed = {
  title: string;
  note: string;
  fields: Array<[string, string]>;
};

type ParserBridge = {
  build808: (msgId: number, body: number[], phone?: string, seq?: number) => string;
  parseMessage: (e: { hex: string; dir?: string; t?: number }, protocol: string) => Parsed | null;
};

/** 抽取 index.html 中从 pad 到 parseMessage 结束（buildParseDetail 之前）的代码并在 Node 执行。 */
function loadBridge(): ParserBridge {
  const start = html.indexOf("  const pad = (n, w) =>");
  const end = html.indexOf("  function buildParseDetail(e, protocol) {", start);
  if (start < 0 || end < 0) throw new Error("index.html 中未找到解析器代码段边界");
  const code = html.slice(start, end);
  const factory = new Function(`${code}\nreturn { build808, parseMessage };`) as () => ParserBridge;
  return factory();
}

const bridge = loadBridge();
const PHONE = "013050108144";

/** 用通用组帧函数生成 0x0F02 假关机心跳样例帧；body 直接是电量字节（可传多字节测多余字节）。 */
function heartbeatFrame(battery: number | number[]): { hex: string } {
  const body = Array.isArray(battery) ? battery : [battery];
  return { hex: bridge.build808(0x0f02, body, PHONE, 7) };
}

function fieldOf(parsed: Parsed | null, name: string): string | undefined {
  const hit = parsed?.fields.find(([key]) => key === name);
  return hit?.[1];
}

describe("TA200 0x0F02 假关机心跳电量解析", () => {
  it("MSG_NAMES 已注册 0x0F02 消息名", () => {
    expect(html).toContain("0x0F02: 'TA200 假关机心跳'");
  });

  const batteryCases: Array<[number, string]> = [
    [0, "0%"],
    [1, "1%"],
    [50, "50%"],
    [100, "100%"],
  ];
  it.each(batteryCases)("电量 %i 解析为 %s（字段级断言）", (battery, expected) => {
    const parsed = bridge.parseMessage(heartbeatFrame(battery), "ta200");
    expect(parsed).not.toBeNull();
    expect(fieldOf(parsed, "电量")).toBe(expected);
    expect(parsed!.note).toContain("校验 通过");
    expect(parsed!.title).toContain("TA200 假关机心跳");
  });

  it("超范围电量 0xFF=255 给出异常提示", () => {
    const parsed = bridge.parseMessage(heartbeatFrame(0xff), "ta200");
    expect(fieldOf(parsed, "电量")).toBe("255%（超范围）");
  });

  it("空消息体给出明确的电量数据缺失提示，不静默", () => {
    const parsed = bridge.parseMessage({ hex: bridge.build808(0x0f02, [], PHONE, 7) }, "ta200");
    expect(fieldOf(parsed, "电量")).toBe("电量数据缺失");
    expect(parsed!.note).toContain("电量数据缺失");
  });

  it("多余字节按首字节解析电量，并在 note 标注多余字节数", () => {
    const parsed = bridge.parseMessage(heartbeatFrame([42, 0xaa, 0xbb]), "ta200");
    expect(fieldOf(parsed, "电量")).toBe("42%");
    expect(parsed!.note).toContain("多余 2 B");
  });

  it("非 ta200 协议下 0x0F02 按通用消息体展示，不套用 TA200 电量语义", () => {
    const parsed = bridge.parseMessage(heartbeatFrame(60), "jt808_2013");
    expect(parsed).not.toBeNull();
    expect(fieldOf(parsed, "电量")).toBeUndefined();
    expect(fieldOf(parsed, "消息体")).toBe("3C");
  });

  it("0x0002 心跳的录音状态解析未受影响", () => {
    const parsed = bridge.parseMessage({ hex: bridge.build808(0x0002, [2], PHONE, 9) }, "ta200");
    expect(fieldOf(parsed, "录音状态")).toBe("声控录音");
    expect(fieldOf(parsed, "电量")).toBeUndefined();
  });
});
