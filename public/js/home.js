// 主页（班级门户）：登录区 + 按后台配置渲染的信息块（作业/值日/公告/倒计时/学期进度/问候语）
/* 实时消息分发：整页只开一条 WebSocket。
 * connectSync 每调用一次就新建一条连接，主页要处理的消息（悄悄话红点、公告刷新、
 * 主页布局变更）都注册到这里，由同一条连接分发出去。 */
const onHomeSync = (() => {
  const handlers = [];
  let started = false;
  return (fn) => {
    handlers.push(fn);
    if (started) return;
    started = true;
    connectSync((msg) => {
      if (!msg || !msg.type) return;
      handlers.forEach(f => { try { f(msg); } catch (_) { /* 单个处理出错不影响其它 */ } });
    });
  };
})();

(function () {
  let user = null;
  let layout = null;          // /api/home-layout 的结果：{ blocks, canEdit }
  let noticeList = [];        // 当前有效公告（含服务端按人算好的 seen）
  let noticesLoaded = false;
  let noticesFailed = false;
  let todayDate = '';         // 主页展示的那一天：作业和作业完成状态都用它
  let memoPromise = null;     // /api/memo?date= 的请求（作业块与学期进度共用，只发一次）
  let donePromise = null;     // /api/homework-done?date=
  let dutyCache = null;       // /api/duty

  /* 内置块在主页上的标题。key 的集合由服务端定，顺序由用户配置的 blocks 决定。
   * 问候语/学期进度/倒计时不带标题：它们本身就是自解释的一行/一排，加标题反而占地方。 */
  const BUILTIN_TITLES = {
    homework: '📝 今日作业',
    birthday: '🎂 生日快乐',
    duty: '🧹 今日值日',
    notices: '📢 班级公告',
    weather: '🌤️ 天气',
    countdown: '',
    progress: '',
    greeting: '',
  };
  // /api/home-layout 挂掉时的兜底顺序，保证主页不会白屏
  const BUILTIN_FALLBACK = ['greeting', 'countdown', 'progress', 'weather', 'birthday', 'homework', 'duty', 'notices'];

  async function init() {
    ensureThemeUI();
    document.getElementById('version').textContent = App.VERSION;
    try {
      const { user: u } = await api('/api/me');
      user = u;
    } catch (_) {}
    renderAuth();
    // 管理员及以上显示"后台管理"入口
    if (user && (user.roleLevel || 0) >= 1) document.getElementById('cardAdmin').hidden = false;
    bindModals();
    loadFestival();
    /* 公告先拉：它不依赖布局能不能加载成功（列表、弹窗都跟块的显隐无关），
     * 布局接口出问题时公告和新公告提醒照样要能用。 */
    loadNotices();
    await loadLayout();
  }

  // 节日祝福（国庆/中秋/春节等假期持续显示，教师节等单日节日当天显示）
  async function loadFestival() {
    try {
      const { text } = await api('/api/greeting');
      const el = document.getElementById('festivalBanner');
      if (!el) return;
      if (!text) { el.hidden = true; return; }
      el.hidden = false;
      el.textContent = `🎉 ${text}`;
    } catch (_) { /* 忽略 */ }
  }

  function setGreeting() {
    const el = document.getElementById('greetPill');
    if (!el) return;
    const h = new Date().getHours();
    const t = h < 6 ? '夜深了' : h < 12 ? '早上好' : h < 14 ? '中午好' : h < 18 ? '下午好' : '晚上好';
    el.textContent = `👋 ${t}`;
  }

  function renderAuth() {
    const area = document.getElementById('authArea');
    if (user) {
      area.innerHTML = `
        <span class="user-chip">${escapeText(user.displayName)} <em>· ${escapeText(roleText(user.roleLevel))}</em></span>
        <button class="btn-ghost btn" id="logoutBtn">登出</button>`;
      document.getElementById('logoutBtn').onclick = async () => {
        await api('/api/logout', { method: 'POST' });
        location.reload();
      };
    } else {
      area.innerHTML = `<a class="btn-primary btn" href="/login.html">登录</a>`;
    }
  }

  /* ================= 布局与内容块 =================
   * 主页显示哪些块、谁先谁后，全部来自服务端配置 —— 前端不写死顺序，
   * 但也不信任何块内容：文字/链接一律转义后再进 DOM。 */

  async function loadLayout() {
    try {
      const r = await api('/api/home-layout');
      layout = { canEdit: !!r.canEdit, blocks: Array.isArray(r.blocks) ? r.blocks : [] };
    } catch (_) {
      // 接口不可用（老服务端/网络抖动）时退回默认顺序：主页可以少东西，但不能空白
      layout = {
        canEdit: false,
        blocks: BUILTIN_FALLBACK.map((key) => ({ id: 'fallback-' + key, type: 'builtin', key, hidden: false })),
      };
    }
    renderBlocks();
  }

  /* "小条"板块：问候语 / 倒计时 / 学期进度。它们都只有一行内容，单独占一整行太浪费 ——
   * 连着排的话并成一行显示（.hb-strip），主页第一屏就能把"今天是什么日子、还有什么没做完"
   * 一眼看完。顺序仍由布局决定：电教委员把它们拖开，就各自成行。 */
  const STRIP_KEYS = ['greeting', 'countdown', 'progress'];

  function renderBlocks() {
    const box = document.getElementById('homeBlocks');
    if (!box) return;
    const blocks = (layout && layout.blocks ? layout.blocks : []).filter(b => b && b.hidden !== true);
    // 相邻的小条攒成一组，遇到别的块（作业/值日/公告/自定义块）就收尾
    const parts = [];
    let strip = null;
    for (const b of blocks) {
      const h = blockHtml(b);
      if (!h) continue;                       // 认不出来的块：当它不存在，别在 strip 里留空壳
      const isStrip = b.type === 'builtin' && STRIP_KEYS.indexOf(String(b.key || '')) >= 0;
      if (isStrip) {
        if (!strip) { strip = []; parts.push(strip); }
        strip.push(h);
      } else {
        strip = null;
        parts.push(h);
      }
    }
    const html = parts.map(p => Array.isArray(p) && p.length
      ? '<div class="hb-strip">' + p.join('') + '</div>'
      : (Array.isArray(p) ? '' : p)).join('');
    if (!html) {
      // 一块都没有（全被隐藏 / 前端认不出来）时给个说法，否则看着就像页面坏了
      box.innerHTML = '<div class="notice-empty">主页的内容块都被隐藏了' +
        (layout && layout.canEdit ? '，可在后台「主页布局」里打开' : '') + '</div>';
      return;
    }
    box.innerHTML = html;
    // 结构是新的，内容用缓存重新填一遍（不重复请求接口）
    blocks.forEach(b => { if (b.type === 'builtin') fillBuiltin(String(b.key || '')); });
  }

  /* 内置块的内部容器：问候语/学期进度/倒计时沿用原来那几个元素（id 不变），
   * 只是位置改由布局决定 —— 样式和填充逻辑都不用跟着动。 */
  const BUILTIN_INNER = {
    greeting: '<div class="greet-pill" id="greetPill">👋 你好</div>',
    progress: '<div class="term-line" id="termLine"></div>',
    countdown: '<div class="countdown-row" id="homeCountdown"></div>',
    notices: '<div class="home-notice-list" id="homeNotices"></div>',
    birthday: '<div class="bd-box" id="homeBirthday"></div>',
    weather: '<div id="homeWeather"></div>',
  };

  function blockHtml(b) {
    if (b.type === 'builtin') {
      const key = String(b.key || '');
      if (!BUILTIN_TITLES.hasOwnProperty(key)) return '';   // 不认识的内置块：跳过，别渲染半个空壳
      const title = BUILTIN_TITLES[key];
      // 小条在 strip 里是横向排列的，居中只在它单独成行时才有意义
      const center = (key === 'greeting' || key === 'progress') ? ' hb-center' : '';
      return `<section class="hb${center}">
        ${title ? `<div class="hb-title">${title}</div>` : ''}
        <div class="hb-body" id="hb-${key}">${BUILTIN_INNER[key] || ''}</div>
      </section>`;
    }
    if (b.type === 'text') {
      const title = String(b.title || '');
      const text = String(b.text || '');
      if (!title && !text.trim()) return '';   // 空块不占地方
      return `<section class="hb">
        ${title ? `<div class="hb-title">${escapeText(title)}</div>` : ''}
        <div class="hb-card"><div class="hb-text">${escapeText(text)}</div></div>
      </section>`;
    }
    if (b.type === 'link') {
      const title = String(b.title || '');
      const desc = String(b.desc || '');
      const url = String(b.url || '');
      /* 只认 http(s)。服务端会校验，但前端也挡一道：
       * 老数据或别处写进来的 javascript: 之类，绝不能变成可点的链接。 */
      const safe = /^https?:\/\//i.test(url);
      const inner = `<span class="hb-link-ico">🔗</span>
        <span><span class="hb-link-name">${escapeText(title || url || '未命名链接')}</span>
        ${desc ? `<div class="hb-link-desc">${escapeText(desc)}</div>` : ''}</span>
        <span class="hb-link-go">${safe ? '打开 ↗' : '链接无效'}</span>`;
      if (!title && !url) return '';
      if (!safe) return `<section class="hb"><div class="hb-card hb-link is-bad">${inner}</div></section>`;
      return `<section class="hb">
        <a class="hb-card hb-link" href="${escAttr(url)}" target="_blank" rel="noopener noreferrer">${inner}</a>
      </section>`;
    }
    return '';
  }

  function fillBuiltin(key) {
    if (!document.getElementById('hb-' + key)) return;   // 这一块被藏起来了：不请求也不渲染
    if (key === 'homework') return loadHomework();
    if (key === 'duty') return loadDuty();
    if (key === 'notices') return renderNotices();
    if (key === 'countdown') return loadCountdown();
    if (key === 'progress') return loadTermLine();
    if (key === 'greeting') return setGreeting();
    if (key === 'birthday') return loadBirthday();
    if (key === 'weather') return loadWeatherBrief();
  }

  // 空块连外层一起藏：只藏内层会留下 flex 间距，看着像排版错位
  function hideBlockBody(el) {
    const sec = el && el.closest('.hb');
    if (sec) sec.hidden = true;
  }

  function escAttr(s) {
    // escapeText 不转义引号，写进属性里必须补上
    return escapeText(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // 附件地址只在详情模态和新公告弹窗两处用到，拼法保持一致
  function annAttUrl(a, attId) { return `/api/announcements/${a.id}/attachments/${encodeURIComponent(attId)}`; }

  /* ================= 今日作业 ================= */

  function getMemo() {
    if (!memoPromise) {
      memoPromise = (async () => {
        if (!todayDate) {
          const t = await api('/api/today');
          todayDate = (t && t.date) || '';
        }
        return api('/api/memo' + (todayDate ? '?date=' + encodeURIComponent(todayDate) : ''));
      })();
      // 失败就把缓存清掉，下次进页面（或收到实时消息）还能重试，不会被一个失败的 promise 卡死
      memoPromise = memoPromise.catch((e) => { memoPromise = null; throw e; });
    }
    return memoPromise;
  }
  function getDone() {
    if (!donePromise) {
      donePromise = (async () => {
        if (!todayDate) {
          const t = await api('/api/today');
          todayDate = (t && t.date) || '';
        }
        return api('/api/homework-done?date=' + encodeURIComponent(todayDate));
      })();
      donePromise = donePromise.catch((e) => { donePromise = null; throw e; });
    }
    return donePromise;
  }

  // 备忘录正文是富文本 HTML（<div> 一行一条）：和备忘录页共用 richtext.js 的分行口径。
  // 返回 {html, text}：html 是净化过的行内片段（颜色/黄底高亮保留），text 是纯文本。
  function memoLines(html) {
    if (window.RichText && window.RichText.rtLines) return window.RichText.rtLines(html);
    // 兜底： richtext.js 没加载上时退回纯文本（老行为，至少不会显示成乱码）
    const tmp = document.createElement('div');
    tmp.innerHTML = String(html || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<div[^>]*>/gi, '\n')
      .replace(/<\/div>/gi, '');
    return (tmp.textContent || '')
      .split('\n')
      .map(s => s.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .map(t => ({ html: escapeText(t), text: t }));
  }

  async function loadHomework() {
    const box = document.getElementById('hb-homework');
    if (!box) return;
    box.innerHTML = '<div class="notice-empty">作业加载中…</div>';
    try {
      const memo = await getMemo();
      const done = await getDone().catch(() => null);   // 打勾数据拿不到也要显示作业本身
      box.innerHTML = homeworkHtml(memo, done);
    } catch (_) {
      box.innerHTML = '<div class="notice-empty">作业加载失败</div>';
    }
  }

  /* 卡片式展示当天作业：一科一张卡，整科完成时卡片变绿、条目划线。
   * 主页**只读**——打勾留在备忘录页，两处都能改状态迟早会打架。
   *
   * 卡片宽度按作业量定：条目多或文字长的学科横着占两列（.hw-card--wide），
   * 里面条目排成两列。一列排到底的卡片会把整行撑得很高，旁边几张短卡下面全是空的。 */
  const HW_COLS2_ITEMS = 4;    // 4 条以上才分两栏（两栏最少 2+2 才不难看）
  const HW_WIDE_CHARS = 32;    // 条目没几条、但每条都挺长（比如整段实验报告要求）也算"多"：
                               // 这种只加宽、**不分栏** —— 分栏后每栏更窄，长句子反而折成更多行
  function homeworkHtml(memo, doneData) {
    const memos = (memo && memo.memos) || {};
    const subjects = (memo && Array.isArray(memo.subjects) && memo.subjects.length)
      ? memo.subjects : Object.keys(memos);
    const doneSub = (doneData && doneData.subjects) || {};
    let total = 0, finished = 0;
    const cards = [];
    subjects.forEach((subj) => {
      const lines = memoLines((memos[subj] || {}).content);
      if (!lines.length) return;   // 没作业的学科不上主页：占地方还看不出重点
      total++;
      const st = doneSub[subj] || {};
      const itemDone = Array.isArray(st.items) ? st.items : [];
      const allDone = !!st.done || lines.every((_, i) => itemDone.indexOf(i) >= 0);
      if (allDone) finished++;
      // 宽度/条数一律按纯文本算（html 里有 span 标签会虚增长度）
      const chars = lines.map(l => l.text).join('').length;
      const wide = lines.length >= HW_COLS2_ITEMS || chars >= HW_WIDE_CHARS;
      const cols2 = lines.length >= HW_COLS2_ITEMS;
      const url = '/memo.html' + (todayDate ? '?date=' + encodeURIComponent(todayDate) : '');
      cards.push(`<a class="hw-card${wide ? ' hw-card--wide' : ''}${cols2 ? ' hw-card--cols2' : ''}${allDone ? ' is-done' : ''}" href="${escAttr(url)}" title="去备忘录查看/打勾">
        <div class="hw-subj">${subjectIcon(subj)} ${escapeText(subj)}${allDone ? '<span class="hw-tick">✓ 已完成</span>' : ''}</div>
        <ul class="hw-items">${lines.map((l, i) =>
          `<li class="hw-item${(st.done || itemDone.indexOf(i) >= 0) ? ' done' : ''}">${l.html}</li>`).join('')}</ul>
      </a>`);
    });
    if (!cards.length) return '<div class="notice-empty">今天没有作业 🎉</div>';
    const sum = finished ? `<div class="hw-sum">✓ 已完成 ${finished}/${total} 科</div>` : '';
    return sum + `<div class="hw-grid">${cards.join('')}</div>`;
  }

  /* ================= 生日 =================
   * 只在"今天确实有人过生日"时出现；没人过生日就把整块藏起来，不留空壳。
   * 生日是同学自愿填的（「我的」里填月-日，不填就永远不出现），服务端也只存月日。 */
  async function loadBirthday() {
    const box = document.getElementById('homeBirthday');
    if (!box) return;
    let data;
    try { data = await api('/api/birthday'); } catch (_) { hideBlockBody(box); return; }
    if (!data || !(data.people || []).length) { hideBlockBody(box); return; }
    box.innerHTML = birthdayHtml(data);
    bindBirthday(data);
  }

  function birthdayHtml(d) {
    const names = d.people.map(p => p.name);
    const self = d.people.some(p => p.isSelf);
    const who = names.length === 1 ? names[0] : names.join('、');
    // 自己过生日就不说"今天是某某的生日"，直接说"今天是你生日" —— 别把自己的名字当第三人称喊
    const head = self
      ? (names.length === 1
        ? '🎉 今天是你生日，生日快乐！'
        : `🎉 今天是${escapeText(names.filter(n => n !== myName()).join('、'))}和你的生日！`)
      : `🎉 今天是<b>${escapeText(who)}</b>的生日！`;
    const cakes = d.people.map(p => `<span class="bd-cake" title="${escAttr(p.name)}">🎂</span>`).join('');
    const wishes = (d.wishes || []).map((w, i) => `
      <div class="bd-wish${w.mine ? ' mine' : ''}">
        <span class="bd-idx">${i + 1}</span>
        <b>${escapeText(w.mine ? '我' : w.name)}</b>：<span class="bd-text">${escapeText(w.text)}</span>
      </div>`).join('');
    const form = d.mine
      ? `<div class="bd-form">
           <input id="bdInput" maxlength="60" value="${escAttr(d.mine.text)}" placeholder="写句祝福…">
           <button class="btn btn-primary bd-btn" id="bdSend">更新</button>
           <button class="btn btn-ghost bd-btn" id="bdDel" title="撤回我的祝福">撤回</button>
         </div>`
      : `<div class="bd-form">
           <input id="bdInput" maxlength="60" placeholder="写句祝福，接在下面…">
           <button class="btn btn-primary bd-btn" id="bdSend">送祝福</button>
         </div>`;
    return `
      <div class="bd-head">${cakes}<div class="bd-who">${head}</div></div>
      <div class="bd-list">${wishes || '<div class="bd-empty">还没有人送祝福，来当第一个吧～</div>'}</div>
      ${form}`;
  }
  // 自己的名字（用于"今天是你和 XX 的生日"这句话）
  function myName() {
    return (user && (user.nickname || user.displayName)) || '';
  }

  function bindBirthday() {
    const send = document.getElementById('bdSend');
    const del = document.getElementById('bdDel');
    const input = document.getElementById('bdInput');
    if (send && input) {
      const submit = async () => {
        const text = input.value.trim();
        if (!text) { toast('先写点什么再发吧'); input.focus(); return; }
        send.disabled = true;
        try {
          await api('/api/birthday/wish', { method: 'POST', body: JSON.stringify({ text }) });
          toast('祝福已送出 🎂');
          await loadBirthday();
        } catch (e) { toast(e.message); send.disabled = false; }
      };
      send.onclick = submit;
      input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } };
    }
    if (del) {
      del.onclick = async () => {
        del.disabled = true;
        try { await api('/api/birthday/wish', { method: 'DELETE' }); await loadBirthday(); }
        catch (e) { toast(e.message); del.disabled = false; }
      };
    }
  }

  /* ================= 今日值日 ================= */

  async function loadDuty() {
    const box = document.getElementById('hb-duty');
    if (!box) return;
    box.innerHTML = '<div class="notice-empty">加载中…</div>';
    try {
      if (!dutyCache) dutyCache = await api('/api/duty');
      box.innerHTML = dutyHtml(dutyCache);
    } catch (_) {
      box.innerHTML = '<div class="notice-empty">值日表加载失败</div>';
    }
  }

  /* 今天该看周几的值日：服务端 todaySchoolDay 会把调休补课日指向"补的那天"、
   * 放假日标成 dow=0，和值日表页口径一致；拿不到就退回日历星期。
   * 单双周按学期周次（第 1 周 = 单周），同样和值日表页一致。 */
  function todayDuty(d) {
    const parity = ((d.termWeek || 1) % 2 === 1) ? 'odd' : 'even';
    const sd = d.todaySchoolDay;
    let dow;
    if (sd && typeof sd.dow === 'number') dow = sd.dow;
    else { const g = new Date().getDay(); dow = g === 0 ? 7 : g; }
    if (!(dow >= 1 && dow <= 5)) return { off: true, name: (sd && sd.name) || '' };
    const week = (d.duty && d.duty[parity]) || {};
    const cell = week[dow] !== undefined ? week[dow] : week[String(dow)];
    const jobs = (cell && !Array.isArray(cell) && Array.isArray(cell.jobs)) ? cell.jobs : [];
    return { off: false, jobs };
  }

  function dutyHtml(d) {
    const t = todayDuty(d);
    if (t.off) return `<div class="notice-empty">今天${t.name ? '「' + escapeText(t.name) + '」' : ''}不上课，没有值日安排</div>`;
    if (!t.jobs.length) return '<div class="notice-empty">今天还没有排值日</div>';
    return `<div class="duty-row">${t.jobs.map(j =>
      `<span class="duty-chip">${escapeText(j.t)}：<b>${escapeText(j.w || '—')}</b></span>`).join('')}</div>`;
  }

  /* ================= 学期进度 ================= */

  // 学期进度行（同备忘录页）
  async function loadTermLine() {
    const el = document.getElementById('termLine');
    if (!el) return;
    try {
      const memo = await getMemo();
      const term = memo && memo.term;
      if (!term || !term.configured) { hideBlockBody(el); return; }
      el.innerHTML = `今天是 ${escapeText(term.academicYear)}学年第${term.week}周第${term.weekDay}天（合第${term.dayNo}天）&nbsp;·&nbsp;本学期共 ${term.totalDays} 天 · 进度 ${term.progress}%
        <span class="term-bar"><span style="width:${term.progress}%"></span></span>`;
    } catch (_) { hideBlockBody(el); }
  }

  /* ================= 公告 ================= */

  /* 公告分级。顺序就是"严重程度从高到低"，列表排序和配色都用它。
   * 老公告没有 level 字段，服务端已兜底成 normal，这里再兜一次。 */
  const ANN_LEVELS = { urgent: { label: '紧急', order: 0 }, important: { label: '重要', order: 1 }, normal: { label: '', order: 2 } };
  function annLevel(a) { return (a && ANN_LEVELS[a.level]) ? a.level : 'normal'; }

  /* 同一批公告的排序：级别优先（紧急 → 重要 → 通知），
   * 同级内仍按发布时间倒序 —— 不能为了分级把"最新的在最上面"弄丢。 */
  function sortByLevel(list) {
    return list.slice().sort((a, b) => {
      const d = ANN_LEVELS[annLevel(a)].order - ANN_LEVELS[annLevel(b)].order;
      if (d) return d;
      return String(b.created_at || '').localeCompare(String(a.created_at || ''));
    });
  }
  function levelTagHtml(a) {
    const lv = annLevel(a);
    return lv === 'normal' ? '' : `<span class="lv-tag ${lv}">${ANN_LEVELS[lv].label}</span>`;
  }

  // 公告列表（有附件/详情的公告可点击查看；点开看详情）
  async function loadNotices() {
    try {
      const { announcements } = await api('/api/announcements');
      noticeList = sortByLevel(announcements.filter(a => a.active));
      noticesLoaded = true;
      renderNotices();
      popNewNotices();   // 没读过的才弹，弹过就标记已读
    } catch (_) {
      noticesFailed = true;
      noticesLoaded = false;
      const box = document.getElementById('homeNotices');
      if (box) box.innerHTML = '<div class="notice-empty">公告加载失败</div>';
    }
  }

  function renderNotices() {
    const box = document.getElementById('homeNotices');
    if (!box) return;   // 公告块被隐藏：列表不用渲染，但弹窗照旧
    if (!noticesLoaded) { box.innerHTML = `<div class="notice-empty">${noticesFailed ? '公告加载失败' : '加载中…'}</div>`; return; }
    box.innerHTML = noticeList.length ? noticeList.map(a => {
      const atts = a.attachments || [];
      const lv = annLevel(a);
      return `
      <div class="notice-card${lv === 'normal' ? '' : ' lv-' + lv}" data-id="${a.id}" style="cursor:pointer" title="点击查看详情">
        <div class="notice-item-title">${levelTagHtml(a)}${escapeText(a.title)}
          ${atts.length ? `<span class="ann-att-badge">📎 ${atts.length}</span>` : ''}
          <span class="ann-open-hint">详情 ›</span>
        </div>
        ${a.content ? `<div class="notice-item-content">${escapeText(a.content.length > 80 ? a.content.slice(0, 80) + '…' : a.content)}</div>` : ''}
        <div class="notice-item-meta">${escapeText(a.createdBy || '')} · ${escapeText((a.created_at || '').split(' ')[0] || '')}${a.expiresAt ? ` · ${a.expiresAt} 后过期` : ''}</div>
      </div>`;
    }).join('') : '<div class="notice-empty">暂无公告</div>';
    box.querySelectorAll('.notice-card').forEach(card => {
      card.onclick = () => openNoticeDetail(Number(card.dataset.id));
    });
  }

  // 公告详情模态：完整内容 + 图片 + 附件下载
  const DOC_ICONS = { pdf:'📕', doc:'📄', docx:'📄', xls:'📊', xlsx:'📊', ppt:'📽️', pptx:'📽️', txt:'📃', md:'📃', zip:'🗜️', '7z':'🗜️', rar:'🗜️' };
  function fmtSize(n) {
    if (!n && n !== 0) return '';
    return n > 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB';
  }
  function openNoticeDetail(id) {
    const a = noticeList.find(x => x.id === id);
    if (!a) return;
    const atts = a.attachments || [];
    const backdrop = document.getElementById('annModalBackdrop');
    const lv = annLevel(a);
    // 级别体现在整框描边上，红色 = 紧急，扫一眼就知道该不该细看
    document.getElementById('annModal').className = 'ann-modal' + (lv === 'normal' ? '' : ' lv-' + lv);
    // 标题用 innerHTML 是为了塞级别标签，标题本身仍然转义
    document.getElementById('annModalTitle').innerHTML = levelTagHtml(a) + escapeText(a.title);
    const contentEl = document.getElementById('annModalContent');
    contentEl.textContent = a.content || '';
    contentEl.style.display = a.content ? '' : 'none';
    // 附件区
    const box = document.getElementById('annModalAtts');
    const admin = user && (user.roleLevel || 0) >= 1;
    box.innerHTML = atts.length ? atts.map(att => {
      const url = annAttUrl(a, att.id);
      // 图片点开是页内灯箱、文件点一下直接下载 —— 都不再开新标签页（见 common.js 的 showImage）
      if ((att.kind || 'image') === 'image') {
        return `<div class="ann-att-img">
          <a href="${escapeText(url)}" class="ann-img-link" data-name="${escapeText(att.name)}"><img src="${escapeText(url)}" alt="${escapeText(att.name)}"></a>
          <div class="ann-att-name">${escapeText(att.name)}<br><span class="dim">${fmtSize(att.size)}</span></div>
          ${admin ? `<button class="ann-att-del" data-id="${escapeText(att.id)}" title="删除附件">×</button>` : ''}
        </div>`;
      }
      return `<div class="ann-att-file">
        <a href="${escapeText(url)}" download>
          <span class="ann-att-ico">${DOC_ICONS[(att.name || '').split('.').pop().toLowerCase()] || '📎'}</span>
          <span class="ann-att-fileinfo"><b>${escapeText(att.name)}</b><br><span class="dim">${fmtSize(att.size)} · 点击下载</span></span>
        </a>
        ${admin ? `<button class="ann-att-del" data-id="${escapeText(att.id)}" title="删除附件">×</button>` : ''}
      </div>`;
    }).join('') : '<div style="color:var(--muted);font-size:13px;font-style:italic">这条公告没有附件</div>';
    box.querySelectorAll('.ann-img-link').forEach(a => {
      a.onclick = (e) => { e.preventDefault(); showImage(a.getAttribute('href'), a.dataset.name); };
    });
    box.querySelectorAll('.ann-att-del').forEach(b => {
      b.onclick = async (e) => {
        e.stopPropagation();
        if (!confirm('确定删除这个附件吗？')) return;
        try {
          await api(`/api/announcements/${a.id}/attachments/${b.dataset.id}`, { method: 'DELETE' });
          toast('附件已删除');
          await loadNotices();
          openNoticeDetail(a.id);
        } catch (e) { toast(e.message); }
      };
    });
    document.getElementById('annModalMeta').textContent =
      `${a.createdBy || ''} · ${a.created_at || ''}${a.expiresAt ? ' · ' + a.expiresAt + ' 后过期' : ''}`;
    backdrop.hidden = false;
  }
  function closeNoticeDetail() {
    document.getElementById('annModalBackdrop').hidden = true;
  }

  /* ================= 新公告弹窗 =================
   * 一条公告对一个人只弹一次：弹过（或用户关掉）就标记已读，下次不再弹。
   * 每次刷新都弹很快就变成噪音，同学会习惯性忽略，真有紧急通知时反而没人看。
   * 弹窗一律不自动消失 —— 自动关掉等于用户没看见，却已经算"已读"了。 */
  const poppedIds = new Set();   // 本次会话已经弹过的（标记已读的请求失败也不会重复弹）
  let popList = [];              // 弹窗里正在展示的公告

  function popNewNotices() {
    const unseen = noticeList.filter(a => a.active && !a.seen && !poppedIds.has(a.id));
    if (!unseen.length) return;
    unseen.forEach(a => poppedIds.add(a.id));
    popList = sortByLevel(popList.concat(unseen));
    renderAnnPopup();
  }

  function renderAnnPopup() {
    const backdrop = document.getElementById('annPopBackdrop');
    if (!backdrop || !popList.length) return;
    const urgent = popList.some(a => annLevel(a) === 'urgent');
    document.getElementById('annPopTitle').textContent = popList.length > 1
      ? `📢 ${popList.length} 条新公告` : '📢 新公告';
    document.getElementById('annPopBody').innerHTML = popList.map(popItemHtml).join('');
    // 紧急公告整框红描边 + 呼吸光，和普通通知一眼能分开
    document.getElementById('annPopModal').className = 'ann-modal' + (urgent ? ' lv-urgent' : '');
    backdrop.hidden = false;
  }

  function popItemHtml(a) {
    const atts = a.attachments || [];
    const attHtml = atts.length ? `<div class="ann-pop-atts">${atts.map(att =>
      `<a href="${escAttr(annAttUrl(a, att.id))}" download>📎 ${escapeText(att.name)}</a>`).join('')}</div>` : '';
    return `<div class="ann-pop-item">
      <div>${levelTagHtml(a)}<span class="ann-pop-time">${escapeText((a.created_at || '').slice(0, 16))}</span></div>
      <div class="ann-pop-title">${escapeText(a.title)}</div>
      ${a.content ? `<div class="ann-content">${escapeText(a.content)}</div>` : ''}
      ${attHtml}
    </div>`;
  }

  function closeAnnPopup() {
    const backdrop = document.getElementById('annPopBackdrop');
    if (!backdrop || backdrop.hidden) return;
    backdrop.hidden = true;
    const ids = popList.map(a => a.id);
    popList = [];
    markSeen(ids);
  }

  async function markSeen(ids) {
    if (!ids.length) return;
    try {
      await api('/api/announcements/seen', { method: 'POST', body: JSON.stringify({ ids }) });
      ids.forEach(id => { const a = noticeList.find(x => x.id === id); if (a) a.seen = true; });
    } catch (_) { /* 标记失败不打扰用户：大不了下次再弹一次 */ }
  }

  // 倒计时
  async function loadCountdown() {
    const row = document.getElementById('homeCountdown');
    if (!row) return;
    try {
      const cd = await api('/api/countdown');
      if (!cd.enabled) { hideBlockBody(row); return; }
      const items = (cd.items || []).filter(it => it.daysLeft >= 0).sort((a, b) => a.daysLeft - b.daysLeft);
      if (!items.length) { hideBlockBody(row); return; }
      row.innerHTML = items.map(it => `
        <div class="cd-pill ${it.daysLeft === 0 ? 'today' : ''}">
          <span class="cd-label">${escapeText(it.label)}</span>
          <span class="cd-days">${it.daysLeft === 0 ? '就是今天' : `${it.daysLeft}天`}</span>
        </div>`).join('');
    } catch (_) { hideBlockBody(row); }
  }

  // 两个模态的关闭方式：× / 点遮罩 / Esc（Esc 先关最上层的公告弹窗）
  function bindModals() {
    const annBackdrop = document.getElementById('annModalBackdrop');
    if (annBackdrop) {
      document.getElementById('annModalClose').onclick = closeNoticeDetail;
      annBackdrop.addEventListener('mousedown', (e) => { if (e.target.id === 'annModalBackdrop') closeNoticeDetail(); });
    }
    const popBackdrop = document.getElementById('annPopBackdrop');
    if (popBackdrop) {
      // 关掉就算看过了：× 和「我知道了」都走这里
      document.getElementById('annPopClose').onclick = closeAnnPopup;
      document.getElementById('annPopOk').onclick = closeAnnPopup;
      popBackdrop.addEventListener('mousedown', (e) => { if (e.target.id === 'annPopBackdrop') closeAnnPopup(); });
    }
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (popBackdrop && !popBackdrop.hidden) { closeAnnPopup(); return; }
      if (annBackdrop && !annBackdrop.hidden) closeNoticeDetail();
    });
  }

  /* 实时消息：公告和主页布局变了就重新拉对应部分。
   * 公告还顺带弹未读的 —— 人已经在主页上，新公告当然要当场看到。 */
  onHomeSync((msg) => {
    if (msg.type === 'announcement') loadNotices();
    else if (msg.type === 'home-layout') loadLayout();
  });

  init();
})();


/* 未读小红点已统一挪到 common.js（全站生效，不再只有主页侧栏会亮 —— 抽屉导航和
 * 别的页面上的入口都跟着它走）。这里只留主页专属的即时提醒。 */
onHomeSync((msg) => {
  if (msg.type !== 'dm') return;
  if (window.memoRefreshUnread) window.memoRefreshUnread();
  toast('💬 ' + (msg.fromName || '有人') + ' 给你发了悄悄话');
});

/* ================= 天气（首页简要信息） =================
 * 数据走服务端代理 /api/weather（Open-Meteo，10 分钟缓存），前端不直连外网。
 * 拿不到数据就把整块藏起来 —— 首页少一块，比挂一句"加载失败"体面。 */
async function loadWeatherBrief() {
  const box = document.getElementById('homeWeather');
  if (!box) return;
  let w;
  try { w = await api('/api/weather'); }
  catch (_) { hideBlockBody(box); return; }
  if (!w || !w.ok || !w.current) { hideBlockBody(box); return; }
  const cur = w.current, today = w.today || {};
  const range = (today.min == null || today.max == null) ? '' : `${today.min}° ~ ${today.max}°`;
  const rain = Number(today.precipProb) > 0 ? ` · 💧${today.precipProb}%` : '';
  const next3 = (w.days || []).slice(1, 4).map(d =>
    `<span style="white-space:nowrap">${escapeText(d.weekday || '')} ${d.icon || ''} ${d.min}°~${d.max}°</span>`).join('');
  box.innerHTML = `<a href="/weather.html" title="未来 7 天和逐小时预报"
      style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;text-decoration:none;color:var(--text);background:var(--card);border:1px solid var(--border);border-radius:14px;padding:12px 14px">
    <span style="display:flex;align-items:center;gap:10px">
      <span style="font-size:30px;line-height:1">${cur.icon || '🌡️'}</span>
      <span><span style="font-size:24px;font-weight:800">${cur.temp}°</span>
        <span style="color:var(--muted);font-size:13px;margin-left:6px">${escapeText(w.city || '')}</span></span>
    </span>
    <span style="font-size:13.5px;color:var(--muted)">${escapeText(cur.text || '')}${range ? ' ' + range : ''}${rain}</span>
    <span style="flex:1"></span>
    <span style="display:flex;gap:12px;font-size:12.5px;color:var(--muted);flex-wrap:wrap">${next3}</span>
    <span style="font-size:12.5px;color:var(--primary);font-weight:700">详情 →</span>
  </a>`;
}
