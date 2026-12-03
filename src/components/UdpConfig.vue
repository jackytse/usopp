<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import { useToast } from "@nuxt/ui/composables";
import { useAppState } from "@/stores/appState";
import type { UdpConfig as UdpConfigModel } from "@/types/relay";
import RenameTaskDialog from "./RenameTaskDialog.vue";

const appState = useAppState();
const toast = useToast();
const renameOpen = ref(false);
const renameTarget = reactive({ id: "", title: "" });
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
  key: "platformPort" | "localPort" | "terminalPort" | "recvCharLimit",
  value: unknown,
): void {
  const number = Number(value) || 0;
  appState.updateUdpConfig(tabId.value, { [key]: number });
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
            <UIcon name="i-lucide-server" class="size-4" />
          </span>
          <div class="min-w-0">
            <p class="text-[13px] font-[650] text-highlighted">平台</p>
            <p class="mt-0.5 text-[11.5px] text-dimmed">远端 UDP 地址与本地监听端口</p>
          </div>
        </template>

        <div class="flex flex-col gap-3">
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
          <div class="grid grid-cols-2 gap-3">
            <UFormField label="平台端口" size="sm">
              <UInputNumber
                :min="0"
                size="sm"
                placeholder="端口"
                :model-value="cfg.platformPort || null"
                @update:model-value="patchNumber('platformPort', $event)"
              />
            </UFormField>
            <UFormField label="本地端口" size="sm">
              <UInputNumber
                :min="0"
                size="sm"
                :model-value="cfg.localPort || null"
                @update:model-value="patchNumber('localPort', $event)"
              />
            </UFormField>
          </div>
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
            <p class="text-[13px] font-[650] text-highlighted">终端（转发目标）</p>
            <p class="mt-0.5 text-[11.5px] text-dimmed">本地报文的转发目的地</p>
          </div>
        </template>

        <UFormField label="终端地址" size="sm">
          <UFieldGroup size="sm" class="w-full">
            <UInput v-model="terminalIp" size="sm" placeholder="终端 IP" class="min-w-0 flex-1" />
            <UInputNumber
              :min="0"
              size="sm"
              class="w-20"
              placeholder="端口"
              :model-value="cfg.terminalPort || null"
              @update:model-value="patchNumber('terminalPort', $event)"
            />
          </UFieldGroup>
        </UFormField>
        <p class="mt-2 text-[11.5px] leading-5 text-dimmed">
          本地收到的报文转发至此地址；「发送至终端」也发往此地址。
        </p>
      </UCard>

      <UCard
        class="min-[1101px]:col-span-2 rounded-[10px] border border-default bg-default shadow-none"
        :ui="{ header: 'gap-2.5 border-b border-default bg-elevated px-4 py-3', body: 'p-4' }"
      >
        <template #header>
          <span
            class="grid size-7 shrink-0 place-items-center rounded-[7px] bg-accent-soft text-primary"
          >
            <UIcon name="i-lucide-radio" class="size-4" />
          </span>
          <div class="min-w-0">
            <p class="text-[13px] font-[650] text-highlighted">启停与选项</p>
            <p class="mt-0.5 text-[11.5px] text-dimmed">启动 UDP 实例并调整显示行为</p>
          </div>
        </template>

        <div class="flex flex-wrap items-center gap-2">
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
            <span
              class="inline-block size-1.5 shrink-0 rounded-full bg-current"
              aria-hidden="true"
            />
            {{ status?.message ?? "未启动" }}
          </UBadge>
        </div>

        <USeparator class="my-3" />

        <div class="flex flex-wrap items-center gap-x-5 gap-y-3">
          <UCheckbox v-model="hexDisplay" size="sm" label="十六进制显示" />
          <UCheckbox v-model="forwardEnabled" size="sm" label="是否转发" />
          <UFormField label="接收字符（字节）" description="0 = 不限" size="sm">
            <UInputNumber
              :min="0"
              size="sm"
              class="w-24"
              :model-value="cfg.recvCharLimit"
              @update:model-value="patchNumber('recvCharLimit', $event)"
            />
          </UFormField>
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
