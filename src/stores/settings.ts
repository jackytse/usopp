import { defineStore } from "pinia";
import { ref } from "vue";
import type { GlobalSettings } from "@/types/relay";
import { createDefaultSettings } from "@/types/relay";

export const useSettingsStore = defineStore("settings", () => {
  const defaults = createDefaultSettings();
  const hexDisplayDefault = ref(defaults.hexDisplayDefault);
  const forwardDefault = ref(defaults.forwardDefault);
  const timeoutSeconds = ref(defaults.timeoutSeconds);
  const autoScroll = ref(defaults.autoScroll);
  const sendAreaVisible = ref(defaults.sendAreaVisible);
  const autoCheckUpdate = ref(defaults.autoCheckUpdate);

  function snapshot(): GlobalSettings {
    return {
      hexDisplayDefault: hexDisplayDefault.value,
      forwardDefault: forwardDefault.value,
      timeoutSeconds: timeoutSeconds.value,
      autoScroll: autoScroll.value,
      sendAreaVisible: sendAreaVisible.value,
      autoCheckUpdate: autoCheckUpdate.value,
    };
  }

  function hydrate(settings: GlobalSettings): void {
    hexDisplayDefault.value = settings.hexDisplayDefault;
    forwardDefault.value = settings.forwardDefault;
    timeoutSeconds.value = settings.timeoutSeconds;
    autoScroll.value = settings.autoScroll;
    sendAreaVisible.value = settings.sendAreaVisible;
    // 旧版 usopp-config.txt 无该字段，Rust 端反序列化时会忽略未知字段，
    // 这里用默认值兜底（参考 zoro 的 cfg 读取容错）；save 后即写入配置。
    autoCheckUpdate.value = (settings.autoCheckUpdate as boolean | undefined) ?? true;
  }

  return {
    hexDisplayDefault,
    forwardDefault,
    timeoutSeconds,
    autoScroll,
    sendAreaVisible,
    autoCheckUpdate,
    snapshot,
    hydrate,
  };
});
