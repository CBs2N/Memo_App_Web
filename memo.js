// 备忘录业务逻辑：日期算法 + 读写 + HTML 消毒（基于纯 JS 存储）
const store = require('./store');
const sanitizeHtml = require('sanitize-html');
const { SUBJECTS } = require('./positions');
const config = require('./config');

/* ---------------- 日期算法 ----------------
 * 统一规则（周末与工作日一致）：
 *  - 每天 8:00 之前：显示"昨天"的备忘录
 *  - 每天 8:00 及之后：显示当天空白备忘录
 *  - 管理员可在后台"今日默认显示"覆盖：仅当 overrideOn === 今天时，整天固定显示指定日期
 *    （隔天自动失效，恢复默认规则）
 */
function ymd(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const da = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${da}`;
}
function addDays(d, n) {
  const r = new Date(d);
  r.setDate(r.getDate() + n);
  return r;
}
function getEffectiveDate(now = new Date()) {
  const d = new Date(now);
  const today = ymd(d);
  const s = store.getSettings();
  /* 管理员"默认显示"覆盖。v2.34 起可以一次设**一段日期**（overrideFrom ~ overrideTo），
   * 长假里连着几天都默认显示同一天的作业，不用每天来手动设一次。
   * 旧数据只有 overrideOn（单日）—— 直接当成 from = to = 那一天读，不需要迁移。 */
  const from = s.overrideFrom || s.overrideOn || '';
  const to = s.overrideTo || s.overrideOn || '';
  if (from && to && s.overrideMemoDate && today >= from && today <= to) {
    return {
      date: s.overrideMemoDate,
      isToday: s.overrideMemoDate === today,
      overrideActive: true,
      overrideDate: s.overrideMemoDate,
      overrideFrom: from,
      overrideTo: to,
    };
  }
  if (d.getHours() < config.DAILY_RESET_HOUR) {
    return { date: ymd(addDays(d, -1)), isToday: false };
  }
  return { date: today, isToday: true };
}
// 昨天（YYYY-MM-DD），用于"昨日备忘录"标记判断
function getYesterday(now = new Date()) { return ymd(addDays(new Date(now), -1)); }

/* ---------------- 备忘录读写 ---------------- */
function getMemoByDate(date) {
  const rows = store.getMemosByDate(date);
  const map = {};
  for (const s of SUBJECTS) map[s] = { content: '', last_editor: '', last_edit_time: '', attachments: [] };
  rows.forEach(r => {
    map[r.subject] = {
      content: r.content, last_editor: r.last_editor, last_edit_time: r.last_edit_time,
      attachments: Array.isArray(r.attachments) ? r.attachments : [],
    };
  });
  return map;
}

function getMemoSubject(date, subject) {
  const m = store.getMemo(date, subject);
  return m
    ? {
      content: m.content, last_editor: m.last_editor, last_edit_time: m.last_edit_time,
      attachments: Array.isArray(m.attachments) ? m.attachments : [],
    }
    : { content: '', last_editor: '', last_edit_time: '', attachments: [] };
}

// 富文本白名单消毒：仅保留 span 的 color/background-color、br、b/i/u、div
function sanitize(content) {
  return sanitizeHtml(content || '', {
    allowedTags: ['span', 'br', 'b', 'i', 'u', 'div'],
    allowedAttributes: { span: ['style'] },
    allowedStyles: {
      span: {
        'color': [/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, /^rgba?\([^;]*\)$/i],
        'background-color': [/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, /^rgba?\([^;]*\)$/i],
      },
    },
    disallowedTagsMode: 'discard',
  });
}

// HTML → 纯文本（br/div 转换行），再去掉全部空白（含 &nbsp;/全角空格），用于"是否有实际内容"判断
function plainTextOf(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<div[^>]*>/gi, '\n')
    .replace(/<\/div>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/[\s 　]/g, '');
}

function saveMemo(date, subject, content, editorName) {
  let clean = sanitize(content);
  // 只剩空格/换行/空标签等无实际文字 → 归零为空（识别为无作业，前端不显示勾选框）
  if (!plainTextOf(clean)) clean = '';
  const now = new Date().toLocaleString('zh-CN', { hour12: false });
  // 撤销编辑：保存前把旧版本压入历史（内容有变化才记，最多保留 10 版）
  const old = store.getMemo(date, subject);
  if (old && (old.content || '') !== clean) {
    store.pushHistory(date, subject, { content: old.content || '', editor: old.last_editor || '', time: old.last_edit_time || '' }, 10);
  }
  store.upsertMemo(date, subject, { content: clean, last_editor: editorName, last_edit_time: now });
  return clean;
}

function listMemoDates() { return store.memoDates(); }

// 启动时清理过期覆盖（生效区间已经过完了才删；区间内跨天不动它）
function clearExpiredOverride(now = new Date()) {
  const s = store.getSettings();
  const from = s.overrideFrom || s.overrideOn || '';
  const to = s.overrideTo || s.overrideOn || '';
  if (!from && !to) return;
  if (to && ymd(now) > to) {
    store.updateSettings({ overrideOn: '', overrideFrom: '', overrideTo: '', overrideMemoDate: '' });
  }
}

/* ---------------- 学期进度 ----------------
 * 参数（由超管在后台设置）：
 *   academicYear  学年标签，如 "2026"
 *   termStart     开学日  YYYY-MM-DD（第1周第1天）
 *   termEnd       学年最后一天  YYYY-MM-DD
 * 计算：
 *   开学日为第1周第1天，7天为1周；dayNo=距开学天数+1
 *   week=ceil(dayNo/7)，weekDay=((dayNo-1)%7)+1
 *   totalDays=结束日-开学日+1，progress=min(dayNo,totalDays)/totalDays
 */
function diffDays(a, b) { // a-b 的天数
  return Math.round((new Date(a + 'T00:00:00') - new Date(b + 'T00:00:00')) / 86400000);
}
// ISO 星期：周一=1 … 周日=7
function isoWeekday(d) { const w = new Date(d).getDay(); return w === 0 ? 7 : w; }
function getTermInfo(now = new Date()) {
  const s = store.getSettings();
  const start = s.termStart, end = s.termEnd;
  const today = ymd(now);
  if (!start || !end || !s.academicYear) {
    return { configured: false };
  }
  const totalDays = diffDays(end, start) + 1;
  if (totalDays < 1) return { configured: false };
  const dayNo = diffDays(today, start) + 1;
  // 一周从星期一开始：第 1 周 = 开学日所在的那一周（周一~周日），此后每周一进入下一周
  const startOffset = isoWeekday(new Date(start + 'T00:00:00')) - 1; // 开学日是周几（0=周一）
  const week = Math.max(1, Math.floor((dayNo - 1 + startOffset) / 7) + 1);
  // 星期几：按日历（周一=1…周日=7），与"一周第一天是星期一"一致
  const weekDay = isoWeekday(now);
  const progress = Math.max(0, Math.min(1, dayNo / totalDays));
  return {
    configured: true,
    academicYear: s.academicYear,
    start, end,
    totalDays,
    week,
    weekDay,
    // 合计第几天：已过去的学期总天数（第1天=1）
    dayNo: Math.max(1, dayNo),
    // 进度百分比，保留两位小数（如 3.12）
    progress: Math.round(progress * 10000) / 100,
  };
}

module.exports = {
  ymd, addDays, getEffectiveDate, getYesterday, clearExpiredOverride,
  getMemoByDate, getMemoSubject, saveMemo, sanitize, listMemoDates,
  getTermInfo,
};
