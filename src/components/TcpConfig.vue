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
  <div class="grid grid-cols-1 gap-2 lg:grid-cols-2">
    <fieldset class="usopp-group">
      <legend class="usopp-group-title">与平台连接</legend>
      <div class="mb-2 flex items-center gap-2">
        <UInput
          v-model="platformIp"
          size="sm"
          placeholder="平台 IP 或域名，如 127.0.0.1"
          class="flex-1"
        />
        <UInput v-model="platformUrl" size="sm" placeholder="URL（可选）" class="w-32" />
        <input
          class="usopp-field w-20"
          type="number"
          min="0"
          placeholder="端口"
          :value="cfg.platformPort || ''"
          @input="patchNumber('platformPort', ($event.target as HTMLInputElement).value)"
        />
      </div>
      <div class="flex items-center gap-2">
        <UButton size="xs" color="primary" @click="appState.startTcp(tabId, { ...cfg })"
          >连接服务器</UButton
        >
        <UButton size="xs" variant="outline" @click="appState.stopTcp(tabId)">断开服务器</UButton>
        <span class="status-dot" :class="statusClass()" />
        <span class="text-[11px] text-slate-500">{{ status?.message ?? "未连接" }}</span>
      </div>
    </fieldset>

    <fieldset class="usopp-group">
      <legend class="usopp-group-title">与终端连接</legend>
      <div class="mb-2 flex items-center gap-2">
        <span class="usopp-label">本地监听端口</span>
        <input
          class="usopp-field w-24"
          type="number"
          min="0"
          placeholder="如 9000"
          :value="cfg.localListenPort || ''"
          @input="patchNumber('localListenPort', ($event.target as HTMLInputElement).value)"
        />
        <span class="text-[11px] text-slate-400">端口被占用会明确报错，不自动改端口</span>
      </div>
      <div class="flex items-center gap-2">
        <UButton size="xs" color="primary" @click="appState.startListen(tabId, cfg.localListenPort)"
          >开始监听</UButton
        >
        <UButton size="xs" variant="outline" @click="appState.stopListen(tabId)">停止监听</UButton>
        <span class="status-dot" :class="statusClass()" />
        <span class="text-[11px] text-slate-500">{{
          status?.terminalConnected ? "终端已接入" : "等待终端接入"
        }}</span>
      </div>
    </fieldset>

    <div class="usopp-panel lg:col-span-2">
      <div class="flex flex-wrap items-center gap-4 text-xs">
        <UCheckbox v-model="hexDisplay" label="十六进制显示" />
        <UCheckbox v-model="forwardEnabled" label="是否转发" />
        <label class="flex items-center gap-1">
          <span class="usopp-label">接收数据超时提示（基于连接态）</span>
          <input
            class="usopp-field w-16"
            type="number"
            min="0"
            :value="cfg.timeoutSeconds"
            @input="patchNumber('timeoutSeconds', ($event.target as HTMLInputElement).value)"
          />
          <span class="usopp-label">秒（0=立即）</span>
        </label>
        <span class="ml-auto text-[11px] text-slate-400"
          >本标签累计 {{ formatByteCount(totalBytes) }}</span
        >
      </div>
    </div>
  </div>
</template>
