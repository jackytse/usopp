import { computed, reactive, ref } from "vue";
import { defineStore } from "pinia";

import type {
  GlobalSettings,
  InstanceStatus,
  ParseProtocol,
  PersistedConfig,
  RelayDataEvent,
  RelayMode,
  SendHistoryEntry,
  TabMeta,
  TcpConfig,
  UdpConfig,
} from "@/types/relay";
import { createTcpConfig, createUdpConfig } from "@/types/relay";
import { mapInstanceStatus, type InstanceStatusPayload } from "@/types/events";
import type {
  ChartSeries,
  MainView,
  OverviewSubTab,
  SendDrafts,
  SendTargetDraft,
  SendTargetKey,
  SystemEvent,
  TimelineEntry,
} from "@/types/views";
import { createChartSeries, createSendDrafts } from "@/types/views";
import type { RuntimeSnapshotPayload, RuntimeSystemEventPayload } from "@/types/runtime";
import { formatHex, hexToBytes } from "@/utils/format";
import { encodeSendPayload, type SendEncoding } from "@/utils/hexPayload";
import { bucketStartOf, pruneBuckets, upsertBucket, upsertConnectionBucket } from "@/utils/chart";
import { createDemoFixture } from "@/utils/demoData";
import { invokeCommand } from "@/utils/ipc";
import { newTabId } from "@/utils/id";
import { useSettingsStore } from "./settings";

/** 数据/系统事件条数上限；0 = 无上限，历史全部保留（快照文件 128MiB 为磁盘兜底）。 */
export const MAX_DATA_PER_TAB = 0;
export const MAX_SEND_HISTORY = 200;

/** Rust 侧 export_log 返回该 code 表示用户在系统保存对话框点了「取消」。 */
export const EXPORT_CANCELLED_CODE = 1300;

/** 导出日志结果：取消与真实失败分开，避免误报「操作失败」。 */
export interface ExportLogResult {
  /** 成功写入时的完整文件路径；取消或失败时为 null。 */
  path: string | null;
  /** 用户主动取消保存对话框时为 true。 */
  cancelled: boolean;
}

/** 视为「运行中」的连接态，与任务树状态点/运行时间起点共用一套口径。 */
const ACTIVE_STATES = new Set(["CONNECTED", "LISTENING", "RUNNING"]);

/** 快照字段缺省/类型不对时统一回退，绝不让坏数据中断刷新恢复。 */
function finiteNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** 前后端统一去重键：instanceId + kind + timestampMs + label。 */
function systemEventKey(
  instanceId: string,
  kind: string,
  timestampMs: number,
  label: string,
): string {
  return `${instanceId}|${kind}|${timestampMs}|${label}`;
}

/** 把快照系统事件（snake_case）显式映射为前端 SystemEvent。 */
function mapRuntimeSystemEvent(item: RuntimeSystemEventPayload): SystemEvent {
  const kind = item?.kind === "error" ? "error" : "status";
  const tone = item?.tone === "off" || item?.tone === "warn" ? item.tone : "ok";
  const timestampMs = finiteNumber(item?.timestamp_ms);
  const label = typeof item?.label === "string" && item.label.trim() ? item.label : "状态更新";
  return {
    id: systemEventKey(item?.instance_id ?? "", kind, timestampMs, label),
    instanceId: typeof item?.instance_id === "string" ? item.instance_id : "",
    timestampMs,
    kind,
    label,
    address: typeof item?.address === "string" && item.address ? item.address : "—",
    result: typeof item?.result === "string" && item.result ? item.result : "运行",
    tone,
  };
}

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
    protocol: tab.protocol,
  };
}

/** Windows 保留设备名：按第一个点之前的段判定（CON.txt 仍属保留名），大小写不敏感。 */
const RESERVED_FILE_BASENAMES = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i;

/** 由任务标题生成安全的 JSON 默认文件名：路径/非法字符与控制字符统一替换为下划线。 */
function taskConfigFileName(title: string): string {
  const safeTitle = Array.from(title)
    .map((ch) => {
      const code = ch.charCodeAt(0);
      const illegal = /[\\/:*?"<>|]/.test(ch) || code < 0x20 || code === 0x7f;
      return illegal ? "_" : ch;
    })
    .join("")
    .trim();
  const basename = safeTitle || "usopp-task";
  // CON → CON_task.json；CON.txt → CON.txt_task.json（后缀加在标题末尾，不改动用户命名）。
  const legalBasename = RESERVED_FILE_BASENAMES.test(basename) ? `${basename}_task` : basename;
  return `${legalBasename}.json`;
}

/** 内存快照只含可 JSON 化的纯数据，绝不写盘。 */
function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

interface DemoNotice {
  text: string;
  sequence: number;
}

/** 概览「收发报文 / 转发流量」独立累计计数，与事件列表长度解耦。 */
export interface MessageCounts {
  rr: number;
  lr: number;
  bytes: number;
  /** 分方向流量，满足概览「转发流量」下分别显示 RR / LR 值；rrBytes + lrBytes === bytes。 */
  rrBytes: number;
  lrBytes: number;
}

/** 进入演示模式前的完整真实状态；只在模块内存中保存一份。 */
interface RealStateSnapshot {
  tabs: TabMeta[];
  activeTabId: string;
  instances: Record<string, InstanceStatus>;
  dataByTab: Record<string, RelayDataEvent[]>;
  messageCountsByTab: Record<string, MessageCounts>;
  sendHistory: SendHistoryEntry[];
  limitExceeded: Record<string, number>;
  systemEventsByTab: Record<string, SystemEvent[]>;
  chartSeriesByTab: Record<string, ChartSeries>;
  startedAtByTab: Record<string, number | null>;
  frozenUptimeByTab: Record<string, number>;
  /** 后端累计运行时间（自动重连后保留），活跃态显示 = 本值 + (now - startedAt)。 */
  accumulatedByTab: Record<string, number>;
  sendDraftsByTab: Record<string, SendDrafts>;
  lastError: AppError | null;
  errorSequence: number;
  systemEventSequence: number;
  dataRevision: number;
}

export const useAppState = defineStore("appState", () => {
  const settings = useSettingsStore();
  const tabs = ref<TabMeta[]>([]);
  const activeTabId = ref("");
  const instances = reactive<Record<string, InstanceStatus>>({});
  const dataByTab = reactive<Record<string, RelayDataEvent[]>>({});
  /** 累计计数与展示缓冲解耦：环形裁剪只动 dataByTab，不动这里。 */
  const messageCountsByTab = reactive<Record<string, MessageCounts>>({});
  const sendHistory = ref<SendHistoryEntry[]>([]);
  const lastError = ref<AppError | null>(null);
  const limitExceeded = reactive<Record<string, number>>({});
  /** 数据变更版本号，供高频渲染组件按帧同步。 */
  const dataRevision = ref(0);
  let errorSequence = 0;
  let systemEventSequence = 0;
  /** 主动拉取在途标记：唯一 1s 时钟在 IPC 响应慢时不叠加请求。 */
  let statusRefreshInFlight = false;

  // ===== 会话级状态：只放内存，不进 PersistedConfig =====
  const activeView = ref<MainView>("overview");
  const overviewSubTab = ref<OverviewSubTab>("activity");
  const sidebarCollapsed = ref(false);
  const taskFilter = ref("");
  const dataSearch = ref("");
  const settingsSearch = ref("");
  const settingsOpen = ref(false);
  const helpOpen = ref(false);
  const showSystemEvents = ref(true);
  const collapsedGroups = ref<string[]>([]);
  const unreadData = ref(false);
  /** 由 useRelayEvents 的 1s 时钟推进，供运行时间等实时派生值刷新。 */
  const nowTick = ref(Date.now());
  /** 演示模式：纯会话状态，不进 snapshot()/PersistedConfig。 */
  const demoMode = ref(false);
  const demoNotice = ref<DemoNotice | null>(null);
  let demoNoticeSequence = 0;
  /** 进入演示模式前的真实状态快照，模块级内存，关闭时精确恢复。 */
  let realSnapshot: RealStateSnapshot | null = null;

  // ===== 任务级内存状态：按 tabId 隔离，重启即空 =====
  const systemEventsByTab = reactive<Record<string, SystemEvent[]>>({});
  const chartSeriesByTab = reactive<Record<string, ChartSeries>>({});
  const startedAtByTab = reactive<Record<string, number | null>>({});
  const frozenUptimeByTab = reactive<Record<string, number>>({});
  const accumulatedByTab = reactive<Record<string, number>>({});
  /**
   * 本轮运行起点的下界：转发重新开启后，后端 status/快照可能仍带回上一轮的旧
   * started_at_ms（记录器未重置或从旧快照恢复），不得让它覆盖新起点。
   * 非响应式：只在计时写入时比较，不参与渲染。
   */
  const runStartBarrierByTab: Record<string, number> = {};
  const sendDraftsByTab = reactive<Record<string, SendDrafts>>({});

  const EMPTY_SERIES = createChartSeries();
  const EMPTY_DRAFTS = createSendDrafts();

  function ensureMessageCounts(tabId: string): MessageCounts {
    if (!messageCountsByTab[tabId]) {
      messageCountsByTab[tabId] = { rr: 0, lr: 0, bytes: 0, rrBytes: 0, lrBytes: 0 };
    }
    // 演示模式恢复的旧状态可能没有分方向字段，补齐后再参与累计。
    const counts = messageCountsByTab[tabId];
    counts.rrBytes ??= 0;
    counts.lrBytes ??= 0;
    return counts;
  }

  /**
   * 刷新恢复时用后端快照补累计基线：逐字段取较大值，既不重复累加，
   * 也不会因为快照条数少于内存累计值而让统计卡数字倒退。
   */
  function setMessageCountsFromEvents(tabId: string, events: RelayDataEvent[]): void {
    const counts = ensureMessageCounts(tabId);
    let rr = 0;
    let lr = 0;
    let bytes = 0;
    let rrBytes = 0;
    let lrBytes = 0;
    for (const event of events) {
      bytes += event.payload.length;
      if (event.direction === "RR") {
        rr += 1;
        rrBytes += event.payload.length;
      } else {
        lr += 1;
        lrBytes += event.payload.length;
      }
    }
    counts.rr = Math.max(counts.rr, rr);
    counts.lr = Math.max(counts.lr, lr);
    counts.bytes = Math.max(counts.bytes, bytes);
    counts.rrBytes = Math.max(counts.rrBytes ?? 0, rrBytes);
    counts.lrBytes = Math.max(counts.lrBytes ?? 0, lrBytes);
  }

  function ensureSeries(tabId: string): ChartSeries {
    if (!tabId) return EMPTY_SERIES;
    if (!chartSeriesByTab[tabId]) chartSeriesByTab[tabId] = createChartSeries();
    return chartSeriesByTab[tabId];
  }

  function ensureDrafts(tabId: string): SendDrafts {
    if (!tabId) return EMPTY_DRAFTS;
    if (!sendDraftsByTab[tabId]) sendDraftsByTab[tabId] = createSendDrafts();
    return sendDraftsByTab[tabId];
  }

  const activeTab = computed<TabMeta | null>(
    () => tabs.value.find((tab) => tab.tabId === activeTabId.value) ?? null,
  );
  const activeInstanceId = computed<string>(() => activeTabId.value);
  const activeStatus = computed<InstanceStatus | null>(() => instances[activeTabId.value] ?? null);
  const activeData = computed<RelayDataEvent[]>(() => dataByTab[activeTabId.value] ?? []);
  /** 概览统计卡专用：独立累计计数，始终随事件递增。 */
  const activeMessageCounts = computed<MessageCounts>(
    () =>
      messageCountsByTab[activeTabId.value] ?? { rr: 0, lr: 0, bytes: 0, rrBytes: 0, lrBytes: 0 },
  );
  const activeTotalBytes = computed<number>(() => activeMessageCounts.value.bytes);
  const sendAreaVisible = computed<boolean>({
    get: () => settings.sendAreaVisible,
    set: (value) => {
      settings.sendAreaVisible = value;
    },
  });
  const sendHistoryForActive = computed<SendHistoryEntry[]>(() =>
    sendHistory.value.filter((entry) => entry.instanceId === activeTabId.value),
  );

  // ===== 新增派生值（只读内存状态，不写快照） =====
  const activeSystemEvents = computed<SystemEvent[]>(() =>
    (systemEventsByTab[activeTabId.value] ?? [])
      .slice()
      .sort((a, b) => a.timestampMs - b.timestampMs),
  );

  /** 数据事件 + 系统事件的唯一合并口径，DataViewer 与导出共用。 */
  const activeTimeline = computed<TimelineEntry[]>(() => {
    const entries: TimelineEntry[] = (dataByTab[activeTabId.value] ?? []).map((event) => ({
      entryKind: "data" as const,
      id: `${event.instanceId}-${event.timestampMs}-${event.direction}`,
      ...event,
    }));
    for (const event of activeSystemEvents.value) {
      entries.push({ entryKind: "system" as const, ...event });
    }
    return entries.sort((a, b) => a.timestampMs - b.timestampMs);
  });

  const activeChartSeries = computed<ChartSeries>(
    () => chartSeriesByTab[activeTabId.value] ?? EMPTY_SERIES,
  );

  const activeUptime = computed<number | null>(() => {
    const tabId = activeTabId.value;
    if (!tabId) return null;
    const startedAt = startedAtByTab[tabId];
    // 活跃态：startedAtByTab 是后端本轮起点；重连累计已由 syncPrototypeFromEvent
    // 折算进原型 task.startedAt。此处保持本段时长口径，避免与折算双重累加。
    if (startedAt != null) {
      return Math.max(0, nowTick.value - startedAt);
    }
    const frozen = frozenUptimeByTab[tabId] ?? 0;
    return frozen > 0 ? frozen : null;
  });

  const activeConnCount = computed<number>(() => {
    const status = instances[activeTabId.value];
    if (!status) return 0;
    return Math.min(2, (status.platformConnected ? 1 : 0) + (status.terminalConnected ? 1 : 0));
  });

  const activeSendDraft = computed<SendDrafts>(
    () => sendDraftsByTab[activeTabId.value] ?? EMPTY_DRAFTS,
  );

  const runningTaskCount = computed<number>(
    () =>
      tabs.value.filter((tab) => {
        const state = instances[tab.tabId]?.state;
        return state != null && ACTIVE_STATES.has(state);
      }).length,
  );

  function pushError(code: number, message: string, instanceId = ""): void {
    errorSequence += 1;
    lastError.value = { code, message, instanceId, sequence: errorSequence };
  }

  function notifyDemo(text: string): void {
    demoNoticeSequence += 1;
    demoNotice.value = { text, sequence: demoNoticeSequence };
  }

  /** 清空全部任务级内存状态；演示切换与 hydrate 共用，避免残留 demo Map。 */
  function clearAllTaskState(): void {
    for (const key of Object.keys(instances)) delete instances[key];
    for (const key of Object.keys(dataByTab)) delete dataByTab[key];
    for (const key of Object.keys(messageCountsByTab)) delete messageCountsByTab[key];
    sendHistory.value = [];
    for (const key of Object.keys(limitExceeded)) delete limitExceeded[key];
    for (const key of Object.keys(systemEventsByTab)) delete systemEventsByTab[key];
    for (const key of Object.keys(chartSeriesByTab)) delete chartSeriesByTab[key];
    for (const key of Object.keys(startedAtByTab)) delete startedAtByTab[key];
    for (const key of Object.keys(frozenUptimeByTab)) delete frozenUptimeByTab[key];
    for (const key of Object.keys(accumulatedByTab)) delete accumulatedByTab[key];
    for (const key of Object.keys(runStartBarrierByTab)) delete runStartBarrierByTab[key];
    for (const key of Object.keys(sendDraftsByTab)) delete sendDraftsByTab[key];
    lastError.value = null;
    errorSequence = 0;
    systemEventSequence = 0;
    dataRevision.value = 0;
  }

  function captureRealState(): RealStateSnapshot {
    return {
      tabs: tabs.value.map(cloneTab),
      activeTabId: activeTabId.value,
      instances: clonePlain(instances),
      dataByTab: clonePlain(dataByTab),
      messageCountsByTab: clonePlain(messageCountsByTab),
      sendHistory: sendHistory.value.map((entry) => ({ ...entry })),
      limitExceeded: clonePlain(limitExceeded),
      systemEventsByTab: clonePlain(systemEventsByTab),
      chartSeriesByTab: clonePlain(chartSeriesByTab),
      startedAtByTab: clonePlain(startedAtByTab),
      frozenUptimeByTab: clonePlain(frozenUptimeByTab),
      accumulatedByTab: clonePlain(accumulatedByTab),
      sendDraftsByTab: clonePlain(sendDraftsByTab),
      lastError: lastError.value ? { ...lastError.value } : null,
      errorSequence,
      systemEventSequence,
      dataRevision: dataRevision.value,
    };
  }

  function replaceRecord<T>(target: Record<string, T>, source: Record<string, T>): void {
    for (const key of Object.keys(target)) delete target[key];
    Object.assign(target, clonePlain(source));
  }

  function restoreRealState(state: RealStateSnapshot): void {
    tabs.value = state.tabs.map(cloneTab);
    activeTabId.value = state.activeTabId;
    replaceRecord(instances, state.instances);
    replaceRecord(dataByTab, state.dataByTab);
    replaceRecord(messageCountsByTab, state.messageCountsByTab);
    sendHistory.value = state.sendHistory.map((entry) => ({ ...entry }));
    replaceRecord(limitExceeded, state.limitExceeded);
    replaceRecord(systemEventsByTab, state.systemEventsByTab);
    replaceRecord(chartSeriesByTab, state.chartSeriesByTab);
    replaceRecord(startedAtByTab, state.startedAtByTab);
    replaceRecord(frozenUptimeByTab, state.frozenUptimeByTab);
    replaceRecord(accumulatedByTab, state.accumulatedByTab ?? {});
    replaceRecord(sendDraftsByTab, state.sendDraftsByTab);
    lastError.value = state.lastError ? { ...state.lastError } : null;
    errorSequence = state.errorSequence;
    systemEventSequence = state.systemEventSequence;
    dataRevision.value = state.dataRevision;
  }

  function applyDemoFixture(fixture: ReturnType<typeof createDemoFixture>): void {
    tabs.value = fixture.tabs.map(cloneTab);
    activeTabId.value = fixture.activeTabId;
    replaceRecord(instances, fixture.instances);
    replaceRecord(dataByTab, fixture.dataByTab);
    for (const key of Object.keys(messageCountsByTab)) delete messageCountsByTab[key];
    for (const [tabId, events] of Object.entries(fixture.dataByTab)) {
      setMessageCountsFromEvents(tabId, events);
    }
    sendHistory.value = fixture.sendHistory.map((entry) => ({ ...entry }));
    replaceRecord(limitExceeded, {});
    replaceRecord(systemEventsByTab, fixture.systemEventsByTab);
    replaceRecord(chartSeriesByTab, fixture.chartSeriesByTab);
    replaceRecord(startedAtByTab, fixture.startedAtByTab);
    replaceRecord(frozenUptimeByTab, fixture.frozenUptimeByTab);
    replaceRecord(sendDraftsByTab, fixture.sendDraftsByTab);
    lastError.value = null;
    errorSequence = 0;
    systemEventSequence = 0;
    dataRevision.value = 0;
    activeView.value = "overview";
    overviewSubTab.value = "activity";
    taskFilter.value = "";
    dataSearch.value = "";
    unreadData.value = false;
    nowTick.value = Date.now();
  }

  /** 演示模式唯一的公开开关；关闭时以进入前的快照为准，不做合并。 */
  function setDemoMode(enabled: boolean): void {
    if (demoMode.value === enabled) return;
    if (enabled) {
      realSnapshot = captureRealState();
      clearAllTaskState();
      applyDemoFixture(createDemoFixture());
      demoMode.value = true;
      notifyDemo("已载入原型演示数据，所有操作仅影响当前会话。");
      return;
    }
    clearAllTaskState();
    if (realSnapshot) restoreRealState(realSnapshot);
    realSnapshot = null;
    demoMode.value = false;
    notifyDemo("已退出演示模式，开启前的真实数据已恢复。");
  }

  /** true 表示已被演示模式拦截，调用方应直接返回，不得再走 IPC。 */
  function demoGuard(action: string): boolean {
    if (!demoMode.value) return false;
    notifyDemo(`${action}已在演示模式本地模拟，未调用真实设备。`);
    return true;
  }

  /** 演示模式下的本地状态变更：复用真实的状态派生口径，但不触碰后端。 */
  function setDemoStatus(tabId: string, patch: Partial<InstanceStatus>): void {
    const current: InstanceStatus = instances[tabId] ?? {
      instanceId: tabId,
      state: "IDLE",
      platformConnected: false,
      terminalConnected: false,
      message: "已停止",
    };
    const next: InstanceStatus = { ...current, ...patch, instanceId: tabId };
    instances[tabId] = next;
    applyStatusForMetrics(tabId, next);
  }

  function addTab(mode: RelayMode = "TCP"): string {
    const tabId = newTabId();
    const tcpConfig = createTcpConfig(settings.forwardDefault, settings.autoReconnect);
    const udpConfig = createUdpConfig(settings.forwardDefault);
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
    ensureMessageCounts(tabId);
    activeTabId.value = tabId;
    if (demoMode.value) {
      instances[tabId] = {
        instanceId: tabId,
        state: "IDLE",
        platformConnected: false,
        terminalConnected: false,
        message: "演示模式 · 已停止",
      };
      notifyDemo("演示模式：已新建本地任务，未创建真实实例。");
    } else {
      void createInstance(tabId, mode);
    }
    return tabId;
  }

  function removeTab(tabId: string): void {
    const index = tabs.value.findIndex((tab) => tab.tabId === tabId);
    if (index < 0) return;
    tabs.value.splice(index, 1);
    delete dataByTab[tabId];
    delete messageCountsByTab[tabId];
    delete instances[tabId];
    delete limitExceeded[tabId];
    delete systemEventsByTab[tabId];
    delete chartSeriesByTab[tabId];
    delete startedAtByTab[tabId];
    delete frozenUptimeByTab[tabId];
    delete accumulatedByTab[tabId];
    delete sendDraftsByTab[tabId];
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
    if (!tab || tab.mode === mode) return;
    const state = instances[tabId]?.state;
    if (state != null && ACTIVE_STATES.has(state)) {
      pushError(4005, "运行中不允许切换协议，请先停止转发", tabId);
      return;
    }
    // 停止态切协议必须重建实例（同 tabId、新 mode），禁止只改前端字段。
    tab.mode = mode;
    dataByTab[tabId] = [];
    delete messageCountsByTab[tabId];
    delete systemEventsByTab[tabId];
    delete chartSeriesByTab[tabId];
    delete startedAtByTab[tabId];
    delete frozenUptimeByTab[tabId];
    delete instances[tabId];
    void disposeInstance(tabId).then(() => createInstance(tabId, mode));
  }

  function updateTcpConfig(tabId: string, patch: Partial<TcpConfig>): void {
    const tab = tabs.value.find((item) => item.tabId === tabId);
    if (tab) Object.assign(tab.tcpConfig, patch);
  }

  function updateUdpConfig(tabId: string, patch: Partial<UdpConfig>): void {
    const tab = tabs.value.find((item) => item.tabId === tabId);
    if (tab) Object.assign(tab.udpConfig, patch);
  }

  /**
   * 设置任务的报文解析协议。只改前端展示语义：不写入 tcp/udp 配置结构体，
   * 也不触发 IPC，后端与持久化配置格式保持不变。
   */
  function setTaskProtocol(tabId: string, protocol: ParseProtocol): void {
    const tab = tabs.value.find((item) => item.tabId === tabId);
    if (tab) tab.protocol = protocol;
  }

  function appendData(event: RelayDataEvent): void {
    const counts = ensureMessageCounts(event.instanceId);
    counts.bytes += event.payload.length;
    if (event.direction === "RR") {
      counts.rr += 1;
      counts.rrBytes += event.payload.length;
    } else {
      counts.lr += 1;
      counts.lrBytes += event.payload.length;
    }
    const list = dataByTab[event.instanceId] ?? (dataByTab[event.instanceId] = []);
    list.push(event);
    dataRevision.value += 1;
    // 新增副作用：1 秒桶 O(1) 聚合，不改变 dataRevision 的既有递增语义。
    upsertBucket(
      ensureSeries(event.instanceId),
      event.timestampMs,
      event.direction,
      event.payload.length,
    );
    if (activeView.value !== "data" && activeTabId.value === event.instanceId) {
      unreadData.value = true;
    }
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
    // 显示区、系统事件与图表同源清空；连接、运行起点、草稿、历史不受影响。
    if (systemEventsByTab[tabId]) systemEventsByTab[tabId] = [];
    delete chartSeriesByTab[tabId];
    dataRevision.value += 1;
  }

  /**
   * 转发从「停止」重新开启时重置本轮统计：报文、系统事件、计数、流量、图表桶与运行起点
   * 全部归零，从新一轮重新开始记录。必须在启动命令之前调用——这样新一轮启动/停止的
   * status 事件在干净状态上写入，不会被误清。连接状态、草稿与发送历史不受影响。
   */
  function resetForNewRun(tabId: string): void {
    if (!tabId) return;
    delete dataByTab[tabId];
    delete messageCountsByTab[tabId];
    delete systemEventsByTab[tabId];
    delete chartSeriesByTab[tabId];
    delete limitExceeded[tabId];
    startedAtByTab[tabId] = null;
    frozenUptimeByTab[tabId] = 0;
    accumulatedByTab[tabId] = 0;
    runStartBarrierByTab[tabId] = Date.now();
    dataRevision.value += 1;
  }

  function updateStatus(status: InstanceStatus): void {
    instances[status.instanceId] = status;
  }

  function markLimitExceeded(instanceId: string): void {
    limitExceeded[instanceId] = (limitExceeded[instanceId] ?? 0) + 1;
  }

  // ===== v2 新增 actions =====

  function setActiveView(view: MainView): void {
    activeView.value = view;
    if (view === "data") markDataRead();
  }

  function setOverviewSubTab(tab: OverviewSubTab): void {
    overviewSubTab.value = tab;
  }

  function toggleSidebar(): void {
    sidebarCollapsed.value = !sidebarCollapsed.value;
  }

  function setTaskFilter(value: string): void {
    taskFilter.value = value;
  }

  function setDataSearch(value: string): void {
    dataSearch.value = value;
  }

  function setSettingsSearch(value: string): void {
    settingsSearch.value = value;
  }

  function markDataRead(): void {
    unreadData.value = false;
  }

  function appendSystemEvent(event: SystemEvent): void {
    const list = systemEventsByTab[event.instanceId] ?? (systemEventsByTab[event.instanceId] = []);
    systemEventSequence += 1;
    list.push({
      ...event,
      id: event.id || `${event.instanceId}-${systemEventSequence}`,
    });
    dataRevision.value += 1;
  }

  /** 首次进入活动态记运行起点；停止/异常冻结时长，均只存在内存。 */
  function applyStatusForMetrics(tabId: string, status: InstanceStatus): void {
    if (!tabId) return;
    // 后端计时为准：每次 status 都带回 started_at_ms / accumulated_ms，
    // 前端刷新后据此还原，避免用 Date.now() 重置导致运行时间归零。
    const backendStarted = status.startedAtMs;
    // 后端累计时长（含此前各段运行）：自动重连后不重置，活跃态显示时叠加本段时长。
    // 事件推送的 status 不带该字段（undefined），此时保留上次从 list_instances 拿到的值，
    // 避免重连瞬间的 status 事件把累计值清成 0。
    const backendAccumulated = status.accumulatedMs;
    if (backendAccumulated != null && Number.isFinite(backendAccumulated)) {
      accumulatedByTab[tabId] = Math.max(0, backendAccumulated);
    }
    if (ACTIVE_STATES.has(status.state)) {
      const barrier = runStartBarrierByTab[tabId] ?? 0;
      if (backendStarted != null && Number.isFinite(backendStarted) && backendStarted >= barrier) {
        startedAtByTab[tabId] = backendStarted;
      } else if (startedAtByTab[tabId] == null) {
        // 后端无计时字段、或带回的是上一轮旧起点（早于 barrier）：用本轮新起点兜底。
        startedAtByTab[tabId] = barrier > 0 ? barrier : Date.now();
      }
      frozenUptimeByTab[tabId] = 0;
    } else if (status.state === "IDLE" || status.state === "ERROR") {
      const startedAt = startedAtByTab[tabId];
      const accumulated = accumulatedByTab[tabId] ?? 0;
      if (accumulated > 0) {
        frozenUptimeByTab[tabId] = accumulated;
      } else if (startedAt != null) {
        frozenUptimeByTab[tabId] = Math.max(0, Date.now() - startedAt);
      }
      startedAtByTab[tabId] = null;
    }
    sampleConnections();
  }

  /**
   * 刷新后把后端快照写入当前任务：替换语义 + 系统事件按 key 去重 + 桶缺失重放。
   * 只覆盖快照中存在的任务，demo 模式与非法 payload 一律静默跳过。
   */
  function applyRuntimeSnapshot(payload: RuntimeSnapshotPayload): void {
    if (demoMode.value) return;
    if (
      !payload ||
      typeof payload !== "object" ||
      !payload.instances ||
      typeof payload.instances !== "object"
    ) {
      return;
    }

    let changed = false;
    for (const tab of tabs.value) {
      const runtime = payload.instances[tab.tabId];
      if (!runtime || typeof runtime !== "object") continue;
      changed = true;
      const tabId = tab.tabId;

      const dataEvents = (Array.isArray(runtime.data_events) ? runtime.data_events : [])
        .filter((item) => item && (item.direction === "RR" || item.direction === "LR"))
        .map((item) => ({
          instanceId: tabId,
          direction: item.direction,
          timestampMs: finiteNumber(item.timestamp_ms),
          payload: hexToBytes(item.payload_hex),
          textPreview: "",
        }));
      dataByTab[tabId] = dataEvents;
      // 刷新恢复：优先用后端的全量累计计数（与事件列表长度解耦），
      // 旧后端无该字段时才退回按保留事件重建，避免总数卡在 10000。
      const totalRr = finiteNumber(runtime.total_rr);
      const totalLr = finiteNumber(runtime.total_lr);
      const totalBytes = finiteNumber(runtime.total_bytes);
      if (totalRr > 0 || totalLr > 0 || totalBytes > 0) {
        const counts = ensureMessageCounts(tabId);
        counts.rr = Math.max(counts.rr, totalRr);
        counts.lr = Math.max(counts.lr, totalLr);
        counts.bytes = Math.max(counts.bytes, totalBytes);
      } else {
        setMessageCountsFromEvents(tabId, dataEvents);
      }

      const systemEvents: SystemEvent[] = [];
      const seenKeys = new Set<string>();
      for (const item of Array.isArray(runtime.system_events) ? runtime.system_events : []) {
        const event = mapRuntimeSystemEvent({ ...item, instance_id: tabId });
        const key = systemEventKey(event.instanceId, event.kind, event.timestampMs, event.label);
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        systemEvents.push(event);
      }
      // 快照拉取之后可能已有实时事件到达：保留快照中没有的去重键。
      for (const event of systemEventsByTab[tabId] ?? []) {
        const key = systemEventKey(event.instanceId, event.kind, event.timestampMs, event.label);
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        systemEvents.push(event);
      }
      systemEvents.sort((left, right) => left.timestampMs - right.timestampMs);
      systemEventsByTab[tabId] = systemEvents;

      const series = createChartSeries();
      const buckets = Array.isArray(runtime.chart_buckets) ? runtime.chart_buckets : [];
      if (buckets.length > 0) {
        series.buckets = buckets
          .slice(-30)
          .map((bucket) => ({
            bucketStartMs: finiteNumber(bucket?.bucket_start_ms),
            rr: Math.max(0, finiteNumber(bucket?.rr)),
            lr: Math.max(0, finiteNumber(bucket?.lr)),
            rrBytes: Math.max(0, finiteNumber(bucket?.rr_bytes)),
            lrBytes: Math.max(0, finiteNumber(bucket?.lr_bytes)),
            connections: Math.max(0, Math.min(2, finiteNumber(bucket?.connections))),
            hasConnectionSample: bucket?.has_connection_sample === true,
          }))
          .sort((left, right) => left.bucketStartMs - right.bucketStartMs);
      } else {
        // 兜底：旧快照没有桶时，用数据事件经既有 upsertBucket 重放。
        for (const event of dataEvents) {
          upsertBucket(series, event.timestampMs, event.direction, event.payload.length);
        }
      }
      series.lastConnectionSampleMs = Math.max(0, finiteNumber(runtime.last_connection_sample_ms));
      chartSeriesByTab[tabId] = series;

      const lastStatus = runtime.last_status;
      if (lastStatus && typeof lastStatus.instance_id === "string") {
        const status = mapInstanceStatus({
          ...lastStatus,
          instance_id: tabId,
          terminal_listening: !!lastStatus.terminal_listening,
        });
        instances[tabId] = status;
        const startedAt =
          typeof runtime.started_at_ms === "number" && Number.isFinite(runtime.started_at_ms)
            ? runtime.started_at_ms
            : null;
        const accumulated = Math.max(0, finiteNumber(runtime.accumulated_ms));
        const barrier = runStartBarrierByTab[tabId] ?? 0;
        if (ACTIVE_STATES.has(status.state) && startedAt != null && startedAt >= barrier) {
          startedAtByTab[tabId] = startedAt;
          frozenUptimeByTab[tabId] = 0;
        } else if (ACTIVE_STATES.has(status.state) && barrier > 0) {
          // 快照带上一轮旧起点：保持本轮 barrier，不让运行时间倒退。
          startedAtByTab[tabId] = barrier;
          frozenUptimeByTab[tabId] = 0;
        } else if (ACTIVE_STATES.has(status.state) && accumulated > 0) {
          // 活跃但只保存了累计时长：合成起点，避免随后 applyStatusForMetrics 把它清零。
          startedAtByTab[tabId] = Date.now() - accumulated;
          frozenUptimeByTab[tabId] = 0;
        } else {
          startedAtByTab[tabId] = null;
          frozenUptimeByTab[tabId] = accumulated;
        }
      }
    }
    if (changed) dataRevision.value += 1;
  }

  /**
   * 转发期间由唯一 1s 时钟驱动的主动状态拉取。
   * 与 relay://status 事件共用映射和指标派生口径；不追加系统事件、不写 lastError，
   * IPC 失败静默降级，避免后端暂不可用时每秒弹出错误提示。
   */
  async function refreshInstanceStatuses(): Promise<boolean> {
    if (demoMode.value || statusRefreshInFlight) return false;
    statusRefreshInFlight = true;
    try {
      const response = await invokeCommand<InstanceStatusPayload[]>("list_instances", {});
      if (response.code !== 0 || !Array.isArray(response.data)) return false;
      for (const payload of response.data) {
        if (!payload || typeof payload.instance_id !== "string") continue;
        const status = mapInstanceStatus(payload);
        updateStatus(status);
        applyStatusForMetrics(status.instanceId, status);
      }
      return true;
    } catch (error) {
      console.warn("[usopp] 拉取实例状态失败（已静默降级）:", error);
      return false;
    } finally {
      statusRefreshInFlight = false;
    }
  }

  /**
   * 对已有连接态按整秒桶采样一次：同一桶内的高频 status 事件只采一次，
   * 跨入新桶的第一时刻立即采样。
   *
   * 旧实现用「距上次采样 ≥1000ms」节流，而唯一 1s 时钟存在毫秒抖动，某些 tick
   * 会落在 1000ms 之内被跳过；若恰好跨入新秒桶，该桶只剩 pruneBuckets 补的 0 值，
   * 活动连接数便在真实值与 0 之间波动。改为按桶边界判定后，采样与桶推进严格对齐。
   */
  function sampleConnections(): void {
    if (demoMode.value) return;
    const now = Date.now();
    const currentBucket = bucketStartOf(now);
    for (const [tabId, status] of Object.entries(instances)) {
      const series = ensureSeries(tabId);
      if (
        series.lastConnectionSampleMs > 0 &&
        bucketStartOf(series.lastConnectionSampleMs) >= currentBucket
      ) {
        continue;
      }
      series.lastConnectionSampleMs = now;
      const connections = (status.platformConnected ? 1 : 0) + (status.terminalConnected ? 1 : 0);
      upsertConnectionBucket(series, now, connections);
    }
  }

  /** 内存曲线点数：沿用原型 14 点滑窗，只写内存派生字段，不进 snapshot()。 */
  const MAX_MEMORY_SAMPLES = 14;
  /** 内存采样在途标记：唯一 1s 时钟在 IPC 慢时不叠加请求。 */
  let memorySampleInFlight = false;

  /**
   * 每秒采样进程内存（MB）：真实模式调用后端命令 get_memory_usage（入参固定为空），
   * 结果写入当前任务的 chartSeries.memorySamples；demo 模式零调用。
   * 命令失败 / 非有限值静默降级，保持空态，绝不编造数据。
   */
  async function sampleMemory(): Promise<void> {
    const tabId = activeTabId.value;
    if (demoMode.value || !tabId || memorySampleInFlight) return;
    memorySampleInFlight = true;
    try {
      const response = await invokeCommand<number>("get_memory_usage", {});
      if (response.code !== 0) return;
      const value = response.data;
      if (typeof value !== "number" || !Number.isFinite(value)) return;
      // await 期间用户可能切入演示模式：此时丢弃采样，避免污染演示曲线。
      if (demoMode.value) return;
      const series = ensureSeries(tabId);
      const samples = series.memorySamples ?? [];
      samples.push(Math.max(0, value));
      if (samples.length > MAX_MEMORY_SAMPLES) {
        samples.splice(0, samples.length - MAX_MEMORY_SAMPLES);
      }
      series.memorySamples = samples;
    } catch (error) {
      // invokeCommand 内部已吞掉 IPC 异常；这里只兜底意外错误，不打扰用户。
      console.warn("[usopp] 内存采样失败（已静默降级）:", error);
    } finally {
      memorySampleInFlight = false;
    }
  }

  /** 1s 时钟：推进实时派生值并裁剪桶序列到最近 30 个。 */
  function tickCharts(): void {
    nowTick.value = Date.now();
    // 演示曲线是固定 fixture，不能被真实时钟追加空桶或裁剪。
    if (demoMode.value) return;
    for (const series of Object.values(chartSeriesByTab)) {
      pruneBuckets(series, nowTick.value);
    }
  }

  function updateDraft(
    tabId: string,
    target: SendTargetKey,
    patch: Partial<SendTargetDraft>,
  ): void {
    const draft = ensureDrafts(tabId);
    if (target !== "platform" && target !== "terminal") return;
    Object.assign(draft[target], patch);
  }

  function setScratch(tabId: string, text: string): void {
    ensureDrafts(tabId).scratch = text;
  }

  async function clearSendHistoryForTab(tabId: string): Promise<boolean> {
    sendHistory.value = sendHistory.value.filter((entry) => entry.instanceId !== tabId);
    return savePersistedConfig();
  }

  /** P1 设置入口：只有能真实生效并落盘时才会展示。 */
  async function clearAllSendHistory(): Promise<boolean> {
    sendHistory.value = [];
    return savePersistedConfig();
  }

  /** P1 设置入口：清所有任务的数据区，不影响连接/草稿/历史。 */
  function clearAllData(): void {
    for (const key of Object.keys(dataByTab)) dataByTab[key] = [];
    for (const key of Object.keys(limitExceeded)) delete limitExceeded[key];
    for (const key of Object.keys(systemEventsByTab)) systemEventsByTab[key] = [];
    for (const key of Object.keys(chartSeriesByTab)) delete chartSeriesByTab[key];
    dataRevision.value += 1;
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
    // hydrate（启动/恢复配置）强制退出演示模式，并丢弃任何真实状态快照。
    demoMode.value = false;
    realSnapshot = null;
    clearAllTaskState();
    tabs.value = (config.tabs ?? []).map(cloneTab);
    activeTabId.value = config.activeTabId || tabs.value[0]?.tabId || "";
    sendHistory.value = (config.sendHistory ?? []).map((entry) => ({ ...entry }));
    if (sendHistory.value.length > MAX_SEND_HISTORY) {
      sendHistory.value = sendHistory.value.slice(-MAX_SEND_HISTORY);
    }
    settings.hydrate(config.global);
    // hydrate 只在启动期调用：所有新增内存状态回到初始值，快照字段保持不变。
    activeView.value = "overview";
    overviewSubTab.value = "activity";
    sidebarCollapsed.value = false;
    taskFilter.value = "";
    dataSearch.value = "";
    settingsSearch.value = "";
    settingsOpen.value = false;
    helpOpen.value = false;
    // 预览态初始化：原型真正读取的是 appSettings.showSystemEvents（由 bridge 镜像落盘），
    // 这里仅让非原型的 Vue 预览拿到与持久设置一致的初值，不再无条件写死 true。
    showSystemEvents.value = settings.snapshot().showSystemEvents;
    collapsedGroups.value = [];
    unreadData.value = false;
    nowTick.value = Date.now();
    for (const tab of tabs.value) {
      dataByTab[tab.tabId] = [];
      ensureMessageCounts(tab.tabId);
    }
  }

  async function createInstance(tabId: string, mode: RelayMode): Promise<string | null> {
    if (demoGuard("创建实例")) {
      instances[tabId] = {
        instanceId: tabId,
        state: "IDLE",
        platformConnected: false,
        terminalConnected: false,
        message: `演示模式 · ${mode} 未连接`,
      };
      return tabId;
    }
    // Tauri v2 命令参数默认 camelCase（Rust tab_id -> JS tabId）；事件 payload 才是 snake_case。
    const response = await invokeCommand<string>("create_instance", { tabId, mode });
    if (response.code !== 0) pushError(response.code, response.message, tabId);
    return response.data;
  }

  async function disposeInstance(tabId: string): Promise<void> {
    if (demoGuard("释放实例")) {
      delete instances[tabId];
      return;
    }
    const response = await invokeCommand<void>("dispose_instance", { instanceId: tabId });
    if (response.code !== 0) pushError(response.code, response.message, tabId);
  }

  async function loadPersistedConfig(): Promise<void> {
    if (demoMode.value) {
      notifyDemo("演示模式：不读取本机配置，当前显示原型示例数据。");
      return;
    }
    const response = await invokeCommand<PersistedConfig>("load_config");
    if (response.code === 0 && response.data) {
      hydrate(response.data);
    } else if (response.code !== 0) {
      pushError(response.code, response.message);
    }
  }

  async function savePersistedConfig(): Promise<boolean> {
    if (demoGuard("保存参数")) return true;
    const response = await invokeCommand<void>("save_config", { cfg: snapshot() });
    if (response.code !== 0) {
      pushError(response.code, response.message);
      return false;
    }
    return true;
  }

  async function startTcp(tabId: string, cfg: TcpConfig): Promise<boolean> {
    updateTcpConfig(tabId, cfg);
    if (demoGuard("连接服务器")) {
      setDemoStatus(tabId, {
        state: "CONNECTED",
        platformConnected: true,
        message: "演示模式 · 平台已连接",
      });
      return true;
    }
    const response = await invokeCommand<void>("tcp_connect", { instanceId: tabId, cfg });
    if (response.code !== 0) pushError(response.code, response.message, tabId);
    return response.code === 0;
  }

  async function stopTcp(tabId: string): Promise<boolean> {
    if (demoGuard("断开服务器")) {
      setDemoStatus(tabId, {
        state: "IDLE",
        platformConnected: false,
        terminalConnected: false,
        message: "演示模式 · 已断开",
      });
      return true;
    }
    const response = await invokeCommand<void>("tcp_disconnect", { instanceId: tabId });
    if (response.code !== 0) pushError(response.code, response.message, tabId);
    return response.code === 0;
  }

  async function startListen(tabId: string, port: number): Promise<boolean> {
    if (demoGuard("开始监听")) {
      setDemoStatus(tabId, {
        state: "LISTENING",
        platformConnected: true,
        terminalConnected: true,
        message: `演示模式 · 监听 :${port} 且终端已接入`,
      });
      return true;
    }
    const response = await invokeCommand<void>("tcp_listen", { instanceId: tabId, port });
    if (response.code !== 0) pushError(response.code, response.message, tabId);
    return response.code === 0;
  }

  async function stopListen(tabId: string): Promise<boolean> {
    if (demoGuard("停止监听")) {
      setDemoStatus(tabId, {
        state: instances[tabId]?.platformConnected ? "CONNECTED" : "IDLE",
        terminalConnected: false,
        message: "演示模式 · 监听已停止",
      });
      return true;
    }
    const response = await invokeCommand<void>("tcp_stop_listen", { instanceId: tabId });
    if (response.code !== 0) pushError(response.code, response.message, tabId);
    return response.code === 0;
  }

  async function startUdp(tabId: string, cfg: UdpConfig): Promise<boolean> {
    updateUdpConfig(tabId, cfg);
    if (demoGuard("开启 UDP")) {
      setDemoStatus(tabId, {
        state: "RUNNING",
        platformConnected: true,
        terminalConnected: true,
        terminalListening: true,
        message: "演示模式 · UDP 已启动",
      });
      return true;
    }
    const response = await invokeCommand<void>("udp_start", { instanceId: tabId, cfg });
    if (response.code !== 0) pushError(response.code, response.message, tabId);
    return response.code === 0;
  }

  async function stopUdp(tabId: string): Promise<boolean> {
    if (demoGuard("关闭 UDP")) {
      setDemoStatus(tabId, {
        state: "IDLE",
        platformConnected: false,
        terminalConnected: false,
        terminalListening: false,
        message: "演示模式 · UDP 已关闭",
      });
      return true;
    }
    const response = await invokeCommand<void>("udp_stop", { instanceId: tabId });
    if (response.code !== 0) pushError(response.code, response.message, tabId);
    return response.code === 0;
  }

  async function setForward(tabId: string, enabled: boolean): Promise<void> {
    if (demoGuard("切换转发")) return;
    const response = await invokeCommand<void>("set_forward", {
      instanceId: tabId,
      enabled,
    });
    if (response.code !== 0) pushError(response.code, response.message, tabId);
  }

  /** 概览启停总控与快捷键共用的真实命令入口（TCP 同时处理连接与监听）。 */
  async function toggleActiveRun(): Promise<boolean> {
    const tab = activeTab.value;
    if (!tab) return false;
    if (demoMode.value) {
      const current = instances[tab.tabId];
      const running = current != null && ACTIVE_STATES.has(current.state);
      notifyDemo(running ? "演示模式：已停止当前任务转发。" : "演示模式：已启动当前任务转发。");
      setDemoStatus(tab.tabId, {
        state: running ? "IDLE" : "RUNNING",
        platformConnected: !running,
        terminalConnected: !running,
        terminalListening: !running,
        message: running ? "演示模式 · 已停止" : "演示模式 · 双向透传中",
      });
      return true;
    }
    const status = instances[tab.tabId];
    if (tab.mode === "TCP") {
      // 平台连接与本地监听彼此独立：两端都开才算已启动转发，启动时只补齐缺的一端。
      const platformOn = status?.platformConnected === true;
      const listeningOn =
        status?.terminalListening ?? (status?.state === "LISTENING" || status?.state === "RUNNING");
      if (platformOn && listeningOn) {
        const stoppedListen = await stopListen(tab.tabId);
        const stoppedTcp = await stopTcp(tab.tabId);
        return stoppedListen && stoppedTcp;
      }
      const connected = platformOn ? true : await startTcp(tab.tabId, { ...tab.tcpConfig });
      const listening = listeningOn
        ? true
        : await startListen(tab.tabId, tab.tcpConfig.localListenPort);
      return connected && listening;
    }
    const running = status != null && ACTIVE_STATES.has(status.state);
    if (running) return stopUdp(tab.tabId);
    return startUdp(tab.tabId, { ...tab.udpConfig });
  }

  /**
   * 按编码转换手动发送输入；解析失败只写 lastError，绝不落历史或发命令。
   * encoding 省略时走 ASCII，保持历史调用方行为不变。
   */
  async function sendToPlatform(
    tabId: string,
    text: string,
    encoding: SendEncoding = "ascii",
  ): Promise<boolean> {
    const decoded = encodeSendPayload(text, encoding);
    if (!decoded.ok) {
      pushError(4006, decoded.error, tabId);
      return false;
    }
    const bytes = decoded.bytes;
    // 历史统一存十六进制字节，便于协议调试；ASCII/HEX 两种模式显示口径一致。
    const content = formatHex(bytes);
    if (demoGuard("发送至平台")) {
      appendSendHistory({
        instanceId: tabId,
        target: "platform",
        content,
        timestampMs: Date.now(),
      });
      appendData({
        instanceId: tabId,
        direction: "LR",
        timestampMs: Date.now(),
        payload: bytes,
        textPreview: "",
      });
      return true;
    }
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
      content,
      timestampMs: Date.now(),
    });
    return true;
  }

  async function sendToTerminal(
    tabId: string,
    text: string,
    encoding: SendEncoding = "ascii",
  ): Promise<boolean> {
    const decoded = encodeSendPayload(text, encoding);
    if (!decoded.ok) {
      pushError(4006, decoded.error, tabId);
      return false;
    }
    const bytes = decoded.bytes;
    const content = formatHex(bytes);
    if (demoGuard("发送至终端")) {
      appendSendHistory({
        instanceId: tabId,
        target: "terminal",
        content,
        timestampMs: Date.now(),
      });
      appendData({
        instanceId: tabId,
        direction: "RR",
        timestampMs: Date.now(),
        payload: bytes,
        textPreview: "",
      });
      return true;
    }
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
      content,
      timestampMs: Date.now(),
    });
    return true;
  }

  async function exportLog(tabId: string, content: string): Promise<ExportLogResult> {
    if (demoGuard("导出日志")) {
      return { path: "演示模式 · 日志未写入磁盘", cancelled: false };
    }
    const response = await invokeCommand<string>("export_log", {
      instanceId: tabId,
      content,
    });
    // 用户取消系统保存对话框是正常交互，不写 lastError、不触发产品错误提示。
    if (response.code === EXPORT_CANCELLED_CODE) {
      return { path: null, cancelled: true };
    }
    if (response.code !== 0) {
      pushError(response.code, response.message, tabId);
      return { path: null, cancelled: false };
    }
    return { path: response.data, cancelled: false };
  }

  /**
   * 把指定任务保存为 JSON 文件：弹出系统保存对话框，由用户决定目录与文件名。
   * 取消与真实失败分开返回，调用方据此选择提示文案，不误报「操作失败」。
   */
  async function exportTaskConfigFile(tabId: string): Promise<ExportLogResult> {
    if (demoGuard("导出任务配置")) {
      return { path: "演示模式 · 任务配置未写入磁盘", cancelled: false };
    }
    const tab = tabs.value.find((item) => item.tabId === tabId);
    if (!tab) {
      pushError(4005, "任务不存在，无法导出配置", tabId);
      return { path: null, cancelled: false };
    }
    const content = JSON.stringify({ version: 1, task: cloneTab(tab) }, null, 2);
    const response = await invokeCommand<string>("export_task_config", {
      tabId,
      fileName: taskConfigFileName(tab.title),
      content,
    });
    // 用户取消系统保存对话框是正常交互，不写 lastError、不触发产品错误提示。
    if (response.code === EXPORT_CANCELLED_CODE) {
      return { path: null, cancelled: true };
    }
    if (response.code !== 0) {
      pushError(response.code, response.message, tabId);
      return { path: null, cancelled: false };
    }
    return { path: response.data, cancelled: false };
  }

  return {
    tabs,
    activeTabId,
    instances,
    dataByTab,
    messageCountsByTab,
    sendHistory,
    lastError,
    limitExceeded,
    dataRevision,
    activeTab,
    activeInstanceId,
    activeStatus,
    activeData,
    activeMessageCounts,
    activeTotalBytes,
    sendAreaVisible,
    sendHistoryForActive,
    // 会话级（内存）
    activeView,
    overviewSubTab,
    sidebarCollapsed,
    taskFilter,
    dataSearch,
    settingsSearch,
    settingsOpen,
    helpOpen,
    showSystemEvents,
    collapsedGroups,
    unreadData,
    nowTick,
    demoMode,
    demoNotice,
    // 任务级（内存）
    systemEventsByTab,
    chartSeriesByTab,
    startedAtByTab,
    frozenUptimeByTab,
    accumulatedByTab,
    sendDraftsByTab,
    // 新增派生值
    activeSystemEvents,
    activeTimeline,
    activeChartSeries,
    activeUptime,
    activeConnCount,
    activeSendDraft,
    runningTaskCount,
    pushError,
    addTab,
    removeTab,
    switchTab,
    renameTab,
    setMode,
    updateTcpConfig,
    updateUdpConfig,
    setTaskProtocol,
    appendData,
    appendSendHistory,
    clearData,
    resetForNewRun,
    updateStatus,
    markLimitExceeded,
    refreshInstanceStatuses,
    // 新增 actions
    setActiveView,
    setOverviewSubTab,
    toggleSidebar,
    setTaskFilter,
    setDataSearch,
    setSettingsSearch,
    markDataRead,
    setDemoMode,
    appendSystemEvent,
    applyStatusForMetrics,
    applyRuntimeSnapshot,
    sampleConnections,
    sampleMemory,
    tickCharts,
    updateDraft,
    setScratch,
    clearSendHistoryForTab,
    clearAllSendHistory,
    clearAllData,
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
    toggleActiveRun,
    sendToPlatform,
    sendToTerminal,
    exportLog,
    exportTaskConfigFile,
  };
});
