// 换课（调课）逻辑
//
// 数据结构 settings.swaps = [
//   {
//     id: 1,
//     a: { day: 3, idx: 2 },     // 星期几（1~5）+ 该天第几个时段（0 起）
//     b: { day: 3, idx: 3 },
//     mode: 'perm' | 'temp',     // 永久 或 仅当周
//     week: 12,                  // mode='temp' 时：生效的学期周次（该周内生效，下周自动还原）
//     by: '张三',                 // 操作人
//     at: '2026/9/18 21:30:00',
//     note: ''                   // 备注（可选）
//   }
// ]
//
// 生效规则：
//   perm → 一直生效
//   temp → 仅当 termWeek === week 时生效；跨到下一周自动失效（无需手动还原）
//   例：周三固定对调、选"仅一次"，则只在那一周的周三生效，下周回到原配置；
//       周二与周四对调同理，那一周的周二、周四都按换后的上。

function ymd(d) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// 把一条换课记录套用到课表副本上
function applySwap(tt, sw) {
  const A = tt[sw.a.day] && tt[sw.a.day][sw.a.idx];
  const B = tt[sw.b.day] && tt[sw.b.day][sw.b.idx];
  if (!A || !B) return false;                 // 时段已不存在（课表被改过）→ 跳过
  /* 交换"课程名 + 类型"，时间保持不变（换课的正常语义：内容对调，时段不挪）。
   *
   * 类型也要换，是为了支持"把课换到中午"（v2.34）：中午行（noon）本来会被
   * 客户端当成午休而跳过 —— 只换名字的话，一节课换进中午行后类型还是 noon，
   * 悬浮窗/课程表会当它不是课（不提醒、也不参与"下一节"）。把类型一起换过去，
   * 中午行就成了真正的 lesson；被换下来的"午餐 + 午休"退回原时段，标成 noon（灰行）。
   * 交换是可逆的：再换一次名称和类型都会回去。 */
  for (const i of [2, 3]) {
    const tmp = A[i];
    A[i] = B[i];
    B[i] = tmp;
  }
  return true;
}

// 计算生效后的课表。termWeek 为当前学期周次（未配置学期时传 null）
// 返回 { timetable, applied: [生效的换课记录], skipped: [{swap, reason}] }
function resolveTimetable(baseTimetable, swaps, termWeek) {
  if (!baseTimetable) return { timetable: null, applied: [], skipped: [] };
  const tt = JSON.parse(JSON.stringify(baseTimetable));
  const applied = [], skipped = [];
  for (const sw of (Array.isArray(swaps) ? swaps : [])) {
    if (!sw || !sw.a || !sw.b) continue;
    if (sw.mode === 'temp') {
      // 未配置学期或周次不匹配 → 本周不生效（到期自动还原）
      if (termWeek === null || termWeek === undefined) {
        skipped.push({ swap: sw, reason: '学期未设置，临时换课无法判定周次' });
        continue;
      }
      if (Number(sw.week) !== Number(termWeek)) {
        skipped.push({ swap: sw, reason: `仅在第 ${sw.week} 周生效` });
        continue;
      }
    }
    if (applySwap(tt, sw)) applied.push(sw);
    else skipped.push({ swap: sw, reason: '对应时段已不存在（课表可能被修改过）' });
  }
  return { timetable: tt, applied, skipped };
}

// 校验一条换课输入（返回清洗后的对象或抛错信息）
function cleanSwapInput(raw, termWeekNow) {
  const a = raw && raw.a, b = raw && raw.b;
  const pick = (o) => {
    const day = Number(o && o.day), idx = Number(o && o.idx);
    if (!(day >= 1 && day <= 5)) return null;
    if (!Number.isInteger(idx) || idx < 0 || idx > 79) return null;
    return { day, idx };
  };
  const A = pick(a), B = pick(b);
  if (!A || !B) return { error: '换课的时段无效' };
  if (A.day === B.day && A.idx === B.idx) return { error: '请选择两个不同的时段' };
  const mode = raw.mode === 'temp' ? 'temp' : 'perm';
  let week = null;
  if (mode === 'temp') {
    week = Number(raw.week);
    if (!Number.isInteger(week) || week < 1 || week > 60) return { error: '请选择有效的生效周次' };
  }
  return { a: A, b: B, mode, week };
}

module.exports = { resolveTimetable, cleanSwapInput, applySwap, ymd };
