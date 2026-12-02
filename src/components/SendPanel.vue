<script setup lang="ts">
import { computed, ref } from "vue";
import { useAppState } from "@/stores/appState";
import { formatTimestamp } from "@/utils/format";

const appState = useAppState();
const toPlatform = ref(false);
const toTerminal = ref(false);
const message = ref("");
const historyOpen = ref(false);
const history = computed(() => appState.sendHistoryForActive.slice().reverse());

const columns = [
  { accessorKey: "target", header: "目标" },
  { accessorKey: "content", header: "内容" },
  { accessorKey: "timestampMs", header: "时间" },
];

const historyRows = computed(() =>
  history.value.map((entry) => ({
    target: entry.target === "platform" ? "平台 (LR)" : "终端 (RR)",
    content: entry.content,
    timestampMs: formatTimestamp(entry.timestampMs),
  })),
);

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
  <UCard
    variant="subtle"
    class="shrink-0 rounded-xl"
    :ui="{ header: 'px-3 py-1.5 sm:px-3', body: 'p-2.5' }"
  >
    <template #header>
      <div class="flex items-center gap-2">
        <UIcon name="i-lucide-send" class="size-3.5 shrink-0 text-primary" />
        <span class="text-xs font-semibold text-highlighted">手动发送</span>
        <UBadge size="xs" variant="subtle" color="neutral">UTF-8 文本</UBadge>
        <UButton
          size="xs"
          variant="ghost"
          color="neutral"
          class="ms-auto"
          :icon="historyOpen ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
          label="发送历史"
          @click="historyOpen = !historyOpen"
        />
      </div>
    </template>

    <div class="grid grid-cols-1 gap-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
      <div class="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
        <UTooltip text="LR · 终端 → 平台">
          <div
            class="flex items-center gap-2 rounded-lg border border-muted bg-elevated/40 px-2 py-1"
          >
            <UCheckbox v-model="toPlatform" size="sm" label="平台" />
            <UButton
              size="xs"
              color="primary"
              icon="i-lucide-send"
              label="发送 1"
              @click="send('platform')"
            />
          </div>
        </UTooltip>
        <UTooltip text="RR · 平台 → 终端（发往终端地址）">
          <div
            class="flex items-center gap-2 rounded-lg border border-muted bg-elevated/40 px-2 py-1"
          >
            <UCheckbox v-model="toTerminal" size="sm" label="终端" />
            <UButton
              size="xs"
              variant="outline"
              color="primary"
              icon="i-lucide-send"
              label="发送 2"
              @click="send('terminal')"
            />
          </div>
        </UTooltip>
      </div>

      <UFormField label="发送内容" size="sm" class="min-w-0">
        <UTextarea
          v-model="message"
          :rows="2"
          size="sm"
          placeholder="输入要发送的报文内容"
          class="w-full"
        />
      </UFormField>
    </div>

    <div v-if="historyOpen" class="mt-2 border-t border-muted pt-2">
      <div class="mb-1.5 flex items-center gap-2 text-xs text-muted">
        <UIcon name="i-lucide-clock" class="size-3.5" />
        最多保留 200 条发送记录（当前 {{ historyRows.length }} 条）
      </div>
      <div class="max-h-32 overflow-auto rounded-lg border border-muted">
        <UTable
          :data="historyRows"
          :columns="columns"
          empty="暂无发送记录"
          :ui="{ th: 'px-3 py-2 text-xs', td: 'px-3 py-2 text-xs' }"
        />
      </div>
    </div>
  </UCard>
</template>
