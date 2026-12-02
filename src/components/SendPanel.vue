<script setup lang="ts">
import { computed, ref } from "vue";
import { useAppState } from "@/stores/appState";
import { formatTimestamp } from "@/utils/format";

const appState = useAppState();
const toPlatform = ref(false);
const toTerminal = ref(false);
const message = ref("");
const history = computed(() => appState.sendHistoryForActive.slice().reverse());

const columns = [
  { accessorKey: "target", header: "目标" },
  { accessorKey: "content", header: "内容" },
  { accessorKey: "timestampMs", header: "时间" },
];

function historyRows(): Array<{ target: string; content: string; timestampMs: string }> {
  return history.value.map((entry) => ({
    target: entry.target === "platform" ? "平台 (LR)" : "终端 (RR)",
    content: entry.content,
    timestampMs: formatTimestamp(entry.timestampMs),
  }));
}

async function send(target: "platform" | "terminal"): Promise<void> {
  const tabId = appState.activeTabId;
  if (!tabId) return;
  const checked = target === "platform" ? toPlatform.value : toTerminal.value;
  if (!checked) {
    appState.pushError(
      4005,
      target === "platform" ? "未勾选「发送至平台」，无法发送" : "未勾选「发送至终端」，无法发送",
      tabId,
    );
    return;
  }
  if (!message.value) {
    appState.pushError(4005, "发送内容不能为空", tabId);
    return;
  }
  const ok =
    target === "platform"
      ? await appState.sendToPlatform(tabId, message.value)
      : await appState.sendToTerminal(tabId, message.value);
  if (ok) message.value = "";
}
</script>

<template>
  <section class="shrink-0 rounded border border-slate-300 bg-white p-2">
    <div class="grid grid-cols-1 gap-2 lg:grid-cols-2">
      <div class="usopp-group">
        <div class="mb-2 flex items-center gap-2">
          <UCheckbox v-model="toPlatform" label="发送至平台:" />
          <UButton size="xs" color="primary" @click="send('platform')">发送1</UButton>
          <span class="text-[11px] text-slate-400">方向 LR · 终端 → 平台</span>
        </div>
        <UCheckbox v-model="toTerminal" label="发送至终端:" />
        <div class="mt-2 flex items-center gap-2">
          <UButton size="xs" color="primary" @click="send('terminal')">发送2</UButton>
          <span class="text-[11px] text-slate-400">方向 RR · 平台 → 终端（发往终端地址）</span>
        </div>
      </div>
      <div class="usopp-group">
        <span class="usopp-label">发送内容（UTF-8 文本）</span>
        <UTextarea
          v-model="message"
          :rows="2"
          placeholder="输入要发送的报文内容"
          class="mt-1 w-full"
        />
      </div>
    </div>
    <details class="mt-2 border-t border-slate-200 pt-1">
      <summary class="cursor-pointer text-xs text-slate-600">发送历史（最多 200 条）</summary>
      <div class="mt-1 max-h-28 overflow-auto">
        <UTable :data="historyRows()" :columns="columns" />
      </div>
    </details>
  </section>
</template>
