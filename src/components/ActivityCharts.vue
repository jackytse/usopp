<script setup lang="ts">
import { computed } from "vue";
import { useAppState } from "@/stores/appState";
import { seriesToPoints } from "@/utils/chart";
import ChartCard from "./ChartCard.vue";

const appState = useAppState();

/** 所有曲线只读当前任务的 1 秒桶序列；切任务自动切换到该任务自己的序列。 */
const rateRr = computed(() => seriesToPoints(appState.activeChartSeries.buckets, "rr"));
const rateLr = computed(() => seriesToPoints(appState.activeChartSeries.buckets, "lr"));
const connections = computed(() =>
  seriesToPoints(appState.activeChartSeries.buckets, "connections"),
);
const bytesRr = computed(() => seriesToPoints(appState.activeChartSeries.buckets, "rrBytes"));
const bytesLr = computed(() => seriesToPoints(appState.activeChartSeries.buckets, "lrBytes"));
/** 真实模式为 null → 空态；演示模式为确定性采样点 → 紫色曲线。 */
const memorySamples = computed<number[]>(() => appState.activeChartSeries.memorySamples ?? []);
</script>

<template>
  <div class="grid grid-cols-1 gap-4 min-[1101px]:grid-cols-2">
    <ChartCard
      title="报文速率"
      subtitle="最近 30 个 1 秒桶 · 事件流派生"
      value-kind="rate"
      :max="8"
      :series="[
        { label: 'RR 平台→终端', color: 'var(--chart-rr)', values: rateRr },
        { label: 'LR 终端→平台', color: 'var(--chart-lr)', values: rateLr },
      ]"
    />

    <ChartCard
      title="连接数"
      subtitle="每秒采样 platform + terminal 布尔量"
      value-kind="count"
      :max="2"
      :series="[{ label: '活动连接', color: 'var(--chart-conn)', values: connections }]"
    />

    <ChartCard
      title="内存占用"
      subtitle="当前无系统指标数据源"
      :empty="memorySamples.length ? undefined : '暂无数据源 / 未采集'"
      :empty-description="
        memorySamples.length
          ? undefined
          : '事件流不含内存字段，后端也无系统指标命令；不使用演示曲线。'
      "
      value-kind="memory"
      :max="4"
      :series="[{ label: 'Memory', color: 'var(--chart-mem)', values: memorySamples }]"
    />

    <ChartCard
      title="网络吞吐"
      subtitle="应用层转发吞吐（RR / LR），非系统网卡指标"
      value-kind="throughput"
      :max="2"
      :series="[
        { label: 'Network Input', color: 'var(--chart-net)', values: bytesRr },
        { label: 'Network Output', color: 'var(--chart-net-out)', values: bytesLr },
      ]"
    />
  </div>
</template>
