/**
 * 静态守卫：三处 Tauri 窗口配置首次默认 900×600、下限 900×600、居中开启。
 * 纯文件读取，不触发任何 Tauri IPC 或 UI 运行时。
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const configFiles = [
  "src-tauri/tauri.conf.json",
  "src-tauri/tauri.windows.conf.json",
  "src-tauri/tauri.linux.conf.json",
] as const;

interface WindowConfig {
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
  center: boolean;
}

function readMainWindow(relativePath: string): WindowConfig {
  const raw = readFileSync(join(repoRoot, relativePath), "utf8");
  const parsed = JSON.parse(raw) as { app?: { windows?: WindowConfig[] } };
  const window = parsed.app?.windows?.find((item) => item.width != null);
  expect(window, `${relativePath} 应包含一个窗口配置`).toBeDefined();
  return window as WindowConfig;
}

describe("Tauri 窗口配置默认值", () => {
  for (const file of configFiles) {
    it(`${file} 首次启动 900×600、下限 900×600、center=true`, () => {
      const window = readMainWindow(file);
      expect(window.width).toBe(900);
      expect(window.height).toBe(600);
      expect(window.minWidth).toBe(900);
      expect(window.minHeight).toBe(600);
      expect(window.center).toBe(true);
    });
  }
});
