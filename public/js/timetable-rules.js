/* 课表展示规则（服务器与网页共用同一份）
 *
 * 为什么单独抽一个文件：晚自习这套规则要同时出现在服务端（/api/timetable 的展示层）、
 * 网页（timetable.js 的本地兜底）和课表悬浮窗（C# 那边另有一份实现）。
 * 服务端和网页必须**一模一样**，否则同学在手机上看到的和在电脑上看到的不一样。
 * 所以这里用 UMD 写法：网页 <script> 直接引，Node 侧 require 也能拿到同一份。
 *
 * ★ 全部规则只作用在**展示副本**上：
 *   · baseTimetable（后台编辑用的原始课表）不动 —— 换课坐标 {day,idx} 依赖它的行号
 *   · store.json 里的 settings.timetable 不动 —— 换课删除后要能原样恢复
 *   · 重复调用结果相同（幂等），不会越跑越多行
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TimetableRules = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* 固定晚间安排（维护者 v2.35 明确要求）：
   *   周一 ~ 周四：17:00–18:30 晚餐 + 休息（非课程）
   *               18:30–20:00 晚自习（自习，不算课程）
   *               20:00–20:10 课间休息
   *               20:10–21:30 晚自习（自习，不算课程）
   *   周五：       到 16:10 就放学，之后没有晚自习 */
  const EVENING = {
    dinnerStart: '17:00',
    dinnerEnd: '18:30',
    study1Start: '18:30',
    study1End: '20:00',
    breakStart: '20:00',
    breakEnd: '20:10',
    study2Start: '20:10',
    study2End: '21:30',
  };
  const FRIDAY_END = '16:10';
  const EVENING_DAYS = [1, 2, 3, 4];   // 周一 ~ 周四
  const FRIDAY = 5;

  const TYPE_SELFSTUDY = 'selfstudy';
  const TYPE_DINNER = 'dinner';
  const TYPE_BREAK = 'break';

  /* 自习的名称关键词：不管原来标的是 lesson 还是别的，只要名字里是"自习"，
   * 展示层一律归到自习分类（不算普通课程、不进课程总数、不触发课程提醒）。 */
  const SELFSTUDY_NAMES = ['早自习', '晚自习', '自习'];

  function hhmmToMin(t) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '').trim());
    if (!m) return NaN;
    return Number(m[1]) * 60 + Number(m[2]);
  }
  function minToHhmm(v) {
    const h = Math.floor(v / 60), m = v % 60;
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  }
  function isSelfStudyName(name) {
    const s = String(name || '').trim();
    return SELFSTUDY_NAMES.some(k => s.indexOf(k) >= 0);
  }

  /* 一行课表数据：[开始, 结束, 名称, 类型]（类型可能缺省）。 */
  function rowParts(row) {
    if (!Array.isArray(row) || row.length < 2) return null;
    const a = hhmmToMin(row[0]), b = hhmmToMin(row[1]);
    if (!isFinite(a) || !isFinite(b)) return null;
    return {
      a, b,
      name: row.length > 2 ? row[2] : '',
      type: row.length > 3 ? row[3] : '',
    };
  }

  /* 把一行里的"自习"改成 selfstudy 类型（只改展示副本）。 */
  function normalizeSelfStudy(row) {
    if (!Array.isArray(row)) return row;
    const p = rowParts(row);
    if (!p) return row;
    const copy = row.slice();
    if (isSelfStudyName(p.name)) {
      while (copy.length < 4) copy.push('');
      copy[3] = TYPE_SELFSTUDY;
    }
    return copy;
  }

  /* 周一至四：裁掉 17:00 之后原有的行，再按固定安排补上晚间段。 */
  function applyEveningToDay(rows, day) {
    const dinnerStart = hhmmToMin(EVENING.dinnerStart);
    const list = [];
    for (const raw of rows) {
      const p = rowParts(raw);
      if (!p) { list.push(raw); continue; }
      if (p.b <= dinnerStart) { list.push(normalizeSelfStudy(raw)); continue; }
      if (p.a >= dinnerStart) continue;              // 整段都在晚上 → 丢掉（固定安排为准）
      // 跨过 17:00 的（例如 16:00–17:30）→ 截到 17:00
      const copy = raw.slice();
      copy[0] = raw[0];
      copy[1] = EVENING.dinnerStart;
      list.push(normalizeSelfStudy(copy));
    }
    list.push([EVENING.dinnerStart, EVENING.dinnerEnd, '晚餐 + 休息', TYPE_DINNER]);
    list.push([EVENING.study1Start, EVENING.study1End, '晚自习', TYPE_SELFSTUDY]);
    list.push([EVENING.breakStart, EVENING.breakEnd, '课间休息', TYPE_BREAK]);
    list.push([EVENING.study2Start, EVENING.study2End, '晚自习', TYPE_SELFSTUDY]);
    return list;
  }

  /* 周五：16:10 放学，之后的行不显示；跨过 16:10 的截到 16:10。 */
  function applyFridayToDay(rows) {
    const end = hhmmToMin(FRIDAY_END);
    const list = [];
    for (const raw of rows) {
      const p = rowParts(raw);
      if (!p) { list.push(raw); continue; }
      if (p.a >= end) continue;                 // 16:10 之后开始 → 不显示
      if (p.b <= end) { list.push(normalizeSelfStudy(raw)); continue; }
      const copy = raw.slice();
      copy[1] = FRIDAY_END;                      // 跨过 16:10 → 截断
      list.push(normalizeSelfStudy(copy));
    }
    return list;
  }

  /* 展示用派生：输入整周课表，输出加了晚自习规则的新课表。
   * 不修改输入对象（调用方可以放心把它当纯函数用）。 */
  function deriveForDisplay(tt) {
    if (!tt || typeof tt !== 'object') return tt;
    const out = {};
    for (const dayKey of Object.keys(tt)) {
      const rows = tt[dayKey];
      if (!Array.isArray(rows)) { out[dayKey] = rows; continue; }
      const day = Number(dayKey);
      let list = rows.map(normalizeSelfStudy);
      if (EVENING_DAYS.indexOf(day) >= 0) list = applyEveningToDay(list, day);
      else if (day === FRIDAY) list = applyFridayToDay(list);
      // 周末：只做自习归类，不补晚间安排
      out[dayKey] = list;
    }
    return out;
  }

  /* 一天"最后一条安排"的结束时间（放学时间）—— 客户端算放学状态用。 */
  function dayEndTime(rows) {
    let max = 0;
    for (const r of (rows || [])) {
      const p = rowParts(r);
      if (p && p.b > max) max = p.b;
    }
    return max ? minToHhmm(max) : '';
  }

  return {
    EVENING, FRIDAY_END, TYPE_SELFSTUDY, TYPE_DINNER, TYPE_BREAK,
    SELFSTUDY_NAMES,
    hhmmToMin, minToHhmm, isSelfStudyName,
    deriveForDisplay, dayEndTime,
  };
});
