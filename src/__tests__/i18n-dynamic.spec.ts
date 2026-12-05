import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";

/**
 * T04 动态文案改造与切换联动单测。
 *
 * public/i18n.js 与主 IIFE 都是 classic script / 内联脚本，这里沿用 i18n.spec.ts 的
 * `new Function` 注入 window / DOM stub 方式在 node 环境原文执行，不引入 jsdom 等新依赖。
 * 覆盖四条路径：
 *  1. toast sink（P-A）——调用点不改中文，翻译只发生在 toast 函数体内；
 *  2. settingsChange——切语言时 setLocale 被调用、假文案「原型界面保持中文演示」消失；
 *  3. onLocaleChange——回调重绘后引擎统一 applyLocale 收尾，译文不被刷回中文；
 *  4. 解析弹窗专业字段——按用户拍板 fallback 中文，不误翻。
 */
const HTML_PATH = fileURLToPath(new URL("../../index.html", import.meta.url));
const ENGINE_PATH = fileURLToPath(new URL("../../public/i18n.js", import.meta.url));
const HTML = readFileSync(HTML_PATH, "utf8");
const ENGINE_SOURCE = readFileSync(ENGINE_PATH, "utf8");

interface I18nApi {
  SUPPORTED_LOCALES: readonly string[];
  getLocale(): string;
  setLocale(locale: string): boolean;
  t(key: string, params?: Record<string, string | number>): string;
  applyLocale(root?: unknown): void;
  onLocaleChange(cb: (locale: string) => void): () => void;
  dictionaries: Record<string, Record<string, string>>;
}

type MockText = { nodeType: number; nodeValue: string | null };
type MockElement = {
  nodeType: number;
  childNodes: MockText[];
  attrs: Record<string, string>;
  getAttribute: (name: string) => string | null;
  setAttribute: (name: string, value: string) => void;
};

function makeText(value: string): MockText {
  return { nodeType: 3, nodeValue: value };
}

function makeElement(attrs: Record<string, string>, children: MockText[] = []): MockElement {
  return {
    nodeType: 1,
    childNodes: children,
    attrs: { ...attrs },
    getAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    },
    setAttribute(name: string, value: string) {
      this.attrs[name] = String(value);
    },
  };
}

/** 在 node 中原文启动 i18n 引擎；elements 传入需被 applyLocale 处理的 mock 节点。 */
function createEngine(elements: MockElement[] = []) {
  const store = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => (store.has(key) ? (store.get(key) as string) : null),
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
  };
  const documentStub = {
    documentElement: { lang: "zh-CN" },
    querySelectorAll: (selector: string) => {
      const match = /^\[([\w-]+)\]$/.exec(selector);
      if (!match) return [];
      return elements.filter((el) => el.getAttribute(match[1]) !== null);
    },
    createTreeWalker: (root: MockElement) => {
      const nodes: MockText[] = [];
      (function walk(node: MockElement | MockText) {
        if (node.nodeType === 3) {
          nodes.push(node as MockText);
          return;
        }
        (node as MockElement).childNodes.forEach(walk);
      })(root);
      let index = -1;
      return { nextNode: () => (index + 1 < nodes.length ? nodes[++index] : null) };
    },
  };
  const win: {
    USOPP_I18N?: I18nApi;
    localStorage: typeof localStorage;
    document: typeof documentStub;
  } = {
    localStorage,
    document: documentStub,
  };
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  new Function("window", ENGINE_SOURCE)(win);
  return { api: win.USOPP_I18N as I18nApi, store, documentStub, elements };
}

/** 从 index.html 抽取 toast 函数体，注入 tr / DOM stub 后返回可调用的函数。 */
function extractToast(tr: (key: string, params?: Record<string, string | number>) => string) {
  const marker = "const toast = (msg, warn) => {";
  const start = HTML.indexOf(marker);
  expect(start, "toast sink 定义缺失").toBeGreaterThan(-1);
  const end = HTML.indexOf("\n  };", start);
  expect(end, "toast sink 结束缺失").toBeGreaterThan(start);
  const body = HTML.slice(start + marker.length, end);

  const appended: Array<{ textContent: string; className: string }> = [];
  const documentStub = {
    createElement: () => ({
      className: "",
      textContent: "",
      style: {} as Record<string, string>,
      remove: () => {},
    }),
  };
  const $ = () => ({
    appendChild: (el: { textContent: string; className: string }) => appended.push(el),
  });
  const noop = () => {};
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const factory = new Function(
    "document",
    "$",
    "tr",
    "setTimeout",
    "return function (msg, warn) {" + body + "\n};",
  ) as (
    d: unknown,
    sel: unknown,
    trFn: typeof tr,
    timer: unknown,
  ) => (msg: string, warn?: boolean) => void;
  const invoke = factory(documentStub, $, tr, noop);
  return { invoke, appended };
}

/** 抽取 settingsChange WIRED 区正文。 */
function settingsChangeBody(): string {
  const begin = "/* __USOPP_WIRED_BEGIN__ settingsChange */";
  const end = "/* __USOPP_WIRED_END__ settingsChange */";
  const start = HTML.indexOf(begin);
  const stop = HTML.indexOf(end);
  expect(start, "settingsChange begin 锚点缺失").toBeGreaterThan(-1);
  expect(stop, "settingsChange end 锚点缺失").toBeGreaterThan(start);
  // 区尾含外层 forEach 的 `}));` 收尾，需剥离后再包成函数体。
  return HTML.slice(start + begin.length, stop).replace(/\}\)\);\s*$/, "");
}

describe("T04 · 动态文案改造与切换联动", () => {
  it("toast sink：调用点保持中文原文，en-US 下 DOM 显示英文", () => {
    const { api } = createEngine();
    api.setLocale("en-US");
    const tr = api.t.bind(api);
    const { invoke, appended } = extractToast(tr);

    // 调用点传中文原文（被 spec 抽取的 WIRED 区依赖该字面量）。
    invoke("开始监听");
    expect(appended).toHaveLength(1);
    expect(appended[0].textContent).toBe("Start Listening");

    // 幂等：传入已是译文的英文串不命中中文 key，原样显示。
    invoke("Start Listening");
    expect(appended[1].textContent).toBe("Start Listening");

    // 未命中词表回退中文，永不空白。
    invoke("一个全新的未翻译提示");
    expect(appended[2].textContent).toBe("一个全新的未翻译提示");

    // sink 改动唯一：调用点中文原文仍在源码里（被 spec 抽取的 WIRED 区依赖这些字面量）。
    expect(HTML).toContain("el.textContent = tr(msg)");
    expect(HTML).toContain("toast('任务名称不能为空', true)");
    expect(HTML).toContain("toast('复制失败，请手动选择报文', true)");
  });

  it("设置切换：语言项 change 调用 setLocale，假文案消失且提示走插值", () => {
    const { api } = createEngine();
    const setLocaleSpy = vi.fn((locale: string) => api.setLocale(locale));
    const win = { USOPP_I18N: { ...api, setLocale: setLocaleSpy } };
    const tr = api.t.bind(api);
    const toasts: string[] = [];

    const noop = () => {};
    const collapsedGroups = new Set<string>();
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const run = new Function(
      "input",
      "appSettings",
      "window",
      "tr",
      "toast",
      "renderConsole",
      "renderConfig",
      "renderStatusbar",
      "renderTree",
      "collapsedGroups",
      "tasks",
      "$",
      settingsChangeBody(),
    ) as (
      input: unknown,
      appSettings: Record<string, unknown>,
      window: unknown,
      tr: typeof tr,
      toast: (m: string) => void,
      ...rest: unknown[]
    ) => void;

    const input = {
      type: "select-one",
      value: "en-US",
      dataset: { setting: "language", label: "界面语言" },
      options: [{ textContent: "English" }],
      selectedIndex: 0,
    };
    const appSettings: Record<string, unknown> = {};
    run(
      input,
      appSettings,
      win,
      tr,
      (m: string) => toasts.push(m),
      noop,
      noop,
      noop,
      noop,
      collapsedGroups,
      [],
      () => ({ checked: false, textContent: "" }),
    );

    expect(setLocaleSpy).toHaveBeenCalledWith("en-US");
    expect(api.getLocale()).toBe("en-US");
    expect(appSettings.language).toBe("en-US");
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toBe("Interface language set to English");
    expect(toasts[0]).not.toContain("原型界面保持中文演示");

    // 全站源码不再出现假文案（冻结原型除外，不在运行入口内）。
    expect(HTML).not.toContain("（原型界面保持中文演示）");
    expect(HTML).not.toContain("本原型界面保持中文演示");
    expect(HTML).toContain('data-i18n="选择应用显示语言，立即生效"');
    expect(HTML).toContain("界面语言已设为 {name}");
  });

  it("onLocaleChange：回调重绘后引擎统一 applyLocale 收尾，译文不被刷回中文", () => {
    const scopeText = makeText("开始监听");
    const mock = makeElement({ "data-i18n": "开始监听" }, [scopeText]);
    const { api } = createEngine([mock]);

    const cb = vi.fn((locale: string) => {
      // 模拟 renderAll()/renderSettings() 重绘：把 DOM 文本刷回中文原文。
      scopeText.nodeValue = "开始监听";
      expect(locale).toBe("en-US");
    });
    const unsub = api.onLocaleChange(cb);
    expect(unsub).toBeTypeOf("function");

    api.setLocale("en-US");
    expect(cb).toHaveBeenCalledTimes(1);
    // setLocale 顺序：先通知监听器重绘，再 applyLocale(document) 统一翻译 → 最终是英文。
    expect(scopeText.nodeValue).toBe("Start Listening");

    // 动态容器 scope 标记存在，walker 能命中重绘节点。
    for (const id of ["taskTree", "statRow", "parsePopBody", "configGrid"]) {
      expect(HTML).toContain(`id="${id}" data-i18n-scope=""`);
    }
    unsub();
  });

  it("多语言反复切换：Settings/General/Language 等节点每次从原始 key 重算，不卡旧语言", () => {
    // 回归（浏览器实测缺陷）：zh-CN → en-US → zh-TW → zh-CN → en-US 反复切，
    // 静态 [data-i18n] 与动态 [data-i18n-scope] 节点都须跟随，不得残留上一语言。
    const settingsText = makeText("设置");
    const generalText = makeText("通用");
    const languageText = makeText("语言");
    const scopeText = makeText("  中转任务  ");
    const tcpText = makeText("TCP/UDP"); // 数据性文本，永不翻
    const { api, documentStub } = createEngine([
      makeElement({ "data-i18n": "设置" }, [settingsText]),
      makeElement({ "data-i18n": "通用" }, [generalText]),
      makeElement({ "data-i18n": "语言" }, [languageText]),
      makeElement({ "data-i18n-scope": "" }, [scopeText, tcpText]),
    ]);

    // 每轮断言：[data-i18n] 读属性 key 重算；scope 靠 WeakMap 记住的 key 重算。
    const expectRound = (s: string, g: string, l: string, scope: string) => {
      api.applyLocale(documentStub);
      expect(settingsText.nodeValue).toBe(s);
      expect(generalText.nodeValue).toBe(g);
      expect(languageText.nodeValue).toBe(l);
      expect(scopeText.nodeValue).toBe(scope);
      expect(tcpText.nodeValue).toBe("TCP/UDP"); // 协议代号不误伤
    };

    api.setLocale("en-US");
    expectRound("Settings", "General", "Language", "  Relay Tasks  ");

    api.setLocale("zh-TW");
    expectRound("設定", "通用", "語言", "  中轉任務  ");

    api.setLocale("zh-CN");
    expectRound("设置", "通用", "语言", "  中转任务  ");

    // 再切回 en-US：曾翻成繁体的节点也必须正确回英文（验证不卡在紧邻的旧语言）。
    api.setLocale("en-US");
    expectRound("Settings", "General", "Language", "  Relay Tasks  ");

    // zh-CN 幂等：同一 locale 连续 applyLocale 结果不变。
    api.setLocale("zh-CN");
    expectRound("设置", "通用", "语言", "  中转任务  ");
    expectRound("设置", "通用", "语言", "  中转任务  ");
  });

  it("解析弹窗：外层结构标签进词表，专业字段 fallback 中文（不误翻）", () => {
    const { api } = createEngine();
    api.setLocale("en-US");
    // 结构标签已翻译。
    expect(api.t("帧信息")).toBe("Frame Info");
    expect(api.t("业务字段")).toBe("Business Fields");
    expect(api.t("原始长度")).toBe("Raw Length");
    // 业务字段专业名按用户拍板保持中文，且不在词表里。
    for (const key of ["报警位", "状态位", "东经", "卫星数"]) {
      expect(api.t(key)).toBe(key);
      expect(Object.prototype.hasOwnProperty.call(api.dictionaries["en-US"], key)).toBe(false);
    }
    // 解析弹窗容器带 scope，重绘后可被 walker 扫描结构标签。
    expect(HTML).toContain('id="parsePopBody" data-i18n-scope=""');
  });

  it("两张词表 key 集合一致（T04 新增词条两表同步）", () => {
    const { api } = createEngine();
    const en = Object.keys(api.dictionaries["en-US"]).sort();
    const tw = Object.keys(api.dictionaries["zh-TW"]).sort();
    expect(en).toEqual(tw);
    expect(en.length).toBeGreaterThanOrEqual(537);
    for (const key of [
      "平台 {ip}:{port} 已配置.",
      "UDP 服务已开启，终端 {ip}:{port} 已上报.",
      "等待终端上报.",
      "终端已上报",
      "等待上报",
      "未配置",
      "界面语言已设为 {name}",
      "选择应用显示语言，立即生效",
    ]) {
      expect(en).toContain(key);
    }
  });

  it("周期重绘后 syncDynamicI18n 同步动态容器，文案不回退中文", () => {
    // 回归（QA T05 实测）：切换 en-US 后约 1s，renderOverview() 用中文原文重建 #statRow /
    // #toggleRun，若无翻译收尾会回退中文。这里原文抽取 index.html 的 syncDynamicI18n，
    // 用 DOM stub 模拟「render* 重建 DOM 后」的文本节点，断言同步后保持目标语言。
    const marker = "  const I18N_DYNAMIC_ROOTS =";
    const start = HTML.indexOf(marker);
    expect(start, "I18N_DYNAMIC_ROOTS 定义缺失").toBeGreaterThan(-1);
    const fnEnd = HTML.indexOf("\n  };", start);
    expect(fnEnd, "syncDynamicI18n 结束缺失").toBeGreaterThan(start);
    const helperSource = HTML.slice(start, fnEnd + "\n  };".length);

    // 模拟动态容器：selector -> 文本节点集合。
    type TNode = { nodeType: number; nodeValue: string | null };
    const containers = new Map<string, TNode[]>([
      [
        "#statRow",
        [
          { nodeType: 3, nodeValue: "运行时间" },
          { nodeType: 3, nodeValue: "收发报文" },
          { nodeType: 3, nodeValue: "0 RR 0 · LR 0" },
        ],
      ],
      ["#toggleRun", [{ nodeType: 3, nodeValue: "停止转发" }]],
    ]);
    const documentStub = {
      createTreeWalker: (root: { childNodes: TNode[] }) => {
        const nodes = root.childNodes;
        let i = -1;
        return { nextNode: () => (i + 1 < nodes.length ? nodes[++i] : null) };
      },
      querySelector: (sel: string) => {
        const children = containers.get(sel);
        return children ? { childNodes: children, querySelectorAll: () => [] } : null;
      },
    };
    const { api } = createEngine();
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const makeSync = new Function(
      "window",
      "document",
      `${helperSource}\nreturn syncDynamicI18n;`,
    ) as (win: unknown, doc: unknown) => () => void;
    const winStub = { USOPP_I18N: api, localStorage: { getItem: () => null, setItem: () => {} } };
    const sync = makeSync(winStub, documentStub);

    const circles = [
      { locale: "en-US", want: ["Uptime", "Messages", "Stop Forwarding"] },
      { locale: "zh-TW", want: ["運行時間", "收發報文", "停止轉發"] },
      { locale: "zh-CN", want: ["运行时间", "收发报文", "停止转发"] },
      { locale: "en-US", want: ["Uptime", "Messages", "Stop Forwarding"] },
    ];
    for (const round of circles) {
      api.setLocale(round.locale);
      // 模拟 renderOverview / renderTree 每轮把中文原文写回动态容器。
      containers.set("#statRow", [
        { nodeType: 3, nodeValue: "运行时间" },
        { nodeType: 3, nodeValue: "收发报文" },
        { nodeType: 3, nodeValue: "0 RR 0 · LR 0" },
      ]);
      containers.set("#toggleRun", [{ nodeType: 3, nodeValue: "停止转发" }]);
      // 周期重绘收尾：syncDynamicI18n 必须命中词表 key 写回译文。
      sync();
      const stat = containers.get("#statRow") as TNode[];
      const toggle = containers.get("#toggleRun") as TNode[];
      expect(stat[0].nodeValue).toBe(round.want[0]);
      expect(stat[1].nodeValue).toBe(round.want[1]);
      expect(toggle[0].nodeValue).toBe(round.want[2]);
      // 数据性文本（计数串）不命中词表，保持原样不误翻。
      expect(stat[2].nodeValue).toBe("0 RR 0 · LR 0");
    }

    // 结构守卫：每个重建型 render 的尾部都接了同步调用（typeof 守卫兼容 spec 抽取片段）。
    const syncCallCount = (
      HTML.match(/if \(typeof syncDynamicI18n === 'function'\) syncDynamicI18n\(\);/g) ?? []
    ).length;
    expect(syncCallCount).toBeGreaterThanOrEqual(7);
    for (const id of ["statRow", "toggleRun", "taskTree", "configGrid", "parsePopBody"]) {
      expect(HTML).toContain(`'#${id}'`);
    }
  });

  it("动态值节点不被 applyLocale 静态 key 覆盖（停机显示 Connected 回归）", () => {
    // 回归（QA 补充验收）：#barPlatform/#barTerminal/#toggleRun 等带 data-i18n 静态 key，
    // 但内容是按状态动态生成的。applyLocale(document) 第 1 步会无条件把 t(属性 key) 写回，
    // 若不先把属性 key 同步为当前文本，停机任务会被刷成固定首值 "Connected"。
    const marker = "  const I18N_DYNAMIC_VALUE_NODES =";
    const start = HTML.indexOf(marker);
    expect(start, "I18N_DYNAMIC_VALUE_NODES 定义缺失").toBeGreaterThan(-1);
    const fnEnd = HTML.indexOf("\n  };", start);
    expect(fnEnd, "syncDynamicI18nAttrs 结束缺失").toBeGreaterThan(start);
    const helperSource = HTML.slice(start, fnEnd + "\n  };".length);

    // 每个节点是一个「带 data-i18n 属性的元素」：初始 key 是中文静态原文，textContent 已是
    // render*()/tr() 生成的目标语言文本（此处模拟 en-US 停机态）。
    type ElStub = {
      attrs: Record<string, string>;
      textContent: string;
      getAttribute: (n: string) => string | null;
      setAttribute: (n: string, v: string) => void;
    };
    const makeEl = (text: string): ElStub => {
      const attrs: Record<string, string> = { "data-i18n": "已连接" };
      return {
        attrs,
        textContent: text,
        getAttribute: (n) => (Object.prototype.hasOwnProperty.call(attrs, n) ? attrs[n] : null),
        setAttribute: (n, v) => {
          attrs[n] = v;
        },
      };
    };
    const platform = makeEl("Not Connected");
    const terminal = makeEl("Not Listening");
    const toggle = makeEl("Start Forwarding");
    const bySel: Record<string, ElStub> = {
      "#barPlatform": platform,
      "#barTerminal": terminal,
      "#toggleRun": toggle,
    };
    const documentStub = { querySelector: (sel: string) => bySel[sel] ?? null };
    const { api } = createEngine();
    api.setLocale("en-US");
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const makeSync = new Function(
      "window",
      "document",
      `${helperSource}\nreturn syncDynamicI18nAttrs;`,
    ) as (win: unknown, doc: unknown) => () => void;
    const winStub = { USOPP_I18N: api, localStorage: { getItem: () => null, setItem: () => {} } };
    const syncAttrs = makeSync(winStub, documentStub);

    // 同步前：属性 key 仍是静态中文，applyLocale 会把它们刷成 "Connected"/"Stop Forwarding"。
    expect(platform.getAttribute("data-i18n")).toBe("已连接");
    expect(api.t(platform.getAttribute("data-i18n") as string)).toBe("Connected");
    syncAttrs();
    // 同步后：属性 key 变成当前文本，applyLocale 的 t(key) 原样返回（幂等 no-op）。
    expect(platform.getAttribute("data-i18n")).toBe("Not Connected");
    expect(terminal.getAttribute("data-i18n")).toBe("Not Listening");
    expect(toggle.getAttribute("data-i18n")).toBe("Start Forwarding");
    expect(api.t(platform.getAttribute("data-i18n") as string)).toBe("Not Connected");
    expect(api.t(toggle.getAttribute("data-i18n") as string)).toBe("Start Forwarding");

    // 结构守卫：boot 与 onLocaleChange 两处 applyLocale(document) 前都调用了属性同步。
    const attrCallCount = (
      HTML.match(/if \(typeof syncDynamicI18nAttrs === 'function'\) syncDynamicI18nAttrs\(\);/g) ??
      []
    ).length;
    expect(attrCallCount).toBeGreaterThanOrEqual(2);
    for (const id of ["barPlatform", "barTerminal", "barText", "toggleRun", "ovTitleText"]) {
      expect(HTML).toContain(`'#${id}'`);
    }
  });

  it("切语言瞬间停机态不反转：三个动态值节点无静态 key，applyLocale 不改其 tr() 文本", () => {
    // 回归（用户要求）：停机任务 + en-US，setLocale('zh-CN') 后「立即」读 #barPlatform/#toggleRun，
    // 必须仍是「未连接/启动转发」语义，不得被 applyLocale 从静态 key 刷成「已连接/停止转发」。
    // 根因修复：这三个节点不再带 data-i18n，applyLocale 步骤 1 查不到它们，自然无法覆盖。
    for (const id of ["toggleRun", "barPlatform", "barTerminal"]) {
      const tagRe = new RegExp(`<[^>]*id="${id}"[^>]*>`);
      const tag = HTML.match(tagRe)?.[0] ?? "";
      expect(tag, `#${id} 不再带 data-i18n 静态标记`).not.toMatch(/data-i18n=/);
    }

    // 模拟 renderStatusbar()/renderOverview() 用 tr() 写好的停机态文本节点（无 data-i18n 属性）。
    const platformText = makeText("Not Connected");
    const terminalText = makeText("Not Listening");
    const toggleText = makeText("Start Forwarding");
    const platformEl = makeElement({}, [platformText]);
    const terminalEl = makeElement({}, [terminalText]);
    const toggleEl = makeElement({}, [toggleText]);
    const { api } = createEngine([platformEl, terminalEl, toggleEl]);
    // documentStub.querySelectorAll 仅按属性匹配；这些节点无属性，applyLocale 不会命中它们。
    api.setLocale("en-US");
    expect(platformText.nodeValue).toBe("Not Connected");
    expect(toggleText.nodeValue).toBe("Start Forwarding");

    // 切 zh-CN：setLocale 内部立即执行 applyLocale(document)，断言文本不被覆盖（无需等待 2s）。
    api.setLocale("zh-CN");
    expect(platformText.nodeValue, "切中文瞬间不得反转成已连接").toBe("Not Connected");
    expect(terminalText.nodeValue).toBe("Not Listening");
    expect(toggleText.nodeValue, "切中文瞬间不得反转成停止转发").toBe("Start Forwarding");

    // 再切回 en-US，同样立即断言。
    api.setLocale("en-US");
    expect(platformText.nodeValue).toBe("Not Connected");
    expect(toggleText.nodeValue).toBe("Start Forwarding");
  });
});
