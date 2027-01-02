/* 自由档案 service worker: app shell cache, network-first pages */
var CACHE = "ziyou-dangan-v100";
/* 安装时只预缓存小文件立刻装好：以前 addAll 等 index+upload.js 五百多KB
   全下完才算装好，网慢时装桌面一直卡“正在安装”。大文件改后台慢慢补，
   补不上也不挡安装，页面打开时本来就会走网络优先再存缓存。 */
var SHELL = [
  "./manifest.webmanifest",
  "./icon.svg",
  "./icon-maskable.svg"
];
var SHELL_LAZY = [
  "./index.html",
  "./upload.css?v=20270101o",
  "./upload.js?v=20270102b",
  "./ai.js?v=20270102a"
];

self.addEventListener("install", function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (c) {
      SHELL_LAZY.forEach(function (u) { c.add(u).catch(function () {}); });
      return Promise.all(SHELL.map(function (u) {
        return c.add(u).catch(function () {});
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        return (k === CACHE || k === "ziyou-books-v1") ? null : caches.delete(k);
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
  /* 书文件不经 SW：cache-first 会在后台把整本书再下一遍抢带宽，
     大文件塞缓存还挤配额；Range 请求的 206 响应也不能进缓存。 */
  if (/\/(pdf|epub|txt|docx|mobi)\//.test(url.pathname) || /\.(pdf|epub|txt|docx|mobi|b64)$/.test(url.pathname)) return;

  var withTimeout = function (ms) {
    return Promise.race([
      fetch(req, { cache: "no-store" }),
      new Promise(function (_, reject) { setTimeout(function () { reject(new Error("timeout")); }, ms); })
    ]);
  };

  /* 页面：网络优先但最多等 4 秒，慢/卡就先给缓存页（刷新不白屏干等），
     书目由页面自己后台拉最新。代码同理，超时退缓存。 */
  if (req.mode === "navigate" || url.pathname.endsWith(".js") || url.pathname.endsWith(".css")) {
    e.respondWith(
      withTimeout(req.mode === "navigate" ? 1800 : 6000).then(function (res) {
        if (res.ok) {
          var copy = res.clone();
          caches.open(CACHE).then(function (c) {
            c.put(req.mode === "navigate" ? "./index.html" : req, copy);
          }).catch(function () {});
        }
        return res;
      }).catch(function () {
        if (req.mode === "navigate") return caches.match("./index.html");
        return caches.match(req, { ignoreSearch: true }).then(function (hit) {
          return hit || fetch(req);
        });
      })
    );
    return;
  }
  /* books.json 直连网络不缓存，旧书目不能从 SW 里冒出来 */
  if (url.pathname.endsWith("books.json") || url.pathname.endsWith("intros.json")) return;

  /* static assets: cache first, refresh in background */
  e.respondWith(
    caches.match(req, { ignoreSearch: false }).then(function (hit) {
      var net = fetch(req).then(function (res) {
        if (res.ok) {
          var copy = res.clone();
          caches.open(CACHE).then(function (c) { c.put(req, copy); }).catch(function () {});
        }
        return res;
      }).catch(function () { return hit; });
      return hit || net;
    })
  );
});
