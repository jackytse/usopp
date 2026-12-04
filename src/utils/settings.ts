/**
 * 设置键映射、默认值与逐字段归一化。
 *
 * 数据来源约定：
 * - `SETTING_DEFAULTS` 是 TS 侧唯一默认字面量（由 createDefaultSettings 生成）；
 * - `SETTING_KEY_MAP` 覆盖 20 个 GlobalSettings 键 + 3 个原型 UI 别名；
 * - 非法枚举值只归一该字段，不把整个配置打回出厂默认。
 */
import {
  createDefaultSettings,
  type GlobalSettings,
  type SettingsUIKey,
  type SettingsValue,
  type UiSettingsSnapshot,
} from "@/types/relay";

/** 原型 data-setting → GlobalSettings 字段；同时保留 20 个同名字段键。 */
export const SETTING_KEY_MAP: Record<SettingsUIKey, keyof GlobalSettings> = {
  // 20 个 GlobalSettings 同名字段
  hexDisplayDefault: "hexDisplayDefault",
  forwardDefault: "forwardDefault",
  autoScroll: "autoScroll",
  sendAreaVisible: "sendAreaVisible",
  autoCheckUpdate: "autoCheckUpdate",
  language: "language",
  fontSize: "fontSize",
  autoStart: "autoStart",
  minimizeToTray: "minimizeToTray",
  lockRun: "lockRun",
  noSleep: "noSleep",
  proxy: "proxy",
  defaultMode: "defaultMode",
  autoReconnect: "autoReconnect",
  theme: "theme",
  compactMode: "compactMode",
  showSystemEvents: "showSystemEvents",
  detailedStatus: "detailedStatus",
  expandGroups: "expandGroups",
  channel: "channel",
  // 3 个原型 UI 别名
  defaultHex: "hexDisplayDefault",
  defaultForward: "forwardDefault",
  autoUpdate: "autoCheckUpdate",
};

/** 唯一的默认值来源，冻结后避免调用方误改。 */
export const SETTING_DEFAULTS: Readonly<GlobalSettings> = Object.freeze(createDefaultSettings());

const LANGUAGE_VALUES = ["zh-CN", "zh-TW", "en-US"] as const;
const LOCK_RUN_VALUES = ["off", "on"] as const;
const PROXY_VALUES = ["direct", "system", "custom"] as const;
const MODE_VALUES = ["TCP", "UDP"] as const;
const THEME_VALUES = ["light", "dark", "system"] as const;
const CHANNEL_VALUES = ["stable", "beta"] as const;

function normalizeEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

function normalizeBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function normalizeFontSize(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return SETTING_DEFAULTS.fontSize;
  return Math.min(2, Math.max(0, Math.trunc(parsed)));
}

/**
 * 逐字段兜底：旧配置缺字段、坏枚举、越界档位都只影响该字段本身。
 * undefined / null 一律回退默认值；显式 false 会被保留。
 */
export function normalizeSettings(raw?: Partial<GlobalSettings> | null): GlobalSettings {
  const source = (raw ?? {}) as Partial<GlobalSettings> & Record<string, unknown>;
  const read = <K extends keyof GlobalSettings>(key: K): unknown => source[key];
  return {
    hexDisplayDefault: normalizeBoolean(
      read("hexDisplayDefault"),
      SETTING_DEFAULTS.hexDisplayDefault,
    ),
    forwardDefault: normalizeBoolean(read("forwardDefault"), SETTING_DEFAULTS.forwardDefault),
    autoScroll: normalizeBoolean(read("autoScroll"), SETTING_DEFAULTS.autoScroll),
    sendAreaVisible: normalizeBoolean(read("sendAreaVisible"), SETTING_DEFAULTS.sendAreaVisible),
    autoCheckUpdate: normalizeBoolean(read("autoCheckUpdate"), SETTING_DEFAULTS.autoCheckUpdate),
    language: normalizeEnum(
      read("language"),
      LANGUAGE_VALUES,
      SETTING_DEFAULTS.language as (typeof LANGUAGE_VALUES)[number],
    ),
    fontSize: normalizeFontSize(read("fontSize")),
    autoStart: normalizeBoolean(read("autoStart"), SETTING_DEFAULTS.autoStart),
    minimizeToTray: normalizeBoolean(read("minimizeToTray"), SETTING_DEFAULTS.minimizeToTray),
    lockRun: normalizeEnum(
      read("lockRun"),
      LOCK_RUN_VALUES,
      SETTING_DEFAULTS.lockRun as (typeof LOCK_RUN_VALUES)[number],
    ),
    noSleep: normalizeBoolean(read("noSleep"), SETTING_DEFAULTS.noSleep),
    proxy: normalizeEnum(
      read("proxy"),
      PROXY_VALUES,
      SETTING_DEFAULTS.proxy as (typeof PROXY_VALUES)[number],
    ),
    defaultMode: normalizeEnum(
      read("defaultMode"),
      MODE_VALUES,
      SETTING_DEFAULTS.defaultMode as (typeof MODE_VALUES)[number],
    ),
    autoReconnect: normalizeBoolean(read("autoReconnect"), SETTING_DEFAULTS.autoReconnect),
    theme: normalizeEnum(
      read("theme"),
      THEME_VALUES,
      SETTING_DEFAULTS.theme as (typeof THEME_VALUES)[number],
    ),
    compactMode: normalizeBoolean(read("compactMode"), SETTING_DEFAULTS.compactMode),
    showSystemEvents: normalizeBoolean(read("showSystemEvents"), SETTING_DEFAULTS.showSystemEvents),
    detailedStatus: normalizeBoolean(read("detailedStatus"), SETTING_DEFAULTS.detailedStatus),
    expandGroups: normalizeBoolean(read("expandGroups"), SETTING_DEFAULTS.expandGroups),
    channel: normalizeEnum(
      read("channel"),
      CHANNEL_VALUES,
      SETTING_DEFAULTS.channel as (typeof CHANNEL_VALUES)[number],
    ),
  };
}

/** GlobalSettings 键 → 原型 UI 键（3 个别名，其余同名）。 */
const UI_KEY_OF: Record<keyof GlobalSettings, keyof UiSettingsSnapshot> = {
  hexDisplayDefault: "defaultHex",
  forwardDefault: "defaultForward",
  autoScroll: "autoScroll",
  sendAreaVisible: "sendAreaVisible",
  autoCheckUpdate: "autoUpdate",
  language: "language",
  fontSize: "fontSize",
  autoStart: "autoStart",
  minimizeToTray: "minimizeToTray",
  lockRun: "lockRun",
  noSleep: "noSleep",
  proxy: "proxy",
  defaultMode: "defaultMode",
  autoReconnect: "autoReconnect",
  theme: "theme",
  compactMode: "compactMode",
  showSystemEvents: "showSystemEvents",
  detailedStatus: "detailedStatus",
  expandGroups: "expandGroups",
  channel: "channel",
};

/** 输出原型 appSettings 可直接 Object.assign 的 20 键快照。 */
export function uiSnapshotOf(settings: GlobalSettings): UiSettingsSnapshot {
  const normalized = normalizeSettings(settings);
  return {
    defaultHex: normalized.hexDisplayDefault,
    defaultForward: normalized.forwardDefault,
    autoScroll: normalized.autoScroll,
    autoUpdate: normalized.autoCheckUpdate,
    language: normalized.language,
    fontSize: normalized.fontSize,
    autoStart: normalized.autoStart,
    minimizeToTray: normalized.minimizeToTray,
    lockRun: normalized.lockRun,
    noSleep: normalized.noSleep,
    proxy: normalized.proxy,
    defaultMode: normalized.defaultMode,
    autoReconnect: normalized.autoReconnect,
    theme: normalized.theme,
    compactMode: normalized.compactMode,
    showSystemEvents: normalized.showSystemEvents,
    detailedStatus: normalized.detailedStatus,
    expandGroups: normalized.expandGroups,
    channel: normalized.channel,
    sendAreaVisible: normalized.sendAreaVisible,
  };
}

/** 把单个 UI 值按目标字段的类型归一（别名与同名字段都支持）。 */
export function normalizeUiValue(key: SettingsUIKey, value: unknown): SettingsValue {
  const settingsKey = SETTING_KEY_MAP[key];
  const patch: Partial<GlobalSettings> = { [settingsKey]: value } as Partial<GlobalSettings>;
  const normalized = normalizeSettings(patch);
  const uiKey = UI_KEY_OF[settingsKey];
  return uiSnapshotOf(normalized)[uiKey];
}
