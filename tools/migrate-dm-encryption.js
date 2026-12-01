#!/usr/bin/env node
/**
 * 私聊加密：把**旧数据库里明文的悄悄话**转成密文（离线迁移）。
 *
 * 用法：
 *   node tools/migrate-dm-encryption.js --in <旧store.json> --out <新store.json>
 *   node tools/migrate-dm-encryption.js --in <旧store.json> --check      # 只体检不写文件
 *
 * 设计上刻意做成"离线、显式、只写新文件"：
 *   · 不碰源文件（想跑几遍都行，跑第二遍会发现已经是密文，不会重复加密）
 *   · 不在服务启动时自动跑 —— 换数据库是维护者的决定，不该由程序偷偷做
 *   · 源文件里的旧明文备份**不会**被自动删除：删不删是另一件事，得人来定
 *
 * 密钥从环境变量 DM_ENC_KEY 或 DM_ENC_KEY_FILE 读；没有就报错退出（绝不写明文）。
 *
 * 用法示例（服务器上）：
 *   1) systemctl stop 你的 Node 服务          # 先停写，不然迁移期间新消息会丢
 *   2) cp data/store.json data/store.json.bak-$(date +%F)
 *   3) DM_ENC_KEY_FILE=$PWD/data/dm-enc.key node tools/migrate-dm-encryption.js \
 *        --in data/store.json --out data/store.json.enc
 *   4) 检查输出里"明文残留 0 条"，再 mv 覆盖正式文件，重启服务
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const APP = path.resolve(__dirname, '..');
const mc = require(path.join(APP, 'message-crypto.js'));

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}
const inFile = arg('--in', '');
const outFile = arg('--out', '');
const checkOnly = process.argv.includes('--check');

if (!inFile) {
  console.error('用法：node tools/migrate-dm-encryption.js --in <旧store.json> --out <新store.json>');
  console.error('      node tools/migrate-dm-encryption.js --in <旧store.json> --check');
  process.exit(2);
}
if (!checkOnly && !outFile) {
  console.error('必须给 --out（输出文件名）；工具不会覆盖源文件。');
  process.exit(2);
}

let db;
try {
  db = JSON.parse(fs.readFileSync(path.resolve(inFile), 'utf8'));
} catch (e) {
  console.error('读取失败：' + e.message);
  process.exit(1);
}
if (!db || typeof db !== 'object' || !Array.isArray(db.messages)) {
  console.error('这个文件不像 store.json（没有 messages 数组）');
  process.exit(1);
}

if (!mc.enabled) {
  console.error('没有找到私聊加密密钥。请先设 DM_ENC_KEY 或 DM_ENC_KEY_FILE，再跑迁移。');
  console.error('（绝不把明文再写一遍 —— 那等于没迁移。）');
  process.exit(1);
}

function aadOf(m, field) {
  return mc.aad('dm', m.id, m.from, m.to, m.thread, field);
}

let encrypted = 0, already = 0, legacyOther = 0;
const problems = [];

for (const m of db.messages) {
  if (typeof m.text === 'string') {
    if (m.enc) { already++; continue; }
    m.enc = mc.encrypt(m.text, aadOf(m, 'text'));
    delete m.text;
    encrypted++;
  } else if (!m.enc) {
    legacyOther++;   // 既没明文也没密文：奇怪的数据，先记下来
    problems.push('#' + m.id + ' 正文既没有明文也没有密文');
  }
  if (Array.isArray(m.links)) {
    if (!m.encLinks) {
      m.encLinks = mc.encrypt(JSON.stringify(m.links), aadOf(m, 'links'));
      delete m.links;
    }
  }
  if (typeof m.reportReason === 'string') {
    if (!m.encReport) {
      m.encReport = mc.encrypt(m.reportReason, aadOf(m, 'report'));
      delete m.reportReason;
    }
  }
}

// 体检：输出文件里还有没有明文正文
let plaintextLeft = 0;
for (const m of db.messages) {
  if (typeof m.text === 'string' && m.text) plaintextLeft++;
  if (typeof m.reportReason === 'string' && m.reportReason) plaintextLeft++;
  if (Array.isArray(m.links)) plaintextLeft++;
}

console.log('悄悄话总数：' + db.messages.length);
console.log('本次加密：' + encrypted + ' 条（已经是密文的：' + already + ' 条）');
console.log('明文残留：' + plaintextLeft + ' 处');
if (problems.length) {
  console.log('异常条目：');
  for (const p of problems) console.log('  - ' + p);
}

if (checkOnly) {
  console.log('\n--check 模式：没有写任何文件。');
  process.exit(plaintextLeft === 0 && !problems.length ? 0 : 1);
}

const outAbs = path.resolve(outFile);
if (outAbs === path.resolve(inFile)) {
  console.error('输出文件不能和源文件相同 —— 工具不覆盖源文件。');
  process.exit(1);
}
fs.writeFileSync(outAbs, JSON.stringify(db, null, 2), 'utf8');
console.log('\n✓ 已写出：' + outAbs);
console.log('  下一步：确认上面「明文残留 0 处」，再停服务、备份旧文件、用新文件替换、重启。');
console.log('  旧文件里的明文备份不会被自动删除 —— 要不要清理由维护者决定。');
process.exit(plaintextLeft === 0 && !problems.length ? 0 : 1);
