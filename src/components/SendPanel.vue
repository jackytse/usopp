<script setup lang="ts">
import { computed } from "vue";
import { useToast } from "@nuxt/ui/composables";
import { useAppState } from "@/stores/appState";
import { formatByteCount, formatTimestamp } from "@/utils/format";
import type { SendTargetKey } from "@/types/views";

const appState = useAppState();
const toast = useToast();

const draft = computed(() => appState.activeSendDraft);

const platformChecked = computed<boolean>({
  get: () => draft.value.platform.checked,
  set: (value) => appState.updateDraft(appState.activeTabId, "platform", { checked: value }),
});
const platformContent = computed<string>({
  get: () => draft.value.platform.content,
  set: (value) => appState.updateDraft(appState.activeTabId, "platform", { content: value }),
});
const terminalChecked = computed<boolean>({
  get: () => draft.value.terminal.checked,
  set: (value) => appState.updateDraft(appState.activeTabId, "terminal", { checked: value }),
});
const terminalContent = computed<string>({
  get: () => draft.value.terminal.content,
  set: (value) => appState.updateDraft(appState.activeTabId, "terminal", { content: value }),
});
const scratch = computed<string>({
  get: () => draft.value.scratch,
  set: (value) => appState.setScratch(appState.activeTabId, value),
});

const recentColumns = [
  { accessorKey: "target", header: "目标" },
  { accessorKey: "content", header: "内容" },
  { accessorKey: "time", header: "时间" },
];

const recentRows = computed(() =>
  appState.sendHistoryForActive
    .slice(-4)
    .reverse()
    .map((entry) => ({
      target: entry.target === "platform" ? "平台 (LR)" : "终端 (RR)",
      content: entry.content,
      time: formatTimestamp(entry.timestampMs).slice(11),
    })),
);

function fill(target: SendTargetKey): void {
  const text = scratch.value;
  if (!text.trim()) {
    appState.pushError(4005, "请先填写报文草稿", appState.activeTabId);
    return;
  }
  appState.updateDraft(appState.activeTabId, target, { content: text });
  toast.add({
    title: `草稿已填入${target === "platform" ? "平台" : "终端"}`,
    description: "尚未发送，请确认内容后再点击发送。",
    color: "info",
  });
}

async function send(target: SendTargetKey): Promise<void> {
  const tabId = appState.activeTabId;
  if (!tabId) return;
  const checked = target === "platform" ? platformChecked.value : terminalChecked.value;
  const content = (target === "platform" ? platformContent.value : terminalContent.value).trim();
  if (!checked) {
    appState.pushError(
      4005,
      target === "platform" ? "未勾选「发送至平台」，无法发送" : "未勾选「发送至终端」，无法发送",
      tabId,
    );
    return;
  }
  if (!content) {
    appState.pushError(4005, "发送内容不能为空", tabId);
    return;
  }
  const ok =
    target === "platform"
      ? await appState.sendToPlatform(tabId, content)
      : await appState.sendToTerminal(tabId, content);
  if (ok) {
    const bytes = new TextEncoder().encode(content).length;
    toast.add({
      title: `已发送至${target === "platform" ? "平台（LR）" : "终端（RR）"}`,
      description: `${formatByteCount(bytes)} · 已写入发送历史，草稿保留`,
      color: "success",
    });
  }
}
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-start gap-3">
      <div class="min-w-0 flex-1">
        <h1 class="text-[17px] font-[650] text-highlighted">手动发送</h1>
        <p class="mt-1 text-xs text-dimmed">
          当前任务：{{ appState.activeTab?.title ?? "—" }} · 两个目标独立勾选与输入，UTF-8 文本
        </p>
      </div>
      <UBadge
        size="xs"
        variant="subtle"
        color="neutral"
        class="rounded-full border border-default bg-muted px-2.5 text-[11px] font-normal"
      >
        历史最多 200 条
      </UBadge>
    </div>

    <UCard
      class="max-w-[980px] rounded-[10px] border border-default bg-default shadow-none"
      :ui="{ header: 'gap-2.5 border-b border-default bg-elevated px-4 py-3', body: 'p-4' }"
    >
      <template #header>
        <span
          class="grid size-7 shrink-0 place-items-center rounded-[7px] bg-accent-soft text-primary"
        >
          <UIcon name="i-lucide-send" class="size-4" />
        </span>
        <div class="min-w-0">
          <p class="text-[13px] font-[650] text-highlighted">报文发送</p>
          <p class="mt-0.5 text-[11.5px] text-dimmed">
            当前任务：{{ appState.activeTab?.title ?? "—" }}
          </p>
        </div>
      </template>

      <div class="grid grid-cols-1 gap-4 min-[1101px]:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <div class="min-w-0 space-y-3">
          <UFormField label="发送至平台（LR · 终端 → 平台）" size="sm">
            <div
              class="flex min-w-0 items-center gap-2 rounded-[7px] border border-default px-3 py-2.5"
            >
              <UCheckbox v-model="platformChecked" size="sm" aria-label="勾选发送至平台" />
              <UInput
                v-model="platformContent"
                size="sm"
                class="min-w-0 flex-1"
                placeholder="发往平台的报文，例如：AT+READ?"
              />
              <UButton
                size="sm"
                color="primary"
                icon="i-lucide-send"
                label="发送 1"
                @click="send('platform')"
              />
            </div>
          </UFormField>

          <UFormField label="发送至终端（RR · 平台 → 终端）" size="sm">
            <div
              class="flex min-w-0 items-center gap-2 rounded-[7px] border border-default px-3 py-2.5"
            >
              <UCheckbox v-model="terminalChecked" size="sm" aria-label="勾选发送至终端" />
              <UInput
                v-model="terminalContent"
                size="sm"
                class="min-w-0 flex-1"
                placeholder="发往终端的报文，例如：SERVER,1,TEST.COM,7561"
              />
              <UButton
                size="sm"
                variant="outline"
                color="primary"
                icon="i-lucide-send"
                label="发送 2"
                @click="send('terminal')"
              />
            </div>
          </UFormField>

          <p class="text-[11.5px] leading-6 text-dimmed">
            UDP
            的终端地址就是转发目标；发送内容为用户填写的报文。未勾选或内容为空会明确提示，不会调用
            IPC。
          </p>
        </div>

        <UFormField label="报文草稿（仅填入，不直接发送）" size="sm" class="min-w-0">
          <div class="space-y-2">
            <UTextarea
              v-model="scratch"
              :rows="6"
              size="sm"
              placeholder="长报文或临时内容，可一键填入任一目标"
              class="w-full"
            />
            <div class="flex flex-wrap items-center gap-2">
              <UButton
                size="sm"
                variant="outline"
                color="neutral"
                label="填入平台"
                @click="fill('platform')"
              />
              <UButton
                size="sm"
                variant="outline"
                color="neutral"
                label="填入终端"
                @click="fill('terminal')"
              />
              <span class="text-[11px] text-dimmed">填入后仍需手动发送；草稿不持久化</span>
            </div>
          </div>
        </UFormField>
      </div>

      <USeparator class="my-4" />

      <div>
        <div class="mb-2 flex items-center gap-2 text-xs font-semibold text-muted">
          <UIcon name="i-lucide-clock" class="size-3.5" />
          最近发送（当前任务 4 条）
        </div>
        <UTable
          :data="recentRows"
          :columns="recentColumns"
          empty="暂无发送记录"
          :ui="{
            th: 'bg-elevated px-2.5 py-2 text-xs font-medium text-muted',
            td: 'px-2.5 py-2 text-xs',
          }"
        />
      </div>
    </UCard>
  </div>
</template>
