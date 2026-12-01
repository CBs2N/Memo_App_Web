// 公共工具：API、提示、日期、学科图标、主题切换
const App = {
  VERSION: 'v2.37', // 与后端 config.VERSION 保持一致
  WEEK: ['日', '一', '二', '三', '四', '五', '六'],
};

// 各学科图标与主题色
const SUBJECT_META = {
  '语文': { icon: '📖' }, '数学': { icon: '📐' }, '英语': { icon: '🔤' },
  '物理': { icon: '⚛️' }, '化学': { icon: '🧪' }, '生物': { icon: '🧬' },
  '地理': { icon: '🌍' }, '政治': { icon: '⚖️' }, '历史': { icon: '🏛️' },
  '艺术': { icon: '🎨' }, '信息': { icon: '💻' }, '心理': { icon: '🧠' },
};
function subjectIcon(name) { return (SUBJECT_META[name] || {}).icon || '📌'; }

async function api(url, opts = {}) {
  const res = await fetch(url, {
    ...opts,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  let data = null;
  try { data = await res.json(); } catch (_) {}
  if (!res.ok) {
    if (res.status === 401 && data && data.needLogin) {
      /* 没登录：弹出登录框，并返回一个**永不 resolve** 的 promise。
       * 为什么不是直接 throw：页面初始化时每个页面都会去拉数据（app.js 的 init 等），
       * 抛出去就变成一串没人处理的 Promise 报错刷满控制台，而真正的原因只是"还没登录"。
       * 这些调用链本来也没法继续 —— 数据拿不到，页面不该往下渲染。
       * 登录成功后是 location.reload() 整页重来，所以这个挂起的 promise 不会真的泄漏。 */
      showLoginGate();
      return new Promise(() => {});
    }
    throw new Error((data && data.error) || ('请求失败 (' + res.status + ')'));
  }
  return data;
}

/* ================= 强制登录 =================
 * 真正的门禁在服务端（未登录访问 /api/* 一律 401），所以没登录时页面拿不到任何数据，
 * 就是一片空白。这里盖一层盖满屏幕的登录框，把"必须先登录"直接摆出来。
 * 注意分工：服务端那道拦得住人，这一层只是把结果讲清楚 —— 就算有人删掉这段 JS，
 * 接口照样 401，数据一样拿不到。 */
let loginGateShown = false;
function showLoginGate(reason) {
  if (loginGateShown) return;
  if (location.pathname === '/login.html') return;   // 登录页本身就是登录界面
  loginGateShown = true;
  const el = document.createElement('div');
  el.id = 'loginGate';
  // 样式写死在行内：万一浏览器还缓存着旧版 style.css，这层遮罩也得能盖住页面
  el.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:var(--bg,#f4f6fb);'
    + 'display:flex;align-items:center;justify-content:center;padding:20px;overflow:auto';
  el.innerHTML =
    '<div style="width:100%;max-width:360px;background:var(--card,#fff);border:1px solid var(--border,#e3e7f0);'
    + 'border-radius:16px;padding:26px 24px;box-shadow:0 18px 60px rgba(20,30,60,.18)">'
    + '<div style="font-size:20px;font-weight:800;margin-bottom:4px">请先登录</div>'
    + '<div style="font-size:13px;color:var(--muted,#7a869a);margin-bottom:18px">'
    + escapeText(reason || '本班平台的内容仅对已登录的同学开放') + '</div>'
    + '<input id="gateUser" autocomplete="username" placeholder="账号" '
    + 'style="width:100%;box-sizing:border-box;padding:11px 13px;border-radius:10px;border:1px solid var(--border,#e3e7f0);'
    + 'font-size:15px;margin-bottom:10px;font-family:inherit;background:var(--bg,#fff);color:inherit">'
    + '<input id="gatePass" type="password" autocomplete="current-password" placeholder="密码" '
    + 'style="width:100%;box-sizing:border-box;padding:11px 13px;border-radius:10px;border:1px solid var(--border,#e3e7f0);'
    + 'font-size:15px;margin-bottom:14px;font-family:inherit;background:var(--bg,#fff);color:inherit">'
    + '<div id="gateMsg" style="font-size:13px;color:#d9534f;min-height:18px;margin-bottom:8px"></div>'
    + '<button id="gateBtn" style="width:100%;padding:12px;border:none;border-radius:10px;background:#5b7cfa;color:#fff;'
    + 'font-size:15px;font-weight:700;cursor:pointer;font-family:inherit">登录</button>'
    + '<div style="font-size:12px;color:var(--muted,#7a869a);margin-top:14px;text-align:center">'
    + '忘记密码？找电教委员重置</div>'
    + '</div>';
  document.body.appendChild(el);

  const userEl = el.querySelector('#gateUser');
  const passEl = el.querySelector('#gatePass');
  const msgEl = el.querySelector('#gateMsg');
  const btn = el.querySelector('#gateBtn');
  async function submit() {
    const username = userEl.value.trim();
    const password = passEl.value;
    if (!username || !password) { msgEl.textContent = '请输入账号和密码'; return; }
    btn.disabled = true; btn.textContent = '登录中…'; msgEl.textContent = '';
    try {
      const r = await fetch('/api/login', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const j = await r.json().catch(() => null);
      if (!r.ok) { msgEl.textContent = (j && j.error) || '登录失败'; btn.disabled = false; btn.textContent = '登录'; return; }
      // 首次登录要先选职位、改密码，那套流程在登录页上，交回给它
      if (j && j.firstLogin) { location.href = '/login.html'; return; }
      location.reload();   // 重新加载当前页，这次带着会话
    } catch (e) {
      msgEl.textContent = '网络异常，请重试';
      btn.disabled = false; btn.textContent = '登录';
    }
  }
  btn.onclick = submit;
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  setTimeout(() => { try { userEl.focus(); } catch (_) {} }, 30);
}
// 页面加载时确认一次登录态（覆盖那些不发接口请求的页面，比如说明页）
async function gateCheck() {
  if (location.pathname === '/login.html') return;
  try {
    const r = await fetch('/api/me', { credentials: 'same-origin' });
    const j = await r.json();
    if (j && j.user) return;               // 已登录，正常显示
  } catch (_) { /* 网络异常时不弹登录框，免得离线时满屏登录界面 */ return; }
  showLoginGate();
}

/* ================= 设备识别（留言墙显示"用什么设备发的"） =================
 * 浏览器能给的有限，先说清楚边界：
 *   · **Windows 的具体版本（24H2 / 25H2）浏览器拿不到**。UA-CH 的 platformVersion
 *     在 Win10 是 1~10、Win11 一律 13，跟 25H2 没关系；UA 串里也永远是 "Windows NT 10.0"。
 *     所以网页端最准只能到"Windows 11"。桌面客户端能读系统 build（26200 = 25H2），
 *     那边报得更细。
 *   · iPadOS 的 Safari 把自己伪装成 macOS，只能靠触摸点数认出来。
 * 结果存 sessionStorage：UA-CH 是异步查询，每个页面都问一遍没必要。
 * 这只是展示信息，识别错了没有任何后果，所以不追求绝对精确。 */
function detectBrowser(ua) {
  const pick = (re, name) => { const m = ua.match(re); return m ? name + ' ' + m[1].split('.')[0] : null; };
  // 顺序要紧：Edge、OPR 的 UA 里都含 Chrome，Chrome 里又含 Safari
  return pick(/Edg(?:e|A|iOS)?\/([\d.]+)/, 'Edge')
    || pick(/OPR\/([\d.]+)/, 'Opera')
    || pick(/MicroMessenger\/([\d.]+)/, '微信')
    || pick(/QQBrowser\/([\d.]+)/, 'QQ浏览器')
    || pick(/UCBrowser\/([\d.]+)/, 'UC浏览器')
    || pick(/HuaweiBrowser\/([\d.]+)/, '华为浏览器')
    || pick(/MiuiBrowser\/([\d.]+)/, '小米浏览器')
    || pick(/SamsungBrowser\/([\d.]+)/, '三星浏览器')
    || pick(/Firefox\/([\d.]+)/, 'Firefox')
    || pick(/CriOS\/([\d.]+)/, 'Chrome')
    || pick(/FxiOS\/([\d.]+)/, 'Firefox')
    || pick(/Chrome\/([\d.]+)/, 'Chrome')
    || pick(/Version\/([\d.]+).*Safari/, 'Safari')
    || pick(/MSIE (\d+)/, 'IE')
    || (/\bSafari\//.test(ua) ? 'Safari' : '未知浏览器');
}
function detectOS(ua) {
  const iPad = /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  if (iPad) {
    // Safari 从 iOS 16 起版本号和系统版本号一致，可以拿来当系统版本
    const v = ua.match(/Version\/(\d+)[._](\d+)/);
    return v ? 'iPadOS ' + v[1] + (v[2] === '0' ? '' : '.' + v[2]) : 'iPadOS';
  }
  if (/iPhone|iPod/.test(ua)) {
    const m = ua.match(/OS (\d+)[._](\d+)/);
    return m ? 'iOS ' + m[1] + '.' + m[2] : 'iOS';
  }
  if (/Android/.test(ua)) {
    const m = ua.match(/Android (\d+(?:\.\d+)?)/);
    return m ? 'Android ' + m[1] : 'Android';
  }
  if (/Windows NT 10\.0/.test(ua)) return 'Windows 10/11';   // 具体版本只有客户端知道
  if (/Windows NT 6\.3/.test(ua)) return 'Windows 8.1';
  if (/Windows NT 6\.1/.test(ua)) return 'Windows 7';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Mac OS X|Macintosh/.test(ua)) {
    const m = ua.match(/Mac OS X (\d+)[._](\d+)/);
    // 10_15 是苹果从 Big Sur 起冻结的假版本号，真版本只有 UA-CH 里有
    return (m && m[1] !== '10') ? 'macOS ' + m[1] + '.' + m[2] : 'macOS';
  }
  if (/CrOS/.test(ua)) return 'ChromeOS';
  if (/Linux/.test(ua)) return 'Linux';
  return '未知系统';
}
async function detectDevice() {
  try {
    const c = sessionStorage.getItem('cb2n-device');
    if (c) return JSON.parse(c);
  } catch (_) {}
  /* 在桌面客户端里：系统版本和浏览器都交给客户端报。
   * 客户端读得到真正的 Windows 版本号（build 26200 = 25H2），网页读不到；
   * 而且客户端里跑的是内置浏览器，报 "Chrome 141" 对同学没有任何意义，
   * 报"班级平台客户端"才说得通。 */
  try {
    const bridge = window.memoDesktop;
    if (bridge && bridge.isDesktop && typeof bridge.getDeviceInfo === 'function') {
      const info = await bridge.getDeviceInfo();
      const d = { os: String(info.os || '未知系统'), browser: String(info.client || '班级平台客户端') };
      try { sessionStorage.setItem('cb2n-device', JSON.stringify(d)); } catch (_) {}
      return d;
    }
  } catch (_) { /* 拿不到就按普通网页处理 */ }

  const ua = navigator.userAgent || '';
  const d = { os: detectOS(ua), browser: detectBrowser(ua) };
  // Chromium 系的 UA-CH 能给出更准的平台版本（Win11 判得出来、Android 版本更可靠）
  try {
    const uad = navigator.userAgentData;
    if (uad && typeof uad.getHighEntropyValues === 'function') {
      const hv = await uad.getHighEntropyValues(['platformVersion']);
      const pv = String(hv.platformVersion || '');
      const major = parseInt(pv.split('.')[0], 10);
      const plat = uad.platform || '';
      if (plat === 'Windows' && major > 0) {
        // platformVersion：0 = Win7/8，1~10 = Win10，13 及以上 = Win11（微软官方口径）
        d.os = major >= 13 ? 'Windows 11' : 'Windows 10';
      } else if (plat === 'macOS' && major > 0) {
        d.os = 'macOS ' + major;
      } else if (plat === 'Android' && major > 0) {
        d.os = 'Android ' + major;
      } else if (plat === 'Chrome OS') {
        d.os = 'ChromeOS';
      }
    }
  } catch (_) {}
  try { sessionStorage.setItem('cb2n-device', JSON.stringify(d)); } catch (_) {}
  return d;
}

window.addEventListener('DOMContentLoaded', () => { gateCheck(); wechatHint(); });

/* ================= 微信内置浏览器提示 =================
 * 微信里点开链接走的是它自己的浏览器（安卓是 X5 内核、iOS 是套壳 Safari），
 * 有几个硬伤，而且都不是我们能在网页端绕过去的：
 *   · 收不到系统通知 —— 新公告/悄悄话只能等你主动打开才看得到
 *   · 「添加到主屏幕」用不了 —— 手机端最省事的用法直接没了
 *   · 下载附件经常失败（安卓尤其明显），而且下载完不好找
 *   · 部分机型上长按/复制/输入法行为异常
 * 所以这里只做**推荐**，不做拦路虎：有些人就是在微信里点开的，硬拦反而进不来。
 * 横幅可以关掉，关过一次就一整天不再出现（存在 localStorage）。
 * Edge 在安卓上普及率高、Safari 是 iOS 自带，所以推荐这两个。 */
function isWeChatBrowser() {
  return /MicroMessenger/i.test(navigator.userAgent || '');
}
function isIOS() {
  const ua = navigator.userAgent || '';
  // iPadOS 会把自己伪装成 macOS，靠触摸点数认出来（这是站内已经用过的手法）
  if (/iPad|iPhone|iPod/.test(ua)) return true;
  return /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
}
function wechatHint() {
  if (!isWeChatBrowser()) return;
  let dismissed = 0;
  try { dismissed = Number(localStorage.getItem('cb2n-wx-hint') || 0) || 0; } catch (_) {}
  // 关过就一整天不再打扰：这条提示不是错误，不需要每次进来都顶在头上
  if (dismissed && Date.now() - dismissed < 24 * 3600 * 1000) return;

  const steps = isIOS()
    ? ['点右下角的「···」', '选「在 Safari 中打开」']
    : ['点右上角的「···」', '选「在浏览器打开」', '在弹出的列表里选 Edge（没有的话先装一个）'];

  const el = document.createElement('div');
  el.id = 'wxHint';
  el.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:9990;padding:14px 16px calc(14px + env(safe-area-inset-bottom,0px));'
    + 'background:#1f2733;color:#fff;font-size:13.5px;line-height:1.7;box-shadow:0 -8px 30px rgba(0,0,0,.3)';
  // 步骤文字是我们自己的固定文案，但照样用 textContent 逐个塞，不拼 HTML
  el.innerHTML = '<div style="display:flex;gap:10px;align-items:flex-start;max-width:640px;margin:0 auto">'
    + '<div style="font-size:20px;line-height:1.2">🌐</div>'
    + '<div style="flex:1;min-width:0">'
    + '<div style="font-weight:800;margin-bottom:4px">建议用 Edge 或 Safari 打开</div>'
    + '<div style="color:#c9d1d9">微信内置的浏览器收不到系统通知，「添加到主屏幕」也用不了，下载附件还容易失败。</div>'
    + '<ol class="wx-steps" style="margin:6px 0 0;padding-left:20px;color:#e8ecf6"></ol>'
    + '</div>'
    + '<button id="wxHintX" style="flex:0 0 auto;background:rgba(255,255,255,.14);border:none;color:#fff;width:26px;height:26px;border-radius:50%;font-size:15px;line-height:1;cursor:pointer">×</button>'
    + '</div>';
  document.body.appendChild(el);
  const ol = el.querySelector('.wx-steps');
  for (const s of steps) {
    const li = document.createElement('li');
    li.textContent = s;
    ol.appendChild(li);
  }
  const close = () => {
    try { localStorage.setItem('cb2n-wx-hint', String(Date.now())); } catch (_) {}
    el.remove();
  };
  el.querySelector('#wxHintX').onclick = close;
}

function toast(msg, ms = 2400, type = '') {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.style.cssText = 'position:fixed;top:18px;left:50%;transform:translateX(-50%);background:#1f2733;color:#fff;padding:11px 24px;border-radius:30px;z-index:9999;font-size:14px;font-weight:600;box-shadow:0 8px 30px rgba(0,0,0,.25);transition:opacity .25s,transform .25s;pointer-events:none';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.style.opacity = '1';
  el.style.transform = 'translateX(-50%) translateY(0)';
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.style.opacity = '0'; el.style.transform = 'translateX(-50%) translateY(-8px)'; }, ms);
}

/* 图片灯箱：点缩略图在当前页放大看，不再另开标签页。
 *
 * 为什么不用 target="_blank"：手机上开新标签页会把原来的页面挤到后台，
 * 看完还得手动切回来；桌面上则留下一堆标签页。一个浮层就能解决，还能按 Esc 关。
 * 附件里的"文件"（非图片）走的是另一条路 —— 加 download 属性直接下载，同样不开新页。 */
function showImage(url, name) {
  let box = document.getElementById('imgLightbox');
  if (!box) {
    box = document.createElement('div');
    box.id = 'imgLightbox';
    box.style.cssText = 'position:fixed;inset:0;z-index:9998;background:rgba(15,20,32,.86);'
      + 'display:flex;align-items:center;justify-content:center;padding:24px;cursor:zoom-out;'
      + 'opacity:0;transition:opacity .18s ease';
    box.innerHTML = '<div style="max-width:100%;max-height:100%;display:flex;flex-direction:column;'
      + 'align-items:center;gap:10px">'
      + '<img alt="" style="max-width:100%;max-height:calc(100vh - 120px);border-radius:10px;'
      + 'box-shadow:0 20px 60px rgba(0,0,0,.5);background:#fff">'
      + '<div class="img-lb-name" style="color:#e8ecf6;font-size:13px;text-align:center;'
      + 'word-break:break-all;max-width:80vw"></div>'
      + '<div style="color:#9aa5ba;font-size:12px">点任意处或按 Esc 关闭</div></div>';
    document.body.appendChild(box);
    const close = () => { box.style.opacity = '0'; setTimeout(() => { box.hidden = true; }, 180); };
    box.onclick = close;
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !box.hidden) close(); });
    box._close = close;
  }
  const img = box.querySelector('img');
  // 用 src / textContent 而不是拼 HTML：url 和 name 都可能带引号或尖括号
  img.src = url;
  img.alt = name || '';
  box.querySelector('.img-lb-name').textContent = name || '';
  box.hidden = false;
  // 先显示再加透明度，否则 transition 不会触发（元素上一步还是 hidden）
  requestAnimationFrame(() => { box.style.opacity = '1'; });
}

// '2026-09-03' -> '2026年9月3日'
function fmtCnDate(dateStr) {
  const d = new Date(dateStr + 'T00:00:00');
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 周${App.WEEK[d.getDay()]}`;
}

function escapeText(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ================= 深色模式 =================
function getTheme() { return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'; }
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem('cb2n-theme', t); } catch (_) {}
  const b = document.getElementById('themeToggle');
  if (b) { b.textContent = t === 'dark' ? '☀️' : '🌙'; b.title = t === 'dark' ? '切换到浅色模式' : '切换到深色模式'; }
}
function ensureThemeUI() {
  let b = document.getElementById('themeToggle');
  if (!b) {
    b = document.createElement('button');
    b.id = 'themeToggle';
    b.className = 'theme-toggle';
    document.body.appendChild(b);
    b.onclick = () => setTheme(getTheme() === 'dark' ? 'light' : 'dark');
  }
  setTheme(getTheme());
}
// 页面加载早期调用（在 body 出现前可用 documentElement）
(function initThemeEarly() {
  try {
    if (localStorage.getItem('cb2n-theme') === 'dark') document.documentElement.dataset.theme = 'dark';
  } catch (_) {}
})();

// 注册 Service Worker（PWA：手机可"添加到主屏幕"当 App 用；仅 https/localhost 生效）
(function registerSW() {
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname))) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
  }
})();

/* WebSocket 实时同步：断线自动重连
 *
 * v2.35 新增：重连成功后会调 onReconnect。
 * 断线期间服务端发的事件是收不到的（比如别人发的留言），
 * 光靠重连"等下一次广播"会出现"新留言不显示"——
 * 所以重连后要主动补拉一次数据。onReconnect 可选，老调用方不受影响。 */
function connectSync(onMessage, onReconnect) {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  let ws, timer, everConnected = false;
  function open() {
    try { ws = new WebSocket(`${proto}//${location.host}/ws`); }
    catch (_) { timer = setTimeout(open, 4000); return; }
    ws.onopen = () => {
      // 只有"曾经连上过、后来断了"才补拉：首次连接时页面本来就会拉一次
      if (everConnected && typeof onReconnect === 'function') {
        try { onReconnect(); } catch (_) {}
      }
      everConnected = true;
    };
    ws.onmessage = (e) => { try { onMessage(JSON.parse(e.data)); } catch (_) {} };
    ws.onclose = () => { timer = setTimeout(open, 3000); };
    ws.onerror = () => { try { ws.close(); } catch (_) {} };
  }
  open();
}

/* ================= 正文里的链接渲染（推歌 / 图片） =================
 * 服务端已经把链接识别好并拼好了嵌入地址（见 server.js 的 parseLinks），
 * 前端只管显示 —— **不在这里拼任何 URL**。拼接只在一个地方做，好审。
 * 嵌入的 iframe 地址一定是服务端从白名单平台 + 纯数字/字母 ID 拼出来的，
 * 不存在"把用户填的网址直接塞进 iframe"这种事。 */
function linkIcon(l) {
  return { netease: '🎵', qqmusic: '🎵', bilibili: '📺' }[l.platform] || '🔗';
}
function renderLinks(links) {
  if (!Array.isArray(links) || !links.length) return '';
  return links.map(l => {
    if (l.kind === 'audio' || l.kind === 'video') {
      return '<div class="link-card">'
        + '<div class="link-card-head">' + linkIcon(l) + ' ' + escapeText(l.name)
        + ' <a href="' + escapeText(l.href) + '" target="_blank" rel="noopener noreferrer">在 App 里打开 ↗</a></div>'
        + '<iframe class="link-embed" src="' + escapeText(l.embed) + '" loading="lazy" '
        + 'allow="autoplay; encrypted-media" referrerpolicy="no-referrer" '
        + 'frameborder="0" scrolling="no"></iframe></div>';
    }
    if (l.kind === 'image') {
      // referrerpolicy：别把我们的地址带给图床；lazy：图多时省流量
      return '<a class="link-img" href="' + escapeText(l.url) + '" target="_blank" rel="noopener noreferrer">'
        + '<img src="' + escapeText(l.url) + '" loading="lazy" referrerpolicy="no-referrer" '
        + 'alt="图片" onerror="this.parentNode.classList.add(\'bad\');this.remove()"></a>';
    }
    return '<a class="link-plain" href="' + escapeText(l.url) + '" target="_blank" rel="noopener noreferrer">'
      + '🔗 ' + escapeText(l.url) + '</a>';
  }).join('');
}

function roleText(level) {
  return level === 2 ? '超级管理员' : level === 1 ? '管理员' : level === 0 ? '普通用户' : '未设置';
}

// 职位专项权限点判断（与 roleText 的等级判断互补）：管理员及以上恒通过，否则看 perms
function hasPerm(user, perm) {
  return !!user && (((user.roleLevel || 0) >= 1) || (user.perms || []).includes(perm));
}

/* ================= 未读悄悄话小红点（全站通用） =================
 * 以前只有主页侧栏的 #dmDot 会亮（逻辑写在 home.js 里），抽屉导航里的 #ndDmDot
 * 渲染出来却从来没人点亮它 —— 同学在别的页面根本看不出"有人给你发了悄悄话"。
 * 这里统一收口，凡是有这些标记的元素都会跟着未读数显隐：
 *   · #dmDot         主页侧栏
 *   · #ndDmDot       抽屉导航（nav.js 后渲染，用 MutationObserver 补）
 *   · [data-dm-dot]  以后新加的入口，挂个属性就能用
 *
 * 用裸 fetch 而不是 api()：api() 在未登录时会弹登录框并返回一个永不 resolve 的
 * promise —— 让一个后台轮询去触发登录框不合适（登录页也会加载本文件）。 */
(function dmUnreadBadge() {
  let unread = 0;
  let busy = false;
  let queued = false;

  function apply() {
    const els = document.querySelectorAll('#dmDot, #ndDmDot, [data-dm-dot]');
    for (const el of els) {
      el.hidden = !unread;
      el.title = unread ? unread + ' 条未读悄悄话' : '';
      if (unread) el.dataset.n = String(unread); else delete el.dataset.n;
    }
  }

  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      const r = await fetch('/api/messages/unread', { credentials: 'same-origin' });
      if (!r.ok) return;          // 没登录 / 服务端出错：保持现状，不弹任何东西
      const j = await r.json();
      unread = Number(j && j.unread) || 0;
      apply();
    } catch (_) {
      // 断网：保持上一次的显示，别把红点闪没
    } finally {
      busy = false;
    }
  }

  /* 抽屉是 nav.js 动态建的，节点出现得比本文件晚；盯着 body，
   * 有新节点就补一次（合并到一次宏任务里，别让高频 DOM 更新把这里刷爆）。 */
  const mo = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    setTimeout(() => { queued = false; apply(); }, 50);
  });

  // 页面收到 WebSocket 推送（有人发了悄悄话）时想立刻刷新红点，调这个
  window.memoRefreshUnread = refresh;

  function start() {
    try { mo.observe(document.body, { childList: true, subtree: true }); } catch (_) {}
    apply();
    refresh();
    setInterval(refresh, 30000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
