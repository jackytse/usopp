<script setup lang="ts">
import SettingsModal from "./SettingsModal.vue";

/**
 * v1 内嵌设置视图的兼容壳：v2 设置中心改为浮层，
 * 任何仍引用本组件的调用方都会打开同一个真实设置弹窗。
 */
const open = defineModel<boolean>("open", { default: false });
</script>

<template>
  <SettingsModal v-model:open="open" />
</template>
