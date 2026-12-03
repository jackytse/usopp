<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import { useToast } from "@nuxt/ui/composables";
import { useAppState } from "@/stores/appState";
import type { RelayMode, TabMeta } from "@/types/relay";
import RenameTaskDialog from "./RenameTaskDialog.vue";

const props = defineProps<{
  collapsed: boolean;
}>();

const emit = defineEmits<{
  "update:collapsed": [value: boolean];
  switch: [tabId: string];
  rename: [tabId: string];
  close: [tabId: string];
}>();

type GroupKey = "running" | "stopped";

interface TaskGroup {
  key: GroupKey;
  label: string;
  items: TabMeta[];
}

const appState = useAppState();
const toast = useToast();
const renameOpen = ref(false);
const renameTarget = reactive({ id: "", title: "" });

const filterText = computed<string>({
  get: () => appState.taskFilter,
  set: (value) => appState.setTaskFilter(value),
});

const ACTIVE_STATES = new Set(["CONNECTED", "LISTENING", "RUNNING"]);

function isRunning(tab: TabMeta): boolean {
  const state = appState.instances[tab.tabId]?.state;
  return state != null && ACTIVE_STATES.has(state);
}

/** 任务树地址：未配置的地址明确显示 —，不编造示例 IP。 */
function endpoint(ip: string, port: number): string {
  return `${ip || "—"}:${port || "—"}`;
}

function addressOf(tab: TabMeta): string {
  if (tab.mode === "TCP") {
    return `${endpoint(tab.tcpConfig.platformIp, tab.tcpConfig.platformPort)} → :${tab.tcpConfig.localListenPort || "—"}`;
  }
  return `:${tab.udpConfig.localPort || "—"} → ${endpoint(tab.udpConfig.terminalIp, tab.udpConfig.terminalPort)}`;
}

function searchTextOf(tab: TabMeta): string {
  return [
    tab.title,
    tab.mode,
    endpoint(tab.tcpConfig.platformIp, tab.tcpConfig.platformPort),
    String(tab.tcpConfig.localListenPort || ""),
    endpoint(tab.udpConfig.platformIp, tab.udpConfig.platformPort),
    endpoint(tab.udpConfig.terminalIp, tab.udpConfig.terminalPort),
    String(tab.udpConfig.localPort || ""),
  ]
    .join(" ")
    .toLowerCase();
}

const filteredTabs = computed<TabMeta[]>(() => {
  const keyword = filterText.value.trim().toLowerCase();
  if (!keyword) return appState.tabs;
  return appState.tabs.filter((tab) => searchTextOf(tab).includes(keyword));
});

const groups = computed<TaskGroup[]>(() => [
  {
    key: "running",
    label: "运行中",
    items: filteredTabs.value.filter(isRunning),
  },
  {
    key: "stopped",
    label: "已停止",
    items: filteredTabs.value.filter((tab) => !isRunning(tab)),
  },
]);

function isGroupOpen(key: GroupKey): boolean {
  // 筛选时自动展开全部分组，避免「有结果却看不见」。
  return filterText.value.trim().length > 0 || !appState.collapsedGroups.includes(key);
}

function toggleGroup(key: GroupKey, open: boolean): void {
  if (filterText.value.trim()) return;
  const next = new Set(appState.collapsedGroups);
  if (open) next.delete(key);
  else next.add(key);
  appState.collapsedGroups = [...next];
}

function statusDotClass(tabId: string): string {
  const state = appState.instances[tabId]?.state;
  if (state === "RUNNING" || state === "CONNECTED" || state === "LISTENING") {
    return "bg-success shadow-[0_0_0_3px_var(--color-success-soft)]";
  }
  if (state === "ERROR") return "bg-warning shadow-[0_0_0_3px_#fffbeb]";
  return "bg-border-accented";
}

/** 任务项左侧的协议图标：TCP 闪电、UDP 无线电，沿用原型的 24px 灰底图标。 */
function modeIcon(mode: RelayMode): string {
  return mode === "TCP" ? "i-lucide-zap" : "i-lucide-radio";
}

function statusLabel(tabId: string): string {
  const state = appState.instances[tabId]?.state;
  if (state === "RUNNING" || state === "CONNECTED" || state === "LISTENING") return "运行中";
  if (state === "ERROR") return "异常";
  if (state === "CONNECTING") return "连接中";
  return "已停止";
}

function selectTab(tabId: string): void {
  appState.switchTab(tabId);
  emit("switch", tabId);
}

function openRename(tab: TabMeta): void {
  renameTarget.id = tab.tabId;
  renameTarget.title = tab.title;
  renameOpen.value = true;
  emit("rename", tab.tabId);
}

function closeTab(tabId: string): void {
  appState.removeTab(tabId);
  emit("close", tabId);
}

function createTask(mode: RelayMode): void {
  appState.addTab(mode);
  appState.setActiveView("config");
  toast.add({
    title: `已新建 ${mode} 任务`,
    description: "请在转发配置中填写真实参数，未预置示例地址。",
    color: "success",
  });
}

const createItems = computed(() => [
  {
    label: "新建 TCP 任务",
    icon: "i-lucide-zap",
    onSelect: () => createTask("TCP" as RelayMode),
  },
  {
    label: "新建 UDP 任务",
    icon: "i-lucide-radio",
    onSelect: () => createTask("UDP" as RelayMode),
  },
]);
</script>

<template>
  <aside
    class="flex shrink-0 flex-col overflow-hidden border-r border-default bg-default transition-[width] duration-200"
    :class="
      props.collapsed ? 'w-0 border-r-0' : 'w-[220px] min-[1000px]:w-[250px] min-[1100px]:w-[288px]'
    "
    aria-label="中转任务树"
  >
    <div
      class="flex h-full min-w-[200px] flex-1 flex-col transition-opacity"
      :class="
        props.collapsed
          ? 'pointer-events-none opacity-0 duration-[80ms]'
          : 'opacity-100 delay-200 duration-150'
      "
      :aria-hidden="props.collapsed ? 'true' : undefined"
    >
      <!-- 原型 .sidebar-head：padding 14px 14px 10px -->
      <div class="shrink-0 px-3.5 pt-3.5 pb-2.5">
        <div class="flex items-center gap-2">
          <h2 class="min-w-0 flex-1 truncate text-[13px] font-[650] text-highlighted">中转任务</h2>
          <UBadge
            size="xs"
            variant="subtle"
            color="neutral"
            class="rounded-full px-1.5 py-px text-[11px] font-normal"
          >
            {{ appState.tabs.length }}
          </UBadge>
          <UTooltip text="收起任务栏">
            <UButton
              size="xs"
              square
              variant="ghost"
              color="neutral"
              icon="i-lucide-panel-left-close"
              aria-label="收起任务栏"
              class="size-[26px] rounded-[6px] text-muted"
              @click="emit('update:collapsed', true)"
            />
          </UTooltip>
          <UDropdownMenu :items="createItems" :content="{ align: 'end', sideOffset: 4 }">
            <UButton
              size="xs"
              square
              variant="ghost"
              color="neutral"
              icon="i-lucide-plus"
              aria-label="新建中转任务"
              class="size-[26px] rounded-[6px] text-muted hover:bg-accent-soft hover:text-primary"
            />
          </UDropdownMenu>
        </div>
      </div>

      <!-- 原型 .filter-wrap：padding 0 14px 12px，输入框高 32px / radius 7px / 13px -->
      <div class="shrink-0 px-3.5 pb-3">
        <div class="relative flex items-center">
          <UInput
            v-model="filterText"
            size="sm"
            icon="i-lucide-search"
            placeholder="筛选任务名称 / 地址 / 协议"
            aria-label="筛选任务"
            :ui="{ base: 'h-8 rounded-[7px] py-0 text-[13px] md:text-[13px]' }"
            class="h-8 min-w-0 flex-1 text-[13px]"
          />
          <UButton
            v-if="filterText"
            size="xs"
            square
            variant="ghost"
            color="neutral"
            icon="i-lucide-x"
            aria-label="清除筛选"
            class="absolute right-1 size-6 rounded-[6px]"
            @click="filterText = ''"
          />
        </div>
      </div>

      <div class="panel-scroll min-h-0 flex-1 space-y-1.5 overflow-y-auto px-2 pb-3">
        <UCollapsible
          v-for="group in groups"
          :key="group.key"
          :open="isGroupOpen(group.key)"
          @update:open="toggleGroup(group.key, $event)"
        >
          <UButton
            size="xs"
            variant="ghost"
            color="neutral"
            block
            class="h-[30px] justify-start gap-1.5 rounded-[6px] px-1.5 text-xs font-semibold text-toned hover:bg-elevated"
          >
            <UIcon
              name="i-lucide-chevron-down"
              class="size-3.5 shrink-0 text-dimmed transition-transform"
              :class="isGroupOpen(group.key) ? '' : '-rotate-90'"
            />
            <span>{{ group.label }}</span>
            <span class="ms-auto text-[11px] font-normal text-dimmed">{{
              group.items.length
            }}</span>
          </UButton>

          <template #content>
            <div>
              <div
                v-for="tab in group.items"
                :key="tab.tabId"
                class="group flex min-h-10 items-center gap-1.5 rounded-[7px] py-1.5 pr-1.5 pl-4 transition-colors"
                :class="
                  tab.tabId === appState.activeTabId
                    ? 'bg-accent-soft text-primary'
                    : 'hover:bg-muted'
                "
                role="button"
                tabindex="0"
                :aria-label="`切换到任务 ${tab.title}`"
                @click="selectTab(tab.tabId)"
                @dblclick="openRename(tab)"
                @keydown.enter="selectTab(tab.tabId)"
              >
                <span
                  class="grid size-6 shrink-0 place-items-center rounded-[6px]"
                  :class="
                    tab.tabId === appState.activeTabId
                      ? 'bg-default text-primary'
                      : 'bg-muted text-muted'
                  "
                >
                  <UIcon :name="modeIcon(tab.mode)" class="size-3.5" />
                </span>
                <span class="min-w-0 flex-1">
                  <span
                    class="block truncate text-[13px] leading-[17px] font-[550]"
                    :class="tab.tabId === appState.activeTabId ? 'text-primary' : 'text-toned'"
                  >
                    {{ tab.title }}
                  </span>
                  <span
                    class="mt-0.5 block truncate font-mono text-[11px] leading-[14px] text-dimmed"
                  >
                    {{ addressOf(tab) }}
                  </span>
                </span>
                <span
                  class="size-[7px] shrink-0 rounded-full"
                  :class="statusDotClass(tab.tabId)"
                  :title="statusLabel(tab.tabId)"
                  aria-hidden="true"
                />
                <UTooltip text="重命名任务（双击任务项）">
                  <UButton
                    size="xs"
                    square
                    variant="ghost"
                    color="neutral"
                    icon="i-lucide-pencil"
                    aria-label="重命名任务"
                    class="hidden size-5 rounded-[5px] text-dimmed hover:bg-brand-100 hover:text-primary group-hover:inline-flex"
                    @click.stop="openRename(tab)"
                  />
                </UTooltip>
                <UTooltip text="关闭任务并释放资源">
                  <UButton
                    size="xs"
                    square
                    variant="ghost"
                    color="neutral"
                    icon="i-lucide-x"
                    aria-label="关闭任务并释放资源"
                    class="hidden size-5 rounded-[5px] text-dimmed hover:bg-muted group-hover:inline-flex"
                    @click.stop="closeTab(tab.tabId)"
                  />
                </UTooltip>
              </div>
            </div>
          </template>
        </UCollapsible>

        <UEmpty
          v-if="appState.tabs.length === 0"
          size="sm"
          icon="i-lucide-folder-open"
          title="还没有中转任务"
          description="点击顶部标签栏的 + 新建 TCP 或 UDP 任务。"
          class="my-6"
        />
        <UEmpty
          v-else-if="filteredTabs.length === 0"
          size="sm"
          icon="i-lucide-search-x"
          title="没有匹配的任务"
          description="试试任务名称、IP、端口或协议关键词。"
          class="my-6"
        />
      </div>

      <div
        class="flex shrink-0 items-center gap-1.5 border-t border-default px-2.5 py-2.5 text-[11px] text-dimmed min-[901px]:gap-2 min-[901px]:px-3.5 min-[901px]:text-[11.5px]"
      >
        <span
          class="size-[7px] shrink-0 rounded-full bg-success shadow-[0_0_0_3px_var(--color-success-soft)]"
          aria-hidden="true"
        />
        <span class="truncate">{{ appState.runningTaskCount }} 个运行中</span>
        <span class="min-w-0 flex-1" />
        <UButton
          size="xs"
          variant="ghost"
          color="primary"
          label="布局说明"
          class="rounded px-0.5 py-0.5 text-[11px] font-normal hover:bg-accent-soft min-[901px]:px-1 min-[901px]:text-[11.5px]"
          @click="appState.helpOpen = true"
        />
      </div>
    </div>

    <RenameTaskDialog
      v-model:open="renameOpen"
      :tab-id="renameTarget.id"
      :title="renameTarget.title"
    />
  </aside>
</template>
