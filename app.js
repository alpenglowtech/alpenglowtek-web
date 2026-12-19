'use strict';
/* 創力坊會議室預約系統 — 前端（純 JavaScript，不需要編譯） */

// ---------- 小工具 ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const today = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const nowMin = () => { const n = new Date(); return n.getHours() * 60 + n.getMinutes(); };
const hm = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
const fmtH = (h) => String(Math.round(h * 10) / 10);
const WD = ['日', '一', '二', '三', '四', '五', '六'];
const fmtDate = (d) => `${d.getMonth() + 1}月${d.getDate()}日（${WD[d.getDay()]}）`;
const fmtDateY = (d) => `${d.getFullYear()}年${fmtDate(d)}`;
const monthLabel = (m) => `${m.slice(0, 4)} 年 ${Number(m.slice(5, 7))} 月`;
const curMonth = () => ymd(new Date()).slice(0, 7);
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* 無法儲存就算了 */ } },
};
const PALETTE = ['#039be5', '#33b679', '#f4511e', '#8e24aa', '#f6bf26', '#e67c73', '#3f51b5', '#0b8043', '#d50000', '#616161', '#7986cb', '#ef6c00'];
const isLight = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255];
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.68;
};
function downloadCsv(filename, rows) {
  const cell = (v) => { const t = String(v ?? ''); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const blob = new Blob(['\uFEFF' + rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function genPassword() {
  const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const arr = new Uint32Array(10);
  crypto.getRandomValues(arr);
  return [...arr].map((n) => chars[n % chars.length]).join('');
}

const state = {
  me: null,
  settings: null,
  rooms: [],
  teams: [],
  bookings: [],
  cols: [],
  view: store.get('view') || (window.innerWidth < 820 ? 'day' : 'week'),
  cursor: today(),
  hidden: new Set(JSON.parse(store.get('hiddenRooms') || '[]')),
  quotaCache: {},
  timer: null,
};
const isAdmin = () => state.me?.role === 'admin';

// ---------- Supabase 連線 ----------
const CFG = window.APP_CONFIG || {};
const sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY);

function friendlyError(msg = '') {
  if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) return '網路連線失敗，請稍後再試';
  if (/Invalid login credentials/i.test(msg)) return 'Email 或密碼錯誤';
  if (/banned/i.test(msg)) return '這個帳號已停用，請聯繫管理員';
  if (/rate limit|too many/i.test(msg)) return '嘗試次數過多，請稍後再試';
  return msg || '發生錯誤，請稍後再試';
}
async function rpc(fn, params = {}) {
  const { data, error } = await sb.rpc(fn, params);
  if (error) {
    if (error.code === '28000' || error.code === 'PGRST301' || /JWT/i.test(error.message)) {
      if (state.me) { state.me = null; await sb.auth.signOut().catch(() => {}); renderLogin(); }
      throw new Error('請重新登入');
    }
    throw new Error(friendlyError(error.message));
  }
  return data;
}

// ---------- 提示與對話框 ----------
function toast(msg, err = false) {
  const t = document.createElement('div');
  t.className = 'toast' + (err ? ' err' : '');
  t.textContent = msg;
  $('#toast-root').append(t);
  setTimeout(() => t.remove(), 3200);
}
function modal({ title, body, foot = '', wide = false }) {
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
    <div class="modal-h"><h3>${esc(title)}</h3><button class="modal-x" aria-label="關閉">×</button></div>
    <div class="modal-b">${body}</div><div class="modal-f">${foot}</div></div>`;
  $('#modal-root').append(back);
  const close = () => back.remove();
  back.querySelector('.modal-x').onclick = close;
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  const first = back.querySelector('input:not([disabled]), select, textarea');
  if (first) setTimeout(() => first.focus(), 30);
  return { el: back, close, $: (s) => back.querySelector(s) };
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { const all = $$('.modal-back'); all.at(-1)?.remove(); }
});
function confirmBox(html, okText = '確定', danger = true) {
  return new Promise((resolve) => {
    const m = modal({
      title: '請確認',
      body: `<p style="margin:4px 0 8px;line-height:1.7">${html}</p>`,
      foot: `<button class="btn" data-a="no">返回</button><button class="btn ${danger ? 'danger solid' : 'primary'}" data-a="yes">${esc(okText)}</button>`,
    });
    m.$('[data-a=no]').onclick = () => { m.close(); resolve(false); };
    m.$('.modal-x').onclick = () => { m.close(); resolve(false); };
    m.$('[data-a=yes]').onclick = () => { m.close(); resolve(true); };
  });
}
function credentialsBox(title, name, email, password) {
  const text = `團隊：${name}\n登入網址：${location.origin}${location.pathname}\n帳號（Email）：${email}\n密碼：${password}`;
  const m = modal({
    title,
    body: `<div class="notice">請把以下登入資訊提供給團隊。密碼只會顯示這一次。</div>
      <div class="pw-box" style="white-space:pre-wrap">${esc(text)}</div>`,
    foot: `<button class="btn" data-a="copy">複製</button><button class="btn primary" data-a="ok">完成</button>`,
  });
  m.$('[data-a=copy]').onclick = async () => {
    try { await navigator.clipboard.writeText(text); toast('已複製'); } catch { toast('無法自動複製，請手動選取', true); }
  };
  m.$('[data-a=ok]').onclick = m.close;
}

// ---------- 圖示 ----------
const ICON = {
  cal: '<path d="M4 6h16v14H4zM4 10h16M8 3v4M16 3v4"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>',
  team: '<circle cx="9" cy="8" r="3.5"/><path d="M2 20c.8-3.5 3.5-5 7-5s6.2 1.5 7 5M16 4.5a3.5 3.5 0 0 1 0 7M18 15c2 .6 3.4 2.2 4 5"/>',
  room: '<path d="M4 21V5l8-2 8 2v16M4 21h16M10 21v-5h4v5"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
};
const icon = (k) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICON[k]}</svg>`;
const logo = () => `<span class="brand-logo"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round">${ICON.cal}</svg></span>`;

// ---------- 登入 ----------
async function renderLogin() {
  clearInterval(state.timer);
  $('#modal-root').innerHTML = '';
  let site = '會議室預約';
  try { site = (await rpc('public_site_name')) || site; } catch { /* 用預設名稱 */ }
  document.title = site;
  $('#app').innerHTML = `
    <div class="login-page">
      <form class="card login-card" id="login-form">
        <div class="brand">${logo()}<span>${esc(site)}</span></div>
        <div class="field"><label for="l-email">Email</label><input id="l-email" name="email" type="email" autocomplete="username" required></div>
        <div class="field"><label for="l-pw">密碼</label><input id="l-pw" name="password" type="password" autocomplete="current-password" required></div>
        <div class="error-msg" id="login-err"></div>
        <button class="btn primary">登入</button>
        <p class="muted" style="font-size:12px;margin:14px 0 0;line-height:1.6">帳號與密碼由創力坊管理員提供。忘記密碼請聯繫管理員重新設定。</p>
      </form>
    </div>`;
  $('#login-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const btn = e.target.querySelector('button');
    btn.disabled = true;
    try {
      const { error } = await sb.auth.signInWithPassword({ email: String(f.get('email')).trim(), password: f.get('password') });
      if (error) throw new Error(friendlyError(error.message));
      let r;
      try { r = await rpc('me'); } catch (err) { await sb.auth.signOut(); throw new Error('這個帳號沒有使用權限，請聯繫管理員'); }
      state.me = r.user;
      state.settings = r.settings;
      state.quotaCache = {};
      history.replaceState(null, '', '#/calendar');
      renderShell();
      route();
    } catch (err) { $('#login-err').textContent = err.message; btn.disabled = false; }
  };
}

// ---------- 主框架 ----------
function navDef() {
  return isAdmin()
    ? [['/calendar', '預約總覽', 'cal'], ['/admin/teams', '團隊帳號', 'team'], ['/admin/rooms', '會議室', 'room'],
       ['/admin/report', '用量報表', 'chart'], ['/admin/settings', '系統設定', 'gear']]
    : [['/calendar', '預約會議室', 'cal'], ['/my', '我的預約', 'list'], ['/account', '帳號資訊', 'user']];
}
function renderShell() {
  const site = state.settings.site_name;
  document.title = site;
  $('#app').innerHTML = `
    <div class="layout" id="layout">
      <aside class="sidebar">
        <div class="brand">${logo()}<span>${esc(site)}</span></div>
        <nav class="nav" id="nav">
          ${isAdmin() ? '<div class="nav-label">管理者</div>' : ''}
          ${navDef().map(([p, label, ic]) => `<a href="#${p}" data-p="${p}">${icon(ic)}${label}</a>`).join('')}
        </nav>
        <div class="side-foot">
          <div class="who">${esc(state.me.name)}</div>
          <div class="mail">${esc(state.me.email)}</div>
          <button class="btn small" id="logout">登出</button>
        </div>
      </aside>
      <div class="topbar"><button class="btn icon-btn" id="menu" aria-label="選單">☰</button><span>${esc(site)}</span></div>
      <main class="main" id="main"></main>
    </div>`;
  $('#logout').onclick = async () => { await sb.auth.signOut().catch(() => {}); state.me = null; renderLogin(); };
  $('#menu').onclick = (e) => { e.stopPropagation(); $('#layout').classList.toggle('menu-open'); };
  $('#main').addEventListener('click', () => $('#layout').classList.remove('menu-open'));
}
const pages = {
  '/calendar': pageCalendar,
  '/my': pageMy,
  '/account': pageAccount,
  '/admin/teams': pageTeams,
  '/admin/rooms': pageRooms,
  '/admin/report': pageReport,
  '/admin/settings': pageSettings,
};
function route() {
  if (!state.me) return;
  clearInterval(state.timer);
  const want = location.hash.slice(1) || '/calendar';
  const p = navDef().some(([x]) => x === want) ? want : '/calendar';
  $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.p === p));
  $('#layout')?.classList.remove('menu-open');
  $('#modal-root').innerHTML = '';
  const main = $('#main');
  main.innerHTML = '<div class="empty">載入中…</div>';
  pages[p](main).catch((e) => { main.innerHTML = `<div class="empty">${esc(e.message)}</div>`; });
}
window.addEventListener('hashchange', route);

// ---------- 額度 ----------
async function getQuota(month) {
  if (!state.quotaCache[month]) state.quotaCache[month] = await rpc('get_quota', { p_month: month });
  return state.quotaCache[month];
}
function quotaCardHtml(q) {
  const pct = q.quota ? Math.min(100, (q.used / q.quota) * 100) : 100;
  const cls = pct >= 100 ? 'full' : pct >= 80 ? 'warn' : '';
  const which = q.month === curMonth() ? '本月' : `${Number(q.month.slice(5, 7))} 月`;
  return `<div class="card quota-card">
    <div><div class="q-main">${monthLabel(q.month)}｜已用時數 / 總時數</div>
      <div class="q-num">${fmtH(q.used)} <small>/ ${fmtH(q.quota)} 小時</small></div></div>
    <div class="q-bar"><div class="bar ${cls}"><span style="width:${pct}%"></span></div>
      <div class="q-left">${which}還可以預約 <b>${fmtH(q.remaining)}</b> 小時<span class="muted">（1 小時扣 1 點，取消未開始的預約會退回）</span></div></div>
  </div>`;
}

// ---------- 預約日曆 ----------
async function pageCalendar(main) {
  const admin = isAdmin();
  main.innerHTML = `
    <div class="page-head"><h1>${admin ? '預約總覽' : '預約會議室'}</h1>
      ${admin ? '<span class="muted">可以代團隊預約，也可以取消任何預約</span>' : ''}</div>
    <div id="quota"></div>
    <div class="cal-toolbar">
      <button class="btn" id="c-today">今天</button>
      <button class="btn icon-btn" id="c-prev" aria-label="往前">‹</button>
      <button class="btn icon-btn" id="c-next" aria-label="往後">›</button>
      <div class="cal-title" id="c-title"></div>
      <input type="date" class="date-jump" id="c-jump" aria-label="跳到日期">
      <div class="seg" id="c-view"><button data-v="day">日</button><button data-v="week">週</button></div>
    </div>
    <div class="legend" id="c-legend"></div>
    <div class="cal-wrap" id="c-wrap"></div>
    <div class="cal-hint">用滑鼠在空白時段拖曳就能預約；手機請點一下空白時段。點已預約的區塊可以查看或取消。</div>`;

  state.rooms = await rpc('list_rooms', { p_all: false });
  if (admin) state.teams = (await rpc('admin_list_teams')).filter((t) => t.active);
  if (!state.rooms.length) {
    $('#c-wrap').innerHTML = `<div class="empty">還沒有任何會議室。${admin ? '<a href="#/admin/rooms">前往新增會議室</a>' : '請聯繫管理員。'}</div>`;
    return;
  }

  const step = (dir) => {
    state.cursor = addDays(state.cursor, state.view === 'day' ? dir : dir * 7);
    loadCal(false);
  };
  $('#c-today').onclick = () => { state.cursor = today(); loadCal(true); };
  $('#c-prev').onclick = () => step(-1);
  $('#c-next').onclick = () => step(1);
  $('#c-jump').onchange = (e) => { if (e.target.value) { state.cursor = parseYmd(e.target.value); loadCal(false); } };
  $$('#c-view button').forEach((b) => {
    b.onclick = () => { state.view = b.dataset.v; store.set('view', state.view); loadCal(false); };
  });
  setupCalendarInput($('#c-wrap'));
  await loadCal(true);

  // 每分鐘自動更新，看到別人剛預約的時段
  state.timer = setInterval(() => {
    if (!$('#c-wrap') || $('.modal-back') || calDrag) return;
    loadCal(false, true).catch(() => {});
  }, 60e3);
}

function calRange() {
  if (state.view === 'day') return [state.cursor, state.cursor];
  const start = addDays(state.cursor, -((state.cursor.getDay() + 6) % 7)); // 週一開始
  return [start, addDays(start, 6)];
}

async function loadCal(scrollToNow, keepScroll = false) {
  const [from, to] = calRange();
  const wrap = $('#c-wrap');
  const prevScroll = wrap ? wrap.scrollTop : 0;
  state.bookings = await rpc('list_bookings', { p_from: ymd(from), p_to: ymd(to) });
  if (!isAdmin()) {
    state.quotaCache = keepScroll ? state.quotaCache : {};
    const q = await getQuota(ymd(state.cursor).slice(0, 7));
    $('#quota').innerHTML = quotaCardHtml(q);
  }
  renderCal();
  const S = state.settings;
  const ppm = 26 / S.slot_min;
  if (keepScroll) $('#c-wrap').scrollTop = prevScroll;
  else {
    const t = ymd(today());
    const showsToday = ymd(from) <= t && t <= ymd(to);
    const target = showsToday ? nowMin() - 60 : 9 * 60;
    $('#c-wrap').scrollTop = Math.max(0, (target - S.open_hour * 60) * ppm);
  }
  if (scrollToNow) { /* 已處理 */ }
}

function calColumns() {
  if (state.view === 'day') return state.rooms.map((r) => ({ date: ymd(state.cursor), room: r }));
  const [start] = calRange();
  return Array.from({ length: 7 }, (_, i) => ({ date: ymd(addDays(start, i)), room: null }));
}
function colBookings(c) {
  return state.bookings.filter((b) => b.date === c.date &&
    (c.room ? b.room_id === c.room.id : state.rooms.some((r) => r.id === b.room_id) && !state.hidden.has(b.room_id)));
}
function layoutLanes(list) {
  list = [...list].sort((a, b) => a.start_min - b.start_min || a.end_min - b.end_min);
  let cluster = [], laneEnds = [], clusterEnd = -1;
  const flush = () => { cluster.forEach((x) => { x._n = laneEnds.length; }); cluster = []; laneEnds = []; clusterEnd = -1; };
  for (const b of list) {
    if (cluster.length && b.start_min >= clusterEnd) flush();
    let lane = laneEnds.findIndex((e) => e <= b.start_min);
    if (lane < 0) { lane = laneEnds.length; laneEnds.push(b.end_min); } else laneEnds[lane] = b.end_min;
    b._lane = lane;
    cluster.push(b);
    clusterEnd = Math.max(clusterEnd, b.end_min);
  }
  flush();
  return list;
}

function renderCal() {
  const S = state.settings;
  const slot = S.slot_min, open = S.open_hour * 60, close = S.close_hour * 60;
  const SH = 26, ppm = SH / slot, H = ((close - open) / slot) * SH;
  const cols = calColumns();
  state.cols = cols;
  const t = ymd(today()), nm = nowMin();
  const day = state.view === 'day';

  // 標題
  const [from, to] = calRange();
  $('#c-title').textContent = day ? fmtDateY(from)
    : from.getMonth() === to.getMonth() ? `${from.getFullYear()}年${from.getMonth() + 1}月${from.getDate()}日 – ${to.getDate()}日`
      : `${from.getFullYear()}年${from.getMonth() + 1}月${from.getDate()}日 – ${to.getMonth() + 1}月${to.getDate()}日`;
  $('#c-jump').value = ymd(state.cursor);
  $$('#c-view button').forEach((b) => b.classList.toggle('on', b.dataset.v === state.view));

  // 圖例（週檢視可點選隱藏／顯示會議室）
  $('#c-legend').innerHTML = state.rooms.map((r) => `<span class="chip ${day ? 'static' : ''} ${!day && state.hidden.has(r.id) ? 'off' : ''}" data-room="${r.id}" title="${day ? '' : '點一下隱藏或顯示'}">
      <span class="sw" style="background:${r.color};color:${r.color}"></span>${esc(r.name)}${r.capacity ? `<span class="muted">・${r.capacity}人</span>` : ''}</span>`).join('') +
    (isAdmin() ? '' : `<span class="legend-note"><span><i style="background:#5f6b73"></i>我的預約</span><span><i style="background:#dfe3e6;border-left:3px solid #5f6b73"></i>其他團隊</span></span>`);
  if (!day) {
    $$('#c-legend .chip').forEach((ch) => {
      ch.onclick = () => {
        const id = Number(ch.dataset.room);
        state.hidden.has(id) ? state.hidden.delete(id) : state.hidden.add(id);
        store.set('hiddenRooms', JSON.stringify([...state.hidden]));
        renderCal();
      };
    });
  }

  // 表頭
  const head = cols.map((c) => {
    const d = parseYmd(c.date);
    if (c.room) {
      return `<div class="cal-h"><div class="rn"><span class="dot" style="background:${c.room.color};margin:0"></span>${esc(c.room.name)}</div>
        <div class="rc">${c.room.capacity ? `${c.room.capacity} 人` : '&nbsp;'}</div></div>`;
    }
    return `<div class="cal-h ${c.date === t ? 'today' : ''}"><div class="wd">週${WD[d.getDay()]}</div><div class="dn">${d.getDate()}</div></div>`;
  }).join('');

  // 時間刻度
  const hours = [];
  for (let h = S.open_hour; h < S.close_hour; h++) hours.push(`<div>${pad(h)}:00</div>`);

  // 欄位與預約區塊
  const body = cols.map((c, i) => {
    let pastH = 0;
    if (c.date < t) pastH = H;
    else if (c.date === t) pastH = Math.max(0, Math.min(H, (nm - open) * ppm));
    const nowLine = c.date === t && nm >= open && nm <= close ? `<div class="now-line" style="top:${(nm - open) * ppm}px"></div>` : '';
    const blocks = layoutLanes(colBookings(c)).map((b) => {
      const top = (b.start_min - open) * ppm;
      const h = Math.max(16, (b.end_min - b.start_min) * ppm - 2);
      const n = b._n || 1;
      const label = c.room ? b.team_name + (b.title ? `｜${b.title}` : '') : `${b.room_name}・${b.team_name}`;
      return `<div class="bk ${b.mine ? 'mine' : ''} ${b.mine && isLight(b.room_color) ? 'light' : ''}" data-id="${b.id}"
        style="--c:${b.room_color};top:${top}px;height:${h}px;left:calc(${(b._lane / n) * 100}% + 2px);width:calc(${100 / n}% - 4px)"
        title="${esc(`${hm(b.start_min)}–${hm(b.end_min)} ${b.room_name}｜${b.team_name}${b.title ? '｜' + b.title : ''}`)}">
        <div class="t">${hm(b.start_min)}–${hm(b.end_min)}</div><div class="n">${esc(label)}</div></div>`;
    }).join('');
    return `<div class="col ${c.date === t ? 'today-col' : ''}" data-i="${i}" style="height:${H}px">
      <div class="past" style="height:${pastH}px"></div>${nowLine}${blocks}</div>`;
  }).join('');

  const wrap = $('#c-wrap');
  wrap.style.setProperty('--per-hour', 60 / slot);
  wrap.innerHTML = `<div class="cal-grid" style="--cols:${cols.length};--minw:${day ? 150 : 120}px">
      <div class="cal-h gut"></div>${head}
      <div class="times">${hours.join('')}</div>${body}
    </div>`;
}

// 拖曳建立預約
let calDrag = null;
function setupCalendarInput(wrap) {
  const S = () => state.settings;
  const slotAt = (colEl, y) => {
    const n = (S().close_hour - S().open_hour) * 60 / S().slot_min;
    return Math.max(0, Math.min(n - 1, Math.floor((y - colEl.getBoundingClientRect().top) / 26)));
  };
  const minuteOf = (idx) => S().open_hour * 60 + idx * S().slot_min;
  const slotPast = (date, idx) => {
    const t = ymd(today());
    return date < t || (date === t && minuteOf(idx + 1) <= nowMin());
  };
  const blocked = (c, idx) => {
    const n = (S().close_hour - S().open_hour) * 60 / S().slot_min;
    if (idx < 0 || idx >= n || slotPast(c.date, idx)) return true;
    if (!c.room) return false;
    const m = minuteOf(idx);
    return state.bookings.some((b) => b.room_id === c.room.id && b.date === c.date && b.start_min < m + S().slot_min && b.end_min > m);
  };
  // 從起點往目標延伸，遇到已預約或已過去的時段就停
  const extend = (c, from, target) => {
    const dir = target >= from ? 1 : -1;
    let last = from;
    for (let i = from + dir; dir > 0 ? i <= target : i >= target; i += dir) {
      if (blocked(c, i)) break;
      last = i;
    }
    return last;
  };
  const drawSel = () => {
    $$('.sel', wrap).forEach((x) => x.remove());
    if (!calDrag) return;
    const a = Math.min(calDrag.a, calDrag.b), b = Math.max(calDrag.a, calDrag.b);
    const el = document.createElement('div');
    el.className = 'sel';
    el.style.top = `${a * 26}px`;
    el.style.height = `${(b - a + 1) * 26}px`;
    el.textContent = `${hm(minuteOf(a))}–${hm(minuteOf(b + 1))}・${fmtH((b - a + 1) * S().slot_min / 60)} 小時`;
    calDrag.colEl.append(el);
  };

  wrap.addEventListener('pointerdown', (e) => {
    if (e.button > 0 || e.target.closest('.bk')) return;
    const colEl = e.target.closest('.col');
    if (!colEl) return;
    const c = state.cols[Number(colEl.dataset.i)];
    const idx = slotAt(colEl, e.clientY);
    calDrag = { colEl, c, a: idx, b: idx, touch: e.pointerType === 'touch', x: e.clientX, y: e.clientY, moved: false };
    if (!calDrag.touch) {
      if (blocked(c, idx)) { calDrag = null; if (slotPast(c.date, idx)) toast('這個時段已經過去了', true); return; }
      colEl.setPointerCapture(e.pointerId);
      e.preventDefault();
      drawSel();
    }
  });
  wrap.addEventListener('pointermove', (e) => {
    if (!calDrag) return;
    if (calDrag.touch) {
      if (Math.hypot(e.clientX - calDrag.x, e.clientY - calDrag.y) > 8) calDrag = null; // 在捲動畫面
      return;
    }
    const idx = slotAt(calDrag.colEl, e.clientY);
    if (idx !== calDrag.a) calDrag.moved = true;
    calDrag.b = extend(calDrag.c, calDrag.a, idx);
    drawSel();
  });
  const finish = () => {
    if (!calDrag) return;
    const d = calDrag;
    calDrag = null;
    drawSel();
    if (d.touch && blocked(d.c, d.a)) {
      if (slotPast(d.c.date, d.a)) toast('這個時段已經過去了', true);
      return;
    }
    let a = Math.min(d.a, d.b), b = Math.max(d.a, d.b);
    if (!d.moved) b = extend(d.c, a, a + 60 / S().slot_min - 1); // 點一下：預設 1 小時
    openCreate({ date: d.c.date, roomId: d.c.room?.id, start: minuteOf(a), end: minuteOf(b + 1) });
  };
  wrap.addEventListener('pointerup', finish);
  wrap.addEventListener('pointercancel', () => { calDrag = null; drawSel(); });
  wrap.addEventListener('click', (e) => {
    const bk = e.target.closest('.bk');
    if (bk) openDetail(Number(bk.dataset.id));
  });
}

function roomFree(roomId, date, s, e, ignoreId) {
  return !state.bookings.some((b) => b.id !== ignoreId && b.room_id === roomId && b.date === date && b.start_min < e && b.end_min > s);
}

function openCreate({ date, roomId, start, end }) {
  const S = state.settings, admin = isAdmin();
  const open = S.open_hour * 60, close = S.close_hour * 60, slot = S.slot_min;
  const opts = (from, to, sel) => {
    let h = '';
    for (let m = from; m <= to; m += slot) h += `<option value="${m}" ${m === sel ? 'selected' : ''}>${hm(m)}</option>`;
    return h;
  };
  const month = date.slice(0, 7);
  const m = modal({
    title: '新增預約',
    body: `
      <div class="field"><label>日期</label><input value="${esc(fmtDateY(parseYmd(date)))}" disabled></div>
      <div class="row2">
        <div class="field"><label for="f-start">開始</label><select id="f-start">${opts(open, close - slot, start)}</select></div>
        <div class="field"><label for="f-end">結束</label><select id="f-end">${opts(open + slot, close, end)}</select></div>
      </div>
      <div class="field"><label for="f-room">會議室</label><select id="f-room"></select></div>
      ${admin ? `<div class="field"><label for="f-team">預約團隊</label><select id="f-team"><option value="">請選擇團隊</option>
        ${state.teams.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select></div>` : ''}
      <div class="field"><label for="f-title">用途（選填）</label><input id="f-title" maxlength="60" placeholder="例如：團隊週會、客戶訪談"></div>
      <div id="f-sum" class="notice"></div>
      <div class="error-msg" id="f-err"></div>`,
    foot: '<button class="btn" data-a="cancel">取消</button><button class="btn primary" data-a="ok">確認預約</button>',
  });
  const startEl = m.$('#f-start'), endEl = m.$('#f-end'), roomEl = m.$('#f-room'), okBtn = m.$('[data-a=ok]');
  let selectedRoom = roomId;

  const update = async () => {
    let s = Number(startEl.value), e = Number(endEl.value);
    if (e <= s) { e = Math.min(close, s + 60); endEl.value = e; }
    // 會議室清單：被佔用的時段不能選
    const rooms = state.rooms.map((r) => ({ r, free: roomFree(r.id, date, s, e) }));
    if (!rooms.find((x) => x.r.id === selectedRoom && x.free)) selectedRoom = rooms.find((x) => x.free)?.r.id;
    roomEl.innerHTML = rooms.map(({ r, free }) => `<option value="${r.id}" ${r.id === selectedRoom ? 'selected' : ''} ${free ? '' : 'disabled'}>
      ${esc(r.name)}${r.capacity ? `（${r.capacity} 人）` : ''}${free ? '' : '－這段時間已被預約'}</option>`).join('');
    const hours = (e - s) / 60;
    const sum = m.$('#f-sum');
    if (!selectedRoom) {
      sum.className = 'notice warn';
      sum.textContent = '這段時間所有會議室都被預約了，請換個時間。';
      okBtn.disabled = true;
      return;
    }
    okBtn.disabled = false;
    if (admin) {
      const tid = m.$('#f-team').value;
      if (!tid) { sum.className = 'notice'; sum.textContent = `本次使用 ${fmtH(hours)} 小時（扣 ${fmtH(hours)} 點）`; return; }
      const q = await rpc('get_quota', { p_month: month, p_user_id: tid });
      const left = q.remaining - hours;
      sum.className = left < 0 ? 'notice warn' : 'notice';
      sum.textContent = `本次使用 ${fmtH(hours)} 小時。該團隊 ${monthLabel(month)} 剩餘 ${fmtH(q.remaining)} 小時` +
        (left < 0 ? '，額度不足（管理者仍可代為預約）' : `，預約後剩 ${fmtH(left)} 小時`);
      return;
    }
    const q = await getQuota(month);
    const left = q.remaining - hours;
    if (left < 0) {
      sum.className = 'notice warn';
      sum.textContent = `額度不足：本次需要 ${fmtH(hours)} 小時，${monthLabel(month)}只剩 ${fmtH(q.remaining)} 小時。`;
      okBtn.disabled = true;
    } else {
      sum.className = 'notice';
      sum.innerHTML = `本次使用 <b>${fmtH(hours)}</b> 小時（扣 ${fmtH(hours)} 點），預約後${q.month === curMonth() ? '本月' : monthLabel(month)}剩餘 <b>${fmtH(left)}</b> 小時`;
    }
  };
  startEl.onchange = update;
  endEl.onchange = update;
  roomEl.onchange = () => { selectedRoom = Number(roomEl.value); };
  if (admin) m.$('#f-team').onchange = update;
  update();

  m.$('[data-a=cancel]').onclick = m.close;
  okBtn.onclick = async () => {
    okBtn.disabled = true;
    try {
      await rpc('create_booking', {
        p_room_id: Number(roomEl.value), p_date: date, p_start: Number(startEl.value), p_end: Number(endEl.value),
        p_title: m.$('#f-title').value, p_user_id: admin ? (m.$('#f-team').value || null) : null,
      });
      m.close();
      toast('預約成功');
      state.quotaCache = {};
      loadCal(false, true);
    } catch (err) {
      m.$('#f-err').textContent = err.message;
      okBtn.disabled = false;
      if (/已經有人預約/.test(err.message)) loadCal(false, true); // 重新抓最新狀態
    }
  };
}

function bookingInfoHtml(b) {
  return `<dl class="info-list">
    <dt>會議室</dt><dd><span class="dot" style="background:${b.room_color}"></span>${esc(b.room_name)}</dd>
    <dt>日期</dt><dd>${fmtDateY(parseYmd(b.date))}</dd>
    <dt>時間</dt><dd>${hm(b.start_min)} – ${hm(b.end_min)}</dd>
    <dt>時數</dt><dd>${fmtH(b.hours)} 小時（${fmtH(b.hours)} 點）</dd>
    <dt>團隊</dt><dd>${esc(b.team_name)}${b.mine ? ' <span class="badge">我的預約</span>' : ''}</dd>
    ${b.title ? `<dt>用途</dt><dd>${esc(b.title)}</dd>` : ''}
  </dl>`;
}
async function cancelBooking(b) {
  const ok = await confirmBox(`確定要取消 <b>${fmtDate(parseYmd(b.date))} ${hm(b.start_min)}–${hm(b.end_min)}</b> 在 <b>${esc(b.room_name)}</b> 的預約嗎？<br>
    ${isAdmin() ? `會退回 ${esc(b.team_name)} ${fmtH(b.hours)} 小時額度。` : `取消後會退回 ${fmtH(b.hours)} 小時額度。`}`, '取消預約');
  if (!ok) return false;
  try {
    await rpc('cancel_booking', { p_id: b.id });
    toast('已取消預約，額度已退回');
    state.quotaCache = {};
    return true;
  } catch (err) { toast(err.message, true); return false; }
}
function openDetail(id) {
  const b = state.bookings.find((x) => x.id === id);
  if (!b) return;
  const m = modal({
    title: '預約內容',
    body: bookingInfoHtml(b) + (b.mine && !b.can_cancel ? '<p class="muted" style="font-size:12px">已開始或已結束的預約無法取消。</p>' : ''),
    foot: `${b.can_cancel ? '<button class="btn danger" data-a="del">取消預約</button>' : ''}<button class="btn primary" data-a="ok">關閉</button>`,
  });
  m.$('[data-a=ok]').onclick = m.close;
  const del = m.$('[data-a=del]');
  if (del) del.onclick = async () => { if (await cancelBooking(b)) { m.close(); loadCal(false, true); } };
}

// ---------- 我的預約 ----------
async function pageMy(main) {
  const [q, data] = await Promise.all([getQuota(curMonth()), rpc('my_bookings')]);
  const table = (list, canAct) => list.length ? `<div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>日期</th><th>時間</th><th>會議室</th><th class="num">時數</th><th>用途</th>${canAct ? '<th></th>' : ''}</tr></thead>
      <tbody>${list.map((b) => `<tr>
        <td>${fmtDateY(parseYmd(b.date))}</td><td>${hm(b.start_min)}–${hm(b.end_min)}</td>
        <td><span class="dot" style="background:${b.room_color}"></span>${esc(b.room_name)}</td>
        <td class="num">${fmtH(b.hours)}</td><td>${esc(b.title) || '<span class="muted">—</span>'}</td>
        ${canAct ? `<td style="text-align:right">${b.can_cancel ? `<button class="btn small danger" data-cancel="${b.id}">取消</button>` : '<span class="muted" style="font-size:12px">進行中</span>'}</td>` : ''}
      </tr>`).join('')}</tbody></table></div>` : '<div class="card empty">目前沒有預約</div>';
  main.innerHTML = `
    <div class="page-head"><h1>我的預約</h1><a class="btn primary" href="#/calendar">＋ 預約會議室</a></div>
    ${quotaCardHtml(q)}
    <h2>即將到來</h2>${table(data.upcoming, true)}
    <h2 style="margin-top:28px">過去的預約</h2>${table(data.past, false)}`;
  $$('[data-cancel]', main).forEach((btn) => {
    btn.onclick = async () => {
      const b = data.upcoming.find((x) => x.id === Number(btn.dataset.cancel));
      if (await cancelBooking(b)) route();
    };
  });
}

// ---------- 帳號資訊（一般使用者，唯讀）----------
async function pageAccount(main) {
  const me = state.me;
  main.innerHTML = `
    <div class="page-head"><h1>帳號資訊</h1></div>
    <div class="card" style="max-width:520px">
      <div class="field"><label>團隊／公司名稱</label><input value="${esc(me.name)}" disabled></div>
      <div class="field"><label>登入 Email</label><input value="${esc(me.email)}" disabled></div>
      <div class="field"><label>每月額度</label><input value="${fmtH(me.monthly_quota)} 小時" disabled></div>
      <div class="notice" style="margin:4px 0 0">帳號、Email、密碼和額度都由創力坊管理員設定。如需修改，請聯繫管理員。</div>
    </div>`;
}

// ---------- 管理者：團隊帳號 ----------
async function pageTeams(main) {
  main.innerHTML = `
    <div class="page-head"><h1>團隊帳號</h1>
      <div class="btn-row"><button class="btn" id="t-import">批次匯入</button><button class="btn primary" id="t-add">＋ 新增團隊</button></div></div>
    <div class="notice">一家公司／團隊一個帳號。Email 和密碼由管理者設定，團隊不能自行修改。每年換團隊時，可以直接編輯帳號資料，或刪除後重新匯入。</div>
    <div id="t-list"><div class="empty">載入中…</div></div>`;
  const load = async () => {
    const teams = await rpc('admin_list_teams');
    $('#t-list').innerHTML = teams.length ? `<div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>團隊名稱</th><th>登入 Email</th><th class="num">每月額度</th><th style="min-width:150px">本月已用</th><th>狀態</th><th></th></tr></thead>
      <tbody>${teams.map((t) => {
        const pct = t.monthly_quota ? Math.min(100, (t.usage.used / t.monthly_quota) * 100) : 0;
        return `<tr>
          <td><b>${esc(t.name)}</b>${t.note ? `<div class="muted" style="font-size:12px">${esc(t.note)}</div>` : ''}</td>
          <td>${esc(t.email)}</td>
          <td class="num">${fmtH(t.monthly_quota)} 小時</td>
          <td><div class="bar ${pct >= 100 ? 'full' : pct >= 80 ? 'warn' : ''}"><span style="width:${pct}%"></span></div>
            <div style="font-size:12px;margin-top:4px">${fmtH(t.usage.used)} / ${fmtH(t.monthly_quota)} 小時</div></td>
          <td>${t.active ? '<span class="badge">啟用</span>' : '<span class="badge off">停用</span>'}</td>
          <td style="text-align:right;white-space:nowrap">
            <button class="btn small" data-edit="${t.id}">編輯</button>
            <button class="btn small" data-pw="${t.id}">重設密碼</button>
            <button class="btn small danger" data-del="${t.id}">刪除</button></td>
        </tr>`;
      }).join('')}</tbody></table></div>` : '<div class="card empty">還沒有團隊帳號，點右上角「新增團隊」或「批次匯入」。</div>';
    const find = (id) => teams.find((t) => t.id === id);
    $$('[data-edit]', main).forEach((b) => { b.onclick = () => teamModal(find(b.dataset.edit), load); });
    $$('[data-pw]', main).forEach((b) => { b.onclick = () => resetPwModal(find(b.dataset.pw)); });
    $$('[data-del]', main).forEach((b) => {
      b.onclick = async () => {
        const t = find(b.dataset.del);
        const ok = await confirmBox(`確定要刪除 <b>${esc(t.name)}</b>？<br>刪除後這個帳號無法登入，今天以後的預約會一起取消；過去的預約紀錄會保留。`, '刪除');
        if (!ok) return;
        try { const r = await rpc('admin_delete_team', { p_id: t.id }); toast(`已刪除${r.cancelled ? `，並取消 ${r.cancelled} 筆預約` : ''}`); load(); } catch (e) { toast(e.message, true); }
      };
    });
  };
  $('#t-add').onclick = () => teamModal(null, load);
  $('#t-import').onclick = () => importModal(load);
  await load();
}

function teamModal(t, done) {
  const creating = !t;
  const m = modal({
    title: creating ? '新增團隊' : '編輯團隊',
    body: `
      <div class="field"><label>團隊／公司名稱</label><input id="tm-name" maxlength="60" value="${esc(t?.name || '')}"></div>
      <div class="field"><label>登入 Email</label><input id="tm-email" type="email" value="${esc(t?.email || '')}"></div>
      ${creating ? `<div class="field"><label>密碼</label>
        <div style="display:flex;gap:8px"><input id="tm-pw" value="${genPassword()}"><button class="btn" type="button" id="tm-gen">重新產生</button></div>
        <span class="help">至少 6 個字元。團隊不能自行修改密碼。</span></div>` : ''}
      <div class="row2">
        <div class="field"><label>每月額度（小時）</label><input id="tm-quota" type="number" min="0" max="999" step="0.5" value="${t ? t.monthly_quota : state.settings.default_quota}"></div>
        ${creating ? '' : `<div class="field"><label>狀態</label><select id="tm-active"><option value="1" ${t.active ? 'selected' : ''}>啟用</option><option value="0" ${t.active ? '' : 'selected'}>停用（無法登入）</option></select></div>`}
      </div>
      <div class="field"><label>備註（選填，只有管理者看得到）</label><input id="tm-note" maxlength="200" value="${esc(t?.note || '')}"></div>
      <div class="error-msg" id="tm-err"></div>`,
    foot: '<button class="btn" data-a="cancel">取消</button><button class="btn primary" data-a="ok">儲存</button>',
  });
  if (creating) m.$('#tm-gen').onclick = () => { m.$('#tm-pw').value = genPassword(); };
  m.$('[data-a=cancel]').onclick = m.close;
  m.$('[data-a=ok]').onclick = async () => {
    const payload = {
      name: m.$('#tm-name').value, email: m.$('#tm-email').value,
      monthly_quota: Number(m.$('#tm-quota').value), note: m.$('#tm-note').value,
    };
    try {
      if (creating) {
        payload.password = m.$('#tm-pw').value;
        await rpc('admin_create_team', { p_name: payload.name, p_email: payload.email, p_password: payload.password, p_quota: payload.monthly_quota, p_note: payload.note });
        m.close();
        credentialsBox('已建立團隊帳號', payload.name.trim(), payload.email.trim().toLowerCase(), payload.password);
      } else {
        payload.active = m.$('#tm-active').value === '1';
        await rpc('admin_update_team', { p_id: t.id, p_name: payload.name, p_email: payload.email, p_quota: payload.monthly_quota, p_active: payload.active, p_note: payload.note });
        m.close();
        toast('已儲存');
      }
      done();
    } catch (e) { m.$('#tm-err').textContent = e.message; }
  };
}

function resetPwModal(t) {
  const m = modal({
    title: `重設密碼：${t.name}`,
    body: `<div class="field"><label>新密碼</label>
        <div style="display:flex;gap:8px"><input id="rp-pw" value="${genPassword()}"><button class="btn" type="button" id="rp-gen">重新產生</button></div>
        <span class="help">儲存後，這個團隊目前的登入會被登出，需要用新密碼重新登入。</span></div>
      <div class="error-msg" id="rp-err"></div>`,
    foot: '<button class="btn" data-a="cancel">取消</button><button class="btn primary" data-a="ok">設定新密碼</button>',
  });
  m.$('#rp-gen').onclick = () => { m.$('#rp-pw').value = genPassword(); };
  m.$('[data-a=cancel]').onclick = m.close;
  m.$('[data-a=ok]').onclick = async () => {
    const pw = m.$('#rp-pw').value;
    try {
      await rpc('admin_set_password', { p_id: t.id, p_password: pw });
      m.close();
      credentialsBox('已重設密碼', t.name, t.email, pw);
    } catch (e) { m.$('#rp-err').textContent = e.message; }
  };
}

function importModal(done) {
  const m = modal({
    title: '批次匯入團隊',
    wide: true,
    body: `<p style="margin:0 0 10px;line-height:1.6">每行一個團隊，欄位用逗號分隔（可以直接從 Excel 複製貼上）：<br>
        <code>團隊名稱, Email, 密碼, 每月額度</code>　<span class="muted">額度可省略，預設 ${fmtH(state.settings.default_quota)} 小時</span></p>
      <div class="field"><textarea id="im-text" rows="10" placeholder="範例：&#10;星辰科技, team01@example.com, Abc12345, 10&#10;綠光生技, team02@example.com, Xyz98765"></textarea></div>
      <div id="im-result"></div>`,
    foot: '<button class="btn" data-a="cancel">關閉</button><button class="btn primary" data-a="ok">開始匯入</button>',
  });
  m.$('[data-a=cancel]').onclick = m.close;
  m.$('[data-a=ok]').onclick = async () => {
    try {
      const { results } = await rpc('admin_import_teams', { p_text: m.$('#im-text').value });
      const okN = results.filter((r) => r.ok).length;
      const fails = results.filter((r) => !r.ok);
      m.$('#im-result').innerHTML = `<div class="notice ${fails.length ? 'warn' : ''}">成功匯入 ${okN} 筆${fails.length ? `，${fails.length} 筆失敗：` : '。'}
        ${fails.map((f) => `<div style="margin-top:4px">第 ${f.line} 行「${esc(f.text)}」：${esc(f.error)}</div>`).join('')}</div>`;
      if (okN) { m.$('#im-text').value = ''; done(); }
    } catch (e) { m.$('#im-result').innerHTML = `<div class="notice warn">${esc(e.message)}</div>`; }
  };
}

// ---------- 管理者：會議室 ----------
async function pageRooms(main) {
  main.innerHTML = `
    <div class="page-head"><h1>會議室</h1><button class="btn primary" id="r-add">＋ 新增會議室</button></div>
    <div id="r-list"><div class="empty">載入中…</div></div>`;
  const load = async () => {
    const rooms = await rpc('list_rooms', { p_all: true });
    $('#r-list').innerHTML = rooms.length ? `<div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>會議室</th><th class="num">容納人數</th><th>說明</th><th class="num">排序</th><th>狀態</th><th></th></tr></thead>
      <tbody>${rooms.map((r) => `<tr>
        <td><span class="dot" style="background:${r.color}"></span><b>${esc(r.name)}</b></td>
        <td class="num">${r.capacity || '—'}</td><td>${esc(r.note) || '<span class="muted">—</span>'}</td>
        <td class="num">${r.sort_order}</td>
        <td>${r.active ? '<span class="badge">開放預約</span>' : '<span class="badge off">停用</span>'}</td>
        <td style="text-align:right;white-space:nowrap"><button class="btn small" data-edit="${r.id}">編輯</button>
          <button class="btn small danger" data-del="${r.id}">刪除</button></td></tr>`).join('')}</tbody></table></div>`
      : '<div class="card empty">還沒有會議室，點右上角新增。</div>';
    $$('[data-edit]', main).forEach((b) => { b.onclick = () => roomModal(rooms.find((r) => r.id === Number(b.dataset.edit)), load, rooms); });
    $$('[data-del]', main).forEach((b) => {
      b.onclick = async () => {
        const r = rooms.find((x) => x.id === Number(b.dataset.del));
        if (!(await confirmBox(`確定要刪除 <b>${esc(r.name)}</b>？`, '刪除'))) return;
        try { await rpc('admin_delete_room', { p_id: r.id }); toast('已刪除'); load(); } catch (e) { toast(e.message, true); }
      };
    });
    $('#r-add').onclick = () => roomModal(null, load, rooms);
  };
  await load();
}

function roomModal(r, done, rooms) {
  const used = new Set(rooms.map((x) => x.color));
  let color = r?.color || PALETTE.find((c) => !used.has(c)) || PALETTE[0];
  const m = modal({
    title: r ? '編輯會議室' : '新增會議室',
    body: `
      <div class="field"><label>名稱</label><input id="rm-name" maxlength="40" value="${esc(r?.name || '')}"></div>
      <div class="field"><label>日曆顏色</label><div class="swatches" id="rm-colors">
        ${PALETTE.map((c) => `<button type="button" data-c="${c}" style="background:${c}" class="${c === color ? 'on' : ''}" aria-label="${c}"></button>`).join('')}</div></div>
      <div class="row2">
        <div class="field"><label>容納人數</label><input id="rm-cap" type="number" min="0" max="999" value="${r?.capacity ?? ''}"></div>
        <div class="field"><label>排序（數字小的在前）</label><input id="rm-sort" type="number" value="${r?.sort_order ?? rooms.length + 1}"></div>
      </div>
      <div class="field"><label>說明（選填，例如：有投影機、白板）</label><input id="rm-note" maxlength="100" value="${esc(r?.note || '')}"></div>
      <div class="field"><label>狀態</label><select id="rm-active"><option value="1">開放預約</option><option value="0" ${r && !r.active ? 'selected' : ''}>停用（不顯示在日曆）</option></select></div>
      <div class="error-msg" id="rm-err"></div>`,
    foot: '<button class="btn" data-a="cancel">取消</button><button class="btn primary" data-a="ok">儲存</button>',
  });
  $$('#rm-colors button', m.el).forEach((b) => {
    b.onclick = () => { color = b.dataset.c; $$('#rm-colors button', m.el).forEach((x) => x.classList.toggle('on', x === b)); };
  });
  m.$('[data-a=cancel]').onclick = m.close;
  m.$('[data-a=ok]').onclick = async () => {
    const payload = {
      name: m.$('#rm-name').value, color, capacity: Number(m.$('#rm-cap').value || 0),
      sort_order: Number(m.$('#rm-sort').value || 0), note: m.$('#rm-note').value, active: m.$('#rm-active').value === '1',
    };
    try {
      await rpc('admin_save_room', { p_id: r ? r.id : null, p_name: payload.name, p_color: payload.color, p_capacity: payload.capacity,
        p_note: payload.note, p_active: payload.active, p_sort_order: payload.sort_order });
      m.close(); toast('已儲存'); done();
    } catch (e) { m.$('#rm-err').textContent = e.message; }
  };
}

// ---------- 管理者：用量報表 ----------
async function pageReport(main) {
  main.innerHTML = `
    <div class="page-head"><h1>用量報表</h1>
      <div class="btn-row"><input type="month" class="date-jump" id="rp-month" value="${curMonth()}">
        <button class="btn" id="rp-csv">下載用量 CSV</button><button class="btn" id="rp-csv2">下載預約明細 CSV</button></div></div>
    <div id="rp-body"><div class="empty">載入中…</div></div>`;
  const load = async () => {
    const month = $('#rp-month').value || curMonth();
    const rows = await rpc('admin_report', { p_month: month });
    $('#rp-csv').onclick = () => downloadCsv(`usage-${month}.csv`,
      [['團隊名稱', 'Email', '狀態', '每月額度(小時)', '已用(小時)', '剩餘(小時)', '預約次數'],
       ...rows.map((r) => [r.name, r.email, r.active ? '啟用' : '停用', r.quota, r.used, r.remaining, r.count])]);
    $('#rp-csv2').onclick = async () => {
      const list = await rpc('admin_month_bookings', { p_month: month });
      downloadCsv(`bookings-${month}.csv`, [['日期', '開始', '結束', '時數', '會議室', '團隊', '用途'],
        ...list.map((b) => [b.date, hm(b.start_min), hm(b.end_min), b.hours, b.room_name, b.team_name, b.title])]);
    };
    const sum = rows.reduce((a, r) => ({ q: a.q + r.quota, u: a.u + r.used, c: a.c + r.count }), { q: 0, u: 0, c: 0 });
    $('#rp-body').innerHTML = rows.length ? `<div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>團隊</th><th style="min-width:160px">使用率</th><th class="num">已用（小時）</th><th class="num">額度</th><th class="num">剩餘</th><th class="num">預約次數</th></tr></thead>
      <tbody>${rows.map((r) => {
        const pct = r.quota ? Math.min(100, (r.used / r.quota) * 100) : 0;
        return `<tr><td><b>${esc(r.name)}</b>${r.active ? '' : ' <span class="badge off">停用</span>'}<div class="muted" style="font-size:12px">${esc(r.email)}</div></td>
          <td><div class="bar ${pct >= 100 ? 'full' : pct >= 80 ? 'warn' : ''}"><span style="width:${pct}%"></span></div></td>
          <td class="num">${fmtH(r.used)}</td><td class="num">${fmtH(r.quota)}</td><td class="num">${fmtH(r.remaining)}</td><td class="num">${r.count}</td></tr>`;
      }).join('')}
      <tr><td><b>合計</b></td><td></td><td class="num"><b>${fmtH(sum.u)}</b></td><td class="num"><b>${fmtH(sum.q)}</b></td><td></td><td class="num"><b>${sum.c}</b></td></tr>
      </tbody></table></div>
      <p class="muted" style="font-size:12px">已用時數包含該月份已預約但還沒到的時段；取消的預約不計算。</p>`
      : '<div class="card empty">還沒有團隊帳號</div>';
  };
  $('#rp-month').onchange = load;
  await load();
}

// ---------- 管理者：系統設定 ----------
async function pageSettings(main) {
  const s = (await rpc('me')).settings;
  const hourOpts = (from, to, sel) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
    .map((h) => `<option value="${h}" ${h === sel ? 'selected' : ''}>${pad(h)}:00</option>`).join('');
  main.innerHTML = `
    <div class="page-head"><h1>系統設定</h1></div>
    <div class="card" style="max-width:560px;margin-bottom:20px">
      <h2>預約規則</h2>
      <div class="field"><label>網站名稱</label><input id="s-site" maxlength="40" value="${esc(s.site_name)}"></div>
      <div class="row2">
        <div class="field"><label>開放時間（起）</label><select id="s-open">${hourOpts(0, 23, s.open_hour)}</select></div>
        <div class="field"><label>開放時間（迄）</label><select id="s-close">${hourOpts(1, 24, s.close_hour)}</select></div>
      </div>
      <div class="row2">
        <div class="field"><label>預約最小單位</label><select id="s-slot">
          <option value="30" ${s.slot_min === 30 ? 'selected' : ''}>30 分鐘（扣 0.5 點）</option>
          <option value="60" ${s.slot_min === 60 ? 'selected' : ''}>1 小時（扣 1 點）</option></select></div>
        <div class="field"><label>最多可提前幾天預約</label><input id="s-adv" type="number" min="1" max="365" value="${s.max_advance_days}"></div>
      </div>
      <div class="field"><label>新團隊預設每月額度（小時）</label><input id="s-quota" type="number" min="0" max="999" step="0.5" value="${s.default_quota}">
        <span class="help">只影響之後新增的團隊；已有團隊的額度請到「團隊帳號」修改。</span></div>
      <div class="error-msg" id="s-err"></div>
      <button class="btn primary" id="s-save">儲存設定</button>
    </div>
    <div class="card" style="max-width:560px">
      <h2>修改管理者密碼</h2>
      <div class="field"><label>目前密碼</label><input id="p-cur" type="password" autocomplete="current-password"></div>
      <div class="row2">
        <div class="field"><label>新密碼</label><input id="p-new" type="password" autocomplete="new-password"></div>
        <div class="field"><label>再輸入一次</label><input id="p-new2" type="password" autocomplete="new-password"></div>
      </div>
      <div class="error-msg" id="p-err"></div>
      <button class="btn primary" id="p-save">更新密碼</button>
    </div>`;
  $('#s-save').onclick = async () => {
    try {
      state.settings = await rpc('admin_save_settings', {
        p_site_name: $('#s-site').value, p_open_hour: Number($('#s-open').value), p_close_hour: Number($('#s-close').value),
        p_slot_min: Number($('#s-slot').value), p_max_advance_days: Number($('#s-adv').value), p_default_quota: Number($('#s-quota').value),
      });
      $('#s-err').textContent = '';
      toast('設定已儲存');
      renderShell();
      route();
    } catch (e) { $('#s-err').textContent = e.message; }
  };
  $('#p-save').onclick = async () => {
    if ($('#p-new').value !== $('#p-new2').value) { $('#p-err').textContent = '兩次輸入的新密碼不一樣'; return; }
    try {
      if ($('#p-new').value.length < 6) throw new Error('新密碼至少 6 個字元');
      const check = await sb.auth.signInWithPassword({ email: state.me.email, password: $('#p-cur').value });
      if (check.error) throw new Error('目前密碼不正確');
      const { error } = await sb.auth.updateUser({ password: $('#p-new').value });
      if (error) throw new Error(friendlyError(error.message));
      $('#p-err').textContent = '';
      ['#p-cur', '#p-new', '#p-new2'].forEach((s2) => { $(s2).value = ''; });
      toast('密碼已更新');
    } catch (e) { $('#p-err').textContent = e.message; }
  };
}

// ---------- 啟動 ----------
(async function boot() {
  try {
    if (!CFG.SUPABASE_URL || /請填入/.test(CFG.SUPABASE_URL)) {
      $('#app').innerHTML = '<div class="login-page"><div class="card login-card"><h2>尚未設定</h2><p style="line-height:1.7">請打開 <code>config.js</code>，填入 Supabase 的 Project URL 和 anon key。</p></div></div>';
      return;
    }
    const { data: { session } } = await sb.auth.getSession();
    if (!session) throw new Error('未登入');
    const r = await rpc('me');
    state.me = r.user;
    state.settings = r.settings;
    renderShell();
    route();
  } catch {
    renderLogin();
  }
})();
