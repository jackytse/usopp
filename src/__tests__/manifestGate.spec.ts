/**
 * 更新清单发布关卡测试（对应 ci/build-manifest.mjs）。
 *
 * 验证三件事：
 *   1. evaluatePublish 的 6 种关键场景（残缺拒绝 / 降级拒绝 / 同版本补齐 /
 *      同版本幂等 / 首次发布 / 非法版本拒绝）；
 *   2. assembleManifest 产出的 JSON 结构仍是 Tauri updater 标准结构
 *      （version / notes / pub_date / platforms[].signature+url），旧客户端无需升级；
 *   3. CLI gate 的退出码契约：publish=false → 10，脚本错误 → 2，允许 → 0。
 */
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_PLATFORMS,
  assembleManifest,
  evaluatePublish,
  type UpdaterManifest,
} from "../../ci/build-manifest.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = path.join(ROOT, "ci", "build-manifest.mjs");
const ALL = [...DEFAULT_PLATFORMS];

/** 构造清单：platforms 每项均含 Tauri updater 必需的 signature 与 url。 */
function makeManifest(version: string, platformKeys: string[]): UpdaterManifest {
  const platforms: UpdaterManifest["platforms"] = {};
  for (const key of platformKeys) {
    platforms[key] = {
      signature: `sig-${key}`,
      url: `https://example.test/${version}/${key}`,
    };
  }
  return {
    version,
    notes: `usopp v${version}`,
    pub_date: "2026-01-01T00:00:00Z",
    platforms,
  };
}

/** 在临时目录里运行 gate 子进程，返回 stdout JSON 与退出码。 */
function runGate(options: {
  candidate: UpdaterManifest;
  current?: UpdaterManifest | null;
  tag?: string;
}): {
  status: number;
  decision: { publish: boolean; reason: string; missing: string[] } | null;
  stdout: string;
} {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "usopp-gate-"));
  try {
    const candidateFile = path.join(tmp, "candidate.json");
    fs.writeFileSync(candidateFile, JSON.stringify(options.candidate), "utf8");
    const args = ["gate", "--candidate", candidateFile];
    if (options.current) {
      const currentFile = path.join(tmp, "current.json");
      fs.writeFileSync(currentFile, JSON.stringify(options.current), "utf8");
      args.push("--current", currentFile);
    }
    if (options.tag) args.push("--tag", options.tag);
    const result = spawnSync(process.execPath, [SCRIPT, ...args], {
      encoding: "utf8",
      env: { ...process.env, EXPECTED_PLATFORMS: ALL.join(",") },
    });
    let decision: { publish: boolean; reason: string; missing: string[] } | null = null;
    try {
      decision = JSON.parse(result.stdout.trim());
    } catch {
      decision = null;
    }
    return { status: result.status ?? -1, decision, stdout: result.stdout };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

describe("更新清单发布关卡 evaluatePublish", () => {
  it("①残缺候选拒绝覆盖，并列出缺失平台", () => {
    const candidate = makeManifest("0.1.20", ["windows-x86_64", "linux-x86_64"]);
    const current = makeManifest("0.1.19", ALL);
    const result = evaluatePublish({ candidate, current, expectedPlatforms: ALL, tag: "v0.1.20" });
    expect(result.publish).toBe(false);
    expect(result.missing).toEqual(["darwin-aarch64"]);
    expect(result.reason).toContain("darwin-aarch64");
    expect(result.reason).toContain("v0.1.20");
  });

  it("②版本降级拒绝", () => {
    const result = evaluatePublish({
      candidate: makeManifest("0.1.18", ALL),
      current: makeManifest("0.1.19", ALL),
      expectedPlatforms: ALL,
    });
    expect(result.publish).toBe(false);
    expect(result.reason).toContain("降级");
  });

  it("③同版本线上残缺 → 完整候选允许补齐", () => {
    const result = evaluatePublish({
      candidate: makeManifest("0.1.19", ALL),
      current: makeManifest("0.1.19", ["windows-x86_64", "linux-x86_64"]),
      expectedPlatforms: ALL,
    });
    expect(result.publish).toBe(true);
    expect(result.reason).toContain("补齐");
  });

  it("④同版本线上完整 → 幂等跳过", () => {
    const result = evaluatePublish({
      candidate: makeManifest("0.1.19", ALL),
      current: makeManifest("0.1.19", ALL),
      expectedPlatforms: ALL,
    });
    expect(result.publish).toBe(false);
    expect(result.reason).toContain("幂等");
  });

  it("⑤线上无清单且候选完整 → 首次发布放行", () => {
    const result = evaluatePublish({
      candidate: makeManifest("0.1.19", ALL),
      current: null,
      expectedPlatforms: ALL,
    });
    expect(result.publish).toBe(true);
  });

  it("⑥非法版本拒绝（含首次发布分支）", () => {
    const withCurrent = evaluatePublish({
      candidate: makeManifest("not-semver", ALL),
      current: makeManifest("0.1.19", ALL),
      expectedPlatforms: ALL,
    });
    expect(withCurrent.publish).toBe(false);

    const firstPublish = evaluatePublish({
      candidate: makeManifest("not-semver", ALL),
      current: null,
      expectedPlatforms: ALL,
    });
    expect(firstPublish.publish).toBe(false);
    expect(firstPublish.reason).toContain("版本号非法");
  });
});

describe("清单结构向下兼容（Tauri updater 标准字段）", () => {
  it("assemble 输出的顶层与平台字段保持 version/notes/pub_date/platforms + signature/url", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "usopp-assemble-"));
    try {
      fs.writeFileSync(path.join(tmp, "Usopp_0.1.19_aarch64.app.tar.gz.sig"), "sig-m\n");
      fs.writeFileSync(path.join(tmp, "Usopp_0.1.19_amd64-setup.exe.sig"), "sig-w\n");
      fs.writeFileSync(path.join(tmp, "Usopp_0.1.19_amd64.AppImage.sig"), "sig-l\n");
      const manifest = assembleManifest({
        sigDir: tmp,
        tag: "v0.1.19",
        urlMode: "cnb",
        repoSlug: "jackytse/usopp",
      });
      expect(Object.keys(manifest).sort()).toEqual(["notes", "platforms", "pub_date", "version"]);
      expect(manifest.version).toBe("0.1.19");
      expect(manifest.notes).toBe("usopp v0.1.19");
      expect(manifest.pub_date).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
      expect(Object.keys(manifest.platforms).sort()).toEqual([...ALL].sort());
      for (const platform of ALL) {
        expect(Object.keys(manifest.platforms[platform]).sort()).toEqual(["signature", "url"]);
        expect(manifest.platforms[platform].url).toMatch(
          /^https:\/\/cnb\.cool\/jackytse\/usopp\/-\/releases\/download\/v0\.1\.19\//,
        );
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("github 模式 URL 指向 github.com/<repo>/releases/download/<tag>/<包名>", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "usopp-assemble-gh-"));
    try {
      fs.writeFileSync(path.join(tmp, "Usopp_0.1.19_aarch64.app.tar.gz.sig"), "sig-m\n");
      fs.writeFileSync(path.join(tmp, "Usopp_0.1.19_amd64-setup.exe.sig"), "sig-w\n");
      fs.writeFileSync(path.join(tmp, "Usopp_0.1.19_amd64.AppImage.sig"), "sig-l\n");
      const manifest = assembleManifest({
        sigDir: tmp,
        tag: "v0.1.19",
        urlMode: "github",
        repoSlug: "jackytse/usopp",
      });
      expect(Object.keys(manifest.platforms).sort()).toEqual([...ALL].sort());
      for (const platform of ALL) {
        expect(manifest.platforms[platform].url).toMatch(
          /^https:\/\/github\.com\/jackytse\/usopp\/releases\/download\/v0\.1\.19\//,
        );
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("gate 子进程退出码契约", () => {
  it("残缺候选（1/3 平台）→ exit 10 且 publish=false", () => {
    const { status, decision } = runGate({
      candidate: makeManifest("0.1.20", ["windows-x86_64"]),
      current: makeManifest("0.1.19", ALL),
      tag: "v0.1.20",
    });
    expect(status).toBe(10);
    expect(decision?.publish).toBe(false);
    expect(decision?.missing).toEqual(["darwin-aarch64", "linux-x86_64"]);
  });

  it("部分平台候选（2/3 平台，构建中间态）→ exit 10，绝不覆盖线上完整清单", () => {
    const { status, decision } = runGate({
      candidate: makeManifest("0.1.20", ["windows-x86_64", "linux-x86_64"]),
      current: makeManifest("0.1.19", ALL),
      tag: "v0.1.20",
    });
    expect(status).toBe(10);
    expect(decision?.publish).toBe(false);
    expect(decision?.missing).toEqual(["darwin-aarch64"]);
  });

  it("完整且版本更新 → exit 0 且 publish=true", () => {
    const { status, decision } = runGate({
      candidate: makeManifest("0.1.20", ALL),
      current: makeManifest("0.1.19", ALL),
    });
    expect(status).toBe(0);
    expect(decision?.publish).toBe(true);
  });

  it("缺少必填参数 → exit 2（脚本错误）", () => {
    const result = spawnSync(process.execPath, [SCRIPT, "gate"], { encoding: "utf8" });
    expect(result.status).toBe(2);
  });
});
