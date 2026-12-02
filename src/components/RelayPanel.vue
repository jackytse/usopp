<script setup lang="ts">
import { useAppState } from "@/stores/appState";
import TcpConfig from "./TcpConfig.vue";
import UdpConfig from "./UdpConfig.vue";
import DataViewer from "./DataViewer.vue";
import SendPanel from "./SendPanel.vue";

const appState = useAppState();
</script>

<template>
  <main class="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden p-2">
    <template v-if="appState.activeTab">
      <section
        class="max-h-[42%] shrink-0 overflow-auto rounded border border-slate-200 bg-white p-2"
      >
        <TcpConfig
          v-if="appState.activeTab.mode === 'TCP'"
          :key="appState.activeTab.tabId + '-tcp'"
        />
        <UdpConfig v-else :key="appState.activeTab.tabId + '-udp'" />
      </section>
      <section class="min-h-0 flex-1 overflow-hidden rounded border border-slate-300">
        <DataViewer />
      </section>
      <SendPanel v-if="appState.sendAreaVisible" />
    </template>
    <div
      v-else
      class="flex flex-1 items-center justify-center rounded border border-dashed border-slate-300 text-sm text-slate-400"
    >
      请先新建一个 TCP 或 UDP 标签
    </div>
  </main>
</template>
