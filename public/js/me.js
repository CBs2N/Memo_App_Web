// "我的"页：查看账号信息、修改显示姓名、修改密码
(function () {
  ensureThemeUI();
  document.getElementById('version').textContent = App.VERSION;

  let me = null;

  async function init() {
    try {
      const { user } = await api('/api/me');
      if (!user) { location.href = '/login.html'; return; }
      me = user;
    } catch (_) { location.href = '/login.html'; return; }
    renderInfo();
    bind();
  }

  function renderInfo() {
    document.getElementById('permMsg').hidden = true;
    document.getElementById('mePanel').hidden = false;
    document.getElementById('meAvatar').textContent = (me.displayName || '?').slice(0, 1);
    document.getElementById('meName').textContent = me.displayName;
    document.getElementById('meMeta').textContent = `学号：${me.studentId || '—'}`;
    document.getElementById('meRole').textContent = `职位：${me.position || '未设置'}  ·  角色：${roleText(me.roleLevel)}`;
    document.getElementById('genderSel').value = me.gender || '';
    document.getElementById('saveGenderBtn').onclick = saveGender;
    document.getElementById('nicknameInput').value = me.nickname || '';
    document.getElementById('nickWall').checked = !!me.nicknameWall;
    document.getElementById('nickDM').checked = !!me.nicknameDM;
    document.getElementById('saveNickBtn').onclick = saveNickname;
    initSignature();
    initBirthday();
    document.getElementById('curUsername').value = me.username;
    document.getElementById('usernameInput').value = '';
    // 右上角
    document.getElementById('authArea').innerHTML = `
      <span class="user-chip">${escapeText(me.displayName)}（${escapeText(me.username)}）</span>
      <button class="btn-ghost btn" id="logoutBtn">登出</button>`;
    document.getElementById('logoutBtn').onclick = async () => {
      await api('/api/logout', { method: 'POST' });
      location.href = '/';
    };
  }

  async function saveNickname() {
    const msg = document.getElementById('nickMsg');
    const nickname = document.getElementById('nicknameInput').value.trim();
    const nicknameWall = document.getElementById('nickWall').checked;
    const nicknameDM = document.getElementById('nickDM').checked;
    // 没填昵称却打开开关是没意义的，顺手纠正而不是报错卡住用户
    let wall = nicknameWall, dm = nicknameDM;
    if (!nickname && (wall || dm)) { wall = dm = false; }
    try {
      const r = await api('/api/me/profile', {
        method: 'PUT',
        body: JSON.stringify({ nickname, nicknameWall: wall, nicknameDM: dm }),
      });
      me = r.user || me;
      document.getElementById('nickWall').checked = wall;
      document.getElementById('nickDM').checked = dm;
      msg.innerHTML = '<div class="alert info">✓ 已保存' + (nickname && (wall || dm) ? '' : '（当前不使用昵称）') + '</div>';
      toast('昵称已保存');
    } catch (e) { msg.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`; }
  }

  /* ---------- 个人签名 + 资料显示开关 ----------
   * 签名、显示签名、显示生日三样一起保存（都在同一个接口里），
   * 因为同学就是"改完点一次保存"，分三个按钮反而容易漏点。 */
  function initSignature() {
    const input = document.getElementById('signatureInput');
    const swSig = document.getElementById('showSignature');
    const swBd = document.getElementById('showBirthday');
    if (!input || !swSig || !swBd) return;
    input.value = me.signature || '';
    swSig.checked = me.showSignature !== false;
    swBd.checked = !!me.showBirthday;
    document.getElementById('saveSignBtn').onclick = async () => {
      const msg = document.getElementById('signMsg');
      try {
        const r = await api('/api/me/signature', {
          method: 'PUT',
          body: JSON.stringify({ signature: input.value, showSignature: swSig.checked, showBirthday: swBd.checked }),
        });
        me = r.user || me;
        input.value = me.signature || '';
        msg.innerHTML = '<div class="alert info">✓ 已保存</div>';
        toast('已保存');
      } catch (e) { msg.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`; }
    };
  }

  /* ---------- 生日 ----------
   * 用两个下拉（月 / 日）而不是 <input type="date">：生日不需要年份，
   * 日期控件会强迫用户填一个假的年份。日的选项跟着月份变（2 月只到 29，
   * 闰年那天出生的人也能填 2-29）。 */
  function initBirthday() {
    const mo = document.getElementById('bdMonth');
    const day = document.getElementById('bdDay');
    if (!mo || !day) return;
    for (let m = 1; m <= 12; m++) {
      const o = document.createElement('option');
      o.value = String(m).padStart(2, '0');
      o.textContent = m + ' 月';
      mo.appendChild(o);
    }
    const fillDays = (keep) => {
      const m = Number(mo.value) || 0;
      // 用闰年（2024）算天数：2 月给到 29，别的月份正常
      const max = m ? new Date(2024, m, 0).getDate() : 31;
      day.innerHTML = '<option value="">—</option>';
      for (let i = 1; i <= max; i++) {
        const o = document.createElement('option');
        o.value = String(i).padStart(2, '0');
        o.textContent = i + ' 日';
        day.appendChild(o);
      }
      if (keep) day.value = keep;
    };
    const setFrom = (bd) => {
      const m = /^([0-9]{2})-([0-9]{2})$/.exec(bd || '');
      mo.value = m ? m[1] : '';
      fillDays(m ? m[2] : '');
    };
    setFrom(me.birthday || '');
    mo.onchange = () => { day.value = ''; fillDays(''); };
    document.getElementById('saveBdBtn').onclick = async () => {
      const msg = document.getElementById('bdSaveMsg');
      if (!mo.value || !day.value) { msg.innerHTML = '<div class="alert">月和日都要选（不想公开就点下面的「清除」）</div>'; return; }
      try {
        const r = await api('/api/me/birthday', { method: 'PUT', body: JSON.stringify({ birthday: mo.value + '-' + day.value }) });
        me = r.user || me;
        msg.innerHTML = '<div class="alert info">✓ 已保存：生日当天主页会显示 🎂</div>';
        toast('生日已保存');
      } catch (e) { msg.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`; }
    };
    document.getElementById('clearBdBtn').onclick = async () => {
      const msg = document.getElementById('bdSaveMsg');
      try {
        const r = await api('/api/me/birthday', { method: 'PUT', body: JSON.stringify({ birthday: '' }) });
        me = r.user || me;
        setFrom('');
        msg.innerHTML = '<div class="alert info">✓ 已清除，主页不会显示你的生日</div>';
      } catch (e) { msg.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`; }
    };
  }

  async function saveGender() {
    const msg = document.getElementById('genderMsg');
    const gender = document.getElementById('genderSel').value;
    try {
      await api('/api/me/gender', { method: 'PUT', body: JSON.stringify({ gender }) });
      msg.innerHTML = '<div class="alert info">✓ 已保存</div>';
      toast('已保存');
    } catch (e) { msg.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`; }
  }

  async function saveName() {
    const username = document.getElementById('usernameInput').value.trim().toLowerCase();
    const msg = document.getElementById('nameMsg');
    if (!username) { msg.innerHTML = '<div class="alert">新账号不能为空</div>'; return; }
    try {
      const { user } = await api('/api/profile', { method: 'PUT', body: JSON.stringify({ username }) });
      me = user;
      msg.innerHTML = `<div class="alert info">✓ 账号已改为 <b>${escapeText(user.username)}</b>，请牢记新账号</div>`;
      renderInfo();
      toast('账号已更新');
    } catch (e) { msg.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`; }
  }

  async function savePwd() {
    const oldPassword = document.getElementById('oldPwd').value;
    const newPassword = document.getElementById('newPwd').value;
    const newPassword2 = document.getElementById('newPwd2').value;
    const msg = document.getElementById('pwdMsg');
    msg.innerHTML = '';
    if (newPassword.length < 6) { msg.innerHTML = '<div class="alert">新密码至少 6 位</div>'; return; }
    if (newPassword !== newPassword2) { msg.innerHTML = '<div class="alert">两次输入不一致</div>'; return; }
    try {
      await api('/api/change-password', { method: 'POST', body: JSON.stringify({ oldPassword, newPassword }) });
      document.getElementById('oldPwd').value = document.getElementById('newPwd').value = document.getElementById('newPwd2').value = '';
      msg.innerHTML = '<div class="alert info">✓ 密码已修改</div>';
      toast('密码已修改');
    } catch (e) { msg.innerHTML = `<div class="alert">${escapeText(e.message)}</div>`; }
  }

  function bind() {
    /* 这里原来写的是 nameInput，但页面上的 id 是 usernameInput ——
     * getElementById 返回 null，整段 bind() 直接抛异常，
     * 结果是"回车提交"从来没生效过（只有点按钮能用）。顺手改对。 */
    const on = (id, ev, fn) => { const el = document.getElementById(id); if (el) el.addEventListener(ev, fn); };
    on('saveNameBtn', 'click', saveName);
    on('savePwdBtn', 'click', savePwd);
    on('usernameInput', 'keydown', e => { if (e.key === 'Enter') saveName(); });
    ['oldPwd', 'newPwd', 'newPwd2'].forEach(id =>
      on(id, 'keydown', e => { if (e.key === 'Enter') savePwd(); }));
  }

  init();
})();
