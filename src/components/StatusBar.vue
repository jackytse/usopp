<script setup lang="ts">
import { computed } from "vue";
import { useAppState } from "@/stores/appState";

const appState = useAppState();
const status = computed(() => appState.activeStatus);

function dotClass(): string {
  if (!status.value) return "status-dot--idle";
  if (status.value.state === "TIMEOUT" || status.value.state === "ERROR")
    return "status-dot--warning";
  if (["CONNECTED", "LISTENING", "RUNNING"].includes(status.value.state))
    return "status-dot--running";
  return "status-dot--idle";
}

const statusText = computed(() => {
  if (!status.value) return "未初始化";
  const stateText: Record<string, string> = {
    IDLE: "已停止",
    CONNECTING: "连接中",
    CONNECTED: "平台已连接",
    LISTENING: "监听中",
    RUNNING: "双向透传中",
    ERROR: "连接异常",
    TIMEOUT: "连接态超时",
  };
  return `${stateText[status.value.state] ?? status.value.state} · ${status.value.message}`;
});
</script>

<template>
  <footer class="flex items-center gap-2 border-t border-slate-300 bg-white px-3 py-1.5 text-xs">
    <span class="status-dot" :class="dotClass()" />
    <span :class="status?.state === 'TIMEOUT' ? 'text-yellow-700' : 'text-slate-600'">{{
      statusText
    }}</span>
    <span class="ml-auto text-[11px] text-slate-400">
      平台 {{ status?.platformConnected ? "已连接" : "未连接" }} · 终端
      {{ status?.terminalConnected ? "已连接" : "未连接" }}
    </span>
  </footer>
</template>
