// 高一(11)班 在线备忘录 — 主服务（Express + WebSocket，纯 JS 存储）
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const { WebSocketServer } = require('ws');

const config = require('./config');
const store = require('./store');
const auth = require('./auth');
// 课表展示规则（与网页共用同一份：public/js/timetable-rules.js）
const ttRules = require('./public/js/timetable-rules.js');
const memo = require('./memo');
const swaps = require('./swaps');
const accounts = require('./accounts');
const { SUBJECTS, POSITIONS, POSITION_ORDER, CONFIGURABLE_POSITIONS } = require('./positions');

const app = express();
/* 安全响应头。都不影响功能，纯粹是"万一出事时少一个口子"：
 *   · nosniff            —— 别让浏览器去猜类型（附件里塞个 .js 就能被当成脚本执行）
 *   · SAMEORIGIN         —— 不允许别的站把我们嵌进 iframe（防点击劫持）
 *   · no-referrer        —— 跳到外部链接时别把地址带过去（地址里有 Host，不算敏感，但没必要给）
 *   · Permissions-Policy —— 明确关掉摄像头/麦克风/定位（这站一个都不用）
 * 不设 CSP：页面有内联脚本和内联样式，上 CSP 得先做一轮改造，收益不划算。 */
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'SAMEORIGIN');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});
app.use(express.json({ limit: '12mb' })); // 附件已改为 multer 直传；此上限保留兼容旧版页面的 base64 上传（灰度期）
app.use(cookieParser());

/* ---------------- 客户端下载信息（存放位置在 static 之前，原因见下） ---------------- */
const EMPTY_DL = {
  version: '', date: '', installerUrl: '', installerSize: '', installerCode: '',
  portableUrl: '', portableSize: '', portableCode: '', notes: '', updatedAt: '', updatedBy: '',
};
function downloadInfo() {
  const raw = store.getSettings().clientDownload;
  if (!raw || typeof raw !== 'object') return { ...EMPTY_DL };
  const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  return {
    version: str(raw.version, 32),
    date: str(raw.date, 10),
    installerUrl: str(raw.installerUrl, 500),
    installerSize: str(raw.installerSize, 24),
    // 网盘提取码：两个包各一个（多数网盘一次分享一个链接一个码），留空就不显示
    installerCode: str(raw.installerCode, 32),
    portableUrl: str(raw.portableUrl, 500),
    portableSize: str(raw.portableSize, 24),
    portableCode: str(raw.portableCode, 32),
    notes: str(raw.notes, 1000),
    updatedAt: str(raw.updatedAt, 40),
    updatedBy: str(raw.updatedBy, 40),
  };
}
const okUrl = v => !v || /^https?:\/\//i.test(v);
const okDate = v => !v || /^\d{4}-\d{2}-\d{2}$/.test(v);

/* 兼容旧客户端：1.1.1 及以前读的是 /downloads/latest.json 这个静态文件。
 * 安装包已改外链，public/downloads/ 不再随包发布，但旧客户端还在用这个地址。
 * 这条路由必须注册在 express.static **之前**：静态目录里如果残留着升级前的
 * latest.json，static 会先一步把它吐出去（内容是旧的 1.1.1），旧客户端就永远
 * 收不到更新提示。放在前面则无论残留与否都以设置里的实时数据为准。 */
app.get('/downloads/latest.json', (req, res) => {
  const i = downloadInfo();
  res.set('Cache-Control', 'no-cache');
  res.json({
    version: i.version,
    date: i.date,
    installer: i.installerUrl,
    portable: i.portableUrl,
    installerSize: i.installerSize,
    portableSize: i.portableSize,
    notes: i.notes ? i.notes.split('\n').map(s => s.trim()).filter(Boolean) : [],
  });
});

/* ---------------- 设备识别（留言墙显示"用什么设备发的"） ----------------
 * 浏览器能拿到的精度有上限，先讲清楚：
 *   · Windows 的**具体版本（24H2 / 25H2）浏览器拿不到**。UA-CH 的 platformVersion
 *     用的是 UniversalApiContract 号：Win10 是 1~10，Win11 一律 13，跟 25H2 无关。
 *     只有桌面客户端能读 os.release() 拿到 build（26200 就是 25H2），所以客户端会
 *     自己算好一个 device 串传上来，优先用它。
 *   · Safari 的 iPadOS 会伪装成 macOS（UA 里写的是 Intel Mac OS X），
 *     只能靠 maxTouchPoints 判断 —— 这也是客户端侧才能做的事。
 * 所以这里是**兜底**解析：客户端没传 device 时用它，保证任何情况下都有个值。
 * 识别错了没有安全后果（不做任何准入判断），所以不追求绝对精确。 */
function parseUA(ua) {
  const s = String(ua || '');
  let os = '未知系统', browser = '未知浏览器';

  // ---- 系统 ----
  if (/Windows NT 10\.0/.test(s)) os = 'Windows 10/11';   // UA 区分不了 10 和 11，交给客户端补
  else if (/Windows NT 6\.3/.test(s)) os = 'Windows 8.1';
  else if (/Windows NT 6\.1/.test(s)) os = 'Windows 7';
  else if (/Windows/.test(s)) os = 'Windows';
  else if (/iPhone|iPod/.test(s)) {
    const m = s.match(/OS (\d+)[._](\d+)/); os = m ? 'iOS ' + m[1] + '.' + m[2] : 'iOS';
  } else if (/iPad/.test(s)) {
    const m = s.match(/OS (\d+)[._](\d+)/); os = m ? 'iPadOS ' + m[1] + '.' + m[2] : 'iPadOS';
  } else if (/Android/.test(s)) {
    const m = s.match(/Android (\d+(?:\.\d+)?)/); os = m ? 'Android ' + m[1] : 'Android';
  } else if (/Mac OS X|Macintosh/.test(s)) {
    const m = s.match(/Mac OS X (\d+)[._](\d+)/);
    // 10_15 是苹果从 Big Sur 起冻结的假版本号，真版本只有 UA-CH 里有
    os = (m && m[1] !== '10') ? 'macOS ' + m[1] + '.' + m[2] : 'macOS';
  } else if (/CrOS/.test(s)) os = 'ChromeOS';
  else if (/Linux/.test(s)) os = 'Linux';

  // ---- 浏览器（顺序要紧：Edge、OPR 的 UA 里都含 Chrome，Chrome 里又含 Safari）----
  const pick = (re, name) => { const m = s.match(re); return m ? name + ' ' + m[1].split('.')[0] : null; };
  // 桌面客户端内置浏览器，UA 里带 Electron —— 先认出来，
  // 否则会显示成 "Chrome 141"，同学看到的是内置内核而不是"客户端"
  if (/\bElectron\//.test(s)) browser = '班级平台客户端';
  else browser = pick(/Edg(?:e|A|iOS)?\/([\d.]+)/, 'Edge')
    || pick(/OPR\/([\d.]+)/, 'Opera')
    || pick(/MicroMessenger\/([\d.]+)/, '微信')
    || pick(/QQBrowser\/([\d.]+)/, 'QQ浏览器')
    || pick(/UCBrowser\/([\d.]+)/, 'UC浏览器')
    || pick(/SamsungBrowser\/([\d.]+)/, '三星浏览器')
    || pick(/Firefox\/([\d.]+)/, 'Firefox')
    || pick(/CriOS\/([\d.]+)/, 'Chrome')
    || pick(/Chrome\/([\d.]+)/, 'Chrome')
    || pick(/Version\/([\d.]+).*Safari/, 'Safari')
    || pick(/MSIE (\d+)/, 'IE')
    || (/\bSafari\//.test(s) ? 'Safari' : null)
    || browser;
  return { os, browser };
}
/* 客户端传上来的设备串是**不可信输入**：只保留可见字符（码点 32 起、且不等于 127），
 * 免得有人塞换行或控制字节在留言墙里搞乱渲染。逐字符按码点过滤，
 * 不写正则也不写转义 —— 之前用正则字符组写这个，转义被当成了真实控制字节。 */
function cleanDevice(v) {
  let out = '';
  for (const ch of String(v == null ? '' : v)) {
    const code = ch.codePointAt(0);
    if (code >= 32 && code !== 127) out += ch;
  }
  return out.trim().slice(0, 48);
}
/* ---------------- 强制登录门禁 ----------------
 * 必须注册在 express.static **之前**，否则静态目录里的东西会先被吐出去。
 * 只拦 /api/：网页外壳本身不含任何数据（内容全靠 JS 调接口渲染），
 * 接口全拦住了页面就是空的 —— 前端再盖一层登录弹窗，用户看到的就是"必须登录"。
 * 用 401 而不是 302 跳登录页，是为了保住原始地址：登录完还停在原来那一页。
 *
 * 白名单几类必须放行：
 *   · 登录本身
 *   · /api/me —— 未登录时返回 {user:null} 而不是 401，客户端靠它判断登录态
 *   · /api/meta、/api/client-endpoint、/api/client-download —— 客户端**登录前**要检查
 *     更新、拿下载地址，拦了就没法自我升级，等于把自己锁死
 *   · 静态资源：登录页要用 css/js/图标；对其他页面同样放行 —— 里面没有班级数据 */
const PUBLIC_API = new Set([
  '/api/login', '/api/logout', '/api/me', '/api/meta',
  '/api/client-endpoint', '/api/client-download',
]);
const ASSET_EXT = /\.(css|js|mjs|png|jpe?g|gif|svg|ico|webp|woff2?|ttf|eot|map)$/i;
app.use((req, res, next) => {
  if (!req.path.startsWith('/api/')) return next();        // 页面与静态资源交给 static
  if (PUBLIC_API.has(req.path)) return next();
  if (ASSET_EXT.test(req.path)) return next();
  if (currentUser(req)) return next();
  // needLogin 让前端把"没登录"和"接口出错"分开：前者弹登录框，后者弹错误提示
  res.status(401).json({ error: '请先登录后再使用', needLogin: true });
});

/* 页面本身永远要重新校验（no-cache = 可以存，但每次都得问服务器）。
 * 页面里引用的 js/css 都带了 ?v=版本号（见 tools/stamp-assets.js），
 * 所以页面一更新，里面的资源 URL 就是全新的，浏览器必然重新下载 ——
 * 不用等同学手动 Ctrl+F5，也不用去改 Nginx 的 expires。 */
app.use((req, res, next) => {
  if (/\.html?$/i.test(req.path) || req.path === '/') res.set('Cache-Control', 'no-cache');
  next();
});

/* 悄悄话相关接口一律 no-store：这些响应里有聊天正文，
 * 浏览器、代理、桌面客户端的离线缓存都不许留一份。
 * （数据文件本身已经加密了，但缓存里躺着一份明文就等于加密白做） */
const NO_STORE_PATHS = [
  '/api/messages', '/api/messages/', '/api/admin/dm-reports',
  // 留言墙也关掉缓存：旧版浏览器/代理把 /api/wall 的 GET 缓存住时，
  // 新发的留言会因为命中缓存而"不显示"（明明 POST 成功了）。
  '/api/wall',
];
app.use((req, res, next) => {
  if (NO_STORE_PATHS.some(p => req.path === p || req.path.startsWith(p))) {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.set('Pragma', 'no-cache');
  }
  next();
});

app.use(express.static(path.join(__dirname, 'public')));

// 脱敏后的用户信息
function pubUser(u) {
  if (!u) return null;
  return {
    id: u.id, username: u.username, displayName: u.display_name,
    studentId: u.student_id, roleLevel: u.role_level,
    position: u.position, position2: u.position2 || '', firstLogin: !!u.first_login,
    gender: u.gender || '',
    nickname: u.nickname || '',
    nicknameWall: !!u.nicknameWall,
    nicknameDM: !!u.nicknameDM,
    // 生日只存「月-日」，没有年份（既够用来显示"今天谁生日"，也不会泄露年龄）
    birthday: u.birthday || '',
    // 个人签名 + 两个"给不给别人看"的开关（资料面板用；生日开关不影响生日当天的看板）
    signature: u.signature || '',
    showSignature: u.showSignature !== false,   // 默认显示：签名本来就是写给别人看的
    showBirthday: !!u.showBirthday,             // 默认隐藏：生日属于隐私，要看就得自己打开
    anonCode: u.anonCode || '',
    perms: userPerms(u),
  };
}

/* 请求是不是走的 https（Nginx 反代时靠 X-Forwarded-Proto）。
 * 只用来决定 cookie 要不要带 Secure —— 带错了在 http 下整个站点都登不上，所以宁可保守。 */
function isHttps(req) {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  return proto === 'https';
}

function currentUser(req) { return auth.getUserByToken(req.cookies.session); }

function requireUser(req, res, next) {
  const u = currentUser(req);
  if (!u) return res.status(401).json({ error: '未登录' });
  req.user = u; next();
}
function requireLevel(min) {
  return (req, res, next) => {
    const u = currentUser(req);
    if (!u) return res.status(401).json({ error: '未登录' });
    if ((u.role_level || 0) < min) return res.status(403).json({ error: '权限不足' });
    req.user = u; next();
  };
}
/* ---------------- 职位（一个人最多两个） ----------------
 * position 是主职位、position2 是第二职位（可空，首次登录选职位时选填，之后只有超管能改）。
 * **权限取并集**（用户定的规则）：
 *   · 等级（role_level）取两者中高的 —— 落库时就按 max 算好，读的地方不用再算；
 *   · 专项权限点（劳动委员的 duty）两边都算，见 userPerms；
 *   · "按职位判定"的功能（电教委员专属那几处）两边都认，见 hasPosition。
 * 判定一律走这几个 helper。以前是到处写 u.position === '电教委员'，加了第二职位后
 * 只要漏改一处，就会出现"挂着电教委员却进不去后台"这种特别难查的问题。 */
function positionList(u) {
  if (!u) return [];
  const out = [];
  if (u.position) out.push(u.position);
  if (u.position2 && u.position2 !== u.position) out.push(u.position2);
  return out;
}
function hasPosition(u, p) { return positionList(u).indexOf(p) >= 0; }
// 两个职位里最高的等级（也是落库时算 role_level 的算法）
function levelOfPositions(p1, p2) {
  const a = POSITIONS[p1], b = POSITIONS[p2];
  return Math.max((a && a.level) || 0, (b && b.level) || 0);
}
// 展示用的职位文案：主 · 副
function positionText(u) { return positionList(u).join(' · '); }

// 职位专项权限（权限点）：与等级无关，从职位定义实时推导，不落库。两个职位取并集
function userPerms(u) {
  const out = new Set();
  for (const p of positionList(u)) {
    const def = POSITIONS[p];
    if (def && Array.isArray(def.perms)) for (const x of def.perms) out.add(x);
  }
  return [...out];
}
function requirePerm(perm, minLevel) {
  return (req, res, next) => {
    const u = currentUser(req);
    if (!u) return res.status(401).json({ error: '未登录' });
    if ((u.role_level || 0) >= (minLevel || 0) || userPerms(u).includes(perm)) { req.user = u; return next(); }
    return res.status(403).json({ error: '权限不足' });
  };
}
// 电教委员专属功能（AI 管理、客户端下载配置等）；其他人（含班主任）一律拒绝。
// 按职位判定而非等级：电教委员可能是 level 1，班主任是 level 2，用等级拦不住。
function requireElecAdmin(feature) {
  const label = feature || '该功能';
  return (req, res, next) => {
    const u = currentUser(req);
    if (!u) return res.status(401).json({ error: '未登录' });
    if (!hasPosition(u, '电教委员')) return res.status(403).json({ error: `权限不足：${label}仅电教委员可访问` });
    req.user = u; next();
  };
}
/* ---------------- 职位名额（默认值 + 电教委员自定义覆盖） ----------------
 * 覆盖值存 settings.positionLimits，形如 { '数学课代表': 5 }，**只存被改过的职位**：
 * 没存过的走 positions.js 里的默认值，这样以后调默认值（例如课代表 2→3）依然对这些职位生效。
 * 所有校验和展示都必须走 effectiveLimits()，不要在两处各合并一遍（早晚会对不上）。 */
const POSITION_LIMIT_MIN = 1;    // 不允许 0/负数：现有代码全按"至少能进一个人"写的
const POSITION_LIMIT_MAX = 999;
// 解析前端传来的名额：只接受整数或纯数字字符串。坑：别用 [0-9] 以外的简写（\d 会被工具写成真实转义）
function parseLimitValue(v) {
  if (typeof v === 'number') return Number.isInteger(v) ? v : null;
  if (typeof v === 'string' && /^[0-9]+$/.test(v.trim())) return parseInt(v.trim(), 10);
  return null;
}
// 当前生效的"覆盖值"（已过滤脏数据）：只有合法且确实不同于默认值的项才留在这里
function limitOverrides() {
  const raw = store.getSettings().positionLimits;
  const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const out = {};
  for (const p of Object.keys(src)) {
    const def = POSITIONS[p];
    if (!def || def.limit === Infinity) continue;   // 不存在的职位 / 不限名额的职位：忽略
    const n = src[p];
    // 手改 store.json 写进来的脏值一律忽略，回落到默认值，绝不让它变成 0
    if (Number.isInteger(n) && n >= POSITION_LIMIT_MIN && n <= POSITION_LIMIT_MAX && n !== def.limit) out[p] = n;
  }
  return out;
}
// 合并后的完整名额表（校验和展示的唯一入口）
function effectiveLimits() {
  const ov = limitOverrides();
  const out = {};
  for (const p of POSITION_ORDER) {
    const def = POSITIONS[p];
    if (!def) continue;
    out[p] = Object.prototype.hasOwnProperty.call(ov, p) ? ov[p] : def.limit;
  }
  return out;
}
/* 发给前端的版本。'我不是以上职位' 的默认是 Infinity（不限），JSON.stringify 会把它变成 null，
 * 这里显式转换：null 只表示"不限名额"，前端按此显示；它绝不会变成 0 导致谁都注册不了。
 * 服务端内部始终保留 Infinity，判断 used >= limit 时永远为 false。 */
function limitsForClient(limits) {
  const out = {};
  for (const p of POSITION_ORDER) {
    if (!Object.prototype.hasOwnProperty.call(limits, p)) continue;
    out[p] = limits[p] === Infinity ? null : limits[p];
  }
  return out;
}
// 各职位当前占用人数（store.countByPosition 只统计已完成首次登录的人）
function positionUsage() {
  const used = {};
  for (const p of POSITION_ORDER) used[p] = store.countByPosition(p);
  return used;
}
// 报错文案：Infinity 不能写成 "限额 Infinity 人"
function limitText(n) { return n === Infinity ? '不限' : `${n} 人`; }

// multer：附件直传磁盘（先落临时文件，校验通过后改名）。公告与备忘录附件共用
const multer = require('multer');
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, f, cb) => { ensureUploadDir(); cb(null, UPLOAD_DIR); },
    filename: (req, f, cb) => cb(null, 'tmp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7)),
  }),
  limits: { fileSize: 100 * 1024 * 1024, files: 1 },
});

/* ---------------- 登录防爆破 ----------------
 * 班级平台的账号是"拼音+学号"这种**可枚举**的格式，密码又是管理员发的初始密码，
 * 所以对着登录接口硬撞是有实际威胁的。限制只按**账号**统计，都在内存里（重启即清空）：
 *   1) 单账号：连续失败 5 次 → 锁 10 分钟（成功登录立即清零）
 *   2) 失败退避：每次失败后必须间隔 0.5s × 连续失败次数才能再试（拖慢脚本）
 *
 * 不再按 IP 统计失败次数：同学经常共享学校/宿舍/运营商 NAT 出口，
 * 一个同学输错密码不应该把同一出口下其他同学一起锁住。
 * 为什么不做验证码：这是一群中学生的班级站，验证码会挡住忘记密码的同学，
 * 而按账号锁 10 分钟 + 退避已经能让"撞密码"变得不划算。
 * 内存表会随不同账号增长，所以顺手做了容量上限与过期清理。 */
const LOGIN_FAIL_WINDOW = 10 * 60 * 1000;   // 统计窗口 10 分钟
const LOGIN_LOCK_MS = 10 * 60 * 1000;       // 触发后锁 10 分钟
const LOGIN_MAX_PER_ACCOUNT = 5;
const loginFails = new Map();   // key: 'u:账号' → { n, first, until, last }
function failKey(kind, id) { return kind + ':' + String(id).slice(0, 64); }
function failState(key) {
  const now = Date.now();
  let s = loginFails.get(key);
  if (s && now - s.first > LOGIN_FAIL_WINDOW) { loginFails.delete(key); s = null; }
  if (!s) { s = { n: 0, first: now, until: 0, last: 0 }; loginFails.set(key, s); }
  return s;
}
// 这张表别无限长：超过 5000 条就丢掉最旧的一半（班级站不可能有这么多，纯属兜底）
function trimFailTable() {
  if (loginFails.size <= 5000) return;
  const arr = [...loginFails.entries()].sort((a, b) => a[1].first - b[1].first);
  for (const [k] of arr.slice(0, Math.floor(arr.length / 2))) loginFails.delete(k);
}
/* 登录前置检查：返回 { error, retryAfter } 表示拒绝；返回 null 表示放行 */
function loginGate(username) {
  const now = Date.now();
  const s = loginFails.get(failKey('u', username));
  if (!s) return null;
  if (now - s.first > LOGIN_FAIL_WINDOW) { loginFails.delete(failKey('u', username)); return null; }
  if (s.until && now < s.until) {
    return { error: '失败次数过多，该账号已被暂时锁定，请稍后再试', retryAfter: Math.ceil((s.until - now) / 1000) };
  }
  if (s.n >= LOGIN_MAX_PER_ACCOUNT) {
    s.until = now + LOGIN_LOCK_MS;
    return { error: '失败次数过多，该账号已被暂时锁定，请 10 分钟后再试', retryAfter: Math.ceil(LOGIN_LOCK_MS / 1000) };
  }
  // 退避：连续失败后强制等一会儿，脚本撞不快
  const wait = s.n * 500 - (now - s.last);
  if (s.n > 0 && wait > 0) return { error: `尝试过于频繁，请 ${(wait / 1000).toFixed(1)} 秒后再试`, retryAfter: Math.ceil(wait / 1000) };
  return null;
}
function loginFailed(username) {
  const now = Date.now();
  const s = failState(failKey('u', username));
  s.n++; s.last = now;
  if (s.n >= LOGIN_MAX_PER_ACCOUNT) s.until = now + LOGIN_LOCK_MS;
  trimFailTable();
  return !!(s.until && Date.now() < s.until);
}
function loginSucceeded(username) {
  loginFails.delete(failKey('u', username));
}

/* ---------------- 认证 API ---------------- */
app.post('/api/login', (req, res) => {
  const username = String((req.body || {}).username || '').trim().toLowerCase();
  const password = (req.body || {}).password || '';
  if (!username || !password) return res.status(400).json({ error: '请输入账号和密码' });
  const blocked = loginGate(username);
  if (blocked) {
    res.set('Retry-After', String(blocked.retryAfter || 60));
    return res.status(429).json({ error: blocked.error });
  }
  const u = store.getUserByUsername(username);
  if (!u || !auth.verifyPwd(password, u.password_hash)) {
    const locked = loginFailed(username);
    // 只在已知账号刚被锁定时记日志；未知账号不写审计，避免脚本乱撞把日志刷爆。
    if (locked && u) auth.log(username, 'login_locked', username, '失败次数过多，账号暂时锁定');
    if (locked) {
      res.set('Retry-After', String(LOGIN_LOCK_MS / 1000));
      return res.status(429).json({ error: '失败次数过多，该账号已被暂时锁定，请 10 分钟后再试' });
    }
    return res.status(401).json({ error: '账号或密码错误' });
  }
  loginSucceeded(username);
  const token = auth.createSession(u);
  res.cookie('session', token, { httpOnly: true, maxAge: config.SESSION_DAYS * 86400000, sameSite: 'lax', secure: isHttps(req) });
  // 记最后登录时间，后台用户管理里能看到谁一直没登录过
  try { store.updateUser(u.id, { last_login_at: new Date().toLocaleString('zh-CN', { hour12: false }) }); } catch (_) {}
  auth.log(u.username, 'login', u.username, '');
  res.json({ ok: true, firstLogin: !!u.first_login, user: pubUser(u) });
});

app.post('/api/logout', (req, res) => {
  const u = currentUser(req);
  auth.destroySession(req.cookies.session);
  res.clearCookie('session');
  if (u) auth.log(u.username, 'logout', u.username, '');
  res.json({ ok: true });
});

// 访问日志节流：同一用户 30 分钟内重复访问只记一次（每个页面都会调 /api/me）
const lastAccessAt = new Map();
/* "最后在线时间"的写入节流：同一个人最多 1 分钟写一次。
 * 为什么要在这里顺手写：浏览器直接关页面 / 杀进程时 WebSocket 收不到断开事件，
 * 只靠 WS 的话纯网页用户的"最后在线"会永远停在他上次好好关页面的时候。
 * 为什么不写勤点：这个字段只用来显示"大概什么时候还在"，不需要秒级精度，
 * 而 /api/me 每个页面都会调，写一次就是重写整个 store.json。 */
const lastSeenWriteAt = new Map();
app.get('/api/me', (req, res) => {
  const u = currentUser(req);
  if (u) {
    const last = lastAccessAt.get(u.id) || 0;
    if (Date.now() - last > 30 * 60 * 1000) {
      lastAccessAt.set(u.id, Date.now());
      auth.log(u.username, 'access', '', '访问网站');
    }
    if (Date.now() - (lastSeenWriteAt.get(u.id) || 0) > 60 * 1000) {
      lastSeenWriteAt.set(u.id, Date.now());
      store.updateUser(u.id, { lastSeenAt: new Date().toLocaleString('zh-CN', { hour12: false }) });
    }
  }
  res.json({ user: u ? pubUser(u) : null });
});

/* 校验一组职位（主 + 可选副）：存在的职位、两边名额都没满、且互不重复。
 * 返回 { ok } 或 { error }。名额按"每个职位各占一个"算（用户定的规则）——
 * 所以这里要分别检查两个职位，一个人同时占用两个名额。 */
function checkPositions(p1, p2, exempt) {
  const list = [p1, p2].filter(Boolean);
  if (!list.length) return { error: '职位无效，请重新选择' };
  if (new Set(list).size !== list.length) return { error: '两个职位不能选同一个' };
  for (const p of list) {
    if (!POSITIONS[p]) return { error: '职位无效，请重新选择' };
    const limit = effectiveLimits()[p];   // 默认值 + 电教委员自定义的覆盖值
    const used = store.countByPosition(p);
    // exempt：这个人原本就占着这个职位（改职位时不该把自己算成"满员"）
    const occupied = exempt && exempt.indexOf(p) >= 0;
    if (!occupied && used >= limit)
      return { error: `「${p}」已满（限额 ${limitText(limit)}），请选择其他职位` };
  }
  return { ok: true };
}

// 首次登录：选职位（主 + 可选第二职位）+ 设新密码
app.post('/api/complete-setup', requireUser, (req, res) => {
  const u = req.user;
  if (!u.first_login) return res.status(400).json({ error: '该账号已完成初始设置' });
  const { position, position2, newPassword } = req.body || {};
  // 第二职位是选填的：传空串/undefined 都当没有
  const p2 = String(position2 || '').trim() || null;
  if (!newPassword || newPassword.length < 6)
    return res.status(400).json({ error: '新密码至少 6 位' });
  if (newPassword.length > 64) return res.status(400).json({ error: '密码过长' });
  const bad = checkPositions(position, p2);
  if (bad.error) return res.status(400).json({ error: bad.error });
  const level = levelOfPositions(position, p2);

  store.updateUser(u.id, {
    position, position2: p2, role_level: level,
    password_hash: auth.hashPwd(newPassword), first_login: 0,
  });
  auth.destroyUserSessions(u.id);
  const fresh = store.getUserById(u.id);
  const token = auth.createSession(fresh);
  res.cookie('session', token, { httpOnly: true, maxAge: config.SESSION_DAYS * 86400000, sameSite: 'lax', secure: isHttps(req) });
  auth.log(u.username, 'setup', u.username, `position=${position}${p2 ? ' + ' + p2 : ''}, level=${level}`);
  res.json({ ok: true, user: pubUser(fresh) });
});

// 可选职位列表（含占用情况），仅首次登录需要
app.get('/api/positions', requireUser, (req, res) => {
  if (!req.user.first_login) return res.json({ positions: [] });
  const limits = effectiveLimits();   // 名额以电教委员改过的为准
  const data = POSITION_ORDER.map(p => {
    const limit = limits[p];
    const used = store.countByPosition(p);
    return { position: p, limit: limit === Infinity ? null : limit, used, available: used < limit };
  });
  res.json({ positions: data });
});

/* ---------------- 备忘录 API ---------------- */
app.get('/api/meta', (req, res) => {
  res.json({ version: config.VERSION, subjects: SUBJECTS });
});

/* ---------------- 天气预报 ----------------
 * 数据源：Open-Meteo（免费、无需 API key、返回 JSON）。
 * 为什么放服务端代理而不是让页面直接调：
 *   1) 不用把任何 key 发到浏览器；换数据源只改服务端一处
 *   2) 全班几十人共用一份缓存，10 分钟内只打一次外网
 *   3) 内网/离线时页面拿到的是一句干净的错误，而不是一个跨域异常
 * 城市坐标存 settings.weather，电教委员在后台改；默认上海（本平台用上海市校历）。
 * 注意：接口对**所有登录用户**开放，未登录走登录门禁（不在 PUBLIC_API 白名单里）。 */
const WMO_TEXT = {
  0: '晴', 1: '晴间多云', 2: '多云', 3: '阴', 45: '雾', 48: '雾凇',
  51: '毛毛雨', 53: '小雨', 55: '中雨', 56: '冻雨', 57: '冻雨',
  61: '小雨', 63: '中雨', 65: '大雨', 66: '冻雨', 67: '冻雨',
  71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒',
  80: '阵雨', 81: '强阵雨', 82: '暴雨', 85: '阵雪', 86: '强阵雪',
  95: '雷阵雨', 96: '雷阵雨伴冰雹', 99: '雷阵雨伴冰雹',
};
const WMO_ICON = {
  0: '☀️', 1: '🌤️', 2: '⛅', 3: '☁️', 45: '🌫️', 48: '🌫️',
  51: '🌦️', 53: '🌦️', 55: '🌧️', 56: '🌧️', 57: '🌧️',
  61: '🌧️', 63: '🌧️', 65: '🌧️', 66: '🌧️', 67: '🌧️',
  71: '🌨️', 73: '🌨️', 75: '❄️', 77: '❄️', 80: '🌦️', 81: '🌧️',
  82: '⛈️', 85: '🌨️', 86: '❄️', 95: '⛈️', 96: '⛈️', 99: '⛈️',
};
const wmoText = c => WMO_TEXT[c] || '未知';
const wmoIcon = c => WMO_ICON[c] || '🌡️';
const WIND_DIRS = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
function windDirText(deg) {
  const d = Number(deg);
  if (!Number.isFinite(d)) return '';
  return WIND_DIRS[Math.round(((d % 360) + 360) % 360 / 45) % 8];
}
const r1 = v => (Number.isFinite(Number(v)) ? Math.round(Number(v) * 10) / 10 : null);
const r0 = v => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : null);

const WEATHER_DEFAULT = { city: '上海', lat: 31.2205, lon: 121.4245, enabled: true };
const WEATHER_TTL = 10 * 60 * 1000;        // 正常缓存 10 分钟
const WEATHER_STALE_MAX = 6 * 60 * 60 * 1000; // 外网挂了最多回退 6 小时前的数据
let weatherCache = { at: 0, city: '', payload: null };
let weatherInflight = null;

function weatherSettings() {
  const raw = store.getSettings().weather;
  const s = (raw && typeof raw === 'object') ? raw : {};
  const lat = Number(s.lat), lon = Number(s.lon);
  return {
    city: String(s.city || WEATHER_DEFAULT.city).trim().slice(0, 20) || WEATHER_DEFAULT.city,
    lat: Number.isFinite(lat) && lat >= -90 && lat <= 90 ? lat : WEATHER_DEFAULT.lat,
    lon: Number.isFinite(lon) && lon >= -180 && lon <= 180 ? lon : WEATHER_DEFAULT.lon,
    enabled: s.enabled !== false,
  };
}

/* 外网小工具：带超时。12 秒不是随手写的 —— 本机实测冷启动（首次 DNS + TLS）
 * 一次要 4~5 秒，8 秒在本机负载高时会被打断成 "This operation was aborted"。 */
async function httpJson(url, ms = 12000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  try {
    const r = await fetch(url, { signal: ac.signal, headers: { 'User-Agent': 'ClassMemo/' + config.VERSION } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

// 城市名 → 坐标（后台改城市时用；失败抛错，由调用方决定要不要回退旧坐标）
async function geocodeCity(city) {
  const url = 'https://geocoding-api.open-meteo.com/v1/search?count=1&language=zh&format=json&name='
    + encodeURIComponent(city);
  const j = await httpJson(url);
  const hit = j && Array.isArray(j.results) ? j.results[0] : null;
  if (!hit) throw new Error('没找到这个城市');
  return { city: hit.name || city, lat: hit.latitude, lon: hit.longitude };
}

/* 拉一份天气并整理成前端要的形状。
 * 返回值里的时间一律是**北京时间**（Open-Meteo 按 timezone 参数直接给本地时间字符串），
 * 服务端和浏览器都不再做时区换算 —— 这个班只在一个时区。 */
async function fetchWeather(s) {
  const params = new URLSearchParams({
    latitude: String(s.lat),
    longitude: String(s.lon),
    current: 'temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m,wind_direction_10m',
    hourly: 'temperature_2m,weather_code,precipitation_probability',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,precipitation_probability_max',
    timezone: 'Asia/Shanghai',
    forecast_days: '7',
  });
  const j = await httpJson('https://api.open-meteo.com/v1/forecast?' + params.toString());
  const cur = j.current || {};
  const d = j.daily || {};
  const h = j.hourly || {};

  const dayAt = i => {
    const code = (d.weather_code || [])[i];
    const date = (d.time || [])[i] || '';
    return {
      date,
      min: r0((d.temperature_2m_min || [])[i]),
      max: r0((d.temperature_2m_max || [])[i]),
      code, text: wmoText(code), icon: wmoIcon(code),
      precipProb: r0((d.precipitation_probability_max || [])[i]),
      sunrise: (d.sunrise || [])[i] ? String((d.sunrise || [])[i]).slice(11, 16) : '',
      sunset: (d.sunset || [])[i] ? String((d.sunset || [])[i]).slice(11, 16) : '',
    };
  };
  const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const days = (d.time || []).map((date, i) => {
    const row = dayAt(i);
    if (i === 0) row.weekday = '今天';
    else if (i === 1) row.weekday = '明天';
    else {
      const dt = new Date(date + 'T00:00:00+08:00');
      row.weekday = Number.isNaN(dt.getTime()) ? '' : WEEK[dt.getDay()];
    }
    return row;
  });

  // 逐小时只给"从现在开始的 24 小时"：整点对齐，避免前端拿到一堆过去的时间
  const times = h.time || [];
  const nowKey = String(cur.time || '').slice(0, 13);   // "2026-10-02T15"
  let start = times.findIndex(t => String(t).slice(0, 13) >= nowKey);
  if (start < 0) start = 0;
  const hourly = times.slice(start, start + 24).map((t, k) => {
    const i = start + k;
    const code = (h.weather_code || [])[i];
    return {
      time: String(t).slice(11, 16),
      at: t,
      temp: r0((h.temperature_2m || [])[i]),
      code, text: wmoText(code), icon: wmoIcon(code),
      precipProb: r0((h.precipitation_probability || [])[i]),
    };
  });

  const curCode = cur.weather_code;
  return {
    updatedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
    current: {
      time: cur.time || '',
      temp: r0(cur.temperature_2m),
      feels: r0(cur.apparent_temperature),
      code: curCode, text: wmoText(curCode), icon: wmoIcon(curCode),
      humidity: r0(cur.relative_humidity_2m),
      windSpeed: r1(cur.wind_speed_10m),
      windDir: windDirText(cur.wind_direction_10m),
      precip: r1(cur.precipitation),
    },
    today: dayAt(0),
    days,
    hourly,
  };
}

// 带缓存与并发合并的读取：同一时刻只有一次外网请求，其余等它
async function loadWeather(s, force) {
  const fresh = weatherCache.payload && Date.now() - weatherCache.at < WEATHER_TTL && weatherCache.city === s.city;
  if (fresh && !force) return { ...weatherCache.payload, cached: true, stale: false };
  if (weatherInflight) return weatherInflight;
  weatherInflight = (async () => {
    try {
      const payload = await fetchWeather(s);
      weatherCache = { at: Date.now(), city: s.city, payload };
      return { ...payload, cached: false, stale: false };
    } finally {
      weatherInflight = null;
    }
  })();
  return weatherInflight;
}

app.get('/api/weather', requireUser, async (req, res) => {
  const s = weatherSettings();
  const base = { city: s.city, lat: s.lat, lon: s.lon };
  if (!s.enabled) return res.json({ ok: false, error: '天气功能已关闭', ...base });
  try {
    const data = await loadWeather(s, req.query.refresh === '1');
    res.json({ ok: true, ...base, ...data });
  } catch (e) {
    // 外网抽风时宁可给一份旧数据，也别让首页空一块
    const c = weatherCache.payload;
    if (c && Date.now() - weatherCache.at < WEATHER_STALE_MAX) {
      return res.json({ ok: true, ...base, city: weatherCache.city || base.city, ...c, cached: true, stale: true });
    }
    res.json({ ok: false, error: '天气获取失败：' + (e && e.message ? e.message : '未知错误'), ...base });
  }
});

app.get('/api/weather/settings', requireUser, (req, res) => {
  res.json({ ok: true, settings: weatherSettings() });
});

/* 改城市/开关（电教委员）。只传 city 时服务端自己查坐标；
 * 查不到就保留原坐标只改名字，避免"改个错别字把定位也弄丢"。 */
app.put('/api/weather/settings', requireElecAdmin('天气设置'), async (req, res) => {
  const b = req.body || {};
  const cur = weatherSettings();
  const next = { ...cur };
  if (b.enabled !== undefined) next.enabled = !!b.enabled;
  if (b.city !== undefined) {
    const city = String(b.city).trim().slice(0, 20);
    if (!city) return res.status(400).json({ error: '城市名不能为空' });
    const lat = Number(b.lat), lon = Number(b.lon);
    if (Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
      next.city = city; next.lat = lat; next.lon = lon;
    } else {
      try {
        const g = await geocodeCity(city);
        next.city = city; next.lat = g.lat; next.lon = g.lon;
      } catch (e) {
        next.city = city;   // 保留旧坐标，至少名字先改过来
      }
    }
  }
  store.updateSettings({ weather: next });
  weatherCache = { at: 0, city: '', payload: null };   // 改完立刻失效，别让旧城市的数据再被端上来
  auth.log(req.user.username, 'set_weather', next.city, next.enabled ? '开启' : '关闭');
  res.json({ ok: true, settings: next });
});

/* 桌面客户端的"换服务器预案"：客户端定期问这个接口，发现地址变了就自动切过去。
 * 前提是老服务器还活着（迁移期保留一段时间即可实现无感迁移）。
 * 返回的地址来自设置里的 clientEndpoint，没配就按当前访问的 Host 推。 */
function canonicalClientUrl(req) {
  const s = store.getSettings();
  const configured = String(s.clientEndpoint || '').trim();
  if (/^https?:\/\//.test(configured)) return configured.replace(/\/+$/, '');
  const proto = (req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  return `${proto}://${req.headers.host}`;
}
app.get('/api/client-endpoint', (req, res) => {
  const s = store.getSettings();
  const explicit = /^https?:\/\//.test(String(s.clientEndpoint || '').trim());
  res.json({
    serverUrl: canonicalClientUrl(req),
    // 只有管理员在 settings.clientEndpoint 里显式写了地址，客户端才自动切过去；
    // 否则（按 Host 推导）返回 explicit:false，客户端不会擅自改地址。
    explicit,
    siteVersion: config.VERSION,
    sessionDays: config.SESSION_DAYS,
  });
});

/* ---------------- 客户端下载配置 ----------------
 * 服务器不再存安装包本体（两个 exe 加起来近 300MB），只存版本号、发布日期和下载外链，
 * 由电教委员在下载页上就地编辑（网盘链接换了直接改，不用重新部署）。
 * 客户端也读这个接口判断要不要提示更新：日期比客户端自己的构建日期新就提示。
 * 注意 EMPTY_DL / downloadInfo 定义在文件靠前的位置（express.static 之前），
 * 因为 /downloads/latest.json 要和静态目录抢同一个路径，见那里的注释。 */

// 读取（所有人可看，下载页与客户端都要用）
app.get('/api/client-download', (req, res) => {
  const u = currentUser(req);
  res.json({ info: downloadInfo(), canEdit: hasPosition(u, '电教委员') });
});

// 保存（仅电教委员）
app.put('/api/client-download', requireElecAdmin('客户端下载配置'), (req, res) => {
  const b = (req.body || {}).info || req.body || {};
  const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  const next = {
    version: str(b.version, 32),
    date: str(b.date, 10),
    installerUrl: str(b.installerUrl, 500),
    installerSize: str(b.installerSize, 24),
    installerCode: str(b.installerCode, 32),
    portableUrl: str(b.portableUrl, 500),
    portableSize: str(b.portableSize, 24),
    portableCode: str(b.portableCode, 32),
    notes: str(b.notes, 1000),
    updatedAt: new Date().toISOString(),
    updatedBy: req.user.username,
  };
  if (!okDate(next.date)) return res.status(400).json({ error: '发布日期格式应为 2026-09-18 这样' });
  if (!okUrl(next.installerUrl)) return res.status(400).json({ error: '安装版链接要以 http:// 或 https:// 开头' });
  if (!okUrl(next.portableUrl)) return res.status(400).json({ error: '免安装版链接要以 http:// 或 https:// 开头' });
  store.updateSettings({ clientDownload: next });
  auth.log(req.user.username, 'set_client_download', '', `版本=${next.version || '未填'} 日期=${next.date || '未填'}`);
  res.json({ ok: true, info: downloadInfo() });
});

app.get('/api/today', (req, res) => {
  const eff = memo.getEffectiveDate();
  res.json({ date: eff.date, isToday: eff.isToday });
});

/* ---------------- 作业完成打勾 ----------------
 * v2.27 起从浏览器的 localStorage 搬到服务端：手机打完勾，电脑上也是打好的。
 * 归属人是登录用户本人，接口不接受 userId 参数 —— 否则谁都能改别人的进度。
 * 日期只认 YYYY-MM-DD；前端会带上它正在看的那一天（可能不是今天）。 */
const YMD_RE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;

app.get('/api/homework-done', requireUser, (req, res) => {
  const date = String(req.query.date || '').slice(0, 10);
  if (!YMD_RE.test(date)) return res.status(400).json({ error: '日期格式应为 2026-09-25' });
  const r = store.getHwDone(req.user.id, date);
  res.json({ date, subjects: (r && r.subjects) || {}, long: (r && r.long) || {} });
});

app.post('/api/homework-done', requireUser, (req, res) => {
  const b = req.body || {};
  const date = String(b.date || '').slice(0, 10);
  if (!YMD_RE.test(date)) return res.status(400).json({ error: '日期格式应为 2026-09-25' });
  const hasSubject = b.subject !== undefined && b.subject !== null && String(b.subject) !== '';
  const hasLong = b.longId !== undefined && b.longId !== null && String(b.longId) !== '';
  if (!hasSubject && !hasLong) return res.status(400).json({ error: '没有要修改的内容' });
  if (String(b.subject || '').length > 20) return res.status(400).json({ error: '学科名过长' });

  const r = store.patchHwDone(req.user.id, date, {
    subject: hasSubject ? String(b.subject) : undefined,
    done: b.done,
    items: b.items,
    longId: hasLong ? String(b.longId) : undefined,
  });
  res.json({ ok: true, date, subjects: r.subjects, long: r.long });
});

/* ---------------- 首页节日祝福 ---------------- */
// 单日节日（法定假期表里没有的）走固定日期；长假期（国庆 7 天、中秋 3 天…）
// 来自"假期/调休"数据——法定节假日同步后假期每天都有记录，所以整段假期都会持续显示祝福。
const FESTIVAL_FIXED = {
  '01-01': '元旦快乐',
  '03-08': '妇女节快乐',
  '05-01': '劳动节快乐',
  '05-04': '青年节快乐',
  '06-01': '儿童节快乐',
  '09-10': '教师节快乐',
  '10-01': '国庆快乐',
  '12-25': '圣诞快乐',
};
const FESTIVAL_BY_HOLIDAY = [
  ['国庆', '国庆快乐'],
  ['中秋', '中秋快乐'],
  ['春节', '新年快乐'],
  ['新年', '新年快乐'],
  ['除夕', '新年快乐'],
  ['元旦', '元旦快乐'],
  ['劳动节', '劳动节快乐'],
  ['端午', '端午安康'],
  ['清明', '清明安康'],
];
app.get('/api/greeting', (req, res) => {
  const d = new Date();
  const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const mmdd = ymd.slice(5);
  if (FESTIVAL_FIXED[mmdd]) return res.json({ text: FESTIVAL_FIXED[mmdd], date: ymd });
  const today = (store.getSettings().holidays || []).find(h => h.date === ymd && h.type === 'off');
  if (today && today.name) {
    for (const [key, text] of FESTIVAL_BY_HOLIDAY) {
      if (String(today.name).includes(key)) return res.json({ text, date: ymd });
    }
  }
  res.json({ text: null, date: ymd });
});

app.get('/api/memo', (req, res) => {
  const eff = memo.getEffectiveDate();
  const date = req.query.date || eff.date;
  const data = memo.getMemoByDate(date);
  const yesterday = memo.getYesterday(); // 真实"昨天"
  // 3天及以前不再标"昨日备忘录"：仅恰好等于昨天时标记
  res.json({
    date, isToday: date === memo.ymd(new Date()), isYesterday: date === yesterday,
    memos: data, subjects: SUBJECTS,
    term: memo.getTermInfo(),
    overrideActive: !!eff.overrideActive,   // 今日被管理员覆盖默认显示
    overrideDate: eff.overrideDate || '',
    overrideFrom: eff.overrideFrom || '',   // v2.34：覆盖生效区间（连着几天）
    overrideTo: eff.overrideTo || '',
  });
});

// 学期设置（读取：任何已登录用户可看，供主页显示进度；写：仅超管）
app.get('/api/term', (req, res) => {
  const s = store.getSettings();
  res.json({
    academicYear: s.academicYear || '', termStart: s.termStart || '', termEnd: s.termEnd || '',
  });
});
app.put('/api/term', requireLevel(2), (req, res) => {
  const { academicYear, termStart, termEnd } = req.body || {};
  if (termStart && !/^\d{4}-\d{2}-\d{2}$/.test(termStart)) return res.status(400).json({ error: '开学日格式错误' });
  if (termEnd && !/^\d{4}-\d{2}-\d{2}$/.test(termEnd)) return res.status(400).json({ error: '学年最后一天格式错误' });
  if (termStart && termEnd && termEnd < termStart) return res.status(400).json({ error: '学年最后一天不能早于开学日' });
  const next = store.updateSettings({
    academicYear: String(academicYear || '').trim(),
    termStart: termStart || '',
    termEnd: termEnd || '',
  });
  auth.log(req.user.username, 'set_term', '', JSON.stringify(next));
  res.json({ ok: true });
});

app.get('/api/memo-dates', (req, res) => {
  res.json({ dates: memo.listMemoDates() });
});

/* ---------------- 主页布局（电教委员自由增删内容块） ----------------
 * 块分三类：builtin（内置板块，key 固定）、text（纯文字块）、link（外链卡片）。
 * 存 settings.homeLayout，默认的一套由 store 在启动时播种（见 seedHomeLayout）。 */
const HOME_BLOCK_TYPES = ['builtin', 'text', 'link'];
// 内置板块名单由 store 提供，只维护一份（server.js 这边只管校验）
const HOME_BUILTIN_KEYS = store.HOME_BUILTIN_KEYS;
app.get('/api/home-layout', requireUser, (req, res) => {
  const l = store.getHomeLayout();
  res.json({
    blocks: l.blocks,
    // canEdit 只是"要不要显示编辑按钮"，真正的权限在 PUT 上再判一次
    canEdit: hasPosition(req.user, '电教委员'),
    updatedAt: l.updatedAt, updatedBy: l.updatedBy,
  });
});
/* 保存布局（仅电教委员）。校验一律 400 报错，不做"悄悄修正"：
 * 前端把用户排好的东西发上来，服务器偷偷去重/丢块，用户会以为存成功了，
 * 刷新一看少了一块，很难查。 */
app.put('/api/home-layout', requireElecAdmin('主页布局'), (req, res) => {
  const raw = (req.body || {}).blocks;
  if (!Array.isArray(raw)) return res.status(400).json({ error: '参数不对' });
  if (raw.length > 40) return res.status(400).json({ error: '内容块最多 40 个' });
  const blocks = [];
  const usedKeys = new Set();   // 内置块不能重复：重复了前端要渲染两份一样的内容
  const usedIds = new Set();
  for (let i = 0; i < raw.length; i++) {
    const b = raw[i] || {};
    const type = String(b.type || '');
    if (!HOME_BLOCK_TYPES.includes(type)) return res.status(400).json({ error: `第 ${i + 1} 个内容块的类型不对` });
    // id 由前端生成（拖动排序靠它认块）。没给或撞了才补一个 —— 补 id 不会丢内容，
    // 所以这里不报错，免得因为一个 id 让用户白排一遍
    let id = String(b.id || '').trim().slice(0, 32);
    if (!id || usedIds.has(id)) {
      let n = 1;
      id = 'b' + (i + 1);
      while (usedIds.has(id)) id = 'b' + (i + 1) + '-' + (++n);
    }
    usedIds.add(id);
    const base = { id, type, hidden: !!b.hidden };
    if (type === 'builtin') {
      const key = String(b.key || '');
      if (!HOME_BUILTIN_KEYS.includes(key)) return res.status(400).json({ error: `内置板块「${key}」不在允许列表里` });
      if (usedKeys.has(key)) return res.status(400).json({ error: `内置板块「${key}」重复了` });
      usedKeys.add(key);
      blocks.push({ ...base, key });
    } else if (type === 'text') {
      blocks.push({
        ...base,
        title: String(b.title || '').trim().slice(0, 30),
        text: String(b.text || '').slice(0, 500),
      });
    } else {
      const url = String(b.url || '').trim();
      // 只收 http/https：前端拿它当链接渲染，javascript:/data: 这类必须挡在入口
      if (!/^https?:\/\//i.test(url)) return res.status(400).json({ error: '链接地址必须以 http:// 或 https:// 开头' });
      blocks.push({
        ...base,
        title: String(b.title || '').trim().slice(0, 30),
        url: url.slice(0, 500),
        desc: String(b.desc || '').slice(0, 200),
      });
    }
  }
  const saved = store.setHomeLayout({
    blocks,
    updatedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
    updatedBy: req.user.display_name,
  });
  auth.log(req.user.username, 'set_home_layout', '', `共 ${blocks.length} 个块`);
  // 主页是所有人都会看的，改完让大家的页面自己刷新
  broadcast({ type: 'home-layout' });
  res.json({ ok: true, blocks: saved.blocks, updatedAt: saved.updatedAt, updatedBy: saved.updatedBy });
});

/* ---------------- 公告栏 ---------------- */
// 有效公告（所有人可看）：expiresAt 为空=永久；已过期的直接删除（不保留隐藏）
app.get('/api/announcements', (req, res) => {
  const today = memo.ymd(new Date());
  // 清理已过期公告（删除而非隐藏）
  const all = store.allAnnouncements();
  const expired = all.filter(a => a.expiresAt && a.expiresAt < today);
  for (const a of expired) {
    for (const att of (a.attachments || [])) { try { fs.unlinkSync(path.join(UPLOAD_DIR, att.file)); } catch (_) {} }
    store.deleteAnnouncement(a.id);
    auth.log('system', 'del_announcement_expired', `#${a.id}`, `公告「${a.title}」已过期自动删除`);
  }
  /* 已读标记跟着人走（user.annSeen 存公告 id 数组）：公告总共没几条，
   * 存 id 比给每条公告存一份"谁读过"简单得多，公告删了也不会留垃圾。 */
  const me = currentUser(req);
  const seen = new Set((me && Array.isArray(me.annSeen)) ? me.annSeen : []);
  const list = store.allAnnouncements()
    .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''))
    .map(a => ({ ...a, level: ANN_LEVELS.includes(a.level) ? a.level : 'normal', active: true, seen: seen.has(a.id) }));
  res.json({ announcements: list, today });
});

/* 公告分级。顺序就是"严重程度从高到低"，前端按这个排序和上色。
 * 存的是英文码而不是中文：中文改字面量时不会把历史数据读坏。 */
const ANN_LEVELS = ['urgent', 'important', 'normal'];

/* 标记公告已读（进了页面、弹过窗之后调）。
 * 一条公告对一个人只弹一次，靠这里记下来 —— 否则每次刷新都弹，很快就变成骚扰，
 * 同学会把整个弹窗当噪音忽略，真有紧急通知时反而没人看。 */
app.post('/api/announcements/seen', requireUser, (req, res) => {
  const ids = Array.isArray((req.body || {}).ids) ? req.body.ids.map(Number).filter(Number.isInteger) : [];
  if (!ids.length) return res.json({ ok: true, seen: req.user.annSeen || [] });
  const cur = new Set((req.user.annSeen || []));
  for (const id of ids) if (store.getAnnouncement(id)) cur.add(id);
  // 只留还存在着的公告 id，顺带把已删公告的残留清掉
  const next = [...cur].filter(id => !!store.getAnnouncement(id)).slice(-200);
  store.updateUser(req.user.id, { annSeen: next });
  res.json({ ok: true, seen: next });
});

// 发布公告（管理员及以上）
app.post('/api/announcements', requireLevel(1), (req, res) => {
  const { title, content, expiresAt, level } = req.body || {};
  if (!title || !String(title).trim()) return res.status(400).json({ error: '标题不能为空' });
  if (expiresAt && !/^\d{4}-\d{2}-\d{2}$/.test(expiresAt)) return res.status(400).json({ error: '过期日期格式错误' });
  const lv = ANN_LEVELS.includes(level) ? level : 'normal';
  const a = store.addAnnouncement({
    title: String(title).trim().slice(0, 100),
    content: String(content || '').trim().slice(0, 2000),
    expiresAt: expiresAt || '',
    level: lv,
    createdBy: req.user.display_name,
  });
  auth.log(req.user.username, 'add_announcement', `#${a.id}`, a.title);
  broadcast({ type: 'announcement' });
  res.json({ ok: true, announcement: a });
});
// 删除公告（管理员及以上）：同时清理其附件文件
app.delete('/api/announcements/:id', requireLevel(1), (req, res) => {
  const id = Number(req.params.id);
  const ann = store.getAnnouncement(id);
  if (!ann) return res.status(404).json({ error: '公告不存在' });
  for (const a of (ann.attachments || [])) { try { fs.unlinkSync(path.join(UPLOAD_DIR, a.file)); } catch (_) {} }
  store.deleteAnnouncement(id);
  auth.log(req.user.username, 'del_announcement', `#${id}`, '');
  broadcast({ type: 'announcement' });
  res.json({ ok: true });
});
// 公告附件上传（multipart：file；管理员及以上）。公告是长期内容，附件默认永久保留
app.post('/api/announcements/:id/attachments', requireLevel(1), upload.single('file'), (req, res) => {
  const cleanup = () => { try { if (req.file) fs.unlinkSync(req.file.path); } catch (_) {} };
  const id = Number(req.params.id);
  const ann = store.getAnnouncement(id);
  if (!ann) { cleanup(); return res.status(404).json({ error: '公告不存在' }); }
  const info = attKindOf(req.file && req.file.originalname);
  if (!info) { cleanup(); return res.status(400).json({ error: '不支持的文件类型（图片 jpg/png/gif/webp ≤10MB，文档/压缩包 ≤100MB）' }); }
  if (req.file.size > info.max) { cleanup(); return res.status(413).json({ error: `${info.label}不能超过 ${Math.round(info.max / 1024 / 1024)}MB` }); }
  const attId = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const file = `${attId}${info.ext}`;
  fs.renameSync(req.file.path, path.join(UPLOAD_DIR, file));
  const att = {
    id: attId, file, kind: info.kind, mime: info.mime,
    name: fixMultipartName(req.file.originalname).slice(0, 80),
    size: req.file.size, by: req.user.display_name,
    at: new Date().toLocaleString('zh-CN', { hour12: false }),
    expiresAt: 'never',
  };
  const saved = store.addAnnouncementAttachment(id, att);
  if (!saved) { try { fs.unlinkSync(path.join(UPLOAD_DIR, file)); } catch (_) {} return res.status(404).json({ error: '公告不存在' }); }
  auth.log(req.user.username, 'add_attachment', `公告#${id}`, att.name);
  broadcast({ type: 'announcement' });
  res.json({ ok: true, attachment: att });
});
// 公告附件下载/查看（登录即可）
app.get('/api/announcements/:id/attachments/:attId', requireUser, (req, res) => {
  const att = store.getAnnouncementAttachment(Number(req.params.id), req.params.attId);
  if (!att) return res.status(404).json({ error: '附件不存在' });
  const p = path.resolve(path.join(UPLOAD_DIR, att.file));
  if (!p.startsWith(UPLOAD_DIR) || !fs.existsSync(p)) return res.status(404).json({ error: '文件已丢失' });
  const mime = att.mime || (attKindOf(att.file) || {}).mime || (attKindOf(att.name) || {}).mime || 'application/octet-stream';
  res.setHeader('Content-Type', mime);
  res.setHeader('Cache-Control', 'private, max-age=86400');
  const isImage = (att.kind || 'image') === 'image';
  const ext = path.extname(att.file || '') || '';
  res.setHeader('Content-Disposition',
    `${isImage ? 'inline' : 'attachment'}; filename="download${ext}"; filename*=UTF-8''${encodeURIComponent(att.name || 'file')}`);
  res.sendFile(p);
});
// 删除公告附件（管理员及以上）
app.delete('/api/announcements/:id/attachments/:attId', requireLevel(1), (req, res) => {
  const att = store.getAnnouncementAttachment(Number(req.params.id), req.params.attId);
  if (att) {
    try { fs.unlinkSync(path.join(UPLOAD_DIR, att.file)); } catch (_) {}
    store.deleteAnnouncementAttachment(Number(req.params.id), req.params.attId);
    auth.log(req.user.username, 'del_attachment', `公告#${req.params.id}`, att.name);
    broadcast({ type: 'announcement' });
  }
  res.json({ ok: true });
});

/* ---------------- 倒计时 ---------------- */
const MS_DAY = 86400000;
function countdownView() {
  const s = store.getSettings();
  const cfg = s.countdowns || { enabled: false, items: [] };
  const today = memo.ymd(new Date());
  const todayMs = Date.parse(today + 'T00:00:00');
  const items = (cfg.items || []).map(it => {
    const daysLeft = Math.round((Date.parse(it.date + 'T00:00:00') - todayMs) / MS_DAY);
    return { ...it, daysLeft };
  });
  return { enabled: !!cfg.enabled, items, today };
}
// 倒计时（所有人可看）
app.get('/api/countdown', (req, res) => {
  res.json(countdownView());
});
// 保存倒计时配置（管理员及以上）：{ enabled, items:[{label,date}] }
app.put('/api/countdown', requireLevel(1), (req, res) => {
  const { enabled, items } = req.body || {};
  const clean = [];
  for (const it of (Array.isArray(items) ? items : [])) {
    const label = String((it || {}).label || '').trim().slice(0, 30);
    const date = String((it || {}).date || '').trim();
    if (label && /^\d{4}-\d{2}-\d{2}$/.test(date)) clean.push({ label, date });
  }
  if (clean.length > 10) return res.status(400).json({ error: '倒计时最多 10 个' });
  store.updateSettings({ countdowns: { enabled: !!enabled, items: clean } });
  auth.log(req.user.username, 'set_countdown', '', `enabled=${!!enabled}, n=${clean.length}`);
  broadcast({ type: 'countdown' });
  res.json({ ok: true });
});

/* ---------------- 作业量统计（所有人可看） ---------------- */
function htmlToText(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<div[^>]*>/gi, '\n')
    .replace(/<\/div>/gi, '')
    .replace(/<[^>]+>/g, '');
}
// 作业条数识别：多行=行数（一行一条）；全部在一行时按序号（1. 1、1) 等）计数，无序号算 1 条
function countItems(lines) {
  if (lines.length >= 2) return lines.length;
  const line = lines[0] || '';
  const nums = new Set();
  const re = /(?:^|[\s(（])(\d{1,2})[.、）)．](?!\d)/g; // 序号后不能紧跟数字，避免把 "3.4" 当序号
  let m;
  while ((m = re.exec(line))) nums.add(Number(m[1]));
  return nums.size ? Math.max(...nums) : 1;
}
// 解析 last_edit_time（"2026/9/11 20:15:30"，无前导零）为时间戳
// 注：不能直接字符串比较——"2026/9/9" > "2026/9/11" 会得出错误新旧关系
function parseEditTime(s) {
  const m = String(s || '').match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})[ T](\d{1,2}):(\d{2}):(\d{2})$/);
  if (!m) return null;
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
}
// 统计范围有三种：
//   days > 0  → 最近 N 天
//   days = 0  → 本学期全部（从后台配置的开学日算起）
//   days = -1 → 所有（从最早一条记录算起）
// 未配置学期时按学年推算开学日，绝不再回退成最近 30 天。
function inferStatsTermStart(today) {
  const d = new Date(today + 'T00:00:00');
  const y = d.getFullYear();
  const m = d.getMonth() + 1;
  if (m >= 8) return `${y}-09-01`;
  if (m === 1) return `${y - 1}-09-01`;
  return `${y}-02-01`;
}

// 最早一条有记录的日期（"所有"范围用）。
// memo / wall / votes / messages 一起看，取最早的那个；什么都没有就用今天。
function earliestRecordedDate() {
  const dates = [];
  for (const m of store.allMemos()) if (m && m.date) dates.push(m.date);
  for (const w of store.allWall()) if (w && w.created_at) {
    const d = String(w.created_at).slice(0, 10).replace(/\//g, '-');
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) dates.push(d);
  }
  if (!dates.length) return null;
  dates.sort();
  return dates[0];
}

function computeStatsRange(rawDays, today, termStart) {
  const todayMs = Date.parse(today + 'T00:00:00');
  // 所有：从最早一条记录算起
  if (rawDays === -1) {
    const start = earliestRecordedDate() || today;
    const spanDays = Math.max(1, Math.round((todayMs - Date.parse(start + 'T00:00:00')) / MS_DAY) + 1);
    return { days: -1, from: start, to: today, spanDays };
  }
  // 本学期全部：从开学日算起
  if (rawDays === 0) {
    const start = /^\d{4}-\d{2}-\d{2}$/.test(termStart || '') ? termStart : inferStatsTermStart(today);
    const spanDays = Math.max(1, Math.round((todayMs - Date.parse(start + 'T00:00:00')) / MS_DAY) + 1);
    return { days: 0, from: start, to: today, spanDays };
  }
  const days = (!Number.isFinite(rawDays) || rawDays <= 0) ? 30 : Math.min(rawDays, 3650);
  return { days, from: memo.ymd(new Date(todayMs - (days - 1) * MS_DAY)), to: today, spanDays: days };
}

app.get('/api/stats', (req, res) => {
  const rawDays = parseInt(req.query.days, 10);
  const today = memo.ymd(new Date());
  const s = store.getSettings() || {};
  const range = computeStatsRange(rawDays, today, s.termStart);
  const fromDate = range.from;

  const rows = {};
  for (const s of SUBJECTS) rows[s] = { subject: s, days: 0, items: 0, chars: 0, edits: 0, lastEditor: '', lastTime: '' };

  // 备忘内容统计
  const all = store.allMemos();
  for (const m of all) {
    if (m.date < fromDate || m.date > today) continue;
    const r = rows[m.subject];
    if (!r) continue;
    const text = htmlToText(m.content);
    const lines = text.split('\n').map(x => x.trim()).filter(Boolean);
    if (lines.length === 0 && !text.trim()) continue;
    r.days += 1;
    r.items += countItems(lines);
    r.chars += text.replace(/\s/g, '').length;
    const ts = parseEditTime(m.last_edit_time || '');
    if (ts !== null && (r._ts === undefined || ts > r._ts)) {
      r._ts = ts;
      r.lastTime = m.last_edit_time || '';
      r.lastEditor = m.last_editor || '';
    }
  }
  // 编辑次数（来自操作日志 edit_memo，target 为 "date/subject"）
  for (const l of store.recentLogs(5000)) {
    if (l.action !== 'edit_memo') continue;
    const date = String(l.target || '').split('/')[0];
    const subject = String(l.target || '').split('/')[1];
    if (!rows[subject] || date < fromDate || date > today) continue;
    rows[subject].edits += 1;
  }
  const outRows = Object.values(rows).map(r => { delete r._ts; return r; });
  res.json({ range: { days: range.days, from: fromDate, to: today }, stats: outRows });
});

/* ---------------- 课程表 ---------------- */
// 读取课表（所有人可看）：返回自定义课表，未设置时为 null（前端用内置默认）
/* ---------------- 调休补课日的统一判定 ----------------
 * 中国学校的调休：某个周末要上课，上的是"某一天工作日"的课（比如周六上周三的课）。
 * 假期数据里 type='work' 就是这种补课日，weekday 记录补的是周几（1=周一…5=周五）。
 *
 * 这个判定必须只有一个来源：课程表、值日表、桌面客户端、AI 上下文都从这里取，
 * 各算各的（都用 new Date().getDay()）会在调休当天互相打架。
 */
function schoolDayOf(dateStr) {
  const d = new Date(dateStr + 'T00:00:00');
  const iso = d.getDay() === 0 ? 7 : d.getDay();   // 1=周一 … 7=周日
  if (isNaN(d.getTime())) return { dow: iso <= 5 ? iso : 0, kind: 'normal' };
  const h = (store.getSettings().holidays || []).find(x => x && x.date === dateStr);
  if (h && h.type === 'work') {
    const w = parseInt(h.weekday, 10);
    // 没填"补周几"时：工作日就按本来的星期，周末没法猜，兜底到周一
    return {
      dow: (w >= 1 && w <= 5) ? w : (iso <= 5 ? iso : 1),
      kind: 'makeup', name: h.name || '', weekday: (w >= 1 && w <= 5) ? w : null,
    };
  }
  if (h && h.type === 'off') return { dow: 0, kind: 'off', name: h.name || '' };
  return { dow: iso <= 5 ? iso : 0, kind: 'normal' };
}
// 补课日 → 星期 的映射表，给客户端自己算"今天上什么课"用
function makeupMap() {
  const out = {};
  for (const h of (store.getSettings().holidays || [])) {
    if (!h || h.type !== 'work') continue;
    const w = parseInt(h.weekday, 10);
    if (w >= 1 && w <= 5) out[h.date] = w;
  }
  return out;
}
function todayStr() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/* 课表名称的"显示名"转换 —— **只影响展示，不改存储**。
 * 学校导出的课表把课型拼在学科前面（存储里是「早自习：数学」），
 * 念起来别扭，悬浮窗倒计时里看着也怪，所以展示时换个语序。
 * 每次请求现算，不落库；管理端编辑走 baseTimetable（原名），
 * 所以这里怎么换都不可能把原始数据写坏。 */
const TT_PREFIX_RULES = [
  // 早自习：数学  →  数学早自习
  { re: /^(早自习|午自习|晚自习)[：:](.+)$/, out: m => m[2] + m[1] },
  // 学习方法指导：体育  →  体育
  { re: /^学习方法指导[：:](.+)$/, out: m => m[1] },
];
function timetableDisplayName(name) {
  const s = String(name == null ? '' : name).trim();
  if (!s) return s;
  for (const rule of TT_PREFIX_RULES) {
    const m = s.match(rule.re);
    if (m) return rule.out(m);
  }
  return s;
}
// 只换每行的第 3 个字段（名称），时间和类型原样不动
function withDisplayNames(tt) {
  if (!tt || typeof tt !== 'object') return tt;
  const out = {};
  for (const day of Object.keys(tt)) {
    const rows = tt[day];
    if (!Array.isArray(rows)) { out[day] = rows; continue; }
    out[day] = rows.map(row => {
      if (!Array.isArray(row) || row.length < 3) return row;
      const copy = row.slice();
      copy[2] = timetableDisplayName(row[2]);
      return copy;
    });
  }
  return out;
}

/* 中午排了课就把这一段拆开（v2.34 维护者要求）。
 *
 * 平时中午是**一整段**「11:15–12:40 午餐 + 午休」，午休连着吃完就能歇着；
 * 但只要有人把一节课换到中午（换课时类型会一起换过来，这一行的类型变成 lesson），
 * 中午就不再是"一整段午休"了，而要拆成：
 *     11:15–11:50  午餐 + 午休
 *     11:50–12:30  这节课（类型 lesson → 客户端会正常提醒上课）
 *     12:30–12:40  课间
 *
 * 为什么放在**展示层**（只改这里返回给前端的 timetable，不动 baseTimetable、更不写回存储）：
 *   · 换课的坐标是 {day, idx}，写在原始课表上的；一旦把拆出来的三行写进存储，
 *     所有换课的 idx 全部错位，等于把历史换课记录全废掉
 *   · 拆出来的只是"怎么看"，课表编辑页拿的还是 baseTimetable（原始那一段）
 *   · 客户端（CourseFloat）读的就是这个接口的 timetable，所以它自动拿到拆好的三段，
 *     11:50 那节按普通课处理 —— 有上课提醒、会算进"下一节"
 *
 * 判据是**时间跨度**而不是"哪一行"：只要一节课横跨 11:50–12:30（正常一节课 40 分钟
 * 永远碰不到这个条件），就按上面的三段拆。这样维护者把中午整段改成别的起止时间也照样成立。 */
const NOON_LUNCH_END = '11:50';
const NOON_CLASS_END = '12:30';
function hhmmToMin(t) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '').trim());
  return m ? (Number(m[1]) * 60 + Number(m[2])) : NaN;
}
function splitNoonLessons(tt) {
  if (!tt || typeof tt !== 'object') return tt;
  const lunchEnd = hhmmToMin(NOON_LUNCH_END);
  const classEnd = hhmmToMin(NOON_CLASS_END);
  const out = {};
  for (const day of Object.keys(tt)) {
    const rows = tt[day];
    if (!Array.isArray(rows)) { out[day] = rows; continue; }
    const list = [];
    for (const row of rows) {
      const isLesson = Array.isArray(row) && row.length >= 4 && row[3] === 'lesson';
      const a = isLesson ? hhmmToMin(row[0]) : NaN;
      const b = isLesson ? hhmmToMin(row[1]) : NaN;
      if (!isLesson || !(a <= lunchEnd && b >= classEnd)) { list.push(row); continue; }
      if (a < lunchEnd) list.push([row[0], NOON_LUNCH_END, '午餐 + 午休', 'noon']);
      list.push([NOON_LUNCH_END, NOON_CLASS_END, row[2], 'lesson']);
      if (b > classEnd) list.push([NOON_CLASS_END, row[1], '课间', 'break']);
    }
    out[day] = list;
  }
  return out;
}

app.get('/api/timetable', (req, res) => {
  const s = store.getSettings();
  const term = memo.getTermInfo();
  const termWeek = term.configured ? term.week : null;
  // 返回"应用换课之后"的课表；同时给出原始课表与换课清单，供管理端编辑
  const r = swaps.resolveTimetable(s.timetable || null, s.swaps || [], termWeek);
  // 展示层依次做三件事：口语序名称 → 中午拆段 → 晚自习/晚餐规则（周一至四晚自习、周五16:10放学）
  // 顺序有讲究：换课先做完，晚间规则才裁剪，所以换到晚上的课按晚间安排处理。
  const display = ttRules.deriveForDisplay(splitNoonLessons(withDisplayNames(r.timetable)));
  res.json({
    timetable: display,   // 展示用
    baseTimetable: s.timetable || null,
    swaps: s.swaps || [],
    appliedIds: r.applied.map(x => x.id),
    skipped: r.skipped.map(x => ({ id: x.swap.id, reason: x.reason })),
    termWeek,
    // 调休支持：客户端靠这两个字段决定"今天该显示周几的课"
    makeup: makeupMap(),
    today: todayStr(),
    todaySchoolDay: schoolDayOf(todayStr()),
  });
});
// 换课管理（仅超管）：新增 / 删除
app.post('/api/timetable/swaps', requireLevel(2), (req, res) => {
  const s = store.getSettings();
  const term = memo.getTermInfo();
  const cleaned = swaps.cleanSwapInput(req.body || {}, term.configured ? term.week : null);
  if (cleaned.error) return res.status(400).json({ error: cleaned.error });
  // 校验引用的时段确实存在（基于原始课表）
  const base = s.timetable || null;
  if (!base) return res.status(400).json({ error: '请先保存课表后再设置换课' });
  for (const pos of [cleaned.a, cleaned.b]) {
    const row = base[pos.day] && base[pos.day][pos.idx];
    if (!row) return res.status(400).json({ error: `周${pos.day} 的第 ${pos.idx + 1} 个时段不存在` });
  }
  const list = Array.isArray(s.swaps) ? s.swaps.slice() : [];
  // 同一条换课（两个时段相同且模式/周次相同）不重复添加
  const dup = list.some(x => x.mode === cleaned.mode && Number(x.week) === Number(cleaned.week)
    && ((x.a.day === cleaned.a.day && x.a.idx === cleaned.a.idx && x.b.day === cleaned.b.day && x.b.idx === cleaned.b.idx)
     || (x.a.day === cleaned.b.day && x.a.idx === cleaned.b.idx && x.b.day === cleaned.a.day && x.b.idx === cleaned.a.idx)));
  if (dup) return res.status(400).json({ error: '这条换课已经存在' });
  // 同一对时段若已有其他换课，两条同时生效会互相抵消（换两次等于没换）——尤其是"临时换课后
  // 又设为永久"时结果与直觉相反。不阻止（"下个月再换回来"是合法需求），但必须明确告知。
  const pk = p => `${p.day}:${p.idx}`;
  const sameKey = [pk(cleaned.a), pk(cleaned.b)].sort().join('|');
  const conflict = list.find(x => [pk(x.a), pk(x.b)].sort().join('|') === sameKey);
  const item = {
    id: Date.now(),
    a: cleaned.a, b: cleaned.b, mode: cleaned.mode, week: cleaned.week,
    by: req.user.display_name,
    at: new Date().toLocaleString('zh-CN', { hour12: false }),
    note: String((req.body || {}).note || '').trim().slice(0, 60),
  };
  list.push(item);
  store.updateSettings({ swaps: list });
  const da = ['', '一', '二', '三', '四', '五'][cleaned.a.day], db = ['', '一', '二', '三', '四', '五'][cleaned.b.day];
  auth.log(req.user.username, 'add_swap', `#${item.id}`,
    `周${da}第${cleaned.a.idx + 1}节 ⇄ 周${db}第${cleaned.b.idx + 1}节（${cleaned.mode === 'perm' ? '永久' : '仅第' + cleaned.week + '周'}）`);
  broadcast({ type: 'timetable' });
  res.json({
    ok: true, swap: item, swaps: list,
    conflict: conflict ? {
      id: conflict.id, mode: conflict.mode, week: conflict.week,
      warning: `同一对时段已有一条换课（${conflict.mode === 'perm' ? '永久生效' : '仅第 ' + conflict.week + ' 周'}），两条同时生效会互相抵消、等于没换。若想把「仅生效一次」改成「永久」，请先删除那一条。`,
    } : undefined,
  });
});
app.delete('/api/timetable/swaps/:id', requireLevel(2), (req, res) => {
  const id = Number(req.params.id);
  const s = store.getSettings();
  const list = (Array.isArray(s.swaps) ? s.swaps : []).filter(x => x.id !== id);
  store.updateSettings({ swaps: list });
  auth.log(req.user.username, 'del_swap', `#${id}`, '');
  broadcast({ type: 'timetable' });
  res.json({ ok: true, swaps: list });
});
// 保存课表（管理员及以上）：{ timetable: {1..5: [[起,止,名称,类型],...]} }；timetable:null 恢复默认
app.put('/api/timetable', requireLevel(1), (req, res) => {
  const tt = (req.body || {}).timetable;
  if (tt === null || tt === undefined) {
    store.updateSettings({ timetable: null });
    auth.log(req.user.username, 'set_timetable', '', '恢复默认课表');
    broadcast({ type: 'timetable' });
    return res.json({ ok: true });
  }
  if (typeof tt !== 'object' || Array.isArray(tt)) return res.status(400).json({ error: '课表格式错误' });
  // 类型：普通课 / 课间 / 午餐 / 活动 / 自习（自习不算课程）/ 晚餐休息
  const TYPES = ['lesson', 'break', 'noon', 'activity', 'selfstudy', 'dinner'];
  const out = {};
  for (const key of Object.keys(tt)) {
    const d = Number(key);
    if (!(d >= 1 && d <= 5)) return res.status(400).json({ error: '星期无效（仅 1~5）' });
    if (!Array.isArray(tt[key])) return res.status(400).json({ error: `周${d} 数据格式错误` });
    if (tt[key].length > 80) return res.status(400).json({ error: `周${d} 时段过多` });
    const rows = [];
    for (const r of tt[key]) {
      if (!Array.isArray(r) || r.length < 4) return res.status(400).json({ error: '时段格式错误' });
      const [s, e, name, type] = [String(r[0]), String(r[1]), String(r[2] || ''), String(r[3])];
      if (!/^\d{2}:\d{2}$/.test(s) || !/^\d{2}:\d{2}$/.test(e)) return res.status(400).json({ error: '时间格式应为 HH:MM' });
      if (s >= e) return res.status(400).json({ error: `开始时间需早于结束时间（${name || s}）` });
      if (!name.trim() || name.trim().length > 30) return res.status(400).json({ error: '名称需为 1~30 字' });
      if (!TYPES.includes(type)) return res.status(400).json({ error: '类型无效' });
      rows.push([s, e, name.trim(), type]);
    }
    out[d] = rows;
  }
  store.updateSettings({ timetable: out });
  // 课表结构变了可能让已有换课引用不到时段 → 清理失效的换课，避免留下"幽灵换课"
  const cur = store.getSettings();
  const swapList = Array.isArray(cur.swaps) ? cur.swaps : [];
  const valid = swapList.filter(sw => {
    if (!sw || !sw.a || !sw.b) return false;
    const ra = out[sw.a.day] && out[sw.a.day][sw.a.idx];
    const rb = out[sw.b.day] && out[sw.b.day][sw.b.idx];
    return !!(ra && rb);
  });
  if (valid.length !== swapList.length) {
    store.updateSettings({ swaps: valid });
    auth.log(req.user.username, 'set_timetable', '', `清理失效换课 ${swapList.length - valid.length} 条`);
  }
  auth.log(req.user.username, 'set_timetable', '', `days=${Object.keys(out).length}`);
  broadcast({ type: 'timetable' });
  res.json({ ok: true, removedSwaps: swapList.length - valid.length });
});

/* ---------------- 技术支持页（个人介绍，可编辑，仅超管维护） ---------------- */
// 读取支持页内容（所有人可看）：未设置时为 null（前端用内置默认内容渲染）
app.get('/api/support', (req, res) => {
  res.json({ profile: store.getSettings().supportProfile || null });
});
// 保存支持页内容（仅超管）：{ profile: {name,role,tagline,contacts[],intro[],skills[],project{...}} }
app.put('/api/support', requireLevel(2), (req, res) => {
  const p = (req.body || {}).profile;
  if (p === null || p === undefined) { // 恢复默认
    store.updateSettings({ supportProfile: null });
    auth.log(req.user.username, 'set_support', '', '恢复默认介绍');
    return res.json({ ok: true });
  }
  if (!p || typeof p !== 'object' || Array.isArray(p)) return res.status(400).json({ error: '数据格式错误' });
  const str = v => (v === undefined || v === null) ? '' : String(v);
  const item = (x, iconL, labelL, valueL, urlL, noteL) => ({
    icon: str(x.icon).trim().slice(0, iconL),
    label: str(x.label).trim().slice(0, labelL),
    value: str(x.value).trim().slice(0, valueL),
    url: str(x.url).trim().slice(0, urlL),
    note: str(x.note).trim().slice(0, noteL),
  });
  const clean = {
    name: str(p.name).trim().slice(0, 30),
    role: str(p.role).trim().slice(0, 60),
    tagline: str(p.tagline).trim().slice(0, 200),
    contacts: Array.isArray(p.contacts) ? p.contacts.slice(0, 12).map(x => item(x, 8, 30, 200, 500, 60)) : [],
    intro: Array.isArray(p.intro) ? p.intro.slice(0, 20).map(x => str(x).trim().slice(0, 2000)).filter(Boolean) : [],
    skills: Array.isArray(p.skills) ? p.skills.slice(0, 40).map(x => str(x).trim().slice(0, 50)).filter(Boolean) : [],
    project: (p.project && typeof p.project === 'object') ? {
      title: str(p.project.title).trim().slice(0, 80),
      subtitle: str(p.project.subtitle).trim().slice(0, 120),
      desc: str(p.project.desc).trim().slice(0, 2000),
      tags: Array.isArray(p.project.tags) ? p.project.tags.slice(0, 12).map(x => str(x).trim().slice(0, 30)).filter(Boolean) : [],
    } : null,
  };
  if (!clean.name) return res.status(400).json({ error: '姓名不能为空' });
  store.updateSettings({ supportProfile: clean });
  auth.log(req.user.username, 'set_support', '', `name=${clean.name}`);
  res.json({ ok: true, profile: clean });
});

/* ---------------- 收支·赞助 ---------------- */
// 收支记录（所有人可看）
app.get('/api/finance', (req, res) => {
  const list = store.allFinances().sort((a, b) => {
    // 按日期倒序，同日按 id 倒序
    return (b.date || '').localeCompare(a.date || '') || b.id - a.id;
  });
  // 汇总：总收入/总支出/余额
  let income = 0, expense = 0;
  for (const f of list) {
    if (f.type === 'income') income += Number(f.amount) || 0;
    else expense += Number(f.amount) || 0;
  }
  res.json({ records: list, summary: { income, expense, balance: income - expense } });
});
// 添加收支（仅超管）
app.post('/api/finance', requireLevel(2), (req, res) => {
  const { date, type, amount, desc } = req.body || {};
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: '日期格式错误' });
  if (type !== 'income' && type !== 'expense') return res.status(400).json({ error: '类型无效' });
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) return res.status(400).json({ error: '金额需为正数' });
  const f = store.addFinance({
    date, type, amount: Math.round(amt * 100) / 100,
    desc: String(desc || '').trim().slice(0, 200),
    by: req.user.display_name,
  });
  auth.log(req.user.username, 'add_finance', `#${f.id}`, `${type} ${f.amount} ${f.desc}`);
  broadcast({ type: 'finance' });
  res.json({ ok: true, record: f });
});
// 删除收支（仅超管）
app.delete('/api/finance/:id', requireLevel(2), (req, res) => {
  const id = Number(req.params.id);
  const exists = store.allFinances().some(f => f.id === id);
  if (!exists) return res.status(404).json({ error: '记录不存在' });
  store.deleteFinance(id);
  auth.log(req.user.username, 'del_finance', `#${id}`, '');
  broadcast({ type: 'finance' });
  res.json({ ok: true });
});

/* ---------------- 班费（独立于上面的赞助收支；管理员及以上可维护） ---------------- */
app.get('/api/funds', (req, res) => {
  const list = store.allFunds().sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.id - a.id);
  let income = 0, expense = 0;
  for (const f of list) {
    if (f.type === 'income') income += Number(f.amount) || 0;
    else expense += Number(f.amount) || 0;
  }
  res.json({ records: list, summary: { income, expense, balance: income - expense } });
});
app.post('/api/funds', requireLevel(1), (req, res) => {
  const { date, type, amount, desc } = req.body || {};
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: '日期格式错误' });
  if (type !== 'income' && type !== 'expense') return res.status(400).json({ error: '类型无效' });
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) return res.status(400).json({ error: '金额需为正数' });
  const f = store.addFund({
    date, type, amount: Math.round(amt * 100) / 100,
    desc: String(desc || '').trim().slice(0, 200),
    by: req.user.display_name,
  });
  auth.log(req.user.username, 'add_fund', `#${f.id}`, `${type === 'income' ? '收' : '支'} ${f.amount} ${f.desc}`);
  broadcast({ type: 'funds' });
  res.json({ ok: true, record: f });
});
app.delete('/api/funds/:id', requireLevel(1), (req, res) => {
  const id = Number(req.params.id);
  const rec = store.getFund(id);
  if (!rec) return res.status(404).json({ error: '记录不存在' });
  for (const a of (rec.attachments || [])) { try { fs.unlinkSync(path.join(UPLOAD_DIR, a.file)); } catch (_) {} }
  store.deleteFund(id);
  auth.log(req.user.username, 'del_fund', `#${id}`, '');
  broadcast({ type: 'funds' });
  res.json({ ok: true });
});
// 班费凭据图片（管理员及以上；仅图片，≤10MB）
app.post('/api/funds/:id/attachments', requireLevel(1), upload.single('file'), (req, res) => {
  const cleanup = () => { try { if (req.file) fs.unlinkSync(req.file.path); } catch (_) {} };
  const rec = store.getFund(Number(req.params.id));
  if (!rec) { cleanup(); return res.status(404).json({ error: '记录不存在' }); }
  const info = attKindOf(req.file && req.file.originalname);
  if (!info) { cleanup(); return res.status(400).json({ error: '不支持的文件类型' }); }
  if (info.kind !== 'image') { cleanup(); return res.status(400).json({ error: '班费凭据仅支持图片（jpg/png/gif/webp）' }); }
  if (req.file.size > info.max) { cleanup(); return res.status(413).json({ error: `图片不能超过 ${Math.round(info.max / 1024 / 1024)}MB` }); }
  const attId = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const file = `${attId}${info.ext}`;
  fs.renameSync(req.file.path, path.join(UPLOAD_DIR, file));
  const att = {
    id: attId, file, kind: 'image', mime: info.mime,
    name: fixMultipartName(req.file.originalname).slice(0, 80),
    size: req.file.size, by: req.user.display_name,
    at: new Date().toLocaleString('zh-CN', { hour12: false }),
    expiresAt: 'never',
  };
  if (!store.addFundAttachment(Number(req.params.id), att)) {
    try { fs.unlinkSync(path.join(UPLOAD_DIR, file)); } catch (_) {}
    return res.status(404).json({ error: '记录不存在' });
  }
  auth.log(req.user.username, 'add_attachment', `班费#${req.params.id}`, att.name);
  broadcast({ type: 'funds' });
  res.json({ ok: true, attachment: att });
});
app.get('/api/funds/:id/attachments/:attId', requireUser, (req, res) => {
  const att = store.getFundAttachment(Number(req.params.id), req.params.attId);
  if (!att) return res.status(404).json({ error: '图片不存在' });
  const p = path.resolve(path.join(UPLOAD_DIR, att.file));
  if (!p.startsWith(UPLOAD_DIR) || !fs.existsSync(p)) return res.status(404).json({ error: '文件已丢失' });
  res.setHeader('Content-Type', att.mime || 'image/png');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.setHeader('Content-Disposition',
    `inline; filename="img${path.extname(att.file || '')}"; filename*=UTF-8''${encodeURIComponent(att.name || 'image')}`);
  res.sendFile(p);
});
app.delete('/api/funds/:id/attachments/:attId', requireLevel(1), (req, res) => {
  const att = store.getFundAttachment(Number(req.params.id), req.params.attId);
  if (att) {
    try { fs.unlinkSync(path.join(UPLOAD_DIR, att.file)); } catch (_) {}
    store.deleteFundAttachment(Number(req.params.id), req.params.attId);
    auth.log(req.user.username, 'del_attachment', `班费#${req.params.id}`, att.name);
    broadcast({ type: 'funds' });
  }
  res.json({ ok: true });
});

// 今日默认显示覆盖（管理员及以上可读写，仅当天生效，隔天自动失效）
app.get('/api/override', requireLevel(1), (req, res) => {
  const s = store.getSettings();
  const today = memo.ymd(new Date());
  // v2.34：生效区间；旧数据只有 overrideOn（单日），照样按"那天=区间"读
  const from = s.overrideFrom || s.overrideOn || '';
  const to = s.overrideTo || s.overrideOn || '';
  const active = !!from && !!to && today >= from && today <= to;
  const days = (from && to) ? Math.round((new Date(to + 'T00:00:00') - new Date(from + 'T00:00:00')) / 86400000) + 1 : 0;
  res.json({
    active,
    from: active ? from : '',
    to: active ? to : '',
    days: active ? days : 0,
    overrideOn: active ? from : '',
    overrideMemoDate: active ? s.overrideMemoDate : '',
    today,
  });
});
app.put('/api/override', requireLevel(1), (req, res) => {
  const b = req.body || {};
  const { date } = b;
  if (!date) {
    // 空 = 清除覆盖
    store.updateSettings({ overrideOn: '', overrideFrom: '', overrideTo: '', overrideMemoDate: '' });
    auth.log(req.user.username, 'override_memo', 'clear', '取消默认显示');
    return res.json({ ok: true, active: false });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: '日期格式错误' });
  const today = memo.ymd(new Date());
  /* 生效区间（v2.34）：
   *   · 传 to（结束日）→ 用显式区间
   *   · 传 days（天数，含今天）→ 今天 ~ 今天+days-1
   *   · 都不传 → 只今天（和旧行为一致，老页面/老脚本不用改） */
  const from = /^\d{4}-\d{2}-\d{2}$/.test(b.from || '') ? b.from : today;
  let to;
  if (/^\d{4}-\d{2}-\d{2}$/.test(b.to || '')) to = b.to;
  else {
    const days = Math.max(1, Math.min(60, Number(b.days) || 1));
    to = memo.ymd(memo.addDays(new Date(from + 'T00:00:00'), days - 1));
  }
  if (to < from) return res.status(400).json({ error: '结束日期不能早于开始日期' });
  const span = Math.round((new Date(to + 'T00:00:00') - new Date(from + 'T00:00:00')) / 86400000) + 1;
  if (span > 60) return res.status(400).json({ error: '一次最多设置 60 天' });
  store.updateSettings({ overrideOn: '', overrideFrom: from, overrideTo: to, overrideMemoDate: date });
  auth.log(req.user.username, 'override_memo', date, `默认显示（${from} ~ ${to}，共 ${span} 天）`);
  res.json({ ok: true, active: true, from, to, days: span, overrideMemoDate: date, today });
});

/* ---------------- 长作业（持续显示至截止日） ---------------- */
// 有效长作业（所有人可看）：截止日当天及之前返回，过期自动隐藏
app.get('/api/long-homeworks', (req, res) => {
  const today = memo.ymd(new Date());
  const list = (store.getSettings().longHomeworks || [])
    .filter(h => h.due >= today)
    .sort((a, b) => (a.due || '').localeCompare(b.due || ''));
  res.json({ longHomeworks: list });
});
// 添加长作业（管理员及以上）：{ subject, content, due }
app.post('/api/long-homeworks', requireLevel(1), (req, res) => {
  const { subject, content, due } = req.body || {};
  if (!SUBJECTS.includes(subject)) return res.status(400).json({ error: '学科无效' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due || '')) return res.status(400).json({ error: '截止日期格式错误' });
  const text = String(content || '').trim().slice(0, 500);
  if (!text) return res.status(400).json({ error: '作业内容不能为空' });
  const hw = {
    id: Date.now(), subject, content: text, due,
    createdBy: req.user.display_name,
    createdAt: new Date().toLocaleString('zh-CN', { hour12: false }),
  };
  const list = store.getSettings().longHomeworks || [];
  list.push(hw);
  store.updateSettings({ longHomeworks: list });
  auth.log(req.user.username, 'add_long_hw', `${subject} → ${due}`, text.slice(0, 50));
  broadcast({ type: 'longhw' });
  res.json({ ok: true, longHomework: hw });
});
// 删除长作业（管理员及以上）
app.delete('/api/long-homeworks/:id', requireLevel(1), (req, res) => {
  const id = Number(req.params.id);
  const list = (store.getSettings().longHomeworks || []).filter(h => Number(h.id) !== id);
  store.updateSettings({ longHomeworks: list });
  auth.log(req.user.username, 'del_long_hw', `#${id}`, '');
  broadcast({ type: 'longhw' });
  res.json({ ok: true });
});

// 保存单个学科备忘录（管理员及以上）
// 富文本 → 纯文本行（供日志比对"编辑了什么"）
function htmlToLines(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(div|p|li|tr)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, '&')
    .split('\n').map(s => s.trim()).filter(Boolean);
}
// 生成"编辑了什么"的可读摘要：对比旧/新内容，列出新增与删除的条目
function memoDiffDetail(oldContent, newContent) {
  const before = htmlToLines(oldContent);
  const after = htmlToLines(newContent);
  if (before.join('\n') === after.join('\n')) return '（内容未变化）';
  const added = after.filter(l => !before.includes(l));
  const removed = before.filter(l => !after.includes(l));
  const parts = [];
  if (!before.length && after.length) return `新增 ${after.length} 项：${after.slice(0, 3).join('；')}`;
  if (before.length && !after.length) return `清空内容（原有 ${before.length} 项）`;
  if (removed.length) parts.push(`删除：${removed.slice(0, 2).join('；')}`);
  if (added.length) parts.push(`新增：${added.slice(0, 2).join('；')}`);
  if (!parts.length) parts.push('内容修改');
  const s = parts.join(' | ');
  return s.length > 200 ? s.slice(0, 200) + '…' : s;
}
app.post('/api/memo', requireLevel(1), (req, res) => {
  const { date, subject, content } = req.body || {};
  if (!date || !subject) return res.status(400).json({ error: '缺少日期或学科' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: '日期格式错误' });
  if (!SUBJECTS.includes(subject)) return res.status(400).json({ error: '学科无效' });
  const prev = store.getMemo(date, subject);
  const oldContent = prev ? prev.content : '';
  const clean = memo.saveMemo(date, subject, content || '', req.user.display_name);
  auth.log(req.user.username, 'edit_memo', `${date}/${subject}`, memoDiffDetail(oldContent, clean));
  broadcast({ type: 'memo-update', date, subject, by: req.user.username });
  res.json({ ok: true });
});

/* ---------------- 后台 API ---------------- */
// 用户列表：管理员(level1)可看，超管(level2)同
app.get('/api/admin/users', requireLevel(1), (req, res) => {
  // 附上"最后活动"：从操作日志里取每个人最新的一条（含 access 访问记录）。
  // 光看 last_login_at 不够准 —— 会话能挂 7 天，同学登录一次天天用，
  // 那一列却显示成一周前。action 只回原始码，中文名由前端 ACTION_NAMES 翻。
  const seen = store.lastSeenMap();
  const users = store.allUsers().map(u => {
    const s = seen.get(u.username);
    // 与 last_login_at 用同一种本地格式，前端一列里看起来才一致
    return Object.assign({}, u, s
      ? { last_seen_at: s.at.toLocaleString('zh-CN', { hour12: false }), last_seen_action: s.action }
      : {});
  });
  res.json({ users, me: pubUser(req.user) });
});

// 重置账号：管理员只能重置普通用户(level0)；超管可重置所有
app.post('/api/admin/reset-user', requireLevel(1), (req, res) => {
  const userId = (req.body || {}).userId;
  if (!userId) return res.status(400).json({ error: '缺少 userId' });
  const target = store.getUserById(userId);
  if (!target) return res.status(404).json({ error: '用户不存在' });
  if (req.user.role_level < 2 && (target.role_level || 0) !== 0)
    return res.status(403).json({ error: '管理员只能重置普通用户的账号' });

  const newPwd = auth.genPassword(8);
  store.updateUser(userId, {
    password_hash: auth.hashPwd(newPwd),
    position: null, role_level: null, first_login: 1,
  });
  auth.destroyUserSessions(userId);
  auth.log(req.user.username, 'reset_user', target.username, '清空职位与等级，签发新初始密码');
  res.json({ ok: true, newPassword: newPwd, username: target.username, displayName: target.display_name });
});

// 创建用户（仅超管）：自动生成账号 + 随机初始密码
app.post('/api/admin/create-user', requireLevel(2), (req, res) => {
  const { name, studentId } = req.body || {};
  if (!name || !studentId) return res.status(400).json({ error: '请输入姓名和学号' });
  let username;
  try { username = accounts.makeUsername(name, studentId); }
  catch (e) { return res.status(400).json({ error: e.message }); }
  if (store.getUserByUsername(username))
    return res.status(409).json({ error: `账号已存在：${username}` });
  const pwd = auth.genPassword(8);
  store.insertUser({
    username, display_name: name, student_id: String(studentId),
    password_hash: auth.hashPwd(pwd), role_level: null, position: null, first_login: 1,
  });
  auth.log(req.user.username, 'create_user', username, `name=${name}`);
  res.json({ ok: true, username, displayName: name, password: pwd });
});

// 设置用户权限/职位（仅超管）：主职位 + 可选第二职位，按职位自动定级（取两者高的），受名额限制
app.post('/api/admin/set-role', requireLevel(2), (req, res) => {
  const { userId, position, position2 } = req.body || {};
  const target = store.getUserById(userId);
  if (!target) return res.status(404).json({ error: '用户不存在' });
  const p2 = String(position2 || '').trim() || null;
  // 他自己原本占着的职位不算"满员"，否则改职位时会撞上自己
  const exempt = (!target.first_login) ? positionList(target) : [];
  const bad = checkPositions(position, p2, exempt);
  if (bad.error) return res.status(400).json({ error: bad.error });
  const level = levelOfPositions(position, p2);
  store.updateUser(userId, { position, position2: p2, role_level: level, first_login: 0 });
  auth.log(req.user.username, 'set_role', target.username, `position=${position}${p2 ? ' + ' + p2 : ''}, level=${level}`);
  res.json({ ok: true, user: pubUser(store.getUserById(userId)) });
});

// 职位列表（含占用/限额），供后台设权限下拉用（仅超管）
// 限额同样取合并后的值：电教委员改过名额后，设权限下拉里显示的必须是新名额
app.get('/api/admin/positions', requireLevel(2), (req, res) => {
  const limits = effectiveLimits();
  const data = POSITION_ORDER.map(p => {
    const limit = limits[p];
    const used = store.countByPosition(p);
    return { position: p, limit: limit === Infinity ? null : limit, used, available: used < limit };
  });
  res.json({ positions: data });
});

/* 职位名额（仅电教委员）：读取当前生效的名额 + 各职位占用人数。
 * limits 里的 null = 不限名额（'我不是以上职位'），其余都是 1~999 的整数。
 * order 是展示顺序（与首次登录选职位的下拉一致）。 */
app.get('/api/position-limits', requireElecAdmin('职位名额'), (req, res) => {
  res.json({
    limits: limitsForClient(effectiveLimits()),
    used: positionUsage(),
    order: POSITION_ORDER.slice(),
    configurable: CONFIGURABLE_POSITIONS.slice(),   // 能改名额的职位（前端据此决定输入框是否可编辑）
  });
});

/* 保存职位名额（仅电教委员）。body: { limits: { '数学课代表': 5, ... } }
 * 语义是"补丁"：只处理传上来的职位，没传的保持原样；传了默认值的等于恢复默认（删掉覆盖）。
 * 校验一律 400 报错、不做"悄悄修正"：前端以为存成功了、刷新一看没变，那种最难查。 */
app.put('/api/position-limits', requireElecAdmin('职位名额'), (req, res) => {
  const raw = (req.body || {}).limits;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return res.status(400).json({ error: '参数不对' });
  const keys = Object.keys(raw);
  if (!keys.length) return res.status(400).json({ error: '没有要保存的职位名额' });
  const next = { ...limitOverrides() };   // 没被改到的职位保留原来的覆盖值
  const changes = [];
  for (const p of keys) {
    const def = POSITIONS[p];
    if (!def) return res.status(400).json({ error: `职位「${p}」不存在` });
    if (!CONFIGURABLE_POSITIONS.includes(p))   // '我不是以上职位'：本来就不限
      return res.status(400).json({ error: `「${p}」本来就不限名额，不能设置` });
    const n = parseLimitValue(raw[p]);
    if (n === null || n < POSITION_LIMIT_MIN || n > POSITION_LIMIT_MAX)
      return res.status(400).json({ error: `「${p}」的名额必须是 ${POSITION_LIMIT_MIN}~${POSITION_LIMIT_MAX} 的整数` });
    // 不允许改到小于已占用人数：否则会造出"已经超编"的状态，谁都没法收拾
    const used = store.countByPosition(p);
    if (n < used)
      return res.status(400).json({ error: `「${p}」现在已经有 ${used} 个人了，名额不能设成 ${n}` });
    if (n === def.limit) delete next[p];   // 改回默认值 = 删掉覆盖，以后调默认值仍然生效
    else next[p] = n;
    changes.push(`${p} ${n}`);
  }
  store.updateSettings({ positionLimits: next });
  auth.log(req.user.username, 'set_position_limit', '', changes.join('；'));
  // 名额影响的是所有人（首次登录选职位、后台设权限），广播一下
  broadcast({ type: 'positions' });
  res.json({
    ok: true,
    limits: limitsForClient(effectiveLimits()),
    used: positionUsage(),
    order: POSITION_ORDER.slice(),
    configurable: CONFIGURABLE_POSITIONS.slice(),
  });
});

// 操作日志：仅超管
// 操作日志：仅电教委员可看；班主任显示"维护中"，其他显示"权限不足"
// 操作日志：电教委员与超级管理员可查看全部人的操作记录（含编辑内容）
app.get('/api/admin/logs', requireLevel(1), (req, res) => {
  // 仅电教委员可查看操作日志；其他超管（班主任）显示"维护中"，管理员及以下显示"权限不足"
  if (!hasPosition(req.user, '电教委员')) {
    if ((req.user.role_level || 0) >= 2)
      return res.status(503).json({ error: '日志功能维护中，请稍后再试', maintenance: true });
    return res.status(403).json({ error: '权限不足：仅电教委员可查看操作日志' });
  }
  const limit = Math.min(parseInt(req.query.limit, 10) || 200, 1000);
  const logs = store.recentLogs(limit);
  // 操作人显示姓名（display_name）：把 username 映射为姓名，保留 username 供查询
  const nameMap = {};
  for (const u of store.allUsers()) nameMap[u.username] = u.display_name;
  const out = logs.map(l => ({
    ...l,
    actor_name: nameMap[l.actor] || (l.actor === 'system' ? '系统' : l.actor),
  }));
  res.json({ logs: out });
});
// AI 用量统计：仅电教委员
app.get('/api/admin/ai-stats', requireLevel(1), (req, res) => {
  if (!hasPosition(req.user, '电教委员')) return res.status(403).json({ error: '权限不足：AI 管理仅电教委员可访问' });
  const s = store.getSettings();
  const st = (s.aiStats && typeof s.aiStats === 'object') ? s.aiStats : null;
  if (!st) return res.json({ stats: null });
  const nameMap = {};
  for (const u of store.allUsers()) nameMap[String(u.id)] = u.display_name || u.username;
  const byUser = Object.entries(st.byUser || {}).map(([id, v]) => ({
    id, name: nameMap[id] || v.name || ('用户' + id),
    calls: v.calls || 0, inChars: v.inChars || 0, outChars: v.outChars || 0,
    total: (v.inChars || 0) + (v.outChars || 0),
    tokCalls: v.tokCalls || 0, inTok: v.inTok || 0, outTok: v.outTok || 0,
    lastAt: v.lastAt || '',
  })).sort((a, b) => b.calls - a.calls);
  /* 为什么会有"只有次数没有 token"：得让后台说得出原因，不能只显示一句
   * "上游没返回"让人干瞪眼。当前只有两种情况，直接判出来告诉电教委员：
   *   · AstrBot 模式：它的 /api/v1/chat 流里根本没有 usage 帧，拿不到就是拿不到，
   *     换模式才能有 —— 这是接口形态决定的，不是配置错了。
   *   · OpenAI 兼容模式但上游确实没回 usage（少数中转/自建网关会省掉）。 */
  const cfg = aiCfg();
  const mode = cfg.mode === 'astrbot' ? 'astrbot' : 'openai';
  const tokNote = (st.tokCalls || 0) > 0 ? ''
    : (mode === 'astrbot'
      ? '当前是 AstrBot 模式：它的接口不返回 token 用量，所以这里只能统计次数和字数。想看精确 token，需要在「AI 助手」设置里换成「OpenAI 兼容」模式并填一个会返回用量的服务商。'
      : '当前是 OpenAI 兼容模式，但上游这些次都没有回传 usage 字段，只能统计字数。可以在「AI 助手」里点某张卡片的「测试」确认服务商是否支持。');
  res.json({
    stats: {
      calls: st.calls || 0, inChars: st.inChars || 0, outChars: st.outChars || 0,
      total: (st.inChars || 0) + (st.outChars || 0),
      // tokCalls = 有多少次真的从上游拿到了精确 token，前端据此说明覆盖率
      tokCalls: st.tokCalls || 0, inTok: st.inTok || 0, outTok: st.outTok || 0,
      mode, tokNote,
      updatedAt: st.updatedAt || '', byUser,
    },
  });
});

// 原版日志（未加工英文原始数据，仅电教委员，用于排查问题）
app.get('/api/admin/raw-logs', requireLevel(2), (req, res) => {
  if (!hasPosition(req.user, '电教委员'))
    return res.status(403).json({ error: '仅电教委员可查看原版日志' });
  const limit = Math.min(parseInt(req.query.limit, 10) || 1000, 5000);
  res.json({ logs: store.recentLogs(limit) });
});

/* ---------------- 作业附件（通用文件，管理员及以上上传，全员可看） ---------------- */
// 类型自动识别（按扩展名为主，浏览器对 docx 等常给 application/octet-stream）
const UPLOAD_DIR = path.resolve(path.join(path.dirname(config.DB_PATH), 'uploads'));
const ATT_TYPES = {
  image: { max: 10 * 1024 * 1024, label: '图片', exts: {
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp',
  } },
  doc: { max: 100 * 1024 * 1024, label: '文档', exts: {
    '.pdf': 'application/pdf', '.doc': 'application/msword',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xls': 'application/vnd.ms-excel',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.ppt': 'application/vnd.ms-powerpoint',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.txt': 'text/plain', '.md': 'text/markdown',
  } },
  other: { max: 100 * 1024 * 1024, label: '压缩包', exts: {
    '.zip': 'application/zip', '.7z': 'application/x-7z-compressed', '.rar': 'application/x-rar-compressed',
  } },
};
function attKindOf(filename) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  for (const [kind, def] of Object.entries(ATT_TYPES)) {
    if (def.exts[ext]) return { kind, ext, mime: def.exts[ext], max: def.max, label: def.label };
  }
  return null;
}
// busboy 默认按 latin1 解码 multipart 文件名，浏览器发送的 UTF-8 名会变乱码；
// latin1→utf8 重编码对纯 ASCII 名是恒等变换，可无条件套用
function fixMultipartName(name) {
  try { return Buffer.from(String(name || ''), 'latin1').toString('utf8'); }
  catch (_) { return String(name || ''); }
}
function ensureUploadDir() { if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true }); }
const pad2 = n => String(n).padStart(2, '0');
const ymdOf = ts => { const d = new Date(ts); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
// 默认到期：上传日起 3 天（到期日当天仍可看，次日开始被清理）；超管可改为指定日期或 'never' 永久
const ATT_DEFAULT_DAYS = 3;
// multer 实例已在文件前部统一定义（公告与备忘录附件共用）
// 兼容旧版前端（b2.0 及以前）的 base64 JSON 上传：灰度期正式版页面仍可正常上传
const IMG_MIME_TO_EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp' };
function legacyBase64Upload(req, res, body) {
  const { date, subject, name, dataUrl } = body || {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return res.status(400).json({ error: '日期格式错误' });
  if (!SUBJECTS.includes(subject)) return res.status(400).json({ error: '学科无效' });
  const m = String(dataUrl || '').match(/^data:(image\/[a-z+]+);base64,(.+)$/i);
  if (!m) return res.status(400).json({ error: '仅支持图片文件' });
  const mime = m[1].toLowerCase();
  const ext = IMG_MIME_TO_EXT[mime];
  if (!ext) return res.status(400).json({ error: '仅支持 jpg / png / gif / webp' });
  let buf;
  try { buf = Buffer.from(m[2], 'base64'); } catch (_) { return res.status(400).json({ error: '文件内容无效' }); }
  if (buf.length > ATT_TYPES.image.max) return res.status(413).json({ error: '图片不能超过 10MB' });
  ensureUploadDir();
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const file = `${id}${ext}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, file), buf);
  const att = {
    id, file, kind: 'image', mime,
    name: String(name || '').slice(0, 80) || `图片${ext}`,
    size: buf.length, by: req.user.display_name,
    at: new Date().toLocaleString('zh-CN', { hour12: false }),
    expiresAt: ymdOf(Date.now() + ATT_DEFAULT_DAYS * 86400000),
  };
  store.addAttachment(date, subject, att);
  auth.log(req.user.username, 'add_attachment', `${date}/${subject}`, att.name);
  broadcast({ type: 'memo-update', date, subject, by: req.user.username });
  res.json({ ok: true, attachment: att });
}
// 上传（multipart/form-data：date、subject、file）
app.post('/api/attachments', requireLevel(1), upload.single('file'), (req, res) => {
  const cleanup = () => { try { if (req.file) fs.unlinkSync(req.file.path); } catch (_) {} };
  // 非 multipart 请求（旧版 base64 JSON）走兼容通道
  if (!req.file) return legacyBase64Upload(req, res, req.body);
  const { date, subject } = req.body || {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) { cleanup(); return res.status(400).json({ error: '日期格式错误' }); }
  if (!SUBJECTS.includes(subject)) { cleanup(); return res.status(400).json({ error: '学科无效' }); }
  const info = attKindOf(req.file && req.file.originalname);
  if (!info) { cleanup(); return res.status(400).json({ error: '不支持的文件类型（图片 jpg/png/gif/webp，文档 pdf/word/excel/ppt/txt/md，压缩包 zip/7z/rar）' }); }
  if (req.file.size > info.max) { cleanup(); return res.status(413).json({ error: `${info.label}不能超过 ${Math.round(info.max / 1024 / 1024)}MB` }); }
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const file = `${id}${info.ext}`;
  fs.renameSync(req.file.path, path.join(UPLOAD_DIR, file));
  const att = {
    id, file, kind: info.kind, mime: info.mime,
    name: fixMultipartName(req.file.originalname).slice(0, 80),
    size: req.file.size, by: req.user.display_name,
    at: new Date().toLocaleString('zh-CN', { hour12: false }),
    expiresAt: ymdOf(Date.now() + ATT_DEFAULT_DAYS * 86400000),
  };
  store.addAttachment(date, subject, att);
  auth.log(req.user.username, 'add_attachment', `${date}/${subject}`, att.name);
  broadcast({ type: 'memo-update', date, subject, by: req.user.username });
  res.json({ ok: true, attachment: att });
});
// 调整附件到期时间（仅超管）：{ expiresAt: 'YYYY-MM-DD' | 'never' }
app.patch('/api/attachments/:date/:subject/:id', requireLevel(2), (req, res) => {
  const v = String((req.body || {}).expiresAt || '');
  if (v !== 'never' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) return res.status(400).json({ error: '到期格式应为 YYYY-MM-DD 或 never' });
  const att = store.updateAttachment(req.params.date, req.params.subject, req.params.id, { expiresAt: v });
  if (!att) return res.status(404).json({ error: '附件不存在' });
  auth.log(req.user.username, 'set_att_expiry', `${req.params.date}/${req.params.subject}`, `${att.name} → ${v === 'never' ? '永久' : v}`);
  res.json({ ok: true, attachment: att });
});
// 查看/下载附件（登录即可）
app.get('/api/attachments/:date/:subject/:id', requireUser, (req, res) => {
  const att = store.getAttachment(req.params.date, req.params.subject, req.params.id);
  if (!att) return res.status(404).json({ error: '附件不存在' });
  const p = path.resolve(path.join(UPLOAD_DIR, att.file));
  if (!p.startsWith(UPLOAD_DIR) || !fs.existsSync(p)) return res.status(404).json({ error: '文件已丢失' });
  const mime = att.mime || (attKindOf(att.file) || {}).mime || (attKindOf(att.name) || {}).mime || 'application/octet-stream';
  res.setHeader('Content-Type', mime);
  res.setHeader('Cache-Control', 'private, max-age=86400');
  // 图片直接预览；文档/压缩包弹下载。中文文件名用 RFC5987 编码（裸中文 setHeader 会抛错）
  const isImage = (att.kind || 'image') === 'image';
  const ext = path.extname(att.file || '') || '';
  res.setHeader('Content-Disposition',
    `${isImage ? 'inline' : 'attachment'}; filename="download${ext}"; filename*=UTF-8''${encodeURIComponent(att.name || 'file')}`);
  res.sendFile(p); // p 已 resolve 为绝对路径
});
// 删除附件（管理员及以上）
app.delete('/api/attachments/:date/:subject/:id', requireLevel(1), (req, res) => {
  const att = store.getAttachment(req.params.date, req.params.subject, req.params.id);
  if (att) {
    try { fs.unlinkSync(path.join(UPLOAD_DIR, att.file)); } catch (_) {}
    store.deleteAttachment(req.params.date, req.params.subject, req.params.id);
    auth.log(req.user.username, 'del_attachment', `${req.params.date}/${req.params.subject}`, att.name);
  }
  res.json({ ok: true });
});
// multer 错误（文件过大等）统一兜底
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    if (req.file) { try { fs.unlinkSync(req.file.path); } catch (_) {} }
    const msg = err.code === 'LIMIT_FILE_SIZE' ? '文件过大（图片 ≤10MB，文档/压缩包 ≤100MB）' : `上传失败：${err.code}`;
    return res.status(413).json({ error: msg });
  }
  next(err);
});

// 附件过期自动清理（启动时 + 每小时）：优先 expiresAt，旧记录回退"上传时间+3天"
function attExpired(a, todayYmd) {
  if (a.expiresAt === 'never') return false;
  if (a.expiresAt && /^\d{4}-\d{2}-\d{2}$/.test(a.expiresAt)) return a.expiresAt < todayYmd;
  const t = parseEditTime(a.at);
  return t === null ? false : ymdOf(t + ATT_DEFAULT_DAYS * 86400000) < todayYmd;
}
function pruneAttachments() {
  const today = ymdOf(Date.now());
  let removed = 0;
  for (const m of store.allMemos()) {
    if (!Array.isArray(m.attachments) || !m.attachments.length) continue;
    const kept = m.attachments.filter(a => {
      if (attExpired(a, today)) {
        try { fs.unlinkSync(path.join(UPLOAD_DIR, a.file)); } catch (_) {}
        removed++;
        return false;
      }
      return true;
    });
    if (kept.length !== m.attachments.length) store.setAttachments(m.date, m.subject, kept);
  }
  // 顺带清理上传失败遗留的孤儿临时文件（>1 天）
  try {
    for (const f of fs.readdirSync(UPLOAD_DIR)) {
      if (!f.startsWith('tmp-')) continue;
      const st = fs.statSync(path.join(UPLOAD_DIR, f));
      if (Date.now() - st.mtimeMs > 86400000) { fs.unlinkSync(path.join(UPLOAD_DIR, f)); removed++; }
    }
  } catch (_) {}
  if (removed) console.log(`  已自动清理过期附件/临时文件 ${removed} 个`);
}
// 旧附件记录补 mime/kind/expiresAt（幂等）
function migrateAttachments() {
  let n = 0;
  for (const m of store.allMemos()) {
    if (!Array.isArray(m.attachments) || !m.attachments.length) continue;
    let changed = false;
    const list = m.attachments.map(a => {
      if (a.mime && a.kind && a.expiresAt) return a;
      const info = attKindOf(a.name || a.file || '') || attKindOf(a.file || '') || { kind: 'image', ext: path.extname(a.file || '') || '.png', mime: 'image/png' };
      const t = parseEditTime(a.at);
      changed = true;
      return { ...a, kind: info.kind, mime: info.mime, expiresAt: t === null ? ymdOf(Date.now() + 86400000) : ymdOf(t + ATT_DEFAULT_DAYS * 86400000) };
    });
    if (changed) { store.setAttachments(m.date, m.subject, list); n++; }
  }
  if (n) console.log(`  附件元数据已迁移（${n} 条备忘录）`);
}
migrateAttachments();
// 老配置里的"全局接口地址/Key/模型"搬进模型卡片（一次性，幂等）
try { migrateAiModels(); } catch (e) { /* 配置坏了不影响启动，后台重填即可 */ }
pruneAttachments();
setInterval(pruneAttachments, 60 * 60 * 1000);

/* ---------------- 删除账号（仅超管） ---------------- */
app.delete('/api/admin/users/:id', requireLevel(2), (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) return res.status(400).json({ error: '不能删除自己的账号' });
  const target = store.getUserById(id);
  if (!target) return res.status(404).json({ error: '用户不存在' });
  store.deleteUser(id);
  auth.log(req.user.username, 'delete_user', target.username, `删除账号（${target.display_name}）`);
  res.json({ ok: true });
});

/* ---------------- 历史版本（撤销编辑） ---------------- */
// 查看历史（管理员及以上）
app.get('/api/memo-history', requireLevel(1), (req, res) => {
  const { date, subject } = req.query;
  if (!date || !SUBJECTS.includes(subject)) return res.status(400).json({ error: '参数错误' });
  res.json({ history: store.getHistory(date, subject) });
});
// 回滚到指定历史版本（管理员及以上）
app.post('/api/memo-history/restore', requireLevel(1), (req, res) => {
  const { date, subject, index } = req.body || {};
  if (!date || !SUBJECTS.includes(subject)) return res.status(400).json({ error: '参数错误' });
  const history = store.getHistory(date, subject);
  const item = history[Number(index)];
  if (!item) return res.status(400).json({ error: '历史版本不存在' });
  memo.saveMemo(date, subject, item.content, req.user.display_name);
  auth.log(req.user.username, 'restore_memo', `${date}/${subject}`, `恢复至 ${item.time}`);
  broadcast({ type: 'memo-update', date, subject, by: req.user.username });
  res.json({ ok: true, content: item.content });
});

/* ---------------- 假期 / 调休（管理员及以上维护；法定假日可自动同步） ---------------- */
app.get('/api/holidays', (req, res) => {
  res.json({ holidays: store.getSettings().holidays || [] });
});
app.put('/api/holidays', requireLevel(1), (req, res) => {
  const list = (req.body || {}).holidays;
  if (!Array.isArray(list)) return res.status(400).json({ error: '格式错误' });
  if (list.length > 500) return res.status(400).json({ error: '最多 500 条' });
  const out = [];
  for (const h of list) {
    const date = String((h || {}).date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: `日期格式错误：${date}` });
    const item = { date, name: String(h.name || '').trim().slice(0, 30) || (h.type === 'work' ? '调休上课' : '假期'), type: h.type === 'work' ? 'work' : 'off' };
    // 补课日额外记"补周几的课"。只有 1~5 有意义，其它值一律不存
    if (item.type === 'work') {
      const w = parseInt(h.weekday, 10);
      if (w >= 1 && w <= 5) item.weekday = w;
    }
    out.push(item);
  }
  out.sort((a, b) => a.date.localeCompare(b.date));
  store.updateSettings({ holidays: out });
  auth.log(req.user.username, 'set_holidays', '', `n=${out.length}`);
  broadcast({ type: 'holidays' });
  res.json({ ok: true, holidays: out });
});

// 上海市学年校历预设（寒暑假区间，来源：上海市教育委员会历年校历通知，导入后可自行微调）
const HOLIDAY_PRESETS = {
  '2025-2026学年': [
    { name: '寒假', start: '2026-01-17', end: '2026-02-22' },
    { name: '暑假', start: '2026-07-01', end: '2026-08-31' },
  ],
  '2026-2027学年': [
    { name: '寒假', start: '2027-01-23', end: '2027-02-21' },
    { name: '暑假', start: '2027-07-01', end: '2027-08-31' },
  ],
};
// 区间 → 逐日展开（课程表/日历/文本框都只认逐日条目）
function expandRanges(ranges) {
  const out = [];
  for (const r of ranges) {
    const d = new Date(r.start + 'T00:00:00');
    const end = new Date(r.end + 'T00:00:00');
    for (; d <= end; d.setDate(d.getDate() + 1)) {
      out.push({ date: ymdOf(d.getTime()), name: r.name, type: 'off' });
      if (out.length > 400) return out; // 保险丝
    }
  }
  return out;
}
// 合并：新条目按日期覆盖旧条目，其余（如自定义）保留
function mergeHolidays(current, incoming) {
  const map = new Map(current.map(h => [h.date, h]));
  for (const h of incoming) map.set(h.date, h);
  return [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
}
app.get('/api/holidays/presets', requireLevel(1), (req, res) => {
  res.json({ presets: Object.keys(HOLIDAY_PRESETS) });
});
app.post('/api/holidays/preset', requireLevel(1), (req, res) => {
  const year = String((req.body || {}).year || '');
  const ranges = HOLIDAY_PRESETS[year];
  if (!ranges) return res.status(400).json({ error: '预设不存在' });
  const days = expandRanges(ranges);
  const merged = mergeHolidays(store.getSettings().holidays || [], days);
  store.updateSettings({ holidays: merged });
  auth.log(req.user.username, 'import_holiday_preset', year, `n=${days.length}`);
  broadcast({ type: 'holidays' });
  res.json({ ok: true, added: days.length, total: merged.length });
});
// 同步法定节假日+调休（国务院安排，timor.tech 免费接口）
app.post('/api/holidays/sync', requireLevel(1), (req, res) => {
  const year = parseInt((req.body || {}).year, 10);
  if (!(year >= 2020 && year <= 2100)) return res.status(400).json({ error: '年份无效' });
  let done = false;
  const fail = (msg) => { if (!done) { done = true; res.status(502).json({ error: msg }); } };
  const lib = require('https');
  const req2 = lib.request({
    hostname: 'timor.tech', path: `/api/holiday/year/${year}`, method: 'GET',
    headers: { 'User-Agent': 'class-memo-app', Accept: 'application/json' }, timeout: 10000,
  }, (up) => {
    let buf = '';
    up.setEncoding('utf8');
    up.on('data', c => { buf += c; });
    up.on('end', () => {
      if (done) return;
      try {
        const data = JSON.parse(buf);
        const days = data && data.holiday;
        if (data.code !== 0 || !days || typeof days !== 'object') throw new Error('接口返回格式异常');
        const list = Object.entries(days).map(([k, v]) => ({
          date: /^\d{4}-\d{2}-\d{2}$/.test(String(v.date || '')) ? v.date : `${year}-${k}`,
          name: String(v.name || '').trim().slice(0, 30) || (v.holiday ? '假期' : '调休上课'),
          type: v.holiday ? 'off' : 'work', // false = 调休补班日
        })).filter(h => /^\d{4}-\d{2}-\d{2}$/.test(h.date));
        const merged = mergeHolidays(store.getSettings().holidays || [], list);
        store.updateSettings({ holidays: merged });
        auth.log(req.user.username, 'sync_holidays', String(year), `n=${list.length}`);
        broadcast({ type: 'holidays' });
        done = true;
        res.json({ ok: true, synced: list.length, total: merged.length });
      } catch (e) {
        fail(`同步失败：${e.message}`);
      }
    });
  });
  req2.on('error', () => fail('同步失败：网络错误，请稍后再试'));
  req2.on('timeout', () => { req2.destroy(); fail('同步失败：连接超时'); });
  req2.end();
});

/* ---------------- 值日表（周一~周五 × 单/双周，含分工） ---------------- */
// 单元格格式：{ people: '张三、李四', jobs: [{ t: '擦黑板', w: '张三' }, ...] }
// 旧格式（字符串数组）读取时自动归一化为 { people, jobs: [] }
const DEFAULT_DUTY_JOBS = ['擦黑板', '扫地', '排桌椅', '倒垃圾', '关门窗'];
/* 值日格现在只有「任务 + 人员」，不再有单独的"总的值日人员"。
 *
 * 旧数据不能直接丢掉：老格子里 people 是一串名字（不分工），新版没地方显示它。
 * 所以遇到"只有 people、没有 jobs"的格子，把每个名字转成一条名为「值日」的任务，
 * 劳动委员在编辑器里改成真正的分工即可。老格式（纯字符串数组）同样这么转。 */
function normalizeDutyCell(cell) {
  const legacyPeople = Array.isArray(cell)
    ? cell.map(n => String(n).trim()).filter(Boolean).join('、')
    : (cell && typeof cell === 'object' ? String(cell.people || '').trim() : '');
  const jobs = (cell && !Array.isArray(cell) && Array.isArray(cell.jobs) ? cell.jobs : [])
    .slice(0, 10)
    .map(j => ({ t: String((j || {}).t || '').trim().slice(0, 12), w: String((j || {}).w || '').trim().slice(0, 20) }))
    .filter(j => j.t);
  if (!jobs.length && legacyPeople) {
    // 按名字拆成多条，而不是塞进一条 —— 这样每个人都能单独改任务
    legacyPeople.split(/[、,，;；\s]+/).filter(Boolean).slice(0, 10)
      .forEach(name => jobs.push({ t: '值日', w: name.slice(0, 20) }));
  }
  return { jobs };
}
function normalizeDuty(d) {
  if (!d || typeof d !== 'object') return null;
  const week = src => {
    const out = {};
    for (let i = 1; i <= 5; i++) {
      const s = src || {};
      out[i] = normalizeDutyCell(s[i] !== undefined ? s[i] : s[String(i)]);
    }
    return out;
  };
  return { odd: week(d.odd), even: week(d.even) };
}
// 启动迁移：存在旧格式（数组单元格）才写回，幂等
function migrateDuty() {
  const d = store.getSettings().duty;
  if (!d) return;
  const hasLegacy = ['odd', 'even'].some(w => d[w] && Object.values(d[w]).some(Array.isArray));
  if (hasLegacy) {
    store.updateSettings({ duty: normalizeDuty(d) });
    console.log('  值日表数据已迁移为分工格式');
  }
}
app.get('/api/duty', (req, res) => {
  const s = store.getSettings();
  // 学期周次（单双周按学期周算：第1周=单周，第2周=双周…）
  const term = memo.getTermInfo();
  res.json({
    duty: normalizeDuty(s.duty),
    dutyJobs: Array.isArray(s.dutyJobs) ? s.dutyJobs : DEFAULT_DUTY_JOBS,
    termWeek: term.configured ? term.week : null,
    // 今天该按周几的值日算（调休补课日会指向补的那天，放假日 dow=0）
    todaySchoolDay: schoolDayOf(todayStr()),
  });
});
// 设置：{ odd: {'1'~'5': {people, jobs}}, even: {...} }；也兼容旧的纯姓名数组
app.put('/api/duty', requirePerm('duty', 1), (req, res) => {
  const d = (req.body || {}).duty;
  if (d === null) { store.updateSettings({ duty: null }); auth.log(req.user.username, 'set_duty', '', '清除'); return res.json({ ok: true }); }
  if (!d || typeof d !== 'object') return res.status(400).json({ error: '格式错误' });
  const duty = normalizeDuty(d);
  const count = w => Object.values(w).reduce((n, c) => n + c.jobs.length, 0);
  const total = count(duty.odd) + count(duty.even);
  store.updateSettings({ duty });
  auth.log(req.user.username, 'set_duty', '', `条目=${total}`);
  broadcast({ type: 'duty' });
  res.json({ ok: true, duty });
});
// 分工模板（劳动委员/管理员维护，供编辑值日表时快速添加）
app.put('/api/duty-jobs', requirePerm('duty', 1), (req, res) => {
  const jobs = (Array.isArray((req.body || {}).jobs) ? req.body.jobs : [])
    .map(x => String(x || '').trim().slice(0, 12)).filter(Boolean).slice(0, 20);
  store.updateSettings({ dutyJobs: jobs });
  auth.log(req.user.username, 'set_duty_jobs', '', `n=${jobs.length}`);
  res.json({ ok: true, dutyJobs: jobs });
});

/* ---------------- 投票（管理员创建，只显票数） ---------------- */
app.get('/api/votes', requireUser, (req, res) => {
  const me = req.user;
  const list = store.allVotes().sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
  res.json({
    votes: list.map(v => {
      const counts = v.options.map((_, i) => v.ballots.filter(b => b.choice === i).length);
      return {
        id: v.id, title: v.title, options: v.options, counts,
        total: v.ballots.length, endsAt: v.endsAt || '', anonymous: !!v.anonymous,
        createdBy: v.createdBy, created_at: v.created_at,
        voters: v.anonymous ? [] : v.ballots.map(b => b.name),
        myChoice: (v.ballots.find(b => b.userId === me.id) || {}).choice,
        closed: !!(v.endsAt && v.endsAt < memo.ymd(new Date())),
      };
    }),
  });
});
app.post('/api/votes', requireLevel(1), (req, res) => {
  const { title, options, endsAt, anonymous } = req.body || {};
  const t = String(title || '').trim().slice(0, 100);
  if (!t) return res.status(400).json({ error: '标题不能为空' });
  const opts = (Array.isArray(options) ? options : []).map(o => String(o || '').trim().slice(0, 60)).filter(Boolean);
  if (opts.length < 2) return res.status(400).json({ error: '至少需要 2 个选项' });
  if (opts.length > 20) return res.status(400).json({ error: '最多 20 个选项' });
  const v = store.addVote({
    title: t, options: opts, ballots: [], anonymous: !!anonymous,
    endsAt: /^\d{4}-\d{2}-\d{2}$/.test(endsAt || '') ? endsAt : '',
    createdBy: req.user.display_name,
  });
  auth.log(req.user.username, 'add_vote', `#${v.id}`, t);
  broadcast({ type: 'vote' });
  res.json({ ok: true, vote: v });
});
app.post('/api/votes/:id/ballot', requireUser, (req, res) => {
  const id = Number(req.params.id);
  const v = store.getVote(id);
  if (!v) return res.status(404).json({ error: '投票不存在' });
  if (v.endsAt && v.endsAt < memo.ymd(new Date())) return res.status(400).json({ error: '投票已结束' });
  const choice = Number((req.body || {}).choice);
  if (!(choice >= 0 && choice < v.options.length)) return res.status(400).json({ error: '选项无效' });
  v.ballots = v.ballots.filter(b => b.userId !== req.user.id); // 一人一票，可改投
  v.ballots.push({ userId: req.user.id, name: req.user.display_name, choice });
  store.updateVote(id, { ballots: v.ballots });
  auth.log(req.user.username, 'vote', `#${id}`, `choice=${choice}`);
  broadcast({ type: 'vote' });
  res.json({ ok: true });
});
app.delete('/api/votes/:id', requireLevel(1), (req, res) => {
  store.deleteVote(Number(req.params.id));
  auth.log(req.user.username, 'del_vote', `#${req.params.id}`, '');
  broadcast({ type: 'vote' });
  res.json({ ok: true });
});

/* ---------------- 昵称与匿名代号 ----------------
 * 两个是**不同**的东西，别混：
 *   昵称   —— 自愿设置的化名，只在自己开了开关的地方替代真名（实名发言时用）。
 *   匿名代号 —— 系统发的固定 2 位码，**只用在匿名发言**上，作用是让同学能区分
 *             "这是不同的人"，而不是一片「匿名同学」分不清谁是谁。
 * 匿名时**不套用昵称**：昵称虽然也是化名，但它是稳定的，一个人所有匿名帖
 * 都挂同一个昵称，等于把散落的匿名发言串成一条线，匿名就白设了。 */
function anonLabel(code) {
  return code ? '匿名同学 ' + code : '匿名同学';
}
// where: 'wall' | 'dm'，决定看哪个开关
function displayNameAt(user, where) {
  if (!user) return '';
  const nick = String(user.nickname || '').trim();
  if (nick && (where === 'wall' ? user.nicknameWall : user.nicknameDM)) return nick;
  return user.display_name || user.username || '';
}

/* ---------------- 留言墙（可选匿名） ---------------- */
/* 设备信息：优先用前端传来的。前端能等 UA-CH（那是异步的），能分清 Windows 10/11、
 * 能认出伪装成 macOS 的 iPadOS —— 这些从 User-Agent 头直接看不出来。
 * 前端没传（老页面、脚本调用）就退回按 UA 头猜，保证任何情况下都有个值。
 * 只用于展示，不参与任何权限判断。 */
function deviceOf(req) {
  const b = (req.body && typeof req.body === 'object') ? req.body : {};
  const devIn = (b.device && typeof b.device === 'object') ? b.device : {};
  const guess = parseUA(req.headers['user-agent']);
  return {
    os: cleanDevice(devIn.os) || guess.os,
    browser: cleanDevice(devIn.browser) || guess.browser,
  };
}
/* 匿名的署名规则 —— 留言主体和回复**共用这一段**，规则写在两处早晚跑偏。
 * 匿名对所有人都显示"匿名同学 + 代号"，**只有电教委员**看到真名
 * （后面缀个"（匿名）"，表示这条是匿名发的）。这样既保住同学眼里的匿名，
 * 出事了也有据可查。管理员和班主任看到的仍是代号 —— 他们不需要这个能力。 */
function wallAuthorOf(m, me, u) {
  // 匿名时**不套用昵称**：昵称是稳定的，一个人所有匿名发言都挂同一个昵称，
  // 等于把散落的匿名帖串成一条线，匿名就白设了
  if (!m.anonymous) return displayNameAt(u, 'wall') || m.author;
  if (hasPosition(me, '电教委员')) return ((u && u.display_name) || m.author) + '（匿名）';
  return anonLabel(u && u.anonCode);
}
/* 设备信息只给本人看：匿名留言若把设备露出来，"匿名"就没意义了
 * （几个用 iPad 的同学里只有一个人用 Safari，指哪打哪）。
 * 电教委员想追查的话，操作日志里记着，见 add_wall 那条。 */
function wallDeviceOf(m, me) {
  return (m.anonymous && m.userId !== me.id) ? null : (m.device || null);
}
/* 留言单条的对外结构。抽成函数是必要的：详情接口要返回**同一份**结构，
 * 复制一遍早晚跟列表跑偏（这里加了字段、忘了改那边）。 */
function wallView(m, me, userOf, replyCount) {
  const u = userOf(m.userId);
  return {
    id: m.id, content: m.content, anonymous: !!m.anonymous, author: wallAuthorOf(m, me, u),
    // 代号单独给一份：前端要判断"哪些帖子是同一个人发的"时用得上（不暴露 userId）
    anonCode: m.anonymous ? ((u && u.anonCode) || '') : '',
    mine: m.userId === me.id, created_at: m.created_at,
    device: wallDeviceOf(m, me),
    // 推歌：正文里贴的链接自动识别成可播放的卡片 / 图片
    links: m.links || [],
    replyCount: replyCount || 0,
  };
}
// 回复的对外结构：署名和设备可见性都走上面那套，和留言主体一模一样
function wallReplyView(r, me, userOf) {
  const u = userOf(r.userId);
  return {
    id: r.id, postId: r.postId, content: r.content, anonymous: !!r.anonymous,
    author: wallAuthorOf(r, me, u),
    // 代号优先用发帖时存的（电教委员事后改了代号，旧回复仍能对上当时那个人）
    anonCode: r.anonymous ? (r.anonCode || (u && u.anonCode) || '') : '',
    mine: r.userId === me.id, created_at: r.created_at,
    device: wallDeviceOf(r, me),
  };
}
app.get('/api/wall', requireUser, (req, res) => {
  const me = req.user;
  /* 排序按 **id 倒序**（id 是自增的，等于发帖顺序）。
   * 以前是按 created_at 字符串比大小 —— 那串时间是 "2026/9/5 20:41:08" 这种
   * 月、日都不补零的格式，跨月（9 月 → 10 月）和跨日（9 日 → 10 日）比出来的
   * 结果是错的，新留言会被排到旧留言后面，看着就像"没发出来"。
   * id 递增没有这种毛病，同一秒发两条也能分出先后。 */
  const list = store.allWall().sort((a, b) => (b.id || 0) - (a.id || 0));
  // 一次查表，别在 map 里反复 getUserById（留言一多就是 N×4 次线性查找）
  const userCache = new Map();
  const userOf = id => {
    if (!userCache.has(id)) userCache.set(id, store.getUserById(id) || null);
    return userCache.get(id);
  };
  // 回复数也一次扫完：别在 map 里为每条留言再 filter 一遍
  const counts = new Map();
  for (const r of store.allWallReplies()) counts.set(r.postId, (counts.get(r.postId) || 0) + 1);
  res.json({ messages: list.map(m => wallView(m, me, userOf, counts.get(m.id))) });
});
/* 留言详情：帖子本身 + 全部回复。
 * 校验和发回复一样：留言不存在就 404，没有"看别人看不到的留言"这种口子。 */
app.get('/api/wall/:id', requireUser, (req, res) => {
  const me = req.user;
  const id = Number(req.params.id);
  const m = store.allWall().find(x => x.id === id);
  if (!m) return res.status(404).json({ error: '留言不存在' });
  const userCache = new Map();
  const userOf = uid => {
    if (!userCache.has(uid)) userCache.set(uid, store.getUserById(uid) || null);
    return userCache.get(uid);
  };
  const list = store.allWallReplies().filter(r => r.postId === id).sort((a, b) => a.id - b.id);
  res.json({
    post: wallView(m, me, userOf, list.length),
    replies: list.map(r => wallReplyView(r, me, userOf)),
    replyCount: list.length,
  });
});
// 发回复：内容非空、截断 500 字；每人 20 秒最多一条（留言主体是 30 秒，回话通常要连着说几句，所以松一点）
app.post('/api/wall/:id/replies', requireUser, (req, res) => {
  const me = req.user;
  const id = Number(req.params.id);
  const m = store.allWall().find(x => x.id === id);
  if (!m) return res.status(404).json({ error: '留言不存在' });
  const content = String((req.body || {}).content || '').trim().slice(0, 500);
  if (!content) return res.status(400).json({ error: '回复内容不能为空' });
  const last = store.allWallReplies().filter(r => r.userId === me.id).sort((a, b) => b.id - a.id)[0];
  const lastTs = last ? parseEditTime(last.created_at) : null;
  if (lastTs && Date.now() - lastTs < 20 * 1000) return res.status(429).json({ error: '回得太快了，请 20 秒后再试' });
  const anonymous = !!(req.body || {}).anonymous;
  const r = store.addWallReply({
    postId: id, userId: me.id, author: me.display_name, content, anonymous,
    // 代号在发帖时存一份（和留言主体不同：主体是显示时现查），改过代号也能对上当时的人
    anonCode: anonymous ? (me.anonCode || '') : '',
    device: deviceOf(req),
  });
  // 匿名回复对外不显示设备，但日志里留一份 —— 匿名是"对同学匿名"，不是"没人知道"
  auth.log(me.username, 'add_wall_reply', `#${id}/r${r.id}`, anonymous ? '(匿名)' : content.slice(0, 30));
  broadcast({ type: 'wall' });
  res.json({ ok: true, id: r.id, replyCount: store.allWallReplies().filter(x => x.postId === id).length });
});
// 删除回复：本人或管理员及以上（和删除留言一条线）
app.delete('/api/wall/:id/replies/:replyId', requireUser, (req, res) => {
  const rid = Number(req.params.replyId);
  const r = store.getWallReply(rid);
  if (!r || r.postId !== Number(req.params.id)) return res.json({ ok: true });
  const isAdmin = (req.user.role_level || 0) >= 1;
  if (r.userId !== req.user.id && !isAdmin) return res.status(403).json({ error: '只能删除自己的回复' });
  store.deleteWallReply(rid);
  auth.log(req.user.username, 'del_wall_reply', `#${r.postId}/r${rid}`, '');
  broadcast({ type: 'wall' });
  res.json({ ok: true });
});
app.post('/api/wall', requireUser, (req, res) => {
  const content = String((req.body || {}).content || '').trim().slice(0, 500);
  if (!content) return res.status(400).json({ error: '留言内容不能为空' });
  // 频率限制：同一用户 30 秒内只能发一条
  const last = store.allWall().filter(m => m.userId === req.user.id).sort((a, b) => b.id - a.id)[0];
  if (last) {
    const t = String(last.created_at || '').match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})[ T](\d{1,2}):(\d{2}):(\d{2})$/);
    if (t) {
      const ts = new Date(+t[1], +t[2] - 1, +t[3], +t[4], +t[5], +t[6]).getTime();
      if (Date.now() - ts < 30 * 1000) return res.status(429).json({ error: '发得太快了，请 30 秒后再试' });
    }
  }
  const anonymous = !!(req.body || {}).anonymous;
  // 设备信息见 deviceOf()（回复接口共用同一段，别在这儿再抄一遍）
  const device = deviceOf(req);
  const w = store.addWall({
    userId: req.user.id, author: req.user.display_name, content, anonymous, device,
    // 正文里贴的链接自动识别：网易云/QQ音乐/B站 → 可播放卡片，图片后缀 → 直接显示
    links: parseLinks(content),
  });
  // 匿名留言对外不显示设备，但日志里留一份 —— 匿名是"对同学匿名"，不是"没人知道"
  auth.log(req.user.username, 'add_wall', `#${w.id}`,
    `${anonymous ? '(匿名)' : content.slice(0, 30)} [${device.os} · ${device.browser}]`);
  broadcast({ type: 'wall' });
  res.json({ ok: true });
});
// 删除留言：本人或管理员及以上
app.delete('/api/wall/:id', requireUser, (req, res) => {
  const id = Number(req.params.id);
  const m = store.allWall().find(x => x.id === id);
  if (!m) return res.json({ ok: true });
  const isAdmin = (req.user.role_level || 0) >= 1;
  if (m.userId !== req.user.id && !isAdmin) return res.status(403).json({ error: '只能删除自己的留言' });
  store.deleteWall(id);
  // 回复跟着留言一起删：留言没了，回复就永远看不到、也删不掉，只会一直占地方
  store.deleteWallRepliesByPost(id);
  auth.log(req.user.username, 'del_wall', `#${id}`, '');
  broadcast({ type: 'wall' });
  res.json({ ok: true });
});

/* ================= 消息里的链接：自动识别（推歌、图片） =================
 * 同学直接把链接粘进来就行，不用再填什么"附件"字段 —— 少一个字段就少一处填错。
 * **安全红线**：绝不对用户填的网址做 iframe。做法是"认出平台 → 只取 ID →
 * 嵌入地址由我们自己拼"。ID 只允许数字/字母，拼出来的地址不可能被做成钓鱼页。
 * 认不出来的平台一律只当普通链接显示，不给嵌入。 */
const LINK_KINDS = [
  {
    platform: 'netease', name: '网易云音乐', kind: 'audio',
    re: /music\.163\.com\/(?:#\/)?(?:song|m\/song)\?[^#\s]*?\bid=(\d+)/i,
    embed: id => 'https://music.163.com/outchain/player?type=2&id=' + id + '&auto=0&height=66',
    href: id => 'https://music.163.com/#/song?id=' + id,
  },
  {
    platform: 'qqmusic', name: 'QQ音乐', kind: 'audio',
    re: /y\.qq\.com\/n\/ryqq\/songDetail\/([A-Za-z0-9]+)/i,
    embed: id => 'https://i.y.qq.com/n2/m/outchain/player/index.html?songid=' + id,
    href: id => 'https://y.qq.com/n/ryqq/songDetail/' + id,
  },
  {
    platform: 'bilibili', name: '哔哩哔哩', kind: 'video',
    re: /bilibili\.com\/video\/(BV[A-Za-z0-9]{8,12})/i,
    embed: id => 'https://player.bilibili.com/player.html?bvid=' + id + '&autoplay=0&high_quality=1',
    href: id => 'https://www.bilibili.com/video/' + id,
  },
];
// 图片只认"以图片后缀结尾"的地址。不认后缀的话，任何网址都能塞进 <img>，
// 变成给别人挂追踪像素的口子。
const IMG_IN_TEXT = /https?:\/\/[^\s<>"']+\.(?:png|jpe?g|gif|webp|bmp)(?:\?[^\s<>"']*)?/gi;
const URL_IN_TEXT = /https?:\/\/[^\s<>"'）)】]+/gi;

function parseLinks(text) {
  const s = String(text || '');
  const out = [];
  const used = new Set();
  const push = (o) => {
    if (used.has(o.url)) return;
    used.add(o.url);
    if (out.length < 3) out.push(o);   // 最多识别 3 个，多了刷屏
  };
  for (const p of LINK_KINDS) {
    const re = new RegExp(p.re.source, 'gi');
    let m;
    while ((m = re.exec(s))) {
      push({ kind: p.kind, platform: p.platform, name: p.name, id: m[1],
             embed: p.embed(m[1]), href: p.href(m[1]), url: m[0] });
    }
  }
  const imgs = s.match(IMG_IN_TEXT) || [];
  for (const u of imgs) push({ kind: 'image', url: u });
  const urls = s.match(URL_IN_TEXT) || [];
  for (const u of urls) {
    /* 已经被识别成歌曲/视频/图片的，不要再挂一条"普通链接"。
     * 两边的正则截取范围不完全一样（识别平台时匹配的是片段，这里匹配的是完整 URL），
     * 所以不能只靠 url 相等去重，得看谁包含谁。 */
    // 用 includes 而不是 startsWith：识别平台时的正则不含 https:// 前缀，
    // 两边截取范围是"包含"关系而不是"前缀"关系
    const covered = out.some(o => o.kind !== 'link' && (u.includes(o.url) || o.url.includes(u)));
    if (!covered) push({ kind: 'link', url: u });
  }
  return out;
}

// 本地时间字符串，和站内其他地方的时间格式保持一致（"2026/9/19 20:14:33"）
function nowStamp() { return new Date().toLocaleString('zh-CN', { hour12: false }); }

/* ================= 悄悄话（私信） =================
 * 设计要点（都是用户拍板的）：
 *   1. 电教委员**看不到**正常对话，只有被举报的那条才会提交给他。
 *      这条决定了整个功能的信任基础 —— 数据层就不提供"查全部私信"的方法。
 *      唯一的例外是他自己收到的匿名悄悄话（见 POST /reveal）：
 *      那是他本人的信箱，不是别人的聊天记录。
 *   2. 支持匿名，但**匿名是按会话分的**：一个会话要么全程匿名、要么全程实名。
 *      不这么做的话，"先匿名说一句、再实名回一句"会把之前的匿名记录全部暴露，
 *      等于匿名白设了。
 *   3. 会话 id 用不可反推的哈什，不暴露对方的 userId ——
 *      否则收件人拿 id 去用户列表一查就知道是谁发的，匿名同样白设。 */
function threadIdOf(a, b, anonymous) {
  const pair = [String(a), String(b)].sort().join('-');
  return crypto.createHmac('sha256', config.SESSION_SECRET)
    .update(pair + '|' + (anonymous ? 'anon' : 'real'))
    .digest('hex').slice(0, 16);
}
// 我和某个人的全部消息（含我发出去和他发过来的）
function threadMessages(thread) {
  return store.allMessages().filter(m => m.thread === thread).sort((a, b) => a.id - b.id);
}
/* 「我这边删掉了这条」——消息级标记，别人的视图不受影响。
 * 双方都删过同一条时才会物理删除（见 DELETE /api/messages/thread/:thread）。 */
const deletedForMe = (m, meId) => Array.isArray(m.deletedBy) && m.deletedBy.includes(meId);
function blockedList(u) { return Array.isArray(u.blocked) ? u.blocked : []; }
function isBlockedBy(a, b) { return blockedList(a).includes(b.id); }   // a 拉黑了 b

// 联系人：全班（排除自己），标出"我拉黑的"和"拉黑我的"
app.get('/api/messages/contacts', requireUser, (req, res) => {
  const me = req.user;
  const mine = blockedList(me);
  const users = store.allUsers()
    // 未完成首次设置的人（还没选职位、没改密码）不给别人发悄悄话的机会：
    // 这种账号多半是刚建出来还没发下去的，出现在收件人里只会让人发消息给"空气"
    .filter(u => u.id !== me.id && !u.first_login)
    .map(u => ({
      // 名字和会话里保持一致（开了昵称开关就给昵称）；昵称另外单独给一份，前端搜索要用
      id: u.id, name: displayNameAt(u, 'dm'), nickname: u.nickname || '', position: u.position || '',
      // 我拉黑了对方 → 前端显示"已拉黑"并禁止发送
      blocked: mine.includes(u.id),
      // 对方拉黑了我 → 不告诉我是谁拉黑的，只标记"发不过去"，避免互相报复
      blockedMe: isBlockedBy(u, me),
    }));
  res.json({ users, me: { id: me.id, name: me.display_name } });
});

// 会话列表：每个会话的最后一条 + 未读数
app.get('/api/messages', requireUser, (req, res) => {
  const me = req.user;
  const all = store.allMessages();
  const byThread = new Map();
  for (const m of all) {
    if (m.from !== me.id && m.to !== me.id) continue;
    if (deletedForMe(m, me.id)) continue;   // 我删掉的那部分不再出现在我的会话列表里
    if (!byThread.has(m.thread)) byThread.set(m.thread, []);
    byThread.get(m.thread).push(m);
  }
  const list = [];
  for (const [thread, msgs] of byThread) {
    msgs.sort((a, b) => a.id - b.id);
    const last = msgs[msgs.length - 1];
    const otherId = last.from === me.id ? last.to : last.from;
    const other = store.getUserById(otherId);
    const anonymous = !!last.anonymous;
    const unread = msgs.filter(m => m.to === me.id && !m.read_at).length;
    list.push({
      thread,
      /* 匿名会话对收件人显示"匿名同学"（匿名会话不套昵称 —— 匿名就该是匿名的）；
       * 发件人自己当然知道对面是谁，实名会话跟着昵称开关走 */
      name: anonymous && last.to === me.id ? '匿名同学' : (other ? displayNameAt(other, 'dm') : '已注销'),
      anonymous,
      mine: last.from === me.id,
      preview: String(last.text || '').slice(0, 40),
      unread,
      at: last.created_at,
      ts: last.ts || 0,
    });
  }
  list.sort((a, b) => (b.ts || 0) - (a.ts || 0));
  res.json({ threads: list, unread: list.reduce((n, t) => n + t.unread, 0) });
});

app.get('/api/messages/unread', requireUser, (req, res) => {
  const me = req.user;
  const n = store.allMessages().filter(m => m.to === me.id && !m.read_at && !deletedForMe(m, me.id)).length;
  res.json({ unread: n });
});

// 一个会话的完整消息，并把我收到的标记为已读
app.get('/api/messages/thread/:thread', requireUser, (req, res) => {
  const me = req.user;
  const thread = String(req.params.thread || '').slice(0, 32);
  const all = threadMessages(thread);
  if (!all.length || !all.some(m => m.from === me.id || m.to === me.id))
    return res.status(404).json({ error: '会话不存在' });
  // 删过的消息对我不可见：我全删过就等于这个会话不存在（对方再发新的才会重新出现）
  const msgs = all.filter(m => !deletedForMe(m, me.id));
  if (!msgs.length) return res.status(404).json({ error: '会话不存在' });

  const otherId = (msgs[0].from === me.id ? msgs[0].to : msgs[0].from);
  const other = store.getUserById(otherId);
  for (const m of msgs) if (m.to === me.id && !m.read_at) store.updateMessage(m.id, { read_at: nowStamp() });

  /* 匿名会话默认一律显示"匿名同学"，电教委员也一样 ——
   * 真名只能通过下面的 POST /reveal 单独换，这里绝不顺手带出去。
   * canReveal 只是告诉前端"可以显示那个按钮"，不含任何身份信息。 */
  const anonToMe = !!msgs[0].anonymous && msgs[0].to === me.id;

  res.json({
    thread,
    anonymous: !!msgs[0].anonymous,
    // 对方把我拉黑了：还能看历史，但发不出去，得让前端说清楚为什么
    blocked: isBlockedBy(me, otherId),
    blockedMe: other ? isBlockedBy(other, me) : false,
    /* 匿名会话一律"匿名同学"（`（匿名）`那套真名规则只在 reveal 里，见下面），
     * 实名会话的名字跟着昵称开关走。没有缓存，改完昵称这里立刻就是新的。 */
    otherName: anonToMe ? '匿名同学' : (other ? displayNameAt(other, 'dm') : '已注销'),
    canReveal: anonToMe && hasPosition(me, '电教委员') && !!other,
    messages: msgs.map(m => ({
      id: m.id, mine: m.from === me.id, text: m.text,
      at: m.created_at, read: !!m.read_at,
      // 导入进来的历史消息：前端挂个「已导入」标记，免得和当场聊的混在一起分不清
      imported: !!m.imported,
      links: m.links || [],
    })),
  });
});

/* 显示"谁匿名发了悄悄话给我" —— 电教委员专属，且**仅限别人匿名发给他的会话**。
 *
 * 为什么这条口子可以开：那是他自己的信箱，他有资格知道是谁写给他的，
 * 跟"匿名留言墙对他显示真名"是同一个道理。别人之间的匿名悄悄话他没这个口子 ——
 * 下面的四道校验逐条卡死：职位、会话存在、确为匿名、且收件人就是他本人。
 *
 * 为什么做成显式 POST 而不是给 GET 加参数：GET 是会话轮询走的路径，
 * 名字跟着它跑就等于"打开会话顺手把真名发出去"，匿名形同虚设。
 * 现在只有这一条请求会返回名字，而且是按一次按钮才发一次。
 *
 * 这里**刻意不写操作日志**：能调到这个接口的只有电教委员一个人，
 * 记下来的永远是他自己刚才干的事，没有追查价值，白占日志空间（日志只留 7 天）。 */
app.post('/api/messages/thread/:thread/reveal', requireUser, (req, res) => {
  const me = req.user;
  if (!hasPosition(me, '电教委员')) return res.status(403).json({ error: '权限不足' });

  const thread = String(req.params.thread || '').slice(0, 32);
  const msgs = threadMessages(thread);
  if (!msgs.length) return res.status(404).json({ error: '会话不存在' });
  if (!msgs[0].anonymous) return res.status(400).json({ error: '这不是匿名会话' });
  if (msgs[0].to !== me.id) return res.status(403).json({ error: '只能查匿名发给你的会话' });

  const other = store.getUserById(msgs[0].from);
  if (!other) return res.status(404).json({ error: '对方账号已注销' });

  // 和留言墙的写法保持一致：真名 + "（匿名）"，一眼看出这条本来是匿名的
  res.json({ ok: true, name: other.display_name + '（匿名）' });
});

/* 真正落地一条悄悄话。新开会话和回复都走这里。
 * 收件人一律是 Number，调用方负责解析 —— 回复时是"从会话里反查对方"，
 * 前端不需要、也不应该知道匿名会话对面是谁。 */
function deliverMessage(me, to, text, anonymous, res) {
  if (isBlockedBy(me, to)) return res.status(403).json({ error: '你把对方拉黑了，先解除才能发' });
  if (isBlockedBy(to, me)) return res.status(403).json({ error: '消息发送失败' });   // 不暴露"被拉黑"

  const thread = threadIdOf(me.id, to.id, anonymous);

  /* 限流：聊天要能连着说，所以间隔不能像留言墙那样 30 秒；
   * 但也不能没有 —— 防的是"按住回车刷屏"。
   * 只有**互相加了好友**的两个人完全免掉：这俩本来就聊得多，卡他们没意义。
   * 单向好友不算 —— 否则把全班挨个加一遍就等于拿到无限发消息的通行证，防刷屏直接失效。 */
  const now = Date.now();
  if (!isMutual(me, to)) {
    const mineAll = store.allMessages().filter(m => m.from === me.id);
    const lastSame = mineAll.filter(m => m.thread === thread).sort((a, b) => b.id - a.id)[0];
    if (lastSame && lastSame.ts && now - lastSame.ts < 2000)
      return res.status(429).json({ error: '发得太快了，缓一下' });
    const today = ymdOf(now);
    if (mineAll.filter(m => ymdOf(m.ts || 0) === today).length >= 200)
      return res.status(429).json({ error: '今天发的悄悄话太多了（上限 200 条）' });
  }

  const w = store.insertMessage({
    from: me.id, to: to.id, thread, text, anonymous, read_at: null,
    links: parseLinks(text), ts: now,
  });
  // 日志只记"谁给谁发了"，不记内容 —— 内容只有被举报时才该被人看到
  auth.log(me.username, 'send_dm', `@${to.username}`, anonymous ? '(匿名)' : '');

  const delivered = sendTo(to.id, {
    type: 'dm', thread,
    // 名字和会话里显示的保持一致：匿名会话当然还是"匿名同学"，
    // 实名会话跟着昵称开关走（否则弹窗里是真名、点进去是昵称，等于白改）
    fromName: anonymous ? '匿名同学' : displayNameAt(me, 'dm'),
    preview: text.slice(0, 40), at: w.created_at,
  });
  res.json({ ok: true, thread, delivered });
}

// 新开一个会话（必须指定收件人）
app.post('/api/messages', requireUser, (req, res) => {
  const me = req.user;
  const b = req.body || {};
  const toId = Number(b.to);
  const text = String(b.text || '').trim().slice(0, 1000);
  if (!toId) return res.status(400).json({ error: '请选择收件人' });
  if (!text) return res.status(400).json({ error: '内容不能为空' });
  if (toId === me.id) return res.status(400).json({ error: '不能给自己发悄悄话' });
  const to = store.getUserById(toId);
  if (!to) return res.status(404).json({ error: '收件人不存在' });
  deliverMessage(me, to, text, !!b.anonymous, res);
});

/* 在已有会话里回复。按会话 id 回，而不是让对方 id ——
 * 匿名会话里前端根本不知道对面是谁，这个设计顺带也保证了它无从知道。 */
app.post('/api/messages/thread/:thread', requireUser, (req, res) => {
  const me = req.user;
  const thread = String(req.params.thread || '').slice(0, 32);
  const all = threadMessages(thread);
  if (!all.length || !all.some(m => m.from === me.id || m.to === me.id))
    return res.status(404).json({ error: '会话不存在' });
  /* 删过的消息我看不到：对方是谁、匿不匿名都按"还看得见的那些"判。
   * 我全删过时回退到全部消息 —— 会话 id 是双方的 HMAC，取出的仍是同一个人，
   * 这样"我删了记录之后对方再发消息、我照样能回"不会因为我这边是空的而 404。 */
  const msgs = all.filter(m => !deletedForMe(m, me.id));
  const base = msgs.length ? msgs : all;
  const text = String((req.body || {}).text || '').trim().slice(0, 1000);
  if (!text) return res.status(400).json({ error: '内容不能为空' });
  const otherId = base[0].from === me.id ? base[0].to : base[0].from;
  const other = store.getUserById(otherId);
  if (!other) return res.status(404).json({ error: '对方账号已注销' });
  // 都回复了，说明肯定看过前面的内容 —— 顺手标已读，免得对方一直看到"未读"
  for (const m of msgs) if (m.to === me.id && !m.read_at) store.updateMessage(m.id, { read_at: nowStamp() });
  // 匿名属性跟着会话走，不接受前端改写 —— 否则"先匿名再实名"会把之前的匿名全暴露
  deliverMessage(me, other, text, !!base[0].anonymous, res);
});

/* 导出会话：把整段聊天记录打包成 JSON 下载，同学自己留档（换手机、清浏览器数据都不怕丢）。
 * 只导出自己参与的会话 —— 校验和 thread 接口完全一致。
 * 导出的是**对方在会话里显示的名字**：匿名会话对收件人导出成「匿名同学」，
 * 真名不进导出文件（电教委员也一样 —— 查真名只有 reveal 那条路，那条有日志）。 */
app.get('/api/messages/export', requireUser, (req, res) => {
  const me = req.user;
  const thread = String(req.query.thread || '').slice(0, 32);
  const all = threadMessages(thread);
  if (!all.length || !all.some(m => m.from === me.id || m.to === me.id))
    return res.status(404).json({ error: '会话不存在' });
  // 导出的就是"我现在还能看到的"：删掉的那部分不再导出
  const msgs = all.filter(m => !deletedForMe(m, me.id));
  if (!msgs.length) return res.status(404).json({ error: '会话不存在' });
  const otherId = msgs[0].from === me.id ? msgs[0].to : msgs[0].from;
  const other = store.getUserById(otherId);
  const anonToMe = !!msgs[0].anonymous && msgs[0].to === me.id;
  const payload = {
    app: '班级在线平台', version: 1,
    exportedAt: nowStamp(),
    thread,
    withName: anonToMe ? '匿名同学' : (other ? displayNameAt(other, 'dm') : '已注销'),
    messages: msgs.map(m => ({ mine: m.from === me.id, text: m.text, at: m.created_at })),
  };
  auth.log(me.username, 'export_dm', `@${thread}`, `${msgs.length} 条`);
  /* 文件名只留 ASCII：thread 是前端传来的参数，拼进响应头之前必须过一遍 ——
   * 引号或换行能直接撑坏 Content-Disposition（响应头注入）。 */
  const fname = ('chat-' + thread).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 40) || 'chat';
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${fname}.json"`);
  res.send(JSON.stringify(payload, null, 2));
});

/* 导入聊天记录：把导出文件里的 messages 追加进会话。三件必须做的事：
 *   1) 只允许导进自己参与的会话（会话不存在或自己不在里面 → 403），
 *      否则任何人都能往别人的会话里塞消息；
 *   2) 去重：文本 + 时间戳都一样的跳过 —— 同一份文件导两次不该翻倍；
 *   3) 打 imported:true，前端显示「已导入」，历史消息混进当前对话里一眼能认出来。
 * 单次最多 2000 条、正文截断 1000 字（和发消息的上限一致）。 */
app.post('/api/messages/import', requireUser, (req, res) => {
  const me = req.user;
  const b = req.body || {};
  const thread = String(b.thread || '').slice(0, 32);
  const msgs = threadMessages(thread);
  if (!msgs.length || !msgs.some(m => m.from === me.id || m.to === me.id))
    return res.status(403).json({ error: '只能导入你参与的会话' });
  // 前端用 FileReader 读文件时给的是字符串，JSON 和字符串两种都认
  let data = b.data;
  if (typeof data === 'string') { try { data = JSON.parse(data); } catch (_) { data = null; } }
  const incoming = (data && typeof data === 'object' && Array.isArray(data.messages))
    ? data.messages.slice(0, 2000) : [];
  if (!incoming.length) return res.status(400).json({ error: '文件里没有可导入的消息' });
  const otherId = msgs[0].from === me.id ? msgs[0].to : msgs[0].from;
  const other = store.getUserById(otherId);
  if (!other) return res.status(404).json({ error: '对方账号已注销' });

  /* 去重键用 JSON.stringify 拼 [文本, 时间]：文本里可能有任何字符，手写分隔符拼字符串
   * 容易撞（也会引出一堆转义字符）。 */
  const seen = new Set(msgs.map(m => JSON.stringify([m.text, m.created_at])));
  const anonymous = !!msgs[0].anonymous;
  const add = [];
  let skipped = 0;
  for (const raw of incoming) {
    const text = String((raw && raw.text) || '').trim().slice(0, 1000);
    if (!text) { skipped++; continue; }
    const at = String((raw && raw.at) || '').trim().slice(0, 40);
    const key = JSON.stringify([text, at]);
    if (seen.has(key)) { skipped++; continue; }
    seen.add(key);
    const atMs = parseEditTime(at);   // 解析不出来就当没有时间戳
    const mine = !!(raw && raw.mine);
    add.push({
      from: mine ? me.id : otherId,
      to: mine ? otherId : me.id,
      thread, text, anonymous,
      /* 时间沿用文件里的（历史消息要保持原来的时间），认不出来才用现在。
       * ts 也得一起还原：悄悄话的"今天发了多少条"是按 ts 统计的，
       * 导入的 2000 条要是都算今天，导入完当天就一条也发不出去了（上限 200 条）。 */
      created_at: atMs ? at : nowStamp(),
      ts: atMs || 0,
      /* 导入的历史一律标成已读：这些是双方早就看过的内容，
       * 让它们变成未读红点（对方那边还会一下多出几百条）就太吓人了。 */
      read_at: nowStamp(),
      imported: true,
      links: parseLinks(text),
    });
  }
  if (add.length) store.insertMessagesBulk(add);
  auth.log(me.username, 'import_dm', `@${thread}`, `导入 ${add.length} 条，跳过 ${skipped} 条`);
  res.json({ ok: true, added: add.length, skipped, total: msgs.length + add.length });
});

/* 删除聊天记录（删"我这边"的那份）。
 *
 * 为什么不做成"一删全没"：私信是两个人的东西，我删掉不该把对方手机上的记录也抹掉，
 * 更不该让对方发现"聊天记录凭空少了一截"。所以默认只对我隐藏（消息级 deletedBy 标记）。
 * 只有**双方都删过**的会话，才会被物理删除 —— 两个人都不要了，才叫真的没人要。
 *
 * 边界（都有测试盯着，改之前先看）：
 *   · 删完之后对方再发一条：会话重新出现在我的列表里，只有那条新的（旧的我删过，不回来）
 *   · 删除是不可逆的：物理删除之后连服务器上都没有了，重新加好友也找不回来
 *   · 未读红点数、会话列表、导出都跟着"我看得见的那些"走，不会因为我删过就漏算别人的 */
app.delete('/api/messages/thread/:thread', requireUser, (req, res) => {
  const me = req.user;
  const thread = String(req.params.thread || '').slice(0, 32);
  const all = threadMessages(thread);
  if (!all.length || !all.some(m => m.from === me.id || m.to === me.id))
    return res.status(404).json({ error: '会话不存在' });

  const mine = all.filter(m => !deletedForMe(m, me.id));
  for (const m of mine) {
    const list = Array.isArray(m.deletedBy) ? m.deletedBy.slice() : [];
    if (!list.includes(me.id)) list.push(me.id);
    store.updateMessage(m.id, { deletedBy: list });
  }

  // 双方都删过 → 物理删除。判据是"这条消息的两个当事人都在 deletedBy 里"，
  // 不依赖会话里的第 0 条（我可能已经把前几条删光了）。
  const purgeIds = store.allMessages()
    .filter(m => m.thread === thread && Array.isArray(m.deletedBy)
      && m.deletedBy.includes(m.from) && m.deletedBy.includes(m.to))
    .map(m => m.id);
  if (purgeIds.length) store.removeMessages(purgeIds);

  const left = store.allMessages().filter(m => m.thread === thread && !deletedForMe(m, me.id)).length;
  auth.log(me.username, 'del_dm_thread', `@${thread}`,
    `隐藏 ${mine.length} 条${purgeIds.length ? '，双方已删→永久清除 ' + purgeIds.length + ' 条' : ''}`);
  res.json({ ok: true, removed: mine.length, purged: purgeIds.length > 0, purgedCount: purgeIds.length, remaining: left });
});

// 举报：只有被举报的消息（连同所在会话）才会提交给电教委员
app.post('/api/messages/:id/report', requireUser, (req, res) => {
  const me = req.user;
  const m = store.getMessage(Number(req.params.id));
  if (!m) return res.status(404).json({ error: '消息不存在' });
  if (m.to !== me.id && m.from !== me.id) return res.status(403).json({ error: '只能举报你参与的会话' });
  if (m.from === me.id) return res.status(400).json({ error: '不能举报自己发的消息' });
  if (m.reported) return res.json({ ok: true, already: true });

  const reason = String((req.body || {}).reason || '').trim().slice(0, 200);
  store.updateMessage(m.id, { reported: true, reportedBy: me.id, reportedAt: nowStamp(), reportReason: reason });
  // 日志里**不写举报原因**：原因里同学很可能直接抄了被他举报的那句话，
  // 抄进日志就等于在明文日志里留了一份被举报的正文（加密白做）。
  auth.log(me.username, 'report_dm', '#' + m.id, reason ? '(已填写原因)' : '(未填原因)');
  res.json({ ok: true });
});

/* 拉黑 / 解除。可以按 userId（从联系人列表里拉黑），
 * 也可以按 thread（在会话里直接拉黑）—— 后者同样用不着知道对方是谁。 */
app.post('/api/messages/block', requireUser, (req, res) => {
  const me = req.user;
  const b = req.body || {};
  let targetId = Number(b.userId) || 0;
  if (!targetId && b.thread) {
    const msgs = threadMessages(String(b.thread).slice(0, 32));
    if (msgs.length && msgs.some(m => m.from === me.id || m.to === me.id))
      targetId = msgs[0].from === me.id ? msgs[0].to : msgs[0].from;
  }
  const on = !!b.blocked;
  if (!targetId || targetId === me.id) return res.status(400).json({ error: '参数不对' });
  const cur = blockedList(me).filter(x => x !== targetId);
  if (on) cur.push(targetId);
  store.updateUser(me.id, { blocked: cur });
  auth.log(me.username, on ? 'block_user' : 'unblock_user', String(targetId), '');
  res.json({ ok: true, blocked: cur });
});

/* 举报处理（仅电教委员）：只列出被举报的那条 + 它所在的会话上下文。
 * 刻意不提供"看全部私信"的接口 —— 那是这个功能能不能被同学信任的分水岭。 */
app.get('/api/admin/dm-reports', requireElecAdmin('悄悄话管理'), (req, res) => {
  const reports = store.allMessages().filter(m => m.reported).sort((a, b) => b.id - a.id);
  const out = reports.map(m => {
    const from = store.getUserById(m.from);
    const to = store.getUserById(m.to);
    const ctx = threadMessages(m.thread).slice(-20).map(x => ({
      id: x.id, text: x.text, at: x.created_at,
      by: (store.getUserById(x.from) || {}).display_name || '已注销',
      mine: false, reportId: x.id === m.id,
    }));
    return {
      id: m.id, reason: m.reportReason || '', reportedAt: m.reportedAt,
      reporter: (store.getUserById(m.reportedBy) || {}).display_name || '—',
      // 这里给的是**真实姓名**，包括匿名消息的发件人 —— 追责就靠这个
      fromName: from ? from.display_name : '已注销',
      toName: to ? to.display_name : '已注销',
      anonymous: !!m.anonymous,
      text: m.text,
      context: ctx,
    };
  });
  res.json({ reports: out });
});
/* 删除一条被举报的消息（仅电教委员）。删掉后双方都看不到了，用于处理确实违规的内容。
 * 只允许删被举报过的那条 —— 没有"随便删别人私信"的口子。 */
app.delete('/api/messages/:id', requireElecAdmin('悄悄话管理'), (req, res) => {
  const m = store.getMessage(Number(req.params.id));
  if (!m) return res.status(404).json({ error: '消息不存在' });
  if (!m.reported) return res.status(403).json({ error: '只能删除被举报过的消息' });
  store.deleteMessage(m.id);
  auth.log(req.user.username, 'del_dm', '#' + m.id, '删除被举报的悄悄话');
  res.json({ ok: true });
});

// 举报处理完：标记已处理（保留记录，不删消息，方便以后回查）
app.post('/api/admin/dm-reports/:id/done', requireElecAdmin('悄悄话管理'), (req, res) => {
  const id = Number(req.params.id);
  const m = store.getMessage(id);
  if (!m) return res.status(404).json({ error: '消息不存在' });
  store.updateMessage(id, { reportHandled: true });
  auth.log(req.user.username, 'handle_dm_report', '#' + id, '');
  res.json({ ok: true });
});

/* ================= 好友 =================
 * 单向：我加了你，不代表你加了我。全班都是同学，加个好友还要对方点同意太啰嗦。
 * **但实际好处只给"互相都在对方列表里"（mutual）的人** —— 目前只有一条：
 * 发悄悄话免掉限流（见 deliverMessage）。只单向就能免的话，把全班挨个加一遍
 * 就等于拿到无限发消息的通行证，防刷屏直接失效。 */
function friendIdsOf(u) {
  return Array.isArray(u.friends) ? u.friends.filter(Number.isInteger) : [];
}
function isMutual(a, b) { return friendIdsOf(a).includes(b.id) && friendIdsOf(b).includes(a.id); }

/* 好友列表。name 走 displayNameAt(...,'dm')：和他本人在悄悄话里显示的名字保持一致
 * （开了昵称开关就给昵称），nickname 另给一份原始昵称，前端搜索/展示都用得上。 */
app.get('/api/friends', requireUser, (req, res) => {
  const me = req.user;
  const friends = friendIdsOf(me)
    .map(id => store.getUserById(id))
    // 账号被删了、或还没完成首次设置的人不参与社交功能（和悄悄话联系人一个规矩）
    .filter(u => u && !u.first_login)
    .map(u => ({
      id: u.id,
      name: displayNameAt(u, 'dm'),
      position: u.position || '',
      nickname: u.nickname || '',
      online: isOnline(u.id),          // 现在有没有活跃连接
      lastSeenAt: u.lastSeenAt || '',  // 最后一次活动的时间（断线时或 /api/me 顺手记的）
      mutual: friendIdsOf(u).includes(me.id),
      // 对方拉黑了我 → 不告诉我是谁拉黑的，只标记"发不过去"，和联系人列表一个口径
      blockedMe: isBlockedBy(u, me),
    }));
  /* requests 是给"好友申请"预留的位置：当前设计是单向加好友、不需要对方同意，
   * 前端这块 UI 先留着，固定返回空数组（以后真做申请也不用改返回结构）。 */
  res.json({ friends, requests: [] });
});

// 加好友（幂等：加过了再点一次也返回 ok）
app.post('/api/friends', requireUser, (req, res) => {
  const me = req.user;
  const id = Number((req.body || {}).userId);
  if (!id || id === me.id) return res.status(400).json({ error: '参数不对' });
  const target = store.getUserById(id);
  if (!target) return res.status(404).json({ error: '用户不存在' });
  if (target.first_login) return res.status(400).json({ error: '该账号还没完成首次设置' });
  const cur = friendIdsOf(me);
  if (!cur.includes(id)) {
    cur.push(id);
    store.updateUser(me.id, { friends: cur });
    auth.log(me.username, 'add_friend', target.username, '');
  }
  // mutual 让前端能当场提示"对方也加了你"（免限流只认互相）
  res.json({ ok: true, friends: cur, mutual: friendIdsOf(target).includes(me.id) });
});

// 删好友（幂等：本来就不是好友也返回 ok）
app.delete('/api/friends/:userId', requireUser, (req, res) => {
  const me = req.user;
  const id = Number(req.params.userId);
  const cur = friendIdsOf(me);
  if (cur.includes(id)) {
    store.updateUser(me.id, { friends: cur.filter(x => x !== id) });
    const target = store.getUserById(id);
    auth.log(me.username, 'del_friend', target ? target.username : String(id), '');
  }
  res.json({ ok: true, friends: cur.filter(x => x !== id) });
});

/* 搜索全班（加好友用）：姓名 / 昵称 / 账号 / 学号 模糊匹配，大小写不敏感。
 * 和悄悄话联系人一样排除自己、排除未完成首次设置的人（他们不参与任何社交功能）。
 * name 也用 displayNameAt(...,'dm')：开了昵称开关的同学不该在搜索里被真名认出来；
 * 真名仍然参与匹配（不然想按真名找人就没法搜了）。 */
app.get('/api/users/search', requireUser, (req, res) => {
  const me = req.user;
  const q = String(req.query.q || '').trim().toLowerCase().slice(0, 40);
  if (!q) return res.json({ users: [] });
  const mine = friendIdsOf(me);
  const users = store.allUsers()
    .filter(u => u.id !== me.id && !u.first_login)
    .filter(u => [u.display_name, u.nickname, u.username, u.student_id]
      .some(v => String(v == null ? '' : v).toLowerCase().includes(q)))
    .slice(0, 20)   // 最多 20 条：够挑了，给再多反而难找
    .map(u => ({
      id: u.id, name: displayNameAt(u, 'dm'), nickname: u.nickname || '',
      position: u.position || '', isFriend: mine.includes(u.id), isSelf: false,
    }));
  res.json({ users });
});

/* ================= 活动接龙 =================
 * 同学发起一个活动（时间/地点/名额/性别限制），其他人在下面一键报名。
 * 没沿用"投票"是因为数据结构差得远：投票是「一个问题 + 若干选项」，
 * 活动是「一个活动 + 报名名单」，硬套会让两边都变形。 */
const GENDERS = ['any', 'male', 'female'];
app.get('/api/activities', requireUser, (req, res) => {
  const me = req.user;
  const list = store.allActivities().sort((a, b) => (b.ts || 0) - (a.ts || 0));
  res.json({
    myGender: me.gender || '',
    activities: list.map(a => {
      const joined = Array.isArray(a.participants) ? a.participants : [];
      const creator = store.getUserById(a.creator);
      const mine = joined.find(p => p.userId === me.id);
      const canManage = a.creator === me.id || (me.role_level || 0) >= 1;
      return {
        id: a.id, title: a.title, desc: a.desc || '', place: a.place || '',
        date: a.date || '', time: a.time || '', deadline: a.deadline || '',
        capacity: a.capacity || 0, gender: a.gender || 'any',
        creatorName: creator ? creator.display_name : '已注销',
        canManage,
        closed: !!a.closed,
        count: joined.length,
        joined: !!mine,
        myNote: mine ? (mine.note || '') : '',
        /* 名单默认只给姓名 —— 报名列表不需要暴露账号身份。
         * 但"能管理这个活动的人"（发起人/管理员）要能踢人，踢人得用 userId，
         * 所以只对他们带上。 */
        people: joined.map(p => Object.assign({
          name: (store.getUserById(p.userId) || {}).display_name || '已注销',
          note: p.note || '', at: p.at, me: p.userId === me.id,
        }, canManage ? { userId: p.userId } : {})),
        ts: a.ts || 0,
        created_at: a.created_at,
      };
    }),
  });
});

app.post('/api/activities', requireUser, (req, res) => {
  const me = req.user;
  const b = req.body || {};
  const title = String(b.title || '').trim().slice(0, 40);
  if (!title) return res.status(400).json({ error: '请填活动名称' });
  const gender = GENDERS.includes(b.gender) ? b.gender : 'any';
  // 限性别的活动，发起人自己得符合条件，否则会出现"只限女生"却被男生发起
  if (gender !== 'any' && me.gender && me.gender !== gender)
    return res.status(400).json({ error: '你自己不符合这个性别限制' });
  if (gender !== 'any' && !me.gender)
    return res.status(400).json({ error: '请先在「我的」里填一下性别，再发起限性别的活动' });

  const cap = parseInt(b.capacity, 10);
  const a = store.insertActivity({
    title,
    desc: String(b.desc || '').trim().slice(0, 500),
    place: String(b.place || '').trim().slice(0, 40),
    date: /^\d{4}-\d{2}-\d{2}$/.test(b.date) ? b.date : '',
    time: /^\d{1,2}:\d{2}$/.test(b.time) ? b.time : '',
    deadline: /^\d{4}-\d{2}-\d{2}$/.test(b.deadline) ? b.deadline : '',
    capacity: (isNaN(cap) || cap < 0) ? 0 : Math.min(cap, 200),
    gender,
    creator: me.id,
    participants: [],
    closed: false,
    ts: Date.now(),
  });
  auth.log(me.username, 'add_activity', '#' + a.id, title);
  broadcast({ type: 'activities' });
  res.json({ ok: true, id: a.id });
});

app.post('/api/activities/:id/join', requireUser, (req, res) => {
  const me = req.user;
  const a = store.getActivity(Number(req.params.id));
  if (!a) return res.status(404).json({ error: '活动不存在' });
  if (a.closed) return res.status(400).json({ error: '这个活动已经结束了' });
  const people = Array.isArray(a.participants) ? a.participants.slice() : [];
  if (people.some(p => p.userId === me.id)) return res.json({ ok: true, already: true });

  const g = a.gender || 'any';
  if (g !== 'any') {
    if (!me.gender) return res.status(400).json({ error: '这个活动限性别，请先在「我的」里填一下性别' });
    if (me.gender !== g) return res.status(403).json({ error: g === 'male' ? '这个活动仅限男生' : '这个活动仅限女生' });
  }
  if (a.capacity > 0 && people.length >= a.capacity)
    return res.status(400).json({ error: `名额满了（${a.capacity} 人）` });

  people.push({ userId: me.id, note: String((req.body || {}).note || '').trim().slice(0, 20), at: nowStamp() });
  store.updateActivity(a.id, { participants: people });
  auth.log(me.username, 'join_activity', '#' + a.id, a.title);
  broadcast({ type: 'activities' });
  res.json({ ok: true });
});

app.post('/api/activities/:id/leave', requireUser, (req, res) => {
  const me = req.user;
  const a = store.getActivity(Number(req.params.id));
  if (!a) return res.status(404).json({ error: '活动不存在' });
  const people = (Array.isArray(a.participants) ? a.participants : []).filter(p => p.userId !== me.id);
  store.updateActivity(a.id, { participants: people });
  broadcast({ type: 'activities' });
  res.json({ ok: true });
});

// 踢人 / 关闭 / 删除：发起人本人或管理员及以上
app.post('/api/activities/:id/kick', requireUser, (req, res) => {
  const me = req.user;
  const a = store.getActivity(Number(req.params.id));
  if (!a) return res.status(404).json({ error: '活动不存在' });
  if (a.creator !== me.id && (me.role_level || 0) < 1) return res.status(403).json({ error: '只有发起人或管理员能操作' });
  const target = Number((req.body || {}).userId);
  const people = (Array.isArray(a.participants) ? a.participants : []).filter(p => p.userId !== target);
  store.updateActivity(a.id, { participants: people });
  auth.log(me.username, 'kick_activity', '#' + a.id, String(target));
  broadcast({ type: 'activities' });
  res.json({ ok: true });
});

app.post('/api/activities/:id/close', requireUser, (req, res) => {
  const me = req.user;
  const a = store.getActivity(Number(req.params.id));
  if (!a) return res.status(404).json({ error: '活动不存在' });
  if (a.creator !== me.id && (me.role_level || 0) < 1) return res.status(403).json({ error: '只有发起人或管理员能操作' });
  store.updateActivity(a.id, { closed: !a.closed });
  broadcast({ type: 'activities' });
  res.json({ ok: true, closed: !a.closed });
});

app.delete('/api/activities/:id', requireUser, (req, res) => {
  const me = req.user;
  const a = store.getActivity(Number(req.params.id));
  if (!a) return res.status(404).json({ error: '活动不存在' });
  if (a.creator !== me.id && (me.role_level || 0) < 1) return res.status(403).json({ error: '只有发起人或管理员能删除' });
  store.deleteActivity(a.id);
  auth.log(me.username, 'del_activity', '#' + a.id, a.title);
  broadcast({ type: 'activities' });
  res.json({ ok: true });
});

// 自己改性别（「我的」里）
app.put('/api/me/gender', requireUser, (req, res) => {
  const v = String((req.body || {}).gender || '');
  if (!['male', 'female', ''].includes(v)) return res.status(400).json({ error: '参数不对' });
  store.updateUser(req.user.id, { gender: v });
  auth.log(req.user.username, 'set_gender', '', v || '(清空)');
  res.json({ ok: true, gender: v });
});
/* ---------------- 生日 ----------------
 * 只存「月-日」（'MM-DD'），**不存年份**：班级里需要的只是"今天谁生日"，
 * 存了年份等于把年龄公开给全班，没必要。字段可选，留空就任何地方都不显示
 * （主页的生日块只在"今天确实有人生日"时才出现，见 /api/birthday）。
 * 生日那天主页会出现一块看板，同学们在下面接龙送祝福。 */

// 'MM-DD' 且必须是真实存在的日期（2-30、13-01 这种要拦住）
function okBirthday(s) {
  const m = String(s || '').match(/^([0-9]{2})-([0-9]{2})$/);
  if (!m) return false;
  const mo = +m[1], d = +m[2];
  if (mo < 1 || mo > 12 || d < 1) return false;
  // 用闰年 2024 算每月天数：2-29 是合法生日（四年过一次也得让人填）
  const days = new Date(2024, mo, 0).getDate();
  return d <= days;
}
// 今天（服务器本地日期）的 'MM-DD'
function todayMd(now = new Date()) {
  return String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
}
// 今天过生日的同学（含今天，按学号排序；没设生日的自然不在里面）
function birthdayPeopleOf(dateStr) {
  const md = String(dateStr).slice(5);   // 'YYYY-MM-DD' → 'MM-DD'
  return store.allUsers()
    .filter(u => !u.first_login && u.birthday === md)
    .sort((a, b) => (parseInt(a.student_id, 10) || 999) - (parseInt(b.student_id, 10) || 999));
}

app.put('/api/me/birthday', requireUser, (req, res) => {
  const raw = String((req.body || {}).birthday || '').trim();
  if (raw && !okBirthday(raw)) return res.status(400).json({ error: '生日格式应为 月-日，比如 09-26' });
  store.updateUser(req.user.id, { birthday: raw });
  // 日志里**不写具体日期** —— 操作日志是电教委员能翻的，生日属于个人隐私，
  // 记"改过生日"这件事就够了（和悄悄话揭示真名那条一个考虑）。
  auth.log(req.user.username, 'set_birthday', '', raw ? '已设置' : '已清除');
  res.json({ ok: true, user: pubUser(store.getUserById(req.user.id)) });
});

/* 主页生日块要的数据：今天谁生日 + 这一场生日的祝福接龙。
 * 没人过生日时 people 为空，前端据此把整块藏起来（不留一个空壳占地方）。 */
app.get('/api/birthday', requireUser, (req, res) => {
  const me = req.user;
  const today = memo.ymd(new Date());
  const people = birthdayPeopleOf(today).map(u => ({
    id: u.id, name: displayNameAt(u, 'wall'), position: u.position || '',
    isSelf: u.id === me.id, isFriend: friendIdsOf(me).includes(u.id),
  }));
  const wishes = store.wishesOn(today)
    .map(w => {
      const u = store.getUserById(w.userId);
      return { id: w.id, userId: w.userId, name: u ? displayNameAt(u, 'wall') : (w.name || '已注销'), text: w.text, at: w.at, mine: w.userId === me.id };
    })
    .sort((a, b) => (a.at || '').localeCompare(b.at || '') || a.id - b.id);
  const mine = wishes.find(w => w.mine) || null;
  res.json({ date: today, people, wishes, mine });
});

/* 送祝福 / 改祝福（一个人对同一场生日只有一条，再发就是改）。
 * 上限 60 字：接龙是一人一句的场面话，写太长会把别人的祝福挤出屏幕。 */
app.post('/api/birthday/wish', requireUser, (req, res) => {
  const me = req.user;
  const today = memo.ymd(new Date());
  if (!birthdayPeopleOf(today).length) return res.status(400).json({ error: '今天没有人过生日' });
  const text = String((req.body || {}).text || '').trim().slice(0, 60);
  if (!text) return res.status(400).json({ error: '祝福不能为空' });
  const w = store.setWish({ date: today, userId: me.id, name: me.display_name, text, at: nowStamp() });
  auth.log(me.username, 'birthday_wish', `#${w.id}`, '');   // 内容不写日志，省地方
  broadcast({ type: 'birthday' });
  res.json({ ok: true, wish: { id: w.id, userId: w.userId, name: displayNameAt(me, 'wall'), text: w.text, at: w.at, mine: true } });
});

// 撤回自己的祝福（只有本人的能被撤）
app.delete('/api/birthday/wish', requireUser, (req, res) => {
  const today = memo.ymd(new Date());
  const n = store.deleteWish(today, req.user.id);
  if (n) { auth.log(req.user.username, 'birthday_wish_del', '', ''); broadcast({ type: 'birthday' }); }
  res.json({ ok: true, removed: n });
});

/* ---------------- 个人签名 + 资料可见性 ----------------
 * 签名和"给不给别人看"的两个开关是分开的：
 *   · signature    一句话签名（<=30 字，纯文本）
 *   · showSignature 资料面板里显不显示签名（默认显示 —— 写了就是给人看的）
 *   · showBirthday  资料面板里显不显示生日（**默认隐藏** —— 生日是隐私；
 *                   注意这个开关**不影响生日当天的看板**：那天该祝贺还是要祝贺，
 *                   用户的要求就是"隐藏的话只在生日那天上板"）
 * 日志里不写签名内容（和生日一样，属于个人信息）。 */
app.put('/api/me/signature', requireUser, (req, res) => {
  const b = req.body || {};
  const patch = {};
  if (b.signature !== undefined) {
    const s = String(b.signature || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 30);
    patch.signature = s;
  }
  if (b.showSignature !== undefined) patch.showSignature = !!b.showSignature;
  if (b.showBirthday !== undefined) patch.showBirthday = !!b.showBirthday;
  if (!Object.keys(patch).length) return res.status(400).json({ error: '没有要修改的内容' });
  store.updateUser(req.user.id, patch);
  auth.log(req.user.username, 'set_profile_vis', '', Object.keys(patch).filter(k => k !== 'signature').map(k => k + '=' + patch[k]).join(',') || '签名已更新');
  res.json({ ok: true, user: pubUser(store.getUserById(req.user.id)) });
});

/* 好友资料面板：看某个同学的资料（昵称、职位、签名、生日）。
 * 权限：**你得先加对方为好友**（和好友列表一个口径）。
 * 内容按对方的开关给：
 *   · 名字始终显示（用和他私聊时一致的口径：开了昵称开关就是昵称）
 *   · 签名 / 生日各自看对方的开关，关着就返回空串（**不是**返回但前端不显示 ——
 *     关着的字段压根不下发，免得抓包能看见）
 *   · 自己的资料永远完整（自己看自己还有什么可藏的） */
app.get('/api/users/:id/profile', requireUser, (req, res) => {
  const me = req.user;
  const id = Number(req.params.id);
  const target = store.getUserById(id);
  if (!target || target.first_login) return res.status(404).json({ error: '用户不存在' });
  const self = id === me.id;
  if (!self && !friendIdsOf(me).includes(id))
    return res.status(403).json({ error: '只有好友才能查看资料' });
  if (!self && isBlockedBy(target, me))
    return res.status(403).json({ error: '无法查看该同学的资料' });
  const isFriend = friendIdsOf(me).includes(id);
  res.json({
    profile: {
      id: target.id,
      name: displayNameAt(target, 'dm'),
      nickname: target.nickname || '',
      position: target.position || '',
      position2: target.position2 || '',
      // 开了开关才下发；没开就是空串
      signature: (self || target.showSignature !== false) ? (target.signature || '') : '',
      birthday: (self || !!target.showBirthday) ? (target.birthday || '') : '',
      signatureHidden: !self && target.showSignature === false,
      birthdayHidden: !self && !target.showBirthday,
      hasBirthday: !!target.birthday,
      online: isOnline(target.id),
      lastSeenAt: target.lastSeenAt || '',
      mutual: isFriend && friendIdsOf(target).includes(me.id),
      isFriend, self,
      since: '',
    },
  });
});

/* 昵称与展示开关。昵称是可选的，两个开关分别对应"留言墙"和"悄悄话"，
 * 只有打开的那一处才用昵称替代真名 —— 有的同学只想在留言墙用化名，
 * 不想让私聊对象也不知道自己是谁，所以分开两个开关而不是一个总开关。 */
app.put('/api/me/profile', requireUser, (req, res) => {
  const b = req.body || {};
  const patch = {};
  if (b.nickname !== undefined) {
    const nick = String(b.nickname || '').trim().slice(0, 20);
    // 昵称里不留换行/制表：它们会让留言墙的排版错位（而且是纯文本展示，没有别的风险）
    if (/[\n\r\t]/.test(nick)) return res.status(400).json({ error: '昵称不能包含换行或制表符' });
    patch.nickname = nick;
  }
  if (b.nicknameWall !== undefined) patch.nicknameWall = !!b.nicknameWall;
  if (b.nicknameDM !== undefined) patch.nicknameDM = !!b.nicknameDM;
  if (!Object.keys(patch).length) return res.status(400).json({ error: '没有要修改的内容' });
  store.updateUser(req.user.id, patch);
  auth.log(req.user.username, 'set_profile', '', JSON.stringify(patch));
  res.json({ ok: true, user: pubUser(store.getUserById(req.user.id)) });
});

// 管理员改别人的性别
app.post('/api/admin/set-gender', requireLevel(1), (req, res) => {
  const b = req.body || {};
  const v = String(b.gender || '');
  if (!['male', 'female', ''].includes(v)) return res.status(400).json({ error: '参数不对' });
  const target = store.getUserById(Number(b.userId));
  if (!target) return res.status(404).json({ error: '用户不存在' });
  store.updateUser(target.id, { gender: v });
  auth.log(req.user.username, 'set_gender', target.username, v || '(清空)');
  res.json({ ok: true });
});

/* 改某人的匿名代号（仅电教委员）。
 * 为什么要能改：撞码、当事人要求换、或者某人用代号作恶后需要一个干净的身份继续用。
 * 改过的旧代号记进 anonCodeHistory —— 只增不删，否则"以前那个代号是谁"就断线了。 */
app.post('/api/admin/set-anon-code', requireElecAdmin('匿名代号'), (req, res) => {
  const b = req.body || {};
  const target = store.getUserById(Number(b.userId));
  if (!target) return res.status(404).json({ error: '用户不存在' });

  // 留空 = 随机重发一个；给了值就按 1 字母 + 1 数字校验
  let code = String(b.code || '').trim().toUpperCase();
  const taken = new Set(store.allUsers().filter(u => u.id !== target.id).map(u => u.anonCode).filter(Boolean));
  if (code) {
    if (!/^[A-Z][0-9]$/.test(code)) return res.status(400).json({ error: '代号格式应为「1 个字母 + 1 个数字」，如 K7' });
    if (taken.has(code)) return res.status(400).json({ error: `代号 ${code} 已经被别人用了` });
  } else {
    const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ', digits = '23456789';
    for (let i = 0; i < 500 && !code; i++) {
      const c = letters[Math.floor(Math.random() * letters.length)] + digits[Math.floor(Math.random() * digits.length)];
      if (!taken.has(c)) code = c;
    }
    if (!code) return res.status(500).json({ error: '代号已用尽，请手动指定一个' });
  }

  const hist = Array.isArray(target.anonCodeHistory) ? target.anonCodeHistory.slice(-19) : [];
  if (target.anonCode && target.anonCode !== code) {
    hist.push({ code: target.anonCode, until: new Date().toLocaleString('zh-CN', { hour12: false }) });
  }
  store.updateUser(target.id, { anonCode: code, anonCodeHistory: hist });
  auth.log(req.user.username, 'set_anon_code', target.username, `${target.anonCode || '(空)'} → ${code}`);
  res.json({ ok: true, code, history: hist });
});

/* ---------------- AI 助手（网页聊天：服务端代理转发，密钥永不下发） ---------------- */
// 两种模式（后台可切换）：
//   astrbot：直连 AstrBot HTTP API（v4.18+，POST /api/v1/chat，SSE 响应）
//   openai ：任意 OpenAI 兼容接口（/chat/completions，stream: true）
const AI_DEFAULTS = {
  enabled: false, mode: 'astrbot',
  astrbotUrl: '', astrbotKey: '',
  systemPrompt: '', dailyLimit: 20, // 0 = 不限次
  context: true,                    // 让 AI 了解当天班级信息（作业/公告/值日等）
  ctxDays: 7,                       // 作业回溯天数（近 7 天全文，更早的压缩）
  assistantName: '',                // 助手显示名（留空则按模式自动取名）
  // 模型 = 一个卡片一个完整服务商，各自带齐 [显示名/接口地址/API Key/模型ID/供应商/是否默认]。
  // 不能只存模型名：不同厂商的接口地址不一样，地址还是原来那个必然调用失败。
  // 以前还有一套"全局接口地址/Key/模型"兜底，现在取消了 —— 两套配置并存时，
  // 卡片缺字段会悄悄用全局的，看着能跑，实际调的是谁家的接口全靠猜。全部收进卡片更不容易错。
  models: [],
};

/* 可切换的模型 = 一整套服务商配置，而不只是一个模型名。
 * 因为不同厂商的接口地址不一样（DeepSeek 和智谱不是同一个域名），
 * 只换模型名、地址还是原来那个，调用必然失败。
 * 所以每张卡片带齐：显示名 / 接口地址 / API Key / 模型ID / 供应商。
 *
 * id 用显示名派生：同学在下拉框里看到的就是显示名，它必须唯一。
 * 重名时补个序号，保证前端回传的 id 能唯一对应到一张卡片。 */
function sanitizeModels(list) {
  const out = [];
  const seen = new Set();
  const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  for (const raw of (Array.isArray(list) ? list : [])) {
    if (!raw || typeof raw !== 'object') continue;
    const label = str(raw.label, 20);
    const model = str(raw.model, 100);
    if (!label && !model) continue;              // 整张卡片空着就跳过
    const item = {
      label: label || model,
      model: model || label,
      baseUrl: str(raw.baseUrl, 300).replace(/\/+$/, ''),
      apiKey: str(raw.apiKey, 200),
      provider: str(raw.provider, 60),
      isDefault: !!raw.isDefault,
    };
    /* id 必须稳定：它会被前端回传，用来认出"这是原来那张卡片"，
     * 从而在 API Key 留空时保留旧值。所以已有 id 就沿用，
     * 不能按显示名重算 —— 否则电教委员改一下卡片名字，Key 就丢了。 */
    let id = str(raw.id, 40);
    if (!id || seen.has(id)) {
      id = item.label;
      let n = 2;
      while (seen.has(id)) id = item.label + ' (' + (n++) + ')';
    }
    seen.add(id);
    item.id = id;
    out.push(item);
    if (out.length >= 10) break;
  }
  /* 默认模型必须**有且只有一个**：
   * 前端可能因为界面 bug 一个都没勾、或者（理论上）勾了多个。
   * 这里统一收口：勾了多个只认第一个，一个没勾就认第一张卡片。
   * 不这么办的话，"默认"会随卡片顺序漂移，同学看到的默认模型莫名其妙就变了。 */
  if (out.length) {
    const firstMarked = out.findIndex(m => m.isDefault);
    const keep = firstMarked >= 0 ? firstMarked : 0;
    out.forEach((m, i) => { m.isDefault = (i === keep); });
  }
  return out;
}
/* 给前端用的精简版：**接口地址和 Key 都不下发**。
 * sub 是上游的模型 ID（deepseek-chat 这种），放出来是给模型下拉框当副标题用的 ——
 * 两个卡片的显示名起得差不多时，同学看这行才知道区别在哪。它本身不是秘密。 */
function publicModels(models) {
  return (Array.isArray(models) ? models : []).map(m => ({
    id: m.id, label: m.label, sub: String(m.model || ''), isDefault: !!m.isDefault,
  }));
}
// 回填后台表单用：把 key 换成占位符，别把真实 key 发回浏览器
function modelsForAdmin(models) {
  return (Array.isArray(models) ? models : []).map(m => ({
    id: m.id, label: m.label, model: m.model, baseUrl: m.baseUrl || '', provider: m.provider || '',
    isDefault: !!m.isDefault,
    hasKey: !!m.apiKey,   // 只告诉"有没有填"，不回传明文
  }));
}
/* 老配置迁移：以前有"全局接口地址 / API Key / 模型名"，卡片缺字段时会拿它们兜底。
 * 现在取消了全局那套，所以启动时把它们的值**填进还没填的卡片**，
 * 再删掉全局字段 —— 否则用户的卡片会突然全部变成"没填地址"。
 * 一张卡片都没有但有完整全局配置时，就用它生成一张卡片。 */
function migrateAiModels() {
  const s = store.getSettings();
  const c = s.aiChat;
  if (!c || typeof c !== 'object') return 0;
  const url = String(c.baseUrl || '').trim().replace(/\/+$/, '');
  const key = String(c.apiKey || '').trim();
  const model = String(c.model || '').trim();
  if (!url && !key && !model) return 0;
  let n = 0;
  const list = Array.isArray(c.models) ? c.models : [];
  if (list.length) {
    for (const m of list) {
      if (!m || typeof m !== 'object') continue;
      if (!m.baseUrl && url) { m.baseUrl = url; n++; }
      if (!m.apiKey && key) { m.apiKey = key; }
      if (!m.model && model) { m.model = model; }
    }
  } else if (url && key && model) {
    list.push({ id: model, label: model, model, baseUrl: url, apiKey: key, provider: '', isDefault: true });
    n++;
  }
  c.models = sanitizeModels(list);
  delete c.baseUrl; delete c.apiKey; delete c.model;
  store.updateSettings({ aiChat: c });
  return n;
}
/* 选出一张卡片：前端指定的 id 优先，其次"默认"那张，最后退回第一张。
 * id 必须拿配置里的列表查一遍再用 —— 直接信前端的话，
 * 同学可以填任意模型名，拿班里的 Key 去跑别的模型。 */
function pickModel(cfg, wantId) {
  const list = cfg.models || [];
  return list.find(m => m.id === String(wantId || '')) || list.find(m => m.isDefault) || list[0] || null;
}
/* 解析一次调用实际要用的服务商配置。
 * 卡片是唯一来源：缺字段就直接报错并指明是哪张卡片，
 * 不再有"悄悄用全局配置顶上"这种事 —— 那会让人以为配错了也能跑。 */
function resolveProvider(cfg, card) {
  if (cfg.mode === 'astrbot') {
    return (cfg.astrbotUrl && cfg.astrbotKey)
      ? { ok: true }
      : { ok: false, err: 'AI 未配置（AstrBot 地址 / API Key）' };
  }
  if (!card) return { ok: false, err: 'AI 未配置：请先在后台添加一个模型卡片' };
  const miss = [];
  if (!card.baseUrl) miss.push('接口地址');
  if (!card.apiKey) miss.push('API Key');
  if (!card.model) miss.push('模型 ID');
  if (miss.length) return { ok: false, err: `模型「${card.label}」还没填：${miss.join('、')}` };
  return { ok: true, url: card.baseUrl, key: card.apiKey, name: card.model };
}
// 助手默认名字：没自定义就按模式给个合理称呼
const modeLabel = mode => (mode === 'astrbot' ? 'AstrBot' : 'OpenAI 兼容');

/* 从上游响应里挖精确 token 用量。
 * OpenAI 兼容接口在流末尾会回一帧带 usage 的（要 stream_options.include_usage）；
 * 各厂商字段名不一（prompt_tokens/completion_tokens 或 input_tokens/output_tokens），
 * 所以深度找一遍常见键名。一次响应内可能有多轮调用，故累加。
 * 拿不到就返回 null，调用方退回到按字数统计。 */
function extractUsage(o) {
  let inTok = 0, outTok = 0, found = false;
  const seen = new Set();
  (function visit(cur, depth) {
    if (!cur || typeof cur !== 'object' || depth > 4 || seen.has(cur)) return;
    seen.add(cur);
    /* 各家字段名不一样，只认 5 个 snake_case 键会把能拿到的也漏掉：
     *   OpenAI 系  prompt_tokens / completion_tokens
     *   部分厂商   camelCase：promptTokens / completionTokens
     *   Gemini     prompt_token_count / candidates_token_count */
    const pick = (...keys) => { for (const k of keys) if (typeof cur[k] === 'number') return cur[k]; return undefined; };
    const p = pick('prompt_tokens', 'input_tokens', 'promptTokens', 'inputTokens', 'prompt_token_count');
    const c = pick('completion_tokens', 'output_tokens', 'completionTokens', 'outputTokens', 'candidates_token_count');
    const t = pick('total_tokens', 'totalTokens');
    if (typeof p === 'number' || typeof c === 'number' || typeof t === 'number') {
      const pin = Number(p) || 0;
      if (typeof c === 'number') { inTok += pin; outTok += Number(c) || 0; found = true; }
      else if (typeof t === 'number') { inTok += pin; outTok += Math.max(0, Number(t) - pin); found = true; }
      else { inTok += pin; found = true; }
      return;   // 命中一层即止，避免重复计数
    }
    for (const v of Object.values(cur)) visit(v, depth + 1);
  })(o, 0);
  return found ? { inTok, outTok } : null;
}
const assistantNameOf = cfg => cfg.assistantName || modeLabel(cfg.mode);
function aiCfg() { return { ...AI_DEFAULTS, ...(store.getSettings().aiChat || {}) }; }
// 从上游 SSE/JSON 消息中提取文本。
// 返回 { text, mode }：
//   mode='delta'    → text 是新增片段，追加到已有内容后
//   mode='replace'  → text 是完整文本，直接替换已有内容（AstrBot 非流式分段会这样发）
// 兼容两种上游：

//   AstrBot（v4.18+）：{ type:'plain'|'session_id'|'end'|..., data:'文本'|null, streaming:bool, chain_type:'reasoning'|'tool_call'|... }
//     - data 是【字符串】（不是对象）；type='session_id'/'end'/'agent_stats' 无正文
//     - streaming=false 表示这一段是全量文本，需替换而非追加
//     - chain_type='reasoning' 是思维链，不作为正文展示
//   OpenAI 兼容：{ choices:[{ delta:{content} | message:{content} }] }
function extractDelta(o) {
  if (typeof o === 'string') return { text: o, mode: 'delta' };
  if (!o || typeof o !== 'object') return { text: '', mode: 'delta' };

  // ---- AstrBot 形态 ----
  if (o.type === 'session_id' || o.type === 'end' || o.type === 'agent_stats' || o.type === 'message_saved') {
    return { text: '', mode: 'delta' };
  }
  if (typeof o.data === 'string') {
    if (o.type && o.type !== 'plain') return { text: '', mode: 'delta' };   // image/file/record 等附件段
    if (o.chain_type === 'reasoning' || o.chain_type === 'tool_call' || o.chain_type === 'tool_call_result') {
      return { text: '', mode: 'delta' };                                   // 思维链/工具调用不进正文
    }
    return { text: o.data, mode: o.streaming === false ? 'replace' : 'delta' };
  }
  if (o.data && typeof o.data === 'object') {
    // 兜底：某些版本可能把文本包在对象里
    const t = o.data.text || o.data.content || o.data.delta;
    if (typeof t === 'string') return { text: t, mode: o.streaming === false ? 'replace' : 'delta' };
  }

  // ---- OpenAI 兼容形态 ----
  if (o.choices && o.choices[0]) {
    const ch = o.choices[0];
    const d = ch.delta && (ch.delta.content || ch.delta.text);
    if (typeof d === 'string') return { text: d, mode: 'delta' };
    const c = ch.message && (typeof ch.message.content === 'string' ? ch.message.content : '');
    if (c) return { text: c, mode: 'replace' };
    if (typeof ch.text === 'string') return { text: ch.text, mode: 'delta' };
  }

  // ---- 通用兜底 ----
  for (const x of [o.text, o.content, o.delta]) {
    if (typeof x === 'string' && x) return { text: x, mode: 'delta' };
  }
  if (o.message && typeof o.message === 'object') {
    const m = o.message.content || o.message.text;
    if (typeof m === 'string' && m) return { text: m, mode: 'replace' };
  }
  return { text: '', mode: 'delta' };
}
/* 累计 AI 用量（永久统计，不随每日限流重置）。
 *
 * 统计口径是**次数 + 字数**，不是 token —— 这不是偷懒，是 token 在这个架构下没法算准：
 *   AstrBot 的 /api/v1/chat 跑的是它自己那套 agent 循环，一次提问背后可能是多轮 LLM 调用，
 *   真实消耗还包括系统提示、人格设定、工具定义、工具返回结果 —— 这些都在 AstrBot 内部，
 *   我们的接口看不到。之前按"输入字数 ÷1.5 + 输出字数 ÷4"折算，只覆盖了可见的那一小部分，
 *   所以数字明显偏小，还不如不给。字数是我们能完整、精确掌握的部分。
 */
function addAiStats(userId, username, name, m) {
  const s = store.getSettings();
  const stats = (s.aiStats && typeof s.aiStats === 'object') ? s.aiStats : { calls: 0, inChars: 0, outChars: 0, byUser: {} };
  stats.calls = (stats.calls || 0) + 1;
  stats.inChars = (stats.inChars || 0) + (m.inChars || 0);
  stats.outChars = (stats.outChars || 0) + (m.outChars || 0);
  // token 只有上游给了才累加，并用 tokCalls 记录有多少次是真拿到的 ——
  // 后台据此显示覆盖率，避免把"一部分精确 + 一部分没有"的数字当成全部
  if (m.inTok != null || m.outTok != null) {
    stats.tokCalls = (stats.tokCalls || 0) + 1;
    stats.inTok = (stats.inTok || 0) + (m.inTok || 0);
    stats.outTok = (stats.outTok || 0) + (m.outTok || 0);
  }
  stats.byUser = stats.byUser || {};
  const k = String(userId);
  const u = stats.byUser[k] || { name: name || username, calls: 0, inChars: 0, outChars: 0 };
  u.name = name || username || u.name;
  u.calls += 1; u.inChars += (m.inChars || 0); u.outChars += (m.outChars || 0);
  if (m.inTok != null || m.outTok != null) {
    u.tokCalls = (u.tokCalls || 0) + 1;
    u.inTok = (u.inTok || 0) + (m.inTok || 0);
    u.outTok = (u.outTok || 0) + (m.outTok || 0);
  }
  u.lastAt = new Date().toLocaleString('zh-CN', { hour12: false });
  stats.byUser[k] = u;
  stats.updatedAt = new Date().toLocaleString('zh-CN', { hour12: false });
  store.updateSettings({ aiStats: stats });
}
/* 构建班级实时信息（供 AI 了解网站内容：作业/长作业/公告/值日/倒计时/学期进度）
 *
 * 两个日期必须分清，曾经在这里出过 bug：
 *   today    —— 真实日历日期。AI 回答"今天几号/星期几"要用它。
 *   shownDate —— 备忘录页面当前展示的日期。电教委员可以设"今日默认显示"，
 *                而且每天 8:00 前网站也故意显示前一天的作业。同学问"今天有什么作业"
 *                指的通常是这个。
 * 之前只取 shownDate 并标成"今天日期"，于是设置了"今日默认显示 18 号"时，
 * AI 会以为自己活在 18 号 —— 明明真实日期是 19 号。
 *
 * 范围由 aiChat.ctxDays 控制（电教委员在后台设置）。近 7 天给全文，
 * 更早的只列有作业的日期并压缩，避免把几十天没作业的日子也塞进每次请求。
 *
 * lines 声明在 try 外层：任何一段出错都不丢掉已收集的内容（曾因一处 TypeError
 * 导致整个上下文变空、AI 看不到任何网页内容）。
 */
let ctxErrors = [];
const CTX_FULL_DAYS = 7;          // 最近几天给完整内容
const CTX_MEMO_BUDGET = 30000;    // 作业部分的字符上限，超了从最旧的开始丢
function buildClassContext() {
  ctxErrors = [];
  const lines = [];
  try {
    const cfg = aiCfg();
    const days = Math.max(1, Math.min(400, Number(cfg.ctxDays) || 7));
    const nowD = new Date();
    const pad = n => String(n).padStart(2, '0');
    const ymdOf = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const WEEK_CN = ['日', '一', '二', '三', '四', '五', '六'];
    const today = ymdOf(nowD);
    const eff = memo.getEffectiveDate();
    const shownDate = eff.date;
    // 过滤长作业/倒计时用真实日期（它们跟"页面显示哪天"无关）
    const date = today;
    // 平台说明：让 AI 明确自己的身份与网站功能，避免把自己当成微信群机器人
    lines.push('以下是"班级在线平台"网站的实时数据。你是这个平台的 AI 助手。平台功能包括：每日作业备忘录（按学科记录）、班级公告栏、值日表、课程表、班级日历、班级投票、留言墙。同学问到与班级相关的问题时，请以下方数据为准；某类数据当前为空时，请如实说明"目前网站上暂无相关内容"，并引导同学到网站对应页面查看。');
    // 学期进度
    const term = memo.getTermInfo();
    if (term.configured) lines.push(`今天是${term.academicYear}学年第${term.week}周第${term.weekDay}天（开学第${term.dayNo}天，共${term.totalDays}天）`);
    lines.push(`今天日期：${today}（周${WEEK_CN[nowD.getDay()]}）`);
    // 把"真实今天"和"备忘录显示的是哪天"分开讲清楚，否则 AI 会把显示日期当成今天
    if (shownDate !== today) {
      const why = eff.overrideActive ? '管理员设置了"今日默认显示"' : '当前时间在每天 8:00 之前，网站按惯例显示前一天的作业';
      lines.push(`注意：网站「备忘录」页面现在默认展示的是 ${shownDate} 的内容（${why}）。`
        + `这只是页面显示哪一天，不是今天的日期。`
        + `被问到"今天几号""今天星期几"这类问题时，答案必须是 ${today}，不要用 ${shownDate}。`
        + `同学问"今天有什么作业"时，一律以 ${today} 为准（见下面那条速答）；`
        + `只有在同学明确说"网页上显示的那天/昨天/某月某日"时，才按他说的那天答。`);
    }

    /* ---- 「今天有什么作业」的速答 ----
     * 规则（用户定的）：先看今天；今天没有记录，就往前找**最近一次有记录的那天**，
     * 然后老实说"今天没有作业，上一次作业在 N 天前"。
     *
     * 为什么不把这件事丢给模型自己推：上下文里是一长串日期，模型很容易拿错行，
     * 或者干脆把上一次的作业当成今天的报出来。与其指望它推理，不如这里把结论算好。
     * 这个判断只看**真实今天**，与"页面现在显示哪天"无关。 */
    const hasHwOn = (ds) => {
      const mm = memo.getMemoByDate(ds) || {};
      return Object.values(mm).some(m => m && String(m.content || '').trim());
    };
    const todayHasHw = hasHwOn(today);
    let lastHwDate = '', lastHwAgo = -1;
    if (!todayHasHw) {
      for (let i = 1; i <= days; i++) {
        const d = new Date(nowD.getFullYear(), nowD.getMonth(), nowD.getDate() - i);
        if (hasHwOn(ymdOf(d))) { lastHwDate = ymdOf(d); lastHwAgo = i; break; }
      }
    }
    if (todayHasHw) {
      lines.push(`【今日作业速答】今天（${today} 周${WEEK_CN[nowD.getDay()]}）**有**作业记录，明细见下面标注「今天」的那一段。`);
    } else if (lastHwDate) {
      const d = new Date(lastHwDate + 'T00:00:00');
      const agoText = lastHwAgo === 1 ? '昨天' : lastHwAgo === 2 ? '前天' : `${lastHwAgo}天前`;
      lines.push(`【今日作业速答】今天（${today} 周${WEEK_CN[nowD.getDay()]}）**没有**作业记录。`
        + `最近一次有作业的是 ${lastHwDate}（${agoText}，${d.getMonth() + 1}月${d.getDate()}日 周${WEEK_CN[d.getDay()]}），距今 ${lastHwAgo} 天。`
        + `同学问"今天有什么作业"时就这么答：**今天没有作业**，上一次作业在${agoText}（${d.getMonth() + 1}月${d.getDate()}日）。`
        + `**千万不要把 ${lastHwDate} 那天的作业当成今天的作业报给他**；`
        + `他要是追问"那上次留了什么"，再照下面 ${lastHwDate} 那段如实说。`);
    } else {
      lines.push(`【今日作业速答】今天（${today}）没有作业记录，往前 ${days} 天也都没有记录。同学问起就照实说。`);
    }

    /* ---- 作业：近 CTX_FULL_DAYS 天全文，更早的压缩（只列有作业的日期） ---- */
    const memoLines = [];        // 由旧到新
    let hwDays = 0, emptySkipped = 0;
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(nowD.getFullYear(), nowD.getMonth(), nowD.getDate() - i);
      const dstr = ymdOf(d);
      const label = i === 0 ? '今天' : i === 1 ? '昨天' : i === 2 ? '前天'
        : `${d.getMonth() + 1}月${d.getDate()}日 周${WEEK_CN[d.getDay()]}`;
      const memoMap = memo.getMemoByDate(dstr) || {};
      const subs = Object.entries(memoMap).filter(([sj, m]) => m && String(m.content || '').trim());
      const detailed = i < CTX_FULL_DAYS;
      if (!subs.length) {
        // 近期写"无记录"（让 AI 知道数据是全的）；很久以前的空白天直接跳过，省字数
        if (detailed) memoLines.push(`${label}（${dstr}）：无记录`);
        else emptySkipped++;
        continue;
      }
      hwDays++;
      memoLines.push(`${label}（${dstr}）：`);
      const cap = detailed ? 150 : 60;   // 越久越压缩
      for (const [sj, m] of subs) {
        const txt = htmlToLines(m.content).join('；').slice(0, cap);
        memoLines.push(`${sj}：${txt || '（无）'}`);
      }
    }
    if (!hwDays) memoLines.push(`（最近 ${days} 天均无作业记录）`);

    // 超预算就从最旧的日期开始丢：宁可告诉 AI"更早的没给"，也不能悄悄截断
    // 让它以为某天没作业。按日期分块，整块丢，不切在中间。
    const blocks = [];
    for (const l of memoLines) {
      if (/：$/.test(l) || /^（/.test(l)) blocks.push([l]);   // "X月X日（日期）：" 开头新块
      else if (blocks.length) blocks[blocks.length - 1].push(l);
      else blocks.push([l]);
    }
    let memoText = blocks.flat().join('\n');
    let dropped = 0;
    while (memoText.length > CTX_MEMO_BUDGET && blocks.length > 1) {
      blocks.shift(); dropped++;
      memoText = blocks.flat().join('\n');
    }
    lines.push(`【作业记录】以下按时间从早到晚，涵盖最近 ${days} 天` +
      (dropped ? `（因长度限制，最早 ${dropped} 段已省略，如需更早的请直接查看网站）` : '') +
      (emptySkipped ? `；其中 ${emptySkipped} 天无作业记录已略去` : ''));
    lines.push(memoText);
    // 进行中的长作业
    const lhw = (store.getSettings().longHomeworks || []).filter(h => h.due >= date).slice(0, 10);
    if (lhw.length) {
      lines.push('【进行中的长作业】');
      lhw.forEach(h => lines.push(`${h.subject}：${String(h.content).slice(0, 80)}（截止 ${h.due}）`));
    }
    /* 有效公告：全量给（store 里的都是有效的，过期公告会被物理删除）。
     * 曾经只取最新 5 条，同学问"上个月那条通知"时 AI 就答不上来。
     * 注意：原始记录没有 active 字段（那是 GET 响应时附加的），不能按 active 过滤。 */
    const ann = store.allAnnouncements()
      .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
    if (ann.length) {
      lines.push(`【班级公告】共 ${ann.length} 条，从新到旧（网站主页公告栏显示的就是这些）`);
      ann.forEach(a => {
        const when = String(a.created_at || '').slice(0, 10);
        lines.push(`${when ? when + ' ' : ''}${a.title}${a.content ? '：' + String(a.content).replace(/\s+/g, ' ').slice(0, 120) : ''}`);
      });
    } else {
      lines.push('【班级公告】当前没有有效的班级公告（公告由管理员发布后会显示在网站主页）');
    }
    // 今天值日（无数据/周末也明确标注，避免 AI 自行猜测）
    // 用 schoolDayOf 而不是日历星期：调休补课日的值日要按"补的那天"算
    const duty = normalizeDuty(store.getSettings().duty);
    const sd = schoolDayOf(today);
    const dow = sd.dow;
    if (sd.kind === 'makeup') {
      lines.push(`【调休】今天是调休上课日（${sd.name || '补课'}），按周${WEEK_CN[dow]}的课表和值日安排执行，` +
        `不要因为今天是周${WEEK_CN[nowD.getDay()]}就以为不上课。`);
    } else if (sd.kind === 'off') {
      lines.push(`【放假】今天是${sd.name || '假期'}，不上课，也没有值日安排。`);
    }
    if (dow >= 1 && dow <= 5) {
      let dutyText = '';
      if (duty) {
        const parity = (memo.getTermInfo().week || 1) % 2 === 1 ? 'odd' : 'even';
        const cell = duty[parity] && (duty[parity][dow] || duty[parity][String(dow)]);
        if (cell && (cell.jobs || []).length) {
          dutyText = cell.jobs.map(j => `${j.t}：${j.w || '（未填）'}`).join('，');
        }
      }
      lines.push(`【今天值日】${dutyText || '今天没有安排值日'}`);
    } else {
      lines.push('【今天值日】今天不上课，无值日安排');
    }
    // 倒计时：注意 settings.countdowns 是对象 { enabled, items:[...] }，不是数组！
    // （曾因误当数组调用 .filter 抛 TypeError，被外层 catch 吞掉，导致整个上下文变空、
    //   AI 看不到任何网页内容、token 估算也偏少）
    const cdCfgRaw = store.getSettings().countdowns;
    const cdItems = Array.isArray(cdCfgRaw) ? cdCfgRaw
      : (cdCfgRaw && Array.isArray(cdCfgRaw.items) ? cdCfgRaw.items : []);
    // 倒计时也给全量（本来就没几条），不再只取前 3 个
    const cds = cdItems
      .filter(c => c && c.date)
      .sort((a, b) => String(a.date).localeCompare(String(b.date)));
    if (cds.length) {
      lines.push('【重要日期倒计时】');
      cds.forEach(c => {
        const days = Math.round((Date.parse(c.date + 'T00:00:00') - Date.parse(date + 'T00:00:00')) / 86400000);
        lines.push(`${c.label || c.name || '日期'}：${c.date}（${days > 0 ? '还有 ' + days + ' 天' : days === 0 ? '就是今天' : '已过去 ' + (-days) + ' 天'}）`);
      });
    }
  } catch (e) {
    // 绝不静默吞异常：记下来并写入操作日志（电教委员可在后台看到），方便定位
    const msg = String((e && e.message) || e);
    ctxErrors.push(msg);
    try { auth.log('system', 'ai_ctx_error', '', msg.slice(0, 200)); } catch (_) {}
  }
  // 上限要留得比作业预算宽：公告、倒计时、值日这些是固定加入的，
  // 不能被作业部分挤掉。作业部分已经在上面按块裁剪过了。
  return lines.join('\n').slice(0, CTX_MEMO_BUDGET + 8000);
}
// 带诊断信息的上下文（供预览接口使用）
function buildClassContextDebug() {
  const context = buildClassContext();
  return {
    context,
    length: context.length,
    errors: ctxErrors.slice(),
    contextEnabled: aiCfg().context !== false,
  };
}
// 统一的上游调用：onDelta(text, mode) 逐段回调（mode='delta' 追加 / 'replace' 替换）；
// 返回 request 对象（可 destroy 中断）
/* AI 出错日志的节流表：同一条错误 10 分钟内只记一次。
 * 模型欠费/宕掉时全班每个人都发不出消息，逐条记会把 7 天的日志窗口冲没，
 * 真出别的问题时反而查不到了。 */
const aiErrLoggedAt = new Map();

/* 把上游五花八门的报错翻译成同学看得懂的一句话。
 *
 * 上游的原文基本是英文（"Insufficient Balance"、"invalid_api_key"、
 * "Failed to fetch"），直接甩给同学等于没提示 —— 他既看不懂，也不知道该找谁。
 * 所以这里按"**同学接下来该做什么**"分类，而不是照抄错误码。
 *
 * 原文不丢，但只在两种情况下给出去：
 *   · 日志里（电教委员排查用）
 *   · 电教委员自己的页面上（forAdmin 为真时附在末尾）
 * 之所以要卡这一刀：上游偶尔会把请求头里的 Key 回显在错误里，
 * 给同学看没有任何好处，反而等于把班里的密钥泄给全班。
 *
 * 参数：raw=上游原文，status=HTTP 状态码（没有就传 0），
 *       code=网络层错误码（ENOTFOUND 之类），forAdmin=是否附上原文 */
function friendlyAiError(raw, status, code, forAdmin) {
  const text = aiErrorText(raw, status, code);
  const s = String(raw || '');
  if (!forAdmin || !s) return text;
  /* 电教委员要多看一份原文 —— 而且**恰恰是识别出来的那几类最需要**：
   * "余额不足""密钥无效"只有他拿着一手信息才能去改配置。
   * 最初把这段只写在兜底分支里，结果他最常遇到的两种错误反而看不到原文。 */
  return text + `\n\n（只有你能看到）上游原文：${s.slice(0, 160)}`;
}

function aiErrorText(raw, status, code) {
  const s = String(raw || '');
  const low = s.toLowerCase();
  const st = Number(status) || 0;
  const c = String(code || '').toUpperCase();
  const has = (...ws) => ws.some(w => low.includes(w));

  if (has('insufficient balance', 'insufficient_quota', 'exceeded your current quota', 'balance', 'billing', 'no credit', '欠费', '余额')) {
    return '💰 模型额度用完了\n这不是你的问题，是班里的模型账户余额不足。已经告诉电教委员了，充值后就能继续用。';
  }
  if (st === 401 || st === 402) {
    return '🔑 模型密钥无效或已失效\n请联系电教委员到后台「AI 助手」检查这张卡片填的 API Key。';
  }
  if (has('invalid api key', 'invalid_api_key', 'incorrect api key', 'api key not valid', 'unauthorized', 'authentication', '密钥', 'api-key')) {
    return '🔑 模型密钥无效或已失效\n请联系电教委员到后台「AI 助手」检查这张卡片填的 API Key。';
  }
  if (st === 403 || has('permission denied', 'forbidden', 'no permission', '无权')) {
    return '🚫 这个模型没有使用权限\n请联系电教委员确认账号能不能用这个模型。';
  }
  if (st === 404 || has('model not found', 'no such model', 'unknown model', 'does not exist', '找不到模型')) {
    return '🧩 找不到这个模型\n后台配置的「模型 ID」可能写错了，请联系电教委员核对。';
  }
  if (st === 429 || has('rate limit', 'too many requests', 'requests per', '请求过于频繁', '频率')) {
    return '⏳ 问得太快了\n模型服务商在限速，等十几秒再发一次就好。';
  }
  if (has('context length', 'context_length', 'maximum context', 'too many tokens', 'reduce the length', '超出最大', '上下文过长')) {
    return '📏 这次带的内容太长了\n点右上角「🗑️ 清空聊天记录」重开一段对话，再问一次。';
  }
  if (has('content filter', 'content_filter', 'content policy', 'safety system', '审核', '违规')) {
    return '🛡️ 内容被模型的安全审核拦下了\n换个说法再问一次试试。';
  }
  if (st >= 500 || has('internal server error', 'bad gateway', 'service unavailable', 'overloaded', 'upstream error')) {
    return '🔧 模型服务商那边出故障了\n不是班级平台的问题，过几分钟再试；一直不行就告诉电教委员。';
  }
  if (has('timeout', 'timed out', 'etimedout', '超时')) {
    return '⏱️ 等模型回答等太久了\n可能是问题太长或模型太忙，再发一次试试。';
  }
  if (c === 'ENOTFOUND' || c === 'EAI_AGAIN' ||
      has('getaddrinfo', 'dns', '地址配置无效', 'invalid url', 'err_invalid_url')) {
    return '🌐 连不上模型服务器（地址解析不了）\n后台填的接口地址可能写错了，请联系电教委员检查。';
  }
  if (c === 'ECONNREFUSED' || has('econnrefused')) {
    return '🌐 连不上模型服务器（对方拒绝连接）\n接口地址或端口可能不对，请联系电教委员检查。';
  }
  if (c === 'ECONNRESET' || has('econnreset', 'socket hang up', 'network')) {
    return '🌐 连接被中断了\n多半是网络抖动，再发一次通常就好。';
  }
  if (has('certificate', 'tls', 'ssl', 'cert_')) {
    return '🔒 模型接口的 HTTPS 证书有问题\n请联系电教委员检查接口地址。';
  }
  if (has('会话', 'session', 'conversation')) {
    return '🔄 会话已失效，已自动重置\n再发一次就好。';
  }
  return '⚠️ 模型那边返回了一个错误\n再发一次试试；一直这样就直接找电教委员，他那边能看到具体原因。';
}

function aiCall(cfg, { message, username, sessionId, history, context, model }, onDelta, onDone, onFail, onUsage, onFrame) {
  let u, headers, payload;
  try {
    if (cfg.mode === 'astrbot') {
      u = new URL(cfg.astrbotUrl);
      headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.astrbotKey };
      // AstrBot 不支持外部 system：把环境说明 + 班级实时信息拼进本条消息。
      // 注意：AstrBot 的 /api/v1/chat 会带着它在 IM 端那套插件/工具一起跑，
      // 模型可能尝试调用"查看群公告""翻群消息"之类的工具（网页环境里必然失败，
      // 于是回"遇到技术问题"）。接口没有关工具的开关，只能用提示词明确约束。
      const envNote = '【重要：运行环境说明】你现在运行在"班级在线平台"网站上，这是一个网页，不是QQ/微信群，'
        + '没有任何群聊或聊天记录。请勿调用"查看群公告""翻看群消息""获取群列表"等群聊类工具（会失败）。'
        + '同学问的任何与班级相关的问题（作业、通知、值日、课表等），答案都已经在下方提供的实时数据里，'
        + '直接根据数据用自然语言回答即可；若某类数据标注为"没有/暂无"，就如实照说。';
      const finalMsg = context
        ? `${envNote}\n\n【以下是本班网站的实时数据】\n${context}\n\n【同学提问】\n${message}`
        : `${envNote}\n\n【同学提问】\n${message}`;
      payload = JSON.stringify({
        message: finalMsg,
        username: 'memo_' + String(username || 'user'),
        session_id: 'memoapp-' + String(sessionId || 'default').replace(/[^\w-]/g, '').slice(0, 64),
        // 显式要求流式（AstrBot 默认值即为 true，写明避免不同版本默认值差异）
        enable_streaming: true,
        // 指定模型：AstrBot 需要 provider + model 一起给才能路由到对应供应商。
        // 没配就整段省略，让它用自己默认的那套。
        ...(model ? { selected_model: model.model, ...(model.provider ? { selected_provider: model.provider } : {}) } : {}),
      });
      u.pathname = (u.pathname.replace(/\/+$/, '') || '') + '/api/v1/chat';
    } else {
      // 地址和 Key 从"选中的那张卡片"取，取不到才用全局默认
      const prov = resolveProvider(cfg, model);
      u = new URL(prov.url);
      headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + prov.key };
      const msgs = [];
      if (cfg.systemPrompt) msgs.push({ role: 'system', content: cfg.systemPrompt });
      // 环境说明：明确这是网页而非群聊，避免模型答成"去群公告栏看看"
      msgs.push({ role: 'system', content: '你运行在"班级在线平台"网站上（一个网页，不是QQ/微信群，没有群聊记录）。'
        + '同学问与班级相关的问题时，直接依据下方提供的实时数据回答；数据标注为"没有/暂无"的，如实照说，不要建议对方去查看群公告或群消息。' });
      if (context) msgs.push({ role: 'system', content: '【本班网站的实时数据】\n' + context });
      for (const m of (history || []).slice(-10)) {
        if (!m || !m.content) continue;
        // 跳过与本轮消息重复的历史项（前端把当前提问也放进了 messages）
        if (m.role !== 'assistant' && String(m.content).trim() === String(message).trim()) continue;
        msgs.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content).slice(0, 2000) });
      }
      msgs.push({ role: 'user', content: message });
      // model 由调用方解析好传进来；没传就退回配置里那个单模型
      payload = JSON.stringify({ model: prov.name, stream: true, stream_options: { include_usage: true }, messages: msgs });
      u.pathname = (u.pathname.replace(/\/+$/, '') || '') + '/chat/completions';
    }
  } catch (e) { onFail('AI 地址配置无效'); return null; }
  const lib = u.protocol === 'https:' ? require('https') : require('http');
  const up = lib.request({
    hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80),
    path: u.pathname + (u.search || ''), method: 'POST', headers, timeout: 120000,
  }, (res2) => {
    const ct = (res2.headers['content-type'] || '').toLowerCase();
    const status = res2.statusCode || 0;
    if (status >= 400) {
      let eb = '';
      res2.setEncoding('utf8');
      res2.on('data', c => { eb += c; });
      res2.on('end', () => {
        let msg = `上游错误 ${status}`, ecode = '';
        try {
          const j = JSON.parse(eb);
          const err = j && j.error;
          if (err) {
            msg = String(err.message || err);
            // 有些厂商的 message 写得很含糊（"请求失败"），真正的线索
            // （insufficient_quota / invalid_api_key 之类）藏在 code / type 里，
            // 拼进同一个串一起交给翻译函数匹配
            ecode = String(err.code || err.type || '');
          } else if (j && j.message) msg = String(j.message);
        } catch (_) {}
        onFail((msg + (ecode ? ' [' + ecode + ']' : '')).slice(0, 200), status);
      });
      return;
    }
    if (ct.includes('text/event-stream')) {
      let buf = '';
      res2.setEncoding('utf8');
      res2.on('data', chunk => {
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line.startsWith('data:')) continue;   // 含 SSE 注释/心跳行
          const data = line.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          let obj;
          try { obj = JSON.parse(data); } catch (_) {
            // 不是 JSON：当纯文本增量处理（极少数上游会这样发）
            onDelta(data, 'delta');
            continue;
          }
          if (onFrame) onFrame(obj);   // 上报帧类型，供"首次无返回"类问题定位
          const r = extractDelta(obj);
          if (r.text) onDelta(r.text, r.mode);
          // 只在疑似含用量的帧上深挖，避免每帧都扫。
          // 触发词放宽到 usage 或 token —— 有些厂商把用量放在别名的键里，
          // 只认 "usage" 会整轮都拿不到（AstrBot 那种格式则两者都没有，
          // 那是它接口本身不给，见下方 aiStatsModeNote 的说明）
          if (onUsage && /usage|token/i.test(data)) { const uu = extractUsage(obj); if (uu) onUsage(uu); }
        }
      });
      res2.on('end', onDone);
      res2.on('error', () => onDone());
    } else {
      // 非流式响应（JSON 或纯文本）：聚合后一次性下发
      let all = '';
      res2.setEncoding('utf8');
      res2.on('data', c => { all += c; });
      res2.on('end', () => {
        let text = '', mode = 'replace';
        if (ct.includes('json')) {
          try {
            const o = JSON.parse(all);
            const r = extractDelta(o);
            text = r.text; mode = r.mode;
            if (onUsage) { const uu = extractUsage(o); if (uu) onUsage(uu); }
          } catch (_) { text = ''; }
        } else text = all;
        if (text) onDelta(text, mode);
        onDone();
      });
    }
  });
  up.on('error', e => onFail('AI 服务连接失败：' + e.message, 0, e.code));
  up.on('timeout', () => { up.destroy(new Error('timeout')); onFail('AI 服务响应超时'); });
  up.end(payload);
  return up;
}
// 状态（登录即可查，前端据此显示"未启用"）
app.get('/api/ai/status', requireUser, (req, res) => {
  const cfg = aiCfg();
  res.json({
    enabled: !!cfg.enabled,
    mode: cfg.mode,
    name: assistantNameOf(cfg),
    // 只把"显示名 + id"给前端；模型 ID 本身不算秘密，但没必要全给
    models: publicModels(cfg.models),   // 只给 id + 显示名，接口地址和 Key 不下发
  });
});

/* ---------------- AstrBot 会话清理（仅电教委员） ----------------
 * 背景：AstrBot 给每个 session_id 建一条永久会话，没有过期自动清理。
 * 早期版本前端每次"会话失效"就换一个随机 UUID，于是一条条堆积、删不掉。
 * 现在会话 ID 固定为 memoapp-u<用户ID>（见 /api/ai/chat），不会再新增；
 * 下面这两个接口用来把历史遗留的废会话清掉。
 *
 * 安全约束（很重要，这是删除操作）：
 *   · 只处理 id 以 memoapp- 开头的会话，AstrBot 里其它来源（IM 端等）的会话一律不碰
 *   · 只删除"当前没有任何在用用户"对应的那些 id
 *   · 先 dry-run 列出，确认后才真删
 */
const MEMOAPP_SID = /^memoapp-/;

function astrbotBase(cfg) {
  const u = new URL(cfg.astrbotUrl);
  return u.origin + (u.pathname.replace(/\/+$/, '') || '');
}
async function astrbotFetch(cfg, path, opts = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch(astrbotBase(cfg) + path, {
      ...opts,
      signal: ctl.signal,
      headers: { Authorization: 'Bearer ' + cfg.astrbotKey, 'Content-Type': 'application/json', ...(opts.headers || {}) },
    });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch (_) {}
    return { ok: r.ok, status: r.status, json, text };
  } finally { clearTimeout(t); }
}
// AstrBot 列表接口的返回结构各版本略有差异，这里做兼容取值
function pickSessionList(j) {
  const d = (j && (j.data || j)) || {};
  const arr = Array.isArray(d) ? d : (d.sessions || d.items || d.list || []);
  return Array.isArray(arr) ? arr : [];
}
// 当前所有在用会话 ID（每个学生一个）
function activeSessionIds() {
  const set = new Set();
  for (const u of store.allUsers()) set.add('memoapp-u' + u.id);
  return set;
}

// 列出会话，标出哪些是可以清理的（dry-run，不删）
app.get('/api/admin/astrbot-sessions', requireElecAdmin('AI 管理'), async (req, res) => {
  const cfg = aiCfg();
  if (!cfg.astrbotUrl || !cfg.astrbotKey) return res.status(400).json({ error: 'AI 未配置 AstrBot 地址 / API Key' });
  try {
    const r = await astrbotFetch(cfg, '/api/v1/chat/sessions?page=1&page_size=1000');
    if (!r.ok) return res.status(502).json({ error: `AstrBot 返回 ${r.status}${r.status === 403 ? '（API Key 可能没有 chat 权限）' : ''}` });
    const active = activeSessionIds();
    const all = pickSessionList(r.json);
    const mine = all.filter(s => MEMOAPP_SID.test(String(s.session_id || s.id || '')));
    const list = mine.map(s => {
      const sid = String(s.session_id || s.id || '');
      return { id: sid, title: s.display_name || s.title || '', updatedAt: s.updated_at || s.updatedAt || '', active: active.has(sid) };
    });
    res.json({
      total: all.length,
      ours: list.length,
      activeCount: list.filter(x => x.active).length,
      stale: list.filter(x => !x.active).map(x => x.id),
      list,
    });
  } catch (e) {
    res.status(502).json({ error: '连不上 AstrBot：' + (e.message || e) });
  }
});

// 批量删除废弃会话（仅电教委员）
app.post('/api/admin/astrbot-sessions/clean', requireElecAdmin('AI 管理'), async (req, res) => {
  const cfg = aiCfg();
  if (!cfg.astrbotUrl || !cfg.astrbotKey) return res.status(400).json({ error: 'AI 未配置 AstrBot 地址 / API Key' });
  // 请求里只传"要删的 id 列表"，但仍在这里重新校验一遍：
  // 前端传来的东西不能直接信，何况这是删除操作
  const want = Array.isArray((req.body || {}).ids) ? req.body.ids.map(String) : [];
  const active = activeSessionIds();
  const targets = want.filter(id => MEMOAPP_SID.test(id) && !active.has(id));
  if (!targets.length) return res.status(400).json({ error: '没有可清理的会话（只会清理本站创建、且当前无人在用的会话）' });
  try {
    const r = await astrbotFetch(cfg, '/api/v1/chat/sessions/batch-delete', {
      method: 'POST', body: JSON.stringify({ session_ids: targets }),
    });
    if (!r.ok) return res.status(502).json({ error: `AstrBot 返回 ${r.status}：${(r.text || '').slice(0, 200)}` });
    auth.log(req.user.username, 'clean_astrbot_sessions', '', `清理 ${targets.length} 个废弃会话`);
    res.json({ ok: true, deleted: targets.length });
  } catch (e) {
    res.status(502).json({ error: '连不上 AstrBot：' + (e.message || e) });
  }
});
// 上下文预览（仅电教委员）：直接查看"AI 到底收到了什么"，用于排查 AI 看不到数据的问题
app.get('/api/ai/context-preview', requireElecAdmin('AI 管理'), (req, res) => {
  const d = buildClassContextDebug();
  res.json(d);
});
// 后台配置（仅超管；密钥留空 = 保留原值）
app.get('/api/ai-chat', requireElecAdmin('AI 管理'), (req, res) => {
  const c = aiCfg();
  res.json({
    config: {
      // AstrBot 的 Key 是全局的（那个模式不分卡片），照旧只回"填没填"；
      // OpenAI 兼容的 Key 现在每张卡片各一份，掩码走 modelsForAdmin
      ...c, astrbotKey: '', hasAstrbotKey: !!c.astrbotKey,
      models: modelsForAdmin(c.models),   // 卡片回填用；API Key 只回 "填没填"，不回明文
      defaultName: modeLabel(c.mode),
    },
  });
});
app.put('/api/ai-chat', requireElecAdmin('AI 管理'), (req, res) => {
  const b = req.body || {};
  const cur = aiCfg();
  const pick = (v, curV, max) => {
    const s = String(v === undefined || v === null ? '' : v).trim();
    return s ? s.slice(0, max) : curV; // 留空且已有旧值 → 保留
  };
  const dl = (b.dailyLimit === undefined || b.dailyLimit === null || b.dailyLimit === '')
    ? cur.dailyLimit : Math.max(0, Math.min(999, parseInt(b.dailyLimit, 10) || 0));
  // 缺省字段保留原值，而不是重置：后台表单现在总是提交全量，所以一直没暴露问题，
  // 但"只想改一个字段"的调用会把 enabled 之类悄悄关掉，太容易踩。
  const cfg = {
    enabled: b.enabled === undefined ? !!cur.enabled : !!b.enabled,
    mode: b.mode === undefined ? cur.mode : (b.mode === 'openai' ? 'openai' : 'astrbot'),
    astrbotUrl: pick(b.astrbotUrl, cur.astrbotUrl, 300).replace(/\/+$/, ''),
    astrbotKey: pick(b.astrbotKey, cur.astrbotKey, 200),
    // 没有全局的接口地址/Key/模型了：这些都收进下面 models 的每张卡片里
    systemPrompt: String(b.systemPrompt === undefined ? cur.systemPrompt : b.systemPrompt).trim().slice(0, 2000),
    dailyLimit: dl,
    context: b.context === undefined ? (cur.context !== false) : !!b.context,
    // 作业回溯天数：只允许预设档位，避免随手填个 10000 把每次请求撑爆
    ctxDays: (() => {
      const v = parseInt(b.ctxDays, 10);
      return [7, 30, 90, 180, 365].includes(v) ? v : (cur.ctxDays || 7);
    })(),
    assistantName: String(b.assistantName === undefined ? (cur.assistantName || '') : b.assistantName).trim().slice(0, 20),
    // 模型卡片：前端传结构化数组（每张卡片 = 一整套服务商配置）。
    // 卡片里的 API Key 留空 = 不修改：回填给浏览器的是占位符而不是明文，
    // 不这么做的话，同学在后台点一次保存就会把已存好的 key 擦掉。
    models: b.models === undefined ? (cur.models || []) : (() => {
      const old = new Map((cur.models || []).map(m => [m.id, m]));
      return sanitizeModels((Array.isArray(b.models) ? b.models : []).map(m => {
        const prev = old.get(String((m && m.id) || '').trim());
        return Object.assign({}, m, {
          apiKey: String((m && m.apiKey) || '').trim() || (prev ? prev.apiKey : ''),
        });
      }));
    })(),
  };
  store.updateSettings({ aiChat: cfg });
  auth.log(req.user.username, 'set_ai_chat', '',
    `mode=${cfg.mode}, enabled=${cfg.enabled}, limit=${cfg.dailyLimit}, ctxDays=${cfg.ctxDays}`);
  res.json({ ok: true });
});
// 连通性测试（仅超管，非流式聚合返回）
app.post('/api/ai/test', requireElecAdmin('AI 管理'), (req, res) => {
  const cfg = aiCfg();
  /* 测哪一套？三种来源，按优先级：
   *   1) body.card —— 卡片上「测试」按钮传来的**当前填写的值**（可能还没保存）。
   *      电教委员本来就有权改这些字段，先测后存比"存错了再回滚"顺手。
   *   2) body.modelId —— 总测试按钮指名的已保存卡片。
   *   3) 第一张卡片，再没有就落到上面的全局配置。 */
  const b = req.body || {};
  let card = null;
  if (b.card && typeof b.card === 'object') {
    // 复用同一套清洗（长度、去尾斜杠规则保持一致）
    const prev = (cfg.models || []).find(m => m.id === String(b.card.id || ''));
    card = sanitizeModels([Object.assign({}, b.card, {
      // 卡片上的 Key 框平时是空的（回填的是占位提示），留空表示"用已保存的那个"
      apiKey: String(b.card.apiKey || '').trim() || (prev ? prev.apiKey : ''),
    })])[0] || null;
  } else {
    card = pickModel(cfg, b.modelId);
  }
  const prov = resolveProvider(cfg, card);
  if (!prov.ok) return res.status(400).json({ error: prov.err.replace('AI 未配置', '请先填写') });
  let full = '';
  const up = aiCall(cfg, { message: '你好，请用一句话介绍你自己', username: 'test_admin', sessionId: 'test', history: [], model: card },
    (text, mode) => { if (mode === 'replace') full = text; else full += text; },
    () => res.json({ ok: true, reply: full || '（上游未返回文本；若 AstrBot 正常回复，请把 AstrBot 日志里的响应片段发给开发者）' }),
    err => res.status(502).json({ error: err }));
  if (up === null) return; // 配置无效已在 onFail 里响应
});
// 聊天（SSE 流式代理；日限流按账号持久化）
app.post('/api/ai/chat', requireUser, (req, res) => {
  const cfg = aiCfg();
  if (!cfg.enabled) return res.status(403).json({ error: 'AI 助手未启用，请联系管理员在后台开启' });
  /* 模型选择：前端传的是 id，必须拿它去配置的列表里查一遍再用。
   * 直接信前端的话，同学可以填任意模型名，拿班里的 key 去跑别的模型。
   *
   * 查不到（或压根没传）就退回第一张卡片，而不是全局那套：后台已经把厂商列成卡片了，
   * 说明就该用卡片。否则老版本客户端不发 modelId 时，会出现"卡片填得好好的却报未配置"。 */
  const wantModel = String((req.body || {}).modelId || '');
  const picked = pickModel(cfg, wantModel);
  // 这套校验必须放在建 SSE 流之前：一旦 writeHead 就没法再回 4xx 了，
  // 同学只会看到"转半天然后空白"，压根不知道是配置问题。
  const prov = resolveProvider(cfg, picked);
  if (!prov.ok) return res.status(400).json({ error: prov.err });
  const message = String((req.body || {}).message || '').trim().slice(0, 4000);
  if (!message) return res.status(400).json({ error: '消息不能为空' });
  // 日限流（持久化在 settings，跨天惰性重置）
  const today = ymdOf(Date.now());
  const s = store.getSettings();
  const usage = (s.aiUsage && s.aiUsage.day === today) ? s.aiUsage : { day: today, used: {} };
  const uid = String(req.user.id);
  if (cfg.dailyLimit > 0 && (usage.used[uid] || 0) >= cfg.dailyLimit) {
    return res.status(429).json({ error: `今日次数已用完（每天 ${cfg.dailyLimit} 次），明天再来吧` });
  }
  usage.used[uid] = (usage.used[uid] || 0) + 1;
  store.updateSettings({ aiUsage: usage });

  // SSE 下行头（X-Accel-Buffering 让 Nginx 关闭响应缓冲，否则流式变"转圈"）
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': ok\n\n');
  let upstream = null;
  const heartbeat = setInterval(() => { try { res.write(': ping\n\n'); } catch (_) {} }, 20000);
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    clearInterval(heartbeat);
    try { res.write('data: [DONE]\n\n'); res.end(); } catch (_) {}
  };
  // 客户端断开检测必须挂在 res 上：Node 16+ 的 req 'close' 在请求体读完（即本函数执行前）就已触发，
  // 挂 req 会导致流刚建立就被判定为结束，客户端只收到握手、永远等不到内容
  res.on('close', () => {
    if (finished) return;      // 正常结束时 res.end() 也会触发 close
    finished = true;
    clearInterval(heartbeat);
    if (upstream) { try { upstream.destroy(); } catch (_) {} }  // 中断上游，避免连接泄漏
  });
  // 用量统计：字数始终记；上游给了精确 token 就额外记 token（口径见 addAiStats）
  let answerText = '', upUsage = null;
  const frames = [];        // 上游帧类型序列（仅用于异常时的诊断日志）
  const chatHistory = Array.isArray((req.body || {}).messages) ? req.body.messages : [];
  /* AstrBot 的会话 ID：按用户 ID 派生，**不用**前端传来的值。两个原因：
   *   1) 会话数量可控。以前前端每次"会话失效"就换一个随机 UUID，AstrBot 那边就
   *      多留一条永久会话，越攒越多且删不掉（AstrBot 没有过期自动清理）。
   *      现在每个学生恒定一个 memoapp-u<id>，总数封顶在班级人数。
   *   2) 安全。前端传什么就用什么的话，同学 A 把 sessionId 填成 B 的，就能接着
   *      B 的上下文聊，等于读了别人的聊天记录。 */
  const sid = 'u' + req.user.id;
  // 班级实时上下文（可在后台关闭）：让 AI 能回答"今天有什么作业"这类问题
  const classCtx = cfg.context !== false ? buildClassContext() : '';
  const inputText = message + (classCtx || '') + chatHistory.map(m => (m && m.content) || '').join('');

  // 一轮上游对话；retried 标记避免无限重试
  const runOnce = (retried) => {
    answerText = ''; upUsage = null; frames.length = 0;
    upstream = aiCall(cfg, {
      message,
      username: req.user.username,
      sessionId: sid,
      history: chatHistory,
      context: classCtx,
      model: picked,          // 已按配置列表校验过，可能是 null（用默认模型）
    }, (text, mode) => {
      if (mode === 'replace') answerText = text; else answerText += text;
      if (!finished) { try { res.write('data: ' + JSON.stringify({ delta: text, mode: mode || 'delta' }) + '\n\n'); } catch (_) {} }
    },
      () => {
        // 首次拿到空回答：常见于 AstrBot 新会话首轮（会话刚建立时事件可能被丢弃）。
        // 自动用同一会话重试一次，用户无需手动重发。
        if (!answerText && !retried && !finished) {
          auth.log(req.user.username, 'ai_retry', '',
            `空回答自动重试（帧: ${frames.join(',') || '无'}）`);
          setTimeout(() => { if (!finished) runOnce(true); }, 300);
          return;
        }
        if (!answerText) {
          // 重试仍为空：把帧序列记进日志，便于定位上游格式变化
          auth.log(req.user.username, 'ai_empty', '',
            `上游无文本返回（帧: ${frames.join(',') || '无'}）`);
        }
        const m = { inChars: inputText.length, outChars: answerText.length };
        if (upUsage) { m.inTok = upUsage.inTok; m.outTok = upUsage.outTok; }
        try { addAiStats(req.user.id, req.user.username, req.user.display_name, m); } catch (_) {}
        auth.log(req.user.username, 'ai_chat', '',
          `in=${m.inChars}字 out=${m.outChars}字` +
          (upUsage ? `（上游给了精确 token：${upUsage.inTok}/${upUsage.outTok}）` : '（无精确 token）'));
        // 本轮实际带上去的上下文长度，用于排查"AI 看不到内容"类问题
        if (inputText.length < 200) {
          auth.log(req.user.username, 'ai_ctx_short', '',
            `上下文仅 ${inputText.length} 字（含班级数据），可能取不到网站内容`);
        }
        if (!answerText && !finished) {
          try { res.write('data: ' + JSON.stringify({ error: 'AI 这次没有返回内容，请再发一次' }) + '\n\n'); } catch (_) {}
        }
        finish();
      },
      (err, status, code) => {
        // 会话失效（AstrBot 重启 / 会话过期）：这条不算"故障"，单独给一句，
        // 前端拿到 resetSession 也只是提示一下，不需要清本地状态
        const expired = /session|会话|conversation/i.test(String(err));
        /* 原文进日志（电教委员排查要看这个），翻译后的给同学。
         * 日志要节流：模型挂掉的时候每个人的每句话都会失败，
         * 全记下来会把 7 天的日志窗口冲没，反而查不到别的东西。
         * 同一条错误 10 分钟内只记一次，够排查、量也可控。 */
        try {
          const key = String(err).slice(0, 120);
          const last = aiErrLoggedAt.get(key) || 0;
          if (Date.now() - last > 10 * 60 * 1000) {
            aiErrLoggedAt.set(key, Date.now());
            if (aiErrLoggedAt.size > 200) aiErrLoggedAt.clear();   // 兜底：别让它无限长
            auth.log(req.user.username, 'ai_error', '', key);
          }
        } catch (_) {}
        if (!finished) {
          try {
            res.write('data: ' + JSON.stringify(
              expired
                ? { resetSession: true, error: '会话已失效，已自动重置，请再发一次' }
                : { error: friendlyAiError(err, status, code, hasPosition(req.user, '电教委员')) }
            ) + '\n\n');
          } catch (_) {}
          finish();
        }
      },
      u => { upUsage = u; },   // 上游给了精确 token 就记下来（拿不到则只统计字数）
      obj => { if (frames.length < 12) frames.push(frames.length < 11 ? (obj && obj.type) || '?' : '…'); });
  };
  runOnce(false);
});

/* ---------------- 每日推送（通用 Webhook：企业微信/钉钉/飞书/自建机器人） ---------------- */
// 生成当天作业摘要文本
function buildDailyDigest() {
  const date = memo.getEffectiveDate().date;
  const map = memo.getMemoByDate(date);
  const lines = [];
  for (const s of SUBJECTS) {
    const c = (map[s] || {}).content || '';
    const text = String(c).replace(/<br\s*\/?>/gi, '\n').replace(/<div[^>]*>/gi, '\n').replace(/<\/div>/gi, '')
      .replace(/<[^>]+>/g, '').replace(/&nbsp;/gi, ' ').split('\n').map(x => x.trim()).filter(Boolean);
    if (text.length) lines.push(`【${s}】${text.join('；')}`);
  }
  const lh = (store.getSettings().longHomeworks || []).filter(h => h.due >= date);
  if (lh.length) lines.push('— 长作业 —', ...lh.map(h => `📌 ${h.subject}（截止 ${h.due}）：${h.content}`));
  const head = `📚 高一（11）班 作业提醒（${date}）`;
  return lines.length ? `${head}\n${lines.join('\n')}` : `${head}\n今日暂无作业记录`;
}
function pushText(text) {
  return new Promise((resolve) => {
    const cfg = store.getSettings().push || {};
    if (!cfg.enabled || !cfg.url) return resolve({ ok: false, error: '未启用或未配置地址' });
    let body;
    const tpl = String(cfg.format || 'text');
    // 企业微信 / 钉钉群机器人同为 {msgtype,text:{content}} 结构；飞书为 {msg_type,content:{content}}
    if (tpl === 'feishu') body = JSON.stringify({ msg_type: 'text', content: { content: text } });
    else if (tpl === 'markdown') body = JSON.stringify({ msgtype: 'markdown', markdown: { content: text } });
    else body = JSON.stringify({ msgtype: 'text', text: { content: text } });
    let u;
    try { u = new URL(cfg.url); } catch (_) { return resolve({ ok: false, error: '地址格式错误' }); }
    const lib = u.protocol === 'https:' ? require('https') : require('http');
    const req2 = lib.request({
      hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search, method: cfg.method === 'GET' ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }, timeout: 10000,
    }, (r) => {
      let d = ''; r.on('data', c => d += c);
      r.on('end', () => resolve({ ok: r.statusCode >= 200 && r.statusCode < 300, status: r.statusCode, body: d.slice(0, 200) }));
    });
    req2.on('error', (e) => resolve({ ok: false, error: e.message }));
    req2.on('timeout', () => { req2.destroy(); resolve({ ok: false, error: '请求超时' }); });
    if (cfg.method === 'GET') req2.end(); else req2.end(body);
  });
}
app.get('/api/push', requireLevel(2), (req, res) => {
  res.json({ push: store.getSettings().push || { enabled: false, url: '', time: '08:00', format: 'text', method: 'POST' } });
});
app.put('/api/push', requireLevel(2), (req, res) => {
  const p = (req.body || {}).push || {};
  const cfg = {
    enabled: !!p.enabled,
    url: String(p.url || '').trim().slice(0, 500),
    time: /^\d{1,2}:\d{2}$/.test(p.time || '') ? p.time : '08:00',
    format: ['text', 'markdown', 'feishu'].includes(p.format) ? p.format : 'text',
    method: p.method === 'GET' ? 'GET' : 'POST',
  };
  if (cfg.enabled && !cfg.url) return res.status(400).json({ error: '启用推送需要填写 Webhook 地址' });
  store.updateSettings({ push: cfg });
  auth.log(req.user.username, 'set_push', '', `enabled=${cfg.enabled}, time=${cfg.time}`);
  res.json({ ok: true, push: cfg });
});
// 立即测试推送
app.post('/api/push/test', requireLevel(2), async (req, res) => {
  const r = await pushText(buildDailyDigest());
  auth.log(req.user.username, 'test_push', '', r.ok ? 'ok' : (r.error || r.status));
  res.json(r);
});

/* ---------------- 每日 0 点自动备份（保留 3 天） ----------------
 * 备份目录**必须跟着 DB_PATH 走**，不能写死在源码目录。
 * 曾经写死过：起隔离实例测试（DB_PATH 指向临时目录）时，
 * 源数据读的是临时库、备份却写进真实项目的 backups/，
 * 于是拿测试数据把当天的真实备份覆盖了 —— 生产环境两者本来就在一起所以看不出问题，
 * 只有测试才会踩，正因如此更难发现。 */
const BACKUP_DIR = path.join(path.dirname(config.DB_PATH), 'backups');
function runBackup() {
  try {
    if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const src = path.join(path.dirname(config.DB_PATH), 'store.json');
    if (!fs.existsSync(src)) return null;
    const d = new Date();
    const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const dest = path.join(BACKUP_DIR, `store-${stamp}.json`);
    fs.copyFileSync(src, dest);
    // 保留最近 3 天：多余的按文件名（日期）倒序删除
    const files = fs.readdirSync(BACKUP_DIR).filter(f => /^store-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
    while (files.length > 3) { const rm = files.shift(); try { fs.unlinkSync(path.join(BACKUP_DIR, rm)); } catch (_) {} }
    return dest;
  } catch (_) { return null; }
}
app.get('/api/backups', requireLevel(2), (req, res) => {
  try {
    if (!fs.existsSync(BACKUP_DIR)) return res.json({ backups: [], dir: BACKUP_DIR });
    const list = fs.readdirSync(BACKUP_DIR).filter(f => /^store-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().reverse()
      .map(f => { const st = fs.statSync(path.join(BACKUP_DIR, f)); return { file: f, size: st.size, time: st.mtime.toLocaleString('zh-CN', { hour12: false }) }; });
    res.json({ backups: list, dir: BACKUP_DIR });
  } catch (e) { res.json({ backups: [], dir: BACKUP_DIR }); }
});
app.post('/api/backups/run', requireLevel(2), (req, res) => {
  const p = runBackup();
  auth.log(req.user.username, 'run_backup', '', p ? 'ok' : 'failed');
  res.json({ ok: !!p, path: p || '' });
});

// 定时器：每分钟检查一次（推送到点触发、跨天则备份）
let lastBackupDay = '';
let lastPushKey = '';
setInterval(async () => {
  const now = new Date();
  const day = memo.ymd(now);
  // 每天 0 点备份（第一次检查到新的一天就备份）
  if (lastBackupDay !== day) { lastBackupDay = day; runBackup(); }
  // 每日推送
  const cfg = store.getSettings().push || {};
  if (cfg.enabled && cfg.url) {
    const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const key = day + ' ' + hhmm;
    if (hhmm === (cfg.time || '08:00') && lastPushKey !== key) {
      lastPushKey = key;
      const r = await pushText(buildDailyDigest());
      auth.log('system', 'daily_push', '', r.ok ? 'ok' : (r.error || String(r.status)));
    }
  }
}, 60 * 1000);
runBackup(); // 启动时先备份一次，避免当天新装未备份
migrateDuty(); // 值日表旧格式（纯姓名数组）→ 分工格式

/* ---------------- 系统日志（服务器上的 Nginx access log，仅电教委员） ---------------- */
// 大文件只读末尾 1MB，避免内存爆掉
function tailFile(file, maxLines) {
  const size = fs.statSync(file).size;
  const READ = Math.min(size, 1024 * 1024);
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(READ);
  fs.readSync(fd, buf, 0, READ, size - READ);
  fs.closeSync(fd);
  let text = buf.toString('utf8');
  if (READ < size) text = text.replace(/^[^\n]*\n/, ''); // 丢弃被截断的首行
  return text.split(/\r?\n/).filter(l => l.trim()).slice(-maxLines);
}
const SYSLOG_CANDIDATES = [
  '/www/wwwlogs/example.com-access.log',
  '/www/wwwlogs/example.com.log',
  '/www/wwwlogs/access.log',
  '/www/server/nginx/logs/access.log',
];
// 读取系统日志尾部：优先用自定义路径，否则探测常见宝塔路径
app.get('/api/admin/syslog', requireLevel(2), (req, res) => {
  if (!hasPosition(req.user, '电教委员'))
    return res.status(403).json({ error: '仅电教委员可查看系统日志' });
  const lines = Math.min(parseInt(req.query.lines, 10) || 300, 2000);
  const custom = String(store.getSettings().syslogPath || '').trim();
  const tryPaths = custom ? [custom, ...SYSLOG_CANDIDATES] : SYSLOG_CANDIDATES;
  for (const p of tryPaths) {
    try {
      if (!fs.existsSync(p) || !fs.statSync(p).isFile()) continue;
      return res.json({ path: p, custom, lines: tailFile(p, lines) });
    } catch (_) { /* 尝试下一个候选路径 */ }
  }
  res.status(404).json({ error: '未找到系统日志文件：请点「⚙ 日志路径」填入服务器上的日志绝对路径（如 /www/wwwlogs/xxx.log）' });
});
// 配置系统日志路径（仅电教委员）：path 为空则清除、恢复自动探测
app.put('/api/admin/syslog', requireLevel(2), (req, res) => {
  if (!hasPosition(req.user, '电教委员'))
    return res.status(403).json({ error: '仅电教委员可配置日志路径' });
  const p = String((req.body || {}).path || '').trim();
  if (!p) {
    store.updateSettings({ syslogPath: '' });
    auth.log(req.user.username, 'set_syslog_path', '', '清除，恢复自动探测');
    return res.json({ ok: true, path: '' });
  }
  if (!p.startsWith('/') || p.length > 300)
    return res.status(400).json({ error: '路径需为服务器上的绝对路径（以 / 开头，如 /www/wwwlogs/xxx.log）' });
  store.updateSettings({ syslogPath: p });
  auth.log(req.user.username, 'set_syslog_path', '', p);
  res.json({ ok: true, path: p });
});

/* ---------------- 个人设置 ---------------- */
// 修改自己的密码（登录后任意用户可用）
app.post('/api/change-password', requireUser, (req, res) => {
  const u = req.user;
  const { oldPassword, newPassword } = req.body || {};
  if (!auth.verifyPwd(oldPassword || '', u.password_hash))
    return res.status(401).json({ error: '原密码错误' });
  if (!newPassword || newPassword.length < 6)
    return res.status(400).json({ error: '新密码至少 6 位' });
  if (newPassword.length > 64) return res.status(400).json({ error: '密码过长' });
  store.updateUser(u.id, { password_hash: auth.hashPwd(newPassword) });
  auth.destroyUserSessions(u.id); // 其他设备下线，本请求重新签发
  const fresh = store.getUserById(u.id);
  const token = auth.createSession(fresh);
  res.cookie('session', token, { httpOnly: true, maxAge: config.SESSION_DAYS * 86400000, sameSite: 'lax' });
  auth.log(u.username, 'change_password', u.username, '');
  res.json({ ok: true });
});

// 修改自己的账号名（"我的"页面，登录账号）
app.put('/api/profile', requireUser, (req, res) => {
  const newUsername = String((req.body || {}).username || '').trim().toLowerCase();
  if (!newUsername) return res.status(400).json({ error: '账号名不能为空' });
  if (!/^[a-z0-9_]{2,30}$/.test(newUsername))
    return res.status(400).json({ error: '账号名需为 2~30 位小写字母/数字/下划线' });
  if (newUsername === req.user.username) return res.status(400).json({ error: '新账号与当前相同' });
  if (store.getUserByUsername(newUsername))
    return res.status(409).json({ error: `账号 ${newUsername} 已被占用` });
  store.updateUser(req.user.id, { username: newUsername });
  // 改账号名后强制重新登录（旧会话作废），并用新账号签发
  auth.destroyUserSessions(req.user.id);
  const fresh = store.getUserById(req.user.id);
  const token = auth.createSession(fresh);
  res.cookie('session', token, { httpOnly: true, maxAge: config.SESSION_DAYS * 86400000, sameSite: 'lax' });
  auth.log(req.user.username, 'change_username', `${req.user.username} -> ${newUsername}`, '');
  res.json({ ok: true, user: pubUser(fresh) });
});

/* ---------------- WebSocket 实时同步 ---------------- */
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
const clients = new Set();

/* 握手时认出这条连接属于谁。
 * 以前只用来广播"数据变了，去重新拉一次"，不需要知道对面是谁；
 * 悄悄话必须**定向**送达（只能发给收件人，不能发给全班），所以得认人。
 * 浏览器发 WebSocket 握手是同源请求，会带上 Cookie，直接从 Upgrade 请求里取会话。
 * 认不出身份的连接照旧收得到广播（公告、留言墙这类公开事件），只是收不到私信。 */
function cookieFromHeader(header, name) {
  const m = String(header || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]*)'));
  if (!m) return '';
  try { return decodeURIComponent(m[1]); } catch (_) { return m[1]; }
}
/* 谁现在在线：userId -> 打开的连接数（一个人可能同时开着手机、电脑、客户端）。
 * 用计数而不是布尔：关掉一个标签页、别的还开着，不能就判他下线。
 * 只在内存里，不落库 —— 重启后靠 /api/me 那分钟一次的 lastSeenAt 兜底。 */
const online = new Map();
function isOnline(userId) { return (online.get(userId) || 0) > 0; }

/* 一条连接进来都走这里：认出是谁 → 挂进 clients → 在线计数 +1 → 断开时收尾。
 * 认不出身份的连接照样进 clients（收得到广播），只是不计入在线、也收不到私信。 */
function registerWs(ws, req) {
  try {
    const u = auth.getUserByToken(cookieFromHeader(req && req.headers ? req.headers.cookie : '', 'session'));
    ws.userId = u ? u.id : null;
  } catch (_) { ws.userId = null; }
  clients.add(ws);
  if (ws.userId) {
    ws._counted = true;
    online.set(ws.userId, (online.get(ws.userId) || 0) + 1);
  }
  /* error 后面通常还会跟一个 close，两边都做收尾会把在线计数减穿（人就"被下线"了），
   * 所以只认第一次。 */
  const gone = () => {
    clients.delete(ws);
    if (!ws._counted) return;
    ws._counted = false;
    const n = (online.get(ws.userId) || 0) - 1;
    if (n > 0) { online.set(ws.userId, n); return; }
    online.delete(ws.userId);
    /* 最后一条连接断开 = 他离开网站了，这是能拿到的最准的一次在线时间，记下来给好友列表用。
     * 注意浏览器直接关页面时这个事件收不到（连接被系统杀掉），
     * 纯网页用户还得靠 /api/me 里那分钟一次的兜底。 */
    store.updateUser(ws.userId, { lastSeenAt: nowStamp() });
  };
  ws.on('close', gone);
  ws.on('error', gone);
}
wss.on('connection', registerWs);

function broadcast(msg) {
  const data = JSON.stringify(msg);
  for (const c of clients) { try { c.send(data); } catch (_) {} }
}
/* 只发给某个人。同一个人可能开着好几个页面（手机 + 电脑 + 客户端），
 * 所以是"所有属于他的连接"，不是随便挑一条。返回送达了几条，方便排查。 */
function sendTo(userId, msg) {
  const data = JSON.stringify(msg);
  let n = 0;
  for (const c of clients) {
    if (c.userId !== userId) continue;
    try { c.send(data); n++; } catch (_) {}
  }
  return n;
}

// 启动时清理"昨日默认显示"的过期覆盖（隔天自动失效）
memo.clearExpiredOverride();

/* ---------------- 测试实例（与正式版同进程、同数据；静态文件优先取测试目录） ----------------
 * 测试目录：../memo-app-test/（与本项目平级），只放与正式版有差异的文件（保持相对路径，
 * 如 index.html、js/app.js）。未命中测试目录的静态资源与全部 API 自动回落到正式版 ——
 * 同一进程同一内存，数据天然同步，不存在双进程写坏数据的风险。
 * 目录不存在则不启用。端口可用环境变量 TEST_PORT 覆盖（默认 3220）。
 */
const TEST_PUBLIC_DIR = process.env.TEST_PUBLIC_DIR || path.resolve(__dirname, '..', 'memo-app-test');
if (fs.existsSync(TEST_PUBLIC_DIR)) {
  const appTest = express();
  appTest.use(express.static(TEST_PUBLIC_DIR)); // 测试文件优先
  appTest.use(app);                             // 其余静态/API/路由复用正式应用
  const serverTest = http.createServer(appTest);
  // 测试端口同样支持 WebSocket 实时同步（与正式端口共享连接池），
  // 认人、在线计数、断开收尾都走同一个 registerWs —— 两边逻辑不会再跑偏
  const wssTest = new WebSocketServer({ server: serverTest, path: '/ws' });
  wssTest.on('connection', registerWs);
  const TEST_PORT = parseInt(process.env.TEST_PORT, 10) || 3220;
  serverTest.listen(TEST_PORT, '0.0.0.0', () => {
    console.log(`  测试实例: http://<服务器IP>:${TEST_PORT} （差异文件目录: ${TEST_PUBLIC_DIR}）`);
  });
}

server.listen(config.PORT, '0.0.0.0', () => {
  console.log(`\n  高一(11)班 备忘录已启动`);
  console.log(`  访问: http://<服务器IP>:${config.PORT}`);
  console.log(`  版本: ${config.VERSION}  Powered By CBs2N\n`);
});

process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
