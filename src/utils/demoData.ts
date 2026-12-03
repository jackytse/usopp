/**
 * 演示模式专用 fixture。
 *
 * 仅在用户显式开启「演示模式」时被 appState 载入；默认真实模式绝不引用本文件。
 * 所有数值均为确定性的原型复刻数据，不写持久化、不经过 IPC、不参与真实事件派生。
 */
import type {
  InstanceStatus,
  RelayDataEvent,
  SendHistoryEntry,
  TabMeta,
  TcpConfig,
} from "@/types/relay";
import { createTcpConfig, createUdpConfig } from "@/types/relay";
import type { ChartSeries, SendDrafts, SystemEvent } from "@/types/views";
import { createChartSeries, createSendDrafts } from "@/types/views";
import { bucketStartOf, createChartBucket, MAX_BUCKETS } from "@/utils/chart";

export interface DemoFixture {
  tabs: TabMeta[];
  activeTabId: string;
  instances: Record<string, InstanceStatus>;
  dataByTab: Record<string, RelayDataEvent[]>;
  sendHistory: SendHistoryEntry[];
  systemEventsByTab: Record<string, SystemEvent[]>;
  chartSeriesByTab: Record<string, ChartSeries>;
  startedAtByTab: Record<string, number | null>;
  frozenUptimeByTab: Record<string, number>;
  sendDraftsByTab: Record<string, SendDrafts>;
}

/** 25 条报文的字节数，合计 272 B，与 12:03 原型统计卡一致。 */
const DEMO_PAYLOAD_BYTES = [
  10, 12, 11, 9, 13, 10, 8, 12, 11, 10, 13, 9, 12, 11, 8, 13, 10, 9, 12, 11, 10, 13, 9, 12, 14,
];

const DEMO_MESSAGES = [
  "$GPGGA,120000,2233.44,N",
  "SERVER,1,TEST.COM,7561",
  "AT+READ?",
  "HELLO,UAPP",
  "$GPRMC,120001,A,2233.44,N",
  "PING,10.0.12.30",
  "SET,LED,ON",
  "ACK,0001",
  "JT808,0200,0100",
  "SERVER,2,TEST.COM,7561",
  "$GPVTG,45.6,T,45.6,M,12.3,N",
  "STATUS,OK",
  "AT+CSQ?",
  "$GPGGA,120012,2233.45,N",
  "REPORT,DEVICE,42",
  "PONG,10.0.12.30",
  "SET,RELAY,1",
  "ACK,0002",
  "JT808,0100,0200",
  "SERVER,3,TEST.COM,7561",
  "$GPRMC,120024,A,2233.46,N",
  "STATUS,RUNNING",
  "AT+READ?",
  "DONE",
  "SERVER,4,TEST.COM,7561",
  "ACK,0003",
];

const DEMO_STATUS_MESSAGE =
  "服务器 10.0.12.30:9000 套接字连接已经连接；客户端套接字连接成功，可以发送数据至目标服务器。";

function payloadOf(index: number): number[] {
  const bytes = new TextEncoder().encode(DEMO_MESSAGES[index] ?? "DEMO").slice(0, 32);
  const target = DEMO_PAYLOAD_BYTES[index] ?? 8;
  const payload = Array.from(bytes);
  while (payload.length < target) payload.push(0x20);
  return payload.slice(0, target);
}

function demoDataEvents(tabId: string, now: number): RelayDataEvent[] {
  return DEMO_PAYLOAD_BYTES.map((_, index) => {
    const direction = index % 25 < 8 ? "LR" : "RR";
    return {
      instanceId: tabId,
      direction,
      // 25 条事件落在最近 25 秒的时间范围内。
      timestampMs: bucketStartOf(now - (24 - index) * 1000) + 120,
      payload: payloadOf(index),
      textPreview: "",
    };
  });
}

function demoBucketSeries(now: number, scale: number, memoryBase: number): ChartSeries {
  const series = createChartSeries();
  const memory: number[] = [];
  for (let index = 0; index < MAX_BUCKETS; index += 1) {
    const start = bucketStartOf(now - (MAX_BUCKETS - 1 - index) * 1000);
    const wave = Math.sin(index * 0.55) + 0.35 * Math.cos(index * 0.23);
    const rr = Math.max(0, Math.round((1.8 + wave * 1.1) * scale));
    const lr = Math.max(0, Math.round((0.9 + Math.sin(index * 0.4 + 1) * 0.7) * scale));
    const bucket = createChartBucket(start);
    bucket.rr = rr;
    bucket.lr = lr;
    // 演示曲线按原型 MB/s 量级给出；统计卡仍只使用真实格式的报文 payload 字节数。
    const inputMb = 1.05 + 0.12 * Math.sin(index * 0.45 + 0.5) + 0.08 * Math.cos(index * 0.2);
    const outputMb = 0.45 + 0.1 * Math.sin(index * 0.5 + 1);
    bucket.rrBytes = Math.round(inputMb * 1024 * 1024);
    bucket.lrBytes = Math.round(outputMb * 1024 * 1024);
    bucket.connections = 2;
    bucket.hasConnectionSample = true;
    series.buckets.push(bucket);
    memory.push(Number((memoryBase + 0.12 * Math.sin(index * 0.3)).toFixed(2)));
  }
  series.memorySamples = memory;
  if (scale === 1) {
    // 末端读数对齐 12:03 原型截图：RR 2.0 条/s、Memory 2.5 MB、Network Input 1.4 MB/s。
    const last = series.buckets[series.buckets.length - 1];
    if (last) {
      last.rr = 2;
      last.rrBytes = Math.round(1.4 * 1024 * 1024);
    }
    memory[memory.length - 1] = 2.5;
  }
  return series;
}

function demoSystemEvents(tabId: string, now: number): SystemEvent[] {
  return [
    {
      id: `${tabId}-demo-1`,
      instanceId: tabId,
      timestampMs: bucketStartOf(now - 29_000),
      kind: "status",
      label: "平台套接字连接成功",
      address: "10.0.12.30:9000",
      result: "连接",
      tone: "ok",
    },
    {
      id: `${tabId}-demo-2`,
      instanceId: tabId,
      timestampMs: bucketStartOf(now - 27_000),
      kind: "status",
      label: "平台已连接",
      address: "10.0.12.30:9000",
      result: "连接",
      tone: "ok",
    },
    {
      id: `${tabId}-demo-3`,
      instanceId: tabId,
      timestampMs: bucketStartOf(now - 25_000),
      kind: "status",
      label: "本地监听端口 9100 已启动",
      address: ":9100",
      result: "监听",
      tone: "ok",
    },
    {
      id: `${tabId}-demo-4`,
      instanceId: tabId,
      timestampMs: bucketStartOf(now - 23_000),
      kind: "status",
      label: "客户端套接字连接成功，可以发送数据至目标服务器",
      address: "10.0.12.30:9000",
      result: "连接",
      tone: "ok",
    },
  ];
}

/**
 * 构造原型的六个任务与完整会话状态；每次调用都基于传入时间重新生成，便于复现。
 */
export function createDemoFixture(now = Date.now()): DemoFixture {
  const tcp1 = createTcpConfig(true);
  tcp1.platformIp = "10.0.12.30";
  tcp1.platformPort = 9000;
  tcp1.localListenPort = 9100;

  const tcp2 = createTcpConfig(true);
  tcp2.platformIp = "192.168.1.50";
  tcp2.platformPort = 7001;
  tcp2.localListenPort = 7002;

  const udp3 = createUdpConfig(true);
  udp3.platformIp = "10.0.8.12";
  udp3.platformPort = 5000;
  udp3.localPort = 5050;
  udp3.terminalIp = "192.168.4.22";
  udp3.terminalPort = 6000;

  const tcp4 = createTcpConfig(true);
  tcp4.platformIp = "127.0.0.1";
  tcp4.platformPort = 8080;
  tcp4.localListenPort = 9090;

  const udp5 = createUdpConfig(true);
  udp5.platformIp = "172.16.0.8";
  udp5.platformPort = 5020;
  udp5.localPort = 5021;
  udp5.terminalIp = "172.16.0.30";
  udp5.terminalPort = 5022;

  const tcp6 = createTcpConfig(true);
  tcp6.platformIp = "10.0.12.77";
  tcp6.platformPort = 9100;
  tcp6.localListenPort = 9101;

  const tcpConfigs: Record<number, TcpConfig> = { 1: tcp1, 2: tcp2, 4: tcp4, 6: tcp6 };
  const udpConfigs: Record<number, ReturnType<typeof createUdpConfig>> = { 3: udp3, 5: udp5 };
  const makeTab = (index: number, title: string, mode: "TCP" | "UDP"): TabMeta => ({
    tabId: `demo-tab-${index}`,
    title,
    mode,
    tcpConfig: { ...(tcpConfigs[index] ?? createTcpConfig(true)) },
    udpConfig: { ...(udpConfigs[index] ?? createUdpConfig(true)) },
    createdAt: now - (7 - index) * 60_000,
  });

  const tabs: TabMeta[] = [
    makeTab(1, "现场 A 通道", "TCP"),
    makeTab(2, "产线网关 01", "TCP"),
    makeTab(3, "设备上报模拟", "UDP"),
    makeTab(4, "本地回环测试", "TCP"),
    makeTab(5, "协议联调 · RTU", "UDP"),
    makeTab(6, "夜间压测通道", "TCP"),
  ];

  const instances: Record<string, InstanceStatus> = {};
  for (const tab of tabs) {
    instances[tab.tabId] = {
      instanceId: tab.tabId,
      state: "IDLE",
      platformConnected: false,
      terminalConnected: false,
      message: "已停止",
    };
  }
  instances[tabs[0].tabId] = {
    instanceId: tabs[0].tabId,
    state: "RUNNING",
    platformConnected: true,
    terminalConnected: true,
    message: DEMO_STATUS_MESSAGE,
  };
  instances[tabs[2].tabId] = {
    instanceId: tabs[2].tabId,
    state: "RUNNING",
    platformConnected: true,
    terminalConnected: true,
    message: "UDP 实例运行中，平台与终端均已连接",
  };

  const dataByTab: Record<string, RelayDataEvent[]> = {};
  const systemEventsByTab: Record<string, SystemEvent[]> = {};
  const chartSeriesByTab: Record<string, ChartSeries> = {};
  const startedAtByTab: Record<string, number | null> = {};
  const frozenUptimeByTab: Record<string, number> = {};
  const sendDraftsByTab: Record<string, SendDrafts> = {};

  for (const tab of tabs) {
    dataByTab[tab.tabId] = [];
    systemEventsByTab[tab.tabId] = [];
    chartSeriesByTab[tab.tabId] = createChartSeries();
    startedAtByTab[tab.tabId] = null;
    frozenUptimeByTab[tab.tabId] = 0;
    sendDraftsByTab[tab.tabId] = createSendDrafts();
  }

  dataByTab[tabs[0].tabId] = demoDataEvents(tabs[0].tabId, now);
  systemEventsByTab[tabs[0].tabId] = demoSystemEvents(tabs[0].tabId, now);
  chartSeriesByTab[tabs[0].tabId] = demoBucketSeries(now, 1, 2.0);
  startedAtByTab[tabs[0].tabId] = now - 24 * 60 * 60 * 1000;

  dataByTab[tabs[2].tabId] = demoDataEvents(tabs[2].tabId, now).slice(0, 18);
  chartSeriesByTab[tabs[2].tabId] = demoBucketSeries(now, 0.5, 0.8);
  startedAtByTab[tabs[2].tabId] = now - 2 * 60 * 60 * 1000;

  const sendHistory: SendHistoryEntry[] = [
    {
      instanceId: tabs[0].tabId,
      target: "platform",
      content: "AT+READ?",
      timestampMs: now - 96_000,
    },
    {
      instanceId: tabs[0].tabId,
      target: "terminal",
      content: "SERVER,1,TEST.COM,7561",
      timestampMs: now - 63_000,
    },
    {
      instanceId: tabs[0].tabId,
      target: "platform",
      content: "$GPGGA,120000,2233.44,N",
      timestampMs: now - 31_000,
    },
  ];

  return {
    tabs,
    activeTabId: tabs[0].tabId,
    instances,
    dataByTab,
    sendHistory,
    systemEventsByTab,
    chartSeriesByTab,
    startedAtByTab,
    frozenUptimeByTab,
    sendDraftsByTab,
  };
}
