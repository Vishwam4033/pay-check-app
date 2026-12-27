// Pay Check web app: keeps working offline after the first visit.
// Google sign-in and Google Drive always go straight to the network.
var VERSION = '3.0.0';
var SHELL = 'paycheck-shell-' + VERSION;
var LIB = 'paycheck-lib-v1';
var FILES = ['./', 'style.css?v=' + VERSION, 'calc.js?v=' + VERSION, 'csv.js?v=' + VERSION, 'ocr.js?v=' + VERSION,
  'shots.js?v=' + VERSION, 'app.js?v=' + VERSION, 'manifest.webmanifest', 'icons/apple-touch-icon.png', 'icons/icon-192.png', 'icons/favicon-32.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(SHELL).then(function (c) { return c.addAll(FILES); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf('paycheck-shell-') === 0 && k !== SHELL; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    var appPath = new URL('./', self.registration.scope).pathname;
    if (url.pathname !== appPath && url.pathname !== appPath + 'index.html') {
      // Other pages (About, Privacy) never replace the saved app page.
      e.respondWith(fetch(req).catch(function () { return caches.match(req); }));
      return;
    }
    // The newest app page when online, the saved one when offline. Google's ?code= sign-in return lands here too.
    e.respondWith(fetch(req).then(function (res) {
      if (res.ok) { var copy = res.clone(); caches.open(SHELL).then(function (c) { c.put('./', copy); }); }
      return res;
    }).catch(function () { return caches.match('./'); }));
    return;
  }
  if (url.pathname.indexOf('/lib/') >= 0) {
    // The text reader is large: download it once, then keep it.
    e.respondWith(caches.open(LIB).then(function (c) {
      return c.match(req).then(function (hit) {
        return hit || fetch(req).then(function (res) { if (res.ok) c.put(req, res.clone()); return res; });
      });
    }));
    return;
  }
  e.respondWith(caches.match(req).then(function (hit) {
    return hit || fetch(req).then(function (res) {
      if (res.ok && res.type === 'basic') { var copy = res.clone(); caches.open(SHELL).then(function (c) { c.put(req, copy); }); }
      return res;
    });
  }));
});
