<script setup lang="ts">
import { computed } from "vue";
import { useAppState } from "@/stores/appState";
import { formatRate, formatThroughput, formatTimestamp } from "@/utils/format";

const appState = useAppState();

interface ChartLine {
  label: string;
  color: string;
  values: number[];
}

const props = defineProps<{
  title: string;
  subtitle?: string;
  series: ChartLine[];
  valueKind: "rate" | "throughput" | "count" | "raw" | "memory";
  max?: number;
  empty?: string;
  emptyDescription?: string;
}>();

const WIDTH = 400;
const HEIGHT = 128;
const LEFT = 38;
const RIGHT = 8;
const TOP = 8;
const BOTTOM = 20;
const PLOT_W = WIDTH - LEFT - RIGHT;
const PLOT_H = HEIGHT - TOP - BOTTOM;

const hasData = computed<boolean>(() => props.series.some((line) => line.values.length > 0));
const showEmpty = computed<boolean>(() => Boolean(props.empty) || !hasData.value);

const axisMax = computed<number>(() => {
  if (props.max != null && props.max > 0) return props.max;
  let largest = 0;
  for (const line of props.series) {
    for (const value of line.values) largest = Math.max(largest, value);
  }
  return Math.max(1, Math.ceil(largest * 1.2));
});

const gridLines = computed(() =>
  [0, 0.5, 1].map((fraction) => ({
    y: TOP + PLOT_H * fraction,
    label: formatAxisValue(axisMax.value * (1 - fraction)),
  })),
);

/** Y 轴刻度只输出数字，单位统一放在右上角 chart-value，与原型一致。 */
function formatAxisValue(value: number): string {
  switch (props.valueKind) {
    case "rate":
    case "memory":
      return value.toFixed(1);
    default:
      return String(Math.round(value));
  }
}

function formatValue(value: number): string {
  switch (props.valueKind) {
    case "rate":
      return formatRate(value);
    case "throughput":
      return formatThroughput(value);
    case "count":
      return `${value.toFixed(1)} 个`;
    case "memory":
      return `${value.toFixed(1)} MB`;
    default:
      return String(Math.round(value));
  }
}

function xAt(index: number, length: number): number {
  if (length <= 1) return LEFT + PLOT_W;
  return LEFT + (index / (length - 1)) * PLOT_W;
}

function yAt(value: number): number {
  const ratio = Math.min(1, Math.max(0, value / axisMax.value));
  return TOP + PLOT_H - ratio * PLOT_H;
}

function pathOf(values: number[]): string {
  if (values.length === 0) return "";
  return values
    .map(
      (value, index) =>
        `${index === 0 ? "M" : "L"}${xAt(index, values.length).toFixed(1)} ${yAt(value).toFixed(1)}`,
    )
    .join(" ");
}

function areaOf(values: number[]): string {
  if (values.length === 0) return "";
  const path = pathOf(values);
  const firstX = xAt(0, values.length).toFixed(1);
  const lastX = xAt(values.length - 1, values.length).toFixed(1);
  const baseline = (TOP + PLOT_H).toFixed(1);
  return `${path} L ${lastX} ${baseline} L ${firstX} ${baseline} Z`;
}

/** X 轴三处时钟刻度：now-26s / now-13s / now，与原型一致用 MM:SS（见原型 HTML 1492-1494 行 .slice(14,19)）。 */
const timeTicks = computed<string[]>(() => {
  const now = appState.nowTick || Date.now();
  return [now - 26_000, now - 13_000, now].map((ms) => formatTimestamp(ms).slice(14, 19));
});

const lastValue = computed<string>(() => {
  const firstWithData = props.series.find((line) => line.values.length > 0);
  if (!firstWithData) return "—";
  return formatValue(firstWithData.values[firstWithData.values.length - 1] ?? 0);
});
</script>

<template>
  <UCard
    class="min-w-0 rounded-[10px] border border-default bg-default shadow-none"
    :ui="{
      header: 'flex items-center justify-between gap-2 border-b-0 px-4 pt-3.5 pb-1.5',
      body: 'px-4 pt-0 pb-2.5',
    }"
  >
    <template #header>
      <p class="sr-only">{{ props.title }}{{ props.subtitle ? ` · ${props.subtitle}` : "" }}</p>
      <div class="flex min-w-0 flex-wrap items-center gap-x-3.5 gap-y-1">
        <span
          v-for="line in props.series"
          :key="line.label"
          class="inline-flex items-center gap-1.5 text-[11.5px] whitespace-nowrap text-muted"
        >
          <span
            class="inline-block h-[3px] w-3.5 rounded-[2px]"
            :style="{ backgroundColor: line.color }"
          />
          {{ line.label }}
        </span>
      </div>
      <span class="shrink-0 text-[11.5px] tabular-nums text-dimmed">
        {{ lastValue }}
      </span>
    </template>

    <div v-if="showEmpty" class="py-3">
      <p class="text-[12.5px] text-dimmed">{{ props.empty ?? "暂无数据" }}</p>
      <p v-if="props.emptyDescription" class="mt-1 text-[11px] leading-4 text-dimmed">
        {{ props.emptyDescription }}
      </p>
    </div>

    <template v-else>
      <svg
        class="chart-svg"
        :viewBox="`0 0 ${WIDTH} ${HEIGHT}`"
        preserveAspectRatio="none"
        role="img"
        :aria-label="`${props.title}趋势图`"
      >
        <g v-for="(line, index) in gridLines" :key="index">
          <line
            class="chart-grid"
            :class="index === 2 ? 'chart-axis' : ''"
            :x1="LEFT"
            :y1="line.y"
            :x2="WIDTH - RIGHT"
            :y2="line.y"
          />
          <text class="chart-label" :x="LEFT - 5" :y="line.y + 3" text-anchor="end">
            {{ line.label }}
          </text>
        </g>

        <g v-for="line in props.series" :key="line.label">
          <path :d="areaOf(line.values)" :fill="line.color" opacity="0.1" />
          <path
            :d="pathOf(line.values)"
            fill="none"
            :stroke="line.color"
            stroke-width="1.8"
            stroke-linejoin="round"
          />
          <circle
            v-if="line.values.length > 0"
            :cx="xAt(line.values.length - 1, line.values.length)"
            :cy="yAt(line.values[line.values.length - 1] ?? 0)"
            r="2.8"
            fill="var(--ui-bg)"
            :stroke="line.color"
            stroke-width="1.8"
          />
        </g>

        <text class="chart-label" :x="LEFT" :y="HEIGHT - 3">{{ timeTicks[0] }}</text>
        <text class="chart-label" :x="LEFT + PLOT_W / 2" :y="HEIGHT - 3" text-anchor="middle">
          {{ timeTicks[1] }}
        </text>
        <text class="chart-label" :x="WIDTH - RIGHT" :y="HEIGHT - 3" text-anchor="end">
          {{ timeTicks[2] }}
        </text>
      </svg>
    </template>
  </UCard>
</template>
