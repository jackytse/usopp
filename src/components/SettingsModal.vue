<script setup lang="ts">
import { computed, ref } from "vue";
import { defineShortcuts, useToast } from "@nuxt/ui/composables";
import { useAppState } from "@/stores/appState";
import { useSettingsStore } from "@/stores/settings";
import { useUpdater, type UpdateChannel } from "@/composables/useUpdater";
import { createDefaultSettings } from "@/types/relay";
import { isMacOS } from "@/utils/platform";

type SectionKey = "general" | "relay" | "display" | "shortcuts" | "update" | "data" | "about";

interface NavItem {
  label: string;
  value: SectionKey;
  icon: string;
  keywords: string;
  /** 竖向无 children 的叶子项渲染为 NavigationMenuLink，只触发 onSelect。 */
  onSelect?: (event: Event) => void;
}

const appState = useAppState();
const settings = useSettingsStore();
const toast = useToast();
const section = ref<SectionKey>("general");

/** 设置搜索是会话级状态：关闭弹窗不清空，仅应用重启回到默认值。 */
const search = computed<string>({
  get: () => appState.settingsSearch,
  set: (value) => appState.setSettingsSearch(value),
});

const {
  phase,
  channel,
  currentVersion,
  newVersion,
  errorMessage,
  progress,
  isChecking,
  isDownloading,
  loadCurrentVersion,
  setChannel,
  checkForUpdate,
  downloadAndInstall,
  restartApp,
} = useUpdater();

void loadCurrentVersion();

const navItems: NavItem[] = [
  {
    label: "通用",
    value: "general",
    icon: "i-lucide-sliders-horizontal",
    keywords: "通用 语言 字体 开机 托盘",
  },
  { label: "快捷键", value: "shortcuts", icon: "i-lucide-keyboard", keywords: "快捷键 键盘" },
  { label: "关于", value: "about", icon: "i-lucide-info", keywords: "关于 版本 技术栈" },
  {
    label: "连接与转发",
    value: "relay",
    icon: "i-lucide-plug",
    keywords: "转发 协议 十六进制 滚动 显示发送区域",
  },
  {
    label: "界面与显示",
    value: "display",
    icon: "i-lucide-monitor",
    keywords: "界面 显示 系统事件 状态栏",
  },
  { label: "更新", value: "update", icon: "i-lucide-refresh-cw", keywords: "更新 版本 渠道" },
  {
    label: "数据管理",
    value: "data",
    icon: "i-lucide-database",
    keywords: "数据 配置 保存 历史 日志 恢复默认",
  },
];

/**
 * 竖向无 children 的项由 NavigationMenuLink 渲染，v-model 不会被 AccordionTrigger 更新，
 * 因此每个 leaf 必须显式带 onSelect。用 item.value 本身，避免写死分区或复制列表导致键盘失效。
 */
const filteredNav = computed<NavItem[]>(() => {
  const keyword = search.value.trim().toLowerCase();
  const matched = keyword
    ? navItems.filter((item) => `${item.label} ${item.keywords}`.toLowerCase().includes(keyword))
    : navItems;
  return matched.map((item) => ({
    ...item,
    onSelect: () => {
      section.value = item.value;
    },
  }));
});

const sectionLabel = computed<string>(
  () => navItems.find((item) => item.value === section.value)?.label ?? "通用",
);

const modifier = computed<string>(() => (isMacOS() ? "⌘" : "Ctrl"));

/** 只展示下方 defineShortcuts 真正绑定的五个键位。 */
const shortcuts = computed(() => [
  { title: "新建 TCP 任务", keys: [modifier.value, "Shift", "T"] },
  { title: "新建 UDP 任务", keys: [modifier.value, "Shift", "U"] },
  { title: "启动 / 停止转发", keys: [modifier.value, "Enter"] },
  { title: "清空当前任务显示区", keys: [modifier.value, "K"] },
  { title: "切换到手动发送", keys: [modifier.value, "Shift", "S"] },
]);

// meta 在非 macOS 自动映射为 Ctrl（defineShortcuts 内部处理）。
defineShortcuts({
  meta_shift_t: () => {
    appState.addTab("TCP");
    appState.setActiveView("config");
  },
  meta_shift_u: () => {
    appState.addTab("UDP");
    appState.setActiveView("config");
  },
  meta_enter: () => {
    void appState.toggleActiveRun();
  },
  meta_k: () => {
    appState.clearData();
  },
  meta_shift_s: () => {
    appState.setActiveView("send");
  },
});

const channelItems = computed(() => [
  {
    label: "稳定版",
    icon: channel.value === "stable" ? "i-lucide-circle-check" : "i-lucide-circle",
    onSelect: () => setChannel("stable" as UpdateChannel),
  },
  {
    label: "预览版",
    icon: channel.value === "beta" ? "i-lucide-circle-check" : "i-lucide-circle",
    onSelect: () => setChannel("beta" as UpdateChannel),
  },
]);

const downloadPercent = computed<number | null>(() => {
  const total = progress.value.total;
  if (!total || total <= 0) return null;
  return Math.min(100, Math.round((progress.value.downloaded / total) * 100));
});

const updateStatusText = computed<string>(() => {
  switch (phase.value) {
    case "checking":
      return "检测中…";
    case "latest":
      return currentVersion.value ? `已是最新 v${currentVersion.value}` : "已是最新";
    case "available":
      return `发现新版本 v${newVersion.value}`;
    case "downloading":
      return "下载中…";
    case "ready":
      return "安装完成，待重启";
    case "error":
      return errorMessage.value || "更新出错";
    default:
      return currentVersion.value ? `当前 v${currentVersion.value}` : "版本未获取";
  }
});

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

async function resetSettings(): Promise<void> {
  settings.hydrate(createDefaultSettings());
  await saveParameters();
}

async function clearAllHistory(): Promise<void> {
  const ok = await appState.clearAllSendHistory();
  toast.add({
    title: ok ? "所有任务的发送历史已清空" : "清空失败",
    color: ok ? "success" : "error",
  });
}

function clearAllLogs(): void {
  appState.clearAllData();
  toast.add({
    title: "所有任务的数据区已清空",
    description: "连接、草稿与发送历史不受影响。",
    color: "success",
  });
}

async function manualCheck(): Promise<void> {
  if (appState.demoMode) {
    toast.add({ title: "演示模式", description: "不检查真实更新。", color: "info" });
    return;
  }
  await checkForUpdate();
  if (phase.value === "error") {
    toast.add({ title: "检测更新失败", description: errorMessage.value, color: "error" });
  }
}

async function startDownload(): Promise<void> {
  if (appState.demoMode) {
    toast.add({ title: "演示模式", description: "不下载真实更新包。", color: "info" });
    return;
  }
  await downloadAndInstall();
  if (phase.value === "ready") {
    toast.add({ title: "更新已安装，重启后生效", color: "success", duration: 0 });
  } else if (phase.value === "error") {
    toast.add({ title: "下载安装失败", description: errorMessage.value, color: "error" });
  }
}

async function restartFromSettings(): Promise<void> {
  if (appState.demoMode) {
    toast.add({ title: "演示模式", description: "不重启真实应用。", color: "info" });
    return;
  }
  await restartApp();
}

function resetSection(): void {
  section.value = "general";
  search.value = "";
}
</script>

<template>
  <UModal
    v-model:open="appState.settingsOpen"
    title="设置"
    scrollable
    :ui="{
      content: 'max-h-[88vh] sm:h-[min(660px,88vh)] sm:max-w-[980px]',
      body: 'p-0 sm:p-0',
      header: 'px-5 py-4',
    }"
  >
    <template #header>
      <div class="flex min-w-0 items-center gap-2.5">
        <span
          class="grid size-7 shrink-0 place-items-center rounded-[7px] bg-accent-soft text-primary"
        >
          <UIcon name="i-lucide-settings-2" class="size-4" />
        </span>
        <h2 class="truncate text-base font-[650] text-highlighted">设置</h2>
        <UBadge
          size="xs"
          variant="subtle"
          color="neutral"
          class="h-6 rounded-full border border-default bg-muted px-2.5 text-[11px] font-normal"
        >
          {{ sectionLabel }}
        </UBadge>
      </div>
    </template>

    <template #body>
      <div class="flex min-h-0 flex-col sm:flex-row">
        <aside
          class="w-full shrink-0 border-b border-default bg-elevated p-3 sm:w-[218px] sm:border-b-0 sm:border-e"
        >
          <UInput
            v-model="search"
            size="sm"
            icon="i-lucide-search"
            placeholder="搜索设置项"
            aria-label="搜索设置项"
            class="mb-2 w-full"
          />
          <UNavigationMenu
            v-model="section"
            orientation="vertical"
            type="single"
            :items="filteredNav"
            variant="pill"
            color="primary"
            class="w-full"
          />
          <UEmpty
            v-if="filteredNav.length === 0"
            size="sm"
            icon="i-lucide-search-x"
            title="没有匹配的设置项"
            class="my-3"
          />
        </aside>

        <UForm
          :state="settings"
          class="panel-scroll min-w-0 flex-1 overflow-y-auto bg-[#fafafa] p-4 sm:px-5 sm:py-4"
          @submit="saveParameters"
        >
          <template v-if="section === 'general'">
            <p class="mb-3 text-xs text-muted">
              下列设置项直接绑定应用既有配置字段，修改即时生效；点击「保存参数」后写入本机配置。
            </p>
            <UCard
              class="rounded-xl border border-default bg-default shadow-none"
              :ui="{ body: 'p-0' }"
            >
              <p class="border-b border-default px-3 py-2 text-xs font-semibold text-highlighted">
                原型未落地项
              </p>
              <p class="px-3 py-3 text-xs leading-5 text-muted">
                语言、字体、开机启动、托盘、防休眠、代理、主题、紧凑模式、自动重连与保留条数均需系统权限、
                后端能力或新持久化字段，本版本不展示对应开关，避免出现无效控件。
              </p>
            </UCard>
          </template>

          <template v-else-if="section === 'relay'">
            <div class="space-y-3">
              <UCard
                class="rounded-xl border border-default bg-default shadow-none"
                :ui="{ body: 'p-1' }"
              >
                <template #header>
                  <span class="px-3 pt-2 text-xs font-semibold text-highlighted"
                    >新建任务默认值</span
                  >
                </template>
                <div class="space-y-1 px-3 pb-2">
                  <USwitch v-model="settings.forwardDefault" label="默认开启转发" />
                  <USwitch v-model="settings.hexDisplayDefault" label="默认十六进制显示" />
                </div>
              </UCard>

              <UCard
                class="rounded-xl border border-default bg-default shadow-none"
                :ui="{ body: 'p-1' }"
              >
                <template #header>
                  <span class="px-3 pt-2 text-xs font-semibold text-highlighted">界面与兼容</span>
                </template>
                <div class="space-y-1 px-3 pb-2">
                  <USwitch v-model="settings.autoScroll" label="报文自动滚动" />
                  <USwitch
                    v-model="appState.sendAreaVisible"
                    label="显示手动发送区域（兼容项）"
                    description="字段保留以兼容旧配置；v2 五个视图常驻，不再用于隐藏页面。"
                  />
                </div>
              </UCard>
            </div>
          </template>

          <template v-else-if="section === 'display'">
            <UCard
              class="rounded-xl border border-default bg-default shadow-none"
              :ui="{ body: 'p-1' }"
            >
              <template #header>
                <span class="px-3 pt-2 text-xs font-semibold text-highlighted">连接事件</span>
              </template>
              <div class="space-y-1 px-3 pb-2">
                <USwitch
                  v-model="appState.showSystemEvents"
                  label="在数据区显示系统事件"
                  description="会话级开关；关闭仅影响显示，导出日志始终包含系统事件。"
                />
              </div>
            </UCard>
          </template>

          <template v-else-if="section === 'shortcuts'">
            <UCard
              class="rounded-xl border border-default bg-default shadow-none"
              :ui="{ body: 'p-0' }"
            >
              <template #header>
                <span class="px-3 pt-2 text-xs font-semibold text-highlighted">键盘快捷键</span>
              </template>
              <div class="px-3 pb-2">
                <div
                  v-for="item in shortcuts"
                  :key="item.title"
                  class="flex items-center justify-between gap-3 border-b border-default py-2 text-xs last:border-0"
                >
                  <span class="text-highlighted">{{ item.title }}</span>
                  <span class="flex shrink-0 items-center gap-1">
                    <UBadge
                      v-for="key in item.keys"
                      :key="key"
                      size="xs"
                      variant="outline"
                      color="neutral"
                    >
                      {{ key }}
                    </UBadge>
                  </span>
                </div>
              </div>
            </UCard>
          </template>

          <template v-else-if="section === 'update'">
            <div class="space-y-3">
              <UCard
                class="rounded-xl border border-default bg-default shadow-none"
                :ui="{ body: 'p-1' }"
              >
                <template #header>
                  <span class="px-3 pt-2 text-xs font-semibold text-highlighted">版本</span>
                </template>
                <div class="space-y-2 px-3 pb-3">
                  <p class="text-xs text-muted">当前版本：{{ updateStatusText }}</p>
                  <div class="flex flex-wrap items-center gap-2">
                    <UButton
                      size="sm"
                      variant="outline"
                      color="neutral"
                      icon="i-lucide-refresh-cw"
                      label="检查更新"
                      :loading="isChecking"
                      @click="manualCheck"
                    />
                    <UButton
                      v-if="phase === 'available'"
                      size="sm"
                      color="primary"
                      icon="i-lucide-download"
                      label="下载并安装"
                      @click="startDownload"
                    />
                    <UButton
                      v-if="phase === 'ready'"
                      size="sm"
                      color="primary"
                      icon="i-lucide-rotate-ccw"
                      label="立即重启"
                      @click="restartFromSettings"
                    />
                  </div>
                  <UProgress
                    v-if="isDownloading"
                    :model-value="downloadPercent"
                    size="xs"
                    color="primary"
                    aria-label="更新下载进度"
                  />
                </div>
              </UCard>

              <UCard
                class="rounded-xl border border-default bg-default shadow-none"
                :ui="{ body: 'p-1' }"
              >
                <template #header>
                  <span class="px-3 pt-2 text-xs font-semibold text-highlighted">更新偏好</span>
                </template>
                <div class="space-y-1 px-3 pb-3">
                  <USwitch v-model="settings.autoCheckUpdate" label="启动后自动检查更新" />
                  <div class="flex items-center justify-between gap-2 py-1">
                    <span class="text-xs text-highlighted">更新渠道</span>
                    <UDropdownMenu :items="channelItems">
                      <UButton
                        size="xs"
                        variant="outline"
                        color="neutral"
                        :label="channel === 'beta' ? '预览版' : '稳定版'"
                        trailing-icon="i-lucide-chevron-down"
                      />
                    </UDropdownMenu>
                  </div>
                  <p class="text-[11px] text-muted">渠道存于本机 localStorage，不写入配置文件。</p>
                </div>
              </UCard>
            </div>
          </template>

          <template v-else-if="section === 'data'">
            <UCard
              class="rounded-xl border border-default bg-default shadow-none"
              :ui="{ body: 'p-1' }"
            >
              <template #header>
                <span class="px-3 pt-2 text-xs font-semibold text-highlighted">本地数据</span>
              </template>
              <div class="space-y-2 px-3 pb-3">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <span class="text-xs text-muted"
                    >保存任务结构、配置与发送历史到 usopp-config.txt</span
                  >
                  <UButton
                    size="sm"
                    color="primary"
                    icon="i-lucide-save"
                    label="保存参数"
                    @click="saveParameters"
                  />
                </div>
                <USeparator />
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <span class="text-xs text-muted">清空所有任务的发送历史（会落盘）</span>
                  <UButton
                    size="sm"
                    variant="outline"
                    color="neutral"
                    label="清空历史"
                    @click="clearAllHistory"
                  />
                </div>
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <span class="text-xs text-muted">清空所有任务的数据区与图表，不影响连接</span>
                  <UButton
                    size="sm"
                    variant="outline"
                    color="neutral"
                    label="清空日志"
                    @click="clearAllLogs"
                  />
                </div>
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <span class="text-xs text-muted">仅恢复既有六个全局设置字段的默认值</span>
                  <UButton
                    size="sm"
                    variant="ghost"
                    color="neutral"
                    label="恢复默认"
                    @click="resetSettings"
                  />
                </div>
              </div>
            </UCard>
          </template>

          <template v-else-if="section === 'about'">
            <div class="space-y-3">
              <UCard
                class="rounded-xl border border-default bg-default shadow-none"
                :ui="{ body: 'p-3' }"
              >
                <div class="flex items-center gap-3">
                  <span
                    class="flex size-10 items-center justify-center rounded-xl bg-primary text-[20px] font-[750] text-inverted shadow-[0_2px_8px_rgba(37,99,235,.22)]"
                  >
                    U
                  </span>
                  <div class="min-w-0">
                    <p class="text-[14px] font-[650] text-highlighted">Usopp</p>
                    <p class="text-[11.5px] leading-[1.6] text-muted">
                      TCP/UDP 数据中转工具 · 平台与终端之间的双向透明转发<br />
                      Tauri v2 + Vue 3 + Vite+ · 当前版本 {{ currentVersion || "未获取" }}
                    </p>
                  </div>
                </div>
              </UCard>
              <UCard
                class="rounded-xl border border-default bg-default shadow-none"
                :ui="{ body: 'p-1' }"
              >
                <div class="flex items-center justify-between gap-2 px-3 py-2">
                  <span class="text-xs text-highlighted">使用帮助</span>
                  <UButton
                    size="sm"
                    variant="outline"
                    color="neutral"
                    label="打开帮助"
                    trailing-icon="i-lucide-arrow-up-right"
                    @click="
                      appState.settingsOpen = false;
                      appState.helpOpen = true;
                    "
                  />
                </div>
              </UCard>
            </div>
          </template>
        </UForm>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full flex-wrap items-center justify-between gap-2">
        <span class="text-[11px] text-muted"> 修改即时生效；设置随「保存参数」写入本机配置。 </span>
        <div class="flex gap-2">
          <UButton
            size="sm"
            variant="ghost"
            color="neutral"
            label="重置导航"
            @click="resetSection"
          />
          <UButton
            size="sm"
            color="primary"
            icon="i-lucide-save"
            label="保存参数"
            @click="saveParameters"
          />
        </div>
      </div>
    </template>
  </UModal>
</template>
