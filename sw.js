// Einfacher Cache fuer die App-Dateien, damit sie auch bei schlechtem Netz an der Piste starten.
var CACHE = 'ski-v5';
var SHELL = ['./', 'index.html', 'style.css', 'app.js', 'data/ski-data.js', 'icon.svg', 'manifest.json', 'vendor/maplibre/maplibre-gl.js', 'vendor/maplibre/maplibre-gl.css'];
self.addEventListener('install', function (e) { e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(SHELL); })); self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(caches.keys().then(function (ks) { return Promise.all(ks.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); })); })); });
self.addEventListener('fetch', function (e) {
  var url = new URL(e.request.url);
  if (url.origin !== location.origin) return; // Karte und Wetter immer live
  e.respondWith(fetch(e.request).then(function (r) { var cp = r.clone(); caches.open(CACHE).then(function (c) { c.put(e.request, cp); }); return r; }).catch(function () { return caches.match(e.request); }));
});
