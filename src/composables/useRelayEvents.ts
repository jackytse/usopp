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
  type TimeoutEventPayload,
} from "@/types/events";

/** 全应用唯一监听入口；组件内部禁止直接调用 listen()。 */
export function useRelayEvents(): void {
  const appState = useAppState();
  const unlisteners: Array<() => void> = [];

  async function register(): Promise<void> {
    try {
      unlisteners.push(
        await listen<RelayDataEventPayload | RelayDataEventPayload[]>(
          RELAY_EVENTS.DATA,
          (event) => {
            // 后端按 32ms / 200 条批量推送；兼容单条 payload。
            const payloads = Array.isArray(event.payload) ? event.payload : [event.payload];
            for (const payload of payloads) {
              appState.appendData(mapDataEvent(payload));
            }
          },
        ),
        await listen<InstanceStatusPayload>(RELAY_EVENTS.STATUS, (event) => {
          appState.updateStatus(mapInstanceStatus(event.payload));
        }),
        await listen<RelayErrorPayload>(RELAY_EVENTS.ERROR, (event) => {
          const payload = event.payload;
          appState.pushError(payload.code, payload.message, payload.instance_id);
          if (payload.code === 4007) appState.markLimitExceeded(payload.instance_id);
        }),
        await listen<TimeoutEventPayload>(RELAY_EVENTS.TIMEOUT, (event) => {
          appState.handleTimeout(event.payload);
        }),
      );
    } catch (error) {
      console.warn("[usopp] 事件监听注册失败（浏览器预览环境可忽略）:", error);
    }
  }

  onMounted(() => {
    void register();
  });

  onUnmounted(() => {
    for (const unlisten of unlisteners) unlisten();
    unlisteners.length = 0;
  });
}
