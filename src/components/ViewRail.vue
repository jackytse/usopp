<script setup lang="ts">
import { useAppState } from "@/stores/appState";
import type { MainView } from "@/types/views";

const props = defineProps<{
  modelValue: MainView;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: MainView];
  "toggle-sidebar": [];
  "open-help": [];
  "open-settings": [];
}>();

interface RailItem {
  value: MainView;
  icon: string;
  label: string;
}

const appState = useAppState();

const items: RailItem[] = [
  { value: "overview", icon: "i-lucide-activity", label: "运行概览" },
  { value: "data", icon: "i-lucide-terminal", label: "实时数据" },
  { value: "config", icon: "i-lucide-sliders-horizontal", label: "转发配置" },
  { value: "send", icon: "i-lucide-send", label: "手动发送" },
  { value: "history", icon: "i-lucide-history", label: "发送历史" },
];

function select(view: MainView): void {
  emit("update:modelValue", view);
}
</script>

<template>
  <nav
    class="flex w-14 shrink-0 flex-col items-center gap-1.5 border-r border-[#e2e8f0] bg-[#f8fafc] pt-3 pb-2.5"
    aria-label="主功能导航"
  >
    <UBadge
      size="lg"
      variant="solid"
      color="primary"
      label="U"
      class="mb-3 size-8 justify-center rounded-[9px] px-0 text-base leading-none font-[750] shadow-[0_2px_6px_rgba(37,99,235,.22)]"
      aria-hidden="true"
    />

    <UTooltip text="显示 / 隐藏任务栏" placement="right" :delay="0">
      <UButton
        size="sm"
        square
        variant="ghost"
        color="neutral"
        icon="i-lucide-boxes"
        aria-label="显示或隐藏任务栏"
        class="size-9 shrink-0 rounded-[8px] hover:bg-rail-active"
        :class="!appState.sidebarCollapsed ? 'bg-rail-active text-highlighted' : ''"
        @click="emit('toggle-sidebar')"
      />
    </UTooltip>

    <UTooltip
      v-for="item in items"
      :key="item.value"
      :text="item.label"
      placement="right"
      :delay="0"
    >
      <UButton
        size="sm"
        square
        variant="ghost"
        :color="props.modelValue === item.value ? 'primary' : 'neutral'"
        class="relative size-9 shrink-0 rounded-[8px] hover:bg-rail-active"
        :class="props.modelValue === item.value ? 'bg-accent-soft text-primary' : ''"
        :icon="item.icon"
        :aria-label="item.label"
        :aria-current="props.modelValue === item.value ? 'page' : undefined"
        @click="select(item.value)"
      >
        <span
          v-if="props.modelValue === item.value"
          class="pointer-events-none absolute top-2 bottom-2 left-[-10px] w-[3px] rounded-r-[3px] bg-primary"
          aria-hidden="true"
        />
      </UButton>
    </UTooltip>

    <div class="mt-auto flex flex-col gap-1.5">
      <UTooltip text="使用帮助" placement="right" :delay="0">
        <UButton
          size="sm"
          square
          variant="ghost"
          color="neutral"
          icon="i-lucide-circle-help"
          aria-label="使用帮助"
          class="size-9 shrink-0 rounded-[8px] hover:bg-rail-active"
          @click="emit('open-help')"
        />
      </UTooltip>
      <UTooltip text="设置" placement="right" :delay="0">
        <UButton
          size="sm"
          square
          variant="ghost"
          color="neutral"
          icon="i-lucide-settings-2"
          aria-label="设置"
          class="size-9 shrink-0 rounded-[8px] hover:bg-rail-active"
          @click="emit('open-settings')"
        />
      </UTooltip>
    </div>
  </nav>
</template>
