/**
 * QA 截图冻结片段（纯文本，不进产品运行时）。
 *
 * 用法：用 CDP Page.addScriptToEvaluateOnNewDocument({ source: QA_FREEZE_SOURCE })
 * 在文档脚本执行前注入。片段职责：
 *   1. 以 mulberry32 覆盖 Math.random（种子 0x5A17F00D）；
 *   2. 冻结 Date.now() 与无参 new Date() 到 2025-01-01T09:42:00（本地时区），
 *      new Date(ms) / new Date(y,m,d,...) 保留原语义；
 *   3. 捕获 setTimeout/setInterval，不自动执行，暴露 window.__qaAdvance(steps, delay)。
 *
 * 不新增 npm 依赖；产品源码与冻结原型零改动。
 */
export const QA_FREEZE_SEED = 0x5a17f00d;
export const QA_FROZEN_LOCAL_ISO = "2025-01-01T09:42:00";

export const QA_FREEZE_SOURCE = String.raw`(function () {
  'use strict';
  var SEED = 0x5A17F00D;
  var OriginalDate = Date;
  var FROZEN_MS = new OriginalDate(2025, 0, 1, 9, 42, 0).getTime();

  // mulberry32：跨运行、跨机器得到同一随机序列。
  var prngState = SEED >>> 0;
  Math.random = function () {
    prngState = (prngState + 0x6D2B79F5) | 0;
    var t = prngState;
    t = Math.imul(t ^ (t >>> 15), 1 | t);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // 只冻结「当前时刻」；显式参数构造保持原语义（fmtTime / BCD 组包依赖它）。
  function FrozenDate() {
    var args = Array.prototype.slice.call(arguments);
    if (!new.target) return new OriginalDate(FROZEN_MS).toString();
    if (args.length === 0) return new OriginalDate(FROZEN_MS);
    return new (Function.prototype.bind.apply(OriginalDate, [null].concat(args)))();
  }
  FrozenDate.prototype = OriginalDate.prototype;
  FrozenDate.now = function () { return FROZEN_MS; };
  FrozenDate.parse = OriginalDate.parse;
  FrozenDate.UTC = OriginalDate.UTC;
  window.Date = FrozenDate;

  // 捕获定时器而不触发，保证 1600ms 随机流 / 1000ms 时钟 / 2600ms toast 可精确推进。
  var timers = new Map();
  var nextTimerId = 1;
  window.setTimeout = function (fn, delay) {
    var args = Array.prototype.slice.call(arguments, 2);
    var id = nextTimerId++;
    timers.set(id, { id: id, fn: fn, args: args, delay: Number(delay) || 0, interval: false });
    return id;
  };
  window.setInterval = function (fn, delay) {
    var args = Array.prototype.slice.call(arguments, 2);
    var id = nextTimerId++;
    timers.set(id, { id: id, fn: fn, args: args, delay: Number(delay) || 0, interval: true });
    return id;
  };
  window.clearTimeout = function (id) { timers.delete(id); };
  window.clearInterval = function (id) { timers.delete(id); };

  window.__qaTimers = timers;
  window.__qaFreeze = {
    seed: SEED,
    frozenMs: FROZEN_MS,
    frozenLocalIso: '2025-01-01T09:42:00'
  };
  window.__qaAdvance = function (steps, delay) {
    var count = Number(steps) || 0;
    var wantedDelay = delay === undefined ? undefined : Number(delay);
    for (var step = 0; step < count; step++) {
      var pending = [];
      timers.forEach(function (timer) {
        if (wantedDelay === undefined || timer.delay === wantedDelay) pending.push(timer);
      });
      // 快照执行：回调中新注册的定时器留到下一次 advance，避免同一步内连锁触发。
      pending.forEach(function (timer) {
        if (!timer.interval) timers.delete(timer.id);
        timer.fn.apply(null, timer.args);
      });
    }
  };
})();`;

export default QA_FREEZE_SOURCE;
