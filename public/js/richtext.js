/* 富文本净化与分行（首页「今日作业」和备忘录页共用）
 *
 * 为什么单独抽一个文件：备忘录页早就有这套逻辑（颜色/黄底高亮要能显示出来），
 * 但首页的「今日作业」一直是自己写的 —— 它把富文本降级成纯文本再转义输出，
 * 所以同学在备忘录里看到的黄底和字色，在主页上全没了（v2.35 修的就是这个）。
 * 两边共用一份，才不会出现「主页和详情显示得不一样」。
 *
 * 白名单（和 server 端 sanitize-html 口径一致）：
 *   · 标签只放行 span / div / br，其余标签脱壳保留文字，script 之类整棵丢掉
 *   · span 上只留 color 和 background-color，值必须是安全的颜色写法
 *   · 解析用 DOMParser（惰性文档，里面的 script 不执行、img.onerror 不触发）
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RichText = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const RT_OK_TAGS = ['span', 'div', 'br'];
  const RT_DROP_TAGS = ['script', 'style', 'noscript', 'template', 'iframe', 'object', 'embed', 'svg', 'math'];
  const RT_HEX = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
  const RT_RGB = /^rgba?\([0-9.,%\s]+\)$/i;
  const RT_WORD = /^[a-z]{3,20}$/;

  function escapeHtmlText(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  /** style 里只留 color / background-color 两条，值必须是安全的颜色写法。 */
  function rtSafeStyle(styleStr) {
    const keep = [];
    String(styleStr || '').split(';').forEach(part => {
      const i = part.indexOf(':');
      if (i < 0) return;
      const k = part.slice(0, i).trim().toLowerCase();
      const v = part.slice(i + 1).trim();
      if (k !== 'color' && k !== 'background-color') return;
      if (!RT_HEX.test(v) && !RT_RGB.test(v) && !RT_WORD.test(v)) return;
      keep.push(k + ':' + v);
    });
    return keep.join(';');
  }

  /** 按白名单重建：允许的标签建新节点，不允许的只把子节点提上来（保留文字、丢掉标签和属性）。 */
  function rtClone(node, out) {
    if (!node) return;
    const kids = Array.prototype.slice.call(node.childNodes || []);
    for (const n of kids) {
      if (n.nodeType === 3) { out.appendChild(document.createTextNode(n.nodeValue)); continue; }
      if (n.nodeType !== 1) continue;               // 注释之类一概丢掉
      const tag = String(n.tagName || '').toLowerCase();
      if (RT_DROP_TAGS.indexOf(tag) >= 0) continue;                    // 整棵子树丢掉
      if (RT_OK_TAGS.indexOf(tag) < 0) { rtClone(n, out); continue; }   // 只脱壳，保留文字
      const el = document.createElement(tag);
      if (tag === 'span') {
        const st = rtSafeStyle(n.getAttribute('style'));
        if (st) el.setAttribute('style', st);
      }
      rtClone(n, el);
      out.appendChild(el);
    }
  }

  /** 净化：返回可以安全 innerHTML 的行内 HTML。 */
  function sanitizeRich(html) {
    const src = String(html == null ? '' : html);
    if (!src) return '';
    if (!/[<&]/.test(src)) return escapeHtmlText(src);   // 纯文本直接转义，省一次解析
    try {
      const doc = new DOMParser().parseFromString('<body>' + src, 'text/html');
      const out = document.createElement('div');
      rtClone(doc.body, out);
      return out.innerHTML;
    } catch (_) {
      // 解析/重建出意外就退回纯文本：宁可丢颜色，也不能把没验过的 HTML 直接渲染出去
      return escapeHtmlText(src);
    }
  }

  /* 内容 HTML → 每行 { html, text }：html 是净化过的行内片段（颜色/高亮还在），text 是纯文本。
   *
   * 换行规则跟老实现一致（br、div 都当换行，只有空白/空行的整行丢掉），
   * 这样「行数 = 作业条数」的口径不会因为要保留颜色而变，打勾的下标也不会错位。
   *
   * v2.35 修了两处样式丢失：
   *   ① 嵌套 span 的内容要挂在**自己的 span 里面**（以前挂到行根上，
   *      导致外层颜色不继承、内层背景色也跟着丢了，文字顺序还会乱成 ACB）
   *   ② 换行之后同一段带色文字的剩余部分要继承原来的样式链
   *      （以前换行就清空 span，后面半句没颜色了） */
  function rtLines(html) {
    const box = document.createElement('div');
    box.innerHTML = sanitizeRich(html);          // 已净化，挂进文档也不会带进别的标签
    const rows = [];
    let row = null;                              // 当前行的容器
    const ensureRow = () => { if (!row) { row = document.createElement('div'); rows.push(row); } return row; };
    const endRow = () => { row = null; };

    /* 样式链 stack：每层一个 frame {style, el, parent}。
     * el 是**懒创建**的：只有真的有文字要写进去时才建 span，
     * 所以不会留下 <span></span> 这种空壳。
     * 每层的 span 挂到**父层 span 里面**（顶层挂到行上）——
     * 挂错层级文字顺序就会乱（"ACB"），外层颜色也没法自然继承。 */
    let stack = [];
    const ensureEl = (frame) => {
      if (frame.el) return frame.el;
      const el = document.createElement('span');
      if (frame.style) el.setAttribute('style', frame.style);
      const parentEl = frame.parent ? ensureEl(frame.parent) : ensureRow();
      parentEl.appendChild(el);
      frame.el = el;
      return el;
    };
    const host = () => (stack.length ? ensureEl(stack[stack.length - 1]) : ensureRow());

    const walk = function (node) {
      for (const n of Array.prototype.slice.call(node.childNodes)) {
        if (n.nodeType === 3) {
          host().appendChild(document.createTextNode(n.nodeValue));
          continue;
        }
        if (n.nodeType !== 1) continue;
        const tag = String(n.tagName || '').toLowerCase();
        if (tag === 'br') {
          // 换行：开新行。样式链保留（frame.el 清空后按需在新行重建），
          // 这样同一段带色文字的剩余部分颜色不断
          endRow();
          stack.forEach(s => { s.el = null; });
          continue;
        }
        if (tag === 'div') {
          // div 是一行的边界：前后都断行，div 里的内容自成一行（跟老行为一致）
          endRow();
          const saved = stack; stack = [];
          walk(n);
          stack = saved;
          endRow();
          continue;
        }
        const frame = {
          style: rtSafeStyle(n.getAttribute('style')),
          el: null,
          parent: stack.length ? stack[stack.length - 1] : null,
        };
        stack.push(frame);
        walk(n);
        stack.pop();
      }
    };
    walk(box);

    const out = [];
    rows.forEach(d => {
      const text = String(d.textContent || '').replace(/\s+/g, ' ').trim();
      if (text) out.push({ html: d.innerHTML, text });
    });
    return out;
  }

  /** 只要纯文本行数组（计数、复制、统计口径用）。 */
  function memoTextLines(html) { return rtLines(html).map(l => l.text); }

  return {
    RT_OK_TAGS, RT_DROP_TAGS, RT_HEX, RT_RGB, RT_WORD,
    escapeHtmlText, rtSafeStyle, rtClone,
    sanitizeRich, rtLines, memoTextLines,
  };
});
