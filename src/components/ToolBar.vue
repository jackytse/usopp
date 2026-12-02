<script setup lang="ts">
import { computed, onMounted } from "vue";
import { useToast } from "@nuxt/ui/composables";
import { useAppState } from "@/stores/appState";
import { useUpdater } from "@/composables/useUpdater";
import type { RelayMode } from "@/types/relay";

const appState = useAppState();
const toast = useToast();
const tabId = computed(() => appState.activeTabId);

const {
  phase,
  currentVersion,
  newVersion,
  errorMessage,
  progress,
  isChecking,
  loadCurrentVersion,
  checkForUpdate,
  downloadAndInstall,
  restartApp,
  formatMB,
} = useUpdater();

onMounted(() => {
  void loadCurrentVersion();
});

/** 工具栏上的紧凑状态文案：直接反映当前更新状态机阶段 */
const updateStatusText = computed(() => {
  switch (phase.value) {
    case "checking":
      return "检测中…";
    case "latest":
      return currentVersion.value ? `已是最新 v${currentVersion.value}` : "已是最新";
    case "available":
      return `发现新版本 v${newVersion.value}`;
    case "downloading":
      return progress.value.total
        ? `下载中 ${formatMB(progress.value.downloaded)}/${formatMB(progress.value.total)} MB`
        : `下载中 ${formatMB(progress.value.downloaded)} MB`;
    case "ready":
      return "安装完成，待重启";
    case "error":
      return "更新出错";
    default:
      return "";
  }
});

/** 手动检测：与自动检测共用命令，结果在按钮旁 + toast 同时呈现 */
async function manualCheck(): Promise<void> {
  await checkForUpdate();
  if (phase.value === "error") {
    toast.add({ title: "检测更新失败", description: errorMessage.value, color: "error" });
  } else if (phase.value === "latest") {
    toast.add({ title: "已是最新版本", color: "success" });
  } else if (phase.value === "available") {
    toast.add({
      title: `发现新版本 v${newVersion.value}`,
      color: "info",
      duration: 0,
      actions: [{ label: "立即更新", onClick: () => void startDownload() }],
    });
  }
}

/** 用户确认下载：完成后提示重启，失败弹错误信息 */
async function startDownload(): Promise<void> {
  await downloadAndInstall();
  if (phase.value === "ready") {
    toast.add({
      title: "更新已安装，重启后生效",
      color: "success",
      duration: 0,
      actions: [{ label: "立即重启", onClick: () => void restartApp() }],
    });
  } else if (phase.value === "error") {
    toast.add({ title: "下载安装失败", description: errorMessage.value, color: "error" });
  }
}

async function saveParameters(): Promise<void> {
  if (await appState.savePersistedConfig()) {
    toast.add({ title: "参数已保存", description: "usopp-config.txt 已更新", color: "success" });
  }
}

function setMode(mode: RelayMode): void {
  if (tabId.value) appState.setMode(tabId.value, mode);
}
</script>

<template>
  <div class="flex items-center gap-2 border-b border-slate-200 bg-slate-50 px-3 py-1.5">
    <span class="usopp-label">协议</span>
    <UButton
      v-for="mode in ['TCP', 'UDP'] as RelayMode[]"
      :key="mode"
      size="xs"
      :variant="appState.activeTab?.mode === mode ? 'solid' : 'outline'"
      :color="appState.activeTab?.mode === mode ? 'primary' : 'neutral'"
      :disabled="!tabId"
      @click="setMode(mode)"
    >
      {{ mode }}
    </UButton>
    <span class="mx-1 h-4 w-px bg-slate-300" />
    <UButton
      size="xs"
      variant="outline"
      @click="appState.sendAreaVisible = !appState.sendAreaVisible"
    >
      {{ appState.sendAreaVisible ? "隐藏发送区域" : "显示发送区域" }}
    </UButton>
    <UButton size="xs" variant="outline" :disabled="!tabId" @click="saveParameters">
      保存参数设置
    </UButton>
    <span class="mx-1 h-4 w-px bg-slate-300" />
    <UButton size="xs" variant="outline" :loading="isChecking" @click="manualCheck">
      检查更新
    </UButton>
    <span v-if="updateStatusText" class="text-[11px] text-slate-500">{{ updateStatusText }}</span>
    <UButton v-if="phase === 'available'" size="xs" color="primary" @click="startDownload">
      下载更新
    </UButton>
    <UButton v-if="phase === 'ready'" size="xs" color="primary" @click="restartApp"> 重启 </UButton>
    <span class="ml-auto text-[11px] text-slate-400">每个标签独立承载一个中转实例</span>
  </div>
</template>
