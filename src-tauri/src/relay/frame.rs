//! JT/T 808 帧拆分器：把 TCP 字节流里粘连 / 分片的 0x7E…0x7E 帧还原成逐条完整帧。
//!
//! 背景：TCP 是字节流，一次 `read()` 可能读到多条帧（粘包），也可能只读到一帧的
//! 一部分（半包）。后端此前把每个读取块原样作为一条 `relay://data` 事件推送，
//! 前端实时数据因此把多条帧拼成一行、或把一帧拆成两行，看起来像「漏报文」。
//!
//! 约定：
//! - 只拆分显示事件；实际转发仍发送原始字节，不改变中转语义。
//! - 0x7E 是帧边界；帧内 0x7D 01 / 0x7D 02 是转义字节，不能当作边界。
//! - 不在帧内的字节（噪声 / 非 808 数据）原样作为一块输出，避免丢数据。

/// 单帧最大字节数：超过则强制收尾，避免异常流导致缓冲区无限增长。
const MAX_FRAME_LEN: usize = 65536;

#[derive(Debug, Default)]
pub struct FrameSplitter {
    /// 当前正在累积的帧（含首尾 0x7E）。
    buf: Vec<u8>,
    /// 上一个字节是 0x7D（转义前缀），下一个字节不可能是帧边界。
    escaped: bool,
}

impl FrameSplitter {
    pub fn new() -> Self {
        Self::default()
    }

    /// 输入一个读取块，返回其中所有已完整的帧；半包留到下次调用。
    pub fn push(&mut self, chunk: &[u8]) -> Vec<Vec<u8>> {
        let mut out = Vec::new();
        // 帧外连续字节（噪声）的起点；遇到 0x7E 或块结束时原样输出。
        let mut noise_start: Option<usize> = None;

        for (idx, &byte) in chunk.iter().enumerate() {
            if self.buf.is_empty() {
                if byte == 0x7E {
                    // 帧外噪声先原样输出，避免吞掉非 808 数据。
                    if let Some(start) = noise_start.take() {
                        out.push(chunk[start..idx].to_vec());
                    }
                    self.buf.push(byte);
                    self.escaped = false;
                } else if noise_start.is_none() {
                    noise_start = Some(idx);
                }
                continue;
            }

            self.buf.push(byte);
            if self.escaped {
                self.escaped = false;
            } else if byte == 0x7D {
                self.escaped = true;
            } else if byte == 0x7E {
                out.push(std::mem::take(&mut self.buf));
                self.escaped = false;
            }

            if self.buf.len() >= MAX_FRAME_LEN {
                // 异常流兜底：强制收尾，防止缓冲区无界增长。
                out.push(std::mem::take(&mut self.buf));
                self.escaped = false;
            }
        }

        // 块结束时仍在帧外：把末尾噪声原样输出。
        if let Some(start) = noise_start {
            if self.buf.is_empty() {
                out.push(chunk[start..].to_vec());
            }
        }
        out
    }

    /// 连接断开时冲刷残留的半包（可能是被截断的帧），避免永久滞留。
    pub fn flush(&mut self) -> Option<Vec<u8>> {
        if self.buf.is_empty() {
            None
        } else {
            Some(std::mem::take(&mut self.buf))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::FrameSplitter;

    fn hx(s: &str) -> Vec<u8> {
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect()
    }

    const HEARTBEAT: &str = "7e000240040100000000016084440628001900500c4ec37e";
    const SHORT_FRAME: &str = "7e000100040000000000010001000000007e";

    #[test]
    fn single_frame() {
        let mut s = FrameSplitter::new();
        let frames = s.push(&hx(HEARTBEAT));
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0], hx(HEARTBEAT));
    }

    #[test]
    fn two_frames_sticked() {
        let mut s = FrameSplitter::new();
        let mut chunk = hx(HEARTBEAT);
        chunk.extend(hx(SHORT_FRAME));
        let frames = s.push(&chunk);
        assert_eq!(frames.len(), 2);
        assert_eq!(frames[0], hx(HEARTBEAT));
        assert_eq!(frames[1], hx(SHORT_FRAME));
    }

    #[test]
    fn half_frame_then_rest() {
        let mut s = FrameSplitter::new();
        let all = hx(HEARTBEAT);
        let first = s.push(&all[..10]);
        assert!(first.is_empty(), "半包不应立即输出");
        let rest = s.push(&all[10..]);
        assert_eq!(rest.len(), 1);
        assert_eq!(rest[0], all);
    }

    #[test]
    fn escaped_7e_not_boundary() {
        let mut s = FrameSplitter::new();
        // 帧内出现 7d 02（转义的 7e），不应被当作帧结束
        let frame = hx("7e01027d02037d01047e");
        let frames = s.push(&frame);
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0], frame);
    }

    #[test]
    fn noise_without_frame_passthrough() {
        let mut s = FrameSplitter::new();
        let frames = s.push(b"plain text");
        assert_eq!(frames, vec![b"plain text".to_vec()]);
    }

    #[test]
    fn noise_before_frame_both_preserved() {
        let mut s = FrameSplitter::new();
        let mut chunk = b"HEAD".to_vec();
        chunk.extend(hx(HEARTBEAT));
        let frames = s.push(&chunk);
        assert_eq!(frames.len(), 2);
        assert_eq!(frames[0], b"HEAD".to_vec());
        assert_eq!(frames[1], hx(HEARTBEAT));
    }

    #[test]
    fn flush_partial() {
        let mut s = FrameSplitter::new();
        let all = hx(HEARTBEAT);
        assert!(s.push(&all[..8]).is_empty());
        assert_eq!(s.flush(), Some(all[..8].to_vec()));
    }
}
