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
  <div
    class="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-default bg-default"
  >
    <div
      class="flex shrink-0 flex-wrap items-center gap-2 border-b border-muted bg-elevated/40 px-3 py-2"
    >
      <UInput
        v-model="search"
        size="sm"
        icon="i-lucide-search"
        placeholder="搜索数据内容或方向（RR / LR）"
        class="w-full sm:w-64"
      />
      <UCheckbox v-model="settings.autoScroll" size="sm" label="自动滚动" />
      <UBadge variant="subtle" color="neutral" size="sm" class="font-mono">
        {{ rendered.length }} / {{ MAX_DATA_PER_TAB }} 条 ·
        {{ formatByteCount(appState.activeData.reduce((sum, e) => sum + e.payload.length, 0)) }}
      </UBadge>
      <UBadge
        v-if="exceedCount > 0"
        color="warning"
        variant="soft"
        size="sm"
        icon="i-lucide-triangle-exclamation-point"
      >
        超限提示 {{ exceedCount }} 次（报文未截断）
      </UBadge>
      <div class="ms-auto flex items-center gap-1.5">
        <UTooltip text="清空当前标签的显示数据（不影响连接）">
          <UButton
            size="sm"
            variant="ghost"
            color="neutral"
            icon="i-lucide-trash"
            label="清空"
            @click="appState.clearData()"
          />
        </UTooltip>
        <UTooltip text="导出当前标签的全部显示数据到日志文件">
          <UButton
            size="sm"
            variant="outline"
            color="neutral"
            icon="i-lucide-download"
            label="导出"
            @click="saveDisplay"
          />
        </UTooltip>
      </div>
    </div>

    <div
      ref="scroller"
      class="console-surface min-h-0 flex-1 overflow-auto px-3 py-2.5 font-mono text-[13px] leading-6"
    >
      <UEmpty
        v-if="visibleEvents.length === 0"
        variant="solid"
        size="sm"
        icon="i-lucide-square-terminal"
        title="暂无数据"
        description="启动中转后，收发报文将实时显示在这里。"
        class="mx-auto my-6 max-w-sm"
      />
      <div v-else>
        <div
          v-for="(event, index) in visibleEvents"
          :key="`${event.timestampMs}-${index}`"
          class="console-line"
        >
          <span class="console-direction shrink-0">
            [{{ event.direction }}::{{ formatTimestamp(event.timestampMs) }}]
          </span>
          <span class="min-w-0 break-all" :class="hexDisplay ? 'console-hex' : ''">
            {{ hexDisplay ? formatHex(event.payload) : decodeUtf8(event.payload) }}
          </span>
        </div>
      </div>
    </div>

    <div
      class="flex shrink-0 items-center gap-3 border-t border-muted bg-default px-3 py-1.5 text-xs text-muted"
    >
      <span class="flex items-center gap-1.5">
        <UIcon name="i-lucide-arrow-right-left" class="size-3.5" />
        RR 平台 → 终端 · LR 终端 → 平台
      </span>
      <span class="ms-auto hidden sm:inline"
        >报文原文不截断 · 最多保留 {{ MAX_DATA_PER_TAB }} 条</span
      >
    </div>
  </div>
</template>
