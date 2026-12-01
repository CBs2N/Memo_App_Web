/* 天气详情页：当前实况 + 未来 24 小时 + 未来 7 天。
 *
 * 数据全部来自服务端代理（/api/weather），前端不直连任何第三方：
 *   · 浏览器端不用管跨域，也不用管这台机器能不能连外网（服务端拿得到就行）
 *   · 10 分钟缓存由服务端管，页面刷新再勤也只打一次外网
 * 城市由电教委员在后台「主页布局 → 天气」里设置，页面只负责显示。 */
(function () {
  'use strict';

  const root = () => document.getElementById('wxRoot');
  function esc(s) { return escapeText(s == null ? '' : s); }

  function dayCard(d, big) {
    const range = (d.min == null || d.max == null) ? '' : `${d.min}° ~ ${d.max}°`;
    const rain = Number(d.precipProb) > 0 ? `💧${d.precipProb}%` : '';
    /* 用类名而不是行内 style：手机端要靠媒体查询统一收紧间距和字号，
     * 行内 style 优先级太高，媒体查询根本盖不住（v2.35 的老问题就是这个）。 */
    return `<div class="wx-day${big ? ' wx-day--big' : ''}">
      <div class="wx-day-week">${esc(d.weekday || '')}</div>
      <div class="wx-day-icon">${d.icon || '🌡️'}</div>
      <div class="wx-day-text">${esc(d.text || '')}</div>
      <div class="wx-day-range">${range}</div>
      <div class="wx-day-rain">${rain}</div>
    </div>`;
  }

  function render(w) {
    const cur = w.current || {}, today = w.today || {};
    const hour = (w.hourly || []).map(h =>
      `<div class="wx-hour">
        <div class="wx-hour-time">${esc(h.time || '')}</div>
        <div class="wx-hour-icon">${h.icon || '🌡️'}</div>
        <div class="wx-hour-temp">${h.temp}°</div>
        <div class="wx-hour-rain">${Number(h.precipProb) > 0 ? h.precipProb + '%' : ''}</div>
      </div>`).join('');
    const days = (w.days || []).map((d, i) => dayCard(d, i === 0)).join('');
    const extra = [
      cur.feels != null ? `体感 ${cur.feels}°` : '',
      cur.humidity != null ? `湿度 ${cur.humidity}%` : '',
      cur.windSpeed != null ? `${esc(cur.windDir || '')}风 ${cur.windSpeed} km/h` : '',
      today.sunrise ? `日出 ${esc(today.sunrise)}` : '',
      today.sunset ? `日落 ${esc(today.sunset)}` : '',
    ].filter(Boolean).map(t => `<span class="wx-chip">${t}</span>`).join('');

    root().innerHTML = `
      <div class="wx-grid">
      <div class="wx-col">
      <div class="panel wx-panel">
        <div class="wx-now">
          <div class="wx-now-icon">${cur.icon || '🌡️'}</div>
          <div class="wx-now-main">
            <div class="wx-now-temp">${cur.temp}°</div>
            <div class="wx-now-text">${esc(cur.text || '')}</div>
            <div class="wx-now-sub">
              ${esc(w.city || '')} · 今天 ${today.min == null ? '—' : today.min}° ~ ${today.max == null ? '—' : today.max}°
            </div>
          </div>
          <div class="wx-now-gap"></div>
          <button class="btn btn-ghost" id="wxRefresh">🔄 刷新</button>
        </div>
        <div class="wx-chips">${extra}</div>
        <div class="wx-updated">
          更新于 ${esc(w.updatedAt || '')}${w.stale ? '（外网暂时连不上，这是最近一次成功的数据）' : ''}
        </div>
      </div>

      <div class="panel wx-panel">
        <div class="wx-title">未来 24 小时</div>
        <div class="wx-hours">${hour || '<div class="empty">暂无数据</div>'}</div>
      </div>
      </div>

      <div class="wx-col">
        <div class="panel wx-panel">
          <div class="wx-title">未来 7 天</div>
          <div class="wx-days">${days || '<div class="empty">暂无数据</div>'}</div>
        </div>
      </div>
      </div>
    `;
    const b = document.getElementById('wxRefresh');
    if (b) b.onclick = () => load(true);
  }

  function renderError(msg, city) {
    root().innerHTML = `<div class="panel">
      <div class="alert" style="margin:0 0 12px">${esc(msg)}</div>
      <div style="font-size:13px;color:var(--muted)">${city ? '当前城市：' + esc(city) + '（可在后台「主页布局 → 天气」里改）' : ''}</div>
      <button class="btn btn-primary" id="wxRetry" style="margin-top:12px">重试</button>
    </div>`;
    const b = document.getElementById('wxRetry');
    if (b) b.onclick = () => load(true);
  }

  async function load(force) {
    root().innerHTML = '<div class="panel" style="text-align:center;color:var(--muted)">加载中…</div>';
    let w;
    try {
      w = await api('/api/weather' + (force ? '?refresh=1' : ''));
    } catch (e) {
      renderError('天气获取失败：' + (e && e.message ? e.message : '未知错误'), '');
      return;
    }
    if (!w || !w.ok) { renderError((w && w.error) || '天气获取失败', w && w.city); return; }
    render(w);
  }

  (async () => {
    const v = document.getElementById('version');
    if (v) v.textContent = App.VERSION;
    // 页头右侧的登录信息：填上才和其他页面一样高、一样齐（不填就是一截空白的窄条）
    try {
      const { user: me } = await api('/api/me');
      const area = document.querySelector('.auth-area');
      if (area && me) {
        area.innerHTML = `<span class="user-chip">${escapeText(me.displayName)}</span>`
          + '<button class="btn-ghost btn" id="wxOut">登出</button>';
        const out = document.getElementById('wxOut');
        if (out) out.onclick = async () => { await api('/api/logout', { method: 'POST' }); location.reload(); };
      }
    } catch (_) { /* 没登录就不显示，登录框由 common.js 处理 */ }
    await load(false);
  })();
})();
