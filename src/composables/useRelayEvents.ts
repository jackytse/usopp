import { onMounted, onUnmounted } from "vue";
import { listen } from "@tauri-apps/api/event";

import { useAppState } from "@/stores/appState";
import {
  mapDataEvent,
  mapInstanceStatus,
  RELAY_EVENTS,
  type InstanceStatusPayload,
  type RelayDataEventPayload,
  type RelayErrorPayload,
} from "@/types/events";
import type { SystemEventTone, SystemEventKind } from "@/types/views";

/** 全应用唯一监听入口；组件内部禁止直接调用 listen()。 */
export function useRelayEvents(): void {
  const appState = useAppState();
  const unlisteners: Array<() => void> = [];
  let clockId = 0;
  /** dedupe key → 最近一次追加时间（毫秒），status 用 Infinity 表示持续抑制。 */
  const lastEventAt = new Map<string, number>();

  function dedupe(key: string, windowMs: number | null): boolean {
    const previous = lastEventAt.get(key);
    const now = Date.now();
    if (previous != null) {
      if (windowMs == null || now - previous < windowMs) return false;
    }
    lastEventAt.set(key, now);
    return true;
  }

  /** 地址只取当前任务真实配置；取不到就显示 —，不编造连接成功。 */
  function addressFor(tabId: string, message: string): string {
    const tab = appState.tabs.find((item) => item.tabId === tabId);
    if (!tab) return "—";
    const mentionsTerminal = /终端|本地|监听|端口/.test(message);
    if (tab.mode === "TCP") {
      const cfg = tab.tcpConfig;
      if (mentionsTerminal) return cfg.localListenPort ? `:${cfg.localListenPort}` : "—";
      return cfg.platformIp ? `${cfg.platformIp}:${cfg.platformPort || "—"}` : "—";
    }
    const cfg = tab.udpConfig;
    if (mentionsTerminal) {
      return cfg.terminalIp ? `${cfg.terminalIp}:${cfg.terminalPort || "—"}` : "—";
    }
    return cfg.platformIp ? `${cfg.platformIp}:${cfg.platformPort || "—"}` : "—";
  }

  function toneFor(state: string, message: string): SystemEventTone {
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

  function appendDerivedEvent(
    tabId: string,
    kind: SystemEventKind,
    message: string,
    state: string,
  ): void {
    const label = message.trim() || state || "状态更新";
    appState.appendSystemEvent({
      id: "", // store 会补 `${tabId}-${seq}`
      instanceId: tabId,
      timestampMs: Date.now(),
      kind,
      label,
      address: addressFor(tabId, message),
      result: resultFor(state, message),
      tone: toneFor(state, message),
    });
  }

  async function register(): Promise<void> {
    try {
      unlisteners.push(
        await listen<RelayDataEventPayload | RelayDataEventPayload[]>(
          RELAY_EVENTS.DATA,
          (event) => {
            if (appState.demoMode) return;
            // 后端按 32ms / 200 条批量推送；兼容单条 payload。
            const payloads = Array.isArray(event.payload) ? event.payload : [event.payload];
            for (const payload of payloads) {
              appState.appendData(mapDataEvent(payload));
            }
          },
        ),
        await listen<InstanceStatusPayload>(RELAY_EVENTS.STATUS, (event) => {
          if (appState.demoMode) return;
          const payload = event.payload;
          const status = mapInstanceStatus(payload);
          appState.updateStatus(status);
          appState.applyStatusForMetrics(status.instanceId, status);
          // 同一 state+message 持续重复只更新灯/连接采样，不追加事件。
          if (dedupe(`${status.instanceId}|status|${status.state}|${status.message}`, null)) {
            appendDerivedEvent(status.instanceId, "status", status.message, status.state);
          }
        }),
        await listen<RelayErrorPayload>(RELAY_EVENTS.ERROR, (event) => {
          if (appState.demoMode) return;
          const payload = event.payload;
          appState.pushError(payload.code, payload.message, payload.instance_id);
          if (payload.code === 4007) appState.markLimitExceeded(payload.instance_id);
          if (dedupe(`${payload.instance_id}|error|${payload.message}`, 1000)) {
            const state = appState.instances[payload.instance_id]?.state ?? "ERROR";
            appendDerivedEvent(payload.instance_id, "error", payload.message, state);
          }
        }),
      );
    } catch (error) {
      console.warn("[usopp] 事件监听注册失败（浏览器预览环境可忽略）:", error);
    }
  }

  onMounted(() => {
    void register();
    // 全应用唯一的数据刷新 1s 时钟：禁止新增第二个定时器/组件内轮询。
    // 连接采样 + 桶裁剪 + 运行时间刷新；onUnmounted 必须清理。
    clockId = window.setInterval(() => {
      appState.sampleConnections();
      appState.tickCharts();
      // 转发期间主动向后端拉取状态：时钟常驻，拉取由 action 内置 in-flight/静默降级。
      if (!appState.demoMode && appState.runningTaskCount > 0) {
        void appState.refreshInstanceStatuses();
      }
      // 已关闭任务的 dedupe key 不再需要，避免长时间运行后无限增长。
      for (const key of lastEventAt.keys()) {
        const tabId = key.split("|", 1)[0] ?? "";
        if (!appState.tabs.some((tab) => tab.tabId === tabId)) lastEventAt.delete(key);
      }
    }, 1000);
  });

  onUnmounted(() => {
    for (const unlisten of unlisteners) unlisten();
    unlisteners.length = 0;
    if (clockId !== 0) window.clearInterval(clockId);
    clockId = 0;
  });
}
