<script setup lang="ts">
import { computed } from "vue";
import { useAppState } from "@/stores/appState";
import type { UdpConfig as UdpConfigModel } from "@/types/relay";

const appState = useAppState();
const tabId = computed(() => appState.activeTabId);
const cfg = computed<UdpConfigModel>(
  () =>
    appState.activeTab?.udpConfig ?? {
      platformIp: "",
      platformUrl: "",
      platformPort: 0,
      localPort: 0,
      terminalIp: "",
      terminalPort: 0,
      recvCharLimit: 0,
      forwardEnabled: true,
      hexDisplay: false,
      timeoutSeconds: 3,
    },
);
const status = computed(() => appState.activeStatus);

const platformIp = computed({
  get: () => cfg.value.platformIp,
  set: (value: string) => appState.updateUdpConfig(tabId.value, { platformIp: value }),
});
const platformUrl = computed({
  get: () => cfg.value.platformUrl,
  set: (value: string) => appState.updateUdpConfig(tabId.value, { platformUrl: value }),
});
const terminalIp = computed({
  get: () => cfg.value.terminalIp,
  set: (value: string) => appState.updateUdpConfig(tabId.value, { terminalIp: value }),
});
const hexDisplay = computed({
  get: () => cfg.value.hexDisplay,
  set: (value: boolean) => appState.updateUdpConfig(tabId.value, { hexDisplay: value }),
});
const forwardEnabled = computed({
  get: () => cfg.value.forwardEnabled,
  set: (value: boolean) => {
    appState.updateUdpConfig(tabId.value, { forwardEnabled: value });
    void appState.setForward(tabId.value, value);
  },
});

function patchNumber(
  key: "platformPort" | "localPort" | "terminalPort" | "recvCharLimit" | "timeoutSeconds",
  value: unknown,
): void {
  const number = Number(value) || 0;
  appState.updateUdpConfig(tabId.value, { [key]: number });
  if (key === "timeoutSeconds") void appState.setInstanceTimeout(tabId.value, number);
}

/** 状态语义色映射（仅用于展示）。 */
function statusTone(): "success" | "warning" | "neutral" {
  if (!status.value) return "neutral";
  if (status.value.state === "TIMEOUT" || status.value.state === "ERROR") return "warning";
  return ["CONNECTED", "LISTENING", "RUNNING"].includes(status.value.state) ? "success" : "neutral";
}
</script>

<template>
  <div class="grid grid-cols-1 gap-2 lg:grid-cols-3">
    <UCard variant="subtle" :ui="{ header: 'px-2.5 py-1 sm:px-2.5', body: 'p-2 sm:p-2' }">
      <template #header>
        <div class="flex items-center gap-2">
          <span
            class="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary"
          >
            <UIcon name="i-lucide-server" class="size-4" />
          </span>
          <div class="min-w-0">
            <p class="text-sm font-semibold text-highlighted">平台</p>
            <p class="mt-0.5 text-xs text-muted">远端 UDP 地址与本地监听端口</p>
          </div>
        </div>
      </template>

      <div class="flex flex-col gap-1.5">
        <UFormField label="平台地址" size="sm">
          <UInput
            v-model="platformIp"
            size="sm"
            icon="i-lucide-globe"
            placeholder="平台 IP 或域名"
          />
        </UFormField>
        <UFormField label="URL（可选）" size="sm">
          <UInput v-model="platformUrl" size="sm" placeholder="URL（可选）" />
        </UFormField>
        <div class="grid grid-cols-2 gap-1.5">
          <UFormField label="平台端口" size="sm">
            <UInput
              type="number"
              min="0"
              size="sm"
              placeholder="端口"
              :model-value="cfg.platformPort || ''"
              @update:model-value="patchNumber('platformPort', $event)"
            />
          </UFormField>
          <UFormField label="本地端口" size="sm">
            <UInput
              type="number"
              min="0"
              size="sm"
              :model-value="cfg.localPort || ''"
              @update:model-value="patchNumber('localPort', $event)"
            />
          </UFormField>
        </div>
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
            <p class="text-sm font-semibold text-highlighted">终端（转发目标）</p>
            <p class="mt-0.5 text-xs text-muted">本地报文的转发目的地</p>
          </div>
        </div>
      </template>

      <UFormField label="终端地址" size="sm">
        <UFieldGroup size="sm" class="w-full">
          <UInput v-model="terminalIp" size="sm" placeholder="终端 IP" class="min-w-0 flex-1" />
          <UInput
            type="number"
            min="0"
            size="sm"
            class="w-20"
            placeholder="端口"
            :model-value="cfg.terminalPort || ''"
            @update:model-value="patchNumber('terminalPort', $event)"
          />
        </UFieldGroup>
      </UFormField>
      <p class="mt-1 text-xs leading-4 text-muted">
        本地收到的报文转发至此地址；「发送至终端」也发往此地址。
      </p>
    </UCard>

    <UCard variant="soft" :ui="{ header: 'px-2.5 py-1 sm:px-2.5', body: 'p-2 sm:p-2' }">
      <template #header>
        <div class="flex items-center gap-2">
          <span
            class="flex size-6 shrink-0 items-center justify-center rounded-md bg-warning/10 text-warning"
          >
            <UIcon name="i-lucide-radio" class="size-4" />
          </span>
          <div class="min-w-0">
            <p class="text-sm font-semibold text-highlighted">启停与选项</p>
            <p class="mt-0.5 text-xs text-muted">启动 UDP 实例并调整显示行为</p>
          </div>
        </div>
      </template>

      <div class="flex flex-wrap items-center gap-1.5">
        <UButton
          size="sm"
          color="primary"
          icon="i-lucide-play"
          label="开启 UDP"
          @click="appState.startUdp(tabId, { ...cfg })"
        />
        <UButton
          size="sm"
          variant="outline"
          color="neutral"
          icon="i-lucide-square"
          label="关闭 UDP"
          @click="appState.stopUdp(tabId)"
        />
        <UBadge :color="statusTone()" variant="soft" size="sm" class="gap-1.5">
          <span class="inline-block size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
          {{ status?.message ?? "未启动" }}
        </UBadge>
      </div>

      <USeparator class="my-1.5" />

      <div class="flex flex-wrap items-center gap-x-4 gap-y-1">
        <UCheckbox v-model="hexDisplay" size="sm" label="十六进制显示" />
        <UCheckbox v-model="forwardEnabled" size="sm" label="是否转发" />
      </div>

      <div class="mt-1 grid grid-cols-2 gap-1.5">
        <UFormField label="接收字符（字节）" description="0 = 不限" size="sm">
          <UInput
            type="number"
            min="0"
            size="sm"
            :model-value="cfg.recvCharLimit"
            @update:model-value="patchNumber('recvCharLimit', $event)"
          />
        </UFormField>
        <UFormField label="超时秒数" size="sm">
          <UInput
            type="number"
            min="0"
            size="sm"
            :model-value="cfg.timeoutSeconds"
            @update:model-value="patchNumber('timeoutSeconds', $event)"
          />
        </UFormField>
      </div>
    </UCard>
  </div>
</template>
