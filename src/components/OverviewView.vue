<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import { useToast } from "@nuxt/ui/composables";
import { useAppState } from "@/stores/appState";
import type { OverviewSubTab, SystemEventTone } from "@/types/views";
import { formatByteCount, formatTimestamp, formatUptime } from "@/utils/format";
import ActivityCharts from "./ActivityCharts.vue";
import ConnectionDetailTable from "./ConnectionDetailTable.vue";
import RenameTaskDialog from "./RenameTaskDialog.vue";
import pkg from "../../package.json";

const appState = useAppState();
const toast = useToast();
const renameOpen = ref(false);
const renameTarget = reactive({ id: "", title: "" });

const subTab = computed<OverviewSubTab>({
  get: () => appState.overviewSubTab,
  set: (value) => appState.setOverviewSubTab(value),
});

const activeConfig = computed(() => {
  const tab = appState.activeTab;
  if (!tab) return null;
  return tab.mode === "TCP" ? tab.tcpConfig : tab.udpConfig;
});

function endpoint(ip: string, port: number): string {
  return `${ip || "—"}:${port || "—"}`;
}

const subtitle = computed<string>(() => {
  const tab = appState.activeTab;
  if (!tab) return "—";
  if (tab.mode === "TCP") {
    const cfg = tab.tcpConfig;
    return `TCP · 平台 ${endpoint(cfg.platformIp, cfg.platformPort)} → 本地 :${cfg.localListenPort || "—"}`;
  }
  const cfg = tab.udpConfig;
  return `UDP · 平台 ${endpoint(cfg.platformIp, cfg.platformPort)} · 本地 :${cfg.localPort || "—"} → 终端 ${endpoint(cfg.terminalIp, cfg.terminalPort)}`;
});

const stateText = computed<string>(() => {
  const state = appState.activeStatus?.state;
  const map: Record<string, string> = {
    IDLE: "已停止",
    CONNECTING: "连接中",
    CONNECTED: "平台已连接",
    LISTENING: "监听中",
    RUNNING: "双向透传中",
    ERROR: "连接异常",
  };
  return state ? (map[state] ?? state) : "未初始化";
});

const statusTone = computed<SystemEventTone>(() => {
  const state = appState.activeStatus?.state;
  if (state === "ERROR") return "warn";
  if (state === "CONNECTED" || state === "LISTENING" || state === "RUNNING") return "ok";
  return "off";
});

const isRunning = computed<boolean>(() => statusTone.value === "ok");
const appVersion = pkg.version;
const runBadgeText = computed<string>(() => {
  if (statusTone.value === "ok") return "转发中";
  if (statusTone.value === "warn") return "连接异常";
  return "已停止";
});

const rrCount = computed<number>(
  () => appState.activeData.filter((event) => event.direction === "RR").length,
);
const lrCount = computed<number>(
  () => appState.activeData.filter((event) => event.direction === "LR").length,
);
const totalBytes = computed<number>(() =>
  appState.activeData.reduce((sum, event) => sum + event.payload.length, 0),
);

const connectionHint = computed<string>(() => {
  const count = appState.activeConnCount;
  if (count === 2) return "平台与终端均已连接";
  if (count === 1) return "仅一端连接";
  return "两端均未连接";
});

interface StatItem {
  label: string;
  value: string;
  hint: string;
}

const uptimeHint = computed<string>(() => {
  const uptime = appState.activeUptime;
  if (uptime == null) return "当前未运行 / 无运行起点";
  return `自 ${formatTimestamp(appState.nowTick - uptime).slice(11, 19)} 起`;
});

/** 四张指标卡共用外框与分隔线；数据仍全部来自当前任务的实时状态。 */
const stats = computed<StatItem[]>(() => [
  {
    label: "运行时间",
    value: formatUptime(appState.activeUptime),
    hint: uptimeHint.value,
  },
  {
    label: "收发报文",
    value: String(rrCount.value + lrCount.value),
    hint: `RR ${rrCount.value} · LR ${lrCount.value} · 连接事件 ${appState.activeSystemEvents.length}`,
  },
  {
    label: "转发流量",
    value: formatByteCount(totalBytes.value),
    hint: "本任务累计，未截断",
  },
  {
    label: "连接状态",
    value: `${appState.activeConnCount} / 2`,
    hint: connectionHint.value,
  },
]);

function openRename(): void {
  const tab = appState.activeTab;
  if (!tab) return;
  renameTarget.id = tab.tabId;
  renameTarget.title = tab.title;
  renameOpen.value = true;
}

function refresh(): void {
  appState.tickCharts();
  toast.add({ title: "已刷新当前任务状态与统计", color: "success" });
}

async function toggleRun(): Promise<void> {
  const wasRunning = isRunning.value;
  const ok = await appState.toggleActiveRun();
  toast.add({
    title: ok ? (wasRunning ? "转发已停止" : "转发已启动") : "启停失败",
    description: ok ? "状态以当前任务的连接态为准。" : "请查看错误提示后重试。",
    color: ok ? "success" : "error",
  });
}
</script>

<template>
  <div class="flex flex-col gap-5 p-4 min-[901px]:px-6 min-[901px]:pt-5 min-[901px]:pb-7">
    <div class="flex flex-wrap items-start gap-3">
      <div class="min-w-0 flex-1">
        <h1
          class="flex min-w-0 items-center gap-1.5 truncate text-xl font-[650] tracking-[-0.01em] text-highlighted"
        >
          {{ appState.activeTab?.title ?? "未选择任务" }}
          <UButton
            size="xs"
            square
            variant="ghost"
            color="neutral"
            icon="i-lucide-pencil"
            aria-label="重命名当前任务"
            class="size-6 shrink-0 rounded-md text-dimmed hover:bg-accent-soft hover:text-primary"
            @click="openRename"
          />
        </h1>
        <p class="mt-1 truncate font-mono text-xs text-dimmed">{{ subtitle }}</p>
        <div class="mt-2 flex flex-wrap gap-1.5">
          <UBadge
            size="xs"
            variant="subtle"
            color="primary"
            class="h-[21px] rounded-md border border-accent-border bg-accent-soft px-2 font-mono text-[11px] font-normal text-primary"
          >
            {{ appState.activeTab?.mode ?? "—" }} v{{ appVersion }}
          </UBadge>
          <UBadge
            size="xs"
            variant="subtle"
            :color="statusTone === 'ok' ? 'success' : statusTone === 'warn' ? 'warning' : 'neutral'"
            class="h-[21px] gap-1.5 rounded-md border px-2 text-[11px] font-normal"
          >
            <span
              class="inline-block size-1.5 shrink-0 rounded-full bg-current"
              aria-hidden="true"
            />
            {{ runBadgeText }}
          </UBadge>
          <UBadge
            size="xs"
            variant="subtle"
            color="neutral"
            class="h-[21px] rounded-md border border-transparent bg-muted px-2 font-mono text-[11px] font-normal text-muted"
          >
            {{ activeConfig?.forwardEnabled ? "双向透传" : "仅显示不转发" }}
          </UBadge>
        </div>
      </div>

      <div class="flex shrink-0 items-center gap-2">
        <UButton
          size="sm"
          variant="outline"
          color="neutral"
          icon="i-lucide-refresh-cw"
          label="刷新"
          class="h-8 rounded-[7px] px-3 text-[12.5px] font-[550]"
          @click="refresh"
        />
        <UButton
          size="sm"
          variant="solid"
          color="primary"
          :icon="isRunning ? 'i-lucide-square' : 'i-lucide-play'"
          :label="isRunning ? '暂停转发' : '启动转发'"
          class="h-8 rounded-[7px] px-3 text-[12.5px] font-[550]"
          @click="toggleRun"
        />
      </div>
    </div>

    <div
      class="grid grid-cols-2 overflow-hidden rounded-[10px] border border-default bg-default min-[901px]:grid-cols-4"
    >
      <div
        v-for="(stat, index) in stats"
        :key="stat.label"
        class="border-default px-3.5 py-3 min-[901px]:px-5 min-[901px]:pt-4 min-[901px]:pb-[17px]"
        :class="[
          index % 2 === 1 ? 'border-r-0 min-[901px]:border-r' : 'border-r',
          index === 3 ? 'border-r-0' : '',
          index < 2 ? 'border-b min-[901px]:border-b-0' : '',
        ]"
      >
        <p class="text-[12.5px] text-muted">{{ stat.label }}</p>
        <p
          class="mt-1.5 text-[25px] leading-[1.1] font-[620] tracking-[-0.02em] tabular-nums text-highlighted min-[901px]:mt-[7px] max-[900px]:text-[22px]"
        >
          {{ stat.value }}
        </p>
        <p class="mt-1.5 text-[11.5px] text-dimmed min-[901px]:mt-1.5 max-[900px]:text-[11px]">
          {{ stat.hint }}
        </p>
      </div>
    </div>

    <UTabs
      v-model="subTab"
      :items="[
        { label: '活动', value: 'activity' },
        { label: '连接详情', value: 'detail' },
      ]"
      :content="false"
      variant="link"
      size="sm"
      :ui="{
        root: 'items-start',
        list: 'w-full justify-start gap-[22px] border-b border-default',
        trigger:
          'rounded-none border-b-2 border-transparent px-px pb-2.5 text-[13px] font-normal text-muted hover:bg-transparent hover:text-highlighted data-[state=active]:border-error data-[state=active]:bg-transparent data-[state=active]:font-semibold data-[state=active]:text-error',
        indicator: 'hidden',
      }"
    />

    <div v-show="subTab === 'activity'">
      <ActivityCharts />
    </div>
    <div v-show="subTab === 'detail'">
      <ConnectionDetailTable />
    </div>

    <RenameTaskDialog
      v-model:open="renameOpen"
      :tab-id="renameTarget.id"
      :title="renameTarget.title"
    />
  </div>
</template>
