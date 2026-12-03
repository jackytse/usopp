<script setup lang="ts">
import { computed } from "vue";
import type { DownloadProgress, UpdatePhase } from "@/composables/useUpdater";

/** 顶栏更新操作区：状态由 AppTopBar 的 useUpdater 实例提供，避免重复状态机。 */
const props = defineProps<{
  phase: UpdatePhase;
  currentVersion: string;
  newVersion: string;
  errorMessage: string;
  progress: DownloadProgress;
  isChecking: boolean;
  isDownloading: boolean;
}>();

const emit = defineEmits<{
  check: [];
  download: [];
  restart: [];
}>();

const statusText = computed<string>(() => {
  switch (props.phase) {
    case "checking":
      return "检测中…";
    case "latest":
      return props.currentVersion ? `已是最新 v${props.currentVersion}` : "已是最新";
    case "available":
      return `发现新版本 v${props.newVersion}`;
    case "downloading":
      return props.progress.total
        ? `下载中 ${formatMB(props.progress.downloaded)}/${formatMB(props.progress.total)} MB`
        : `下载中 ${formatMB(props.progress.downloaded)} MB`;
    case "ready":
      return "安装完成，待重启";
    case "error":
      return "更新出错";
    default:
      return props.currentVersion ? `v${props.currentVersion}` : "";
  }
});

const tone = computed<"success" | "warning" | "error" | "neutral">(() => {
  if (props.phase === "latest" || props.phase === "ready") return "success";
  if (props.phase === "available") return "warning";
  if (props.phase === "error") return "error";
  return "neutral";
});

const percent = computed<number | null>(() => {
  const total = props.progress.total;
  if (!total || total <= 0) return null;
  return Math.min(100, Math.round((props.progress.downloaded / total) * 100));
});

function formatMB(bytes: number): string {
  return (bytes / 1024 / 1024).toFixed(1);
}
</script>

<template>
  <div class="flex items-center gap-1">
    <UBadge
      v-if="statusText"
      :color="tone"
      variant="subtle"
      size="sm"
      class="h-6 max-w-44 truncate rounded-full border border-default bg-default px-2.5 text-[11.5px] font-normal"
    >
      {{ statusText }}
    </UBadge>
    <UProgress
      v-if="props.isDownloading"
      :model-value="percent"
      size="xs"
      color="primary"
      class="hidden w-16 lg:flex"
      aria-label="更新下载进度"
    />
    <UTooltip
      :text="
        props.phase === 'error' ? `检查更新（${props.errorMessage || '未知错误'}）` : '检查更新'
      "
    >
      <UButton
        size="xs"
        square
        variant="ghost"
        color="neutral"
        icon="i-lucide-refresh-cw"
        aria-label="检查更新"
        :loading="props.isChecking"
        @click="emit('check')"
      />
    </UTooltip>
    <UTooltip v-if="props.phase === 'available'" text="下载并安装更新">
      <UButton
        size="xs"
        square
        variant="ghost"
        color="primary"
        icon="i-lucide-download"
        aria-label="下载并安装更新"
        @click="emit('download')"
      />
    </UTooltip>
    <UTooltip v-if="props.phase === 'ready'" text="重启应用">
      <UButton
        size="xs"
        square
        variant="ghost"
        color="primary"
        icon="i-lucide-rotate-ccw"
        aria-label="重启应用"
        @click="emit('restart')"
      />
    </UTooltip>
  </div>
</template>
