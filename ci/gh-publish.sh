#!/usr/bin/env bash
# GitHub Actions 发布收尾：上传三端普通安装包到版本 Release。
#
# 与 ci/upload-release.sh 的分工：
#   - upload-release.sh 走 CNB API（CNB_TOKEN），供 .cnb.yml 的三端构建脚本调用，
#     负责签名更新包 + 更新清单（客户端 updater endpoints 默认指向 CNB）；
#   - 本脚本走 GitHub CLI（GH_TOKEN / GITHUB_TOKEN），供 .github/workflows/release.yml
#     在三个 build job 完成后统一调用，负责把安装包传到 GitHub Release，并在
#     三端签名齐全时额外维护 GitHub 侧的更新清单（见下方「清单要求」）。
#     构建脚本本身不感知 GitHub。
# 注：早期版本曾按 zoro 模式「GitHub 只出安装包、更新走 CNB」，v0.1.11 起
#    已改为同时维护 GitHub 更新清单，以下描述以现行设计为准。
#
# 清单要求（v0.1.11 既定设计，commit 3f5b2b2）：三端必须产出 .sig
# （由 TAURI_SIGNING_PRIVATE_KEY 签名）。本脚本据此生成 latest.json /
# latest-beta.json 上传到 updater-manifest，使「更新源 = GitHub」可用。
#   - 完全没有 .sig → 明确失败（exit 1、CI 变红）：避免「Release 成功但
#     updater-manifest 无清单」的假象，暴露 secret 漏配或签名产物收集失败；
#   - 有 .sig 但平台不全 → 候选清单必须过 ci/build-manifest.mjs 发布关卡，
#     残缺清单绝不覆盖线上完整清单；安装包已上传、发布主链路照常成功
#     （详见 docs/11-updater-manifest-gate.md）。
#
# 用法（在仓库根目录、GitHub Actions 环境）：
#   bash ci/gh-publish.sh <版本tag> [stable|beta]
#
# 输入：actions/download-artifact@v4 把三端附件下载到 artifacts/ 下的
# assets-linux / assets-macos / assets-windows 子目录，本脚本合并到一处。
set -euo pipefail

TAG="${1:-}"
CHANNEL="${2:-stable}"
REPO="${GITHUB_REPOSITORY:-jackytse/usopp}"
MANIFEST_TAG="updater-manifest"
ARTIFACT_ROOT="${ARTIFACT_ROOT:-artifacts}"
ASSET_ROOT="${ASSET_ROOT:-.github-release-assets}"
# 与 CNB 侧共用发布关卡脚本（平台识别 / URL 生成 / 判定规则只在一处维护）
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MANIFEST_SCRIPT="$SCRIPT_DIR/build-manifest.mjs"
export EXPECTED_PLATFORMS="${EXPECTED_PLATFORMS:-darwin-aarch64,windows-x86_64,linux-x86_64}"

die() {
  echo "✗ $*" >&2
  exit 1
}

[[ -n "$TAG" ]] || die "缺少版本 tag（用法：bash ci/gh-publish.sh <tag> [stable|beta]）"
command -v gh >/dev/null 2>&1 || die "需要 GitHub CLI（ubuntu-latest 已预装）"
command -v node >/dev/null 2>&1 || die "需要 Node.js（生成更新清单）"
[[ -d "$ARTIFACT_ROOT" ]] || die "找不到产物目录 $ARTIFACT_ROOT"

# ---------- 1. 合并三端产物 ----------
rm -rf "$ASSET_ROOT"
mkdir -p "$ASSET_ROOT"
found=0
while IFS= read -r -d '' file; do
  cp "$file" "$ASSET_ROOT/"
  found=$((found + 1))
done < <(find "$ARTIFACT_ROOT" -type f -print0)
[[ "$found" -gt 0 ]] || die "没有找到任何平台产物"

echo "收集到 $found 个附件:"
ls -1 "$ASSET_ROOT"

# ---------- 2. 上传到版本 Release ----------
if gh release view "$TAG" >/dev/null 2>&1; then
  echo "Release $TAG 已存在，覆盖上传附件"
  gh release upload "$TAG" "$ASSET_ROOT"/* --clobber
else
  echo "创建 Release $TAG"
  gh release create "$TAG" "$ASSET_ROOT"/* --title "$TAG" --generate-notes
fi

# ---------- 3. 从 .sig 生成更新清单 ----------
# 平台 key 与 URL 由共用的 build-manifest.mjs 统一生成（见 3.1）；
# 这里只统计是否存在可用签名：0 个按 v0.1.11 设计直接失败（见下）；
# 部分平台则交给发布关卡（见 3.2），残缺清单绝不覆盖线上完整清单。
SIG_COUNT=0
for sig in "$ASSET_ROOT"/*.sig; do
  [[ -f "$sig" ]] || continue
  name="$(basename "$sig" .sig)"
  case "$name" in
    *.AppImage|*.app.tar.gz|*-setup.exe) SIG_COUNT=$((SIG_COUNT + 1)) ;;
    *) echo "跳过未知更新包签名: $name" >&2 ;;
  esac
done
if [[ "$SIG_COUNT" -eq 0 ]]; then
  # 保留 v0.1.11 起的既定设计：没有 .sig 说明三端构建未拿到 TAURI_SIGNING_PRIVATE_KEY
  # （或签名产物收集失败）。静默跳过会造成「Release 成功但无清单」的假象、
  # 掩盖 secret 漏配，因此明确失败让 CI 变红、逼出根因。
  echo "✗ 未找到任何 .sig 更新包签名，无法生成 GitHub 更新清单。" >&2
  echo "  请检查 Repository Secrets：TAURI_SIGNING_PRIVATE_KEY 是否配置、" >&2
  echo "  以及构建日志中是否出现「检测到签名密钥，开启应用内更新产物」。" >&2
  exit 1
fi

# ---------- 3.1 组装候选清单（双通道共用同一份平台数据） ----------
# 用共用的 build-manifest.mjs 替代内联组装；URL 指向 GitHub Release 资产。
CANDIDATE="$ASSET_ROOT/release-meta.json"
node "$MANIFEST_SCRIPT" assemble \
  --sigs-dir "$ASSET_ROOT" --tag "$TAG" --url-mode github --repo-slug "$REPO" \
  --out "$CANDIDATE" || die "更新清单组装失败"

MANIFEST="latest.json"
if [[ "$CHANNEL" == "beta" ]]; then
  MANIFEST="latest-beta.json"
fi

# ---------- 3.2 发布关卡：匿名读取线上清单，残缺候选绝不覆盖 ----------
# 404 = 首次发布；非 200/404 的读取失败一律保守跳过，避免网络抖动时用
# 候选覆盖一份可能更新的线上清单。
CURRENT_FILE="$ASSET_ROOT/current-$MANIFEST.json"
GATE_ARGS=(gate --candidate "$CANDIDATE" --tag "$TAG")
HTTP="$(curl -sL --retry 3 --retry-all-errors --retry-delay 2 \
  -o "$CURRENT_FILE" -w '%{http_code}' \
  "https://github.com/${REPO}/releases/download/${MANIFEST_TAG}/${MANIFEST}" || true)"
if [[ "$HTTP" == "200" ]] && node -e 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))' "$CURRENT_FILE" 2>/dev/null; then
  GATE_ARGS+=(--current "$CURRENT_FILE")
elif [[ "$HTTP" != "404" ]]; then
  echo "WARN: 读取线上清单失败（HTTP ${HTTP}），保守跳过清单上传（安装包已发布）" >&2
  echo "✓ 发布完成: ${TAG}（安装包已上传，清单保持原样）"
  exit 0
fi

PASS_MANIFEST="false"
if node "$MANIFEST_SCRIPT" "${GATE_ARGS[@]}"; then
  PASS_MANIFEST="true"
else
  rc=$?
  if [[ "$rc" -ne 10 ]]; then
    echo "WARN: 发布关卡脚本错误（exit=${rc}），保守跳过清单上传（安装包已发布）" >&2
    echo "✓ 发布完成: ${TAG}（安装包已上传，清单保持原样）"
    exit 0
  fi
  echo "INFO: $MANIFEST 未通过发布关卡，线上清单保持原样（tag=${TAG}）"
fi

# ---------- 4. 仅上传通过关卡的清单到固定 tag ----------
if [[ "$PASS_MANIFEST" == "true" ]]; then
  if ! gh release view "$MANIFEST_TAG" >/dev/null 2>&1; then
    gh release create "$MANIFEST_TAG" \
      --title "Updater manifests" \
      --notes "应用内更新清单，由 Release 流水线自动维护，请勿手动编辑。"
  fi
  # 附件名必须是 latest.json / latest-beta.json（客户端端点固定），
  # 先 cp 成目标名字再上传；候选文件本身不作为清单附件。
  cp "$CANDIDATE" "$ASSET_ROOT/$MANIFEST"
  gh release upload "$MANIFEST_TAG" "$ASSET_ROOT/$MANIFEST" --clobber
  echo "✓ 发布完成: $TAG + $MANIFEST_TAG/$MANIFEST"
else
  echo "✓ 发布完成: ${TAG}（安装包已上传，清单未更新）"
fi
