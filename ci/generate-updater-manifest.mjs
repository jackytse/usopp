#!/usr/bin/env node
/**
 * 生成本地 Tauri updater 清单 latest.json（只写本地文件，不联网、不上传）。
 *
 * 用法：
 *   node ci/generate-updater-manifest.mjs <输出文件> \
 *     --platform <平台> --url <更新包URL> --signature <签名或@sig文件> \
 *     [--platform <平台> --url <更新包URL> --signature <签名或@sig文件> ...] \
 *     [--notes <更新说明>]
 *
 * 示例：
 *   node ci/generate-updater-manifest.mjs latest.json \
 *     --platform darwin-aarch64 \
 *     --url https://cnb.cool/jackytse/usopp/-/releases/download/v0.1.0/Usopp_0.1.0_aarch64.app.tar.gz \
 *     --signature @src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Usopp.app.tar.gz.sig
 *
 * 平台 key 与 Tauri 一致：darwin-aarch64 / windows-x86_64 / linux-x86_64。
 * 签名可直接传 .sig 文本，或传 @路径 从文件读取（推荐，避免 shell 转义破坏换行）。
 * version 直接取 src-tauri/tauri.conf.json 的 version，date 取当前 ISO 时间。
 *
 * ===== 与 CI 发布流水线的关系（重要） =====
 * 本脚本只做本地生成 / 格式校验，不联网、不上传。正式发版时由 CI 的
 * ci/upload-release.sh 在附件上传完成后执行 finalize 阶段，直接从 release
 * 附件的 .sig 自动生成 latest.json / latest-beta.json 并覆盖上传到固定 tag
 * updater-manifest，无需手动执行本脚本。本地调试可用它验证签名与清单格式，
 * 但不要把本地生成的文件当作发版依据（CI 会覆盖上传同名附件）。
 *
 * ===== 发布前必须完成的签名/清单配置（本脚本不负责密钥与上传） =====
 * 1. 生成 minisign 密钥对：
 *      npx @tauri-apps/cli signer generate -w ~/.tauri/usopp.key
 *    把生成的**公钥**（base64 部分）填入 src-tauri/tauri.conf.json 的
 *    plugins.updater.pubkey —— 当前是占位公钥（取自 zoro），不替换则
 *    客户端签名校验必然失败。
 * 2. 构建带签名的更新包：不要在 tauri.conf.json 里全局开启
 *    createUpdaterArtifacts（缺密钥时裸 `pnpm tauri build` 会受影响），
 *    发布时通过 --config 临时覆盖：
 *      echo '{"bundle":{"createUpdaterArtifacts":true}}' > .tauri-updater-config.json
 *      TAURI_SIGNING_PRIVATE_KEY="$(cat ~/.tauri/usopp.key)" \
 *        pnpm tauri build --config .tauri-updater-config.json
 * 3. 用本脚本生成 latest.json（beta 通道同名写 latest-beta.json）。
 * 4. 把清单作为附件上传到 CNB 固定 tag「updater-manifest」的 Release：
 *      https://cnb.cool/jackytse/usopp/-/releases/tag/updater-manifest
 *    附件名必须是 latest.json / latest-beta.json，客户端端点
 *    /-/releases/download/updater-manifest/<清单名> 永不变化。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SUPPORTED_PLATFORMS = new Set(["darwin-aarch64", "windows-x86_64", "linux-x86_64"]);

function fail(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

/** 解析位置输出路径 + 重复的 --platform/--url/--signature 分组 + 可选 --notes */
function parseArgs(argv) {
  const output = argv[0] ?? "";
  if (!output) fail("缺少输出文件路径。见文件头用法注释。");

  const groups = [];
  let notes = "";
  let current = null;

  for (let i = 1; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[++i];
    if (value === undefined) fail(`参数 ${flag} 缺少取值`);

    if (flag === "--notes") {
      notes = value;
    } else if (flag === "--platform") {
      if (!SUPPORTED_PLATFORMS.has(value)) {
        fail(`不支持的平台 "${value}"，可选：${[...SUPPORTED_PLATFORMS].join(", ")}`);
      }
      current = { platform: value, url: "", signature: "" };
      groups.push(current);
    } else if (flag === "--url" || flag === "--signature") {
      if (!current) fail(`${flag} 必须跟在同组的 --platform 之后`);
      if (flag === "--url") {
        current.url = value;
      } else {
        // @前缀表示从 .sig 文件读取；直接传参则按原样作为签名文本
        current.signature = value.startsWith("@")
          ? fs.readFileSync(value.slice(1), "utf8").trim()
          : value.trim();
      }
    } else {
      fail(`无法识别的参数: ${flag}`);
    }
  }

  const platforms = {};
  for (const group of groups) {
    if (!group.url || !group.signature) {
      fail(`平台 ${group.platform} 缺少 --url 或 --signature`);
    }
    // 同一平台重复出现时以最后一次为准（便于脚本拼接参数）
    platforms[group.platform] = { signature: group.signature, url: group.url };
  }
  if (Object.keys(platforms).length === 0) fail("至少需要一个 --platform 更新包分组");

  return { output, notes, platforms };
}

function main() {
  const { output, notes, platforms } = parseArgs(process.argv.slice(2));

  // version / productName 以 tauri.conf.json 为唯一真源，避免清单与构建版本漂移
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const confPath = path.join(root, "src-tauri", "tauri.conf.json");
  const conf = JSON.parse(fs.readFileSync(confPath, "utf8"));
  if (!conf.version) fail(`${confPath} 缺少 version 字段`);

  const now = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const manifest = {
    version: conf.version,
    notes: notes || `${conf.productName || "Usopp"} ${conf.version}`,
    // date 为通用时间字段；pub_date 是 Tauri updater 规范字段，两者同值兼容
    date: now,
    pub_date: now,
    platforms,
  };

  const outputPath = path.resolve(output);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  console.log(`✓ 清单已生成: ${outputPath}`);
  console.log(`  version: ${manifest.version}`);
  console.log(`  平台: ${Object.keys(platforms).join(", ")}`);
  console.log(
    `  下一步: 作为附件上传到 updater-manifest tag（CNB / GitHub 均适用，文件名保持不变）`,
  );
}

main();
