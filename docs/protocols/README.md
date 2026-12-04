# 协议文档归档（报文解析权威基准）

本目录保存用户提供的协议文档原件，**作为 `index.html` 内联报文解析算法（`parse808Frames` / `parseMessage` / `buildParseDetail`）核对与测试的唯一权威基准**。文档只读，禁止修改；如协议升级，新增版本文件并更新本清单，不要覆盖旧版。

## 文档清单

| 协议 | 文件 | 来源路径 | SHA-256 |
|---|---|---|---|
| JT/T 808-2011 | `jt808/JTT 808-2011.pdf` | `~/Documents/工作/Guitu/_公司资料/技术文档/协议文档/JT808协议文档/` | `119635763ad2cd4c23da5551913a360f9ee4b730882b759b7bd83de05806b6f3` |
| JT/T 808-2013 | `jt808/JTT 808-2013.pdf` | 同上 | `9abe2a235b282023ee8f28c1f3c2020fb2e1cd4082bbf0afbad49f283ba90e7c` |
| JT/T 808-2019 | `jt808/JTT 808-2019.pdf` | 同上 | `a616c6aade3a1b3577ffe4cd5c0f87a750eb044a703ce015166e6bbc3b98618b` |
| JT/T 1078-2016 | `jt808/JTT 1078-2016.pdf` | 同上 | `478932271be2c208db15641a6ff7d920a17e2d5b53384b556b5bae6c6bc801e1` |
| 归途 TA200 扩展协议 V1.3 | `yiwen/归途TA200扩展协议说明V1.3.docx` | `~/Documents/工作/Guitu/_公司资料/技术文档/协议文档/移文协议/扩展协议/` | `210b901000114fc30cdc6c972659978fe83175599e4f34467b84a2ef532428e4` |
| 博实结 2929（超长待机） | `bsj/超长待机2929协议.pdf` | `~/Documents/工作/Guyin/_技术文档/协议对接/博实结/` | `909172ca82c0557e83b4f2e28c362708310902a63dcf8b5fb26f98234c533a27` |

## 解析实现对应关系

实现位于 `index.html` 内联 classic IIFE（约 1212–1450 行）：

- `PROTOCOLS`：可选协议（`none` / `jt808_2011` / `jt808_2013` / `jt808_2019` / `jt1078` / `ta200` / `bsj2929`）
- `build808(msgId, body, phone, seq)` / `locBody(...)`：样例报文生成（转义、校验）
- `parse808Frames(hex, protocol)`：808 帧解转义与校验
- `parseMessage(e, protocol)`：按消息 ID 分发解析（0x0200 位置、0x0102 鉴权、0x0001/0x8001 应答、0x0002 心跳、1078 的 0x9101/0x9102、TA200、2929）
- `buildParseDetail(e, protocol)`：解析弹窗字段表

## 校验方法

```bash
cd /Users/megadron/Projects/usopp
find docs/protocols -type f \( -name '*.pdf' -o -name '*.docx' \) -exec shasum -a 256 {} \;
```

结果与上表比对；任何不一致说明文档被改动，需查明原因。

## 使用约定

1. 核对算法/测试数据一律以这些文档的字段定义、字节偏移、数据类型、校验规则为准，不以现有实现为准。
2. 每种消息类型的测试用例至少包含：文档给出的样例报文、边界值（最大/最小）、异常报文（截断/校验错误/非法转义）。
3. 若文档之间对同一字段定义不同（如 808-2011/2013/2019 的差异），按协议版本分别测试，不要混用。
