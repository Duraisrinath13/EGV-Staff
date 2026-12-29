// Pay and leave rules. No screen code here, so the sums can be tested on their own.
(function (root) {
  const pad = n => String(n).padStart(2, '0');
  const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const daysIn = m => new Date(+m.slice(0, 4), +m.slice(5, 7), 0).getDate();
  const dates = m => Array.from({ length: daysIn(m) }, (_, i) => m + '-' + pad(i + 1));
  const addMonth = (m, n) => ymd(new Date(+m.slice(0, 4), +m.slice(5, 7) - 1 + n, 1)).slice(0, 7);
  const addDay = (d, n) => ymd(new Date(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10) + n));
  const money = n => Math.round((+n || 0) * 100) / 100;

  // Records {key: {v,t}} -> easy-to-use shape. v === null means deleted.
  function shape(recs) {
    const st = { staff: [], byId: {}, att: {}, adj: [], close: {}, set: { carry: false, payOff: false } };
    for (const k in recs) {
      const v = recs[k].v; if (v === null || v === undefined) continue;
      const p = k.split(':');
      if (p[0] === 'staff') { const s = Object.assign({ id: p[1] }, v); st.staff.push(s); st.byId[p[1]] = s; }
      else if (p[0] === 'att') (st.att[p[1]] = st.att[p[1]] || {})[p[2]] = v;
      else if (p[0] === 'adj') st.adj.push(Object.assign({ id: p[1] }, v));
      else if (p[0] === 'close') { if (v.closed) st.close[p[1]] = v; }
      else if (p[0] === 'set') Object.assign(st.set, v);
    }
    const ms = Object.keys(st.att).map(d => d.slice(0, 7)).concat(st.adj.map(a => a.month)).sort();
    st.first = ms[0] || '9999-12'; st.memo = {};
    st.staff.sort((a, b) => (a.order || 0) - (b.order || 0) || a.name.localeCompare(b.name));
    return st;
  }
  const worksOn = (s, d) => (!s.joined || s.joined <= d) && (!s.left || d <= s.left);

  function monthCount(st, id, m) {
    const c = { P: 0, H: 0, L: 0, A: 0, W: 0, wages: 0 };
    for (const d of dates(m)) { const a = st.att[d] && st.att[d][id]; if (a) { c[a.s]++; if (a.s === 'P' || a.s === 'H') c.wages += +a.w || 0; } }
    return c;
  }
  // Paid leave brought in from earlier months. Zero unless "carry forward" is on.
  function broughtIn(st, s, m) {
    if (!st.set.carry) return 0;
    let from = (s.joined || m + '-01').slice(0, 7), carry = 0;
    for (let x = from; x < m; x = addMonth(x, 1)) {
      const done = st.close[x] && st.close[x].slips[s.id];
      carry = done ? done.leaveLeft : Math.max(0, carry + (+s.allow || 0) - monthCount(st, s.id, x).L);
    }
    return carry;
  }
  // Balance = everything earned so far minus everything paid so far, carried from month to month.
  function balance(st, s, m, today) {
    if (m < st.first) return 0;
    const k = s.id + m; if (k in st.memo) return st.memo[k];
    const p = own(st, s, m, today);
    return st.memo[k] = money(balance(st, s, addMonth(m, -1), today) + (p ? p.net : 0));
  }
  function slip(st, s, m, today) {
    const p = own(st, s, m, today); if (!p) return null;
    const before = balance(st, s, addMonth(m, -1), today);
    return Object.assign({}, p, { before, due: money(before + p.net) });
  }
  // One month on its own, without earlier balances. A closed month returns its fixed figures.
  function own(st, s, m, today) {
    if (st.close[m]) return st.close[m].slips[s.id] || null;
    const c = monthCount(st, s.id, m), usual = +s.usual || 0;
    const allowed = s.left && s.left < m + '-01' ? 0 : broughtIn(st, s, m) + (+s.allow || 0);
    const paidLeave = Math.min(allowed, c.L);
    const sum = t => money(st.adj.filter(a => a.staff === s.id && a.month === m && a.type === t).reduce((n, a) => n + +a.amt, 0));
    const o = {
      name: s.name, P: c.P, H: c.H, L: c.L, A: c.A, W: c.W, worked: c.P + c.H / 2,
      wages: money(c.wages), paidLeave, leaveLeft: allowed - paidLeave,
      leavePay: money(paidLeave * usual), offPay: st.set.payOff ? money(c.W * usual) : 0,
      bonus: sum('bonus'), advance: sum('advance')
    };
    o.earned = money(o.wages + o.leavePay + o.offPay + o.bonus);
    o.net = money(o.earned - o.advance);
    o.unmarked = dates(m).filter(d => d <= today && worksOn(s, d) && !(st.att[d] && st.att[d][s.id])).length;
    o.nowage = dates(m).filter(d => { const a = st.att[d] && st.att[d][s.id]; return a && (a.s === 'P' || a.s === 'H') && !+a.w; }).length;
    return o;
  }
  // Everyone who belongs on a month's page, with their payslip.
  function month(st, m, today) {
    const ds = dates(m), out = [];
    if (st.close[m]) {
      const sl = st.close[m].slips;
      Object.keys(sl).sort((a, b) => ((st.byId[a] || {}).order || 0) - ((st.byId[b] || {}).order || 0))
        .forEach(id => { const s = st.byId[id] || { id, name: sl[id].name }; out.push({ s, p: slip(st, s, m, today) }); });
      return out;
    }
    for (const s of st.staff) {
      const has = ds.some(d => st.att[d] && st.att[d][s.id]) || st.adj.some(a => a.staff === s.id && a.month === m);
      if (has || ds.some(d => worksOn(s, d)) || balance(st, s, addMonth(m, -1), today)) out.push({ s, p: slip(st, s, m, today) });
    }
    return out;
  }
  // Share of working days attended. Week-offs do not count for or against.
  function rate(st, id, m) {
    const c = monthCount(st, id, m), n = c.P + c.H + c.L + c.A;
    return Object.assign(c, { worked: c.P + c.H / 2, days: n + c.W, pct: n ? Math.round((c.P + c.H / 2) / n * 100) : null });
  }
  const dayTotal = (st, d) => money(Object.values(st.att[d] || {}).reduce((n, a) => n + (a.s === 'P' || a.s === 'H' ? +a.w || 0 : 0), 0));
  const api = { ymd, daysIn, dates, addMonth, addDay, money, shape, worksOn, slip, balance, month, rate, dayTotal };
  if (typeof module !== 'undefined') module.exports = api; else root.Calc = api;
})(typeof self !== 'undefined' ? self : this);
