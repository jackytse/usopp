import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";

/**
 * T03 词表守卫：必翻 key 覆盖、未命中回退、术语白名单、占位符保留。
 *
 * public/i18n.js 是 classic script（依赖 window/localStorage/document），
 * 这里沿用 i18n.spec.ts 的 new Function 注入 window stub 方式在 node 环境原文执行，
 * 不引入 jsdom 等新依赖。
 */
const I18N_PATH = fileURLToPath(new URL("../../public/i18n.js", import.meta.url));
const HTML_PATH = fileURLToPath(new URL("../../index.html", import.meta.url));
const ENGINE_SOURCE = readFileSync(I18N_PATH, "utf8");
const HTML_SOURCE = readFileSync(HTML_PATH, "utf8");

type Dict = Record<string, string>;
interface I18nApi {
  getLocale(): string;
  setLocale(locale: string): boolean;
  t(key: string, params?: Record<string, string | number>): string;
  dictionaries: Record<string, Dict>;
}

/** 在 node 里启动引擎（无 localStorage / 无 DOM）。 */
function createEngine(): I18nApi {
  const win: { USOPP_I18N?: I18nApi; localStorage: null; document: null } = {
    localStorage: null,
    document: null,
  };
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  new Function("window", ENGINE_SOURCE)(win);
  return win.USOPP_I18N as I18nApi;
}

const api = createEngine();
const EN = api.dictionaries["en-US"] ?? {};
const TW = api.dictionaries["zh-TW"] ?? {};

/**
 * 必翻 key 抽样清单：覆盖设置页、导航、按钮、状态栏、下拉、toast、解析弹窗结构标签。
 * 每条都是 §11 必翻清单里的代表性 key；覆盖率阈值 98%（允许极少数长尾 key 暂缺）。
 */
const CRITICAL_KEYS: readonly string[] = [
  // 设置页分组 / 标题 / 说明
  "常规",
  "关于",
  "版本",
  "外观",
  "数据展示",
  "本地数据",
  "权限",
  "状态",
  "键盘",
  "语言",
  "界面与显示",
  "连接与转发",
  "更新渠道",
  "主题",
  "字体大小",
  "紧凑模式",
  "状态栏显示详细消息",
  "任务树默认展开分组",
  "报文自动滚动",
  "显示连接事件",
  "开机启动",
  "允许锁屏运行",
  "运行时防止系统休眠",
  "关闭时最小化到托盘",
  "网络代理",
  "断线自动重连",
  "自动检查更新",
  "使用帮助",
  "检查更新",
  "恢复默认设置",
  "当前版本",
  "任务参数",
  "任务名称",
  "默认开启转发",
  "默认十六进制显示",
  "原型固定为浅色主题，深色仅记录选项",
  "登录系统后自动运行 Usopp",
  "将所有设置恢复为初始值",
  "清空所有任务的发送记录",
  // 下拉选项
  "浅色",
  "深色",
  "跟随系统",
  "直接连接",
  "使用系统代理",
  "自定义代理",
  "稳定版",
  "预览版",
  "开启",
  "关闭",
  "小",
  "默认",
  "大",
  "不解析（原始报文）",
  "EWin TA200 扩展协议",
  "博实结 2929（UDP）",
  // 主视图 / 导航
  "布局重设计交互原型",
  "TCP/UDP 数据中转工具",
  "概览",
  "实时数据",
  "转发配置",
  "手动发送",
  "发送历史",
  "中转任务",
  "暂无中转任务",
  "新建任务",
  "新建中转任务",
  "新建 TCP 任务",
  "新建 UDP 任务",
  "删除任务",
  "重命名任务",
  "运行中 / 已停止",
  "筛选任务名称 / 地址 / 协议",
  // 按钮 / 表单标签
  "开始监听",
  "停止监听",
  "连接服务器",
  "断开服务器",
  "启动转发",
  "停止转发",
  "平台地址",
  "本地监听端口",
  "终端地址",
  "协议类型",
  "URL（可选）",
  "发送至平台",
  "发送至终端",
  "填入平台",
  "填入终端",
  "十六进制",
  "保存参数",
  "导出",
  "清空显示区",
  // 状态栏连接态
  "已连接",
  "未连接",
  "等待连接",
  "未开启监听",
  "监听中",
  "转发中",
  "平台已连接",
  "两端均未连接",
  // toast / 高频动态（含插值）
  "已加载 {n} 条",
  "已复制原始报文（{n} 字节）",
  "{label} 已开启",
  "界面语言已设为 {name}",
  "任务参数已导出到 usopp-config.txt",
  "任务名称不能为空",
  "复制失败，请手动选择报文",
  "检测更新失败",
  "模拟数据已开启",
  "设置已恢复默认值",
  "所有任务的发送历史已清空",
  "服务器 {ip}:{port} 套接字连接已经连接.",
  "客户端套接字连接成功，可以发送数据至目标服务器.",
  "UDP 服务已开启，终端 {ip}:{port} 就绪.",
  // 后端 relay://status / relay://error 消息（前端按原文查表翻译）
  "服务器端 … 已经断开",
  "平台连接异常，读取失败",
  "已开始监听，等待终端接入",
  "终端连接已断开，等待重新接入",
  "终端连接已由新接入替换",
  "中转实例已停止，端口已释放",
  "UDP 已开启，等待终端上报",
  "终端超时未上报，已断开",
  "报文 {size} 字节超过上限 {limit} 字节（已完整保留，未截断）",
  "端口已被占用，请更换端口",
  "平台未连接，无法发送",
  "操作失败，请检查当前任务状态",
  // 结果列 #语境 消歧（避免把状态词译成动词）
  "异常#结果",
  "断开#结果",
  "关闭#结果",
  "连接#结果",
  "状态更新",
  // 解析弹窗结构标签（专业字段按决策 fallback 中文，不在清单）
  "帧信息",
  "业务字段",
  "原始长度",
  "原始报文",
  "方向",
  "时间",
  "校验结果",
  "消息 ID",
  "消息体",
  "流水号",
  // 属性
  "使用说明",
  "搜索设置项",
  "删除当前任务",
  "导出报文日志",
];

/** 术语白名单 token：含该 token 的 key，其译文 value 必须原样保留 token。 */
const WHITELIST_TOKENS: readonly string[] = [
  "TCP/UDP",
  "TCP",
  "UDP",
  "JT/T",
  "808",
  "1078",
  "TA200",
  "2929",
  "HEX",
  "bit13",
  "bit14",
  "0x0200",
  "0x9101",
  "0x9102",
  "0x9201",
  "0x7E",
  "0x7D",
  "IP",
  "URL",
  "v__USOPP_VERSION__",
  "RR",
  "LR",
];

function coverage(dict: Dict): number {
  const hit = CRITICAL_KEYS.filter((key) => Object.prototype.hasOwnProperty.call(dict, key)).length;
  return hit / CRITICAL_KEYS.length;
}

describe("i18n 词表（T03）", () => {
  it("两张词表存在、规模达标且 key 集合完全一致", () => {
    expect(Object.keys(EN).length).toBeGreaterThanOrEqual(500);
    expect(Object.keys(TW).length).toBeGreaterThanOrEqual(500);
    expect(Object.keys(EN).sort()).toEqual(Object.keys(TW).sort());
  });

  it("HTML 中所有 data-i18n* key 均在两表（替代抽样盲区，含 scope 内嵌套标记）", () => {
    const keys = new Set<string>();
    for (const match of HTML_SOURCE.matchAll(
      /\sdata-i18n(?:-title|-placeholder|-aria-label)?\s*=\s*"([^"]+)"/g,
    )) {
      if (match[1].trim()) keys.add(match[1]);
    }
    expect(keys.size).toBeGreaterThan(250);
    const missingEn = [...keys].filter((key) => !Object.prototype.hasOwnProperty.call(EN, key));
    const missingTw = [...keys].filter((key) => !Object.prototype.hasOwnProperty.call(TW, key));
    expect(missingEn).toEqual([]);
    expect(missingTw).toEqual([]);
  });

  it("必翻 key 覆盖率 ≥ 98%（en-US / zh-TW）", () => {
    expect(coverage(EN)).toBeGreaterThanOrEqual(0.98);
    expect(coverage(TW)).toBeGreaterThanOrEqual(0.98);
    // 便于失败时定位：单独列出缺失项。
    const missingEn = CRITICAL_KEYS.filter((key) => !Object.prototype.hasOwnProperty.call(EN, key));
    const missingTw = CRITICAL_KEYS.filter((key) => !Object.prototype.hasOwnProperty.call(TW, key));
    expect(missingEn).toEqual([]);
    expect(missingTw).toEqual([]);
  });

  it("两张词表无空译文，且 en-US 与 zh-TW 译文不同（zh-TW 不是英文副本）", () => {
    for (const [key, enValue] of Object.entries(EN)) {
      expect(enValue.trim().length).toBeGreaterThan(0);
      expect(TW[key].trim().length).toBeGreaterThan(0);
    }
    // 抽样：高频 key 在 zh-TW 里必须是繁体，不能照抄英文。
    expect(TW["中转任务"]).toBe("中轉任務");
    expect(TW["开始监听"]).toBe("開始監聽");
    expect(TW["已加载 {n} 条"]).toBe("已載入 {n} 條");
    expect(TW["设置"]).toBe("設定");
  });

  it("未命中词表时回退中文原文，不出现空白", () => {
    api.setLocale("en-US");
    expect(api.t("报警位")).toBe("报警位"); // 解析专业字段：按拍板 fallback 中文
    expect(api.t("状态位")).toBe("状态位");
    expect(api.t("东经")).toBe("东经");
    expect(api.t("某个全新的未翻译文案")).toBe("某个全新的未翻译文案");
    api.setLocale("zh-TW");
    expect(api.t("报警位")).toBe("报警位");
    expect(api.t("某个全新的未翻译文案")).toBe("某个全新的未翻译文案");
  });

  it("术语白名单在 en-US / zh-TW 词表中未被误改", () => {
    for (const dict of [EN, TW]) {
      for (const [key, value] of Object.entries(dict)) {
        for (const token of WHITELIST_TOKENS) {
          if (key.includes(token)) {
            expect(value, `key=${key} token=${token}`).toContain(token);
          }
        }
        // 0xNN 形态的十六进制代号逐字保留（如 0x0200 / 0x9101）。
        const hexTokens = key.match(/0x[0-9A-Fa-f]+/g) ?? [];
        for (const token of hexTokens) {
          expect(value, `key=${key} hex=${token}`).toContain(token);
        }
      }
    }
  });

  it("插值占位符在两张词表中原样保留，并在 t() 中正确替换", () => {
    const paramPattern = /\{(\w+)\}/g;
    for (const dict of [EN, TW]) {
      for (const [key, value] of Object.entries(dict)) {
        const keyParams = [...key.matchAll(paramPattern)].map((m) => m[1]).sort();
        const valueParams = [...value.matchAll(paramPattern)].map((m) => m[1]).sort();
        expect(valueParams, `key=${key}`).toEqual(keyParams);
      }
    }
    api.setLocale("en-US");
    expect(api.t("已加载 {n} 条", { n: 42 })).toBe("Loaded 42 items");
    expect(api.t("已复制原始报文（{n} 字节）", { n: 128 })).toBe("Copied raw message (128 bytes)");
    expect(api.t("服务器 {ip}:{port} 套接字连接已经连接.", { ip: "10.0.0.1", port: 9000 })).toBe(
      "Server 10.0.0.1:9000 socket connected.",
    );
    api.setLocale("zh-TW");
    expect(api.t("已加载 {n} 条", { n: 42 })).toBe("已載入 42 條");
    expect(api.t("界面语言已设为 {name}", { name: "English" })).toBe("介面語言已設為 English");
  });

  it("解析弹窗专业字段不在词表里（fallback 中文）", () => {
    for (const key of ["报警位", "状态位", "东经", "西经", "南纬", "北纬", "卫星数"]) {
      expect(Object.prototype.hasOwnProperty.call(EN, key)).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(TW, key)).toBe(false);
    }
  });
});
