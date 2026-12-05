import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { replaceVersionInTextNodes } from "../../vite.config";

/**
 * P0 回归：Vite HTML 转换 + i18n 运行时版本号插值。
 *
 * 历史缺陷：`html.replaceAll("__USOPP_VERSION__", version)` 连 data-i18n 属性值一起改，
 * 词表 key（保留占位符 token）失配，帮助 chip / 设置-关于 / 设置-更新回退中文。
 * 这里模拟 Vite 转换后的运行时 HTML，断言属性 token 保留、可见文本有真实版本号、
 * 三处 chip 在三种 locale 下的最终文案都正确。
 */
const HTML_PATH = fileURLToPath(new URL("../../index.html", import.meta.url));
const ENGINE_PATH = fileURLToPath(new URL("../../public/i18n.js", import.meta.url));
const HTML = readFileSync(HTML_PATH, "utf8");
const ENGINE_SOURCE = readFileSync(ENGINE_PATH, "utf8");
const VERSION = "0.1.5";

interface I18nApi {
  setLocale(locale: string): boolean;
  t(key: string): string;
  getLocale(): string;
}

/** 以 Vite 注入后的 window.USOPP_VERSION 启动真实 i18n 引擎。 */
function createEngine(seed: Record<string, unknown> | null = null): I18nApi {
  const store = new Map<string, string>();
  if (seed) store.set("usopp.prototype.v1", JSON.stringify(seed));
  const win: {
    USOPP_VERSION: string;
    USOPP_I18N?: I18nApi;
    localStorage: {
      getItem(key: string): string | null;
      setItem(key: string, value: string): void;
    };
    document: null;
  } = {
    USOPP_VERSION: VERSION,
    localStorage: {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => {
        store.set(key, String(value));
      },
    },
    document: null,
  };
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  new Function("window", ENGINE_SOURCE)(win);
  return win.USOPP_I18N as I18nApi;
}

const VERSION_KEYS = [
  "v__USOPP_VERSION__ · TCP/UDP 数据中转工具",
  "Usopp v__USOPP_VERSION__ · 已是最新版本",
  "Usopp v__USOPP_VERSION__ · 检查更新请前往「更新」页",
] as const;

describe("P0 · 版本号占位符 Vite 转换与运行时翻译", () => {
  const transformed = replaceVersionInTextNodes(HTML, VERSION);

  it("Vite 只替换文本节点，data-i18n 属性与 inline script 的 token 原样保留", () => {
    for (const key of VERSION_KEYS) {
      expect(HTML).toContain(`data-i18n="${key}"`);
      expect(transformed).toContain(`data-i18n="${key}"`);
    }
    // 两处无 data-i18n 的纯版本号 chip 必须显示真实版本。
    expect(transformed).toContain(`<span class="chip">v${VERSION}</span>`);
    expect(transformed).toContain(`class="badge gray" style="margin-left:6px">v${VERSION}</span>`);
    // toast 调用点传的仍是中文 key（引擎负责插值），不可被替换成 v0.1.5 形态。
    expect(transformed).toContain("toast('已是最新版本 v__USOPP_VERSION__')");
  });

  it("en-US / zh-TW / zh-CN 三处版本号 chip 均显示真实版本号与目标语言", () => {
    const api = createEngine();
    const expectations: Record<string, readonly string[]> = {
      "en-US": [
        "v0.1.5 · TCP/UDP Data Relay Tool",
        "Usopp v0.1.5 · Up to date",
        "Usopp v0.1.5 · Check for updates in the Update page",
      ],
      "zh-TW": [
        "v0.1.5 · TCP/UDP 資料中轉工具",
        "Usopp v0.1.5 · 已是最新版本",
        "Usopp v0.1.5 · 請至「更新」頁檢查更新",
      ],
      "zh-CN": [
        "v0.1.5 · TCP/UDP 数据中转工具",
        "Usopp v0.1.5 · 已是最新版本",
        "Usopp v0.1.5 · 检查更新请前往「更新」页",
      ],
    };
    for (const [locale, wanted] of Object.entries(expectations)) {
      expect(api.setLocale(locale)).toBe(true);
      expect(api.getLocale()).toBe(locale);
      VERSION_KEYS.forEach((key, index) => {
        expect(api.t(key), `${locale} key=${key}`).toBe(wanted[index]);
      });
    }
  });

  it("无 window.USOPP_VERSION 的环境（node 单测）token 原样保留，不出现空白", () => {
    const store = new Map<string, string>();
    const win: {
      USOPP_I18N?: I18nApi;
      localStorage: {
        getItem(key: string): string | null;
        setItem(key: string, value: string): void;
      };
      document: null;
    } = {
      localStorage: {
        getItem: (key) => store.get(key) ?? null,
        setItem: (key, value) => {
          store.set(key, String(value));
        },
      },
      document: null,
    };
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    new Function("window", ENGINE_SOURCE)(win);
    const api = win.USOPP_I18N as I18nApi;
    api.setLocale("en-US");
    expect(api.t(VERSION_KEYS[0])).toBe("v__USOPP_VERSION__ · TCP/UDP Data Relay Tool");
  });

  it("白名单守卫仍匹配词表里的 token（运行时插值不修改词表本体）", () => {
    const api = createEngine();
    api.setLocale("en-US");
    expect(api.t("v__USOPP_VERSION__ · TCP/UDP 数据中转工具")).toContain("TCP/UDP");
    for (const key of VERSION_KEYS) {
      expect(key).toContain("v__USOPP_VERSION__");
    }
  });
});
