// 纯 JS JSON 文件存储 —— 零原生依赖，Windows / Linux 均可直接运行
// 数据量小（全班账号 + 每日备忘录 + 日志），用 JSON 文件足够，且无需编译环境。
const fs = require('fs');
const path = require('path');
const os = require('os');
const config = require('./config');
const mc = require('./message-crypto');

const STORE_FILE = path.join(path.dirname(config.DB_PATH), 'store.json');
const dir = path.dirname(STORE_FILE);
if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

/* ---------------- 单实例锁 ----------------
 * 这个库是"整个库读进内存、任何改动都整库写回"的模型。
 * 只要同时有两个进程开着同一个 store.json（PM2 与看门狗各起一个、
 * 部署时旧进程没退干净、手工再开一个……），两个进程各有一份内存副本，
 * 后写的那份会把先写的内容整库覆盖回去 —— 表现就是
 * 「某个同学的密码突然又变回旧密码，只能重新重置」，而且极难复现。
 *
 * 所以：同一个数据文件，同一时刻只允许一个进程写。
 * 第二个进程启动时直接报错退出（而不是默默覆盖数据）。
 * 残留的旧锁（进程已经没了）会自动接管，不会因为一次 kill 就再也起不来。
 * 调试时可用 MEMO_NO_LOCK=1 临时跳过。 */
const LOCK_FILE = path.join(dir, 'store.lock');
let lockHeld = false;
function readLock() {
  try { return JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8')); } catch (_) { return null; }
}
// 进程是否还活着：ESRCH=不存在，EPERM=存在但没权限看（也算活着）
function pidAlive(pid) {
  if (!pid || typeof pid !== 'number') return false;
  try { process.kill(pid, 0); return true; }
  catch (e) { return e.code === 'EPERM'; }
}
function acquireLock() {
  if (process.env.MEMO_NO_LOCK === '1') {
    console.warn('[store] 已禁用单实例锁（MEMO_NO_LOCK=1）—— 仅调试用，别在正式服务上开');
    return;
  }
  const me = { pid: process.pid, startedAt: Date.now(), host: os.hostname() };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      // 'wx'：文件已存在就报错 —— 这是唯一"抢得到才算拿到"的原子操作
      const fd = fs.openSync(LOCK_FILE, 'wx');
      fs.writeFileSync(fd, JSON.stringify(me), 'utf8');
      fs.closeSync(fd);
      lockHeld = true;
      process.on('exit', releaseLock);
      return;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const cur = readLock();
      if (cur && cur.pid === process.pid) { lockHeld = true; process.on('exit', releaseLock); return; }
      if (cur && pidAlive(cur.pid)) {
        // 抛出去由调用方决定怎么处理（服务端据此退出并给出可读提示）
        const err = new Error(
          '另一个进程正在使用同一份数据文件：' + STORE_FILE + '\n' +
          '        进程 PID ' + cur.pid + '（启动于 ' + new Date(cur.startedAt || 0).toLocaleString('zh-CN') + '）\n' +
          '        两个进程同时写会互相覆盖数据（曾表现为"某同学的密码莫名失效"）。\n' +
          '        请先停掉那个进程再启动本服务（服务器上执行：kill ' + cur.pid + '）。'
        );
        err.code = 'STORE_LOCKED';
        throw err;
      }
      // 残留的旧锁：持有者已经不在了 → 接管
      try { fs.unlinkSync(LOCK_FILE); } catch (_) {}
    }
  }
  throw new Error('无法取得数据文件锁：' + LOCK_FILE);
}
function releaseLock() {
  if (!lockHeld) return;
  lockHeld = false;
  try {
    const cur = readLock();
    if (cur && cur.pid === process.pid) fs.unlinkSync(LOCK_FILE);
  } catch (_) {}
}

let db;
function fresh() {
  return {
    users: [], memos: [], audit_log: [], sessions: [], announcements: [], finances: [], funds: [], votes: [], wall: [],
    messages: [],   // 悄悄话（私信）
    activities: [], // 活动接龙
    homeworkDone: [], // 作业完成打勾（按「人 + 日期」一条，见下面的注释）
    wallReplies: [],  // 留言墙的回复（挂在留言下，留言删了要跟着删）
    birthdayWishes: [], // 生日祝福接龙（按「生日当天 + 人」一条，见下面的注释）
    settings: {},
    seq: { users: 0, memos: 0, audit_log: 0, announcements: 0, countdowns: 0, finances: 0, funds: 0, votes: 0, wall: 0, messages: 0, activities: 0, homeworkDone: 0, wallReplies: 0, birthdayWishes: 0 },
  };
}
// ---- 操作日志保留 7 天：过期自动删除 ----
const LOG_KEEP_DAYS = 7;
// 解析 nowStr() 产生的 "2026/9/5 20:41:08" 格式（zh-CN 无前导零）
function parseLocalTime(s) {
  const m = String(s || '').match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})[ T](\d{1,2}):(\d{1,2}):(\d{1,2})$/);
  if (!m) return null;
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
}
function pruneLogs() {
  const cutoff = Date.now() - LOG_KEEP_DAYS * 86400000;
  db.audit_log = db.audit_log.filter(l => {
    const t = parseLocalTime(l.created_at);
    return !t || t.getTime() >= cutoff; // 解析失败的条目保留，避免误删
  });
}
/* 作业打勾保留 60 天。比日志长得多是有意的：同学偶尔会翻回去看前几天完成得怎么样，
 * 而它的体量小得多 —— 每人每天才一条（不是每人每天每科一条，那样一年十几万条），
 * 全班 60 天也就三千条上下。 */
const HW_KEEP_DAYS = 60;
// 只认 'YYYY-MM-DD'。用 [0-9] 而不是 \d：转义在本项目被工具/终端吃过好几次
function parseYmd(s) {
  const m = String(s || '').match(/^([0-9]{4})-([0-9]{2})-([0-9]{2})$/);
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
}
/* 匿名代号：每位同学一个固定的「字母 + 数字」，用于留言墙匿名帖的署名。
 *
 * 为什么要有它：以前所有人的匿名帖都叫「匿名同学」，同一篇里三个人发言，
 * 根本看不出是三个人还是一个人。有了代号，同学能区分"这是不同的人"，
 * 但仍然不知道是谁 —— 代号不暴露 userId，也没法反推。
 *
 * 字母去掉 I/O、数字去掉 0/1：这几个在屏幕上最容易认错（I/l/1、O/0）。
 * 24 × 8 = 192 种组合，全班几十人够用；撞了就换一个，直到唯一。
 * 对照表就是 users 里的 anonCode 字段本身，电教委员在后台能看到并修改。 */
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const CODE_DIGITS = '23456789';
function makeAnonCode(taken) {
  for (let i = 0; i < 500; i++) {
    const c = CODE_LETTERS[Math.floor(Math.random() * CODE_LETTERS.length)]
      + CODE_DIGITS[Math.floor(Math.random() * CODE_DIGITS.length)];
    if (!taken.has(c)) return c;
  }
  return '';   // 理论上到不了；真到了就留空，显示时退回「匿名同学」
}
function seedAnonCodes() {
  const taken = new Set(db.users.map(u => u.anonCode).filter(Boolean));
  let n = 0;
  for (const u of db.users) {
    if (u.anonCode) continue;
    const code = makeAnonCode(taken);
    if (!code) continue;
    u.anonCode = code;
    taken.add(code);
    n++;
  }
  return n;
}

function pruneHwDone() {
  const cutoff = new Date();
  cutoff.setHours(0, 0, 0, 0);
  cutoff.setDate(cutoff.getDate() - HW_KEEP_DAYS);
  db.homeworkDone = db.homeworkDone.filter(r => {
    const d = parseYmd(r.date);
    return !d || d >= cutoff; // 日期解析不了的留着，宁可多占地也别误删
  });
}
/* 生日祝福只留最近 60 天。判据是"祝福自己带的日期"（那场生日是哪天），
 * 不是写入时间 —— 不需要额外的字段，也不会因为服务器时间跳变误删。 */
const BIRTHDAY_KEEP_DAYS = 60;
function pruneBirthdayWishes() {
  const cutoff = new Date();
  cutoff.setHours(0, 0, 0, 0);
  cutoff.setDate(cutoff.getDate() - BIRTHDAY_KEEP_DAYS);
  db.birthdayWishes = db.birthdayWishes.filter(w => {
    const d = parseYmd(w.date);
    return !d || d >= cutoff;
  });
}
/* 从操作日志里翻出每个人的"最后登录"时间，补进 users.last_login_at。
 * v2.13 才加上"登录时记时间"这个动作，之前登录过的人字段是空的，
 * 后台就全显示"从未登录"——其实日志里一直有记录，直接捞回来就行。
 * 只补没值的，不覆盖已有值（已有的必然更新）。启动时跑一次，幂等。 */
function backfillLastLogin() {
  const latest = new Map();
  for (const l of db.audit_log) {
    if (l.action !== 'login' || !l.actor) continue;
    const t = parseLocalTime(l.created_at);
    if (!t) continue;
    const cur = latest.get(l.actor);
    if (!cur || t > cur) latest.set(l.actor, t);
  }
  if (!latest.size) return 0;
  let n = 0;
  for (const u of db.users) {
    if (u.last_login_at) continue;
    const t = latest.get(u.username);
    if (!t) continue;
    u.last_login_at = t.toLocaleString('zh-CN', { hour12: false });
    n++;
  }
  return n;
}
/* 按班级实际名单播种性别，供"活动接龙"的性别限制用。
 * 规则是用户给的：班主任男，1~18 号女，19~46 号男。
 * 47 号以上（含 99）不在名单里，**留空不猜** —— 猜错别人的性别比空着尴尬得多。
 * 只填没填过的，已经有值的不动（同学自己在「我的」里改过的要保留）。 */
function seedGender() {
  let n = 0;
  for (const u of db.users) {
    if (u.gender) continue;
    if (u.position === '班主任') { u.gender = 'male'; n++; continue; }
    const no = parseInt(u.student_id, 10);
    if (isNaN(no) || no < 1 || no > 46) continue;
    u.gender = no <= 18 ? 'female' : 'male';
    n++;
  }
  return n;
}
/* 主页内置板块的 key。顺序 = 默认布局的顺序，前端照着这个顺序渲染。
 * 名单放在 store 里，server.js 的校验直接引用它 —— 两边各写一份，早晚会对不上。
 * 前三个是"小条"（问候语/倒计时/学期进度），前端会把连着的小条并成一行显示，
 * 所以它们排在前面既是默认顺序，也决定了一行里显示哪几个。 */
const HOME_BUILTIN_KEYS = ['greeting', 'countdown', 'progress', 'weather', 'birthday', 'homework', 'duty', 'notices'];
// v2.28 之前的默认顺序（迁移用，别删）
const HOME_KEYS_LEGACY = ['homework', 'duty', 'notices', 'countdown', 'progress', 'greeting'];
/* v2.29 之后、v2.31（生日块）之前的默认顺序：已经迁到这一版的布局里没有生日块，
 * 需要单独补一个（见 backfillHomeNewKeys）。 */
const HOME_KEYS_V29 = ['greeting', 'countdown', 'progress', 'homework', 'duty', 'notices'];
/* 这一版新加的内置块。它们出现的时机晚于任何一次用户改动，
 * 所以"布局里没有"只可能是"以前没有这个块"，不可能是"被用户删了" —— 可以安全补上。 */
const HOME_NEW_KEYS = ['birthday', 'weather'];
const defaultHomeBlocks = () => HOME_BUILTIN_KEYS.map((key, i) => (
  { id: 'b' + (i + 1), type: 'builtin', key, hidden: false }
));
/* 主页布局：从来没配过就写一套默认的（6 个内置块全在、都不隐藏）。
 * 已经配过的**一个块都不动** —— 包括电教委员特意删掉的内置块：每次启动都去"补齐"
 * 缺的块，会把他删掉的块又变回来，等于删不掉。自定义块更不会被默认值覆盖。
 * 注意空数组也算"配过"（那是真的一个块都不想要），不能拿 length 判断。
 *
 * 唯一的例外见 migrateHomeLayoutOrder：默认顺序本身变了（v2.29 把小条挪到最上面），
 * 而"一次都没动过"的布局如果不管，同学看到的主页就还是旧顺序 —— 相当于这个改动没发出去。 */
function seedHomeLayout() {
  const cur = db.settings.homeLayout;
  if (cur && Array.isArray(cur.blocks)) {
    if (migrateHomeLayoutOrder(cur)) return 0;   // 整表换成了新默认，块都齐了
    backfillHomeNewKeys(cur);
    return 0;
  }
  db.settings.homeLayout = { blocks: defaultHomeBlocks(), updatedAt: '', updatedBy: '' };
  return 1;
}
/* 把"这次新加的内置块"补进已有布局（例如生日块）。
 * 插在学期进度后面（小条那一组的末尾）；找不到就插在作业前面；再不行就放最后。
 * 只补**确实没有**的那些 key，顺序和别的块一律不动。 */
function backfillHomeNewKeys(layout) {
  const bs = layout.blocks;
  if (!Array.isArray(bs)) return 0;
  const has = new Set(bs.filter(b => b && b.type === 'builtin').map(b => b.key));
  let added = 0;
  for (const key of HOME_NEW_KEYS) {
    if (has.has(key)) continue;
    let at = bs.map(b => b && b.key).lastIndexOf('progress');
    if (at < 0) at = bs.findIndex(b => b && b.key === 'homework') - 1;   // -1 = 插到最前
    if (at < -1) at = bs.length - 1;
    bs.splice(at + 1, 0, { id: 'new-' + key, type: 'builtin', key, hidden: false });
    has.add(key);
    added++;
  }
  return added;
}
/* 只有"跟旧默认布局一模一样"的才整表换成新默认：
 * 块数相同、顺序与 key 完全一致、都是内置块、都没被隐藏、id 还是系统生成的 b1~b6。
 * 只要动过一处（拖动过、隐藏过、加过文字块/链接块），就一个块都不碰 ——
 * 宁可他看到旧顺序自己去后台拖，也不能把人家排好的布局改掉。 */
function migrateHomeLayoutOrder(layout) {
  const bs = layout.blocks;
  if (!Array.isArray(bs) || bs.length !== HOME_KEYS_LEGACY.length) return 0;
  const untouched = bs.every((b, i) => b && b.type === 'builtin' && b.hidden !== true
    && b.key === HOME_KEYS_LEGACY[i] && b.id === 'b' + (i + 1));
  if (!untouched) return 0;
  layout.blocks = defaultHomeBlocks();
  return 1;
}
function load() {
  // 同一份数据只允许一个进程写 —— 先抢锁，抢不到就直接退出（见 acquireLock 的说明）
  try {
    acquireLock();
  } catch (e) {
    if (e && e.code === 'STORE_LOCKED') {
      console.error('');
      console.error('[store] ' + e.message);
      console.error('');
      process.exit(1);
    }
    throw e;
  }
  if (fs.existsSync(STORE_FILE)) {
    const raw = fs.readFileSync(STORE_FILE, 'utf8');
    try { db = JSON.parse(raw); }
    catch (_) {
      // 文件坏掉了：绝不能当成"空库"接着用 —— 那会在下一轮 save 把原数据覆盖成空的，
      // 等于把全班数据抹了。保留原文件，另存一份坏文件副本，然后直接退出。
      const bak = STORE_FILE + '.corrupt-' + Date.now();
      try { fs.copyFileSync(STORE_FILE, bak); } catch (_) {}
      console.error('[store] store.json 解析失败，已保留原文件并另存 ' + bak);
      console.error('        请检查该文件（或从 backups/ 恢复），修好后重启服务。');
      console.error('        不会用空数据继续运行 —— 那会把原有数据覆盖掉。');
      process.exit(1);
    }
    // 基准：刚读到的磁盘原文。后面检测到"文件被外部改动"时，
    // 就拿它当三方合并的 base（我们相对它改了什么 vs 对方改了什么）。
    lastWrittenText = raw;
  } else { db = fresh(); }
  for (const k of ['users', 'memos', 'audit_log', 'sessions', 'announcements', 'finances', 'funds', 'votes', 'wall', 'messages', 'activities', 'homeworkDone', 'wallReplies', 'birthdayWishes']) if (!Array.isArray(db[k])) db[k] = [];
  if (!db.settings || typeof db.settings !== 'object') db.settings = {};
  if (!db.seq) db.seq = { users: 0, memos: 0, audit_log: 0, announcements: 0, countdowns: 0, finances: 0, funds: 0, votes: 0, wall: 0, messages: 0, activities: 0, homeworkDone: 0, wallReplies: 0 };
  if (db.seq.funds === undefined) db.seq.funds = 0;
  if (db.seq.messages === undefined) db.seq.messages = 0;
  if (db.seq.activities === undefined) db.seq.activities = 0;
  if (db.seq.homeworkDone === undefined) db.seq.homeworkDone = 0;
  if (db.seq.wallReplies === undefined) db.seq.wallReplies = 0;
  if (db.seq.birthdayWishes === undefined) db.seq.birthdayWishes = 0;
  // 顺序要紧：先回填再清理。反过来的话，7 天前的登录记录已经被删掉，
  // 那批"登录过但字段是空的"用户就永远补不上了。
  backfillLastLogin();
  seedGender();
  seedAnonCodes();
  seedHomeLayout();
  pruneLogs();
  pruneHwDone();
  pruneBirthdayWishes();
  save();
}
/* ---------------- 写盘前的"外部改动"检测与三方合并 ----------------
 * 单实例锁挡住了"两个进程同时写"这个最常见的原因。但还有一种挡不住：
 * **别人在服务运行期间改了 store.json**（维护者手工编辑、从备份恢复、
 * 跑迁移脚本、误删后重传……）。
 *
 * 这时我们的内存副本就是"截至上次落盘那一刻"的状态。直接整库写回去，
 * 等于把别人的改动悄悄抹掉 —— 最典型的就是"某人刚改好的密码被旧值盖回旧散列"。
 *
 * 所以每次落盘前先看看文件是不是被外部动过（mtime + 大小）：
 *   · 没被动过 → 正常整库写；
 *   · 被动过   → 做一次**三方合并**：
 *       base  = 我们上次落盘时的内容（记得住）
 *       ours  = 现在的内存内容
 *       theirs= 磁盘上现在的内容
 *     逐字段判断：谁相对 base 改过就用谁的；**两边都改过就以我们的为准**
 *     （我们刚改好的密码散列必须保住，不能被外部那份旧散列顶掉）。
 */
let lastSeenMtimeMs = 0;
let lastSeenSize = -1;
let lastWrittenText = null;   // 我们上次落盘的原文，三方合并时当"基准"

function fileChangedExternally() {
  try {
    const st = fs.statSync(STORE_FILE);
    if (!lastSeenMtimeMs) { lastSeenMtimeMs = st.mtimeMs; lastSeenSize = st.size; return false; }
    return st.mtimeMs !== lastSeenMtimeMs || st.size !== lastSeenSize;
  } catch (_) { return false; }
}

// 两个值是否相同（undefined 与"没有这个键"视为相同）
function sameValue(a, b) {
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}
function isPlainObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
// 集合里一条记录的主键：大部分集合有 id，sessions 用 token
function recordKey(item) {
  if (!item || typeof item !== 'object') return null;
  if (item.id !== undefined && item.id !== null) return 'id:' + item.id;
  if (item.token !== undefined && item.token !== null) return 'token:' + item.token;
  return null;
}
// 三方合并一个值：base=基准 ours=我们 theirs=磁盘
function mergeValue(base, ours, theirs) {
  // ★ 密码散列特殊：**按"谁的密码改得更晚"来定**，而不是"谁优先"。
  //   两种情况方向相反，光靠固定优先级一定会错：
  //     · 管理员直接在服务器上把密码换成新的 → 该采纳外部的；
  //     · 旧快照整库回写、塞回一把更旧的散列 → 该保住我们这份
  //       （这正是"某同学的密码突然变回旧密码、只能重新重置"的来源）。
  //   办法：改密码时同时记一个时间戳 pwdAt，比谁的更晚就用谁的散列。
  //   历史上没有 pwdAt 的记录 → 当作"比有 pwdAt 的更旧"处理。
  if (base && typeof base === 'object' && !Array.isArray(base) &&
      (base.password_hash !== undefined || ours.password_hash !== undefined || theirs.password_hash !== undefined)) {
    const out = {};
    const keys = new Set([
      ...Object.keys(base), ...Object.keys(ours || {}), ...Object.keys(theirs || {}),
    ]);
    for (const k of keys) {
      if (k === 'password_hash' || k === 'pwdAt') continue;   // 这两个一起决定
      out[k] = mergeValue(base[k], ours ? ours[k] : undefined, theirs ? theirs[k] : undefined);
    }
    const o = ours || {}, t = theirs || {};
    const oAt = o.pwdAt || '', tAt = t.pwdAt || '';
    if (o.password_hash === undefined) {
      out.password_hash = t.password_hash; out.pwdAt = t.pwdAt;
    } else if (t.password_hash === undefined) {
      out.password_hash = o.password_hash; out.pwdAt = o.pwdAt;
    } else if (tAt > oAt) {          // 外部改得更晚 → 用外部的
      out.password_hash = t.password_hash; out.pwdAt = tAt;
    } else {                          // 我们改得更晚（或外部没有时间戳）→ 用我们的
      out.password_hash = o.password_hash; out.pwdAt = oAt;
    }
    return out;
  }
  if (isPlainObject(ours) && isPlainObject(theirs)) {
    const out = {};
    const keys = new Set([
      ...Object.keys(base || {}), ...Object.keys(ours), ...Object.keys(theirs),
    ]);
    for (const k of keys) {
      out[k] = mergeValue(base ? base[k] : undefined, ours[k], theirs[k]);
    }
    return out;
  }
  if (Array.isArray(ours) && Array.isArray(theirs)) {
    return mergeArray(base || [], ours, theirs);
  }
  const oursChanged = !sameValue(base, ours);
  const theirsChanged = !sameValue(base, theirs);
  if (oursChanged) return ours;          // 我们改过 → 我们的优先（含冲突时）
  if (theirsChanged) return theirs;      // 只有对方改过 → 用对方的
  return ours !== undefined ? ours : theirs;
}
// 合并两个集合：按主键对齐，磁盘上多出来的记录补进来
function mergeArray(base, ours, theirs) {
  const keyOf = (arr, i) => recordKey(arr[i]) || ('#idx:' + i);
  const baseMap = new Map(), oursMap = new Map(), theirsMap = new Map();
  base.forEach((v, i) => baseMap.set(keyOf(base, i), v));
  ours.forEach((v, i) => oursMap.set(keyOf(ours, i), v));
  theirs.forEach((v, i) => theirsMap.set(keyOf(theirs, i), v));
  const keys = new Set([...baseMap.keys(), ...oursMap.keys(), ...theirsMap.keys()]);
  const out = [];
  for (const k of keys) {
    const merged = mergeValue(baseMap.get(k), oursMap.get(k), theirsMap.get(k));
    if (merged !== undefined) out.push(merged);
  }
  return out;
}
// 三方合并整个库
function mergeThreeWay(base, ours, theirs) {
  if (!isPlainObject(base) || !isPlainObject(ours) || !isPlainObject(theirs)) return ours;
  const out = {};
  const keys = new Set([...Object.keys(base), ...Object.keys(ours), ...Object.keys(theirs)]);
  for (const k of keys) {
    out[k] = mergeValue(base[k], ours[k], theirs[k]);
  }
  return out;
}

function save() {
  // 原子写：先写临时文件再重命名，避免读到写了一半的文件
  // 临时文件名带 pid：万一真有两个进程，也不至于互相覆盖同一个 .tmp
  const tmp = STORE_FILE + '.' + process.pid + '.tmp';
  // 落盘前先看看磁盘是不是被别人动过 —— 被动过就先合并，别拿旧内存盖掉别人的改动
  if (fileChangedExternally() && lastWrittenText) {
    try {
      const disk = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
      const base = JSON.parse(lastWrittenText);
      db = mergeThreeWay(base, db, disk);
      console.warn('[store] 检测到 store.json 被外部改动，已三方合并后再写入（避免覆盖别人的修改）');
    } catch (e) {
      console.error('[store] 外部改动检测失败（' + e.message + '），仍按当前内存版本写入');
    }
  }
  const text = JSON.stringify(db, null, 2);
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, STORE_FILE);
  lastWrittenText = text;
  try {
    const st = fs.statSync(STORE_FILE);
    lastSeenMtimeMs = st.mtimeMs; lastSeenSize = st.size;
  } catch (_) {}
}

/* ---- 悄悄话落盘加密（配合 message-crypto.js） ----
 * 密文信封挂在 m.enc（正文）/ m.encLinks（链接）/ m.encReport（举报原因）上，
 * 明文字段不落盘。AAD 把 id/收发双方/会话绑死：密文被搬到别的消息上解不开。 */
function msgAad(m, field) {
  return mc.aad('dm', m.id, m.from, m.to, m.thread, field);
}
function encryptBody(m, text) { return mc.encrypt(String(text == null ? '' : text), msgAad(m, 'text')); }
function encryptLinks(m, links) { return mc.encrypt(JSON.stringify(links || []), msgAad(m, 'links')); }
function encryptReport(m, reason) { return mc.encrypt(String(reason == null ? '' : reason), msgAad(m, 'report')); }

/** 入库形态：正文/链接/举报原因换成密文；加密没启用时原样保留（明文模式）。 */
function storeMessage(m) {
  const out = { ...m };
  if (typeof out.text === 'string') {
    if (mc.enabled) { out.enc = encryptBody(out, out.text); delete out.text; }
  }
  if (Array.isArray(out.links)) {
    if (mc.enabled) { out.encLinks = encryptLinks(out, out.links); delete out.links; }
  }
  if (typeof out.reportReason === 'string') {
    if (mc.enabled) { out.encReport = encryptReport(out, out.reportReason); delete out.reportReason; }
  }
  return out;
}

/** 读取形态：解密还原成明文字段。解密失败抛错（不退回明文、不给空内容）。 */
function viewMessage(m) {
  const out = { ...m };
  if (out.enc) { out.text = mc.decrypt(out.enc, msgAad(out, 'text')); delete out.enc; }
  if (out.encLinks) {
    try { out.links = JSON.parse(mc.decrypt(out.encLinks, msgAad(out, 'links'))); }
    catch (_) { out.links = []; }
    delete out.encLinks;
  }
  if (out.encReport) { out.reportReason = mc.decrypt(out.encReport, msgAad(out, 'report')); delete out.encReport; }
  return out;
}
load();
function nowStr() { return new Date().toLocaleString('zh-CN', { hour12: false }); }
function nextId(k) { db.seq[k] = (db.seq[k] || 0) + 1; return db.seq[k]; }

/* 每个人的最后活动：扫一遍操作日志，取最新那条。
 * 为什么不用 last_login_at 就完事：会话有效期 7 天，同学登录一次能连着用一周，
 * "最后登录"显示的是好几天前，看不出他其实天天在访问。
 * 日志里的 access（访问网站）更贴近"他还在不在用"。
 * 注意 access 是 30 分钟才记一条（见 /api/me），所以最多有 30 分钟误差。
 * 日志只留 7 天，更早的就只能靠 last_login_at 兜底了 —— 两边取更晚的那个。 */
function lastSeenMap() {
  const map = new Map();   // username -> { at: 时间戳, action: 操作码 }
  for (const l of db.audit_log) {
    if (!l.actor || l.actor === 'system') continue;
    const t = parseLocalTime(l.created_at);
    if (!t) continue;
    const cur = map.get(l.actor);
    if (!cur || t > cur.at) map.set(l.actor, { at: t, action: l.action });
  }
  return map;
}

module.exports = {
  // ---- users ----
  getUserByUsername(username) { return db.users.find(u => u.username === username) || null; },
  getUserById(id) { return db.users.find(u => u.id === id) || null; },
  insertUser(u) {
    u.id = nextId('users');
    u.created_at = u.created_at || nowStr();
    if (u.password_hash !== undefined) u.pwdAt = u.pwdAt || new Date().toISOString();
    db.users.push(u);
    save();
    return u;
  },
  allUsers() { return db.users.map(u => ({ ...u })).sort((a, b) => Number(a.student_id) - Number(b.student_id)); },
  updateUser(id, patch) {
    const u = db.users.find(x => x.id === id);
    if (u) {
      Object.assign(u, patch);
      // 改密码时记下"什么时候改的" —— 合并冲突时靠它判断谁的散列更新（见 mergeValue）
      if (patch && patch.password_hash !== undefined) u.pwdAt = new Date().toISOString();
      save();
    }
    return u;
  },
  // 彻底删除账号（仅超管操作）：同时清理其所有登录会话
  deleteUser(id) {
    db.users = db.users.filter(u => u.id !== id);
    db.sessions = db.sessions.filter(s => s.user_id !== id);
    save();
  },
  /* 一个职位有几个人。**两个职位都算**（position 主 / position2 副）——
   * 用户定的规则是"两个职位各占一个名额"，所以身兼两职的人会同时计入两个职位。 */
  countByPosition(position) {
    return db.users.filter(u => !u.first_login && (u.position === position || u.position2 === position)).length;
  },
  lastSeenMap,   // 每个人的最后活动（含登录），见函数注释
  /* 悄悄话：只按"我和谁"查，没有"查全部"的口子 —— 连数据层都不给这个能力，
   * 上层就不会不小心把它暴露出去
   *
   * ★ v2.35 起：落盘的是**密文**（正文 + 链接），内存里才是明文。
   *   · 写：先给消息分配 id，再用 id/收发双方/会话做 AAD 绑定加密后入库
   *   · 读：返回**解密副本**；解密失败一律抛错，绝不退回明文或空消息
   *   · 历史明文消息（加密上线前写的）原样保留，标记 legacy，由迁移工具另行处理
   * 密钥在 message-crypto.js 里管：不在 store.json、不进增量包。 */
  insertMessage(m) {
    m.id = nextId('messages');
    m.created_at = m.created_at || nowStr();
    const stored = storeMessage(m);
    db.messages.push(stored);
    save();
    return viewMessage(stored);
  },
  allMessages() { return db.messages.map(viewMessage); },
  getMessage(id) { const m = db.messages.find(x => x.id === id); return m ? viewMessage(m) : null; },
  updateMessage(id, patch) {
    const m = db.messages.find(x => x.id === id);
    if (!m) return null;
    // 正文/链接要加密后再写回（正常调用方只改已读、举报标记，不碰正文，
    // 但这里不留后门 —— 免得以后谁顺手 patch 了 text 就把明文写回磁盘）
    const p = { ...patch };
    if (typeof p.text === 'string') { p.enc = encryptBody(m, p.text); delete p.text; }
    if (Array.isArray(p.links)) { p.encLinks = encryptLinks(m, p.links); delete p.links; }
    if (typeof p.reportReason === 'string') { p.encReport = encryptReport(m, p.reportReason); delete p.reportReason; }
    Object.assign(m, p);
    save();
    return viewMessage(m);
  },

  /* ---- 作业完成打勾（v2.27 起从 localStorage 搬到服务端，好让手机/电脑看到同一份） ----
   * 存储形态：每人每天一条，里面按学科和长作业分开记。
   * 故意**不**做成"每人每天每科一条" —— 那样全班一年十几万行，JSON 文件扛不住。 */
  getHwDone(userId, date) {
    const r = db.homeworkDone.find(x => x.userId === userId && x.date === date);
    return r ? { ...r, subjects: { ...r.subjects }, long: { ...r.long } } : null;
  },
  /* patch 的语义由调用方定：
   *   { subject, done?, items? }  → 改某一科
   *   { longId, done }            → 改某条长作业
   * 两个字段都可以同时给，一次请求只落一次盘。 */
  patchHwDone(userId, date, patch) {
    let r = db.homeworkDone.find(x => x.userId === userId && x.date === date);
    if (!r) {
      r = { id: nextId('homeworkDone'), userId, date, subjects: {}, long: {}, updatedAt: nowStr() };
      db.homeworkDone.push(r);
    }
    if (patch.subject !== undefined && patch.subject !== null && patch.subject !== '') {
      const cur = r.subjects[patch.subject] || {};
      if (patch.done !== undefined) cur.done = !!patch.done;
      if (Array.isArray(patch.items)) {
        cur.items = patch.items.map(Number)
          .filter(n => Number.isInteger(n) && n >= 0 && n < 500)
          .slice(0, 200);
      }
      // 既没整科打勾、也没有逐项记录时把这一科删掉，别在库里留一堆空壳
      if (!cur.done && !(Array.isArray(cur.items) && cur.items.length)) delete r.subjects[patch.subject];
      else r.subjects[patch.subject] = cur;
    }
    if (patch.longId !== undefined && patch.longId !== null && patch.longId !== '') {
      const k = String(patch.longId);
      if (patch.done) r.long[k] = 1; else delete r.long[k];
    }
    r.updatedAt = nowStr();
    save();
    return { ...r, subjects: { ...r.subjects }, long: { ...r.long } };
  },
  deleteMessage(id) { db.messages = db.messages.filter(x => x.id !== id); save(); },
  /* 批量物理删除（悄悄话"双方都删了"时用）。
   * 逐个调 deleteMessage 会把整个 store.json 重写 N 次 —— 聊天记录动辄上百条，
   * 那样删一次能卡住服务器好几秒（和 insertMessagesBulk 是同一个道理）。 */
  removeMessages(ids) {
    const kill = new Set((Array.isArray(ids) ? ids : []).map(Number));
    if (!kill.size) return 0;
    const before = db.messages.length;
    db.messages = db.messages.filter(x => !kill.has(x.id));
    const removed = before - db.messages.length;
    if (removed) save();
    return removed;
  },
  /* 批量插入（导入聊天记录用）：攒够了一次落盘。
   * 逐条走 insertMessage 会把整个 store.json 重写 2000 次 —— 导入一次能把服务器卡住好几秒。
   * id 仍然一条条取（和单条插入共用 seq），不会撞号。 */
  insertMessagesBulk(list) {
    const out = [];
    for (const m of list) {
      m.id = nextId('messages');
      m.created_at = m.created_at || nowStr();
      const stored = storeMessage(m);
      db.messages.push(stored);
      out.push(viewMessage(stored));
    }
    if (out.length) save();
    return out;
  },
  // ---- 活动接龙 ----
  insertActivity(a) { a.id = nextId('activities'); a.created_at = a.created_at || nowStr(); db.activities.push(a); save(); return { ...a }; },
  allActivities() { return db.activities.map(a => ({ ...a })); },
  getActivity(id) { const a = db.activities.find(x => x.id === id); return a ? { ...a } : null; },
  updateActivity(id, patch) { const a = db.activities.find(x => x.id === id); if (a) { Object.assign(a, patch); save(); } return a ? { ...a } : null; },
  deleteActivity(id) { db.activities = db.activities.filter(x => x.id !== id); save(); },
  // ---- memos ----
  getMemosByDate(date) { return db.memos.filter(m => m.date === date); },
  allMemos() { return db.memos.map(m => ({ ...m })); },
  getMemo(date, subject) { return db.memos.find(m => m.date === date && m.subject === subject) || null; },
  upsertMemo(date, subject, fields) {
    let m = db.memos.find(x => x.date === date && x.subject === subject);
    if (!m) { m = { id: nextId('memos'), date, subject, content: '', last_editor: '', last_edit_time: '' }; db.memos.push(m); }
    Object.assign(m, fields); save(); return m;
  },
  memoDates() { return [...new Set(db.memos.map(m => m.date))].sort().reverse(); },
  // ---- sessions ----
  insertSession(s) { db.sessions.push(s); save(); },
  getSession(token) { return db.sessions.find(s => s.token === token) || null; },
  deleteSession(token) { db.sessions = db.sessions.filter(s => s.token !== token); save(); },
  deleteUserSessions(userId) { db.sessions = db.sessions.filter(s => s.user_id !== userId); save(); },
  // ---- audit log ----
  addLog(entry) { entry.id = nextId('audit_log'); entry.created_at = entry.created_at || nowStr(); db.audit_log.push(entry); pruneLogs(); save(); return entry; },
  recentLogs(limit) { return db.audit_log.slice().reverse().slice(0, limit || 200); },
  // ---- finances 收支 ----
  allFinances() { return db.finances.map(f => ({ ...f })); },
  addFinance(f) {
    f.id = nextId('finances');
    f.created_at = f.created_at || nowStr();
    db.finances.push(f); save(); return { ...f };
  },
  deleteFinance(id) {
    db.finances = db.finances.filter(x => x.id !== id); save();
  },
  // ---- funds 班费（独立于 finances 赞助收支） ----
  allFunds() { return db.funds.map(f => ({ ...f })); },
  getFund(id) { return db.funds.find(x => x.id === id) || null; },
  addFund(f) {
    f.id = nextId('funds');
    f.created_at = f.created_at || nowStr();
    if (!Array.isArray(f.attachments)) f.attachments = [];
    db.funds.push(f); save(); return { ...f };
  },
  deleteFund(id) { db.funds = db.funds.filter(x => x.id !== id); save(); },
  // 班费凭据图片（元数据挂在记录上，文件存 data/uploads/）
  addFundAttachment(id, att) {
    const f = db.funds.find(x => x.id === id);
    if (!f) return null;
    if (!Array.isArray(f.attachments)) f.attachments = [];
    f.attachments.push(att); save(); return { ...att };
  },
  getFundAttachment(id, attId) {
    const f = db.funds.find(x => x.id === id);
    return (f && Array.isArray(f.attachments)) ? f.attachments.find(x => x.id === attId) || null : null;
  },
  deleteFundAttachment(id, attId) {
    const f = db.funds.find(x => x.id === id);
    if (f && Array.isArray(f.attachments)) { f.attachments = f.attachments.filter(x => x.id !== attId); save(); }
  },

  // ---- settings ----
  getSettings() { return { ...db.settings }; },
  updateSettings(patch) { Object.assign(db.settings, patch); save(); return { ...db.settings }; },
  HOME_BUILTIN_KEYS,   // 主页内置板块的 key（server.js 校验用同一份名单）
  /* 主页布局。正常情况启动时 seedHomeLayout 已经写过一份，这里的兜底是防
   * 有人手改 store.json 把它删了。读的时候只留形状正常的块，别把前端搞崩。 */
  getHomeLayout() {
    const l = db.settings.homeLayout;
    if (!l || !Array.isArray(l.blocks)) return { blocks: defaultHomeBlocks(), updatedAt: '', updatedBy: '' };
    const blocks = l.blocks.filter(b => b && typeof b === 'object' && typeof b.type === 'string').map(b => ({ ...b }));
    return { blocks, updatedAt: l.updatedAt || '', updatedBy: l.updatedBy || '' };
  },
  setHomeLayout(layout) {
    db.settings.homeLayout = layout;
    save();
    return { ...layout, blocks: layout.blocks.map(b => ({ ...b })) };
  },
  // ---- announcements 公告 ----
  allAnnouncements() { return db.announcements.map(a => ({ ...a })); },
  getAnnouncement(id) { return db.announcements.find(x => x.id === id) || null; },
  addAnnouncement(a) {
    a.id = nextId('announcements');
    a.created_at = a.created_at || nowStr();
    db.announcements.push(a); save(); return { ...a };
  },
  deleteAnnouncement(id) {
    db.announcements = db.announcements.filter(x => x.id !== id); save();
  },
  // 公告附件（元数据挂在公告记录上；文件在 data/uploads/）
  addAnnouncementAttachment(id, att) {
    const a = db.announcements.find(x => x.id === id);
    if (!a) return null;
    if (!Array.isArray(a.attachments)) a.attachments = [];
    a.attachments.push(att); save(); return { ...att };
  },
  getAnnouncementAttachment(id, attId) {
    const a = db.announcements.find(x => x.id === id);
    return (a && Array.isArray(a.attachments)) ? a.attachments.find(x => x.id === attId) || null : null;
  },
  deleteAnnouncementAttachment(id, attId) {
    const a = db.announcements.find(x => x.id === id);
    if (a && Array.isArray(a.attachments)) { a.attachments = a.attachments.filter(x => x.id !== attId); save(); }
  },
  // ---- votes 投票 ----
  allVotes() { return db.votes.map(v => ({ ...v })); },
  getVote(id) { return db.votes.find(v => v.id === id) || null; },
  addVote(v) { v.id = nextId('votes'); v.created_at = v.created_at || nowStr(); db.votes.push(v); save(); return { ...v }; },
  updateVote(id, patch) { const v = db.votes.find(x => x.id === id); if (v) { Object.assign(v, patch); save(); } return v; },
  deleteVote(id) { db.votes = db.votes.filter(x => x.id !== id); save(); },
  // ---- wall 留言墙 ----
  allWall() { return db.wall.map(w => ({ ...w })); },
  addWall(w) { w.id = nextId('wall'); w.created_at = w.created_at || nowStr(); db.wall.push(w); save(); return { ...w }; },
  deleteWall(id) { db.wall = db.wall.filter(x => x.id !== id); save(); },
  /* 留言的回复：单独一个集合（回复条数可能远多于留言）。
   * 删留言时必须连回复一起删（deleteWallRepliesByPost）—— 否则留下永远看不到、
   * 也删不掉的孤儿数据，只占地方。 */
  allWallReplies() { return db.wallReplies.map(r => ({ ...r })); },
  getWallReply(id) { const r = db.wallReplies.find(x => x.id === id); return r ? { ...r } : null; },
  addWallReply(r) { r.id = nextId('wallReplies'); r.created_at = r.created_at || nowStr(); db.wallReplies.push(r); save(); return { ...r }; },
  deleteWallReply(id) { db.wallReplies = db.wallReplies.filter(x => x.id !== id); save(); },
  // 返回删掉的条数，调用方不关心也无所谓
  deleteWallRepliesByPost(postId) {
    const before = db.wallReplies.length;
    db.wallReplies = db.wallReplies.filter(x => x.postId !== postId);
    if (db.wallReplies.length !== before) save();
    return before - db.wallReplies.length;
  },
  /* ---- birthdayWishes 生日祝福接龙 ----
   * 一条 = 某人在某个生日当天（date = 那个生日人的生日那天，不是发祝福的日期）送的一句祝福。
   * 一个人对同一场生日只能有一条（再发就是改），所以找得到、也改得动。
   * 只留最近 BIRTHDAY_KEEP_DAYS 天，过期清理 —— 生日祝福的价值就在当天，
   * 攒一年的祝福只会让 store.json 越来越胖。 */
  wishesOn(date) { return db.birthdayWishes.filter(w => w.date === date).map(w => ({ ...w })); },
  getWish(date, userId) { const w = db.birthdayWishes.find(x => x.date === date && x.userId === userId); return w ? { ...w } : null; },
  setWish(w) {
    const cur = db.birthdayWishes.find(x => x.date === w.date && x.userId === w.userId);
    if (cur) { Object.assign(cur, w); save(); return { ...cur }; }
    w.id = nextId('birthdayWishes');
    db.birthdayWishes.push(w);
    save();
    return { ...w };
  },
  deleteWish(date, userId) {
    const before = db.birthdayWishes.length;
    db.birthdayWishes = db.birthdayWishes.filter(x => !(x.date === date && x.userId === userId));
    if (db.birthdayWishes.length !== before) { save(); return 1; }
    return 0;
  },
  // ---- attachments 附件（按 日期/学科 归属，存于备忘录记录上） ----
  addAttachment(date, subject, att) {
    let m = db.memos.find(x => x.date === date && x.subject === subject);
    if (!m) { m = { id: nextId('memos'), date, subject, content: '', last_editor: '', last_edit_time: '', attachments: [], history: [] }; db.memos.push(m); }
    if (!Array.isArray(m.attachments)) m.attachments = [];
    m.attachments.push(att); save(); return att;
  },
  getAttachment(date, subject, id) {
    const m = db.memos.find(x => x.date === date && x.subject === subject);
    return (m && Array.isArray(m.attachments)) ? m.attachments.find(a => a.id === id) || null : null;
  },
  deleteAttachment(date, subject, id) {
    const m = db.memos.find(x => x.date === date && x.subject === subject);
    if (m && Array.isArray(m.attachments)) { m.attachments = m.attachments.filter(a => a.id !== id); save(); }
  },
  // 局部更新附件记录（如超管调整到期时间）
  updateAttachment(date, subject, id, patch) {
    const m = db.memos.find(x => x.date === date && x.subject === subject);
    const a = (m && Array.isArray(m.attachments)) ? m.attachments.find(x => x.id === id) : null;
    if (a) { Object.assign(a, patch); save(); }
    return a || null;
  },
  // 整体覆写某天某科的附件列表（供过期清理使用）
  setAttachments(date, subject, list) {
    const m = db.memos.find(x => x.date === date && x.subject === subject);
    if (m) { m.attachments = list; save(); }
  },
  /* 只读探测：当前这份数据是不是被"另一个还活着的进程"占着。
   * 给自动化测试用（不改任何状态，也不写盘）。 */
  __probeLock() {
    const cur = readLock();
    if (!cur || !pidAlive(cur.pid)) return { locked: false, message: '' };
    return {
      locked: true,
      pid: cur.pid,
      message: '另一个进程正在使用同一份数据文件：' + STORE_FILE +
        '\n        进程 PID ' + cur.pid + '（启动于 ' + new Date(cur.startedAt || 0).toLocaleString('zh-CN') + '）' +
        '\n        两个进程同时写会互相覆盖数据（曾表现为"某同学的密码莫名失效"）。' +
        '\n        请先停掉那个进程再启动本服务（服务器上执行：kill ' + cur.pid + '）。',
    };
  },
  // ---- 历史版本（撤销编辑） ----
  getHistory(date, subject) {
    const m = db.memos.find(x => x.date === date && x.subject === subject);
    return (m && Array.isArray(m.history)) ? m.history : [];
  },
  pushHistory(date, subject, entry, keep) {
    let m = db.memos.find(x => x.date === date && x.subject === subject);
    if (!m) { m = { id: nextId('memos'), date, subject, content: '', last_editor: '', last_edit_time: '', attachments: [], history: [] }; db.memos.push(m); }
    if (!Array.isArray(m.history)) m.history = [];
    m.history.unshift(entry);
    m.history = m.history.slice(0, keep || 10);
    save();
  },
};
