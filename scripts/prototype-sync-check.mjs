#!/usr/bin/env node
/**
 * @deprecated 已归档停用（Vue 上线 / T02 双轨检查退役）。
 *
 * 本脚本曾用于双轨一致性检查：比对 index.html 与冻结原型的非 WIRED 区域逐字节一致。
 * 用户决策 4「双轨检查立即退役」：package.json 中 check:prototype /
 * check:prototype:wired 两条 script 已删除，CI 从未调用本脚本，现仅作归档保留。
 * 不再维护、不再接线；原型与 bridge 也不再要求与任何文件保持同步。
 * 冻结参考：docs/prototype/usopp-layout-prototype.html（只读，勿改）。
 */
/**
 * 原型源码一致性守护。
 *
 * 默认 strict：index.html 必须与冻结原型逐字节一致（T01/P0 验收）。
 * --allow-wired：仅允许已在 WIRED_REGIONS 登记的 handler 区域内部差异，
 *   以及唯一的 bridge script 标签；CSS、SVG symbols、DOM、文案、图标、
 *   script 框架与所有未登记区域仍逐字节比对（T04/P1 验收）。
 *
 * 只使用 Node 内置 fs/crypto/path，不新增依赖，不修改任何文件。
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE_PATH = resolve(ROOT, "docs/prototype/usopp-layout-prototype.html");
const ENTRY_PATH = resolve(ROOT, "index.html");

/** T04 在 index.html 末尾追加的唯一 bridge 引入行（含换行，移除后须回到原型文本）。 */
const BRIDGE_TAG = '<script type="module" src="/src/prototypeBridge.ts"></script>\n';

/**
 * 允许改写的区域清单。start/end 是冻结原型中唯一存在的稳定边界文本；
 * 校验时把两个文件中边界之间的内容统一替换为规范化 token 后比对。
 * index.html 中每个区域的正文必须以 begin 开头、以 endMarker 结尾，
 * 且 begin/endMarker 各出现一次——防止未登记的改写混入。
 */
const WIRED_REGIONS = [
  {
    name: "toggleRunStaticLabel",
    // 刷新按钮已移除，start 锚点前移到它上一条稳定的「删除」按钮；两份 HTML 均唯一。
    start:
      '                <button class="btn sm" id="deleteFromOverview" title="删除当前任务"><svg class="icon sm"><use href="#i-trash"/></svg>删除</button>\n',
    end: '\n              </div>\n            </div>\n\n            <div class="stats" id="statRow"></div>',
    begin: "<!-- __USOPP_WIRED_BEGIN__ toggleRunStaticLabel -->",
    endMarker: "<!-- __USOPP_WIRED_END__ toggleRunStaticLabel -->",
  },
  {
    name: "helpMultiTaskText",
    start: "      <h3>⑤ 多任务与参数</h3>\n",
    end: "\n      <h3>常见问题</h3>",
    begin: "<!-- __USOPP_WIRED_BEGIN__ helpMultiTaskText -->",
    endMarker: "<!-- __USOPP_WIRED_END__ helpMultiTaskText -->",
  },
  {
    name: "relayDefaultsSetting",
    start: '        <section class="settings-pane" data-pane="relay">\n',
    end: '\n          <div class="settings-group-label">数据展示</div>',
    begin: "<!-- __USOPP_WIRED_BEGIN__ relayDefaultsSetting -->",
    endMarker: "<!-- __USOPP_WIRED_END__ relayDefaultsSetting -->",
  },
  {
    name: "terminalStatusLabel",
    start: "  function renderOverview() {\n",
    end: "\n  function renderAll() {",
    begin: "  /* __USOPP_WIRED_BEGIN__ terminalStatusLabel */\n",
    endMarker: "  /* __USOPP_WIRED_END__ terminalStatusLabel */\n",
  },
  {
    name: "taskPersistenceBootstrap",
    start: "  let activeId = 't1';\n",
    end: "\n  let viewName = 'overview';",
    begin: "  /* __USOPP_WIRED_BEGIN__ taskPersistenceBootstrap */\n",
    endMarker: "  /* __USOPP_WIRED_END__ taskPersistenceBootstrap */\n",
  },
  {
    name: "prototypeDefaultSettings",
    start: "  const defaultAppSettings = {\n",
    end: "\n  const appSettings = Object.assign({}, defaultAppSettings);",
    begin: "  /* __USOPP_WIRED_BEGIN__ prototypeDefaultSettings */\n",
    endMarker: "  /* __USOPP_WIRED_END__ prototypeDefaultSettings */\n",
  },
  {
    name: "confirmRename",
    start: "  function confirmRename() {\n",
    end: "\n\n  // ---------- 事件 ----------",
    begin: "  /* __USOPP_WIRED_BEGIN__ confirmRename */\n",
    endMarker: "  /* __USOPP_WIRED_END__ confirmRename */\n",
  },
  {
    name: "syncRelay",
    start: "  $('#toggleRun').addEventListener('click', () => toggleRun());\n",
    end: "\n  function toggleRun() {",
    begin: "  /* __USOPP_WIRED_BEGIN__ syncRelay */\n",
    endMarker: "  /* __USOPP_WIRED_END__ syncRelay */\n",
  },
  {
    name: "toggleRun",
    start: "  function toggleRun() {\n",
    end: "\n  $('#dataSearch').addEventListener('input', renderConsole);",
    begin: "  /* __USOPP_WIRED_BEGIN__ toggleRun */\n",
    endMarker: "  /* __USOPP_WIRED_END__ toggleRun */\n",
  },
  {
    name: "saveParams",
    start: "  $('#saveParams').addEventListener('click', () => ",
    end: "\n  $('#toggleRun').addEventListener('click', () => toggleRun());",
    begin: "/* __USOPP_WIRED_BEGIN__ saveParams */ ",
    endMarker: "/* __USOPP_WIRED_END__ saveParams */ ",
  },
  {
    name: "autoScrollChange",
    start: "  $('#autoScroll').addEventListener('change', (e) => {\n",
    end: "\n  function copyText(text) {",
    begin: "  /* __USOPP_WIRED_BEGIN__ autoScrollChange */\n",
    endMarker: "  /* __USOPP_WIRED_END__ autoScrollChange */\n",
  },
  {
    name: "consoleAutoScroll",
    start: "  // 用户向上滚动报文区时自动关闭自动滚动；程序自身的滚动不触发此逻辑\n",
    end: "\n  $('#hexToggle').addEventListener",
    begin: "  /* __USOPP_WIRED_BEGIN__ consoleAutoScroll */\n",
    endMarker: "  /* __USOPP_WIRED_END__ consoleAutoScroll */\n",
  },
  {
    name: "clearData",
    start: "  $('#clearData').addEventListener('click', () => ",
    end: "\n  $('#exportData').addEventListener('click', () => {",
    begin: "/* __USOPP_WIRED_BEGIN__ clearData */ ",
    endMarker: "/* __USOPP_WIRED_END__ clearData */ ",
  },
  {
    name: "exportData",
    start: "  $('#exportData').addEventListener('click', () => {\n",
    end: "\n  $('#configGrid').addEventListener('input', (e) => {",
    begin: "  /* __USOPP_WIRED_BEGIN__ exportData */\n",
    endMarker: "  /* __USOPP_WIRED_END__ exportData */\n",
  },
  {
    name: "configGridInput",
    start: "  $('#configGrid').addEventListener('input', (e) => {\n",
    end: "\n  $('#configGrid').addEventListener('click', (e) => {",
    begin: "  /* __USOPP_WIRED_BEGIN__ configGridInput */\n",
    endMarker: "  /* __USOPP_WIRED_END__ configGridInput */\n",
  },
  {
    name: "configGridClick",
    start: "  $('#configGrid').addEventListener('click', (e) => {\n",
    end: "\n  const sendInputId = ",
    begin: "  /* __USOPP_WIRED_BEGIN__ configGridClick */\n",
    endMarker: "  /* __USOPP_WIRED_END__ configGridClick */\n",
  },
  {
    name: "send",
    start: "  $$('[data-send]').forEach((b) => b.addEventListener('click', () => {\n",
    end: "\n  }));\n  $('#clearHistory').addEventListener('click', () => ",
    begin: "  /* __USOPP_WIRED_BEGIN__ send */\n",
    endMarker: "  /* __USOPP_WIRED_END__ send */\n",
  },
  {
    name: "clearHistory",
    start: "  $('#clearHistory').addEventListener('click', () => ",
    end: "\n\n  // 图标栏 ? = 使用帮助",
    begin: "/* __USOPP_WIRED_BEGIN__ clearHistory */ ",
    endMarker: "/* __USOPP_WIRED_END__ clearHistory */ ",
  },
  {
    name: "quickUpdateBtn",
    start: "  $('#quickUpdateBtn').addEventListener('click', (e) => {\n",
    end: "\n  $('#updatePopover').addEventListener('click', (e) => e.stopPropagation());",
    begin: "  /* __USOPP_WIRED_BEGIN__ quickUpdateBtn */\n",
    endMarker: "  /* __USOPP_WIRED_END__ quickUpdateBtn */\n",
  },
  {
    name: "settingsChange",
    start:
      "  $$('#settingsModal [data-setting]').forEach((input) => input.addEventListener('change', () => {\n",
    end: "\n\n  // 左侧分类导航与搜索",
    begin: "  /* __USOPP_WIRED_BEGIN__ settingsChange */\n",
    endMarker: "  /* __USOPP_WIRED_END__ settingsChange */\n",
  },
  {
    name: "checkUpdateButtons",
    start: "  $$('[data-check-update]').forEach((b) => b.addEventListener('click', () => ",
    end: "\n  $('#openHelpFromSettings').addEventListener('click', () => {",
    begin: "/* __USOPP_WIRED_BEGIN__ checkUpdateButtons */ ",
    endMarker: "/* __USOPP_WIRED_END__ checkUpdateButtons */ ",
  },
  {
    name: "exportConfig",
    start: "  $('#exportConfig').addEventListener('click', () => ",
    end: "\n  $('#clearHistoryAll').addEventListener('click', () => {",
    begin: "/* __USOPP_WIRED_BEGIN__ exportConfig */ ",
    endMarker: "/* __USOPP_WIRED_END__ exportConfig */ ",
  },
  {
    name: "clearHistoryAll",
    start: "  $('#clearHistoryAll').addEventListener('click', () => {\n",
    end: "\n  $('#clearAllLogs').addEventListener('click', () => {",
    begin: "  /* __USOPP_WIRED_BEGIN__ clearHistoryAll */\n",
    endMarker: "  /* __USOPP_WIRED_END__ clearHistoryAll */\n",
  },
  {
    name: "clearAllLogs",
    start: "  $('#clearAllLogs').addEventListener('click', () => {\n",
    end: "\n  $('#resetSettings').addEventListener('click', () => {",
    begin: "  /* __USOPP_WIRED_BEGIN__ clearAllLogs */\n",
    endMarker: "  /* __USOPP_WIRED_END__ clearAllLogs */\n",
  },
  {
    name: "addMenu",
    start: "  $('#addMenu').addEventListener('click', (e) => {\n",
    end: "\n\n  $('.subtabs')",
    begin: "  /* __USOPP_WIRED_BEGIN__ addMenu */\n",
    endMarker: "  /* __USOPP_WIRED_END__ addMenu */\n",
  },
  {
    name: "randomStream",
    start:
      "  // 模拟实时数据流：仅在开启「模拟数据」且任务运行时产生报文与图表点\n  setInterval(() => {\n",
    end: "\n  }, 1600);",
    begin: "  /* __USOPP_WIRED_BEGIN__ randomStream */\n",
    endMarker: "  /* __USOPP_WIRED_END__ randomStream */",
  },
  {
    name: "chartsResize",
    start:
      "  setView(VIEWS.includes(initialHash) ? initialHash : 'overview', true);\n  syncSidebarToggle();\n",
    end: "\n})();",
    begin: "  /* __USOPP_WIRED_BEGIN__ chartsResize */\n",
    endMarker: "  /* __USOPP_WIRED_END__ chartsResize */\n",
  },
];

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function countOccurrences(text, needle) {
  if (!needle) return 0;
  let count = 0;
  let index = text.indexOf(needle);
  while (index >= 0) {
    count += 1;
    index = text.indexOf(needle, index + needle.length);
  }
  return count;
}

function locateOnce(text, needle, label) {
  const index = text.indexOf(needle);
  if (index < 0) throw new Error(`锚点缺失：${label}（${JSON.stringify(needle.slice(0, 60))}）`);
  const next = text.indexOf(needle, index + needle.length);
  if (next >= 0)
    throw new Error(`锚点不唯一：${label}（出现 ${countOccurrences(text, needle)} 次）`);
  return index;
}

function maskRegions(text, wired) {
  const located = WIRED_REGIONS.map((region) => {
    const startIndex = locateOnce(text, region.start, `${region.name}.start`);
    const endIndex = locateOnce(text, region.end, `${region.name}.end`);
    const bodyStart = startIndex + region.start.length;
    if (endIndex < bodyStart) {
      throw new Error(`区域 ${region.name} 的 end 锚点位于 start 之前`);
    }
    return { region, startIndex, bodyStart, endIndex };
  });
  located.sort((a, b) => a.startIndex - b.startIndex);
  // 用冻结原型中的锚点位置决定规范顺序，避免清单书写顺序与文件顺序不一致。
  const source = readFileSync(SOURCE_PATH, "utf8");
  const canonicalOrder = [...WIRED_REGIONS]
    .map((region) => ({ name: region.name, index: source.indexOf(region.start) }))
    .sort((a, b) => a.index - b.index)
    .map((item) => item.name);
  const actualOrder = located.map((item) => item.region.name);
  if (actualOrder.join("|") !== canonicalOrder.join("|")) {
    throw new Error(
      `区域顺序异常：实际 ${actualOrder.join(",")} / 期望 ${canonicalOrder.join(",")}`,
    );
  }

  let result = text;
  for (let i = located.length - 1; i >= 0; i -= 1) {
    const { region, bodyStart, endIndex } = located[i];
    const body = result.slice(bodyStart, endIndex);
    if (wired) {
      const trimmed = body.trim();
      const beginToken = region.begin.trim();
      const endToken = region.endMarker.trim();
      if (!trimmed.startsWith(beginToken) || !trimmed.endsWith(endToken)) {
        throw new Error(`区域 ${region.name} 缺少成对的 WIRED 注释锚点`);
      }
      if (countOccurrences(body, beginToken) !== 1 || countOccurrences(body, endToken) !== 1) {
        throw new Error(
          `区域 ${region.name} 的 WIRED 注释锚点重复：begin=${countOccurrences(body, beginToken)} end=${countOccurrences(body, endToken)}`,
        );
      }
      if (body.includes("</script")) {
        throw new Error(`区域 ${region.name} 不得包含 </script，会破坏 classic script 解析`);
      }
    } else if (body.includes("__USOPP_WIRED")) {
      throw new Error(`区域 ${region.name} 含接线标记，strict 模式禁止`);
    }
    const token = `\n/* __USOPP_WIRED_REGION__ ${region.name} */\n`;
    result = result.slice(0, bodyStart) + token + result.slice(endIndex);
  }
  return result;
}

function firstDifference(a, b) {
  const length = Math.min(a.length, b.length);
  let index = 0;
  while (index < length && a[index] === b[index]) index += 1;
  const line = a.slice(0, index).split("\n").length;
  return {
    index,
    line,
    source: a.slice(Math.max(0, index - 80), index + 120),
    entry: b.slice(Math.max(0, index - 80), index + 120),
  };
}

const allowWired = process.argv.includes("--allow-wired");
const source = readFileSync(SOURCE_PATH, "utf8");
const entry = readFileSync(ENTRY_PATH, "utf8");

try {
  let comparableSource = source;
  let comparableEntry = entry;

  if (allowWired) {
    if (countOccurrences(entry, BRIDGE_TAG) !== 1) {
      throw new Error(
        `--allow-wired 要求 index.html 含且仅含一行 bridge 引入：${JSON.stringify(BRIDGE_TAG.trim())}`,
      );
    }
    if (source.includes(BRIDGE_TAG)) throw new Error("冻结原型不得包含 bridge 引入");
    comparableEntry = entry.replace(BRIDGE_TAG, "");
    comparableEntry = maskRegions(comparableEntry, true);
    comparableSource = maskRegions(comparableSource, false);
  }

  const sourceHash = sha256(comparableSource);
  const entryHash = sha256(comparableEntry);
  if (sourceHash !== entryHash) {
    const diff = firstDifference(comparableSource, comparableEntry);
    console.error(
      `[prototype-sync-check] FAIL（${allowWired ? "allow-wired" : "strict"}）\n` +
        `  首个差异：字符 ${diff.index}，行 ${diff.line}\n` +
        `  冻结源：${JSON.stringify(diff.source)}\n` +
        `  入口：  ${JSON.stringify(diff.entry)}`,
    );
    process.exit(1);
  }

  console.log(
    `[prototype-sync-check] PASS（${allowWired ? "allow-wired" : "strict"}）` +
      ` frozen=${sha256(source)} normalized=${sourceHash}` +
      (allowWired ? ` wiredRegions=${WIRED_REGIONS.length}` : " byte-identical"),
  );
} catch (error) {
  console.error(
    `[prototype-sync-check] FAIL：${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
}
