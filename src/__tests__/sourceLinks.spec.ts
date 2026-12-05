/**
 * 回归用例：设置-关于页的两个源码仓库链接必须真实可见，且 Tauri 下点击走
 * open_source_repo IPC（webview 不直接跳外部 URL）；浏览器预览保留默认跳转。
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

const H = vi.hoisted(() => ({
  listen: vi.fn(async () => () => {}),
  invoke: vi.fn(async () => ({ code: 0, data: null, message: "" })),
  getCurrentWindow: vi.fn(() => ({
    onCloseRequested: vi.fn(async () => () => {}),
    close: vi.fn().mockResolvedValue(undefined),
  })),
}));

vi.mock("@tauri-apps/api/event", () => ({ listen: H.listen }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: H.invoke }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: H.getCurrentWindow }));

const HTML = readFileSync(new URL("../../index.html", import.meta.url), "utf8");

type ClickHandler = (event: { preventDefault: () => void }) => void;

function installGlobals(handlers: ClickHandler[]): void {
  const link = (url: string) => ({
    getAttribute: vi.fn(() => url),
    addEventListener: vi.fn((type: string, cb: ClickHandler) => {
      if (type === "click") handlers.push(cb);
    }),
  });
  const links = [
    link("https://cnb.cool/jackytse/usopp"),
    link("https://github.com/jackytse/usopp"),
  ];
  const dummyElement = { setAttribute: vi.fn(), querySelectorAll: vi.fn(() => []) };
  const element = () => ({
    ...dummyElement,
    style: {},
    dataset: {},
    classList: { add: vi.fn(), remove: vi.fn(), contains: vi.fn(() => false) },
    appendChild: vi.fn(),
    setAttributeNS: vi.fn(),
  });
  const win = {
    __TAURI_INTERNALS__: {},
    addEventListener: vi.fn(),
    setInterval: vi.fn(() => 0),
  };
  const doc = {
    querySelector: vi.fn(() => dummyElement),
    querySelectorAll: vi.fn((selector: string) =>
      selector === "a[data-source-link]" ? links : [],
    ),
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

describe("关于页源码链接", () => {
  it("about 面板列出 CNB 与 GitHub 两条可点击地址", () => {
    const start = HTML.indexOf('<section class="settings-pane" data-pane="about">');
    const end = HTML.indexOf("</section>", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const about = HTML.slice(start, end);
    expect(about).toContain('href="https://cnb.cool/jackytse/usopp"');
    expect(about).toContain('href="https://github.com/jackytse/usopp"');
    expect(about.match(/data-source-link/g)).toHaveLength(2);
    expect(about).toContain("源码 · CNB");
    expect(about).toContain("源码 · GitHub");
  });

  it("Tauri 下点击拦截默认跳转并调用 open_source_repo", async () => {
    H.invoke.mockResolvedValue({ code: 0, data: null, message: "" });
    const handlers: ClickHandler[] = [];
    installGlobals(handlers);
    vi.resetModules();
    await import("../prototypeBridge");
    expect(handlers).toHaveLength(2);

    H.invoke.mockClear();
    const preventDefault = vi.fn();
    handlers[0]({ preventDefault });

    expect(preventDefault).toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(H.invoke).toHaveBeenCalledWith("open_source_repo", {
        url: "https://cnb.cool/jackytse/usopp",
      }),
    );

    handlers[1]({ preventDefault });
    await vi.waitFor(() =>
      expect(H.invoke).toHaveBeenCalledWith("open_source_repo", {
        url: "https://github.com/jackytse/usopp",
      }),
    );
  });

  it("检查更新只在更新页保留一个入口，关于页仅展示版本", () => {
    const aboutStart = HTML.indexOf('<section class="settings-pane" data-pane="about">');
    const aboutEnd = HTML.indexOf("</section>", aboutStart);
    expect(aboutStart).toBeGreaterThan(-1);
    const about = HTML.slice(aboutStart, aboutEnd);
    expect(about).not.toContain("data-check-update");
    expect(about).toContain("当前版本");

    const updateStart = HTML.indexOf('<section class="settings-pane" data-pane="update">');
    const updateEnd = HTML.indexOf("</section>", updateStart);
    expect(updateStart).toBeGreaterThan(-1);
    expect(HTML.slice(updateStart, updateEnd)).toContain("data-check-update");
    // 另一处出现的是事件绑定里的选择器字符串，不算按钮。
    expect(HTML.match(/<button[^>]*data-check-update/g)).toHaveLength(1);
  });
});
