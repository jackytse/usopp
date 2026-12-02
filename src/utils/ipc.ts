import { invoke } from "@tauri-apps/api/core";
import type { ApiResponse } from "@/types/events";

/**
 * 统一解包 Command 响应；非 Tauri 环境（如单测）返回可预期的错误响应。
 *
 * 参数键约定：Tauri v2 的 #[tauri::command] 默认把 Rust snake_case 形参暴露成
 * camelCase（`tab_id` -> `tabId`、`instance_id` -> `instanceId`），所以调用方必须
 * 直接传 camelCase。本函数原样透传 args，不做键名转换：既避免破坏嵌套对象
 * （cfg 等已由 serde rename_all=camelCase 处理），也保留单字键（mode/port/bytes）。
 * 事件 payload 走另一条链路（serde snake_case），不要与命令参数混淆。
 */
export async function invokeCommand<T>(
  command: string,
  args: Record<string, unknown> = {},
): Promise<ApiResponse<T>> {
  try {
    const response = await invoke<ApiResponse<T>>(command, args);
    if (response && typeof response.code === "number") {
      return response;
    }
    return { code: 5001, data: null, message: "命令返回格式不正确" };
  } catch (error) {
    return {
      code: 5001,
      data: null,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

/** 需要数据的调用使用；非 0 code 直接抛出带中文文案的错误。 */
export async function unwrapCommand<T>(
  command: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const response = await invokeCommand<T>(command, args);
  if (response.code !== 0 || response.data === null) {
    throw new Error(response.message || `操作失败（code=${response.code}）`);
  }
  return response.data;
}
