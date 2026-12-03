<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useAppState } from "@/stores/appState";
import { formatTimestamp } from "@/utils/format";

const appState = useAppState();
const status = computed(() => appState.activeStatus);
const clock = ref("");
let clockId = 0;

function tickClock(): void {
  clock.value = formatTimestamp(Date.now()).slice(11, 19);
}

onMounted(() => {
  tickClock();
  clockId = window.setInterval(tickClock, 1000);
});

onBeforeUnmount(() => {
  if (clockId !== 0) window.clearInterval(clockId);
  clockId = 0;
});

function statusTone(): "success" | "warning" | "neutral" {
  if (!status.value) return "neutral";
  if (status.value.state === "ERROR") return "warning";
  if (["CONNECTED", "LISTENING", "RUNNING"].includes(status.value.state)) return "success";
  return "neutral";
}

const statusDotTone = computed<string>(() => {
  const tone = statusTone();
  if (tone === "success") return "bg-success shadow-[0_0_0_3px_var(--color-success-soft)]";
  if (tone === "warning") return "bg-warning shadow-[0_0_0_3px_#fffbeb]";
  return "bg-border-accented";
});

const statusText = computed<string>(() => {
  if (!status.value) return "未初始化 · 等待任务连接态";
  // 演示模式的 fixture 文案本身就是完整的原型状态句，不再叠加状态前缀。
  if (appState.demoMode && status.value.message) return status.value.message;
  const stateText: Record<string, string> = {
    IDLE: "已停止",
    CONNECTING: "连接中",
    CONNECTED: "平台已连接",
    LISTENING: "监听中",
    RUNNING: "双向透传中",
    ERROR: "连接异常",
  };
  const prefix = stateText[status.value.state] ?? status.value.state;
  return status.value.message ? `${prefix} · ${status.value.message}` : prefix;
});
</script>

<template>
  <footer
    class="flex h-8 shrink-0 items-center gap-3 border-t border-[#e2e8f0] bg-[#f8fafc] px-4 text-[11.5px] text-muted compact-statusbar"
  >
    <span class="size-1.5 shrink-0 rounded-full" :class="statusDotTone" aria-hidden="true" />
    <span class="min-w-0 flex-1 truncate">{{ statusText }}</span>
    <span
      class="hidden shrink-0 rounded-full border border-default bg-default px-2.5 py-0.5 text-[11px] whitespace-nowrap sm:inline-flex"
    >
      平台
      <span :class="status?.platformConnected ? 'font-medium text-success' : 'text-muted'">
        {{ status?.platformConnected ? "已连接" : "未连接" }}
      </span>
    </span>
    <span
      class="hidden shrink-0 rounded-full border border-default bg-default px-2.5 py-0.5 text-[11px] whitespace-nowrap sm:inline-flex"
    >
      终端
      <span :class="status?.terminalConnected ? 'font-medium text-success' : 'text-muted'">
        {{ status?.terminalConnected ? (appState.demoMode ? "已接入" : "已连接") : "未连接" }}
      </span>
    </span>
    <span
      class="shrink-0 rounded-full border border-default bg-default px-2.5 py-0.5 font-mono text-[11px] tabular-nums"
    >
      {{ clock || "--:--:--" }}
    </span>
  </footer>
</template>
