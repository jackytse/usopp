<script setup lang="ts">
import { watch } from "vue";
import { useToast } from "@nuxt/ui/composables";
import { useAppState } from "@/stores/appState";

const appState = useAppState();
const toast = useToast();

watch(
  () => appState.lastError,
  (error) => {
    if (!error) return;
    toast.add({
      title: error.code === 4007 ? "接收字节超限" : "操作失败",
      description: `${error.message}（code=${error.code}）`,
      color: error.code === 4007 ? "warning" : "error",
    });
  },
);
</script>

<template>
  <!-- 提示由 Nuxt UI UApp 的 toast 容器统一渲染，本组件不输出可见节点。 -->
  <span class="hidden" aria-hidden="true" />
</template>
