// 后台：用户管理 + 学期设置 + 操作日志
let me = null;

(async function () {
  ensureThemeUI();
  document.getElementById('version').textContent = App.VERSION;
  try {
    const { user } = await api('/api/me');
    if (!user) { location.href = '/login.html'; return; }
    if ((user.roleLevel || 0) < 1) {
      const tip = document.getElementById('permTip');
      tip.hidden = false;
      tip.textContent = '权限不足：后台仅管理员及以上可访问。';
      return;
    }
    me = user;
    bindTabs();

    // 创建用户仅超管
    if (me.roleLevel < 2) document.getElementById('createBtn').hidden = true;

    // 学期设置 tab 仅超管；操作日志仅电教委员（其他人点开显示提示）
    if (me.roleLevel >= 2) {
      await loadTerm();
    } else {
      document.getElementById('tabTermBtn').hidden = true;
    }
    // 假期（管理员及以上）
    await loadHolidays();
    initHolidayTools();
    // 推送 / 备份（仅超管）
    if (me.roleLevel >= 2) await loadPush();
    else document.getElementById('tabPushBtn').hidden = true;
    // AI 助手：仅电教委员可见可管理（其他人无此 tab）
    if (me.position === '电教委员') {
      await loadAiChat();
      await loadAiStats();
    } else {
      document.getElementById('tabAiBtn').hidden = true;
    }
    // 主页布局：只有电教委员能改，其他人连标签都看不到
    if (me.position === '电教委员') {
      await loadHomeLayout();
      await loadWeatherCfg();
    } else {
      document.getElementById('tabHomeBtn').hidden = true;
      document.getElementById('tabWeatherBtn').hidden = true;
    }
    // 操作日志：仅电教委员可查看
    // 悄悄话举报：仅电教委员（管理员看不到同学私信）
    if (me.position !== '电教委员') document.getElementById('tabDmBtn').hidden = true;
    // 操作日志：仅电教委员可查看
    if (me.position === '电教委员') {
      document.getElementById('logCnBox').hidden = false;
      await loadLogs();
      document.getElementById('rawLogBtn').hidden = false;
      document.getElementById('logDownloadBtn').hidden = false;
    } else if (me.roleLevel >= 2) {
      // 班主任（超管但非电教委员）：显示"维护中"
      showLogPerm('maintenance');
    } else {
      // 管理员：显示"权限不足"
      showLogPerm('forbidden');
    }
    await loadNoticeAdmin();
    await loadCountdownPanel();

    await loadUsers();

    // 职位名额：仅电教委员可见可改（其他人连这一块都不显示）
    if (me.position === '电教委员') {
      document.getElementById('posLimitBox').hidden = false;
      await loadPositionLimits();
    }

    bindEvents();

    // 支持从主页 #term 锚点直达
    if (location.hash === '#term') switchTab('term');
  } catch (e) {
    location.href = '/login.html';
  }
})();

function roleTag(level) {
  if (level === 2) return '<span class="tag tag-super">超级管理员</span>';
  if (level === 1) return '<span class="tag tag-admin">管理员</span>';
  if (level === 0) return '<span class="tag tag-user">普通用户</span>';
  return '<span class="tag tag-pending">未设置</span>';
}

// ---------- Tabs ----------
function bindTabs() {
  document.querySelectorAll('#adminTabs .tab').forEach(t => {
    t.onclick = () => switchTab(t.dataset.tab);
  });
}
function switchTab(name) {
  if (name === 'dm') loadDmReports();
  document.querySelectorAll('#adminTabs .tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
  ['users', 'notice', 'home', 'weather', 'countdown', 'term', 'holiday', 'push', 'ai', 'dm', 'logs'].forEach(p => {
    document.getElementById('pane-' + p).hidden = (p !== name);
  });
}

// ---------- 公告管理 ----------
// FormData 上传（带进度；api() 固定加 JSON 头，会丢 multipart boundary）
function apiFormAnn(url, formData, onProgress) {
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
async function loadNoticeAdmin() {
  try {
    const { announcements } = await api('/api/announcements');
    const box = document.getElementById('noticeAdminList');
    box.innerHTML = announcements.length ? announcements.map(a => `
      <div class="notice-item">
        <div class="notice-item-title">${noticeLevelTag(a.level)}${escapeText(a.title)}
          ${(a.attachments || []).length ? `<span class="ann-att-badge" style="margin-left:8px">📎 ${a.attachments.length}</span>` : ''}
          ${a.active ? '' : '<span class="tag tag-pending" style="margin-left:8px">已过期</span>'}
        </div>
        ${a.content ? `<div class="notice-item-content">${escapeText(a.content)}</div>` : ''}
        ${(a.attachments || []).length ? `<div style="font-size:12px;color:var(--muted);margin-top:4px">附件：${a.attachments.map(x => escapeText(x.name)).join('、')}</div>` : ''}
        <div class="notice-item-meta">${escapeText(a.createdBy || '')} · ${escapeText(a.created_at || '')}${a.expiresAt ? ` · ${a.expiresAt} 后过期` : ' · 永久'}</div>
        <button class="btn btn-danger notice-del" data-id="${a.id}" style="margin-top:8px">删除</button>
      </div>`).join('') : '<div class="alert info">暂无公告</div>';
    box.querySelectorAll('.notice-del').forEach(b => {
      b.onclick = async () => {
        if (!confirm('确定删除这条公告？（其附件会一并删除）')) return;
        try {
          await api(`/api/announcements/${b.dataset.id}`, { method: 'DELETE' });
          toast('已删除');
          loadNoticeAdmin();
        } catch (e) { toast(e.message); }
      };
    });
  } catch (e) { /* 无权限忽略 */ }
}
async function publishNotice() {
  const title = document.getElementById('noticeTitle').value.trim();
  const content = document.getElementById('noticeContent').value.trim();
  const expiresAt = document.getElementById('noticeExpires').value;
  const level = document.getElementById('noticeLevel').value;
  const files = document.getElementById('noticeFiles').files;
  if (!title) { toast('标题不能为空'); return; }
  try {
    const { announcement } = await api('/api/announcements', { method: 'POST', body: JSON.stringify({ title, content, expiresAt, level }) });
    // 附件逐个上传（发布成功后再传，失败不影响公告本身）
    if (announcement && files.length) {
      let okN = 0, failN = 0;
      for (const file of files) {
        const fd = new FormData();
        fd.append('file', file);
        try { await apiFormAnn(`/api/announcements/${announcement.id}/attachments`, fd); okN++; }
        catch (e) { failN++; console.warn('附件上传失败:', file.name, e.message); }
      }
      toast(`公告已发布${okN ? `，附件 ${okN} 个已上传` : ''}${failN ? `（${failN} 个失败）` : ''}`);
    } else {
      toast('公告已发布');
    }
    document.getElementById('noticeTitle').value = '';
    document.getElementById('noticeContent').value = '';
    document.getElementById('noticeExpires').value = '';
    document.getElementById('noticeFiles').value = '';
    document.getElementById('noticeLevel').value = 'normal';   // 级别回到默认，免得下一条误发成"紧急"
    loadNoticeAdmin();
    if (me.position === '电教委员') await loadLogs();
  } catch (e) { toast(e.message); }
}

// ---------- 倒计时设置 ----------
function cdRowHtml(label = '', date = '') {
  return `
    <div class="cd-edit-row">
      <input class="cd-edit-label" placeholder="名称，如：期末考试" value="${escapeText(label)}" maxlength="30">
      <input class="cd-edit-date" type="date" value="${date}">
      <button class="btn btn-danger cd-edit-del">×</button>
    </div>`;
}
async function loadCountdownPanel() {
  try {
    const cd = await api('/api/countdown');
    document.getElementById('cdEnabled').checked = !!cd.enabled;
    const box = document.getElementById('cdItems');
    box.innerHTML = (cd.items || []).map(it => cdRowHtml(it.label, it.date)).join('') || '';
    bindCdRows();
  } catch (e) { /* 忽略 */ }
}
function bindCdRows() {
  document.querySelectorAll('#cdItems .cd-edit-del').forEach(b => {
    b.onclick = () => b.closest('.cd-edit-row').remove();
  });
}
async function saveCountdown() {
  const items = [];
  document.querySelectorAll('#cdItems .cd-edit-row').forEach(row => {
    const label = row.querySelector('.cd-edit-label').value.trim();
    const date = row.querySelector('.cd-edit-date').value;
    if (label && date) items.push({ label, date });
  });
  try {
    await api('/api/countdown', {
      method: 'PUT',
      body: JSON.stringify({ enabled: document.getElementById('cdEnabled').checked, items }),
    });
    document.getElementById('cdMsg').innerHTML = '<div class="alert info">✓ 已保存，主页即时生效</div>';
    toast('倒计时已保存');
    if (me.position === '电教委员') await loadLogs();
  } catch (e) {
    document.getElementById('cdMsg').innerHTML = `<div class="alert">${escapeText(e.message)}</div>`;
  }
}

/* ---------- 主页布局（仅电教委员） ----------
 * 主页显示哪些块、谁先谁后，存在服务端 settings.homeLayout 里。
 * 这里做两件事：把 blocks 画成可拖动的行、把用户改完的顺序和内容原样送回去。
 * 顺序以**界面 DOM 为准**（拖动时直接挪节点），content 以输入框当前值为准。 */

// 内置块的中文名：key 由服务端定，这里只负责显示得让人看懂
const HB_BUILTINS = {
  homework: '📝 作业', birthday: '🎂 生日', duty: '🧹 值日生', notices: '📢 公告',
  countdown: '⏳ 倒计时', progress: '📅 学期进度', greeting: '👋 问候语', weather: '🌤️ 天气',
};
const HB_BUILTIN_KEYS = ['greeting', 'countdown', 'progress', 'weather', 'birthday', 'homework', 'duty', 'notices'];
let hbDragging = null;   // 正在拖的那一行
let hbSeq = 0;           // 本地新增块的临时 id（保存时服务端会给出正式 id）

/* 公告级别标签：主页上会红/橙高亮并弹窗提醒，后台列表也标出来，
 * 免得发完就忘了自己标过什么级别。 */
function noticeLevelTag(level) {
  const m = { urgent: ['紧急', 'urgent'], important: ['重要', 'important'] }[level];
  return m ? `<span class="lv-tag ${m[1]}" style="margin-right:6px">${m[0]}</span>` : '';
}

function escAttr(s) {
  // escapeText 不转义引号，写进 value="..." 里必须补上
  return escapeText(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

async function loadHomeLayout() {
  const box = document.getElementById('hbList');
  if (!box) return;
  box.innerHTML = '<div style="color:var(--muted);font-size:13px">加载中…</div>';
  try {
    const r = await api('/api/home-layout');
    renderHomeLayout(Array.isArray(r.blocks) ? r.blocks : []);
  } catch (e) {
    box.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`;
  }
}

/* ---------- 天气（v2.34）：城市 + 开关，只有电教委员能改 ----------
 * 接口是 GET/PUT /api/weather/settings；坐标由服务端自己查，前端只传城市名。
 * 拿不到设置也不能把整块藏起来 —— 那样没人知道要去哪里改。 */
async function loadWeatherCfg() {
  const box = document.getElementById('weatherCfg');
  const msg = document.getElementById('wxMsg');
  const cityInput = document.getElementById('wxCity');
  const enabled = document.getElementById('wxEnabled');
  const save = document.getElementById('wxSave');
  const nowEl = document.getElementById('wxNow');
  if (!box || !cityInput || !enabled || !save) return;
  box.hidden = false;
  const showNow = (s, fallbackCity) => {
    if (!nowEl) return;
    const city = (s && s.city) || fallbackCity || '—';
    const lat = Number(s && s.lat), lon = Number(s && s.lon);
    const pos = (Number.isFinite(lat) && Number.isFinite(lon)) ? `（${lat.toFixed(2)}, ${lon.toFixed(2)}）` : '';
    nowEl.textContent = `当前：${city}${pos} · ${(s && s.enabled === false) ? '已关闭' : '已开启'}`;
  };
  try {
    const r = await api('/api/weather/settings');
    const s = (r && r.settings) || {};
    enabled.checked = s.enabled !== false;
    cityInput.value = s.city || '';
    showNow(s);
  } catch (e) {
    msg.innerHTML = '<div class="alert">天气设置读取失败：' + escapeText(e.message) + '</div>';
  }
  save.onclick = async () => {
    const city = cityInput.value.trim();
    msg.innerHTML = '';
    if (!city) { msg.innerHTML = '<div class="alert">城市名不能为空</div>'; return; }
    save.disabled = true;
    try {
      const r = await api('/api/weather/settings', {
        method: 'PUT',
        body: JSON.stringify({ city, enabled: enabled.checked }),
      });
      const s = (r && r.settings) || {};
      cityInput.value = s.city || city;
      showNow(s, city);
      msg.innerHTML = '<div class="alert info">✓ 已保存，主页天气立即生效</div>';
      toast('天气设置已保存');
    } catch (e) {
      msg.innerHTML = '<div class="alert">' + escapeText(e.message) + '</div>';
    } finally {
      save.disabled = false;
    }
  };
}

function renderHomeLayout(blocks) {
  const list = document.getElementById('hbList');
  if (!list) return;
  list.innerHTML = blocks.map(hbRowHtml).join('');
  bindHomeLayout();
  renderHbMissing();
}

function hbRowHtml(b) {
  const id = escAttr(b.id || '');
  const hidden = b.hidden === true;
  const vis = `<label class="hb-vis" title="关掉后主页不显示这一块"><input type="checkbox" class="hb-vis-cb"${hidden ? '' : ' checked'}> 显示</label>`;
  const head = (name, kind, extra) => `<div class="hb-rowhead">
      <span class="hb-name">${name}</span><span class="hb-kind">${kind}</span>${vis}${extra || ''}
    </div>`;
  if (b.type === 'builtin') {
    const key = String(b.key || '');
    if (!HB_BUILTINS.hasOwnProperty(key)) return '';   // 不认识的内置块：不画，也不会发回服务端
    return `<div class="hb-row${hidden ? ' hb-off' : ''}" data-id="${id}" data-type="builtin" data-key="${escAttr(key)}">
      <div class="hb-handle" title="按住拖动排序">≡</div>
      <div class="hb-main">
        ${head(HB_BUILTINS[key], '内置块')}
        <div class="hb-fixed">内容由系统自动生成，不能删除、不能改内容。</div>
      </div>
    </div>`;
  }
  if (b.type === 'text') {
    return `<div class="hb-row${hidden ? ' hb-off' : ''}" data-id="${id}" data-type="text">
      <div class="hb-handle" title="按住拖动排序">≡</div>
      <div class="hb-main">
        ${head(`<span class="hb-name-text">${escapeText(b.title || '未命名文字块')}</span>`, '文字块',
          '<button class="btn btn-danger hb-del" title="删除这一块">删除</button>')}
        <div class="hb-grid">
          <div><label>标题</label><input class="hb-f-title" maxlength="40" placeholder="如：今日提醒" value="${escAttr(b.title || '')}"></div>
          <div><label>内容（换行会原样显示）</label><textarea class="hb-f-text" maxlength="2000" placeholder="如：明天带实验服">${escapeText(b.text || '')}</textarea></div>
        </div>
      </div>
    </div>`;
  }
  if (b.type === 'link') {
    return `<div class="hb-row${hidden ? ' hb-off' : ''}" data-id="${id}" data-type="link">
      <div class="hb-handle" title="按住拖动排序">≡</div>
      <div class="hb-main">
        ${head(`<span class="hb-name-text">${escapeText(b.title || '未命名链接')}</span>`, '链接块',
          '<button class="btn btn-danger hb-del" title="删除这一块">删除</button>')}
        <div class="hb-grid">
          <div><label>标题</label><input class="hb-f-title" maxlength="40" placeholder="如：班级共享盘" value="${escAttr(b.title || '')}"></div>
          <div><label>链接（http:// 或 https:// 开头）</label><input class="hb-f-url" maxlength="500" placeholder="https://..." value="${escAttr(b.url || '')}"></div>
          <div><label>说明（可选）</label><input class="hb-f-desc" maxlength="80" placeholder="如：课件和资料" value="${escAttr(b.desc || '')}"></div>
        </div>
      </div>
    </div>`;
  }
  return '';
}

/* 从界面读出当前布局：一个 DOM 行对应一个块，顺序就是 DOM 顺序。
 * 拖动/增删/保存之前都先跑一遍，免得把正在改的内容丢了。 */
function collectHomeBlocks() {
  const out = [];
  document.querySelectorAll('#hbList .hb-row').forEach(row => {
    const type = row.dataset.type;
    const b = { id: row.getAttribute('data-id') || '', type, hidden: !row.querySelector('.hb-vis-cb').checked };
    if (type === 'builtin') { b.key = row.dataset.key; out.push(b); return; }
    const val = (sel) => { const el = row.querySelector(sel); return el ? el.value.trim() : ''; };
    if (type === 'text') { b.title = val('.hb-f-title'); b.text = val('.hb-f-text'); }
    else if (type === 'link') { b.title = val('.hb-f-title'); b.url = val('.hb-f-url'); b.desc = val('.hb-f-desc'); }
    out.push(b);
  });
  return out;
}

/* 缺失的内置块提示。
 * 内置块的内容是自动的，删掉之后界面上看不出任何痕迹；而服务端的默认布局只在
 * 从没配置过时给一次 —— 误删了就真找不回来了。所以这里列出来，允许一键加回。 */
function renderHbMissing() {
  const box = document.getElementById('hbMissing');
  if (!box) return;
  const have = new Set(collectHomeBlocks().filter(b => b.type === 'builtin').map(b => b.key));
  const missing = HB_BUILTIN_KEYS.filter(k => !have.has(k));
  if (!missing.length) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  box.innerHTML = `<div class="alert info">这 ${missing.length} 个内置块不在当前布局里（可能是误删）：
    ${missing.map(k => `<button class="btn btn-ghost hb-add-back" data-key="${k}" style="margin:6px 6px 0 0;padding:4px 12px;font-size:12.5px">＋ 加回「${HB_BUILTINS[k]}」</button>`).join('')}
    <div style="font-size:12px;margin-top:8px">加回后会排在最后，可以拖动调整位置。</div></div>`;
  box.querySelectorAll('.hb-add-back').forEach(btn => {
    btn.onclick = () => {
      const blocks = collectHomeBlocks();
      blocks.push({ id: newLocalId(), type: 'builtin', key: btn.dataset.key, hidden: false });
      renderHomeLayout(blocks);
    };
  });
}

function newLocalId() { hbSeq++; return 'new-' + Date.now() + '-' + hbSeq; }

function addHomeBlock(type) {
  const blocks = collectHomeBlocks();
  blocks.push(type === 'text'
    ? { id: newLocalId(), type: 'text', title: '', text: '', hidden: false }
    : { id: newLocalId(), type: 'link', title: '', url: '', desc: '', hidden: false });
  renderHomeLayout(blocks);
  // 新块加在最下面：滚过去、焦点放到标题上，省得用户自己找
  const rows = document.querySelectorAll('#hbList .hb-row');
  const last = rows[rows.length - 1];
  if (!last) return;
  last.scrollIntoView({ block: 'nearest' });
  const t = last.querySelector('.hb-f-title');
  if (t) t.focus();
}

function bindHomeLayout() {
  const list = document.getElementById('hbList');
  if (!list) return;
  list.querySelectorAll('.hb-row').forEach(row => {
    /* 默认不可拖：不然在输入框里选文字也会被浏览器当成拖动。
     * 只有按住把手才把这一行变成可拖。 */
    row.draggable = false;
    const handle = row.querySelector('.hb-handle');
    if (handle) handle.onmousedown = () => { row.draggable = true; };
    row.ondragstart = (e) => {
      hbDragging = row;
      row.classList.add('dragging');
      try { e.dataTransfer.setData('text/plain', row.dataset.id || 'block'); } catch (_) {}
      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
    };
    row.ondragover = (e) => {
      if (!hbDragging || hbDragging === row) return;
      e.preventDefault();   // 不阻止默认行为就不会触发 drop
      const box = row.getBoundingClientRect();
      const after = e.clientY > box.top + box.height / 2;
      list.insertBefore(hbDragging, after ? row.nextSibling : row);
    };
    row.ondrop = (e) => e.preventDefault();
    row.ondragend = () => {
      row.draggable = false;
      row.classList.remove('dragging');
      if (!hbDragging) return;
      hbDragging = null;
      renderHomeLayout(collectHomeBlocks());   // 顺序以界面为准，重画一遍
    };
    // 标题边打边同步行头显示的名字，行头不至于停在上一次渲染时的旧名字
    row.querySelectorAll('.hb-f-title').forEach(inp => {
      inp.oninput = () => {
        const n = row.querySelector('.hb-name-text');
        if (n) n.textContent = inp.value.trim() || (row.dataset.type === 'link' ? '未命名链接' : '未命名文字块');
      };
    });
    const cb = row.querySelector('.hb-vis-cb');
    if (cb) cb.onchange = () => row.classList.toggle('hb-off', !cb.checked);
    const del = row.querySelector('.hb-del');
    if (del) del.onclick = () => {
      if (!confirm('删除这个块？保存后主页上就没有它了。')) return;
      const rows = [...list.querySelectorAll('.hb-row')];
      const blocks = collectHomeBlocks();
      blocks.splice(rows.indexOf(row), 1);
      renderHomeLayout(blocks);
    };
  });
}

async function saveHomeLayout() {
  const msg = document.getElementById('hbMsg');
  // 标题和内容都没填的空块不发送：它在主页上本来就不显示，发过去只是存垃圾数据
  const blocks = collectHomeBlocks().filter(b => (b.type !== 'text' && b.type !== 'link') || b.title || b.text || b.url);
  for (const b of blocks) {
    if (b.type === 'link') {
      if (!b.title) { msg.innerHTML = '<div class="alert">链接块要有标题（主页上靠它说明这个链接是什么）。</div>'; return; }
      // 前端只挡明显的错；地址合法不合法最终由服务端说了算
      if (!/^https?:\/\//i.test(b.url)) {
        msg.innerHTML = `<div class="alert">链接「${escapeText(b.title)}」的地址要以 http:// 或 https:// 开头。</div>`;
        return;
      }
    }
  }
  msg.innerHTML = '<div class="alert info">保存中…</div>';
  try {
    const r = await api('/api/home-layout', { method: 'PUT', body: JSON.stringify({ blocks }) });
    // 服务端返回的才是最终结果（id 由它分配）：有就按它重画
    renderHomeLayout(Array.isArray(r && r.blocks) ? r.blocks : blocks);
    msg.innerHTML = '<div class="alert info">✓ 已保存，主页即时生效</div>';
    toast('主页布局已保存');
    if (me.position === '电教委员') await loadLogs();
  } catch (e) {
    // 服务端拒绝时把它的原话显示出来，不要自己编一句
    msg.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`;
  }
}

// ---------- 用户列表 ----------
async function loadUsers() {
  const { users } = await api('/api/admin/users');
  const tbody = document.getElementById('userTbody');
  tbody.innerHTML = users.map(u => {
    const status = u.first_login
      ? '<span class="tag tag-pending">待首次设置</span>'
      : '<span class="tag tag-user">正常</span>';
    const canReset = me.roleLevel >= 2 || (u.role_level || 0) === 0;
    const resetBtn = canReset
      ? `<button class="btn btn-danger reset-btn" data-id="${u.id}" data-name="${escapeText(u.display_name)}">重置</button>`
      : '<span style="color:var(--muted)">—</span>';
    const roleBtn = me.roleLevel >= 2
      ? `<button class="btn setrole-btn" data-id="${u.id}" data-name="${escapeText(u.display_name)}" data-pos="${escapeText(u.position || '')}" data-pos2="${escapeText(u.position2 || '')}">设权限</button>`
      : '';
    const delBtn = me.roleLevel >= 2 && u.id !== me.id
      ? `<button class="btn btn-danger del-user-btn" data-id="${u.id}" data-name="${escapeText(u.display_name)}" data-username="${escapeText(u.username)}">删除</button>`
      : '';
    return `<tr>
      <td class="nowrap">${escapeText(u.display_name)}</td>
      <td class="nowrap"><code>${escapeText(u.username)}</code></td>
      <td class="nowrap">${escapeText(u.student_id)}</td>
      <td class="nowrap">${u.position ? `<span class="pos-cell" title="${escapeText([u.position, u.position2].filter(Boolean).join(' · '))}">${escapeText([u.position, u.position2].filter(Boolean).join(' · '))}</span>` : '—'}</td>
      <td class="nowrap">${roleTag(u.role_level)}</td>
      <td class="nowrap">${status}</td>
      <td class="nowrap">${genderSel(u)}</td>
      <td class="nowrap" style="font-size:12px;color:var(--muted)">${lastSeenCell(u)}</td>
      <td class="ops">${resetBtn} ${roleBtn} ${delBtn}</td>
    </tr>`;
  }).join('');
}

/* 操作类型中文映射。
 * 服务端每加一处 auth.log(xxx, 'some_action', ...) 就要在这里补一条，
 * 否则日志的「操作」列会直接显示英文 code。（曾经漏了十几个，页面上半中半英。）
 * 加个兜底：万一还是漏了，至少把下划线去掉，不至于看着像乱码。 */
const ACTION_NAMES = {
  login: '登录', logout: '登出', access: '访问', setup: '初始设置',
  edit_memo: '编辑备忘录', override_memo: '今日默认显示',
  set_timetable: '保存课表', set_term: '学期设置',
  add_swap: '新增换课', del_swap: '删除换课',
  add_announcement: '发布公告', del_announcement: '删除公告', del_announcement_expired: '公告过期清理',
  set_countdown: '倒计时设置', set_support: '技术支持页',
  add_finance: '新增收支', del_finance: '删除收支',
  add_fund: '新增班费', del_fund: '删除班费',
  reset_user: '重置账号', create_user: '创建用户', set_role: '设置权限',
  set_position_limit: '设置职位名额',
  change_password: '修改密码', change_username: '修改账号',
  set_duty: '保存值日表', set_duty_jobs: '值日分工模板',
  set_holidays: '保存假期设置', sync_holidays: '同步法定假日', import_holiday_preset: '导入校历预设',
  add_attachment: '上传附件', del_attachment: '删除附件', set_att_expiry: '调整附件到期',
  set_ai_chat: 'AI 助手设置', ai_chat: 'AI 对话',
  ai_retry: 'AI 空回答重试', ai_empty: 'AI 未返回内容', ai_error: 'AI 模型报错',
  ai_ctx_error: 'AI 数据构建出错', ai_ctx_short: 'AI 上下文过短',
  clean_astrbot_sessions: '清理 AstrBot 会话',
  set_client_download: '下载信息设置',
  set_push: '推送设置', test_push: '测试推送', daily_push: '每日定时推送',
  run_backup: '手动备份', set_syslog_path: '日志路径设置',
  add_long_hw: '新增长作业', del_long_hw: '删除长作业',
  add_vote: '发起投票', vote: '参与投票', del_vote: '删除投票',
  add_wall: '发布留言', del_wall: '删除留言',
  report_dm: '举报悄悄话', reveal_dm_sender: '查看匿名悄悄话发件人',
  export_dm: '导出聊天记录', import_dm: '导入聊天记录',
  add_wall_reply: '回复留言', del_wall_reply: '删除留言回复',
  set_profile: '修改昵称设置', set_anon_code: '修改匿名代号',
  set_home_layout: '保存主页布局',
  restore_memo: '恢复历史版本', delete_user: '删除账号',
};
// 兜底：没收录的 action 至少去掉下划线，别让页面出现 snake_case
/* 性别：活动接龙的「仅限男生/仅限女生」要用。
 * 管理员及以上可以直接改（同学自己也能在「我的」里改）。 */
function genderSel(u) {
  const v = u.gender || '';
  const opts = [['', '—'], ['male', '男'], ['female', '女']]
    .map(([val, label]) => `<option value="${val}"${v === val ? ' selected' : ''}>${label}</option>`).join('');
  return `<select class="gender-sel" data-id="${u.id}" data-name="${escapeText(u.display_name)}"
    style="padding:3px 6px;font-size:12px;border-radius:7px;border:1px solid var(--border);background:var(--card);color:inherit">${opts}</select>`;
}

/* 悄悄话举报：只有被举报的那条（连同所在对话）会到这里。
 * 平时电教委员看不到任何私信 —— 这是这个功能能被同学信任的前提。 */
async function loadDmReports() {
  const box = document.getElementById('dmReportList');
  if (!box) return;
  box.innerHTML = '<div style="color:var(--muted)">加载中…</div>';
  try {
    const r = await api('/api/admin/dm-reports');
    if (!r.reports.length) {
      box.innerHTML = '<div class="empty-box">没有待处理的举报</div>';
      return;
    }
    box.innerHTML = r.reports.map(x => `
      <div class="act-card" style="${x.reportHandled ? 'opacity:.6' : ''}">
        <div class="act-title" style="font-size:15px">
          ${x.anonymous ? '🌫️ ' : ''}${escapeText(x.fromName)} → ${escapeText(x.toName)}
          ${x.reportHandled ? '<span class="act-tag">已处理</span>' : '<span class="act-tag hot">待处理</span>'}
        </div>
        <div class="act-meta">
          举报人：${escapeText(x.reporter)}　·　${escapeText(x.reportedAt || '')}
          ${x.reason ? '　·　理由：' + escapeText(x.reason) : ''}
        </div>
        <div style="margin-top:10px;font-size:13px;color:var(--muted)">对话上下文（被举报的那条已标出）：</div>
        <div style="margin-top:6px;display:flex;flex-direction:column;gap:6px">
          ${x.context.map(c => `
            <div style="padding:7px 11px;border-radius:10px;font-size:13px;
              background:${c.reportId ? '#fff1f0' : 'var(--bg)'};
              border:1px solid ${c.reportId ? '#ffccc7' : 'var(--border)'}">
              <b>${escapeText(c.by)}</b> · ${escapeText(c.at)}
              <div style="margin-top:3px;white-space:pre-wrap;word-break:break-word">${escapeText(c.text)}</div>
            </div>`).join('')}
        </div>
        <div class="act-acts">
          ${x.reportHandled ? '' : `<button class="btn btn-ghost dm-done" data-id="${x.id}" style="margin:0;font-size:12px;padding:5px 12px">标记已处理</button>`}
          <button class="btn btn-danger dm-del" data-id="${x.id}" style="margin:0;font-size:12px;padding:5px 12px">删除这条消息</button>
        </div>
      </div>`).join('');
    box.querySelectorAll('.dm-done').forEach(b => b.onclick = async () => {
      await api('/api/admin/dm-reports/' + b.dataset.id + '/done', { method: 'POST' });
      toast('已标记'); loadDmReports();
    });
    box.querySelectorAll('.dm-del').forEach(b => b.onclick = async () => {
      if (!confirm('删除这条消息？删掉后双方都看不到了。')) return;
      await api('/api/messages/' + b.dataset.id, { method: 'DELETE' });
      toast('已删除'); loadDmReports();
    });
  } catch (e) { box.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`; }
}

/* 「最后访问」这一格。
 * 显示的是操作日志里最新那条动作（access = 打开过网站），鼠标悬停能看到
 * 具体做了什么 + 最后登录时间。只写"最后登录"是看不出谁在用网站的：
 * 会话能挂 7 天，有人登录一次天天看，那一列却停在一周前。 */
function lastSeenCell(u) {
  const seen = u.last_seen_at || '';
  const login = u.last_login_at || '';
  const t = seen || login;
  if (!t) return '从未访问';
  const tip = [];
  if (seen) tip.push('最后动作：' + actionText(u.last_seen_action));
  if (login && login !== seen) tip.push('最后登录：' + login);
  // 列里只放「9/18 20:54」这种短格式（完整时间戳要占 128px，是这一列最宽的东西），
  // 完整值放到悬停提示里，想细看照样看得到
  return `<span class="seen-cell" title="${escapeText(t + '　' + (tip.join(' ／ ') || '仅登录记录'))}">${escapeText(shortTime(t))}</span>`;
}
// '2026/9/18 20:54:57' → '9/18 20:54'；不是这个格式就原样返回（比如"从未访问"）
function shortTime(s) {
  // 用 [0-9] 而不是 \d：转义在这里被工具/终端吃过好几次，字符类不会有这个问题
  const m = String(s).match(/^([0-9]{4})\/([0-9]{1,2})\/([0-9]{1,2})[ T]([0-9]{1,2}):([0-9]{2})/);
  return m ? `${m[2]}/${m[3]} ${m[4]}:${m[5]}` : String(s);
}
function actionText(code) {
  const k = String(code || '');
  return ACTION_NAMES[k] || k.replace(/_/g, ' ') || '未知操作';
}

async function loadLogs() {
  try {
    const { logs } = await api('/api/admin/logs?limit=300');
    const tbody = document.getElementById('logTbody');
    // 前四列都是短字段，加 nowrap 保持一行；详情列标 wrap，由它去承担换行
    tbody.innerHTML = logs.map(l => `<tr>
      <td class="nowrap">${escapeText(l.created_at)}</td>
      <td class="nowrap">${escapeText(l.actor_name || l.actor)}</td>
      <td class="nowrap">${escapeText(actionText(l.action))}</td>
      <td class="nowrap">${escapeText(l.target)}</td>
      <td class="wrap">${escapeText(l.detail)}</td>
    </tr>`).join('') || '<tr><td colspan="5" style="text-align:center;color:var(--muted)">暂无日志</td></tr>';
  } catch (e) { /* 无权限等忽略 */ }
}

// ---------- 日志权限提示（非电教委员） ----------
function showLogPerm(type) {
  document.getElementById('logCnBox').hidden = true;
  document.getElementById('logRawBox').hidden = true;
  const box = document.getElementById('logPermBox');
  box.hidden = false;
  box.innerHTML = type === 'maintenance'
    ? '<div class="alert info" style="text-align:center;padding:26px 16px;font-size:15px">🛠<b> 日志功能维护中</b><br><span style="font-size:13px">正在升级日志系统，请稍后再试。给你带来不便敬请谅解。</span></div>'
    : '<div class="alert" style="text-align:center;padding:26px 16px;font-size:15px">⛔<b> 权限不足</b><br><span style="font-size:13px">操作日志仅电教委员可查看。</span></div>';
}

// ---------- 原版日志（仅电教委员）：access.log 终端视图 ----------
const NGINX_RE = /^(\S+) \S+ \S+ \[([^\]]+)\] [＂"]([^＂"]*)[＂"] (\d{3}) (\S+)(?: [＂"]([^＂"]*)[＂"] [＂"]([^＂"]*)[＂"])?/;
// Nginx access 行着色（IP 蓝 / 时间灰 / 状态码按类别红黄绿 / UA 暗灰），不匹配的行整体灰
function nginxLineHtml(l) {
  const m = String(l).match(NGINX_RE);
  if (!m) return `<span class="dim">${escapeText(l)}</span>`;
  const [, ip, time, req, status, bytes, ref, ua] = m;
  const s = Number(status);
  const sColor = s >= 500 ? '#f85149' : s >= 400 ? '#ff7b72' : s >= 300 ? '#d29922' : '#3fb950';
  let html = `<span class="actor">${escapeText(ip)}</span> <span class="tt">[${escapeText(time)}]</span> ` +
    `<span style="color:#c9d1d9">${escapeText(req)}</span> <b style="color:${sColor}">${escapeText(status)}</b> <span class="tt">${escapeText(bytes)}</span>`;
  if (ref && ref !== '-') html += ` <span class="dim">${escapeText(ref)}</span>`;
  if (ua) html += ` <span class="dim">${escapeText(ua.slice(0, 90))}${ua.length > 90 ? '…' : ''}</span>`;
  return html;
}
async function loadSyslog() {
  const body = document.getElementById('rawLogTerm');
  body.style.textAlign = 'left'; // 强制左对齐（不依赖外部 CSS）
  body.innerHTML = '<div class="term-line" style="text-align:left"><span class="dim">$ tail access.log …</span></div>';
  try {
    const r = await api('/api/admin/syslog?lines=300');
    const lines = (r.lines || []).map(l => `<div class="term-line" style="text-align:left">${nginxLineHtml(l)}</div>`).join('');
    body.innerHTML =
      '<div class="term-line" style="text-align:left"><span class="dim">$ tail -n 300 access.log …</span></div>' +
      (lines || '<div class="term-line" style="text-align:left"><span class="dim">(empty — 日志文件为空)</span></div>') +
      `<div class="term-line" style="text-align:left"><span class="dim">— 显示最近 ${r.lines.length} 行 · 源文件 ${escapeText(r.path)} —</span></div>` +
      '<div class="term-line" style="text-align:left"><span class="dim">$ </span><span class="term-cursor"></span></div>';
    body.scrollTop = body.scrollHeight; // 最新在文件尾部，滚到最下面
  } catch (e) {
    body.innerHTML = `<div class="term-line" style="text-align:left"><span class="dim">$ tail access.log</span></div><div class="term-line" style="text-align:left;color:#f85149">✗ ${escapeText(e.message)}</div>`;
  }
}
async function configSyslogPath() {
  const cur = prompt('输入服务器上的系统日志绝对路径（留空清除，恢复自动探测）：\n例如 /www/wwwlogs/example.com-access.log', '');
  if (cur === null) return; // 取消
  try {
    const r = await api('/api/admin/syslog', { method: 'PUT', body: JSON.stringify({ path: cur.trim() }) });
    toast(r.path ? `日志路径已设置：${r.path}` : '已清除路径，恢复自动探测');
    loadSyslog();
  } catch (e) { toast(e.message); }
}
function toggleRawView() {
  const cnBox = document.getElementById('logCnBox');
  const rawBox = document.getElementById('logRawBox');
  const btn = document.getElementById('rawLogBtn');
  const showRaw = rawBox.hidden;
  cnBox.hidden = showRaw;
  rawBox.hidden = !showRaw;
  btn.textContent = showRaw ? '📋 常规视图' : '🖥 原版日志';
  if (showRaw) loadSyslog();
}
async function downloadRawLogs() {
  try {
    const { logs } = await api('/api/admin/raw-logs?limit=5000');
    // TSV（制表符分隔）：Excel 可直接打开；﻿ BOM 保证中文不乱码
    const lines = ['created_at\tactor\taction\ttarget\tdetail'];
    for (const l of logs) {
      lines.push([l.created_at, l.actor, l.action, l.target, l.detail].map(x => String(x || '').replace(/\t|\n/g, ' ')).join('\t'));
    }
    const blob = new Blob(['﻿' + lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'memo-logs-' + new Date().toISOString().slice(0, 10) + '.txt';
    a.click();
    URL.revokeObjectURL(a.href);
    toast(`已下载 ${logs.length} 条日志`);
  } catch (e) { toast(e.message); }
}

// ---------- 假期 / 调休 ----------
async function loadHolidays() {
  try {
    const r = await api('/api/holidays');
    const DN = { 1: '一', 2: '二', 3: '三', 4: '四', 5: '五' };
    document.getElementById('holidayInput').value = (r.holidays || [])
      .map(h => `${h.date} ${h.name}${h.type === 'work' ? ' #work' + (h.weekday ? '周' + DN[h.weekday] : '') : ''}`).join('\n');
  } catch (e) { /* 忽略 */ }
}

/* ---------- AI 可切换模型：卡片式编辑 ----------
 * 一张卡片 = 一整套服务商配置（显示名 / 接口地址 / API Key / 模型ID / 供应商）。
 * 为什么不和"全局一套地址"共用：不同厂商的接口地址根本不一样，
 * DeepSeek 是 api.deepseek.com，智谱是 open.bigmodel.cn，通义又是另一个域名。
 * 只切模型名而地址不动，调用必然 401/404，所以地址和 Key 必须跟着卡片走。
 *
 * id 由服务端给（稳定不变），随表单原样回传：卡片里的 API Key 留空时，
 * 服务端靠这个 id 认出"还是原来那张卡"，才敢保留已存的 Key 不覆盖。 */
function modelCardHtml(m = {}) {
  const hasKey = !!m.hasKey;
  return `
    <div class="model-card" data-id="${escapeText(m.id || '')}">
      <div class="mc-head">
        <label class="mc-def" title="同学没手动切换时用这个模型">
          <input type="radio" name="mcDefault" class="mc-def-radio"${m.isDefault ? ' checked' : ''}>
          <span>默认</span>
        </label>
        <span class="mc-acts">
          <button type="button" class="mc-test">测试</button>
          <button type="button" class="mc-del">删除</button>
        </span>
      </div>
      <div class="mc-grid">
        <div><label>显示名（同学看到的）</label><input class="mc-label" maxlength="20" placeholder="DeepSeek" value="${escapeText(m.label || '')}"></div>
        <div><label>模型 ID</label><input class="mc-model" maxlength="100" placeholder="deepseek-chat" value="${escapeText(m.model || '')}"></div>
        <div class="mc-wide"><label>接口地址</label><input class="mc-baseurl" maxlength="300" placeholder="https://api.deepseek.com/v1" value="${escapeText(m.baseUrl || '')}"></div>
        <div class="mc-wide"><label>API Key</label><input class="mc-key" maxlength="200" type="password" autocomplete="new-password" placeholder="${hasKey ? '已保存（输入新值可覆盖）' : 'sk-...（留空 = 用上面的全局 Key）'}" value=""></div>
        <div><label>供应商（仅 AstrBot 模式用）</label><input class="mc-provider" maxlength="60" placeholder="留空即可" value="${escapeText(m.provider || '')}"></div>
      </div>
      <div class="mc-result" hidden></div>
    </div>`;
}
function bindModelCards() {
  document.querySelectorAll('#modelCards .model-card').forEach(card => {
    const del = card.querySelector('.mc-del');
    del.onclick = () => {
      card.remove();
      // 删掉的正好是默认那张，就把默认交给剩下的第一张，别让"默认"悬空
      const box = document.getElementById('modelCards');
      if (!box.querySelector('.mc-def-radio:checked')) {
        const first = box.querySelector('.mc-def-radio');
        if (first) first.checked = true;
      }
    };
    card.querySelector('.mc-test').onclick = () => testModelCard(card);
  });
}
function renderModelCards(models) {
  const box = document.getElementById('modelCards');
  box.innerHTML = (Array.isArray(models) ? models : []).map(modelCardHtml).join('');
  // 一张都没勾就把第一张勾上：界面上必须始终看得出"默认是哪个"
  if (!box.querySelector('.mc-def-radio:checked')) {
    const first = box.querySelector('.mc-def-radio');
    if (first) first.checked = true;
  }
  bindModelCards();
}
function readModelCard(card) {
  return {
    id: card.getAttribute('data-id') || '',   // 空 = 新卡片，服务端会分配
    label: card.querySelector('.mc-label').value.trim(),
    model: card.querySelector('.mc-model').value.trim(),
    baseUrl: card.querySelector('.mc-baseurl').value.trim(),
    apiKey: card.querySelector('.mc-key').value.trim(),   // 留空 = 不改（服务端按 id 保留）
    provider: card.querySelector('.mc-provider').value.trim(),
    isDefault: card.querySelector('.mc-def-radio').checked,
  };
}
function collectModelCards() {
  const out = [];
  document.querySelectorAll('#modelCards .model-card').forEach(card => {
    const m = readModelCard(card);
    if (!m.label && !m.model) return;   // 整张卡片空着就跳过
    // 显示名留空就用模型 ID 顶上，不然下拉框会出现空白选项
    if (!m.label) m.label = m.model;
    if (!m.model) m.model = m.label;
    out.push(m);
  });
  return out;
}
/* 单张卡片就地测试。测的是"屏幕上现在的值"而不是已保存的值 ——
 * 新加的卡片还没保存，填完立刻能验证通不通，比"先存再测、错了再改"顺手得多。 */
async function testModelCard(card) {
  const box = card.querySelector('.mc-result');
  const btn = card.querySelector('.mc-test');
  box.hidden = false;
  box.className = 'mc-result info';
  box.textContent = '测试中（最长等 2 分钟）…';
  btn.disabled = true;
  try {
    const r = await api('/api/ai/test', {
      method: 'POST',
      body: JSON.stringify({ card: readModelCard(card) }),
    });
    box.className = 'mc-result ok';
    box.textContent = '✓ 通了：' + String(r.reply || '').slice(0, 200);
  } catch (e) {
    box.className = 'mc-result bad';
    box.textContent = '✗ ' + e.message;
  } finally { btn.disabled = false; }
}

// ---------- 假期自动同步（法定节假日）+ 寒暑假预设导入 ----------
function initHolidayTools() {
  const now = new Date().getFullYear();
  document.getElementById('holidaySyncYear').innerHTML =
    [now - 1, now, now + 1].map(y => `<option value="${y}"${y === now ? ' selected' : ''}>${y} 年</option>`).join('');
  const sel = document.getElementById('holidayPresetYear');
  api('/api/holidays/presets').then(r => {
    sel.innerHTML = (r.presets || []).map(p => `<option value="${escapeText(p)}">${escapeText(p)}</option>`).join('');
  }).catch(() => { sel.innerHTML = '<option>（不可用）</option>'; });
}
async function syncHolidays() {
  const year = document.getElementById('holidaySyncYear').value;
  const msg = document.getElementById('holidayToolMsg');
  msg.innerHTML = '<div class="alert info">同步中，请稍候…</div>';
  try {
    const r = await api('/api/holidays/sync', { method: 'POST', body: JSON.stringify({ year: Number(year) }) });
    msg.innerHTML = `<div class="alert info">✓ 已同步 ${escapeText(year)} 年法定节假日与调休 ${r.synced} 条（当前共 ${r.total} 条），课程表即时生效</div>`;
    await loadHolidays();
    if (me.position === '电教委员') await loadLogs();
  } catch (e) { msg.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`; }
}
async function importHolidayPreset() {
  const year = document.getElementById('holidayPresetYear').value;
  const msg = document.getElementById('holidayToolMsg');
  msg.innerHTML = '<div class="alert info">导入中…</div>';
  try {
    const r = await api('/api/holidays/preset', { method: 'POST', body: JSON.stringify({ year }) });
    msg.innerHTML = `<div class="alert info">✓ 已导入「${escapeText(year)}」寒暑假共 ${r.added} 天（当前共 ${r.total} 条），可在上方列表微调</div>`;
    await loadHolidays();
    if (me.position === '电教委员') await loadLogs();
  } catch (e) { msg.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`; }
}
async function saveHolidays() {
  const lines = document.getElementById('holidayInput').value.split('\n').map(s => s.trim()).filter(Boolean);
  const holidays = [];
  for (const line of lines) {
    const m = line.match(/^(\d{4}-\d{2}-\d{2})\s+(.+)$/);
    if (!m) { document.getElementById('holidayMsg').innerHTML = `<div class="alert">格式错误：${escapeText(line)}（应为「2026-10-01 国庆节」）</div>`; return; }
    let name = m[2].trim();
    let type = 'off', weekday = null;
    // 行尾的 #work 表示调休上课；后面可以跟补的星期，如 #work周三 / #work3
    const wm = name.match(/#work\s*周?\s*([一二三四五1-5])?\s*$/);
    if (wm) {
      type = 'work';
      const DN = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5 };
      weekday = wm[1] ? (DN[wm[1]] || parseInt(wm[1], 10)) : null;
      name = name.slice(0, wm.index).trim();
    }
    holidays.push({ date: m[1], name: name || (type === 'work' ? '调休上课' : '假期'), type, weekday });
  }
  try {
    await api('/api/holidays', { method: 'PUT', body: JSON.stringify({ holidays }) });
    document.getElementById('holidayMsg').innerHTML = `<div class="alert info">✓ 已保存 ${holidays.length} 条，课程表即时生效</div>`;
    toast('假期设置已保存');
    if (me.position === '电教委员') await loadLogs();
  } catch (e) { document.getElementById('holidayMsg').innerHTML = `<div class="alert">${escapeText(e.message)}</div>`; }
}

// ---------- AI 助手配置（仅超管） ----------
function aiToggleMode() {
  const mode = document.getElementById('aiMode').value;
  // 卡片在两种模式下都要用：OpenAI 兼容模式靠它拿地址和 Key，
  // AstrBot 模式靠它的"供应商 + 模型 ID"路由到对应模型
  document.getElementById('aiAstrbotBox').hidden = (mode !== 'astrbot');
}
async function loadAiChat() {
  try {
    const r = await api('/api/ai-chat');
    const c = r.config || {};
    document.getElementById('aiEnabled').checked = !!c.enabled;
    document.getElementById('aiMode').value = c.mode || 'astrbot';
    document.getElementById('aiAstrbotUrl').value = c.astrbotUrl || '';
    document.getElementById('aiAstrbotKey').value = '';
    document.getElementById('aiAstrbotKey').placeholder = c.hasAstrbotKey ? '已保存（输入新值可覆盖）' : 'abk_xxx（留空 = 保留已保存的 Key）';
    document.getElementById('aiSystemPrompt').value = c.systemPrompt || '';
    document.getElementById('aiDailyLimit').value = c.dailyLimit || 0;
    document.getElementById('aiContext').checked = c.context !== false;
    document.getElementById('aiCtxDays').value = String(c.ctxDays || 7);
    document.getElementById('aiName').value = c.assistantName || '';
    renderModelCards(c.models || []);
    document.getElementById('aiName').placeholder = '如：班级小助手（留空显示：' + (c.defaultName || '') + '）';
    aiToggleMode();
  } catch (e) { /* 忽略 */ }
}
async function saveAiChat() {
  const msg = document.getElementById('aiMsg');
  msg.innerHTML = '';
  try {
    await api('/api/ai-chat', {
      method: 'PUT',
      body: JSON.stringify({
        enabled: document.getElementById('aiEnabled').checked,
        mode: document.getElementById('aiMode').value,
        astrbotUrl: document.getElementById('aiAstrbotUrl').value,
        astrbotKey: document.getElementById('aiAstrbotKey').value,
        systemPrompt: document.getElementById('aiSystemPrompt').value,
        dailyLimit: document.getElementById('aiDailyLimit').value,
        context: document.getElementById('aiContext').checked,
        ctxDays: document.getElementById('aiCtxDays').value,
        assistantName: document.getElementById('aiName').value,
        models: collectModelCards(),
      }),
    });
    msg.innerHTML = '<div class="alert info">✓ 已保存，即时生效</div>';
    toast('AI 配置已保存');
    await loadAiChat();
  } catch (e) { msg.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`; }
}
// 总测试按钮：测已保存的配置（有卡片就测第一张，没卡片才测上面的全局配置）。
// 想测某张卡片当前填的值，用卡片自己的「测试」按钮。
async function testAiChat() {
  const msg = document.getElementById('aiMsg');
  const first = document.querySelector('#modelCards .model-card');
  msg.innerHTML = '<div class="alert info">测试中（最长等 2 分钟）…</div>';
  try {
    const r = await api('/api/ai/test', {
      method: 'POST',
      body: JSON.stringify(first ? { modelId: first.getAttribute('data-id') || '' } : {}),
    });
    msg.innerHTML = `<div class="alert info">✓ 连通成功，AI 回复：${escapeText((r.reply || '').slice(0, 200))}</div>`;
  } catch (e) { msg.innerHTML = `<div class="alert">✗ ${escapeText(e.message)}</div>`; }
}
// AI 上下文预览（电教委员）：查看实际发给 AI 的班级数据，便于排查"AI 看不到内容"
async function previewAiContext() {
  const msg = document.getElementById('aiCtxMsg');
  const box = document.getElementById('aiCtxBox');
  msg.innerHTML = '加载中…';
  try {
    const d = await api('/api/ai/context-preview');
    if (!d.contextEnabled) {
      msg.innerHTML = '<div class="alert">⚠ 后台的「让 AI 了解班级信息」是<b>关闭</b>状态，AI 不会收到任何班级数据。请在上方勾选并保存。</div>';
    } else if (!d.context) {
      msg.innerHTML = '<div class="alert">✗ 数据为空，AI 收不到任何班级信息' +
        (d.errors && d.errors.length ? '。错误：' + escapeText(d.errors.join('; ')) : '') + '</div>';
    } else {
      msg.innerHTML = `<div class="alert info">✓ 数据正常，共 ${d.length} 字` +
        (d.errors && d.errors.length ? '（部分数据出错：' + escapeText(d.errors.join('; ')) + '）' : '') + '</div>';
    }
    box.hidden = !d.context;
    box.textContent = d.context || '';
  } catch (e) {
    msg.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`;
    box.hidden = true;
  }
}

// AI 用量统计（电教委员 / 超管）
// 统计口径是次数 + 字数，不是 token：AstrBot 走的是它自己的 agent 循环，
// 真实 token 还包含系统提示、工具定义和多轮往返，我们这边看不到，折算出来必然偏小。
function fmtNum(n) {
  n = Number(n) || 0;
  if (n >= 10000) return (n / 10000).toFixed(2) + ' 万';
  return n.toLocaleString('zh-CN');
}
async function loadAiStats() {
  const box = document.getElementById('aiStatsBox');
  if (!box) return;
  try {
    const { stats } = await api('/api/admin/ai-stats');
    if (!stats || !stats.calls) {
      box.innerHTML = '<div style="color:var(--muted);font-size:13px">暂无使用记录</div>';
      return;
    }
    const rows = stats.byUser.map(u => `<tr>
      <td class="nowrap">${escapeText(u.name)}</td>
      <td class="nowrap" style="text-align:right">${u.calls}</td>
      <td class="nowrap" style="text-align:right">${fmtNum(u.inChars)}</td>
      <td class="nowrap" style="text-align:right">${fmtNum(u.outChars)}</td>
      <td class="nowrap" style="text-align:right"><b>${fmtNum(u.total)}</b></td>
      <td class="nowrap" style="font-size:12px;color:var(--muted)">${escapeText(u.lastAt || '')}</td>
    </tr>`).join('');
    /* token 只有上游给了才有。显示时把覆盖次数讲清楚，
     * 免得把"一部分精确 + 一部分没有"的合计当成全部用量。
     * 判据**不能只看 tokCalls** —— 老版本统计对象里没有这个字段
     * （升级前攒下的 inTok/outTok 是真实数据），只认它会把已有数字一起藏掉，
     * 看起来就像"token 全是 0"。 */
    const hasTok = stats.tokCalls > 0 || stats.inTok > 0 || stats.outTok > 0;
    const cover = stats.tokCalls
      ? `（其中 ${stats.tokCalls}/${stats.calls} 次拿到精确值${stats.tokCalls < stats.calls ? '，其余次上游没回传' : ''}）`
      : '（历史数据，未记录逐次覆盖情况）';
    box.innerHTML = `
      <div style="display:flex;gap:18px;flex-wrap:wrap;margin-bottom:12px;font-size:14px">
        <div>总提问 <b style="color:var(--primary)">${stats.calls}</b> 次</div>
        <div>输入 <b>${fmtNum(stats.inChars)}</b> 字</div>
        <div>输出 <b>${fmtNum(stats.outChars)}</b> 字</div>
        <div>累计 <b style="color:var(--primary)">${fmtNum(stats.total)}</b> 字</div>
      </div>
      ${hasTok ? `<div style="display:flex;gap:18px;flex-wrap:wrap;margin-bottom:12px;font-size:14px;padding:10px 14px;background:rgba(91,124,250,.08);border-radius:10px">
        <div style="font-weight:700">精确 token${escapeText(cover)}</div>
        <div>输入 <b>${fmtNum(stats.inTok)}</b></div>
        <div>输出 <b>${fmtNum(stats.outTok)}</b></div>
        <div>合计 <b style="color:var(--primary)">${fmtNum(stats.inTok + stats.outTok)}</b></div>
      </div>` : `<div class="alert info" style="margin-bottom:12px;font-size:13px">${escapeText(stats.tokNote || '当前 AI 服务没有返回 token 用量，只能统计字数。')}</div>`}
      <div style="overflow:auto">
        <table class="table">
          <thead><tr><th>使用人</th><th style="text-align:right">提问次数</th><th style="text-align:right">输入字数</th><th style="text-align:right">输出字数</th><th style="text-align:right">合计字数</th><th>最近使用</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <div style="margin-top:8px;font-size:12px;color:var(--muted)">统计更新于 ${escapeText(stats.updatedAt || '—')}　·　输入字数含随提问一起发给 AI 的班级实时数据</div>`;
  } catch (e) {
    box.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`;
  }
}

// ---------- AstrBot 会话清理 ----------
// 两步走：先「检查」列出可清理的会话（不删），再点「清理」二次确认。
// 删除是不可逆的，所以不让它一键完成。
async function checkAstrbotSessions() {
  const box = document.getElementById('asBox');
  const btn = document.getElementById('asListBtn');
  if (!box) return;
  btn.disabled = true; btn.textContent = '检查中…';
  box.innerHTML = '';
  try {
    const r = await api('/api/admin/astrbot-sessions');
    if (!r.ours) {
      box.innerHTML = `<div class="alert info" style="margin:0">AstrBot 里共有 <b>${r.total}</b> 个会话，其中本站创建的 0 个 —— 没有需要清理的。</div>`;
      return;
    }
    const stale = r.stale.length;
    const rows = r.list.slice(0, 200).map(s => `<tr>
      <td style="font-family:ui-monospace,Consolas,monospace;font-size:12px">${escapeText(s.id)}</td>
      <td>${s.active ? '<span class="tag" style="background:#eafaf1;color:var(--ok)">在用</span>' : '<span class="tag" style="background:#fdeeee;color:var(--danger)">可清理</span>'}</td>
      <td style="font-size:12px;color:var(--muted)">${escapeText(s.updatedAt || '—')}</td>
    </tr>`).join('');
    box.innerHTML = `
      <div style="display:flex;gap:18px;flex-wrap:wrap;margin-bottom:10px;font-size:14px">
        <div>AstrBot 总会话 <b>${r.total}</b></div>
        <div>本站创建 <b>${r.ours}</b></div>
        <div>在用 <b style="color:var(--ok)">${r.activeCount}</b></div>
        <div>可清理 <b style="color:var(--danger)">${stale}</b></div>
      </div>
      ${stale ? `<button class="btn btn-danger" id="asCleanBtn">🧹 清理这 ${stale} 个废弃会话</button>` : '<div class="alert info" style="margin:0">没有废弃会话，不需要清理。</div>'}
      <div style="overflow:auto;max-height:320px;margin-top:12px">
        <table class="table"><thead><tr><th>会话 ID</th><th>状态</th><th>最后更新</th></tr></thead><tbody>${rows}</tbody></table>
      </div>
      ${r.list.length > 200 ? `<div style="font-size:12px;color:var(--muted);margin-top:6px">只列出了前 200 个，清理时会处理全部 ${stale} 个。</div>` : ''}`;
    const cb = document.getElementById('asCleanBtn');
    if (cb) cb.onclick = () => cleanAstrbotSessions(r.stale);
  } catch (e) {
    box.innerHTML = `<div class="alert" style="margin:0">${escapeText(e.message)}</div>`;
  } finally {
    btn.disabled = false; btn.textContent = '检查';
  }
}

async function cleanAstrbotSessions(ids) {
  if (!confirm(`确定删除这 ${ids.length} 个废弃会话吗？\n\n只会删除本站创建、当前没有人在用的会话。\n删除后无法恢复（同学下次提问会重新建一个）。`)) return;
  const box = document.getElementById('asBox');
  box.innerHTML = '<div style="color:var(--muted);font-size:13px">清理中…</div>';
  try {
    const r = await api('/api/admin/astrbot-sessions/clean', { method: 'POST', body: JSON.stringify({ ids }) });
    toast(`已清理 ${r.deleted} 个废弃会话`);
    await checkAstrbotSessions();
  } catch (e) {
    box.innerHTML = `<div class="alert" style="margin:0">清理失败：${escapeText(e.message)}</div>`;
  }
}

// ---------- 每日推送 + 备份 ----------
async function loadPush() {
  try {
    const r = await api('/api/push');
    const p = r.push || {};
    document.getElementById('pushEnabled').checked = !!p.enabled;
    document.getElementById('pushUrl').value = p.url || '';
    document.getElementById('pushTime').value = p.time || '08:00';
    document.getElementById('pushFormat').value = p.format || 'text';
    document.getElementById('pushMethod').value = p.method || 'POST';
  } catch (e) { /* 忽略 */ }
  loadBackups();
}
async function savePush() {
  const push = {
    enabled: document.getElementById('pushEnabled').checked,
    url: document.getElementById('pushUrl').value.trim(),
    time: document.getElementById('pushTime').value || '08:00',
    format: document.getElementById('pushFormat').value,
    method: document.getElementById('pushMethod').value,
  };
  const msg = document.getElementById('pushMsg');
  msg.innerHTML = '';
  try {
    await api('/api/push', { method: 'PUT', body: JSON.stringify({ push }) });
    msg.innerHTML = '<div class="alert info">✓ 已保存</div>';
    toast('推送设置已保存');
    if (me.position === '电教委员') await loadLogs();
  } catch (e) { msg.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`; }
}
async function testPush() {
  const msg = document.getElementById('pushMsg');
  msg.innerHTML = '<div class="alert info">发送中…</div>';
  try {
    const r = await api('/api/push/test', { method: 'POST' });
    msg.innerHTML = r.ok
      ? '<div class="alert info">✓ 测试消息已发送，请查看群</div>'
      : `<div class="alert">发送失败：${escapeText(r.error || ('HTTP ' + r.status))}</div>`;
  } catch (e) { msg.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`; }
}
async function loadBackups() {
  try {
    const r = await api('/api/backups');
    const box = document.getElementById('backupList');
    if (!r.backups.length) { box.textContent = '暂无备份'; return; }
    box.innerHTML = `备份目录：<code>${escapeText(r.dir)}</code><br>` + r.backups.map(b =>
      `· ${escapeText(b.file)}（${(b.size / 1024).toFixed(1)} KB，${escapeText(b.time)}）`).join('<br>');
  } catch (e) { document.getElementById('backupList').textContent = '备份列表加载失败'; }
}
async function runBackupNow() {
  try {
    const r = await api('/api/backups/run', { method: 'POST' });
    toast(r.ok ? '备份完成 ✓' : '备份失败');
    loadBackups();
  } catch (e) { toast(e.message); }
}

// ---------- 学期设置 ----------
async function loadTerm() {
  try {
    const t = await api('/api/term');
    document.getElementById('termYear').value = t.academicYear || '';
    document.getElementById('termStart').value = t.termStart || '';
    document.getElementById('termEnd').value = t.termEnd || '';
  } catch (e) { toast(e.message); }
}
async function saveTerm() {
  const year = document.getElementById('termYear').value.trim();
  const termStart = document.getElementById('termStart').value;
  const termEnd = document.getElementById('termEnd').value;
  const msg = document.getElementById('termMsg');
  msg.innerHTML = '';
  if (!year || !termStart || !termEnd) { msg.innerHTML = '<div class="alert">请完整填写学年与起止日期</div>'; return; }
  try {
    await api('/api/term', { method: 'PUT', body: JSON.stringify({ academicYear: year, termStart, termEnd }) });
    msg.innerHTML = '<div class="alert info">✓ 已保存，主页学期信息已生效</div>';
    toast('学期设置已保存');
    if (me.position === '电教委员') await loadLogs();
  } catch (e) { msg.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`; }
}

// ---------- 重置 ----------
// 删除账号（不可恢复）：需输入账号二次确认，防止误删
async function deleteUser(userId, name, username) {
  const input = prompt(
    `⚠️ 即将永久删除账号（不可恢复）：\n\n姓名：${name}\n账号：${username}\n\n该用户的所有登录会话将被立即注销。\n\n请输入该用户的账号（${username}）以确认删除：`
  );
  if (input === null) return;
  if (input.trim() !== username) { toast('输入的账号不一致，已取消删除'); return; }
  try {
    await api(`/api/admin/users/${userId}`, { method: 'DELETE' });
    toast('账号已删除');
    loadUsers();
  } catch (e) { toast(e.message); }
}

async function resetUser(userId, name) {
  if (!confirm(`确定重置「${name}」的账号吗？\n该账号将恢复到首次登录前状态（清空职位与角色），并生成新的初始密码。`)) return;
  try {
    const r = await api('/api/admin/reset-user', { method: 'POST', body: JSON.stringify({ userId }) });
    showResult('重置成功', `已重置为首次登录前状态，新初始密码：`, r.displayName, r.username, r.newPassword);
    await loadUsers();
    if (me.position === '电教委员') await loadLogs();
  } catch (e) { toast(e.message); }
}

// ---------- 创建用户 ----------
async function createUser() {
  const name = document.getElementById('newName').value.trim();
  const studentId = document.getElementById('newSid').value.trim();
  const err = document.getElementById('createErr');
  err.innerHTML = '';
  if (!name || !studentId) { err.innerHTML = '<div class="alert">请输入姓名和学号</div>'; return; }
  try {
    const r = await api('/api/admin/create-user', {
      method: 'POST', body: JSON.stringify({ name, studentId }),
    });
    document.getElementById('createModal').hidden = true;
    showResult('创建成功', `已创建账号，初始密码（请转告该同学）：`, r.displayName, r.username, r.password);
    document.getElementById('newName').value = '';
    document.getElementById('newSid').value = '';
    await loadUsers();
    if (me.position === '电教委员') await loadLogs();
  } catch (e) { err.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`; }
}

// ---------- 设权限 ----------
async function openRole(userId, name, curPos, curPos2) {
  document.getElementById('roleUser').value = name;
  document.getElementById('roleErr').innerHTML = '';
  let positions = [];
  try { const r = await api('/api/admin/positions'); positions = r.positions; }
  catch (e) { toast(e.message); return; }
  const sel = document.getElementById('rolePosition');
  const sel2 = document.getElementById('rolePosition2');
  const opt = (p, selected) => {
    const label = p.limit === null ? p.position : `${p.position}（${p.used}/${p.limit}）`;
    return `<option value="${p.position}" ${selected ? 'selected' : ''} ${p.available ? '' : 'disabled'}>
      ${p.available ? label : label + ' · 已满'}</option>`;
  };
  sel.innerHTML = positions.map(p => opt(p, p.position === curPos)).join('');
  /* 第二职位下拉不含主职位（不能同一个职位占两格）。
   * 名额已满的职位：如果他本来就挂在这个职位上，仍然可选（不然会显示成"已满"却改不回来） */
  const syncSecond = () => {
    const cur = sel.value;
    sel2.innerHTML = '<option value="">（不选）</option>' + positions
      .filter(p => p.position !== cur)
      .map(p => opt(p, p.position === curPos2 && p.position !== cur)).join('');
    if (curPos2 && curPos2 !== cur) sel2.value = curPos2;
  };
  sel.onchange = syncSecond;
  syncSecond();
  document.getElementById('roleInfo').textContent =
    '电教委员=超级管理员；班长/团支书/学习委员/各科课代表=管理员；我不是以上职位=普通用户。' +
    '两个职位时权限取并集（等级取高的那个），名额各占一个。';
  sel.dataset.userId = userId;
  document.getElementById('roleModal').hidden = false;
}

async function submitRole() {
  const sel = document.getElementById('rolePosition');
  const sel2 = document.getElementById('rolePosition2');
  const userId = Number(sel.dataset.userId);
  const position = sel.value;
  const position2 = sel2 ? sel2.value : '';
  try {
    await api('/api/admin/set-role', {
      method: 'POST', body: JSON.stringify({ userId, position, position2 }),
    });
    toast('权限已更新');
    document.getElementById('roleModal').hidden = true;
    await loadUsers();
    if (me.position === '电教委员') await loadLogs();
  } catch (e) {
    document.getElementById('roleErr').innerHTML = `<div class="alert">${escapeText(e.message)}</div>`;
  }
}

// ---------- 职位名额（仅电教委员） ----------
/* 名额的默认值在服务端 positions.js，改过的覆盖值存 settings.positionLimits。
 * 这里只是把 GET /api/position-limits 的合并结果画出来，不在前端另算一遍。 */
async function loadPositionLimits() {
  const box = document.getElementById('posLimitList');
  const msg = document.getElementById('posLimitMsg');
  if (!box) return;
  try {
    renderPositionLimits(await api('/api/position-limits'));
  } catch (e) {
    box.innerHTML = '';
    msg.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`;
  }
}

function renderPositionLimits(r) {
  const box = document.getElementById('posLimitList');
  const limits = (r && r.limits) || {};
  const used = (r && r.used) || {};
  const order = (Array.isArray(r && r.order) && r.order.length) ? r.order : Object.keys(limits);
  const editable = new Set(Array.isArray(r && r.configurable) ? r.configurable : []);
  box.innerHTML = `<table class="table">
    <thead><tr><th>职位</th><th>已用 / 名额</th><th style="width:130px">名额</th></tr></thead>
    <tbody>${order.map(p => {
      const u = used[p] || 0;
      const lim = limits[p];
      // limit 为 null = 不限名额（'我不是以上职位'）：不能改，列出来只是让电教委员心里有数
      if (lim === null || lim === undefined || !editable.has(p)) {
        const shown = (lim === null || lim === undefined) ? '不限' : String(lim);
        return `<tr><td>${escapeText(p)}</td><td>${u} / ${shown}</td>
          <td><input type="text" value="${escapeText(shown)}" disabled style="width:100%;padding:7px 10px;border:1px solid var(--border);border-radius:9px;font:inherit;background:#f2f4f7;color:var(--muted)"></td></tr>`;
      }
      const over = u > lim;
      return `<tr>
        <td>${escapeText(p)}${over ? ' <span class="tag tag-pending">已超编</span>' : ''}</td>
        <td>${u} / ${lim}</td>
        <td><input type="number" class="pos-limit-input" data-pos="${escapeText(p)}" min="1" max="999" step="1" value="${lim}"
          style="width:100%;padding:7px 10px;border:1px solid var(--border);border-radius:9px;font:inherit"></td>
      </tr>`;
    }).join('')}</tbody></table>`;
}

async function savePositionLimits() {
  const msg = document.getElementById('posLimitMsg');
  const btn = document.getElementById('posLimitSave');
  const limits = {};
  document.querySelectorAll('#posLimitList .pos-limit-input').forEach(inp => {
    const v = String(inp.value || '').trim();
    // 非法输入原样发给服务端，由服务端给出统一的错误原话，前端不自己编
    limits[inp.dataset.pos] = /^[0-9]+$/.test(v) ? parseInt(v, 10) : v;
  });
  msg.innerHTML = '';
  btn.disabled = true;
  try {
    const r = await api('/api/position-limits', { method: 'PUT', body: JSON.stringify({ limits }) });
    renderPositionLimits(r);
    msg.innerHTML = '<div class="alert info">✓ 已保存，新名额立即生效</div>';
    toast('职位名额已保存');
    await loadLogs();
  } catch (e) {
    // 显示服务端返回的原话（例如"「数学课代表」现在已经有 4 个人了，名额不能设成 3"）
    msg.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`;
  } finally {
    btn.disabled = false;
  }
}

// ---------- 结果展示 ----------
function showResult(title, lead, displayName, username, password) {
  document.getElementById('pwdTitle').textContent = title;
  document.getElementById('pwdLead').textContent = lead;
  document.getElementById('pwdUser').textContent = `${displayName}（${username}）`;
  document.getElementById('pwdText').value = password;
  document.getElementById('pwdModal').hidden = false;
}

// ---------- 事件 ----------
function bindEvents() {
  // 原版日志切换 + 下载 + 系统日志（按钮仅电教委员可见）
  document.getElementById('rawLogBtn').onclick = toggleRawView;
  document.getElementById('logDownloadBtn').onclick = downloadRawLogs;
  document.getElementById('sysPathBtn').onclick = configSyslogPath;
  // 假期 / 推送 / 备份
  document.getElementById('holidaySave').onclick = saveHolidays;
  document.getElementById('holidaySyncBtn').onclick = syncHolidays;
  document.getElementById('holidayPresetBtn').onclick = importHolidayPreset;
  document.getElementById('aiSave').onclick = saveAiChat;
  document.getElementById('aiTest').onclick = testAiChat;
  document.getElementById('aiStatsRefresh').onclick = loadAiStats;
  document.getElementById('modelAddBtn').onclick = () => {
    document.getElementById('modelCards').insertAdjacentHTML('beforeend', modelCardHtml());
    bindModelCards();
  };
  document.getElementById('asListBtn').onclick = checkAstrbotSessions;
  document.getElementById('aiCtxBtn').onclick = previewAiContext;
  document.getElementById('aiMode').onchange = aiToggleMode;
  document.getElementById('pushSave').onclick = savePush;
  document.getElementById('pushTest').onclick = testPush;
  document.getElementById('backupRun').onclick = runBackupNow;
  document.getElementById('userTbody').addEventListener('click', (e) => {
    const reset = e.target.closest('.reset-btn');
    if (reset) return resetUser(Number(reset.dataset.id), reset.dataset.name);
    const set = e.target.closest('.setrole-btn');
    if (set) return openRole(Number(set.dataset.id), set.dataset.name, set.dataset.pos, set.dataset.pos2);
    const del = e.target.closest('.del-user-btn');
    if (del) return deleteUser(Number(del.dataset.id), del.dataset.name, del.dataset.username);
  });
  document.getElementById('userTbody').addEventListener('change', async (e) => {
    const sel = e.target.closest('.gender-sel');
    if (!sel) return;
    try {
      await api('/api/admin/set-gender', { method: 'POST', body: JSON.stringify({ userId: Number(sel.dataset.id), gender: sel.value }) });
      toast('已修改 ' + sel.dataset.name + ' 的性别');
    } catch (err) { toast(err.message); }
  });

  document.getElementById('createBtn').onclick = () => {
    document.getElementById('createModal').hidden = false;
    setTimeout(() => document.getElementById('newName').focus(), 50);
  };
  document.getElementById('createClose').onclick = () => { document.getElementById('createModal').hidden = true; };
  document.getElementById('createSubmit').onclick = createUser;
  document.getElementById('newSid').addEventListener('keydown', (e) => { if (e.key === 'Enter') createUser(); });

  document.getElementById('roleClose').onclick = () => { document.getElementById('roleModal').hidden = true; };
  document.getElementById('roleSubmit').onclick = submitRole;

  document.getElementById('termSave').onclick = saveTerm;

  document.getElementById('noticePublish').onclick = publishNotice;
  document.getElementById('cdAdd').onclick = () => {
    document.getElementById('cdItems').insertAdjacentHTML('beforeend', cdRowHtml());
    bindCdRows();
  };
  document.getElementById('cdSave').onclick = saveCountdown;

  // 职位名额（仅电教委员，其他人这块面板是隐藏的）
  document.getElementById('posLimitSave').onclick = savePositionLimits;

  // 主页布局（仅电教委员，其他人这个 pane 是隐藏的）
  document.getElementById('hbAddText').onclick = () => addHomeBlock('text');
  document.getElementById('hbAddLink').onclick = () => addHomeBlock('link');
  document.getElementById('hbSave').onclick = saveHomeLayout;

  document.getElementById('pwdClose').onclick = () => { document.getElementById('pwdModal').hidden = true; };
  document.getElementById('copyPwd').onclick = () => {
    const t = document.getElementById('pwdText');
    t.select(); t.setSelectionRange(0, 99999);
    try { document.execCommand('copy'); toast('已复制到剪贴板'); } catch (_) { toast('复制失败，请手动复制'); }
  };

  ['createModal', 'roleModal', 'pwdModal'].forEach(id => {
    document.getElementById(id).addEventListener('mousedown', (e) => {
      if (e.target.id === id) document.getElementById(id).hidden = true;
    });
  });
}
