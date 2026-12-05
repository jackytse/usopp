import { defineConfig, type Plugin } from "vite";
import { fileURLToPath, URL } from "node:url";
import { readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";

/**
 * Vite 给带 `?v=<browserHash>` 的模块响应统一发 `max-age=31536000,immutable`，
 * 但深层 node_modules 源文件并不是真正的 `.vite/deps` 预构建产物。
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

/**
 * 只替换 HTML 文本节点里的版本占位符，绝不触碰标签属性与 script/style 内容。
 *
 * 根因：历史上 `html.replaceAll("__USOPP_VERSION__", version)` 会把
 * `data-i18n="v__USOPP_VERSION__ · TCP/UDP 数据中转工具"` 这样的属性值一起改成
 * `v0.1.5 · ...`，词表 key（含占位符 token）随之失配，帮助 chip / 设置-关于 /
 * 设置-更新三处回退中文。i18n 引擎的 t() 在运行时把占位符换成 window.USOPP_VERSION，
 * 因此这里只需保证属性中的 token 原样保留，文本节点仍可显示真实版本号。
 */
export function replaceVersionInTextNodes(html: string, version: string): string {
  let result = "";
  let cursor = 0;
  while (cursor < html.length) {
    if (html[cursor] !== "<") {
      const nextTag = html.indexOf("<", cursor);
      const end = nextTag < 0 ? html.length : nextTag;
      result += html.slice(cursor, end).replaceAll("__USOPP_VERSION__", version);
      cursor = end;
      continue;
    }

    // 注释整段原样保留（注释不是可见文本）。
    if (html.startsWith("<!--", cursor)) {
      const close = html.indexOf("-->", cursor + 4);
      const end = close < 0 ? html.length : close + 3;
      result += html.slice(cursor, end);
      cursor = end;
      continue;
    }

    // 扫描一个标签，兼容引号内的 '>'；标签内所有属性（含 data-i18n*）原样保留。
    let tagEnd = cursor + 1;
    let quote: string | null = null;
    while (tagEnd < html.length) {
      const char = html[tagEnd];
      if (quote) {
        if (char === quote) quote = null;
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === ">") {
        tagEnd += 1;
        break;
      }
      tagEnd += 1;
    }
    const rawTag = html.slice(cursor, tagEnd);
    result += rawTag;
    cursor = tagEnd;

    // script/style 内容原样保留：里面的占位符常作为 tr() 的中文 key，替换后会失配。
    const blockMatch = /^<(script|style)\b/i.exec(rawTag);
    if (blockMatch && !rawTag.startsWith("</") && !/\/\s*>$/.test(rawTag)) {
      const close = html.toLowerCase().indexOf(`</${blockMatch[1].toLowerCase()}`, cursor);
      if (close >= 0) {
        result += html.slice(cursor, close);
        cursor = close;
      }
    }
  }
  return result;
}

/**
 * 运行时配置注入：版本号以 package.json 为唯一数据源，生产标志由构建命令决定。
 *
 * 历史问题：发版只同步 package.json / tauri.conf.json，src-tauri/Cargo.toml
 * 与 index.html 里散落的 v0.1.0 长期不同步；window.USOPP_PROD 从未被任何代码
 * 赋值，导致正式包把「模拟数据」开关显示出来且默认开启。这里在 HTML 转换阶段
 * 统一注入，让 dev / build / Tauri 打包共用同一份配置。
 */
function runtimeConfig(): Plugin {
  const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as {
    version: string;
  };
  const version = pkg.version;
  let isBuild = false;

  return {
    name: "usopp:runtime-config",
    configResolved(config) {
      isBuild = config.command === "build";
    },
    transformIndexHtml(html) {
      // 构建期强校验：Cargo.toml 与 package.json 版本必须一致，避免再次漏改。
      if (isBuild) {
        const cargo = readFileSync(new URL("./src-tauri/Cargo.toml", import.meta.url), "utf8");
        const cargoVersion = cargo.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
        if (cargoVersion !== version) {
          throw new Error(
            `版本号不一致：package.json=${version}，src-tauri/Cargo.toml=${cargoVersion ?? "缺失"}。请先同步两者再构建。`,
          );
        }
      }
      return replaceVersionInTextNodes(html, version).replace(
        "</head>",
        `  <script>window.USOPP_VERSION=${JSON.stringify(version)};window.USOPP_PROD=${isBuild ? "true" : "false"};</script>\n  </head>`,
      );
    },
  };
}

// Vite+（vp CLI）内置 Vite 8；根 index.html 通过 module script 加载
// src/prototypeBridge.ts，纯 TS 无需 SFC 插件。
export default defineConfig({
  plugins: [stableVersionedSourceModules(), runtimeConfig()],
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
    // HMR watcher 默认以项目根为监听根，会递归扫到 src-tauri/target 下的 Rust
    // 编译产物。Windows 上 Tauri dev 编译/运行中的 usopp.exe 被系统锁定，
    // chokidar 的 fs.watch 对其抛 EBUSY；Vite 的 ignorePermissionErrors 只覆盖
    // EPERM/EACCES，管不到 EBUSY，于是控制台反复刷 "file watcher error: EBUSY ..."。
    // 前端源码不依赖 target/ 下任何文件，显式排除即可消除噪音，不影响 HMR。
    // Vite 8 会把这里的 ignored 与内置默认项（.git / node_modules / test-results /
    // cacheDir）合并，无需重复声明。
    watch: {
      ignored: ["**/src-tauri/target/**"],
    },
  },
  build: {
    target: "es2022",
  },
});
