#!/usr/bin/env bash
# GitHub Actions 发布收尾：上传三端普通安装包到版本 Release。
#
# 与 zoro 的 GitHub 流水线对齐：应用内更新（updater）**不走 GitHub**。
# tauri.conf.json 的 updater endpoints 指向 CNB，更新包签名与 latest.json /
# latest-beta.json 由 CNB 的 tag 流水线（ci/upload-release.sh）生成维护。
# 因此 GitHub 流水线只产出普通安装包，无需配置任何签名密钥。
#
# 与 ci/upload-release.sh 的分工：
#   - upload-release.sh 走 CNB API（CNB_TOKEN），供 .cnb.yml 的三端构建脚本调用，
#     负责签名更新包 + 更新清单；
#   - 本脚本走 GitHub CLI（GH_TOKEN / GITHUB_TOKEN），供 .github/workflows/release.yml
#     在三个 build job 完成后统一调用，只负责把安装包传到 GitHub Release。
#     构建脚本本身不感知 GitHub。
#
# 清单要求：三端必须产出 .sig（由 TAURI_SIGNING_PRIVATE_KEY 签名），
# 本脚本据此生成 latest.json / latest-beta.json 并上传到 updater-manifest，
# 使「更新源 = GitHub」可用。缺少 .sig 视为发布失败——静默跳过会掩盖
# secret 漏配或签名产物收集失败，造成「Release 成功但无清单」的假象。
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
DOWNLOAD_BASE="https://github.com/${REPO}/releases/download/${TAG}"
ARTIFACT_ROOT="${ARTIFACT_ROOT:-artifacts}"
ASSET_ROOT="${ASSET_ROOT:-.github-release-assets}"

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
# 平台 key 必须与 Tauri updater 一致；文件名与上传附件保持逐字相同，
# 这样清单里的 URL 才能直接命中 GitHub Release 附件。
ARGS=()
for sig in "$ASSET_ROOT"/*.sig; do
  [[ -f "$sig" ]] || continue
  name="$(basename "$sig" .sig)"
  case "$name" in
    *.AppImage) platform="linux-x86_64" ;;
    *.app.tar.gz) platform="darwin-aarch64" ;;
    *-setup.exe) platform="windows-x86_64" ;;
    *)
      echo "跳过未知更新包签名: $name" >&2
      continue
      ;;
  esac
  ARGS+=(--platform "$platform" --url "$DOWNLOAD_BASE/$name" --signature "@$sig")
done
if [[ ${#ARGS[@]} -eq 0 ]]; then
  # 没有 .sig 说明三端构建未拿到 TAURI_SIGNING_PRIVATE_KEY（或签名产物收集失败）。
  # 此时若静默成功，就会出现「Release 显示成功但 updater-manifest 没有清单」的
  # 假象，排查成本很高。直接失败让 CI 变红，逼出根因。
  echo "✗ 未找到任何 .sig 更新包签名，无法生成 GitHub 更新清单。" >&2
  echo "  请检查 Repository Secrets：TAURI_SIGNING_PRIVATE_KEY 是否配置、" >&2
  echo "  以及构建日志中是否出现「检测到签名密钥，开启应用内更新产物」。" >&2
  exit 1
fi

MANIFEST="latest.json"
if [[ "$CHANNEL" == "beta" ]]; then
  MANIFEST="latest-beta.json"
fi
node ci/generate-updater-manifest.mjs "$MANIFEST" "${ARGS[@]}"

# ---------- 4. 上传清单到固定 tag ----------
if ! gh release view "$MANIFEST_TAG" >/dev/null 2>&1; then
  gh release create "$MANIFEST_TAG" \
    --title "Updater manifests" \
    --notes "应用内更新清单，由 Release 流水线自动维护，请勿手动编辑。"
fi
gh release upload "$MANIFEST_TAG" "$MANIFEST" --clobber

echo "✓ 发布完成: $TAG + $MANIFEST_TAG/$MANIFEST"
