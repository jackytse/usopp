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
    <div class="flex h-screen flex-col overflow-hidden bg-slate-50 text-slate-800">
      <header
        class="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-2"
      >
        <div class="flex items-center gap-2">
          <span class="text-sm font-bold tracking-wide text-blue-700">USOPP</span>
          <span class="text-xs text-slate-500">TCP/UDP 数据中转工具</span>
        </div>
        <span class="text-[11px] text-slate-400">RR 平台→终端 · LR 终端→平台</span>
      </header>
      <TabBar />
      <ToolBar />
      <RelayPanel />
      <StatusBar />
      <ErrorToast />
    </div>
  </UApp>
</template>
