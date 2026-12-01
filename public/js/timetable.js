// 课程表：今日（高亮当前时段）+ 全周 + 页内编辑（管理员及以上）
(function () {
  ensureThemeUI();
  document.getElementById('version').textContent = App.VERSION;

  /* ===== 默认课表（后端未设置自定义时使用） type: lesson/break/noon/activity */
  const DEFAULT_TIMETABLE = {
    1: [
      ['07:10', '07:50', '早自习', 'lesson'], ['07:50', '08:00', '课间', 'break'],
      ['08:00', '08:40', '语文', 'lesson'], ['08:40', '08:50', '课间', 'break'],
      ['08:50', '09:30', '数学', 'lesson'], ['09:30', '09:40', '课间', 'break'],
      ['09:40', '09:45', '眼保健操', 'break'], ['09:45', '10:25', '体育', 'lesson'],
      ['10:25', '10:35', '课间', 'break'], ['10:35', '11:15', '体育', 'lesson'],
      ['11:15', '12:40', '午餐 + 午休', 'noon'], ['12:40', '13:20', '物理', 'lesson'],
      ['13:20', '13:30', '课间', 'break'], ['13:30', '14:10', '班会', 'lesson'],
      ['14:10', '14:40', '大课间', 'activity'], ['14:40', '15:20', '英语', 'lesson'],
      ['15:20', '15:30', '课间', 'break'], ['15:30', '16:10', '历史', 'lesson'],
      ['16:10', '16:20', '课间', 'break'], ['16:20', '17:00', '学习方法指导：体育', 'lesson'],
    ],
    2: [
      ['07:10', '07:50', '早自习', 'lesson'], ['07:50', '08:00', '课间', 'break'],
      ['08:00', '08:40', '语文', 'lesson'], ['08:40', '08:50', '课间', 'break'],
      ['08:50', '09:30', '语文', 'lesson'], ['09:30', '09:40', '课间', 'break'],
      ['09:40', '09:45', '眼保健操', 'break'], ['09:45', '10:25', '地理', 'lesson'],
      ['10:25', '10:35', '课间', 'break'], ['10:35', '11:15', '物理', 'lesson'],
      ['11:15', '12:40', '午餐 + 午休', 'noon'], ['12:40', '13:20', '数学', 'lesson'],
      ['13:20', '13:30', '课间', 'break'], ['13:30', '14:10', '数学', 'lesson'],
      ['14:10', '14:40', '大课间', 'activity'], ['14:40', '15:20', '化学', 'lesson'],
      ['15:20', '15:30', '课间', 'break'], ['15:30', '16:10', '体育', 'lesson'],
      ['16:10', '16:20', '课间', 'break'], ['16:20', '17:00', '学习方法指导：英语', 'lesson'],
    ],
    3: [
      ['07:10', '07:50', '早自习', 'lesson'], ['07:50', '08:00', '课间', 'break'],
      ['08:00', '08:40', '政治', 'lesson'], ['08:40', '08:50', '课间', 'break'],
      ['08:50', '09:30', '体育', 'lesson'], ['09:30', '09:40', '课间', 'break'],
      ['09:40', '09:45', '眼保健操', 'break'], ['09:45', '10:25', '数学', 'lesson'],
      ['10:25', '10:35', '课间', 'break'], ['10:35', '11:15', '英语', 'lesson'],
      ['11:15', '12:40', '午餐 + 午休', 'noon'], ['12:40', '13:20', '历史', 'lesson'],
      ['13:20', '13:30', '课间', 'break'], ['13:30', '14:10', '化学', 'lesson'],
      ['14:10', '14:40', '大课间', 'activity'], ['14:40', '15:20', '生物', 'lesson'],
      ['15:20', '15:30', '课间', 'break'], ['15:30', '16:10', '艺术', 'lesson'],
      ['16:10', '16:20', '课间', 'break'], ['16:20', '17:00', '学习方法指导：语文', 'lesson'],
    ],
    4: [
      ['07:10', '07:50', '早自习', 'lesson'], ['07:50', '08:00', '课间', 'break'],
      ['08:00', '08:40', '语文', 'lesson'], ['08:40', '08:50', '课间', 'break'],
      ['08:50', '09:30', '地理', 'lesson'], ['09:30', '09:40', '课间', 'break'],
      ['09:40', '09:45', '眼保健操', 'break'], ['09:45', '10:25', '物理', 'lesson'],
      ['10:25', '10:35', '课间', 'break'], ['10:35', '11:15', '政治', 'lesson'],
      ['11:15', '12:40', '午餐 + 午休', 'noon'], ['12:40', '13:20', '英语', 'lesson'],
      ['13:20', '13:30', '课间', 'break'], ['13:30', '14:10', '英语', 'lesson'],
      ['14:10', '14:40', '大课间', 'activity'], ['14:40', '15:20', '信息', 'lesson'],
      ['15:20', '15:30', '课间', 'break'], ['15:30', '16:10', '信息', 'lesson'],
      ['16:10', '16:20', '课间', 'break'], ['16:20', '17:00', '学习方法指导：数学', 'lesson'],
    ],
    5: [
      ['07:10', '07:50', '早自习', 'lesson'], ['07:50', '08:00', '课间', 'break'],
      ['08:00', '08:40', '语文', 'lesson'], ['08:40', '08:50', '课间', 'break'],
      ['08:50', '09:30', '化学', 'lesson'], ['09:30', '09:40', '课间', 'break'],
      ['09:40', '09:45', '眼保健操', 'break'], ['09:45', '10:25', '生物', 'lesson'],
      ['10:25', '10:35', '课间', 'break'], ['10:35', '11:15', '心理', 'lesson'],
      ['11:15', '12:40', '午餐 + 午休', 'noon'], ['12:40', '13:20', '校本课程', 'lesson'],
      ['13:20', '13:30', '课间', 'break'], ['13:30', '14:10', '校本课程', 'lesson'],
      ['14:10', '14:40', '大课间', 'activity'], ['14:40', '15:20', '数学', 'lesson'],
      ['15:20', '15:30', '课间', 'break'], ['15:30', '16:10', '学习方法指导：英语', 'lesson'],
    ],
  };
  const DAY_NAMES = ['', '周一', '周二', '周三', '周四', '周五', '周日'];
  // 可跳转到备忘录的学科（与后端 SUBJECTS 一致）
  const MEMO_SUBJECTS = ['语文', '数学', '英语', '物理', '化学', '生物', '地理', '政治', '历史', '艺术', '信息', '心理'];

  // 学科配色与图标
  const COLORS = {
    '语文': '#3b5bdb', '数学': '#e8590c', '英语': '#2b8a3e', '物理': '#6741d9',
    '化学': '#c92a2a', '生物': '#0c8599', '地理': '#1864ab', '政治': '#a61e4d',
    '历史': '#846358', '艺术': '#c2255c', '信息': '#1971c2', '心理': '#0ca678',
    '体育': '#d9480f',
  };
  const NEUTRAL = '#495057';
  const ICONS = {
    '早自习': '📖', '晚自习': '📖', '自习': '📖', '班会': '🚩', '校本课程': '📚', '体育': '🏃',
    '学习方法指导': '🧭', '眼保健操': '👀', '大课间': '🌤️', '午餐': '🍚', '课间': '⏸️',
    '晚餐 + 休息': '🍽️', '课间休息': '⏸️',
  };
  const colorOf = name => COLORS[name] || NEUTRAL;
  const iconOf = name => {
    if (name.startsWith('学习方法指导')) return ICONS['学习方法指导'];
    return ICONS[name] || subjectIcon(name.split('：')[0]);
  };

  const toMin = hm => { const [h, m] = hm.split(':').map(Number); return h * 60 + m; };
  const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };

  /* ===== 数据：优先后端自定义，否则默认 ===== */
  let TIMETABLE = JSON.parse(JSON.stringify(DEFAULT_TIMETABLE));   // 生效后的课表（展示用）
  let BASE_TT = null;        // 原始课表（未套用换课），编辑与换课的基准
  let SWAPS = [];            // 换课记录
  let TERM_WEEK = null;      // 当前学期周次
  let SWAP_APPLIED = [];     // 当前生效中的换课 id
  let SWAP_SKIPPED = [];     // 当前未生效的换课（含原因）
  /* 晚自习/晚餐规则和服务器共用 /js/timetable-rules.js 这一份。
   * 服务端拿不到（老服务器没升）时，本地按同一套规则补上，
   * 免得网页和客户端显示的不一样。 */
  const applyDisplayRules = (tt) => {
    try {
      if (window.TimetableRules && typeof window.TimetableRules.deriveForDisplay === 'function') {
        return window.TimetableRules.deriveForDisplay(tt);
      }
    } catch (_) {}
    return tt;
  };
  async function loadData() {
    try {
      const r = await api('/api/timetable');
      if (r.timetable && Object.keys(r.timetable).length) TIMETABLE = r.timetable;
      BASE_TT = r.baseTimetable || null;
      SWAPS = Array.isArray(r.swaps) ? r.swaps : [];
      TERM_WEEK = (r.termWeek === undefined ? null : r.termWeek);
      SWAP_APPLIED = Array.isArray(r.appliedIds) ? r.appliedIds : [];
      SWAP_SKIPPED = Array.isArray(r.skipped) ? r.skipped : [];
      // 服务端算好的"今天该上周几的课"：调休补课日会指向补的那一天，
      // 放假日是 0。以服务端为准，别在页面里再用 new Date().getDay() 自己算。
      TODAY_SCHOOL = r.todaySchoolDay || null;
    } catch (_) {}
    // 服务端已经派生过了（有晚自习）就不重复派生 —— 派生是幂等的，
    // 但重复派生会让"周五 16:10 截断"被套两次，边角上容易出怪事。
    const hasEvening = Object.keys(TIMETABLE).some(d =>
      (TIMETABLE[d] || []).some(row => Array.isArray(row) && row.length >= 4
        && (row[3] === 'selfstudy' || row[3] === 'dinner')
        && String(row[2] || '').indexOf('晚自习') >= 0));
    if (!hasEvening) TIMETABLE = applyDisplayRules(TIMETABLE);
  }
  const rowsOf = d => TIMETABLE[d] || [];
  // 今天该显示周几的课（服务端给的；拿不到时退回日历星期）
  let TODAY_SCHOOL = null;
  const todayDow = () => {
    if (TODAY_SCHOOL && typeof TODAY_SCHOOL.dow === 'number') return TODAY_SCHOOL.dow;
    const d = new Date().getDay();
    return d >= 1 && d <= 5 ? d : 0;
  };

  /* ===== 假期 / 调休（管理员在后台维护） ===== */
  let HOLIDAYS = [];
  const ymdOf = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  function holidayOf(dateStr) { return HOLIDAYS.find(h => h.date === dateStr) || null; }
  async function loadHolidays() {
    try { const r = await api('/api/holidays'); HOLIDAYS = r.holidays || []; } catch (_) { HOLIDAYS = []; }
  }

  /* ===== 今日视图（支持 ?d=1~5 预览；周末默认展示周五；按当前钟点高亮） ===== */
  const params = new URLSearchParams(location.search);
  const previewParam = parseInt(params.get('d'), 10);
  const hasPreview = previewParam >= 1 && previewParam <= 5;

  function renderToday() {
    // 不再看日历星期：调休补课日（周六上周三的课）这里要得出 3 而不是 6
    const sd = todayDow();
    const isOff = sd === 0;
    const day = hasPreview ? previewParam : (isOff ? 5 : sd);
    const simulated = hasPreview || isOff;

    // 假期提示（放假日停课 / 调休日按周几上课）
    const todayStr = ymdOf(new Date());
    const todayHoliday = holidayOf(todayStr);
    const hdBox = document.getElementById('holidayBar');
    if (hdBox) {
      if (todayHoliday && !hasPreview) {
        hdBox.hidden = false;
        const DN = ['', '一', '二', '三', '四', '五'];
        // 没设置"补周几"时，服务端兜底成周一（周末没有本来的星期可退）。
        // 文案要说实际显示的，不能写成"按本来的星期" —— 那样和看到的对不上。
        hdBox.innerHTML = todayHoliday.type === 'work'
          ? `💼 今天是调休上课日：<b>${escapeText(todayHoliday.name)}</b>` +
            (todayHoliday.weekday || TODAY_SCHOOL && TODAY_SCHOOL.weekday
              ? `（按<b>周${DN[todayHoliday.weekday || (TODAY_SCHOOL && TODAY_SCHOOL.weekday)]}</b>的课表上课）`
              : `（<b>未设置补周几的课</b>，暂按周${DN[day]}显示，请到后台「假期/调休」里补上）`)
          : `🎉 今天放假：<b>${escapeText(todayHoliday.name)}</b>（无课程安排）`;
        hdBox.className = 'tt-holiday ' + (todayHoliday.type === 'work' ? 'work' : 'off');
      } else hdBox.hidden = true;
    }

    const list = document.getElementById('ttTodayList');
    const nowBar = document.getElementById('ttNow');
    const rows = rowsOf(day);
    const now = nowMin();

    let currentIdx = -1, next = null;
    rows.forEach((r, i) => {
      if (now >= toMin(r[0]) && now < toMin(r[1])) currentIdx = i;
    });
    if (currentIdx === -1) {
      for (const r of rows) { if (now < toMin(r[0])) { next = r; break; } }
    } else {
      // 下一节"课程"：自习不算课程（维护者 v2.35：晚自习单独分类，不进课程提醒）
      for (let i = currentIdx + 1; i < rows.length; i++) {
        if (rows[i][3] === 'lesson') { next = rows[i]; break; }
      }
    }

    nowBar.hidden = false;
    nowBar.className = 'tt-now' + (currentIdx > -1 ? ' active' : '');
    let prefix = '';
    if (simulated) {
      // isOff 现在包含"放假"和"周末"两种情况（调休补课日不算 —— 那天要照常上课）
      const weekend = new Date().getDay() === 0 || new Date().getDay() === 6;
      prefix = isOff && weekend && !hasPreview
        ? `🌤️ 今天是周末没有课，以下是<b>周五课表预览</b>（高亮为当前时刻模拟）<br>`
        : `🗓️ 正在预览<b>${DAY_NAMES[day]}</b>的课表（高亮为当前时刻模拟）<br>`;
    }
    if (currentIdx > -1) {
      const r = rows[currentIdx];
      const left = toMin(r[1]) - now;
      nowBar.innerHTML = `${prefix}⏰ 此时：<b style="color:${colorOf(r[2])}">${iconOf(r[2])} ${escapeText(r[2])}</b>（${r[0]}-${r[1]}）· 还剩 <b>${left}</b> 分钟`;
    } else if (next) {
      const nm = toMin(next[0]) - now;
      nowBar.innerHTML = `${prefix}⏭️ 下一节：${iconOf(next[2])} <b>${escapeText(next[2])}</b>（${next[0]}）· ${nm >= 60 ? Math.floor(nm / 60) + '小时' + (nm % 60) + '分' : nm + '分钟'}后开始`;
    } else {
      nowBar.innerHTML = `${prefix}🎉 此时段之后已经没有课了`;
    }

    // 时间轴：非课程（课间/眼操/午餐/大课间/自习/晚餐/休息）统一紧凑灰行
    list.innerHTML = rows.map((r, i) => {
      const [s, e, name, type] = r;
      const isNow = i === currentIdx;
      const isPast = now >= toMin(e);
      const col = colorOf(name);
      if (type !== 'lesson') {
        // 自习单独一类：给个自己的底色，跟"课间"区分开（但仍然不是课程）
        const extraCls = type === 'selfstudy' ? ' selfstudy' : '';
        return `<div class="tt-row break${extraCls} ${isPast ? 'past' : ''} ${isNow ? 'now' : ''}">
          <span class="tt-time">${s}</span>
          <span class="tt-dot" style="background:${isNow ? 'var(--danger)' : 'var(--border)'}"></span>
          <span class="tt-name muted">${type === 'selfstudy' ? iconOf(name) + ' ' : ''}${escapeText(name)}</span>
          <span class="tt-range">${s}-${e}</span>
        </div>`;
      }
      const canJump = MEMO_SUBJECTS.includes(name);
      const attrs = canJump
        ? ` data-subject="${escapeText(name)}" title="点击查看该科作业" style="--lc:${col};cursor:pointer"`
        : ` style="--lc:${col}"`;
      return `<div class="tt-row lesson ${isPast ? 'past' : ''} ${isNow ? 'now' : ''}"${attrs}>
        <span class="tt-time">${s}</span>
        <span class="tt-dot"></span>
        <span class="tt-name">${iconOf(name)} ${escapeText(name)}</span>
        <span class="tt-range">${s}-${e}</span>
      </div>`;
    }).join('');
    // 点击课程 → 跳到备忘录该科（新窗口，便于对照）
    list.querySelectorAll('.tt-row.lesson[data-subject]').forEach(el => {
      el.onclick = () => window.open('/memo.html?subject=' + encodeURIComponent(el.dataset.subject), '_blank');
    });
  }

  /* ===== 全周视图 ===== */
  function renderWeek() {
    const slotMap = new Map();
    for (let d = 1; d <= 5; d++) {
      for (const [s, e] of rowsOf(d)) {
        const k = s + '-' + e;
        if (!slotMap.has(k)) slotMap.set(k, { s, e });
      }
    }
    const slots = [...slotMap.values()].sort((a, b) => toMin(a.s) - toMin(b.s));

    let html = '<tr><th class="tt-corner">时间</th>' +
      [1, 2, 3, 4, 5].map(d => `<th><a href="/timetable.html?d=${d}" style="color:inherit;text-decoration:none">周${'一二三四五'[d - 1]}</a></th>`).join('') + '</tr>';
    for (const slot of slots) {
      const cells = [];
      for (let d = 1; d <= 5; d++) {
        const hit = rowsOf(d).find(r => r[0] === slot.s && r[1] === slot.e);
        cells.push(hit ? { name: hit[2], type: hit[3] } : null);
      }
      const present = cells.filter(Boolean);
      const same = present.length > 0 &&
        present.every(c => c.name === present[0].name && c.type === present[0].type);
      // 合并规则：课程行要求 5 天都有且一致；非课程行（课间/午餐/大课间/自习/晚餐等）
      // 只在**有内容的那几天连续**时才合并 —— 否则会跨过中间没课的那天把格子连成一片。
      // v2.35 修的就是这个：老代码只判断 present.length > 0 就 colspan=5，
      // 周五没有晚间安排时也会被盖住，看着像周五也有晚自习。
      const idxOf = [];
      cells.forEach((c, i) => { if (c) idxOf.push(i); });
      const contiguous = idxOf.length > 0 && idxOf.every((v, k) => k === 0 || v === idxOf[k - 1] + 1);
      const canMerge = same && contiguous && (present[0].type !== 'lesson' || present.length === 5);
      const span = canMerge ? present.length : 1;
      const timeCell = `<td class="tt-time-cell">${slot.s}<br><span>${slot.e}</span></td>`;
      if (canMerge) {
        const c = present[0];
        const cls = c.type === 'lesson' ? 'tt-cell' : 'tt-cell muted-cell';
        const col = c.type === 'lesson' ? colorOf(c.name) : 'var(--muted)';
        html += `<tr class="tt-samerow">${timeCell}<td class="${cls}" colspan="${span}" style="--lc:${col}"><span>${c.type === 'lesson' ? iconOf(c.name) + ' ' : ''}${escapeText(c.name)}</span></td></tr>`;
      } else {
        html += `<tr>${timeCell}` + cells.map(c => {
          if (!c) return '<td class="tt-cell empty"></td>';
          if (c.type !== 'lesson') return `<td class="tt-cell muted-cell"><span>${escapeText(c.name)}</span></td>`;
          return `<td class="tt-cell" style="--lc:${colorOf(c.name)}"><span>${escapeText(c.name)}</span></td>`;
        }).join('') + '</tr>';
      }
    }
    document.getElementById('ttGrid').innerHTML = html;
    const today = todayDow();   // 调休日高亮的是"补的那一天"，不是日历星期
    if (today >= 1 && today <= 5) {
      const ths = document.querySelectorAll('#ttGrid th');
      if (ths[today]) ths[today].classList.add('today-col');
      document.querySelectorAll('#ttGrid tr').forEach(tr => {
        const td = tr.querySelectorAll('td')[today];
        if (td) td.classList.add('today-col');
      });
    }
  }

  /* ===== 视图切换 ===== */
  function switchView(v) {
    document.querySelectorAll('#ttTabs .tab').forEach(t => t.classList.toggle('active', t.dataset.view === v));
    document.getElementById('todayView').hidden = v !== 'today';
    document.getElementById('weekView').hidden = v !== 'week';
  }
  document.querySelectorAll('#ttTabs .tab').forEach(t => {
    t.onclick = () => switchView(t.dataset.view);
  });

  /* ===== 编辑模式（管理员及以上） ===== */
  let me = null;
  let editData = null;
  let editDay = 1;

  function renderEditDayTabs() {
    const box = document.getElementById('editDayTabs');
    box.innerHTML = [1, 2, 3, 4, 5].map(d =>
      `<button class="tab ${d === editDay ? 'active' : ''}" data-day="${d}">${DAY_NAMES[d]}</button>`).join('');
    box.querySelectorAll('.tab').forEach(b => {
      b.onclick = () => { editDay = Number(b.dataset.day); renderEditDayTabs(); renderEditRows(); };
    });
  }

  function renderEditRows() {
    const rows = editData[editDay] || (editData[editDay] = []);
    const box = document.getElementById('editRows');
    box.innerHTML = rows.length ? rows.map((r, i) => `
      <div class="tt-edit-row2">
        <input type="time" class="e-s" data-i="${i}" value="${r[0]}">
        <span style="color:var(--muted)">—</span>
        <input type="time" class="e-e" data-i="${i}" value="${r[1]}">
        <input type="text" class="e-n" data-i="${i}" value="${escapeText(r[2])}" maxlength="30" placeholder="名称" style="flex:1;min-width:110px">
        <select class="e-t" data-i="${i}">
          <option value="lesson" ${r[3] === 'lesson' ? 'selected' : ''}>课程</option>
          <option value="selfstudy" ${r[3] === 'selfstudy' ? 'selected' : ''}>自习</option>
          <option value="break" ${r[3] === 'break' ? 'selected' : ''}>课间</option>
          <option value="noon" ${r[3] === 'noon' ? 'selected' : ''}>午餐</option>
          <option value="activity" ${r[3] === 'activity' ? 'selected' : ''}>大课间</option>
        </select>
        <button class="btn btn-danger e-del" data-i="${i}" title="删除此行">✕</button>
      </div>`).join('')
      : '<div class="alert info">这一天暂无时段，点下方「＋ 添加时段」。</div>';
  }

  function openEdit() {
    // 必须基于"原始课表"编辑：TIMETABLE 是套用过换课的结果，直接编辑会把换课固化成永久改动
    editData = JSON.parse(JSON.stringify(BASE_TT || TIMETABLE));
    editDay = (new Date().getDay() >= 1 && new Date().getDay() <= 5) ? new Date().getDay() : 1;
    document.getElementById('editMsg').innerHTML = '';
    renderEditDayTabs();
    renderEditRows();
    document.getElementById('editPanel').hidden = false;
    document.getElementById('editPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function closeEdit() { document.getElementById('editPanel').hidden = true; }

  const addMin = (hm, n) => {
    const t = toMin(hm) + n;
    return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  };

  async function saveEdit() {
    const msg = document.getElementById('editMsg');
    msg.innerHTML = '';
    // 校验
    for (const d of Object.keys(editData)) {
      for (const r of editData[d]) {
        if (!r[0] || !r[1] || !String(r[2]).trim()) { msg.innerHTML = `<div class="alert">周${d} 存在未填写的时段（时间/名称不能为空）</div>`; return; }
        if (r[0] >= r[1]) { msg.innerHTML = `<div class="alert">周${d}「${escapeText(r[2])}」开始时间需早于结束时间</div>`; return; }
      }
    }
    try {
      const r = await api('/api/timetable', { method: 'PUT', body: JSON.stringify({ timetable: editData }) });
      // 重新拉取：让换课在新课表上重新套用（后端会顺带清理失效的换课）
      await loadData();
      renderToday(); renderWeek();
      closeEdit();
      toast(r && r.removedSwaps ? `课表已保存（清理了 ${r.removedSwaps} 条失效换课）✓` : '课表已保存 ✓');
    } catch (e) { msg.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`; }
  }

  async function resetEdit() {
    if (!confirm('确定恢复默认课表吗？将丢弃全部自定义修改（换课记录也会一并清理）。')) return;
    try {
      await api('/api/timetable', { method: 'PUT', body: JSON.stringify({ timetable: null }) });
      await loadData();
      if (!Object.keys(TIMETABLE || {}).length) TIMETABLE = JSON.parse(JSON.stringify(DEFAULT_TIMETABLE));
      renderToday(); renderWeek();
      closeEdit();
      toast('已恢复默认课表');
    } catch (e) { toast(e.message); }
  }

  function bindEdit() {
    document.getElementById('editBtn').onclick = openEdit;
    document.getElementById('editCancel').onclick = closeEdit;
    document.getElementById('editSave').onclick = saveEdit;
    document.getElementById('editReset').onclick = resetEdit;
    document.getElementById('editAddRow').onclick = () => {
      const rows = editData[editDay] || (editData[editDay] = []);
      const last = rows[rows.length - 1];
      const s = last ? last[1] : '08:00';
      rows.push([s, addMin(s, 40), '新时段', 'lesson']);
      renderEditRows();
    };
    // 输入实时写回 + 删除（事件委托）
    document.getElementById('editRows').addEventListener('input', (e) => {
      const el = e.target; const i = Number(el.dataset.i);
      if (Number.isNaN(i)) return;
      const r = editData[editDay][i];
      if (!r) return;
      if (el.classList.contains('e-s')) r[0] = el.value;
      if (el.classList.contains('e-e')) r[1] = el.value;
      if (el.classList.contains('e-n')) r[2] = el.value;
      if (el.classList.contains('e-t')) r[3] = el.value;
    });
    document.getElementById('editRows').addEventListener('change', (e) => {
      const el = e.target;
      if (el.classList.contains('e-t')) {
        const i = Number(el.dataset.i);
        if (editData[editDay][i]) editData[editDay][i][3] = el.value;
      }
    });
    document.getElementById('editRows').addEventListener('click', (e) => {
      const del = e.target.closest('.e-del');
      if (!del) return;
      const i = Number(del.dataset.i);
      editData[editDay].splice(i, 1);
      renderEditRows();
    });
  }

  /* ===== 换课（仅超管）===== */
  const DAY_CN = ['', '一', '二', '三', '四', '五'];
  let swapSel = [];          // 已选中的两个位置 [{day,idx}, ...]

  function openSwap() {
    swapSel = [];
    document.getElementById('swapMsg').innerHTML = '';
    // 生效周次下拉：默认选中当前周
    const sel = document.getElementById('swapWeek');
    const cur = TERM_WEEK || 1;
    const opts = [];
    for (let w = Math.max(1, cur - 2); w <= cur + 6; w++) {
      opts.push(`<option value="${w}"${w === cur ? ' selected' : ''}>第 ${w} 周${w === cur ? '（本周）' : ''}</option>`);
    }
    sel.innerHTML = opts.join('');
    document.getElementById('swapPanel').hidden = false;
    renderSwapGrid();
    renderSwapList();
    document.getElementById('swapPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function closeSwap() {
    document.getElementById('swapPanel').hidden = true;
    swapSel = [];
  }

  /* 换课选择网格：列出可互换的时段 —— 课程（lesson）+ 中午（noon）。
   * 中午行也要能选：有时候会把一节课换到中午上（v2.34）。换过去之后名称和类型一起对调，
   * 中午行变成真正的课、被换下来的"午餐 + 午休"退回原时段（灰行），见 swaps.js 的 applySwap。
   * 课间（break）/大课间（activity）仍然排除 —— 把课换进 10 分钟课间没有意义。 */
  function renderSwapGrid() {
    const base = BASE_TT || TIMETABLE;
    const box = document.getElementById('swapGrid');
    const html = [];
    for (let d = 1; d <= 5; d++) {
      const rows = base[d] || [];
      const lessons = rows.map((r, i) => ({ r, i })).filter(x => x.r[3] === 'lesson' || x.r[3] === 'noon');
      if (!lessons.length) continue;
      html.push(`<div style="margin-bottom:10px"><div style="font-weight:800;font-size:13px;color:var(--muted);margin-bottom:6px">周${DAY_CN[d]}</div>
        <div style="display:flex;flex-wrap:wrap;gap:6px">`);
      for (const { r, i } of lessons) {
        const on = swapSel.some(s => s.day === d && s.idx === i);
        // 中午行加个标记：一眼能看出这个按钮是"中午那段"，别和普通课混在一起
        const isNoon = r[3] === 'noon';
        html.push(`<button class="swap-cell${on ? ' on' : ''}" data-day="${d}" data-idx="${i}"
          title="${isNoon ? '中午时段（换课到这里＝这节课挪到中午上）' : '课程时段'}"
          style="padding:7px 12px;border-radius:9px;font-size:13px;cursor:pointer;border:1px ${isNoon ? 'dashed' : 'solid'} ${on ? 'var(--primary)' : 'var(--border)'};background:${on ? 'var(--primary-soft)' : 'transparent'};color:${on ? 'var(--primary)' : (isNoon ? 'var(--muted)' : 'var(--text)')}">
          <b>${escapeText(r[0])}</b> ${isNoon ? '🍚 ' : ''}${escapeText(r[2])}</button>`);
      }
      html.push('</div></div>');
    }
    box.innerHTML = html.join('');
    box.querySelectorAll('.swap-cell').forEach(b => {
      b.onclick = () => {
        const day = Number(b.dataset.day), idx = Number(b.dataset.idx);
        const at = swapSel.findIndex(s => s.day === day && s.idx === idx);
        if (at >= 0) swapSel.splice(at, 1);
        else {
          if (swapSel.length >= 2) swapSel.shift();   // 超过两个则顶掉最早选的那个
          swapSel.push({ day, idx });
        }
        renderSwapGrid();
      };
    });
    const bar = document.getElementById('swapPickBar');
    const doBtn = document.getElementById('swapDo');
    // 只要选中的里有中午行就给出说明（选一个也给，不用等到凑齐两个才发现）
    const noonPicked = swapSel.some(s => { const r = (base[s.day] || [])[s.idx]; return r && r[3] === 'noon'; });
    const noonHint = noonPicked
      ? '<div style="margin-top:4px;color:var(--muted);font-size:12.5px">含中午时段：课会换到中午上，原来的「午餐 + 午休」退回另一个时段</div>'
      : '';
    if (swapSel.length === 2) {
      const [a, b] = swapSel;
      const ra = (base[a.day] || [])[a.idx], rb = (base[b.day] || [])[b.idx];
      bar.innerHTML = `已选：<b>周${DAY_CN[a.day]} ${escapeText(ra ? ra[2] : '')}</b> ⇄ <b>周${DAY_CN[b.day]} ${escapeText(rb ? rb[2] : '')}</b>` + noonHint;
      doBtn.disabled = false;
    } else {
      bar.innerHTML = `已选 ${swapSel.length} / 2 个时段（课程或中午）` + noonHint;
      doBtn.disabled = true;
    }
  }

  async function doSwap() {
    if (swapSel.length !== 2) return;
    const msg = document.getElementById('swapMsg');
    const mode = document.getElementById('swapMode').value;
    const week = mode === 'temp' ? Number(document.getElementById('swapWeek').value) : null;
    if (mode === 'temp' && TERM_WEEK === null) {
      msg.innerHTML = '<div class="alert">尚未设置学期（后台「学期设置」），无法使用"仅生效一次"。可先选"永久生效"，或去后台配置开学日期。</div>';
      return;
    }
    const [a, b] = swapSel;
    const ra0 = (BASE_TT || TIMETABLE)[a.day] || [], rb0 = (BASE_TT || TIMETABLE)[b.day] || [];
    const noonInvolved = (ra0[a.idx] && ra0[a.idx][3] === 'noon') || (rb0[b.idx] && rb0[b.idx][3] === 'noon');
    if (!confirm(`确定互换这两个时段吗？\n周${DAY_CN[a.day]} ⇄ 周${DAY_CN[b.day]}\n${mode === 'perm' ? '永久生效' : '仅第 ' + week + ' 周生效，下周自动还原'}`
      + (noonInvolved ? '\n（含中午时段：课程会换到中午上，「午餐 + 午休」退回另一个时段）' : ''))) return;
    try {
      const r = await api('/api/timetable/swaps', {
        method: 'POST',
        body: JSON.stringify({ a, b, mode, week }),
      });
      if (r && r.conflict) {
        // 同一对时段叠加两条会互相抵消，必须当场说清楚，否则课表会"看起来没换"
        toast('注意：与已有换课互相抵消');
        msg.innerHTML = `<div class="alert">⚠ ${escapeText(r.conflict.warning)}</div>`;
      } else {
        toast('换课已生效 ✓');
        msg.innerHTML = '<div class="alert info">✓ 换课成功，已对所有人生效</div>';
      }
      swapSel = [];
      await loadData();
      renderToday(); renderWeek();
      renderSwapGrid(); renderSwapList();
    } catch (e) { msg.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`; }
  }

  function renderSwapList() {
    const box = document.getElementById('swapList');
    if (!SWAPS.length) { box.innerHTML = '<div style="color:var(--muted);font-size:13px;font-style:italic">暂无换课</div>'; return; }
    const base = BASE_TT || TIMETABLE;
    const skipMap = {};
    SWAP_SKIPPED.forEach(s => { skipMap[s.id] = s.reason; });
    // 同一对时段若存在多条换课，它们会互相抵消（换两次 = 没换）。这在"临时换课后又设为永久"时
    // 最容易发生，且结果与直觉相反，因此必须显式提示，否则会静默出错。
    const pairKey = sw => {
      const k = p => `${p.day}:${p.idx}`;
      return [k(sw.a), k(sw.b)].sort().join('|');
    };
    const pairCount = {};
    SWAPS.forEach(sw => { pairCount[pairKey(sw)] = (pairCount[pairKey(sw)] || 0) + 1; });
    box.innerHTML = SWAPS.slice().reverse().map(sw => {
      const applied = SWAP_APPLIED.includes(sw.id);
      const ra = (base[sw.a.day] || [])[sw.a.idx], rb = (base[sw.b.day] || [])[sw.b.idx];
      const na = ra ? ra[2] : '?', nb = rb ? rb[2] : '?';
      const when = sw.mode === 'perm' ? '永久生效' : `仅第 ${sw.week} 周`;
      const status = applied
        ? '<span class="tag tag-user" style="background:#eafaf1;color:var(--ok)">生效中</span>'
        : `<span class="tag tag-pending" title="${escapeText(skipMap[sw.id] || '')}">未生效</span>`;
      const conflict = pairCount[pairKey(sw)] > 1
        ? `<span class="tag" style="background:#fff4e5;color:#b26a00;border:1px solid #ffd9a0" title="同一对时段有 ${pairCount[pairKey(sw)]} 条换课，同时生效时会互相抵消（等于没换）。若想从「仅生效一次」改为「永久」，请先删除另一条。">⚠ 与同组换课抵消</span>`
        : '';
      return `<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:9px 12px;border:1px solid ${conflict ? '#ffd9a0' : 'var(--border)'};border-radius:10px;margin-bottom:8px">
        <span style="font-size:13px">周${DAY_CN[sw.a.day]} <b>${escapeText(na)}</b> ⇄ 周${DAY_CN[sw.b.day]} <b>${escapeText(nb)}</b></span>
        <span style="font-size:12px;color:var(--muted)">${when}</span>
        ${status}
        ${conflict}
        <span style="flex:1"></span>
        <span style="font-size:12px;color:var(--muted)">${escapeText(sw.by || '')}</span>
        <button class="btn btn-danger swap-del" data-id="${sw.id}" style="padding:3px 10px;font-size:12px">删除</button>
      </div>`;
    }).join('');
    box.querySelectorAll('.swap-del').forEach(b => {
      b.onclick = async () => {
        if (!confirm('删除这条换课？（课表会恢复为换课前的样子）')) return;
        try {
          await api(`/api/timetable/swaps/${b.dataset.id}`, { method: 'DELETE' });
          toast('已删除');
          await loadData();
          renderToday(); renderWeek();
          renderSwapGrid(); renderSwapList();
        } catch (e) { toast(e.message); }
      };
    });
  }

  function bindSwap() {
    document.getElementById('swapBtn').onclick = openSwap;
    document.getElementById('swapClose').onclick = closeSwap;
    document.getElementById('swapDo').onclick = doSwap;
    document.getElementById('swapClear').onclick = () => { swapSel = []; renderSwapGrid(); };
    document.getElementById('swapMode').onchange = (e) => {
      document.getElementById('swapWeek').hidden = e.target.value !== 'temp';
    };
  }

  /* ===== 实时同步：他人改课表后自动刷新 ===== */
  connectSync((msg) => {
    if (msg && msg.type === 'timetable') {
      loadData().then(() => { renderToday(); renderWeek(); });
    }
    if (msg && msg.type === 'holidays') {
      loadHolidays().then(renderToday);
    }
  });

  /* ===== 初始化 ===== */
  (async function init() {
    try {
      const { user } = await api('/api/me');
      me = user;
    } catch (_) { me = null; }
    if (me && (me.roleLevel || 0) >= 1) {
      document.getElementById('editBtn').hidden = false;
      bindEdit();
    }
    // 换课仅超级管理员
    if (me && (me.roleLevel || 0) >= 2) {
      document.getElementById('swapBtn').hidden = false;
      bindSwap();
    }
    await loadData();
    await loadHolidays();
    renderToday();
    renderWeek();
    setInterval(renderToday, 30000);
  })();
})();
