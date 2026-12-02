<script setup lang="ts">
import { useAppState } from "@/stores/appState";
import TcpConfig from "./TcpConfig.vue";
import UdpConfig from "./UdpConfig.vue";
import DataViewer from "./DataViewer.vue";
import SendPanel from "./SendPanel.vue";

const appState = useAppState();
</script>

<template>
  <main
    class="grid min-h-0 flex-1 grid-rows-[auto_minmax(12.25rem,1fr)_auto] gap-2 overflow-x-hidden overflow-y-auto p-2"
  >
    <template v-if="appState.activeTab">
      <section class="min-h-0 overflow-hidden rounded-xl border border-muted bg-elevated/40">
        <div class="flex shrink-0 items-center gap-2 border-b border-muted px-2.5 py-1">
          <UIcon name="i-lucide-settings-2" class="size-3.5 shrink-0 text-muted" />
          <span class="truncate text-xs font-semibold text-highlighted">
            {{ appState.activeTab.mode }} 中转配置
          </span>
        </div>
        <!-- TCP/UDP 配置区都常驻展开，区域内滚动；字段通过滚动全部可达。 -->
        <div class="panel-scroll max-h-[min(15vh,7rem)] overflow-y-auto p-2">
          <TcpConfig
            v-if="appState.activeTab.mode === 'TCP'"
            :key="appState.activeTab.tabId + '-tcp'"
          />
          <UdpConfig v-else :key="appState.activeTab.tabId + '-udp'" />
        </div>
      </section>

      <section class="min-h-0 overflow-hidden">
        <DataViewer />
      </section>

      <SendPanel v-if="appState.sendAreaVisible" />
    </template>
    <UEmpty
      v-else
      icon="i-lucide-folder-open"
      title="还没有中转任务"
      description="点击上方的「TCP 标签」或「UDP 标签」新建任务，开始配置连接。"
      class="col-span-full row-start-2 h-full rounded-xl border border-dashed border-muted bg-elevated/30"
    />
  </main>
</template>
