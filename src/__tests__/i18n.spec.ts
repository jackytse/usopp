/** 多语言：语言码归一、词典翻译、DOM 原文保存/还原与全局控制器。 */
import { describe, expect, it, vi } from "vitest";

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
