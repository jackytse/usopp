<script setup lang="ts">
import { computed } from "vue";
import { useAppState } from "@/stores/appState";
import type { TcpConfig as TcpConfigModel } from "@/types/relay";
import { formatByteCount } from "@/utils/format";

const appState = useAppState();
const tabId = computed(() => appState.activeTabId);
const cfg = computed<TcpConfigModel>(
  () =>
    appState.activeTab?.tcpConfig ?? {
      platformIp: "",
      platformUrl: "",
      platformPort: 0,
      localListenPort: 0,
      forwardEnabled: true,
      hexDisplay: false,
      timeoutSeconds: 3,
    },
);
const status = computed(() => appState.activeStatus);
const totalBytes = computed(() =>
  appState.activeData.reduce((sum, event) => sum + event.payload.length, 0),
);

const platformIp = computed({
  get: () => cfg.value.platformIp,
  set: (value: string) => appState.updateTcpConfig(tabId.value, { platformIp: value }),
});
const platformUrl = computed({
  get: () => cfg.value.platformUrl,
  set: (value: string) => appState.updateTcpConfig(tabId.value, { platformUrl: value }),
});
const hexDisplay = computed({
  get: () => cfg.value.hexDisplay,
  set: (value: boolean) => appState.updateTcpConfig(tabId.value, { hexDisplay: value }),
});
const forwardEnabled = computed({
  get: () => cfg.value.forwardEnabled,
  set: (value: boolean) => {
    appState.updateTcpConfig(tabId.value, { forwardEnabled: value });
    void appState.setForward(tabId.value, value);
  },
});

function patchNumber(
  key: "platformPort" | "localListenPort" | "timeoutSeconds",
  value: unknown,
): void {
  appState.updateTcpConfig(tabId.value, { [key]: Number(value) || 0 });
  if (key === "timeoutSeconds") void appState.setInstanceTimeout(tabId.value, Number(value) || 0);
}

/** 状态语义色映射（仅用于展示）。 */
function statusTone(): "success" | "warning" | "neutral" {
  if (!status.value) return "neutral";
  if (status.value.state === "TIMEOUT" || status.value.state === "ERROR") return "warning";
  return ["CONNECTED", "LISTENING", "RUNNING"].includes(status.value.state) ? "success" : "neutral";
}
</script>

<template>
  <div class="grid grid-cols-1 gap-2 md:grid-cols-2">
    <UCard variant="subtle" :ui="{ header: 'px-2.5 py-1 sm:px-2.5', body: 'p-2 sm:p-2' }">
      <template #header>
        <div class="flex items-center gap-2">
          <span
            class="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary"
          >
            <UIcon name="i-lucide-plug-zap" class="size-4" />
          </span>
          <div class="min-w-0">
            <p class="text-sm font-semibold text-highlighted">与平台连接</p>
            <p class="mt-0.5 text-xs text-muted">作为 TCP 客户端连接中转平台</p>
          </div>
        </div>
      </template>

      <div class="grid grid-cols-1 gap-1.5 sm:grid-cols-[minmax(0,1fr)_5rem_4.5rem]">
        <UFormField label="平台地址" size="sm">
          <UInput
            v-model="platformIp"
            size="sm"
            icon="i-lucide-server"
            placeholder="IP 或域名，如 127.0.0.1"
          />
        </UFormField>
        <UFormField label="URL（可选）" size="sm">
          <UInput v-model="platformUrl" size="sm" placeholder="URL" />
        </UFormField>
        <UFormField label="端口" size="sm">
          <UInput
            type="number"
            min="0"
            size="sm"
            placeholder="端口"
            :model-value="cfg.platformPort || ''"
            @update:model-value="patchNumber('platformPort', $event)"
          />
        </UFormField>
      </div>

      <USeparator class="my-1.5" />

      <div class="flex flex-wrap items-center gap-1.5">
        <UButton
          size="sm"
          color="primary"
          icon="i-lucide-plug"
          label="连接服务器"
          @click="appState.startTcp(tabId, { ...cfg })"
        />
        <UButton
          size="sm"
          variant="outline"
          color="neutral"
          icon="i-lucide-unplug"
          label="断开服务器"
          @click="appState.stopTcp(tabId)"
        />
        <UBadge :color="statusTone()" variant="soft" size="sm" class="max-w-full gap-1.5">
          <span class="inline-block size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
          <span class="truncate">{{ status?.message ?? "未连接" }}</span>
        </UBadge>
      </div>
    </UCard>

    <UCard variant="subtle" :ui="{ header: 'px-2.5 py-1 sm:px-2.5', body: 'p-2 sm:p-2' }">
      <template #header>
        <div class="flex items-center gap-2">
          <span
            class="flex size-6 shrink-0 items-center justify-center rounded-md bg-secondary/10 text-secondary"
          >
            <UIcon name="i-lucide-monitor" class="size-4" />
          </span>
          <div class="min-w-0">
            <p class="text-sm font-semibold text-highlighted">与终端连接</p>
            <p class="mt-0.5 text-xs text-muted">监听本地端口，等待终端接入</p>
          </div>
        </div>
      </template>

      <UFormField label="本地监听端口" size="sm" description="端口被占用会明确报错，不自动改端口">
        <UInput
          type="number"
          min="0"
          size="sm"
          class="w-28"
          placeholder="如 9000"
          :model-value="cfg.localListenPort || ''"
          @update:model-value="patchNumber('localListenPort', $event)"
        />
      </UFormField>

      <USeparator class="my-1.5" />

      <div class="flex flex-wrap items-center gap-1.5">
        <UButton
          size="sm"
          color="primary"
          icon="i-lucide-play"
          label="开始监听"
          @click="appState.startListen(tabId, cfg.localListenPort)"
        />
        <UButton
          size="sm"
          variant="outline"
          color="neutral"
          icon="i-lucide-square"
          label="停止监听"
          @click="appState.stopListen(tabId)"
        />
        <UBadge :color="statusTone()" variant="soft" size="sm" class="gap-1.5">
          <span class="inline-block size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
          {{ status?.terminalConnected ? "终端已接入" : "等待终端接入" }}
        </UBadge>
      </div>
    </UCard>

    <UCard
      variant="soft"
      class="md:col-span-2"
      :ui="{ header: 'px-2.5 py-1 sm:px-2.5', body: 'p-2 sm:p-2' }"
    >
      <template #header>
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-settings-2" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">显示与转发选项</span>
        </div>
      </template>

      <div class="flex flex-wrap items-center gap-x-4 gap-y-1">
        <UCheckbox v-model="hexDisplay" size="sm" label="十六进制显示" />
        <UCheckbox v-model="forwardEnabled" size="sm" label="是否转发" />
        <UFormField label="接收数据超时提示" description="基于连接态，0 表示立即" size="sm">
          <div class="flex items-center gap-2">
            <UInput
              type="number"
              min="0"
              size="sm"
              class="w-20"
              :model-value="cfg.timeoutSeconds"
              @update:model-value="patchNumber('timeoutSeconds', $event)"
            />
            <span class="text-xs text-muted">秒</span>
          </div>
        </UFormField>
        <UBadge variant="subtle" color="neutral" size="sm" icon="i-lucide-database" class="ms-auto">
          本标签累计 {{ formatByteCount(totalBytes) }}
        </UBadge>
      </div>
    </UCard>
  </div>
</template>
