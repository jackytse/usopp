import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";

/**
 * T02 静态 DOM 抽取覆盖守卫。
 *
 * 本 spec 独立于 scripts/i18n-extract.mjs 实现一套最小扫描器，避免"实现与断言同源"
 * 导致误判。守卫四件事：
 *  1. 静态中文文本/属性标记覆盖率；
 *  2. zh-CN 下 DOM 文本与改造前逐字一致（引擎在本 spec 内真实跑一遍 applyLocale）；
 *  3. SVG / script / style / HTML 注释零误伤；
 *  4. WIRED 锚点 27 对（54 个）与 HEAD 顺序、配对关系一致。
 */

const HTML_PATH = fileURLToPath(new URL("../../index.html", import.meta.url));
const ENGINE_PATH = fileURLToPath(new URL("../../public/i18n.js", import.meta.url));
const HTML = readFileSync(HTML_PATH, "utf8");
const ENGINE_SOURCE = readFileSync(ENGINE_PATH, "utf8");

/** 改造前（T01 完成、T02 未开始）静态区文本 sha256；改动原文必须同步更新此常量。 */
// T04：设置页语言描述去掉「原型界面保持中文演示」假文案，改为「选择应用显示语言，立即生效」。
// 后续其它成员加入「源码 · CNB / 源码 · GitHub」设置项，静态文本指纹随之更新；
// T02 已有的静态区原文逐字未动。本常量仅作静态文本基线，新增静态节点时同步更新。
// 移除三处「交互原型」提示文案与 FAQ 中的原型说明后，静态区文本基线同步更新。
// 设置-更新页新增「更新源」下拉（CNB / GitHub，默认 CNB）后再次同步更新。
// 关于页移除重复的「检查更新」按钮，仅保留版本信息后再次同步更新。
// 使用说明弹窗按当前实现更新过时文案（分页/虚拟滚动、UDP 目标与状态栏、协议切换、
// 手动发送无复选框、FAQ 无「是否转发」开关），并补充「⑥ 窗口与语言」后再次同步更新。
// 托盘菜单文案改「显示窗口」后静态文本同步更新。
// 手动发送区新增「发送格式」切换控件（含 ASCII/HEX 选项与提示文案）后再次同步更新。
const BASELINE_STATIC_TEXT_SHA256 =
  "edbc8fd0a7704f7a41b34fcec3540a09617c4478f9548dd99ebca59e829d4ab8";
/** HEAD 中 54 个 WIRED 锚点的有序指纹（27 对 BEGIN/END）。 */
const BASELINE_WIRED_SEQUENCE =
  "BEGIN:toggleRunStaticLabel END:toggleRunStaticLabel " +
  "BEGIN:helpMultiTaskText END:helpMultiTaskText " +
  "BEGIN:relayDefaultsSetting END:relayDefaultsSetting " +
  "BEGIN:taskPersistenceBootstrap END:taskPersistenceBootstrap " +
  "BEGIN:prototypeDefaultSettings END:prototypeDefaultSettings " +
  "BEGIN:terminalStatusLabel END:terminalStatusLabel " +
  "BEGIN:confirmRename END:confirmRename " +
  "BEGIN:addMenu END:addMenu " +
  "BEGIN:saveParams END:saveParams " +
  "BEGIN:syncRelay END:syncRelay " +
  "BEGIN:toggleRun END:toggleRun " +
  "BEGIN:autoScrollChange END:autoScrollChange " +
  "BEGIN:consoleAutoScroll END:consoleAutoScroll " +
  "BEGIN:clearData END:clearData " +
  "BEGIN:exportData END:exportData " +
  "BEGIN:configGridInput END:configGridInput " +
  "BEGIN:configGridClick END:configGridClick " +
  "BEGIN:send END:send " +
  "BEGIN:clearHistory END:clearHistory " +
  "BEGIN:quickUpdateBtn END:quickUpdateBtn " +
  "BEGIN:settingsChange END:settingsChange " +
  "BEGIN:checkUpdateButtons END:checkUpdateButtons " +
  "BEGIN:exportConfig END:exportConfig " +
  "BEGIN:clearHistoryAll END:clearHistoryAll " +
  "BEGIN:clearAllLogs END:clearAllLogs " +
  "BEGIN:randomStream END:randomStream " +
  "BEGIN:chartsResize END:chartsResize";

const CJK_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/;
const SKIP_TAGS = new Set(["script", "style", "svg", "noscript", "template"]);
const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);
const ATTR_MARKERS: Array<{ attr: string; marker: string }> = [
  { attr: "title", marker: "data-i18n-title" },
  { attr: "placeholder", marker: "data-i18n-placeholder" },
  { attr: "aria-label", marker: "data-i18n-aria-label" },
];
const LANGUAGE_OPTION_TEXTS = new Set(["简体中文", "繁體中文", "English"]);
const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};

interface Token {
  type: "comment" | "tag" | "text";
  start: number;
  end: number;
  raw?: string;
  value?: string;
  name?: string;
  closing?: boolean;
  selfClosing?: boolean;
}

interface ElementInfo {
  name: string;
  raw: string;
  attrs: Record<string, string>;
  texts: string[];
  skip: boolean;
  parent: ElementInfo | null;
}

function decodeEntities(value: string): string {
  return value.replace(/&(#x[\da-f]+|#\d+|[A-Za-z][A-Za-z0-9]+);/gi, (match, body: string) => {
    if (body[0] === "#") {
      const isHex = body[1] === "x" || body[1] === "X";
      const code = Number.parseInt(body.slice(isHex ? 2 : 1), isHex ? 16 : 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });
}

/** 读取一个标签 token（兼容引号内的 '>'）；失败返回 null。 */
function readTagToken(html: string, start: number): Token | null {
  let i = start + 1;
  let closing = false;
  if (html[i] === "/") {
    closing = true;
    i += 1;
  }
  if (!/[A-Za-z]/.test(html[i] || "")) return null;
  const nameStart = i;
  while (i < html.length && /[\w:-]/.test(html[i])) i += 1;
  const name = html.slice(nameStart, i).toLowerCase();
  let quote: string | null = null;
  while (i < html.length) {
    const char = html[i];
    if (quote) {
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === ">") {
      const raw = html.slice(start, i + 1);
      return {
        type: "tag",
        start,
        end: i + 1,
        name,
        raw,
        closing,
        selfClosing: /\/\s*>$/.test(raw),
      };
    }
    i += 1;
  }
  return null;
}

/** 与抽取工具相同思路的最小分词器（独立实现，用于交叉验证）。 */
function tokenize(html: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < html.length) {
    if (html.startsWith("<!--", i)) {
      const close = html.indexOf("-->", i + 4);
      const end = close < 0 ? html.length : close + 3;
      tokens.push({ type: "comment", start: i, end, raw: html.slice(i, end) });
      i = end;
      continue;
    }
    if (html[i] === "<") {
      const tag = readTagToken(html, i);
      if (tag) {
        tokens.push(tag);
        i = tag.end;
        continue;
      }
      tokens.push({ type: "text", start: i, end: i + 1, value: "<" });
      i += 1;
      continue;
    }
    const next = html.indexOf("<", i);
    const end = next < 0 ? html.length : next;
    tokens.push({ type: "text", start: i, end, value: html.slice(i, end) });
    i = end;
  }
  return tokens;
}

function parseAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([:\w-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g;
  let match = re.exec(raw);
  while (match) {
    const value = match[3] ?? match[4] ?? match[5] ?? "";
    attrs[match[1].toLowerCase()] = value;
    match = re.exec(raw);
  }
  return attrs;
}

function scanElements(html: string): ElementInfo[] {
  const elements: ElementInfo[] = [];
  const stack: ElementInfo[] = [];
  for (const token of tokenize(html)) {
    if (token.type === "comment") continue;
    if (token.type === "tag") {
      if (token.closing) {
        for (let s = stack.length - 1; s >= 0; s -= 1) {
          if (stack[s].name === token.name) {
            stack.length = s;
            break;
          }
        }
        continue;
      }
      const parent = stack[stack.length - 1] ?? null;
      const info: ElementInfo = {
        name: token.name ?? "",
        raw: token.raw ?? "",
        attrs: parseAttrs(token.raw ?? ""),
        texts: [],
        skip: (parent?.skip ?? false) || SKIP_TAGS.has(token.name ?? ""),
        parent,
      };
      elements.push(info);
      if (!token.selfClosing && !VOID_TAGS.has(info.name)) stack.push(info);
      continue;
    }
    const parent = stack[stack.length - 1];
    if (parent && !parent.skip && CJK_RE.test(token.value ?? "")) {
      parent.texts.push(token.value ?? "");
    }
  }
  return elements;
}

/** 去掉所有标签/注释/脚本/样式/SVG 后拼接静态区文本，用作"原文未改"指纹。 */
function staticText(html: string): string {
  const bodyStart = html.indexOf("<body>");
  const scriptStart = html.indexOf("<script>", bodyStart);
  let region = html.slice(bodyStart, scriptStart);
  region = region.replace(/<!--[\s\S]*?-->/g, "");
  region = region.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
  region = region.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");
  region = region.replace(/<svg\b[\s\S]*?<\/svg>/gi, "");
  return region.replace(/<[^>]*>/g, "");
}

interface MockNode {
  nodeType: number;
  nodeValue: string | null;
}

interface MockElement {
  nodeType: number;
  attrs: Record<string, string>;
  childNodes: MockNode[];
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
}

function makeMockElement(attrs: Record<string, string>, children: MockNode[] = []): MockElement {
  return {
    nodeType: 1,
    attrs: { ...attrs },
    childNodes: children,
    getAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    },
    setAttribute(name: string, value: string) {
      this.attrs[name] = String(value);
    },
  };
}

/** 最小 DOM stub，让真实 public/i18n.js 在 node 下执行 applyLocale。 */
function createEngine(elements: MockElement[]) {
  const store = new Map<string, string>();
  const documentStub = {
    documentElement: { lang: "zh-CN" },
    querySelectorAll(selector: string) {
      const match = /^\[([\w-]+)\]$/.exec(selector);
      if (!match) return [];
      return elements.filter((el) => Object.prototype.hasOwnProperty.call(el.attrs, match[1]));
    },
    createTreeWalker(root: { childNodes: Array<{ nodeType: number; nodeValue: string | null }> }) {
      const nodes: Array<{ nodeType: number; nodeValue: string | null }> = [];
      const walk = (node: {
        childNodes?: Array<{ nodeType: number; nodeValue: string | null }>;
        nodeType?: number;
      }) => {
        if (node.nodeType === 3) {
          nodes.push(node as { nodeType: number; nodeValue: string | null });
          return;
        }
        (node.childNodes ?? []).forEach(walk);
      };
      walk(root);
      let index = -1;
      return { nextNode: () => (index + 1 < nodes.length ? nodes[++index] : null) };
    },
  };
  const win: {
    USOPP_I18N?: {
      getLocale(): string;
      applyLocale(root?: unknown): void;
      dictionaries: Record<string, Record<string, string>>;
    };
    localStorage: {
      getItem(key: string): string | null;
      setItem(key: string, value: string): void;
    };
    document: typeof documentStub;
  } = {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, String(value));
      },
    },
    document: documentStub,
  };
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  new Function("window", ENGINE_SOURCE)(win);
  return { api: win.USOPP_I18N!, documentStub };
}

// 动态值节点：文本由 renderStatusbar()/renderOverview() 的 tr() + syncDynamicI18n() 按状态生成，
// 不能带静态 data-i18n——否则 applyLocale() 第 1 步会在切语言瞬间用静态 key 覆盖动态值，
// 造成停机态语义反转（停机任务显示 Connected / Stop Forwarding）。它们从静态叶子候选中排除，
// 并由下方「动态值节点不得带 data-i18n 标记」断言单独守护（不放宽整体断言强度）。
const RUNTIME_VALUE_NODE_IDS = new Set(["toggleRun", "barPlatform", "barTerminal"]);

const ALL_ELEMENTS = scanElements(HTML);
const TEXT_CANDIDATES = ALL_ELEMENTS.filter((el) => {
  if (el.skip || SKIP_TAGS.has(el.name)) return false;
  if (el.attrs["id"] && RUNTIME_VALUE_NODE_IDS.has(el.attrs["id"])) return false;
  const keys = [
    ...new Set(
      el.texts.map((raw) => decodeEntities(raw).trim()).filter((key) => key && CJK_RE.test(key)),
    ),
  ];
  return keys.length === 1 && !(el.name === "option" && LANGUAGE_OPTION_TEXTS.has(keys[0]));
});

describe("T02 · 静态 DOM i18n 标记覆盖守卫", () => {
  it("静态中文叶子节点标记率 100%，且 data-i18n 值解码后等于原文", () => {
    expect(TEXT_CANDIDATES.length).toBeGreaterThanOrEqual(250);
    const unmarked: string[] = [];
    for (const el of TEXT_CANDIDATES) {
      const expected = decodeEntities(el.texts[0]).trim();
      const actual = el.attrs["data-i18n"];
      if (actual === undefined || decodeEntities(actual) !== expected) {
        unmarked.push(`${el.name}: ${actual ?? "<无标记>"} != ${expected}`);
      }
    }
    expect(unmarked).toEqual([]);
  });

  it("所有 data-i18n* 标记 key（含 scope 内嵌套节点）在两表均存在", () => {
    const { api } = createEngine([]);
    const en = api.dictionaries["en-US"] ?? {};
    const tw = api.dictionaries["zh-TW"] ?? {};
    const keys = new Set<string>();
    for (const el of ALL_ELEMENTS) {
      if (el.skip) continue;
      for (const [name, value] of Object.entries(el.attrs)) {
        // data-i18n-boot 是 failsafe 属性；data-i18n-scope 的 value 恒为空串，不是 key。
        if (!name.startsWith("data-i18n") || name === "data-i18n-boot") continue;
        if (!value.trim()) continue;
        keys.add(value);
      }
    }
    expect(keys.size).toBeGreaterThan(250);
    const missing = [...keys].filter(
      (key) =>
        !Object.prototype.hasOwnProperty.call(en, key) ||
        !Object.prototype.hasOwnProperty.call(tw, key),
    );
    expect(missing).toEqual([]);
  });

  it("scope 容器内直接文本节点（多文本节点混排）同样命中两表", () => {
    const { api } = createEngine([]);
    const en = api.dictionaries["en-US"] ?? {};
    const tw = api.dictionaries["zh-TW"] ?? {};
    const missing: string[] = [];
    let candidates = 0;
    for (const el of ALL_ELEMENTS) {
      if (el.skip || el.attrs["data-i18n-scope"] === undefined) continue;
      // 只检查该容器的直接文本节点：子元素自带 data-i18n 的由上一条断言覆盖。
      for (const raw of el.texts) {
        const key = decodeEntities(raw).trim();
        if (!key || !CJK_RE.test(key)) continue;
        candidates += 1;
        if (
          !Object.prototype.hasOwnProperty.call(en, key) ||
          !Object.prototype.hasOwnProperty.call(tw, key)
        ) {
          missing.push(key);
        }
      }
    }
    expect(candidates).toBeGreaterThan(20);
    expect(missing).toEqual([]);
  });

  it("动态值节点不得带 data-i18n 标记（切语言瞬间停机态反转回归）", () => {
    for (const el of ALL_ELEMENTS) {
      const id = el.attrs["id"];
      if (!id || !RUNTIME_VALUE_NODE_IDS.has(id)) continue;
      expect(el.attrs["data-i18n"], `#${id} 不应有静态 data-i18n`).toBeUndefined();
    }
    // 三个动态值节点必须仍存在于运行时入口（防止被整段删除蒙混过关）。
    for (const id of RUNTIME_VALUE_NODE_IDS) {
      expect(HTML, `#${id} 缺失`).toContain(`id="${id}"`);
    }
  });

  it("title / placeholder / aria-label 中文属性全部有对应 data-i18n-* 标记", () => {
    const unmarked: string[] = [];
    let candidates = 0;
    for (const el of ALL_ELEMENTS) {
      if (el.skip || SKIP_TAGS.has(el.name)) continue;
      for (const { attr, marker } of ATTR_MARKERS) {
        const value = el.attrs[attr];
        if (value === undefined || !CJK_RE.test(decodeEntities(value))) continue;
        candidates += 1;
        const actual = el.attrs[marker];
        if (actual === undefined || decodeEntities(actual) !== decodeEntities(value).trim()) {
          unmarked.push(`${attr}: ${actual ?? "<无标记>"} != ${value}`);
        }
      }
    }
    expect(candidates).toBeGreaterThanOrEqual(38);
    expect(unmarked).toEqual([]);
  });

  it("zh-CN 下 applyLocale 对所有标记节点零改动（原文逐字保留）", () => {
    const mocks: MockElement[] = TEXT_CANDIDATES.map((el) => {
      const key = decodeEntities(el.texts[0]).trim();
      return makeMockElement({ "data-i18n": el.attrs["data-i18n"] ?? key }, [
        { nodeType: 3, nodeValue: el.texts[0] },
      ]);
    });
    for (const el of ALL_ELEMENTS) {
      if (el.skip) continue;
      for (const { attr, marker } of ATTR_MARKERS) {
        const value = el.attrs[marker];
        if (value === undefined) continue;
        mocks.push(makeMockElement({ [marker]: value, [attr]: el.attrs[attr] ?? "" }, []));
      }
    }
    const { api } = createEngine(mocks);
    expect(api.getLocale()).toBe("zh-CN");
    api.applyLocale();

    let index = 0;
    for (const el of TEXT_CANDIDATES) {
      const mock = mocks[index++];
      expect(mock.childNodes[0].nodeValue).toBe(el.texts[0]);
    }
    for (const el of ALL_ELEMENTS) {
      if (el.skip) continue;
      for (const { attr, marker } of ATTR_MARKERS) {
        if (el.attrs[marker] === undefined) continue;
        const mock = mocks[index++];
        expect(mock.attrs[attr]).toBe(el.attrs[attr] ?? "");
      }
    }
  });

  it("静态区文本指纹与改造前完全一致（只加属性、不改原文）", () => {
    const hash = createHash("sha256").update(staticText(HTML)).digest("hex");
    expect(hash).toBe(BASELINE_STATIC_TEXT_SHA256);
    // 被静态断言类 spec 依赖的字面量必须仍在。
    for (const sample of ["中转任务", "开始监听", "收发报文", "布局重设计交互原型"]) {
      expect(HTML).toContain(sample);
    }
  });

  it("SVG / script / style / HTML 注释内零 data-i18n 标记", () => {
    const forbidden =
      /<!--[\s\S]*?-->|<style\b[^>]*>[\s\S]*?<\/style>|<script\b[^>]*>[\s\S]*?<\/script>|<svg\b[\s\S]*?<\/svg>/g;
    const regions = HTML.match(forbidden) ?? [];
    expect(regions.length).toBeGreaterThan(20);
    for (const region of regions) {
      // data-i18n-boot 是 T01 failsafe 属性，不是翻译标记。
      expect(region).not.toMatch(/data-i18n(?!-boot)\s*=/);
    }
    for (const el of ALL_ELEMENTS) {
      if (!el.skip) continue;
      expect(el.raw).not.toMatch(/data-i18n(?!-boot)\s*=/);
    }
  });

  it("WIRED 锚点 27 对（54 个）与 HEAD 顺序及配对关系一致", () => {
    const anchors = [...HTML.matchAll(/__USOPP_WIRED_(BEGIN|END)__\s+([A-Za-z0-9_]+)/g)].map(
      (match) => `${match[1]}:${match[2]}`,
    );
    expect(anchors).toHaveLength(54);
    expect(anchors.filter((a) => a.startsWith("BEGIN:")).length).toBe(27);
    expect(anchors.filter((a) => a.startsWith("END:")).length).toBe(27);
    expect(anchors.join(" ")).toBe(BASELINE_WIRED_SEQUENCE);
    for (let i = 0; i < anchors.length; i += 2) {
      expect(anchors[i].startsWith("BEGIN:")).toBe(true);
      expect(anchors[i + 1]).toBe(anchors[i].replace("BEGIN:", "END:"));
    }
  });

  it("搜索关键词与 toast key 属性本身未被标记（数据性文案不翻）", () => {
    for (const el of ALL_ELEMENTS) {
      for (const name of ["data-keywords", "data-label"]) {
        const value = el.attrs[name];
        if (value === undefined) continue;
        // 元素可见文字仍可翻译，但关键词/key 属性值不得成为任何 data-i18n* 的 key。
        for (const [attrName, attrValue] of Object.entries(el.attrs)) {
          if (attrName.startsWith("data-i18n")) expect(attrValue).not.toBe(value);
        }
      }
    }
    expect(HTML).toContain('data-keywords="语言 字体 开机 托盘 锁屏 休眠 代理"');
    expect(HTML).toContain('data-label="界面语言"');
  });
});
