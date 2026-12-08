/**
 * 更新清单发布关卡的自动化测试（node:test + node:assert，零第三方依赖）。
 *
 * 覆盖：残缺拒绝 / 首次发布 / 同版本补齐 / 版本降级拒绝 / 幂等跳过 /
 *       非法版本拒绝 / 预发布 semver / 清单结构向下兼容。
 * 运行：node --test ci/build-manifest.test.mjs 或 node ci/build-manifest.mjs --self-test
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  DEFAULT_PLATFORMS,
  parseExpectedPlatforms,
  parseSemver,
  compareSemver,
  missingPlatforms,
  isComplete,
  assembleManifest,
  evaluatePublish,
} from "./build-manifest.mjs";

/** 构造一份测试清单：platforms 的每个条目都带占位签名与 URL。 */
function makeManifest(version, platformKeys) {
  const platforms = {};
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

const ALL = [...DEFAULT_PLATFORMS];
const WITHOUT_MAC = ["windows-x86_64", "linux-x86_64"];

test("①候选缺一个平台 → 拒绝发布，并列出缺失平台（保留旧清单）", () => {
  const candidate = makeManifest("0.1.19", WITHOUT_MAC);
  const current = makeManifest("0.1.18", ALL);
  const result = evaluatePublish({ candidate, current, expectedPlatforms: ALL, tag: "v0.1.19" });
  assert.equal(result.publish, false);
  assert.deepEqual(result.missing, ["darwin-aarch64"]);
  assert.match(result.reason, /darwin-aarch64/);
  assert.match(result.reason, /v0\.1\.19/);
});

test("②候选三平台齐全、线上无清单 → 首次发布允许", () => {
  const result = evaluatePublish({
    candidate: makeManifest("0.1.19", ALL),
    current: null,
    expectedPlatforms: ALL,
  });
  assert.equal(result.publish, true);
  assert.deepEqual(result.missing, []);
});

test("③同版本残缺 → 完整：允许补齐（修复线上残缺）", () => {
  const candidate = makeManifest("0.1.19", ALL);
  const current = makeManifest("0.1.19", WITHOUT_MAC);
  const result = evaluatePublish({ candidate, current, expectedPlatforms: ALL });
  assert.equal(result.publish, true);
  assert.match(result.reason, /补齐/);
});

test("④低版本候选 → 拒绝（不降级）", () => {
  const candidate = makeManifest("0.1.18", ALL);
  const current = makeManifest("0.1.19", ALL);
  const result = evaluatePublish({ candidate, current, expectedPlatforms: ALL });
  assert.equal(result.publish, false);
  assert.match(result.reason, /降级/);
});

test("⑤同版本且线上完整 → 幂等跳过", () => {
  const result = evaluatePublish({
    candidate: makeManifest("0.1.19", ALL),
    current: makeManifest("0.1.19", ALL),
    expectedPlatforms: ALL,
  });
  assert.equal(result.publish, false);
  assert.match(result.reason, /幂等/);
});

test("⑥非法版本号 → 保守拒绝（含首次发布场景）", () => {
  const bad = evaluatePublish({
    candidate: makeManifest("not-a-version", ALL),
    current: makeManifest("0.1.19", ALL),
    expectedPlatforms: ALL,
  });
  assert.equal(bad.publish, false);

  const badFirst = evaluatePublish({
    candidate: makeManifest("not-a-version", ALL),
    current: null,
    expectedPlatforms: ALL,
  });
  assert.equal(badFirst.publish, false);
  assert.match(badFirst.reason, /版本号非法/);

  assert.equal(parseSemver("0.1"), null);
  assert.equal(parseSemver("0.1.19-"), null);
});

test("预发布 semver 比较与 EXPECTED_PLATFORMS 覆盖", () => {
  assert.ok(compareSemver("0.1.20-beta.2", "0.1.20-beta.1") > 0);
  assert.ok(compareSemver("0.1.20-beta.1", "0.1.20") < 0);
  assert.ok(compareSemver("0.1.20", "0.1.19") > 0);
  assert.ok(compareSemver("0.1.20-beta.11", "0.1.20-beta.2") > 0);
  assert.ok(compareSemver("0.1.20-beta.1", "0.1.20-rc.1") < 0);
  assert.equal(compareSemver("v0.1.19", "0.1.19"), 0);
  assert.equal(compareSemver("0.1.19+build.5", "0.1.19"), 0);

  assert.deepEqual(parseExpectedPlatforms(undefined), ALL);
  assert.deepEqual(parseExpectedPlatforms("linux-x86_64,linux-x86_64"), ["linux-x86_64"]);
  const reduced = parseExpectedPlatforms("windows-x86_64,linux-x86_64");
  assert.equal(
    evaluatePublish({
      candidate: makeManifest("0.1.19", WITHOUT_MAC),
      current: makeManifest("0.1.18", ALL),
      expectedPlatforms: reduced,
    }).publish,
    true,
  );
});

test("assemble 保持 Tauri updater 清单结构不变（向下兼容）", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "usopp-manifest-"));
  try {
    fs.writeFileSync(path.join(tmp, "Usopp_0.1.19_aarch64.app.tar.gz.sig"), "sig-mac\n");
    fs.writeFileSync(path.join(tmp, "Usopp_0.1.19_amd64-setup.exe.sig"), "sig-win\n");
    fs.writeFileSync(path.join(tmp, "Usopp_0.1.19_amd64.AppImage.sig"), "sig-linux\n");

    const manifest = assembleManifest({
      sigDir: tmp,
      tag: "v0.1.19",
      urlMode: "cnb",
      repoSlug: "jackytse/usopp",
    });
    assert.deepEqual(Object.keys(manifest).sort(), ["notes", "platforms", "pub_date", "version"]);
    assert.equal(manifest.version, "0.1.19");
    assert.equal(manifest.notes, "usopp v0.1.19");
    assert.match(manifest.pub_date, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    assert.deepEqual(Object.keys(manifest.platforms).sort(), [...ALL].sort());
    for (const platform of ALL) {
      assert.deepEqual(Object.keys(manifest.platforms[platform]).sort(), ["signature", "url"]);
      assert.match(
        manifest.platforms[platform].url,
        /^https:\/\/cnb\.cool\/jackytse\/usopp\/-\/releases\/download\/v0\.1\.19\//,
      );
    }

    const github = assembleManifest({
      sigDir: tmp,
      tag: "v0.1.19",
      urlMode: "github",
      repoSlug: "jackytse/usopp",
    });
    assert.match(
      github.platforms["linux-x86_64"].url,
      /^https:\/\/github\.com\/jackytse\/usopp\/releases\/download\/v0\.1\.19\//,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("missingPlatforms / isComplete 基础行为", () => {
  assert.deepEqual(missingPlatforms(makeManifest("0.1.19", WITHOUT_MAC).platforms, ALL), [
    "darwin-aarch64",
  ]);
  assert.equal(isComplete(makeManifest("0.1.19", ALL).platforms, ALL), true);
  assert.equal(isComplete(null, ALL), false);
});
