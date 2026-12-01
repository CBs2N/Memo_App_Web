/* 给所有页面里的 js / css 引用加上版本号后缀（?v=v2.19）。
 *
 * 为什么非做不可：
 *   宝塔（以及大多数 Nginx 站点）的默认配置里有这样一段：
 *       location ~ .*\.(gif|jpg|jpeg|png|bmp|swf)$ { expires 30d; }
 *       location ~ .*\.(js|css)?$                 { expires 12h; }
 *   浏览器会把 js/css 缓存 12 小时，这期间**根本不向服务器发起请求**，
 *   于是"增量包传上去了、Node 也重启了，同学的界面还是旧的"，
 *   必须手动 Ctrl+F5 才更新 —— 就是这个原因，跟 Node 一点关系都没有。
 *
 *   加上 ?v= 之后，每个版本都是一个全新的 URL，浏览器没有它的缓存，
 *   必然重新下载。旧版本的缓存条目下次访问别的版本时自然被冷落，
 *   不需要同学做任何操作。
 *
 * 用法（发版前跑一次，会就地改写 public/*.html）：
 *   node tools/stamp-assets.js
 */
const fs = require('fs');
const path = require('path');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const VERSION = require('../config').VERSION;

// 只处理同源的 js/css；外链（http(s)://）不动
const RE = /(\s(?:src|href)=")(\/(?!\/)[^"?]*\.(?:js|css))(?:\?v=[^"]*)?"/g;

let changedFiles = 0, changedRefs = 0;
for (const name of fs.readdirSync(PUBLIC_DIR)) {
  if (!name.endsWith('.html')) continue;
  const file = path.join(PUBLIC_DIR, name);
  const src = fs.readFileSync(file, 'utf8');
  const out = src.replace(RE, (_m, pre, url) => {
    changedRefs++;
    return pre + url + '?v=' + VERSION + '"';
  });
  if (out !== src) {
    fs.writeFileSync(file, out, 'utf8');
    changedFiles++;
  }
}
console.log(`已给 ${changedFiles} 个页面、${changedRefs} 处 js/css 引用打上版本号 ${VERSION}`);
