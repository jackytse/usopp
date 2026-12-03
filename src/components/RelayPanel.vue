<script setup lang="ts">
import { computed } from "vue";
import { useToast } from "@nuxt/ui/composables";
import { useAppState } from "@/stores/appState";
import type { MainView } from "@/types/views";
import type { RelayMode } from "@/types/relay";
import TabBar from "./TabBar.vue";
import OverviewView from "./OverviewView.vue";
import DataViewer from "./DataViewer.vue";
import TcpConfig from "./TcpConfig.vue";
import UdpConfig from "./UdpConfig.vue";
import SendPanel from "./SendPanel.vue";
import HistoryView from "./HistoryView.vue";

const props = defineProps<{
  activeView: MainView;
}>();

const emit = defineEmits<{
  "update:activeView": [value: MainView];
}>();

const appState = useAppState();
const toast = useToast();

const activeViewValue = computed<MainView>({
  get: () => props.activeView,
  set: (value) => emit("update:activeView", value),
});

function create(mode: RelayMode): void {
  appState.addTab(mode);
  emit("update:activeView", "config");
  toast.add({
    title: `已新建 ${mode} 任务`,
    description: "请在转发配置中填写真实参数，未预置示例地址。",
    color: "success",
  });
}
</script>

<template>
  <section class="flex min-w-0 flex-1 flex-col overflow-hidden bg-default">
    <TabBar
      v-model:active-view="activeViewValue"
      :unread-data="appState.unreadData"
      @create="create"
    />

    <UEmpty
      v-if="!appState.activeTab"
      icon="i-lucide-folder-open"
      title="还没有中转任务"
      description="点击上方标签栏的 + 新建 TCP 或 UDP 任务，开始配置真实链路。"
      class="m-4 min-h-0 flex-1 rounded-xl border border-dashed border-muted bg-elevated/30"
    />

    <div v-else class="relative min-h-0 flex-1 overflow-hidden">
      <!-- 五个视图常驻挂载：切视图只切 v-show，DataViewer 滚动与图表序列不丢。 -->
      <div
        v-show="props.activeView === 'overview'"
        class="panel-scroll absolute inset-0 overflow-auto"
        role="tabpanel"
      >
        <OverviewView />
      </div>

      <div
        v-show="props.activeView === 'data'"
        class="absolute inset-0 p-3 min-[901px]:px-5 min-[901px]:py-3.5"
        role="tabpanel"
      >
        <DataViewer />
      </div>

      <div
        v-show="props.activeView === 'config'"
        class="panel-scroll absolute inset-0 overflow-auto p-4 min-[901px]:px-6 min-[901px]:py-5"
        role="tabpanel"
      >
        <TcpConfig
          v-if="appState.activeTab.mode === 'TCP'"
          :key="`${appState.activeTab.tabId}-tcp`"
        />
        <UdpConfig v-else :key="`${appState.activeTab.tabId}-udp`" />
      </div>

      <div
        v-show="props.activeView === 'send'"
        class="panel-scroll absolute inset-0 overflow-auto p-4 min-[901px]:px-6 min-[901px]:py-5"
        role="tabpanel"
      >
        <SendPanel />
      </div>

      <div
        v-show="props.activeView === 'history'"
        class="panel-scroll absolute inset-0 overflow-auto p-4 min-[901px]:px-6 min-[901px]:py-5"
        role="tabpanel"
      >
        <HistoryView />
      </div>
    </div>
  </section>
</template>
