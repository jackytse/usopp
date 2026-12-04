import { defineStore } from "pinia";
import { ref } from "vue";
import type { GlobalSettings } from "@/types/relay";
import { normalizeSettings, SETTING_DEFAULTS } from "@/utils/settings";

/**
 * 运行期设置真源：20 个 ref + 全量 snapshot/hydrate。
 * 缺省值只引用 SETTING_DEFAULTS；hydrate 走逐字段归一，旧配置与坏枚举都能安全升级。
 */
export const useSettingsStore = defineStore("settings", () => {
  const hexDisplayDefault = ref<boolean>(SETTING_DEFAULTS.hexDisplayDefault);
  const forwardDefault = ref<boolean>(SETTING_DEFAULTS.forwardDefault);
  const autoScroll = ref<boolean>(SETTING_DEFAULTS.autoScroll);
  const sendAreaVisible = ref<boolean>(SETTING_DEFAULTS.sendAreaVisible);
  const autoCheckUpdate = ref<boolean>(SETTING_DEFAULTS.autoCheckUpdate);
  const language = ref<string>(SETTING_DEFAULTS.language);
  const fontSize = ref<number>(SETTING_DEFAULTS.fontSize);
  const autoStart = ref<boolean>(SETTING_DEFAULTS.autoStart);
  const minimizeToTray = ref<boolean>(SETTING_DEFAULTS.minimizeToTray);
  const lockRun = ref<string>(SETTING_DEFAULTS.lockRun);
  const noSleep = ref<boolean>(SETTING_DEFAULTS.noSleep);
  const proxy = ref<string>(SETTING_DEFAULTS.proxy);
  const defaultMode = ref<string>(SETTING_DEFAULTS.defaultMode);
  const autoReconnect = ref<boolean>(SETTING_DEFAULTS.autoReconnect);
  const theme = ref<string>(SETTING_DEFAULTS.theme);
  const compactMode = ref<boolean>(SETTING_DEFAULTS.compactMode);
  const showSystemEvents = ref<boolean>(SETTING_DEFAULTS.showSystemEvents);
  const detailedStatus = ref<boolean>(SETTING_DEFAULTS.detailedStatus);
  const expandGroups = ref<boolean>(SETTING_DEFAULTS.expandGroups);
  const channel = ref<string>(SETTING_DEFAULTS.channel);

  function snapshot(): GlobalSettings {
    return normalizeSettings({
      hexDisplayDefault: hexDisplayDefault.value,
      forwardDefault: forwardDefault.value,
      autoScroll: autoScroll.value,
      sendAreaVisible: sendAreaVisible.value,
      autoCheckUpdate: autoCheckUpdate.value,
      language: language.value,
      fontSize: fontSize.value,
      autoStart: autoStart.value,
      minimizeToTray: minimizeToTray.value,
      lockRun: lockRun.value,
      noSleep: noSleep.value,
      proxy: proxy.value,
      defaultMode: defaultMode.value,
      autoReconnect: autoReconnect.value,
      theme: theme.value,
      compactMode: compactMode.value,
      showSystemEvents: showSystemEvents.value,
      detailedStatus: detailedStatus.value,
      expandGroups: expandGroups.value,
      channel: channel.value,
    });
  }

  function hydrate(settings: GlobalSettings): void {
    const normalized = normalizeSettings(settings);
    hexDisplayDefault.value = normalized.hexDisplayDefault;
    forwardDefault.value = normalized.forwardDefault;
    autoScroll.value = normalized.autoScroll;
    sendAreaVisible.value = normalized.sendAreaVisible;
    autoCheckUpdate.value = normalized.autoCheckUpdate;
    language.value = normalized.language;
    fontSize.value = normalized.fontSize;
    autoStart.value = normalized.autoStart;
    minimizeToTray.value = normalized.minimizeToTray;
    lockRun.value = normalized.lockRun;
    noSleep.value = normalized.noSleep;
    proxy.value = normalized.proxy;
    defaultMode.value = normalized.defaultMode;
    autoReconnect.value = normalized.autoReconnect;
    theme.value = normalized.theme;
    compactMode.value = normalized.compactMode;
    showSystemEvents.value = normalized.showSystemEvents;
    detailedStatus.value = normalized.detailedStatus;
    expandGroups.value = normalized.expandGroups;
    channel.value = normalized.channel;
  }

  return {
    hexDisplayDefault,
    forwardDefault,
    autoScroll,
    sendAreaVisible,
    autoCheckUpdate,
    language,
    fontSize,
    autoStart,
    minimizeToTray,
    lockRun,
    noSleep,
    proxy,
    defaultMode,
    autoReconnect,
    theme,
    compactMode,
    showSystemEvents,
    detailedStatus,
    expandGroups,
    channel,
    snapshot,
    hydrate,
  };
});
