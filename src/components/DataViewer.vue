<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useToast } from "@nuxt/ui/composables";
import { useAppState, MAX_DATA_PER_TAB } from "@/stores/appState";
import { useSettingsStore } from "@/stores/settings";
import type { RelayDataEvent } from "@/types/relay";
import {
  decodeUtf8,
  formatByteCount,
  formatEventContent,
  formatHex,
  formatLogLine,
  formatTimestamp,
} from "@/utils/format";

const appState = useAppState();
const settings = useSettingsStore();
const toast = useToast();
const search = ref("");
const scroller = ref<HTMLElement | null>(null);
const rendered = ref<RelayDataEvent[]>([]);

let frameId = 0;
let dirty = true;

function scheduleRender(): void {
  if (frameId !== 0) return;
  frameId = requestAnimationFrame(() => {
    frameId = 0;
    if (!dirty) return;
    rendered.value = appState.activeData.slice(-MAX_DATA_PER_TAB);
    dirty = false;
    if (settings.autoScroll) {
      void nextTick(() => {
        const element = scroller.value;
        if (element) element.scrollTop = element.scrollHeight;
      });
    }
  });
}

watch(
  () => [appState.dataRevision, appState.activeTabId] as const,
  () => {
    dirty = true;
    scheduleRender();
  },
);
watch(() => settings.autoScroll, scheduleRender);

onMounted(scheduleRender);
onBeforeUnmount(() => {
  if (frameId !== 0) cancelAnimationFrame(frameId);
});

const hexDisplay = computed(() => {
  const tab = appState.activeTab;
  if (!tab) return false;
  return tab.mode === "UDP" ? tab.udpConfig.hexDisplay : tab.tcpConfig.hexDisplay;
});
const visibleEvents = computed(() => {
  const keyword = search.value.trim().toLowerCase();
  if (!keyword) return rendered.value;
  return rendered.value.filter(
    (event) =>
      formatEventContent(event, hexDisplay.value).toLowerCase().includes(keyword) ||
      event.direction.toLowerCase().includes(keyword),
  );
});
const exceedCount = computed(() => limitCountForActive());

function limitCountForActive(): number {
  return appState.limitExceeded[appState.activeTabId] ?? 0;
}

async function saveDisplay(): Promise<void> {
  const tabId = appState.activeTabId;
  if (!tabId) return;
  const lines = appState.activeData.map((event) => formatLogLine(event, hexDisplay.value));
  const path = await appState.exportLog(tabId, lines.join("\n"));
  if (path) {
    toast.add({ title: "显示区已导出", description: path, color: "success" });
  }
}
</script>

<template>
  <div class="flex h-full flex-col bg-slate-950">
    <div class="flex items-center gap-2 border-b border-slate-700 bg-slate-900 px-2 py-1 text-xs">
      <UInput v-model="search" size="xs" placeholder="搜索数据内容或方向（RR/LR）" class="w-64" />
      <UCheckbox v-model="settings.autoScroll" label="自动滚动" />
      <span class="text-[11px] text-slate-400">
        {{ rendered.length }} / {{ MAX_DATA_PER_TAB }} 条 ·
        {{ formatByteCount(appState.activeData.reduce((sum, e) => sum + e.payload.length, 0)) }}
      </span>
      <span
        v-if="exceedCount > 0"
        class="rounded bg-yellow-500/20 px-2 py-0.5 text-[11px] text-yellow-300"
      >
        超限提示 {{ exceedCount }} 次（报文未截断）
      </span>
      <div class="ml-auto flex gap-1">
        <UButton size="xs" variant="outline" @click="appState.clearData()">清空显示区</UButton>
        <UButton size="xs" variant="outline" @click="saveDisplay">保存显示区</UButton>
      </div>
    </div>
    <div ref="scroller" class="usopp-data">
      <div v-if="visibleEvents.length === 0" class="text-slate-500">
        暂无数据，启动中转后报文将在此显示。
      </div>
      <div
        v-for="(event, index) in visibleEvents"
        :key="`${event.timestampMs}-${index}`"
        class="leading-5"
      >
        <span class="usopp-data-direction"
          >[{{ event.direction }}::{{ formatTimestamp(event.timestampMs) }}]</span
        >
        <span :class="hexDisplay ? 'usopp-data-hex' : ''">
          {{ hexDisplay ? formatHex(event.payload) : decodeUtf8(event.payload) }}
        </span>
      </div>
    </div>
  </div>
</template>
