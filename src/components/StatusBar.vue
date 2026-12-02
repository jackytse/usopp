<script setup lang="ts">
import { computed } from "vue";
import { useAppState } from "@/stores/appState";

const appState = useAppState();
const status = computed(() => appState.activeStatus);

/** 状态语义色映射（仅用于展示）。 */
function statusTone(): "success" | "warning" | "neutral" {
  if (!status.value) return "neutral";
  if (status.value.state === "TIMEOUT" || status.value.state === "ERROR") return "warning";
  if (["CONNECTED", "LISTENING", "RUNNING"].includes(status.value.state)) return "success";
  return "neutral";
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
  <footer
    class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-muted bg-elevated px-3 py-2"
  >
    <UBadge
      :color="statusTone()"
      variant="subtle"
      size="sm"
      icon="i-lucide-circle-dot"
      class="max-w-full"
    >
      <span class="truncate">{{ statusText }}</span>
    </UBadge>
    <div class="ms-auto flex items-center gap-2">
      <UBadge variant="outline" color="neutral" size="sm">
        平台
        <span :class="status?.platformConnected ? 'text-success' : 'text-muted'">
          {{ status?.platformConnected ? "已连接" : "未连接" }}
        </span>
      </UBadge>
      <UBadge variant="outline" color="neutral" size="sm">
        终端
        <span :class="status?.terminalConnected ? 'text-success' : 'text-muted'">
          {{ status?.terminalConnected ? "已连接" : "未连接" }}
        </span>
      </UBadge>
    </div>
  </footer>
</template>
