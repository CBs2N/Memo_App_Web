// 班费使用情况页（独立于"收支·赞助"；管理员及以上可维护，含凭据图片上传）
(function () {
  ensureThemeUI();
  document.getElementById('version').textContent = App.VERSION;

  let me = null;
  let RECORDS = [];
  let EXPANDED = {};        // 展开详情的记录 id
  const MONTHS = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];
  const yuan = n => '¥' + Number(n).toFixed(2);
  const pad = n => String(n).padStart(2, '0');

  // 管理员及以上可编辑（生活委员是管理员级别）
  const canEdit = () => me && (me.roleLevel || 0) >= 1;
  const fmtSize = n => (!n && n !== 0) ? '' : (n > 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB');

  async function init() {
    try { const { user } = await api('/api/me'); me = user; } catch (_) { me = null; }
    const area = document.getElementById('authArea');
    if (me) {
      area.innerHTML = `<span class="user-chip">${escapeText(me.displayName)}</span>
        <button class="btn-ghost btn" id="logoutBtn">登出</button>`;
      document.getElementById('logoutBtn').onclick = async () => { await api('/api/logout', { method: 'POST' }); location.href = '/'; };
    } else {
      area.innerHTML = `<a class="btn-primary btn" href="/login.html">登录</a>`;
    }
    if (canEdit()) {
      document.getElementById('addForm').hidden = false;
      const t = new Date();
      document.getElementById('fundDate').value = `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
    }
    await load();
  }

  async function load() {
    const { records, summary } = await api('/api/funds');
    RECORDS = records || [];
    document.getElementById('sumIncome').textContent = yuan(summary.income);
    document.getElementById('sumExpense').textContent = yuan(summary.expense);
    document.getElementById('sumBalance').textContent = yuan(summary.balance);
    renderChart(RECORDS);
    renderTable(RECORDS);
  }

  function renderChart(records) {
    const now = new Date();
    const months = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      months.push({ m: d.getMonth(), key: `${d.getFullYear()}-${pad(d.getMonth() + 1)}` });
    }
    const data = months.map(mo => {
      let inc = 0, exp = 0;
      for (const r of records) {
        if ((r.date || '').slice(0, 7) === mo.key) {
          if (r.type === 'income') inc += Number(r.amount) || 0;
          else exp += Number(r.amount) || 0;
        }
      }
      return { ...mo, inc, exp };
    });
    const max = Math.max(1, ...data.map(d => Math.max(d.inc, d.exp)));
    document.getElementById('chartBars').innerHTML = data.map(d => {
      // 柱子下面的数字是当月的净额（收入 − 支出），不是单看收入：
      // 只看收入的话，支出比收入还多的月份会被显示成正数，看着像结余。
      const net = d.inc - d.exp;
      const has = d.inc || d.exp;
      const cls = net > 0 ? 'net-pos' : net < 0 ? 'net-neg' : 'net-zero';
      const sign = net > 0 ? '+' : net < 0 ? '-' : '';
      return `
      <div class="chart-col">
        <div style="display:flex;gap:6px;align-items:flex-end;height:130px;width:100%;justify-content:center">
          <div class="bar inc" style="height:${(d.inc / max * 100).toFixed(0)}%" title="收入 ${yuan(d.inc)}"></div>
          <div class="bar exp" style="height:${(d.exp / max * 100).toFixed(0)}%" title="支出 ${yuan(d.exp)}"></div>
        </div>
        <div class="vl ${cls}" title="收入 ${yuan(d.inc)} − 支出 ${yuan(d.exp)}">${has ? sign + yuan(Math.abs(net)) : ''}</div>
        <div class="ml">${MONTHS[d.m]}</div>
      </div>`;
    }).join('');
  }

  function renderTable(records) {
    const tb = document.getElementById('fundTbody');
    if (!records.length) {
      tb.innerHTML = '<tr><td colspan="5" style="text-align:center;color:var(--muted)">暂无班费记录</td></tr>';
      return;
    }
    const rows = [];
    for (const r of records) {
      const atts = r.attachments || [];
      const open = !!EXPANDED[r.id];
      rows.push(`<tr>
        <td class="nowrap">${escapeText(r.date)}</td>
        <td>${r.type === 'income' ? '<span class="tag tag-user" style="background:#eafaf1;color:var(--ok)">收入</span>' : '<span class="tag tag-super">支出</span>'}</td>
        <td style="font-weight:700;${r.type === 'income' ? 'color:var(--ok)' : 'color:var(--danger)'}">${r.type === 'income' ? '+' : '-'}${yuan(r.amount)}</td>
        <td>${escapeText(r.desc || '—')}${atts.length ? ` <span style="font-size:11px;color:var(--muted)">🖼 ${atts.length}</span>` : ''}</td>
        <td style="white-space:nowrap">
          <button class="btn btn-ghost expand-btn exp-btn" data-id="${r.id}">${open ? '收起' : '详情'}</button>
          ${canEdit() ? `<button class="btn btn-danger del-btn del-fund" data-id="${r.id}" style="margin-left:4px">删</button>` : ''}
        </td>
      </tr>`);
      if (open) {
        rows.push(`<tr class="fund-detail"><td colspan="5">
          <div style="font-size:13px;color:var(--muted);margin-bottom:6px">
            记录人：${escapeText(r.by || '—')} · 记录于 ${escapeText(r.created_at || '—')}
          </div>
          <div class="fund-imgs" data-rid="${r.id}">
            ${atts.map(a => `<div class="fund-img">
              <a href="/api/funds/${r.id}/attachments/${encodeURIComponent(a.id)}" class="fund-img-link" data-name="${escapeText(a.name)}">
                <img src="/api/funds/${r.id}/attachments/${encodeURIComponent(a.id)}" alt="${escapeText(a.name)}">
              </a>
              <div class="cap">${escapeText(a.name)}<br>${fmtSize(a.size)}</div>
              ${canEdit() ? `<button class="rm fund-img-del" data-rid="${r.id}" data-aid="${escapeText(a.id)}" title="删除图片">×</button>` : ''}
            </div>`).join('')}
            ${canEdit() ? `<div style="display:flex;align-items:center">
              <button class="btn btn-ghost fund-img-add" data-rid="${r.id}" style="height:120px;width:120px;border-style:dashed">＋<br>上传凭据</button>
              <input type="file" class="fund-file" data-rid="${r.id}" accept="image/*" hidden>
            </div>` : ''}
          </div>
          ${!atts.length && !canEdit() ? '<div style="color:var(--muted);font-size:13px;font-style:italic">暂无凭据图片</div>' : ''}
        </td></tr>`);
      }
    }
    tb.innerHTML = rows.join('');

    // 展开/收起
    tb.querySelectorAll('.exp-btn').forEach(b => {
      b.onclick = () => { const id = Number(b.dataset.id); EXPANDED[id] = !EXPANDED[id]; renderTable(RECORDS); };
    });
    // 删除记录
    tb.querySelectorAll('.del-fund').forEach(b => {
      b.onclick = async () => {
        if (!confirm('确定删除这条班费记录？（其凭据图片会一并删除）')) return;
        try { await api(`/api/funds/${b.dataset.id}`, { method: 'DELETE' }); toast('已删除'); await load(); }
        catch (e) { toast(e.message); }
      };
    });
    // 上传凭据
    // 凭据图片在页内放大，不开新标签页（见 common.js 的 showImage）
    tb.querySelectorAll('.fund-img-link').forEach(a => {
      a.onclick = (e) => { e.preventDefault(); showImage(a.getAttribute('href'), a.dataset.name); };
    });
    tb.querySelectorAll('.fund-img-add').forEach(b => {
      b.onclick = () => {
        const inp = tb.querySelector(`.fund-file[data-rid="${b.dataset.rid}"]`);
        if (inp) inp.click();
      };
    });
    tb.querySelectorAll('.fund-file').forEach(inp => {
      inp.onchange = async (e) => {
        const f = e.target.files[0]; e.target.value = '';
        if (!f) return;
        await uploadImage(Number(inp.dataset.rid), f);
      };
    });
    // 删除图片
    tb.querySelectorAll('.fund-img-del').forEach(b => {
      b.onclick = async () => {
        if (!confirm('删除这张凭据图片？')) return;
        try {
          await api(`/api/funds/${b.dataset.rid}/attachments/${b.dataset.aid}`, { method: 'DELETE' });
          toast('图片已删除'); await load();
        } catch (e) { toast(e.message); }
      };
    });
  }

  // FormData 上传（带进度）：api() 固定加 JSON 头会丢 multipart boundary，必须用 XHR
  function apiForm(url, formData, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url);
      xhr.withCredentials = true;
      xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(Math.round(e.loaded / e.total * 100)); };
      xhr.onload = () => {
        let data = null;
        try { data = JSON.parse(xhr.responseText); } catch (_) {}
        if (xhr.status >= 200 && xhr.status < 300) resolve(data);
        else reject(new Error((data && data.error) || `请求失败 (${xhr.status})`));
      };
      xhr.onerror = () => reject(new Error('网络错误'));
      xhr.send(formData);
    });
  }

  async function uploadImage(rid, file) {
    if (!file.type.startsWith('image/')) { toast('只能上传图片'); return; }
    if (file.size > 10 * 1024 * 1024) { toast('图片不能超过 10MB'); return; }
    const msg = document.getElementById('fundMsg');
    const fd = new FormData();
    fd.append('file', file);
    try {
      if (msg) msg.innerHTML = '<div class="alert info">上传中…</div>';
      await apiForm(`/api/funds/${rid}/attachments`, fd, p => { if (msg) msg.innerHTML = `<div class="alert info">上传中 ${p}%…</div>`; });
      if (msg) msg.innerHTML = '';
      toast('凭据已上传 ✓');
      EXPANDED[rid] = true;
      await load();
    } catch (e) {
      if (msg) msg.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`;
      toast(e.message);
    }
  }

  async function addRecord() {
    const date = document.getElementById('fundDate').value;
    const type = document.getElementById('fundType').value;
    const amount = document.getElementById('fundAmount').value;
    const desc = document.getElementById('fundDesc').value.trim();
    const msg = document.getElementById('fundMsg');
    if (!date || !amount || Number(amount) <= 0) { msg.innerHTML = '<div class="alert">请填写日期和有效金额</div>'; return; }
    try {
      await api('/api/funds', { method: 'POST', body: JSON.stringify({ date, type, amount: Number(amount), desc }) });
      document.getElementById('fundAmount').value = '';
      document.getElementById('fundDesc').value = '';
      msg.innerHTML = '';
      toast('已添加');
      await load();
    } catch (e) { msg.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`; }
  }

  document.getElementById('fundAdd').onclick = addRecord;
  ['fundAmount', 'fundDesc'].forEach(id => {
    document.getElementById(id).addEventListener('keydown', e => { if (e.key === 'Enter') addRecord(); });
  });

  // 实时同步
  connectSync((msg) => { if (msg && msg.type === 'funds') load().catch(() => {}); });

  init().catch(e => toast(e.message));
})();
