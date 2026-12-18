/*
 * בדיקות אוטומטיות לאפליקציה.
 * מריצים את האפליקציה בדפדפן שמדמה אייפון, עוברים על הפעולות העיקריות ובודקים שהכל עובד.
 *
 * הרצה (מתיקיית הפרויקט):   node tests/e2e.js
 * דרוש: Node.js ו-Playwright (npm install playwright && npx playwright install chromium)
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium, devices } = require('playwright');

const ROOT = path.join(__dirname, '..');
const PORT = 8799;
const KEY = 'work-hours-data-v1';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

/* שרת קטן שמגיש את קבצי האפליקציה */
function startServer() {
  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent(req.url.split('?')[0]);
    const file = path.join(ROOT, urlPath === '/' ? 'index.html' : urlPath);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); res.end(); return;
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(PORT, () => resolve(server)));
}

let passed = 0;
const failures = [];
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.log(`  ✓ ${name}`); }
  else { failures.push(name); console.log(`  ✗ ${name} ${detail}`); }
}

const day = (n) => { const d = new Date(Date.now() + n * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

(async () => {
  const server = await startServer();
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['iPhone 13'], locale: 'he-IL', timezoneId: 'Asia/Jerusalem', acceptDownloads: true });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('dialog', (d) => d.accept());
  const URL = `http://localhost:${PORT}/`;
  const data = () => p.evaluate((k) => JSON.parse(localStorage.getItem(k)), KEY);
  const setData = async (obj) => { await p.evaluate(([k, v]) => localStorage.setItem(k, JSON.stringify(v)), [KEY, obj]); await p.reload(); await p.waitForTimeout(200); };
  const go = async (hash) => { await p.evaluate((h) => { location.hash = h; }, hash); await p.waitForTimeout(150); };
  const shiftTimer = (min) => p.evaluate((m) => { S.timers.forEach((x) => { x.startedAt -= m * 60000; }); save(); }, min);

  try {
    await p.goto(URL);
    await p.evaluate(() => localStorage.clear());
    await p.reload();

    console.log('לקוחות וטיימר');
    await p.click('[data-act=add-client]');
    await p.fill('form[data-form=client] input[name=name]', 'חברת אלפא');
    await p.fill('form[data-form=client] input[name=rate]', '150');
    await p.click('form[data-form=client] button[type=submit]');
    await p.click('[data-act=add-client]');
    await p.fill('form[data-form=client] input[name=name]', 'לקוח בטא');
    await p.click('form[data-form=client] button[type=submit]');
    check('נוספו שני לקוחות', (await data()).clients.length === 2);

    await p.click('.crow:has-text("אלפא") [data-act=toggle-client]');
    await shiftTimer(85);
    await p.reload(); await p.waitForTimeout(1200);
    const shown = await p.textContent('.crow.running .cc-sub');
    check('הטיימר ממשיך לספור אחרי סגירה ופתיחה', /1:25:0\d/.test(shown), shown);
    check('לקוח עם טיימר פעיל מופיע ראשון', (await p.textContent('.crow .cc-name')) === 'חברת אלפא');

    console.log('שני טיימרים במקביל והחלפה');
    await p.click('.crow:has-text("בטא") [data-act=toggle-client]');
    check('הפעלה כשיש טיימר – מופיעה התראה', (await p.textContent('#sheet h2')).includes('כבר יש טיימר פעיל'));
    check('בהתראה מופיע הטיימר הקיים עם הזמן שלו', /1:25:\d\d/.test(await p.textContent('#sheet .tchoice')));
    check('לא הופעל טיימר שני לפני שבוחרים', (await data()).timers.length === 1);
    await p.click('#sheet [data-act=timer-parallel]');
    let d = await data();
    check('"הפעלה במקביל" – שני טיימרים רצים', d.timers.length === 2 && d.entries.length === 0);
    check('בפס העליון מוצגים שני הטיימרים', (await p.$$('#timerbar .timerbar-inner')).length === 2);
    await p.evaluate(() => { S.clients.push({ id: 'g', name: 'לקוח גמא', rate: null, phone: '', email: '', notes: '' }); save(); render(); });
    await p.click('.crow:has-text("גמא") [data-act=toggle-client]');
    check('כשרצים שניים – אין אפשרות לטיימר שלישי, רק החלפה', !(await p.$('#sheet [data-act=timer-parallel]')) && (await p.$$('#sheet [data-act=timer-replace]')).length === 2);
    await p.click('#sheet .tchoice:has-text("אלפא") [data-act=timer-replace]');
    d = await data();
    const alphaId = d.clients.find((c) => c.name === 'חברת אלפא').id;
    check('החלפה: הטיימר של אלפא נעצר והזמן נשמר ביומן', !d.timers.some((x) => x.clientId === alphaId) && d.entries.some((e) => e.clientId === alphaId && e.sec >= 85 * 60));
    check('החלפה: גמא הופעל ובטא ממשיך לרוץ', d.timers.length === 2 && d.timers.some((x) => x.clientId === 'g') && d.timers.some((x) => x.clientId !== 'g'));
    await p.click('#timerbar .timerbar-inner:has-text("גמא") [data-act=stop]');
    await p.evaluate(() => { S.clients = S.clients.filter((c) => c.id !== 'g'); save(); render(); });
    d = await data();
    check('עצירה מהפס עוצרת רק את הטיימר הזה', d.timers.length === 1 && d.entries.length === 1);

    console.log('"התחלתי לפני" ועצירה');
    const before = d.timers[0].startedAt;
    await p.click('#timerbar [data-act=timer-back]');
    check('כפתור +5 מקדים את ההתחלה ב-5 דקות', (await data()).timers[0].startedAt === before - 5 * 60000);
    await shiftTimer(10);
    await p.click('#timerbar [data-act=stop]');
    check('אחרי עצירה נפתח חלון תיאור', (await p.textContent('#sheet h2')).includes('תיאור'));
    await p.click('#sheet [data-phrase="פגישה"]');
    check('משפט מוכן נכנס לתיאור', (await p.inputValue('#sheet textarea[name=note]')) === 'פגישה');
    await p.click('form[data-form=entry] button[type=submit]');
    d = await data();
    check('הרישום נשמר עם התיאור והמשך', d.entries.some((e) => e.note === 'פגישה' && e.sec >= 15 * 60));
    check('בטא עלה לראש הרשימה (שימוש אחרון)', (await p.textContent('.crow .cc-name')) === 'לקוח בטא');

    // כיבוי השאלה על תיאור
    await go('#/settings');
    await p.click('[data-act=toggle-ask-note]');
    check('ההגדרה "לשאול על תיאור" כבויה', (await data()).meta.askNote === false);
    await go('#/');
    await p.click('.crow:has-text("בטא") [data-act=toggle-client]');
    await shiftTimer(5);
    await p.click('.crow:has-text("בטא") [data-act=toggle-client]');
    check('כשהשאלה כבויה – אין חלון, יש כפתור "הוספת תיאור"', (await p.$eval('#overlay', (e) => e.classList.contains('hidden'))) && (await p.textContent('#toast')).includes('הוספת תיאור'));

    console.log('הוספה ידנית, סיכום וייצוא');
    await go('#/summary');
    await p.click('[data-act=add-entry]');
    await p.selectOption('form[data-form=entry] select[name=client]', { label: 'חברת אלפא' });
    await p.click('[data-add="60"]'); await p.click('[data-add="30"]');
    await p.fill('form[data-form=entry] textarea', 'עם "גרשיים", ופסיק');
    await p.click('form[data-form=entry] button[type=submit]');
    check('רישום ידני נוסף', (await data()).entries.some((e) => e.sec === 5400));
    const csv = await p.evaluate(() => buildCSV(S.entries));
    check('קובץ CSV מתחיל בסימון עברית ל-Excel (BOM)', csv.charCodeAt(0) === 0xFEFF);
    check('גרשיים ופסיקים בתיאור עטופים נכון', csv.includes('"עם ""גרשיים"", ופסיק"'));

    console.log('משימות, סטטוסים ותתי משימות');
    const alpha = (await data()).clients.find((c) => c.name === 'חברת אלפא').id;
    await go(`#/client/${alpha}`);
    for (const n of ['הסכם', 'מצגת']) {
      await p.fill('form[data-form=add-task] input', n);
      await p.press('form[data-form=add-task] input', 'Enter');
      await p.waitForTimeout(100);
    }
    check('נוספו משימות', (await data()).tasks.length === 2);
    check('לכל משימה חדשה נשמר תאריך פתיחה', (await data()).tasks.every((x) => x.createdAt > Date.now() - 600000));
    check('בשורת המשימה מופיע "נפתחה היום"', (await p.textContent('.trow:has-text("הסכם") .t-meta')).includes('נפתחה היום'));
    await p.click('.trow:has-text("הסכם") .t-name');
    check('בחלון המשימה מופיע מתי נפתחה', (await p.textContent('#sheet .opened-line')).includes('נפתחה ב'));
    await p.fill('input[name=subName]', 'טיוטה'); await p.press('input[name=subName]', 'Enter');
    await p.fill('input[name=subName]', 'שליחה'); await p.press('input[name=subName]', 'Enter');
    await p.click('.sub-row:has-text("טיוטה") [data-sub-toggle]');
    await p.click('.seg-status label:has-text("ממתין")');
    await p.click('form[data-form=task] button[type=submit]');
    let t = (await data()).tasks.find((x) => x.name === 'הסכם');
    check('סטטוס "ממתין ללקוח" ותתי משימות נשמרו', t.status === 'waiting' && t.waitingSince > 0 && t.subtasks.length === 2);
    await go('#/tasks');
    check('המשימה מופיעה בקבוצת "ממתין ללקוח"', (await p.textContent('#view')).includes('ממתין ללקוח'));
    await p.click('.trow:has-text("הסכם") [data-act=toggle-task]');
    t = (await data()).tasks.find((x) => x.name === 'הסכם');
    check('הפעלת טיימר על משימה ממתינה מעבירה ל"בעבודה"', t.status === 'doing' && !t.waitingSince);
    await p.click('.trow:has-text("הסכם") [data-act=toggle-done]');
    d = await data();
    check('סימון כהושלם עוצר את הטיימר', d.timers.length === 0 && d.tasks.find((x) => x.name === 'הסכם').status === 'done');

    console.log('יצירת משימה חדשה אחרי עצירת טיימר');
    await go('#/settings');
    await p.click('[data-act=toggle-ask-note]'); // מחזירים את חלון התיאור
    await go('#/');
    const beta = (await data()).clients.find((c) => c.name === 'לקוח בטא').id;
    check('ללקוח בטא אין משימות', !(await data()).tasks.some((x) => x.clientId === beta));
    await p.click('.crow:has-text("בטא") [data-act=toggle-client]');
    await shiftTimer(20);
    await p.click('.crow:has-text("בטא") [data-act=toggle-client]');
    const opts = await p.$$eval('#sheet select[name=task] option', (os) => os.map((o) => o.textContent));
    check('ברשימת המשימות יש "משימה חדשה" גם כשאין משימות', opts.length === 2 && opts[1].includes('משימה חדשה'), opts.join(','));
    check('שדה השם מוסתר עד שבוחרים', await p.$eval('#sheet .new-task', (e) => e.classList.contains('hidden')));
    await p.selectOption('#sheet select[name=task]', '__new__');
    check('בחירה ב"משימה חדשה" מציגה שדה לשם', !(await p.$eval('#sheet .new-task', (e) => e.classList.contains('hidden'))));
    await p.click('form[data-form=entry] button[type=submit]');
    check('בלי שם – לא נשמרת משימה ריקה', !(await data()).tasks.some((x) => x.clientId === beta) && !(await p.$eval('#overlay', (e) => e.classList.contains('hidden'))));
    await p.fill('#sheet input[name=newTask]', 'הסכם שכחתי');
    await p.click('form[data-form=entry] button[type=submit]');
    d = await data();
    const nt = d.tasks.find((x) => x.name === 'הסכם שכחתי');
    const newest = d.entries.filter((e) => e.clientId === beta).sort((a, b) => b.createdAt - a.createdAt)[0];
    check('המשימה נוצרה אצל הלקוח הנכון', !!nt && nt.clientId === beta && nt.status === 'doing');
    check('השעות שויכו למשימה החדשה', newest.taskId === nt.id && newest.sec >= 20 * 60);

    console.log('מחיקה וביטול');
    await go('#/');
    await p.click('#editBtn');
    await p.click('.crow:has-text("בטא") [data-act=delete-client]');
    check('לקוח נמחק בלי חלון אישור', (await data()).clients.length === 1);
    await p.click('#toast [data-act=toast-action]');
    d = await data();
    check('"ביטול" מחזיר את הלקוח והרישומים שלו', d.clients.length === 2 && d.entries.some((e) => e.clientId === d.clients.find((c) => c.name === 'לקוח בטא').id));
    await go(`#/client/${alpha}`);
    await p.click('#editBtn');
    await p.click('.trow:has-text("מצגת") [data-act=delete-task]');
    check('משימה נמחקה', !(await data()).tasks.some((x) => x.name === 'מצגת'));
    await p.click('#toast [data-act=toast-action]');
    check('"ביטול" מחזיר את המשימה', (await data()).tasks.some((x) => x.name === 'מצגת'));

    console.log('גיבוי ושחזור');
    const snapshot = await data();
    await p.evaluate((k) => { S = emptyData(); save(); render(); }, KEY);
    fs.writeFileSync(path.join(__dirname, '.backup-test.json'), JSON.stringify({ app: 'work-hours', data: snapshot }));
    await go('#/settings');
    await p.setInputFiles('#restoreFile', path.join(__dirname, '.backup-test.json'));
    await p.waitForTimeout(300);
    fs.unlinkSync(path.join(__dirname, '.backup-test.json'));
    d = await data();
    check('שחזור מגיבוי מחזיר את כל הנתונים', d.clients.length === snapshot.clients.length && d.entries.length === snapshot.entries.length && d.tasks.length === snapshot.tasks.length);

    console.log('תאימות לנתונים ישנים');
    await setData({
      clients: [{ id: 'a', name: 'ישן', rate: 100 }],
      tasks: [{ id: 't1', clientId: 'a', name: 'משימה ישנה', done: true }, { id: 't2', clientId: 'a', name: 'פתוחה', done: false, due: day(-1) }],
      entries: [{ id: 'e1', clientId: 'a', taskId: 't1', date: day(0), sec: 3600, note: 'x' }],
      timer: { clientId: 'a', taskId: null, startedAt: Date.now() - 60000 }, // טיימר יחיד בפורמט הישן
    });
    d = await p.evaluate(() => S);
    check('נתונים מגרסה ראשונה נטענים ומקבלים סטטוס', d.tasks[0].status === 'done' && d.tasks[1].status === 'todo' && Array.isArray(d.meta.phrases));
    check('משימה ישנה בלי תאריך פתיחה נטענת בלי שגיאה', d.tasks[0].createdAt === null);
    check('טיימר בפורמט הישן ממשיך לרוץ אחרי העדכון', d.timers.length === 1 && d.timers[0].clientId === 'a' && !!d.timers[0].id);
    check('משימה באיחור מופיעה במסך הראשי', (await p.textContent('.peek')).includes('לטיפול בקרוב'));

    console.log('טיימר שנשכח');
    await p.evaluate(() => { S.timers[0].startedAt -= 9 * 3600e3; save(); });
    await p.reload(); await p.waitForTimeout(400);
    check('אחרי 9 שעות האפליקציה שואלת אם שכחת לעצור', !!(await p.$('text=שכחתם לעצור')));

    // הדגשה בלחיצה
    await p.evaluate(() => closeSheet());
    await go('#/');
    const btn = await p.$('.btn.primary, .tabbar a');
    const box = await btn.boundingBox();
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await p.mouse.down();
    check('כפתור מודגש בזמן לחיצה', await btn.evaluate((e) => e.classList.contains('pressed')));
    await p.mouse.up(); await p.waitForTimeout(300);
    check('ההדגשה נעלמת אחרי שעוזבים', !(await btn.evaluate((e) => e.classList.contains('pressed'))));
    check('אין שגיאות JavaScript', errors.length === 0, errors.join(' | '));
  } catch (err) {
    failures.push('הבדיקה נעצרה באמצע');
    console.log('  ✗ שגיאה:', err.message);
  }

  await browser.close();
  server.close();
  console.log(`\n${passed} עברו, ${failures.length} נכשלו`);
  process.exit(failures.length ? 1 : 0);
})();
