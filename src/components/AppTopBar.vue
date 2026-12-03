<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import type { Window as TauriWindow } from "@tauri-apps/api/window";
import { useToast } from "@nuxt/ui/composables";
import { useAppState } from "@/stores/appState";
import { useUpdater } from "@/composables/useUpdater";
import { isDesktopRuntime, isMacOS, isWindows } from "@/utils/platform";
import pkg from "../../package.json";

const appState = useAppState();
const toast = useToast();
const {
  currentVersion,
  phase,
  newVersion,
  errorMessage,
  isChecking,
  loadCurrentVersion,
  checkForUpdate,
} = useUpdater();
/** 版本号取自真实 package.json；桌面运行时优先用 Tauri 读取到的版本。 */
const versionLabel = (): string => `v${currentVersion.value || pkg.version}`;
const desktop = isDesktopRuntime();
/** macOS 原生红黄绿按钮由系统绘制，左侧留出其占位区，不画假按钮。 */
const macInset = desktop && isMacOS();
/** 仅 Windows 绘制应用内窗口按钮；macOS 用原生按钮，其他平台不显示。 */
const showWindowControls = desktop && isWindows();
const maximized = ref(false);

let appWindow: TauriWindow | null = null;

async function syncMaximized(): Promise<void> {
  if (!appWindow) return;
  try {
    maximized.value = await appWindow.isMaximized();
  } catch {
    maximized.value = false;
  }
}

function handleResize(): void {
  void syncMaximized();
}

onMounted(async () => {
  void loadCurrentVersion();
  if (!desktop) return;
  try {
    // 浏览器 dev 不加载窗口模块，避免无 Tauri IPC 时触发异常。
    const windowModule = await import("@tauri-apps/api/window");
    appWindow = windowModule.getCurrentWindow();
    await syncMaximized();
    window.addEventListener("resize", handleResize);
  } catch {
    appWindow = null;
  }
});

onBeforeUnmount(() => {
  window.removeEventListener("resize", handleResize);
});

async function minimize(): Promise<void> {
  try {
    await appWindow?.minimize();
  } catch {
    // 桌面窗口不可用时静默降级，不影响页面内操作。
  }
}

async function toggleMaximize(): Promise<void> {
  try {
    await appWindow?.toggleMaximize();
    await syncMaximized();
  } catch {
    // 桌面窗口不可用时静默降级。
  }
}

async function closeWindow(): Promise<void> {
  try {
    await appWindow?.close();
  } catch {
    // 桌面窗口不可用时静默降级。
  }
}

function toggleDemo(): void {
  appState.setDemoMode(!appState.demoMode);
}

async function manualCheck(): Promise<void> {
  if (appState.demoMode) {
    toast.add({ title: "演示模式", description: "不检查真实更新。", color: "info" });
    return;
  }
  await checkForUpdate();
  if (phase.value === "error") {
    toast.add({ title: "检测更新失败", description: errorMessage.value, color: "error" });
  } else if (phase.value === "latest") {
    toast.add({ title: "已是最新版本", color: "success" });
  } else if (phase.value === "available") {
    toast.add({ title: `发现新版本 v${newVersion.value}`, color: "info" });
  }
}
</script>

<template>
  <header
    class="relative z-20 flex h-[42px] shrink-0 items-center justify-between gap-3.5 border-b border-[#e2e8f0] bg-[#f8fafc] px-4 select-none compact-titlebar"
    data-tauri-drag-region
  >
    <div
      class="flex min-w-0 shrink-0 items-center gap-3.5"
      :class="macInset ? 'ps-[78px]' : 'ps-0'"
      data-tauri-drag-region
    >
      <span class="text-[13px] font-[650] tracking-[0.01em] whitespace-nowrap text-highlighted">
        Usopp
      </span>
      <span class="hidden text-xs whitespace-nowrap text-dimmed sm:inline"
        >TCP/UDP 数据中转工具</span
      >
    </div>

    <div class="flex min-w-0 items-center gap-2" data-tauri-drag-region="false">
      <UTooltip
        :text="
          appState.demoMode ? '退出演示模式并恢复真实数据' : '载入原型示例数据（不影响本机配置）'
        "
      >
        <UButton
          size="xs"
          :variant="appState.demoMode ? 'subtle' : 'outline'"
          :color="appState.demoMode ? 'primary' : 'neutral'"
          :icon="appState.demoMode ? 'i-lucide-circle-check' : 'i-lucide-circle-dot'"
          :label="appState.demoMode ? '演示模式 ON' : '演示模式 OFF'"
          aria-label="切换演示模式"
          :aria-pressed="appState.demoMode"
          class="h-6 rounded-full border px-2.5 text-[11.5px] font-normal"
          @click="toggleDemo"
        />
      </UTooltip>
      <UBadge
        size="sm"
        variant="subtle"
        color="neutral"
        class="h-6 rounded-full border border-default bg-default px-2.5 text-[11.5px] font-normal text-muted"
      >
        {{ versionLabel() }}
      </UBadge>
      <UTooltip text="检测更新">
        <UButton
          size="xs"
          variant="solid"
          color="primary"
          icon="i-lucide-download"
          :label="isChecking ? '检测中…' : '检测更新'"
          aria-label="检测更新"
          :loading="isChecking"
          class="h-6 rounded-full bg-primary px-2.5 text-[11.5px] font-normal text-inverted"
          @click="manualCheck"
        />
      </UTooltip>
      <template v-if="showWindowControls">
        <USeparator orientation="vertical" class="mx-1 h-5" />
        <UTooltip text="最小化窗口">
          <UButton
            size="xs"
            square
            variant="ghost"
            color="neutral"
            icon="i-lucide-minus"
            aria-label="最小化窗口"
            @click="minimize"
          />
        </UTooltip>
        <UTooltip :text="maximized ? '还原窗口' : '最大化窗口'">
          <UButton
            size="xs"
            square
            variant="ghost"
            color="neutral"
            :icon="maximized ? 'i-lucide-copy' : 'i-lucide-square'"
            :aria-label="maximized ? '还原窗口' : '最大化窗口'"
            @click="toggleMaximize"
          />
        </UTooltip>
        <UTooltip text="关闭窗口">
          <UButton
            size="xs"
            square
            variant="ghost"
            color="neutral"
            icon="i-lucide-x"
            aria-label="关闭窗口"
            class="hover:bg-error/10 hover:text-error"
            @click="closeWindow"
          />
        </UTooltip>
      </template>
    </div>
  </header>
</template>
