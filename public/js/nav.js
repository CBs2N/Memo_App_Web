/* 移动端侧边栏抽屉（需求 #20）
 *
 * 为什么做成一个自包含文件：站内有十几个页面，每页的头部结构还不一样
 * （主页是 <aside class="side">，其它页是 <header class="header">）。
 * 要在每页各改一遍 HTML + CSS，改动面大到没法维护，而且以后加一个页面就会漏一个。
 * 这个文件自己建 DOM、自己注入样式，页面只需要在最后加一行 <script src="/js/nav.js">。
 *
 * 桌面端（>880px）什么都不做：那一档本来就是侧边栏常驻，抽屉是多余的。
 */
(function () {
  'use strict';

  // 宽度阈值必须和站内其它移动端断点一致（index.html 的 880px、style.css 的 720px）。
  // 取 880：正好接上主页那套"侧栏变顶栏"的切换点，不会出现两个都显示或都不显示的夹缝。
  const MOBILE = 880;

  // 和主页侧边栏同一份顺序。改这里的时候记得同步 index.html —— 但顺序和分组是稳定的，
  // 因为左边栏本来就是这个信息架构。
  const GROUPS = [
    { label: '学 习', items: [
      { href: '/ai.html', icon: '🤖', text: 'AI 助手' },
      { href: '/memo.html', icon: '📝', text: '备忘录' },
      { href: '/timetable.html', icon: '🗓️', text: '课程表' },
      { href: '/weather.html', icon: '🌤️', text: '天气' },
    ] },
    { label: '班 级', items: [
      { href: '/calendar.html', icon: '📅', text: '班级日历' },
      { href: '/duty.html', icon: '🧹', text: '值日表' },
      { href: '/funds.html', icon: '💴', text: '班费使用情况' },
      { href: '/vote.html', icon: '🗳️', text: '班级投票' },
      { href: '/activities.html', icon: '🎪', text: '活动接龙' },
      { href: '/messages.html', icon: '💬', text: '消息中心' },
    ] },
    { label: '更 多', items: [
      { href: '/me.html', icon: '👤', text: '我的' },
      { href: '/download.html', icon: '💻', text: '桌面版下载' },
      { href: '/guide.html', icon: '📖', text: '平台介绍 / 使用说明' },
      { href: '/changelog.html', icon: '📜', text: '更新日志' },
      { href: '/support.html', icon: '🛟', text: '技术支持' },
    ] },
  ];

  // 当前页高亮：用路径最后一段比对，查询串和 hash 都不参与
  function here() {
    const p = String(location.pathname || '/');
    return p === '/' ? '/index.html' : p;
  }

  const CSS = `
  .nav-burger{display:none;align-items:center;justify-content:center;width:38px;height:38px;
    border:1px solid var(--border);background:var(--card);color:var(--text);border-radius:11px;
    font-size:17px;line-height:1;cursor:pointer;padding:0;flex:0 0 auto;font-family:inherit}
  .nav-burger:active{transform:scale(.94)}
  .nav-scrim{position:fixed;inset:0;background:rgba(23,30,46,.42);z-index:98;
    opacity:0;pointer-events:none;transition:opacity .2s ease}
  .nav-drawer{position:fixed;top:0;left:0;bottom:0;width:min(280px,84vw);z-index:99;
    background:var(--card);border-right:1px solid var(--border);
    transform:translateX(-102%);transition:transform .24s cubic-bezier(.4,0,.2,1);
    display:flex;flex-direction:column;overflow-y:auto;
    padding:16px 12px calc(16px + env(safe-area-inset-bottom,0px));
    box-shadow:6px 0 30px rgba(23,30,46,.18)}
  html[data-theme="dark"] .nav-scrim{background:rgba(0,0,0,.55)}
  body.nav-open .nav-scrim{opacity:1;pointer-events:auto}
  body.nav-open .nav-drawer{transform:translateX(0)}
  /* 抽屉开着时锁住页面滚动：否则手指在抽屉上滑动会把背后的页面带着滚 */
  body.nav-open{overflow:hidden}
  .nav-drawer .nd-head{display:flex;align-items:center;gap:10px;padding:2px 6px 12px;
    border-bottom:1px solid var(--border);margin-bottom:10px}
  .nav-drawer .nd-head .logo{font-size:24px;line-height:1}
  .nav-drawer .nd-head .name{font-size:16px;font-weight:900;letter-spacing:1px}
  .nav-drawer .nd-head .sub{font-size:10.5px;color:var(--muted);letter-spacing:2px}
  .nav-drawer .nd-x{margin-left:auto;width:30px;height:30px;border:none;border-radius:50%;
    background:rgba(127,140,170,.12);color:var(--muted);font-size:18px;line-height:1;cursor:pointer;flex:0 0 auto}
  .nav-drawer .nd-label{font-size:11px;color:var(--muted);font-weight:700;letter-spacing:3px;padding:12px 10px 5px}
  .nav-drawer a.nd-link{display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:12px;
    font-size:14px;font-weight:600;color:var(--text);text-decoration:none;position:relative}
  .nav-drawer a.nd-link .ico{font-size:17px;width:22px;text-align:center;flex:0 0 auto}
  .nav-drawer a.nd-link.on{background:var(--primary-soft);color:var(--primary-deep)}
  .nav-drawer a.nd-link.danger{color:var(--danger)}
  .nav-drawer .nd-dot{width:8px;height:8px;border-radius:50%;background:var(--danger);margin-left:auto;flex:0 0 auto}
  .nav-drawer .nd-foot{margin-top:auto;padding-top:14px;border-top:1px solid var(--border);
    display:flex;flex-direction:column;gap:8px}
  .nav-drawer .nd-foot .user-chip{justify-content:center;width:100%}
  .nav-drawer .nd-foot .btn{width:100%}

  /* 只在移动端出场 */
  @media (max-width:${MOBILE}px){
    .nav-burger{display:inline-flex}
    /* 这一档里页面自己那套横向导航/侧栏让位给抽屉 —— 否则同一屏出现两套导航，
       既占地方又让人不知道该点哪个 */
    .side{display:none !important}
    .side-nav{display:none !important}
  }
  @media (min-width:${MOBILE + 1}px){
    .nav-drawer,.nav-scrim{display:none !important}
  }
  `;

  function injectCss() {
    if (document.getElementById('navDrawerCss')) return;
    const s = document.createElement('style');
    s.id = 'navDrawerCss';
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  function buildDrawer() {
    const scrim = document.createElement('div');
    scrim.className = 'nav-scrim';
    scrim.id = 'navScrim';

    const drawer = document.createElement('nav');
    drawer.className = 'nav-drawer';
    drawer.id = 'navDrawer';
    drawer.setAttribute('aria-label', '站点导航');

    const cur = here();
    let html = '<div class="nd-head"><div class="logo">📝</div>'
      + '<div><div class="name">高一（11）班</div><div class="sub">班级在线平台</div></div>'
      + '<button class="nd-x" id="navClose" aria-label="关闭菜单">×</button></div>';

    for (const g of GROUPS) {
      html += '<div class="nd-label">' + g.label + '</div>';
      for (const it of g.items) {
        const on = it.href === cur ? ' on' : '';
        // 消息中心带未读小红点：和主页侧栏的 #dmDot 一样，靠 body 上的属性控制显隐，
        // 免得到处去查接口（common.js 里已经有人在查了）
        const dot = it.href === '/messages.html' ? '<span class="nd-dot" id="ndDmDot" hidden></span>' : '';
        html += '<a class="nd-link' + on + '" href="' + it.href + '">'
          + '<span class="ico">' + it.icon + '</span>' + it.text + dot + '</a>';
      }
    }
    // 后台入口：只有管理员及以上才有，和主页侧栏一致（用 body 上的标记控制，
    // 由本文件下面的 syncAuth 决定显不显示）
    html += '<a class="nd-link danger" href="/admin.html" id="ndAdmin" hidden><span class="ico">🛠️</span>后台管理</a>';
    html += '<div class="nd-foot" id="ndFoot"></div>';

    drawer.innerHTML = html;
    document.body.appendChild(scrim);
    document.body.appendChild(drawer);
    return drawer;
  }

  function open() { document.body.classList.add('nav-open'); document.body.style.overflow = 'hidden'; }
  function close() {
    document.body.classList.remove('nav-open');
    document.body.style.overflow = '';
  }
  const isOpen = () => document.body.classList.contains('nav-open');

  /* 汉堡按钮插在哪：优先塞进页面自己的头部（.header），这样它跟标题在同一行、
   * 不会悬在内容上挡住东西。找不到 .header 就固定在左上角兜底。 */
  function placeBurger() {
    const btn = document.createElement('button');
    btn.className = 'nav-burger';
    btn.id = 'navBurger';
    btn.type = 'button';
    btn.setAttribute('aria-label', '打开菜单');
    btn.setAttribute('aria-expanded', 'false');
    btn.textContent = '☰';

    const header = document.querySelector('.header');
    if (header) {
      // 放在最前面：左上角是所有人找菜单的固定位置
      header.insertBefore(btn, header.firstChild);
      // sticky 头部本身有 z-index，别让它盖住抽屉
      if (getComputedStyle(header).position === 'sticky') header.style.zIndex = '5';
    } else {
      btn.style.cssText = 'position:fixed;top:12px;left:12px;z-index:97';
      document.body.appendChild(btn);
    }
    return btn;
  }

  // 登录态：抽屉里也要有"我是谁 / 登出"，不然进了抽屉就没法退出了
  async function syncAuth() {
    let user = null;
    try { user = (await fetch('/api/me', { credentials: 'same-origin' }).then(r => r.json())).user; } catch (_) {}
    const foot = document.getElementById('ndFoot');
    const admin = document.getElementById('ndAdmin');
    if (admin && user) admin.hidden = (user.roleLevel || 0) < 1;
    if (!foot) return;
    if (!user) {
      foot.innerHTML = '<a class="btn btn-primary" href="/login.html">登录</a>';
      return;
    }
    const name = user.nickname || user.displayName || user.username || '';
    foot.innerHTML = '<span class="user-chip"></span><button class="btn-ghost btn" id="ndOut">登出</button>';
    // 用 textContent 填名字：它来自用户输入，不能拼进 HTML
    foot.querySelector('.user-chip').textContent = name;
    foot.querySelector('#ndOut').onclick = async () => {
      try { await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' }); } catch (_) {}
      location.reload();
    };
  }

  function init() {
    // 登录页不装抽屉：那里还没登录，菜单点进去也全是登录墙
    if (/\/login\.html$/.test(location.pathname)) return;
    injectCss();
    buildDrawer();
    const burger = placeBurger();

    burger.onclick = (e) => { e.preventDefault(); isOpen() ? close() : open(); burger.setAttribute('aria-expanded', String(isOpen())); };
    document.getElementById('navClose').onclick = close;
    document.getElementById('navScrim').onclick = close;   // 点空白区域关闭
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && isOpen()) close(); });
    // 转屏 / 拉宽窗口后如果已经切回桌面档，把状态清干净，
    // 否则 body 上的 overflow:hidden 会残留，桌面端页面就滚不动了
    window.addEventListener('resize', () => { if (window.innerWidth > MOBILE && isOpen()) close(); });

    syncAuth();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
