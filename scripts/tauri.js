#!/usr/bin/env node
/**
 * Tauri CLI 包装器（`pnpm tauri ...` 的统一入口）。
 *
 * 解决两类 macOS 打包环境兼容问题（只作用于 `build` 子命令）；`dev` 子命令
 * 单独关闭 Cargo 增量编译以规避增量会话锁删除失败的警告：
 *
 * 1) tauri-bundler 打 .dmg 时会调用 AppleScript 让 Finder 美化 DMG 窗口；
 *    在无 GUI / CI / 受限终端下该步骤报 "A privilege violation (-10004)"。
 *    bundler 检测到 CI 环境变量会传 --skip-jenkins 跳过美化，故 build 时设 CI=true。
 *
 * 2) 某些受限 shell 会把 toybox grep 注入 PATH，导致 bundle_dmg.sh 里的
 *    `grep -E --color=never` 解析设备名报 "bad regex ... brackets not balanced"。
 *    这里把 /usr/bin（系统 BSD grep）前置到 PATH，使子脚本拿到正确的 grep。
 *
 * 在有 GUI 的普通终端上这些处理均无害，构建照常成功。
 */
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
const isBuild = args.includes("build");
const isDev = args.includes("dev");

const env = { ...process.env };

// dev 模式下关闭 Cargo 增量编译：Windows 上增量会话锁删除会持续报
// "error deleting lock file ... os error 5" 警告。只作用于本次派生的子进程，
// 不写全局/持久化环境变量；用户显式设置过 CARGO_INCREMENTAL 时予以尊重。
if (isDev && !env.CARGO_INCREMENTAL) {
  env.CARGO_INCREMENTAL = "0";
}

if (isBuild) {
  if (!env.CI) env.CI = "true";

  // 保证系统 BSD grep / hdiutil 等工具优先于可能注入的 shim 工具；
  // 保留 node、pnpm、cargo 所在目录，避免破坏构建工具链。
  const parts = (env.PATH || "").split(path.delimiter).filter(Boolean);
  const system = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  const nodeBin = path.dirname(process.execPath); // 当前正在使用的 node 所在目录
  const cargoBin = path.join(homedir(), ".cargo/bin");
  const prefer = [...system, nodeBin, "/usr/local/bin", cargoBin];
  const rest = parts.filter(
    (p) => !prefer.includes(p) && !p.includes("brokered-bin") && !p.includes("safe-bin"),
  );
  env.PATH = [...prefer, ...rest].join(path.delimiter);

  // 防止每个 bash 子脚本启动时 BASH_ENV 重新把 shim 工具注入 PATH 最前。
  delete env.BASH_ENV;
  delete env.ENV;
}

const bin = process.platform === "win32" ? "tauri.cmd" : "tauri";
const result = spawnSync(bin, args, { stdio: "inherit", env, shell: process.platform === "win32" });

if (result.error) {
  console.error(`启动 tauri 失败: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
