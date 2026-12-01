/* 极简 Markdown 渲染器（只做 AI 回复里真正会出现的语法子集）。
 *
 * 为什么不用 marked / markdown-it：
 *   1) 项目没有构建步骤，引第三方库得往仓库里塞几十 KB 压缩包，还得跟着升级
 *   2) 我们要的只是"**加粗**、表格、代码块、列表"这几样，自己写一百多行更可控
 *   3) 安全边界清楚 —— 先整段转义再渲染，不给自己留 XSS 的口子
 *
 * 安全模型（重要）：
 *   先 escapeHtml() 把 & < > " 全部转义，之后所有替换都只在**转义后**的文本上做，
 *   插入的标签全是本文件写死的。唯一由内容决定的属性是链接 href，单独做了协议白名单。
 *   所以 AI 输出里就算带 <script> 也只会被当成文本显示出来。
 *
 * 不支持的（故意）：嵌套列表、HTML 内联标签、脚注、引用式链接、表格单元格内换行。
 *   这些在 AI 回复里几乎不出现，支持它们会让复杂度翻几倍。
 */
(function (global) {
  'use strict';

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // 只放行 http/https/mailto 和站内绝对路径，挡掉 javascript: data: 这类
  function safeHref(url) {
    const u = String(url || '').trim();
    return /^(https?:\/\/|mailto:|\/)/i.test(u) ? u : '';
  }

  // 反引号之外的片段才做行内格式
  function formatOutside(s) {
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    // 斜体：星号后面不能紧跟空格，否则 "a * b * c" 这种也会被当成斜体
    s = s.replace(/(^|[^*])\*([^*\s][^*]*?)\*(?!\*)/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, text, url) => {
      const href = safeHref(url);
      return href
        ? '<a href="' + href + '" target="_blank" rel="noopener noreferrer">' + text + '</a>'
        : m;   // 协议不合法就原样留着，不做成链接
    });
    return s;
  }

  /* 行内渲染：按反引号切段，奇数段是行内代码，偶数段才走 Markdown 替换。
     这样不用引入占位符 —— 占位符方案要么用正文可能出现的串，要么得往源码里塞
     不可见字符，两种都容易埋坑。反引号不配对时最后一段会被当成代码，可接受。 */
  function inline(s) {
    return String(s).split('`')
      .map((part, i) => (i % 2 === 1) ? '<code>' + part + '</code>' : formatOutside(part))
      .join('');
  }

  const isTableSep = line => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
  function splitRow(line) {
    let s = String(line).trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|')) s = s.slice(0, -1);
    return s.split('|').map(c => c.trim());
  }

  function render(src) {
    const text = escapeHtml(String(src == null ? '' : src)).replace(/\r\n?/g, '\n');
    const lines = text.split('\n');
    const out = [];
    let i = 0;

    // 连续的普通文本攒成一段，段内单个换行转 <br>
    let para = [];
    const flushPara = () => {
      if (!para.length) return;
      out.push('<p>' + para.map(inline).join('<br>') + '</p>');
      para = [];
    };

    while (i < lines.length) {
      const line = lines[i];

      // 围栏代码块 ```lang ... ```
      const fence = line.match(/^\s*```+\s*([\w+-]*)\s*$/);
      if (fence) {
        flushPara();
        const lang = fence[1];
        const buf = [];
        i++;
        while (i < lines.length && !/^\s*```+\s*$/.test(lines[i])) { buf.push(lines[i]); i++; }
        i++;   // 跳过收尾的 ```
        out.push('<pre class="md-pre">' + (lang ? '<span class="md-lang">' + lang + '</span>' : '') +
          '<code>' + buf.join('\n') + '</code></pre>');
        continue;
      }

      // 表格：| a | b |  紧跟一行 |---|---|
      if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        flushPara();
        const head = splitRow(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
          rows.push(splitRow(lines[i]));
          i++;
        }
        const th = head.map(c => '<th>' + inline(c) + '</th>').join('');
        const tb = rows.map(r => {
          // 按表头列数补齐：AI 少写一格时不至于让整行错位
          const cells = head.map((_, k) => '<td>' + inline(r[k] === undefined ? '' : r[k]) + '</td>').join('');
          return '<tr>' + cells + '</tr>';
        }).join('');
        out.push('<div class="md-tablewrap"><table class="md-table"><thead><tr>' + th +
          '</tr></thead><tbody>' + tb + '</tbody></table></div>');
        continue;
      }

      // 标题
      const h = line.match(/^(#{1,6})\s+(.*)$/);
      if (h) {
        flushPara();
        const lv = Math.min(h[1].length + 2, 6);   // # 在气泡里当 h3 起就够大了
        out.push('<h' + lv + ' class="md-h">' + inline(h[2].trim()) + '</h' + lv + '>');
        i++;
        continue;
      }

      // 分割线
      if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(line)) {
        flushPara();
        out.push('<hr class="md-hr">');
        i++;
        continue;
      }

      // 引用。注意不能匹配字面 '>'：escapeHtml 已经把 > 转成 &gt; 了，
      // 所以这里匹配的是转义后的形式（其余语法用的 # - * | ` 都不受转义影响）。
      if (/^\s*&gt;\s?/.test(line)) {
        flushPara();
        const buf = [];
        while (i < lines.length && /^\s*&gt;\s?/.test(lines[i])) {
          buf.push(lines[i].replace(/^\s*&gt;\s?/, ''));
          i++;
        }
        out.push('<blockquote class="md-quote">' + buf.map(inline).join('<br>') + '</blockquote>');
        continue;
      }

      // 列表（有序 / 无序）
      if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
        flushPara();
        const ordered = /^\s*\d+[.)]\s+/.test(line);
        const items = [];
        while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, ''));
          i++;
          // 列表项的续行（缩进两格以上，且不是新的一项）
          while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
            items[items.length - 1] += '<br>' + lines[i].trim();
            i++;
          }
        }
        const tag = ordered ? 'ol' : 'ul';
        out.push('<' + tag + ' class="md-list">' +
          items.map(t => '<li>' + inline(t) + '</li>').join('') + '</' + tag + '>');
        continue;
      }

      if (!line.trim()) { flushPara(); i++; continue; }   // 空行 = 分段

      para.push(line);
      i++;
    }
    flushPara();
    return out.join('');
  }

  global.renderMarkdown = render;
  if (typeof module !== 'undefined' && module.exports) module.exports = { render, escapeHtml };
})(typeof window !== 'undefined' ? window : globalThis);
