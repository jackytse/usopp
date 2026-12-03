<script setup lang="ts">
import { useAppState } from "@/stores/appState";
import { useUpdater } from "@/composables/useUpdater";

const appState = useAppState();
const { currentVersion, loadCurrentVersion } = useUpdater();
void loadCurrentVersion();

const faqs = [
  {
    question: "端口被占用怎么办？",
    answer: "停止当前任务的监听或关闭占用该端口的程序后再启动，应用不会自动修改端口。",
  },
  {
    question: "连不上平台？",
    answer: "核对平台 IP / 域名、端口与 URL，确认对端服务已启动且防火墙已放行。",
  },
  {
    question: "链路正常但看不到数据？",
    answer: "确认「是否转发」已勾选、终端已接入，并检查实时数据页的搜索框是否残留过滤关键词。",
  },
  {
    question: "十六进制和文本如何切换？",
    answer:
      "在实时数据工具栏或转发配置中勾选「十六进制显示」，切换即时生效，不改变已接收的原始字节。",
  },
];
</script>

<template>
  <UModal
    v-model:open="appState.helpOpen"
    title="使用帮助"
    scrollable
    :ui="{ content: 'max-h-[88vh] sm:max-w-[760px]', body: 'p-0 sm:p-0', header: 'px-5 py-4' }"
  >
    <template #header>
      <div class="flex min-w-0 items-center gap-2.5">
        <span
          class="grid size-7 shrink-0 place-items-center rounded-[7px] bg-accent-soft text-primary"
        >
          <UIcon name="i-lucide-circle-help" class="size-4" />
        </span>
        <h2 class="truncate text-base font-[650] text-highlighted">使用帮助</h2>
        <UBadge
          size="xs"
          variant="subtle"
          color="neutral"
          class="h-6 rounded-full border border-default bg-muted px-2.5 text-[11px] font-normal"
        >
          {{ currentVersion ? `v${currentVersion}` : "版本未获取" }}
        </UBadge>
      </div>
    </template>

    <template #body>
      <div
        class="panel-scroll max-h-[calc(88vh-7rem)] space-y-4 overflow-y-auto px-5 py-5 text-[12.5px] leading-[1.9] text-toned sm:px-6 sm:pb-6"
      >
        <UCard
          class="rounded-[10px] border border-default bg-default shadow-none"
          :ui="{ body: 'p-3', header: 'px-3 pt-2' }"
        >
          <template #header>
            <span class="px-3 pt-2 text-sm font-semibold text-highlighted">快速开始：TCP 转发</span>
          </template>
          <ol class="list-decimal space-y-1 ps-5">
            <li>
              点击顶部标签栏的 <b class="text-highlighted">+</b>，选择
              TCP，新任务出现在「已停止」分组。
            </li>
            <li>
              进入<b class="text-highlighted">转发配置</b>，填写平台地址与端口（URL
              可选），连接服务器。
            </li>
            <li>填写本地监听端口并开始监听，等待终端接入；状态灯以真实连接态为准。</li>
            <li>保持<b class="text-highlighted">是否转发</b>勾选即双向透传；取消后仅本地显示。</li>
            <li>调试完成后断开服务器 / 停止监听释放端口，或关闭该任务。</li>
          </ol>
        </UCard>

        <UCard
          class="rounded-[10px] border border-default bg-default shadow-none"
          :ui="{ body: 'p-3', header: 'px-3 pt-2' }"
        >
          <template #header>
            <span class="px-3 pt-2 text-sm font-semibold text-highlighted">UDP 转发</span>
          </template>
          <ol class="list-decimal space-y-1 ps-5">
            <li>
              新建 UDP 任务，填写平台 IP / 端口、本地端口与<b class="text-highlighted"
                >终端 IP / 端口（转发目标）</b
              >。
            </li>
            <li>开启 UDP 后，本地收到的终端报文转发到平台，平台回包按终端地址转发回去。</li>
            <li>
              <b class="text-highlighted">接收字符（字节）</b>设为 0 表示不限；超限只提示，<b
                class="text-highlighted"
                >不截断、不丢弃</b
              >报文。
            </li>
          </ol>
        </UCard>

        <UCard
          class="rounded-[10px] border border-default bg-default shadow-none"
          :ui="{ body: 'p-3', header: 'px-3 pt-2' }"
        >
          <template #header>
            <span class="px-3 pt-2 text-sm font-semibold text-highlighted">看懂实时数据</span>
          </template>
          <ul class="list-disc space-y-1 ps-5">
            <li>
              <span class="console-direction-rr font-semibold">RR</span> 平台 → 终端；<span
                class="console-direction-lr font-semibold"
                >LR</span
              >
              终端 → 平台。时间戳精确到毫秒。
            </li>
            <li>
              <span class="console-system">灰色系统事件</span
              >记录连接、断开、监听等真实状态变化，带地址与结果，不计入报文字节。
            </li>
            <li>搜索支持报文内容、RR / LR 与系统事件文案；十六进制切换即时生效。</li>
            <li>清空只清当前任务显示区，不影响连接；导出包含系统事件与毫秒时间戳。</li>
          </ul>
        </UCard>

        <UCard
          class="rounded-[10px] border border-default bg-default shadow-none"
          :ui="{ body: 'p-3', header: 'px-3 pt-2' }"
        >
          <template #header>
            <span class="px-3 pt-2 text-sm font-semibold text-highlighted">手动发送</span>
          </template>
          <ol class="list-decimal space-y-1 ps-5">
            <li>分别勾选「发送至平台」或「发送至终端」，两个目标各有独立内容，互不覆盖。</li>
            <li>未勾选或内容为空会给出明确提示，不会调用发送命令，也不会写入历史。</li>
            <li>
              长报文可写入草稿区，再用「填入平台 / 填入终端」放入目标框，<b class="text-highlighted"
                >不会直接发出</b
              >。
            </li>
            <li>
              草稿只存内存，<b class="text-highlighted">重启后不恢复</b>；发送历史最多 200
              条、按时间倒序。
            </li>
          </ol>
        </UCard>

        <UCard
          class="rounded-[10px] border border-default bg-default shadow-none"
          :ui="{ body: 'p-3', header: 'px-3 pt-2' }"
        >
          <template #header>
            <span class="px-3 pt-2 text-sm font-semibold text-highlighted">多任务与参数</span>
          </template>
          <ol class="list-decimal space-y-1 ps-5">
            <li>一个任务承载一个实例；切任务只切数据，不影响当前视图、搜索与筛选。</li>
            <li>任务树按「运行中 / 已停止」分组，可按名称、地址与协议筛选，双击任务重命名。</li>
            <li>「保存参数」将当前任务导出为 JSON 文件，保存位置与文件名可在系统对话框中选择。</li>
          </ol>
        </UCard>

        <UCard
          class="rounded-[10px] border border-default bg-default shadow-none"
          :ui="{ body: 'p-2', header: 'px-3 pt-2' }"
        >
          <template #header>
            <span class="px-3 pt-2 text-sm font-semibold text-highlighted">常见问题</span>
          </template>
          <div class="px-3 pb-2">
            <UCollapsible
              v-for="faq in faqs"
              :key="faq.question"
              class="border-b border-default last:border-0"
            >
              <UButton
                size="sm"
                variant="ghost"
                color="neutral"
                block
                class="justify-start gap-2 text-start text-highlighted"
              >
                <UIcon name="i-lucide-chevron-right" class="size-3.5 shrink-0" />
                {{ faq.question }}
              </UButton>
              <template #content>
                <p class="pb-2 ps-5 text-muted">{{ faq.answer }}</p>
              </template>
            </UCollapsible>
          </div>
        </UCard>
      </div>
    </template>
  </UModal>
</template>
