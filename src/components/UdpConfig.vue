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

function statusClass(): string {
  if (!status.value) return "status-dot--idle";
  if (status.value.state === "TIMEOUT" || status.value.state === "ERROR")
    return "status-dot--warning";
  return ["CONNECTED", "LISTENING", "RUNNING"].includes(status.value.state)
    ? "status-dot--running"
    : "status-dot--idle";
}
</script>

<template>
  <div class="grid grid-cols-1 gap-2 lg:grid-cols-3">
    <fieldset class="usopp-group">
      <legend class="usopp-group-title">平台</legend>
      <div class="mb-2 flex flex-col gap-1">
        <UInput v-model="platformIp" size="sm" placeholder="平台 IP 或域名" />
        <UInput v-model="platformUrl" size="sm" placeholder="URL（可选）" />
        <input
          class="usopp-field w-24"
          type="number"
          min="0"
          placeholder="端口"
          :value="cfg.platformPort || ''"
          @input="patchNumber('platformPort', ($event.target as HTMLInputElement).value)"
        />
      </div>
      <div class="flex items-center gap-2">
        <span class="usopp-label">本地端口</span>
        <input
          class="usopp-field w-24"
          type="number"
          min="0"
          :value="cfg.localPort || ''"
          @input="patchNumber('localPort', ($event.target as HTMLInputElement).value)"
        />
      </div>
    </fieldset>

    <fieldset class="usopp-group">
      <legend class="usopp-group-title">终端（转发目标）</legend>
      <div class="mb-2 flex items-center gap-2">
        <UInput v-model="terminalIp" size="sm" placeholder="终端 IP" class="flex-1" />
        <input
          class="usopp-field w-24"
          type="number"
          min="0"
          placeholder="端口"
          :value="cfg.terminalPort || ''"
          @input="patchNumber('terminalPort', ($event.target as HTMLInputElement).value)"
        />
      </div>
      <p class="text-[11px] text-slate-500">
        本地收到的报文转发至此地址；「发送至终端」也发往此地址。
      </p>
    </fieldset>

    <fieldset class="usopp-group">
      <legend class="usopp-group-title">启停与选项</legend>
      <div class="mb-2 flex items-center gap-2">
        <UButton size="xs" color="primary" @click="appState.startUdp(tabId, { ...cfg })"
          >开启UDP</UButton
        >
        <UButton size="xs" variant="outline" @click="appState.stopUdp(tabId)">关闭UDP</UButton>
        <span class="status-dot" :class="statusClass()" />
      </div>
      <div class="mb-2 flex flex-wrap items-center gap-3 text-xs">
        <UCheckbox v-model="hexDisplay" label="十六进制显示" />
        <UCheckbox v-model="forwardEnabled" label="是否转发" />
      </div>
      <div class="flex flex-wrap items-center gap-2 text-xs">
        <label class="flex items-center gap-1">
          <span class="usopp-label">接收字符（字节，0=不限）</span>
          <input
            class="usopp-field w-20"
            type="number"
            min="0"
            :value="cfg.recvCharLimit"
            @input="patchNumber('recvCharLimit', ($event.target as HTMLInputElement).value)"
          />
        </label>
        <label class="flex items-center gap-1">
          <span class="usopp-label">超时秒数</span>
          <input
            class="usopp-field w-16"
            type="number"
            min="0"
            :value="cfg.timeoutSeconds"
            @input="patchNumber('timeoutSeconds', ($event.target as HTMLInputElement).value)"
          />
        </label>
      </div>
      <p class="mt-2 text-[11px] text-slate-500">{{ status?.message ?? "未启动" }}</p>
    </fieldset>
  </div>
</template>
