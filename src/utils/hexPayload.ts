/**
 * 手动发送报文的编码模式与 HEX 严格解析。
 *
 * - ASCII 模式沿用 TextEncoder 的 UTF-8 语义，与历史行为一致。
 * - HEX 模式接受连续写法（5F8D52）、空白分隔写法（5F 8D 52）、
 *   以及每字节带 0x 前缀的写法（0x5F 0x8D 0x52）；校验失败必须显式报错，
 *   绝不静默丢弃半个字节或非法字符。
 *
 * 返回的 error 是简体中文原文，直接作为 public/i18n.js 的词表 key 使用。
 */

/** 手动发送格式；缺省 ascii 保证历史调用方（只传 text）行为不变。 */
export type SendEncoding = "ascii" | "hex";

export interface HexParseFailure {
  ok: false;
  /** 词表 key；toast() 会自动翻译。 */
  error: string;
  /** 仅非法字符场景携带具体字符，由 UI 追加在译文之后显示。 */
  detail?: string;
}

export type HexParseResult = { ok: true; bytes: number[] } | HexParseFailure;

const EMPTY_MESSAGE = "发送内容不能为空";
const ODD_MESSAGE = "HEX 格式错误：长度必须为偶数";
const BAD_CHAR_MESSAGE = "HEX 格式错误：含非法字符";

/**
 * 严格解析手动发送的 HEX 报文。
 *
 * @param input 用户输入（允许前后及中间空白）
 * @returns 字节数组或明确的中文错误（含可选的非法字符细节）
 */
export function parseHexPayload(input: string): HexParseResult {
  const compact = (typeof input === "string" ? input : "").replace(/\s+/g, "");
  if (!compact) return { ok: false, error: EMPTY_MESSAGE };

  // 容忍每字节 0x 前缀（大小写均可），统一剥离后再做严格校验。
  const normalized = compact.replace(/0x/gi, "");
  if (!normalized) return { ok: false, error: ODD_MESSAGE };

  const illegal = normalized.match(/[^0-9a-fA-F]/);
  if (illegal) return { ok: false, error: BAD_CHAR_MESSAGE, detail: illegal[0] };
  if (normalized.length % 2 !== 0) return { ok: false, error: ODD_MESSAGE };

  const bytes: number[] = [];
  for (let index = 0; index < normalized.length; index += 2) {
    bytes.push(Number.parseInt(normalized.slice(index, index + 2), 16));
  }
  return { ok: true, bytes };
}

/**
 * 按编码把手动发送输入转换为真实字节。
 *
 * 原型 UI（index.html 的 IIFE）内有一份等价实现；本函数服务于 Tauri 链路
 * （appState → 后端 bytes: Vec<u8>），两条链路共用同一套校验规则。
 */
export function encodeSendPayload(text: string, encoding: SendEncoding = "ascii"): HexParseResult {
  if (encoding === "hex") return parseHexPayload(text);
  return { ok: true, bytes: Array.from(new TextEncoder().encode(text)) };
}
