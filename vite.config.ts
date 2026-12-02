import { defineConfig, type Plugin } from "vite";
import vue from "@vitejs/plugin-vue";
import ui from "@nuxt/ui/vite";
import { fileURLToPath, URL } from "node:url";
import type { ServerResponse } from "node:http";

/**
 * Vite 给带 `?v=<browserHash>` 的模块响应统一发 `max-age=31536000,immutable`，
 * 但 Nuxt UI 等深层 node_modules 源文件并不是真正的 `.vite/deps` 预构建产物。
 * 浏览器把这些源文件永久缓存后，下一次启动 dev server 时不会再请求它们，
 * 新服务的模块图里缺少对应 importer；随后浏览器用缓存里的旧模块发起的导入
 * 会在 Vite 的 import-analysis 阶段命中 `!importerModule`，无条件抛 504
 * "Outdated Optimize Dep"（`optimizeDeps.ignoreOutdatedRequests` 只覆盖
 * optimizedDepsPlugin.load()，覆盖不到这条路径）。
 *
 * 这里只把「带 ?v= 但不是 .vite/deps 预构建产物」的 node_modules 模块改为
 * `no-cache`：浏览器每次启动都会回源校验（Vite 仍会先执行 transform 填充模块图，
 * 内容不变时返回 304），真正的预构建产物继续享受 immutable 长缓存。
 */
function stableVersionedSourceModules(): Plugin {
  const isVersionedSourceModule = (rawUrl: string): boolean => {
    const pathname = rawUrl.split("?", 1)[0] ?? "";
    return (
      /[?&]v=[\w.-]+/.test(rawUrl) &&
      pathname.includes("/node_modules/") &&
      !pathname.includes("/node_modules/.vite/deps/")
    );
  };

  return {
    name: "usopp:stable-versioned-source-modules",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (isVersionedSourceModule(req.url ?? "")) {
          const originalSetHeader = res.setHeader.bind(res) as (
            name: string,
            value: string | number | readonly string[],
          ) => ServerResponse;
          res.setHeader = ((name: string, value: string | number | readonly string[]) =>
            originalSetHeader(
              name,
              name.toLowerCase() === "cache-control" ? "no-cache" : value,
            )) as unknown as typeof res.setHeader;
        }
        next();
      });
    },
  };
}

// Vite+（vp CLI）内置 Vite 8；Nuxt UI 的 Vite 插件在其上注册组件自动导入。
export default defineConfig({
  plugins: [vue(), ui(), stableVersionedSourceModules()],
  // 源码统一用 @/ 导入；dev server 与 vitest 需使用同一套别名，否则 dev 报
  // "Failed to resolve import @/..."（单测因 vitest.config.ts 单独配了别名而掩盖该问题）。
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  clearScreen: false,
  optimizeDeps: {
    // 依赖预构建的 `?v=` 哈希在每次重新优化后都会变化（lockfile/插件配置/依赖图
    // 变更会触发重优化）。Tauri WebView2 与浏览器会缓存旧哈希的模块 URL，重优化
    // 后这些 URL 会拿到 504 "Outdated Optimize Dep"，在 dev 控制台报错并可能中断
    // 模块加载。Vite+ 内置 Vite 8 提供该开关：命中过期哈希时直接返回当前预构建
    // 内容而非抛错（预构建内容来自同一版本依赖，功能等价），从根上消除该 504。
    // 仅影响 dev 的依赖预构建请求，不强制每次启动全量重优化，无额外性能开销。
    ignoreOutdatedRequests: true,
  },
  server: {
    // 必须显式绑定 IPv4 回环：Windows 上 Node 默认把 `localhost` 解析为 ::1，
    // 只监听 [::1]:1420；Tauri WebView2 将 devUrl 的 localhost 解析为 127.0.0.1，
    // 连接被拒后窗口直接白屏。固定 127.0.0.1 让浏览器与 WebView 都能连上。
    host: "127.0.0.1",
    port: 1420,
    strictPort: true,
  },
  build: {
    target: "es2022",
  },
});
