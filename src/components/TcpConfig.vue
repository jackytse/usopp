<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import { useToast } from "@nuxt/ui/composables";
import { useAppState } from "@/stores/appState";
import type { TcpConfig as TcpConfigModel } from "@/types/relay";
import { formatByteCount } from "@/utils/format";
import RenameTaskDialog from "./RenameTaskDialog.vue";

const appState = useAppState();
const toast = useToast();
const renameOpen = ref(false);
const renameTarget = reactive({ id: "", title: "" });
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

function patchNumber(key: "platformPort" | "localListenPort", value: unknown): void {
  appState.updateTcpConfig(tabId.value, { [key]: Number(value) || 0 });
}

function openRename(): void {
  const tab = appState.activeTab;
  if (!tab) return;
  renameTarget.id = tab.tabId;
  renameTarget.title = tab.title;
  renameOpen.value = true;
}

async function saveParameters(): Promise<void> {
  if (appState.demoMode) {
    toast.add({
      title: "演示模式",
      description: "参数仅在本次演示会话中保留，未写入本机配置。",
      color: "info",
    });
    return;
  }
  if (await appState.savePersistedConfig()) {
    toast.add({ title: "参数已保存", description: "usopp-config.txt 已更新", color: "success" });
  }
}

/** 状态语义色映射（仅用于展示）。 */
function statusTone(): "success" | "warning" | "neutral" {
  if (!status.value) return "neutral";
  if (status.value.state === "ERROR") return "warning";
  return ["CONNECTED", "LISTENING", "RUNNING"].includes(status.value.state) ? "success" : "neutral";
}
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-start gap-3">
      <div class="min-w-0 flex-1">
        <h1 class="text-[17px] font-[650] text-highlighted">转发配置</h1>
        <p class="mt-1 text-xs text-dimmed">每个任务独立承载一个中转实例，配置互不影响</p>
      </div>
      <UButton
        size="sm"
        variant="outline"
        color="neutral"
        icon="i-lucide-pencil"
        label="重命名"
        class="h-8 rounded-[7px] px-3 text-[12.5px]"
        :disabled="!appState.activeTab"
        @click="openRename"
      />
      <UButton
        size="sm"
        variant="outline"
        color="neutral"
        icon="i-lucide-download"
        label="保存参数"
        class="h-8 rounded-[7px] px-3 text-[12.5px]"
        :disabled="!appState.activeTab"
        @click="saveParameters"
      />
    </div>

    <div class="grid grid-cols-1 gap-4 min-[1101px]:grid-cols-2">
      <UCard
        class="rounded-[10px] border border-default bg-default shadow-none"
        :ui="{ header: 'gap-2.5 border-b border-default bg-elevated px-4 py-3', body: 'p-4' }"
      >
        <template #header>
          <span
            class="grid size-7 shrink-0 place-items-center rounded-[7px] bg-accent-soft text-primary"
          >
            <UIcon name="i-lucide-plug-zap" class="size-4" />
          </span>
          <div class="min-w-0">
            <p class="text-[13px] font-[650] text-highlighted">与平台连接</p>
            <p class="mt-0.5 text-[11.5px] text-dimmed">作为 TCP 客户端连接中转平台</p>
          </div>
        </template>

        <div class="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_5rem_4.5rem]">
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
            <UInputNumber
              :min="0"
              size="sm"
              placeholder="端口"
              :model-value="cfg.platformPort || null"
              @update:model-value="patchNumber('platformPort', $event)"
            />
          </UFormField>
        </div>

        <USeparator class="my-3" />

        <div class="flex flex-wrap items-center gap-2">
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
            <span
              class="inline-block size-1.5 shrink-0 rounded-full bg-current"
              aria-hidden="true"
            />
            <span class="truncate">{{ status?.message ?? "未连接" }}</span>
          </UBadge>
        </div>
      </UCard>

      <UCard
        class="rounded-[10px] border border-default bg-default shadow-none"
        :ui="{ header: 'gap-2.5 border-b border-default bg-elevated px-4 py-3', body: 'p-4' }"
      >
        <template #header>
          <span
            class="grid size-7 shrink-0 place-items-center rounded-[7px] bg-accent-soft text-primary"
          >
            <UIcon name="i-lucide-monitor" class="size-4" />
          </span>
          <div class="min-w-0">
            <p class="text-[13px] font-[650] text-highlighted">与终端连接</p>
            <p class="mt-0.5 text-[11.5px] text-dimmed">监听本地端口，等待终端接入</p>
          </div>
        </template>

        <UFormField label="本地监听端口" size="sm" description="端口被占用会明确报错，不自动改端口">
          <UInputNumber
            :min="0"
            size="sm"
            class="w-28"
            placeholder="如 9000"
            :model-value="cfg.localListenPort || null"
            @update:model-value="patchNumber('localListenPort', $event)"
          />
        </UFormField>

        <USeparator class="my-3" />

        <div class="flex flex-wrap items-center gap-2">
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
            <span
              class="inline-block size-1.5 shrink-0 rounded-full bg-current"
              aria-hidden="true"
            />
            {{ status?.terminalConnected ? "终端已接入" : "等待终端接入" }}
          </UBadge>
        </div>
      </UCard>

      <UCard
        class="min-[1101px]:col-span-2 rounded-[10px] border border-default bg-default shadow-none"
        :ui="{ header: 'gap-2.5 border-b border-default bg-elevated px-4 py-3', body: 'p-4' }"
      >
        <template #header>
          <span
            class="grid size-7 shrink-0 place-items-center rounded-[7px] bg-accent-soft text-primary"
          >
            <UIcon name="i-lucide-sliders-horizontal" class="size-4" />
          </span>
          <div class="min-w-0">
            <p class="text-[13px] font-[650] text-highlighted">显示与转发选项</p>
            <p class="mt-0.5 text-[11.5px] text-dimmed">当前任务级的显示与转发行为</p>
          </div>
        </template>

        <div class="flex flex-wrap items-center gap-x-5 gap-y-3">
          <UCheckbox v-model="hexDisplay" size="sm" label="十六进制显示" />
          <UCheckbox v-model="forwardEnabled" size="sm" label="是否转发" />
          <UBadge
            variant="subtle"
            color="neutral"
            size="sm"
            icon="i-lucide-database"
            class="ms-auto"
          >
            本标签累计 {{ formatByteCount(totalBytes) }}
          </UBadge>
        </div>
      </UCard>
    </div>

    <RenameTaskDialog
      v-model:open="renameOpen"
      :tab-id="renameTarget.id"
      :title="renameTarget.title"
    />
  </div>
</template>
