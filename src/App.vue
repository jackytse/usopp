<script setup lang="ts">
import { computed, onMounted } from "vue";
import { useAppState } from "@/stores/appState";
import { useRelayEvents } from "@/composables/useRelayEvents";
import { useStartupUpdateCheck } from "@/composables/useUpdater";
import type { MainView } from "@/types/views";
import AppTopBar from "@/components/AppTopBar.vue";
import ViewRail from "@/components/ViewRail.vue";
import TaskSidebar from "@/components/TaskSidebar.vue";
import RelayPanel from "@/components/RelayPanel.vue";
import StatusBar from "@/components/StatusBar.vue";
import ErrorToast from "@/components/ErrorToast.vue";
import SettingsModal from "@/components/SettingsModal.vue";
import HelpModal from "@/components/HelpModal.vue";

const appState = useAppState();

/** rail 与视图标签共用同一个 store action，避免两处高亮不同步。 */
const activeView = computed<MainView>({
  get: () => appState.activeView,
  set: (value) => appState.setActiveView(value),
});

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
      <AppTopBar />
      <div class="flex min-h-0 flex-1">
        <ViewRail
          v-model="activeView"
          @toggle-sidebar="appState.toggleSidebar()"
          @open-help="appState.helpOpen = true"
          @open-settings="appState.settingsOpen = true"
        />
        <TaskSidebar
          :collapsed="appState.sidebarCollapsed"
          @update:collapsed="appState.sidebarCollapsed = $event"
        />
        <RelayPanel v-model:active-view="activeView" />
      </div>
      <StatusBar />
      <ErrorToast />
      <SettingsModal v-model:open="appState.settingsOpen" />
      <HelpModal v-model:open="appState.helpOpen" />
    </div>
  </UApp>
</template>
