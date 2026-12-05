# 09 · 真正多语言切换（i18n）系统设计与任务分解

> 架构师：高见远（Bob） ｜ 输入：产品经理 PRD + 主理人核查结论 + 用户三项拍板 ｜ 目标版本：v0.1.x（P0 先行）
>
> 本文只做设计与任务分解，不含实现代码。文中所有函数签名、文件路径、抽取规则均可直接落地。

---

## 0. 设计基线（不可动摇的约束）

| 编号 | 约束 | 来源 | 设计对策 |
|---|---|---|---|
| C1 | 根 `index.html`（3311 行）是当前运行入口，classic IIFE 在 `</body>` 前同步执行；`prototypeBridge.ts` 以 module script 随后加载 | 主理人核查 | i18n 用**独立 classic script 在 `<head>` 同步加载**；不把词表塞进 3308 行主脚本 |
| C2 | 27 对 `/* __USOPP_WIRED_BEGIN__/END__ */` JS 锚点 + 3 对 HTML 注释锚点；锚点**文本**必须保留（行号可漂） | 主理人核查 | WIRED 区内**尽量只留 `tr()` 调用**，锚点原样不动；被 spec 抽取执行的 WIRED 区**完全不改中文字符串**，改用「sink 翻译」 |
| C3 | `PersistedConfig` 五字段硬红线不可动 | 项目铁律 | 语言偏好只写原型 localStorage `usopp.prototype.v1` 的 `language` 字段，不进 IPC / Rust 配置 |
| C4 | 英文范围＝全量静态节点 + 高频动态；长尾解析弹窗专业术语 fallback 中文 | 用户拍板 | 词表按「高频必翻 / 长尾 fallback / 数据性不翻」三级分类（见 §12） |
| C5 | 繁体用独立词表、零新增依赖、TCP/UDP 等术语保持原样 | 用户拍板 | 词表内 `en-US` / `zh-TW` 两张表；建立术语白名单，禁止转换协议代号与数值 |
| C6 | 中文即 key、fallback 到 key 自身 | 主理人建议 | `t(key)` 未命中直接返回 key；zh-CN 词表为空表，天然实现默认中文 |
| C7 | 现有 spec 静态断言 index.html 原文，且多处 `new Function` 执行抽取片段 | 我逐文件核查 | 见 §9：sink 翻译 + 保留被断言字面量 + 不改冻结原型 |

**实测补充数据（我本机统计 `index.html`）：**

- 中文字符总数 **10959**（HTML 区 3945 / 内联 JS 区 7014），与 Brief 的 ~10928 一致。
- 静态 HTML 中文文本节点匹配 **333 处 / 302 个唯一值**（含少量 CSS 注释噪声，实际 UI 节点约 300）。
- 中文属性 **64 个**：`title` 25、`aria-label` 6、`placeholder` 7、`data-keywords` 7（搜索关键词，不翻）、`data-label` 19（toast 用 key，不在属性层翻译）。
- 内联 JS 中文字符串字面量 **821 处 / 578 个唯一值**，其中大量为解析协议专业字段、样例报文与系统事件文案。

---

## Part A · 系统设计

### 1. 实现方案（难点与选型）

#### 1.1 核心难点

| 难点 | 说明 | 解决思路 |
|---|---|---|
| D1 不能改 3308 行主脚本的既有字符串 | spec 静态断言 + WIRED 锚点 + 冻结原型逐字节比对 | **在「sink」统一翻译**（`toast()`、`applyLocale()`），而非逐调用点改写；静态 DOM 靠标记属性 |
| D2 spec 把 WIRED 区抽出来 `new Function` 执行 | 注入参数表固定（如 `configGridClick` 只注入 `e, active, toast, window, ...`），凭空出现的 `t()` 会 `ReferenceError` | 被抽取区**零改动**；翻译发生在 sink（真实 `toast` 未被抽取，spec 注入的 mock 仍收到中文原文，断言不受影响） |
| D3 `renderStatusbar()` 内已有局部变量 `const t = active()` | 与翻译函数 `t` 命名冲突 | 翻译函数统一以 `window.USOPP_I18N.t` 访问；IIFE 内另起别名 **`tr`**，绝不裸写 `t()` |
| D4 持久化会被 bridge 全量覆盖 | `prototypeBridge.ts:1023-1033` 每次 `savePrototypeSnapshot()` 用新对象整体 `setItem`，未知字段（如 `language`）会被抹掉 | bridge 的快照接口加 `language?: string`，写入时从 `USOPP_I18N.getLocale()` 取值；i18n 侧用**读-改-写**写回，双方互不覆盖 |
| D5 首屏中文闪一下 | 内联 IIFE 在 `<body>` 末尾执行；此前静态 HTML 已含中文 | i18n.js 在 `<head>` 同步读取偏好；在 IIFE 末尾 `renderAll()` 之后、`setView()` 之后**同一同步任务内**调 `applyLocale()`；加 CSS failsafe 双保险 |
| D6 Tauri WebView 下 `fetch('*.json')` 可能被拦 | 词表若拆成 JSON 会有协议/CORS 风险 | **词表内联进 classic script 的 JS 对象**，零 fetch、零构建依赖 |
| D7 动态 DOM 由 `innerHTML` 拼出 | 无法预标记全部节点 | `applyLocale()` 内置 **`[data-i18n-scope]` 内文本节点 walker**，按「trim 后恰好是词表 key」命中才替换；幂等（译文不再命中中文 key） |

#### 1.2 选型结论

- **载体**：新建 `public/i18n.js`（Vite 原样拷到 `dist/`，dev 由 Vite 直接服务），`<script src="/i18n.js"></script>` 置于 `<head>` 靠前位置，在主 IIFE 与主 module script 之前同步执行。选 `public/` 而非项目根，是因为根目录未被 Vite 作为静态资源收集，build 后不会出现在 `dist/`。
- **模式**：轻量模块模式（IIFE + 单一全局 `window.USOPP_I18N`），不是 MVC/MVVM——这是给纯过程式原型打的无侵入补丁。
- **key**：简体中文原文即 key；需要语境消歧时允许 `原文#语境` 形式（如 `打开#按钮`），fallback 剥离 `#语境` 后回退到基础 key。
- **插值**：`{name}` 占位符，`t('已加载 {n} 条', { n: 42 })`；未命中词条时仍做插值，得到 `已加载 42 条`，不出现裸 `{n}`、不出现空白。
- **零依赖**：不引 i18next / vue-i18n / Intl  polyfill；不新增 package、不改 lockfile、不改 vite.config（仅需新建 `public/` 目录）。

#### 1.3 架构分层

```
┌───────────────────────── <head> ─────────────────────────┐
│ <style i18n failsafe>  →  <script src="/i18n.js"></script> │  同步、读偏好、建 API
└───────────────────────────────────────────────────────────┘
              ↓ 提供 window.USOPP_I18N
┌─────────────────── index.html 内联 IIFE ──────────────────┐
│ const tr = USOPP_I18N.t.bind(USOPP_I18N)                  │
│ toast sink → tr(msg)                                       │
│ render*() 尾部 → applyLocale(scope)                        │
│ onLocaleChange → renderAll() + applyLocale(document)       │
│ 末尾 boot → setView() → applyLocale(document) → 解除 failsafe│
└───────────────────────────────────────────────────────────┘
              ↓ 读取/回写 language 字段
┌───────────────── localStorage usopp.prototype.v1 ─────────┐
│ { version, tasks, activeId, wiredIds, autoScroll, language }│
│  ↑ 写方一：i18n.persistLocale（读-改-写）                    │
│  ↑ 写方二：bridge.savePrototypeSnapshot（带 language 字段）  │
└───────────────────────────────────────────────────────────┘
```

---

### 2. 文件清单（相对路径）

| 文件 | 状态 | 职责 |
|---|---|---|
| `public/i18n.js` | **新建** | 唯一核心文件：词表（`en-US`/`zh-TW`）+ 引擎 API + `applyLocale()` + 持久化 |
| `index.html` | 改 | `<head>` 加 failsafe `<style>` 与 `<script src>`；IIFE 内加 `tr` 别名、toast sink、render 后 applyLocale、启动 applyLocale、语言切换接线；静态节点加 `data-i18n*`；动态 scope 加 `data-i18n-scope` |
| `src/prototypeBridge.ts` | 改 | `PersistedPrototypeSnapshot` 加 `language?: string`；`savePrototypeSnapshot()` 写入时带 language（3 行内改动） |
| `scripts/i18n-extract.mjs` | **新建** | 一次性/可复跑的抽取工具：扫描 index.html 静态区，输出带 `data-i18n` 的改写结果与 key 清单，跳过 SVG/CSS/注释/JS |
| `src/__tests__/i18n.spec.ts` | **新建** | 引擎单测：t 回退、插值、locale 校验、持久化读改写、applyLocale 幂等 |
| `src/__tests__/i18n-dynamic.spec.ts` | **新建** | 动态 sink 单测：toast 翻译、状态栏插值、切换重渲染钩子 |
| `src/__tests__/i18n-coverage.spec.ts` | **新建** | 覆盖率守卫：静态节点标记率、词表 key 覆盖率、术语白名单不被改写 |
| `docs/i18n-glossary.md` | **新建** | 翻译术语表（TCP/UDP/JT/T808/BSJ/TA200 等禁改清单 + 一致译法） |
| `docs/i18n-dynamic-map.md` | **新建** | 动态文案映射台账：哪些走 sink、哪些走 `tr()`、哪些 fallback 中文 |
| `docs/09-i18n-design.md` | 本文 | 设计基线，验收后补「as-built 差异」 |

> 说明：本文配套的 Mermaid 图另存 `docs/i18n-class-diagram.mermaid`、`docs/i18n-sequence-diagram.mermaid`。**不覆盖**已有的 `docs/class-diagram.mermaid` / `docs/sequence-diagram.mermaid`（属上一轮架构资产）。

---

### 3. 数据结构与接口

#### 3.1 `window.USOPP_I18N` API（精确签名）

```ts
type Locale = 'zh-CN' | 'zh-TW' | 'en-US';
type Dict = Record<string, string>;            // key = 中文原文（可带 #语境后缀）
type Params = Record<string, string | number>;

interface USOPP_I18N_API {
  /** 只读常量：支持的 locale 顺序，设置页下拉顺序与此一致 */
  SUPPORTED_LOCALES: readonly Locale[];         // ['zh-CN','zh-TW','en-US']
  DEFAULT_LOCALE: Locale;                       // 'zh-CN'

  /** 当前 locale（内存权威，启动来自 localStorage） */
  getLocale(): Locale;

  /**
   * 切换语言：校验 → 持久化 → 设 <html lang> → 通知监听器重渲染 → applyLocale(document)
   * @returns 是否成功（非法 locale 返回 false 且不产生任何副作用）
   */
  setLocale(locale: string): boolean;

  /**
   * 翻译。查找链：DICT[locale][key] → DICT[locale][baseKey] → baseKey(key 去掉 #语境)
   * 命中后执行 {name} 插值；未命中仍插值，保证不出现空白 key / 裸占位符。
   * 幂等：传入已是译文的英文串不会命中中文 key，原样返回（故可安全重复调用）。
   */
  t(key: string, params?: Params): string;

  /**
   * 批量应用翻译到 DOM：
   *  1) [data-i18n]            → 文本（保留子元素：只替换等于 key 的直接文本节点）
   *  2) [data-i18n-title]      → title 属性
   *     [data-i18n-placeholder]→ placeholder 属性
   *     [data-i18n-aria-label] → aria-label 属性
   *  3) [data-i18n-scope] 子树 → 用 TreeWalker 遍历文本节点，trim 后命中词表 key 才替换
   * 末尾同步 document.documentElement.lang = getLocale()
   * @param root 默认 document
   */
  applyLocale(root?: ParentNode): void;

  /** 注册语言变更回调；返回取消订阅函数。用于 index.html 重绘已打开区域 */
  onLocaleChange(cb: (locale: Locale) => void): () => void;

  /** 词表只读引用（测试与审计用；运行时勿直接改） */
  dictionaries: Readonly<Record<Exclude<Locale, 'zh-CN'>, Dict>>;

  /* 内部（下划线前缀，测试可 stub，业务勿用） */
  _readStoredLocale(): Locale;
  _persistLocale(locale: Locale): void;
  _interpolate(str: string, params?: Params): string;
}
```

#### 3.2 词表结构

```js
// public/i18n.js 内，单一 classic script，无 fetch
(function (global) {
  'use strict';

  // zh-CN 不建表：中文原文即 key，t() 未命中直接返回原文 = 天然默认/回退
  var DICTS = {
    'en-US': {
      // 静态节点（中文原文 → 英文）
      '布局重设计交互原型': 'Layout Redesign Interactive Prototype',
      '中转任务': 'Relay Tasks',
      '开始监听': 'Start Listening',
      '已加载 {n} 条': 'Loaded {n} items',
      '打开#设置弹窗': 'Open Settings',        // #语境 消歧示例
      // ...
    },
    'zh-TW': {
      '布局重設計互動原型': '布局重設計互動原型',  // 注意：key 始终是简体原文！
      '中转任务': '中轉任務',
      '开始监听': '開始監聽',
      '已加载 {n} 条': '已載入 {n} 條',
      '打开#设置弹窗': '開啟',
      // 协议代号保持原样：TCP / UDP / JT/T 808 / 0x7E 等不进表
      // ...
    }
  };
  // ... engine ...
  global.USOPP_I18N = api;
})(window);
```

**关键规则：**

1. **key 永远是简体中文原文**（不是繁体、不是英文、不是点号 ID）。`zh-TW` 表的 key 也必须与 HTML/JS 里的简体字面量完全一致，value 才是繁体。
2. **重复文案**：同名同义直接共用一个 key（如 '已连接' 在状态栏与概览含义相同）。同名不同义才用 `原文#语境`（`数据#名词` vs `数据#按钮`）；`t()` 先查带后缀 key，再回退基础 key。
3. **带变量文案**：key 写成含 `{param}` 的模板（`'已加载 {n} 条'`）；值里保留同名占位符（`'Loaded {n} items'`）。`t(key, params)` 统一插值。
4. **fallback 链**：`en-US` 未翻译 → 返回简体中文 key 本身（Never blank）；非法 locale → 回 `zh-CN`；`localStorage` 不可用/损坏 → 回 `zh-CN`。
5. **术语白名单**（`docs/i18n-glossary.md` 维护）：`TCP`、`UDP`、`TCP/UDP`、`JT/T 808-*`、`JT/T 1078`、`TA200`、`博实结 2929`、`IP`、`端口`、`HEX`、`0xNN`、`bit13` 等代号与型号在两种目标语言中**保持字面原样**；翻译脚本与人工 review 都必须遵守。

#### 3.3 类图（Mermaid）

```mermaid
classDiagram
    class USOPP_I18N_API {
        +SUPPORTED_LOCALES : Locale[]
        +DEFAULT_LOCALE : Locale
        -currentLocale : Locale
        -listeners : Function[]
        +getLocale() Locale
        +setLocale(locale : string) boolean
        +t(key : string, params : Params) string
        +applyLocale(root : ParentNode) void
        +onLocaleChange(cb : Function) Function
        -_readStoredLocale() Locale
        -_persistLocale(locale : Locale) void
        -_interpolate(s : string, params : Params) string
    }
    class Dictionaries {
        +enUS : Dict
        +zhTW : Dict
        +lookup(locale : Locale, key : string) string
    }
    class LocaleStorage {
        +STORAGE_KEY : string
        +readLanguage() string
        +writeLanguage(locale : Locale) void
    }
    class PrototypeIIFE {
        -tr : Function
        -appSettings : object
        +toast(msg : string, warn : boolean) void
        +renderAll(opts : object) void
        +renderStatusbar() void
        +renderSettings() void
        +openParsePanel(uid : number) void
        +boot() void
    }
    class PrototypeBridge {
        +PROTOTYPE_STORAGE_KEY : string
        +savePrototypeSnapshot() void
        +readPrototypeSnapshot() Snapshot
    }
    class PersistedPrototypeSnapshot {
        +version : number
        +tasks : Task[]
        +activeId : string
        +wiredIds : string[]
        +autoScroll : boolean
        +language : string
    }
    class StaticDOMMarkers {
        +data_i18n : string
        +data_i18n_title : string
        +data_i18n_placeholder : string
        +data_i18n_aria_label : string
        +data_i18n_scope : boolean
    }

    USOPP_I18N_API --> Dictionaries : reads
    USOPP_I18N_API --> LocaleStorage : read/modify/write
    USOPP_I18N_API --> StaticDOMMarkers : applyLocale walks
    PrototypeIIFE --> USOPP_I18N_API : tr / applyLocale / onLocaleChange
    LocaleStorage <--> PersistedPrototypeSnapshot : same JSON key
    PrototypeBridge --> PersistedPrototypeSnapshot : writes (preserves language)
```

---

### 4. 程序调用流程

#### 4.1 启动时序（防中文闪）

1. 解析 `<head>`：failsafe `<style>` 给 `html[data-i18n-boot] body { visibility:hidden; animation:i18n-failsafe 0s 2s forwards }`；随后 `<script src="/i18n.js">` **同步**执行：
   - `_readStoredLocale()` 读 `usopp.prototype.v1.language`，校验 → 非法回 `zh-CN`；
   - 设 `document.documentElement.lang`；
   - 建 `window.USOPP_I18N`，**此时不触碰 DOM**（body 尚未解析）。
2. 解析 body；到末尾 `<script>` 执行 IIFE：
   - 顶部建别名 `const tr = window.USOPP_I18N.t.bind(window.USOPP_I18N)`；
   - `defaultAppSettings` WIRED 区内 `language: 'zh-CN'` **保持不动**；在 WIRED END 之后用 `Object.assign({}, defaultAppSettings, { language: USOPP_I18N.getLocale() })` 覆盖，使 `#setLanguage` 下拉显示正确；
   - `taskPersistenceBootstrap` WIRED 区照旧恢复任务（不插入 i18n 逻辑，因该区被 spec 抽取执行）；
   - 正常完成 `renderAll()` → `setView()` → `syncSidebarToggle()`；
   - **同一同步任务内**调用 `USOPP_I18N.applyLocale(document)`，一次性翻译静态 DOM 与所有已渲染动态 DOM；
   - `document.documentElement.removeAttribute('data-i18n-boot')` 解除隐藏。
3. module script `prototypeBridge.ts` 随后加载；其 `savePrototypeSnapshot()` 写回时带上 `language: USOPP_I18N.getLocale()`，不覆盖偏好。

> 若步骤 2 因异常中断，failsafe 动画 2s 后强制显示中文，页面不会永久空白。

#### 4.2 切换时序（设置页选语言）

1. 用户改 `#setLanguage` → 触发 `settingsChange` WIRED 区监听器。
2. 区内在 `key === 'language'` 分支调用 `USOPP_I18N.setLocale(value)`：
   - 校验 `SUPPORTED_LOCALES`；非法直接 return false，UI 无副作用；
   - `_persistLocale()`：读 `usopp.prototype.v1` JSON（含 `version/tasks/...`）→ 只改 `language` → 写回；
   - 设 `<html lang>`；
   - 遍历 `listeners` 通知 index.html 重绘回调（`renderAll()`、`renderSettings()`、重开解析弹窗）；
   - 最后 `applyLocale(document)` 收尾，覆盖所有重绘产物。
3. 回到监听器：`appSettings.language = USOPP_I18N.getLocale()`；用 `tr('界面语言已设为 {name}', { name: option.textContent })` 生成**真实**提示（删掉旧「原型界面保持中文演示」假文案）；`toast(message)`。
4. `toast` sink 再调 `tr(message)`——此时 message 已是英文/繁体，不命中中文 key，原样显示（幂等）。

#### 4.3 时序图（Mermaid）

```mermaid
sequenceDiagram
    participant U as 用户/浏览器
    participant H as head(i18n.js)
    participant LS as localStorage(usopp.prototype.v1)
    participant IIFE as index.html 内联 IIFE
    participant DOM as DOM
    participant BR as prototypeBridge.ts

    Note over H,IIFE: 启动
    U->>H: 解析 <head> / 同步执行 i18n.js
    H->>LS: _readStoredLocale() 读 language
    LS-->>H: 'en-US'（或 null/损坏→zh-CN）
    H->>DOM: documentElement.lang='en-US'（不写 DOM 文本）
    H->>H: window.USOPP_I18N 就绪
    U->>IIFE: 解析 body 末尾 inline script
    IIFE->>IIFE: tr = USOPP_I18N.t.bind(...)
    IIFE->>IIFE: appSettings.language = getLocale()（WIRED END 之后）
    IIFE->>DOM: renderAll() / setView() 生成动态 DOM
    IIFE->>H: applyLocale(document)
    H->>DOM: 静态[data-i18n] + 属性 + [data-i18n-scope] 批量替换
    IIFE->>DOM: removeAttribute('data-i18n-boot') 解除隐藏
    U->>BR: module script 加载
    BR->>LS: savePrototypeSnapshot() 写入（language 从 getLocale() 取）

    Note over U,BR: 用户切换语言
    U->>IIFE: #setLanguage change（value='zh-TW'）
    IIFE->>H: setLocale('zh-TW')
    H->>H: 校验 SUPPORTED_LOCALES
    H->>LS: 读整包 JSON → 改 language → 写回（保留 tasks）
    H->>DOM: documentElement.lang='zh-TW'
    H->>IIFE: onLocaleChange 回调（renderAll/renderSettings/重开解析框）
    IIFE->>DOM: 重绘已打开区域
    H->>DOM: applyLocale(document) 最终翻译
    H-->>IIFE: true
    IIFE->>IIFE: appSettings.language=getLocale(); tr('界面语言已设为 {name}')
    IIFE->>DOM: toast(tr(...)) → sink 再 tr()（幂等）显示
```

---

### 5. 静态节点抽取策略（396+ 节点）

#### 5.1 抽取原则

| 目标 | 标记方式 | 说明 |
|---|---|---|
| 纯文本叶子元素（无子元素） | `<div data-i18n="中转任务">中转任务</div>` | `applyLocale` 直接 `textContent = t(key)` |
| 混合内容（含 `<svg>`/`<span>` 子元素） | `<button data-i18n="更新">…<svg/>更新</button>` | **不覆盖 children**：只替换 `textContent` 等于 key 的直接文本节点 |
| `title` / `placeholder` / `aria-label` | `data-i18n-title="单击切换"` / `data-i18n-placeholder="搜索设置"` / `data-i18n-aria-label="关闭"` | 用 `setAttribute`，不动原属性以外的任何东西 |
| 动态生成的 DOM | 容器加 `data-i18n-scope`（如 `#taskTree`、`.stats`、`.statusbar`、`#settingsModal [data-setting]` 所在 pane、`#parsePopBody`、`.console-foot`） | walker 按 trim 后命中词表 key 才替换；幂等 |
| `<option>` 的语言名称（简体中文/繁體中文/English） | **不标记** | 各语言保持自身名称是通用做法，避免切换后选项自指混乱 |
| `data-keywords`（7 个搜索关键词） | **不标记、不翻译** | 是搜索元数据；如需支持英文搜索，另加英文关键字而非翻译中文 |
| `data-label`（19 个） | **不标记为属性翻译** | 它是 toast 的中文 key；在 `settingsChange` 里 `tr(label)` 翻译，属性保持中文原文 |
| SVG `<use href>` / `<title>`、`aria-hidden` | **跳过** | 图标无文案；不要给 `<svg>` 加 `data-i18n` |
| CSS `content:"..."`、`/* 中文注释 */` | **跳过** | 抽取脚本必须限定在 `<body>` 且排除 `<script>`/`<style>` 区间 |
| `<script>` 内字符串 | **不由抽取脚本处理** | 走 §6 动态策略；避免误伤被 spec 断言的字面量 |

#### 5.2 脚本批量 vs 手工

- **主用脚本**：`scripts/i18n-extract.mjs` 解析 index.html 的 `<body>`（切掉 `<script>`/`<style>`/注释），用正则/轻量 DOM 解析器遍历元素，对每个「仅含文本子节点且 trim 后含中文」的元素生成 `data-i18n="原文"`，对指定属性生成 `data-i18n-*`；输出 diff 供人工 review 后落地。**脚本只加属性、绝不改写原文**，因此视觉与既有静态断言零变化。
- **手工兜底**：混合内容节点（按钮内 SVG + 文字）、需要 `#语境` 消歧的同名文案、动态 scope 的容器标记，由工程师按 review 清单手工补。
- **防误伤四道闸**：① 跳过 `<script>/<style>/<!-- -->`；② 跳过 `svg`/`path`/`use` 等标签；③ 属性白名单（仅 title/placeholder/aria-label）；④ 跑 `i18n-coverage.spec.ts` 断言「zh-CN 语言下导出 DOM 文本与改动前逐节点一致」。

#### 5.3 幂等性保证

`applyLocale()` 可重复调用：标记节点每次从 `data-i18n` 读原始 key 重算；walker 只对「trim 后是中文 key」的文本节点动手，译文（英文/繁体）不再命中，二次调用是 no-op。这使得 `renderAll()` 后无脑再 `applyLocale()` 是安全的。

---

### 6. 动态文案改造策略

#### 6.1 三条改造路径（按风险从低到高）

| 路径 | 适用场景 | 做法 | 对 spec 的影响 |
|---|---|---|---|
| **P-A sink 翻译（首选）** | 所有 `toast(...)` 文案，尤其位于被 spec 抽取执行的 WIRED 区（`configGridClick`、`configGridInput`、`saveParams`、`clearData`、`clearHistory`、`exportConfig`、`checkUpdateButtons`、`hexToggle` 行等） | 只改 `toast` 函数体：`el.textContent = tr(msg)`。调用点**一个字都不动** | 零。spec 注入的 `toast` mock 仍收到中文原文，断言原样通过；hexToggle 行与冻结原型仍逐字节一致 |
| **P-B walker 后处理** | `innerHTML` 模板里的静态标签（`renderTree`、`renderConfig`、`renderSend`、`renderHistory`、`renderOverview`、解析弹窗 `#parsePopBody`） | 给容器加 `data-i18n-scope`；`render*()` 尾部或 `applyLocale(document)` 统一扫描。模板字面量里被 spec 断言串（如 `'收发报文'`、`'开始监听'`、`'RR ' + rr + ' · LR ' + lr]`）**保持原样** | 零。字面量不变，spec `toContain` 全过 |
| **P-C 显式 `tr()`（谨慎）** | 带插值参数的组合文案（状态栏、设置 toast、复制成功提示），且**所在 WIRED 区不被任何 spec 抽取执行**（已逐一核查：`settingsChange`、`terminalStatusLabel` 安全） | 用 `tr(key, params)` 重构；保留 WIRED begin/end 锚点原文 | 需跑全量门禁确认；已核查无 spec 抽取这两区 |

#### 6.2 具体落点

- **toast（P-A）**：`index.html:1896` 的 `toast` 内 `el.textContent = msg` → `el.textContent = tr(msg)`。一处改动覆盖全站 toast。
- **状态栏（P-C）**：`renderStatusbar()`（位于 `terminalStatusLabel` WIRED 区内）把拼接串改为：
  ```js
  const serverMsg = t.running
    ? tr('服务器 {ip}:{port} 套接字连接已经连接.', { ip: t.platformIp, port: t.platformPort })
    : tr('服务器 {ip} 已经断开，套接字连接已经关闭.', { ip: t.platformIp });
  const clientMsg = t.running
    ? (t.mode === 'TCP' ? tr('客户端套接字连接成功，可以发送数据至目标服务器.')
       : tr('UDP 服务已开启，终端 {ip}:{port} 就绪.', { ip: t.terminalIp, port: t.terminalPort }))
    : tr('客户端套接字连接已经关闭.');
  ```
  注意局部 `const t = active()` 仍在，翻译一律走 `tr`。`['已连接','未连接','等待连接','未开启监听']` 等短标签走 P-B walker（它们是词表 key）或就地 `tr()`。
- **设置页自身（P-A + P-B）**：`.setting-title` / `.setting-desc` / `.nav-item` / `.settings-group-label` 全部 P-B/P-A 静态标记；`fontSizeLabel` 的 `['小','默认','大']` 在 `settingsChange` 里改 `tr(v)`（该区安全）；`data-label` 提示走 `tr(label)` 插值。
- **解析弹窗（P-B + fallback）**：外层标签「帧信息 / 业务字段 / 原始长度 / 方向 / 时间 / 原始报文」进词表；`buildParseDetail()` 生成的 `<h4>`/`<span>` 加 `data-i18n` 或由 walker 处理。`parseMessage()` 里的**业务字段专业名**（如 0x0F02 电量、附加信息项名）**不进词表、保持中文**——用户已拍板长尾 fallback。该函数被 `ta200Battery.spec.ts` 抽取执行并断言中文 note，绝不改动。
- **错误/成功提示（P-A）**：`'检测更新失败'`、`'复制失败，请手动选择报文'`、`'任务参数已导出到 usopp-config.txt'` 等全部由 sink 覆盖。
- **后端返回的 `r.message` / `checkUpdate()` 文本**：非前端字面量，不强翻；走 P-A 后 untranslated 原样显示（可接受，属于动态外部数据）。

#### 6.3 带插值参数的设计

`t(key, params)` 的插值在 sink 与显式调用处统一生效。示例词条：

| key | en-US | zh-TW |
|---|---|---|
| `已加载 {n} 条` | `Loaded {n} items` | `已載入 {n} 條` |
| `已复制原始报文（{n} 字节）` | `Copied raw message ({n} bytes)` | `已複製原始報文（{n} 位元組）` |
| `服务器 {ip}:{port} 套接字连接已经连接.` | `Server {ip}:{port} socket connected.` | `伺服器 {ip}:{port} 通訊端已連線.` |
| `{label} 已开启` | `{label} enabled` | `{label} 已開啟` |
| `界面语言已设为 {name}` | `Interface language set to {name}` | `介面語言已設為 {name}` |

---

### 7. 启动时序与 `<html lang>` 同步

- `<html lang="zh-CN">`（`index.html:2`）在 i18n.js 初始化时按偏好改写为 `zh-CN`/`zh-TW`/`en-US`（zh-TW 用 `zh-Hant`? **不用**——保持 `zh-TW`，与设置页 value 一致，便于断言与回读）。
- script 引入顺序（新增两行在 `<head>`）：

```html
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" ...>
<style id="i18n-failsafe">
  @keyframes i18n-failsafe { to { visibility: visible; } }
  html[data-i18n-boot] body { visibility: hidden; animation: i18n-failsafe 0s 2s forwards; }
</style>
<script src="/i18n.js"></script>
<title>...</title>
...
```

- Vite 的 `runtimeConfig()` 插件会在 `</head>` 前注入版本脚本，位于 i18n.js 之后，不冲突。
- build 产物：`public/i18n.js` → `dist/i18n.js`，`dist/index.html` 保留 `<script src="/i18n.js">`，Tauri 打包原样带上。dev / browser preview / Tauri 三种环境行为一致（都是本地静态文件，无 fetch、无 CORS 差异）。

---

### 8. 切换时的重渲染策略

`setLocale()` 通知回调由 index.html 在 boot 阶段注册一次：

```js
window.USOPP_I18N.onLocaleChange(function () {
  renderAll();                                  // 树/概览/配置/发送/历史/状态栏 + 数据区
  if ($('#settingsModal').classList.contains('open')) renderSettings();
  if (lastParseUid != null) openParsePanel(lastParseUid, /* silent */ true); // 解析弹窗开着则重开
  // applyLocale(document) 由 setLocale 在回调之后统一执行，无需在此重复
});
```

| 区域 | 触发方式 | 备注 |
|---|---|---|
| 侧栏任务树 / 概览 / 配置 / 发送 / 历史 | `renderAll()` | 从内存 state 重绘，不丢数据 |
| 状态栏 | `renderStatusbar()`（含在 renderAll） | 组合文案走 `tr()` |
| 设置弹窗 | 打开时 `renderSettings()` | 关闭时无需；下次打开自然读取新 locale |
| 解析弹窗 | 记住 `lastParseUid`，打开时重新 `openParsePanel()` | 关闭时跳过；专业字段 fallback 中文 |
| 实时数据区（console） | `renderConsole()`（含在 renderAll） | 高频区仅切换瞬间重绘一次，无性能问题 |
| 已弹出的 toast | 不重绘（2.6s 自动消失） | 允许旧语言残留至消失；不值得为此加状态 |
| 图表 SVG / 十六进制报文 / IP 端口 | 不重绘 | 数据性内容，无文案 |

---

### 9. WIRED 区处理与测试兼容（重点）

#### 9.1 WIRED 区分类处置

| 类别 | 区名 | 处置 |
|---|---|---|
| **被 spec 抽取执行**（严禁改中文字符串） | `taskPersistenceBootstrap`、`configGridClick`、`configGridInput`、`addMenu`、`saveParams`、`clearData`、`clearHistory`、`exportConfig`、`checkUpdateButtons`、`hexToggle` 单行、以及 `pad`→`buildParseDetail` 的解析代码段 | 零改动；toast 靠 P-A sink，文案靠 P-B walker，专业术语保持中文。锚点文本原样 |
| **不被 spec 抽取**（可改，保留锚点） | `settingsChange`、`terminalStatusLabel`、`prototypeDefaultSettings`、`relayDefaultsSetting`、`helpMultiTaskText`、`toggleRunStaticLabel`、`autoScrollChange`、`consoleAutoScroll`、`send`、`quickUpdateBtn`、`clearHistoryAll`、`clearAllLogs`、`randomStream`、`chartsResize`、`syncRelay`、`toggleRun`、`confirmRename`、`exportData`、`configGridInput`(已列)、`checkUpdate` 等 | 只在区内部加 `tr()` 调用或删假提示文案；**begin/end 注释整行逐字节保留**；尽量把长文案移入词表，区内只留短 key 调用 |

> 规则：任何 WIRED 区的 begin/end 锚点注释本身**永不改写**；区内改动后用 `grep -c '__USOPP_WIRED'` 确认仍为 49（27 对 JS + 3 对 HTML 注释 + 其它成对出现），并跑 `prototype-sync-check` 的锚点检查（若启用）。

#### 9.2 现有 spec 兼容策略（不改 spec）

| spec | 断言内容 | 我的设计为何不破坏 |
|---|---|---|
| `messageCounters.spec.ts`、`vueBehaviorRecovery.spec.ts` | `['收发报文', String(rr + lr)`、`'RR ' + rr + ' · LR ' + lr]`、`msgRR: seedCounts...` 等 | 这些 JS 字面量**一个字不改**；翻译发生在 walker（DOM 层），不改源码字符串 |
| `hexTogglePersistence.spec.ts` | index.html 的 `#hexToggle` 行与冻结原型**逐字节相同** | 该行零改动；toast 翻译在 sink（不在该行） |
| `configGridOptimistic.spec.ts`、`qa_exit_persistence.spec.ts` | 抽取 WIRED 区正文用固定参数表 `new Function` 执行 | 抽取区零改动，未引入新自由变量；注入的 `toast` mock 仍收到中文原文 |
| `ta200Battery.spec.ts` | 抽取 `parseMessage` 段，断言 `note`/`title` 中文 | 解析段零改动；专业术语按用户决策保持中文 |
| `newTaskNumbering.spec.ts` | 抽取 `addMenu`，断言 `'新任务 ' + nextTaskNumber()` | 抽取区零改动 |
| `udpListenConfig.spec.ts` | `toContain('开始监听')`、`'未开启监听'`、`'监听中 · 双向透传中'`、`not.toContain('接收字符（字节）')` | 这些字面量在 HTML/JS 中保留；加 `data-i18n` 属性不会移除原文 |
| `qa_ui_v2.spec.ts`、`qa_format.spec.ts`、`openSettingsShortcut.spec.ts` | 行为/IPC/快捷键为主，无静态中文文案断言 | 不受影响 |

**新增 spec（`i18n*.spec.ts`）单独验证新能力，不动任何既有 spec。**

**冻结原型 `docs/prototype/usopp-layout-prototype.html` 不改**：它是只读断言基线。`scripts/prototype-sync-check.mjs` 已归档、CI 不调用（主理人上轮核查），本次 index.html 新增 `data-i18n` 会加大与该冻结快照的非 WIRED 差异；若未来恢复该脚本，应重新生成快照或将其改为「忽略 data-i18n* 属性差异」，而不是回退 i18n 改造。

#### 9.3 Anything UNCLEAR（设计期假设）

1. **PRD 文档未落盘**：我未找到产品经理的独立 PRD 文件，设计依据为 team-lead 转述的完整 Brief；若 PRD 原文有更细的验收口径（如具体词条清单），以 PRD 为准并回填本文。
2. **`data-label` 的英文翻译时机**：现状假设在 `settingsChange` 里 `tr(label)`；若产品希望设置下拉的 `data-label` 也随语言变（用于无障碍读屏），需追加 `aria-label` 翻译（P2 可议）。
3. **解析弹窗「帧信息/业务字段」等专业字段**：用户拍板长尾 fallback 中文；本文按此处理，若后续要求全翻，只需补词表 key，不需改结构。

---

## Part B · 任务分解

### 10. Required Packages

**无新增第三方依赖（硬性要求）。**

```
- （无）i18n 引擎、词表、抽取脚本全部用原生 JS / Node 内置模块实现
- 复用现有：vite(Vite+ 8)、vitest 5.1.1、@types/node 22、typescript 5.9
```

---

### 11. 词表规模与工作量评估

#### 11.1 条目数估算（基于本机实测）

| 分类 | 唯一 key 估算 | en-US | zh-TW | 说明 |
|---|---:|---:|---:|---|
| 静态 UI 叶子节点 | ~300 | 全翻 ~300 | 全翻 ~300 | 标题/按钮/导航/设置项/空态等 |
| 静态属性（title/placeholder/aria-label） | ~38 | 全翻 ~38 | 全翻 ~38 | data-keywords/data-label 不计入 |
| 高频动态文案（toast/状态栏/弹窗按钮/错误提示） | ~180 | 全翻 ~180 | 全翻 ~180 | sink/walker/tr 三类覆盖 |
| 配置/协议下拉标签 | ~80 | 全翻 ~80 | 全翻 ~80 | 含「不解析（原始报文）」等 |
| 解析弹窗结构标签 | ~25 | 全翻 ~25 | 全翻 ~25 | 帧信息/业务字段等外层标签 |
| **必翻合计** | **~620** | **~620** | **~620** | 两种目标语言各一份 |
| 长尾专业字段（parseMessage 字段值） | ~250 | **fallback 中文** | **fallback 中文** | 按用户拍板，不进词表 |
| 数据性内容（任务名样例、IP/端口、HEX、0xNN、数字、版本号） | ~80 | **不翻译** | **不翻译** | 保真显示 |

> 唯一 key 总数 ~620；去重后 en-US / zh-TW 各约 620 条。以每条平均 8–12 中文字符计，两种语言各约 6000–7500 字符产出。

#### 11.2 必须翻 / fallback / 不翻清单

- **必须翻（P0）**：静态 UI 全量（396+ 节点含属性）、所有 toast（含被 spec 抽取的 WIRED 区文案——通过 sink 覆盖）、状态栏两段消息与连接态标签、设置页标题/说明/导航/空态/字号档位、解析弹窗外层结构与按钮、错误/成功提示、协议下拉标签。
- **fallback 中文（P1 可接受）**：`parseMessage()` 业务字段专业名（0x0F02 电量、附加信息项、bit 位说明等长尾）、后端 `r.message` / `checkUpdate()` 返回文本、尚未补译的新增 key。
- **根本不翻译（数据性）**：协议代号与版本（TCP/UDP/JT/T808/1078/TA200/2929）、HEX/0xNN/bitN、IP/端口/时间/字节数、用户任务名、样例报文载荷、`data-keywords`、`<option>` 的语言原生名称、版本号 `0.1.5`。

#### 11.3 工作量

| 工作项 | 估算 | 可并行 |
|---|---|---|
| i18n.js 引擎 + API + 持久化接线 | 0.5 人日 | — |
| 静态节点抽取脚本 + review + 落地标记 | 1–1.5 人日 | 与翻译并行 |
| en-US 词表 ~620 条翻译 + review | 2–3 人日 | 与抽取并行 |
| zh-TW 词表 ~620 条（简→繁转换 + 术语人工校对） | 0.5–1 人日 | 与 en-US 并行 |
| 动态 sink/walker/tr 改造 + 切换重渲染 | 1–1.5 人日 | 依赖引擎 |
| 新 spec + 全量门禁 + 浏览器实测 | 1 人日 | 收尾 |

> 关键路径约 **4–5 人日**（翻译与抽取并行压缩）。

---

### 12. 任务列表（按依赖排序，共 5 个）

#### T01 · i18n 引擎与启动基础设施 〔P0〕

- **源文件**：`public/i18n.js`(新建，仅引擎骨架 + 空词表对象)、`index.html`(head 加 failsafe style + `<script src="/i18n.js">`；IIFE 顶部加 `tr` 别名；appSettings.language 覆盖；末尾 boot 加 applyLocale + 解除 failsafe)、`src/prototypeBridge.ts`(Snapshot 加 `language?: string`；write 带 language)
- **依赖**：无（起点）
- **改动要点**：§3 API 全量落地；`_readStoredLocale`/`_persistLocale` 读改写；`applyLocale` 三类标记 + walker；`onLocaleChange` 注册表；`<html lang>` 同步；不触碰中文文案
- **验收**：页面加载无异常、`window.USOPP_I18N` 存在、`getLocale()` 反映 localStorage、zh-CN 下视觉逐像素不变、现有全量 spec 绿、`<script src="/i18n.js">` 在 build 产物中存在
- **并行**：完成后解锁 T02/T03/T04

#### T02 · 静态 DOM 抽取与标记 〔P0〕

- **源文件**：`index.html`(批量加 `data-i18n*` 与 `data-i18n-scope`)、`scripts/i18n-extract.mjs`(新建抽取工具)、`src/__tests__/i18n-coverage.spec.ts`(新建，标记率与 zh-CN 文本一致性守卫)
- **依赖**：T01
- **改动要点**：按 §5 规则；脚本只加属性不改原文；跳过 script/style/注释/SVG；手工补混合内容与 `#语境`
- **验收**：~300 静态节点 + ~38 属性全部标记；`i18n-coverage.spec.ts` 断言 zh-CN 下 DOM 文本与改造前一致；SVG/JS/注释零误伤；静态断言类 spec 全绿
- **并行**：可与 T03 同时进行（改 index.html vs 改 i18n.js）

#### T03 · en-US / zh-TW 词表翻译 〔P0〕

- **源文件**：`public/i18n.js`(填充两张词表)、`docs/i18n-glossary.md`(新建术语表)、`src/__tests__/i18n-dictionary.spec.ts`(新建，key 覆盖/回退/术语白名单校验)
- **依赖**：T01
- **改动要点**：按 §11 必翻清单全量翻译；占位符原样保留；协议代号白名单禁改；zh-TW key 必须是简体原文
- **验收**：必翻 key 覆盖 ≥98%；未命中回退中文无空白；术语白名单零改写；`i18n-dictionary.spec.ts` 绿
- **并行**：可与 T02 同时进行

#### T04 · 动态文案改造与切换联动 〔P0〕

- **源文件**：`index.html`(toast sink；状态栏 P-C 改造；settingsChange 删假提示+接 setLocale；解析弹窗标签；onLocaleChange 注册)、`src/__tests__/i18n-dynamic.spec.ts`(新建)、`docs/i18n-dynamic-map.md`(新建改造台账)
- **依赖**：T01（可与 T02/T03 并行推进，最终联调需 T03 词表）
- **改动要点**：严格按 §6 三条路径；被 spec 抽取的 WIRED 区零改动；锚点文本保留；切换时重渲染已打开区域
- **验收**：三语言切换后 toast/状态栏/设置页/解析弹窗结构标签真实变化；假提示文案「原型界面保持中文演示」全站消失；解析专业字段按拍板保持中文；`i18n-dynamic.spec.ts` 绿；**既有 26 个 spec 全绿**
- **并行**：与 T02/T03 部分并行，收口需在两者完成后

#### T05 · 引擎单测、全量门禁与浏览器实测 〔P1〕

- **源文件**：`src/__tests__/i18n.spec.ts`(新建引擎单测)、`scripts/i18n-audit.mjs`(新建覆盖率/术语审计脚本)、`docs/09-i18n-design.md`(补 as-built 差异与实测结论)
- **依赖**：T02、T03、T04
- **改动要点**：单测覆盖 get/set/t/applyLocale/onLocaleChange/持久化；审计脚本输出未翻译 key 清单；浏览器（bsk）实测三语言切换、刷新保持、首屏无中文闪烁；Tauri 内实测一次
- **验收**：`pnpm test`（既有 26 files/174 tests + 新增 4 spec）、`pnpm check`、`pnpm build`、`cargo test --locked` 全绿；dev/browser/Tauri 三环境行为一致；首屏无闪烁、切换 <100ms
- **并行**：收尾任务

---

### 13. Shared Knowledge（工程师必读）

1. **翻译函数叫 `tr`，不叫 `t`**。内联 IIFE 内 `renderStatusbar` 等函数已有局部 `const t = active()`；裸写 `t()` 会指向任务对象。统一 `const tr = window.USOPP_I18N.t.bind(window.USOPP_I18N)`。
2. **中文即 key**。`zh-TW` 表的 key 必须是简体原文，value 才是繁体；新增文案先在 HTML/JS 写简体中文，再加词表条目。
3. **WIRED begin/end 注释整行永不改写**；被 spec 抽取执行的区（清单见 §9.1）**连中文字符串都不要改**，只用 sink/walker。
4. **toast 不要在调用点翻译**。所有 `toast('中文')` 保持原样；翻译只在 `toast` 函数体内做一次（幂等）。
5. **`<option>` 语言名不翻译**、`data-keywords` 不翻译、`data-label` 属性不翻译（在 `settingsChange` 里 `tr(label)`）。
6. **fallback 永不空白**：`t()` 未命中返回 key 本身；插值后不允许残留 `{...}`（未提供的参数保留占位符是允许的，但调用方必须传齐已知参数）。
7. **持久化只写 `usopp.prototype.v1.language`**，读-改-写必须保留 `version/tasks/activeId/wiredIds/autoScroll`；绝不碰 `PersistedConfig`（Rust 五字段）。
8. **`<html lang>` 与 locale 同步**；切语言后必须 `applyLocale(document)` 收尾。
9. **幂等**：`applyLocale()` 可安全重复调用；不要给译文再加 `data-i18n` 标记。
10. **术语白名单**：TCP/UDP/JT/T808/TA200/2929/IP/HEX/0xNN/bitN/版本号保持原样，简繁翻译均不得改写。

---

### 14. 任务依赖图（Mermaid）

```mermaid
graph TD
    T01["T01 i18n 引擎与启动基础设施<br/>public/i18n.js · index.html · prototypeBridge.ts<br/>P0"]
    T02["T02 静态 DOM 抽取与标记<br/>index.html · i18n-extract.mjs · i18n-coverage.spec.ts<br/>P0"]
    T03["T03 en-US / zh-TW 词表翻译<br/>public/i18n.js · i18n-glossary.md · i18n-dictionary.spec.ts<br/>P0"]
    T04["T04 动态文案改造与切换联动<br/>index.html · i18n-dynamic.spec.ts · i18n-dynamic-map.md<br/>P0"]
    T05["T05 单测 · 门禁 · 三环境实测<br/>i18n.spec.ts · i18n-audit.mjs · 09-i18n-design.md<br/>P1"]

    T01 --> T02
    T01 --> T03
    T01 --> T04
    T02 -.->|最终联调| T04
    T03 -.->|最终联调| T04
    T02 --> T05
    T03 --> T05
    T04 --> T05

    classDef p0 fill:#e8f0fe,stroke:#2563eb,stroke-width:2px;
    classDef p1 fill:#fef3e8,stroke:#d97706,stroke-width:2px;
    class T01,T02,T03,T04 p0;
    class T05 p1;
```

> 并行窗口：T01 完成后，T02（DOM 标记）与 T03（词表翻译）可同时开工；T04 可同步启动 sink/walker 骨架，待词表就位后联调。

---

### 15. 风险与边界

| 风险 | 等级 | 表现 | 缓解 |
|---|---|---|---|
| 批量加 `data-i18n` 误伤 SVG / JS 模板串 / CSS content / 注释 | 中 | 图标消失、脚本语法错、spec 失败 | 抽取脚本限定 `<body>`、跳过 script/style/注释/svg；属性白名单；覆盖 spec 断言 zh-CN DOM 文本一致；分批落地+人工 review |
| 中文原文作 key 的鲁棒性（同文不同义） | 中 | 一处翻译错意 | `原文#语境` 消歧 + fallback 基础 key；术语表统一；review 时按界面截图核对上下文 |
| 繁体一字多义 / 简繁转换误伤术语 | 中 | 「转发」→「轉發」OK；「后台」等易错；TCP/UDP 被误转 | 简繁转换后**人工逐条校对**；术语白名单机器校验；协议代号不进表 |
| 浏览器预览与 Tauri 内不一致 | 低 | 一边生效一边不生效 | 词表内联 classic script、零 fetch、零 CORS；两环境共用同一 `dist`；T05 双环境实测 |
| 首屏中文闪烁 | 中 | 刷新瞬间看到中文再变英文 | head 同步读偏好 + IIFE 末尾同任务内 applyLocale + CSS failsafe；浏览器实测截图确认 |
| 切换性能 | 低 | 切语言卡顿 | 切换是低频操作；`renderAll()` 一次性重绘 + walker O(n)；实测 <100ms；toast 不重绘 |
| localStorage 被 bridge 覆盖导致偏好丢失 | 中 | 改完任务后语言回中文 | T01 同时改 bridge 写入带 language；i18n 读-改-写保留任务字段；T05 实测「切语言→改任务→刷新」链路 |
| spec 静态断言因加属性失败 | 低 | `toContain` 失配 | 只加属性不改原文；所有被断言字面量零改动；全量门禁在 T02/T04 后各跑一次 |
| 已打开解析弹窗切换后字段不更新 | 低 | 弹窗残留中文 | `lastParseUid` 记忆 + onLocaleChange 重开；专业字段本就 fallback 中文 |

---

### 16. 待明确事项

1. **PRD 原文**：请 team-lead 确认产品经理是否落盘独立 PRD；若有更细词条/验收表，回填本文 §11。
2. **设置页 `data-label` 无障碍**：是否需要随语言改 `aria-label`？本文按 P2 处理（不改），若需支持请追加需求。
3. **繁体 `<html lang>`**：本文用 `zh-TW`（与设置 value 一致）；若产品要求 `zh-Hant` 请明确，改动仅一处常量。
4. **解析弹窗长尾字段**：用户已拍板 fallback 中文；若后续拿到翻译资源，补词表即可，无需改代码结构。
5. **冻结原型同步脚本**：`prototype-sync-check.mjs` 已归档；是否需要随本次改造更新/废弃，请 team-lead 决策（本文建议保持归档不动）。

---

> 交付物：`docs/09-i18n-design.md`（本文）、`docs/i18n-class-diagram.mermaid`、`docs/i18n-sequence-diagram.mermaid`。架构师不改代码实现。
