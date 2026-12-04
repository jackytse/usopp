/** 5 条窗口内快捷键：平台修饰键、精确 Shift、输入框/弹窗守卫与 keycap 改写。 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  dispatch,
  handleShortcutKeydown,
  installShortcuts,
  isEditableTarget,
  modifierOf,
  rewriteKeycaps,
  SHORTCUT_TABLE,
} from "@/utils/shortcuts";

const originalGlobals = {
  window: (globalThis as { window?: unknown }).window,
  document: (globalThis as { document?: unknown }).document,
};

interface StubElement {
  click: ReturnType<typeof vi.fn>;
  textContent: string;
  closest: ReturnType<typeof vi.fn>;
  getAttribute: ReturnType<typeof vi.fn>;
  dataset: Record<string, string>;
}

function element(overrides: Partial<StubElement> = {}): StubElement {
  return {
    click: vi.fn(),
    textContent: "",
    closest: vi.fn(() => null),
    getAttribute: vi.fn(() => null),
    dataset: {},
    ...overrides,
  };
}

let nodes: Record<string, StubElement>;
let modalOpen: boolean;
let keycaps: StubElement[];
let listeners: Array<{ type: string; fn: (event: KeyboardEvent) => void; capture: boolean }>;

function installDom(): void {
  nodes = {
    '#addMenu [data-add="TCP"]': element(),
    '#addMenu [data-add="UDP"]': element(),
    "#toggleRun": element(),
    "#clearData": element(),
    '.view-tab[data-view="send"]': element(),
    '.view-tab[data-view="data"]': element(),
    ".view-tab.active": element({ getAttribute: vi.fn(() => "data") }),
  };
  modalOpen = false;
  keycaps = [element({ textContent: "⌘" }), element({ textContent: "⇧" })];
  listeners = [];
  const doc = {
    querySelector: vi.fn((selector: string) => nodes[selector] ?? null),
    querySelectorAll: vi.fn((selector: string) => {
      if (selector === ".modal-mask.open") return modalOpen ? [element()] : [];
      if (selector.includes(".keycap")) return keycaps;
      return [];
    }),
    addEventListener: vi.fn(
      (type: string, fn: (event: KeyboardEvent) => void, capture?: boolean) => {
        listeners.push({ type, fn, capture: capture === true });
      },
    ),
    removeEventListener: vi.fn(),
  };
  Object.defineProperty(globalThis, "document", { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, "window", {
    value: { matchMedia: undefined },
    configurable: true,
    writable: true,
  });
}

function keypress(
  key: string,
  options: {
    mac?: boolean;
    shift?: boolean;
    target?: unknown;
    composing?: boolean;
    repeat?: boolean;
    alt?: boolean;
  } = {},
): KeyboardEvent {
  const mac = options.mac ?? false;
  return {
    key,
    shiftKey: options.shift ?? false,
    ctrlKey: mac ? false : true,
    metaKey: mac ? true : false,
    altKey: options.alt ?? false,
    isComposing: options.composing ?? false,
    repeat: options.repeat ?? false,
    target: options.target ?? null,
    preventDefault: vi.fn(),
    stopImmediatePropagation: vi.fn(),
  } as unknown as KeyboardEvent;
}

describe("窗口内快捷键", () => {
  beforeEach(installDom);
  afterAll(() => {
    for (const [key, value] of Object.entries(originalGlobals)) {
      Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    }
  });

  it("SHORTCUT_TABLE 恰好 5 条映射", () => {
    expect(SHORTCUT_TABLE.map((item) => item.action)).toEqual([
      "newTcp",
      "newUdp",
      "toggleRun",
      "clearData",
      "toggleSendArea",
    ]);
  });

  it("Windows/Linux：5 条快捷键命中对应 DOM 点击", () => {
    const toggles: Array<[string, boolean]> = [
      ["t", true],
      ["u", true],
      ["Enter", false],
      ["k", false],
      ["s", true],
    ];
    const expected = [
      nodes['#addMenu [data-add="TCP"]'],
      nodes['#addMenu [data-add="UDP"]'],
      nodes["#toggleRun"],
      nodes["#clearData"],
      nodes['.view-tab[data-view="send"]'],
    ];
    toggles.forEach(([key, shift], index) => {
      expect(handleShortcutKeydown(keypress(key, { shift }), false)).toBe(true);
      expect(expected[index].click).toHaveBeenCalledTimes(1);
    });
  });

  it("macOS 只认 Meta；Ctrl 在 macOS 不触发，Meta 在非 macOS 不触发", () => {
    expect(modifierOf(keypress("t", { mac: true, shift: true }), true)).toBe(true);
    expect(
      handleShortcutKeydown(
        { ...keypress("t", { shift: true }), ctrlKey: true } as KeyboardEvent,
        true,
      ),
    ).toBe(false);
    const wrong = {
      ...keypress("t", { shift: true }),
      ctrlKey: false,
      metaKey: true,
    } as KeyboardEvent;
    expect(handleShortcutKeydown(wrong, false)).toBe(false);
    expect(nodes['#addMenu [data-add="TCP"]'].click).not.toHaveBeenCalled();
  });

  it("Shift / 大小写精确匹配，组合多余修饰键不触发", () => {
    expect(handleShortcutKeydown(keypress("t", { shift: false }), false)).toBe(false);
    expect(handleShortcutKeydown(keypress("Enter", { shift: true }), false)).toBe(false);
    expect(handleShortcutKeydown(keypress("k", { alt: true }), false)).toBe(false);
    expect(nodes["#clearData"].click).not.toHaveBeenCalled();
  });

  it("输入法组合中、按键重复、输入框/下拉/富文本与打开弹窗均不触发", () => {
    expect(handleShortcutKeydown(keypress("k", { composing: true }), false)).toBe(false);
    expect(handleShortcutKeydown(keypress("k", { repeat: true }), false)).toBe(false);
    const editable = element({
      closest: vi.fn((selector: string) => (selector.includes("input") ? {} : null)),
    });
    expect(isEditableTarget(editable)).toBe(true);
    expect(handleShortcutKeydown(keypress("k", { target: editable }), false)).toBe(false);
    modalOpen = true;
    expect(handleShortcutKeydown(keypress("k"), false)).toBe(false);
    expect(nodes["#clearData"].click).not.toHaveBeenCalled();
  });

  it("发送区切换复用 view-tab 点击并回写偏好；keycap 按平台改写", () => {
    const onToggle = vi.fn();
    dispatch("toggleSendArea", onToggle);
    expect(nodes['.view-tab[data-view="send"]'].click).toHaveBeenCalledTimes(1);
    expect(onToggle).toHaveBeenCalledWith(true);

    nodes[".view-tab.active"].getAttribute = vi.fn(() => "send");
    dispatch("toggleSendArea", onToggle);
    expect(nodes['.view-tab[data-view="data"]'].click).toHaveBeenCalledTimes(1);
    expect(onToggle).toHaveBeenLastCalledWith(false);

    rewriteKeycaps(false);
    expect(keycaps[0].textContent).toBe("Ctrl");
    expect(keycaps[1].textContent).toBe("⇧");
  });

  it("installShortcuts 注册捕获阶段 keydown 并实际派发", () => {
    const unlisten = installShortcuts(false);
    expect(listeners).toHaveLength(1);
    expect(listeners[0]).toMatchObject({ type: "keydown", capture: true });
    const event = keypress("k");
    listeners[0].fn(event);
    expect(nodes["#clearData"].click).toHaveBeenCalledTimes(1);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(event.stopImmediatePropagation).toHaveBeenCalled();
    expect(typeof unlisten).toBe("function");
  });
});
