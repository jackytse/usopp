<script setup lang="ts">
import { onMounted } from "vue";
import { useAppState } from "@/stores/appState";
import { useRelayEvents } from "@/composables/useRelayEvents";
import { useStartupUpdateCheck } from "@/composables/useUpdater";
import TabBar from "@/components/TabBar.vue";
import ToolBar from "@/components/ToolBar.vue";
import RelayPanel from "@/components/RelayPanel.vue";
import StatusBar from "@/components/StatusBar.vue";
import ErrorToast from "@/components/ErrorToast.vue";

const appState = useAppState();
useRelayEvents();

onMounted(async () => {
  await appState.loadPersistedConfig();
  if (appState.tabs.length === 0) {
    appState.addTab("TCP");
  }
  // 配置 hydrate 完成后再启动自动检测（延迟 5s，开关从 settings store 实时读取）
  useStartupUpdateCheck();
});
</script>

<template>
  <UApp>
    <div class="flex h-screen min-h-0 flex-col overflow-hidden bg-default text-default">
      <header
        class="flex shrink-0 items-center justify-between gap-3 border-b border-muted bg-elevated px-4 py-2.5"
      >
        <div class="flex min-w-0 items-center gap-3">
          <span
            class="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-inverted shadow-sm"
          >
            <UIcon name="i-lucide-waypoints" class="size-4.5" />
          </span>
          <div class="min-w-0">
            <div class="flex items-baseline gap-2">
              <span class="text-sm font-semibold tracking-wide text-highlighted">USOPP</span>
              <span class="hidden text-xs text-muted sm:inline">TCP/UDP 数据中转工具</span>
            </div>
            <p class="mt-0.5 hidden text-xs text-muted md:block">
              多标签独立实例 · 平台与终端双向透传
            </p>
          </div>
        </div>
        <div class="hidden items-center gap-1.5 text-xs text-muted lg:flex">
          <UIcon name="i-lucide-arrow-right-left" class="size-3.5" />
          <span>RR 平台→终端 · LR 终端→平台</span>
        </div>
      </header>
      <TabBar />
      <ToolBar />
      <RelayPanel />
      <StatusBar />
      <ErrorToast />
    </div>
  </UApp>
</template>
