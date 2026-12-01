/* 悄悄话静态加密（服务器端）
 *
 * 为什么不是"端到端加密"：端到端要求服务器永远看不到明文，
 * 那样换手机就得另想办法恢复密钥。这里走的是**服务器端静态加密**：
 * 数据文件里存的是密文，服务器持钥解密，换设备照样能读。
 * 保护的是"store.json 或它的备份泄露"这一档，不是防服务器本人。
 *
 * 用什么：Node 自带 crypto 的 AES-256-GCM（自带认证标签，密文被改动会解密失败）。
 * 为什么不用第三方库：这个项目零新增依赖是硬规矩（客户端尤其不能有运行时依赖）。
 *
 * 密钥放哪：环境变量 DM_ENC_KEY（64 位十六进制）或密钥文件 DM_ENC_KEY_FILE。
 *   · 密钥**不进** store.json、不进网站目录、不进增量包、不进普通数据备份
 *   · 密钥丢了，加密过的聊天记录就永久读不出来了 —— 必须另存一份离线副本
 *   · 拿不到密钥就**拒绝启动**，绝不悄悄退化成明文存储
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const config = require('./config');

const ENV_KEY = 'DM_ENC_KEY';
const ENV_KEY_FILE = 'DM_ENC_KEY_FILE';
const ENVELOPE_VERSION = 1;
const IV_BYTES = 12;      // GCM 推荐 96 位
const TAG_BYTES = 16;

/* 默认密钥文件：和数据放同一个目录，但**不进普通备份**（备份只复制 store.json），
 * 也不进网站增量包（data/ 整个不进包）。首次启动自动生成一把。 */
const DEFAULT_KEY_FILE = path.join(path.dirname(config.DB_PATH), 'dm-enc.key');

let cached = null;   // { key, keyId, source } —— 进程内只留一份，不反复读文件

/** 读取密钥；没有就返回 null（调用方决定是否拒绝启动）。 */
function loadKey() {
  if (cached) return cached;
  const raw = process.env[ENV_KEY];
  let hex = raw ? String(raw).trim() : '';
  let source = ENV_KEY;
  if (!hex && process.env[ENV_KEY_FILE]) {
    try {
      hex = fs.readFileSync(path.resolve(process.env[ENV_KEY_FILE]), 'utf8').trim();
      source = ENV_KEY_FILE;
    } catch (e) {
      throw new Error('读取私聊加密密钥文件失败（' + ENV_KEY_FILE + '）：' + e.message);
    }
  }
  if (!hex) {
    // 都没配：用默认密钥文件，没有就现场生成一把（只此一次）
    const f = DEFAULT_KEY_FILE;
    try {
      if (fs.existsSync(f)) hex = fs.readFileSync(f, 'utf8').trim();
    } catch (e) {
      throw new Error('读取默认私聊加密密钥文件失败：' + e.message);
    }
    if (!hex) {
      hex = crypto.randomBytes(32).toString('hex');
      try {
        fs.writeFileSync(f, hex + '\n', { encoding: 'utf8', mode: 0o600 });
      } catch (e) {
        throw new Error('生成默认私聊加密密钥失败：' + e.message);
      }
      console.warn('[私聊加密] 已生成新的密钥文件：' + f);
      console.warn('[私聊加密] 请立刻另存一份离线副本 —— 密钥丢了，加密过的聊天记录就永久读不出来了。');
    }
    source = f;
  }
  if (!/^[0-9a-fA-F]{64}$/.test(hex))
    throw new Error('私聊加密密钥格式不对：需要 64 位十六进制（32 字节）');
  const key = Buffer.from(hex, 'hex');
  cached = { key, keyId: crypto.createHash('sha256').update(key).digest('hex').slice(0, 8), source };
  return cached;
}

/** 生成一把新密钥并打印出来 —— 给 tools/init-dm-key.js 用。 */
function generateKey() { return crypto.randomBytes(32).toString('hex'); }

/** 是不是密文信封（区别于明文的历史消息）。 */
function isEnvelope(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v)
    && v.v === ENVELOPE_VERSION && typeof v.iv === 'string' && typeof v.ct === 'string'
    && typeof v.tag === 'string' && typeof v.kid === 'string';
}

/** 绑定消息身份：密文被搬到别的消息上就解不开。 */
function aad(...parts) { return parts.map(p => String(p == null ? '' : p)).join('|'); }

/** 加密一段文本。aad 传同样的值才能解出来。 */
function encrypt(plain, aadStr) {
  const k = loadKey();
  if (!k) throw new Error('私聊加密未启用：缺少 ' + ENV_KEY + ' 或 ' + ENV_KEY_FILE);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', k.key, iv);
  if (aadStr) cipher.setAAD(Buffer.from(aadStr, 'utf8'));
  const ct = Buffer.concat([cipher.update(String(plain == null ? '' : plain), 'utf8'), cipher.final()]);
  return {
    v: ENVELOPE_VERSION,
    kid: k.keyId,
    iv: iv.toString('base64'),
    ct: ct.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}

/** 解密。失败就抛错 —— 调用方不许用明文兜底。 */
function decrypt(envelope, aadStr) {
  if (!isEnvelope(envelope)) throw new Error('不是有效的密文信封');
  const k = loadKey();
  if (!k) throw new Error('私聊加密未启用：缺少密钥，无法解密');
  if (envelope.kid !== k.keyId) throw new Error('密文使用的密钥与当前服务器不一致（kid 不匹配）');
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', k.key, Buffer.from(envelope.iv, 'base64'));
    if (aadStr) decipher.setAAD(Buffer.from(aadStr, 'utf8'));
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
    const out = Buffer.concat([
      decipher.update(Buffer.from(envelope.ct, 'base64')),
      decipher.final(),
    ]);
    return out.toString('utf8');
  } catch (e) {
    throw new Error('密文解密失败（数据可能已损坏，或密钥不对）');
  }
}

module.exports = {
  ENVELOPE_VERSION, ENV_KEY, ENV_KEY_FILE,
  loadKey, generateKey, isEnvelope, encrypt, decrypt, aad,
  get enabled() { return !!loadKey(); },
};
