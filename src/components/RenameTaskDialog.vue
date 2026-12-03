<script setup lang="ts">
import { reactive, watch } from "vue";
import { useAppState } from "@/stores/appState";

const props = defineProps<{
  open: boolean;
  tabId: string;
  title: string;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
}>();

const appState = useAppState();
const renameState = reactive({ name: "" });

watch(
  () => props.open,
  (open) => {
    if (open) renameState.name = props.title;
  },
);

function close(): void {
  emit("update:open", false);
}

/** 空白名称直接忽略（与 store 的 renameTab 校验一致），不关闭弹窗以便用户重试。 */
function confirm(): void {
  const next = renameState.name.trim();
  if (!next || !props.tabId) return;
  appState.renameTab(props.tabId, next);
  close();
}
</script>

<template>
  <UModal
    :open="props.open"
    title="重命名任务"
    description="设置易识别的名称，便于在多个中转任务间快速定位。"
    @update:open="emit('update:open', $event)"
  >
    <template #body>
      <UForm :state="renameState" class="space-y-2" @submit="confirm">
        <UFormField label="任务名称" name="name" hint="1 - 40 个字符" required>
          <UInput
            v-model="renameState.name"
            size="sm"
            icon="i-lucide-pencil"
            maxlength="40"
            autofocus
            placeholder="例如：现场 A 通道"
            class="w-full"
          />
        </UFormField>
      </UForm>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton size="sm" color="neutral" variant="ghost" label="取消" @click="close" />
        <UButton
          size="sm"
          color="primary"
          label="保存"
          :disabled="!renameState.name.trim()"
          @click="confirm"
        />
      </div>
    </template>
  </UModal>
</template>
