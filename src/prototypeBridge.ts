/**
 * 原型运行入口桥接层（当前生产入口，不可删除）。
 *
 * 根 index.html 是 classic IIFE 交互原型，通过
 * `<script type="module" src="/src/prototypeBridge.ts">` 加载本文件。本文件把既有
 * Pinia store / IPC 能力暴露给原型，并在唯一的 1s 落盘 tick 上复用状态主动拉取
 * 与内存采样；不 import 任何组件，也不挂载 Vue SFC。
 *
 * 历史：Vue UI 层（main.ts / App.vue / 组件 / composables / router）曾一度加入，
 * 但从未被入口挂载，现已物理移除；当前构建仅包含本桥接层与 store / types / utils。
 * 回退参考：index.html.bak-2026-12-04 与 docs/prototype/usopp-layout-prototype.html
 *（两者均为冻结快照，SHA-256 见 docs/prototype/README-archive.md）。
 */
/**
 * 原型桥接层（P1）：把既有 Pinia store / IPC 能力暴露给 classic IIFE。
 *
 * 设计边界：
 * - 不 import src/main.ts，不挂载 Vue，不改变原型 DOM/CSS/文案；
 * - wiredTaskIds 只存内存，不进 PersistedConfig；seed 任务默认不接线；
 * - 命令名 / 事件名 / payload / 持久化字段结构全部沿用既有实现；
 * - 浏览器预览（非 Tauri）下 IPC 返回可预期错误，checkUpdate 回落到原型演示文案。
 * - 自动更新闭环委托给 src/autoUpdate.ts：运行时注入右上角确认浮层，
 *   启动时按持久化开关静默检查，用户确认后才下载安装；本文件只负责接线。
 */
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { createPinia, setActivePinia } from "pinia";

import type {
  ApiResponse,
  CloseBehaviorPayload,
  CloseMode,
  RelayDataEventPayload,
} from "@/types/events";
import type { RuntimeSnapshotPayload } from "@/types/runtime";
import type { SystemEventKind } from "@/types/views";
import type {
  GlobalSettings,
  SettingsUIKey,
  SettingsValue,
  UiSettingsSnapshot,
} from "@/types/relay";
import {
  APP_EVENTS,
  isFinalCloseMode,
  mapDataEvent,
  mapInstanceStatus,
  normalizeCloseMode,
  RELAY_EVENTS,
  type InstanceStatusPayload,
  type RelayErrorPayload,
} from "@/types/events";
import {
  createTcpConfig,
  createUdpConfig,
  type PersistedConfig,
  type RelayMode,
  type TabMeta,
  type TcpConfig,
  type UdpConfig,
} from "@/types/relay";
import { useAppState } from "@/stores/appState";
import { useSettingsStore } from "@/stores/settings";
import { invokeCommand } from "@/utils/ipc";
import { isWindows } from "@/utils/platform";
import { bucketStartOf, seriesToPoints } from "@/utils/chart";
import { isRepeatableSystemStatus } from "@/utils/format";
import {
  normalizeSettings,
  normalizeUiValue,
  SETTING_DEFAULTS,
  SETTING_KEY_MAP,
  uiSnapshotOf,
} from "@/utils/settings";
import { applyVisualAll } from "@/utils/visualSettings";
import { installShortcuts } from "@/utils/shortcuts";
import { AUTO_CHECK_STORAGE_KEY, AutoUpdateController, UPDATE_CHANNEL_KEY } from "@/autoUpdate";

/**
 * Tauri 桌面窗口采用 Overlay 标题栏，原生提供红黄绿窗口按钮；
 * 原型自带的 .lights 圆点仅供浏览器预览使用，两者在桌面端会重叠成两排。
 * 仅在 Tauri 运行时注入最小样式：隐藏模拟圆点，并在 macOS 为原生按钮
 * 留出左侧空间（与 Vue 版 AppTopBar 的 macInset 一致），浏览器预览保持原样。
 * Windows 则关闭原生装饰，在应用标题栏右侧注入自定义窗口按钮（见下方）。
 */
const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const isMacOS =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent);

/** i18n 引擎的运行时接口（head 同步脚本注入；node DOM stub 单测可缺省）。 */
interface RuntimeI18nApi {
  t(key: string): string;
  applyLocale(root?: unknown): void;
}

/** 读取当前 i18n 引擎；bridge 的所有运行时 DOM 文案都经此入口翻译。 */
function getRuntimeI18n(): RuntimeI18nApi | null {
  if (typeof window === "undefined") return null;
  const api = (window as Window & { USOPP_I18N?: RuntimeI18nApi }).USOPP_I18N;
  return api && typeof api.t === "function" ? api : null;
}

/** 运行时文案：命中词表走译文，未注入引擎时回退中文原文（浏览器预览 / 单测安全）。 */
function trUi(key: string): string {
  return getRuntimeI18n()?.t(key) ?? key;
}

/** 懒创建节点在 open() 时按当前语言重算，避免切换语言后再次打开仍是旧语言。 */
function applyI18nTo(root: unknown): void {
  getRuntimeI18n()?.applyLocale(root);
}

/** 在 Tauri 运行时适配原生窗口按钮；重复执行（如 HMR）不会重复注入。 */
function hidePrototypeWindowDots(): void {
  if (!isTauri || typeof document === "undefined" || !document.head) return;
  if (document.querySelector("style[data-usopp-window-controls='native']")) return;
  const style = document.createElement("style");
  style.dataset.usoppWindowControls = "native";
  style.textContent = [
    ".lights { display: none !important; }",
    // 78px 让开 macOS 原生 traffic lights，避免压住 "Usopp" 标题。
    isMacOS ? ".titlebar { padding-left: 78px !important; }" : "",
  ]
    .filter(Boolean)
    .join("\n");
  document.head.appendChild(style);
}

/**
 * Overlay 标题栏在 Tauri 下必须显式声明拖拽区才可反复拖动；
 * 标题栏内交互元素显式退出拖拽，避免点击（如“检测更新”）被窗口拖动吞掉。
 * 本项目锁定 Tauri 2.13，支持 data-tauri-drag-region="false"；非 Tauri 不注入，原型保持原样。
 */
const TITLEBAR_INTERACTIVE_SELECTOR = [
  "button",
  "a",
  "input",
  "select",
  "textarea",
  '[role="button"]',
  ".chip",
  "#quickUpdateBtn",
  "[data-check-update]",
].join(", ");

/**
 * 空值 drag-region 只命中元素本身，标题栏空白区由这些非交互子元素占据，
 * 需逐个补空值属性，点击文字/留白才能触发窗口拖动。
 */
const TITLEBAR_PASSTHROUGH_SELECTOR = ".app-name, .app-sub, .spacer";

function setupTauriTitlebarDrag(): void {
  if (!isTauri || typeof document === "undefined") return;
  const titlebar = document.querySelector<HTMLElement>(".titlebar");
  if (!titlebar) return;
  titlebar.setAttribute("data-tauri-drag-region", "");
  titlebar.querySelectorAll<HTMLElement>(TITLEBAR_PASSTHROUGH_SELECTOR).forEach((element) => {
    element.setAttribute("data-tauri-drag-region", "");
  });
  titlebar.querySelectorAll<HTMLElement>(TITLEBAR_INTERACTIVE_SELECTOR).forEach((element) => {
    element.setAttribute("data-tauri-drag-region", "false");
  });
}

/**
 * Windows 专属：在应用标题栏右侧绘制最小化 / 最大化（还原）/ 关闭按钮。
 * 冻结原型与 index.html 不写入任何平台相关 DOM/CSS，只由 Tauri Windows 运行时注入；
 * macOS 保留系统 traffic lights，浏览器预览与其他桌面平台完全不变。
 * 关闭按钮走 appWindow.close()，与系统 X 一样由 Rust 的 CloseRequested 统一决策。
 */
const WIN_CONTROLS_MARKER = "data-usopp-win-controls";

function setupWindowsWindowControls(): void {
  if (!isTauri || !isWindows() || typeof document === "undefined") return;
  if (document.querySelector(`[${WIN_CONTROLS_MARKER}]`)) return;
  const titlebar = document.querySelector<HTMLElement>(".titlebar");
  if (!titlebar || !titlebar.isConnected) return;

  const style = document.createElement("style");
  style.setAttribute(WIN_CONTROLS_MARKER, "");
  style.textContent = [
    // Overlay 标题栏让 WebView 顶到窗口边缘，系统只在左右下三边画 DWM 灰边，
    // 顶部缺边框显得不一致。用 inset box-shadow 在内容四边补一圈浅灰细线，
    // 不占布局、不影响点击，左右下与系统边框贴合，顶部补齐，视觉四边统一。
    ".window { box-shadow: inset 0 0 0 1px #d0d4da; }",
    ".titlebar { padding-right: 0 !important; }",
    ".win-controls { display: flex; align-self: stretch; align-items: stretch; }",
    ".win-controls .win-sep { width: 1px; height: 18px; align-self: center; margin-right: 6px; background: #e2e8f0; }",
    ".win-controls button { width: 44px; height: 100%; padding: 0; border: 0; background: transparent; color: #475569; display: grid; place-items: center; cursor: default; transition: background-color 120ms ease, color 120ms ease; }",
    ".win-controls button:hover { background: #e9edf3; }",
    ".win-controls button:active { background: #dbe3ed; }",
    '.win-controls button[data-win-action="close"]:hover { background: #c42b1c; color: #ffffff; }',
    '.win-controls button[data-win-action="close"]:active { background: #a92418; color: #ffffff; }',
    ".win-controls svg { width: 12px; height: 12px; fill: none; stroke: currentColor; stroke-width: 1.2; stroke-linecap: square; }",
    ".win-controls .win-restore { display: none; }",
    '.win-controls[data-maximized="true"] .win-max { display: none; }',
    '.win-controls[data-maximized="true"] .win-restore { display: block; }',
  ].join("\n");
  document.head.appendChild(style);

  const controls = document.createElement("div");
  controls.className = "win-controls";
  controls.setAttribute(WIN_CONTROLS_MARKER, "");
  controls.setAttribute("data-tauri-drag-region", "false");
  controls.innerHTML = [
    '<span class="win-sep" aria-hidden="true"></span>',
    `<button type="button" data-win-action="minimize" title="${trUi("最小化窗口")}" aria-label="${trUi("最小化窗口")}" data-i18n-title="最小化窗口" data-i18n-aria-label="最小化窗口"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M1.5 6h9"/></svg></button>`,
    `<button type="button" data-win-action="maximize" title="${trUi("最大化窗口")}" aria-label="${trUi("最大化窗口")}" data-i18n-title="最大化窗口" data-i18n-aria-label="最大化窗口"><svg class="win-max" viewBox="0 0 12 12" aria-hidden="true"><rect x="1.6" y="1.6" width="8.8" height="8.8"/></svg><svg class="win-restore" viewBox="0 0 12 12" aria-hidden="true"><path d="M3.6 1.6h6.8v6.8"/><path d="M1.6 3.6h6.8v6.8"/></svg></button>`,
    `<button type="button" data-win-action="close" title="${trUi("关闭窗口")}" aria-label="${trUi("关闭窗口")}" data-i18n-title="关闭窗口" data-i18n-aria-label="关闭窗口"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M1.5 1.5 10.5 10.5M10.5 1.5 1.5 10.5"/></svg></button>`,
  ].join("");
  titlebar.appendChild(controls);
  applyI18nTo(controls);

  const maximizeButton = controls.querySelector<HTMLButtonElement>('[data-win-action="maximize"]');
  const appWindowPromise = import("@tauri-apps/api/window")
    .then(({ getCurrentWindow }) => getCurrentWindow())
    .catch(() => null);

  const syncMaximized = async (): Promise<void> => {
    const appWindow = await appWindowPromise;
    if (!appWindow || !maximizeButton) return;
    try {
      const maximized = await appWindow.isMaximized();
      controls.dataset.maximized = String(maximized);
      // 词表 key 始终是简体原文，译文按当前 locale 即时计算；属性标记让 setLocale 后自动跟随。
      const key = maximized ? "还原窗口" : "最大化窗口";
      const label = trUi(key);
      maximizeButton.title = label;
      maximizeButton.setAttribute("aria-label", label);
      maximizeButton.setAttribute("data-i18n-title", key);
      maximizeButton.setAttribute("data-i18n-aria-label", key);
    } catch {
      controls.dataset.maximized = "false";
    }
  };

  controls.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>(
      "button[data-win-action]",
    );
    const action = button?.dataset.winAction;
    if (!action) return;
    void appWindowPromise.then(async (appWindow) => {
      if (!appWindow) return;
      try {
        if (action === "minimize") await appWindow.minimize();
        else if (action === "maximize") {
          await appWindow.toggleMaximize();
          await syncMaximized();
        } else if (action === "close") await appWindow.close();
      } catch {
        // 桌面窗口不可用时静默降级，不影响页面内操作。
      }
    });
  });

  // 双击标题栏空白处切换最大化，补齐原生标题栏的常用交互习惯。
  titlebar.addEventListener("dblclick", (event) => {
    const target = event.target as HTMLElement;
    if (target.closest("button, a, input, select, textarea, [data-tauri-drag-region='false']")) {
      return;
    }
    void appWindowPromise.then(async (appWindow) => {
      if (!appWindow) return;
      try {
        await appWindow.toggleMaximize();
        await syncMaximized();
      } catch {
        // 同上，静默降级。
      }
    });
  });

  window.addEventListener("resize", () => void syncMaximized());
  void syncMaximized();
}

/**
 * 关闭行为询问弹窗（仅 Tauri 桌面端）：
 * - Rust 在 CloseRequested 时先 prevent_close，再发 app://close-behavior-request；
 * - 本文件只负责弹窗与 IPC，不再用 JS onCloseRequested 拦截（避免与 Rust 双弹窗）；
 * - DOM/CSS 运行时注入，冻结原型与 index.html 保持逐字节不变；
 * - 浏览器预览（非 Tauri）不注入任何 DOM/CSS、不注册监听、不接线 IPC。
 */
const CLOSE_BEHAVIOR_MARKER = "data-usopp-close-behavior";
const CLOSE_BEHAVIOR_STYLE_ID = "usopp-close-behavior-style";
const CLOSE_BEHAVIOR_SETTING_SELECTOR = '#settingsModal [data-setting="minimizeToTray"]';

interface CloseBehaviorDialog {
  mask: HTMLElement;
  open: () => void;
  close: () => void;
  isOpen: () => boolean;
}

/** 运行时构造关闭询问弹窗；右上 X、遮罩点击与 Esc 都只关窗、不写偏好。 */
function createCloseBehaviorDialog(
  onChoice: (mode: "tray" | "exit", remember: boolean) => void,
): CloseBehaviorDialog | null {
  if (typeof document === "undefined" || !document.body) return null;
  // HMR 重入保护：已有注入则不再重复创建。
  if (document.querySelector(`[${CLOSE_BEHAVIOR_MARKER}]`)) return null;

  const style = document.createElement("style");
  style.id = CLOSE_BEHAVIOR_STYLE_ID;
  style.setAttribute(CLOSE_BEHAVIOR_MARKER, "");
  style.textContent = [
    `[${CLOSE_BEHAVIOR_MARKER}] .modal { width: min(460px, 100%); }`,
    `[${CLOSE_BEHAVIOR_MARKER}] .modal-head { padding: 16px 18px; }`,
    `[${CLOSE_BEHAVIOR_MARKER}] .modal-body { padding: 18px 18px 20px; }`,
    `[${CLOSE_BEHAVIOR_MARKER}] .modal-body p { font-size: 12.5px; color: var(--muted); line-height: 1.7; margin: 0; }`,
    `[${CLOSE_BEHAVIOR_MARKER}] .modal-actions { justify-content: space-between; align-items: center; margin-top: 18px; gap: 8px; }`,
    `[${CLOSE_BEHAVIOR_MARKER}] .modal-actions label { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--muted); white-space: nowrap; cursor: pointer; }`,
    `[${CLOSE_BEHAVIOR_MARKER}] .modal-actions label input { accent-color: var(--accent); margin: 0; }`,
    `[${CLOSE_BEHAVIOR_MARKER}] .button-group { display: flex; gap: 8px; }`,
  ].join("\n");

  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.setAttribute(CLOSE_BEHAVIOR_MARKER, "");

  const modal = document.createElement("div");
  modal.className = "modal";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-labelledby", "usopp-close-behavior-title");

  const head = document.createElement("div");
  head.className = "modal-head";

  const title = document.createElement("h2");
  title.id = "usopp-close-behavior-title";
  title.textContent = trUi("关闭 Usopp");
  title.setAttribute("data-i18n", "关闭 Usopp");

  const grow = document.createElement("span");
  grow.className = "grow";

  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "icon-btn";
  // 词表里裸「关闭」译为 Off（下拉开关语义），按钮用「关闭#按钮」消歧。
  closeButton.title = trUi("关闭#按钮");
  closeButton.setAttribute("aria-label", trUi("关闭#按钮"));
  closeButton.setAttribute("data-i18n-title", "关闭#按钮");
  closeButton.setAttribute("data-i18n-aria-label", "关闭#按钮");
  closeButton.innerHTML = '<svg class="icon"><use href="#i-x"/></svg>';

  head.append(title, grow, closeButton);

  const body = document.createElement("div");
  body.className = "modal-body";

  const description = document.createElement("p");
  description.textContent = trUi("关闭窗口后希望 Usopp 如何处理？");
  description.setAttribute("data-i18n", "关闭窗口后希望 Usopp 如何处理？");

  const actions = document.createElement("div");
  actions.className = "row modal-actions";

  // 「不再询问」默认勾选：勾选时记住本次选择，不勾选则下次仍询问。
  const rememberLabel = document.createElement("label");
  const rememberCheckbox = document.createElement("input");
  rememberCheckbox.type = "checkbox";
  rememberCheckbox.checked = true;
  const rememberText = document.createElement("span");
  rememberText.textContent = trUi("不再询问");
  rememberText.setAttribute("data-i18n", "不再询问");
  rememberLabel.append(rememberCheckbox, rememberText);

  const buttons = document.createElement("div");
  buttons.className = "row button-group";

  const trayButton = document.createElement("button");
  trayButton.type = "button";
  trayButton.className = "btn sm primary";
  trayButton.textContent = trUi("最小化到托盘（后台运行）");
  trayButton.setAttribute("data-i18n", "最小化到托盘（后台运行）");

  const exitButton = document.createElement("button");
  exitButton.type = "button";
  exitButton.className = "btn sm";
  exitButton.textContent = trUi("退出应用");
  exitButton.setAttribute("data-i18n", "退出应用");

  buttons.append(trayButton, exitButton);
  actions.append(rememberLabel, buttons);
  body.append(description, actions);
  modal.append(head, body);
  mask.append(modal);

  let isOpen = false;
  let lastFocused: HTMLElement | null = null;

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && isOpen) {
      event.preventDefault();
      close();
    }
  };

  function open(): void {
    // 连点系统 X 只弹一次：Rust 每次都会 emit，这里做前端重入守卫。
    if (isOpen) return;
    isOpen = true;
    lastFocused =
      typeof HTMLElement !== "undefined" && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    mask.classList.add("open");
    // 弹窗是 close 事件到达时懒创建的，不走启动时全局 applyLocale；每次打开按当前语言重算。
    applyI18nTo(mask);
    document.addEventListener("keydown", onKeyDown);
    // 默认聚焦安全项（后台运行），避免键盘用户误触退出。
    trayButton.focus();
  }

  function close(): void {
    if (!isOpen) return;
    isOpen = false;
    mask.classList.remove("open");
    document.removeEventListener("keydown", onKeyDown);
    if (lastFocused?.isConnected) lastFocused.focus();
    lastFocused = null;
  }

  const choose = (mode: "tray" | "exit"): void => {
    if (!isOpen) return;
    // 先关窗再发 IPC：exit 分支进程会立刻退出，Promise 可能来不及 resolve。
    close();
    onChoice(mode, rememberCheckbox.checked);
  };

  closeButton.addEventListener("click", close);
  trayButton.addEventListener("click", () => choose("tray"));
  exitButton.addEventListener("click", () => choose("exit"));
  mask.addEventListener("click", (event) => {
    if (event.target === mask) close();
  });

  document.head.appendChild(style);
  document.body.appendChild(mask);
  return { mask, open, close, isOpen: () => isOpen };
}

/** 关闭行为 IPC 封装：非 Tauri / 非法 mode 一律静默降级，绝不抛未捕获异常。 */
export async function getCloseBehavior(): Promise<CloseMode> {
  if (!isTauri) return "ask";
  try {
    const response = await invokeCommand<CloseBehaviorPayload>("get_close_behavior");
    return normalizeCloseMode(response.data?.mode) ?? "ask";
  } catch {
    return "ask";
  }
}

export async function setCloseBehavior(mode: CloseMode): Promise<void> {
  if (!isTauri || normalizeCloseMode(mode) === null) return;
  try {
    await invokeCommand<null>("set_close_behavior", { mode });
  } catch {
    // 浏览器预览 / 后端异常均静默降级。
  }
}

export async function respondCloseChoice(mode: "tray" | "exit", remember = true): Promise<void> {
  if (!isTauri || !isFinalCloseMode(mode)) return;
  try {
    await invokeCommand<null>("respond_close_choice", { mode, remember });
  } catch {
    // exit 分支进程立即退出，invoke 的 Promise 可能 reject；弹窗已先行关闭。
  }
}

let closeBehaviorDialog: CloseBehaviorDialog | null = null;

/** 懒创建弹窗：事件到达时 DOM 必定就绪，且 HMR 重入不会重复注入。 */
function ensureCloseBehaviorDialog(): CloseBehaviorDialog | null {
  if (closeBehaviorDialog) return closeBehaviorDialog;
  closeBehaviorDialog = createCloseBehaviorDialog((mode, remember) => {
    void respondCloseChoice(mode, remember);
  });
  return closeBehaviorDialog;
}

/** unlisten 保留在模块生命周期内（bridge 与页面同生命周期，不主动卸载）。 */
let _closeBehaviorUnlisten: UnlistenFn | null = null;
let closeRequestListening = false;

/**
 * 尽早注册 Rust → 前端关闭询问事件；非 Tauri 完全不注册。
 * 顶层调用（不 await 其它初始化）以缩小 emit 早于 listen 的竞态窗口。
 */
async function listenCloseRequest(): Promise<void> {
  if (!isTauri || closeRequestListening) return;
  closeRequestListening = true;
  try {
    _closeBehaviorUnlisten = await listen(APP_EVENTS.CLOSE_BEHAVIOR_REQUEST, () => {
      ensureCloseBehaviorDialog()?.open();
    });
  } catch (error) {
    closeRequestListening = false;
    console.warn("[usopp] 关闭询问事件监听注册失败:", error);
  }
}
void _closeBehaviorUnlisten;

/** 设置页下拉与偏好同步：把后端的 ask/tray/exit 回填到下拉框，不主动写盘。 */
async function syncSettingToggle(): Promise<void> {
  if (!isTauri || typeof document === "undefined") return;
  const mode = await getCloseBehavior();
  const select = document.querySelector<HTMLSelectElement>(CLOSE_BEHAVIOR_SETTING_SELECTOR);
  if (select) select.value = mode;
}

/** 委托监听设置下拉：index.html 的 settingsChange 只写原型内存，落盘由这里负责。 */
function setupCloseBehaviorSetting(): void {
  if (!isTauri || typeof document === "undefined") return;
  document.addEventListener(
    "change",
    (event) => {
      const target = event.target as HTMLElement | null;
      if (!target || target.getAttribute?.("data-setting") !== "minimizeToTray") return;
      const value = (target as HTMLSelectElement).value;
      if (isFinalCloseMode(value)) void setCloseBehavior(value);
      else if (value === "ask") void setCloseBehavior("ask");
    },
    true,
  );

  // 打开设置弹窗时，用 Rust 持久化的真实偏好回填下拉。
  // 原型 renderSettings() 会把 appSettings.minimizeToTray（布尔值）写进 select，
  // 而这里的值是 ask/tray/exit 字符串枚举，两者不匹配导致下拉显示空。
  // 捕获阶段注册 click，queueMicrotask 确保在 index.html 的 renderSettings 之后再回填。
  // 测试环境的 document stub 可能没有 getElementById，缺失时静默跳过。
  const railSettings = document.getElementById?.("railSettings");
  railSettings?.addEventListener?.(
    "click",
    () => {
      queueMicrotask(() => {
        void syncSettingToggle();
      });
    },
    true,
  );
}

/**
 * 可被 Ctrl+W 逐层关闭的原型弹窗；与 index.html 中带 open class 的 modal-mask 一致。
 * 用 querySelectorAll 的 DOM 顺序定位最上层（最后打开）的弹窗，一次按键只关一层。
 */
const CLOSE_SHORTCUT_MODAL_IDS = [
  "helpModal",
  "settingsModal",
  "notesModal",
  "renameModal",
  "deleteModal",
] as const;

/** 按 DOM 顺序取最后一个处于 open 的原型弹窗；没有则返回 null。 */
function topOpenModal(): HTMLElement | null {
  const selector = CLOSE_SHORTCUT_MODAL_IDS.map((id) => `#${id}`).join(", ");
  const candidates = document.querySelectorAll<HTMLElement>(selector);
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    if (candidates[index].classList.contains("open")) return candidates[index];
  }
  return null;
}

/**
 * ⌘W / Ctrl+W 关闭入口（仅 Tauri 注册，捕获阶段先于原型自身 keydown）：
 * - Windows：WebView2 不把 Ctrl+W 映射为关闭窗口，这里显式接管。有 open 弹窗时只关
 *   最上层一层（与该弹窗 X 一致地移除 open class）；无弹窗时走 getCurrentWindow().close()，
 *   与标题栏 X 共用 Rust 的 CloseRequested → ask/tray/exit 分流，绝不 destroy/exit 或
 *   自行 emit 退出事件绕开。输入框聚焦时同样生效。
 * - macOS / 其它平台：保持既有语义——仅设置弹窗打开时消费该键，其余完全交给系统。
 */
function setupCloseShortcut(): void {
  if (!isTauri || typeof document === "undefined") return;
  document.addEventListener(
    "keydown",
    (event: KeyboardEvent) => {
      const key = (event.key ?? "").toLowerCase();
      if (isWindows()) {
        if (!event.ctrlKey || event.metaKey || (key !== "w" && event.code !== "KeyW")) return;
        const modal = topOpenModal();
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!modal) {
          void import("@tauri-apps/api/window")
            .then(({ getCurrentWindow }) => getCurrentWindow().close())
            .catch(() => {
              // 桌面窗口不可用时静默降级，不影响页面内操作。
            });
          return;
        }
        modal.classList.remove("open");
        return;
      }
      if (!(event.metaKey || event.ctrlKey) || key !== "w") return;
      const modal = document.getElementById("settingsModal");
      if (!modal || !modal.classList.contains("open")) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      modal.classList.remove("open");
    },
    true,
  );
}

/**
 * Cmd+,（macOS）/ Ctrl+,（Windows/Linux）打开设置弹窗。
 *
 * - 纯前端冒泡监听：当前无原生菜单项占用该键，原型自身的 keydown 也不消费它；
 * - 在 isTauri 块外无条件注册，浏览器预览同样生效；
 * - code 兜底中文输入法（此时 event.key 可能不再是逗号）；
 * - 弹窗已 open 则忽略，避免重复 renderSettings() 重置用户正在编辑的控件。
 * 与 setupCloseShortcut()（Cmd/Ctrl+W 守卫、捕获阶段）键位与阶段都不同，互不干扰。
 */
function setupOpenSettingsShortcut(): void {
  if (typeof document === "undefined") return;
  document.addEventListener("keydown", (event: KeyboardEvent) => {
    if (!(event.metaKey || event.ctrlKey)) return;
    if (event.key !== "," && event.code !== "Comma") return;
    const modal = document.getElementById("settingsModal");
    if (modal?.classList.contains("open")) return;
    event.preventDefault();
    // 复用 index.html 的 railSettings 打开入口（内部含 renderSettings()）。
    document.getElementById("railSettings")?.click();
  });
}

/**
 * 关于页源码链接：Tauri webview 里 <a target="_blank"> 不会打开系统浏览器，
 * 拦截后改走 Rust 白名单命令；浏览器预览保留默认跳转。
 */
function setupSourceLinks(): void {
  if (!isTauri || typeof document === "undefined") return;
  document.querySelectorAll<HTMLAnchorElement>("a[data-source-link]").forEach((link) => {
    link.addEventListener("click", (event) => {
      const url = link.getAttribute("href");
      if (!url) return;
      event.preventDefault();
      void invokeCommand<void>("open_source_repo", { url }).then((response) => {
        if (response.code !== 0) console.warn("[usopp] 打开源码仓库失败:", response.message);
      });
    });
  });
}

hidePrototypeWindowDots();
setupTauriTitlebarDrag();

/**
 * 原型配置页「协议类型」允许的报文解析协议（对应 index.html 的 PROTOCOLS）。
 * 与传输模式 TCP/UDP 无关；仅用于校验，不写入 PersistedConfig 新字段。
 */
const PROTOCOL_VALUES = new Set([
  "none",
  "jt808_2011",
  "jt808_2013",
  "jt808_2019",
  "jt1078",
  "ta200",
  "bsj2929",
]);
/** 原型 IIFE 中任务对象的最小结构（只读它暴露的字段，不反向改造原型）。 */
export interface PrototypeEvent {
  t: number;
  dir?: "RR" | "LR";
  hex?: string;
  sys?: string;
  addr?: string;
  action?: string;
}

export interface PrototypeHistory {
  target: "platform" | "terminal";
  content: string;
  t: number;
}

export interface PrototypeTaskLike {
  id: string;
  name: string;
  mode: string;
  running: boolean;
  platformUp: boolean;
  terminalListening: boolean;
  terminalUp: boolean;
  platformIp: string;
  platformPort: number;
  localPort: number;
  terminalIp: string;
  terminalPort: number;
  platformUrl: string;
  forward: boolean;
  hex: boolean;
  /** 旧原型遗留字段：只在内存中保留，不参与配置映射、渲染与写盘。 */
  timeout?: number;
  limit: number;
  protocol: string;
  startedAt: number;
  stoppedMs: number;
  /** 概览「收发报文 / 转发流量」独立累计计数（原型任务字段，不参与后端配置映射）。 */
  msgRR?: number;
  msgLR?: number;
  msgBytes?: number;
  msgRRBytes?: number;
  msgLRBytes?: number;
  events: PrototypeEvent[];
  history: PrototypeHistory[];
  /** 预置 seed 任务标记；仅非 demo 任务进入 localStorage 自动保存。 */
  isDemo?: boolean;
  sendContents?: { platform: string; terminal: string };
  sendChecked?: { platform: boolean; terminal: boolean };
  /** 原型图表序列（14 点），由 store 的 1 秒桶实时映射；seed 任务自带演示曲线。 */
  charts?: Record<string, number[]>;
}

export type WireAction =
  | "toggleRun"
  | "connect"
  | "disconnect"
  | "listen"
  | "stoplisten"
  | "setProtocol"
  | "saveParams"
  | "exportConfig"
  | "clearData"
  | "clearAllLogs"
  | "exportData"
  | "send"
  | "clearHistory"
  | "clearHistoryAll"
  | "rename"
  | "delete";

export interface WireResult {
  ok: boolean;
  message: string;
}

export interface UsoppBridge {
  appState: ReturnType<typeof useAppState>;
  settings: ReturnType<typeof useSettingsStore>;
  /** 仅内存：已接真实能力的任务 id（等于真实 tabId / 原型 task.id）。 */
  wiredTaskIds: Set<string>;
  isTauri: boolean;
  isWired(taskId: string): boolean;
  markWired(taskId: string): void;
  invoke<T>(command: string, args?: Record<string, unknown>): Promise<ApiResponse<T>>;
  checkUpdate(): Promise<string>;
  createTask(mode: RelayMode, task: PrototypeTaskLike): string;
  syncTask(task: PrototypeTaskLike): void;
  updateConfig(task: PrototypeTaskLike, key: string, value: unknown): void;
  /** 修改自动滚动偏好并落盘，供实时数据页 checkbox / 用户上滚关闭时调用。 */
  setAutoScroll(enabled: boolean): void;
  /** 设置写操作的唯一入口：归一 → 写 store → 落盘 → 副作用。 */
  applySetting(key: SettingsUIKey, value: unknown): Promise<boolean>;
  /** 批量应用 UI 快照（启动恢复 / reset 使用）。 */
  applyAllSettings(partial?: Partial<UiSettingsSnapshot>): Promise<UiSettingsSnapshot>;
  /** 全部设置恢复默认：只改偏好，不动已有任务；落盘成功后才 toast。 */
  resetSettings(): Promise<UiSettingsSnapshot>;
  /** 只读 UI 快照。 */
  getSettings(): UiSettingsSnapshot;
  /** 重放主题 / 字体 / 紧凑副作用。 */
  applyVisualAll(): void;
  /** 按 noSleep 与运行中任务状态做边沿同步。 */
  syncSleepInhibition(): Promise<void>;
  /** 原型任务快照落盘（托盘退出前调用）。 */
  persistPrototypeTasks(): void;
  /** 关闭行为偏好：读取 / 写入 / 首次询问后的最终响应。 */
  getCloseBehavior(): Promise<CloseMode>;
  setCloseBehavior(mode: CloseMode): Promise<void>;
  respondCloseChoice(mode: "tray" | "exit"): Promise<void>;
  syncSettingToggle(): Promise<void>;
  perform(task: PrototypeTaskLike, action: WireAction, payload?: unknown): Promise<WireResult>;
}

declare global {
  interface Window {
    __usopp?: UsoppBridge;
    /** 原型 IIFE 暴露的任务数组，供 bridge 自动保存到 localStorage。 */
    __usoppTasks?: PrototypeTaskLike[];
    /** 原型 IIFE 暴露的当前活跃任务 id 读取器。 */
    __usoppGetActiveId?: () => string;
    /** 原型 IIFE 暴露的重渲染钩子，供后端异步状态事件刷新 UI。 */
    __usoppRenderAll?: () => void;
    /** 高频报文专用：数据区置脏 + 状态栏，不重绘概览（概览统一 1s 刷新）。 */
    __usoppRenderData?: () => void;
    __usoppRenderCharts?: () => void;
    /** 终端地址自动回填后局部刷新配置卡片/概览。 */
    __usoppRenderConfig?: () => void;
    __usoppRenderOverview?: () => void;
    __usoppSampleMemory?: () => void;
    /** 启动时把持久化的自动滚动偏好同步到原型 checkbox / appSettings。 */
    __usoppApplyAutoScroll?: (enabled: boolean) => void;
    /** 启动时/复位时把完整 20 字段 UI 快照同步到原型 appSettings 并重绘。 */
    __usoppApplySettings?: (snapshot: UiSettingsSnapshot) => void;
    /** 设置写入失败与复位成功提示；原型 toast 不存在时降级为 console.warn。 */
    __usoppToast?: (message: string, warn?: boolean) => void;
    /** 多语言渲染层：由 index.html 的 module script 先于本桥接模块装载。 */
    __usoppI18n?: {
      setLocale(value: unknown): unknown;
      getLocale?(): string;
    };
    /** 由 Vite 在 HTML 转换阶段注入，与 package.json 的 version 保持一致。 */
    USOPP_VERSION?: string;
    /** i18n 引擎在 head 同步注入；bridge 写快照时读取语言偏好，避免整包覆盖抹掉它。 */
    USOPP_I18N?: { getLocale: () => string };
  }
}

function pad(value: string | number, width = 2): string {
  return String(value).padStart(width, "0");
}

function hexOf(bytes: number[]): string {
  return bytes.map((byte) => pad(byte.toString(16).toUpperCase())).join(" ");
}

function toNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toStringValue(value: unknown): string {
  return typeof value === "string" ? value : String(value ?? "");
}

function readTarget(value: unknown): "platform" | "terminal" | null {
  return value === "platform" || value === "terminal" ? value : null;
}

/**
 * 手动发送载荷。encoding 缺省 ascii：历史调用方只传 { target, text } 时行为不变。
 * 导出仅供契约单测使用，运行时行为与内部调用完全一致。
 */
export interface SendPayload {
  target: "platform" | "terminal";
  text: string;
  encoding: "ascii" | "hex";
}

export function readSendPayload(payload: unknown): SendPayload | null {
  if (typeof payload !== "object" || payload === null) return null;
  const candidate = payload as { target?: unknown; text?: unknown; encoding?: unknown };
  const target = readTarget(candidate.target);
  if (!target) return null;
  const encoding = candidate.encoding === "hex" ? "hex" : "ascii";
  return { target, text: toStringValue(candidate.text), encoding };
}

/**
 * 原型 rename 传入 { name } 对象；直接 String(payload) 会得到 "[object Object]"。
 * 同时兼容历史调用方直接传字符串的情况。
 */
function readRenamePayload(payload: unknown): string | null {
  const raw =
    typeof payload === "object" && payload !== null
      ? (payload as { name?: unknown }).name
      : payload;
  const name = toStringValue(raw).trim();
  return name || null;
}

function formatEventTime(ms: number): string {
  const date = new Date(ms);
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.` +
    pad(date.getMilliseconds(), 3)
  );
}

function logTextOf(task: PrototypeTaskLike): string {
  return task.events
    .map((event) =>
      event.sys
        ? `[${event.sys}::${formatEventTime(event.t)}] ${event.addr ?? ""} ${event.action ?? ""}`
        : `[${event.dir ?? ""}::${formatEventTime(event.t)}] ${event.hex ?? ""}`,
    )
    .join("\n");
}

setActivePinia(createPinia());
const appState = useAppState();
const settings = useSettingsStore();
const wiredTaskIds = new Set<string>();

/** 启动恢复实例的在途 Promise：perform 在动作前等待，避免后端实例尚未创建。 */
const pendingInstanceRestores = new Map<string, Promise<string | null>>();

function isWired(taskId: string): boolean {
  return wiredTaskIds.has(taskId);
}

function markWired(taskId: string): void {
  wiredTaskIds.add(taskId);
}

/**
 * 原型任务自动保存（localStorage 是额外的恢复层，不进入 PersistedConfig / IPC）。
 * key 与版本必须与 index.html 的 taskPersistenceBootstrap wired 区域一致。
 */
const PROTOTYPE_STORAGE_KEY = "usopp.prototype.v1";
const PROTOTYPE_STORAGE_VERSION = 1;

interface PersistedPrototypeTask {
  id: string;
  name: string;
  mode: string;
  platformIp: string;
  platformPort: number;
  localPort: number;
  terminalIp: string;
  terminalPort: number;
  platformUrl: string;
  forward: boolean;
  hex: boolean;
  limit: number;
  protocol: string;
  msgRR?: number;
  msgLR?: number;
  msgBytes?: number;
  msgRRBytes?: number;
  msgLRBytes?: number;
  sendContents: { platform: string; terminal: string };
  sendChecked: { platform: boolean; terminal: boolean };
}

interface PersistedPrototypeSnapshot {
  version: number;
  tasks: PersistedPrototypeTask[];
  activeId: string;
  wiredIds: string[];
  /** 自动滚动勾选状态，与其他偏好一样跨刷新保留。 */
  autoScroll?: boolean;
  /** 界面语言偏好，与 i18n.js 共用 usopp.prototype.v1（读-改-写互不覆盖）。 */
  language?: string;
}

/** 读取并校验本地快照；坏数据 / 旧版本 / localStorage 不可用一律回退 seed。 */
function readPrototypeSnapshot(): PersistedPrototypeSnapshot | null {
  try {
    const raw = localStorage.getItem(PROTOTYPE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedPrototypeSnapshot> | null;
    if (!parsed || parsed.version !== PROTOTYPE_STORAGE_VERSION || !Array.isArray(parsed.tasks)) {
      return null;
    }
    return {
      version: PROTOTYPE_STORAGE_VERSION,
      tasks: parsed.tasks,
      activeId: typeof parsed.activeId === "string" ? parsed.activeId : "",
      wiredIds: Array.isArray(parsed.wiredIds)
        ? parsed.wiredIds.filter((id): id is string => typeof id === "string")
        : [],
      autoScroll: typeof parsed.autoScroll === "boolean" ? parsed.autoScroll : undefined,
    };
  } catch {
    return null;
  }
}

/** 把原型任务配置映射为 appState 的 TabMeta（两个模式配置都填，切换模式时不丢参数）。 */
function buildTabFromPersistedTask(task: PersistedPrototypeTask): TabMeta {
  const tcp = createTcpConfig(!!task.forward);
  tcp.platformIp = task.platformIp;
  tcp.platformUrl = task.platformUrl;
  tcp.platformPort = toNumber(task.platformPort);
  tcp.localListenPort = toNumber(task.localPort);
  tcp.forwardEnabled = !!task.forward;
  tcp.hexDisplay = !!task.hex;

  const udp = createUdpConfig(!!task.forward);
  udp.platformIp = task.platformIp;
  udp.platformUrl = task.platformUrl;
  udp.platformPort = toNumber(task.platformPort);
  udp.localPort = toNumber(task.localPort);
  udp.terminalIp = task.terminalIp;
  udp.terminalPort = toNumber(task.terminalPort);
  udp.recvCharLimit = toNumber(task.limit);
  udp.forwardEnabled = !!task.forward;
  udp.hexDisplay = !!task.hex;

  return {
    tabId: task.id,
    title: task.name,
    mode: task.mode === "UDP" ? "UDP" : "TCP",
    tcpConfig: tcp,
    udpConfig: udp,
    createdAt: Date.now(),
  };
}

/**
 * 启动时恢复 wired 标记，并在 appState 中重建同 id 的 tab 与后端实例：
 * 否则原型恢复的 wired 任务在 connect/listen/发送/保存时都找不到 tab。
 *
 * 恢复顺序（强约束）：hydrate → createInstance settle → get_runtime_snapshot →
 * applyRuntimeSnapshot → refreshActivePrototypeStatuses(true) → syncTask + renderAll。
 */
function restoreWiredTaskIds(): void {
  const snapshot = readPrototypeSnapshot();
  if (snapshot) {
    // 恢复自动滚动偏好：先写 store，再同步原型 checkbox / appSettings。
    // 即使没有 wired 任务也要恢复（snapshot 存在即说明用户改过设置）。
    if (typeof snapshot.autoScroll === "boolean") {
      settings.autoScroll = snapshot.autoScroll;
      window.__usoppApplyAutoScroll?.(snapshot.autoScroll);
    }
    const savedTasks = new Map<string, PersistedPrototypeTask>();
    for (const task of snapshot.tasks) {
      if (task && typeof task.id === "string") savedTasks.set(task.id, task);
    }
    const restoredIds = snapshot.wiredIds.filter((id) => savedTasks.has(id));
    for (const id of restoredIds) wiredTaskIds.add(id);

    if (restoredIds.length > 0) {
      // 合并已有真实 tab，避免 hydrate 丢弃启动时已加载的 PersistedConfig。
      const existingTabs = appState.tabs.map((tab) => ({
        ...tab,
        tcpConfig: { ...tab.tcpConfig },
        udpConfig: { ...tab.udpConfig },
      }));
      const existingIds = new Set(existingTabs.map((tab) => tab.tabId));
      const restoredTabs = restoredIds
        .filter((id) => !existingIds.has(id))
        .map((id) => buildTabFromPersistedTask(savedTasks.get(id) as PersistedPrototypeTask));
      const tabs = [...existingTabs, ...restoredTabs];
      const rememberedActive = appState.activeTabId;
      const activeTabId = restoredIds.includes(snapshot.activeId)
        ? snapshot.activeId
        : tabs.some((tab) => tab.tabId === rememberedActive)
          ? rememberedActive
          : (tabs[0]?.tabId ?? "");

      const config: PersistedConfig = {
        version: PROTOTYPE_STORAGE_VERSION,
        tabs,
        activeTabId,
        global: settings.snapshot(),
        sendHistory: [],
      };
      appState.hydrate(config);

      for (const id of restoredIds) {
        if (appState.instances[id]) continue;
        const mode: RelayMode =
          (savedTasks.get(id) as PersistedPrototypeTask).mode === "UDP" ? "UDP" : "TCP";
        const pending = appState.createInstance(id, mode);
        pendingInstanceRestores.set(id, pending);
        void pending
          .catch((error: unknown) => {
            console.warn("[usopp] 恢复 wired 实例失败:", error);
          })
          .finally(() => {
            pendingInstanceRestores.delete(id);
          });
      }
    }
  }

  // 没有 wired 任务时 allSettled([]) 也会触发：配置里的 tab 同样需要快照恢复。
  // 非 Tauri 不发任何恢复请求，也不在启动期额外重绘；demo 守卫在 action 内部。
  if (!isTauri || appState.tabs.length === 0) return;
  const pendingRestores = [...pendingInstanceRestores.values()];
  void Promise.allSettled(pendingRestores).then(async () => {
    await restoreRuntimeSnapshot();
    // force 跳过本地 running=false 门槛；render=false 让 syncTask + renderAll 只做一次。
    await refreshActivePrototypeStatuses(true, false);
    const tasks = window.__usoppTasks;
    if (Array.isArray(tasks)) {
      for (const task of tasks) {
        if (task && isWired(task.id)) syncTask(task);
      }
    }
    window.__usoppRenderAll?.();
  });
}

/** 拉取并应用后端运行时快照；命令失败 / 空数据一律静默降级。 */
async function restoreRuntimeSnapshot(): Promise<void> {
  if (!isTauri || appState.demoMode) return;
  try {
    const response = await invokeCommand<RuntimeSnapshotPayload>("get_runtime_snapshot", {});
    if (response.code !== 0 || !response.data) {
      console.warn("[usopp] 运行时快照不可用（已静默降级）:", response.message);
      return;
    }
    appState.applyRuntimeSnapshot(response.data);
  } catch (error) {
    console.warn("[usopp] 拉取运行时快照失败（已静默降级）:", error);
  }
}

let lastPersistedPrototypeJson = "";
/** 原型落盘 tick 内的状态拉取在途标记：IPC 慢时不重复发起。 */
let prototypeStatusRefreshInFlight = false;

/**
 * 桌面端实际生效路径：复用已有的 1s 落盘时钟，转发中主动拉取后端状态。
 * 映射/updateStatus/applyStatusForMetrics/静默降级全部复用 appState action，
 * 这里只负责同步回原型 wired 任务，不追加系统事件。
 * force 仅用于刷新恢复后的首次同步：跳过本地 running 门槛，以后端真实状态为准。
 */
async function refreshActivePrototypeStatuses(force = false, render = true): Promise<void> {
  const tasks = window.__usoppTasks;
  if (!isTauri || appState.demoMode || prototypeStatusRefreshInFlight || !Array.isArray(tasks)) {
    return;
  }
  // 恢复链路由调用方统一 syncTask + renderAll，避免同一帧重复重绘。
  if (!render && !force) return;
  if (!force) {
    // 断连等待重连的任务 running=false，但其后端计时/状态仍需轮询同步。
    // 门槛放宽到「wired 且仍在监听」——TCP 平台断开后 terminal_listening 仍为 true，
    // 自动重连后才能靠 poll/事件把 running 与运行时间正确恢复，避免卡在断连态。
    const activeTask = (task: (typeof tasks)[number] | undefined): boolean =>
      !!task && isWired(task.id) && (task.running === true || task.terminalListening === true);
    if (!tasks.some(activeTask)) {
      return;
    }
  }
  prototypeStatusRefreshInFlight = true;
  let refreshed = false;
  try {
    refreshed = await appState.refreshInstanceStatuses();
    if (refreshed && render) {
      for (const task of tasks) {
        if (isWired(task.id)) syncPrototypeFromEvent(task.id);
      }
    }
  } finally {
    prototypeStatusRefreshInFlight = false;
  }
}

/** 自动保存非 demo 任务配置、活跃任务 id 与 wired 标记；失败时静默降级。 */
function persistPrototypeTasks(): void {
  const tasks = window.__usoppTasks;
  if (!Array.isArray(tasks)) return;
  const activeId =
    typeof window.__usoppGetActiveId === "function" ? window.__usoppGetActiveId() : "";
  const persistedTasks: PersistedPrototypeTask[] = tasks
    .filter((task) => !!task && task.isDemo !== true && typeof task.id === "string")
    .map((task) => ({
      id: task.id,
      name: task.name,
      mode: task.mode,
      platformIp: task.platformIp,
      platformPort: toNumber(task.platformPort),
      localPort: toNumber(task.localPort),
      terminalIp: task.terminalIp,
      terminalPort: toNumber(task.terminalPort),
      platformUrl: task.platformUrl,
      forward: !!task.forward,
      hex: !!task.hex,
      limit: toNumber(task.limit),
      protocol: task.protocol,
      msgRR: toNumber(task.msgRR),
      msgLR: toNumber(task.msgLR),
      msgBytes: toNumber(task.msgBytes),
      msgRRBytes: toNumber(task.msgRRBytes),
      msgLRBytes: toNumber(task.msgLRBytes),
      sendContents: {
        platform: task.sendContents?.platform ?? "",
        terminal: task.sendContents?.terminal ?? "",
      },
      sendChecked: {
        platform: !!task.sendChecked?.platform,
        terminal: !!task.sendChecked?.terminal,
      },
    }));
  const snapshot: PersistedPrototypeSnapshot = {
    version: PROTOTYPE_STORAGE_VERSION,
    tasks: persistedTasks,
    activeId,
    wiredIds: [...wiredTaskIds],
    autoScroll: settings.autoScroll,
    language: window.USOPP_I18N?.getLocale(),
  };
  try {
    const json = JSON.stringify(snapshot);
    if (json === lastPersistedPrototypeJson) return;
    localStorage.setItem(PROTOTYPE_STORAGE_KEY, json);
    lastPersistedPrototypeJson = json;
  } catch {
    // 隐私模式 / 配额耗尽时静默降级，不影响原型交互。
  }
}

/** 内存为进程级指标：每秒采样一次，写入所有 wired 任务的 mem 序列并触发图表重绘。 */
let memorySampleInFlight = false;
async function refreshMemoryChart(): Promise<void> {
  if (!isTauri || memorySampleInFlight) return;
  const tasks = window.__usoppTasks;
  if (!Array.isArray(tasks) || !tasks.some((task) => task && isWired(task.id))) return;
  memorySampleInFlight = true;
  try {
    const response = await invokeCommand<number>("get_memory_usage", {});
    if (
      response.code !== 0 ||
      typeof response.data !== "number" ||
      !Number.isFinite(response.data)
    ) {
      return; // 采集失败静默降级：保持空态，不编造数据。
    }
    const mb = Math.max(0, response.data);
    for (const task of tasks) {
      if (!task || !isWired(task.id)) continue;
      const series = task.charts?.mem;
      if (!Array.isArray(series)) continue;
      series.push(mb);
      if (series.length > PROTOTYPE_CHART_POINTS)
        series.splice(0, series.length - PROTOTYPE_CHART_POINTS);
    }
    // 不在此处重绘：由原型唯一的 1s 时钟统一刷新图表。
  } finally {
    memorySampleInFlight = false;
  }
}

/* ==================== 设置单一入口与启动恢复 ==================== */

/** UI 快照 → GlobalSettings 补丁（3 个别名在这里还原为字段名）。 */
function settingsFromUi(snapshot: Partial<UiSettingsSnapshot>): Partial<GlobalSettings> {
  const patch: Record<string, unknown> = {};
  for (const [uiKey, value] of Object.entries(snapshot)) {
    const settingsKey = SETTING_KEY_MAP[uiKey as SettingsUIKey];
    if (settingsKey) patch[settingsKey] = value;
  }
  return patch as Partial<GlobalSettings>;
}

function notify(message: string, warn = false): void {
  if (typeof window !== "undefined" && typeof window.__usoppToast === "function") {
    window.__usoppToast(message, warn);
  } else if (warn) {
    console.warn(`[usopp] ${message}`);
  }
}

/** 把运行期真源镜像回原型 appSettings（hook 未就绪时静默跳过）。 */
function applySettingsToPrototype(): void {
  if (typeof window === "undefined" || typeof window.__usoppApplySettings !== "function") return;
  window.__usoppApplySettings(uiSnapshotOf(settings.snapshot()));
}

/** 语言偏好下发到渲染层；原型预览没有 module script 时静默跳过。 */
function syncLanguage(value: string): void {
  if (typeof window === "undefined" || typeof window.__usoppI18n?.setLocale !== "function") return;
  window.__usoppI18n.setLocale(value);
}

function readChannelMirror(): "stable" | "beta" | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const value = localStorage.getItem(UPDATE_CHANNEL_KEY);
    return value === "beta" || value === "stable" ? value : null;
  } catch {
    return null;
  }
}

function syncChannelMirror(channel: string): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(UPDATE_CHANNEL_KEY, channel === "beta" ? "beta" : "stable");
    }
  } catch {
    // 隐私模式 / 配额耗尽：镜像失败不影响真源。
  }
}

/** 防休眠边沿跟踪：只在 noSleep 或运行态变化导致目标值翻转时调用原生命令。 */
let sleepInhibitionActive = false;
async function syncSleepInhibition(): Promise<void> {
  const tasks =
    typeof window !== "undefined" && Array.isArray(window.__usoppTasks) ? window.__usoppTasks : [];
  const runningWired = tasks.some((task) => !!task && isWired(task.id) && task.running === true);
  const next = settings.noSleep && runningWired;
  if (next === sleepInhibitionActive) return;
  if (!isTauri) {
    sleepInhibitionActive = next;
    return;
  }
  const response = await invokeCommand<void>("set_sleep_inhibition", { active: next });
  if (response.code !== 0) {
    console.warn("[usopp] 防休眠设置失败（已保留当前偏好）:", response.message);
    return;
  }
  sleepInhibitionActive = next;
}

/** systemEffects=true 仅在用户显式改设置时调用（启动恢复只读系统真值，不反向写系统）。 */
function applySideEffects(key: SettingsUIKey, value: SettingsValue, systemEffects: boolean): void {
  const settingsKey = SETTING_KEY_MAP[key];
  if (settingsKey === "theme" || settingsKey === "fontSize" || settingsKey === "compactMode") {
    applyVisualAll(settings.snapshot());
  } else if (settingsKey === "language") {
    syncLanguage(String(value));
  } else if (settingsKey === "channel") {
    syncChannelMirror(String(value));
  } else if (settingsKey === "noSleep") {
    void syncSleepInhibition();
  } else if (settingsKey === "autoStart" && systemEffects && isTauri) {
    void invokeCommand<void>("autostart_set", { enabled: value === true }).then((response) => {
      if (response.code !== 0) {
        console.warn("[usopp] 设置开机自启失败（已保留当前偏好）:", response.message);
      }
    });
  }
}

/** 批量归一 + 可选一次落盘 + 幂等副作用 + 原型镜像。 */
async function commitUiSnapshot(snapshot: UiSettingsSnapshot, persist: boolean): Promise<boolean> {
  const normalized = normalizeSettings(settingsFromUi(snapshot));
  settings.hydrate(normalized);
  let saved = true;
  if (persist && isTauri) saved = await appState.savePersistedConfig();
  applyVisualAll(normalized);
  syncChannelMirror(normalized.channel);
  syncLanguage(normalized.language);
  applySettingsToPrototype();
  return saved;
}

async function applySetting(key: SettingsUIKey, value: unknown): Promise<boolean> {
  const normalizedValue = normalizeUiValue(key, value);
  const settingsKey = SETTING_KEY_MAP[key];
  (settings as unknown as Record<string, unknown>)[settingsKey] = normalizedValue;
  // 浏览器预览没有原生 IPC：跳过落盘与失败提示，偏好仍在运行期真源中生效。
  const saved = isTauri ? await appState.savePersistedConfig() : true;
  applySideEffects(key, normalizedValue, true);
  applySettingsToPrototype();
  if (!saved) notify("设置保存失败，请检查本机配置是否可写", true);
  return saved;
}

async function applyAllSettings(
  partial?: Partial<UiSettingsSnapshot>,
): Promise<UiSettingsSnapshot> {
  const merged = uiSnapshotOf(settings.snapshot());
  if (partial) Object.assign(merged, partial);
  await commitUiSnapshot(merged, true);
  return uiSnapshotOf(settings.snapshot());
}

async function resetSettings(): Promise<UiSettingsSnapshot> {
  const saved = await commitUiSnapshot(uiSnapshotOf(SETTING_DEFAULTS as GlobalSettings), true);
  // 复位同样重放自启与防休眠副作用；失败只 warn，不阻断复位结果。
  if (isTauri) {
    void invokeCommand<void>("autostart_set", { enabled: false }).then((response) => {
      if (response.code !== 0) console.warn("[usopp] 复位开机自启失败:", response.message);
    });
  }
  await syncSleepInhibition();
  if (saved) notify("设置已恢复默认值");
  else notify("设置已恢复默认值，但保存失败，请检查本机配置", true);
  return uiSnapshotOf(settings.snapshot());
}

/**
 * 启动恢复顺序（强约束）：load_config → hydrate → 应用全部设置 →
 * autostart_state 系统真值回填 → restoreWiredTaskIds → 自动更新检查 / 防休眠。
 * 必须在 restoreWiredTaskIds 内 appState.hydrate 之前完成，否则磁盘偏好被默认快照覆盖。
 */
async function bootstrapSettings(): Promise<void> {
  let loaded = false;
  if (isTauri) {
    const response = await invokeCommand<PersistedConfig>("load_config");
    if (response.code === 0 && response.data) {
      const config = response.data;
      const rawChannel = (config.global as unknown as Record<string, unknown> | undefined)?.channel;
      const global = normalizeSettings(config.global);
      // 旧配置没有 channel 时，兼容镜像中的 beta 偏好仍然有效。
      if (typeof rawChannel !== "string") {
        const mirror = readChannelMirror();
        if (mirror) global.channel = mirror;
      }
      config.global = global;
      appState.hydrate(config);
      loaded = true;
    } else {
      console.warn("[usopp] 配置读取失败，使用默认偏好:", response.message);
    }
  }
  if (!loaded) {
    // load_config 不可用时，localStorage 的 autoScroll / channel 作为兼容兜底。
    const snapshot = readPrototypeSnapshot();
    if (typeof snapshot?.autoScroll === "boolean") settings.autoScroll = snapshot.autoScroll;
    const mirror = readChannelMirror();
    if (mirror) settings.channel = mirror;
  }
  await commitUiSnapshot(uiSnapshotOf(settings.snapshot()), false);

  if (isTauri) {
    const response = await invokeCommand<boolean>("autostart_state");
    if (response.code === 0 && typeof response.data === "boolean") {
      if (response.data !== settings.autoStart) {
        // 系统真值优先：回填配置并落盘，不擅自改写系统注册。
        settings.autoStart = response.data;
        await appState.savePersistedConfig();
        applySettingsToPrototype();
      }
    } else {
      console.warn("[usopp] 自启状态读取失败（保留配置偏好）:", response.message);
    }
  }

  restoreWiredTaskIds();
  void syncSleepInhibition();
  // 启动真源是持久化配置里的 channel：先同步本地镜像供更新控制器读取，
  // 再由 AutoUpdateController 统一执行一次静默检查，不再调用 checkUpdate() 造成双检。
  syncChannelMirror(settings.channel);
  void autoUpdate.runStartupCheck().catch((error: unknown) => {
    console.warn("[usopp] 自动检查更新失败:", error);
  });
}

/** 捕获阶段接管恢复默认按钮：零 index.html 结构性改动。 */
function setupResetCapture(): void {
  if (typeof document === "undefined") return;
  document.addEventListener(
    "click",
    (event) => {
      const target = event.target as { closest?: (selector: string) => unknown } | null;
      if (typeof target?.closest !== "function" || !target.closest("#resetSettings")) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void bridge.resetSettings();
    },
    true,
  );
}

/** 托盘退出：先落盘原型任务与配置，再 destroy（不触发 close-requested）。 */
async function setupTrayExitListener(): Promise<void> {
  if (!isTauri) return;
  try {
    await listen<void>("usopp://tray-exit", async () => {
      persistPrototypeTasks();
      await appState.savePersistedConfig();
      try {
        const windowApi = await import("@tauri-apps/api/window");
        await windowApi.getCurrentWindow().destroy();
      } catch (error) {
        console.warn("[usopp] 托盘退出销毁窗口失败:", error);
      }
    });
  } catch (error) {
    console.warn("[usopp] 托盘退出事件监听失败:", error);
  }
}

void bootstrapSettings();
if (typeof window !== "undefined" && typeof document !== "undefined") {
  // 唯一 1s 时钟：原有落盘逻辑保持不变，桌面端转发中复用同一 tick 主动刷新状态。
  window.setInterval(() => {
    persistPrototypeTasks();
    void refreshActivePrototypeStatuses();
    expireUdpTerminalTargets();
    // 推进桶序列：补当前秒空桶、裁剪超过 30 个的旧桶。停止转发后没有新数据事件，
    // 也必须靠这个 tick 让曲线随时间滚动，否则图表冻结在停止时刻而 x 轴时间继续走。
    appState.tickCharts();
    // 同步 1 秒桶到原型 task.charts；重绘由原型唯一 1s 时钟统一触发，避免多处重绘。
    // 停止后 appState.tickCharts() 仍每秒 pruneBuckets（补空桶、裁旧桶），这里也必须继续
    // 映射，否则曲线冻结在停止时刻而 x 轴时间继续走，看起来像数据不更新。
    const tasks = window.__usoppTasks;
    if (Array.isArray(tasks)) {
      for (const task of tasks) {
        if (task && isWired(task.id)) syncPrototypeCharts(task);
      }
    }
  }, 1000);
  window.addEventListener("pagehide", persistPrototypeTasks);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") persistPrototypeTasks();
  });
}

function copyConfigToStore(task: PrototypeTaskLike): void {
  const tcpPatch: Partial<TcpConfig> = {
    platformIp: task.platformIp,
    platformUrl: task.platformUrl,
    platformPort: toNumber(task.platformPort),
    localListenPort: toNumber(task.localPort),
    forwardEnabled: !!task.forward,
    hexDisplay: !!task.hex,
  };
  const udpPatch: Partial<UdpConfig> = {
    platformIp: task.platformIp,
    platformUrl: task.platformUrl,
    platformPort: toNumber(task.platformPort),
    localPort: toNumber(task.localPort),
    terminalIp: task.terminalIp,
    terminalPort: toNumber(task.terminalPort),
    recvCharLimit: toNumber(task.limit),
    forwardEnabled: !!task.forward,
    hexDisplay: !!task.hex,
  };
  appState.updateTcpConfig(task.id, tcpPatch);
  appState.updateUdpConfig(task.id, udpPatch);
}

/** 增量同步水位：记录每个原型 task 上次同步到的 store 数据条数 / 系统事件条数。
 *  高频 DATA 事件只 append 新增尾部，避免每次都 map+sort 全量 1 万条。 */
const dataSyncWatermark = new WeakMap<PrototypeTaskLike, { dataLen: number; systemLen: number }>();

function syncTask(task: PrototypeTaskLike): void {
  const tab = appState.tabs.find((item) => item.tabId === task.id);
  if (!tab) return;
  task.name = tab.title;
  task.mode = tab.mode;
  if (tab.mode === "TCP") {
    const cfg = tab.tcpConfig;
    task.platformIp = cfg.platformIp;
    task.platformUrl = cfg.platformUrl;
    task.platformPort = cfg.platformPort;
    task.localPort = cfg.localListenPort;
    task.forward = cfg.forwardEnabled;
    task.hex = cfg.hexDisplay;
  } else {
    const cfg = tab.udpConfig;
    task.platformIp = cfg.platformIp;
    task.platformUrl = cfg.platformUrl;
    task.platformPort = cfg.platformPort;
    task.localPort = cfg.localPort;
    task.terminalIp = cfg.terminalIp;
    task.terminalPort = cfg.terminalPort;
    task.limit = cfg.recvCharLimit;
    task.forward = cfg.forwardEnabled;
    task.hex = cfg.hexDisplay;
  }

  const status = appState.instances[task.id];
  const state = status?.state;
  const platformUp = status?.platformConnected ?? false;
  // UDP 无连接：终端是否接入只能由后端上报的 terminalConnected 决定，
  // 不能用 state === RUNNING 兜底（RUNNING 只表示本地监听已开启）。
  // TCP 保留旧兜底：旧后端缺字段时按 RUNNING 推断。
  const terminalUp =
    status?.terminalConnected ?? (task.mode === "UDP" ? false : state === "RUNNING");
  // LISTENING/RUNNING 表示本地监听端口已开启，按钮切换为「停止监听」。
  // 后端独立上报 terminal_listening：平台断开后 state 可能回到 IDLE，但监听端口仍在，
  // 因此以该字段为准；仅字段缺省（旧后端）时才回退按 state 推断。
  // UDP 绑定本地 socket 时后端会显式上报该位，配置页与 TCP 共用同一套状态判定。
  // ERROR 仅代表链路异常，监听位由后端显式上报决定（UDP 接收循环退出会上报 false，
  // TCP 平台断开后仍上报 true）。旧后端缺字段时才保留原值，避免误改显示。
  const fallbackListening = state === "LISTENING" || state === "RUNNING";
  const terminalListening =
    state === "ERROR" && status?.terminalListening == null
      ? task.terminalListening
      : (status?.terminalListening ?? fallbackListening);
  // 平台已连接 + 本地监听已开启即视为「转发中」；终端是否接入只影响终端状态展示。
  // 不依赖 state === "RUNNING"，也不依赖 terminalUp：ERROR 时同样按后端上报的监听位判定。
  const running = platformUp && terminalListening;

  // 运行时间用后端计时：store 的 startedAtByTab / accumulatedByTab 已由 status 事件
  // 从后端 started_at_ms / accumulated_ms 还原，前端刷新后不会归零。
  // 关键：概览页用 `now - task.startedAt` 计时，而自动重连会给后端换一个新的
  // started_at_ms。若不把此前累计时长折算进起点，重连后显示会从 0 重新开始。
  // 将起点前移 accumulated，使 now - startedAt = 本段时长 + 历史累计。
  const backendStarted = appState.startedAtByTab[task.id];
  const accumulated = appState.accumulatedByTab[task.id] ?? 0;
  const frozenUptime = appState.frozenUptimeByTab[task.id] ?? 0;
  if (running) {
    task.startedAt =
      backendStarted != null
        ? backendStarted - accumulated
        : running && !task.running
          ? Date.now()
          : task.startedAt;
    task.stoppedMs = 0;
  } else {
    if (!running && task.running) {
      // 停止瞬间后端可能尚未回传累计值，用前端差值兜底；后续 status 会用后端值覆盖。
      task.stoppedMs = Math.max(1, Date.now() - (task.startedAt || Date.now()));
    } else if (frozenUptime > 0) {
      task.stoppedMs = frozenUptime;
    }
  }
  task.running = running;
  task.platformUp = platformUp;
  task.terminalListening = terminalListening;
  task.terminalUp = terminalUp;

  const dataEvents: PrototypeEvent[] = (appState.dataByTab[task.id] ?? []).map((event) => ({
    t: event.timestampMs,
    dir: event.direction,
    hex: hexOf(event.payload),
  }));
  const systemEvents: PrototypeEvent[] = (appState.systemEventsByTab[task.id] ?? []).map(
    (event) => ({
      t: event.timestampMs,
      sys: event.label,
      addr: event.address,
      action: event.result,
    }),
  );
  task.events = [...dataEvents, ...systemEvents].sort((a, b) => a.t - b.t);
  // 概览累计计数来自 store 的独立计数器，不随 1000 条展示裁剪回退。
  const counts = appState.messageCountsByTab[task.id];
  const bytesOf = (event: PrototypeEvent): number =>
    event.hex ? event.hex.replace(/\s+/g, "").length / 2 : 0;
  const rrEvents = dataEvents.filter((event) => event.dir === "RR");
  const lrEvents = dataEvents.filter((event) => event.dir === "LR");
  task.msgRR = counts ? counts.rr : rrEvents.length;
  task.msgLR = counts ? counts.lr : lrEvents.length;
  task.msgBytes = counts
    ? counts.bytes
    : dataEvents.reduce((sum, event) => sum + bytesOf(event), 0);
  task.msgRRBytes = counts?.rrBytes ?? rrEvents.reduce((sum, event) => sum + bytesOf(event), 0);
  task.msgLRBytes = counts?.lrBytes ?? lrEvents.reduce((sum, event) => sum + bytesOf(event), 0);
  task.history = appState.sendHistory
    .filter((entry) => entry.instanceId === task.id)
    .map((entry) => ({ target: entry.target, content: entry.content, t: entry.timestampMs }))
    .sort((a, b) => b.t - a.t);
  // 全量重建后同步水位，避免后续 DATA 事件重复追加已同步的尾部。
  dataSyncWatermark.set(task, {
    dataLen: (appState.dataByTab[task.id] ?? []).length,
    systemLen: (appState.systemEventsByTab[task.id] ?? []).length,
  });
  syncPrototypeCharts(task);
}

/**
 * 把 store 的 1 秒桶映射为原型的 14 点图表序列。
 * 原型的 task.charts 只在 makeTask 时初始化为全 0，此前从不被更新，
 * 导致真实收发报文时概览活动页四个图表始终是平线。
 * 网络吞吐用每秒原始字节数，由原型显示层用 fmtBytes 自适应单位（B/s、KB/s、MB/s）。
 * 不能在 bridge 里换算成 MB 再交给 toFixed(1)：小流量会被抹成 0，或单位标错成几十 MB/s。
 * mem 由 refreshMemoryChart 独立采集（进程级指标），此处保留已有序列不重置。
 */
const PROTOTYPE_CHART_POINTS = 14;
function syncPrototypeCharts(task: PrototypeTaskLike): void {
  const series = appState.chartSeriesByTab[task.id];
  if (!series) return;
  const pad = (points: number[]): number[] => {
    const tail = points.slice(-PROTOTYPE_CHART_POINTS);
    return tail.length < PROTOTYPE_CHART_POINTS
      ? [...Array(PROTOTYPE_CHART_POINTS - tail.length).fill(0), ...tail]
      : tail;
  };
  // 1s 时钟会为「当前秒」补一个占位空桶（rr/lr/bytes 全 0）。这一秒尚未结束，
  // 若把它画进曲线，末端每秒都会出现一个假断崖（右上角数值却来自上一秒真实数据）。
  // 计数类曲线只用已完成的桶；连接数是状态量，保留当前桶以沿用最近采样值。
  const completed = series.buckets.filter(
    (bucket) => bucket.bucketStartMs < bucketStartOf(Date.now()),
  );
  task.charts = {
    rr: pad(seriesToPoints(completed, "rr")),
    lr: pad(seriesToPoints(completed, "lr")),
    conn: pad(seriesToPoints(series.buckets, "connections")),
    mem: task.charts?.mem ?? Array(PROTOTYPE_CHART_POINTS).fill(0),
    inb: pad(seriesToPoints(completed, "rrBytes")),
    outb: pad(seriesToPoints(completed, "lrBytes")),
  };
}

/**
 * 监听命令已成功但后端状态事件尚未到达时，按命令结果乐观修正原型监听三态。
 * 只纠正与 store 状态不一致的一侧；后续 relay://status 仍由 syncTask 以真实状态校正。
 */
function optimisticListenState(task: PrototypeTaskLike, listening: boolean): void {
  const state = appState.instances[task.id]?.state;
  const storeListening = state === "LISTENING" || state === "RUNNING";
  if (storeListening === listening) return;
  task.terminalListening = listening;
  task.terminalUp = false;
  task.running = false;
  window.__usoppRenderAll?.();
}

/**
 * 连接命令已成功但后端状态事件尚未到达时，按命令结果乐观修正原型平台连接位。
 * 与 optimisticListenState 同理：只纠正与 store 不一致的一侧，后续事件再校正。
 */
function optimisticPlatformState(task: PrototypeTaskLike, connected: boolean): void {
  const storeConnected = appState.instances[task.id]?.platformConnected ?? false;
  if (storeConnected === connected) return;
  task.platformUp = connected;
  window.__usoppRenderAll?.();
}

function updateConfig(task: PrototypeTaskLike, key: string, value: unknown): void {
  if (!isWired(task.id)) return;
  copyConfigToStore(task);
  if (key === "forward") void appState.setForward(task.id, !!value);
  syncTask(task);
}

function createTask(mode: RelayMode, task: PrototypeTaskLike): string {
  const tabId = appState.addTab(mode);
  task.id = tabId;
  appState.renameTab(tabId, task.name);
  // 新建任务以 store 的「默认十六进制显示」为准，避免原型空白模板的 hex=false
  // 经 copyConfigToStore 反向覆盖 store 默认值。
  const freshTab = appState.tabs.find((item) => item.tabId === tabId);
  if (freshTab) {
    task.hex = mode === "UDP" ? freshTab.udpConfig.hexDisplay : freshTab.tcpConfig.hexDisplay;
  }
  copyConfigToStore(task);
  markWired(tabId);
  syncTask(task);
  return tabId;
}

/**
 * 读取持久化配置中的「自动检查更新」开关。
 * Tauri 下以 Rust 端 usopp-config.txt 为准（旧配置缺字段时 Rust 已兜底 true）；
 * 浏览器预览 / IPC 不可用时依次退回本地偏好与 settings store 默认值。
 */
async function readAutoCheckEnabled(): Promise<boolean> {
  if (isTauri) {
    const response = await invokeCommand<{ global?: { autoCheckUpdate?: boolean } }>("load_config");
    const value = response.code === 0 ? response.data?.global?.autoCheckUpdate : undefined;
    if (typeof value === "boolean") return value;
  }
  try {
    const stored = localStorage.getItem(AUTO_CHECK_STORAGE_KEY);
    if (stored === "false" || stored === "0") return false;
    if (stored === "true" || stored === "1") return true;
  } catch {
    // localStorage 不可用（隐私模式 / 测试桩）时退回内存默认值。
  }
  return settings.autoCheckUpdate !== false;
}

/** 全局唯一的自动更新控制器；UI / 状态机 / 降级策略全部封装在 src/autoUpdate.ts。 */
const autoUpdate = new AutoUpdateController({
  isTauri,
  appVersion:
    typeof window !== "undefined" && typeof window.USOPP_VERSION === "string"
      ? window.USOPP_VERSION
      : "0.0.0",
  readAutoCheckEnabled,
});

/**
 * 保留旧 bridge 契约：返回值与改造前逐字一致（"发现新版本 vX" / "已是最新版本" /
 * 错误信息），发现新版本时额外弹出右上角确认浮层；下载安装由浮层按钮显式触发。
 */
async function checkUpdate(): Promise<string> {
  return autoUpdate.checkUpdateText();
}

/**
 * 执行需要后端实例的动作前，确保实例确实存在。
 *
 * 背景：原型 wired 任务的实例创建有两条路径，且都可能缺失——
 * 1) 新建任务时 addTab 里的 createInstance 是 fire-and-forget，点击监听可能抢在创建完成前；
 * 2) Tauri 重启后后端实例表为空，只有 localStorage 恢复标记的任务会被 restoreWiredTaskIds
 *    补建实例；其它保留下来的任务（例如后端 PersistedConfig 里的 tab）没有补建。
 * 后端 tcp_listen/tcp_connect 找不到实例会返回「参数无效，实例不存在」，
 * 因此动作前用 list_instances 兜底，缺失则同步创建并等待完成。
 */
async function ensureBackendInstance(task: PrototypeTaskLike): Promise<void> {
  if (!isTauri) return;
  const pendingRestore = pendingInstanceRestores.get(task.id);
  if (pendingRestore) {
    await pendingRestore.catch(() => null);
    pendingInstanceRestores.delete(task.id);
  }
  const listed =
    await invokeCommand<Array<{ instance_id?: string; instanceId?: string }>>("list_instances");
  if (listed.code !== 0 || !Array.isArray(listed.data)) return;
  const exists = listed.data.some(
    (item) => item && (item.instance_id === task.id || item.instanceId === task.id),
  );
  if (exists) return;
  const mode: RelayMode = task.mode === "UDP" ? "UDP" : "TCP";
  await appState.createInstance(task.id, mode);
}

async function perform(
  task: PrototypeTaskLike,
  action: WireAction,
  payload?: unknown,
): Promise<WireResult> {
  const previousErrorSequence = appState.lastError?.sequence ?? 0;
  let ok = true;
  /** 成功但需覆盖原型默认提示时使用（如「已取消导出」）。 */
  let successMessage = "";
  /**
   * 命令结果驱动的乐观修正。必须等所有 syncTask 结束后再执行：重新开启转发时
   * shouldResetRun 会在末尾再同步一次，若提前修正会被 store 的旧状态覆盖回去。
   */
  let optimisticUpdate: (() => void) | null = null;
  /** 转发控制动作：记录操作前是否已在运行，用于检测「重新开启」翻转。 */
  const relayControl = action === "toggleRun" || action === "connect" || action === "listen";
  const wasRunning = relayControl ? task.running : false;
  // UDP 的「开始监听」一步绑定端口并启动整条链路，等价于概览的「启动转发」：
  // 命令成功即视为新一轮开始，清空旧事件并重算本轮统计，两个入口行为保持一致。
  const isUdpListenStart = action === "listen" && task.mode === "UDP";

  // 需要后端实例的动作统一先补齐实例，避免「参数无效，实例不存在」。
  if (
    action === "toggleRun" ||
    action === "connect" ||
    action === "disconnect" ||
    action === "listen" ||
    action === "stoplisten" ||
    action === "send"
  ) {
    await ensureBackendInstance(task);
  }

  // 从「停止」重新开启前，先清干净前端 store（含旧系统事件）与后端持久化历史，
  // 再执行启动命令——这样新一轮启动/停止的 status 事件在空状态上写入，既不残留旧事件、
  // 也不会被随后的清空误删。connect/listen 仅在另一端已开、即将完成启动时清。
  const preclearBackendHistory =
    ok &&
    !wasRunning &&
    (action === "toggleRun" ||
      isUdpListenStart ||
      ((action === "connect" || action === "listen") && task.running));
  if (preclearBackendHistory) {
    appState.resetForNewRun(task.id);
    clearDerivedEventDedupe(task.id);
    // UDP 新一轮转发前清空终端转发目标：旧地址属于上一轮，设备需重新上报才接入。
    if (isUdpListenStart || (action === "toggleRun" && task.mode === "UDP")) {
      clearUdpTerminalTarget(task.id);
    }
    await invokeCommand("clear_instance_history", { instanceId: task.id, keepTiming: false });
  }

  switch (action) {
    case "toggleRun": {
      appState.switchTab(task.id);
      ok = await appState.toggleActiveRun();
      // 概览「停止转发」：UDP 停止即终端断开，立即清空转发目标。
      if (ok && wasRunning && task.mode === "UDP") clearUdpTerminalTarget(task.id);
      syncTask(task);
      break;
    }
    case "connect": {
      const tab = appState.tabs.find((item) => item.tabId === task.id);
      ok = tab ? await appState.startTcp(task.id, { ...tab.tcpConfig }) : false;
      syncTask(task);
      if (ok) optimisticUpdate = () => optimisticPlatformState(task, true);
      break;
    }
    case "disconnect": {
      ok = await appState.stopTcp(task.id);
      syncTask(task);
      if (ok) optimisticUpdate = () => optimisticPlatformState(task, false);
      break;
    }
    case "listen": {
      if (task.mode === "UDP") {
        // UDP 没有独立监听命令：绑定本地端口即启动整条链路（udp_start），
        // 与概览「启动转发」共用同一后端入口，避免两处各自维护监听状态。
        copyConfigToStore(task);
        const tab = appState.tabs.find((item) => item.tabId === task.id);
        ok = tab ? await appState.startUdp(task.id, { ...tab.udpConfig }) : false;
      } else {
        ok = await appState.startListen(task.id, toNumber(task.localPort));
      }
      syncTask(task);
      if (ok) optimisticUpdate = () => optimisticListenState(task, true);
      break;
    }
    case "stoplisten": {
      ok =
        task.mode === "UDP" ? await appState.stopUdp(task.id) : await appState.stopListen(task.id);
      // 停止转发后终端必然已断开，立即清空转发目标（不等 1 分钟超时）。
      if (ok && task.mode === "UDP") clearUdpTerminalTarget(task.id);
      syncTask(task);
      if (ok) optimisticUpdate = () => optimisticListenState(task, false);
      break;
    }
    case "setProtocol": {
      // 这是报文解析协议切换（转发配置里的「协议类型」），不是 TCP/UDP 传输模式切换。
      // 校验通过后必须同步写入 store 的 tab.protocol：刷新应用后从 store 恢复协议时
      // 才能拿到 UI 当前选中的扩展协议，解析面板也始终以该值为准（惰性解析时读取）。
      // 不调用 syncTask，避免覆盖原型刚写入的 task.protocol。
      ok = typeof payload === "string" && PROTOCOL_VALUES.has(payload);
      if (ok) {
        appState.setTaskProtocol(
          task.id,
          payload as Parameters<typeof appState.setTaskProtocol>[1],
        );
      }
      break;
    }
    case "saveParams": {
      // 「保存参数」改为导出当前任务 JSON，由系统对话框决定保存位置。
      // 取消是正常交互：perform 在 ok=false 时会丢弃 successMessage，故必须 ok=true。
      const result = await appState.exportTaskConfigFile(task.id);
      if (result.cancelled) {
        ok = true;
        successMessage = "已取消保存";
      } else if (result.path) {
        ok = true;
        successMessage = `已保存为 JSON 文件：${result.path}`;
      } else {
        ok = false;
      }
      break;
    }
    case "exportConfig": {
      // 设置页的「导出配置」行为不变，仍写 usopp-config.txt。
      ok = await appState.savePersistedConfig();
      break;
    }
    case "clearData": {
      appState.clearData(task.id);
      // 同步清后端持久化快照，刷新后不会恢复已清掉的显示数据。
      void invokeCommand("clear_instance_history", { instanceId: task.id, keepTiming: true });
      // 显示区系统事件被清空后，同名 status/error 不应被永久去重吞掉。
      clearDerivedEventDedupe(task.id);
      syncTask(task);
      break;
    }
    case "clearAllLogs": {
      appState.clearAllData();
      syncTask(task);
      break;
    }
    case "exportData": {
      syncTask(task);
      const result = await appState.exportLog(task.id, logTextOf(task));
      if (result.cancelled) {
        // 系统保存对话框被取消：不判失败，由原型 toast 显示明确文案。
        successMessage = "已取消导出";
      } else {
        ok = result.path !== null;
      }
      break;
    }
    case "send": {
      const send = readSendPayload(payload);
      if (!send) {
        ok = false;
      } else {
        ok =
          send.target === "platform"
            ? await appState.sendToPlatform(task.id, send.text, send.encoding)
            : await appState.sendToTerminal(task.id, send.text, send.encoding);
        syncTask(task);
      }
      break;
    }
    case "clearHistory": {
      ok = await appState.clearSendHistoryForTab(task.id);
      syncTask(task);
      break;
    }
    case "clearHistoryAll": {
      ok = await appState.clearAllSendHistory();
      syncTask(task);
      break;
    }
    case "rename": {
      const name = readRenamePayload(payload);
      if (!name) {
        ok = false;
      } else {
        if (appState.tabs.some((item) => item.tabId === task.id)) {
          appState.renameTab(task.id, name);
          syncTask(task);
        } else {
          // 本地快照恢复的 wired 任务在 store 里没有 tab（浏览器 dev 无 IPC），
          // renameTab/syncTask 都会静默跳过。原型 task 对象才是 UI 渲染数据源。
          task.name = name;
        }
        // 改名已成，落盘只是附加动作：浏览器 dev 没有 IPC，savePersistedConfig
        // 会返回 false。不能因此判失败，否则原型不会 renderAll，界面仍显示旧名。
        await appState.savePersistedConfig();
        ok = true;
      }
      break;
    }
    case "delete": {
      // removeTab 会清理 store 全部任务状态并异步 disposeInstance（释放后端实例/端口）；
      // savePersistedConfig 同步刷新持久化配置。浏览器 dev 无 IPC 时落盘失败不影响删除。
      appState.removeTab(task.id);
      await appState.savePersistedConfig();
      ok = true;
      break;
    }
    default: {
      ok = false;
      break;
    }
  }

  // 转发从「停止」重新开启时重置本轮统计：运行时间、收发报文、流量、图表与实时数据。
  // toggleRun 从停止→启动的意图是明确的，命令成功即重置——不能等 task.running，
  // 因为 TCP 连平台→开监听是异步 IPC，status 事件往往在 syncTask 之后才到达，
  // 等它会导致重置漏触发、后端旧起点回填。
  // TCP 的 connect/listen 是单端补齐操作，仍要求 task.running 成立才算完整启动；
  // UDP 的 listen 一步启动整条链路，命令成功即计入新一轮。
  const shouldResetRun =
    ok &&
    !wasRunning &&
    (action === "toggleRun" ||
      isUdpListenStart ||
      ((action === "connect" || action === "listen") && task.running));
  if (shouldResetRun) {
    // 旧事件已在 switch 前清空；这里只补本轮起点与图表清零。
    // 后端 status 事件可能尚未到达（TCP 连平台→开监听异步），立即写新起点，
    // 否则 syncTask 会回退到 task.startedAt 旧值，运行时间延续上一轮。
    const newStart = Date.now();
    appState.startedAtByTab[task.id] = newStart;
    task.startedAt = newStart;
    if (task.charts) {
      // 填 0 而非空数组：renderCharts 用 slice(-1)[0].toFixed，空数组会得到 undefined。
      // 跳过 mem：它是进程级内存指标，由 refreshMemoryChart 每秒独立采样，
      // 清空会让本轮重启后 Relay 图表长时间显示空态（需 14 秒才重新填满）。
      for (const key of Object.keys(task.charts)) {
        if (key === "mem") continue;
        task.charts[key] = Array(PROTOTYPE_CHART_POINTS).fill(0);
      }
    }
    syncTask(task);
  }

  // 转发启停改变运行态：同步防休眠边沿（内部按目标值去重，非运行中不调用原生命令）。
  if (
    action === "toggleRun" ||
    action === "connect" ||
    action === "disconnect" ||
    action === "listen" ||
    action === "stoplisten"
  ) {
    void syncSleepInhibition();
  }
  // 所有 syncTask 完成后再落地乐观修正，避免被本轮重置的同步覆盖。
  if (ok) optimisticUpdate?.();
  if (ok) return { ok: true, message: successMessage };
  const latestError = appState.lastError;
  const hasFreshError = latestError != null && latestError.sequence > previousErrorSequence;
  return {
    ok: false,
    message: hasFreshError ? latestError.message : "操作失败，请检查当前任务状态",
  };
}

/**
 * UDP 收到终端上报（LR）且事件带 peer_addr 时，自动回填「终端（转发目标）」。
 * 只在地址真正变化时写 store 与原型，避免每条报文都触发更新；TCP 任务忽略。
 */
/** UDP 终端最后上报时刻（仅内存）：用于 1 分钟未上报自动置未连接。 */
const udpTerminalLastSeen = new Map<string, number>();
const UDP_TERMINAL_TIMEOUT_MS = 60_000;

function applyPeerAsTerminalTarget(instanceId: string, peerAddr?: string): void {
  if (!peerAddr) return;
  const tab = appState.tabs.find((item) => item.tabId === instanceId);
  if (!tab || tab.mode !== "UDP") return;
  // SocketAddr 形如 "192.168.1.10:5000"；IPv6 为 "[::1]:5000"，按最后一个冒号拆分。
  const splitAt = peerAddr.lastIndexOf(":");
  if (splitAt <= 0) return;
  const ip = peerAddr.slice(0, splitAt).replace(/^\[|\]$/g, "");
  const port = Number.parseInt(peerAddr.slice(splitAt + 1), 10);
  if (!ip || !Number.isInteger(port) || port <= 0 || port > 65535) return;
  udpTerminalLastSeen.set(instanceId, Date.now());
  const cfg = tab.udpConfig;
  if (cfg.terminalIp === ip && cfg.terminalPort === port) return;
  appState.updateUdpConfig(instanceId, { terminalIp: ip, terminalPort: port });
  window.__usoppTasks?.forEach((task) => {
    if (task?.id === instanceId && isWired(instanceId)) {
      task.terminalIp = ip;
      task.terminalPort = port;
    }
  });
  // 转发目标卡片随地址刷新；实时数据页无需重建 DOM。
  window.__usoppRenderConfig?.();
  window.__usoppRenderOverview?.();
}

/** 清空 UDP 终端转发目标（store + 原型 + UI），仅 UDP 生效。 */
function clearUdpTerminalTarget(instanceId: string): void {
  udpTerminalLastSeen.delete(instanceId);
  const tab = appState.tabs.find((item) => item.tabId === instanceId);
  if (!tab || tab.mode !== "UDP") return;
  if (!tab.udpConfig.terminalIp && !tab.udpConfig.terminalPort) return;
  appState.updateUdpConfig(instanceId, { terminalIp: "", terminalPort: 0 });
  window.__usoppTasks?.forEach((task) => {
    if (task?.id === instanceId && isWired(instanceId)) {
      task.terminalIp = "";
      task.terminalPort = 0;
    }
  });
  window.__usoppRenderConfig?.();
  window.__usoppRenderOverview?.();
}

/** 1s 时钟兜底：UDP 终端超过 1 分钟未上报则清空转发目标（后端也会独立清除，双保险）。 */
function expireUdpTerminalTargets(): void {
  const now = Date.now();
  for (const [instanceId, lastSeen] of udpTerminalLastSeen) {
    if (now - lastSeen < UDP_TERMINAL_TIMEOUT_MS) continue;
    clearUdpTerminalTarget(instanceId);
  }
}

function toneFor(state: string, message: string): "ok" | "off" | "warn" {
  if (state === "ERROR" || /异常|失败/.test(message)) return "warn";
  if (/断开|关闭|停止/.test(message) || state === "IDLE") return "off";
  return "ok";
}

function resultFor(state: string, message: string): string {
  if (state === "ERROR" || message.includes("异常") || message.includes("失败")) return "异常";
  if (message.includes("断开")) return "断开";
  if (message.includes("关闭") || message.includes("停止")) return "关闭";
  // UDP 启动消息是「已开启，等待终端上报」——语义是本地监听，不是泛化的运行。
  if (message.includes("监听") || message.includes("UDP 已开启")) return "监听";
  if (state === "IDLE") return "关闭";
  if (state === "CONNECTED" || message.includes("连接")) return "连接";
  return "运行";
}

function addressFor(tabId: string, message: string): string {
  const tab = appState.tabs.find((item) => item.tabId === tabId);
  // 后端在「终端已接入」等消息里直接带出 IP:Port，优先用它——避免 STATUS
  // 与 DATA(peer_addr 回填) 事件顺序不确定导致地址显示为「—」。
  const inlineAddr = message.match(/\b(\d{1,3}(?:\.\d{1,3}){3}:\d{1,5})\b/);
  if (inlineAddr) return inlineAddr[1];
  if (!tab) return "—";
  const mentionsTerminal = /终端|本地|监听|端口/.test(message);
  if (tab.mode === "TCP") {
    const cfg = tab.tcpConfig;
    return mentionsTerminal
      ? cfg.localListenPort
        ? `:${cfg.localListenPort}`
        : "—"
      : cfg.platformIp
        ? `${cfg.platformIp}:${cfg.platformPort || "—"}`
        : "—";
  }
  const cfg = tab.udpConfig;
  // UDP 启动消息（「已开启，等待终端上报」）描述的是本地监听，显示本地端口；
  // 终端接入/断开消息才显示终端地址。
  if (/UDP 已开启|本地|监听/.test(message)) {
    // UDP 启动事件的地址列显示实际本地监听端口。
    return cfg.localPort ? `:${cfg.localPort}` : "—";
  }
  if (mentionsTerminal) {
    return cfg.terminalIp ? `${cfg.terminalIp}:${cfg.terminalPort || "—"}` : "—";
  }
  return cfg.platformIp ? `${cfg.platformIp}:${cfg.platformPort || "—"}` : "—";
}

function appendDerivedEvent(
  tabId: string,
  kind: SystemEventKind,
  message: string,
  state: string,
): void {
  appState.appendSystemEvent({
    id: "",
    instanceId: tabId,
    timestampMs: Date.now(),
    kind,
    // 消息里内嵌的 IP:Port 只作地址来源，label 里去掉避免与地址列重复。
    label:
      message.replace(/\s*\b\d{1,3}(?:\.\d{1,3}){3}:\d{1,5}\b\s*/g, " ").trim() ||
      state ||
      "状态更新",
    address: addressFor(tabId, message),
    result: resultFor(state, message),
    tone: toneFor(state, message),
  });
}

const lastEventAt = new Map<string, number>();
function dedupe(key: string, windowMs: number | null): boolean {
  const previous = lastEventAt.get(key);
  const now = Date.now();
  if (previous != null && (windowMs == null || now - previous < windowMs)) return false;
  lastEventAt.set(key, now);
  return true;
}

/**
 * 清除某实例的系统事件去重记录。转发重开时 store 的 systemEvents 被清空，
 * 但 status/error 按 key 永久去重（windowMs=null）；若不去重记录，
 * 新一轮的同名启动/停止消息会被 dedupe 吞掉，实时数据区看不到相关事件。
 */
function clearDerivedEventDedupe(tabId: string): void {
  for (const key of lastEventAt.keys()) {
    if (key.startsWith(`${tabId}|`)) lastEventAt.delete(key);
  }
  // 状态签名节流同理：重开后需要重新渲染一次。
  for (const key of lastPrototypeStateSignature.keys()) {
    if (key === tabId) lastPrototypeStateSignature.delete(key);
  }
}

/** 每个 wired 实例最后一次触发重绘的状态签名，避免高频 STATUS 事件重复全量重绘。 */
const lastPrototypeStateSignature = new Map<string, string>();

/**
 * 后端异步事件到达后，把 store 最新状态同步回对应的原型 wired task 并触发重渲染。
 * 否则终端接入这类由后端推送驱动的状态变化不会反映到原型 UI（会停在「等待终端接入」）。
 * 仅处理已接线任务，避免覆盖 seed 任务的演示态；渲染钩子缺失时静默跳过。
 * 状态签名未变化时不重绘，避免高频事件每次都触发 renderAll。
 */
function syncPrototypeFromEvent(instanceId: string): void {
  const tasks = window.__usoppTasks;
  if (!Array.isArray(tasks)) return;
  let synced = false;
  let signature = "";
  for (const task of tasks) {
    if (!task || task.id !== instanceId || !isWired(task.id)) continue;
    syncTask(task);
    synced = true;
    signature = [task.running, task.platformUp, task.terminalListening, task.terminalUp].join("|");
  }
  if (!synced) return;
  if (lastPrototypeStateSignature.get(instanceId) === signature) return;
  lastPrototypeStateSignature.set(instanceId, signature);
  window.__usoppRenderAll?.();
}

/**
 * 实时数据事件到达后，把 store 中的新数据同步回对应原型 wired task 并立即重绘。
 * 不能复用 syncPrototypeFromEvent：纯 DATA 事件不改变四布尔状态签名，会被其节流跳过，
 * 导致实时数据页一直停在旧内容，直到下一次 STATUS/ERROR 事件才一次性刷出。
 * 批量 payload 由调用方合并写入后只调用一次本函数，避免逐条重绘。
 */
function syncPrototypeDataFromEvent(instanceId: string): void {
  const tasks = window.__usoppTasks;
  if (!Array.isArray(tasks)) return;
  let synced = false;
  for (const task of tasks) {
    if (!task || task.id !== instanceId || !isWired(task.id)) continue;
    const data = appState.dataByTab[instanceId] ?? [];
    const system = appState.systemEventsByTab[instanceId] ?? [];
    const mark = dataSyncWatermark.get(task);
    // 数据变短（清空/删除任务）、系统事件变化、或首次同步 → 走完整重建保证一致性。
    // 系统事件频率极低，走全量不会影响持续报文场景。
    if (!mark || data.length < mark.dataLen || system.length !== mark.systemLen) {
      syncTask(task);
      dataSyncWatermark.set(task, { dataLen: data.length, systemLen: system.length });
      synced = true;
      continue;
    }
    // 只映射新增的尾部数据，追加到 task.events；新报文时间戳总是最新，追加即可保持有序。
    if (data.length > mark.dataLen) {
      const added = data.slice(mark.dataLen);
      for (const event of added) {
        task.events.push({
          t: event.timestampMs,
          dir: event.direction,
          hex: hexOf(event.payload),
        });
      }
      mark.dataLen = data.length;
    }
    // 计数用 store 的独立累计值，O(1) 更新（不遍历事件列表）。
    const counts = appState.messageCountsByTab[instanceId];
    if (counts) {
      task.msgRR = counts.rr;
      task.msgLR = counts.lr;
      task.msgBytes = counts.bytes;
      task.msgRRBytes = counts.rrBytes;
      task.msgLRBytes = counts.lrBytes;
    }
    synced = true;
  }
  if (!synced) return;
  // 高频 DATA 事件只置数据区脏 + 更新状态栏；概览（收发报文/流量等）统一由 1s 时钟刷新，
  // 不在每条报文上重建 DOM。图表同样由 1s 时钟统一重绘。
  window.__usoppRenderData?.();
  // 无轻量钩子时退回全量渲染（兼容旧原型镜像）。
  if (typeof window.__usoppRenderData !== "function") window.__usoppRenderAll?.();
}

async function registerRelayEvents(): Promise<void> {
  try {
    const unlisteners: UnlistenFn[] = [];
    unlisteners.push(
      await listen<RelayDataEventPayload | RelayDataEventPayload[]>(RELAY_EVENTS.DATA, (event) => {
        const payloads = Array.isArray(event.payload) ? event.payload : [event.payload];
        // 先把整批数据写入 store，再统一同步原型并只重绘一次。
        for (const payload of payloads) {
          appState.appendData(mapDataEvent(payload));
          // UDP 终端上报（LR）带 peer_addr 时自动回填「终端（转发目标）」。
          if (payload.direction === "LR")
            applyPeerAsTerminalTarget(payload.instance_id, payload.peer_addr);
        }
        const last = payloads.at(-1);
        if (last) syncPrototypeDataFromEvent(last.instance_id);
      }),
      await listen<InstanceStatusPayload>(RELAY_EVENTS.STATUS, (event) => {
        const status = mapInstanceStatus(event.payload);
        appState.updateStatus(status);
        appState.applyStatusForMetrics(status.instanceId, status);
        // UDP 后端上报终端断开（超时未上报）时，立即清空转发目标——
        // 概览页终端状态由地址字段驱动，只改 terminalUp 不会让状态回到「等待上报」。
        const statusTab = appState.tabs.find((item) => item.tabId === status.instanceId);
        if (statusTab?.mode === "UDP" && status.terminalConnected === false) {
          clearUdpTerminalTarget(status.instanceId);
        }
        // 终端连接/断开是反复发生的事件（每次接入/掉线都应出现在实时数据里），
        // 不能和其它一次性状态一样永久去重——否则同名消息第二次起全被吞掉。
        // 用 1s 时间窗：保留同一事件的去抖，同时允许下次连接/断开重新记录。
        const statusKey = `${status.instanceId}|status|${status.state}|${status.message}`;
        const repeatable = isRepeatableSystemStatus(status.message);
        if (dedupe(statusKey, repeatable ? 1000 : null)) {
          appendDerivedEvent(status.instanceId, "status", status.message, status.state);
        }
        syncPrototypeFromEvent(status.instanceId);
      }),
      await listen<RelayErrorPayload>(RELAY_EVENTS.ERROR, (event) => {
        const payload = event.payload;
        appState.pushError(payload.code, payload.message, payload.instance_id);
        if (payload.code === 4007) appState.markLimitExceeded(payload.instance_id);
        if (dedupe(`${payload.instance_id}|error|${payload.message}`, 1000)) {
          const state = appState.instances[payload.instance_id]?.state ?? "ERROR";
          appendDerivedEvent(payload.instance_id, "error", payload.message, state);
        }
        syncPrototypeFromEvent(payload.instance_id);
      }),
    );
    void unlisteners;
  } catch (error) {
    console.warn("[usopp] 原型桥接事件监听注册失败（浏览器预览可忽略）:", error);
  }
}

const bridge: UsoppBridge = {
  appState,
  settings,
  wiredTaskIds,
  isTauri,
  isWired,
  markWired,
  invoke: <T>(command: string, args: Record<string, unknown> = {}) =>
    invokeCommand<T>(command, args),
  checkUpdate,
  createTask,
  syncTask,
  updateConfig,
  setAutoScroll: (enabled: boolean): void => {
    if (settings.autoScroll === enabled) return;
    settings.autoScroll = enabled;
    // 立即写 localStorage 快照：用户改完马上刷新也不会丢（不等 1s tick）。
    persistPrototypeTasks();
    void appState.savePersistedConfig();
  },
  applySetting,
  applyAllSettings,
  resetSettings,
  getSettings: (): UiSettingsSnapshot => uiSnapshotOf(settings.snapshot()),
  applyVisualAll: (): void => {
    applyVisualAll(settings.snapshot());
  },
  syncSleepInhibition,
  persistPrototypeTasks,
  getCloseBehavior,
  setCloseBehavior,
  respondCloseChoice,
  syncSettingToggle,
  perform,
};

window.__usopp = bridge;
// 自动更新闭环：运行时注入右上角确认浮层、接管手动检查按钮、安排 1s 后的启动静默检查。
// 与运行时无关（浏览器预览同样初始化，只是启动检查静默跳过、安装走模拟进度）。
if (typeof window !== "undefined" && typeof document !== "undefined") {
  autoUpdate.init();
}
// 内存采样由原型的 1s 时钟驱动（概览活动页可见时），避免占用 bridge 状态刷新 IPC 通道。
window.__usoppSampleMemory = () => void refreshMemoryChart();
setupResetCapture();
// 窗口内快捷键在桌面端与浏览器预览端均注册；没有全局快捷键插件。
installShortcuts(isMacOS, (visible) => {
  void applySetting("sendAreaVisible", visible);
});
if (isTauri) {
  void registerRelayEvents();
  // 关闭询问监听尽早注册，避免首次点 X 的 emit 早于 listen。
  void listenCloseRequest();
  void syncSettingToggle();
  setupCloseBehaviorSetting();
  // 托盘退出：Rust 只发事件，前端先落盘原型任务与配置再 destroy 窗口。
  void setupTrayExitListener();
  setupCloseShortcut();
  setupWindowsWindowControls();
}

// 打开设置快捷键与运行时无关：浏览器预览与 Tauri 桌面端都无条件注册。
setupOpenSettingsShortcut();
setupSourceLinks();

export default bridge;
