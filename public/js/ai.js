// AI 助手页：流式聊天（SSE）
// 聊天记录持久保存在本机浏览器（按账号隔离），刷新/关页面后回来还在；同一个会话一直延续，
// 需要重开时用「清空聊天记录」（会同时重置服务端会话上下文）。
(function () {
  ensureThemeUI();
  document.getElementById('version').textContent = App.VERSION;

  const MAX_KEEP = 200;      // 本机最多保留多少条记录（超出丢弃最早的）
  const CTX_SEND = 10;       // 每次请求带给模型的上下文条数

  let me = null;
  let history = [];          // [{ role:'user'|'assistant', content, at }]
  let busy = false;

  const msgsEl = document.getElementById('aiMsgs');
  const inputEl = document.getElementById('aiInput');
  const sendEl = document.getElementById('aiSend');
  const clearEl = document.getElementById('clearBtn');
  const statusEl = document.getElementById('aiStatus');

  const hKey = () => 'ai-history-' + (me ? me.username : 'anon');
  const mKey = () => 'ai-model-' + (me ? me.username : 'anon');
  // 会话 ID 现在由服务端按用户 ID 派生（memoapp-u<id>），前端不再管。

  let MODELS = [];               // 后台配置的可选模型 [{id,label,sub,isDefault}]
  let NAME = 'AI 助手';          // 助手名字，拿到 status 后会被替换成后台配的
  let AI_ENABLED = false;        // /api/ai/status 拿到的启用状态
  // 顶部那行小字：好几个模型时把当前用的是哪个也写出来，省得同学不确定自己切没切成功
  function setStatusText() {
    if (!AI_ENABLED) { statusEl.textContent = '管理员未启用'; return; }
    const cur = MODELS.find(m => m.id === currentModelId());
    statusEl.textContent = (cur && MODELS.length > 1) ? '已启用 · 当前 ' + cur.label : '已启用 · ' + NAME;
  }

  // 选中的模型只存在本机：它是个显示偏好，不值得为它加一张服务端表
  function currentModelId() {
    let v = '';
    try { v = localStorage.getItem(mKey()) || ''; } catch (_) {}
    // 存的模型可能已经被电教委员从配置里删掉了，那就退回**默认模型**
    // （不是第一个 —— 后台勾的默认是哪一个，同学没选过时就该用哪一个）
    if (MODELS.some(m => m.id === v)) return v;
    const def = MODELS.find(m => m.isDefault);
    return def ? def.id : (MODELS[0] ? MODELS[0].id : '');
  }
  /* 模型切换：一个按钮 + 下拉框。
   * 按钮上直接写当前模型名 —— 同学不点开也知道自己在跟谁说话。
   * 只有一个模型时退化成静态标签（CSS .single 去掉箭头、悬停不变色），
   * 免得点了一下什么都不发生，让人以为坏了。 */
  function applyModelUI() {
    const wrap = document.getElementById('aiModelWrap');
    const btn = document.getElementById('aiModelBtn');
    const cur = document.getElementById('aiModelCur');
    const menu = document.getElementById('aiModelMenu');
    if (!wrap || !btn || !cur || !menu) return;

    if (!MODELS.length) { wrap.hidden = true; return; }
    wrap.hidden = false;
    const single = MODELS.length < 2;
    wrap.classList.toggle('single', single);
    btn.title = single ? '目前只有一个模型可选' : '切换回答使用的模型';

    const now = MODELS.find(m => m.id === currentModelId()) || MODELS[0];
    cur.textContent = now ? now.label : '模型';

    menu.innerHTML = MODELS.map(m => `
      <button type="button" class="ai-model-item" role="option" data-id="${escapeText(m.id)}" aria-selected="${m.id === now.id}">
        <span class="mi-check">${m.id === now.id ? '✓' : ''}</span>
        <span class="mi-body">
          <span class="mi-name">${escapeText(m.label)}${m.isDefault ? '<span class="mi-def">默认</span>' : ''}</span>
          ${m.sub ? `<span class="mi-sub">${escapeText(m.sub)}</span>` : ''}
        </span>
      </button>`).join('')
      + '<div class="ai-model-foot">选择只保存在你这台设备上，换设备要重新选一次。</div>';

    menu.querySelectorAll('.ai-model-item').forEach(el => {
      el.onclick = (ev) => {
        ev.stopPropagation();
        try { localStorage.setItem(mKey(), el.dataset.id); } catch (_) {}
        closeModelMenu();
        applyModelUI();
        setStatusText();     // 顶部那行"当前 XXX"跟着变
        const picked = MODELS.find(m => m.id === el.dataset.id);
        toast('已切换到 ' + (picked ? picked.label : el.dataset.id));
      };
    });

    btn.onclick = (e) => {
      e.stopPropagation();
      if (single) { toast('目前只有这一个模型可选'); return; }
      if (menu.hidden) {
        menu.hidden = false;
        btn.setAttribute('aria-expanded', 'true');
      } else closeModelMenu();
    };
  }
  function closeModelMenu() {
    const menu = document.getElementById('aiModelMenu');
    const btn = document.getElementById('aiModelBtn');
    if (menu) menu.hidden = true;
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }
  // 点空白处 / 按 Esc 收起菜单。挂在 document 上注册一次就够，
  // 不能放进 applyModelUI —— 那个函数每次切模型都会重跑一遍，监听器会越攒越多。
  document.addEventListener('click', (e) => {
    const wrap = document.getElementById('aiModelWrap');
    if (wrap && !wrap.contains(e.target)) closeModelMenu();
  }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModelMenu(); });
  // 助手名字：后台可以改（比如改成 DeepSeek），页面上几处都跟着变
  function applyName(name) {
    NAME = name;
    document.title = name + ' · 高一（11）班';
    ['aiTitle', 'aiNameFoot'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.textContent = name;
    });
    const h = document.querySelector('.header .title');
    if (h) h.textContent = '🤖 ' + name;
  }

  function loadHistory() {
    try {
      const arr = JSON.parse(localStorage.getItem(hKey()) || '[]');
      history = Array.isArray(arr) ? arr.filter(m => m && m.content) : [];
    } catch (_) { history = []; }
  }
  function saveHistory() {
    try {
      if (history.length > MAX_KEEP) history = history.slice(-MAX_KEEP);
      localStorage.setItem(hKey(), JSON.stringify(history));
    } catch (_) { /* 隐私模式等写入失败：仅影响持久化，不影响本次使用 */ }
  }
  // 清空聊天记录：同时重置会话，避免服务端仍记着旧上下文
  function clearHistory() {
    if (!history.length) { toast('暂无聊天记录'); return; }
    if (!confirm('确定清空本机保存的全部聊天记录吗？此操作不可恢复。')) return;
    history = [];
    try { localStorage.removeItem(hKey()); } catch (_) {}
    renderAll();
    toast('聊天记录已清空');
  }

  function renderWelcome() {
    msgsEl.innerHTML = `<div class="ai-empty">👋 你好，我是${escapeText(NAME)}<br>可以问我作业思路、知识点、翻译、写作建议……<br><span style="font-size:12px">聊天记录会保存在你的浏览器里，下次打开还在</span></div>`;
  }
  function addRow(role, text) {
    if (msgsEl.querySelector('.ai-empty')) msgsEl.innerHTML = '';
    const row = document.createElement('div');
    row.className = 'ai-row' + (role === 'user' ? ' me' : '');
    row.innerHTML = `<div class="ai-avatar">${role === 'user' ? '🙋' : '🤖'}</div><div class="ai-bubble"></div>`;
    const bubble = row.querySelector('.ai-bubble');
    if (text !== undefined) {
      // 用户自己的话按纯文本显示（他想打什么就打什么）；AI 的回复才当 Markdown 渲染
      if (role === 'assistant') setBubble(bubble, text); else bubble.textContent = text;
    }
    msgsEl.appendChild(row);
    msgsEl.scrollTop = msgsEl.scrollHeight;
    return bubble;
  }
  function setBubble(bubble, text, isErr) {
    bubble.classList.toggle('err', !!isErr);
    if (isErr) { bubble.classList.remove('md'); bubble.textContent = text; }
    else {
      // 加 .md 是为了关掉气泡默认的 white-space: pre-wrap ——
      // 那个是给流式阶段的纯文本保换行用的，渲染成 HTML 后会多出空行。
      bubble.classList.add('md');
      bubble.innerHTML = renderMarkdown(text);
    }
    msgsEl.scrollTop = msgsEl.scrollHeight;
  }
  /* 流式输出中先按纯文本显示，等回答结束再渲染 Markdown。
     边收边渲染有两个问题：一是每个字都要重跑一遍整段解析，长回答会卡；
     二是表格的分隔行还没到之前，整段会被当成普通文字，等分隔行到了又突然变成
     表格，看起来像闪一下。所以流式阶段只看原文，收完一次性排版。 */
  function setStreaming(bubble, text) {
    bubble.classList.remove('md');
    bubble.textContent = text + '▌';
    msgsEl.scrollTop = msgsEl.scrollHeight;
  }
  // 按保存的记录整屏重绘（打开页面 / 清空后）
  function renderAll() {
    if (!history.length) { renderWelcome(); return; }
    msgsEl.innerHTML = '';
    history.forEach(m => addRow(m.role, m.content));
  }

  /* 浏览器自己抛的网络错误也是英文的（Chrome 是 "Failed to fetch"，
   * Firefox 是 "NetworkError when attempting to fetch resource"），
   * 而同学这时候最需要看到的其实是"检查一下网络"四个字。
   * 服务端返回的错误已经是中文了，不用在这里再翻一遍。 */
  function friendlyNetError(e) {
    const m = String((e && e.message) || e || '');
    if (/failed to fetch|networkerror|load failed|network request failed|err_/i.test(m))
      return '🌐 网络连接失败\n可能是断网、Wi-Fi 断了，或者服务器暂时不可用。检查一下网络再发一次。';
    if (/abort/i.test(m)) return '⏹️ 请求已取消';
    return m;
  }

  async function send() {
    const text = inputEl.value.trim();
    if (!text || busy) return;
    busy = true;
    sendEl.disabled = true;
    inputEl.value = '';
    addRow('user', text);
    history.push({ role: 'user', content: text, at: Date.now() });
    saveHistory();
    const bubble = addRow('assistant');
    bubble.innerHTML = '<span class="cursor"></span>';
    let full = '';
    try {
      const res = await fetch('/api/ai/chat', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text, messages: history.slice(-CTX_SEND), modelId: currentModelId() }),
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        throw new Error(e.error || `请求失败 (${res.status})`);
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '', streamErr = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line.startsWith('data:')) continue;
          const d = line.slice(5).trim();
          if (!d || d === '[DONE]') continue;
          try {
            const o = JSON.parse(d);
            // 注：服务端可能带 resetSession 标记（上游会话失效）。会话 ID 现在由服务端
            // 按用户固定派生，不再轮换，所以这里不需要清任何本地状态，只当作普通错误提示。
            if (o.error) streamErr = o.error;
            else if (o.delta) {
              // mode='replace'：上游把整段文本重发（AstrBot 非流式分段），直接替换而非追加
              if (o.mode === 'replace') full = o.delta; else full += o.delta;
              setStreaming(bubble, full);
            }
          } catch (_) {}
        }
      }
      if (streamErr) {
        setBubble(bubble, '⚠️ ' + streamErr, true);
      } else if (full) {
        setBubble(bubble, full);
        history.push({ role: 'assistant', content: full, at: Date.now() });
        saveHistory();
      } else {
        setBubble(bubble, '（AI 没有返回内容，请稍后再试）', true);
      }
    } catch (e) {
      const msg = friendlyNetError(e);
      // 已经流出来一部分了，就不要整段抹掉换成报错 —— 那样同学以为白问了。
      // 保留已有的内容，在末尾补一行说明"断在哪了"。
      if (full) setBubble(bubble, full + '\n\n—— ⚠️ 回答没说完就断了：' + msg.replace(/\n/g, ' '));
      else setBubble(bubble, '⚠️ ' + msg, true);
    }
    busy = false;
    sendEl.disabled = false;
    inputEl.focus();
  }

  sendEl.onclick = send;
  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
  });
  clearEl.onclick = clearHistory;
  // 快捷提问：点击直接发送
  document.querySelectorAll('.ai-chip').forEach(chip => {
    chip.onclick = () => {
      if (busy || inputEl.disabled) return;
      inputEl.value = chip.dataset.q || '';
      send();
    };
  });

  (async () => {
    try { const { user } = await api('/api/me'); me = user; } catch (_) { me = null; }
    const area = document.getElementById('authArea');
    if (me) {
      area.innerHTML = `<span class="user-chip">${escapeText(me.displayName)}</span><button class="btn-ghost btn" id="out">登出</button>`;
      document.getElementById('out').onclick = async () => { await api('/api/logout', { method: 'POST' }); location.reload(); };
    } else area.innerHTML = '<a class="btn-primary btn" href="/login.html">登录</a>';

    if (!me) {
      statusEl.textContent = '请先登录';
      msgsEl.innerHTML = '<div class="ai-empty">🔐 登录后即可使用 AI 助手</div>';
      inputEl.disabled = true; sendEl.disabled = true; clearEl.hidden = true;
      const chips = document.getElementById('aiChips'); if (chips) chips.hidden = true;
      return;
    }
    // 先恢复本机记录，用户在等待状态检查时就能看到历史
    loadHistory();
    renderAll();
    try {
      const st = await api('/api/ai/status');
      MODELS = Array.isArray(st.models) ? st.models : [];
      applyName(st.name || 'AI 助手');
      applyModelUI();
      // 欢迎语里带了助手名字，而上面那次 renderAll() 是在拿到名字之前跑的，
      // 所以这里补一次 —— 只影响还没聊过的空白页
      if (msgsEl.querySelector('.ai-empty')) renderWelcome();
      AI_ENABLED = !!st.enabled;
      setStatusText();
      if (!st.enabled) {
        msgsEl.innerHTML = '<div class="ai-empty">😴 AI 助手暂未启用<br><span style="font-size:12px">请联系管理员在后台「AI 助手」中开启</span></div>';
        inputEl.disabled = true; sendEl.disabled = true; clearEl.hidden = true;
        const chips = document.getElementById('aiChips'); if (chips) chips.hidden = true;
        return;
      }
    } catch (_) { statusEl.textContent = ''; }
    inputEl.focus();
  })();
})();
