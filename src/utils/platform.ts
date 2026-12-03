import { isTauri } from "@tauri-apps/api/core";

/** 是否运行在 Tauri 桌面壳内；浏览器 dev / 单测环境均返回 false。 */
export function isDesktopRuntime(): boolean {
  try {
    return isTauri();
  } catch {
    return false;
  }
}

/** 是否 macOS（仅在桌面壳内参与 traffic light 留白与窗口按钮显隐判断）。 */
export function isMacOS(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

/** 是否 Windows（仅 Windows 在应用标题栏右侧绘制自定义最小化/最大化/关闭按钮）。 */
export function isWindows(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Windows/i.test(navigator.userAgent);
}
