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
  isDownloading,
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

/** 下载进度百分比；没有 Content-Length 时返回 null，UProgress 显示不确定态。 */
const downloadPercent = computed<number | null>(() => {
  const total = progress.value.total;
  if (!total || total <= 0) return null;
  return Math.min(100, Math.round((progress.value.downloaded / total) * 100));
});

/** 仅用于状态徽标的语义色映射，不改变更新状态机本身。 */
const updateTone = computed(() => {
  switch (phase.value) {
    case "latest":
    case "ready":
      return "success" as const;
    case "available":
      return "warning" as const;
    case "error":
      return "error" as const;
    default:
      return "neutral" as const;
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
  <div
    class="flex shrink-0 flex-wrap items-center gap-2 border-b border-muted bg-muted/30 px-3 py-2"
  >
    <span class="text-xs font-medium text-muted">协议</span>
    <UFieldGroup size="sm">
      <UButton
        v-for="mode in ['TCP', 'UDP'] as RelayMode[]"
        :key="mode"
        :variant="appState.activeTab?.mode === mode ? 'solid' : 'outline'"
        :color="appState.activeTab?.mode === mode ? 'primary' : 'neutral'"
        :disabled="!tabId"
        :label="mode"
        @click="setMode(mode)"
      />
    </UFieldGroup>

    <USeparator orientation="vertical" class="mx-1 h-5" />

    <UButton
      size="sm"
      variant="outline"
      color="neutral"
      :icon="appState.sendAreaVisible ? 'i-lucide-eye-off' : 'i-lucide-eye'"
      :label="appState.sendAreaVisible ? '隐藏发送区域' : '显示发送区域'"
      @click="appState.sendAreaVisible = !appState.sendAreaVisible"
    />
    <UTooltip text="将当前所有标签的参数写入 usopp-config.txt">
      <UButton
        size="sm"
        variant="outline"
        color="neutral"
        icon="i-lucide-save"
        label="保存参数"
        :disabled="!tabId"
        @click="saveParameters"
      />
    </UTooltip>

    <USeparator orientation="vertical" class="mx-1 h-5" />

    <UButton
      size="sm"
      variant="outline"
      color="neutral"
      icon="i-lucide-refresh-cw"
      label="检查更新"
      :loading="isChecking"
      @click="manualCheck"
    />
    <UBadge
      v-if="updateStatusText"
      :color="updateTone"
      variant="soft"
      size="sm"
      class="max-w-64 truncate"
    >
      <span
        class="me-1.5 inline-block size-1.5 shrink-0 rounded-full bg-current"
        aria-hidden="true"
      />
      {{ updateStatusText }}
    </UBadge>
    <UProgress
      v-if="isDownloading"
      :model-value="downloadPercent"
      size="xs"
      color="primary"
      class="w-24"
      aria-label="更新下载进度"
    />
    <UButton
      v-if="phase === 'available'"
      size="sm"
      color="primary"
      icon="i-lucide-download"
      label="下载更新"
      @click="startDownload"
    />
    <UButton
      v-if="phase === 'ready'"
      size="sm"
      color="primary"
      icon="i-lucide-rotate-ccw"
      label="重启应用"
      @click="restartApp"
    />

    <span class="ms-auto hidden items-center gap-1.5 text-xs text-muted xl:flex">
      <UIcon name="i-lucide-info" class="size-3.5" />
      每个标签独立承载一个中转实例
    </span>
  </div>
</template>
