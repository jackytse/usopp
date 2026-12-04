import { configDefaults, defineConfig } from "vitest/config";
import { fileURLToPath, URL } from "node:url";

// 单测环境为 node，源码已无 Vue SFC（UI 层物理移除），无需加载任何 Vue 插件。
//
// 下列 spec 断言根 index.html 中的 classic 原型代码或冻结快照镜像，源码全部保留，
// 仅从 vitest 执行中排除（它们针对的 Vue 侧等价 spec 历史曾补回，现 UI 层已移除）：
//   - WIRED 锚点：configGridOptimistic / qa_exit_persistence
//   - 双 HTML 文案镜像：hexTogglePersistence
//   - 原型代码片段原文执行：messageCounters(msgRR)
//   - 运行时间：uptimeTick
// 说明：直接 import prototypeBridge 的 spec（bridgeRestoreSnapshot /
// bridgeAutoRefresh / listenOptimistic / asyncStatusRefresh / exportCancelled）
// 及 singleClock 因 bridge 源文件保留仍全部通过，故不排除。
const ARCHIVED_PROTOTYPE_SPECS = [
  "src/__tests__/configGridOptimistic.spec.ts",
  "src/__tests__/hexTogglePersistence.spec.ts",
  "src/__tests__/qa_exit_persistence.spec.ts",
  "src/__tests__/uptimeTick.spec.ts",
];

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["src/__tests__/**/*.spec.ts"],
    // 必须合并 Vitest 默认排除项，避免自定义 exclude 覆盖 node_modules/dist 默认行为。
    exclude: [...configDefaults.exclude, ...ARCHIVED_PROTOTYPE_SPECS],
    globals: true,
  },
});
