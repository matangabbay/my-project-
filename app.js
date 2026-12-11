'use strict';
/*
 * שעות עבודה – אפליקציה למעקב שעות לפי לקוח.
 * כל הנתונים נשמרים בטלפון (localStorage) תחת המפתח STORAGE_KEY.
 *
 * מבנה הנתונים:
 *   clients: [{ id, name, rate (מחיר לשעה או null), phone, email, notes }]
 *   tasks:   [{ id, clientId, name, status todo|doing|waiting|done, done (=status done), waitingSince,
 *              subtasks [{id, name, done}], due "YYYY-MM-DD"|null, dueTime "HH:MM"|null, priority high|normal|low }]
 *   entries: [{ id, clientId, taskId|null, date "YYYY-MM-DD", sec (משך בשניות), note }]
 *   timer:   { clientId, taskId|null, startedAt (זמן התחלה), snoozeUntil } או null
 *   meta:    { lastBackupAt, backupSnoozeUntil, badge, last {clientId, taskId, at} } – הגדרות, תזכורות ועבודה אחרונה
 *
 * הטיימר שומר רק את שעת ההתחלה, ולכן הוא "ממשיך לספור" גם כשהאפליקציה סגורה:
 * בכל פתיחה מחשבים כמה זמן עבר מאז.
 */

const STORAGE_KEY = 'work-hours-data-v1';
const APP_VERSION = '1.3.0';

/* ---------- כלי עזר ---------- */
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => Array.from(el.querySelectorAll(sel));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const pad = (n) => String(n).padStart(2, '0');
const dateStr = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const monthOf = (ds) => ds.slice(0, 7);
const parseDate = (ds) => { const [y, m, d] = ds.split('-').map(Number); return new Date(y, m - 1, d); };
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const isTime = (v) => typeof v === 'string' && /^\d{2}:\d{2}$/.test(v);
const DAY_MS = 86400000;
const daysUntil = (ds) => Math.round((parseDate(ds) - parseDate(dateStr())) / DAY_MS);

function toNum(v) {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

const moneyFmt = new Intl.NumberFormat('he-IL', { style: 'currency', currency: 'ILS', maximumFractionDigits: 2 });
const money = (n) => moneyFmt.format(n);

/** משך בשניות -> "ש:דד" */
function fmtDur(sec) {
  const m = Math.round(sec / 60);
  return `${Math.floor(m / 60)}:${pad(m % 60)}`;
}
/** משך בשניות -> "ש:דד:שש" (לטיימר) */
function fmtClock(sec) {
  sec = Math.max(0, Math.floor(sec));
  return `${Math.floor(sec / 3600)}:${pad(Math.floor(sec / 60) % 60)}:${pad(sec % 60)}`;
}
const fmtHours = (sec) => (sec / 3600).toFixed(2);
const fmtDate = (ds) => { const [y, m, d] = ds.split('-'); return `${d}/${m}/${y}`; };
const fmtDay = (ds) => parseDate(ds).toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const fmtMonth = (mk) => { const [y, m] = mk.split('-').map(Number); return new Date(y, m - 1, 1).toLocaleDateString('he-IL', { month: 'long', year: 'numeric' }); };
function shiftMonth(mk, delta) {
  const [y, m] = mk.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

const ICON_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z"/></svg>';
const ICON_TRASH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3h6l1 2h4v2H4V5h4l1-2zm-3 6h12l-1 11a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2L6 9zm4 2v8h2v-8h-2zm4 0v8h2v-8h-2z"/></svg>';
const ICON_STOP = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2.5"/></svg>';

/* ---------- שמירה וטעינה ---------- */
function emptyMeta() { return { lastBackupAt: Date.now(), backupSnoozeUntil: 0, badge: false }; }
function emptyData() { return { version: 1, clients: [], tasks: [], entries: [], timer: null, meta: emptyMeta() }; }
const STATUSES = {
  doing: { label: 'בעבודה', icon: '🔨', rank: 0 },
  todo: { label: 'לביצוע', icon: '📝', rank: 1 },
  waiting: { label: 'ממתין ללקוח', icon: '⏳', rank: 2 },
  done: { label: 'הושלם', icon: '✅', rank: 3 },
};
/** שינוי סטטוס משימה (שומר גם מתי התחילה ההמתנה ללקוח) */
function setStatus(t, st) {
  if (st === 'waiting' && t.status !== 'waiting') t.waitingSince = Date.now();
  if (st !== 'waiting') t.waitingSince = null;
  t.status = st;
  t.done = st === 'done';
}
const PRIORITIES = { high: { label: 'גבוהה', rank: 0 }, normal: { label: 'רגילה', rank: 1 }, low: { label: 'נמוכה', rank: 2 } };

/** מנקה ובודק נתונים (גם בטעינה וגם בשחזור מגיבוי) */
function normalize(d) {
  const out = emptyData();
  if (!d || typeof d !== 'object') return out;
  out.clients = (Array.isArray(d.clients) ? d.clients : [])
    .filter((c) => c && c.id && typeof c.name === 'string')
    .map((c) => ({
      id: String(c.id), name: c.name, rate: toNum(c.rate),
      phone: String(c.phone || ''), email: String(c.email || ''), notes: String(c.notes || ''),
    }));
  const clientIds = new Set(out.clients.map((c) => c.id));
  out.tasks = (Array.isArray(d.tasks) ? d.tasks : [])
    .filter((t) => t && t.id && clientIds.has(String(t.clientId)))
    .map((t) => ({
      id: String(t.id), clientId: String(t.clientId), name: String(t.name || ''),
      status: STATUSES[t.status] ? t.status : (t.done ? 'done' : 'todo'),
      done: STATUSES[t.status] ? t.status === 'done' : !!t.done,
      waitingSince: t.status === 'waiting' ? (Number(t.waitingSince) || Date.now()) : null,
      subtasks: (Array.isArray(t.subtasks) ? t.subtasks : [])
        .filter((x) => x && x.id && typeof x.name === 'string')
        .map((x) => ({ id: String(x.id), name: x.name, done: !!x.done })),
      due: isDate(t.due) ? t.due : null, dueTime: isTime(t.dueTime) ? t.dueTime : null,
      priority: PRIORITIES[t.priority] ? t.priority : 'normal',
    }));
  const taskIds = new Set(out.tasks.map((t) => t.id));
  out.entries = (Array.isArray(d.entries) ? d.entries : [])
    .filter((e) => e && e.id && clientIds.has(String(e.clientId)) && /^\d{4}-\d{2}-\d{2}$/.test(e.date) && Number(e.sec) > 0)
    .map((e) => ({
      id: String(e.id), clientId: String(e.clientId),
      taskId: taskIds.has(String(e.taskId)) ? String(e.taskId) : null,
      date: e.date, sec: Math.round(Number(e.sec)), note: String(e.note || ''),
      createdAt: Number(e.createdAt) || 0,
    }));
  const t = d.timer;
  if (t && clientIds.has(String(t.clientId)) && Number(t.startedAt) > 0) {
    out.timer = {
      clientId: String(t.clientId), taskId: taskIds.has(String(t.taskId)) ? String(t.taskId) : null,
      startedAt: Number(t.startedAt), snoozeUntil: Number(t.snoozeUntil) || 0,
    };
  }
  const m = d.meta && typeof d.meta === 'object' ? d.meta : {};
  out.meta = {
    lastBackupAt: Number(m.lastBackupAt) || Date.now(),
    backupSnoozeUntil: Number(m.backupSnoozeUntil) || 0,
    badge: !!m.badge,
    last: m.last && clientIds.has(String(m.last.clientId))
      ? { clientId: String(m.last.clientId), taskId: taskIds.has(String(m.last.taskId)) ? String(m.last.taskId) : null, at: Number(m.last.at) || 0 }
      : null,
  };
  return out;
}

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return normalize(JSON.parse(raw));
  } catch (e) { console.error(e); }
  return emptyData();
}

let S = load();

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(S));
  } catch (e) {
    alert('שגיאה בשמירת הנתונים בטלפון. מומלץ לבצע גיבוי עכשיו.\n' + e.message);
  }
}

/* ---------- שליפות ---------- */
const getClient = (id) => S.clients.find((c) => c.id === id);
const getTask = (id) => S.tasks.find((t) => t.id === id);
const clientTasks = (cid) => S.tasks.filter((t) => t.clientId === cid);
const sumSec = (list) => list.reduce((a, e) => a + e.sec, 0);
const amountFor = (sec, rate) => (rate ? (sec / 3600) * rate : null);
const sortedClients = () => [...S.clients].sort((a, b) => a.name.localeCompare(b.name, 'he'));
const timerElapsed = () => (S.timer ? (Date.now() - S.timer.startedAt) / 1000 : 0);

/** סדר משימות: פתוחות קודם, אחר כך לפי עדיפות, ואז לפי תאריך יעד */
function taskSort(a, b) {
  return (STATUSES[a.status].rank - STATUSES[b.status].rank)
    || (PRIORITIES[a.priority].rank - PRIORITIES[b.priority].rank)
    || ((a.due || '9999') .localeCompare(b.due || '9999'))
    || a.name.localeCompare(b.name, 'he');
}

/** מצב תאריך היעד של משימה: באיחור / היום / מחר / בעוד X ימים */
function dueInfo(t) {
  if (!t.due || t.done) return null;
  const diff = daysUntil(t.due);
  const time = t.dueTime ? ` ${t.dueTime}` : '';
  if (diff < 0) return { diff, cls: 'overdue', label: diff === -1 ? 'באיחור של יום' : `באיחור של ${-diff} ימים` };
  if (diff === 0) return { diff, cls: 'soon', label: `היום${time}` };
  if (diff === 1) return { diff, cls: 'soon', label: `מחר${time}` };
  if (diff < 7) return { diff, cls: 'later', label: `בעוד ${diff} ימים` };
  const [, mm, dd] = t.due.split('-');
  return { diff, cls: 'later', label: `עד ${Number(dd)}/${Number(mm)}` };
}

const waitDays = (t) => Math.floor((Date.now() - (t.waitingSince || Date.now())) / DAY_MS);
function fmtAgo(ms) {
  const min = Math.floor((Date.now() - ms) / 60000);
  if (min < 60) return min <= 1 ? 'לפני רגע' : `לפני ${min} דקות`;
  const h = Math.floor(min / 60);
  if (h < 24) return h === 1 ? 'לפני שעה' : `לפני ${h} שעות`;
  const d = Math.floor(h / 24);
  return d === 1 ? 'אתמול' : `לפני ${d} ימים`;
}

function taskBadges(t) {
  const st = STATUSES[t.status];
  let stLabel = `${st.icon} ${st.label}`;
  if (t.status === 'waiting') { const w = waitDays(t); stLabel += w ? ` · ${w === 1 ? 'יום' : w + ' ימים'}` : ' · מהיום'; }
  const status = `<button class="status st-${t.status}" data-act="status" data-id="${esc(t.id)}">${esc(stLabel)}</button>`;
  const subs = t.subtasks.length
    ? `<span class="subs ${t.subtasks.every((x) => x.done) ? 'all' : ''}">☑️ ${t.subtasks.filter((x) => x.done).length}/${t.subtasks.length}</span>` : '';
  const di = dueInfo(t);
  const pr = t.priority !== 'normal' && !t.done ? `<span class="pri ${t.priority}">${t.priority === 'high' ? '‼️ דחוף' : 'נמוכה'}</span>` : '';
  return status + subs + (di ? `<span class="due ${di.cls}">📅 ${esc(di.label)}</span>` : '') + pr;
}

/** שורת משימה – משותפת למסך הלקוח ולמסך הראשי */
function taskRow(t, { showClient = false, showDelete = false, entries = null } = {}) {
  const run = isRunning(t.clientId, t.id);
  const c = getClient(t.clientId);
  const tSec = entries ? sumSec(entries.filter((e) => e.taskId === t.id)) : null;
  const sub = run
    ? `<b style="color:var(--go)">פועל <span class="js-elapsed ltr num"></span></b>`
    : [showClient && c ? esc(c.name) : '', tSec !== null ? `<span class="num">${fmtDur(tSec)}</span> שעות` : ''].filter(Boolean).join(' · ');
  return `
    <div class="card task-row ${t.done ? 'done' : ''} ${run ? 'running' : ''}">
      <button class="check ${t.done ? 'on' : ''}" data-act="toggle-done" data-id="${esc(t.id)}" aria-label="סימון כהושלם">${t.done ? '✓' : ''}</button>
      <div class="t-main" data-act="edit-task" data-id="${esc(t.id)}">
        <div class="t-name">${esc(t.name)}</div>
        ${sub ? `<div class="muted small">${sub}</div>` : ''}
        <div class="badges">${taskBadges(t)}</div>
      </div>
      ${showDelete ? `<button class="del-btn" data-act="delete-task" data-id="${esc(t.id)}" aria-label="מחיקת משימה">${ICON_TRASH}</button>` : ''}
      ${t.done ? '' : `<button class="play-btn sm ${run ? 'running' : ''}" data-act="toggle-task" data-id="${esc(t.id)}" aria-label="${run ? 'עצירה' : 'הפעלה'}">${run ? ICON_STOP : ICON_PLAY}</button>`}
    </div>`;
}

/** משימות פתוחות שהיעד שלהן עבר או בשבוע הקרוב */
const urgentTasks = () => S.tasks
  .filter((t) => !t.done && t.status !== 'waiting' && t.due && daysUntil(t.due) <= 7)
  .sort((a, b) => a.due.localeCompare(b.due) || PRIORITIES[a.priority].rank - PRIORITIES[b.priority].rank);
const waitingTasks = () => S.tasks.filter((t) => t.status === 'waiting').sort((a, b) => a.waitingSince - b.waitingSince);
const lateCount = () => S.tasks.filter((t) => !t.done && t.due && daysUntil(t.due) <= 0).length;

/* ---------- טיימר ---------- */
function isRunning(clientId, taskId) {
  if (!S.timer || S.timer.clientId !== clientId) return false;
  return taskId === undefined ? true : (S.timer.taskId || null) === (taskId || null);
}

function startTimer(clientId, taskId = null) {
  if (S.timer) stopTimer({ silent: true }); // רק טיימר אחד בכל פעם
  S.timer = { clientId, taskId, startedAt: Date.now() };
  const t = taskId ? getTask(taskId) : null;
  let note = '';
  if (t && (t.status === 'todo' || t.status === 'waiting')) {
    if (t.status === 'waiting') note = ' · הסטטוס עודכן ל"בעבודה"';
    setStatus(t, 'doing');
  }
  save();
  render();
  const c = getClient(clientId);
  toast(`⏱️ הטיימר הופעל: ${t ? t.name : c ? c.name : ''}${note}`);
}

/** עוצר את הטיימר ושומר רישום ביומן. מחזיר את הרישום שנוצר (או null). */
function stopTimer({ silent = false, forgot = false } = {}) {
  const t = S.timer;
  if (!t) return null;
  const sec = Math.round((Date.now() - t.startedAt) / 1000);
  S.timer = null;
  S.meta.last = { clientId: t.clientId, taskId: t.taskId || null, at: Date.now() };
  let entry = null;
  if (sec >= 30) {
    entry = { id: uid(), clientId: t.clientId, taskId: t.taskId || null, date: dateStr(new Date(t.startedAt)), sec, note: '', createdAt: Date.now() };
    S.entries.push(entry);
  }
  save();
  if (!silent) {
    render();
    if (entry) {
      toast(`נשמרו ${fmtDur(sec)} שעות ביומן`);
      openEntryForm(entry.id, { afterTimer: true, forgot }); // אפשרות להוסיף תיאור / לתקן משך
    } else {
      toast('פחות מ-30 שניות – לא נשמר');
    }
  } else if (entry) {
    const c = getClient(t.clientId);
    toast(`הטיימר הקודם נעצר ונשמר (${c ? c.name : ''}, ${fmtDur(sec)})`);
  }
  return entry;
}

function toggleTimer(clientId, taskId = null) {
  // אם הטיימר כבר רץ על אותו לקוח/משימה – עוצרים. אחרת – מתחילים (ועוצרים קודם).
  if (S.timer && S.timer.clientId === clientId && (S.timer.taskId || null) === (taskId || null)) stopTimer();
  else startTimer(clientId, taskId);
}

/* עדכון הספירה בכל שנייה */
function tick() {
  if (!S.timer) return;
  const txt = fmtClock(timerElapsed());
  $$('.js-elapsed').forEach((el) => { el.textContent = txt; });
}
setInterval(tick, 1000);

/* ---------- ניתוב בין מסכים ---------- */
function route() {
  const h = location.hash.replace(/^#/, '') || '/';
  const parts = h.split('/').filter(Boolean);
  if (parts[0] === 'client' && parts[1]) return { name: 'client', id: decodeURIComponent(parts[1]) };
  if (parts[0] === 'summary') return { name: 'summary' };
  if (parts[0] === 'settings') return { name: 'settings' };
  return { name: 'home' };
}

let summaryMonth = monthOf(dateStr());
let showDone = false; // האם רשימת המשימות שהושלמו פתוחה

function render() {
  const r = route();
  const view = $('#view');
  let title = 'שעות עבודה';
  let tab = r.name;
  if (r.name === 'client') {
    const c = getClient(r.id);
    if (!c) { location.hash = '#/'; return; }
    title = c.name;
    tab = 'home';
    view.innerHTML = viewClient(c);
  } else if (r.name === 'summary') {
    title = 'סיכום שעות';
    view.innerHTML = viewSummary();
  } else if (r.name === 'settings') {
    title = 'נתונים וגיבוי';
    view.innerHTML = viewSettings();
  } else {
    view.innerHTML = viewHome();
  }
  $('#title').textContent = title;
  $('#backBtn').classList.toggle('hidden', r.name !== 'client');
  $$('.tabbar a').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab));
  renderTimerBar();
  tick();
  updateBadge();
}

function renderTimerBar() {
  const bar = $('#timerbar');
  if (!S.timer) { bar.classList.add('hidden'); bar.innerHTML = ''; return; }
  const c = getClient(S.timer.clientId);
  const t = S.timer.taskId ? getTask(S.timer.taskId) : null;
  // אם כבר נמצאים במסך של אותו לקוח – הכפתור הגדול מספיק
  const r = route();
  if (r.name === 'client' && r.id === S.timer.clientId) { bar.classList.add('hidden'); return; }
  bar.classList.remove('hidden');
  bar.innerHTML = `
    <div class="timerbar-inner">
      <a class="timerbar-info" href="#/client/${encodeURIComponent(S.timer.clientId)}">
        <div class="timerbar-name">⏱️ ${esc(c ? c.name : '')}${t ? ' · ' + esc(t.name) : ''}</div>
        <div class="timerbar-time js-elapsed">${fmtClock(timerElapsed())}</div>
      </a>
      <button class="stop-mini" data-act="stop">עצירה</button>
    </div>`;
}

/* ---------- מסך: רשימת לקוחות ---------- */
function viewHome() {
  const month = monthOf(dateStr());
  const clients = sortedClients();
  if (!clients.length) {
    return `
      <div class="empty">
        <div class="e-ico">👋</div>
        <p><b>ברוכים הבאים!</b><br>התחילו בהוספת הלקוח הראשון.</p>
      </div>
      <button class="btn primary block" data-act="add-client">+ לקוח חדש</button>`;
  }
  const cards = clients.map((c) => {
    const sec = sumSec(S.entries.filter((e) => e.clientId === c.id && monthOf(e.date) === month));
    const amt = amountFor(sec, c.rate);
    const running = isRunning(c.id);
    const t = running && S.timer.taskId ? getTask(S.timer.taskId) : null;
    return `
      <div class="card client-card ${running ? 'running' : ''}">
        <a class="cc-main" href="#/client/${encodeURIComponent(c.id)}">
          <div class="cc-name">${esc(c.name)}</div>
          <div class="cc-sub">${running
            ? `<b style="color:var(--go)">פועל <span class="js-elapsed ltr num"></span></b>${t ? ' · ' + esc(t.name) : ''}`
            : `החודש: <span class="num">${fmtDur(sec)}</span> שעות${amt !== null ? ' · ' + money(amt) : ''}`}</div>
        </a>
        <button class="del-btn" data-act="delete-client" data-id="${esc(c.id)}" aria-label="מחיקת לקוח">${ICON_TRASH}</button>
        <button class="play-btn ${running ? 'running' : ''}" data-act="toggle-client" data-id="${esc(c.id)}" aria-label="${running ? 'עצירה' : 'הפעלה'}">
          ${running ? ICON_STOP : ICON_PLAY}
        </button>
      </div>`;
  }).join('');
  const top = resumeCard() + urgentSection() + waitingSection();
  return backupBanner() + top +
    `<div class="section-title" ${top ? '' : 'style="margin-top:0"'}><span>לקוחות</span></div>` +
    `${cards}<button class="btn primary block" data-act="add-client" style="margin-top:6px">+ לקוח חדש</button>`;
}

/** תזכורת לגיבוי – אם עבר שבוע מהגיבוי האחרון */
function backupBanner() {
  const now = Date.now();
  if (!S.entries.length || now - S.meta.lastBackupAt < 7 * DAY_MS || now < S.meta.backupSnoozeUntil) return '';
  const days = Math.floor((now - S.meta.lastBackupAt) / DAY_MS);
  return `
    <div class="card banner">
      <div>💾 <b>הגיע הזמן לגבות</b><div class="small">עברו ${days} ימים מהגיבוי האחרון. הנתונים שמורים רק בטלפון.</div></div>
      <div class="btn-row" style="margin-top:10px">
        <button class="btn small primary" data-act="backup">גיבוי עכשיו</button>
        <button class="btn small ghost" data-act="snooze-backup">אחר כך</button>
      </div>
    </div>`;
}

/** "המשך מאיפה שהפסקת" – מפעיל שוב את העבודה האחרונה בלחיצה */
function resumeCard() {
  const last = S.meta.last;
  if (S.timer || !last) return '';
  const c = getClient(last.clientId);
  const t = last.taskId ? getTask(last.taskId) : null;
  if (!c || (t && t.done)) return '';
  return `
    <div class="card resume" data-act="resume">
      <div class="resume-main">
        <div class="small muted">להמשיך מאיפה שהפסקת?</div>
        <div class="resume-name">${esc(t ? t.name : c.name)}</div>
        <div class="small muted">${t ? esc(c.name) + ' · ' : ''}${fmtAgo(last.at)}</div>
      </div>
      <span class="play-btn" aria-hidden="true">${ICON_PLAY}</span>
    </div>`;
}

/** "מה דחוף" – משימות באיחור ולשבוע הקרוב, מכל הלקוחות */
function urgentSection() {
  const list = urgentTasks();
  if (!list.length) return '';
  return `<div class="section-title"><span>🔔 מה דחוף</span><span class="count">${list.length}</span></div>` +
    list.map((t) => taskRow(t, { showClient: true })).join('');
}

/** "ממתין ללקוח" – מה שלחת ומחכה לתשובה */
function waitingSection() {
  const list = waitingTasks();
  if (!list.length) return '';
  const old = list.filter((t) => waitDays(t) >= 3).length;
  return `<div class="section-title"><span>⏳ ממתין ללקוח</span><span class="count wait">${list.length}</span></div>
    ${old ? `<p class="muted small" style="margin:-4px 4px 10px">💡 ${old === 1 ? 'משימה אחת ממתינה' : old + ' משימות ממתינות'} 3 ימים ומעלה – אולי כדאי להזכיר ללקוח</p>` : ''}` +
    list.map((t) => taskRow(t, { showClient: true })).join('');
}

/* ---------- מסך: לקוח ---------- */
function viewClient(c) {
  const month = monthOf(dateStr());
  const entries = S.entries.filter((e) => e.clientId === c.id);
  const monthSec = sumSec(entries.filter((e) => monthOf(e.date) === month));
  const totalSec = sumSec(entries);
  const running = isRunning(c.id);
  const runTask = running && S.timer.taskId ? getTask(S.timer.taskId) : null;
  const tasks = clientTasks(c.id).sort(taskSort);

  const bigBtn = `
    <div class="big-timer">
      <button class="big-btn ${running ? 'running' : ''}" data-act="toggle-client" data-id="${esc(c.id)}">
        ${running ? ICON_STOP : ICON_PLAY}
        ${running ? `<span class="big-time js-elapsed"></span><span class="big-label">עצירה</span>` : `<span class="big-label">התחלת עבודה</span>`}
      </button>
      <div class="big-caption">${running ? (runTask ? `עובדים על: <b>${esc(runTask.name)}</b>` : 'הטיימר רץ – אפשר לסגור את האפליקציה, הוא ימשיך לספור') : 'לחיצה מפעילה טיימר ללקוח הזה'}</div>
    </div>`;

  const stats = `
    <div class="stats">
      <div class="stat"><div class="k">החודש</div><div class="v">${fmtDur(monthSec)}</div>
        <div class="v2">${c.rate ? money(amountFor(monthSec, c.rate)) : 'שעות'}</div></div>
      <div class="stat"><div class="k">סה״כ</div><div class="v">${fmtDur(totalSec)}</div>
        <div class="v2">${c.rate ? money(amountFor(totalSec, c.rate)) : 'שעות'}</div></div>
    </div>
    <div class="muted small" style="margin:8px 4px 0">${c.rate ? `מחיר לשעה: ${money(c.rate)}` : 'לא הוגדר מחיר לשעה'} ·
      <a href="#" data-act="edit-client" data-id="${esc(c.id)}" style="color:var(--primary)">עריכת לקוח</a></div>`;

  // פרטי קשר והערות
  const tel = c.phone.replace(/[^\d+]/g, '');
  const wa = tel.replace(/^\+/, '').replace(/^0/, '972');
  const contact = (c.phone || c.email || c.notes) ? `
    <div class="section-title"><span>פרטי קשר</span></div>
    <div class="card contact stack">
      ${c.phone ? `<div class="btn-row">
          <a class="btn small" href="tel:${esc(tel)}">📞 ${esc(c.phone)}</a>
          <a class="btn small" href="https://wa.me/${esc(wa)}" target="_blank" rel="noopener">💬 וואטסאפ</a></div>` : ''}
      ${c.email ? `<a class="btn small block" href="mailto:${esc(c.email)}">✉️ <span class="ltr">${esc(c.email)}</span></a>` : ''}
      ${c.notes ? `<div class="c-notes">${esc(c.notes)}</div>` : ''}
    </div>` : '';

  const open = tasks.filter((t) => !t.done);
  const doneList = tasks.filter((t) => t.done);
  const rowOpts = { showDelete: true, entries };
  const taskRows = open.map((t) => taskRow(t, rowOpts)).join('') + (doneList.length ? `
    <details class="done-group" ${showDone ? 'open' : ''}>
      <summary>✅ הושלמו (${doneList.length})</summary>
      ${doneList.map((t) => taskRow(t, rowOpts)).join('')}
    </details>` : '');

  const tasksSection = `
    <div class="section-title"><span>משימות</span></div>
    <form class="inline-add" data-form="add-task" data-client="${esc(c.id)}">
      <input name="name" placeholder="משימה חדשה…" autocomplete="off" enterkeyhint="done">
      <button class="btn primary" type="submit">הוספה</button>
    </form>
    <div style="margin-top:12px">${taskRows || '<p class="muted small" style="margin:4px">אין משימות עדיין. משימות הן אופציונליות.</p>'}</div>
    ${tasks.length ? '<p class="muted small" style="margin:4px">💡 לחיצה על שם משימה – סטטוס, תתי משימות, תאריך יעד ויומן. לחיצה על הסטטוס – שינוי מהיר</p>' : ''}`;

  // יומן – מקובץ לפי תאריך, מהחדש לישן
  const sorted = [...entries].sort((a, b) => (b.date.localeCompare(a.date)) || (b.createdAt - a.createdAt));
  let logHtml = '';
  let lastDate = '';
  for (const e of sorted) {
    if (e.date !== lastDate) { logHtml += `<div class="log-day">${esc(fmtDay(e.date))}</div>`; lastDate = e.date; }
    const t = e.taskId ? getTask(e.taskId) : null;
    logHtml += `
      <div class="card log-row" data-act="edit-entry" data-id="${esc(e.id)}">
        <div class="dur">${fmtDur(e.sec)}</div>
        <div class="l-main">
          ${t ? `<span class="chip">${esc(t.name)}</span>` : ''}
          <div class="l-note ${e.note ? '' : 'muted'}">${e.note ? esc(e.note) : 'ללא תיאור'}</div>
        </div>
      </div>`;
  }

  const logSection = `
    <div class="section-title"><span>יומן עבודה</span>
      <button class="btn small" data-act="export-client" data-id="${esc(c.id)}">ייצוא CSV</button></div>
    <button class="btn block" data-act="add-entry" data-client="${esc(c.id)}">+ הוספת שעות ידנית</button>
    <div style="margin-top:4px">${logHtml || '<p class="muted small" style="margin:12px 4px">עדיין אין רישומים.</p>'}</div>`;

  const manage = `
    <div class="section-title"><span>ניהול לקוח</span></div>
    <div class="btn-row">
      <button class="btn" data-act="edit-client" data-id="${esc(c.id)}">✎ עריכת לקוח</button>
      <button class="btn danger" data-act="delete-client" data-id="${esc(c.id)}">🗑 מחיקת לקוח</button>
    </div>`;

  return bigBtn + stats + contact + tasksSection + logSection + manage;
}

/* ---------- מסך: סיכום ---------- */
function viewSummary() {
  const mk = summaryMonth;
  const monthEntries = S.entries.filter((e) => monthOf(e.date) === mk);
  let totalSec = 0;
  let totalAmt = 0;
  let anyRate = false;

  const rows = sortedClients().map((c) => {
    const ce = monthEntries.filter((e) => e.clientId === c.id);
    const sec = sumSec(ce);
    if (!sec) return '';
    totalSec += sec;
    const amt = amountFor(sec, c.rate);
    if (amt !== null) { totalAmt += amt; anyRate = true; }
    // פירוט לפי משימה
    const byTask = new Map();
    for (const e of ce) byTask.set(e.taskId, (byTask.get(e.taskId) || 0) + e.sec);
    const lines = byTask.size > 1 || (byTask.size === 1 && !byTask.has(null))
      ? [...byTask.entries()].map(([tid, s]) => `<div class="sum-line"><span>${tid ? esc(getTask(tid)?.name || '') : 'ללא משימה'}</span><span class="num">${fmtDur(s)}</span></div>`).join('')
      : '';
    return `
      <a class="card sum-client" style="display:block" href="#/client/${encodeURIComponent(c.id)}">
        <div class="sum-head"><span class="n">${esc(c.name)}</span><span class="h">${fmtDur(sec)} שעות</span></div>
        ${lines}
        ${amt !== null ? `<div class="sum-amount"><span>${money(c.rate)} × ${fmtHours(sec)}</span><span>${money(amt)}</span></div>` : ''}
      </a>`;
  }).join('');

  return `
    <div class="month-nav">
      <button class="btn small" data-act="month" data-d="-1" aria-label="חודש קודם">→</button>
      <span class="m-title">${esc(fmtMonth(mk))}</span>
      <button class="btn small" data-act="month" data-d="1" aria-label="חודש הבא">←</button>
    </div>
    ${rows ? `
      <div class="card total-card">
        <div class="sum-head"><span class="n">סה״כ החודש</span><span class="h">${fmtDur(totalSec)} שעות</span></div>
        <div class="muted small">${fmtHours(totalSec)} שעות עשרוניות</div>
        ${anyRate ? `<div class="sum-amount" style="border-color:#ffffff55"><span>לתשלום</span><span>${money(totalAmt)}</span></div>` : ''}
      </div>
      ${rows}
      <button class="btn primary block" data-act="export-month" style="margin-top:6px">ייצוא החודש ל-CSV (Excel)</button>`
    : `<div class="empty"><div class="e-ico">🗓️</div><p>אין שעות רשומות בחודש הזה.</p></div>`}
    <button class="btn block" data-act="add-entry" style="margin-top:10px">+ הוספת שעות ידנית</button>`;
}

/* ---------- מסך: נתונים וגיבוי ---------- */
function viewSettings() {
  return `
    <div class="card stack">
      <b>גיבוי</b>
      <p class="muted small" style="margin:0">שומר את כל הנתונים לקובץ. מומלץ לגבות מדי פעם ולשמור את הקובץ ב-iCloud / בקבצים / במייל.</p>
      <button class="btn primary block" data-act="backup">💾 גיבוי לקובץ</button>
      <p class="muted small" style="margin:0">גיבוי אחרון: ${new Date(S.meta.lastBackupAt).toLocaleDateString('he-IL')}</p>
    </div>
    ${badgeCard()}
    <div class="card stack">
      <b>שחזור</b>
      <p class="muted small" style="margin:0">טוען קובץ גיבוי. <b>שימו לב:</b> הנתונים הנוכחיים יוחלפו בנתוני הגיבוי.</p>
      <label class="btn block">📂 בחירת קובץ גיבוי
        <input type="file" id="restoreFile" accept=".json,application/json" class="visually-hidden">
      </label>
    </div>
    <div class="card stack">
      <b>ייצוא ל-Excel</b>
      <p class="muted small" style="margin:0">קובץ CSV עם כל הרישומים, נפתח ב-Excel עם עברית תקינה.</p>
      <button class="btn block" data-act="export-all">📄 ייצוא כל השעות ל-CSV</button>
    </div>
    <div class="card small muted">
      ${S.clients.length} לקוחות · ${S.tasks.length} משימות · ${S.entries.length} רישומים<br>
      הנתונים שמורים רק בטלפון הזה. גרסה ${APP_VERSION}
    </div>
    <div class="note-box small">
      💡 באייפון: אם הוספתם את האפליקציה למסך הבית – השתמשו תמיד באייקון שבמסך הבית. ל-Safari ולאייקון יש אחסון נפרד.
    </div>
    <button class="btn danger block" data-act="wipe" style="margin-top:24px">מחיקת כל הנתונים</button>`;
}

function badgeCard() {
  const supported = 'setAppBadge' in navigator;
  return `
    <div class="card stack">
      <b>🔴 מספר על האייקון</b>
      <p class="muted small" style="margin:0">מציג על אייקון האפליקציה במסך הבית כמה משימות באיחור או להיום.</p>
      ${!supported
        ? '<p class="small" style="margin:0">לא זמין כאן. באייפון זה עובד רק כשפותחים את האפליקציה מהאייקון שבמסך הבית.</p>'
        : S.meta.badge
          ? '<button class="btn block" data-act="badge-off">פעיל ✓ – לחצו לכיבוי</button>'
          : '<button class="btn block" data-act="badge-on">הפעלה</button><p class="muted small" style="margin:0">האייפון יבקש אישור להתראות – זה נדרש כדי להציג את המספר.</p>'}
    </div>`;
}

function updateBadge() {
  if (!('setAppBadge' in navigator)) return;
  const n = S.meta.badge ? lateCount() : 0;
  (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
}

async function enableBadge() {
  try {
    if ('Notification' in window && Notification.permission !== 'granted') {
      const p = await Notification.requestPermission();
      if (p !== 'granted') {
        alert('כדי להציג מספר על האייקון צריך לאשר התראות.\nאפשר לשנות זאת בהגדרות האייפון ← התראות ← שעות.');
        return;
      }
    }
    S.meta.badge = true;
    save(); render();
    toast(lateCount() ? `מוצג ${lateCount()} על האייקון` : 'פעיל. כרגע אין משימות באיחור');
  } catch (e) { alert('לא ניתן להפעיל במכשיר הזה'); }
}

/* ---------- חלון קופץ ---------- */
function openSheet(html) {
  const sheet = $('#sheet');
  sheet.innerHTML = html;
  $('#overlay').classList.remove('hidden');
  return sheet;
}
function closeSheet() {
  $('#overlay').classList.add('hidden');
  $('#sheet').innerHTML = '';
}
$('#overlay').addEventListener('click', (ev) => { if (ev.target.id === 'overlay') closeSheet(); });

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
}

/* טופס לקוח (הוספה / עריכה) */
function openClientForm(id) {
  const c = id ? getClient(id) : null;
  const sheet = openSheet(`
    <h2>${c ? 'עריכת לקוח' : 'לקוח חדש'}</h2>
    <form data-form="client">
      <label class="field"><span>שם הלקוח</span>
        <input name="name" required value="${esc(c?.name || '')}" autocomplete="off"></label>
      <label class="field"><span>מחיר לשעה ב-₪ (לא חובה)</span>
        <input name="rate" type="text" inputmode="decimal" value="${c?.rate ?? ''}" placeholder="למשל 150"></label>
      <label class="field"><span>טלפון (לא חובה)</span>
        <input name="phone" type="tel" inputmode="tel" value="${esc(c?.phone || '')}" placeholder="050-0000000" class="ltr-input"></label>
      <label class="field"><span>אימייל (לא חובה)</span>
        <input name="email" type="email" inputmode="email" autocapitalize="off" value="${esc(c?.email || '')}" class="ltr-input"></label>
      <label class="field"><span>הערות (לא חובה)</span>
        <textarea name="notes" rows="2" placeholder="כתובת, איש קשר, פרטים חשובים…">${esc(c?.notes || '')}</textarea></label>
      <div class="btn-row">
        <button type="button" class="btn" data-act="close">ביטול</button>
        <button type="submit" class="btn primary">שמירה</button>
      </div>
      ${c ? `<button type="button" class="btn danger block" style="margin-top:14px" data-act="delete-client" data-id="${esc(c.id)}">מחיקת לקוח</button>` : ''}
    </form>`);
  const form = $('form', sheet);
  if (!c) setTimeout(() => form.name.focus(), 50);
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const name = form.name.value.trim();
    if (!name) return;
    const rateRaw = form.rate.value.trim();
    const rate = toNum(rateRaw);
    if (rateRaw && rate === null) { alert('המחיר לשעה צריך להיות מספר'); return; }
    const extra = { phone: form.phone.value.trim(), email: form.email.value.trim(), notes: form.notes.value.trim() };
    if (c) Object.assign(c, { name, rate }, extra);
    else S.clients.push({ id: uid(), name, rate, ...extra });
    save();
    closeSheet();
    render();
  });
}

/* טופס משימה (עריכה / מחיקה) */
function openTaskForm(id) {
  const t = getTask(id);
  if (!t) return;
  const sheet = openSheet(`
    <h2>עריכת משימה</h2>
    <form data-form="task">
      <label class="field"><span>שם המשימה</span><input name="name" required value="${esc(t.name)}" autocomplete="off"></label>
      <div class="field"><span class="muted small" style="display:block;margin-bottom:6px">סטטוס</span>
        <div class="seg seg-status">
          ${['todo', 'doing', 'waiting', 'done'].map((k) => `<label><input type="radio" name="status" value="${k}" ${t.status === k ? 'checked' : ''}><span>${STATUSES[k].icon}<br>${STATUSES[k].label}</span></label>`).join('')}
        </div>
      </div>
      <div class="field"><span class="muted small" style="display:block;margin-bottom:6px">תתי משימות</span>
        <div class="subs-list"></div>
        <div class="inline-add" style="margin-top:8px">
          <input name="subName" placeholder="תת משימה חדשה…" autocomplete="off" enterkeyhint="done">
          <button type="button" class="btn" data-sub-add>הוספה</button>
        </div>
      </div>
      <div class="field"><span class="muted small" style="display:block;margin-bottom:6px">עדיפות</span>
        <div class="seg">
          ${['high', 'normal', 'low'].map((k) => `<label><input type="radio" name="priority" value="${k}" ${t.priority === k ? 'checked' : ''}><span>${PRIORITIES[k].label}</span></label>`).join('')}
        </div>
      </div>
      <div class="dur-inputs">
        <label class="field"><span>תאריך יעד (לא חובה)</span><input name="due" type="date" value="${t.due || ''}"></label>
        <label class="field"><span>שעה (לא חובה)</span><input name="dueTime" type="time" value="${t.dueTime || ''}"></label>
      </div>
      <div class="quick">
        <button type="button" class="btn small" data-due="0">היום</button>
        <button type="button" class="btn small" data-due="1">מחר</button>
        <button type="button" class="btn small" data-due="7">בעוד שבוע</button>
        <button type="button" class="btn small ghost" data-due="">ללא</button>
      </div>
      <button type="button" class="btn block" data-cal style="margin-bottom:14px">📅 הוספה ליומן של האייפון (עם תזכורת)</button>
      <div class="btn-row">
        <button type="button" class="btn" data-act="close">ביטול</button>
        <button type="submit" class="btn primary">שמירה</button>
      </div>
      <button type="button" class="btn danger block" style="margin-top:14px" data-act="delete-task" data-id="${esc(t.id)}">מחיקת משימה</button>
    </form>`);
  const form = $('form', sheet);

  // תתי משימות – נשמרות מיד עם כל שינוי
  const subsBox = $('.subs-list', form);
  const drawSubs = () => {
    subsBox.innerHTML = t.subtasks.map((x) => `
      <div class="sub-row ${x.done ? 'done' : ''}">
        <button type="button" class="check sm ${x.done ? 'on' : ''}" data-sub-toggle="${esc(x.id)}" aria-label="סימון">${x.done ? '✓' : ''}</button>
        <span class="sub-name">${esc(x.name)}</span>
        <button type="button" class="del-btn" data-sub-del="${esc(x.id)}" aria-label="מחיקה">${ICON_TRASH}</button>
      </div>`).join('') || '<p class="muted small" style="margin:0">אין תתי משימות. לדוגמה: טיוטה ראשונה, שליחה ללקוח, תיקונים.</p>';
  };
  drawSubs();
  const addSub = () => {
    const name = form.subName.value.trim();
    if (!name) return;
    t.subtasks.push({ id: uid(), name, done: false });
    form.subName.value = '';
    save(); drawSubs();
    form.subName.focus();
  };
  $('[data-sub-add]', form).addEventListener('click', addSub);
  form.subName.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); addSub(); } });
  subsBox.addEventListener('click', (ev) => {
    const tg = ev.target.closest('[data-sub-toggle]');
    const del = ev.target.closest('[data-sub-del]');
    if (tg) { const x = t.subtasks.find((y) => y.id === tg.dataset.subToggle); if (x) x.done = !x.done; }
    else if (del) t.subtasks = t.subtasks.filter((y) => y.id !== del.dataset.subDel);
    else return;
    save(); drawSubs();
    if (tg && t.subtasks.length && t.subtasks.every((y) => y.done) && !t.done) toast('כל תתי המשימות הושלמו 🎉 אפשר לסמן את המשימה כהושלמה');
  });

  $$('[data-due]', form).forEach((b) => b.addEventListener('click', () => {
    form.due.value = b.dataset.due === '' ? '' : dateStr(new Date(Date.now() + Number(b.dataset.due) * DAY_MS));
    if (b.dataset.due === '') form.dueTime.value = '';
  }));
  const apply = () => {
    const name = form.name.value.trim();
    if (!name) { alert('יש להזין שם למשימה'); return false; }
    t.name = name;
    setStatus(t, form.status.value || 'todo');
    t.priority = form.priority.value || 'normal';
    t.due = form.due.value || null;
    t.dueTime = t.due && form.dueTime.value ? form.dueTime.value : null;
    save();
    return true;
  };
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    if (apply()) { closeSheet(); render(); }
  });
  $('[data-cal]', form).addEventListener('click', () => {
    if (!form.due.value) { alert('קודם בחרו תאריך יעד'); return; }
    if (!apply()) return;
    closeSheet(); render();
    addToCalendar(t);
  });
}

/* שינוי סטטוס מהיר */
function openStatusSheet(id) {
  const t = getTask(id);
  if (!t) return;
  openSheet(`
    <h2>${esc(t.name)}</h2>
    <div class="stack">
      ${['todo', 'doing', 'waiting', 'done'].map((k) => `
        <button class="btn block status-pick ${t.status === k ? 'primary' : ''}" data-act="set-status" data-id="${esc(t.id)}" data-st="${k}">
          ${STATUSES[k].icon} ${STATUSES[k].label}${k === 'waiting' ? ' <span class="small" style="font-weight:400">(שלחתי ומחכה לתשובה)</span>' : ''}
        </button>`).join('')}
      <button class="btn ghost block" data-act="close">ביטול</button>
    </div>`);
}

/* ---------- הוספה ליומן (קובץ ics) ---------- */
function icsText(s) { return String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n'); }
/** שורות בקובץ ics מוגבלות ל-75 בתים – מפצלים שורות ארוכות (חשוב לעברית) */
function icsFold(line) {
  const enc = new TextEncoder();
  let out = ''; let cur = ''; let bytes = 0;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (bytes + b > 73) { out += cur + '\r\n '; cur = ''; bytes = 1; }
    cur += ch; bytes += b;
  }
  return out + cur;
}
function buildICS(t) {
  const c = getClient(t.clientId);
  const [hh, mi] = (t.dueTime || '09:00').split(':').map(Number);
  const start = parseDate(t.due); start.setHours(hh, mi, 0, 0);
  const end = new Date(start.getTime() + 30 * 60000);
  const f = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const title = `${t.name}${c ? ' – ' + c.name : ''}`;
  const alarm = (trigger) => ['BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsText(title)}`, `TRIGGER:${trigger}`, 'END:VALARM'];
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//work-hours//HE', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'BEGIN:VEVENT', `UID:${t.id}@work-hours`, `DTSTAMP:${stamp}`, `DTSTART:${f(start)}`, `DTEND:${f(end)}`,
    `SUMMARY:${icsText('⏰ ' + title)}`, `DESCRIPTION:${icsText('תאריך יעד למשימה (אפליקציית שעות עבודה)')}`,
    ...alarm('-P1D'), ...alarm('PT0M'),
    'END:VEVENT', 'END:VCALENDAR',
  ].map(icsFold).join('\r\n') + '\r\n';
}
/** פותח את האירוע ביומן. דרך ה-Service Worker הקובץ מגיע ככתובת רגילה – כך האייפון מציע "הוספה ליומן" */
function addToCalendar(t) {
  const ics = buildICS(t);
  if (navigator.serviceWorker && navigator.serviceWorker.controller) {
    location.href = `event.ics?d=${encodeURIComponent(ics)}`;
  } else {
    saveFile('task.ics', ics, 'text/calendar;charset=utf-8');
  }
}

/* ---------- טיימר שנשכח ---------- */
const FORGOT_HOURS = 8;
function checkForgottenTimer() {
  if (!S.timer || !$('#overlay').classList.contains('hidden')) return;
  if (timerElapsed() < FORGOT_HOURS * 3600 || Date.now() < (S.timer.snoozeUntil || 0)) return;
  const c = getClient(S.timer.clientId);
  openSheet(`
    <h2>⏰ שכחתם לעצור את הטיימר?</h2>
    <p style="text-align:center">הטיימר של <b>${esc(c ? c.name : '')}</b> רץ כבר<br>
      <span style="font-size:28px;font-weight:700" class="js-elapsed ltr num">${fmtClock(timerElapsed())}</span></p>
    <div class="stack">
      <button class="btn primary block" data-act="forgot-fix">עצירה ותיקון השעות</button>
      <button class="btn block" data-act="forgot-snooze">אני עדיין עובד/ת</button>
    </div>`);
}
setInterval(checkForgottenTimer, 60000);

/* טופס רישום שעות (הוספה ידנית / עריכה) */
function openEntryForm(id, opts = {}) {
  const e = id ? S.entries.find((x) => x.id === id) : null;
  if (!S.clients.length) { toast('קודם צריך להוסיף לקוח'); return; }
  const clientId = e?.clientId || opts.clientId || (route().name === 'client' ? route().id : sortedClients()[0].id);
  const totalMin = e ? Math.round(e.sec / 60) : 0;
  const initH = Math.floor(totalMin / 60);
  const initM = totalMin % 60;

  const clientOptions = sortedClients().map((c) => `<option value="${esc(c.id)}" ${c.id === clientId ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
  const sheet = openSheet(`
    <h2>${opts.forgot ? 'כמה זמן עבדתם בפועל?' : opts.afterTimer ? 'נשמר! רוצים להוסיף תיאור?' : e ? 'עריכת רישום' : 'הוספת שעות'}</h2>
    ${opts.forgot ? '<p class="muted small" style="text-align:center;margin-top:-8px">תקנו את השעות והדקות למשך האמיתי</p>' : ''}
    <form data-form="entry">
      <label class="field"><span>לקוח</span><select name="client">${clientOptions}</select></label>
      <label class="field"><span>משימה (לא חובה)</span><select name="task"></select></label>
      <label class="field"><span>תאריך</span><input name="date" type="date" required value="${e?.date || dateStr()}"></label>
      <div class="field" style="margin-bottom:14px"><span class="muted small" style="display:block;margin-bottom:6px">משך</span>
        <div class="dur-inputs">
          <label><input name="h" type="number" inputmode="numeric" min="0" max="99" step="1" value="${e ? initH : ''}" placeholder="שעות"></label>
          <label><input name="m" type="number" inputmode="numeric" min="0" max="59" step="1" value="${e ? initM : ''}" placeholder="דקות"></label>
        </div>
      </div>
      <div class="quick">
        <button type="button" class="btn small" data-add="15">+15 ד׳</button>
        <button type="button" class="btn small" data-add="30">+30 ד׳</button>
        <button type="button" class="btn small" data-add="60">+1 ש׳</button>
      </div>
      <label class="field"><span>תיאור קצר</span>
        <textarea name="note" rows="2" placeholder="מה עשיתם?">${esc(e?.note || '')}</textarea></label>
      <div class="btn-row">
        <button type="button" class="btn" data-act="close">${opts.afterTimer ? 'דילוג' : 'ביטול'}</button>
        <button type="submit" class="btn primary">שמירה</button>
      </div>
      ${e ? `<button type="button" class="btn danger block" style="margin-top:14px" data-act="delete-entry" data-id="${esc(e.id)}">מחיקת רישום</button>` : ''}
    </form>`);
  const form = $('form', sheet);

  const fillTasks = () => {
    const cid = form.client.value;
    const sel = e && e.clientId === cid ? e.taskId : (opts.taskId || null);
    form.task.innerHTML = '<option value="">ללא משימה</option>' +
      clientTasks(cid).map((t) => `<option value="${esc(t.id)}" ${t.id === sel ? 'selected' : ''}>${esc(t.name)}${t.done ? ' ✓' : ''}</option>`).join('');
  };
  fillTasks();
  form.client.addEventListener('change', fillTasks);

  $$('[data-add]', form).forEach((b) => b.addEventListener('click', () => {
    const cur = (parseInt(form.h.value, 10) || 0) * 60 + (parseInt(form.m.value, 10) || 0) + Number(b.dataset.add);
    form.h.value = Math.floor(cur / 60);
    form.m.value = cur % 60;
  }));

  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const h = parseInt(form.h.value, 10) || 0;
    const m = parseInt(form.m.value, 10) || 0;
    if (h < 0 || m < 0) { alert('המשך לא יכול להיות שלילי'); return; }
    // אם המשך לא שונה – שומרים את השניות המדויקות מהטיימר
    const sec = e && h === initH && m === initM ? e.sec : h * 3600 + m * 60;
    if (sec <= 0) { alert('יש להזין משך (שעות ו/או דקות)'); return; }
    if (!form.date.value) { alert('יש לבחור תאריך'); return; }
    const data = {
      clientId: form.client.value,
      taskId: form.task.value || null,
      date: form.date.value,
      sec,
      note: form.note.value.trim(),
    };
    if (e) Object.assign(e, data);
    else S.entries.push({ id: uid(), createdAt: Date.now(), ...data });
    save(); closeSheet(); render();
    toast('נשמר');
  });
}

/* ---------- קבצים: CSV, גיבוי, שחזור ---------- */

/** שמירת קובץ: באייפון פותח את חלון השיתוף (שמירה בקבצים / מייל / וואטסאפ), במחשב – הורדה רגילה */
async function saveFile(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const isTouch = window.matchMedia('(pointer: coarse)').matches;
  if (isTouch && navigator.canShare) {
    try {
      const file = new File([blob], filename, { type: mime });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: filename });
        return true;
      }
    } catch (err) {
      if (err && err.name === 'AbortError') return false; // המשתמש סגר את חלון השיתוף
      console.warn(err);
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return true;
}

function csvCell(v) {
  let s = String(v ?? '');
  if (/^[=+@]/.test(s)) s = "'" + s; // מונע מ-Excel לפרש טקסט כנוסחה
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** יוצר CSV. התו ﻿ (BOM) בתחילת הקובץ הוא מה שגורם ל-Excel להציג עברית נכון */
function buildCSV(entries) {
  const header = ['תאריך', 'לקוח', 'משימה', 'תיאור', 'משך (ש:דד)', 'שעות', 'מחיר לשעה', 'סכום'];
  const rows = [header];
  const sorted = [...entries].sort((a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt);
  let totalSec = 0;
  let totalAmt = 0;
  for (const e of sorted) {
    const c = getClient(e.clientId);
    const t = e.taskId ? getTask(e.taskId) : null;
    const amt = amountFor(e.sec, c?.rate);
    totalSec += e.sec;
    if (amt !== null) totalAmt += amt;
    rows.push([fmtDate(e.date), c?.name || '', t?.name || '', e.note, fmtDur(e.sec), fmtHours(e.sec),
      c?.rate ?? '', amt !== null ? amt.toFixed(2) : '']);
  }
  rows.push([]);
  rows.push(['סה״כ', '', '', '', fmtDur(totalSec), fmtHours(totalSec), '', totalAmt ? totalAmt.toFixed(2) : '']);
  return '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
}

function exportCSV(entries, filename) {
  if (!entries.length) { toast('אין רישומים לייצוא'); return; }
  saveFile(filename, buildCSV(entries), 'text/csv;charset=utf-8');
}

function backup() {
  const payload = { app: 'work-hours', version: 1, exportedAt: new Date().toISOString(), data: S };
  saveFile(`work-hours-backup-${dateStr()}.json`, JSON.stringify(payload, null, 2), 'application/json').then((ok) => {
    if (!ok) return;
    S.meta.lastBackupAt = Date.now();
    save(); render();
  });
}

function restoreFromFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(reader.result);
      const raw = parsed && parsed.data ? parsed.data : parsed;
      if (!raw || !Array.isArray(raw.clients) || !Array.isArray(raw.entries)) throw new Error('bad');
      const data = normalize(raw);
      const msg = `בקובץ: ${data.clients.length} לקוחות, ${data.entries.length} רישומים.\n\nלהחליף את כל הנתונים הנוכחיים בנתוני הגיבוי?`;
      if (!confirm(msg)) return;
      data.meta.lastBackupAt = Date.now();
      data.meta.badge = S.meta.badge;
      S = data;
      save();
      location.hash = '#/';
      render();
      toast('השחזור הושלם ✓');
    } catch (err) {
      alert('הקובץ אינו קובץ גיבוי תקין של האפליקציה.');
    }
  };
  reader.readAsText(file);
}

/* ---------- טיפול בלחיצות (אחד לכל האפליקציה) ---------- */
document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  const id = el.dataset.id;
  if (el.tagName === 'A' && el.getAttribute('href') === '#') ev.preventDefault();

  switch (act) {
    case 'close': closeSheet(); break;
    case 'stop': stopTimer(); break;
    case 'toggle-client': if (isRunning(id)) stopTimer(); else startTimer(id, null); break; // עוצר גם אם רץ על משימה של הלקוח
    case 'toggle-task': { const t = getTask(id); if (t) toggleTimer(t.clientId, t.id); break; }
    case 'add-client': openClientForm(); break;
    case 'edit-client': openClientForm(id); break;
    case 'delete-client': {
      const c = getClient(id);
      const n = S.entries.filter((e) => e.clientId === id).length;
      if (!confirm(`למחוק את "${c.name}"?\nיימחקו גם ${n} רישומי שעות והמשימות שלו. אי אפשר לבטל.`)) return;
      S.clients = S.clients.filter((x) => x.id !== id);
      S.tasks = S.tasks.filter((x) => x.clientId !== id);
      S.entries = S.entries.filter((x) => x.clientId !== id);
      if (S.timer && S.timer.clientId === id) S.timer = null;
      save(); closeSheet(); location.hash = '#/'; render();
      break;
    }
    case 'toggle-done': {
      const t = getTask(id);
      if (!t) break;
      setStatus(t, t.done ? 'todo' : 'done');
      if (t.done && isRunning(t.clientId, t.id)) stopTimer({ silent: true });
      save(); render();
      if (t.done) toast('✅ המשימה הושלמה');
      break;
    }
    case 'status': openStatusSheet(id); break;
    case 'set-status': {
      const t = getTask(id);
      if (!t) break;
      setStatus(t, el.dataset.st);
      if (t.done && isRunning(t.clientId, t.id)) stopTimer({ silent: true });
      save(); closeSheet(); render();
      toast(`${STATUSES[t.status].icon} ${STATUSES[t.status].label}`);
      break;
    }
    case 'resume': {
      const l = S.meta.last;
      if (l && getClient(l.clientId)) startTimer(l.clientId, l.taskId && getTask(l.taskId) ? l.taskId : null);
      break;
    }
    case 'edit-task': openTaskForm(id); break;
    case 'delete-task': {
      const t = getTask(id);
      if (!confirm(`למחוק את המשימה "${t.name}"?\n(השעות שנרשמו עליה יישארו ביומן, ללא משימה)`)) return;
      S.tasks = S.tasks.filter((x) => x.id !== id);
      S.entries.forEach((e) => { if (e.taskId === id) e.taskId = null; });
      if (S.timer && S.timer.taskId === id) S.timer.taskId = null;
      save(); closeSheet(); render();
      break;
    }
    case 'add-entry': openEntryForm(null, { clientId: el.dataset.client }); break;
    case 'edit-entry': openEntryForm(id); break;
    case 'delete-entry':
      if (!confirm('למחוק את הרישום?')) return;
      S.entries = S.entries.filter((x) => x.id !== id);
      save(); closeSheet(); render();
      break;
    case 'month': summaryMonth = shiftMonth(summaryMonth, Number(el.dataset.d)); render(); break;
    case 'export-month':
      exportCSV(S.entries.filter((e) => monthOf(e.date) === summaryMonth), `work-hours-${summaryMonth}.csv`);
      break;
    case 'export-all': exportCSV(S.entries, `work-hours-all-${dateStr()}.csv`); break;
    case 'export-client': exportCSV(S.entries.filter((e) => e.clientId === id), `work-hours-client-${dateStr()}.csv`); break;
    case 'backup': backup(); break;
    case 'snooze-backup': S.meta.backupSnoozeUntil = Date.now() + 3 * DAY_MS; save(); render(); break;
    case 'badge-on': enableBadge(); break;
    case 'badge-off': S.meta.badge = false; save(); render(); break;
    case 'forgot-fix': closeSheet(); stopTimer({ forgot: true }); break;
    case 'forgot-snooze':
      if (S.timer) { S.timer.snoozeUntil = Date.now() + 4 * 3600 * 1000; save(); }
      closeSheet();
      break;
    case 'wipe':
      if (!confirm('למחוק את כל הנתונים? מומלץ לגבות קודם.')) return;
      if (!confirm('בטוח? הפעולה סופית.')) return;
      S = emptyData(); save(); location.hash = '#/'; render();
      break;
    default: break;
  }
});

document.addEventListener('submit', (ev) => {
  const form = ev.target;
  if (form.dataset.form === 'add-task') {
    ev.preventDefault();
    const name = form.name.value.trim();
    if (!name) return;
    S.tasks.push({ id: uid(), clientId: form.dataset.client, name, status: 'todo', done: false, waitingSince: null, subtasks: [], due: null, dueTime: null, priority: 'normal' });
    save(); render();
    setTimeout(() => { const inp = $('form[data-form="add-task"] input'); if (inp) inp.focus(); }, 0);
  }
});

document.addEventListener('change', (ev) => {
  if (ev.target.id === 'restoreFile' && ev.target.files[0]) {
    restoreFromFile(ev.target.files[0]);
    ev.target.value = '';
  }
});

$('#backBtn').addEventListener('click', () => { location.hash = '#/'; });
document.addEventListener('toggle', (ev) => { if (ev.target.classList && ev.target.classList.contains('done-group')) showDone = ev.target.open; }, true);
window.addEventListener('hashchange', () => { closeSheet(); render(); window.scrollTo(0, 0); });

// כשחוזרים לאפליקציה (למשל אחרי שהייתה ברקע) – מרעננים את התצוגה
document.addEventListener('visibilitychange', () => { if (!document.hidden) { render(); checkForgottenTimer(); } });
// אם הנתונים השתנו בלשונית אחרת
window.addEventListener('storage', (ev) => { if (ev.key === STORAGE_KEY) { S = load(); render(); } });

/* ---------- הפעלה ---------- */
render();
checkForgottenTimer();

// בקשה מהדפדפן לא למחוק את הנתונים כשחסר מקום
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

// Service Worker – מאפשר לאפליקציה לעבוד גם בלי אינטרנט
// כשיש גרסה חדשה – האפליקציה מתרעננת לבד
if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloaded) { reloaded = true; location.reload(); }
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
      // בדיקת עדכון בכל פעם שחוזרים לאפליקציה
      document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
    }).catch(console.warn);
  });
}
