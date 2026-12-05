#!/usr/bin/env node
/**
 * USOPP 静态 DOM i18n 抽取工具（零新增依赖）。
 *
 * 设计依据：docs/09-i18n-design.md §5「静态节点抽取策略」、§9「WIRED 约束」。
 *
 * 硬性约束：
 *  1. 只往**开始标签**里插入 data-i18n* 属性，绝不改写任何中文原文文本、不增删元素；
 *  2. 跳过 <script>/<style>/<!-- -->/<svg> 子树、data-keywords、data-label、<option value>；
 *  3. 幂等：已有 data-i18n / data-i18n-scope / data-i18n-* 的节点不再重复插入；
 *  4. 不碰 WIRED 注释（它们是被跳过的 comment token，位置与文本保持不变）。
 *
 * 用法：
 *   node scripts/i18n-extract.mjs                 # 原地改写 index.html
 *   node scripts/i18n-extract.mjs --dry-run       # 只输出统计与预览，不写文件
 *   node scripts/i18n-extract.mjs --check         # 幂等/完整性门禁：需要改写时退出码 1
 *   node scripts/i18n-extract.mjs --keys out.json # 额外导出 key 清单（供词表翻译核对）
 *   node scripts/i18n-extract.mjs --html path     # 指定其它 HTML 文件
 */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(HERE, "..");
const DEFAULT_HTML = join(PROJECT_ROOT, "index.html");

/** 中日韩统一表意文字（含扩展 A 与兼容表意文字）。 */
const CJK_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/;

/** 整棵子树跳过的标签：脚本、样式、SVG 图标、模板。 */
const SKIP_TAGS = new Set(["script", "style", "svg", "noscript", "template"]);

/** HTML 空元素（无结束标签，不进栈）。 */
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

/** 允许翻译的属性白名单（设计 §5.1；data-keywords / data-label / value 均不在内）。 */
const ATTR_MARKERS = [
  { attr: "title", marker: "data-i18n-title" },
  { attr: "placeholder", marker: "data-i18n-placeholder" },
  { attr: "aria-label", marker: "data-i18n-aria-label" },
];

/** 语言选择 <option> 的原生名称：各语言保持自身名称，不标记（设计 §5.1）。 */
const LANGUAGE_OPTION_TEXTS = new Set(["简体中文", "繁體中文", "English"]);

const NAMED_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};

/**
 * 把 HTML 源文本里的实体解码成 DOM 文本节点实际看到的字符。
 * 引擎 applyLocale 比较的是 nodeValue / getAttribute 的解码结果，故 key 必须在解码空间。
 */
function decodeEntities(value) {
  return String(value).replace(/&(#x[\da-f]+|#\d+|[A-Za-z][A-Za-z0-9]+);/gi, (match, body) => {
    if (body[0] === "#") {
      const isHex = body[1] === "x" || body[1] === "X";
      const code = parseInt(body.slice(isHex ? 2 : 1), isHex ? 16 : 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    const decoded = NAMED_ENTITIES[body.toLowerCase()];
    return decoded === undefined ? match : decoded;
  });
}

/** 把解码后的字符串安全地写回 HTML 属性双引号内。 */
function escapeAttr(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * 读取从 start 开始的标签（兼容属性引号内的 '>'）。
 * @returns {{type:'tag', start:number, end:number, name:string, closing:boolean,
 *            selfClosing:boolean, raw:string}|null}
 */
function readTag(html, start) {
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
  let quote = null;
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
        closing,
        selfClosing: /\/\s*>$/.test(raw),
        raw,
      };
    }
    i += 1;
  }
  return null;
}

/**
 * 轻量分词：只产出 comment / tag / text 三类 token。
 * 不依赖任何 DOM 解析器，不会重写源码。
 */
function tokenize(html) {
  const tokens = [];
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
      const tag = readTag(html, i);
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

/** 解析开始标签内的属性（只取带值的属性；本项目的静态区无特殊布尔属性需求）。 */
function parseAttributes(raw) {
  const attrs = Object.create(null);
  const re = /([:\w-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g;
  let match = re.exec(raw);
  while (match) {
    const name = match[1].toLowerCase();
    const value = match[3] !== undefined ? match[3] : match[4] !== undefined ? match[4] : match[5];
    attrs[name] = value;
    match = re.exec(raw);
  }
  return attrs;
}

/** 计算新属性在开始标签中的插入位置与文本；自闭合标签需插在 '/' 之前。 */
function insertionForTag(tag, newAttrs) {
  if (newAttrs.length === 0) return null;
  const payload = ` ${newAttrs.join(" ")}`;
  if (tag.selfClosing) {
    const slash = tag.raw.lastIndexOf("/");
    return { pos: tag.start + slash, text: `${payload} ` };
  }
  return { pos: tag.start + tag.raw.lastIndexOf(">"), text: payload };
}

/**
 * 分析整份 HTML，构建轻量元素树并生成插入计划。
 * @returns {{tree:object, insertions:Array<{pos:number,text:string}>, stats:object, keys:string[]}}
 */
export function analyze(html) {
  const root = { type: "root", name: "#root", children: [], skip: false, attrs: {} };
  const stack = [root];
  const allElements = [];
  const stats = {
    textMarkers: 0,
    attrMarkers: { title: 0, placeholder: 0, "aria-label": 0 },
    scopeMarkers: 0,
    skipped: {
      svg: 0,
      scriptStyle: 0,
      comment: 0,
      dataKeywords: 0,
      dataLabel: 0,
      optionLanguage: 0,
      mixedText: 0,
      alreadyMarked: 0,
    },
    markableTextNodes: 0,
    uniqueKeys: 0,
    totalCjkChars: 0,
  };
  const keySet = new Set();

  for (const token of tokenize(html)) {
    if (token.type === "comment") {
      stats.skipped.comment += 1;
      continue;
    }
    if (token.type === "tag") {
      if (token.closing) {
        for (let s = stack.length - 1; s >= 1; s -= 1) {
          if (stack[s].name === token.name) {
            stack.length = s;
            break;
          }
        }
        continue;
      }
      const parent = stack[stack.length - 1];
      const skip = parent.skip || SKIP_TAGS.has(token.name);
      const attrs = parseAttributes(token.raw);
      const element = {
        type: "element",
        name: token.name,
        raw: token.raw,
        start: token.start,
        end: token.end,
        selfClosing: token.selfClosing,
        attrs,
        children: [],
        parent,
        skip,
        insertions: [],
      };
      parent.children.push(element);
      allElements.push(element);
      if (!token.selfClosing && !VOID_TAGS.has(token.name)) stack.push(element);
      continue;
    }
    // text token：仅保留含中文的直接文本节点，其余文本不参与标记判定。
    const parent = stack[stack.length - 1];
    if (parent.skip || !CJK_RE.test(token.value)) continue;
    parent.children.push({ type: "text", value: token.value, start: token.start, end: token.end });
  }

  const insertions = [];

  for (const element of allElements) {
    const attrs = element.attrs;
    if (element.skip) {
      // 区分 SVG 与 script/style，便于统计报告。
      let cursor = element.parent;
      let inSvg = element.name === "svg";
      let inCode = element.name === "script" || element.name === "style";
      while (cursor && cursor.type === "element") {
        if (cursor.name === "svg") inSvg = true;
        if (cursor.name === "script" || cursor.name === "style") inCode = true;
        cursor = cursor.parent;
      }
      if (inSvg) stats.skipped.svg += 1;
      else if (inCode) stats.skipped.scriptStyle += 1;
      continue;
    }

    // data-keywords / data-label：搜索元数据与 toast key，属性层不翻译（设计 §5.1）。
    if (attrs["data-keywords"] !== undefined) stats.skipped.dataKeywords += 1;
    if (attrs["data-label"] !== undefined) stats.skipped.dataLabel += 1;

    const hasTextMarker = attrs["data-i18n"] !== undefined;
    const hasScopeMarker = attrs["data-i18n-scope"] !== undefined;

    // 文本节点：只处理「恰好一个互不相同的中文直接文本节点」的元素。
    const textChildren = element.children.filter((child) => child.type === "text");
    const distinctKeys = [
      ...new Set(textChildren.map((child) => decodeEntities(child.value).trim())),
    ].filter((key) => key.length > 0 && CJK_RE.test(key));

    const isLanguageOption =
      element.name === "option" &&
      distinctKeys.length === 1 &&
      LANGUAGE_OPTION_TEXTS.has(distinctKeys[0]);

    if (distinctKeys.length > 0) {
      for (const key of distinctKeys) {
        for (const char of key) if (CJK_RE.test(char)) stats.totalCjkChars += 1;
      }
    }

    if (distinctKeys.length === 1 && !isLanguageOption) {
      stats.markableTextNodes += 1;
      if (hasTextMarker || hasScopeMarker) {
        stats.skipped.alreadyMarked += 1;
      } else {
        const key = distinctKeys[0];
        element.insertions.push(`data-i18n="${escapeAttr(key)}"`);
        stats.textMarkers += 1;
        keySet.add(key);
      }
    } else if (distinctKeys.length > 1) {
      // 混合内容（中文 + 数字 + 内联标签）：只加 scope，交给 T04 的 scope walker；
      // 不拆分节点、不新增元素，保证原始文本逐字节不变。
      stats.skipped.mixedText += 1;
      if (!hasScopeMarker) {
        element.insertions.push('data-i18n-scope=""');
        stats.scopeMarkers += 1;
      } else {
        stats.skipped.alreadyMarked += 1;
      }
    } else if (isLanguageOption) {
      stats.skipped.optionLanguage += 1;
    } else if (textChildren.length === 0 && distinctKeys.length === 0) {
      // 无中文直接文本属正常情况（容器元素），不计入 noChinese，避免噪声。
    }

    // 属性白名单：title / placeholder / aria-label。
    for (const { attr, marker } of ATTR_MARKERS) {
      const value = attrs[attr];
      if (value === undefined || !CJK_RE.test(decodeEntities(value))) continue;
      const key = decodeEntities(value).trim();
      if (!key) continue;
      if (attrs[marker] !== undefined) {
        stats.skipped.alreadyMarked += 1;
        continue;
      }
      element.insertions.push(`${marker}="${escapeAttr(key)}"`);
      stats.attrMarkers[attr] += 1;
      keySet.add(key);
    }

    if (element.insertions.length > 0) {
      const insertion = insertionForTag(element, element.insertions);
      if (insertion) insertions.push(insertion);
    }
  }

  // 位置降序应用，避免前面的插入改变后面的偏移。
  insertions.sort((a, b) => b.pos - a.pos);
  stats.uniqueKeys = keySet.size;

  return {
    tree: root,
    insertions,
    stats,
    keys: [...keySet].sort(),
  };
}

/** 把插入计划应用到源码；相同位置按计划顺序拼接（属性顺序稳定）。 */
export function applyInsertions(html, insertions) {
  const grouped = new Map();
  for (const item of insertions) {
    const current = grouped.get(item.pos) || [];
    current.push(item.text);
    grouped.set(item.pos, current);
  }
  let output = html;
  const positions = [...grouped.keys()].sort((a, b) => b - a);
  for (const pos of positions) {
    const text = grouped.get(pos).join("");
    output = output.slice(0, pos) + text + output.slice(pos);
  }
  return output;
}

/** 统计格式化，供 CLI 与报告使用。 */
export function formatStats(stats) {
  const s = stats;
  return [
    `文本标记 data-i18n           : ${s.textMarkers}`,
    `属性标记 data-i18n-*          : ${s.attrMarkers.title + s.attrMarkers.placeholder + s.attrMarkers["aria-label"]}` +
      ` (title ${s.attrMarkers.title} / placeholder ${s.attrMarkers.placeholder} / aria-label ${s.attrMarkers["aria-label"]})`,
    `混合内容 data-i18n-scope      : ${s.scopeMarkers}`,
    `可标记静态文本节点           : ${s.markableTextNodes}`,
    `唯一 key                     : ${s.uniqueKeys}`,
    `静态中文字符数               : ${s.totalCjkChars}`,
    `跳过 SVG / script+style / 注释: ${s.skipped.svg} / ${s.skipped.scriptStyle} / ${s.skipped.comment}`,
    `跳过 data-keywords/data-label: ${s.skipped.dataKeywords} / ${s.skipped.dataLabel}`,
    `跳过语言 option / 混合文本   : ${s.skipped.optionLanguage} / ${s.skipped.mixedText}`,
    `跳过已标记（幂等）           : ${s.skipped.alreadyMarked}`,
  ].join("\n");
}

function main() {
  const argv = process.argv.slice(2);
  const options = {
    dryRun: argv.includes("--dry-run"),
    check: argv.includes("--check"),
    html: DEFAULT_HTML,
    keysPath: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--html" && argv[i + 1]) options.html = resolve(argv[i + 1]);
    if (argv[i] === "--keys" && argv[i + 1]) options.keysPath = resolve(argv[i + 1]);
  }

  const source = readFileSync(options.html, "utf8");
  const { insertions, stats, keys } = analyze(source);

  process.stdout.write(`${formatStats(stats)}\n`);
  if (options.check) {
    if (insertions.length > 0) {
      process.stdout.write(`[check] 需要补充 ${insertions.length} 处标记，未写文件。\n`);
      process.exitCode = 1;
    } else {
      process.stdout.write("[check] 标记已是最新，幂等。\n");
    }
    return;
  }
  if (options.dryRun) {
    const preview = applyInsertions(source, insertions);
    process.stdout.write(`[dry-run] 将插入 ${insertions.length} 处属性，文件未改动。\n`);
    process.stdout.write(`[dry-run] 输出长度 ${source.length} → ${preview.length}\n`);
  } else {
    const output = applyInsertions(source, insertions);
    if (output !== source) writeFileSync(options.html, output, "utf8");
    process.stdout.write(`[write] ${options.html}：插入 ${insertions.length} 处属性。\n`);
  }
  if (options.keysPath) {
    writeFileSync(options.keysPath, `${JSON.stringify(keys, null, 2)}\n`, "utf8");
    process.stdout.write(`[keys] 已导出 ${keys.length} 个 key → ${options.keysPath}\n`);
  }
}

// 仅在作为 CLI 直接执行时运行 main；被 import 时只暴露纯函数。
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
