#!/usr/bin/env node
/**
 * 私聊加密：生成一对密钥。
 *
 * 用法：
 *   node tools/init-dm-key.js            # 生成并打印一把新密钥
 *   node tools/init-dm-key.js --write    # 生成后直接写到 <数据目录>/dm-enc.key
 *
 * ★ 密钥绝对不要：
 *   · 放进网站目录或增量包（会跟着网站一起发出去）
 *   · 放进 store.json 或它的普通备份（和密文放一起 = 加密白做）
 *   · 贴到聊天窗口、邮件、公开仓库
 * 正确的做法：写到服务器上 data/ 目录下的 dm-enc.key（权限 600），
 * 再**另存一份离线副本**（U 盘 / 密码管理器）—— 密钥丢了，加密过的聊天记录就永久读不出来了。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const APP = path.resolve(__dirname, '..');
const config = require(path.join(APP, 'config.js'));
const mc = require(path.join(APP, 'message-crypto.js'));

const keyFile = path.join(path.dirname(config.DB_PATH), 'dm-enc.key');
const write = process.argv.includes('--write');

const key = mc.generateKey();

if (write) {
  if (fs.existsSync(keyFile)) {
    console.error('[!] 密钥文件已存在，没有覆盖：' + keyFile);
    console.error('    换密钥会让已有的加密聊天记录读不出来。真的要换，先手动删掉旧文件。');
    process.exit(1);
  }
  fs.writeFileSync(keyFile, key + '\n', { encoding: 'utf8', mode: 0o600 });
  console.log('✓ 密钥已写入：' + keyFile);
  console.log('  请立刻另存一份离线副本 —— 丢了就永久读不出旧的加密聊天记录。');
} else {
  console.log('新密钥（只打印一次，自己抄走）：');
  console.log(key);
  console.log('\n写到服务器：把这串存进 data/dm-enc.key，或设成环境变量 DM_ENC_KEY。');
}

console.log('\nkeyId（可用来核对两台服务器用的是不是同一把钥匙）：');
console.log(crypto.createHash('sha256').update(Buffer.from(key, 'hex')).digest('hex').slice(0, 8));
