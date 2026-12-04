/**
 * 窗口内快捷键（捕获阶段）：复用原型 DOM 点击语义，不改原型代码。
 * macOS 用 ⌘，Windows/Linux 用 Ctrl；输入框 / 下拉 / 弹窗聚焦时不触发。
 */
export type ShortcutAction = "newTcp" | "newUdp" | "toggleRun" | "clearData" | "toggleSendArea";

export interface KeyBinding {
  key: string;
  shift: boolean;
  action: ShortcutAction;
}

export const SHORTCUT_TABLE: readonly KeyBinding[] = [
  { key: "t", shift: true, action: "newTcp" },
  { key: "u", shift: true, action: "newUdp" },
  { key: "enter", shift: false, action: "toggleRun" },
  { key: "k", shift: false, action: "clearData" },
  { key: "s", shift: true, action: "toggleSendArea" },
] as const;

/** 输入框 / 下拉 / 富文本内不劫持按键。 */
export function isEditableTarget(target: EventTarget | null): boolean {
  const element = target as { closest?: (selector: string) => unknown } | null;
  return typeof element?.closest === "function"
    ? element.closest("input, textarea, select, [contenteditable='true']") != null
    : false;
}

/** 任一打开的弹窗（含 bridge 注入的退出确认）都屏蔽快捷键。 */
export function hasModalOpen(): boolean {
  if (typeof document === "undefined") return false;
  return document.querySelectorAll(".modal-mask.open").length > 0;
}

/** macOS 只认 Meta，其它平台只认 Ctrl（同时按下两者不触发）。 */
export function modifierOf(event: KeyboardEvent, isMacOS: boolean): boolean {
  return isMacOS ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

function clickSelector(selector: string): boolean {
  if (typeof document === "undefined") return false;
  const element = document.querySelector<HTMLElement>(selector);
  if (!element || typeof element.click !== "function") return false;
  element.click();
  return true;
}

/** 按动作派发到 IIFE 的既有按钮；发送区切换同时回写 store 偏好。 */
export function dispatch(
  action: ShortcutAction,
  onSendAreaToggle?: (visible: boolean) => void,
): void {
  switch (action) {
    case "newTcp":
      clickSelector('#addMenu [data-add="TCP"]');
      break;
    case "newUdp":
      clickSelector('#addMenu [data-add="UDP"]');
      break;
    case "toggleRun":
      clickSelector("#toggleRun");
      break;
    case "clearData":
      clickSelector("#clearData");
      break;
    case "toggleSendArea": {
      const activeView = document
        ?.querySelector<HTMLElement>(".view-tab.active")
        ?.getAttribute?.("data-view");
      const target = activeView === "send" ? "data" : "send";
      clickSelector(`.view-tab[data-view="${target}"]`);
      onSendAreaToggle?.(target === "send");
      break;
    }
    default:
      break;
  }
}

/**
 * 捕获阶段 keydown 判定入口；命中返回 true 并阻止后续处理器。
 * 守卫顺序严格遵循设计： composing → repeat → alt → 修饰键 → shift → 输入焦点 → 弹窗。
 */
export function handleShortcutKeydown(
  event: KeyboardEvent,
  isMacOS: boolean,
  onSendAreaToggle?: (visible: boolean) => void,
): boolean {
  if (event.isComposing || event.repeat || event.altKey) return false;
  if (!modifierOf(event, isMacOS)) return false;
  const key = typeof event.key === "string" ? event.key.toLowerCase() : "";
  const binding = SHORTCUT_TABLE.find((item) => item.key === key && item.shift === event.shiftKey);
  if (!binding) return false;
  if (isEditableTarget(event.target)) return false;
  if (hasModalOpen()) return false;
  event.preventDefault();
  event.stopImmediatePropagation();
  dispatch(binding.action, onSendAreaToggle);
  return true;
}

/** 注册窗口内快捷键；重复调用只注册一次。返回 unlisten 便于测试清理。 */
export function installShortcuts(
  isMacOS: boolean,
  onSendAreaToggle?: (visible: boolean) => void,
): () => void {
  if (typeof document === "undefined") return () => {};
  const handler = (event: KeyboardEvent): void => {
    handleShortcutKeydown(event, isMacOS, onSendAreaToggle);
  };
  document.addEventListener("keydown", handler, true);
  rewriteKeycaps(isMacOS);
  return () => document.removeEventListener("keydown", handler, true);
}

/** 设置页 keycap 文本按平台改写，不改 HTML 源文件。 */
export function rewriteKeycaps(isMacOS: boolean): void {
  if (typeof document === "undefined") return;
  const text = isMacOS ? "⌘" : "Ctrl";
  document
    .querySelectorAll<HTMLElement>('.settings-pane[data-pane="shortcuts"] .keycap')
    .forEach((element) => {
      if (element.textContent === "⌘") element.textContent = text;
    });
}
