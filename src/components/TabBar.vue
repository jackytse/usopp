<script setup lang="ts">
import { useAppState } from "@/stores/appState";
import type { RelayMode } from "@/types/relay";

const appState = useAppState();

function rename(tabId: string, current: string): void {
  const next = window.prompt("重命名标签", current);
  if (next !== null) appState.renameTab(tabId, next);
}

function create(mode: RelayMode): void {
  appState.addTab(mode);
}
</script>

<template>
  <div class="flex items-center gap-2 border-b border-slate-200 bg-white px-3 py-1.5">
    <UButton size="xs" variant="soft" @click="create('TCP')">+ TCP 标签</UButton>
    <UButton size="xs" variant="soft" @click="create('UDP')">+ UDP 标签</UButton>
    <div class="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto pl-2">
      <div
        v-for="tab in appState.tabs"
        :key="tab.tabId"
        class="group flex shrink-0 items-center gap-1 rounded border px-2 py-1 text-xs"
        :class="
          tab.tabId === appState.activeTabId
            ? 'border-blue-500 bg-blue-50 text-blue-700'
            : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
        "
      >
        <button
          type="button"
          @click="appState.switchTab(tab.tabId)"
          @dblclick="rename(tab.tabId, tab.title)"
        >
          {{ tab.title }} <span class="text-[10px] text-slate-400">({{ tab.mode }})</span>
        </button>
        <button
          type="button"
          class="rounded px-1 text-slate-400 hover:bg-red-100 hover:text-red-600"
          title="关闭标签并释放资源"
          @click.stop="appState.removeTab(tab.tabId)"
        >
          ×
        </button>
      </div>
      <span v-if="appState.tabs.length === 0" class="text-xs text-slate-400">
        暂无标签，请新建 TCP 或 UDP 中转任务
      </span>
    </div>
  </div>
</template>
