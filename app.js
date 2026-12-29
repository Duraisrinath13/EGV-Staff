'use strict';
const C = Calc, $ = s => document.querySelector(s), app = $('#app'), dlg = $('#dlg');
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const rs = n => '₹' + (+n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const today = () => C.ymd(new Date());
const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), b => b.toString(16).padStart(2, '0')).join('');
const dObj = d => new Date(+d.slice(0, 4), +d.slice(5, 7) - 1, +(d.slice(8, 10) || 1));
const fDay = d => dObj(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
const fMonth = m => dObj(m).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
const STAT = { P: 'Present', H: 'Half-day', L: 'Leave', A: 'Absent', W: 'Week-off' };
const BTN = { P: 'Present', H: 'Half', L: 'Leave', A: 'Absent', W: 'Off' };
const SHOP = 'Erode Ganapathy Vilas';
let toastT; const toast = t => { const e = $('#toast'); e.textContent = t; e.className = 'on'; clearTimeout(toastT); toastT = setTimeout(() => e.className = '', 3200); };

/* ---------- Storage: everything on the phone is encrypted with the PIN ---------- */
const BOX = 'egvstaff.box', ROUNDS = 310000;
const fresh = () => ({ recs: {}, dirty: {}, rev: 0, cfg: { url: '', key: '' }, months: {}, skew: 0, last: 0 });
let db = null, st = null, pinKey = null, salt = null, sample = false, chain = Promise.resolve();
const b64 = a => { let s = ''; a.forEach(b => s += String.fromCharCode(b)); return btoa(s); };
const un64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function makeKey(pin, sa) {
  const raw = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: sa, iterations: ROUNDS }, raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
function save() {
  if (sample) return Promise.resolve();
  return chain = chain.then(async () => {
    if (!db || !pinKey) return;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, pinKey, new TextEncoder().encode(JSON.stringify(db)));
    localStorage.setItem(BOX, JSON.stringify({ s: b64(salt), i: b64(iv), c: b64(new Uint8Array(ct)) }));
  }).catch(() => toast('Could not save on this phone. Storage may be full.'));
}
async function open_(pin) {
  const b = JSON.parse(localStorage.getItem(BOX)), sa = un64(b.s), k = await makeKey(pin, sa);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: un64(b.i) }, k, un64(b.c));
  db = Object.assign(fresh(), JSON.parse(new TextDecoder().decode(pt))); pinKey = k; salt = sa;
}
/* One change = one record. The newest edit wins when two phones differ. */
function put(k, v) { putMany([[k, v]]); }
function putMany(list) {
  list.forEach(x => put1(x[0], x[1]));
  st = C.shape(db.recs); save(); soon();
}
function put1(k, v) {
  const old = db.recs[k], t = Math.max(Date.now() + db.skew, old ? old.t + 1 : 0);
  db.recs[k] = { v, t }; db.dirty[k] = t; touch(k);
}
function touch(k) {
  const p = k.split(':'); db.months[today().slice(0, 7)] = 1; // balances carry forward
  if (p[0] === 'att') db.months[p[1].slice(0, 7)] = 1;
  else if (p[0] === 'close') db.months[p[1]] = 1;
  else if (p[0] === 'adj') { const v = db.recs[k].v; if (v) db.months[v.month] = 1; }
  else { const m = today().slice(0, 7); db.months[m] = 1; db.months[C.addMonth(m, -1)] = 1; }
}

/* ---------- Google Sheet ---------- */
let syncing = false, syncErr = '', timer;
const soon = () => { paintSync(); clearTimeout(timer); timer = setTimeout(sync, 2500); };
async function call(cfg, body) {
  // text/plain avoids a CORS preflight, which Apps Script does not answer.
  const r = await fetch(cfg.url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(Object.assign({ key: cfg.key }, body)) });
  const j = await r.json(); if (!j.ok) throw new Error(j.error); return j;
}
const why = e => ({ 'wrong-key': 'The Sheet did not accept the key', busy: 'The Sheet is busy, trying again soon' })[e.message] ||
  (/^script:/.test(e.message) ? 'Sheet script error: ' + e.message.slice(8) : navigator.onLine ? 'Could not reach the Sheet. Check the URL and that access is set to Anyone' : 'No internet');
async function sync() {
  if (!db || sample || syncing || !db.cfg.url) return;
  const me = db; syncing = true; paintSync();
  try {
    for (let more = true; more && db === me;) {
      const ks = Object.keys(me.dirty).slice(0, 300), sent = {};
      const changes = ks.map(k => { sent[k] = me.recs[k].t; return { k, v: me.recs[k].v, t: me.recs[k].t }; });
      const j = await call(me.cfg, { action: 'sync', since: me.rev, changes });
      if (db !== me) { syncing = false; return; }
      me.skew = Math.abs(j.now - Date.now()) > 30000 ? j.now - Date.now() : 0;
      if (j.rev < me.rev) { me.rev = 0; Object.keys(me.recs).forEach(k => { me.dirty[k] = me.recs[k].t; touch(k); }); continue; } // a new or emptied Sheet: send everything
      ks.forEach(k => { if (me.dirty[k] === sent[k]) delete me.dirty[k]; });
      j.recs.forEach(r => { if (!me.dirty[r.k]) me.recs[r.k] = { v: r.v, t: r.t }; });
      me.rev = j.rev; more = Object.keys(me.dirty).length > 0;
    }
    st = C.shape(me.recs); me.last = Date.now(); syncErr = ''; await save();
    const ms = Object.keys(me.months).filter(m => C.month(st, m, today()).length).slice(0, 6);
    if (ms.length) { await call(me.cfg, { action: 'view', views: ms.map(m => ({ month: m, rows: sheetRows(m) })) }); ms.forEach(m => delete me.months[m]); await save(); }
  } catch (e) { syncErr = why(e); if (syncErr[0] !== 'S' || e.message === 'busy') { clearTimeout(timer); timer = setTimeout(sync, 60000); } }
  syncing = false;
  if (db === me) { if (!typing() && !dlg.open) draw(); paintSync(); if (Object.keys(me.dirty).length && !syncErr) soon(); }
}
const typing = () => { const a = document.activeElement; return a && a.matches('input,select') && a.type !== 'checkbox'; };
function paintSync() {
  const b = $('.sync'); if (!b || !db) return;
  const n = Object.keys(db.dirty).length;
  const [t, bad] = sample ? ['Sample only', 1] : !db.cfg.url ? ['Not backed up', 1] : syncing ? ['Saving…', 0] :
    syncErr ? [navigator.onLine ? 'Sheet problem' : 'No internet', 1] : n ? ['Saving…', 0] : ['Saved to Sheet ✓', 0];
  b.textContent = t; b.classList.toggle('bad', !!bad); b.title = syncErr;
}
/* Same page as the notebook: names down, dates across, wages in the boxes. */
const short = a => !a ? '' : a.s === 'P' || a.s === 'H' ? +a.w || 0 : { L: 'Leave', A: 'Ab', W: 'Off' }[a.s];
const PAYCOLS = [['Days worked', 'worked'], ['Half-days', 'H'], ['Leave', 'L'], ['Absent', 'A'], ['Week-off', 'W'], ['Wages', 'wages'], ['Paid leave', 'leavePay'], ['Paid week-off', 'offPay'], ['Bonus', 'bonus'], ['Paid', 'advance'], ['Unpaid from earlier', 'before'], ['To pay', 'due']];
function sheetRows(m) {
  const ds = C.dates(m), list = C.month(st, m, today());
  const rows = [['Name', ...ds.map(d => +d.slice(8)), ...PAYCOLS.map(c => c[0])]];
  list.forEach(({ s, p }) => rows.push([p.name || s.name, ...ds.map(d => short((st.att[d] || {})[s.id])), ...PAYCOLS.map(c => p[c[1]])]));
  rows.push(['Total', ...ds.map(d => C.dayTotal(st, d) || ''), ...PAYCOLS.map(c => C.money(list.reduce((n, x) => n + x.p[c[1]], 0)))]);
  return rows;
}

/* ---------- Lock and first run ---------- */
let fails = 0, waitTill = 0;
function gate() {
  const has = !!localStorage.getItem(BOX);
  app.innerHTML = `<div class="gate"><img src="icon-192.png" alt=""><h1>EGV Staff</h1>
    <p>${has ? 'Enter your PIN to open.' : 'Choose a 6-digit PIN for this phone. It locks the staff and pay details.'}</p>
    <form data-f="${has ? 'unlock' : 'first'}"><label>PIN<input class="pin" name="pin" type="password" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="off" required autofocus></label>
    ${has ? '' : '<label>PIN again<input class="pin" name="pin2" type="password" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="off" required></label>'}
    <div class="err" role="alert"></div><button class="main">${has ? 'Open' : 'Start'}</button></form>
    ${has ? '<button class="quiet" data-a="forgot">Forgot PIN</button>' : '<button data-a="sample">Try it with sample staff</button>'}</div>`;
}
let hiddenAt = 0;
async function lock() { if (sample || !db) return; await save(); db = st = pinKey = null; if (dlg.open) dlg.close(); $('#paper').innerHTML = ''; gate(); }
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (db && hiddenAt && Date.now() - hiddenAt > 5 * 60000) lock();
  else if (db) sync();
});
addEventListener('online', sync); addEventListener('offline', paintSync);

/* ---------- Screens ---------- */
let fill = false, tool = 'P', undo = [], rep = '', editing = '', tab = 'day', day = today(), mon = today().slice(0, 7);
const ICON = {
  day: 'M4 12l5 5L20 6', month: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4', pay: 'M7 4h11M7 9h11M7 4c8 0 8 9 0 9l8 7',
  report: 'M5 20V11M12 20V4M19 20v-6', staff: 'M12 11a4 4 0 100-8 4 4 0 000 8zM4 21c0-9 16-9 16 0'
};
const TABS = { day: 'Today', month: 'Month', pay: 'Pay', report: 'Reports', staff: 'Staff' };
function start() { st = C.shape(db.recs); day = today(); mon = day.slice(0, 7); tab = st.staff.length ? 'day' : 'staff'; draw(); sync(); }
function draw() {
  if (!db) return gate();
  const y = scrollY, sc = $('.scroll'), x = sc && sc.scrollLeft, sy = sc && sc.scrollTop;
  app.innerHTML = `<header class="top"><div class="bar"><b>EGV Staff</b><span class="right"><button class="sync" data-a="syncnow"></button><button class="gear" data-a="tab" data-t="more" ${tab === 'more' ? 'aria-current="page"' : ''}>Settings</button></span></div>
    </header><main>${VIEW[tab]()}</main>${fill && tab === 'month' ? tools() : ''}<nav class="tabs" ${fill && tab === 'month' ? 'hidden' : ''}>${Object.keys(TABS).map(t => `<button data-a="tab" data-t="${t}" ${t === tab ? 'aria-current="page"' : ''}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON[t]}"/></svg>${TABS[t]}</button>`).join('')}</nav>`;
  paintSync(); scrollTo(0, y); if ($('.scroll')) { $('.scroll').scrollLeft = x || 0; $('.scroll').scrollTop = sy || 0; }
}
const monthNav = () => `<div class="nav"><button data-a="mon" data-n="-1" aria-label="Previous month">‹</button><div class="now"><b>${fMonth(mon)}</b><span>${st.close[mon] ? 'Closed' : 'Open'}</span></div><button data-a="mon" data-n="1" aria-label="Next month">›</button></div>`;
const daySums = () => {
  const a = st.att[day] || {}, on = st.staff.filter(s => C.worksOn(s, day) || a[s.id]), n = f => on.filter(s => f(a[s.id])).length;
  return `<div><b>${n(x => x && (x.s === 'P' || x.s === 'H'))}</b>working</div><div><b>${n(x => x && 'LAW'.includes(x.s))}</b>away</div><div><b>${n(x => !x)}</b>not marked</div><div class="big"><b>${rs(C.dayTotal(st, day))}</b>total wages</div>`;
};
const VIEW = {
  day() {
    const a = st.att[day] || {}, shut = !!st.close[day.slice(0, 7)], future = day > today(), m = day.slice(0, 7);
    const on = st.staff.filter(s => C.worksOn(s, day) || a[s.id]);
    const left = on.filter(s => !a[s.id]).length;
    return `<div class="nav"><button data-a="day" data-n="-1" aria-label="Previous day">‹</button><div class="now"><b>${dObj(day).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' })}</b><span>${day === today() ? 'Today. ' : day === C.addDay(today(), -1) ? 'Yesterday. ' : ''}Tap to change date</span><input type="date" data-c="pick" value="${day}" aria-label="Pick a date"></div><button data-a="day" data-n="1" aria-label="Next day">›</button></div>
    <div class="sums" id="sums">${daySums()}</div>
    ${shut ? `<p class="note">${fMonth(m)} is closed, so nothing here can change. Reopen it from Pay.</p>` : future ? '<p class="note">This day has not come yet. You can only plan leave and week-offs.</p>' : ''}
    ${!on.length ? '<p class="note">No staff yet. Add them in the Staff tab.</p>' : ''}
    ${!shut && !future && left ? `<div class="acts"><button class="main" data-a="allp">Mark ${left === on.length ? 'everyone' : 'the other ' + left} present</button></div>` : ''}
    <div class="list">${on.map(s => {
      const r = a[s.id], w = r && (r.s === 'P' || r.s === 'H'), p = C.slip(st, s, m, today());
      const lv = !p ? '' : +s.allow || p.leaveLeft ? plural(p.leaveLeft, 'paid leave') + ' left' : p.L ? plural(p.L, 'leave') + ' this month' : '';
      return `<div class="person" data-id="${s.id}"><div class="hd"><div class="nm">${esc(s.name)}${lv ? `<small>${lv}</small>` : ''}</div>
        ${w && editing !== s.id && !(s.manual && !shut) ? `<button class="pay ${+r.w ? '' : 'need'}" data-a="wage" ${shut ? 'disabled' : ''} aria-label="Wage for ${esc(s.name)}, ${rs(r.w)}. Tap to change for this day">${rs(r.w)}</button>` : w ? `<label class="wage ${+r.w ? '' : 'need'}">₹<input data-c="wage" type="number" inputmode="numeric" min="0" step="any" value="${+r.w || ''}" placeholder="wage" aria-label="Wage for ${esc(s.name)}" ${shut ? 'disabled' : ''}></label>` : r ? `<span class="away">${STAT[r.s]}</span>` : '<span class="hint">not marked</span>'}</div>
        <div class="st">${Object.keys(STAT).map(k => `<button data-a="mark" data-s="${k}" aria-label="${STAT[k]}" aria-pressed="${!!r && r.s === k}" ${shut || (future && 'PHA'.includes(k)) ? 'disabled' : ''}>${BTN[k]}</button>`).join('')}</div></div>`;
    }).join('')}</div>`;
  },
  month() {
    if (fill && !st.close[mon]) return fillView(); fill = false;
    const ds = C.dates(mon), list = C.month(st, mon, today());
    const cell = r => !r ? '<td class="x">·</td>' : 'PH'.includes(r.s) && !+r.w ? '<td class="r">₹?</td>' : r.s === 'P' ? `<td>${+r.w || 0}</td>` : r.s === 'H' ? `<td class="h">½ ${+r.w || 0}</td>` : r.s === 'W' ? '<td class="o">Off</td>' : `<td class="r">${r.s === 'L' ? 'Leave' : 'Ab'}</td>`;
    return monthNav() + (list.length ? `${st.close[mon] || mon > today().slice(0, 7) ? '' : '<div class="acts" style="margin-top:0"><button class="main" data-a="fill">Fill the whole month</button></div>'}<div class="scroll" tabindex="0" aria-label="Month page"><table class="grid"><thead><tr><th>Name</th>${ds.map(d => `<th><button data-a="goto" data-d="${d}" aria-label="Open ${fDay(d)}">${+d.slice(8)}</button></th>`).join('')}<th>Total</th></tr></thead><tbody>
      ${list.map(({ s, p }) => `<tr><th>${esc(p.name)}</th>${ds.map(d => cell((st.att[d] || {})[s.id])).join('')}<td class="t">${p.wages.toLocaleString('en-IN')}</td></tr>`).join('')}
      <tr><th class="t">Total</th>${ds.map(d => `<td class="t">${C.dayTotal(st, d) || ''}</td>`).join('')}<td class="t">${C.money(list.reduce((n, x) => n + x.p.wages, 0)).toLocaleString('en-IN')}</td></tr></tbody></table></div>
      <p class="key">Tap a date to open that day. ½ = half-day, Ab = absent, dot = not marked.</p>
      <div class="acts"><button data-a="excel">Download Excel</button></div>` : '<p class="note">No staff in this month.</p>');
  },
  pay() {
    const list = C.month(st, mon, today()), sum = k => C.money(list.reduce((n, x) => n + x.p[k], 0)), shut = st.close[mon], un = shut ? 0 : sum('unmarked');
    return monthNav() + (!list.length ? '<p class="note">No staff in this month.</p>' : `
      <div class="total"><span>${dueWord()}</span><b>${rs(sum('due'))}</b><small>Earned ${rs(sum('earned'))} · Paid ${rs(sum('advance'))}${sum('before') ? ' · From earlier months ' + rs(sum('before')) : ''}</small></div>
      ${shut ? `<p class="note ok">Closed on ${fDay(shut.at)}. Attendance and pay for this month are fixed.</p>` : un ? `<p class="note">Some attendance is not marked yet. Unmarked days are not paid.</p>` : ''}${!shut && sum('nowage') ? `<p class="note">${plural(sum('nowage'), 'wage')} not entered yet. Open that day in Today and type it.</p>` : ''}
      <div class="acts"><button class="main" data-a="payall">Record payment</button>${shut ? '' : '<button data-a="bonus">Give bonus</button>'}</div>
      <div class="list">${list.map(({ s, p }) => `<button class="line" data-a="slip" data-id="${s.id}"><span>${esc(p.name)}<small>Worked ${plural(p.worked, 'day')}</small>${!shut && p.unmarked ? `<small class="w">${plural(p.unmarked, 'day')} not marked</small>` : ''}${!shut && p.nowage ? `<small class="w">${plural(p.nowage, 'wage')} not entered</small>` : ''}</span><b>${p.due ? rs(p.due) : 'Paid ✓'}</b></button>`).join('')}</div>
      <h3 style="margin-top:24px">Month-end</h3><div class="acts"><button data-a="excel">Download Excel</button><button data-a="printall">Print payslips</button>${shut ? '<button data-a="reopen">Reopen month</button>' : '<button data-a="close">Close month</button>'}</div>
      <p class="hint">Close month locks the attendance and pay, so nothing changes by mistake.</p>`);
  },
  report() {
    const list = C.month(st, mon, today()); if (rep && !st.byId[rep]) rep = '';
    return monthNav() + `<label style="margin-bottom:14px">Show<select data-c="rep"><option value="">All staff</option>${st.staff.map(s => `<option value="${s.id}" ${s.id === rep ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>` +
      (rep ? personReport(rep) : list.length ? staffReport(list) : '<p class="note">No staff in this month.</p>') +
      `<div class="acts">${rep ? '<button data-a="printrep">Print this report</button>' : '<button data-a="printreps">Print every employee\'s report</button>'}</div>`;
  },
  staff() {
    const now = st.staff.filter(s => !s.left || s.left >= today()), gone = st.staff.filter(s => s.left && s.left < today()), m = today().slice(0, 7);
    const row = s => { const p = C.slip(st, s, m, today()); return `<button class="line" data-a="edit" data-id="${s.id}"><span>${esc(s.name)}<small>${s.left && s.left < today() ? 'Left on ' + fDay(s.left) : (s.manual ? 'Wage typed each day' : 'Daily wage') + (p && (+s.allow || p.leaveLeft) ? ' · ' + plural(p.leaveLeft, 'paid leave') + ' left' : '')}</small></span><b>${s.manual ? '' : rs(s.usual)}</b></button>`; };
    return `<div class="acts" style="margin-top:0"><button class="main" data-a="edit">Add staff</button>${st.staff.length ? '' : '<button data-a="import">Import a file</button>'}</div>
      ${now.length ? `<p class="hint" style="margin-bottom:8px">Tap a name to change the wage or leave.</p><div class="list">${now.map(row).join('')}</div>` : '<p class="note">Add each person with their daily wage, or import the December file.</p>'}
      ${gone.length ? `<h3 style="margin:22px 0 8px">Left</h3><div class="list">${gone.map(row).join('')}</div>` : ''}`;
  },
  more() {
    return `<form class="box" data-f="sheet"><h2>Google Sheet backup</h2>
        <label>Web app URL<input name="url" type="url" placeholder="https://script.google.com/macros/s/…/exec" value="${esc(db.cfg.url)}" autocomplete="off"></label>
        <label>Key<input name="key" type="password" value="${esc(db.cfg.key)}" autocomplete="off"><small>The same key you typed in the Setup tab of the Sheet</small></label>
        <div class="err" role="alert">${esc(syncErr)}</div><div class="acts" style="margin:0"><button class="main">Connect and save</button></div>
        ${db.last ? `<p class="hint">Last saved to the Sheet: ${new Date(db.last).toLocaleString('en-IN')}</p>` : ''}</form>
      <div class="box stack"><h2>Leave rules</h2>
        <p class="hint">The number of paid leave days a month is set for each person in the Staff tab.</p>
        <label class="chk"><input type="checkbox" data-c="carry" ${st.set.carry ? 'checked' : ''}><span>Carry unused paid leave to the next month</span></label>
        <label class="chk"><input type="checkbox" data-c="payOff" ${st.set.payOff ? 'checked' : ''}><span>Pay the daily wage on week-offs</span></label></div>
      <form class="box" data-f="pin"><h2>Change PIN</h2><div class="two"><label>New PIN<input name="pin" type="password" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="off"></label><label>New PIN again<input name="pin2" type="password" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="off"></label></div><div class="err" role="alert"></div><div><button>Change PIN</button></div></form>
      <div class="box stack"><h2>This phone</h2><div class="acts" style="margin:0"><button data-a="lock">Lock now</button><button data-a="backup">Save a backup file</button><button data-a="import">Import a file</button><button class="danger" data-a="erase">Erase from this phone</button></div>
        <p class="hint">The backup file is not locked. It shows names and wages to anyone who opens it.</p></div>`;
  }
};

/* ---------- Fill the whole month: the notebook page on one screen ---------- */
const TOOLS = { P: 'Present', H: 'Half', L: 'Leave', A: 'Absent', W: 'Off', X: 'Clear', T: 'Type wages' };
const tools = () => `<div class="tools"><div class="seg">${Object.keys(TOOLS).map(k => `<button data-a="tool" data-k="${k}" aria-pressed="${tool === k}">${TOOLS[k]}</button>`).join('')}</div>
  <div class="acts"><button data-a="undo" ${undo.length ? '' : 'disabled'}>Undo</button><button data-a="fillall">Fill empty as Present</button><button class="main" data-a="filldone">Done</button></div></div>`;
const cellText = a => !a ? '' : a.s === 'P' ? (+a.w || '₹?') : a.s === 'H' ? '½ ' + (+a.w || '₹?') : { L: 'Leave', A: 'Ab', W: 'Off' }[a.s];
const cellClass = a => !a ? 'x' : 'LA'.includes(a.s) || ('PH'.includes(a.s) && !+a.w) ? 'r' : a.s === 'H' ? 'h' : a.s === 'W' ? 'o' : '';
const wageFor = (s, k) => 'PH'.includes(k) && !s.manual ? C.money((+s.usual || 0) / (k === 'H' ? 2 : 1)) : 0;
function fillView() {
  const ds = C.dates(mon), list = C.month(st, mon, today()).map(x => x.s).filter(s => st.byId[s.id]), typ = tool === 'T';
  return monthNav() + `<p class="hint" style="margin-bottom:8px">${typ ? 'Type the wage, then Enter for the next person. L, A, H and O also work.' : 'Choose a mark below, then tap the boxes. Tap a name or a date to fill its empty boxes.'}</p>
    <div class="scroll filling"><table class="grid"><thead><tr><th>Name</th>${ds.map(d => `<th><button data-a="fillcol" data-d="${d}" aria-label="Fill empty boxes on ${fDay(d)}">${+d.slice(8)}<small>${dObj(d).toLocaleDateString('en-IN', { weekday: 'short' })}</small></button></th>`).join('')}<th>Total</th></tr></thead><tbody>
    ${list.map(s => `<tr><th><button data-a="fillrow" data-id="${s.id}" aria-label="Fill empty boxes for ${esc(s.name)}">${esc(s.name)}</button></th>${ds.map(d => {
      const a = (st.att[d] || {})[s.id], n = esc(s.name) + ', ' + fDay(d);
      if (!a && !C.worksOn(s, d)) return `<td class="na"><button data-a="notyet" data-id="${s.id}" aria-label="${n}: not working here then">–</button></td>`;
      return `<td class="${cellClass(a)}">${typ ? `<input data-c="cell" data-d="${d}" data-id="${s.id}" inputmode="decimal" enterkeyhint="next" autocomplete="off" value="${a ? cellText(a) : ''}" aria-label="${n}">` : `<button data-a="paint" data-d="${d}" data-id="${s.id}" aria-label="${n}: ${a ? STAT[a.s] : 'empty'}">${cellText(a)}</button>`}</td>`;
    }).join('')}<td class="t" data-rt="${s.id}">${rowTotal(s.id)}</td></tr>`).join('')}</tbody>
    <tfoot><tr><th class="t">Total</th>${ds.map(d => `<td class="t" data-ct="${d}">${C.dayTotal(st, d) || ''}</td>`).join('')}<td class="t" data-gt>${allTotal()}</td></tr></tfoot></table></div>`;
}
const rowTotal = id => C.rate(st, id, mon).wages.toLocaleString('en-IN');
const allTotal = () => C.money(C.dates(mon).reduce((n, d) => n + C.dayTotal(st, d), 0)).toLocaleString('en-IN');
/* Saves many boxes as one step, so one Undo takes them all back. */
function mark(cells) {
  if (locked(mon) || !cells.length) return false;
  undo.push(cells.map(([d, id]) => [d, id, (st.att[d] || {})[id] || null])); if (undo.length > 50) undo.shift();
  putMany(cells.map(([d, id, v]) => [`att:${d}:${id}`, v])); return true;
}
const early = (d, k) => d > today() && 'PHA'.includes(k);
function fillEmpty(ds, staff) {
  if (tool === 'T') return toast('Choose Present, Leave or another mark first');
  const clear = tool === 'X', cells = [];
  ds.forEach(d => staff.forEach(s => { const a = (st.att[d] || {})[s.id]; if (clear ? a : !a && C.worksOn(s, d) && !early(d, tool)) cells.push([d, s.id, clear ? null : { s: tool, w: wageFor(s, tool) }]); }));
  if (!cells.length) return toast(clear ? 'Nothing to clear' : 'No empty boxes to fill');
  if (clear && !confirm(`Clear ${plural(cells.length, 'day')}?`)) return;
  mark(cells); draw(); toast(clear ? 'Cleared' : `Filled ${cells.length} as ${STAT[tool]}`);
}
/* 400 = present on that wage, H = half-day, H 200 = half-day on 200, L, A, O, P, blank = clear */
function readCell(t, s) {
  t = t.trim().toUpperCase().replace(/[₹,\s]/g, '').replace('½', 'H'); if (!t) return null;
  const word = { L: 'L', LEAVE: 'L', A: 'A', AB: 'A', ABSENT: 'A', O: 'W', OFF: 'W', W: 'W', P: 'P', H: 'H' }[t.replace('?', '')];
  if (word) return { s: word, w: wageFor(s, word) };
  const m = /^(H?)(\d+(?:\.\d+)?)$/.exec(t); return m && +m[2] > 0 ? { s: m[1] || 'P', w: C.money(m[2]) } : undefined;
}
function typed(t) {
  const d = t.dataset.d, id = t.dataset.id, old = (st.att[d] || {})[id] || null, v = readCell(t.value, st.byId[id]);
  if (t.value === cellText(old)) return;
  if (v === undefined || (v && early(d, v.s))) { t.value = cellText(old); return toast(v ? 'This day has not come yet' : 'Type an amount, or L, A, H or O'); }
  if (!mark([[d, id, v]])) return;
  t.value = cellText(v); t.parentNode.className = cellClass(v); const q = x => $('.filling ' + x);
  q(`[data-rt="${id}"]`).textContent = rowTotal(id); q(`[data-ct="${d}"]`).textContent = C.dayTotal(st, d) || ''; q('[data-gt]').textContent = allTotal(); $('[data-a=undo]').disabled = false;
}
document.addEventListener('focusin', e => { if (e.target.dataset.c === 'cell') e.target.select(); });
document.addEventListener('keydown', e => {
  const t = e.target; if (t.dataset.c !== 'cell') return;
  const all = [...document.querySelectorAll('[data-c=cell]')], col = d => all.filter(x => x.dataset.d === d), k = e.key; let n;
  const c = col(t.dataset.d), i = c.indexOf(t), side = q => all.find(x => x.dataset.d === C.addDay(t.dataset.d, q) && x.dataset.id === t.dataset.id);
  if (k === 'Enter' || k === 'ArrowDown') n = c[i + 1] || (k === 'Enter' && col(C.addDay(t.dataset.d, 1))[0]);
  else if (k === 'ArrowUp') n = c[i - 1]; else if (k === 'ArrowLeft') n = side(-1); else if (k === 'ArrowRight') n = side(1); else return;
  e.preventDefault(); if (n) { n.focus(); n.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } else t.blur();
});

/* ---------- Reports ---------- */
const MARKS = [['P', 'Present', 'P'], ['H', 'Half-day', '½'], ['L', 'Leave', 'L'], ['A', 'Absent', 'A'], ['W', 'Week-off', 'O']];
const legend = () => `<div class="legend">${MARKS.map(([k, n]) => `<span><i class="c${k}"></i>${n}</span>`).join('')}</div>`;
const counts = c => MARKS.filter(([k]) => c[k]).map(([k, n]) => n + ' ' + c[k]).join(', ') || 'Nothing marked';
const segs = c => MARKS.filter(([k]) => c[k]).map(([k]) => `<i class="c${k}" style="flex:${c[k]}"></i>`).join('');
function staffReport(list) {
  const n = C.daysIn(mon);
  return `<h3>Attendance of all staff</h3>${legend()}<div class="list">${list.map(({ s, p }) => { const c = C.rate(st, s.id, mon); return `<button class="hbar" data-a="rep" data-id="${s.id}" title="${counts(c)}" aria-label="${esc(p.name)}: ${counts(c)}. Attendance ${c.pct == null ? 'not marked' : c.pct + '%'}"><span>${esc(p.name)}</span><span class="track"><span class="fill" style="width:${c.days / n * 100}%">${segs(c)}</span></span><b>${c.pct == null ? '–' : c.pct + '%'}</b></button>`; }).join('')}</div>
    <p class="key">Tap a name to see the full report. The % is days worked out of days marked, without week-offs.</p>`;
}
function personReport(id) {
  const s = st.byId[id], c = C.rate(st, id, mon), p = C.slip(st, s, mon, today()), ds = C.dates(mon);
  const from = [st.first, (s.joined || mon).slice(0, 7)].sort()[st.first === '9999-12' ? 0 : 1];
  const ms = [5, 4, 3, 2, 1, 0].map(i => C.addMonth(mon, -i)).filter(m => m === mon || m >= from).map(m => ({ m, c: C.rate(st, id, m) }));
  const blank = (dObj(ds[0]).getDay() + 6) % 7, name = m => dObj(m).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });
  return `<h2>${esc(s.name)}</h2><p class="hint" style="margin-bottom:10px">${fMonth(mon)} · ${s.manual ? 'wage entered each day' : 'daily wage ' + rs(s.usual)}</p>
    <div class="sums"><div><b>${c.pct == null ? '–' : c.pct + '%'}</b>attendance</div><div><b>${c.worked}</b>days worked</div><div><b>${c.L}</b>leave</div><div><b>${c.A}</b>absent</div><div class="big"><b>${rs(p ? p.earned : 0)}</b>earned</div></div>
    ${legend()}
    <div class="charts"><section><h3>Day by day</h3><div class="cal">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => `<span class="wd">${d}</span>`).join('')}${'<span></span>'.repeat(blank)}${ds.map(d => { const r = (st.att[d] || {})[id], t = fDay(d) + ': ' + (r ? STAT[r.s] + (r.w ? ', ' + rs(r.w) : '') : 'not marked'); return `<button class="${r ? 'c' + r.s : 'none'}" data-a="goto" data-d="${d}" title="${t}" aria-label="${t}"><small>${+d.slice(8)}</small>${r ? MARKS.find(k => k[0] === r.s)[2] : ''}</button>`; }).join('')}</div></section>
    <section><h3>Month by month</h3><p class="hint">The number is days worked.</p><div class="cols">${ms.map(({ m, c }) => `<div title="${name(m)}: ${counts(c)}"><b>${c.days ? c.worked : '–'}</b><span class="pile" style="height:${c.days / 31 * 150}px">${segs(c)}</span><small>${name(m)}</small></div>`).join('')}</div></section></div>
    <div class="scroll" style="margin-top:16px"><table class="grid"><thead><tr><th>Month</th>${MARKS.map(k => `<th>${k[1]}</th>`).join('')}<th>Attendance</th><th>Wages</th></tr></thead><tbody>${ms.slice().reverse().map(({ m, c }) => `<tr><th>${name(m)}</th>${MARKS.map(k => `<td>${c[k[0]]}</td>`).join('')}<td>${c.pct == null ? '–' : c.pct + '%'}</td><td class="t">${C.money(c.wages).toLocaleString('en-IN')}</td></tr>`).join('')}</tbody></table></div>`;
}
function printReports(ids) {
  $('#paper').className = 'reps';
  $('#paper').innerHTML = ids.map(id => `<section><p>${SHOP}: attendance report</p>${personReport(id)}</section>`).join(''); print();
}

/* ---------- Payslips ---------- */
const dueWord = () => mon < today().slice(0, 7) ? 'Unpaid at month end' : 'To pay';
function slipHtml(p) {
  const r = (a, b, c) => `<tr class="${c || ''}"><td>${a}</td><td>${b}</td></tr>`;
  return `<table class="slip">${r('Present', plural(p.P, 'day'))}${p.H ? r('Half-day', plural(p.H, 'day')) : ''}${r('Leave', plural(p.L, 'day') + (p.paidLeave ? ', ' + p.paidLeave + ' paid' : ''))}${r('Absent', plural(p.A, 'day'))}${p.W ? r('Week-off', plural(p.W, 'day')) : ''}
    ${r('Wages', rs(p.wages))}${p.leavePay ? r('Paid leave', rs(p.leavePay)) : ''}${p.offPay ? r('Paid week-offs', rs(p.offPay)) : ''}${p.bonus ? r('Bonus', rs(p.bonus)) : ''}${r('Total earned', rs(p.earned))}${p.before ? r('Unpaid from earlier months', rs(p.before)) : ''}${r('Paid', (p.advance ? '−' : '') + rs(p.advance), 'minus')}${r(dueWord(), rs(p.due), 'net')}</table>`;
}
const show = h => { dlg.innerHTML = h; if (!dlg.open) dlg.showModal(); };
function slipBox(id) {
  const x = C.month(st, mon, today()).find(x => x.s.id === id); if (!x) return dlg.close();
  const adj = st.adj.filter(a => a.staff === id && a.month === mon), shut = !!st.close[mon];
  show(`<div class="stack" data-id="${id}"><div><h2>${esc(x.p.name)}</h2><p class="hint">${fMonth(mon)}</p></div>${slipHtml(x.p)}
    ${!shut && x.p.unmarked ? `<p class="note" style="margin:0">${plural(x.p.unmarked, 'day')} not marked yet.</p>` : ''}
    ${adj.length ? `<div class="list">${adj.map(a => `<div class="line"><span>${a.type === 'bonus' ? 'Bonus' : 'Paid'}<small>${esc(a.note || '')} ${fDay(a.date)}</small></span><b>${rs(a.amt)}</b>${shut ? '' : `<button class="quiet" data-a="deladj" data-k="${a.id}" aria-label="Remove ${rs(a.amt)}">Remove</button>`}</div>`).join('')}</div>` : ''}
<div class="acts" style="margin:0"><button class="main" data-a="payone">Record payment</button><button data-a="viewrep">Attendance report</button></div>
    ${shut ? '' : `<form data-f="adj"><div class="two"><label>Bonus ₹<input name="amt" type="number" inputmode="numeric" min="1" step="any" required></label><label>Note (optional)<input name="note" maxlength="60" placeholder="Pongal bonus"></label></div><div><button>Add bonus</button></div></form>`}
    <div class="acts" style="margin:0"><button data-a="share">Share</button><button data-a="printone">Print</button><button data-a="shut">Done</button></div></div>`);
}
const slipText = p => [SHOP, 'Payslip: ' + fMonth(mon), p.name, '', `Days worked: ${p.worked}`, `Leave: ${p.L}, Absent: ${p.A}` + (p.W ? `, Week-off: ${p.W}` : ''), `Wages: ${rs(p.wages)}`,
  ...(p.leavePay ? [`Paid leave: ${rs(p.leavePay)}`] : []), ...(p.offPay ? [`Paid week-offs: ${rs(p.offPay)}`] : []), ...(p.bonus ? [`Bonus: ${rs(p.bonus)}`] : []), ...(p.before ? [`Unpaid from earlier months: ${rs(p.before)}`] : []), `Paid: ${rs(p.advance)}`, `${dueWord()}: ${rs(p.due)}`].join('\n');
function print_(list) {
  $('#paper').className = '';
  $('#paper').innerHTML = list.map(({ p }) => `<section><h3>${SHOP}</h3><p>Payslip, ${fMonth(mon)}</p><p><b>${esc(p.name)}</b></p>${slipHtml(p)}<div class="sign"><span>Date:</span><span>Signature:</span></div></section>`).join('');
  print();
}
function staffBox(id) {
  const s = id ? st.byId[id] : { name: '', usual: '', allow: 0, joined: Object.keys(st.att).length ? today() : today().slice(0, 7) + '-01', left: '' };
  const used = id && Object.keys(db.recs).some(k => db.recs[k].v && (k.startsWith('att:') && k.endsWith(':' + id) || k.startsWith('adj:') && db.recs[k].v.staff === id));
  show(`<form data-f="staff" data-id="${id || ''}"><h2>${id ? 'Edit staff' : 'Add staff'}</h2>
    <label>Name<input name="name" required maxlength="40" value="${esc(s.name)}"></label>
    <label>Wage<select name="manual"><option value="">Fixed daily wage</option><option value="1" ${s.manual ? 'selected' : ''}>Type it each day</option></select></label>
    <div class="two"><label>Daily wage ₹<input name="usual" type="number" inputmode="numeric" min="0" step="any" required value="${esc(s.usual)}"><small>Typing it each day? Put 0 here</small></label><label>Paid leaves a month<input name="allow" type="number" inputmode="numeric" min="0" max="31" step="1" required value="${+s.allow || 0}"></label></div>
    ${id ? '<p class="hint">A new daily wage applies to days marked from now on. Days already marked keep their old wage.</p>' : ''}
    <div class="two"><label>Joined on<input name="joined" type="date" required value="${esc(s.joined)}"><small>Attendance can be marked from this date</small></label><label>Left on<input name="left" type="date" value="${esc(s.left || '')}"><small>Leave empty if still working</small></label></div>
    <div class="err" role="alert"></div>
    <div class="acts" style="margin:0"><button class="main">Save</button><button type="button" data-a="shut">Cancel</button>${id && !used ? '<button type="button" class="danger" data-a="delstaff">Delete</button>' : ''}</div></form>`);
}
/* Pays any time. Suggests each person's full balance as of today. */
function payBox(id) {
  const m = today().slice(0, 7), l = st.staff.filter(s => !id || s.id === id).map(s => ({ s, due: C.balance(st, s, m, today()) })).filter(x => id || x.due > 0);
  if (!l.length) return toast('Everyone is paid. Nothing to pay.');
  show(`<form data-f="pay"><h2>Record payment</h2><p class="hint">This is everything unpaid up to today. Change an amount if you paid less. Clear it to skip someone.</p>
    <label>Paid on<input name="date" type="date" required max="${today()}" value="${today()}"></label>
    <div class="list">${l.map(({ s, due }) => `<label class="line"><span>${esc(s.name)}<small>unpaid ${rs(due)}</small></span><span class="wage">₹<input data-p="${s.id}" data-i="pay" type="number" inputmode="numeric" min="0" step="any" value="${due > 0 ? due : ''}"></span></label>`).join('')}</div>
    <p><b>Total: <span id="ptot">${rs(C.money(l.reduce((n, x) => n + Math.max(0, x.due), 0)))}</span></b></p><div class="err" role="alert"></div><div class="acts" style="margin:0"><button class="main">Save payment</button><button type="button" data-a="shut">Cancel</button></div></form>`);
}
function bonusBox() {
  const l = C.month(st, mon, today());
  show(`<form data-f="bonus"><h2>Give bonus</h2><p class="hint">Added to the ${fMonth(mon)} payslips.</p>
    <div class="two wide"><label>How<select name="how" data-c="bon"><option value="same">Same amount each</option><option value="day">Amount per day worked</option><option value="pct">% of the month's wages</option></select></label><label>Amount or %<input name="amt" data-i="bon" type="number" inputmode="decimal" min="0.1" step="any" required></label></div>
    <label>Note (optional)<input name="note" maxlength="60" placeholder="Pongal bonus"></label>
    <div class="list">${l.map(({ s, p }) => `<label class="line" style="min-height:48px"><input type="checkbox" name="who" value="${s.id}" data-c="bon" checked><span>${esc(p.name)}</span><b data-b="${s.id}">₹0</b></label>`).join('')}</div>
    <p><b>Total: <span id="btot">₹0</span></b></p><div class="acts" style="margin:0"><button class="main">Give bonus</button><button type="button" data-a="shut">Cancel</button></div></form>`);
}
function bonusCalc(f) {
  const a = +f.amt.value || 0, out = {}; let t = 0;
  C.month(st, mon, today()).forEach(({ s, p }) => {
    const on = f.querySelector(`[name=who][value="${s.id}"]`).checked;
    const v = !on ? 0 : Math.round(f.how.value === 'same' ? a : f.how.value === 'day' ? a * p.worked : p.wages * a / 100);
    out[s.id] = v; t += v; f.querySelector(`[data-b="${s.id}"]`).textContent = rs(v);
  });
  $('#btot').textContent = rs(t); return out;
}

/* ---------- Excel and files ---------- */
function download(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 30000); }
const letter = n => { let s = ''; for (; n > 0; n = (n - 1 - (n - 1) % 26) / 26) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; };
async function excel() {
  if (!window.ExcelJS) await new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'exceljs.min.js'; s.onload = ok; s.onerror = no; document.head.append(s); });
  const wb = new ExcelJS.Workbook(), ds = C.dates(mon), list = C.month(st, mon, today()), n = list.length, last = n + 3;
  const head = r => { r.font = { bold: true, color: { argb: 'FF14523F' } }; r.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE3EFE8' } }; r.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; };
  const title = (ws, t) => { ws.getCell('A1').value = SHOP + ': ' + t + ', ' + fMonth(mon); ws.getCell('A1').font = { bold: true, size: 14, color: { argb: 'FF14523F' } }; };
  const a = wb.addWorksheet('Attendance', { views: [{ state: 'frozen', xSplit: 1, ySplit: 3 }], pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  title(a, 'Attendance and wages');
  a.getCell('A2').value = 'Number = wage for the day. Blue box = half-day. Ab = absent.'; a.getCell('A2').font = { size: 10, color: { argb: 'FF5A6863' } };
  head(Object.assign(a.getRow(3), { values: ['Name', ...ds.map(d => +d.slice(8)), 'Total wages'] }));
  const L = letter(ds.length + 1), T = letter(ds.length + 2);
  list.forEach(({ s, p }, i) => {
    const r = a.getRow(i + 4), recs = ds.map(d => (st.att[d] || {})[s.id]);
    r.values = [p.name, ...recs.map(x => x ? short(x) : null)];
    recs.forEach((x, j) => { if (!x) return; const c = r.getCell(j + 2); if (x.s === 'H') c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDDE5FA' } }; if ('LAW'.includes(x.s)) { c.font = { color: { argb: 'FFB3261E' } }; c.alignment = { horizontal: 'center' }; } });
    r.getCell(ds.length + 2).value = { formula: `SUM(B${i + 4}:${L}${i + 4})`, result: p.wages }; r.getCell(ds.length + 2).font = { bold: true };
  });
  const tr = a.getRow(last + 1); tr.getCell(1).value = 'Total'; tr.font = { bold: true };
  for (let j = 2; j <= ds.length + 2; j++) tr.getCell(j).value = { formula: `SUM(${letter(j)}4:${letter(j)}${last})`, result: j === ds.length + 2 ? C.money(list.reduce((q, x) => q + x.p.wages, 0)) : C.dayTotal(st, ds[j - 2]) };
  a.getColumn(1).width = 18; ds.forEach((_, j) => a.getColumn(j + 2).width = 6.5); a.getColumn(ds.length + 2).width = 12; a.getColumn(ds.length + 2).numFmt = '#,##0.##';
  const b = wb.addWorksheet('Salary', { views: [{ state: 'frozen', xSplit: 1, ySplit: 3 }], pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  title(b, 'Salary');
  head(Object.assign(b.getRow(3), { values: ['Name', 'Present', 'Half-day', 'Leave', 'Absent', 'Week-off', 'Paid leave left', 'Wages', 'Paid leave ₹', 'Paid week-off ₹', 'Bonus', 'Total earned', 'Unpaid from earlier', 'Paid', dueWord(), 'Signature'] })); b.getRow(3).height = 32;
  list.forEach(({ p }, i) => {
    const k = i + 4;
    b.getRow(k).values = [p.name, p.P, p.H, p.L, p.A, p.W, p.leaveLeft, { formula: `Attendance!${T}${k}`, result: p.wages }, p.leavePay, p.offPay, p.bonus, { formula: `SUM(H${k}:K${k})`, result: p.earned }, p.before, p.advance, { formula: `L${k}+M${k}-N${k}`, result: p.due }];
  });
  const sr = b.getRow(last + 1); sr.getCell(1).value = 'Total'; sr.font = { bold: true };
  ['P', 'H', 'L', 'A', 'W', 'leaveLeft', 'wages', 'leavePay', 'offPay', 'bonus', 'earned', 'before', 'advance', 'due'].forEach((k, i) => sr.getCell(i + 2).value = { formula: `SUM(${letter(i + 2)}4:${letter(i + 2)}${last})`, result: C.money(list.reduce((q, x) => q + x.p[k], 0)) });
  b.columns.forEach((c, i) => { c.width = i === 0 ? 18 : i === 15 ? 20 : 11; if (i >= 7 && i <= 14) c.numFmt = '#,##0.##'; });
  const adj = st.adj.filter(x => x.month === mon);
  if (adj.length) {
    const c = wb.addWorksheet('Bonus and payments'); title(c, 'Bonus and payments');
    head(Object.assign(c.getRow(3), { values: ['Date', 'Name', 'Type', 'Amount', 'Note'] }));
    adj.sort((x, y) => x.date < y.date ? -1 : 1).forEach(x => c.addRow([fDay(x.date), (st.byId[x.staff] || {}).name, x.type === 'bonus' ? 'Bonus' : 'Paid', x.amt, x.note || '']));
    [18, 18, 14, 12, 34].forEach((w, i) => c.getColumn(i + 1).width = w);
  }
  download(new Blob([await wb.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `EGV-Staff-${mon}.xlsx`);
  toast('Excel file saved in Downloads');
}
const KEYOK = /^(staff|att|adj|close|set):[\w:.-]{1,80}$/;
function importFile() {
  const i = document.createElement('input'); i.type = 'file'; i.accept = '.json,application/json';
  i.onchange = async () => {
    try {
      const j = JSON.parse(await i.files[0].text()); if (j.app !== 'egv-staff' || !j.recs) throw 0;
      const ks = Object.keys(j.recs).filter(k => KEYOK.test(k) && (!db.recs[k] || db.recs[k].t < j.recs[k].t));
      if (!ks.length) return toast('Nothing new in this file');
      if (!confirm(`Add ${ks.length} entries from this file? Newer entries already in the app are kept.`)) return;
      ks.forEach(k => { db.recs[k] = { v: j.recs[k].v, t: j.recs[k].t }; db.dirty[k] = db.recs[k].t; touch(k); });
      st = C.shape(db.recs); await save(); soon(); draw(); toast('Imported ' + ks.length + ' entries');
    } catch (e) { toast('This is not an EGV Staff file'); }
  };
  i.click();
}
function sampleData() {
  const now = Date.now(), r = {}, names = [['Asha', 400], ['Bharath', 600], ['Chitra', 250], ['Deepak', 500], ['Ezhil', 300]], m = today().slice(0, 7);
  names.forEach(([name, usual], i) => {
    r['staff:s' + i] = { t: now, v: { name, usual, allow: i < 2 ? 1 : 0, manual: i === 4, joined: C.addMonth(m, -3) + '-01', left: '', order: i } };
    [3, 2, 1, 0].flatMap(q => C.dates(C.addMonth(m, -q))).filter(d => d < today()).forEach((d, j) => { const s = 'PPPPPHPPLPPWPAPP'[(j * 3 + i * 5 + (j >> 4)) % 16]; r[`att:${d}:s${i}`] = { t: now, v: { s, w: s === 'P' ? usual : s === 'H' ? usual / 2 : 0 } }; });
  });
  return r;
}

/* ---------- Taps ---------- */
const locked = m => { if (st.close[m]) { toast(fMonth(m) + ' is closed. Reopen it from Pay first.'); return true; } };
const ACT = {
  fill: () => { fill = true; undo = []; draw(); scrollTo(0, 0); }, filldone: () => { fill = false; draw(); toast('Saved'); },
  tool: b => { tool = b.dataset.k; draw(); },
  paint: b => {
    const { d, id } = b.dataset, a = (st.att[d] || {})[id];
    if (early(d, tool)) return toast('This day has not come yet');
    if (tool === 'X' ? !a : a && a.s === tool) return;
    mark([[d, id, tool === 'X' ? null : { s: tool, w: wageFor(st.byId[id], tool) }]]); draw();
  },
  fillrow: b => fillEmpty(C.dates(mon), [st.byId[b.dataset.id]]), fillcol: b => fillEmpty([b.dataset.d], st.staff),
  fillall: () => { const t = tool; tool = 'P'; fillEmpty(C.dates(mon), st.staff); tool = t; draw(); },
  undo: () => { const u = undo.pop(); if (u && !locked(mon)) { putMany(u.map(([d, id, v]) => [`att:${d}:${id}`, v])); draw(); } },
  notyet: b => { const s = st.byId[b.dataset.id]; toast(`${s.name} joined on ${fDay(s.joined)}` + (s.left ? ` and left on ${fDay(s.left)}` : '') + '. You can change this in Staff.'); },
  wage: b => { editing = b.closest('[data-id]').dataset.id; draw(); const i = $('[data-c=wage]'); i.focus(); i.select(); },
  payall: () => payBox(), payone: b => payBox(b.closest('[data-id]').dataset.id),
  rep: b => { rep = b.dataset.id; draw(); scrollTo(0, 0); }, viewrep: b => { rep = b.closest('[data-id]').dataset.id; dlg.close(); tab = 'report'; draw(); scrollTo(0, 0); },
  printrep: () => printReports([rep]), printreps: () => printReports(C.month(st, mon, today()).map(x => x.s.id).filter(i => st.byId[i])),
  tab: b => { editing = ''; fill = false; tab = b.dataset.t; draw(); scrollTo(0, 0); },
  day: b => { editing = ''; day = C.addDay(day, +b.dataset.n); draw(); },
  mon: b => { undo = []; mon = C.addMonth(mon, +b.dataset.n); draw(); },
  goto: b => { day = b.dataset.d; tab = 'day'; draw(); scrollTo(0, 0); },
  mark: b => {
    if (locked(day.slice(0, 7))) return;
    editing = ''; const id = b.closest('[data-id]').dataset.id, s = st.byId[id], k = b.dataset.s, old = (st.att[day] || {})[id];
    put(`att:${day}:${id}`, old && old.s === k ? null : { s: k, w: s.manual ? 0 : k === 'P' ? +s.usual || 0 : k === 'H' ? C.money((+s.usual || 0) / 2) : 0 }); draw();
  },
  allp: () => { if (locked(day.slice(0, 7))) return; putMany(st.staff.filter(s => C.worksOn(s, day) && !(st.att[day] || {})[s.id]).map(s => [`att:${day}:${s.id}`, { s: 'P', w: wageFor(s, 'P') }])); draw(); toast(st.staff.some(s => s.manual && C.worksOn(s, day)) ? 'Now enter the wages and change anyone who is away' : 'Now change anyone who is away'); },
  slip: b => slipBox(b.dataset.id), edit: b => staffBox(b.dataset.id), bonus: () => bonusBox(), shut: () => dlg.close(),
  deladj: b => { if (locked(mon)) return; const a = st.adj.find(x => x.id === b.dataset.k); if (!a || !confirm(`Remove this ${a.type === 'bonus' ? 'bonus' : 'payment'} of ${rs(a.amt)}?`)) return; db.months[mon] = 1; put('adj:' + a.id, null); slipBox(a.staff); draw(); },
  delstaff: b => { const id = b.closest('[data-id]').dataset.id; if (!confirm('Delete this person?')) return; put('staff:' + id, null); dlg.close(); draw(); },
  close: () => {
    const l = C.month(st, mon, today()), un = l.reduce((n, x) => n + x.p.unmarked, 0), early = mon >= today().slice(0, 7) && today() !== C.dates(mon).pop();
    if (!confirm(`Close ${fMonth(mon)}?` + (early ? '\n\nThe month is not over yet.' : '') + (un ? `\n\n${plural(un, 'day')} not marked. They will pay nothing.` : '') + (l.some(x => x.p.nowage) ? `\n\n${plural(l.reduce((n, x) => n + x.p.nowage, 0), 'working day')} with no wage entered.` : '') + '\n\nAttendance and pay for this month will be fixed. You can reopen it if needed.')) return;
    put('close:' + mon, { closed: true, at: today(), slips: Object.fromEntries(l.map(x => [x.s.id, x.p])) }); draw();
  },
  reopen: () => { if (confirm(`Reopen ${fMonth(mon)}? Payslips will be worked out again from the attendance and today's staff settings.`)) { put('close:' + mon, { closed: false, at: today(), slips: {} }); draw(); } },
  excel: () => excel().catch(() => toast('Could not make the Excel file')),
  printall: () => print_(C.month(st, mon, today())),
  printone: b => { const id = b.closest('[data-id]').dataset.id; print_(C.month(st, mon, today()).filter(x => x.s.id === id)); },
  share: async b => {
    const id = b.closest('[data-id]').dataset.id, t = slipText(C.month(st, mon, today()).find(x => x.s.id === id).p);
    try { if (navigator.share) await navigator.share({ text: t }); else { await navigator.clipboard.writeText(t); toast('Payslip copied. Paste it in WhatsApp.'); } } catch (e) { if (e.name !== 'AbortError') toast('Could not share'); }
  },
  syncnow: () => { if (sample) return toast('Sample staff only. Nothing is saved.'); if (!db.cfg.url || syncErr) { tab = 'more'; draw(); scrollTo(0, 0); } sync(); },
  lock: () => sample ? location.reload() : lock(), import: () => importFile(),
  backup: () => { download(new Blob([JSON.stringify({ app: 'egv-staff', recs: db.recs })], { type: 'application/json' }), `EGV-Staff-backup-${today()}.json`); toast('Backup saved in Downloads'); },
  erase: () => { if (sample) return location.reload(); const n = Object.keys(db.dirty).length; if (confirm('Erase all staff and pay details from this phone?' + (db.cfg.url && !n ? ' The Google Sheet keeps its copy.' : `\n\n${plural(n, 'entry').replace('entrys', 'entries')} not backed up to the Sheet will be lost.`))) wipe(); },
  forgot: () => { if (confirm('The PIN cannot be recovered. This erases the copy on this phone, then you can connect to the Google Sheet again.\n\nAnything not yet saved to the Sheet will be lost. Continue?')) wipe(); },
  sample: () => { sample = true; db = fresh(); db.recs = sampleData(); start(); }
};
function wipe() { chain = chain.then(() => { db = st = pinKey = null; localStorage.removeItem(BOX); if (dlg.open) dlg.close(); gate(); }); }
document.addEventListener('click', e => { const b = e.target.closest('[data-a]'); if (b && !b.disabled) ACT[b.dataset.a](b); });
document.addEventListener('input', e => { if (e.target.dataset.i === 'bon') bonusCalc(e.target.form); if (e.target.dataset.i === 'pay') $('#ptot').textContent = rs(C.money([...e.target.form.querySelectorAll('[data-p]')].reduce((n, x) => n + (+x.value || 0), 0))); });
document.addEventListener('change', e => {
  const t = e.target, c = t.dataset.c;
  if (c === 'cell') typed(t);
  if (c === 'rep') { rep = t.value; draw(); }
  if (c === 'pick' && t.value) { day = t.value; draw(); }
  if (c === 'bon') bonusCalc(t.form);
  if (c === 'carry' || c === 'payOff') put('set:rules', { carry: st.set.carry, payOff: st.set.payOff, [c]: t.checked });
  if (c === 'wage') { // a different amount for this one day
    const id = t.closest('[data-id]').dataset.id, r = (st.att[day] || {})[id], v = C.money(Math.max(0, +t.value || 0));
    if (!r || locked(day.slice(0, 7))) return draw();
    const hand = st.byId[id].manual && editing !== id; editing = ''; put(`att:${day}:${id}`, { s: r.s, w: v });
    if (!hand) return draw(); // when typing down the list, keep the keyboard open for the next box
    $('#sums').innerHTML = daySums(); t.closest('.wage').classList.toggle('need', !v);
  }
});
const FORM = {
  async first(f, err) {
    if (f.pin.value !== f.pin2.value) return err('The two PINs are different');
    salt = crypto.getRandomValues(new Uint8Array(16)); pinKey = await makeKey(f.pin.value, salt); db = fresh(); await save();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); start();
  },
  async unlock(f, err) {
    if (Date.now() < waitTill) return err(`Too many tries. Wait ${Math.ceil((waitTill - Date.now()) / 1000)} seconds.`);
    try { await open_(f.pin.value); fails = 0; } catch (e) { if (++fails % 5 === 0) waitTill = Date.now() + 30000; f.pin.value = ''; f.pin.focus(); return err('Wrong PIN'); }
    start();
  },
  async sheet(f, err) {
    if (sample) return err('Sample mode cannot connect. Lock first, then set a PIN.');
    const cfg = { url: f.url.value.trim(), key: f.key.value.trim() };
    if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(cfg.url)) return err('The URL should start with https://script.google.com and end with /exec');
    err('Checking…');
    let j; try { j = await call(cfg, { action: 'sync', since: 1e15, changes: [] }); } catch (e) { return err(why(e)); }
    if (cfg.url !== db.cfg.url) { db.rev = 0; Object.keys(db.recs).forEach(k => { db.dirty[k] = db.recs[k].t; touch(k); }); }
    db.cfg = cfg; syncErr = ''; await save(); toast(`Connected to "${j.name}"`); document.activeElement.blur(); await sync(); draw();
  },
  async pin(f, err) {
    if (sample) return err('Not available with sample staff');
    if (f.pin.value !== f.pin2.value) return err('The two PINs are different');
    const s = crypto.getRandomValues(new Uint8Array(16)), k = await makeKey(f.pin.value, s); await chain; salt = s; pinKey = k; await save(); f.reset(); toast('PIN changed');
  },
  staff(f, err) {
    const id = f.dataset.id, name = f.elements.name.value.trim();
    if (!name) return err('Enter a name');
    if (f.left.value && f.left.value < f.joined.value) return err('"Left on" is before "Joined on"');
    if (st.staff.some(s => s.id !== id && s.name.toLowerCase() === name.toLowerCase())) return err('Someone with this name is already there');
    const old = id ? st.byId[id] : { order: Math.max(-1, ...st.staff.map(s => s.order || 0)) + 1 };
    put('staff:' + (id || uid()), { name, usual: +f.usual.value, manual: !!f.manual.value, allow: +f.allow.value, joined: f.joined.value, left: f.left.value, order: old.order || 0 }); dlg.close(); draw();
  },
  adj(f) { const id = f.closest('[data-id]').dataset.id; if (locked(mon)) return; put('adj:' + uid(), { staff: id, month: mon, type: 'bonus', amt: C.money(f.amt.value), note: f.note.value.trim(), date: today() }); slipBox(id); draw(); },
  pay(f, err) {
    const d = f.date.value, m = d.slice(0, 7); if (st.close[m]) return err(fMonth(m) + ' is closed. Pick a later date, or reopen it.');
    const l = [...f.querySelectorAll('[data-p]')].filter(x => +x.value > 0); if (!l.length) return err('Enter an amount');
    l.forEach(x => put('adj:' + uid(), { staff: x.dataset.p, month: m, type: 'advance', amt: C.money(x.value), note: '', date: d })); dlg.close(); draw(); toast('Payment saved for ' + l.length + ' staff');
  },
  bonus(f) {
    if (locked(mon)) return; const o = bonusCalc(f), ids = Object.keys(o).filter(i => o[i] > 0); if (!ids.length) return toast('Nobody gets an amount yet');
    ids.forEach(i => put('adj:' + uid(), { staff: i, month: mon, type: 'bonus', amt: o[i], note: f.note.value.trim(), date: today() })); dlg.close(); draw(); toast('Bonus given to ' + ids.length + ' staff');
  }
};
document.addEventListener('submit', async e => {
  e.preventDefault(); const f = e.target, b = f.querySelector('button.main,button:not([type])'), el = f.querySelector('.err');
  if (b.disabled) return; b.disabled = true;
  try { await FORM[f.dataset.f](f, t => { if (el) el.textContent = t; }); } finally { b.disabled = false; }
});

/* ---------- Start: one open copy at a time, so two tabs can't overwrite each other ---------- */
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
if (navigator.locks) navigator.locks.request('egvstaff', { ifAvailable: true }, l => {
  if (!l) { app.innerHTML = '<div class="gate"><h1>EGV Staff is already open</h1><p>Close the other tab or window, then reload this one.</p></div>'; return; }
  gate(); return new Promise(() => {});
}); else gate();
setInterval(() => { if (db && !document.hidden) sync(); }, 5 * 60000);
