/** 设置数据模型：20 字段默认值、键别名、逐字段归一与旧配置兼容。 */
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it } from "vitest";

import { createDefaultSettings, createTcpConfig, type GlobalSettings } from "@/types/relay";
import { useSettingsStore } from "@/stores/settings";
import { useAppState } from "@/stores/appState";
import {
  normalizeSettings,
  normalizeUiValue,
  SETTING_DEFAULTS,
  SETTING_KEY_MAP,
  uiSnapshotOf,
} from "@/utils/settings";

/** 旧配置：只有原 5 字段 + 一个已废弃字段。 */
const LEGACY = {
  hexDisplayDefault: true,
  forwardDefault: false,
  autoScroll: false,
  sendAreaVisible: false,
  autoCheckUpdate: false,
  timeoutSeconds: 3,
} as unknown as Partial<GlobalSettings>;

describe("设置数据模型与兼容归一", () => {
  beforeEach(() => setActivePinia(createPinia()));

  it("TCP 任务默认开启断线自动重连，且可由全局设置关闭", () => {
    expect(createDefaultSettings().autoReconnect).toBe(true);
    expect(createTcpConfig().autoReconnect).toBe(true);
    expect(createTcpConfig(true, false).autoReconnect).toBe(false);
  });

  it("20 字段默认值与唯一默认源一致", () => {
    const defaults = createDefaultSettings();
    expect(Object.keys(defaults)).toHaveLength(20);
    expect(defaults).toEqual(SETTING_DEFAULTS);
    expect(defaults).toEqual({
      // 现行真源：远端 main 把 hexDisplayDefault 默认值定为 true。
      hexDisplayDefault: true,
      forwardDefault: true,
      autoScroll: true,
      sendAreaVisible: false,
      autoCheckUpdate: true,
      language: "zh-CN",
      fontSize: 1,
      autoStart: false,
      minimizeToTray: true,
      lockRun: "off",
      noSleep: true,
      proxy: "direct",
      defaultMode: "TCP",
      autoReconnect: true,
      theme: "light",
      compactMode: false,
      showSystemEvents: true,
      detailedStatus: true,
      expandGroups: true,
      channel: "stable",
    });
  });

  it("SETTING_KEY_MAP 覆盖 20 字段 + 3 个别名", () => {
    expect(Object.keys(SETTING_KEY_MAP)).toHaveLength(23);
    expect(SETTING_KEY_MAP.defaultHex).toBe("hexDisplayDefault");
    expect(SETTING_KEY_MAP.defaultForward).toBe("forwardDefault");
    expect(SETTING_KEY_MAP.autoUpdate).toBe("autoCheckUpdate");
    expect(SETTING_KEY_MAP.theme).toBe("theme");
    expect(SETTING_KEY_MAP.channel).toBe("channel");
  });

  it("旧配置逐字段兜底，显式 false 不被覆盖，未知字段被丢弃", () => {
    const normalized = normalizeSettings(LEGACY);
    expect(normalized.hexDisplayDefault).toBe(true);
    expect(normalized.forwardDefault).toBe(false);
    expect(normalized.autoScroll).toBe(false);
    expect(normalized.autoCheckUpdate).toBe(false);
    expect(normalized.language).toBe("zh-CN");
    expect(normalized.fontSize).toBe(1);
    expect(normalized.minimizeToTray).toBe(true);
    expect(normalized.noSleep).toBe(true);
    expect(normalized.theme).toBe("light");
    expect(normalized.channel).toBe("stable");
    expect(Object.keys(normalized)).not.toContain("timeoutSeconds");
  });

  it("坏枚举与越界字体只归一自身，不整包回退", () => {
    const normalized = normalizeSettings({
      theme: "auto",
      channel: "canary",
      language: "fr-FR",
      lockRun: "maybe",
      proxy: "vpn",
      defaultMode: "HTTP",
      fontSize: 99,
      autoStart: true,
    } as unknown as GlobalSettings);
    expect(normalized.theme).toBe("light");
    expect(normalized.channel).toBe("stable");
    expect(normalized.language).toBe("zh-CN");
    expect(normalized.lockRun).toBe("off");
    expect(normalized.proxy).toBe("direct");
    expect(normalized.defaultMode).toBe("TCP");
    expect(normalized.fontSize).toBe(2);
    expect(normalized.autoStart).toBe(true);
    expect(normalizeSettings({ fontSize: -5 } as Partial<GlobalSettings>).fontSize).toBe(0);
  });

  it("UI 快照含 20 键且别名正确，单值归一走同一规则", () => {
    const snapshot = uiSnapshotOf(normalizeSettings(LEGACY));
    expect(Object.keys(snapshot)).toHaveLength(20);
    expect(snapshot.defaultHex).toBe(true);
    expect(snapshot.defaultForward).toBe(false);
    expect(snapshot.autoUpdate).toBe(false);
    expect(snapshot.sendAreaVisible).toBe(false);
    expect(normalizeUiValue("defaultHex", true)).toBe(true);
    expect(normalizeUiValue("theme", "dark")).toBe("dark");
    expect(normalizeUiValue("theme", "auto")).toBe("light");
    expect(normalizeUiValue("fontSize", "2")).toBe(2);
  });

  it("settings store hydrate 与 appState 预览态都按逐字段兜底", () => {
    const settings = useSettingsStore();
    settings.hydrate(LEGACY as GlobalSettings);
    expect(settings.snapshot()).toEqual(normalizeSettings(LEGACY));

    const appState = useAppState();
    appState.hydrate({
      version: 1,
      tabs: [],
      activeTabId: "",
      global: { ...LEGACY, showSystemEvents: false } as GlobalSettings,
      sendHistory: [],
    });
    expect(appState.showSystemEvents).toBe(false);
    expect(appState.snapshot().global).toEqual(
      normalizeSettings({ ...LEGACY, showSystemEvents: false }),
    );
  });
});
