# 更新清单发布关卡（updater-manifest gate）

## 背景与根因

三端（Linux / macOS / Windows）构建**并行**执行，每个平台完成时会把本平台的更新包与 `.sig` 上传到当前版本 Release。旧版 finalize 阶段只要收集到 **1 个** `.sig`，就生成 `latest.json` / `latest-beta.json` 并覆盖上传到固定 tag `updater-manifest`。

于是先完成的平台会短暂把「只含 1-2 个平台」的残缺清单覆盖到线上。此时缺平台的用户检查更新，Tauri updater 在当前平台 key 上找不到条目，会**直接报错**（不是「暂无更新」）。三端都完成后清单虽然会变完整，但中间态已足以造成用户侧故障。

## 方案：发布关卡（参考 zoro 项目的成熟实现）

两侧发布脚本共用 `ci/build-manifest.mjs`，它提供两个子命令：

- `assemble --sigs-dir <dir> --tag <tag> --url-mode cnb|github [--repo-slug <slug>] [--out <file>]`
  从 `.sig` 文件组装**候选清单**，不发布。
- `gate --candidate <file> [--current <file>] [--tag <tag>]`
  判定候选能否覆盖线上清单，输出单行 JSON `{publish, reason, missing}`；
  退出码：`0` 允许、`10` 策略拒绝、`2` 脚本错误。

判定规则（`evaluatePublish`）：

| 场景 | 结果 |
| --- | --- |
| 候选缺任一期望平台 | **拒绝**（残缺绝不发布，保留线上上一份完整清单） |
| 线上无清单 + 候选完整 | 允许（首次发布） |
| 候选版本 > 线上版本 | 允许 |
| 候选版本 < 线上版本 | 拒绝（防旧 tag 重跑导致降级） |
| 同版本 + 线上残缺 | 允许（从残缺补齐，修复历史遗留的残缺清单） |
| 同版本 + 线上完整 | 拒绝（幂等跳过） |
| 版本号非法 / 线上清单无法解析 | 保守拒绝 |

期望平台默认 `darwin-aarch64,windows-x86_64,linux-x86_64`，可用环境变量 `EXPECTED_PLATFORMS` 覆盖（仅供将来有意下架某平台时使用）。

## 两侧脚本的接入

### CNB：`ci/upload-release.sh` finalize

1. 下载本 release 的全部 `.sig` → 用 `assemble --url-mode cnb` 组装候选清单。
2. 匿名下载线上 `latest.json` / `latest-beta.json`（区分 `ok` / `absent` / `error`）；
   **非 404 的下载失败一律保守跳过**，不用候选贸然覆盖可能更新的线上清单。
3. 对正式 / 预发布通道分别 gate（预发布 tag 跳过 stable 通道）；两通道都没过则**完全不碰线上清单**。
4. 关卡通过后幂等创建 / 复用 `updater-manifest` Release，仅覆盖上传通过的通道。

通道规则不变：正式 tag 两清单都写本 release；预发布 tag 只写 beta。
任何失败只打 `WARN` 并返回 0，不阻塞发布主链路。

### GitHub：`ci/gh-publish.sh`

1. 上传安装包到版本 Release。
2. **完全没有 `.sig`**（无签名环境）→ `exit 1` 明确失败、CI 变红（v0.1.11 既定设计，commit 3f5b2b2）：避免「Release 成功但 updater-manifest 没有清单」的假象，暴露 secret 漏配。
3. 有 `.sig` 但平台不全 → `assemble --url-mode github` 生成候选，gate 判定残缺 → 拒绝覆盖线上清单；发布仍成功。
4. 匿名读取线上 GitHub `updater-manifest/<清单名>`（404 = 首次发布），仅上传通过 gate 的清单。

## 向下兼容（旧客户端无需升级）

- 清单 JSON 结构保持 Tauri updater 标准字段：
  `{ version, notes, pub_date, platforms: { <平台>: { signature, url } } }`。
- 平台 key、附件名、下载端点、minisign 签名与 `tauri.conf.json` 的 pubkey 均不变。
- 修复**只在发布脚本侧**，不改 `src-tauri/src/updater.rs`、不改 `tauri.conf.json`、不改任何客户端代码。

## 自测与门禁

```bash
node ci/build-manifest.mjs --self-test      # node:test：6 大关卡场景 + semver + 结构
pnpm test                                   # 含 src/__tests__/manifestGate.spec.ts
pnpm build && pnpm check && cargo test --locked
```
