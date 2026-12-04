/**
 * 视觉设置运行时注入：主题 / 字体档位 / 紧凑模式。
 *
 * 冻结原型 CSS 零改动：深色 = CSS 变量覆盖 + 高频硬编码浅色补丁；
 * 浏览器预览与 Tauri 桌面端行为一致（都在 bridge 中调用）。
 */
const VISUAL_STYLE_ID = "usopp-visual-settings";
const DARK_SELECTOR = 'html[data-usopp-theme="dark"]';

/** 深色变量覆盖 + 原型硬编码浅色值补丁（仅高频 9 类，避免改按钮白字）。 */
export const DARK_CSS = `
${DARK_SELECTOR} {
  --bg: #111827;
  --surface: #172033;
  --surface-subtle: #1e293b;
  --surface-muted: #243247;
  --surface-hover: #26364d;
  --border: #334155;
  --border-strong: #475569;
  --text: #e2e8f0;
  --text-2: #cbd5e1;
  --muted: #94a3b8;
  --subtle: #64748b;
  --accent: #60a5fa;
  --accent-soft: #1e3a5f;
  --accent-border: #3b82f6;
  --success-soft: #064e3b;
  --chart-grid: #334155;
}
${DARK_SELECTOR} body { background: #0b1220; }
${DARK_SELECTOR} .titlebar,
${DARK_SELECTOR} .rail,
${DARK_SELECTOR} .sidebar,
${DARK_SELECTOR} .main,
${DARK_SELECTOR} .tabbar,
${DARK_SELECTOR} .stats,
${DARK_SELECTOR} .chart-card,
${DARK_SELECTOR} .card,
${DARK_SELECTOR} .settings-card,
${DARK_SELECTOR} .update-popover,
${DARK_SELECTOR} .add-menu,
${DARK_SELECTOR} .input,
${DARK_SELECTOR} .badge,
${DARK_SELECTOR} .modal,
${DARK_SELECTOR} .modal-head,
${DARK_SELECTOR} .settings-side,
${DARK_SELECTOR} .settings-main,
${DARK_SELECTOR} .settings-search input,
${DARK_SELECTOR} .keycap,
${DARK_SELECTOR} .toast-item { background: #172033; }
${DARK_SELECTOR} .search-box,
${DARK_SELECTOR} .view-tab:hover,
${DARK_SELECTOR} .btn:hover,
${DARK_SELECTOR} .rail-btn:hover,
${DARK_SELECTOR} .rail-btn.toggle.active,
${DARK_SELECTOR} .nav-item:hover,
${DARK_SELECTOR} .nav-item.active { background: #26364d; }
/* 基础 .btn 变暗后必须还原彩色按钮，否则主/危险按钮的白字失去对比度。 */
${DARK_SELECTOR} .btn.primary { background: var(--accent); color: #fff; border-color: var(--accent); }
${DARK_SELECTOR} .btn.primary:hover { background: #1d4ed8; border-color: #1d4ed8; }
${DARK_SELECTOR} .btn.danger { background: #dc2626; color: #fff; border-color: #dc2626; }
${DARK_SELECTOR} .btn.danger:hover { background: #b91c1c; border-color: #b91c1c; }
${DARK_SELECTOR} .btn.soft { background: var(--accent-soft); color: var(--accent); border-color: var(--accent-border); }
${DARK_SELECTOR} .btn.ghost { background: transparent; color: var(--muted); border-color: transparent; }
${DARK_SELECTOR} .settings-card .setting-row { border-bottom-color: var(--border); }
${DARK_SELECTOR} .task-item.active .mode-icon { background: #243247; }
${DARK_SELECTOR} .console-line .sys-addr { color: #94a3b8; }
${DARK_SELECTOR} .win-controls button:hover { background: #334155; }
${DARK_SELECTOR} .win-controls .win-sep { background: #475569; }
/* #settingsModal .setting-row 特异性为 (1,1,0)，必须带 ID 选择器才能覆盖。 */
html.usopp-compact #settingsModal .setting-row,
html.usopp-compact .card,
html.usopp-compact .settings-card { padding-top: 6px; padding-bottom: 6px; }
html.usopp-compact .settings-main { gap: 8px; }
html.usopp-compact .task-item { padding-top: 4px; padding-bottom: 4px; }
`;

function ensureStyleElement(): HTMLStyleElement | null {
  if (typeof document === "undefined" || !document.head) return null;
  const existing = document.getElementById(VISUAL_STYLE_ID);
  if (existing) return existing as HTMLStyleElement;
  const style = document.createElement("style");
  style.id = VISUAL_STYLE_ID;
  style.textContent = DARK_CSS;
  document.head.appendChild(style);
  return style;
}

function prefersDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches === true;
}

/** 解析 system 为实际明暗档并写到 html[data-usopp-theme]。 */
export function applyTheme(theme: string): void {
  if (typeof document === "undefined" || !document.documentElement) return;
  ensureStyleElement();
  const resolved = theme === "dark" || (theme === "system" && prefersDark()) ? "dark" : "light";
  const root = document.documentElement as HTMLElement;
  if (root.dataset) root.dataset.usoppTheme = resolved;
  else root.setAttribute?.("data-usopp-theme", resolved);
}

/** CSS zoom 主方案；不支持 zoom 时降级为 body 字号（12.6/14/15.4px）。 */
export function applyZoom(fontSize: number): void {
  if (typeof document === "undefined") return;
  const level = Math.min(2, Math.max(0, Math.trunc(Number(fontSize) || 0)));
  const zoom = ["0.9", "1", "1.1"][level];
  const root = document.documentElement as HTMLElement | null;
  const body = document.body as HTMLElement | null;
  const supportsZoom =
    typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("zoom", zoom);
  if (root?.style && supportsZoom) {
    root.style.zoom = zoom;
    if (body?.style) body.style.fontSize = "";
    return;
  }
  if (root?.style) root.style.zoom = "";
  // 降级：仅缩放数据区字体，不动全局布局盒模型。
  if (body?.style) body.style.fontSize = `${[12.6, 14, 15.4][level]}px`;
}

/** 紧凑模式：html.usopp-compact 类，样式由注入的 CSS 提供。 */
export function applyCompact(enabled: boolean): void {
  if (typeof document === "undefined" || !document.documentElement) return;
  ensureStyleElement();
  const classList = document.documentElement.classList as
    | { toggle?: (name: string, force?: boolean) => void }
    | undefined;
  if (typeof classList?.toggle === "function") classList.toggle("usopp-compact", !!enabled);
}

let themeWatcherInstalled = false;
/** theme=system 时跟随系统明暗变化；只安装一次监听。 */
export function watchSystemTheme(): void {
  if (themeWatcherInstalled || typeof window === "undefined") return;
  if (typeof window.matchMedia !== "function") return;
  const query = window.matchMedia("(prefers-color-scheme: dark)");
  if (!query || typeof query.addEventListener !== "function") return;
  query.addEventListener("change", () => applyTheme("system"));
  themeWatcherInstalled = true;
}

/** 启动或 reset 后一次性重放全部视觉副作用（幂等）。 */
export function applyVisualAll(settings: {
  theme: string;
  fontSize: number;
  compactMode: boolean;
}): void {
  try {
    applyTheme(settings.theme);
    applyZoom(settings.fontSize);
    applyCompact(settings.compactMode);
    watchSystemTheme();
  } catch (error) {
    // 视觉副作用绝不能阻断设置落盘（测试桩 / 老 WebView 可能缺部分 DOM API）。
    console.warn("[usopp] 视觉设置应用失败（已忽略）:", error);
  }
}
