// Service Worker: שומר עותק של קבצי האפליקציה כדי שתיפתח גם בלי אינטרנט.
// כשיש אינטרנט – תמיד בודק מול השרת אם יש גרסה חדשה (ולא משתמש בעותק ישן).
const CACHE = 'work-hours-v11';
const ASSETS = [
  './', './index.html', './style.css', './app.js', './manifest.webmanifest',
  './icons/apple-touch-icon.png', './icons/icon-192.png', './icons/icon-512.png', './icons/favicon-32.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  // אירוע ליומן: האפליקציה שולחת את תוכן הקובץ בכתובת, ואנחנו מחזירים אותו כקובץ יומן
  if (url.pathname.endsWith('/event.ics')) {
    e.respondWith(new Response(url.searchParams.get('d') || '', {
      headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'inline; filename="task.ics"' },
    }));
    return;
  }
  e.respondWith(
    fetch(req, { cache: 'no-cache' }) // no-cache = לבדוק מול השרת בכל פעם
      .then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match('./index.html')))
  );
});
