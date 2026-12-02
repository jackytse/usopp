import { computed, reactive, ref } from "vue";
import { defineStore } from "pinia";

import type {
  GlobalSettings,
  InstanceStatus,
  PersistedConfig,
  RelayDataEvent,
  RelayMode,
  SendHistoryEntry,
  TabMeta,
  TcpConfig,
  UdpConfig,
} from "@/types/relay";
import { createTcpConfig, createUdpConfig } from "@/types/relay";
import type { TimeoutEventPayload } from "@/types/events";
import { invokeCommand } from "@/utils/ipc";
import { newTabId } from "@/utils/id";
import { useSettingsStore } from "./settings";

export const MAX_DATA_PER_TAB = 5000;
export const MAX_SEND_HISTORY = 200;

export interface AppError {
  code: number;
  message: string;
  instanceId: string;
  sequence: number;
}

function cloneTab(tab: TabMeta): TabMeta {
  return {
    tabId: tab.tabId,
    title: tab.title,
    mode: tab.mode,
    tcpConfig: { ...tab.tcpConfig },
    udpConfig: { ...tab.udpConfig },
    createdAt: tab.createdAt,
  };
}

export const useAppState = defineStore("appState", () => {
  const settings = useSettingsStore();
  const tabs = ref<TabMeta[]>([]);
  const activeTabId = ref("");
  const instances = reactive<Record<string, InstanceStatus>>({});
  const dataByTab = reactive<Record<string, RelayDataEvent[]>>({});
  const sendHistory = ref<SendHistoryEntry[]>([]);
  const lastError = ref<AppError | null>(null);
  const limitExceeded = reactive<Record<string, number>>({});
  /** 数据变更版本号，供高频渲染组件按帧同步。 */
  const dataRevision = ref(0);
  let errorSequence = 0;

  const activeTab = computed<TabMeta | null>(
    () => tabs.value.find((tab) => tab.tabId === activeTabId.value) ?? null,
  );
  const activeInstanceId = computed<string>(() => activeTabId.value);
  const activeStatus = computed<InstanceStatus | null>(() => instances[activeTabId.value] ?? null);
  const activeData = computed<RelayDataEvent[]>(() => dataByTab[activeTabId.value] ?? []);
  const sendAreaVisible = computed<boolean>({
    get: () => settings.sendAreaVisible,
    set: (value) => {
      settings.sendAreaVisible = value;
    },
  });
  const sendHistoryForActive = computed<SendHistoryEntry[]>(() =>
    sendHistory.value.filter((entry) => entry.instanceId === activeTabId.value),
  );

  function pushError(code: number, message: string, instanceId = ""): void {
    errorSequence += 1;
    lastError.value = { code, message, instanceId, sequence: errorSequence };
  }

  function addTab(mode: RelayMode = "TCP"): string {
    const tabId = newTabId();
    const tcpConfig = createTcpConfig(settings.forwardDefault, settings.timeoutSeconds);
    const udpConfig = createUdpConfig(settings.forwardDefault, settings.timeoutSeconds);
    tcpConfig.hexDisplay = settings.hexDisplayDefault;
    udpConfig.hexDisplay = settings.hexDisplayDefault;
    const tab: TabMeta = {
      tabId,
      title: `${mode} 中转 ${tabs.value.length + 1}`,
      mode,
      tcpConfig,
      udpConfig,
      createdAt: Date.now(),
    };
    tabs.value.push(tab);
    dataByTab[tabId] = [];
    activeTabId.value = tabId;
    void createInstance(tabId, mode);
    return tabId;
  }

  function removeTab(tabId: string): void {
    const index = tabs.value.findIndex((tab) => tab.tabId === tabId);
    if (index < 0) return;
    tabs.value.splice(index, 1);
    delete dataByTab[tabId];
    delete instances[tabId];
    delete limitExceeded[tabId];
    sendHistory.value = sendHistory.value.filter((entry) => entry.instanceId !== tabId);
    if (activeTabId.value === tabId) {
      activeTabId.value = tabs.value[0]?.tabId ?? "";
    }
    void disposeInstance(tabId);
  }

  function switchTab(tabId: string): void {
    if (tabs.value.some((tab) => tab.tabId === tabId)) {
      activeTabId.value = tabId;
    }
  }

  function renameTab(tabId: string, title: string): void {
    const tab = tabs.value.find((item) => item.tabId === tabId);
    if (tab && title.trim()) {
      tab.title = title.trim();
    }
  }

  function setMode(tabId: string, mode: RelayMode): void {
    const tab = tabs.value.find((item) => item.tabId === tabId);
    if (tab) tab.mode = mode;
  }

  function updateTcpConfig(tabId: string, patch: Partial<TcpConfig>): void {
    const tab = tabs.value.find((item) => item.tabId === tabId);
    if (tab) Object.assign(tab.tcpConfig, patch);
  }

  function updateUdpConfig(tabId: string, patch: Partial<UdpConfig>): void {
    const tab = tabs.value.find((item) => item.tabId === tabId);
    if (tab) Object.assign(tab.udpConfig, patch);
  }

  function appendData(event: RelayDataEvent): void {
    const list = dataByTab[event.instanceId] ?? (dataByTab[event.instanceId] = []);
    list.push(event);
    if (list.length > MAX_DATA_PER_TAB) {
      list.splice(0, list.length - MAX_DATA_PER_TAB);
    }
    dataRevision.value += 1;
  }

  function appendSendHistory(entry: SendHistoryEntry): void {
    sendHistory.value.push(entry);
    if (sendHistory.value.length > MAX_SEND_HISTORY) {
      sendHistory.value.splice(0, sendHistory.value.length - MAX_SEND_HISTORY);
    }
  }

  function clearData(tabId = activeTabId.value): void {
    if (dataByTab[tabId]) dataByTab[tabId] = [];
    delete limitExceeded[tabId];
    dataRevision.value += 1;
  }

  function updateStatus(status: InstanceStatus): void {
    instances[status.instanceId] = status;
  }

  function markLimitExceeded(instanceId: string): void {
    limitExceeded[instanceId] = (limitExceeded[instanceId] ?? 0) + 1;
  }

  function handleTimeout(payload: TimeoutEventPayload): void {
    const status = instances[payload.instance_id];
    if (status) {
      updateStatus({ ...status, state: "TIMEOUT", message: payload.message });
    }
  }

  function snapshot(): PersistedConfig {
    return {
      version: 1,
      tabs: tabs.value.map(cloneTab),
      activeTabId: activeTabId.value,
      global: settings.snapshot() as GlobalSettings,
      sendHistory: sendHistory.value.map((entry) => ({ ...entry })),
    };
  }

  function hydrate(config: PersistedConfig): void {
    tabs.value = (config.tabs ?? []).map(cloneTab);
    activeTabId.value = config.activeTabId || tabs.value[0]?.tabId || "";
    sendHistory.value = (config.sendHistory ?? []).map((entry) => ({ ...entry }));
    if (sendHistory.value.length > MAX_SEND_HISTORY) {
      sendHistory.value = sendHistory.value.slice(-MAX_SEND_HISTORY);
    }
    settings.hydrate(config.global);
    for (const tab of tabs.value) {
      dataByTab[tab.tabId] = [];
    }
  }

  async function createInstance(tabId: string, mode: RelayMode): Promise<string | null> {
    // Tauri v2 命令参数默认 camelCase（Rust tab_id -> JS tabId）；事件 payload 才是 snake_case。
    const response = await invokeCommand<string>("create_instance", { tabId, mode });
    if (response.code !== 0) pushError(response.code, response.message, tabId);
    return response.data;
  }

  async function disposeInstance(tabId: string): Promise<void> {
    const response = await invokeCommand<void>("dispose_instance", { instanceId: tabId });
    if (response.code !== 0) pushError(response.code, response.message, tabId);
  }

  async function loadPersistedConfig(): Promise<void> {
    const response = await invokeCommand<PersistedConfig>("load_config");
    if (response.code === 0 && response.data) {
      hydrate(response.data);
    } else if (response.code !== 0) {
      pushError(response.code, response.message);
    }
  }

  async function savePersistedConfig(): Promise<boolean> {
    const response = await invokeCommand<void>("save_config", { cfg: snapshot() });
    if (response.code !== 0) {
      pushError(response.code, response.message);
      return false;
    }
    return true;
  }

  async function startTcp(tabId: string, cfg: TcpConfig): Promise<boolean> {
    updateTcpConfig(tabId, cfg);
    const response = await invokeCommand<void>("tcp_connect", { instanceId: tabId, cfg });
    if (response.code !== 0) pushError(response.code, response.message, tabId);
    return response.code === 0;
  }

  async function stopTcp(tabId: string): Promise<boolean> {
    const response = await invokeCommand<void>("tcp_disconnect", { instanceId: tabId });
    if (response.code !== 0) pushError(response.code, response.message, tabId);
    return response.code === 0;
  }

  async function startListen(tabId: string, port: number): Promise<boolean> {
    const response = await invokeCommand<void>("tcp_listen", { instanceId: tabId, port });
    if (response.code !== 0) pushError(response.code, response.message, tabId);
    return response.code === 0;
  }

  async function stopListen(tabId: string): Promise<boolean> {
    const response = await invokeCommand<void>("tcp_stop_listen", { instanceId: tabId });
    if (response.code !== 0) pushError(response.code, response.message, tabId);
    return response.code === 0;
  }

  async function startUdp(tabId: string, cfg: UdpConfig): Promise<boolean> {
    updateUdpConfig(tabId, cfg);
    const response = await invokeCommand<void>("udp_start", { instanceId: tabId, cfg });
    if (response.code !== 0) pushError(response.code, response.message, tabId);
    return response.code === 0;
  }

  async function stopUdp(tabId: string): Promise<boolean> {
    const response = await invokeCommand<void>("udp_stop", { instanceId: tabId });
    if (response.code !== 0) pushError(response.code, response.message, tabId);
    return response.code === 0;
  }

  async function setForward(tabId: string, enabled: boolean): Promise<void> {
    const response = await invokeCommand<void>("set_forward", {
      instanceId: tabId,
      enabled,
    });
    if (response.code !== 0) pushError(response.code, response.message, tabId);
  }

  async function setInstanceTimeout(tabId: string, seconds: number): Promise<void> {
    const response = await invokeCommand<void>("set_timeout", {
      instanceId: tabId,
      seconds,
    });
    if (response.code !== 0) pushError(response.code, response.message, tabId);
  }

  async function sendToPlatform(tabId: string, text: string): Promise<boolean> {
    const bytes = Array.from(new TextEncoder().encode(text));
    const response = await invokeCommand<void>("send_to_platform", {
      instanceId: tabId,
      bytes,
    });
    if (response.code !== 0) {
      pushError(response.code, response.message, tabId);
      return false;
    }
    appendSendHistory({
      instanceId: tabId,
      target: "platform",
      content: text,
      timestampMs: Date.now(),
    });
    return true;
  }

  async function sendToTerminal(tabId: string, text: string): Promise<boolean> {
    const bytes = Array.from(new TextEncoder().encode(text));
    const response = await invokeCommand<void>("send_to_terminal", {
      instanceId: tabId,
      bytes,
    });
    if (response.code !== 0) {
      pushError(response.code, response.message, tabId);
      return false;
    }
    appendSendHistory({
      instanceId: tabId,
      target: "terminal",
      content: text,
      timestampMs: Date.now(),
    });
    return true;
  }

  async function exportLog(tabId: string, content: string): Promise<string | null> {
    const response = await invokeCommand<string>("export_log", {
      instanceId: tabId,
      content,
    });
    if (response.code !== 0) {
      pushError(response.code, response.message, tabId);
      return null;
    }
    return response.data;
  }

  return {
    tabs,
    activeTabId,
    instances,
    dataByTab,
    sendHistory,
    lastError,
    limitExceeded,
    dataRevision,
    activeTab,
    activeInstanceId,
    activeStatus,
    activeData,
    sendAreaVisible,
    sendHistoryForActive,
    pushError,
    addTab,
    removeTab,
    switchTab,
    renameTab,
    setMode,
    updateTcpConfig,
    updateUdpConfig,
    appendData,
    appendSendHistory,
    clearData,
    updateStatus,
    markLimitExceeded,
    handleTimeout,
    snapshot,
    hydrate,
    createInstance,
    disposeInstance,
    loadPersistedConfig,
    savePersistedConfig,
    startTcp,
    stopTcp,
    startListen,
    stopListen,
    startUdp,
    stopUdp,
    setForward,
    setInstanceTimeout,
    sendToPlatform,
    sendToTerminal,
    exportLog,
  };
});
