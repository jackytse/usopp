# i18n 动态文案改造台账（T04）

> 工程师：寇豆码 ｜ 依据：`docs/09-i18n-design.md` §6 三条路径 / §7 WIRED 约束 / §9 ｜ 目标：让语言切换在动态文案上真正生效，且不破坏既有 199 个测试与冻结原型。

本文记录「哪些动态文案走了哪条翻译路径」，供后续维护与新增文案时对照。核心原则：**中文即 key、fallback 永不空白、被 spec 抽取的 WIRED 区零改动**。

---

## 1. 三条路径速查

| 路径 | 适用场景 | 落地形式 | 是否改调用点 |
|---|---|---|---|
| **P-A sink** | 所有 `toast(...)` 文案 | 仅 `toast()` 函数体 `el.textContent = tr(msg)` | 否（调用点中文原样） |
| **P-B walker** | `innerHTML` 拼出的动态标签 + 混合内容节点 | 容器加 `data-i18n-scope=""`，`applyLocale()` 用 TreeWalker 命中「trim 后恰好是词表 key」的文本节点 | 否（模板字面量原样） |
| **P-C 显式 `tr()`** | 带插值的组合文案，且所在 WIRED 区不被 spec 抽取 | `tr(key, params)` 就地重构 | 是（仅安全区） |

幂等性：`applyLocale()` 与 `tr()` 均可重复调用——译文（英文/繁体）不再命中中文 key，二次调用为 no-op。

---

## 2. toast sink（P-A，覆盖全站）

- **改动位置**：`index.html` `const toast = (msg, warn) => {...}` 内 `el.textContent = tr(msg)`（原 `= msg`）。
- **调用点**：一个字未改。以下被 spec 用 `new Function` 抽取执行的 WIRED 区保持中文原文，spec 注入的 mock `toast` 仍收到中文，断言不受影响：
  - `configGridClick` / `configGridInput` / `addMenu` / `saveParams` / `clearData` / `clearHistory` / `exportConfig` / `checkUpdateButtons` / `hexToggle` 单行
  - `taskPersistenceBootstrap`、`parseMessage`（`ta200Battery.spec.ts`）
- **带参数拼接**：如 `'已加载 ' + n + ' 条'`、`'已导出 ' + n + ' 条'`，sink 层 `tr()` 对整串查表，不命中则回退中文原文——**按设计可接受**（`docs/09-i18n-design.md` §6.2 / 用户拍板）。需要翻译的少量组合已改走 P-C（见 §4）。
- **外部数据**：后端 `r.message` / `checkUpdate()` 返回文本非前端字面量，sink 不命中时原样显示（数据性，不强翻）。

---

## 3. 状态栏与动态 DOM

### 3.1 状态栏（P-C，`terminalStatusLabel` WIRED 区）

`renderStatusbar()` 内组合串改为 `tr()` + `{ip}/{port}` 插值；**注意局部 `const t = active()` 是任务对象，翻译一律走 `tr`**，绝不写 `t()`。WIRED begin/end 锚点原文逐字保留。

| 原拼接串 | 改造后 | en-US | zh-TW |
|---|---|---|---|
| `'服务器 ' + ip + ':' + port + ' 套接字连接已经连接.'` | `tr('服务器 {ip}:{port} 套接字连接已经连接.', {...})` | ✅ | ✅ |
| `'服务器 ' + ip + ' 已经断开，套接字连接已经关闭.'` | `tr('服务器 {ip} 已经断开，套接字连接已经关闭.', {ip})` | ✅ | ✅ |
| `'客户端套接字连接成功，可以发送数据至目标服务器.'` | `tr(...)` | ✅ | ✅ |
| `'UDP 服务已开启，终端 ' + ip + ':' + port + ' 已上报.'` | `tr('UDP 服务已开启，终端 {ip}:{port} 已上报.', {...})` | ✅（T04 新增词） | ✅（新增） |
| `'平台 ' + ip + ':' + port + ' 已配置.'` | `tr('平台 {ip}:{port} 已配置.', {...})` | ✅（新增） | ✅（新增） |
| `'平台地址未生效.'` / `'客户端套接字连接已经关闭.'` / `'UDP 监听已停止.'` | `tr(...)` | ✅ | ✅ |
| 短标签 `'已连接'/'未连接'/'等待连接'/'未开启监听'/'已配置'/'未配置'/'已上报'/'等待上报'/'终端已上报'/'等待终端上报.'` | `tr(...)` | ✅（缺词已补） | ✅（缺词已补） |
| `'双向透传中 · 平台与终端均已连接'` / `'已停止 · 未开启监听'` / `'已停止 · 未建立转发链路'` / `'双向转发中 ·'` | `tr(...)` | ✅ | ✅ |

> 保留并发成员已合入的 UDP/TCP 底栏分支语义（UDP 用「已配置/已上报」，TCP 用「已连接/未连接」）；T04 仅在外层包 `tr()`，未改分支逻辑。

### 3.2 动态容器 scope（P-B）

为 `innerHTML` 重绘区容器补 `data-i18n-scope=""`，使其文本节点能被 walker 命中（trim 后恰好是词表 key 才替换，术语/数据天然不误伤）：

| 容器 | 作用 |
|---|---|
| `#taskTree` | 侧栏任务树分组标签等 |
| `#statRow` | 概览统计卡指标名 |
| `#parsePopBody` | 解析弹窗结构标签（帧信息/业务字段/原始长度…） |
| `#configGrid` | 转发配置字段标签 |

已有 23 个 `data-i18n-scope`（帮助页混合内容节点）保持不变；T02 的 `274+38+23` 静态标记零改动。

### 3.3 字号档位（P-C，`settingsChange` 安全区）

`$('#fontSizeLabel').textContent` 由 `['小','默认','大'][...]` 改为 `tr([...])`，两处（`renderSettings` 与 `settingsChange`）同步。词表已有 `小/默认/大` 三条。

---

## 4. 设置页假功能文案（删除 + 接线）

| 位置 | 改造前 | 改造后 |
|---|---|---|
| `index.html` 语言说明 | `选择应用显示语言；本原型界面保持中文演示`（`data-i18n` 同值） | `选择应用显示语言，立即生效`（`data-i18n` 同值；两表词同步） |
| 语言 change toast | `'界面语言已设为 ' + name + '（原型界面保持中文演示）'` | `tr('界面语言已设为 {name}', { name })` |
| 语言 change 接线 | 无 | 先 `window.USOPP_I18N?.setLocale(String(value))`，再由引擎通知重渲染 + `applyLocale(document)` |

- `settingsChange` 经核查**未被任何 spec 用 `new Function` 抽取执行**（`i18n-coverage.spec.ts` 仅在锚点序列里列出它），故区内新增 `tr()` 安全；仍用 `window.USOPP_I18N && ...` 守护，避免注入 stub 时抛错。
- 语言选项名 `简体中文/繁體中文/English` 按设计不翻译（各语言保持自身名称）。
- 连带更新 `i18n-coverage.spec.ts` 的静态文本 SHA256 基线（仅此一处字符串变化，T02 其余静态原文逐字未动）。

---

## 5. 切换联动 onLocaleChange（设计 §8）

boot 阶段注册一次（在 `chartsResize` WIRED 区之前的非 WIRED 区）：

```js
window.USOPP_I18N.onLocaleChange(function () {
  renderAll();                                   // 树/概览/配置/发送/历史/状态栏/console
  if ($('#settingsModal').classList.contains('open')) renderSettings();
  if ($('#parsePopover').classList.contains('open') && lastParseUid != null) openParsePanel(lastParseUid);
});
```

- **顺序（关键）**：`setLocale()` 内部先持久化 → 设 `<html lang>` → 通知上述回调重绘 → 最后 `applyLocale(document)` 统一翻译。回调内**不重复调 `applyLocale`**，避免重渲染把译文刷回中文。
- `lastParseUid` 在 `openParsePanel(uid)` 成功打开时记下，切换后仅当弹窗处于 open 状态才重开，避免无谓弹窗。
- 已弹出的 toast 不重绘（2.6s 自动消失），允许旧语言残留至消失（设计 §8）。

---

## 6. 解析弹窗专业字段：fallback 中文（不翻）

`buildParseDetail()` 的 `<h4>` 结构标签「帧信息 / 业务字段」与 frameRows 外层标签（原始长度/方向/时间/原始报文…）进词表，走 P-B walker 翻译。

`parseMessage()` 内业务字段专业名（`0x0F02` 电量、报警位、状态位、东经/西经/南纬/北纬、卫星数、附加信息项名等）**不进词表、保持中文**——用户已拍板长尾 fallback；该函数被 `ta200Battery.spec.ts` 抽取并断言中文 note/title，**零改动**。

---

## 7. 数据性内容（根本不翻）

协议代号与版本（TCP/UDP/JT/T808/1078/TA200/2929）、HEX/0xNN/bitN、IP/端口/时间/字节数、用户任务名、样例报文载荷、`data-keywords`、`<option>` 语言原生名称、版本号 `0.1.5` —— walker 按「trim 后恰好是词表 key」命中，这些数据不构成 key，天然不被改写。

---

## 8. T04 新增/调整词条清单

两表 key 集合保持一致，新增词条（en-US / zh-TW）：

| key | en-US | zh-TW | 用途 |
|---|---|---|---|
| `选择应用显示语言，立即生效` | Select the display language; changes take effect immediately | 選擇顯示語言，立即生效 | 替换设置页假文案（原 key 删除） |
| `平台 {ip}:{port} 已配置.` | Platform {ip}:{port} configured. | 平台 {ip}:{port} 已設定. | 状态栏 UDP 服务端 |
| `UDP 服务已开启，终端 {ip}:{port} 已上报.` | UDP service started; terminal {ip}:{port} reported. | UDP 服務已開啟，終端 {ip}:{port} 已回報. | 状态栏 UDP 客户端 |
| `等待终端上报.` | Waiting for terminal report. | 等待終端回報. | 状态栏 UDP 等待 |
| `终端已上报` | Terminal reported | 終端已回報 | 状态栏简版 |
| `等待上报` | Waiting for report | 等待回報 | 状态栏短标签 |
| `未配置` | Not configured | 未設定 | 状态栏短标签 |

既有 `界面语言已设为 {name}`（复数插值）沿用，未改。

---

## 9. 附带修复：applyLocale 反复切换卡在旧语言（浏览器实测发现）

- **现象**：zh-CN → en-US 正常；但 en-US → zh-TW → zh-CN 时静态 `[data-i18n]` 标签（Settings/General/Language…）卡在英文不回切。
- **根因**：引擎 `applyLocale()` 第 1/3 步只替换「当前文本恰好等于中文 key」的文本节点；译一次后文本不再是中文 key，无法再次命中。与设计 §5.3「标记节点每次从原始 key 重算」矛盾。
- **修复**（`public/i18n.js`，仅 `applyLocale` 函数体，`API`/词表结构零变动）：
  - `[data-i18n]` / `[data-i18n-*]`：原始 key 就在属性里（T02 已存中文原文），每次 `getAttribute` + `t(key)` 重算写回，保留首尾空白；不再用「当前文本 === key」判断。T02 保证每个 `[data-i18n]` 至多一个直接文本节点，`<svg>`/`<span>` 子元素原样保留。
  - `[data-i18n-scope]`：新增 `WeakMap<Text,key>`（`scopeNodeKeys`）。TreeWalker 首次 trim 命中词表 key 时记下 key，此后每次从该 key 重算；节点被 `innerHTML` 重建后 WeakMap 条目自然失效、下次命中重新记录。
  - 数据性文本（IP/数值/协议代号/任务名）永不命中词表 key，不会被记录，天然不误翻；zh-CN 下 `t(key)` 返回 key 自身，同 locale 连续应用幂等（T02 coverage 第③条保持绿）。
- **回归**：`i18n-dynamic.spec.ts` 增「多语言反复切换」用例（en-US → zh-TW → zh-CN → en-US → zh-CN，断言 Settings/General/Language/中转任务 每轮正确 + TCP/UDP 不误伤 + zh-CN 幂等）；浏览器实测四步来回切换静态/动态标签均正确、console 无异常。

---

## 10. 附带修复：周期重绘回退中文 + 动态值节点被静态 key 覆盖（QA T05 实测发现）

- **回退中文**：切语言后约 1s，两个周期时钟（1s `renderOverview()`、1.6s `renderStatusbar()`）用中文原文重建 `#statRow`/`#toggleRun` 等 DOM，无翻译收尾 → 回退中文。
  - 修复：新增 `syncDynamicI18n()`（`index.html`，作用域仅限 `I18N_DYNAMIC_ROOTS` 一组动态容器的 TreeWalker，trim 命中词表 key 才翻、保留首尾空白、数据性文本不误翻）；在 `renderOverview/renderTree/renderDetail/renderConfig/renderSend/renderHistory/openParsePanel` 尾部用 `typeof` 守卫调用。被 spec `new Function` 抽取、未注入 `window` 时自动 no-op。
- **动态值节点被静态 key 覆盖**：`#barPlatform/#barTerminal/#toggleRun/#barText/#ovTitleText` 等带 `data-i18n` 静态 key，但内容是 `render*()`/`tr()` 按状态动态生成的。引擎 `applyLocale()` 第 1 步无条件把 `t(属性 key)` 写回文本，若属性 key 仍是初始中文原文，会把已生成的正确译文刷回固定首值（停机任务却显示 `Connected`、启动按钮显示 `Stop Forwarding`）。
  - 修复：新增 `syncDynamicI18nAttrs()`（`I18N_DYNAMIC_VALUE_NODES`），在 boot 与 `onLocaleChange` 两处 `applyLocale(document)` 之前，把这些节点的 `data-i18n` 属性同步为其当前 `textContent`——已是目标语言时 `t(key)` 找不到中文 key、原样返回，`applyLocale` 对它们成为幂等 no-op。保留 `data-i18n` 标记（274 个不变），不改中文字符串、不碰引擎。
- **回归**：`i18n-dynamic.spec.ts` 增两用例——「周期重绘后文案不回退中文」（en→zh-TW→zh-CN→en 四轮）与「动态值节点不被静态 key 覆盖」（属性 key 同步前后 `t()` 结果断言 + 结构守卫）。
- **浏览器 2 秒实测（核心验收）**：
  - en-US 停机：等 2.5s 后 `#statRow`=Uptime/Messages、`#toggleRun`=Start Forwarding、`#barPlatform`=Not Connected、`#barTerminal`=Not Listening，`#barText`=Server…disconnected；冷启动新 session 即刻为英文，无中文闪。
  - zh-TW 停机：等 2.5s 后 運行時間/收發報文/啟動轉發、未連線/未開啟監聽、任务树 運行中/已停止。
  - 任务名「新任务 7」在两语言下均保持原样（数据性内容不误翻）；console 无异常。

---

## 11. 测试与验证

- `src/__tests__/i18n-dynamic.spec.ts`（新建，8 用例）：toast sink、设置切换、onLocaleChange 联动、多语言反复切换、周期重绘不回退、动态值节点不被覆盖、解析专业字段 fallback、两表 key 同步。
- `src/__tests__/i18n-coverage.spec.ts`：静态文本 SHA256 基线更新（语言描述假文案 + 外部成员新增「源码·CNB/GitHub」设置项）。
- 全量：31 files / 212 tests 全绿；`pnpm check` / `pnpm build` 全绿；WIRED 锚点仍 27 对（54 个），begin/end 文本与配对不变；274 标记/38 属性/27 scope 不变。
- 浏览器实测（bsk + Vite dev server）：三语言切换设置页/状态栏/toast/解析弹窗结构标签真实变化；刷新后 locale 保持；假文案全站消失；反复切换不卡旧语言；周期重绘不回退、动态值节点正确；console 无异常。
