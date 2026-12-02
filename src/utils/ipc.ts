import { invoke } from "@tauri-apps/api/core";
import type { ApiResponse } from "@/types/events";

/** 统一解包 Command 响应；非 Tauri 环境（如单测）返回可预期的错误响应。 */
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
