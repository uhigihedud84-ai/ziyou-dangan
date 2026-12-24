/* 自由档案 service worker: app shell cache, network-first pages */
var CACHE = "ziyou-dangan-v10";
var SHELL = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./icon.svg",
  "./icon-maskable.svg",
  "./upload.css?v=20261224h",
  "./upload.js?v=20261224i"
];

self.addEventListener("install", function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (c) { return c.addAll(SHELL); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        return k === CACHE ? null : caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET") return;
  var url = new URL(req.url);
  /* GitHub API (book list / upload) always live, never cached */
  if (url.hostname === "api.github.com") return;
  if (url.origin !== self.location.origin) return;

  /* pages + book list + code: network first so fixes/new books show at once.
     upload.js 以前走 cache-first，手机会一直跑旧版代码（换封面修复到不了），
     所以 .js/.css 也改 network-first，断网才退回缓存。 */
  if (req.mode === "navigate" || url.pathname.endsWith("books.json") ||
      url.pathname.endsWith(".js") || url.pathname.endsWith(".css")) {
    e.respondWith(
      fetch(req, { cache: "no-store" }).then(function (res) {
        if (res.ok && req.mode === "navigate") {
          var copy = res.clone();
          caches.open(CACHE).then(function (c) { c.put("./index.html", copy); });
        } else if (res.ok && !url.pathname.endsWith("books.json")) {
          var copy2 = res.clone();
          caches.open(CACHE).then(function (c) { c.put(req, copy2); });
        }
        return res;
      }).catch(function () {
        if (req.mode === "navigate") return caches.match("./index.html");
        return caches.match(req, { ignoreSearch: true });
      })
    );
    return;
  }

  /* static assets: cache first, refresh in background */
  e.respondWith(
    caches.match(req, { ignoreSearch: false }).then(function (hit) {
      var net = fetch(req).then(function (res) {
        if (res.ok) {
          var copy = res.clone();
          caches.open(CACHE).then(function (c) { c.put(req, copy); });
        }
        return res;
      }).catch(function () { return hit; });
      return hit || net;
    })
  );
});
