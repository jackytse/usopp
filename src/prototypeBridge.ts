/**
 * 原型桥接层（P1）：把既有 Pinia store / IPC 能力暴露给 classic IIFE。
 *
 * 设计边界：
 * - 不 import src/main.ts，不挂载 Vue，不改变原型 DOM/CSS/文案；
 * - wiredTaskIds 只存内存，不进 PersistedConfig；seed 任务默认不接线；
 * - 命令名 / 事件名 / payload / 持久化字段结构全部沿用既有实现；
 * - 浏览器预览（非 Tauri）下 IPC 返回可预期错误，checkUpdate 回落到原型演示文案。
 */
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { createPinia, setActivePinia } from "pinia";

import type { ApiResponse, RelayDataEventPayload } from "@/types/events";
import type { RuntimeSnapshotPayload } from "@/types/runtime";
import type { SystemEventKind } from "@/types/views";
import {
  mapDataEvent,
  mapInstanceStatus,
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
 * 关闭按钮沿用 bridge 的 close-requested 拦截，因此仍会弹出退出确认。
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
    '<button type="button" data-win-action="minimize" title="最小化窗口" aria-label="最小化窗口"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M1.5 6h9"/></svg></button>',
    '<button type="button" data-win-action="maximize" title="最大化窗口" aria-label="最大化窗口"><svg class="win-max" viewBox="0 0 12 12" aria-hidden="true"><rect x="1.6" y="1.6" width="8.8" height="8.8"/></svg><svg class="win-restore" viewBox="0 0 12 12" aria-hidden="true"><path d="M3.6 1.6h6.8v6.8"/><path d="M1.6 3.6h6.8v6.8"/></svg></button>',
    '<button type="button" data-win-action="close" title="关闭窗口" aria-label="关闭窗口"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M1.5 1.5 10.5 10.5M10.5 1.5 1.5 10.5"/></svg></button>',
  ].join("");
  titlebar.appendChild(controls);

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
      const label = maximized ? "还原" : "最大化";
      maximizeButton.title = `${label}窗口`;
      maximizeButton.setAttribute("aria-label", `${label}窗口`);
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
 * 退出二次确认弹窗（仅 Tauri 桌面端）：
 * - DOM/CSS 在 bridge 中运行时注入，冻结原型与 index.html 保持逐字节不变；
 * - 复用原型的 .modal-mask/.modal/.btn 等类与 CSS 变量，scoped 覆盖窄宽度；
 * - 浏览器预览（非 Tauri）不注入任何 DOM/CSS，也不注册关闭拦截。
 */
const EXIT_CONFIRM_MARKER = "data-usopp-exit-confirm";
const EXIT_CONFIRM_STYLE_ID = "usopp-exit-confirm-style";

interface ExitConfirmDialog {
  mask: HTMLElement;
  confirmButton: HTMLButtonElement;
  open: () => void;
  close: () => void;
}

/** 运行时构造退出确认弹窗；取消按钮、右上 X、遮罩点击与 Esc 均取消。 */
function createExitConfirmDialog(): ExitConfirmDialog | null {
  if (typeof document === "undefined" || !document.body) return null;
  // HMR 重入保护：已有注入则不再重复创建。
  if (document.querySelector(`[${EXIT_CONFIRM_MARKER}]`)) return null;

  const style = document.createElement("style");
  style.id = EXIT_CONFIRM_STYLE_ID;
  style.setAttribute(EXIT_CONFIRM_MARKER, "");
  style.textContent = [
    `[${EXIT_CONFIRM_MARKER}] .modal { width: min(420px, 100%); }`,
    `[${EXIT_CONFIRM_MARKER}] .modal-head { padding: 16px 18px; }`,
    `[${EXIT_CONFIRM_MARKER}] .modal-body { padding: 18px 18px 20px; }`,
    `[${EXIT_CONFIRM_MARKER}] .modal-body p { font-size: 12.5px; color: var(--muted); line-height: 1.7; margin: 0; }`,
    `[${EXIT_CONFIRM_MARKER}] .modal-actions { justify-content: flex-end; margin-top: 18px; }`,
  ].join("\n");

  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.setAttribute(EXIT_CONFIRM_MARKER, "");

  const modal = document.createElement("div");
  modal.className = "modal";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-labelledby", "usopp-exit-confirm-title");

  const head = document.createElement("div");
  head.className = "modal-head";

  const title = document.createElement("h2");
  title.id = "usopp-exit-confirm-title";
  title.textContent = "退出应用？";

  const grow = document.createElement("span");
  grow.className = "grow";

  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "icon-btn";
  closeButton.title = "关闭";
  closeButton.setAttribute("aria-label", "关闭");
  closeButton.innerHTML = '<svg class="icon"><use href="#i-x"/></svg>';

  head.append(title, grow, closeButton);

  const body = document.createElement("div");
  body.className = "modal-body";

  const description = document.createElement("p");
  description.textContent = "确定要退出 Usopp 吗？未保存的参数更改可能会丢失。";

  const actions = document.createElement("div");
  actions.className = "row modal-actions";

  const cancelButton = document.createElement("button");
  cancelButton.type = "button";
  cancelButton.className = "btn sm";
  cancelButton.textContent = "取消";

  const confirmButton = document.createElement("button");
  confirmButton.type = "button";
  confirmButton.className = "btn sm primary";
  confirmButton.textContent = "退出应用";

  actions.append(cancelButton, confirmButton);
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
    if (isOpen) return;
    isOpen = true;
    lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    mask.classList.add("open");
    document.addEventListener("keydown", onKeyDown);
    // 破坏性操作默认聚焦「取消」，键盘用户不会误触退出。
    cancelButton.focus();
  }

  function close(): void {
    if (!isOpen) return;
    isOpen = false;
    mask.classList.remove("open");
    document.removeEventListener("keydown", onKeyDown);
    if (lastFocused?.isConnected) lastFocused.focus();
    lastFocused = null;
  }

  cancelButton.addEventListener("click", close);
  closeButton.addEventListener("click", close);
  mask.addEventListener("click", (event) => {
    if (event.target === mask) close();
  });

  document.head.appendChild(style);
  document.body.appendChild(mask);
  return { mask, confirmButton, open, close };
}

/** unlisten 保留在模块生命周期内（bridge 与页面同生命周期，不主动卸载）。 */
let _exitConfirmationUnlisten: UnlistenFn | null = null;

/** 注册 Tauri 关闭请求拦截；非 Tauri 直接返回，浏览器关闭行为完全不变。 */
async function setupExitConfirmation(): Promise<void> {
  if (!isTauri || typeof document === "undefined") return;
  if (document.querySelector(`[${EXIT_CONFIRM_MARKER}]`)) return;

  let windowApi: typeof import("@tauri-apps/api/window") | null = null;
  try {
    windowApi = await import("@tauri-apps/api/window");
  } catch (error) {
    console.warn("[usopp] 退出确认：加载 Tauri window API 失败:", error);
    return;
  }
  if (!windowApi) return;
  const { getCurrentWindow } = windowApi;

  const dialog = createExitConfirmDialog();
  if (!dialog) return;

  // 用户确认后再次触发的 close-requested 直接放行，避免递归弹窗。
  let exitConfirmed = false;

  dialog.confirmButton.addEventListener("click", () => {
    if (exitConfirmed) return;
    exitConfirmed = true;
    dialog.close();
    void getCurrentWindow()
      .close()
      .catch((error: unknown) => {
        exitConfirmed = false;
        console.warn("[usopp] 退出应用失败:", error);
      });
  });

  try {
    _exitConfirmationUnlisten = await getCurrentWindow().onCloseRequested((event) => {
      if (exitConfirmed) return;
      event.preventDefault();
      dialog.open();
    });
  } catch (error) {
    dialog.close();
    dialog.mask.remove();
    document.getElementById(EXIT_CONFIRM_STYLE_ID)?.remove();
    console.warn("[usopp] 退出确认：注册 close-requested 监听失败:", error);
  }
}

/**
 * 设置弹窗打开时，⌘W / Ctrl+W 只关闭设置弹窗，不触发窗口关闭与退出确认。
 * 使用捕获阶段确保先于原型自身 keydown 处理；弹窗未打开时完全不拦截。
 */
function setupSettingsModalShortcut(): void {
  if (!isTauri || typeof document === "undefined") return;
  document.addEventListener(
    "keydown",
    (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "w") return;
      const modal = document.getElementById("settingsModal");
      if (!modal || !modal.classList.contains("open")) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      modal.classList.remove("open");
    },
    true,
  );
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
const UPDATE_CHANNEL_KEY = "usopp.update-channel";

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
  events: PrototypeEvent[];
  history: PrototypeHistory[];
  /** 预置 seed 任务标记；仅非 demo 任务进入 localStorage 自动保存。 */
  isDemo?: boolean;
  sendContents?: { platform: string; terminal: string };
  sendChecked?: { platform: boolean; terminal: boolean };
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

interface UpdateInfo {
  version: string;
  currentVersion: string;
  notes: string | null;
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

function readSendPayload(
  payload: unknown,
): { target: "platform" | "terminal"; text: string } | null {
  if (typeof payload !== "object" || payload === null) return null;
  const candidate = payload as { target?: unknown; text?: unknown };
  const target = readTarget(candidate.target);
  if (!target) return null;
  return { target, text: toStringValue(candidate.text) };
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
  sendContents: { platform: string; terminal: string };
  sendChecked: { platform: boolean; terminal: boolean };
}

interface PersistedPrototypeSnapshot {
  version: number;
  tasks: PersistedPrototypeTask[];
  activeId: string;
  wiredIds: string[];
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
    const runningTask = (task: (typeof tasks)[number] | undefined): boolean =>
      !!task && isWired(task.id) && task.running === true;
    if (!tasks.some(runningTask)) {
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

restoreWiredTaskIds();
if (typeof window !== "undefined" && typeof document !== "undefined") {
  // 唯一 1s 时钟：原有落盘逻辑保持不变，桌面端转发中复用同一 tick 主动刷新状态。
  window.setInterval(() => {
    persistPrototypeTasks();
    void refreshActivePrototypeStatuses();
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
  // 后端未上报终端连接时，仅 RUNNING 视为终端已接入；LISTENING 仍应等待终端。
  const terminalUp = status?.terminalConnected ?? state === "RUNNING";
  // LISTENING/RUNNING 表示本地监听端口已开启，按钮切换为「停止监听」。
  // 后端独立上报 terminal_listening：平台断开后 state 可能回到 IDLE，但监听端口仍在，
  // 因此以该字段为准；仅字段缺省（旧后端）时才回退按 state 推断。
  // ERROR 只反映真实链路错误（例如终端读取失败），监听端口仍在运行；
  // 此时保留原 terminalListening，绝不冒充「未开启监听」而回退灰色。
  const fallbackListening = state === "LISTENING" || state === "RUNNING";
  const terminalListening =
    state === "ERROR" ? task.terminalListening : (status?.terminalListening ?? fallbackListening);
  // 平台已连接 + 本地监听已开启即视为「转发中」；终端是否接入只影响终端状态展示。
  // 不依赖 state === "RUNNING"，也不依赖 terminalUp：ERROR 时保留 terminalListening，
  // 平台仍连接则依旧判定为运行中。
  const running = platformUp && terminalListening;

  if (running && !task.running) task.startedAt = Date.now();
  if (!running && task.running) {
    task.stoppedMs = Math.max(1, Date.now() - (task.startedAt || Date.now()));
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
  task.history = appState.sendHistory
    .filter((entry) => entry.instanceId === task.id)
    .map((entry) => ({ target: entry.target, content: entry.content, t: entry.timestampMs }))
    .sort((a, b) => b.t - a.t);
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
  copyConfigToStore(task);
  markWired(tabId);
  syncTask(task);
  return tabId;
}

async function checkUpdate(): Promise<string> {
  if (!isTauri) return "已是最新版本 v0.1.0";
  const channel = localStorage.getItem(UPDATE_CHANNEL_KEY) === "beta" ? "beta" : "stable";
  const response = await invokeCommand<UpdateInfo>("updater_check", { channel });
  if (response.code !== 0) return `检测更新失败：${response.message}`;
  if (!response.data) return "已是最新版本";
  return `发现新版本 v${response.data.version}`;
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

  switch (action) {
    case "toggleRun": {
      appState.switchTab(task.id);
      ok = await appState.toggleActiveRun();
      syncTask(task);
      break;
    }
    case "connect": {
      const tab = appState.tabs.find((item) => item.tabId === task.id);
      ok = tab ? await appState.startTcp(task.id, { ...tab.tcpConfig }) : false;
      syncTask(task);
      if (ok) optimisticPlatformState(task, true);
      break;
    }
    case "disconnect": {
      ok = await appState.stopTcp(task.id);
      syncTask(task);
      if (ok) optimisticPlatformState(task, false);
      break;
    }
    case "listen": {
      ok = await appState.startListen(task.id, toNumber(task.localPort));
      syncTask(task);
      if (ok) optimisticListenState(task, true);
      break;
    }
    case "stoplisten": {
      ok = await appState.stopListen(task.id);
      syncTask(task);
      if (ok) optimisticListenState(task, false);
      break;
    }
    case "setProtocol": {
      // 这是报文解析协议切换，不是 TCP/UDP 传输模式切换。原型 IIFE 已写入
      // task.protocol 并负责解析报文/重渲染；bridge 只做轻量校验，不调用
      // appState.setMode，也不调用 syncTask 覆盖原型刚写入的值。
      ok = typeof payload === "string" && PROTOCOL_VALUES.has(payload);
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
            ? await appState.sendToPlatform(task.id, send.text)
            : await appState.sendToTerminal(task.id, send.text);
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

  if (ok) return { ok: true, message: successMessage };
  const latestError = appState.lastError;
  const hasFreshError = latestError != null && latestError.sequence > previousErrorSequence;
  return {
    ok: false,
    message: hasFreshError ? latestError.message : "操作失败，请检查当前任务状态",
  };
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
  if (message.includes("监听")) return "监听";
  if (state === "IDLE") return "关闭";
  if (state === "CONNECTED" || message.includes("连接")) return "连接";
  return "运行";
}

function addressFor(tabId: string, message: string): string {
  const tab = appState.tabs.find((item) => item.tabId === tabId);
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
    label: message.trim() || state || "状态更新",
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
    syncTask(task);
    synced = true;
  }
  if (!synced) return;
  window.__usoppRenderAll?.();
}

async function registerRelayEvents(): Promise<void> {
  try {
    const unlisteners: UnlistenFn[] = [];
    unlisteners.push(
      await listen<RelayDataEventPayload | RelayDataEventPayload[]>(RELAY_EVENTS.DATA, (event) => {
        const payloads = Array.isArray(event.payload) ? event.payload : [event.payload];
        // 先把整批数据写入 store，再统一同步原型并只重绘一次。
        for (const payload of payloads) appState.appendData(mapDataEvent(payload));
        const last = payloads.at(-1);
        if (last) syncPrototypeDataFromEvent(last.instance_id);
      }),
      await listen<InstanceStatusPayload>(RELAY_EVENTS.STATUS, (event) => {
        const status = mapInstanceStatus(event.payload);
        appState.updateStatus(status);
        appState.applyStatusForMetrics(status.instanceId, status);
        if (dedupe(`${status.instanceId}|status|${status.state}|${status.message}`, null)) {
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
  perform,
};

window.__usopp = bridge;
if (isTauri) {
  void registerRelayEvents();
  void setupExitConfirmation();
  setupSettingsModalShortcut();
  setupWindowsWindowControls();
}

export default bridge;
