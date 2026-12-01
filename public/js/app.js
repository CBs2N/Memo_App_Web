// 主页逻辑：备忘录展示 + 详情/编辑 + 打勾完成 + 日期翻页 + 主题/改密 + 实时同步
(function () {
  const state = {
    currentDate: null,   // 当前查看日期 YYYY-MM-DD
    isYesterday: false,  // 当前查看的是否"昨天"
    todayDate: null,     // 系统当前应显示日期
    memos: {}, subjects: [],
    longHws: [],       // 长作业（持续显示至截止日）
    user: null,
    subject: null, editing: false, originalContent: '',
    activeCard: null,    // 当前聚焦的作业卡片（颜色/高亮工具作用于它）
    done: {},            // 个人完成记录：{ '日期/学科': true, '日期/学科/序号': true, 'long/长作业id': true }
    pending: {},         // 还没同步到服务端的打勾改动（离线兜底），结构见 pendingDay()
    longHwsLoaded: false, // 长作业是否成功拉到过：拉不到时不能拿空列表当"都完成了"
    celebrated: false,   // 本次浏览是否已经弹过"全部完成"（关掉后本次浏览不再打扰）
    overrideActive: false,  // 今天是否被管理员设了"默认显示某天"
    overrideDate: '',       // 被设成默认的那一天（注意不是 currentDate）
  };

  const COLORS = ['#1f2733', '#e74c5e', '#2bb673', '#4f7cff', '#f5a623', '#9b59f6'];
  const HIGHLIGHTS = ['#fff3a0', '#bff0a0', '#ffc0d6', '#c5d8ff', '#ffd9b0'];
  const doneKey = () => (state.user ? state.user.username : 'anon') + ':done';

  async function init() {
    ensureThemeUI();
    document.getElementById('version').textContent = App.VERSION;
    loadDone();
    setGreeting();
    try { await loadMe(); } catch (_) {}
    const today = await api('/api/today');
    state.todayDate = today.date;
    // 支持从班级日历跳转直达某一天：/memo.html?date=2026-09-18
    // 只接受合法日期格式，乱七八糟的值一律忽略，免得把页面带到奇怪的状态
    const qs = new URLSearchParams(location.search);
    const jumpDate = qs.get('date');
    const okDate = /^\d{4}-\d{2}-\d{2}$/.test(jumpDate || '') && !isNaN(Date.parse(jumpDate));
    await loadMemo(okDate ? jumpDate : today.date);
    loadLongHws();
    buildSwatches();
    bindEvents();
    // 断网时打勾留在待补传队列里，网一回来就自动补上（不用等用户下次操作）
    window.addEventListener('online', retryPendingSync);
    // 支持从课程表跳转直达某学科：/memo.html?subject=数学
    const jumpSubject = qs.get('subject');
    if (jumpSubject && state.subjects.includes(jumpSubject)) openModal(jumpSubject);
    initSync((msg) => {
      if (!msg) return;
      if (msg.type === 'memo-update') {
        if (state.user && msg.by && msg.by === state.user.username) return;
        const b = document.getElementById('updateBanner');
        if (!b) return;
        b.hidden = false;
        b.textContent = `备忘录有更新（${msg.date}），点击刷新查看`;
        b.onclick = () => location.reload();
      }
      if (msg.type === 'longhw') loadLongHws(); // 他人增删长作业后自动刷新
    });
  }


  /* ---------- 打勾完成：服务端为准，localStorage 只做离线兜底 ----------
   * 键名沿用老的一套（'日期/学科'、'日期/学科/序号'、'long/长作业id'），
   * 这样老用户升上来时本地已经有的记录还能当离线缓存用，不用做数据迁移。 */
  function loadDone() {
    try { state.done = JSON.parse(localStorage.getItem(doneKey()) || '{}'); } catch (_) { state.done = {}; }
  }
  function saveDone() {
    try { localStorage.setItem(doneKey(), JSON.stringify(state.done)); } catch (_) {}
  }
  function pendingKey() { return doneKey() + ':pending'; }
  function loadPending() {
    try { state.pending = JSON.parse(localStorage.getItem(pendingKey()) || '{}'); } catch (_) { state.pending = {}; }
    if (!state.pending || typeof state.pending !== 'object') state.pending = {};
  }
  function savePending() {
    try { localStorage.setItem(pendingKey(), JSON.stringify(state.pending)); } catch (_) {}
  }
  // 某天待补传的改动：{ '<日期>': { subjects: { 学科: {done,items,v} }, long: { '长作业id': {done,v} } } }
  function pendingDay(date) {
    if (!state.pending[date]) state.pending[date] = { subjects: {}, long: {} };
    const d = state.pending[date];
    if (!d.subjects) d.subjects = {};
    if (!d.long) d.long = {};
    return d;
  }
  function pendingCount() {
    let n = 0;
    Object.keys(state.pending).forEach(date => {
      const d = state.pending[date] || {};
      n += Object.keys(d.subjects || {}).length + Object.keys(d.long || {}).length;
    });
    return n;
  }

  /* 本地记录里某科已勾的项（就是服务端 items 字段要的那个数组）。
   * 从扁平键反推，不去看当前页面的作业行数 —— 补传的可能是别的日期，行数未必还在手边。 */
  function checkedItemIndexes(date, subject) {
    const pre = `${date}/${subject}/`;
    return Object.keys(state.done)
      .filter(k => k.indexOf(pre) === 0)
      .map(k => Number(k.slice(pre.length)))
      .filter(n => Number.isInteger(n) && n >= 0)
      .sort((a, b) => a - b);
  }

  // 服务端某天的记录 → 本地扁平键（先清掉这一天/长作业的旧值，服务端是权威）
  function applyServerDone(date, rec) {
    const pre = `${date}/`;
    Object.keys(state.done).forEach(k => { if (k.indexOf(pre) === 0) delete state.done[k]; });
    Object.keys(state.done).forEach(k => { if (k.indexOf('long/') === 0) delete state.done[k]; });
    const subs = (rec && rec.subjects) || {};
    Object.keys(subs).forEach(subj => {
      const r = subs[subj] || {};
      if (r.done) state.done[`${date}/${subj}`] = true;
      (Array.isArray(r.items) ? r.items : []).forEach(i => { state.done[`${date}/${subj}/${i}`] = true; });
    });
    const longs = (rec && rec.long) || {};
    Object.keys(longs).forEach(id => { if (longs[id]) state.done[`long/${id}`] = true; });
  }

  // 把本地没传上去的改动盖回状态：服务端那份是旧的，本地才是最新（单人的完成状态，last-write-wins 够用）
  function applyPending(date) {
    const day = state.pending[date];
    if (!day) return;
    Object.keys(day.subjects || {}).forEach(subj => {
      const p = day.subjects[subj] || {};
      const key = `${date}/${subj}`;
      if (p.done) state.done[key] = true; else delete state.done[key];
      const pre = `${date}/${subj}/`;
      Object.keys(state.done).forEach(k => { if (k.indexOf(pre) === 0) delete state.done[k]; });
      (p.items || []).forEach(i => { state.done[`${date}/${subj}/${i}`] = true; });
    });
    Object.keys(day.long || {}).forEach(id => {
      const k = `long/${id}`;
      if ((day.long[id] || {}).done) state.done[k] = true; else delete state.done[k];
    });
  }

  /* 进入某一天时拉一次服务端的打勾记录。
   * 拉不到（断网）就退回归本地缓存 —— 页面照常能用，本地改动留在待补传队列里。 */
  async function loadDoneState(date) {
    loadDone();      // 账号可能刚加载出来、日期也可能换了，重新读本地缓存
    loadPending();
    let rec = null;
    try {
      rec = await api(`/api/homework-done?date=${encodeURIComponent(date)}`);
    } catch (_) {
      renderSyncTip();
      return;        // 离线：先用本地的凑合，等联网补传
    }
    applyServerDone(date, rec);
    applyPending(date);   // 本地还没传上去的改动比服务端新，盖回去
    saveDone();
    renderSyncTip();
    queueFlush(date);     // 顺手把欠的改动补传一次
  }

  // 记一笔待同步（结构就是 POST 的 body，补传时直接发出去，不再回头算一遍）
  let pendingSeq = 0;
  function markSubjectPending(date, subject) {
    const day = pendingDay(date);
    day.subjects[subject] = {
      done: !!state.done[`${date}/${subject}`],
      items: checkedItemIndexes(date, subject),
      v: ++pendingSeq,
    };
    savePending();
  }
  function markLongPending(date, id) {
    const day = pendingDay(date);
    day.long[String(id)] = { done: !!state.done[`long/${id}`], v: ++pendingSeq };
    savePending();
  }

  /* 上报串行化：打勾是可以连点的，POST 却不能并发 —— 同一科的两个请求乱序到达，
   * 旧值会盖在新值上面。排队后每个请求发的都是"发车那一刻的本地状态"，最后落库的一定是最新值。 */
  let flushChain = Promise.resolve();
  function queueFlush(date) {
    flushChain = flushChain.then(() => flushPending(date)).catch(() => {});
    return flushChain;
  }
  async function flushPending(date) {
    const day = state.pending[date];
    if (!day) { renderSyncTip(); return; }
    let failed = false;
    for (const subj of Object.keys(day.subjects || {})) {
      const p = day.subjects[subj];
      if (!p) continue;
      try {
        await api('/api/homework-done', { method: 'POST', body: JSON.stringify({ date, subject: subj, done: !!p.done, items: p.items || [] }) });
        // 传的过程中又点了一下（版本变了）就留着，下一轮再传，别把新改动误判成已同步
        if (day.subjects[subj] && day.subjects[subj].v === p.v) delete day.subjects[subj];
      } catch (_) { failed = true; }
    }
    for (const id of Object.keys(day.long || {})) {
      const p = day.long[id];
      if (!p) continue;
      try {
        await api('/api/homework-done', { method: 'POST', body: JSON.stringify({ date, longId: id, done: !!p.done }) });
        if (day.long[id] && day.long[id].v === p.v) delete day.long[id];
      } catch (_) { failed = true; }
    }
    if (!Object.keys(day.subjects || {}).length && !Object.keys(day.long || {}).length) delete state.pending[date];
    savePending();
    renderSyncTip();
    if (!failed && pendingCount() === 0) toast('打勾记录已同步 ✓', 1600);
  }

  // 待补传提示条：断网时明确告诉用户"勾是打上了，只是还没传上去"，点它手动重试
  function renderSyncTip() {
    const el = document.getElementById('syncTip');
    if (!el) return;
    const n = pendingCount();
    el.hidden = !n;
    if (n) el.textContent = `⚠️ ${n} 项打勾还没同步上去，联网后会自动补传（点这里重试）`;
  }
  function retryPendingSync() {
    const dates = Object.keys(state.pending);
    if (!dates.length) return;
    toast('正在重试同步…', 1200);
    dates.forEach(d => queueFlush(d));
  }

  function setGreeting() {
    const h = new Date().getHours();
    const t = h < 6 ? '夜深了' : h < 12 ? '早上好' : h < 14 ? '中午好' : h < 18 ? '下午好' : '晚上好';
    const el = document.getElementById('greetPill');
    el.textContent = `👋 ${t}`;
    el.hidden = false;
  }

  // ---------- 认证 ----------
  async function loadMe() {
    const { user } = await api('/api/me');
    state.user = user;
    loadDone();     // 打勾记录按账号隔离：init 时还不知道是谁，拿到用户后要按新键重读一遍本地缓存
    loadPending();
    renderAuth();
    // 管理员及以上：显示"今日默认显示"管理入口
    const ovBtn = document.getElementById('ovManageBtn');
    if (ovBtn) ovBtn.hidden = !(user && (user.roleLevel || 0) >= 1);
    renderGrid(); // 打勾状态可能随登录变化
    renderModalLong(); // 长作业打勾同样按账号隔离
  }

  // ---------- 默认显示管理（v2.34：可以一次设连续几天） ----------
  /* 把「生效天数」算成给人看的一句话（今天 ~ 第 N 天）。只用于界面提示，真正生效的
   * 区间由服务端按 server 自己的日期算 —— 前端算的只是为了让人看懂自己设了多久。 */
  function ovRangeText() {
    const daysEl = document.getElementById('ovDays');
    const days = Math.max(1, Math.min(60, Number(daysEl && daysEl.value) || 1));
    const d = new Date(); d.setHours(0, 0, 0, 0);
    const end = new Date(d.getTime() + (days - 1) * 86400000);
    const f = x => `${x.getMonth() + 1} 月 ${x.getDate()} 日`;
    return days <= 1 ? `生效范围：只有今天（${f(d)}）` : `生效范围：${f(d)} ~ ${f(end)}，共 ${days} 天`;
  }
  function refreshOvRange() {
    const el = document.getElementById('ovRangePreview');
    if (el) el.textContent = ovRangeText();
  }
  async function openOvPanel() {
    document.getElementById('ovPanel').hidden = false;
    const msg = document.getElementById('ovMsg');
    try {
      const r = await api('/api/override');
      const dateInput = document.getElementById('ovDate');
      const daysInput = document.getElementById('ovDays');
      if (daysInput) daysInput.value = r.active && r.days ? r.days : 1;
      if (r.active && r.overrideMemoDate) {
        dateInput.value = r.overrideMemoDate;
        msg.innerHTML = `<div class="alert info">当前已设置：<b>${escapeText(r.from)} ~ ${escapeText(r.to)}</b>（共 ${r.days} 天）默认显示 <b>${escapeText(r.overrideMemoDate)}</b></div>`;
      } else {
        dateInput.value = '';
        msg.innerHTML = '<div class="alert info">当前未设置，按默认规则显示（8 点前昨天 / 8 点后今天）。</div>';
      }
    } catch (e) { msg.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`; }
    refreshOvRange();
  }
  function closeOvPanel() { document.getElementById('ovPanel').hidden = true; }
  async function saveOverrideMemo() {
    const date = document.getElementById('ovDate').value;
    const msg = document.getElementById('ovMsg');
    if (!date) { msg.innerHTML = '<div class="alert">请先选择日期</div>'; return; }
    const days = Math.max(1, Math.min(60, Number(document.getElementById('ovDays').value) || 1));
    try {
      const r = await api('/api/override', { method: 'PUT', body: JSON.stringify({ date, days }) });
      msg.innerHTML = `<div class="alert info">✓ 已设置：<b>${escapeText(r.from)} ~ ${escapeText(r.to)}</b>（共 ${r.days} 天）默认显示 <b>${escapeText(date)}</b> 的作业，过期自动恢复默认规则。</div>`;
      toast(days > 1 ? `已设置连续 ${days} 天` : '已设为今日默认显示');
      await loadMemo();
    } catch (e) { msg.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`; }
  }
  async function clearOverrideMemo() {
    if (!confirm('确定清除默认显示设置吗？将恢复默认规则（8 点前昨天 / 8 点后今天）。')) return;
    try {
      await api('/api/override', { method: 'PUT', body: JSON.stringify({ date: null }) });
      document.getElementById('ovDate').value = '';
      const daysInput = document.getElementById('ovDays');
      if (daysInput) daysInput.value = 1;
      refreshOvRange();
      document.getElementById('ovMsg').innerHTML = '<div class="alert info">已清除，恢复默认规则。</div>';
      toast('已清除默认显示');
      await loadMemo();
    } catch (e) { toast(e.message); }
  }

  function renderAuth() {
    const area = document.getElementById('authArea');
    if (state.user) {
      area.innerHTML = `
        <span class="user-chip">${escapeText(state.user.displayName)} <em>· ${escapeText(roleText(state.user.roleLevel))}</em></span>
        ${state.user.roleLevel >= 1 ? '<a class="btn" href="/admin.html">管理</a>' : ''}
        <button class="btn-ghost btn" id="logoutBtn">登出</button>`;
      document.getElementById('logoutBtn').onclick = logout;
    } else {
      area.innerHTML = `<a class="btn-primary btn" href="/login.html">登录</a>`;
    }
  }
  async function logout() { await api('/api/logout', { method: 'POST' }); location.reload(); }

  // ---------- 备忘录加载 ----------
  async function loadMemo(date) {
    const url = date ? `/api/memo?date=${encodeURIComponent(date)}` : '/api/memo';
    const data = await api(url);
    state.currentDate = data.date;
    state.isYesterday = data.isYesterday;   // 仅恰好是"昨天"
    state.term = data.term || { configured: false };
    state.memos = data.memos || {};
    state.subjects = data.subjects || [];
    // 今日被管理员设置"默认显示"。overrideDate 才是被设成默认的那一天，
    // 别拿 currentDate 顶替 —— 那样一翻日历，提示条就跟着变，看着像设置被改了。
    state.overrideActive = data.overrideActive;
    state.overrideDate = data.overrideDate || '';
    state.overrideFrom = data.overrideFrom || '';
    state.overrideTo = data.overrideTo || '';
    // 打勾状态也要先拿到再渲染，不然卡片上会先闪一下"没勾"再补上
    await loadDoneState(state.currentDate);
    renderDateBar();
    renderGrid();
    maybeCelebrate();
  }

  function renderDateBar() {
    const label = document.getElementById('dateLabel');
    label.innerHTML = fmtCnDate(state.currentDate) +
      (state.isYesterday ? '<span class="yesterday">（昨日备忘录）</span>' : '');
    document.getElementById('datePicker').value = state.currentDate;
    document.getElementById('backTodayBtn').hidden = (state.currentDate === state.todayDate);
    renderOverrideTip();
    renderTermLine();
    renderProgress();
  }

  // 管理员"默认显示"提示条
  function renderOverrideTip() {
    const el = document.getElementById('overrideTip');
    if (!el) return;
    if (state.overrideActive && state.overrideDate) {
      el.hidden = false;
      // 只写被设置的那一天。注意别用 currentDate —— 那样一翻日历提示条就跟着变，
      // 看着像设置被改了（v2.14 修的就是这个）。
      const multi = state.overrideFrom && state.overrideTo && state.overrideTo !== state.overrideFrom;
      el.textContent = `管理员已设置：${multi ? state.overrideFrom + ' ~ ' + state.overrideTo + ' 期间' : '今天'}默认显示 ${state.overrideDate}`;
    } else {
      el.hidden = true;
    }
  }

  // 学期信息行：今天是 2026学年第x周第x天（合x天）· 本学期共x天 · 进度x%
  function renderTermLine() {
    const el = document.getElementById('termLine');
    const t = state.term;
    if (!t || !t.configured) { el.hidden = true; return; }
    el.hidden = false;
    el.innerHTML = `今天是 ${escapeText(t.academicYear)}学年第${t.week}周第${t.weekDay}天（合第${t.dayNo}天）&nbsp;·&nbsp;本学期共 ${t.totalDays} 天 · 进度 ${t.progress}%
      <span class="term-bar"><span style="width:${t.progress}%"></span></span>`;
  }

  /* ---------- 富文本白名单净化（需求 #18） ----------
   * 详情和卡片预览要保留颜色/高亮，就得把 HTML 渲染出来；但 content 里什么都可能混进来
   * （老版本存下的历史、别人粘贴进来的东西、直接改库的脏数据），所以渲染前必须过一遍白名单：
   * 只放行 span/br/div，span 上只留 color / background-color，别的标签一律剥掉、只留文字。
   *
   * v2.35：这套逻辑抽到 /js/richtext.js，首页「今日作业」共用同一份
   * （之前主页是自己写的纯文本转义，所以主页上黄底高亮和字色全没了）。
   * 顺带修了两处：
   *   · span 上的 style 现在也过白名单（原来直接原样塞进去）
   *   · 嵌套 span 的内容挂在自己的 span 里、换行后剩余内容继承样式链
   *     （原来会丢内层样式、跨行后半句没颜色）
   * 解析用 DOMParser：它建出来的文档是"惰性"的 —— 里面的 <script> 不执行、<img onerror> 不触发。
   * 换成 document.createElement('div').innerHTML 就不行：浏览器对没挂载的树也会去加载图片、
   * 触发 onerror，等于把要防的口子留着。 */
  const RT_OK_TAGS = RichText.RT_OK_TAGS;
  const RT_DROP_TAGS = RichText.RT_DROP_TAGS;
  const RT_HEX = RichText.RT_HEX;
  const RT_RGB = RichText.RT_RGB;
  const RT_WORD = RichText.RT_WORD;

  function sanitizeRich(html) { return RichText.sanitizeRich(html); }
  function rtClone(node, out) { return RichText.rtClone(node, out); }
  function rtSafeStyle(styleStr) { return RichText.rtSafeStyle(styleStr); }
  // 内容 HTML → 每行 { html, text }：html 是净化过的行内片段（颜色/高亮还在），text 是纯文本。
  // 换行规则与老的实现完全一致（br、div 都当换行，只有空白/空行的整行丢掉），
  // 这样"行数 = 作业条数"的口径不会因为要保留颜色而变，打勾的下标也不会错位。
  function rtLines(html) { return RichText.rtLines(html); }

  // 备忘录内容 → 非空文本行数组（打勾计数、复制、统计口径都用它）
  function memoTextLines(html) { return RichText.memoTextLines(html); }

  // 学科是否完成：整体打勾 或 该科所有作业项都已逐项打勾
  function isSubjectDone(subject) {
    const lines = memoTextLines((state.memos[subject] || {}).content);
    if (!lines.length) return false;
    if (state.done[`${state.currentDate}/${subject}`]) return true;
    return lines.every((_, i) => isItemDone(subject, i));
  }

  // 今日完成进度：分母只统计"有作业"的学科（空作业不计入）
  function renderProgress() {
    const pill = document.getElementById('progressPill');
    const withHW = state.subjects.filter(s => memoTextLines((state.memos[s] || {}).content).length > 0);
    const n = withHW.length;
    if (!n) { pill.hidden = true; return; }
    let done = 0;
    withHW.forEach(s => { if (isSubjectDone(s)) done++; });
    if (done === 0) { pill.hidden = true; return; }
    pill.hidden = false;
    const pct = Math.round(done / n * 100);
    pill.textContent = `✅ 已完成 ${done}/${n}（${pct}%）`;
    pill.style.background = `linear-gradient(90deg, rgba(43,182,115,.25) ${pct}%, transparent ${pct}%)`;
  }

  /* ---------- 全部完成 → 恭喜弹窗（需求 #17） ----------
   * 判定抽成纯函数：入参都是普通数据，不碰 state/DOM，边界一眼能看清。
   * subjState: { 学科: { lines: 行数, done: 整科是否打勾, items: [已勾的项下标] } }
   * longState: [ { id, done } ]（只传还没到期的长作业）
   * 规则：
   *   · 一科作业都没有 → false。没作业 ≠ 全部完成，不能弹（寒暑假/周日最容易踩这条）
   *   · 有作业的每一科：整科打勾，或逐项全勾
   *   · 长作业**不参与**这里的判定，单独在 todayProgress 里当提醒（见那里的注释） */
  function isAllHomeworkDone(subjState) {
    const subs = Object.keys(subjState || {});
    if (!subs.length) return false;
    return subs.every(s => {
      const x = subjState[s] || {};
      const lines = Number(x.lines) || 0;
      if (lines <= 0) return false;
      if (x.done) return true;
      const marked = new Set((x.items || []).map(Number));
      for (let i = 0; i < lines; i++) if (!marked.has(i)) return false;
      return true;
    });
  }

  /* 判定"今天"（口径跟页面一致：/api/today 的生效日期 —— 8 点前是昨天，也可能被管理员覆盖成某天）。
   * 只认当前正在看的那一天，翻历史看到某天全勾完不会弹窗打扰。
   *
   * **长作业不算在"今天做完没做完"里**：它可能还有两周才到期，卡着它等于今天的祝贺
   * 永远弹不出来 —— 线上就踩过这个坑：一条 10/9 到期的地理长作业，让全班整个九月
   * 都没见过这个弹窗。现在的做法是：今天的学科都打完勾就祝贺，长作业改成弹窗里的
   * 一句提醒（还有几项没做）。
   * 返回 null 表示"这天不判定"（在看历史 / 长作业还没拉到）。 */
  function todayProgress() {
    if (!state.currentDate || !state.todayDate || state.currentDate !== state.todayDate) return null;
    if (!state.longHwsLoaded) return null;   // 长作业还没拉到：连提醒都拼不出来，先不弹
    const subjState = {};
    state.subjects.forEach(s => {
      const lines = memoTextLines((state.memos[s] || {}).content).length;
      if (!lines) return;                     // 没作业的学科不参与判定
      subjState[s] = {
        lines,
        done: !!state.done[`${state.currentDate}/${s}`],
        items: checkedItemIndexes(state.currentDate, s),
      };
    });
    return {
      allSubjDone: isAllHomeworkDone(subjState),
      pendingLong: state.longHws.filter(h => !state.done[`long/${h.id}`]),
    };
  }

  /* 每次打勾/重绘后都来问一下。
   * 只弹一次：关掉后本次浏览不再打扰，但下次进页面（celebrated 是内存态，会重置）还会弹 —— 需求 #17。 */
  /* 打勾后立刻问一次，再**补问一次**（300ms 后）。
   * 为什么补这一下：判定依赖"今天各科的作业内容"和"长作业列表"两份数据，
   * 刚打开页面就飞快打勾时，某一份可能还在路上 —— 当场判定不通过，
   * 之后又没有任何事件再触发判定，弹窗就一直不出现（用户反馈的"打完勾不弹、
   * 重新进一次才弹"正是这个形状）。补问一次几乎不花成本，却能堵住这个时间窗。 */
  function celebrateIfDone() {
    if (state.celebrated || !state.user) return false;
    const p = todayProgress();
    if (!p || !p.allSubjDone) return false;
    state.celebrated = true;
    showCongrats(p.pendingLong);
    return true;
  }
  function maybeCelebrate() {
    if (celebrateIfDone()) return;
    // 没通过就补问一次（见上面注释）。连着点几下时会有几个定时器，但都被 celebrated 挡住
    setTimeout(celebrateIfDone, 350);
  }

  function showCongrats(pendingLong) {
    if (document.getElementById('congrats')) return;
    const longs = Array.isArray(pendingLong) ? pendingLong : [];
    // 长作业不拦着祝贺，但顺手提醒一句（最多点名前 3 项，多了就只报数量）
    const longLine = longs.length
      ? `<div class="congrats-long">📌 别忘啦：还有 <b>${longs.length}</b> 项长作业没做完` +
        `（${longs.slice(0, 3).map(h => escapeText(h.subject || '')).filter(Boolean).join('、')}` +
        `${longs.length > 3 ? ' 等' : ''}）</div>`
      : '';
    const wrap = document.createElement('div');
    wrap.className = 'congrats-wrap';
    wrap.id = 'congrats';
    wrap.innerHTML = `
      <canvas class="congrats-canvas"></canvas>
      <div class="congrats-card" role="dialog" aria-modal="true">
        <div class="congrats-emoji">🎉</div>
        <div class="congrats-title">今天的作业全部完成！</div>
        <div class="congrats-sub">每一科都打上勾了，收工愉快 👏<br>记得顺手检查一下书包～</div>
        ${longLine}
        <button class="btn btn-primary" id="congratsBtn" style="width:100%;padding:11px;font-size:15px">好的，知道啦</button>
      </div>`;
    document.body.appendChild(wrap);
    const stop = runConfetti(wrap.querySelector('.congrats-canvas'));
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    function close() {
      stop();
      document.removeEventListener('keydown', onKey);
      wrap.remove();
    }
    wrap.querySelector('#congratsBtn').onclick = close;
    // 点弹窗外面的遮罩也关掉；不要挡着用户继续看作业
    wrap.onmousedown = (e) => { if (e.target === wrap) close(); };
    document.addEventListener('keydown', onKey);
    wrap.querySelector('#congratsBtn').focus();
  }

  /* 彩带：canvas 自己画，不引任何外部库（项目没有构建步骤）。
   * 只跑几秒就停，动画结束后不留 rAF 循环；关弹窗时也会立刻收掉。 */
  /* 彩带 + 烟花：纯 canvas 手画（项目没有构建步骤，不引外部库）。
   *
   * 旧版为什么"假"：所有纸片一样大、一样的下落速度、笔直掉到屏幕外 —— 像下纸屑雨。
   * 现在这套的要点：
   *   · **礼炮**：从底部两个角斜着喷出来（不是从天上掉），先冲高到上半屏再飘落；
   *   · **彩带雨**：礼炮之后还有两秒从顶部往下撒，画面不会两秒就空掉；
   *   · **翻面**：每片纸有自己的自转轴，绘制时把高度乘 |cos(自转角)|，
   *     看上去就是纸片在翻转（比单纯 2D 旋转像得多）；
   *   · **飘**：上升阻力小、下落阻力大（终端速度约 3px/帧），再叠一个横向 sin 摆动，
   *     所以落下来是"晃悠着"的，不是自由落体；
   *   · **烟花**：带拖尾的礼花弹升空到高点炸开，先是一下亮光，再散成上百个火星，
   *     火星受重力边落边淡出（每条画两遍：细亮芯 + 粗淡晕，看起来会发光）；
   *   · 每个粒子都有寿命，死了就删；整段跑 6 秒左右自己停（不留常驻动画 —— 显卡占用的坑踩过）。 */
  function runConfetti(canvas) {
    if (!canvas || !canvas.getContext) return () => {};
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return () => {};
    const ctx = canvas.getContext('2d');
    if (!ctx) return () => {};   // 个别环境拿不到 2d 上下文（省电/隐私模式）时别让弹窗跟着挂掉
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const COLORS = ['#e74c5e', '#2bb673', '#4f7cff', '#f5a623', '#9b59f6', '#ff8fb1', '#ffd166', '#42d4f4', '#ff7a45'];
    const pickColor = () => COLORS[Math.floor(Math.random() * COLORS.length)];
    const rand = (a, b) => a + Math.random() * (b - a);
    let W = 0, H = 0, stopped = false;
    function resize() {
      W = canvas.clientWidth || window.innerWidth;
      H = canvas.clientHeight || window.innerHeight;
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    resize();
    window.addEventListener('resize', resize);

    const confetti = [];   // 纸片
    const rockets = [];    // 升空的礼花弹
    const sparks = [];     // 爆炸后的火星
    const flashes = [];    // 炸开那一瞬间的亮光
    // 给自动化测试留的观测口：只暴露粒子池引用，不参与渲染
    canvas.__fx = { confetti, rockets, sparks, flashes };

    /* 造一片纸。life 是寿命（秒），到点就淡出删除；drag 是下落时的空气阻力（越小飘得越慢） */
    function piece(x, y, vx, vy, life, drag) {
      return {
        x, y, vx, vy, drag: drag || 0.915,
        w: rand(4.5, 8), h: rand(9, 16), color: pickColor(),
        alpha: rand(0.88, 1),
        rot: rand(0, Math.PI * 2), vr: rand(-0.14, 0.14),
        spin: rand(0, Math.PI * 2), vs: rand(0.06, 0.20),   // 自转轴：画的时候用来"翻面"
        sway: rand(0.6, 1.9), phase: rand(0, Math.PI * 2),  // 横向摆动
        age: 0, life,
        shape: Math.random() < 0.18 ? 'ribbon' : (Math.random() < 0.22 ? 'dot' : 'rect'),
      };
    }
    /* 礼炮：从 (x,y) 朝 dir 方向喷 n 片纸。dir 用弧度，向上是负的 */
    function burst(x, y, n, dir) {
      for (let i = 0; i < n; i++) {
        const ang = dir + rand(-0.42, 0.42);
        const sp = rand(15, 24);
        confetti.push(piece(x, y, Math.cos(ang) * sp, Math.sin(ang) * sp, rand(4.4, 6.4)));
      }
    }
    /* 彩带雨：从屏幕上方撒 n 片，落得慢，负责把画面"续"住不空场 */
    function rain(n) {
      for (let i = 0; i < n; i++) {
        confetti.push(piece(rand(-30, W + 30), rand(-70, -12), rand(-0.8, 0.8), rand(1.4, 3.2), rand(4.4, 5.2), 0.935));
      }
    }
    function launchRocket() {
      rockets.push({
        x: rand(W * 0.12, W * 0.88), y: H + 8,
        vx: rand(-0.7, 0.7), vy: rand(-17.5, -14),
        color: pickColor(), trail: [], age: 0,
      });
    }
    function explode(x, y, color) {
      flashes.push({ x, y, r0: rand(14, 24), color, age: 0, life: 0.24 });
      const n = 80 + Math.floor(Math.random() * 40);
      for (let i = 0; i < n; i++) {
        // 均匀铺满一圈，再叠一点随机让它不"规整"
        const a = (i / n) * Math.PI * 2 + rand(-0.07, 0.07);
        const sp = rand(2.2, 7.8) * (Math.random() < 0.22 ? 0.5 : 1);
        sparks.push({
          x, y, px: x, py: y,
          vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
          color: Math.random() < 0.28 ? '#fff6cf' : color,
          size: rand(1.1, 2.4), age: 0, life: rand(0.9, 1.8),
        });
      }
    }

    // 开场：左右两个礼炮（稍微延迟一点，第二下更有"双击礼炮"的感觉）
    burst(W * 0.04, H * 0.95, 85, -Math.PI / 2.5);
    setTimeout(() => { if (!stopped) burst(W * 0.96, H * 0.95, 85, -Math.PI + Math.PI / 2.5); }, 150);
    // 彩带雨：开头两秒撒完，每片要飘四五秒才落到底，保证整段动画里画面上一直有东西
    for (let k = 0; k < 7; k++) setTimeout(() => { if (!stopped) rain(11); }, 240 + k * 260);
    // 烟花：隔一阵放一发
    setTimeout(() => { if (!stopped) launchRocket(); }, 450);
    setTimeout(() => { if (!stopped) launchRocket(); }, 1250);
    setTimeout(() => { if (!stopped) launchRocket(); }, 2050);
    setTimeout(() => { if (!stopped) launchRocket(); }, 2950);

    let t0 = 0, last = 0;
    function frame(t) {
      if (stopped) return;
      if (!t0) { t0 = t; last = t; }
      const dt = Math.min((t - last) / 16.667, 2.2);   // 归一化到 60fps；切后台回来别让粒子瞬移
      last = t;
      ctx.clearRect(0, 0, W, H);

      // ---- 纸片 ----
      for (let i = confetti.length - 1; i >= 0; i--) {
        const p = confetti[i];
        p.age += dt / 60;
        p.vy += 0.26 * dt;                    // 重力
        p.vx *= Math.pow(0.972, dt);          // 空气阻力（水平）
        // 上升时阻力小（冲得起来），下落时阻力大（飘得住）—— 终端速度约 3px/帧，
        // 一片纸从屏幕顶落到底要四五秒，这才是纸片的手感；统一用一个小阻力的话会像石子一样砸下来。
        p.vy *= Math.pow(p.vy < 0 ? 0.962 : p.drag, dt);
        p.x += (p.vx + Math.sin(p.age * 4.6 + p.phase) * p.sway) * dt;
        p.y += p.vy * dt;
        p.rot += p.vr * dt;
        p.spin += p.vs * dt;
        if (p.y > H + 40 || p.age > p.life) { confetti.splice(i, 1); continue; }
        const fade = Math.min(1, (p.life - p.age) / 0.6) * p.alpha;   // 最后一小段淡出
        ctx.save();
        ctx.globalAlpha = fade;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        if (p.shape === 'dot') {
          ctx.beginPath();
          ctx.arc(0, 0, p.w * 0.42, 0, Math.PI * 2);
          ctx.fill();
        } else if (p.shape === 'ribbon') {
          ctx.strokeStyle = p.color;
          ctx.lineWidth = 2.6;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(-p.w, 0);
          ctx.quadraticCurveTo(0, p.h * 0.5 * Math.cos(p.spin), p.w, 0);
          ctx.stroke();
        } else {
          // 高度乘 |cos(自转角)|：纸片翻面的观感全靠这一下
          const hh = Math.max(1.5, p.h * Math.abs(Math.cos(p.spin)));
          ctx.fillRect(-p.w / 2, -hh / 2, p.w, hh);
        }
        ctx.restore();
      }

      // ---- 礼花弹（带拖尾）----
      for (let i = rockets.length - 1; i >= 0; i--) {
        const r = rockets[i];
        r.age += dt / 60;
        r.vy += 0.26 * dt;              // 升空减速
        r.x += r.vx * dt;
        r.y += r.vy * dt;
        r.trail.push({ x: r.x, y: r.y });
        if (r.trail.length > 9) r.trail.shift();
        ctx.save();
        ctx.globalAlpha = 0.85;
        for (let k = 0; k < r.trail.length; k++) {
          const q = r.trail[k];
          ctx.globalAlpha = 0.10 + 0.5 * (k / r.trail.length);
          ctx.fillStyle = k === r.trail.length - 1 ? '#fffbe8' : r.color;
          ctx.beginPath();
          ctx.arc(q.x, q.y, 1 + 1.6 * (k / r.trail.length), 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
        if (r.vy >= -2.2 || r.age > 1.2) { explode(r.x, r.y, r.color); rockets.splice(i, 1); }
      }

      // ---- 炸开那一下的亮光（很快消失，负责"啪"的观感）----
      for (let i = flashes.length - 1; i >= 0; i--) {
        const f = flashes[i];
        f.age += dt / 60;
        if (f.age > f.life) { flashes.splice(i, 1); continue; }
        const k = f.age / f.life;
        ctx.save();
        ctx.globalAlpha = 0.5 * (1 - k);
        ctx.fillStyle = f.color;
        ctx.beginPath(); ctx.arc(f.x, f.y, f.r0 * (0.6 + 1.6 * k), 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = 0.75 * (1 - k);
        ctx.fillStyle = '#fff8e0';
        ctx.beginPath(); ctx.arc(f.x, f.y, f.r0 * 0.45 * (1 - k * 0.5), 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }

      // ---- 火星 ----
      for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i];
        s.age += dt / 60;
        s.px = s.x; s.py = s.y;
        s.vy += 0.075 * dt;
        s.vx *= Math.pow(0.965, dt);
        s.vy *= Math.pow(0.975, dt);
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        if (s.age > s.life || s.y > H + 30) { sparks.splice(i, 1); continue; }
        const a = Math.max(0, 1 - s.age / s.life);
        ctx.save();
        ctx.lineCap = 'round';
        ctx.beginPath();            // 画成一小段线：看起来有拖尾，比圆点亮
        ctx.moveTo(s.px, s.py);
        ctx.lineTo(s.x, s.y);
        ctx.globalAlpha = a * 0.25;  // 外面一层粗的淡光晕 → 发光感
        ctx.strokeStyle = s.color;
        ctx.lineWidth = s.size * 3.2;
        ctx.stroke();
        ctx.globalAlpha = a;         // 里面一根细的亮芯
        ctx.strokeStyle = Math.random() < 0.5 ? '#fffdf2' : s.color;
        ctx.lineWidth = s.size;
        ctx.stroke();
        ctx.restore();
      }

      // 粒子都死光了才收工；8 秒是兜底（万一有粒子卡在屏幕外没被回收）。
      // 收工时把粒子池清空：rAF 循环已经退出，留在数组里既占内存，也让"跑完了"这件事无从判断。
      const done = t - t0 > 5200 && !confetti.length && !rockets.length && !sparks.length && !flashes.length;
      if (t - t0 > 8000 || done) {
        confetti.length = 0; rockets.length = 0; sparks.length = 0; flashes.length = 0;
        ctx.clearRect(0, 0, W, H);
        return;
      }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
    return () => {
      stopped = true;
      window.removeEventListener('resize', resize);
      ctx.clearRect(0, 0, W, H);
      try { delete canvas.__fx; } catch (e) {}
    };
  }

  function renderGrid() {
    const grid = document.getElementById('memoGrid');
    grid.innerHTML = state.subjects.map((subj, idx) => {
      const m = state.memos[subj] || {};
      const hasHW = memoTextLines(m.content).length > 0; // 无作业的学科：不可勾选、不计入进度
      const isDone = hasHW && isSubjectDone(subj);
      const lhwCount = state.longHws.filter(h => h.subject === subj).length;
      const bodyHtml = hasHW
        ? `<div class="rich">${stripPreview(m.content)}</div>`
        : (lhwCount ? `<div class="empty">📌 长作业${lhwCount}项</div>` : '<div class="empty">暂无作业</div>');
      const badge = lhwCount ? `<span class="lh-badge" title="长作业 ${lhwCount} 项">📌${lhwCount}</span>` : '';
      return `<div class="subject-card ${isDone ? 'is-done' : ''}" data-subject="${subj}" style="animation-delay:${idx * 40}ms">
        ${hasHW ? `<span class="done-mark ${isDone ? 'checked' : ''}" data-subject="${subj}" title="${isDone ? '取消完成' : '标记完成'}">${isDone ? '✓' : ''}</span>` : ''}
        ${badge}
        <div class="subject-head"><span class="sicon">${subjectIcon(subj)}</span>${subj}</div>
        <div class="subject-body">${bodyHtml}</div>
      </div>`;
    }).join('');
    grid.querySelectorAll('.subject-card').forEach(card => {
      card.onclick = (e) => {
        if (e.target.classList.contains('done-mark')) return; // 打勾不打开详情
        openModal(card.dataset.subject);
      };
    });
    grid.querySelectorAll('.done-mark').forEach(mark => {
      mark.onclick = (e) => { e.stopPropagation(); toggleDone(mark.dataset.subject); };
    });
  }

  /* 小卡片预览：多行作业合并为一行，条目之间用「；」分隔，超 60 字截断 ——
   * 卡片放不下长内容，这两条老规矩保留；区别是截断后的片段里颜色/高亮还在（需求 #18）。 */
  function stripPreview(html) {
    const lines = rtLines(html);
    if (!lines.length) return '';
    const box = document.createElement('div');
    box.innerHTML = lines.map(l => l.html).join('；');   // 已净化，拼接安全
    return rtTruncate(box, 60);
  }
  // 按"可见字数"截断（标签不占字数）：数够了就把剩下的内容连标签一起丢掉，末尾补省略号
  function rtTruncate(root, n) {
    let left = n;
    let over = false;
    function walk(node) {
      let out = '';
      for (const c of Array.prototype.slice.call(node.childNodes)) {
        if (over) break;
        if (c.nodeType === 3) {
          const t = String(c.nodeValue || '');
          if (t.length <= left) { out += escapeHtmlText(t); left -= t.length; continue; }
          out += escapeHtmlText(t.slice(0, left)) + '…';
          left = 0; over = true; continue;
        }
        if (c.nodeType !== 1) continue;
        if (c.tagName === 'SPAN') {
          const st = c.getAttribute('style');
          const inner = walk(c);
          out += st ? `<span style="${escAttr(st)}">${inner}</span>` : inner;
        } else { out += walk(c); }
      }
      return out;
    }
    return walk(root);
  }

  /* 学科卡片整体打勾：等效于把该科所有作业项一次性勾上/取消（与逐项打勾同源）。
   * 先改本地状态让界面立刻响应，再往后台上报 —— 断网时界面不回滚，改动留在待补传队列里。 */
  function toggleDone(subject) {
    const lines = memoTextLines((state.memos[subject] || {}).content);
    if (lines.length === 0) {
      toast('该学科今天没有作业，无需勾选');
      return;
    }
    const key = `${state.currentDate}/${subject}`;
    const nowDone = !state.done[key];
    // 逐项记录同步
    lines.forEach((_, i) => {
      const k = itemDoneKey(subject, i);
      if (nowDone) state.done[k] = true; else delete state.done[k];
    });
    if (nowDone) state.done[key] = true; else delete state.done[key];
    saveDone();
    renderGrid();
    renderProgress();
    markSubjectPending(state.currentDate, subject);
    queueFlush(state.currentDate);
    if (nowDone) toast(`「${subject}」已完成 🎉`, 1800);
    else toast(`已取消「${subject}」完成`, 1800);   // 顺手修掉这里的老笔误：单引号里写 ${} 会原样打出来
    maybeCelebrate();
  }

  // 属性内插值：escapeText 不转义引号，这里补上（修复 escAttr 未定义的 bug）
  function escAttr(s) { return escapeText(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }

  // ---------- 附件（通用文件，管理员上传，全员可看；默认保留 3 天，超管可调整） ----------
  const DOC_ICONS = {
    pdf: '📕', doc: '📄', docx: '📄', xls: '📊', xlsx: '📊',
    ppt: '📽️', pptx: '📽️', txt: '📃', md: '📃', zip: '🗜️', '7z': '🗜️', rar: '🗜️',
  };
  function attIcon(a) {
    if ((a.kind || 'image') === 'image') return '🖼️';
    const ext = (a.name || '').split('.').pop().toLowerCase();
    return DOC_ICONS[ext] || '📎';
  }
  function fmtSize(n) {
    if (!n && n !== 0) return '';
    return n > 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB';
  }
  function renderAttachments(m) {
    const box = document.getElementById('attBox');
    const list = document.getElementById('attList');
    const atts = (m && Array.isArray(m.attachments)) ? m.attachments : [];
    box.hidden = !atts.length;
    const canDel = state.user && (state.user.roleLevel || 0) >= 1;
    const canExp = state.user && (state.user.roleLevel || 0) >= 2; // 到期调整仅超管
    list.innerHTML = atts.map(a => {
      const url = `/api/attachments/${encodeURIComponent(state.currentDate)}/${encodeURIComponent(state.subject)}/${encodeURIComponent(a.id)}`;
      const exp = a.expiresAt === 'never' ? '永久保留'
        : a.expiresAt ? `到期 ${a.expiresAt}` : '';
      const meta = [fmtSize(a.size), a.by || '', exp].filter(Boolean).join(' · ');
      const isImg = (a.kind || 'image') === 'image';
      const inner = isImg
        ? `<img src="${escAttr(url)}" alt="${escAttr(a.name)}" style="width:110px;height:110px;object-fit:cover;border-radius:12px;border:1px solid var(--border);display:block">`
        : `<div class="att-doc"><span class="att-doc-ico">${attIcon(a)}</span><span class="att-doc-name" title="${escAttr(a.name)}">${escapeText(a.name)}</span><span class="att-doc-meta">${meta}</span></div>`;
      /* 图片点开是页内灯箱、文件点一下直接下载 —— 都不再 target="_blank"。
       * 开新标签页在手机上会把原页面挤到后台，看完还得手动切回来；桌面上则留一堆标签。
       * 图片仍保留真实 href，这样右键「图片另存为」和中键新开还能照常用。 */
      const openAttr = isImg
        ? ` href="${escAttr(url)}" class="att-img-link" data-name="${escAttr(a.name)}" title="${escAttr(a.name)}"`
        : ` href="${escAttr(url)}" download`;
      return `<div style="position:relative">
        <a${openAttr}>${inner}</a>
        ${(a.kind || 'image') !== 'image' ? '' : `<div class="att-img-meta">${escapeText(a.name.length > 12 ? a.name.slice(0, 12) + '…' : a.name)}<br><span style="color:#9aa3b2">${meta}</span></div>`}
        ${canDel ? `<button class="att-del" data-id="${escAttr(a.id)}" title="删除附件" style="position:absolute;top:-6px;right:-6px;width:22px;height:22px;border-radius:50%;border:none;background:var(--danger);color:#fff;cursor:pointer;font-size:13px;line-height:1;padding:0">×</button>` : ''}
        ${canExp ? `<button class="att-exp" data-id="${escAttr(a.id)}" data-exp="${escAttr(a.expiresAt || '')}" title="调整保留期限（超管）" style="position:absolute;top:${(a.kind || 'image') === 'image' ? '18' : '-6'}px;left:-6px;width:22px;height:22px;border-radius:50%;border:none;background:#5b7cfa;color:#fff;cursor:pointer;font-size:11px;line-height:1;padding:0">⏱</button>` : ''}
      </div>`;
    }).join('');
    // 图片附件在页内放大；不拦的话浏览器会跳走（中键/右键另存不受影响）
    list.querySelectorAll('.att-img-link').forEach(a => {
      a.onclick = (e) => { e.preventDefault(); showImage(a.getAttribute('href'), a.dataset.name); };
    });
    list.querySelectorAll('.att-del').forEach(b => {
      b.onclick = async () => {
        if (!confirm('确定删除这个附件吗？')) return;
        try {
          await api(`/api/attachments/${encodeURIComponent(state.currentDate)}/${encodeURIComponent(state.subject)}/${b.dataset.id}`, { method: 'DELETE' });
          toast('附件已删除');
          await loadMemo(state.currentDate);
          openModal(state.subject);
        } catch (e) { toast(e.message); }
      };
    });
    list.querySelectorAll('.att-exp').forEach(b => {
      b.onclick = async () => {
        const cur = b.dataset.exp === 'never' ? 'never' : (b.dataset.exp || '');
        const v = prompt('保留期限：输入到期日期（YYYY-MM-DD，到期日当天仍可看），或输入 never 设为永久', cur || '');
        if (v === null) return;
        const t = v.trim();
        if (t !== 'never' && !/^\d{4}-\d{2}-\d{2}$/.test(t)) { toast('格式：YYYY-MM-DD 或 never'); return; }
        try {
          await api(`/api/attachments/${encodeURIComponent(state.currentDate)}/${encodeURIComponent(state.subject)}/${b.dataset.id}`, { method: 'PATCH', body: JSON.stringify({ expiresAt: t }) });
          toast('保留期限已更新 ✓');
          await loadMemo(state.currentDate);
          openModal(state.subject);
        } catch (e) { toast(e.message); }
      };
    });
  }
  // FormData 上传要带进度，用 XHR（api() 固定加 JSON 头，会弄丢 multipart boundary）
  function apiForm(url, formData, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url);
      xhr.withCredentials = true;
      xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(Math.round(e.loaded / e.total * 100)); };
      xhr.onload = () => {
        let data = null;
        try { data = JSON.parse(xhr.responseText); } catch (_) {}
        if (xhr.status >= 200 && xhr.status < 300) resolve(data);
        else reject(new Error((data && data.error) || `请求失败 (${xhr.status})`));
      };
      xhr.onerror = () => reject(new Error('网络错误'));
      xhr.send(formData);
    });
  }
  async function uploadAttachment(file) {
    if (!file) return;
    const ext = (file.name || '').split('.').pop().toLowerCase();
    const isImage = ['jpg', 'jpeg', 'png', 'gif', 'webp'].includes(ext);
    const max = isImage ? 10 * 1024 * 1024 : 100 * 1024 * 1024;
    if (file.size > max) { toast(`${isImage ? '图片' : '文件'}不能超过 ${isImage ? 10 : 100}MB`); return; }
    const msg = document.getElementById('itemCount');
    const fd = new FormData();
    fd.append('date', state.currentDate);
    fd.append('subject', state.subject);
    fd.append('file', file);
    /* 上传成功后要重新拉数据、重建编辑器，而重建用的是**服务端**的内容 ——
     * 正在编辑但还没保存的改动会被一起冲掉。用户反馈过：一边写作业一边传附件，
     * 点保存发现作业是空的（附件倒是在）。
     * 所以先把编辑框里的内容抓下来，重建完再填回去，并提醒他别忘了保存。 */
    const wasEditing = !!state.editing;
    const draft = wasEditing ? collectItems() : null;
    try {
      await apiForm('/api/attachments', fd, p => { if (msg) msg.textContent = `附件上传中 ${p}%…`; });
      toast('附件已上传 ✓（默认保留 3 天）');
      await loadMemo(state.currentDate);
      openModal(state.subject);
      if (!wasEditing) return;          // 本来没在编辑就别硬把人推进编辑态
      enterEdit();
      renderItemCards(draft);
      toast('附件传好了，你刚才编辑的内容还在 —— 记得点「保存」');
    } catch (e) { toast(e.message); if (msg) msg.textContent = ''; }
  }

  // ---------- 历史版本 ----------
  async function openHistory() {
    const panel = document.getElementById('histPanel');
    const list = document.getElementById('histList');
    panel.hidden = false;
    list.innerHTML = '<div style="color:var(--muted);font-size:13px">加载中…</div>';
    try {
      const r = await api(`/api/memo-history?date=${encodeURIComponent(state.currentDate)}&subject=${encodeURIComponent(state.subject)}`);
      if (!r.history.length) { list.innerHTML = '<div style="color:var(--muted);font-size:13px">暂无历史版本（保存过修改后才会产生）</div>'; return; }
      list.innerHTML = r.history.map((h, i) => `
        <div style="border:1px solid var(--border);border-radius:10px;padding:10px 12px;margin-bottom:8px;background:var(--card)">
          <div style="font-size:12px;color:var(--muted);margin-bottom:6px">${escapeText(h.time || '')} · ${escapeText(h.editor || '')}</div>
          <div style="font-size:13px;max-height:70px;overflow:hidden;line-height:1.6">${stripPreview(h.content) || '（空）'}</div>
          <button class="btn btn-primary hist-restore" data-i="${i}" style="margin-top:8px;padding:5px 14px;font-size:12px">恢复此版本</button>
        </div>`).join('');
      list.querySelectorAll('.hist-restore').forEach(b => {
        b.onclick = async () => {
          if (!confirm('确定恢复到这个版本吗？当前内容会被替换（原内容仍会留在历史里）。')) return;
          try {
            await api('/api/memo-history/restore', { method: 'POST', body: JSON.stringify({ date: state.currentDate, subject: state.subject, index: Number(b.dataset.i) }) });
            toast('已恢复 ✓');
            await loadMemo(state.currentDate);
            document.getElementById('histPanel').hidden = true;
            openModal(state.subject);
          } catch (e) { toast(e.message); }
        };
      });
    } catch (e) { list.innerHTML = `<div style="color:var(--danger);font-size:13px">${escapeText(e.message)}</div>`; }
  }

  // ---------- 一键复制（纯文本） ----------
  function copyMemoText() {
    const m = state.memos[state.subject] || {};
    const lines = memoTextLines(m.content);
    const head = `【${state.subject}】${state.currentDate}`;
    const text = lines.length ? `${head}\n` + lines.map((l, i) => `${i + 1}. ${l}`).join('\n') : `${head}\n（暂无作业）`;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => toast('已复制到剪贴板 ✓')).catch(() => fallbackCopyText(text));
    } else fallbackCopyText(text);
  }
  function fallbackCopyText(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta);
      toast('已复制到剪贴板 ✓');
    } catch (_) { toast('复制失败，请手动选择复制'); }
  }

  // ---------- 长作业（合并进学科卡片：角标 + 详情内列表） ----------
  async function loadLongHws() {
    try {
      const r = await api('/api/long-homeworks');
      state.longHws = r.longHomeworks || [];
      state.longHwsLoaded = true;
      // 名单到齐后再判一次：要是同学在它到之前就把最后一科勾完了，这一下能把弹窗补上
      celebrateIfDone();
    } catch (_) {
      state.longHws = [];
      state.longHwsLoaded = false;   // 没拉到不等于"没有长作业"，别拿空列表去判定"全部完成"
    }
    renderGrid();
    renderModalLong();
    maybeCelebrate();
  }

  /* 详情模态内的本学科长作业列表。
   * 查看态：右侧打勾（复用普通作业那套 .view-check，位置也从右上角挪到行内右侧 —— 需求 #9：
   *        原来的角标压在框的右上角，跟别的元素挤在一起，手机上一滑就误触）；
   * 编辑态：内容可直接改（保存时由 save() 一起提交），删除按钮只在这里出现。 */
  function renderModalLong() {
    const box = document.getElementById('longHwBox');
    if (!box || !state.subject) return;
    const list = state.longHws.filter(h => h.subject === state.subject);
    const isAdmin = state.user && (state.user.roleLevel || 0) >= 1;
    const editing = state.editing && isAdmin;
    document.getElementById('lhAdd2').hidden = !isAdmin;
    box.hidden = !list.length && !isAdmin;
    const el = document.getElementById('longHwList');
    el.innerHTML = list.map(hw => {
      // 剩余天数（截止当天=0）
      const days = Math.round((Date.parse(hw.due + 'T00:00:00') - Date.parse(state.todayDate + 'T00:00:00')) / 86400000);
      const remain = days === 0
        ? '<span style="color:var(--danger)">今天截止</span>'
        : `剩 <b>${days}</b> 天`;
      const isDone = !!state.done[`long/${hw.id}`];
      if (editing) {
        // 编辑态：内容可改（存的是纯文本，这里也按纯文本编辑），改完随「保存」一起写回
        return `<div class="lh-item" data-lid="${hw.id}">
          <div class="lh-main">
            <div class="item-content lh-edit" contenteditable="true" data-lid="${hw.id}">${escapeText(hw.content)}</div>
            <div class="lh-meta">📌 长作业 · 截止
              <input type="date" class="lh-due" data-lid="${hw.id}" value="${escAttr(hw.due)}" style="font-size:12px;padding:1px 4px">
              · ${remain}</div>
          </div>
          <button class="btn btn-danger long-del" data-id="${hw.id}" style="padding:4px 12px;font-size:12px;align-self:center">删除</button>
        </div>`;
      }
      return `<div class="lh-item ${isDone ? 'is-done' : ''}">
        <div class="lh-main">
          <div class="rich" style="white-space:pre-wrap">${escapeText(hw.content)}</div>
          <div class="lh-meta">📌 长作业 · 截止 ${escapeText(hw.due)} · ${remain}</div>
        </div>
        <span class="view-check ${isDone ? 'checked' : ''}" data-lid="${hw.id}" title="${isDone ? '取消完成' : '标记完成'}">${isDone ? '✓' : ''}</span>
      </div>`;
    }).join('');
    // 打勾：按账号隔离，状态存在服务端（跟每日作业同一套接口）
    el.querySelectorAll('.view-check[data-lid]').forEach(mark => {
      mark.onclick = (e) => { e.stopPropagation(); toggleLongDone(Number(mark.dataset.lid)); };
    });
    el.querySelectorAll('.long-del').forEach(b => {
      b.onclick = async () => {
        if (!confirm('确定删除这条长作业吗？')) return;
        try {
          await api(`/api/long-homeworks/${b.dataset.id}`, { method: 'DELETE' });
          toast('长作业已删除');
          loadLongHws();
        } catch (e) { toast(e.message); }
      };
    });
  }

  function toggleLongDone(id) {
    const key = `long/${id}`;
    if (state.done[key]) delete state.done[key]; else state.done[key] = true;
    saveDone();
    renderModalLong();
    markLongPending(state.currentDate, id);
    queueFlush(state.currentDate);
    const hw = state.longHws.find(h => h.id === id);
    if (state.done[key]) toast(`长作业「${hw ? hw.subject : ''}」已完成 🎉`, 1800);
    else toast('已取消长作业完成', 1800);
    maybeCelebrate();
  }

  function openLhPanel(subject) {
    // 学科下拉
    const sel = document.getElementById('lhSubject');
    if (!sel.options.length) {
      sel.innerHTML = state.subjects.map(s => `<option value="${escapeText(s)}">${escapeText(s)}</option>`).join('');
    }
    if (subject && state.subjects.includes(subject)) sel.value = subject; // 从学科详情打开：预选当前学科
    document.getElementById('lhDue').value = state.todayDate;
    document.getElementById('lhMsg').innerHTML = '';
    document.getElementById('longHwPanel').hidden = false;
  }
  function closeLhPanel() { document.getElementById('longHwPanel').hidden = true; }
  async function saveLongHw() {
    const subject = document.getElementById('lhSubject').value;
    const content = document.getElementById('lhContent').value;
    const due = document.getElementById('lhDue').value;
    const msg = document.getElementById('lhMsg');
    msg.innerHTML = '';
    if (!content.trim()) { msg.innerHTML = '<div class="alert">作业内容不能为空</div>'; return; }
    if (!due) { msg.innerHTML = '<div class="alert">请选择截止日期</div>'; return; }
    try {
      await api('/api/long-homeworks', { method: 'POST', body: JSON.stringify({ subject, content, due }) });
      toast('长作业已添加 ✓');
      document.getElementById('lhContent').value = '';
      closeLhPanel();
      loadLongHws();
    } catch (e) { msg.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`; }
  }

  // ---------- 日期翻页 ----------
  function shiftDay(delta) {
    const d = new Date(state.currentDate + 'T00:00:00');
    d.setDate(d.getDate() + delta);
    loadMemo(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
  }

  // ---------- 详情模态（每项作业独立卡片 + 单独打勾） ----------
  function itemDoneKey(subject, idx) { return `${state.currentDate}/${subject}/${idx}`; }
  function isItemDone(subject, idx) { return !!state.done[itemDoneKey(subject, idx)]; }
  function toggleItemDone(subject, idx) {
    const key = itemDoneKey(subject, idx);
    if (state.done[key]) delete state.done[key]; else state.done[key] = true;
    saveDone();
    syncSubjectDone(subject); // 全部项完成 → 学科卡片也标记完成（顺带上报服务端）
    renderGrid();
    renderProgress();
    openModal(subject);       // 重绘详情卡片
    maybeCelebrate();
  }
  // 学科整体勾选状态：所有项都完成 = 该科完成
  function syncSubjectDone(subject) {
    const lines = memoTextLines((state.memos[subject] || {}).content);
    const allDone = lines.length > 0 && lines.every((_, i) => isItemDone(subject, i));
    const key = `${state.currentDate}/${subject}`;
    if (allDone) state.done[key] = true; else delete state.done[key];
    saveDone();
    markSubjectPending(state.currentDate, subject);
    queueFlush(state.currentDate);
  }

  function openModal(subject) {
    state.subject = subject;
    state.editing = false;
    const m = state.memos[subject] || {};
    // 逐项用净化后的行内 HTML（颜色/高亮保留），行数口径与打勾下标完全一致
    const items = rtLines(m.content);
    const title = document.getElementById('modalTitle');
    title.innerHTML = `${subjectIcon(subject)} ${escapeText(subject)}`;
    const view = document.getElementById('memoView');
    view.hidden = false;
    view.innerHTML = items.length
      ? items.map((it, i) => {
        const done = isItemDone(subject, i);
        return `<div class="view-item ${done ? 'is-done' : ''}" data-idx="${i}">
          <span class="view-check ${done ? 'checked' : ''}" data-idx="${i}" title="${done ? '取消完成' : '标记完成'}">${done ? '✓' : ''}</span>
          <span class="view-text">${it.html}</span>
        </div>`;
      }).join('')
      : '<div class="empty" style="color:#9aa3b2;font-style:italic;">暂无作业内容</div>';
    view.querySelectorAll('.view-check').forEach(el => {
      el.onclick = (e) => { e.stopPropagation(); toggleItemDone(subject, Number(el.dataset.idx)); };
    });
    document.getElementById('memoItems').hidden = true;
    document.getElementById('modalMeta').textContent = m.last_edit_time
      ? `最近编辑：${m.last_edit_time} · 编辑人：${m.last_editor || '—'}`
      : '最近编辑：—';
    // 查看态只留「编辑」与「复制」；历史归入编辑态
    document.getElementById('editBtn').hidden = false;
    document.getElementById('saveBtn').hidden = true;
    document.getElementById('cancelBtn').hidden = true;
    document.getElementById('copyBtn').hidden = false;
    document.getElementById('histBtn').hidden = true;
    document.getElementById('editorToolbar').hidden = true;
    document.getElementById('histPanel').hidden = true;
    renderAttachments(m);
    renderModalLong();
    document.getElementById('modalBackdrop').hidden = false;
  }
  function closeModal() {
    state.editing = false; state.subject = null;
    document.getElementById('modalBackdrop').hidden = true;
    document.getElementById('histPanel').hidden = true;
    document.getElementById('attBox').hidden = true;
    // 注意：不要在这里关掉长作业浮层 —— 它是独立的浮层，有自己的关闭按钮。
    // 之前连带关掉会导致"关掉详情框就没法继续填长作业了"。
  }

  // ---------- 编辑（卡片式：一项作业一张卡片） ----------
  function textOfHtml(html) {
    const tmp = document.createElement('div');
    tmp.innerHTML = String(html || '');
    return tmp.textContent || '';
  }
  function hasText(html) { return textOfHtml(html).replace(/[\s ]/g, '') !== ''; }
  function escapeHtmlText(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  // 单行按序号拆分为多项：含序号 → 拆开（该行降级为纯文本）；无序号 → 保留原 HTML
  function splitLineBySerial(line) {
    const text = textOfHtml(line);
    const re = /(?:^|[\s(（])(\d{1,2})[.、）)．](?!\d)/g;
    const marks = [];
    let m;
    while ((m = re.exec(text))) marks.push({ start: m.index, end: re.lastIndex });
    if (!marks.length) return [line.trim()];
    if (marks.length === 1) {
      if (marks[0].start === 0) return [escapeHtmlText(text.slice(marks[0].end).trim())];
      return [line.trim()];
    }
    const parts = [];
    const prefix = text.slice(0, marks[0].start).trim();
    for (let i = 0; i < marks.length; i++) {
      const s = marks[i].end;
      const e = i + 1 < marks.length ? marks[i + 1].start : text.length;
      const seg = text.slice(s, e).trim();
      if (seg) parts.push(escapeHtmlText(i === 0 && prefix ? prefix + ' ' + seg : seg));
    }
    return parts.length ? parts : [line.trim()];
  }
  // 已存内容 → 卡片数组：先按行（br/div）拆，单行再按序号拆
  function parseItems(html) {
    const norm = String(html || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<div[^>]*>/gi, '\n')
      .replace(/<\/div>/gi, '');
    const lines = norm.split('\n').map(s => s.trim()).filter(hasText);
    const items = [];
    for (const line of lines) items.push(...splitLineBySerial(line));
    return items.filter(hasText);
  }
  // 单项内容压平为一行（卡片=一行，便于统计）
  function flattenItem(html) {
    return String(html || '')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<div[^>]*>/gi, ' ')
      .replace(/<\/div>/gi, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/ /g, ' ');
  }
  function makeCard(html) {
    const div = document.createElement('div');
    div.className = 'item-card';
    const num = document.createElement('span'); num.className = 'item-num';
    const content = document.createElement('div');
    content.className = 'item-content';
    content.contentEditable = 'true';
    content.innerHTML = html || '';
    const del = document.createElement('button');
    del.className = 'item-del'; del.type = 'button'; del.title = '删除此作业'; del.textContent = '×';
    content.addEventListener('focus', () => { state.activeCard = content; });
    content.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); addItemAfter(div); }
    });
    del.onclick = () => {
      const list = document.getElementById('itemList');
      div.remove();
      if (!list.querySelector('.item-card')) renderItemCards([]);
      else renumber();
    };
    div.append(num, content, del);
    return div;
  }
  function renumber() {
    const cards = [...document.querySelectorAll('#itemList .item-card')];
    cards.forEach((c, i) => { c.querySelector('.item-num').textContent = i + 1; });
    const el = document.getElementById('itemCount');
    if (el) el.textContent = `共 ${cards.length} 项作业 · 空白项不会保存`;
  }
  function renderItemCards(items) {
    const list = document.getElementById('itemList');
    list.innerHTML = '';
    ((items && items.length) ? items : ['']).forEach(h => list.appendChild(makeCard(h)));
    renumber();
    const first = list.querySelector('.item-content');
    if (first) { first.focus(); state.activeCard = first; }
  }
  function addItemAfter(card) {
    const list = document.getElementById('itemList');
    const div = makeCard('');
    if (card && card.parentNode === list) card.after(div); else list.appendChild(div);
    renumber();
    div.querySelector('.item-content').focus();
  }
  function collectItems() {
    return [...document.querySelectorAll('#itemList .item-content')]
      .map(el => flattenItem(el.innerHTML).trim())
      .filter(hasText);
  }

  function enterEdit() {
    if (!state.user) { toast('请先登录后再编辑'); return; }
    if ((state.user.roleLevel || 0) < 1) { toast('权限不足：仅管理员及以上可编辑备忘录'); return; }
    state.editing = true;
    const m = state.memos[state.subject] || {};
    state.originalContent = m.content || '';
    document.getElementById('modalTitle').innerHTML = `${subjectIcon(state.subject)} ${escapeText(state.subject)}<span class="star">*</span>`;
    document.getElementById('editorToolbar').hidden = false;
    document.getElementById('memoView').hidden = true;
    document.getElementById('memoItems').hidden = false;
    document.getElementById('histPanel').hidden = true;
    /* v2.34 修复：以前这里写死 attBox.hidden = true，一进编辑态附件就全消失了 ——
     * 明明工具栏上就摆着「📎 附件」上传按钮，想核对/删掉一个传错的附件却看不见，
     * 只能先退出编辑、删完再进来。现在编辑态照样列出来（renderAttachments 自己会
     * 按有没有附件决定显不显示），删除按钮也保留原有的权限判断。 */
    renderAttachments(state.memos[state.subject] || {});
    renderItemCards(parseItems(state.originalContent));
    renderModalLong();   // 长作业切到编辑态（内容可改、删除按钮出现）
    // 编辑态：隐藏查看类按钮，显示编辑类按钮（含历史）
    document.getElementById('editBtn').hidden = true;
    document.getElementById('copyBtn').hidden = true;
    document.getElementById('saveBtn').hidden = false;
    document.getElementById('cancelBtn').hidden = false;
    document.getElementById('histBtn').hidden = !(state.user && (state.user.roleLevel || 0) >= 1);
  }
  function exitEdit(restore) {
    state.editing = false;
    state.activeCard = null;
    document.getElementById('modalTitle').innerHTML = `${subjectIcon(state.subject)} ${escapeText(state.subject)}`;
    document.getElementById('editorToolbar').hidden = true;
    document.getElementById('memoItems').hidden = true;
    const view = document.getElementById('memoView');
    view.hidden = false;
    // 退出编辑：回到查看态（逐项卡片 + 打勾）
    const subject = state.subject;
    document.getElementById('editBtn').hidden = false;
    document.getElementById('copyBtn').hidden = false;
    document.getElementById('saveBtn').hidden = true;
    document.getElementById('cancelBtn').hidden = true;
    document.getElementById('histBtn').hidden = true;
    if (subject) openModal(subject); // 重绘查看态（含最新打勾状态）
  }
  /* 长作业的"编辑"只能用现有接口拼出来：服务端只有 POST（新增）和 DELETE（删除），没有 PATCH。
   * 先加新的、再删旧的：万一删失败最多多出一条（看得见、删得掉），
   * 反过来先删再建，POST 一失败这条长作业就没了。
   * 代价是 id 会变（新记录新 id），这条长作业的打勾记录随之作废 —— 内容都改了，重勾一次也说得过去。 */
  function collectLongHwEdits() {
    const out = [];
    document.querySelectorAll('#longHwList .lh-edit').forEach(el => {
      const id = Number(el.dataset.lid);
      const hw = state.longHws.find(h => h.id === id);
      if (!hw) return;
      const text = textOfHtml(el.innerHTML).replace(/\s+/g, ' ').trim().slice(0, 500);
      const dueEl = document.querySelector(`#longHwList .lh-due[data-lid="${id}"]`);
      const due = dueEl ? dueEl.value : hw.due;
      if (!text) { toast('长作业内容不能为空，这条已跳过'); return; }
      if (text === hw.content && due === hw.due) return;   // 没动过就别去折腾接口
      out.push({ id, subject: hw.subject, content: text, due });
    });
    return out;
  }
  async function applyLongHwEdits(edits) {
    for (const e of edits) {
      await api('/api/long-homeworks', { method: 'POST', body: JSON.stringify({ subject: e.subject, content: e.content, due: e.due }) });
      await api(`/api/long-homeworks/${e.id}`, { method: 'DELETE' });
    }
  }

  async function save() {
    // 一项一行（<div>），与统计的"行数=条数"完全对应
    const content = collectItems().map(h => `<div>${h}</div>`).join('');
    const subject = state.subject;
    const lhwEdits = collectLongHwEdits();   // 得在关弹窗之前读，关了就没有输入框了
    try {
      await api('/api/memo', { method: 'POST', body: JSON.stringify({ date: state.currentDate, subject, content }) });
      if (lhwEdits.length) await applyLongHwEdits(lhwEdits);
      toast(lhwEdits.length ? `保存成功 ✓（含 ${lhwEdits.length} 条长作业）` : '保存成功 ✓');
      await loadMemo(state.currentDate);
      // 作业项数变化后，旧的逐项打勾记录可能失效：按新内容重算该科整体完成状态
      syncSubjectDone(subject);
      renderGrid();
      renderProgress();
      closeModal();
      loadLongHws();   // 长作业可能被改过，重新拉一遍（id 会变）
      maybeCelebrate();
    } catch (e) { toast(e.message); }
  }

  // ---------- 富文本工具 ----------
  function buildSwatches() {
    const cs = document.getElementById('colorSwatches');
    cs.innerHTML = COLORS.map(c => `<div class="swatch" style="background:${c}" data-color="${c}" title="文字颜色"></div>`).join('');
    cs.querySelectorAll('.swatch').forEach(s => { s.onmousedown = (e) => e.preventDefault(); s.onclick = () => applyColor(s.dataset.color); });
    const hs = document.getElementById('hlSwatches');
    hs.innerHTML = HIGHLIGHTS.map(c => `<div class="swatch" style="background:${c}" data-color="${c}" title="高亮"></div>`).join('');
    hs.querySelectorAll('.swatch').forEach(s => { s.onmousedown = (e) => e.preventDefault(); s.onclick = () => applyHighlight(s.dataset.color); });
  }
  // 聚焦到当前卡片（无则第一张），颜色/高亮作用于该卡片内的选区
  function focusEditor() {
    let el = state.activeCard;
    if (!el || !document.body.contains(el)) el = document.querySelector('#itemList .item-content');
    if (el) el.focus();
    return el;
  }
  function applyColor(color) { focusEditor(); try { document.execCommand('styleWithCSS', false, true); document.execCommand('foreColor', false, color); } catch (_) { toast('当前浏览器不支持文字颜色'); } }
  function applyHighlight(color) { focusEditor(); try { document.execCommand('styleWithCSS', false, true); try { document.execCommand('hiliteColor', false, color); } catch (_) { document.execCommand('backColor', false, color); } } catch (_) { toast('当前浏览器不支持高亮'); } }

  // ---------- 事件 ----------
  function bindEvents() {
    document.getElementById('modalClose').onclick = closeModal;
    document.getElementById('editBtn').onclick = enterEdit;
    document.getElementById('saveBtn').onclick = save;
    document.getElementById('cancelBtn').onclick = () => exitEdit(true);
    document.getElementById('colorPicker').oninput = (e) => applyColor(e.target.value);
    document.getElementById('hlPicker').oninput = (e) => applyHighlight(e.target.value);
    const addBtn = document.getElementById('addItemBtn');
    if (addBtn) addBtn.onclick = () => addItemAfter(document.querySelector('#itemList .item-card:last-child'));
    // 附件上传（编辑态，工具栏「🖼️ 图片」按钮）
    const attBtn = document.getElementById('attAddBtn');
    const attFile = document.getElementById('attFile');
    if (attBtn && attFile) {
      attBtn.onclick = () => attFile.click();
      attFile.onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; uploadAttachment(f); };
    }
    // 打勾待同步提示条：点一下手动重试
    const syncTip = document.getElementById('syncTip');
    if (syncTip) syncTip.onclick = retryPendingSync;
    // 复制 / 历史版本
    const copyBtn = document.getElementById('copyBtn');
    if (copyBtn) copyBtn.onclick = copyMemoText;
    const histBtn = document.getElementById('histBtn');
    if (histBtn) histBtn.onclick = openHistory;
    const histClose = document.getElementById('histClose');
    if (histClose) histClose.onclick = () => document.getElementById('histPanel').hidden = true;
    document.getElementById('modalBackdrop').addEventListener('mousedown', (e) => { if (e.target.id === 'modalBackdrop' && !state.editing) closeModal(); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !document.getElementById('modalBackdrop').hidden && !state.editing) closeModal();
    });
    document.getElementById('datePicker').onchange = async (e) => { if (e.target.value) await loadMemo(e.target.value); };
    document.getElementById('prevDay').onclick = () => shiftDay(-1);
    document.getElementById('nextDay').onclick = () => shiftDay(1);
    document.getElementById('backTodayBtn').onclick = async () => { await loadMemo(state.todayDate); };

    // 今日默认显示管理面板
    const ovBtn = document.getElementById('ovManageBtn');
    if (ovBtn) ovBtn.onclick = openOvPanel;
    const ovClose = document.getElementById('ovClose');
    if (ovClose) ovClose.onclick = closeOvPanel;
    const ovSave = document.getElementById('ovSave');
    if (ovSave) ovSave.onclick = saveOverrideMemo;
    const ovClear = document.getElementById('ovClear');
    if (ovClear) ovClear.onclick = clearOverrideMemo;
    const ovDays = document.getElementById('ovDays');
    if (ovDays) ovDays.oninput = refreshOvRange;

    // 长作业面板（从学科详情内打开）
    const lhAdd2 = document.getElementById('lhAdd2');
    if (lhAdd2) lhAdd2.onclick = () => openLhPanel(state.subject);
    const lhClose = document.getElementById('longHwClose');
    if (lhClose) lhClose.onclick = closeLhPanel;
    const lhSave = document.getElementById('lhSave');
    if (lhSave) lhSave.onclick = saveLongHw;
  }

  init();
})();
