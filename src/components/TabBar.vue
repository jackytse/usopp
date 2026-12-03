<script setup lang="ts">
import { computed } from "vue";
import type { MainView } from "@/types/views";
import type { RelayMode } from "@/types/relay";

const props = defineProps<{
  activeView: MainView;
  unreadData: boolean;
}>();

const emit = defineEmits<{
  "update:activeView": [value: MainView];
  create: [mode: RelayMode];
}>();

interface ViewTabItem {
  label: string;
  icon: string;
  value: MainView;
}

const items: ViewTabItem[] = [
  { label: "概览", icon: "i-lucide-layout-dashboard", value: "overview" },
  { label: "实时数据", icon: "i-lucide-terminal", value: "data" },
  { label: "转发配置", icon: "i-lucide-sliders-horizontal", value: "config" },
  { label: "手动发送", icon: "i-lucide-send", value: "send" },
  { label: "发送历史", icon: "i-lucide-history", value: "history" },
];

const createItems = computed(() => [
  {
    label: "新建 TCP 任务",
    icon: "i-lucide-zap",
    onSelect: () => emit("create", "TCP" as RelayMode),
  },
  {
    label: "新建 UDP 任务",
    icon: "i-lucide-radio",
    onSelect: () => emit("create", "UDP" as RelayMode),
  },
]);

function select(value: string | number): void {
  const next = String(value) as MainView;
  if (items.some((item) => item.value === next)) emit("update:activeView", next);
}
</script>

<template>
  <div
    class="flex h-[46px] min-w-0 shrink-0 items-stretch border-b border-default bg-default px-3.5 min-[1000px]:px-2 compact-tabbar"
  >
    <UTabs
      :model-value="props.activeView"
      :items="items"
      :content="false"
      variant="link"
      size="sm"
      class="min-w-0 flex-1"
      :ui="{
        root: 'min-w-0 flex-1',
        list: 'no-scrollbar h-full min-w-0 gap-0.5 overflow-x-auto rounded-none bg-transparent p-0',
        trigger:
          'h-full shrink-0 rounded-none border-b-2 border-transparent px-3.5 text-[13px] font-normal text-muted hover:bg-elevated hover:text-highlighted data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:font-semibold data-[state=active]:text-primary min-[1000px]:px-2',
        leadingIcon: 'size-3.5',
        indicator: 'hidden',
      }"
      @update:model-value="select"
    >
      <template #trailing="{ item }">
        <span
          v-if="item.value === 'data' && props.unreadData"
          class="size-1.5 shrink-0 rounded-full bg-error"
          aria-label="实时数据有未读报文"
        />
      </template>

      <template #list-trailing>
        <div class="flex h-full shrink-0 items-center ps-1.5">
          <UDropdownMenu :items="createItems" :content="{ align: 'end', sideOffset: 4 }">
            <UButton
              size="xs"
              square
              variant="outline"
              color="neutral"
              icon="i-lucide-plus"
              aria-label="新建中转任务"
              class="size-7 rounded-[6px] text-muted hover:border-primary hover:bg-accent-soft hover:text-primary"
            />
          </UDropdownMenu>
        </div>
      </template>
    </UTabs>
  </div>
</template>
