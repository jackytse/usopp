/**
 * 控制台长文本不破版的静态守卫。
 *
 * 两份 HTML 的 CSS 必须逐字节一致，且关键 flex 规则存在；renderConsole 的 DOM
 * 不在 WIRED 白名单，必须保持原样。末尾负向用例证明守卫确实能因缺少修复而失败。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ENTRY_PATH = fileURLToPath(new URL("../../index.html", import.meta.url));
const PROTOTYPE_PATH = fileURLToPath(
  new URL("../../docs/prototype/usopp-layout-prototype.html", import.meta.url),
);

const CSS_START = "  .console-line {";
const CSS_END = "  .parsed-block {";

/** 截取两份 HTML 中同一段 `.console-line` CSS。 */
function consoleCssOf(text: string, label: string): string {
  const start = text.indexOf(CSS_START);
  const end = text.indexOf(CSS_END);
  if (start < 0 || end < 0 || end <= start) {
    throw new Error(`${label} 缺少 .console-line CSS 段`);
  }
  return text.slice(start, end);
}

/** 读取单行 CSS 规则；找不到时返回 null 供守卫报错。 */
function ruleOf(css: string, selector: string): string | null {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) return null;
  const end = css.indexOf("\n", start);
  return css.slice(start, end < 0 ? css.length : end);
}

function hasProperty(rule: string, property: string, value: string): boolean {
  const normalized = rule.replace(/\s+/g, "");
  return normalized.includes(`${property}:${value.replace(/\s+/g, "")};`);
}

/** 缺少任一条修复规则就抛错——负向用例据此验证守卫有效。 */
function assertConsoleLayoutCss(css: string, label: string): void {
  const line = ruleOf(css, ".console-line");
  if (!line) throw new Error(`${label}: 缺少 .console-line 基础规则`);
  for (const [property, value] of [
    ["display", "flex"],
    ["white-space", "pre-wrap"],
    ["word-break", "break-all"],
  ]) {
    if (!hasProperty(line, property, value)) {
      throw new Error(`${label}: .console-line 缺少 ${property}: ${value}`);
    }
  }

  const expectations: Array<[string, Array<[string, string]>]> = [
    [
      ".console-line .dir.sys",
      [
        ["flex", "0 1 auto"],
        ["min-width", "0"],
      ],
    ],
    [
      ".console-line .payload",
      [
        ["flex", "1 1 auto"],
        ["min-width", "0"],
      ],
    ],
    [
      ".console-line .sys-addr",
      [
        ["flex", "0 0 auto"],
        ["white-space", "nowrap"],
      ],
    ],
    [
      ".console-line .sys-act",
      [
        ["flex", "0 0 auto"],
        ["white-space", "nowrap"],
        ["margin-left", "auto"],
      ],
    ],
  ];
  for (const [selector, properties] of expectations) {
    const rule = ruleOf(css, selector);
    if (!rule) throw new Error(`${label}: 缺少 ${selector} 规则`);
    for (const [property, value] of properties) {
      if (!hasProperty(rule, property, value)) {
        throw new Error(`${label}: ${selector} 缺少 ${property}: ${value}`);
      }
    }
  }
}

const ENTRY_MARKERS = [
  '<span class="dir sys">[\' + esc(e.sys)',
  '<span class="sys-addr">\' + esc(e.addr)',
  "<span class=\"sys-act '",
];

describe("控制台长文本 CSS 守卫", () => {
  it("两份 HTML 的 .console-line CSS 逐字节一致且含完整修复", () => {
    const entry = readFileSync(ENTRY_PATH, "utf8");
    const prototype = readFileSync(PROTOTYPE_PATH, "utf8");
    const entryCss = consoleCssOf(entry, "index.html");
    const prototypeCss = consoleCssOf(prototype, "原型 HTML");
    expect(entryCss).toBe(prototypeCss);
    assertConsoleLayoutCss(entryCss, "index.html");
    assertConsoleLayoutCss(prototypeCss, "原型 HTML");
  });

  it("renderConsole 的 DOM 保持原样，未把长文本包进新结构", () => {
    for (const [path, label] of [
      [ENTRY_PATH, "index.html"],
      [PROTOTYPE_PATH, "原型 HTML"],
    ]) {
      const text = readFileSync(path, "utf8");
      for (const marker of ENTRY_MARKERS) {
        expect(text.includes(marker), `${label} 应保留 renderConsole 原始 DOM: ${marker}`).toBe(
          true,
        );
      }
    }
  });

  it("负向验证：删除 min-width:0 后守卫必须失败", () => {
    const css = consoleCssOf(readFileSync(ENTRY_PATH, "utf8"), "index.html");
    const broken = css.replace("min-width: 0;", "");
    expect(broken).not.toBe(css);
    expect(() => assertConsoleLayoutCss(broken, "失效样本")).toThrow(/min-width/);
  });
});
