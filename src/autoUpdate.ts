/**
 * 应用内自动更新前端闭环（原型单文件 UI 的运行时扩展）。
 *
 * 设计边界（与冻结原型 / 既有测试约束一致）：
 * - 不修改 index.html 冻结源码：右上角确认浮层的 DOM、样式、事件全部在运行时注入，
 *   因此 i18n-coverage 的静态文本指纹、WIRED 锚点断言与原型同步脚本都不受影响；
 * - 复用 Rust 端既有命令 updater_check / updater_download_and_install，
 *   不新增 IPC、不改 PendingUpdate 语义，也不改 Rust 端任何一行；
 * - 状态机：idle → checking → available → downloading → done / error。
 *   用户点「立即更新」之前绝不发起下载；install 消费 pending 后若失败，
 *   重试前必须重新执行 updater_check 生成新的 Update；
 * - 浏览器预览（非 Tauri）：启动阶段完全静默；手动检查模拟一个演示更新，
 *   安装走模拟进度，绝不调用真实 IPC / relaunch。
 *
 * 手动检查入口（工具栏 #quickUpdateBtn、设置页 [data-check-update]）在 document
 * 捕获阶段统一接管，使 Tauri 与浏览器预览走完全相同的一套「右上角提示 → 用户确认」
 * 流程；index.html 里原有的 WIRED 监听保持原文不动，仅在本模块加载后不再触发。
 */
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { relaunch } from "@tauri-apps/plugin-process";

import { invokeCommand } from "@/utils/ipc";

/** 设置开关在浏览器预览下的本地持久化键（Tauri 下以 Rust 持久化配置为准）。 */
export const AUTO_CHECK_STORAGE_KEY = "usopp.auto-check-update";
/** 更新渠道键，与 index.html settingsChange 写入的键保持一致。 */
export const UPDATE_CHANNEL_KEY = "usopp.update-channel";
/** 更新源键：cnb（默认）/ github，与设置页 data-setting="source" 对应。 */
export const UPDATE_SOURCE_KEY = "usopp.update-source";

const PANEL_ID = "usoppUpdatePanel";
const STYLE_ID = "usoppAutoUpdateStyles";
const PROGRESS_EVENT = "updater://progress";
const STARTUP_DELAY_MS = 1000;
const MANUAL_MIN_SPINNER_MS = 320;
const DEMO_TOTAL_BYTES = 8 * 1024 * 1024;
const DEMO_PROGRESS_STEPS = 20;
const DEMO_STEP_DELAY_MS = 140;
const DEMO_RESET_DELAY_MS = 4000;
const RELAUNCH_DELAY_MS = 1200;
const DEMO_NOTES_KEY = "演示模式：这是浏览器预览下的模拟更新，不会真实下载或安装。";

/** 复用 .update-popover 的白底 / 12px 圆角 / 阴影 / top:48px right:16px 视觉风格。 */
const PANEL_CSS = [
  `#${PANEL_ID} { z-index: 70; width: 300px; }`,
  ".usopp-upd-versions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 12px; color: var(--muted); margin-bottom: 10px; }",
  ".usopp-upd-versions b { color: var(--text); font-family: var(--mono); font-weight: 600; }",
  ".usopp-upd-caption { font-size: 11.5px; font-weight: 650; color: var(--subtle); margin: 0 0 5px; }",
  ".usopp-upd-notes { max-height: 118px; overflow: auto; white-space: pre-wrap; word-break: break-word; font-size: 12px; line-height: 1.6; color: var(--muted); background: #f8fafc; border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; margin-bottom: 10px; }",
  ".usopp-upd-status { font-size: 12px; line-height: 1.6; color: var(--muted); margin-bottom: 8px; }",
  ".usopp-upd-status.usopp-upd-error { color: var(--warning); }",
  ".usopp-upd-status.usopp-upd-done { color: var(--accent); }",
  ".usopp-upd-progress { height: 6px; border-radius: 999px; background: #e9edf3; overflow: hidden; margin-bottom: 12px; }",
  ".usopp-upd-progress > i { display: block; height: 100%; width: 0; border-radius: 999px; background: var(--accent); transition: width .18s ease-out; }",
  ".usopp-upd-actions { display: flex; gap: 8px; justify-content: flex-end; }",
  ".usopp-upd-btn { flex: 1; padding: 7px 10px; border: 1px solid var(--border); border-radius: 8px; background: #fff; color: var(--text); font-size: 12.5px; }",
  ".usopp-upd-btn.usopp-upd-primary { background: var(--accent); border-color: var(--accent); color: #fff; }",
  ".usopp-upd-btn:disabled { opacity: .55; cursor: not-allowed; }",
].join("\n");

/** Rust 端 updater_check 返回的只读摘要（serde camelCase）。 */
export interface UpdateInfo {
  version: string;
  currentVersion: string;
  notes: string | null;
}

export interface AutoUpdateContext {
  isTauri: boolean;
  appVersion: string;
  /** 读取持久化配置中的自动检查开关（旧配置缺字段时按默认 true 兜底）。 */
  readAutoCheckEnabled: () => Promise<boolean>;
}

type UpdatePhase = "idle" | "checking" | "available" | "downloading" | "error" | "done";

type CheckOutcome =
  | { kind: "available"; info: UpdateInfo }
  | { kind: "up-to-date" }
  | { kind: "error"; message: string };

/** 与 public/i18n.js 的 USOPP_I18N 保持结构兼容（不改动全局 Window 声明）。 */
interface I18nApiLike {
  t?: (key: string, params?: Record<string, string | number>) => string;
  applyLocale?: (root?: unknown) => void;
  onLocaleChange?: (callback: (locale: string) => void) => () => void;
}

interface PanelElements {
  title: HTMLElement;
  versionsNew: HTMLElement;
  versionsCurrent: HTMLElement;
  notes: HTMLElement;
  status: HTMLElement;
  progress: HTMLElement;
  bar: HTMLElement;
  confirm: HTMLButtonElement;
  later: HTMLButtonElement;
}

function readI18n(): I18nApiLike | undefined {
  if (typeof window === "undefined") return undefined;
  const raw = (window as unknown as { USOPP_I18N?: unknown }).USOPP_I18N;
  if (!raw || typeof raw !== "object") return undefined;
  return raw as I18nApiLike;
}

/** 静态中文节点：写入 data-i18n 让 applyLocale 在语言切换后重算，同时用 t() 初始化。 */
function setI18nText(element: HTMLElement, key: string, translate: (key: string) => string): void {
  element.setAttribute("data-i18n", key);
  element.textContent = translate(key);
}

function normalizeUpdateInfo(raw: unknown, fallbackVersion: string): UpdateInfo {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    version: typeof source.version === "string" && source.version ? source.version : "",
    currentVersion:
      typeof source.currentVersion === "string" && source.currentVersion
        ? source.currentVersion
        : fallbackVersion,
    notes: typeof source.notes === "string" ? source.notes : null,
  };
}

/** updater://progress 的 payload = (本块字节增量, 总大小 Option)，serde 序列化为 [chunk, total]。 */
function parseProgressPayload(payload: unknown): { chunk: number; total: number | null } {
  let chunkValue: unknown;
  let totalValue: unknown;
  if (Array.isArray(payload)) {
    [chunkValue, totalValue] = payload;
  } else if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    chunkValue = record["0"] ?? record.chunk;
    totalValue = record["1"] ?? record.total;
  }
  const chunk = Number(chunkValue);
  const total = Number(totalValue);
  return {
    chunk: Number.isFinite(chunk) && chunk > 0 ? chunk : 0,
    total: Number.isFinite(total) && total > 0 ? total : null,
  };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 只用 appendChild：Vitest 的 DOM 桩普遍实现了它，但不一定实现 Element.append。 */
function appendChildren(parent: HTMLElement, ...children: HTMLElement[]): void {
  if (typeof parent.appendChild !== "function") return;
  for (const child of children) parent.appendChild(child);
}

/**
 * 自动更新控制器：单一实例由 prototypeBridge 创建并在 window/document 就绪后 init()。
 * 所有 DOM 访问都在方法内并做能力探测，Vitest 的 node + DOM 桩环境也能安全 import。
 */
export class AutoUpdateController {
  private readonly ctx: AutoUpdateContext;

  private phase: UpdatePhase = "idle";
  private info: UpdateInfo | null = null;
  private demoNotes = false;
  private errorMessage = "";
  private downloadedBytes = 0;
  private totalBytes: number | null = null;

  /** 点「稍后」后，本次会话不再由自动检查弹出（手动检查仍可主动触发）。 */
  private autoCheckDismissed = false;
  /** 用户本会话内改动开关时的即时覆盖值；null 表示以持久化配置为准。 */
  private autoCheckOverride: boolean | null = null;
  private autoCheckEnabled = true;
  private autoCheckPromise: Promise<boolean> | null = null;
  private startupDone = false;
  private startupTimer: number | null = null;

  private initialized = false;
  private progressListening = false;
  private progressUnlisten: UnlistenFn | null = null;
  private panel: HTMLElement | null = null;
  private els: PanelElements | null = null;

  constructor(context: AutoUpdateContext) {
    this.ctx = context;
  }

  /** 幂等初始化：注入样式 / 浮层、注册事件、预读开关、安排 1s 后的一次启动检查。 */
  init(): void {
    if (this.initialized) return;
    this.initialized = true;
    if (typeof window === "undefined" || typeof document === "undefined") return;
    // Vitest 的 node 环境只提供不完整的 DOM 桩（缺 style / classList.toggle /
    // addEventListener 等）。能力探测不过就整体跳过，避免测试输出里出现无害告警。
    if (!this.hasUsableDom()) return;
    const safe = (step: string, action: () => void): void => {
      try {
        action();
      } catch (error) {
        console.warn(`[usopp] 自动更新初始化（${step}）失败:`, error);
      }
    };
    safe("styles", () => this.injectStyles());
    safe("panel", () => this.buildPanel());
    safe("events", () => this.bindEvents());
    safe("progress", () => this.registerProgressListener());
    safe("config", () => {
      void this.readAutoCheck();
    });
    safe("startup", () => this.scheduleStartupCheck());
    safe("render", () => this.render());
  }

  /** HMR / 卸载时清理（当前入口不调用，保留给宿主复用）。 */
  dispose(): void {
    this.cancelTimer(this.startupTimer);
    this.startupTimer = null;
    this.progressUnlisten?.();
    this.progressUnlisten = null;
    this.panel?.remove?.();
    this.panel = null;
    this.els = null;
  }

  /**
   * 兼容 UsoppBridge.checkUpdate() 的旧契约：返回与改造前逐字一致的中文文本，
   * 并在发现新版本时额外弹出右上角确认浮层（不下载、不 toast，toast 由调用方负责）。
   */
  async checkUpdateText(): Promise<string> {
    const appVersion = this.ctx.appVersion;
    if (!this.ctx.isTauri) return `已是最新版本 v${appVersion}`;
    const outcome = await this.performCheck();
    if (outcome.kind === "error") return `检测更新失败：${outcome.message}`;
    if (outcome.kind === "up-to-date") return "已是最新版本";
    this.applyAvailable(outcome.info, false);
    this.showPanel(true);
    return `发现新版本 v${outcome.info.version}`;
  }

  /** 启动自动检查：仅一次、静默；无更新 / 失败 / 开关关闭时完全不打扰。 */
  async runStartupCheck(): Promise<void> {
    if (this.startupDone) return;
    this.startupDone = true;
    if (this.autoCheckDismissed) return;
    if (!this.ctx.isTauri) return;
    const enabled = this.autoCheckOverride ?? (await this.readAutoCheck());
    if (!enabled) return;
    const outcome = await this.performCheck();
    if (outcome.kind !== "available") return;
    this.applyAvailable(outcome.info, false);
    this.showPanel(false);
  }

  /** 工具栏 / 设置页手动检查：带「检测中…」与结果反馈，发现新版本走同一套确认浮层。 */
  async runManualCheck(): Promise<void> {
    if (this.phase === "checking" || this.phase === "downloading") return;
    this.phase = "checking";
    this.setQuickCheckLabel(this.translate("检测中…"));
    this.hideLegacyPopover();
    const startedAt = Date.now();
    let outcome: CheckOutcome;
    if (!this.ctx.isTauri) {
      await this.delay(520);
      outcome = { kind: "available", info: this.demoUpdateInfo() };
    } else {
      outcome = await this.performCheck();
    }
    const remaining = MANUAL_MIN_SPINNER_MS - (Date.now() - startedAt);
    if (remaining > 0) await this.delay(remaining);
    this.setQuickCheckLabel(this.translate("检测更新"));

    if (outcome.kind === "available") {
      this.applyAvailable(outcome.info, !this.ctx.isTauri);
      this.showPanel(true);
      this.showToast(`${this.translate("发现新版本")} v${outcome.info.version}`);
      return;
    }
    this.phase = "idle";
    if (outcome.kind === "up-to-date") {
      this.showToast(this.translate("已是最新版本"));
    } else {
      this.showToast(`${this.translate("检测更新失败：")}${outcome.message}`, true);
    }
  }

  // --------------------------------------------------------------------------
  // 内部：检测 / 安装 / 状态机
  // --------------------------------------------------------------------------

  private async performCheck(): Promise<CheckOutcome> {
    const response = await invokeCommand<UpdateInfo | null>("updater_check", {
      channel: this.readChannel(),
      source: this.readSource(),
    });
    if (response.code !== 0) {
      return { kind: "error", message: response.message || this.translate("未知错误") };
    }
    if (!response.data) return { kind: "up-to-date" };
    return {
      kind: "available",
      info: normalizeUpdateInfo(response.data, this.ctx.appVersion),
    };
  }

  private applyAvailable(info: UpdateInfo, demo: boolean): void {
    this.info = info;
    this.demoNotes = demo;
    this.errorMessage = "";
    this.downloadedBytes = 0;
    this.totalBytes = null;
    this.phase = "available";
  }

  private async onConfirm(): Promise<void> {
    if (this.phase === "error") {
      await this.retryInstall();
      return;
    }
    if (this.phase !== "available" || !this.info) return;
    await this.startInstall();
  }

  /** 用户确认后才调用：按钮进入禁用态、清空进度、开始下载安装。 */
  private async startInstall(): Promise<void> {
    this.phase = "downloading";
    this.errorMessage = "";
    this.downloadedBytes = 0;
    this.totalBytes = null;
    this.render();
    if (!this.ctx.isTauri) {
      await this.simulateInstall();
      return;
    }
    const response = await invokeCommand<void>("updater_download_and_install");
    if (response.code !== 0) {
      this.failInstall(response.message || this.translate("未知错误"));
      return;
    }
    this.finishInstall();
  }

  /** install 已 take() 消费 pending，重试前必须重新 check 生成新的 Update。 */
  private async retryInstall(): Promise<void> {
    if (!this.ctx.isTauri) {
      await this.startInstall();
      return;
    }
    this.phase = "checking";
    this.errorMessage = "";
    this.render();
    const outcome = await this.performCheck();
    if (outcome.kind !== "available") {
      this.phase = "error";
      this.errorMessage =
        outcome.kind === "error"
          ? outcome.message
          : this.translate("未发现可安装的更新，请重新检查");
      this.render();
      return;
    }
    this.applyAvailable(outcome.info, false);
    await this.startInstall();
  }

  private failInstall(message: string): void {
    this.phase = "error";
    this.errorMessage = message || this.translate("未知错误");
    this.render();
  }

  private finishInstall(): void {
    if (this.totalBytes !== null) {
      this.downloadedBytes = Math.max(this.downloadedBytes, this.totalBytes);
    }
    this.phase = "done";
    this.render();
    if (!this.ctx.isTauri) {
      // 演示模式：不 relaunch，几秒后回到「发现新版本」以便再次演示。
      void this.delay(DEMO_RESET_DELAY_MS).then(() => {
        if (this.phase !== "done") return;
        this.phase = "available";
        this.downloadedBytes = 0;
        this.totalBytes = null;
        this.render();
      });
      return;
    }
    void this.delay(RELAUNCH_DELAY_MS).then(() => this.relaunchApp());
  }

  private async relaunchApp(): Promise<void> {
    if (!this.ctx.isTauri) return;
    try {
      await relaunch();
    } catch (error) {
      this.failInstall(error instanceof Error ? error.message : String(error));
    }
  }

  private async simulateInstall(): Promise<void> {
    for (let step = 0; step < DEMO_PROGRESS_STEPS; step += 1) {
      if (this.phase !== "downloading") return;
      await this.delay(DEMO_STEP_DELAY_MS);
      this.onProgress(DEMO_TOTAL_BYTES / DEMO_PROGRESS_STEPS, DEMO_TOTAL_BYTES);
    }
    this.finishInstall();
  }

  private onProgress(chunk: number, total: number | null): void {
    if (this.phase !== "downloading") return;
    this.downloadedBytes += chunk;
    if (total !== null) this.totalBytes = total;
    this.render();
  }

  private percent(): number | null {
    if (this.totalBytes === null || this.totalBytes <= 0) return null;
    return Math.min(100, Math.max(0, Math.round((this.downloadedBytes / this.totalBytes) * 100)));
  }

  private onLater(): void {
    if (this.phase === "downloading" || this.phase === "checking") return;
    this.autoCheckDismissed = true;
    this.closePanel();
  }

  private demoUpdateInfo(): UpdateInfo {
    const current = this.ctx.appVersion || "0.0.0";
    const parts = current.split(".").map((part) => Number.parseInt(part, 10) || 0);
    const next = `${parts[0] ?? 0}.${(parts[1] ?? 0) + 1}.0`;
    return { version: next, currentVersion: current, notes: DEMO_NOTES_KEY };
  }

  // --------------------------------------------------------------------------
  // 内部：DOM / 事件 / i18n / 配置
  // --------------------------------------------------------------------------

  /** 真实浏览器 / jsdom 具备完整元素 API；测试桩缺任一能力时直接跳过初始化。 */
  private hasUsableDom(): boolean {
    if (typeof document.createElement !== "function") return false;
    if (typeof document.addEventListener !== "function") return false;
    if (typeof document.getElementById !== "function") return false;
    const body = document.body as unknown as Record<string, unknown> | null;
    const head = document.head as unknown as Record<string, unknown> | null;
    if (!body || typeof body.appendChild !== "function") return false;
    if (!head || typeof head.appendChild !== "function") return false;
    const probe = document.createElement("div") as unknown as Record<string, unknown>;
    const classList = probe.classList as Record<string, unknown> | null | undefined;
    return (
      typeof probe.addEventListener === "function" &&
      typeof probe.appendChild === "function" &&
      typeof probe.setAttribute === "function" &&
      typeof probe.remove === "function" &&
      typeof probe.style === "object" &&
      probe.style !== null &&
      !!classList &&
      typeof classList.toggle === "function"
    );
  }

  private injectStyles(): void {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = PANEL_CSS;
    const head = document.head;
    if (head && typeof head.appendChild === "function") head.appendChild(style);
  }

  private buildPanel(): void {
    const host = document.body;
    if (!host || typeof host.appendChild !== "function") return;
    const existing = document.getElementById(PANEL_ID);
    if (existing && typeof existing.remove === "function") existing.remove();

    const panel = document.createElement("div");
    panel.id = PANEL_ID;
    // 复用原型既有 .update-popover：白底、12px 圆角、阴影、top:48px / right:16px。
    panel.className = "update-popover";
    panel.setAttribute("data-usopp-autoupdate", "");
    panel.setAttribute("role", "dialog");

    const title = document.createElement("h3");
    const versions = document.createElement("div");
    versions.className = "usopp-upd-versions";
    const labelNew = document.createElement("span");
    setI18nText(labelNew, "新版本", (key) => this.translate(key));
    const versionsNew = document.createElement("b");
    const labelCurrent = document.createElement("span");
    setI18nText(labelCurrent, "当前版本", (key) => this.translate(key));
    const versionsCurrent = document.createElement("b");
    appendChildren(versions, labelNew, versionsNew, labelCurrent, versionsCurrent);

    const caption = document.createElement("div");
    caption.className = "usopp-upd-caption";
    setI18nText(caption, "更新说明", (key) => this.translate(key));

    const notes = document.createElement("div");
    notes.className = "usopp-upd-notes";
    const status = document.createElement("div");
    status.className = "usopp-upd-status";
    status.setAttribute("aria-live", "polite");

    const progress = document.createElement("div");
    progress.className = "usopp-upd-progress";
    const bar = document.createElement("i");
    progress.appendChild(bar);

    const actions = document.createElement("div");
    actions.className = "usopp-upd-actions";
    const confirm = document.createElement("button");
    confirm.type = "button";
    confirm.className = "usopp-upd-btn usopp-upd-primary";
    confirm.setAttribute("title", this.translate("立即下载并安装更新"));
    confirm.setAttribute("data-i18n-title", "立即下载并安装更新");
    const later = document.createElement("button");
    later.type = "button";
    later.className = "usopp-upd-btn";
    later.setAttribute("title", this.translate("稍后再提醒"));
    later.setAttribute("data-i18n-title", "稍后再提醒");
    appendChildren(actions, confirm, later);
    appendChildren(panel, title, versions, caption, notes, status, progress, actions);
    host.appendChild(panel);
    this.panel = panel;
    this.els = {
      title,
      versionsNew,
      versionsCurrent,
      notes,
      status,
      progress,
      bar,
      confirm,
      later,
    };

    confirm.addEventListener("click", (event: Event) => {
      event.stopPropagation();
      void this.onConfirm();
    });
    later.addEventListener("click", (event: Event) => {
      event.stopPropagation();
      this.onLater();
    });
    panel.addEventListener("click", (event: Event) => event.stopPropagation());
  }

  private bindEvents(): void {
    if (typeof document.addEventListener !== "function") return;

    // 1) 捕获阶段接管手动检查按钮，使原型 IIFE 里的 WIRED 监听不再重复执行。
    document.addEventListener(
      "click",
      (event: Event) => {
        const target = event.target as HTMLElement | null;
        if (!target || typeof target.closest !== "function") return;
        if (!target.closest("#quickUpdateBtn, [data-check-update]")) return;
        event.preventDefault();
        event.stopPropagation();
        void this.runManualCheck();
      },
      true,
    );

    // 2) 点击其它区域关闭浮层；下载中不允许误点关闭。
    document.addEventListener("click", () => {
      if (this.phase === "downloading" || this.phase === "checking") return;
      this.closePanel();
    });

    // 3) 设置开关即时生效：与 index.html 的 settingsChange（冒泡）互补，不冲突。
    document.addEventListener(
      "change",
      (event: Event) => {
        const target = event.target as HTMLElement | null;
        if (target?.getAttribute?.("data-setting") !== "autoUpdate") return;
        const enabled = Boolean((target as HTMLInputElement).checked);
        this.autoCheckOverride = enabled;
        this.autoCheckEnabled = enabled;
        try {
          localStorage.setItem(AUTO_CHECK_STORAGE_KEY, String(enabled));
        } catch {
          // localStorage 不可用时仅保留本会话覆盖值。
        }
        this.syncAutoUpdateCheckbox(enabled);
        if (!enabled) this.cancelStartupCheck();
      },
      true,
    );

    // 4) 打开设置时把复选框回显为持久化值（原型 renderSettings 只认内存 appSettings）。
    document.addEventListener("click", (event: Event) => {
      const target = event.target as HTMLElement | null;
      if (!target || typeof target.closest !== "function") return;
      if (!target.closest("#railSettings")) return;
      this.syncAutoUpdateCheckbox(this.autoCheckOverride ?? this.autoCheckEnabled);
    });

    // 5) 语言切换后重算静态标记与动态文案。
    const i18n = readI18n();
    if (i18n && typeof i18n.onLocaleChange === "function") {
      i18n.onLocaleChange(() => {
        try {
          i18n.applyLocale?.(this.panel ?? undefined);
        } catch {
          // 引擎在降级环境下可能不可用，忽略后仍用 render() 兜底。
        }
        this.render();
      });
    }
  }

  private registerProgressListener(): void {
    if (!this.ctx.isTauri || this.progressListening) return;
    this.progressListening = true;
    try {
      void Promise.resolve(
        listen<unknown>(PROGRESS_EVENT, (event) => {
          const parsed = parseProgressPayload(event.payload);
          this.onProgress(parsed.chunk, parsed.total);
        }),
      )
        .then((unlisten) => {
          if (typeof unlisten === "function") this.progressUnlisten = unlisten;
        })
        .catch((error: unknown) => {
          this.progressListening = false;
          console.warn("[usopp] updater://progress 监听失败:", error);
        });
    } catch (error) {
      this.progressListening = false;
      console.warn("[usopp] updater://progress 监听失败:", error);
    }
  }

  private render(): void {
    const els = this.els;
    if (!els) return;
    const t = (key: string): string => this.translate(key);
    const info = this.info;

    els.versionsNew.textContent = info ? `v${info.version}` : "—";
    els.versionsCurrent.textContent = info
      ? `v${info.currentVersion || this.ctx.appVersion}`
      : `v${this.ctx.appVersion}`;
    const rawNotes = info?.notes?.trim() ?? "";
    els.notes.textContent = rawNotes
      ? this.demoNotes
        ? t(rawNotes)
        : rawNotes
      : t("暂无更新说明");

    const phase = this.phase;
    const titleKey =
      phase === "downloading" || phase === "checking"
        ? "正在更新"
        : phase === "error"
          ? "更新失败"
          : phase === "done"
            ? "安装完成"
            : "发现新版本";
    setI18nText(els.title, titleKey, t);

    let statusText = "";
    let statusModifier = "";
    if (phase === "checking") {
      statusText = t("正在检测更新…");
    } else if (phase === "downloading") {
      const percent = this.percent();
      statusText =
        percent === null
          ? `${t("正在下载更新…")} ${formatBytes(this.downloadedBytes)}`
          : `${t("正在下载更新…")} ${percent}%`;
    } else if (phase === "error") {
      statusText = `${t("更新失败：")}${this.errorMessage}`;
      statusModifier = "usopp-upd-error";
    } else if (phase === "done") {
      statusText = this.ctx.isTauri
        ? t("安装完成，即将重启…")
        : t("安装完成（演示模式，不会重启）");
      statusModifier = "usopp-upd-done";
    }
    els.status.textContent = statusText;
    els.status.className = `usopp-upd-status${statusModifier ? ` ${statusModifier}` : ""}`;
    els.status.style.display = statusText ? "block" : "none";

    const showProgress = phase === "downloading" || phase === "done";
    els.progress.style.display = showProgress ? "block" : "none";
    const percent = this.percent();
    els.bar.style.width = `${percent ?? (phase === "done" ? 100 : 0)}%`;

    const confirmKey =
      phase === "downloading" || phase === "checking"
        ? "正在更新…"
        : phase === "error"
          ? "重试"
          : phase === "done"
            ? "安装完成"
            : "立即更新";
    setI18nText(els.confirm, confirmKey, t);
    els.confirm.disabled = phase !== "available" && phase !== "error";
    els.confirm.classList.toggle("usopp-upd-primary", phase === "available" || phase === "error");
    setI18nText(
      els.later,
      phase === "downloading" || phase === "checking" ? "正在更新…" : "稍后",
      t,
    );
    els.later.disabled = phase === "downloading" || phase === "checking";
  }

  private showPanel(userInitiated: boolean): void {
    if (!userInitiated && this.autoCheckDismissed) return;
    this.hideLegacyPopover();
    this.render();
    this.panel?.classList.add("open");
  }

  private closePanel(): void {
    this.panel?.classList.remove("open");
  }

  private hideLegacyPopover(): void {
    if (typeof document.getElementById !== "function") return;
    document.getElementById("updatePopover")?.classList.remove("open");
  }

  private setQuickCheckLabel(text: string): void {
    if (typeof document.getElementById !== "function") return;
    const label = document.getElementById("quickCheckLabel");
    if (label) label.textContent = text;
  }

  private showToast(message: string, warn = false): void {
    try {
      const host = document.getElementById("toast");
      if (!host || typeof host.appendChild !== "function") return;
      const item = document.createElement("div");
      item.className = `toast-item${warn ? " warn" : ""}`;
      item.textContent = message;
      host.appendChild(item);
      void this.delay(2600).then(() => {
        item.style.opacity = "0";
        item.style.transition = "opacity .25s";
        return this.delay(260).then(() => item.remove?.());
      });
    } catch {
      // 无 DOM / 测试桩环境静默降级。
    }
  }

  private translate(key: string): string {
    const i18n = readI18n();
    if (typeof i18n?.t !== "function") return key;
    try {
      return i18n.t(key);
    } catch {
      return key;
    }
  }

  private readChannel(): string {
    try {
      return localStorage.getItem(UPDATE_CHANNEL_KEY) === "beta" ? "beta" : "stable";
    } catch {
      return "stable";
    }
  }

  /** 缺省、非法值一律回落 CNB，与 Rust 端 manifest_endpoint 的兜底口径一致。 */
  private readSource(): string {
    try {
      return localStorage.getItem(UPDATE_SOURCE_KEY) === "github" ? "github" : "cnb";
    } catch {
      return "cnb";
    }
  }

  private readAutoCheck(): Promise<boolean> {
    if (!this.autoCheckPromise) {
      this.autoCheckPromise = Promise.resolve()
        .then(() => this.ctx.readAutoCheckEnabled())
        .catch(() => true)
        .then((enabled) => {
          this.autoCheckEnabled = enabled;
          this.syncAutoUpdateCheckbox(enabled);
          return enabled;
        });
    }
    return this.autoCheckPromise;
  }

  private syncAutoUpdateCheckbox(enabled: boolean): void {
    if (typeof document.querySelectorAll !== "function") return;
    const nodes = document.querySelectorAll<HTMLInputElement>('[data-setting="autoUpdate"]');
    nodes.forEach((input) => {
      input.checked = enabled;
    });
  }

  private scheduleStartupCheck(): void {
    if (typeof window.setTimeout !== "function") return;
    this.startupTimer = window.setTimeout(() => {
      this.startupTimer = null;
      void this.runStartupCheck().catch((error: unknown) => {
        console.warn("[usopp] 启动自动检查更新失败:", error);
      });
    }, STARTUP_DELAY_MS) as unknown as number;
  }

  private cancelStartupCheck(): void {
    this.startupDone = true;
    this.cancelTimer(this.startupTimer);
    this.startupTimer = null;
  }

  private cancelTimer(timer: number | null): void {
    if (timer === null) return;
    if (typeof window.clearTimeout === "function") window.clearTimeout(timer);
  }

  /** 测试桩可能没有 window.setTimeout，此时退化为立即完成，不注册后台定时器。 */
  private delay(ms: number): Promise<void> {
    if (typeof window.setTimeout === "function") {
      return new Promise<void>((resolve) => {
        window.setTimeout(() => resolve(), ms);
      });
    }
    return Promise.resolve();
  }
}
