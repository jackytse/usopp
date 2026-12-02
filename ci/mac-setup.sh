#!/usr/bin/env bash
# usopp macOS 自建构建节点上的环境准备（参考 zoro 的 ci/mac-setup.sh）。
#
# 与 Linux 容器版 setup.sh（ci/setup.sh）的差别：
#   - 自建 Mac 节点**不支持 docker image**（CNB 文档明确），脚本直接跑在宿主机上；
#     所以这里做的是「检查 + 就地补装」，而不是「换镜像」。
#   - 宿主机的 HOME 是持久的，rustup / cargo / pnpm 缓存天然复用，
#     不需要 Linux 侧那种 copy-on-write 数据卷声明。
#
# 与 zoro 脚本的差异点：
#   - 缓存目录改为 ~/.cache/usopp-target（zoro 为 ~/.cache/zoro-target）；
#   - Node 校验阈值按 usopp 的 engines.node 提升到 >=22.12.0（zoro 只要求 >=20），
#     否则 vite-plus 的原生绑定可能装不上；Node 24+ 同样通过；
#   - 节点自带 Node 20.18.0 不满足阈值，故新增 Node 22 LTS 自动补装（参考
#     ci/win-setup.ps1 的便携安装策略）：解析 nodejs.org/dist/latest-v22.x/
#     目录页拿真实版本号，下载 darwin-arm64 tar.gz 到 ~/.cache/nodejs，
#     软链到固定 current 路径，写当前 PATH + profile，重跑命中缓存零下载；
#   - 其余检查流程与 zoro 一致。
#
# 检查顺序按依赖链排：node（pnpm 的宿主）→ pnpm → rust（cargo）→ xcode 工具链。
# 任何一项装不上都直接失败，让问题在「准备」阶段就暴露，
# 而不是跑到二十分钟的 Rust release 编译时才炸。
set -euo pipefail

echo "== macOS 构建节点环境检查（usopp）=="
sw_vers || true
uname -m

fail() {
  echo "✗ $1" >&2
  echo "$2" >&2
  exit 1
}

# ---------- 0. Node 版本判定与自动补装 ----------
# 判定标准与 package.json 的 engines.node 一致：>=22.12.0（Node 24+ 同样通过）。
# 用 process.versions.node 取纯数字，避免 `node -v` 的 v 前缀干扰比较。
node_version_ok() {
  command -v node >/dev/null 2>&1 || return 1
  local major minor
  major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  minor="$(node -p 'process.versions.node.split(".")[1]' 2>/dev/null || echo 0)"
  if [ "$major" -gt 22 ]; then return 0; fi
  if [ "$major" -eq 22 ] && [ "$minor" -ge 12 ]; then return 0; fi
  return 1
}

# 心跳：CNB 的「无输出超时」是 10 分钟，rustup / Node 下载静默期间极易被误杀。
# 每 20s 打一行保持任务活跃；EXIT trap 统一收掉，避免心跳进程残留打日志。
KEEPALIVE_PID=""
start_keepalive() {
  local label="$1"
  (
    while true; do
      sleep 20
      echo "[keepalive] ${label}... $(date +%H:%M:%S)"
    done
  ) &
  KEEPALIVE_PID=$!
}
stop_keepalive() {
  if [ -n "$KEEPALIVE_PID" ]; then
    kill "$KEEPALIVE_PID" 2>/dev/null || true
    wait "$KEEPALIVE_PID" 2>/dev/null || true
    KEEPALIVE_PID=""
  fi
}
trap 'stop_keepalive' EXIT

# 把固定的 Node bin 路径写进 profile（幂等），保证后续 stage / 重跑能找到 node。
# CNB stage 之间是新 shell，进程内 export 的 PATH 不继承，只能靠 profile 兜底；
# 这里用固定的 current/bin 路径，版本升级只需换软链、profile 不用改写。
persist_node_path() {
  local node_bin="$1"
  local marker="# usopp CI Node 22 LTS"
  local line profile
  line="export PATH=\"${node_bin}:\$PATH\""
  for profile in "$HOME/.zprofile" "$HOME/.bash_profile" "$HOME/.zshrc" "$HOME/.bashrc" "$HOME/.profile"; do
    touch "$profile" 2>/dev/null || continue
    if ! grep -Fq "$line" "$profile" 2>/dev/null; then
      printf '%s\n%s\n' "$marker" "$line" >> "$profile" 2>/dev/null || true
      echo "已写入 $profile: $line"
    fi
  done
}

install_node_22() {
  local os_arch node_home name archive node_dir current_dir listing
  case "$(uname -m)" in
    arm64|aarch64) os_arch="arm64" ;;
    x86_64) os_arch="x64" ;;
    *) fail "不支持的 Mac 架构: $(uname -m)" "仅支持 arm64 / x86_64" ;;
  esac
  node_home="$HOME/.cache/nodejs"
  mkdir -p "$node_home"
  current_dir="$node_home/current"

  echo "Node 不满足 >=22.12.0（当前: $(command -v node >/dev/null 2>&1 && node -v || echo '未安装')），自动安装 Node.js 22 LTS（darwin-${os_arch}）..."

  # 1) 先查缓存：current 软链指向上次解压的目录，重跑命中即零下载
  if [ -x "$current_dir/bin/node" ]; then
    export PATH="$current_dir/bin:$PATH"
    hash -r
    if node_version_ok; then
      echo "缓存命中: $current_dir/bin/node ($(node -v))"
      persist_node_path "$current_dir/bin"
      return 0
    fi
  fi

  # 2) 目录页解析真实文件名，不写死版本号（写死版本号容易 404）。
  #    国内自建节点访问 nodejs.org 可能极慢甚至卡死——给每次 curl 加
  #    --connect-timeout / --max-time 硬上限，并准备 npmmirror 镜像回退：
  #    官方源任一环节失败就用镜像重来，避免流水线被单个源拖到超时。
  local -a NODE_MIRRORS=(
    "https://nodejs.org/dist"
    "https://npmmirror.com/mirrors/node"
  )
  local base listing="" name=""
  start_keepalive "Node.js 22 LTS 目录页读取 / 下载"
  for base in "${NODE_MIRRORS[@]}"; do
    echo "尝试 Node 源: $base"
    if listing="$(curl -fsSL --connect-timeout 10 --max-time 60 --retry 2 --retry-all-errors --retry-delay 2 "$base/latest-v22.x/")"; then
      name="$(printf '%s\n' "$listing" | grep -oE "node-v[0-9]+\.[0-9]+\.[0-9]+-darwin-${os_arch}\.tar\.gz" | sort -V -u | tail -1 || true)"
      [ -n "$name" ] && break
    fi
  done
  if [ -z "$name" ]; then
    stop_keepalive
    fail "无法解析 Node.js 22 LTS 安装包文件名" "官方源与 npmmirror 均不可用，请检查网络"
  fi
  echo "选定: $name（源: $base）"

  # 3) 下载 + 解压；解压过的版本直接复用，不重复下载
  archive="$node_home/$name"
  node_dir="$node_home/${name%.tar.gz}"
  if [ ! -x "$node_dir/bin/node" ]; then
    local downloaded=0
    for base in "${NODE_MIRRORS[@]}"; do
      echo "下载: $base/latest-v22.x/$name"
      if curl -fsSL --connect-timeout 10 --max-time 300 --retry 2 --retry-all-errors --retry-delay 2 -o "$archive" "$base/latest-v22.x/$name"; then
        downloaded=1 && break
      fi
    done
    if [ "$downloaded" -ne 1 ]; then
      stop_keepalive
      fail "下载 Node.js 22 LTS 失败" "官方源与 npmmirror 均下载失败，请检查网络"
    fi
    echo "解压到 $node_home"
    tar -xzf "$archive" -C "$node_home" || {
      stop_keepalive
      fail "解压 Node.js 22 LTS 失败" "请确认 $archive 完整"
    }
    rm -f "$archive"
  else
    echo "缓存命中: $node_dir/bin/node，跳过下载"
  fi
  stop_keepalive

  # 4) 固定软链 + 当前进程 PATH + profile 持久化
  ln -sfn "$node_dir" "$current_dir"
  export PATH="$current_dir/bin:$PATH"
  hash -r
  persist_node_path "$current_dir/bin"
}

if ! node_version_ok; then
  install_node_22
fi
# 装完必须复验：仍不满足才 fail（避免出现「装了但 PATH 没切过去」的静默失败）
if ! node_version_ok; then
  fail "Node.js 自动安装后仍不满足 >=22.12.0" "当前: $(command -v node >/dev/null 2>&1 && node -v || echo '未安装')；请检查 ~/.cache/nodejs 与 profile 配置"
fi
echo "node: $(node -v)"

# ---------- 2. pnpm ----------
# 没有时优先用 corepack（node 自带，零额外安装）；corepack 不可用再退 npm -g。
# 与 zoro/Linux 侧统一版本 12.21.0，避免 lockfile 格式差异。
if ! command -v pnpm >/dev/null; then
  echo "pnpm 未安装，尝试 corepack..."
  if command -v corepack >/dev/null; then
    corepack enable pnpm 2>/dev/null || true
  fi
fi
if ! command -v pnpm >/dev/null; then
  echo "corepack 不可用，退回 npm 全局安装..."
  npm install -g pnpm@12.21.0
fi
echo "pnpm: $(pnpm -v)"

# ---------- 3. Rust 工具链 ----------
# 关键点：
#   (1) 先显式前置 ~/.cargo/bin —— 构建机可能已装 rustup，只是 PATH 没带，
#       旧逻辑用 `command -v cargo` 判断会误判为"没装"而跑全量 rustup-init；
#   (2) 已有 rustup 时走 toolchain 更新/重装路径，不要跑 rustup-init 全量重装：
#       CNB 自建 Mac 节点残留半损坏的 stable toolchain 时，全量重装会卡在
#       "could not rename ... Directory not empty / librustc-stable_rt.asan.dylib
#       detected conflict" 十分钟后失败（实测）；
#   (3) clean 临时目录 ~/.rustup/tmp 后再装，避免 rename 冲突；
#   (4) --profile minimal 只装 rustc/cargo/rust-std，不下载 docs/clippy；
#   (5) keepalive 定期输出——CNB「无输出超时」10 分钟，rustup 静默下载会被误杀。
export PATH="$HOME/.cargo/bin:$PATH"
hash -r 2>/dev/null || true

if [ -d "$HOME/.rustup/tmp" ]; then
  rm -rf "$HOME/.rustup/tmp"/* 2>/dev/null || true
fi

rust_ready() {
  command -v cargo >/dev/null 2>&1 && cargo --version >/dev/null 2>&1 \
    && command -v rustc >/dev/null 2>&1 && rustc --version >/dev/null 2>&1
}

if rust_ready; then
  echo "Rust 工具链已就绪: $(cargo --version) / $(rustc --version)"
elif command -v rustup >/dev/null 2>&1; then
  # 已有 rustup 但工具链不可用：卸载损坏的 stable 再最小重装，避免文件冲突
  echo "已有 rustup 但工具链不可用，重装 stable（minimal profile）..."
  start_keepalive "rustup toolchain 重装"
  rustup toolchain uninstall stable 2>/dev/null || true
  rm -rf "$HOME/.rustup/tmp"/* 2>/dev/null || true
  if rustup toolchain install stable --profile minimal --component rust-std; then
    rustup default stable >/dev/null 2>&1 || true
  else
    stop_keepalive
    fail "rustup toolchain 重装失败" "请检查网络，或手动执行 rustup toolchain install stable --profile minimal"
  fi
  stop_keepalive
else
  # 完全没有 rustup：首次安装（此时清理残留的半损坏配置）
  echo "cargo 未安装，安装 rustup（minimal profile）..."
  [ -f "$HOME/.rustup/settings.toml" ] && rm -rf "$HOME/.rustup" 2>/dev/null || true
  start_keepalive "rustup 安装"
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs \
    | sh -s -- -y --profile minimal --default-toolchain stable
  # 无论成败都要收掉心跳进程，不然它会一直活着打日志
  stop_keepalive
fi
export PATH="$HOME/.cargo/bin:$PATH"
hash -r 2>/dev/null || true
if ! rust_ready; then
  fail "Rust 工具链安装后仍不可用" "请检查 ~/.cargo/bin 是否在 PATH，或手动安装 rustup"
fi
echo "cargo: $(cargo --version)"
echo "rustc: $(rustc --version)"

# ---------- 4. Xcode 命令行工具 ----------
# .app / .dmg 打包与 codesign 都依赖它；没装时给出明确指引而不是让下游报晦涩错误
if ! xcode-select -p >/dev/null 2>&1; then
  fail "未安装 Xcode 命令行工具" "请执行: xcode-select --install"
fi
echo "Xcode CLT: $(xcode-select -p)"
command -v codesign >/dev/null && echo "codesign: 可用"

# ---------- 5. 依赖安装 ----------
# frozen-lockfile：与 CI 的其它链路保持一致，锁文件不对齐时立刻失败；
# --prefer-offline：优先命中宿主持久化的 pnpm store（HOME/Library/pnpm），
#   没有变化时全部走本地缓存，省掉几十秒到几分钟的下载
pnpm install --frozen-lockfile --prefer-offline
echo "pnpm store: $(pnpm store path)"

echo "✓ macOS 环境准备完成（缓存目录 ~/.cache/usopp-target）"
