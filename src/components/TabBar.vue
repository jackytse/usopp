<script setup lang="ts">
import { reactive, ref } from "vue";
import { useAppState } from "@/stores/appState";
import type { RelayMode } from "@/types/relay";

const appState = useAppState();

/** 重命名弹窗状态：只记录当前正在编辑的标签，关闭后即失效。 */
const renameOpen = ref(false);
const renameTargetId = ref("");
const renameState = reactive({ name: "" });

function openRename(tabId: string, current: string): void {
  renameTargetId.value = tabId;
  renameState.name = current;
  renameOpen.value = true;
}

/** 空白名称直接忽略（与 store 的 renameTab 校验一致），不关闭弹窗以便用户重试。 */
function confirmRename(): void {
  const next = renameState.name.trim();
  if (!next || !renameTargetId.value) return;
  appState.renameTab(renameTargetId.value, next);
  renameOpen.value = false;
}

function create(mode: RelayMode): void {
  appState.addTab(mode);
}
</script>

<template>
  <div
    class="flex shrink-0 flex-wrap items-center gap-2 border-b border-muted bg-default px-3 py-2"
  >
    <div class="flex shrink-0 items-center gap-1.5">
      <UButton
        size="sm"
        variant="outline"
        color="neutral"
        icon="i-lucide-plus"
        label="TCP 标签"
        @click="create('TCP')"
      />
      <UButton
        size="sm"
        variant="outline"
        color="neutral"
        icon="i-lucide-plus"
        label="UDP 标签"
        @click="create('UDP')"
      />
    </div>

    <USeparator orientation="vertical" class="mx-0.5 h-5" />

    <div class="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-0.5">
      <div
        v-for="tab in appState.tabs"
        :key="tab.tabId"
        class="flex shrink-0 items-center gap-0.5 rounded-lg border px-1 py-0.5 transition-colors"
        :class="
          tab.tabId === appState.activeTabId
            ? 'border-primary/40 bg-primary/10'
            : 'border-transparent bg-muted/60 hover:bg-accented/60'
        "
      >
        <UTooltip text="单击切换 · 双击重命名">
          <UButton
            size="sm"
            :variant="tab.tabId === appState.activeTabId ? 'soft' : 'ghost'"
            :color="tab.tabId === appState.activeTabId ? 'primary' : 'neutral'"
            class="max-w-44"
            @click="appState.switchTab(tab.tabId)"
            @dblclick="openRename(tab.tabId, tab.title)"
          >
            <span class="truncate">{{ tab.title }}</span>
            <UBadge
              size="xs"
              variant="subtle"
              :color="tab.mode === 'TCP' ? 'info' : 'warning'"
              class="ms-1.5 shrink-0"
            >
              {{ tab.mode }}
            </UBadge>
          </UButton>
        </UTooltip>
        <UTooltip text="重命名标签">
          <UButton
            size="xs"
            square
            variant="ghost"
            color="neutral"
            icon="i-lucide-pencil"
            aria-label="重命名标签"
            @click="openRename(tab.tabId, tab.title)"
          />
        </UTooltip>
        <UTooltip text="关闭标签并释放资源">
          <UButton
            size="xs"
            square
            variant="ghost"
            color="neutral"
            icon="i-lucide-x"
            aria-label="关闭标签并释放资源"
            @click.stop="appState.removeTab(tab.tabId)"
          />
        </UTooltip>
      </div>
      <span v-if="appState.tabs.length === 0" class="px-1 text-xs text-muted">
        暂无标签，请新建 TCP 或 UDP 中转任务
      </span>
    </div>
  </div>

  <UModal
    v-model:open="renameOpen"
    title="重命名标签"
    description="设置易识别的名称，便于在多标签间快速定位。"
  >
    <template #body>
      <UForm :state="renameState" class="space-y-2" @submit="confirmRename">
        <UFormField label="标签名称" name="name" hint="1 - 40 个字符" required>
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
    <template #footer="{ close }">
      <div class="flex w-full justify-end gap-2">
        <UButton size="sm" color="neutral" variant="ghost" label="取消" @click="close" />
        <UButton
          size="sm"
          color="primary"
          label="保存"
          :disabled="!renameState.name.trim()"
          @click="confirmRename"
        />
      </div>
    </template>
  </UModal>
</template>
