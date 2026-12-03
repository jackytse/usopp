<script setup lang="ts">
import { computed } from "vue";
import { useToast } from "@nuxt/ui/composables";
import { useAppState } from "@/stores/appState";
import { formatTimestamp } from "@/utils/format";

const appState = useAppState();
const toast = useToast();

const columns = [
  { accessorKey: "target", header: "目标" },
  { accessorKey: "content", header: "内容" },
  { accessorKey: "time", header: "时间" },
];

/** 发送历史最多 200 条（store 写入时已裁剪），这里按时间倒序展示。 */
const rows = computed(() =>
  appState.sendHistoryForActive
    .slice()
    .reverse()
    .slice(0, 200)
    .map((entry) => ({
      target: entry.target === "platform" ? "平台 (LR)" : "终端 (RR)",
      content: entry.content,
      time: formatTimestamp(entry.timestampMs),
    })),
);

async function clearCurrent(): Promise<void> {
  const tabId = appState.activeTabId;
  if (!tabId) return;
  const ok = await appState.clearSendHistoryForTab(tabId);
  const demo = appState.demoMode;
  toast.add({
    title: demo ? "演示模式" : ok ? "发送历史已清空" : "清空失败",
    description: demo
      ? "仅在演示会话中清空，未写入本机配置。"
      : ok
        ? "已保存到本机配置，重启后仍为空。"
        : "请查看错误提示后重试。",
    color: demo ? "info" : ok ? "success" : "error",
  });
}
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-start gap-3">
      <div class="min-w-0 flex-1">
        <h1 class="text-[17px] font-[650] text-highlighted">发送历史</h1>
        <p class="mt-1 text-xs text-dimmed">
          当前任务：{{ appState.activeTab?.title ?? "—" }} · 最多 200 条，按时间倒序
        </p>
      </div>
      <UButton
        size="sm"
        variant="outline"
        color="neutral"
        icon="i-lucide-trash"
        label="清空当前任务历史"
        class="h-8 rounded-[7px] px-3 text-[12.5px]"
        :disabled="rows.length === 0"
        @click="clearCurrent"
      />
    </div>

    <UCard
      class="overflow-hidden rounded-[10px] border border-default bg-default shadow-none"
      :ui="{ body: 'p-0' }"
    >
      <div class="w-full overflow-x-auto">
        <UTable
          :data="rows"
          :columns="columns"
          empty="暂无发送记录，前往「手动发送」试一条报文。"
          :ui="{
            th: 'bg-elevated px-3.5 py-2.5 text-xs font-medium text-muted',
            td: 'px-3.5 py-2.5 text-xs',
          }"
        >
          <template #content-cell="{ row }">
            <span class="break-all font-mono text-highlighted">{{ row.original.content }}</span>
          </template>
        </UTable>
      </div>
    </UCard>
  </div>
</template>
