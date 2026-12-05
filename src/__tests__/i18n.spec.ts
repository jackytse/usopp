/** 多语言：语言码归一、词典翻译、DOM 原文保存/还原与全局控制器。 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";

type I18nModule = typeof import("../utils/i18n");

const globalWithGlobals = globalThis as typeof globalThis & {
  Node?: unknown;
  NodeFilter?: unknown;
  MutationObserver?: unknown;
};

const originals = {
  window: (globalThis as { window?: unknown }).window,
  document: (globalThis as { document?: unknown }).document,
  Node: globalWithGlobals.Node,
  NodeFilter: globalWithGlobals.NodeFilter,
  MutationObserver: globalWithGlobals.MutationObserver,
};

function restoreGlobals(): void {
  for (const [key, value] of Object.entries(originals)) {
    if (value === undefined) {
      delete (globalThis as Record<string, unknown>)[key];
    } else {
      Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    }
  }
}

function stubGlobals(): void {
  Object.defineProperty(globalThis, "window", { value: {}, configurable: true, writable: true });
  Object.defineProperty(globalThis, "Node", {
    value: { TEXT_NODE: 3, ELEMENT_NODE: 1, DOCUMENT_NODE: 9 },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "NodeFilter", {
    value: { SHOW_TEXT: 4 },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "MutationObserver", {
    value: undefined,
    configurable: true,
    writable: true,
  });
}

function stubDom(): { doc: Record<string, unknown>; label: Record<string, unknown> } {
  const textNode: Record<string, unknown> = {
    nodeType: 3,
    nodeValue: "概览",
    parentElement: null,
    parentNode: null,
  };
  const attrs: Record<string, string> = {
    title: "删除当前任务",
    placeholder: "搜索报文或 RR / LR",
  };
  const element: Record<string, unknown> = {
    nodeType: 1,
    nodeValue: null,
    childNodes: [textNode],
    attrs,
    hasAttribute: (key: string) => key in attrs,
    getAttribute: (key: string) => attrs[key] ?? null,
    setAttribute: (key: string, value: string) => {
      attrs[key] = value;
    },
    querySelectorAll: () => [],
    closest: () => null,
  };
  textNode.parentElement = element;
  textNode.parentNode = element;

  const langAttrs: Record<string, string> = {};
  const doc: Record<string, unknown> = {
    nodeType: 9,
    readyState: "complete",
    title: "Usopp · 布局重设计交互原型",
    documentElement: {
      setAttribute: (key: string, value: string) => {
        langAttrs[key] = value;
      },
      getAttribute: (key: string) => langAttrs[key] ?? null,
    },
    body: {},
    createTreeWalker: () => {
      const queue = [textNode];
      return { nextNode: () => queue.shift() ?? null };
    },
    querySelectorAll: () => [element],
    addEventListener: vi.fn(),
  };
  Object.defineProperty(globalThis, "document", { value: doc, configurable: true, writable: true });
  return { doc, label: textNode };
}

async function loadI18n(): Promise<I18nModule> {
  vi.resetModules();
  return (await import("../utils/i18n")) as I18nModule;
}

describe("多语言词典与语言码", () => {
  it("未知语言码回退 zh-CN，别名映射到三种受支持语言", async () => {
    stubGlobals();
    try {
      const mod = await loadI18n();
      expect(mod.normalizeLocale("fr-FR")).toBe("zh-CN");
      expect(mod.normalizeLocale("zh-hant")).toBe("zh-TW");
      expect(mod.normalizeLocale("EN_us")).toBe("en-US");
      expect(mod.normalizeLocale(null)).toBe("zh-CN");
    } finally {
      restoreGlobals();
    }
  });

  it("整句优先、长片段次之，zh-CN 始终返回原文", async () => {
    stubGlobals();
    try {
      const mod = await loadI18n();
      expect(mod.translateText("概览", "zh-CN")).toBe("概览");
      expect(mod.translateText("概览", "en-US")).toBe("Overview");
      expect(mod.translateText("转发配置", "zh-TW")).toBe("轉發設定");
      expect(mod.translateText("2 个运行中", "en-US")).toBe("2 running");
      expect(mod.translateText("已发送至平台（LR） · 5 字节", "en-US")).toBe(
        "Sent to Platform (LR) · 5 bytes",
      );
      expect(mod.translateText("0 条 · 0 B", "en-US")).toBe("0 entries · 0 B");
    } finally {
      restoreGlobals();
    }
  });

  it("模块向 window 暴露控制器，setLocale 幂等且可切回中文", async () => {
    stubGlobals();
    try {
      await loadI18n();
      const controller = (globalThis as { window: { __usoppI18n?: I18nModule["i18n"] } }).window
        .__usoppI18n;
      expect(controller).toBeDefined();
      expect(controller!.setLocale("en-US")).toBe("en-US");
      expect(controller!.getLocale()).toBe("en-US");
      expect(controller!.t("设置")).toBe("Settings");
      expect(controller!.setLocale("fr-FR")).toBe("zh-CN");
      expect(controller!.t("设置")).toBe("设置");
    } finally {
      restoreGlobals();
    }
  });

  it("DOM 翻译保存原文：切到英文再切回中文逐字还原", async () => {
    stubGlobals();
    const { doc, label } = stubDom();
    try {
      const mod = await loadI18n();
      const controller = mod.i18n;
      expect(label.nodeValue).toBe("概览");

      controller.setLocale("en-US");
      expect(label.nodeValue).toBe("Overview");
      expect(
        (doc.documentElement as { getAttribute(key: string): string | null }).getAttribute("lang"),
      ).toBe("en-US");
      expect(doc.title).toBe("Usopp · Relay Console");
      const attrs = (label.parentElement as { attrs: Record<string, string> }).attrs;
      expect(attrs.title).toBe("Delete current task");
      expect(attrs.placeholder).toBe("Search packets or RR / LR");

      controller.setLocale("zh-CN");
      expect(label.nodeValue).toBe("概览");
      expect(doc.title).toBe("Usopp · 布局重设计交互原型");
      expect(attrs.title).toBe("删除当前任务");
    } finally {
      restoreGlobals();
    }
  });
});

/**
 * T01 i18n 引擎基础单测。
 *
 * public/i18n.js 是 classic script（依赖 window/localStorage/document），
 * 这里用 new Function 注入一个最小 window stub 在 node 环境原文执行，
 * 不引入 jsdom 等新依赖；T05 可在此基础上扩展覆盖。
 */
const I18N_PATH = fileURLToPath(new URL("../../public/i18n.js", import.meta.url));
const ENGINE_SOURCE = readFileSync(I18N_PATH, "utf8");

type MockText = { nodeType: number; nodeValue: string | null };
type MockElement = {
  nodeType: number;
  childNodes: MockText[];
  attrs: Record<string, string>;
  getAttribute: (name: string) => string | null;
  setAttribute: (name: string, value: string) => void;
};

interface I18nApi {
  SUPPORTED_LOCALES: readonly string[];
  DEFAULT_LOCALE: string;
  getLocale(): string;
  setLocale(locale: string): boolean;
  t(key: string, params?: Record<string, string | number>): string;
  applyLocale(root?: unknown): void;
  onLocaleChange(cb: (locale: string) => void): () => void;
  dictionaries: Record<string, Record<string, string>>;
  _readStoredLocale(): string;
  _persistLocale(locale: string): void;
  _interpolate(str: string, params?: Record<string, string | number>): string;
}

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

/** 用给定 localStorage 初始内容启动引擎，返回 api 与可检查的 stub。 */
function createEngine(seed: Record<string, unknown> | null = null) {
  const store = new Map<string, string>();
  if (seed) store.set("usopp.prototype.v1", JSON.stringify(seed));

  const localStorage = {
    getItem: (key: string) => (store.has(key) ? (store.get(key) as string) : null),
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
  };

  const elements: MockElement[] = [];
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
      return {
        nextNode: () => (index + 1 < nodes.length ? nodes[++index] : null),
      };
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

  return {
    api: win.USOPP_I18N as I18nApi,
    store,
    documentStub,
    elements,
  };
}

describe("i18n 引擎基础（T01）", () => {
  it("SUPPORTED_LOCALES / DEFAULT_LOCALE 与设计一致", () => {
    const { api } = createEngine();
    expect(api.SUPPORTED_LOCALES).toEqual(["zh-CN", "zh-TW", "en-US"]);
    expect(api.DEFAULT_LOCALE).toBe("zh-CN");
    expect(api.getLocale()).toBe("zh-CN");
  });

  it("t() 未命中回退中文原文，#语境 剥离，永不空白", () => {
    const { api } = createEngine();
    expect(api.t("开始监听")).toBe("开始监听");
    expect(api.t("打开#按钮")).toBe("打开");
    expect(api.t("")).toBe("");
    expect(api.t(null as unknown as string)).toBe("");
  });

  it("_interpolate 仅替换提供过的 {param}，未提供的保留占位符", () => {
    const { api } = createEngine();
    expect(api._interpolate("已加载 {n} 条", { n: 42 })).toBe("已加载 42 条");
    expect(api._interpolate("{ip}:{port}", { ip: "1.2.3.4" })).toBe("1.2.3.4:{port}");
    expect(api.t("{label} 已开启", { label: "TCP" })).toBe("TCP 已开启");
  });

  it("setLocale 校验严格：非法值无副作用，合法值同步 html lang", () => {
    const { api, documentStub } = createEngine();
    expect(api.setLocale("fr-FR")).toBe(false);
    expect(api.getLocale()).toBe("zh-CN");
    expect(documentStub.documentElement.lang).toBe("zh-CN");

    expect(api.setLocale("en-US")).toBe(true);
    expect(api.getLocale()).toBe("en-US");
    expect(documentStub.documentElement.lang).toBe("en-US");
  });

  it("_readStoredLocale 校验 localStorage 值：非法/损坏回退 zh-CN", () => {
    expect(createEngine({ language: "zh-TW" }).api._readStoredLocale()).toBe("zh-TW");
    expect(createEngine({ language: "fr-FR" }).api._readStoredLocale()).toBe("zh-CN");
    expect(createEngine().api.getLocale()).toBe("zh-CN");

    const bad = createEngine();
    bad.store.set("usopp.prototype.v1", "{broken-json");
    expect(bad.api._readStoredLocale()).toBe("zh-CN");
  });

  it("_persistLocale 读-改-写保留 tasks 等字段（不被整包覆盖）", () => {
    const seed = {
      version: 1,
      tasks: [{ id: "t1", name: "任务A" }],
      activeId: "t1",
      wiredIds: ["t1"],
      autoScroll: true,
      language: "zh-CN",
    };
    const { api, store } = createEngine(seed);
    api.setLocale("en-US");

    const persisted = JSON.parse(store.get("usopp.prototype.v1") as string);
    expect(persisted.language).toBe("en-US");
    expect(persisted.tasks).toEqual(seed.tasks);
    expect(persisted.version).toBe(1);
    expect(persisted.activeId).toBe("t1");
    expect(persisted.wiredIds).toEqual(["t1"]);
    expect(persisted.autoScroll).toBe(true);
  });

  it("onLocaleChange 通知与退订", () => {
    const { api } = createEngine();
    const seen: string[] = [];
    const unsubscribe = api.onLocaleChange((locale) => seen.push(locale));
    api.setLocale("zh-TW");
    unsubscribe();
    api.setLocale("en-US");
    expect(seen).toEqual(["zh-TW"]);
  });

  it("applyLocale：文本/属性/scope 三类标记翻译且幂等（术语不误伤）", () => {
    const { api, documentStub, elements } = createEngine();
    api.setLocale("en-US");
    // T01 词表为空，测试时临时注入词条（词表按设计是只读引用，运行时勿改；此处仅为验证机制）。
    api.dictionaries["en-US"]["开始监听"] = "Start Listening";

    const text = makeText("开始监听");
    elements.push(makeElement({ "data-i18n": "开始监听" }, [text]));

    const attrEl = makeElement({ "data-i18n-title": "开始监听", title: "开始监听" });
    elements.push(attrEl);

    const scopeText = makeText("  开始监听  ");
    const tcpText = makeText("TCP/UDP"); // 术语不在词表，必须原样
    elements.push(makeElement({ "data-i18n-scope": "" }, [scopeText, tcpText]));

    api.applyLocale(documentStub);
    expect(text.nodeValue).toBe("Start Listening");
    expect(attrEl.getAttribute("title")).toBe("Start Listening");
    expect(scopeText.nodeValue).toBe("  Start Listening  ");
    expect(tcpText.nodeValue).toBe("TCP/UDP");

    // 二次调用幂等：译文不再命中中文 key，不应继续变化。
    api.applyLocale(documentStub);
    expect(text.nodeValue).toBe("Start Listening");
    expect(attrEl.getAttribute("title")).toBe("Start Listening");
    expect(scopeText.nodeValue).toBe("  Start Listening  ");
  });
});
