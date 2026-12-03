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
      <TabBar />
      <ToolBar />
      <RelayPanel />
      <StatusBar />
      <ErrorToast />
    </div>
  </UApp>
</template>
