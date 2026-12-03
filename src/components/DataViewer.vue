<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useToast } from "@nuxt/ui/composables";
import { useAppState, MAX_DATA_PER_TAB } from "@/stores/appState";
import { useSettingsStore } from "@/stores/settings";
import type { TimelineEntry } from "@/types/views";
import {
  decodeUtf8,
  formatByteCount,
  formatEventContent,
  formatHex,
  formatLogLine,
  formatSystemEventLine,
  formatTimestamp,
} from "@/utils/format";

const appState = useAppState();
const settings = useSettingsStore();
const toast = useToast();
const scroller = ref<HTMLElement | null>(null);
const rendered = ref<TimelineEntry[]>([]);

let frameId = 0;
let dirty = true;

function scrollToBottom(): void {
  const element = scroller.value;
  if (element) element.scrollTop = element.scrollHeight;
}

function scheduleRender(): void {
  if (frameId !== 0) return;
  frameId = requestAnimationFrame(() => {
    frameId = 0;
    if (!dirty) return;
    dirty = false;
    rendered.value = appState.activeTimeline;
    if (settings.autoScroll) void nextTick(scrollToBottom);
  });
}

watch(
  () => [appState.dataRevision, appState.activeTabId, appState.showSystemEvents] as const,
  () => {
    dirty = true;
    scheduleRender();
  },
);

onMounted(scheduleRender);
onBeforeUnmount(() => {
  if (frameId !== 0) cancelAnimationFrame(frameId);
});

const searchText = computed<string>({
  get: () => appState.dataSearch,
  set: (value) => appState.setDataSearch(value),
});

const showSystemEvents = computed<boolean>({
  get: () => appState.showSystemEvents,
  set: (value) => {
    appState.showSystemEvents = value;
  },
});

const hexDisplay = computed<boolean>({
  get: () => {
    const tab = appState.activeTab;
    if (!tab) return false;
    return tab.mode === "UDP" ? tab.udpConfig.hexDisplay : tab.tcpConfig.hexDisplay;
  },
  set: (value) => {
    const tab = appState.activeTab;
    if (!tab) return;
    if (tab.mode === "UDP") appState.updateUdpConfig(tab.tabId, { hexDisplay: value });
    else appState.updateTcpConfig(tab.tabId, { hexDisplay: value });
  },
});

function matches(entry: TimelineEntry, keyword: string): boolean {
  if (!keyword) return true;
  if (entry.entryKind === "system") {
    return `${entry.label} ${entry.result} ${entry.address} 系统事件`
      .toLowerCase()
      .includes(keyword);
  }
  return (
    formatEventContent(entry, hexDisplay.value).toLowerCase().includes(keyword) ||
    entry.direction.toLowerCase().includes(keyword)
  );
}

const visibleEntries = computed<TimelineEntry[]>(() => {
  const keyword = searchText.value.trim().toLowerCase();
  return rendered.value.filter(
    (entry) => (showSystemEvents.value || entry.entryKind === "data") && matches(entry, keyword),
  );
});

function isDataEntry(entry: TimelineEntry): entry is Extract<TimelineEntry, { entryKind: "data" }> {
  return entry.entryKind === "data";
}

const dataEntries = computed(() => visibleEntries.value.filter(isDataEntry));
const visibleBytes = computed(() =>
  dataEntries.value.reduce((sum, entry) => sum + entry.payload.length, 0),
);

const exceedCount = computed(() => appState.limitExceeded[appState.activeTabId] ?? 0);

function contentOf(entry: Extract<TimelineEntry, { entryKind: "data" }>): string {
  return hexDisplay.value ? formatHex(entry.payload) : decodeUtf8(entry.payload);
}

async function saveDisplay(): Promise<void> {
  const tabId = appState.activeTabId;
  if (!tabId) return;
  // 导出始终包含系统事件，不受「显示连接事件」开关影响。
  const lines = appState.activeTimeline.map((entry) =>
    entry.entryKind === "system"
      ? formatSystemEventLine(entry)
      : formatLogLine(entry, hexDisplay.value),
  );
  const result = await appState.exportLog(tabId, lines.join("\n"));
  if (result.cancelled) {
    toast.add({ title: "已取消导出", description: "未写入文件", color: "info" });
    return;
  }
  if (result.path) {
    toast.add({
      title: appState.demoMode ? "演示模式" : "显示区已导出",
      description: result.path,
      color: appState.demoMode ? "info" : "success",
    });
  }
}
</script>

<template>
  <div
    class="flex h-full min-h-0 flex-col overflow-hidden rounded-[10px] border border-default bg-default"
  >
    <div
      class="flex shrink-0 flex-wrap items-center gap-3 border-b border-default bg-elevated px-3 py-2.5 min-[901px]:px-5 min-[901px]:py-3"
    >
      <UInput
        v-model="searchText"
        size="sm"
        icon="i-lucide-search"
        placeholder="搜索报文内容或 RR / LR / 系统事件"
        class="w-full max-w-[340px] flex-1 sm:w-60"
      />
      <UCheckbox v-model="settings.autoScroll" size="sm" label="自动滚动" class="text-[12.5px]" />
      <UCheckbox v-model="hexDisplay" size="sm" label="十六进制显示" class="text-[12.5px]" />
      <UCheckbox v-model="showSystemEvents" size="sm" label="系统事件" class="text-[12.5px]" />
      <UBadge
        variant="subtle"
        color="neutral"
        size="sm"
        class="rounded-full border border-default bg-muted px-2.5 font-mono text-[11.5px] font-normal"
      >
        {{ dataEntries.length }} 条 · {{ formatByteCount(visibleBytes) }}
      </UBadge>
      <UBadge
        v-if="exceedCount > 0"
        color="warning"
        variant="soft"
        size="sm"
        icon="i-lucide-triangle-alert"
      >
        超限提示 {{ exceedCount }} 次（报文未截断）
      </UBadge>
      <div class="ms-auto flex items-center gap-1.5">
        <UTooltip text="只清空当前任务的显示区，不影响连接、草稿与历史">
          <UButton
            size="sm"
            variant="ghost"
            color="neutral"
            icon="i-lucide-trash"
            label="清空"
            @click="appState.clearData()"
          />
        </UTooltip>
        <UTooltip text="导出当前任务全部事件（含系统事件）到日志文件">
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
      class="console-surface mt-3.5 mb-2 min-h-0 flex-1 overflow-auto rounded-[9px] px-3 py-2.5 font-mono text-[12.5px] leading-[1.9] min-[901px]:mt-3.5 min-[901px]:px-3.5 min-[901px]:py-3"
    >
      <UEmpty
        v-if="visibleEntries.length === 0"
        size="sm"
        icon="i-lucide-square-terminal"
        title="暂无数据"
        description="启动转发后，收发报文与连接事件将实时显示在这里。"
        class="mx-auto my-6 max-w-md"
      />

      <div v-else>
        <div v-for="entry in visibleEntries" :key="entry.id" class="console-line items-start">
          <template v-if="entry.entryKind === 'data'">
            <span
              class="shrink-0"
              :class="entry.direction === 'RR' ? 'console-direction-rr' : 'console-direction-lr'"
            >
              [{{ entry.direction }}::{{ formatTimestamp(entry.timestampMs) }}]
            </span>
            <span class="min-w-0 break-all" :class="hexDisplay ? 'console-hex' : ''">
              {{ contentOf(entry) }}
            </span>
          </template>
          <template v-else>
            <span class="console-system shrink-0">
              [系统事件::{{ formatTimestamp(entry.timestampMs) }}]
            </span>
            <span class="min-w-0 break-all console-system">
              {{ entry.label }} · {{ entry.address }} · {{ entry.result }}
            </span>
          </template>
        </div>
      </div>
    </div>

    <div
      class="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-default bg-default px-3 pt-1 pb-2.5 text-[11.5px] text-muted min-[901px]:px-5 min-[901px]:pb-3.5"
    >
      <span class="flex items-center gap-1.5">
        <UIcon name="i-lucide-arrow-right-left" class="size-3.5" />
        <span class="console-direction-rr">RR 平台 → 终端</span>
        <span class="console-direction-lr">LR 终端 → 平台</span>
        <span class="console-system">系统事件不计入字节</span>
      </span>
      <span class="ms-auto hidden sm:inline">
        报文原文不截断 · 最多保留 {{ MAX_DATA_PER_TAB }} 条
      </span>
    </div>
  </div>
</template>
