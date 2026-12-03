<script setup lang="ts">
import { computed } from "vue";
import { useAppState } from "@/stores/appState";

const appState = useAppState();

interface DetailRow {
  item: string;
  value: string;
  status: string;
  tone: "ok" | "off" | "warn";
}

const columns = [
  { accessorKey: "item", header: "项目" },
  { accessorKey: "value", header: "当前值" },
  { accessorKey: "status", header: "状态" },
];

function endpoint(ip: string, port: number): string {
  return `${ip || "—"}:${port || "—"}`;
}

const rows = computed<DetailRow[]>(() => {
  const tab = appState.activeTab;
  const status = appState.activeStatus;
  if (!tab) return [];
  const activeStates = ["CONNECTED", "LISTENING", "RUNNING"];
  const running = status != null && activeStates.includes(status.state);
  const abnormal = status?.state === "ERROR";

  if (tab.mode === "TCP") {
    const cfg = tab.tcpConfig;
    return [
      {
        item: "平台地址",
        value: endpoint(cfg.platformIp, cfg.platformPort),
        status: status?.platformConnected ? "已连接" : "未连接",
        tone: abnormal ? "warn" : status?.platformConnected ? "ok" : "off",
      },
      {
        item: "本地监听端口",
        value: `:${cfg.localListenPort || "—"}`,
        status: status?.state === "LISTENING" || status?.state === "RUNNING" ? "监听中" : "未监听",
        tone: abnormal ? "warn" : running ? "ok" : "off",
      },
      {
        item: "终端地址",
        value: "动态接入",
        status: status?.terminalConnected ? "已接入" : "等待接入",
        tone: status?.terminalConnected ? "ok" : "off",
      },
      {
        item: "URL（可选）",
        value: cfg.platformUrl || "—",
        status: cfg.platformUrl ? "已配置" : "未配置",
        tone: cfg.platformUrl ? "ok" : "off",
      },
      {
        item: "转发模式",
        value: cfg.forwardEnabled ? "双向透传" : "仅本地显示",
        status: cfg.forwardEnabled ? "生效中" : "已关闭",
        tone: cfg.forwardEnabled ? "ok" : "off",
      },
    ];
  }

  const cfg = tab.udpConfig;
  return [
    {
      item: "平台地址",
      value: endpoint(cfg.platformIp, cfg.platformPort),
      status: status?.platformConnected ? "已连接" : "未连接",
      tone: abnormal ? "warn" : status?.platformConnected ? "ok" : "off",
    },
    {
      item: "本地端口",
      value: `:${cfg.localPort || "—"}`,
      status: running ? "已开启" : "未开启",
      tone: abnormal ? "warn" : running ? "ok" : "off",
    },
    {
      item: "终端地址（转发目标）",
      value: endpoint(cfg.terminalIp, cfg.terminalPort),
      status: "转发目标",
      tone: cfg.terminalIp ? "ok" : "off",
    },
    {
      item: "URL（可选）",
      value: cfg.platformUrl || "—",
      status: cfg.platformUrl ? "已配置" : "未配置",
      tone: cfg.platformUrl ? "ok" : "off",
    },
    {
      item: "转发模式",
      value: cfg.forwardEnabled ? "双向透传" : "仅本地显示",
      status: cfg.forwardEnabled ? "生效中" : "已关闭",
      tone: cfg.forwardEnabled ? "ok" : "off",
    },
    {
      item: "接收字符限制",
      value: cfg.recvCharLimit > 0 ? `${cfg.recvCharLimit} 字节` : "不限",
      status: "超限仅提示，不截断",
      tone: "off",
    },
  ];
});
</script>

<template>
  <UCard
    class="min-w-0 overflow-hidden rounded-[10px] border border-default bg-default shadow-none"
    :ui="{ body: 'p-0' }"
  >
    <div class="w-full overflow-x-auto">
      <UTable
        :data="rows"
        :columns="columns"
        empty="当前任务暂无连接详情"
        :ui="{
          th: 'bg-elevated px-3.5 py-2.5 text-xs font-medium text-muted',
          td: 'px-3.5 py-2.5 text-[13px]',
        }"
      >
        <template #value-cell="{ row }">
          <span class="font-mono text-highlighted">{{ row.original.value }}</span>
        </template>
        <template #status-cell="{ row }">
          <span
            :class="{
              'text-success': row.original.tone === 'ok',
              'text-warning': row.original.tone === 'warn',
              'text-muted': row.original.tone === 'off',
            }"
          >
            {{ row.original.status }}
          </span>
        </template>
      </UTable>
    </div>
  </UCard>
</template>
