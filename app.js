/* Planner 2027 — plain JavaScript, no dependencies, no network calls.
   All data lives in localStorage under STORE_KEY.

   Storage contract, so an update never loses data:
   - STORE_KEY never changes.
   - When the shape of stored data changes, bump SCHEMA and add a step to
     migrate(). Data from any older schema is migrated on load.
   - Before a migration is saved, the untouched stored text is copied to
     BEFORE_UPDATE_KEY, and the user is told the migration happened.
   - Stored data that cannot be read is never overwritten by a fresh start:
     it is copied to UNREADABLE_KEY first and the user is told. */
'use strict';

(function () {
  const STORE_KEY = 'planner2027.data';
  const EXPORT_KEY = 'planner2027.lastExport';
  const SCHEMA = 3; // 2: debt schedules. 3: optional balance timestamps and owed accounts.
  const BEFORE_UPDATE_KEY = 'planner2027.beforeUpdate';
  const UNREADABLE_KEY = 'planner2027.unreadable';
  const NOTICE_KEY = 'planner2027.notice';
  const APP_VERSION = '1.1.0';
  const COURSE_END = '2027-06-30';

  /* ================================================================
     Helpers
     ================================================================ */

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const pad = (n) => String(n).padStart(2, '0');
  const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
  const num = (v) => {
    if (v === '' || v == null) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };

  /* ---------- Dates ----------
     Dates are stored as "YYYY-MM-DD" strings. For arithmetic they are
     converted to whole day numbers (days since 1970-01-01, UTC), which
     sidesteps daylight-saving changes completely. */

  const DAY_MS = 86400000;
  const WD_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const WD_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const MON_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MON_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
  const dayFromYMD = (y, m, d) => Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
  function dayNum(s) {
    const [y, m, d] = s.split('-').map(Number);
    return dayFromYMD(y, m, d);
  }
  function parts(n) {
    const d = new Date(n * DAY_MS);
    return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), wd: d.getUTCDay() };
  }
  function dayStr(n) {
    const p = parts(n);
    return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
  }
  function today() {
    const d = new Date();
    return dayFromYMD(d.getFullYear(), d.getMonth() + 1, d.getDate());
  }
  const weekday = (n) => parts(n).wd; // 0 = Sunday
  const mondayOf = (n) => n - ((weekday(n) + 6) % 7);
  const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
  function addMonths(n, k, anchorDay) {
    const p = parts(n);
    const total = p.y * 12 + (p.m - 1) + k;
    const y = Math.floor(total / 12);
    const m = (total % 12) + 1;
    return dayFromYMD(y, m, Math.min(anchorDay || p.d, daysInMonth(y, m)));
  }
  function isoWeek(n) {
    const thursday = mondayOf(n) + 3;
    const y = parts(thursday).y;
    return 1 + Math.floor((thursday - dayFromYMD(y, 1, 1)) / 7);
  }
  function ordinal(n) {
    const s = ['th', 'st', 'nd', 'rd'];
    const v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  }
  function fmtDate(n, withYear) {
    const p = parts(n);
    let s = `${WD_SHORT[p.wd]} ${p.d} ${MON_SHORT[p.m - 1]}`;
    if (withYear || p.y !== parts(today()).y) s += ` ${p.y}`;
    return s;
  }
  function fmtLong(n) {
    const p = parts(n);
    return `${WD_LONG[p.wd]} ${p.d} ${MON_LONG[p.m - 1]} ${p.y}`;
  }
  function relDay(n) {
    const diff = n - today();
    if (diff === 0) return 'Today';
    if (diff === 1) return 'Tomorrow';
    if (diff === -1) return 'Yesterday';
    if (diff > 1 && diff < 7) return WD_LONG[weekday(n)];
    return fmtDate(n);
  }
  function inDays(n) {
    const diff = n - today();
    if (diff === 0) return 'today';
    if (diff === 1) return 'in 1 day';
    if (diff > 1) return `in ${diff} days`;
    if (diff === -1) return '1 day ago';
    return `${-diff} days ago`;
  }

  /* ---------- Money ---------- */

  function money(n) {
    if (n == null || !Number.isFinite(n)) return '';
    const sym = data.settings.currency || '';
    const abs = Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (n < 0 ? '−' : '') + sym + abs;
  }
  const round2 = (n) => Math.round(n * 100) / 100;

  /* ---------- Icons (inline SVG, stroke only) ---------- */

  const ICON_PATHS = {
    today: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 9.5h17M8 3v4M16 3v4"/><circle cx="12" cy="15" r="2.2"/>',
    week: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 9.5h17M8 3v4M16 3v4M9.2 9.5v11M14.8 9.5v11"/>',
    money: '<rect x="2.5" y="6.5" width="19" height="12" rx="2"/><circle cx="12" cy="12.5" r="2.6"/><path d="M6 10v5M18 10v5"/>',
    jobs: '<rect x="3" y="7.5" width="18" height="12.5" rx="2"/><path d="M9 7.5V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5v2M3 13h18"/>',
    course: '<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H19v13.5H5.5A1.5 1.5 0 0 0 4 19z"/><path d="M4 19a1.5 1.5 0 0 0 1.5 1.5H19v-3M8.5 8h6"/>',
    projects: '<path d="M3.5 7A1.5 1.5 0 0 1 5 5.5h4l2 2h8A1.5 1.5 0 0 1 20.5 9v9.5A1.5 1.5 0 0 1 19 20H5a1.5 1.5 0 0 1-1.5-1.5z"/>',
    goals: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/>',
    settings: '<path d="M4 7h9M18 7h2M4 17h3M12 17h8"/><circle cx="15.5" cy="7" r="2.3"/><circle cx="9.5" cy="17" r="2.3"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    left: '<path d="M15 5l-7 7 7 7"/>',
    right: '<path d="M9 5l7 7-7 7"/>'
  };
  const icon = (name) => `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name]}</svg>`;

  /* ================================================================
     Data
     ================================================================ */

  const LIST_KEYS = ['entries', 'accounts', 'debts', 'jobs', 'projects', 'goals', 'transactions', 'csvBatches'];

  function emptyData() {
    return {
      schema: SCHEMA,
      entries: [],
      accounts: [],
      debts: [],
      jobs: [],
      projects: [],
      goals: [],
      transactions: [],
      csvBatches: [],
      settings: { theme: 'system', currency: '£' }
    };
  }

  function normalize(d) {
    const out = emptyData();
    if (!d || typeof d !== 'object') return out;
    for (const k of LIST_KEYS) if (Array.isArray(d[k])) out[k] = d[k].filter((x) => x && typeof x === 'object');
    out.settings = Object.assign(out.settings, d.settings || {});
    for (const e of out.entries) {
      if (!Array.isArray(e.doneDates)) e.doneDates = [];
      if (!e.section) e.section = 'personal';
      if (e.amountOverrides != null && (typeof e.amountOverrides !== 'object' || Array.isArray(e.amountOverrides))) delete e.amountOverrides;
    }
    for (const debt of out.debts) {
      try { migrateDebt(debt); } catch (err) { /* keep the record as it is */ }
    }
    return out;
  }

  // Debts used to be stored as balance + next due date + instalments left.
  // They are now a numbered schedule: first due date, number of instalments,
  // and which instalment numbers are paid. Older records are converted once.
  function migrateDebt(d) {
    if (isDate(d.firstDue) && Number.isFinite(d.total)) {
      if (!d.paid || typeof d.paid !== 'object') d.paid = {};
      return d;
    }
    const inst = Number(d.instalment) || 0;
    const bal = Number(d.balance) || 0;
    const left = d.instalmentsLeft;
    let total = left != null ? left : inst > 0 ? Math.ceil(bal / inst - 1e-9) : 1;
    d.firstDue = isDate(d.nextDue) ? d.nextDue : dayStr(today());
    d.paid = {};
    if (left === 0 || total < 1) { total = 1; d.paid[1] = d.firstDue; }
    d.total = total;
    const last = round2(bal - (total - 1) * inst);
    d.finalAmount = inst > 0 && left !== 0 && last > 0 && Math.abs(last - inst) > 0.005 ? last : null;
    d.anchorDay = parts(dayNum(d.firstDue)).d;
    delete d.nextDue; delete d.instalmentsLeft; delete d.balance;
    return d;
  }

  function seed(d) {
    d.entries.push({
      id: uid(), example: true, title: 'Example: tap the circle to mark this done', section: 'personal',
      date: dayStr(today()), rule: null, time: '', endTime: '', done: false, doneDates: [],
      notes: 'Example entry. Edit or delete it.'
    });
    d.jobs.push(
      { id: uid(), example: true, company: 'Example Company A', role: 'Example role: Junior Analyst', link: '', applied: '2026-12-08', status: 'applied', followUp: '2027-01-05', notes: 'Example entry. Edit or delete it.' },
      { id: uid(), example: true, company: 'Example Company B', role: 'Example role: Support Coordinator', link: '', applied: '2026-12-01', status: 'interview', followUp: '2027-01-12', notes: 'Example entry. Edit or delete it.' }
    );
    d.projects.push(
      { id: uid(), example: true, name: 'Example: Clear out the spare room', nextAction: 'Book a slot at the recycling centre', status: 'active', notes: 'Example entry. Edit or delete it.' },
      { id: uid(), example: true, name: 'Example: Build a portfolio site', nextAction: 'List three pieces of work to include', status: 'active', notes: 'Example entry. Edit or delete it.' }
    );
    d.goals.push(
      { id: uid(), example: true, title: 'Example: Run 300 km in 2027', target: 300, current: 0, unit: 'km', date: '2027-12-31', notes: 'Example entry. Edit or delete it.' },
      { id: uid(), example: true, title: 'Example: Read 12 books', target: 12, current: 0, unit: 'books', date: '2027-12-31', notes: 'Example entry. Edit or delete it.' }
    );
    return d;
  }

  const readKey = (key) => { try { return localStorage.getItem(key); } catch (err) { return null; } };
  const writeKey = (key, value) => { try { localStorage.setItem(key, value); return true; } catch (err) { return false; } };
  const readJSON = (key) => { try { return JSON.parse(readKey(key)); } catch (err) { return null; } };
  const setNotice = (notice) => writeKey(NOTICE_KEY, JSON.stringify(Object.assign({ at: new Date().toISOString() }, notice)));

  // Bring data from any older schema up to the current one.
  function migrate(d) {
    const next = normalize(d); // schema 1 -> 2: debts converted inside normalize()
    // Old balances have no reliable date. Keep all values and inclusion choices.
    if ((Number(d.schema) || 1) < 3) {
      next.accounts = next.accounts.map(a => ({ ...a, balanceAt: null }));
    }
    return next;
  }

  function load() {
    const raw = readKey(STORE_KEY);
    if (raw == null) {
      const fresh = seed(emptyData());
      persist(fresh);
      return fresh;
    }
    let parsed;
    let d;
    try {
      parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not a planner record');
      d = migrate(parsed);
    } catch (err) {
      // Keep the stored text exactly as it is and start empty in memory only.
      // Nothing is written to STORE_KEY until the user makes a change.
      if (readKey(UNREADABLE_KEY) == null) writeKey(UNREADABLE_KEY, JSON.stringify({ savedAt: new Date().toISOString(), raw }));
      setNotice({ kind: 'unreadable' });
      return emptyData();
    }
    const from = Number(parsed.schema) || 1;
    if (from < SCHEMA) {
      const backedUp = writeKey(BEFORE_UPDATE_KEY, JSON.stringify({ savedAt: new Date().toISOString(), fromSchema: from, toSchema: SCHEMA, raw }));
      if (backedUp && persist(d)) setNotice({ kind: 'migrated', from, to: SCHEMA });
      else if (!backedUp) toast('Could not back up this update. Export your data before editing.');
    }
    return d;
  }

  function persist(d) {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(d));
      return true;
    } catch (err) {
      toast('Could not save. Storage is full or blocked.');
      return false;
    }
  }
  const save = () => persist(data);

  let data = load();

  const find = (list, id) => data[list].find((x) => x.id === id);
  const removeById = (list, id) => { data[list] = data[list].filter((x) => x.id !== id); };

  /* ================================================================
     Recurrence
     A rule is { freq, start, until?, days?, interval?, dayOfMonth? }.
     Occurrences are computed on demand and never stored.
     ================================================================ */

  const FREQS = [
    ['none', 'Does not repeat'],
    ['daily', 'Daily'],
    ['weekly', 'Weekly'],
    ['fortnightly', 'Fortnightly'],
    ['monthly', 'Monthly'],
    ['weeks', 'Every N weeks']
  ];

  function ruleDays(rule) {
    return rule.days && rule.days.length ? rule.days : [weekday(dayNum(rule.start))];
  }

  function ruleMatches(rule, n) {
    const s = dayNum(rule.start);
    if (n < s) return false;
    if (rule.until && n > dayNum(rule.until)) return false;
    switch (rule.freq) {
      case 'daily':
        return true;
      case 'weekly':
        return ruleDays(rule).includes(weekday(n));
      case 'fortnightly':
        return (n - s) % 14 === 0;
      case 'weeks': {
        const every = Math.max(1, rule.interval | 0);
        const weekIndex = (mondayOf(n) - mondayOf(s)) / 7;
        return weekIndex % every === 0 && ruleDays(rule).includes(weekday(n));
      }
      case 'monthly': {
        const p = parts(n);
        const dom = clamp(rule.dayOfMonth || parts(s).d, 1, 31);
        return p.d === Math.min(dom, daysInMonth(p.y, p.m));
      }
      default:
        return false;
    }
  }

  function ruleLabel(rule) {
    const days = ruleDays(rule).slice().sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => WD_SHORT[d]).join(', ');
    switch (rule.freq) {
      case 'daily': return 'Daily';
      case 'weekly': return `Every ${days}`;
      case 'fortnightly': return `Fortnightly, ${WD_SHORT[weekday(dayNum(rule.start))]}`;
      case 'weeks': return `Every ${rule.interval} weeks, ${days}`;
      case 'monthly': return `Monthly on the ${ordinal(rule.dayOfMonth || parts(dayNum(rule.start)).d)}`;
      default: return '';
    }
  }

  function makeOcc(e, n) {
    const date = dayStr(n);
    return { e, n, date, done: e.rule ? (e.doneDates || []).includes(date) : !!e.done };
  }

  function byWhen(a, b) {
    return a.n - b.n || (a.e.time || '99').localeCompare(b.e.time || '99') || a.e.title.localeCompare(b.e.title);
  }

  // Every occurrence of every entry between two day numbers, inclusive.
  function occurrences(from, to, filter) {
    const out = [];
    for (const e of data.entries) {
      if (filter && !filter(e)) continue;
      if (e.rule && isDate(e.rule.start)) {
        const a = Math.max(from, dayNum(e.rule.start));
        const b = Math.min(to, isDate(e.rule.until) ? dayNum(e.rule.until) : Infinity);
        for (let n = a; n <= b; n++) if (ruleMatches(e.rule, n)) out.push(makeOcc(e, n));
      } else if (isDate(e.date)) {
        const n = dayNum(e.date);
        if (n >= from && n <= to) out.push(makeOcc(e, n));
      }
    }
    return out.sort(byWhen);
  }

  function upcoming(from, count, filter) {
    const out = [];
    for (let a = from; a < from + 400 && out.length < count; a += 31) {
      out.push(...occurrences(a, a + 30, filter).filter((o) => !o.done));
    }
    return out.slice(0, count);
  }

  const overdueOneOffs = (filter) => {
    const t = today();
    return data.entries
      .filter((e) => !e.rule && isDate(e.date) && !e.done && dayNum(e.date) < t && (!filter || filter(e)))
      .map((e) => makeOcc(e, dayNum(e.date)))
      .sort(byWhen);
  };

  /* ---------- Debts: instalment dates ---------- */

  const DEBT_FREQS = [['weekly', 'Weekly'], ['fortnightly', 'Fortnightly'], ['4weeks', 'Every 4 weeks'], ['monthly', 'Monthly']];

  function nextDebtDate(d, n) {
    switch (d.frequency) {
      case 'weekly': return n + 7;
      case 'fortnightly': return n + 14;
      case '4weeks': return n + 28;
      default: return addMonths(n, 1, d.anchorDay);
    }
  }

  // Every instalment of a debt, numbered from 1, with its due date and status.
  function debtSchedule(d) {
    const out = [];
    if (!isDate(d.firstDue)) return out;
    const total = clamp(Math.round(d.total || 1), 1, 600);
    const t = today();
    let n = dayNum(d.firstDue);
    for (let k = 1; k <= total; k++) {
      const amount = k === total && d.finalAmount != null ? d.finalAmount : Number(d.instalment) || 0;
      const paidOn = (d.paid && d.paid[k]) || null;
      out.push({ k, total, n, amount: round2(amount), paidOn, status: paidOn ? 'paid' : n < t ? 'overdue' : n === t ? 'due' : 'upcoming' });
      n = nextDebtDate(d, n);
    }
    return out;
  }

  /* ---------- Per-date amounts on repeating entries ----------
     A repeating entry keeps its usual amount in e.amount. A single date can
     carry its own figure in e.amountOverrides[date]; nothing else changes. */

  const overrideOf = (e, date) => (e.rule && e.amountOverrides && e.amountOverrides[date] != null ? e.amountOverrides[date] : null);
  const amountOn = (e, date) => { const o = overrideOf(e, date); return o != null ? o : e.amount; };

  /* ================================================================
     Rendering
     ================================================================ */

  const SECTIONS = [
    { id: 'today', label: 'Today' },
    { id: 'week', label: 'Week' },
    { id: 'money', label: 'Money' },
    { id: 'jobs', label: 'Jobs' },
    { id: 'course', label: 'Course' },
    { id: 'projects', label: 'Projects' },
    { id: 'goals', label: 'Goals' }
  ];
  const ROUTES = SECTIONS.map((s) => s.id).concat('settings');
  const ENTRY_SECTIONS = [['personal', 'Personal'], ['money', 'Money'], ['course', 'Course'], ['work', 'Work']];
  const SECTION_LABEL = Object.fromEntries(ENTRY_SECTIONS);

  const ui = {
    weekStart: mondayOf(today()),
    weekAnim: '',
    jobFilter: 'all',
    openDebts: new Set(),
    csv: null,
    txQuery: '',
    txLimit: 100,
    renderedDay: today()
  };

  function currentRoute() {
    const r = location.hash.replace('#', '');
    return ROUTES.includes(r) ? r : 'today';
  }

  function renderNav(route) {
    const links = SECTIONS.map((s) => `<a href="#${s.id}" ${route === s.id ? 'aria-current="page"' : ''}>${icon(s.id)}<span>${s.label}</span></a>`).join('');
    $('#nav').innerHTML = `<span class="nav-brand">Planner 2027</span>${links}<a href="#settings" class="nav-settings" ${route === 'settings' ? 'aria-current="page"' : ''}>${icon('settings')}<span>Settings</span></a>`;
  }

  function noticeHTML() {
    const n = readJSON(NOTICE_KEY);
    if (!n || !n.kind) return '';
    const when = n.at ? new Date(n.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '';
    const text = n.kind === 'migrated'
      ? `Your planner was updated on ${when}. You can now update several balances at once in Money. A copy from before the update is in Settings, Backup.`
      : `Saved data on this device could not be read on ${when}, so the planner opened empty. The saved data was not changed: a copy is kept in Settings, Backup.`;
    return `<div class="notice ${n.kind === 'unreadable' ? 'is-warning' : ''}" role="status"><p>${esc(text)}</p><div class="notice-actions"><a class="btn small" href="#settings" data-scroll="backup">Backup</a><button type="button" class="btn small" data-action="dismiss-notice">OK</button></div></div>`;
  }

  function render() {
    const route = currentRoute();
    const view = VIEWS[route]();
    $('#page-title').textContent = view.title;
    $('#page-sub').textContent = view.sub || '';
    $('#top-actions').innerHTML = view.actions || '';
    const main = $('#main');
    main.className = [view.wide ? 'wide' : '', route === 'week' ? 'is-week' : ''].join(' ').trim();
    main.innerHTML = noticeHTML() + view.html;
    document.title = `${view.title} · Planner`;
    $('#settings-link').hidden = route === 'settings';
    renderNav(route);
    ui.renderedDay = today();
    if (view.after) view.after();
  }

  const addButton = (action, label, extra = '') => `<button type="button" class="add-btn" data-action="${action}" ${extra}>${icon('plus')}<span>${esc(label)}</span></button>`;

  function sectionHead(title, actionHtml = '', cls = '') {
    return `<div class="section-head"><h2 class="${cls}">${esc(title)}</h2>${actionHtml}</div>`;
  }

  function occRow(o, opts = {}) {
    const e = o.e;
    const bits = [];
    if (opts.showDate) bits.push(`<span class="${opts.overdue ? 'danger' : ''}">${esc(relDay(o.n))}</span>`);
    if (opts.countdown) bits.push(esc(inDays(o.n)));
    if (e.time) bits.push(esc(e.endTime ? `${e.time}\u2013${e.endTime}` : e.time));
    if (e.rule) bits.push(esc(ruleLabel(e.rule)));
    if (opts.showSection !== false && e.section && e.section !== 'personal') bits.push(esc(SECTION_LABEL[e.section] || ''));
    const ov = e.section === 'money' ? overrideOf(e, o.date) : null;
    const amount = e.section === 'money' ? amountOn(e, o.date) : null;
    if (ov != null) bits.push(`<span class="changed">This date only, usually ${esc(e.amount != null ? money(e.amount) : 'not set')}</span>`);
    const amt = amount != null
      ? `<span class="amt ${e.flow === 'in' ? 'in' : ''} ${ov != null ? 'overridden' : ''}">${e.flow === 'in' ? '+' : ''}${esc(money(amount))}</span>`
      : '';
    return `<li class="row ${o.done ? 'is-done' : ''}">
      <button type="button" class="check" data-action="toggle" data-id="${e.id}" data-date="${o.date}" aria-pressed="${o.done}" aria-label="${o.done ? 'Mark not done' : 'Mark done'}: ${esc(e.title)}"><span></span></button>
      <button type="button" class="row-main" data-action="edit-entry" data-id="${e.id}" data-date="${o.date}"><span class="row-title">${esc(e.title)}${ov != null ? '<span class="tag accent">This date</span>' : ''}</span><span class="row-meta">${bits.join(' \u00b7 ')}</span></button>
      ${amt}
    </li>`;
  }

  const listOf = (occs, opts) => `<ul class="list">${occs.map((o) => occRow(o, opts)).join('')}</ul>`;
  const empty = (text) => `<p class="empty">${esc(text)}</p>`;

  /* ---------- Today ---------- */

  function viewToday() {
    const t = today();
    const overdue = overdueOneOffs();
    const todays = occurrences(t, t);
    const next = upcoming(t + 1, 3);
    let html = '';
    if (overdue.length) {
      html += `<section class="section">${sectionHead(`Overdue (${overdue.length})`, '', 'danger')}${listOf(overdue, { showDate: true, overdue: true })}</section>`;
    }
    html += `<section class="section">${sectionHead('Today', addButton('add-entry', 'Add', `data-date="${dayStr(t)}"`))}${todays.length ? listOf(todays) : empty('Nothing planned for today.')}</section>`;
    html += `<section class="section">${sectionHead('Next up')}${next.length ? listOf(next, { showDate: true }) : empty('Nothing coming up.')}</section>`;
    return { title: 'Today', sub: fmtLong(t), html, actions: '' };
  }

  /* ---------- Week ---------- */

  function viewWeek() {
    const ws = ui.weekStart;
    const t = today();
    const occs = occurrences(ws, ws + 6);
    const a = parts(ws);
    const b = parts(ws + 6);
    const range = a.m === b.m
      ? `${a.d}–${b.d} ${MON_SHORT[b.m - 1]} ${b.y}`
      : `${a.d} ${MON_SHORT[a.m - 1]}${a.y !== b.y ? ' ' + a.y : ''} – ${b.d} ${MON_SHORT[b.m - 1]} ${b.y}`;
    const isThisWeek = ws === mondayOf(t);
    let days = '';
    for (let i = 0; i < 7; i++) {
      const n = ws + i;
      const p = parts(n);
      const dayOccs = occs.filter((o) => o.n === n);
      days += `<div class="day ${n === t ? 'is-today' : ''}" data-day="${dayStr(n)}">
        <div class="day-head">
          <span class="d">${WD_SHORT[p.wd]} ${p.d}<small>${n === t ? 'Today' : MON_SHORT[p.m - 1]}</small></span>
          <button type="button" class="icon-btn" data-action="add-entry" data-date="${dayStr(n)}" aria-label="Add on ${esc(fmtDate(n, true))}">${icon('plus')}</button>
        </div>
        ${dayOccs.length ? listOf(dayOccs, { showSection: true }) : '<div class="day-empty">Free</div>'}
      </div>`;
    }
    const html = `
      <div class="week-bar">
        <button type="button" class="icon-btn" data-action="week-prev" aria-label="Previous week">${icon('left')}</button>
        <div class="week-label"><strong>${esc(range)}</strong><span>Week ${isoWeek(ws)}</span></div>
        <button type="button" class="icon-btn" data-action="week-next" aria-label="Next week">${icon('right')}</button>
      </div>
      <p class="week-hint">${isThisWeek ? 'Swipe left or right to change week' : `<button type="button" class="link-btn" data-action="week-today">Back to this week</button>`}</p>
      <div class="week ${ui.weekAnim}" id="week-grid">${days}</div>`;
    ui.weekAnim = '';
    return { title: 'Week', html, wide: true, actions: addButton('add-entry', 'Add', `data-date="${dayStr(isThisWeek ? t : ws)}"`) };
  }

  function shiftWeek(dir) {
    ui.weekStart += dir * 7;
    ui.weekAnim = dir > 0 ? 'slide-next' : 'slide-prev';
    render();
  }

  /* ---------- Money ---------- */

  function moneyPlan() {
    const t = today();
    const end = t + 30;
    const isMoney = (e) => e.section === 'money';
    const counted = data.accounts.filter((a) => a.include && a.type !== 'owed');
    const start = round2(counted.reduce((s, a) => s + (Number(a.balance) || 0), 0));
    const nextPay = upcoming(t, 1, (e) => isMoney(e) && e.payday)[0] || null;

    const items = [];
    const fromEntry = (o) => {
      const amount = amountOn(o.e, o.date);
      const overridden = overrideOf(o.e, o.date) != null;
      const base = { n: o.n, date: o.date, title: o.e.title, id: o.e.id, ref: 'entry', overridden, usual: o.e.amount == null ? null : o.e.amount };
      if (amount != null && amount > 0) {
        items.push(Object.assign(base, { kind: o.e.flow === 'in' ? 'in' : 'out', amount, payday: !!o.e.payday, overdue: o.n < t }));
      } else if (o.e.payday) {
        items.push(Object.assign(base, { kind: 'payday' }));
      }
    };
    overdueOneOffs(isMoney).forEach(fromEntry);
    occurrences(t, end, isMoney).filter((o) => !o.done).forEach(fromEntry);
    for (const d of data.debts) {
      for (const i of debtSchedule(d)) {
        if (i.paidOn || i.n > end || !(i.amount > 0)) continue;
        items.push({ n: i.n, kind: 'out', title: d.name, detail: `Instalment ${i.k} of ${i.total}`, amount: i.amount, id: d.id, ref: 'debt', overdue: i.n < t });
      }
    }
    const order = { in: 0, payday: 0, out: 1 };
    items.sort((a, b) => a.n - b.n || order[a.kind] - order[b.kind] || a.title.localeCompare(b.title));

    let total = 0;
    let left = start;
    for (const it of items) {
      if (it.kind === 'out') { total = round2(total + it.amount); left = round2(left - it.amount); }
      if (it.kind === 'in') left = round2(left + it.amount);
      it.total = total;
      it.left = left;
      it.beforePayday = it.kind === 'out' && nextPay ? it.n < nextPay.n : false;
    }
    return { items, start, counted, nextPay, total };
  }

  function viewMoney() {
    const plan = moneyPlan();
    const haveAccounts = plan.counted.length > 0;

    const figures = `<div class="figures">
      <div class="figure"><div class="label">Counted balance</div><div class="value">${haveAccounts ? esc(money(plan.start)) : '—'}</div><div class="sub">${plan.counted.length} of ${data.accounts.length} accounts</div></div>
      <div class="figure"><div class="label">Next payday</div><div class="value">${plan.nextPay ? esc(fmtDate(plan.nextPay.n)) : '—'}</div><div class="sub">${plan.nextPay ? esc(inDays(plan.nextPay.n)) : 'No payday entry'}</div></div>
      <div class="figure"><div class="label">Due in 30 days</div><div class="value">${esc(money(plan.total))}</div><div class="sub">${plan.items.filter((i) => i.kind === 'out').length} payments</div></div>
      <div class="figure"><div class="label">Left after 30 days</div><div class="value">${haveAccounts && plan.items.length ? esc(money(plan.items[plan.items.length - 1].left)) : haveAccounts ? esc(money(plan.start)) : '—'}</div><div class="sub">incl. money in with amounts</div></div>
    </div>`;

    let due = '';
    if (!plan.items.length) {
      due = empty('Nothing due in the next 30 days. Payments are Money entries with an amount, plus debt instalments.');
    } else {
      due = `<ul class="list">${plan.items.map((it) => {
        if (it.kind === 'payday') {
          return `<li><button type="button" class="payday-mark" data-action="edit-entry" data-id="${it.id}" data-date="${it.date}"><span>${esc(it.title)}</span><span>${esc(fmtDate(it.n))} \u00b7 Add amount</span></button></li>`;
        }
        const action = it.ref === 'debt' ? `data-action="edit-debt" data-id="${it.id}"` : `data-action="edit-entry" data-id="${it.id}" data-date="${it.date}"`;
        const sign = it.kind === 'in' ? '+' : '';
        const leftTxt = haveAccounts ? `Left ${esc(money(it.left))}` : '';
        const bits = [`<span class="when">${esc(it.overdue ? 'Overdue, due ' + fmtDate(it.n) : relDay(it.n))}</span>`];
        if (it.detail) bits.push(esc(it.detail));
        if (it.overridden) bits.push(`<span class="changed">This date only, usually ${esc(it.usual != null ? money(it.usual) : 'not set')}</span>`);
        if (it.kind === 'out') bits.push(`Total ${esc(money(it.total))}`);
        return `<li class="pay ${it.beforePayday ? 'before-payday' : ''} ${it.kind === 'in' ? 'incoming' : ''}">
          <button type="button" class="row-main" ${action}><span class="row-title">${esc(it.title)}${it.overridden ? '<span class="tag accent">This date</span>' : ''}</span><span class="row-meta">${bits.join(' \u00b7 ')}</span></button>
          <div class="pay-nums"><span class="amt ${it.overridden ? 'overridden' : ''}">${sign}${esc(money(it.amount))}</span><span class="left">${leftTxt}</span></div>
        </li>`;
      }).join('')}</ul>`;
      const keys = [];
      if (plan.items.some((i) => i.beforePayday)) keys.push('<p class="key"><i></i>Before next payday</p>');
      if (!haveAccounts) keys.push('<p class="key">Add an account to see the balance left after each payment.</p>');
      due += keys.join('');
    }

    const accounts = data.accounts.length
      ? `<ul class="list">${data.accounts.map((a) => {
        const meta = [ACCOUNT_TYPES[a.type] || a.type];
        if (a.limit != null) meta.push(`Limit ${money(a.limit)}`);
        if (a.type === 'owed') meta.push('Outside forecast');
        else if (!a.include) meta.push('Not counted');
        if (a.balanceAt && Number.isFinite(Date.parse(a.balanceAt))) meta.push('Updated ' + new Date(a.balanceAt).toLocaleString('en-GB', { day:'numeric', month:'short', hour:'2-digit', minute:'2-digit' }));
        return `<li class="row"><button type="button" class="row-main no-check" data-action="edit-account" data-id="${a.id}"><span class="row-title">${esc(a.name)}</span><span class="row-meta">${esc(meta.join(' · '))}</span></button><span class="amt">${esc(money(Number(a.balance) || 0))}</span></li>`;
      }).join('')}</ul>`
      : empty('Use Update balances to add several accounts at once.');

    const debts = data.debts.length
      ? `<ul class="cards">${data.debts.map(debtCard).join('')}</ul>`
      : empty('No debts yet. Tap Add debt and enter the instalment amount, how many instalments there are and when the first is due.');

    const html = `
      ${figures}
      <section class="section">${sectionHead('Due in the next 30 days', addButton('add-entry', 'Add payment', 'data-section="money"'))}${due}</section>
      <section class="section">${sectionHead('Accounts', addButton('add-account', 'Add account'))}${accounts}</section>
      <section class="section">${sectionHead('Debts', addButton('add-debt', 'Add debt'))}${debts}</section>
      ${data.transactions.length ? `<section class="section">${sectionHead('Bank transactions')}<p class="empty">${data.transactions.length} imported transactions. <a href="#settings" data-scroll="csv">View in Settings</a></p></section>` : ''}`;
    return { title: 'Money', html, actions: '<button type="button" class="btn primary quick-open" data-action="quick-balances">Update balances</button>' };
  }

  function instalmentRow(d, i) {
    const due = fmtDate(i.n);
    let meta;
    if (i.status === 'paid') meta = `Due ${due} \u00b7 Paid ${fmtDate(dayNum(i.paidOn))}`;
    else if (i.status === 'overdue') meta = `Due ${due} \u00b7 Overdue by ${today() - i.n} ${today() - i.n === 1 ? 'day' : 'days'}`;
    else if (i.status === 'due') meta = 'Due today';
    else meta = `Due ${due} \u00b7 ${inDays(i.n)}`;
    const label = `Instalment ${i.k} of ${i.total}`;
    return `<li class="inst is-${i.status}">
      <div class="inst-main"><span class="inst-title">${label}</span><span class="inst-meta">${esc(meta)}</span></div>
      <span class="amt">${esc(money(i.amount))}</span>
      <button type="button" class="btn small" data-action="debt-toggle" data-id="${d.id}" data-k="${i.k}" aria-pressed="${i.status === 'paid'}" aria-label="${i.status === 'paid' ? 'Mark not paid' : 'Mark paid'}: ${esc(d.name)}, ${label}">${i.status === 'paid' ? 'Undo' : 'Paid'}</button>
    </li>`;
  }

  function debtCard(d) {
    const sched = debtSchedule(d);
    const unpaid = sched.filter((i) => !i.paidOn);
    const overdue = unpaid.filter((i) => i.status === 'overdue');
    const left = round2(unpaid.reduce((s, i) => s + i.amount, 0));
    const next = unpaid[0];
    let status;
    if (!next) status = '<div class="card-line">Paid off</div>';
    else if (overdue.length) status = `<div class="card-line danger-text">${overdue.length} overdue \u00b7 instalment ${overdue[0].k} was due ${esc(fmtDate(overdue[0].n))}</div>`;
    else status = `<div class="card-line">Next: instalment ${next.k} of ${next.total}, ${esc(relDay(next.n))}, ${esc(money(next.amount))}</div>`;
    const rows = sched.map((i) => instalmentRow(d, i)).join('');
    const list = sched.length > 6
      ? `<details class="inst-more" data-debt="${d.id}" ${ui.openDebts.has(d.id) ? 'open' : ''}><summary>All ${sched.length} instalments</summary><ol class="instalments">${rows}</ol></details>`
      : `<ol class="instalments">${rows}</ol>`;
    return `<li class="card debt ${next ? '' : 'is-done'}">
      <button type="button" class="card-btn" data-action="edit-debt" data-id="${d.id}">
        <div class="card-top"><span class="card-title">${esc(d.name)}</span><span class="amt">${esc(money(left))} left</span></div>
        <div class="card-line">${sched.length - unpaid.length} of ${sched.length} paid \u00b7 ${esc(money(Number(d.instalment) || 0))} ${esc((DEBT_FREQ_LABEL[d.frequency] || '').toLowerCase())}</div>
        ${status}
      </button>
      ${list}
    </li>`;
  }

  /* ---------- Jobs ---------- */

  const JOB_STATUS = [['applied', 'Applied'], ['interview', 'Interview'], ['offer', 'Offer'], ['rejected', 'Rejected']];
  const JOB_LABEL = Object.fromEntries(JOB_STATUS);

  function viewJobs() {
    const t = today();
    const counts = { all: data.jobs.length };
    for (const [k] of JOB_STATUS) counts[k] = data.jobs.filter((j) => j.status === k).length;
    const filters = [['all', 'All']].concat(JOB_STATUS).map(([k, label]) =>
      `<button type="button" class="filter" data-action="job-filter" data-value="${k}" aria-pressed="${ui.jobFilter === k}">${label}<span class="n">${counts[k]}</span></button>`).join('');
    const rank = { interview: 0, offer: 1, applied: 2, rejected: 3 };
    const sortKey = (j) => (isDate(j.followUp) ? j.followUp : '9999') + (j.applied || '');
    const jobs = data.jobs
      .filter((j) => ui.jobFilter === 'all' || j.status === ui.jobFilter)
      .sort((a, b) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9) || sortKey(a).localeCompare(sortKey(b)));
    const cards = jobs.map((j) => {
      const lines = [];
      if (isDate(j.applied)) lines.push(`Applied ${esc(fmtDate(dayNum(j.applied)))}`);
      if (isDate(j.followUp) && j.status !== 'rejected') {
        const f = dayNum(j.followUp);
        lines.push(`<span class="${f <= t ? 'danger-text' : ''}">Follow up ${esc(relDay(f))}${f < t ? ' (' + esc(inDays(f)) + ')' : ''}</span>`);
      }
      const link = safeUrl(j.link);
      return `<li class="card">
        <button type="button" class="card-btn" data-action="edit-job" data-id="${j.id}">
          <div class="card-top"><span class="card-title">${esc(j.company)}${j.example ? '<span class="tag">Example</span>' : ''}</span><span class="chip s-${esc(j.status)}">${esc(JOB_LABEL[j.status] || j.status)}</span></div>
          ${j.role ? `<div class="card-sub">${esc(j.role)}</div>` : ''}
          ${lines.length ? `<div class="card-line">${lines.join(' · ')}</div>` : ''}
        </button>
        ${link ? `<div class="card-foot"><a href="${esc(link)}" target="_blank" rel="noopener noreferrer">Open job link</a></div>` : ''}
      </li>`;
    }).join('');
    const html = `<div class="filters" role="group" aria-label="Filter by status">${filters}</div>
      <div class="section">${jobs.length ? `<ul class="cards">${cards}</ul>` : empty(data.jobs.length ? 'No jobs with this status.' : 'No applications yet. Tap Add job to log one.')}</div>`;
    return { title: 'Jobs', sub: `${counts.applied + counts.interview} active · ${data.jobs.length} total`, html, actions: addButton('add-job', 'Add job') };
  }

  function safeUrl(u) {
    if (!u) return '';
    const s = String(u).trim();
    if (/^https?:\/\//i.test(s)) return s;
    if (/^[\w-]+(\.[\w-]+)+/.test(s)) return 'https://' + s;
    return '';
  }

  /* ---------- Course ---------- */

  function viewCourse() {
    const t = today();
    const endN = Math.max(dayNum(COURSE_END), t);
    const isCourse = (e) => e.section === 'course';
    const overdue = overdueOneOffs(isCourse);
    const ahead = occurrences(t, endN, isCourse);
    const remaining = ahead.filter((o) => !o.done).length;
    const past = data.entries
      .filter((e) => isCourse(e) && !e.rule && isDate(e.date) && e.done && dayNum(e.date) < t)
      .map((e) => makeOcc(e, dayNum(e.date)))
      .sort((a, b) => b.n - a.n);

    let html = '';
    if (overdue.length) html += `<section class="section">${sectionHead(`Overdue (${overdue.length})`, '', 'danger')}${listOf(overdue, { showDate: true, overdue: true, showSection: false })}</section>`;
    if (!ahead.length && !overdue.length) {
      html += `<section class="section">${empty('No course deadlines yet. Tap Add deadline for each hand-in or exam up to June 2027.')}</section>`;
    }
    let currentMonth = '';
    let buffer = [];
    const flush = () => {
      if (buffer.length) html += `<section class="section">${sectionHead(currentMonth)}${listOf(buffer, { showDate: true, countdown: true, showSection: false })}</section>`;
      buffer = [];
    };
    for (const o of ahead) {
      const p = parts(o.n);
      const label = `${MON_LONG[p.m - 1]} ${p.y}`;
      if (label !== currentMonth) { flush(); currentMonth = label; }
      buffer.push(o);
    }
    flush();
    if (past.length) html += `<details class="more"><summary>Done (${past.length})</summary>${listOf(past, { showDate: true, showSection: false })}</details>`;
    const daysToEnd = dayNum(COURSE_END) - t;
    const sub = `${remaining} to go · ${daysToEnd >= 0 ? `${daysToEnd} days to 30 June 2027` : 'Course period ended'}`;
    return { title: 'Course', sub, html, actions: addButton('add-entry', 'Add deadline', 'data-section="course"') };
  }

  /* ---------- Projects ---------- */

  const PROJECT_STATUS = [['active', 'Active'], ['paused', 'Paused'], ['done', 'Done']];
  const PROJECT_LABEL = Object.fromEntries(PROJECT_STATUS);

  function viewProjects() {
    const rank = { active: 0, paused: 1, done: 2 };
    const list = data.projects.slice().sort((a, b) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9));
    const cards = list.map((p) => `<li class="card">
      <button type="button" class="card-btn" data-action="edit-project" data-id="${p.id}">
        <div class="card-top"><span class="card-title">${esc(p.name)}${p.example ? '<span class="tag">Example</span>' : ''}</span><span class="chip s-${esc(p.status)}">${esc(PROJECT_LABEL[p.status] || p.status)}</span></div>
        ${p.status !== 'done' ? `<div class="next-action"><span class="label">Next action</span>${p.nextAction ? esc(p.nextAction) : '<span class="danger-text">None set</span>'}</div>` : ''}
      </button>
    </li>`).join('');
    const active = data.projects.filter((p) => p.status === 'active').length;
    return {
      title: 'Projects',
      sub: `${active} active`,
      html: `<div class="section">${list.length ? `<ul class="cards">${cards}</ul>` : empty('No projects yet. Tap Add project and give it a next action.')}</div>`,
      actions: addButton('add-project', 'Add project')
    };
  }

  /* ---------- Goals ---------- */

  function viewGoals() {
    const t = today();
    const cards = data.goals.map((g) => {
      const target = Number(g.target) || 0;
      const current = Number(g.current) || 0;
      const pct = target > 0 ? clamp(current / target, 0, 1) : 0;
      const unit = g.unit ? ' ' + g.unit : '';
      const fmtN = (n) => Number(n).toLocaleString('en-GB', { maximumFractionDigits: 2 });
      const dateLine = isDate(g.date) ? `By ${fmtDate(dayNum(g.date), true)} · ${dayNum(g.date) >= t ? `${dayNum(g.date) - t} days left` : 'date passed'}` : '';
      return `<li class="card">
        <button type="button" class="card-btn" data-action="edit-goal" data-id="${g.id}">
          <div class="card-top"><span class="card-title">${esc(g.title)}${g.example ? '<span class="tag">Example</span>' : ''}</span></div>
          ${dateLine ? `<div class="card-line">${esc(dateLine)}</div>` : ''}
          <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(pct * 100)}"><span style="width:${(pct * 100).toFixed(1)}%"></span></div>
          <div class="progress-nums"><span><b>${esc(fmtN(current))}</b> of ${esc(fmtN(target))}${esc(unit)}</span><span>${Math.round(pct * 100)}%</span></div>
        </button>
      </li>`;
    }).join('');
    return {
      title: 'Goals',
      html: `<div class="section">${data.goals.length ? `<ul class="cards">${cards}</ul>` : empty('No goals yet. Tap Add goal and set a target.')}</div>`,
      actions: addButton('add-goal', 'Add goal')
    };
  }

  /* ---------- Settings ---------- */

  function viewSettings() {
    const lastExport = (() => { try { return localStorage.getItem(EXPORT_KEY); } catch (e) { return null; } })();
    const standalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    const swActive = 'serviceWorker' in navigator && !!navigator.serviceWorker.controller;
    const bytes = (() => { try { return (localStorage.getItem(STORE_KEY) || '').length * 2; } catch (e) { return 0; } })();

    const html = `
      <section class="section">${sectionHead('Appearance')}
        <div class="panel">
          <div class="setting"><label for="set-theme">Theme</label>
            <select id="set-theme" data-setting="theme">
              ${THEMES.map(([v, l]) => `<option value="${v}" ${data.settings.theme === v ? 'selected' : ''}>${l}</option>`).join('')}
            </select></div>
          <div class="setting"><label for="set-currency">Currency symbol</label>
            <input id="set-currency" type="text" maxlength="4" data-setting="currency" value="${esc(data.settings.currency)}" autocomplete="off"></div>
        </div>
      </section>

      <section class="section" id="backup">${sectionHead('Backup')}
        <div class="panel">
          <p>Everything is stored on this device only. Export a backup file regularly, and use it to move your data between your iPhone and your PC.</p>
          <div class="btn-row">
            <button type="button" class="btn primary" data-action="export">Export JSON</button>
            <button type="button" class="btn" data-action="import">Import JSON</button>
          </div>
          <p style="margin-top:12px">Last export: ${lastExport ? esc(new Date(lastExport).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })) : 'never'}</p>
        </div>
        ${copyPanel(BEFORE_UPDATE_KEY, 'Copy from before the last update', 'The saved data exactly as it was before the app last converted it.')}
        ${copyPanel(UNREADABLE_KEY, 'Unreadable data kept aside', 'Saved data this version could not read. It has not been changed.')}
      </section>

      <section class="section" id="csv">${sectionHead('Bank CSV import')}
        <div class="panel">
          <p>Pick a CSV exported from your bank app, then choose which columns hold the date, description and amount. Imported transactions are kept apart from your own entries.</p>
          <div class="btn-row"><button type="button" class="btn" data-action="csv-pick">Choose CSV file</button></div>
          <div id="csv-mapper">${csvMapperHTML()}</div>
        </div>
        ${data.csvBatches.length ? `<div class="panel"><h3>Imported files</h3><ul class="list">${data.csvBatches.map((b) => `<li class="row"><div class="row-main no-check"><span class="row-title">${esc(b.name)}</span><span class="row-meta">${b.count} transactions · ${esc(new Date(b.importedAt).toLocaleDateString('en-GB'))}</span></div><button type="button" class="btn small danger" data-action="csv-delete-batch" data-id="${b.id}">Remove</button></li>`).join('')}</ul></div>` : ''}
        ${data.transactions.length ? `<div class="panel"><h3>Transactions (${data.transactions.length})</h3>
          <div class="tx-tools"><input type="search" id="tx-search" placeholder="Search description" value="${esc(ui.txQuery)}" aria-label="Search transactions"></div>
          <div id="tx-list">${txListHTML()}</div></div>` : ''}
      </section>

      <section class="section">${sectionHead('Install on iPhone')}
        <div class="panel"><ol class="steps">
          <li>Open the planner's web address in <b>Safari</b>.</li>
          <li>Tap <b>Share</b> (the square with an arrow). On iOS 26, tap <b>•••</b> first, then <b>Share</b>.</li>
          <li>Scroll down and tap <b>Add to Home Screen</b>.</li>
          <li>Leave <b>Open as Web App</b> switched on, then tap <b>Add</b>.</li>
          <li>Open Planner from the home screen once while online. After that it works with no signal.</li>
        </ol></div>
      </section>

      <section class="section">${sectionHead('Install on Windows')}
        <div class="panel"><ol class="steps">
          <li>Open the planner's web address in <b>Microsoft Edge</b>.</li>
          <li>Open the <b>•••</b> menu, choose <b>Apps</b>, then <b>Install this site as an app</b>. You can also use the install icon at the right of the address bar.</li>
          <li>Click <b>Install</b>. Pin it to the taskbar or Start if you like.</li>
        </ol>
        <p style="margin-top:12px">Each device keeps its own copy of the data. Use Export and Import to move it across.</p></div>
      </section>

      <section class="section">${sectionHead('This device')}
        <div class="panel">
          <div class="status-line"><span>Running as installed app</span><span>${standalone ? 'Yes' : 'No'}</span></div>
          <div class="status-line"><span>Available offline</span><span>${swActive ? 'Yes' : location.protocol === 'file:' ? 'No (opened as a file)' : 'After next open'}</span></div>
          <div class="status-line"><span>Data stored</span><span>${(bytes / 1024).toFixed(1)} KB</span></div>
          <div class="status-line"><span>Version</span><span>${APP_VERSION}</span></div>
        </div>
        <div class="panel"><p>Delete every entry, account, debt, job, project, goal and imported transaction on this device.</p>
          <button type="button" class="btn danger wide" data-action="wipe">Delete all data</button></div>
      </section>`;
    return {
      title: 'Settings',
      html,
      after() {
        const s = $('#tx-search');
        if (s) s.addEventListener('input', () => { ui.txQuery = s.value; ui.txLimit = 100; $('#tx-list').innerHTML = txListHTML(); });
        if (ui.scrollTo) { const el = document.getElementById(ui.scrollTo); ui.scrollTo = null; if (el) el.scrollIntoView(); }
      }
    };
  }

  function copyPanel(key, title, text) {
    const copy = readJSON(key);
    if (!copy || typeof copy.raw !== 'string') return '';
    const when = new Date(copy.savedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
    return `<div class="panel"><h3>${esc(title)}</h3><p>${esc(text)} Kept ${esc(when)}.</p>
      <div class="btn-row">
        <button type="button" class="btn" data-action="copy-download" data-key="${key}">Download copy</button>
        <button type="button" class="btn" data-action="copy-restore" data-key="${key}">Restore copy</button>
      </div></div>`;
  }

  function txListHTML() {
    const q = ui.txQuery.trim().toLowerCase();
    const rows = data.transactions
      .filter((x) => !q || String(x.description).toLowerCase().includes(q))
      .sort((a, b) => b.date.localeCompare(a.date));
    const shown = rows.slice(0, ui.txLimit);
    if (!rows.length) return '<p style="margin-top:12px">No matches.</p>';
    return `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Description</th><th class="num">Amount</th></tr></thead><tbody>
      ${shown.map((x) => `<tr><td class="date">${esc(fmtDate(dayNum(x.date), true))}</td><td>${esc(x.description)}</td><td class="num">${esc(money(x.amount))}</td></tr>`).join('')}
    </tbody></table></div>
    ${rows.length > shown.length ? `<button type="button" class="link-btn" data-action="tx-more">Show more (${rows.length - shown.length} hidden)</button>` : ''}`;
  }

  const THEMES = [['system', 'Match system'], ['light', 'Light'], ['dark', 'Dark'], ['pink', 'Pink'], ['beige', 'Beige'], ['green', 'Pastel green']];

  const VIEWS = { today: viewToday, week: viewWeek, money: viewMoney, jobs: viewJobs, course: viewCourse, projects: viewProjects, goals: viewGoals, settings: viewSettings };

  /* ================================================================
     Forms (one generic sheet used for every kind of record)
     ================================================================ */

  function fieldHTML(f, values) {
    const v = values[f.name];
    const id = `f-${f.name}`;
    const showAttr = `data-field="${f.name}"`;
    switch (f.type) {
      case 'note':
        return `<p class="form-note" ${showAttr}>${esc(f.text)}</p>`;
      case 'checkbox':
        return `<div class="field" ${showAttr}><label class="switch"><input type="checkbox" id="${id}" name="${f.name}" ${v ? 'checked' : ''}><span>${esc(f.label)}</span></label>${f.hint ? `<p class="hint">${esc(f.hint)}</p>` : ''}</div>`;
      case 'weekdays':
        return `<fieldset class="field" ${showAttr}><legend>${esc(f.label)}</legend><div class="weekdays">${[1, 2, 3, 4, 5, 6, 0].map((d) =>
          `<label class="wd"><input type="checkbox" name="${f.name}" value="${d}" ${(v || []).includes(d) ? 'checked' : ''}><span>${WD_SHORT[d]}</span></label>`).join('')}</div></fieldset>`;
      case 'select':
        return `<div class="field" ${showAttr}><label for="${id}">${esc(f.label)}</label><select id="${id}" name="${f.name}">${f.options.map(([val, lab]) =>
          `<option value="${esc(val)}" ${String(v) === String(val) ? 'selected' : ''}>${esc(lab)}</option>`).join('')}</select>${f.hint ? `<p class="hint">${esc(f.hint)}</p>` : ''}</div>`;
      case 'textarea':
        return `<div class="field" ${showAttr}><label for="${id}">${esc(f.label)}</label><textarea id="${id}" name="${f.name}" rows="3">${esc(v)}</textarea></div>`;
      default: {
        const attrs = [];
        let type = f.type;
        if (type === 'money') { type = 'text'; attrs.push('inputmode="decimal"'); }
        if (type === 'signed') { type = 'number'; attrs.push('step="any"'); }
        if (type === 'number') attrs.push(`step="${f.step || 'any'}"`);
        if (f.min != null) attrs.push(`min="${f.min}"`);
        if (f.max != null) attrs.push(`max="${f.max}"`);
        if (f.placeholder) attrs.push(`placeholder="${esc(f.placeholder)}"`);
        if (type === 'url') attrs.push('inputmode="url"', 'autocapitalize="off"');
        const val = v == null ? '' : v;
        return `<div class="field" ${showAttr}><label for="${id}">${esc(f.label)}</label><input id="${id}" name="${f.name}" type="${type}" value="${esc(val)}" autocomplete="off" ${attrs.join(' ')}>${f.hint ? `<p class="hint">${esc(f.hint)}</p>` : ''}</div>`;
      }
    }
  }

  function readForm(form, fields) {
    const v = {};
    for (const f of fields) {
      if (f.type === 'note') continue;
      if (f.type === 'weekdays') {
        v[f.name] = $$(`input[name="${f.name}"]:checked`, form).map((i) => Number(i.value));
        continue;
      }
      const el = form.elements[f.name];
      if (!el) continue;
      if (f.type === 'checkbox') v[f.name] = el.checked;
      else if (f.type === 'number' || f.type === 'signed') v[f.name] = num(el.value);
      else if (f.type === 'money') v[f.name] = parseAmount(el.value);
      else v[f.name] = el.value.trim();
    }
    return v;
  }

  const isShown = (f, v) => !f.show || f.show(v);

  function validate(fields, v) {
    for (const f of fields) {
      if (!isShown(f, v) || f.type === 'note') continue;
      const val = v[f.name];
      if (f.required && (val == null || val === '')) return `${f.label} is required.`;
      if ((f.type === 'money' || f.type === 'number' || f.type === 'signed') && f.form && f.form[f.name] !== '' && val == null) return `${f.label} must be a number.`;
      if (f.check) { const msg = f.check(val, v); if (msg) return msg; }
    }
    return null;
  }

  let sheetReturnFocus = null;

  function openForm({ title, fields, values = {}, onSave, onDelete, deleteLabel, extra }) {
    const dlg = $('#sheet');
    sheetReturnFocus = document.activeElement;
    dlg.innerHTML = `<form class="sheet-form" novalidate>
      <div class="sheet-head">
        <button type="button" class="btn-text" data-sheet="cancel">Cancel</button>
        <h2 id="sheet-title" tabindex="-1" autofocus>${esc(title)}</h2>
        <button type="submit" class="btn-text strong">Save</button>
      </div>
      <div class="sheet-body">
        <p class="form-error" id="form-error" hidden></p>
        ${fields.map((f) => fieldHTML(f, values)).join('')}
        ${extra ? `<button type="button" class="btn wide" data-sheet="extra">${esc(extra.label)}</button>` : ''}
        ${onDelete ? `<button type="button" class="btn danger wide" data-sheet="delete">${esc(deleteLabel || 'Delete')}</button>` : ''}
      </div>
    </form>`;
    const form = $('form', dlg);
    const sync = () => {
      const v = readForm(form, fields);
      for (const f of fields) {
        const el = form.querySelector(`[data-field="${f.name}"]`);
        if (el) el.hidden = !isShown(f, v);
        if (f.labelFn && el) { const lab = el.querySelector('label, legend'); if (lab) lab.textContent = f.labelFn(v); }
      }
    };
    form.addEventListener('input', sync);
    form.addEventListener('change', sync);
    sync();
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const v = readForm(form, fields);
      const raw = {};
      for (const f of fields) if (form.elements[f.name] && form.elements[f.name].value !== undefined) raw[f.name] = form.elements[f.name].value;
      let err = validate(fields.map((f) => Object.assign({}, f, { form: raw })), v);
      if (!err) { try { err = onSave(v) || null; } catch (e) { err = 'Could not save: ' + e.message; } }
      if (err) {
        const box = $('#form-error', form);
        box.textContent = err;
        box.hidden = false;
        dlg.scrollTop = 0;
        return;
      }
      save();
      closeSheet();
      render();
    });
    $('[data-sheet="cancel"]', form).addEventListener('click', closeSheet);
    if (extra) $('[data-sheet="extra"]', form).addEventListener('click', () => { closeSheet(); extra.onClick(); });
    if (onDelete) {
      $('[data-sheet="delete"]', form).addEventListener('click', () => {
        if (!confirm('Delete this? It cannot be undone.')) return;
        onDelete();
        save();
        closeSheet();
        render();
      });
    }
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
    dlg.scrollTop = 0;
    // Focus the first text field only on devices with a real keyboard, so the
    // on-screen keyboard does not cover the form on a phone.
    if (window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
      const first = form.querySelector('.sheet-body input:not([type=checkbox]), .sheet-body select');
      if (first) first.focus();
    }
  }

  function closeSheet() {
    const dlg = $('#sheet');
    if (dlg.open) { if (typeof dlg.close === 'function') dlg.close(); else dlg.removeAttribute('open'); }
    dlg.innerHTML = '';
    if (sheetReturnFocus && document.contains(sheetReturnFocus)) sheetReturnFocus.focus();
  }

  /* ---------- Entry form ---------- */

  const isRepeat = (v) => v.repeat && v.repeat !== 'none';

  function entryFields(existing) {
    return [
      existing && existing.rule ? { type: 'note', name: '_note', text: 'This entry repeats. Changes apply to every occurrence.' + (existing.amountOverrides && Object.keys(existing.amountOverrides).length ? ` ${Object.keys(existing.amountOverrides).length} ${Object.keys(existing.amountOverrides).length === 1 ? 'date has its own amount and keeps it' : 'dates have their own amounts and keep them'}.` : '') } : null,
      { name: 'title', label: 'Title', type: 'text', required: true },
      { name: 'section', label: 'Section', type: 'select', options: ENTRY_SECTIONS },
      { name: 'repeat', label: 'Repeat', type: 'select', options: FREQS },
      {
        name: 'date', label: 'Date', type: 'date', required: true, labelFn: (v) => (isRepeat(v) ? 'Starts' : 'Date'),
        check: (val) => (val && !isDate(val) ? 'Enter a valid date.' : null)
      },
      { name: 'interval', label: 'Every how many weeks', type: 'number', min: 1, max: 52, step: 1, show: (v) => v.repeat === 'weeks', check: (val, v) => (v.repeat === 'weeks' && (!val || val < 1) ? 'Enter how many weeks between repeats.' : null) },
      { name: 'days', label: 'On', type: 'weekdays', show: (v) => v.repeat === 'weekly' || v.repeat === 'weeks' },
      { name: 'dayOfMonth', label: 'Day of month', type: 'number', min: 1, max: 31, step: 1, show: (v) => v.repeat === 'monthly', hint: 'If a month is shorter, it falls on the last day.', check: (val, v) => (v.repeat === 'monthly' && (!val || val < 1 || val > 31) ? 'Day of month must be 1 to 31.' : null) },
      { name: 'until', label: 'Ends (optional)', type: 'date', show: isRepeat, check: (val, v) => (val && isDate(v.date) && val < v.date ? 'The end date is before the start date.' : null) },
      { name: 'time', label: 'Time (optional)', type: 'time' },
      { name: 'endTime', label: 'Ends at (optional)', type: 'time', show: (v) => !!v.time },
      { name: 'amount', label: 'Amount', type: 'money', show: (v) => v.section === 'money', placeholder: '0.00', check: (val) => (val != null && val < 0 ? 'Enter the amount without a minus sign. Use Direction for money in.' : null) },
      { name: 'flow', label: 'Direction', type: 'select', options: [['out', 'Money out'], ['in', 'Money in']], show: (v) => v.section === 'money' },
      { name: 'payday', label: 'This is payday', type: 'checkbox', show: (v) => v.section === 'money' && v.flow === 'in', hint: 'Payments before the next payday are marked in red.' },
      { name: 'notes', label: 'Notes', type: 'textarea' },
      { name: 'done', label: 'Done', type: 'checkbox', show: (v) => !isRepeat(v) }
    ].filter(Boolean);
  }

  function entryValues(e, defaults) {
    if (!e) {
      const date = defaults.date || dayStr(today());
      const n = dayNum(date);
      return {
        title: '', section: defaults.section || 'personal', repeat: 'none', date, interval: 2, days: [weekday(n)], dayOfMonth: parts(n).d,
        until: '', time: '', endTime: '', amount: null, flow: 'out', payday: false, notes: '', done: false
      };
    }
    const start = e.rule ? e.rule.start : e.date;
    const n = isDate(start) ? dayNum(start) : today();
    return {
      title: e.title, section: e.section, repeat: e.rule ? e.rule.freq : 'none', date: start,
      interval: (e.rule && e.rule.interval) || 2,
      days: (e.rule && e.rule.days) || [weekday(n)],
      dayOfMonth: (e.rule && e.rule.dayOfMonth) || parts(n).d,
      until: (e.rule && e.rule.until) || '', time: e.time || '', endTime: e.endTime || '',
      amount: e.amount == null ? null : e.amount, flow: e.flow || 'out', payday: !!e.payday, notes: e.notes || '', done: !!e.done
    };
  }

  function applyEntry(e, v) {
    e.title = v.title;
    e.section = v.section;
    e.time = v.time || '';
    e.endTime = v.time ? v.endTime || '' : '';
    e.notes = v.notes || '';
    if (!Array.isArray(e.doneDates)) e.doneDates = [];
    if (v.repeat === 'none') {
      e.date = v.date;
      e.rule = null;
      delete e.amountOverrides;
      e.done = !!v.done;
      e.doneDates = [];
    } else {
      const n = dayNum(v.date);
      const rule = { freq: v.repeat, start: v.date };
      if (v.repeat === 'weekly' || v.repeat === 'weeks') rule.days = v.days && v.days.length ? v.days.slice().sort() : [weekday(n)];
      if (v.repeat === 'weeks') rule.interval = Math.max(1, Math.round(v.interval || 2));
      if (v.repeat === 'monthly') rule.dayOfMonth = clamp(Math.round(v.dayOfMonth || parts(n).d), 1, 31);
      if (v.until) rule.until = v.until;
      e.rule = rule;
      e.date = null;
      e.done = false;
    }
    if (v.section === 'money') {
      e.amount = v.amount == null ? null : round2(v.amount);
      e.flow = v.flow === 'in' ? 'in' : 'out';
      e.payday = e.flow === 'in' && !!v.payday;
    } else {
      delete e.amount; delete e.flow; delete e.payday; delete e.amountOverrides;
    }
    return e;
  }

  function editEntry(id, defaults = {}) {
    const e = id ? find('entries', id) : null;
    if (id && !e) return;
    openForm({
      title: e ? 'Edit entry' : defaults.section === 'course' ? 'New deadline' : defaults.section === 'money' ? 'New payment' : 'New entry',
      fields: entryFields(e),
      values: entryValues(e, defaults),
      onSave(v) {
        if (e) applyEntry(e, v);
        else data.entries.push(applyEntry({ id: uid(), doneDates: [], done: false }, v));
      },
      onDelete: e ? () => removeById('entries', e.id) : null,
      deleteLabel: e && e.rule ? 'Delete all repeats' : 'Delete entry'
    });
  }

  function toggleDone(id, date) {
    const e = find('entries', id);
    if (!e) return;
    if (e.rule) {
      const i = e.doneDates.indexOf(date);
      if (i >= 0) e.doneDates.splice(i, 1); else e.doneDates.push(date);
    } else {
      e.done = !e.done;
    }
    save();
    render();
  }

  /* ---------- Account, debt, job, project, goal forms ---------- */

  const ACCOUNT_TYPES = { current: 'Current account', savings: 'Savings', credit: 'Credit card', owed: 'Card or pay later', cash: 'Cash', other: 'Other' };
  const DEBT_FREQ_LABEL = Object.fromEntries(DEBT_FREQS);

  // Keep account names and values on this device. Blank inputs mean "leave as is".
  function balanceValue(text, owed) {
    let s = text.trim().replace(/\u2212/g, '-');
    if (!s) return null;
    s = s.replace(/^(-?)£\s*/, '$1');
    if (/^-?\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(s)) s = s.replace(/,/g, '');
    else if (/^-?\d*,\d{1,2}$/.test(s)) s = s.replace(',', '.');
    if (!/^-?(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(s)) return NaN;
    const n = Number(s);
    if (Math.abs(n) >= 1e10 || (owed && n < 0)) return NaN;
    return round2(n);
  }

  const accountKey = s => String(s).trim().toLowerCase().replace(/\s+/g, ' ');
  function balanceNames(text) {
    const lines = text.trim().split(/\r?\n/);
    if (lines.length !== 2) return null;
    const groups = lines.map(line => line.split(',').map(name => name.trim()).filter(Boolean));
    const names = groups.flat();
    if (groups.some(g => !g.length || g.length > 12) || names.some(n => n.length > 55) ||
        new Set(names.map(accountKey)).size !== names.length) return null;
    return groups;
  }

  function balanceChanges(accounts, rows, stamp) {
    const copy = accounts.slice();
    const names = new Set(copy.map(a => accountKey(a.name)));
    let changes = 0;
    for (const row of rows) {
      const prev = accounts[row.index];
      const name = prev ? prev.name : row.name.trim();
      const value = balanceValue(row.text, row.owed);
      if (value === null && (prev || !name)) continue;
      if (!name) return { row, field:'name', message:'Add a name for this balance.' };
      if (!prev && names.has(accountKey(name))) return { row, field:'name', message:'This account already exists. Update its existing row or use a unique name.' };
      if (!Number.isFinite(value)) return { row, message: row.owed ?
        'Enter the amount owed as zero or more, with up to two decimal places.' :
        'Enter a balance with up to two decimal places.' };
      if (prev) {
        copy[row.index] = { ...prev, balance:value, balanceAt:stamp };
      } else {
        names.add(accountKey(name));
        copy.push({ id:uid(), name, balance:value, type:row.owed ? 'owed' : 'current', include:!row.owed, limit:null, balanceAt:stamp });
      }
      changes++;
    }
    return { accounts:copy, changes };
  }

  function openBalances() {
    const dlg = $('#sheet');
    const original = readKey(STORE_KEY);
    sheetReturnFocus = document.activeElement;
    let serial = 0;
    const rowHTML = (index, owed) => {
      const a = data.accounts[index];
      const id = 'qb-' + (++serial);
      const label = a ? esc(a.name) : owed ? 'Card or plan' : 'Account name';
      const current = a && Number.isFinite(a.balance) ? a.balance.toFixed(2) : '';
      const meta = !a ? '' : a.type === 'owed' ? 'Owed' : a.include ? 'Counted' : 'Not counted';
      return `<div class="qb-row" data-index="${index}" data-owed="${owed ? 1 : 0}">
        ${a ? `<label for="${id}">${label}<small>${meta} · ${esc(money(a.balance))}</small></label>` :
          `<input type="text" class="qb-name" maxlength="55" placeholder="${label}" aria-label="${label} ${serial}" autocomplete="off" autocorrect="off" spellcheck="false">`}
        ${owed ? '' : `<button type="button" class="qb-sign" aria-label="Change sign for ${label}" aria-controls="${id}">±</button>`}
        <input type="text" class="qb-value" inputmode="decimal" enterkeyhint="next" autocomplete="off" id="${id}"
          aria-label="${label} balance" placeholder="${esc(current || '0.00')}">
      </div>`;
    };
    const group = owed => {
      const existing = data.accounts.map((a,i) => ({a,i})).filter(({a}) =>
        (a.type === 'owed' || (a.type === 'credit' && !a.include && a.balance >= 0)) === owed);
      let rows = existing.map(({i}) => rowHTML(i,owed)).join('');
      for (let i = existing.length; i < 3; i++) rows += rowHTML(-1,owed);
      return `<fieldset class="qb-group"><legend>${owed ? 'What you owe' : 'Account balances'}</legend>
        <p>${owed ? 'Enter the amount outstanding. Only scheduled repayments affect the forecast.' :
          'New accounts count towards your forecast. Tap ± for an overdraft.'}</p>
        <div class="qb-rows">${rows}</div>
        <button type="button" class="link-btn" data-more="${owed ? 'owed' : 'cash'}">+ ${owed ? 'Card or plan' : 'Account'}</button></fieldset>`;
    };

    dlg.innerHTML = `<form class="sheet-form qb-form" novalidate autocomplete="off">
      <div class="sheet-head"><button type="button" class="btn-text" data-cancel>Cancel</button>
        <h2 id="sheet-title" autofocus tabindex="-1">Balances</h2>
        <button type="submit" class="btn-text strong">Save</button></div>
      <div class="sheet-body"><div class="form-error" role="alert" hidden></div>
        <p class="qb-intro">Enter amounts in ${esc(data.settings.currency || 'your currency')}. Leave saved balances blank to keep them. Enter 0 to clear one.</p>
        <details class="qb-setup"><summary>Paste account names</summary>
          <label for="qb-names">First line for accounts, second for cards and payment plans. Separate names with commas.</label>
          <textarea id="qb-names" rows="2" maxlength="1500" autocomplete="off" autocorrect="off" spellcheck="false"
            placeholder="Current, Savings&#10;Card, Pay later"></textarea>
          <button type="button" class="btn wide" data-fill>Fill names</button>
          <p role="status" hidden></p>
        </details>
        ${group(false)}${group(true)}
        <button class="btn primary wide" type="submit">Save balances</button></div></form>`;
    const form = $('form', dlg);
    const alert = $('.form-error',form);
    $('[data-cancel]',form).addEventListener('click',closeSheet);
    $('[data-fill]',form).addEventListener('click', () => {
      const setup = $('.qb-setup',form);
      const msg = $('p',setup);
      const groups = balanceNames($('#qb-names',setup).value);
      if (!groups) {
        msg.hidden = false;
        msg.textContent = 'Paste two lines with up to 12 different names on each line.';
        return;
      }
      const known = new Set([...data.accounts.map(a => accountKey(a.name)), ...$$('.qb-name',form).map(i => accountKey(i.value))]);
      const lists = $$('.qb-rows',form);
      let added = 0;
      groups.forEach((names,i) => {
        const list = lists[i];
        for (const name of names) {
          if (known.has(accountKey(name))) continue;
          let input = $$('.qb-name',list).find(el => !el.value.trim() && !$('.qb-value',el.parentElement).value.trim());
          if (!input) {
            list.insertAdjacentHTML('beforeend',rowHTML(-1,i === 1));
            input = $('.qb-name',list.lastElementChild);
          }
          input.value = name;
          added++;
        }
      });
      setup.open = false;
      msg.hidden = true;
      alert.hidden = true;
      $('#qb-names',setup).value = '';
      toast(added ? 'Names added. Enter their balances and save.' : 'These names are already listed.');
    });
    for (const b of $$('[data-more]',form)) b.addEventListener('click', () => {
      const list = b.previousElementSibling;
      list.insertAdjacentHTML('beforeend',rowHTML(-1,b.dataset.more === 'owed'));
      $('.qb-name',list.lastElementChild).focus();
    });
    form.addEventListener('click', e => {
      if (!e.target.matches('.qb-sign')) return;
      const el = e.target.nextElementSibling;
      const amount = el.value.trim() || (el.closest('.qb-row').dataset.index === '-1' ? '' : el.placeholder);
      el.value = amount.startsWith('-') ? amount.slice(1) : '-' + amount;
      el.focus();
    });
    form.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || !e.target.matches('input')) return;
      const inputs = $$('input',form);
      const next = inputs[inputs.indexOf(e.target)+1];
      if (next) { e.preventDefault(); next.focus(); }
    });
    form.addEventListener('submit', ev => {
      ev.preventDefault();
      const show = (msg, input) => {
        alert.textContent = msg;
        alert.hidden = false;
        if (input) { input.setAttribute('aria-invalid','true'); input.focus(); }
        alert.scrollIntoView({block:'center'});
      };
      for (const el of $$('[aria-invalid]',form)) el.removeAttribute('aria-invalid');
      if (readKey(STORE_KEY) !== original) return show('Your planner changed elsewhere. Cancel and reopen the planner before saving.');
      const rows = $$('.qb-row',form).map(el => ({
        el, index:Number(el.dataset.index), owed:el.dataset.owed === '1',
        name:$('.qb-name',el)?.value || '', text:$('.qb-value',el).value
      }));
      const result = balanceChanges(data.accounts,rows,new Date().toISOString());
      if (result.message) {
        const row = result.row;
        return show(result.message, $(result.field === 'name' ? '.qb-name' : '.qb-value',row.el));
      }
      if (!result.changes) { closeSheet(); return; }
      const next = { ...data, accounts:result.accounts };
      if (!persist(next)) return show('Storage is full or blocked. No changes saved.');
      data = next;
      closeSheet();
      render();
      toast(result.changes === 1 ? 'Balance updated' : result.changes + ' balances updated');
    });
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open','');
    dlg.scrollTop = 0;
  }

  function editAccount(id) {
    const a = id ? find('accounts', id) : null;
    openForm({
      title: a ? 'Edit account' : 'New account',
      fields: [
        { name: 'name', label: 'Name', type: 'text', required: true },
        { name: 'type', label: 'Type', type: 'select', options: Object.entries(ACCOUNT_TYPES) },
        { name: 'balance', label: 'Balance', type: 'signed', required: true, hint: 'Use a minus sign for an overdrawn balance.' },
        { name: 'limit', label: 'Limit (optional)', type: 'money', hint: 'Credit limit or arranged overdraft.' },
        { name: 'include', label: 'Count in Money totals', type: 'checkbox', show: v => v.type !== 'owed', hint: 'Counted balances are the starting figure for "left after" in the 30-day list.' },
        { name: '_owed', type: 'note', show: v => v.type === 'owed', text: 'Enter what you owe as a positive amount. Only scheduled repayments affect the forecast.' }
      ],
      values: a || { name: '', type: 'current', balance: '', limit: null, include: true },
      onSave(v) {
        const rec = a || { id: uid() };
        if (v.type === 'owed' && v.balance < 0) return 'Enter a positive amount owed, or zero.';
        if (!a || rec.balance !== round2(v.balance)) rec.balanceAt = new Date().toISOString();
        Object.assign(rec, { name: v.name, type: v.type, balance: round2(v.balance), limit: v.limit == null ? null : round2(v.limit), include: v.type !== 'owed' && !!v.include });
        if (!a) data.accounts.push(rec);
      },
      onDelete: a ? () => removeById('accounts', a.id) : null,
      deleteLabel: 'Delete account'
    });
  }

  // Edit one date of a repeating money entry without touching the series.
  function editOccurrence(id, date) {
    const e = find('entries', id);
    if (!e) return;
    const when = fmtDate(dayNum(date), true);
    openForm({
      title: `${e.title}, ${when}`,
      fields: [
        { type: 'note', name: '_note', text: `This changes ${when} only. Every other date keeps the usual amount (${e.amount != null ? money(e.amount) : 'not set'}).` },
        { name: 'amount', label: 'Amount on this date', type: 'money', placeholder: e.amount != null ? e.amount.toFixed(2) : '0.00', hint: 'Leave blank to use the usual amount.', check: (val) => (val != null && val < 0 ? 'Enter the amount without a minus sign.' : null) }
      ],
      values: { amount: overrideOf(e, date) },
      onSave(v) {
        if (v.amount == null) {
          if (e.amountOverrides) {
            delete e.amountOverrides[date];
            if (!Object.keys(e.amountOverrides).length) delete e.amountOverrides;
          }
        } else {
          e.amountOverrides = Object.assign({}, e.amountOverrides, { [date]: round2(v.amount) });
        }
      },
      extra: { label: 'Edit every repeat instead', onClick: () => editEntry(id) }
    });
  }

  function editDebt(id) {
    const d = id ? find('debts', id) : null;
    openForm({
      title: d ? 'Edit debt' : 'New debt',
      fields: [
        { name: 'name', label: 'Name', type: 'text', required: true, placeholder: 'e.g. Klarna, trainers' },
        { name: 'instalment', label: 'Instalment amount', type: 'money', required: true, check: (val) => (val != null && val <= 0 ? 'Instalment amount must be more than 0.' : null) },
        { name: 'total', label: 'Number of instalments', type: 'number', min: 1, max: 600, step: 1, required: true, check: (val) => (val != null && (val < 1 || val > 600 || val % 1) ? 'Number of instalments must be a whole number from 1 to 600.' : null) },
        { name: 'firstDue', label: 'First instalment due', type: 'date', required: true },
        { name: 'frequency', label: 'Frequency', type: 'select', options: DEBT_FREQS },
        d ? null : { name: 'alreadyPaid', label: 'Instalments already paid', type: 'number', min: 0, step: 1, hint: 'These are marked paid on their due dates.', check: (val, all) => (val != null && (val < 0 || val % 1 || (all.total && val > all.total)) ? 'Already paid must be a whole number, no more than the number of instalments.' : null) },
        { name: 'finalAmount', label: 'Last instalment amount (optional)', type: 'money', hint: 'Only if the last instalment is a different amount.' }
      ].filter(Boolean),
      values: d || { name: '', instalment: null, total: null, firstDue: dayStr(today()), frequency: 'monthly', alreadyPaid: 0, finalAmount: null },
      onSave(v) {
        const rec = d || { id: uid(), paid: {} };
        Object.assign(rec, {
          name: v.name, instalment: round2(v.instalment), total: Math.round(v.total), firstDue: v.firstDue, frequency: v.frequency,
          finalAmount: v.finalAmount == null ? null : round2(v.finalAmount), anchorDay: parts(dayNum(v.firstDue)).d
        });
        if (!rec.paid || typeof rec.paid !== 'object') rec.paid = {};
        if (!d && v.alreadyPaid) for (const i of debtSchedule(rec).slice(0, v.alreadyPaid)) rec.paid[i.k] = dayStr(i.n);
        for (const k of Object.keys(rec.paid)) if (Number(k) > rec.total) delete rec.paid[k];
        if (!d) data.debts.push(rec);
      },
      onDelete: d ? () => removeById('debts', d.id) : null,
      deleteLabel: 'Delete debt'
    });
  }

  function toggleInstalment(id, k) {
    const d = find('debts', id);
    if (!d) return;
    if (!d.paid || typeof d.paid !== 'object') d.paid = {};
    const wasPaid = !!d.paid[k];
    if (wasPaid) delete d.paid[k]; else d.paid[k] = dayStr(today());
    save();
    render();
    toast(`${d.name}: instalment ${k} ${wasPaid ? 'marked not paid' : 'marked paid'}`);
  }

  function editJob(id) {
    const j = id ? find('jobs', id) : null;
    openForm({
      title: j ? 'Edit job' : 'New job',
      fields: [
        { name: 'company', label: 'Company', type: 'text', required: true },
        { name: 'role', label: 'Role', type: 'text' },
        { name: 'link', label: 'Link', type: 'url', placeholder: 'https://' },
        { name: 'applied', label: 'Date applied', type: 'date' },
        { name: 'status', label: 'Status', type: 'select', options: JOB_STATUS },
        { name: 'followUp', label: 'Follow-up date', type: 'date' },
        { name: 'notes', label: 'Notes', type: 'textarea' }
      ],
      values: j || { company: '', role: '', link: '', applied: dayStr(today()), status: 'applied', followUp: dayStr(today() + 7), notes: '' },
      onSave(v) {
        const rec = j || { id: uid() };
        Object.assign(rec, v);
        delete rec.example;
        if (!j) data.jobs.push(rec);
      },
      onDelete: j ? () => removeById('jobs', j.id) : null,
      deleteLabel: 'Delete job'
    });
  }

  function editProject(id) {
    const p = id ? find('projects', id) : null;
    openForm({
      title: p ? 'Edit project' : 'New project',
      fields: [
        { name: 'name', label: 'Project', type: 'text', required: true },
        { name: 'nextAction', label: 'Next action', type: 'text', hint: 'The very next physical thing to do.' },
        { name: 'status', label: 'Status', type: 'select', options: PROJECT_STATUS },
        { name: 'notes', label: 'Notes', type: 'textarea' }
      ],
      values: p || { name: '', nextAction: '', status: 'active', notes: '' },
      onSave(v) {
        const rec = p || { id: uid() };
        Object.assign(rec, v);
        delete rec.example;
        if (!p) data.projects.push(rec);
      },
      onDelete: p ? () => removeById('projects', p.id) : null,
      deleteLabel: 'Delete project'
    });
  }

  function editGoal(id) {
    const g = id ? find('goals', id) : null;
    openForm({
      title: g ? 'Edit goal' : 'New goal',
      fields: [
        { name: 'title', label: 'Goal', type: 'text', required: true },
        { name: 'current', label: 'Current value', type: 'signed' },
        { name: 'target', label: 'Target', type: 'signed', required: true, check: (val) => (val != null && val <= 0 ? 'Target must be more than 0.' : null) },
        { name: 'unit', label: 'Unit (optional)', type: 'text', placeholder: 'km, books, £' },
        { name: 'date', label: 'Target date', type: 'date' },
        { name: 'notes', label: 'Notes', type: 'textarea' }
      ],
      values: g || { title: '', current: 0, target: null, unit: '', date: '2027-12-31', notes: '' },
      onSave(v) {
        const rec = g || { id: uid() };
        Object.assign(rec, v, { current: v.current == null ? 0 : v.current });
        delete rec.example;
        if (!g) data.goals.push(rec);
      },
      onDelete: g ? () => removeById('goals', g.id) : null,
      deleteLabel: 'Delete goal'
    });
  }

  /* ================================================================
     Export / import
     ================================================================ */

  // Save a text file. In an iPhone home-screen app a share sheet ("Save to
  // Files") is more reliable than a download link.
  function saveFile(name, text, done) {
    const blob = new Blob([text], { type: 'application/json' });
    if (window.navigator.standalone === true && typeof File === 'function' && navigator.canShare) {
      const file = new File([blob], name, { type: 'application/json' });
      if (navigator.canShare({ files: [file] })) {
        navigator.share({ files: [file], title: name }).then(done).catch(() => {});
        return;
      }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
    done();
  }

  function exportData() {
    const payload = { app: 'planner-2027', schema: SCHEMA, exportedAt: new Date().toISOString(), data };
    saveFile(`planner-2027-backup-${dayStr(today())}.json`, JSON.stringify(payload, null, 2), () => {
      writeKey(EXPORT_KEY, new Date().toISOString());
      render();
      toast('Backup exported');
    });
  }

  function downloadCopy(key) {
    const copy = readJSON(key);
    if (!copy || typeof copy.raw !== 'string') return;
    // The stored text is saved exactly as it was kept.
    saveFile(`planner-2027-${key === UNREADABLE_KEY ? 'unreadable' : 'before-update'}-${String(copy.savedAt).slice(0, 10)}.json`, copy.raw, () => toast('Copy saved'));
  }

  function restoreCopy(key) {
    const copy = readJSON(key);
    if (!copy || typeof copy.raw !== 'string') return;
    let restored;
    try {
      const parsed = JSON.parse(copy.raw);
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.entries)) throw new Error('bad');
      restored = migrate(parsed);
    } catch (err) {
      toast('That copy cannot be read by this version. Download it instead.');
      return;
    }
    if (!confirm('Replace everything on this device with this copy? Export a backup first if you want to keep what is here now.')) return;
    data = restored;
    save();
    applyTheme();
    render();
    toast('Copy restored');
  }

  async function importJSON(file) {
    let obj;
    try { obj = JSON.parse(await file.text()); } catch (e) { toast('That file is not valid JSON.'); return; }
    const d = obj && obj.app === 'planner-2027' ? obj.data : obj;
    if (!d || !Array.isArray(d.entries)) { toast('That file is not a Planner backup.'); return; }
    const when = obj.exportedAt ? ` from ${new Date(obj.exportedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}` : '';
    if (!confirm(`Replace everything on this device with the backup${when}?`)) return;
    data = normalize(d);
    save();
    applyTheme();
    render();
    toast('Backup imported');
  }

  /* ================================================================
     Bank CSV import
     ================================================================ */

  function parseCSV(text) {
    text = text.replace(/^﻿/, '');
    const firstLines = text.split(/\r?\n/).slice(0, 5).join('\n');
    const delim = [',', ';', '\t'].map((d) => [d, firstLines.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (inQuotes) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
        } else field += c;
      } else if (c === '"') inQuotes = true;
      else if (c === delim) { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(field); rows.push(row); row = []; field = '';
      } else field += c;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows.filter((r) => r.some((c) => c.trim() !== '')).map((r) => r.map((c) => c.trim()));
  }

  function parseAmount(s) {
    if (s == null) return null;
    let t = String(s).trim();
    if (!t) return null;
    let neg = false;
    if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1); }
    if (/^[-−]/.test(t.replace(/^[^\d\-−]+/, '')) || /^[-−]/.test(t) || /-$/.test(t)) neg = !neg;
    t = t.replace(/[^\d.,]/g, '');
    if (!t) return null;
    const lc = t.lastIndexOf(',');
    const ld = t.lastIndexOf('.');
    if (lc > ld) {
      t = t.length - lc - 1 <= 2 ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
    } else {
      t = t.replace(/,/g, '');
    }
    const n = parseFloat(t);
    if (!Number.isFinite(n)) return null;
    return neg ? -n : n;
  }

  function parseBankDate(s, fmt) {
    s = String(s || '').trim();
    const mk = (y, m, d) => {
      if (y < 100) y += 2000;
      if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null;
      return `${y}-${pad(m)}-${pad(d)}`;
    };
    const monthIdx = (name) => MON_SHORT.findIndex((m) => m.toLowerCase() === name.slice(0, 3).toLowerCase()) + 1;
    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (m) return mk(+m[1], +m[2], +m[3]);
    m = s.match(/^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{2,4})/);
    if (m) {
      const a = +m[1]; const b = +m[2]; const y = +m[3];
      return fmt === 'mdy' ? mk(y, a, b) : mk(y, b, a);
    }
    m = s.match(/^(\d{1,2})[ -]([A-Za-z]{3,})[ -,]*(\d{2,4})/);
    if (m && monthIdx(m[2])) return mk(+m[3], monthIdx(m[2]), +m[1]);
    m = s.match(/^([A-Za-z]{3,})\.? (\d{1,2}),? (\d{4})/);
    if (m && monthIdx(m[1])) return mk(+m[3], monthIdx(m[1]), +m[2]);
    return null;
  }

  function detectDateFormat(values) {
    for (const s of values) {
      const m = String(s).trim().match(/^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{2,4})/);
      if (!m) continue;
      if (+m[1] > 12) return 'dmy';
      if (+m[2] > 12) return 'mdy';
    }
    return 'dmy';
  }

  function guessColumns(header) {
    const find = (re, not) => header.findIndex((h, i) => re.test(h) && i !== not);
    const date = find(/date/i);
    const desc = find(/desc|narrat|detail|payee|merchant|memo|name|reference/i, date);
    let amount = find(/^amount|amount|value/i);
    let out = -1;
    if (amount < 0) {
      amount = find(/paid in|money in|credit|deposit/i);
      out = find(/paid out|money out|debit|withdraw/i);
    }
    return { date, desc, amount, out };
  }

  function csvHeaderAndRows(c) {
    const rows = c.rows.slice(c.skip);
    const width = Math.max(0, ...rows.slice(0, 20).map((r) => r.length));
    const header = c.hasHeader && rows.length
      ? Array.from({ length: width }, (_, i) => rows[0][i] || `Column ${i + 1}`)
      : Array.from({ length: width }, (_, i) => `Column ${i + 1}`);
    return { header, body: c.hasHeader ? rows.slice(1) : rows };
  }

  function csvTransactions(c) {
    const { body } = csvHeaderAndRows(c);
    const fmt = c.fmt === 'auto' ? detectDateFormat(body.map((r) => r[c.map.date] || '')) : c.fmt;
    const ok = [];
    const bad = [];
    for (const r of body) {
      const date = c.map.date >= 0 ? parseBankDate(r[c.map.date], fmt) : null;
      let amount = c.map.amount >= 0 ? parseAmount(r[c.map.amount]) : null;
      if (c.map.out >= 0) {
        const out = parseAmount(r[c.map.out]);
        if (out != null) amount = (amount || 0) - Math.abs(out);
      }
      const description = c.map.desc >= 0 ? r[c.map.desc] || '' : '';
      const tx = { date, description, amount: amount == null ? null : round2(amount) };
      (date && tx.amount != null ? ok : bad).push(tx);
    }
    return { ok, bad, fmt };
  }

  function csvMapperHTML() {
    const c = ui.csv;
    if (!c) return '';
    const { header } = csvHeaderAndRows(c);
    const colOptions = (sel, allowNone) => (allowNone ? `<option value="-1" ${sel < 0 ? 'selected' : ''}>None</option>` : '') +
      header.map((h, i) => `<option value="${i}" ${sel === i ? 'selected' : ''}>${esc(h)}</option>`).join('');
    const { ok, bad, fmt } = csvTransactions(c);
    const preview = ok.slice(0, 5).concat(bad.slice(0, ok.length ? 2 : 5));
    return `<div class="csv-map">
      <p style="margin:12px 0 0"><b>${esc(c.name)}</b> · ${c.rows.length} rows</p>
      <div class="field"><label for="csv-skip">Rows to skip before the header</label><input type="number" id="csv-skip" data-csv="skip" min="0" step="1" value="${c.skip}"></div>
      <div class="field"><label class="switch"><input type="checkbox" data-csv="hasHeader" ${c.hasHeader ? 'checked' : ''}><span>First row is column names</span></label></div>
      <div class="field"><label for="csv-date">Date column</label><select id="csv-date" data-csv="date">${colOptions(c.map.date, false)}</select></div>
      <div class="field"><label for="csv-fmt">Date format</label><select id="csv-fmt" data-csv="fmt">
        ${[['auto', `Detect (${fmt === 'mdy' ? 'month first' : 'day first'})`], ['dmy', 'Day/Month/Year'], ['mdy', 'Month/Day/Year']].map(([v, l]) => `<option value="${v}" ${c.fmt === v ? 'selected' : ''}>${l}</option>`).join('')}
      </select></div>
      <div class="field"><label for="csv-desc">Description column</label><select id="csv-desc" data-csv="desc">${colOptions(c.map.desc, true)}</select></div>
      <div class="field"><label for="csv-amount">Amount column</label><select id="csv-amount" data-csv="amount">${colOptions(c.map.amount, false)}</select>
        <p class="hint">If your bank splits money in and money out, pick the money in column here and the money out column below.</p></div>
      <div class="field"><label for="csv-out">Money out column (optional)</label><select id="csv-out" data-csv="out">${colOptions(c.map.out, true)}</select></div>
      <div class="table-wrap"><table><thead><tr><th>Date</th><th>Description</th><th class="num">Amount</th></tr></thead><tbody>
        ${preview.map((x) => `<tr><td class="date ${x.date ? '' : 'bad'}">${x.date ? esc(fmtDate(dayNum(x.date), true)) : 'Unreadable'}</td><td>${esc(x.description)}</td><td class="num ${x.amount == null ? 'bad' : ''}">${x.amount == null ? 'Unreadable' : esc(money(x.amount))}</td></tr>`).join('')}
      </tbody></table></div>
      <p style="margin:0">${ok.length} ${ok.length === 1 ? 'row' : 'rows'} ready${bad.length ? `, ${bad.length} ${bad.length === 1 ? 'row' : 'rows'} will be skipped because the date or amount could not be read` : ''}.</p>
      <div class="btn-row">
        <button type="button" class="btn primary" data-action="csv-import" ${ok.length ? '' : 'disabled'}>Import ${ok.length} transactions</button>
        <button type="button" class="btn" data-action="csv-cancel">Cancel</button>
      </div>
    </div>`;
  }

  async function loadCSV(file) {
    const text = await file.text();
    const rows = parseCSV(text);
    if (!rows.length) { toast('That file has no rows.'); return; }
    const c = { name: file.name, rows, skip: 0, hasHeader: true, fmt: 'auto', map: { date: -1, desc: -1, amount: -1, out: -1 } };
    remapCSV(c);
    ui.csv = c;
    $('#csv-mapper').innerHTML = csvMapperHTML();
  }

  function remapCSV(c) {
    const { header } = csvHeaderAndRows(c);
    const g = c.hasHeader ? guessColumns(header) : { date: -1, desc: -1, amount: -1, out: -1 };
    c.map = {
      date: g.date >= 0 ? g.date : 0,
      desc: g.desc >= 0 ? g.desc : Math.min(1, header.length - 1),
      amount: g.amount >= 0 ? g.amount : header.length - 1,
      out: g.out
    };
  }

  function onCSVControl(el) {
    const c = ui.csv;
    if (!c) return;
    const key = el.dataset.csv;
    if (key === 'skip') { c.skip = clamp(parseInt(el.value, 10) || 0, 0, Math.max(0, c.rows.length - 1)); remapCSV(c); }
    else if (key === 'hasHeader') { c.hasHeader = el.checked; remapCSV(c); }
    else if (key === 'fmt') c.fmt = el.value;
    else c.map[key] = parseInt(el.value, 10);
    const focusId = el.id;
    $('#csv-mapper').innerHTML = csvMapperHTML();
    if (focusId) { const again = document.getElementById(focusId); if (again) again.focus(); }
  }

  function importCSV() {
    const c = ui.csv;
    if (!c) return;
    const { ok } = csvTransactions(c);
    if (!ok.length) return;
    const batch = { id: uid(), name: c.name, importedAt: new Date().toISOString(), count: ok.length };
    data.csvBatches.push(batch);
    for (const tx of ok) data.transactions.push({ id: uid(), batch: batch.id, date: tx.date, description: tx.description, amount: tx.amount });
    ui.csv = null;
    if (save()) toast(`Imported ${ok.length} transactions`);
    render();
  }

  /* ================================================================
     Theme, toast, events, startup
     ================================================================ */

  const THEME_BG = { light: '#f5f5f2', dark: '#161715', pink: '#fbf0f4', beige: '#f3ede2', green: '#edf5ef' };

  function applyTheme() {
    const t = data.settings.theme;
    const root = document.documentElement;
    const named = Object.prototype.hasOwnProperty.call(THEME_BG, t);
    if (named) root.setAttribute('data-theme', t); else root.removeAttribute('data-theme');
    $$('meta[name="theme-color"]').forEach((m, i) => {
      m.setAttribute('content', named ? THEME_BG[t] : i === 0 ? THEME_BG.light : THEME_BG.dark);
    });
  }

  var toastTimer = null; // var: toast() may run while data is still loading
  function toast(msg) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  document.addEventListener('click', (ev) => {
    const scrollLink = ev.target.closest('a[data-scroll]');
    if (scrollLink) ui.scrollTo = scrollLink.dataset.scroll;
    const el = ev.target.closest('[data-action]');
    if (!el) return;
    const { action, id, date, section } = el.dataset;
    switch (action) {
      case 'toggle': toggleDone(id, date); break;
      case 'add-entry': editEntry(null, { date, section }); break;
      case 'edit-entry': {
        const e = find('entries', id);
        if (e && e.rule && e.section === 'money' && date) editOccurrence(id, date); else editEntry(id);
        break;
      }
      case 'week-prev': shiftWeek(-1); break;
      case 'week-next': shiftWeek(1); break;
      case 'week-today': ui.weekStart = mondayOf(today()); render(); break;
      case 'quick-balances': openBalances(); break;
      case 'add-account': editAccount(null); break;
      case 'edit-account': editAccount(id); break;
      case 'add-debt': editDebt(null); break;
      case 'edit-debt': editDebt(id); break;
      case 'debt-toggle': toggleInstalment(id, Number(el.dataset.k)); break;
      case 'add-job': editJob(null); break;
      case 'edit-job': editJob(id); break;
      case 'job-filter': ui.jobFilter = el.dataset.value; render(); break;
      case 'add-project': editProject(null); break;
      case 'edit-project': editProject(id); break;
      case 'add-goal': editGoal(null); break;
      case 'edit-goal': editGoal(id); break;
      case 'export': exportData(); break;
      case 'dismiss-notice': try { localStorage.removeItem(NOTICE_KEY); } catch (err) { /* ignore */ } render(); break;
      case 'copy-download': downloadCopy(el.dataset.key); break;
      case 'copy-restore': restoreCopy(el.dataset.key); break;
      case 'import': $('#file-json').click(); break;
      case 'csv-pick': $('#file-csv').click(); break;
      case 'csv-import': importCSV(); break;
      case 'csv-cancel': ui.csv = null; $('#csv-mapper').innerHTML = ''; break;
      case 'csv-delete-batch': {
        const b = find('csvBatches', id);
        if (b && confirm(`Remove ${b.count} transactions imported from ${b.name}?`)) {
          data.transactions = data.transactions.filter((x) => x.batch !== id);
          removeById('csvBatches', id);
          save(); render();
        }
        break;
      }
      case 'tx-more': ui.txLimit += 200; $('#tx-list').innerHTML = txListHTML(); break;
      case 'wipe':
        if (confirm('Delete all planner data on this device? Export a backup first if you want to keep it.') && confirm('Are you sure? This cannot be undone.')) {
          const settings = data.settings;
          data = emptyData();
          data.settings = settings;
          save(); render(); toast('All data deleted');
        }
        break;
      default: break;
    }
  });

  document.addEventListener('change', (ev) => {
    const el = ev.target;
    if (el.dataset.setting) {
      if (el.dataset.setting === 'theme') { data.settings.theme = el.value; applyTheme(); }
      if (el.dataset.setting === 'currency') data.settings.currency = el.value.trim();
      save();
      return;
    }
    if (el.dataset.csv) onCSVControl(el);
  });

  $('#file-json').addEventListener('change', (ev) => {
    const f = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    if (f) importJSON(f);
  });
  $('#file-csv').addEventListener('change', (ev) => {
    const f = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    if (f) loadCSV(f).catch(() => toast('Could not read that file.'));
  });

  // Week: swipe left/right on touch screens, arrow keys on a keyboard.
  let touch = null;
  const mainEl = $('#main');
  mainEl.addEventListener('touchstart', (ev) => {
    if (currentRoute() !== 'week' || ev.touches.length !== 1) { touch = null; return; }
    touch = { x: ev.touches[0].clientX, y: ev.touches[0].clientY, t: Date.now() };
  }, { passive: true });
  mainEl.addEventListener('touchend', (ev) => {
    if (!touch) return;
    const dx = ev.changedTouches[0].clientX - touch.x;
    const dy = ev.changedTouches[0].clientY - touch.y;
    const quick = Date.now() - touch.t < 800;
    touch = null;
    if (quick && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) shiftWeek(dx < 0 ? 1 : -1);
  }, { passive: true });
  document.addEventListener('keydown', (ev) => {
    if (currentRoute() !== 'week' || $('#sheet').open) return;
    if (/input|select|textarea/i.test(ev.target.tagName)) return;
    if (ev.key === 'ArrowLeft') shiftWeek(-1);
    if (ev.key === 'ArrowRight') shiftWeek(1);
  });

  document.addEventListener('toggle', (ev) => {
    const el = ev.target;
    if (el.matches && el.matches('details[data-debt]')) {
      if (el.open) ui.openDebts.add(el.dataset.debt); else ui.openDebts.delete(el.dataset.debt);
    }
  }, true);

  $('#sheet').addEventListener('cancel', () => setTimeout(closeSheet, 0));

  window.addEventListener('hashchange', () => { closeSheet(); render(); window.scrollTo(0, 0); });

  // If the app is left open past midnight, refresh the dates on return.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && today() !== ui.renderedDay && !$('#sheet').open) {
      if (ui.weekStart === mondayOf(ui.renderedDay)) ui.weekStart = mondayOf(today());
      render();
    }
  });

  // Another tab or window saved changes: reload them.
  window.addEventListener('storage', (ev) => {
    if (ev.key === STORE_KEY && ev.newValue && !$('#sheet').open) {
      try { data = normalize(JSON.parse(ev.newValue)); applyTheme(); render(); } catch (e) { /* ignore */ }
    }
  });

  $('#settings-link').innerHTML = icon('settings');
  applyTheme();
  render();

  // Offline support. Service workers only run over http(s), not file://.
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('service-worker.js').catch(() => {});
    });
  }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

  // Small read-only hook used by the local test script.
  window.planner = {
    version: APP_VERSION,
    occurrences: (from, to) => occurrences(dayNum(from), dayNum(to)).map((o) => ({ title: o.e.title, date: o.date, time: o.e.time || '' })),
    goToWeek: (dateStr) => { ui.weekStart = mondayOf(dayNum(dateStr)); location.hash = '#week'; render(); },
    moneyPlan: () => moneyPlan().items.map((i) => ({ date: dayStr(i.n), kind: i.kind, title: i.title, detail: i.detail || '', amount: i.amount, overridden: !!i.overridden, overdue: !!i.overdue, total: i.total, left: i.left, beforePayday: i.beforePayday }))
  };
})();
