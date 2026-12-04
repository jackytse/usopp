# 原型 / 桥接归档说明（Vue 上线 · T02）

> 状态：**已退役，仅供回退与历史参考**。本说明随「Vue 真正上线」迁移的 T02（原型/桥接退役与 CI 对齐）落盘。

## 1. 背景与总体原则

USOPP 的前端入口已由 classic IIFE 原型（`index.html`，2813 行，曾通过 `<script type="module" src="/src/prototypeBridge.ts">` 接线）一次性切换为最小 Vue 入口（`<div id="app">` + `/src/main.ts`）。

用户已拍板的四项决策中，与本归档相关的两条：

- **决策 2：原型归档保留、移出构建、不物理删除**；
- **决策 4：双轨检查立即退役**。

因此本仓库遵循「**保留文件、移出构建、停止维护**」的边界：归档对象一律不物理删除，但也不再参与生产构建、不再要求彼此保持同步、不再接受新功能。

## 2. 归档对象清单

| 对象 | 路径（相对仓库根） | 处置 | 是否参与生产构建 |
|---|---|---|---|
| 原始入口备份 | `index.html.bak-2026-12-04` | 原样冻结，唯一回退源 | 否（Vite 只认根 `index.html`，`.bak` 不参与） |
| 冻结原型 | `docs/prototype/usopp-layout-prototype.html` | 原样冻结，只读参考 | 否（位于 `docs/`，非 Vite 入口候选） |
| 桥接层 | `src/prototypeBridge.ts` | 保留源文件，顶部加归档标记，逻辑不变 | 否（用户已回退到原型启动，此文件为**当前运行时桥接层**；需在根 `index.html` 的 module script 中引用） |
| 双轨检查脚本 | `scripts/prototype-sync-check.mjs` | 保留源文件，顶部加归档停用注释 | 否（非构建脚本） |
| 原型回归 spec | `src/__tests__/` 下 4 个只读原型的 spec（详见 `vitest.config.ts` 的 `ARCHIVED_PROTOTYPE_SPECS`；实际数量随清理任务调整，原 13 个中多数已物理删除，`messageCounters.spec.ts` 因独占环形裁剪覆盖已解禁） | 源文件保留，从 vitest 执行中排除 | 否（测试不进产物） |
| `package.json` 的 `check:prototype` / `check:prototype:wired` | — | 已删除，执行时报 command not found 即符合预期 | 否 |
| `ci/test.sh` | — | 仅加退役说明注释；四步门禁（build / check / test / cargo test）不变 | 否 |

**注意**：原型与 bridge 之间、原型与 Vue 源码之间的「双轨一致性」不再维护。`styleSync` 等校验两份 HTML 逐字节一致的 spec 已随双轨检查一并停用，不要因为颜色/CSS token 不同就试图重新同步原型文件。

## 3. 冻结快照 SHA-256（回退校验基准）

以下哈希在入口切换前采集，切换后必须保持不变；任何改动都意味着冻结快照被破坏，应立即恢复：

```text
3e54bcd5370617b9ad3ddb11c4f1ecaf4ab351e20f544880657c8889e3d89f36  index.html.bak-2026-12-04
e0f8c3d2d4b2c8616b0833eceb4293e353b89bf15a27233cb9b8b2e58e9b664d  docs/prototype/usopp-layout-prototype.html
```

**冻结原型 SHA 变更记录（如实登记，勿默默覆盖）**：
- `ae12a332…`（原 README 记录）不匹配任何 git 历史版本，属已消失的中间工作区快照；
- git HEAD 版本为 `8c518b4a…`；
- 工作区在本次任务期间多次变化：`11a4c588…`（16:33）→ `78cc7def…`（16:41:39，样式令牌）→ `66f1187a…`（16:48:24）→ `e0f8c3d2…`（16:51:17，当前值）。这些变更内容均为前序任务的有意改动（样式令牌、解析弹窗、`.log` 后缀等），与同期性能优化（renderConsole/uid/定时器）无关；QA 与工程师均声明未编辑 docs/，推测为并发进程/会话的延迟写入，且截至 16:51 仍在发生。
- **不接受"冻结只读"声称**：该文件在历史上已有 302 行未提交改动、本次又新增令牌变更，实际是可演进的参考原型。备份 `index.html.bak-2026-12-04`（SHA `3e54bcd5…`）才是唯一不可变的回退源。**接受 `e0f8c3d2…` 为当前实际基准**（若后续仍有漂移，以提交时实测值为准并在此追加记录）；如需严格冻结语义，应由项目方决定回退到 git HEAD 版本并重新评估这些 UX 改进。

### 校验方法

在仓库根目录执行：

```bash
shasum -a 256 index.html.bak-2026-12-04 docs/prototype/usopp-layout-prototype.html
```

如需逐字节比对回退源与冻结原型（历史上二者非 WIRED 区域一致，但现在**不再要求**一致，仅用于人工确认回退源未被篡改）：

```bash
diff -u index.html.bak-2026-12-04 docs/prototype/usopp-layout-prototype.html
```

## 4. 回退指引（仅在必要时）

1. 确认当前 `index.html` 已被换成 Vue 入口且构建异常，需回退到原型运行时；
2. 用 `index.html.bak-2026-12-04` 覆盖根 `index.html`（覆盖前先另存当前 Vue 入口）；
3. 确认 `src/prototypeBridge.ts` 仍存在且逻辑未变（本归档不删文件，仅加注释）；
4. 恢复 `package.json` 中的 `check:prototype*` script 与 `vitest.config.ts` 中被排除的 spec 后，再跑完整门禁；
5. 回退属于一次性切换的逆向操作，须整体 revert、双人复核，避免留下 Vue / 原型混接线。

> 说明：用户已于 2026-12-04 决定**重新以原 `index.html` 原型启动**，`prototypeBridge.ts` 是当前生产入口注入的桥接层（根 `index.html` 的 module script 引用它），`__usopp*` 全局对象由它注入、原型 IIFE 依赖之。上述回退路径记录的是此前 Vue 上线阶段的应急方案，仅供历史参考；当前主线的"归档对象"仅指 `.bak` 备份与冻结原型，`prototypeBridge.ts` 不在归档退役之列。

## 5. 维护红线

- **不要修改** `index.html.bak-2026-12-04` 与 `docs/prototype/usopp-layout-prototype.html`（含"顺手同步样式/文案"）。
- **不要**把 `prototype-sync-check.mjs` 重新接回构建 / CI / `package.json` script（双轨检查已退役）。`prototypeBridge.ts` 例外：它是当前原型启动的运行时桥接层，必须保留在 `index.html` 的 module script 中。
- **不要**为恢复测试数量而放行被排除的 spec；当前 4 个归档 spec 是只读原型的历史快照，`messageCounters.spec.ts` 因独占环形裁剪覆盖已解禁。
- Tauri 命令名 / 事件名 / payload / `PersistedConfig` 字段结构一律不变——这是回退可行性的前提。
