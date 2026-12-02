import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import ui from "@nuxt/ui/vite";
import { fileURLToPath, URL } from "node:url";

// Vite+（vp CLI）内置 Vite 8；Nuxt UI 的 Vite 插件在其上注册组件自动导入。
export default defineConfig({
  plugins: [vue(), ui()],
  // 源码统一用 @/ 导入；dev server 与 vitest 需使用同一套别名，否则 dev 报
  // "Failed to resolve import @/..."（单测因 vitest.config.ts 单独配了别名而掩盖该问题）。
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
  },
  build: {
    target: "es2022",
  },
});
