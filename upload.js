/* 自由档案：上传新书
   原理：静态站没有服务器，用户用自己的 GitHub 细粒度令牌（同时授权 ziyou-dangan 与 ziyou-dangan-2 两个仓库 Contents 读写；新书文件存 ziyou-dangan-2，书目 books.json 仍在主仓库）
   直接调用 GitHub API：先把 PDF 传到 pdf/ 文件夹，再把书目追加进 books.json。
   首页打开时会自动合并 books.json 里的书。令牌只存在用户自己浏览器里，只发给 api.github.com。 */
(function () {
  "use strict";
  var OWNER = "uhigihedud84-ai", REPO = "ziyou-dangan", REPO2 = "ziyou-dangan-2", BRANCH = "main";
  var MAX_MB = 200;
  var Z = window.__ziyou || null;

  function $(id) { return document.getElementById(id); }
  var uploadView = $("uploadView"), homeView = $("homeView"), detailView = $("detailView");
  if (!uploadView) return;

  /* ---------- 视图切换 ---------- */
  function showUpload() {
    /* 视图切换和返回历史由 index.html 统一管（返回键回首页） */
    if (Z && Z.showUploadView) { Z.showUploadView(); return; }
    homeView.hidden = true; detailView.hidden = true; uploadView.hidden = false;
    var nu = $("navUpload"); if (nu) nu.setAttribute("aria-pressed", "true");
    $("navHome").setAttribute("aria-pressed", "false");
    window.scrollTo(0, 0);
  }
  function hideUpload() {
    uploadView.hidden = true;
    var nu2 = $("navUpload"); if (nu2) nu2.setAttribute("aria-pressed", "false");
  }
  var menuUp = $("menuUpload");
  if (menuUp) menuUp.addEventListener("click", function () {
    if (Z && Z.closeMenu) Z.closeMenu(showUpload); else showUpload();
  });
  ["navHome", "logoBtn"].forEach(function (id) {
    var el = $(id); if (el) el.addEventListener("click", hideUpload);
  });

  /* ---------- 书目读取：绕开 GitHub Pages 缓存 ----------
     Pages 部署有约1分钟延迟且 CDN 会缓存 books.json，刚上传/删除后刷新容易看到旧书目。
     这里直接读 GitHub API 里的最新 books.json（提交完立刻生效），失败再退回本站文件。
     另外把本机刚上传/删除的书记在 localStorage，刷新时先按本机记录显示，
     等服务器书目跟上后自动清理记录，双保险不吃旧缓存。 */
  var PENDING_KEY = "ziyou_pending_books";
  function readPending() {
    try {
      var o = JSON.parse(localStorage.getItem(PENDING_KEY) || "{}");
      if (!o || Date.now() - (o.ts || 0) > 86400000) return { added: [], deleted: [], covers: {} };
      return { added: Array.isArray(o.added) ? o.added : [], deleted: Array.isArray(o.deleted) ? o.deleted : [],
               covers: (o.covers && typeof o.covers === "object") ? o.covers : {} };
    } catch (e) { return { added: [], deleted: [], covers: {} }; }
  }
  function writePending(o) {
    var covers = o.covers || {};
    try {
      if (!o.added.length && !o.deleted.length && !Object.keys(covers).length) localStorage.removeItem(PENDING_KEY);
      else localStorage.setItem(PENDING_KEY, JSON.stringify({ added: o.added, deleted: o.deleted, covers: covers, ts: Date.now() }));
    } catch (e) {
      /* localStorage 满了（书目缓存+待同步条目都带封面）时，至少把换封面/删除记录保住，
         否则刷新后旧封面会盖回来、删掉的书会复活 */
      try {
        localStorage.setItem(PENDING_KEY, JSON.stringify({ added: [], deleted: o.deleted, covers: covers, ts: Date.now() }));
      } catch (e2) {}
    }
  }
  function markAdded(entry) {
    var o = readPending();
    o.deleted = o.deleted.filter(function (id) { return id !== entry.id; });
    if (!o.added.some(function (b) { return b.id === entry.id; })) o.added.push(entry);
    writePending(o);
  }
  function markCover(id, dataUrl) {
    var o = readPending();
    o.covers[id] = dataUrl;
    o.added.forEach(function (b) { if (b.id === id) b.coverImg = dataUrl; });
    writePending(o);
  }
  function clearCoverPending(id, oldUrl) {
    var o = readPending();
    delete o.covers[id];
    o.added.forEach(function (b) { if (b.id === id) { if (oldUrl) b.coverImg = oldUrl; else delete b.coverImg; } });
    writePending(o);
  }
  function markDeleted(id) {
    var o = readPending();
    delete o.covers[id];
    o.added = o.added.filter(function (b) { return b.id !== id; });
    if (o.deleted.indexOf(id) < 0) o.deleted.push(id);
    writePending(o);
  }
  /* 书目带 ETag 条件请求：没变化时 GitHub 回 304、不传那 1MB+ 正文，
     切回页面/反复打开上传页几乎零流量。注意不能带随机参数，否则 ETag 失效。 */
  var BOOKS_CACHE_KEY = "ziyou_books_cache_v1";
  function readBooksCache() {
    try {
      var c = JSON.parse(localStorage.getItem(BOOKS_CACHE_KEY) || "null");
      if (c && Array.isArray(c.list)) return c;
    } catch (e) {}
    return null;
  }
  var lastCacheSig = "";
  function booksSig(list) {
    return list.length + "|" + ((list[0] || {}).id || "") + "|" + ((list[list.length - 1] || {}).id || "");
  }
  function writeBooksCache(list, etag) {
    /* 书目已13MB，localStorage存不下（旧版直接放弃缓存，每次刷新全量重下）。
       改存 Cache Storage（配额大得多），刷新先用它立刻出全书目+封面，
       网络回来再合并最新。localStorage只记etag和条数。
       书目没变就不重复序列化13MB写缓存（刷新卡顿来源之一），
       靠缓存响应头里的签名判断，缓存被清掉时签名对不上会自动重写。 */
    var sig = booksSig(list);
    try {
      localStorage.setItem(BOOKS_CACHE_KEY, JSON.stringify({ etag: etag || "", n: list.length, sig: sig, ts: Date.now() }));
    } catch (e) {}
    if (sig === lastCacheSig) return;
    lastCacheSig = sig;
    if (window.caches) {
      try {
        caches.open("ziyou-books-v1").then(function (c) {
          return c.match("books-cache.json").then(function (hit) {
            if (hit && hit.headers.get("x-books-sig") === sig) return null;
            return c.put("books-cache.json", new Response(JSON.stringify(list),
              { headers: { "Content-Type": "application/json", "X-Books-Sig": sig } }));
          });
        }).catch(function () {});
      } catch (e) {}
    }
  }
  function readBooksCacheStorage() {
    if (!window.caches) return Promise.resolve(null);
    return caches.open("ziyou-books-v1").then(function (c) {
      return c.match("books-cache.json");
    }).then(function (r) {
      return r ? r.json() : null;
    }).then(function (list) {
      return Array.isArray(list) && list.length ? list : null;
    }).catch(function () { return null; });
  }
  /* 用上次缓存的书目+ETag 起步：刷新后条件请求命中 304 就不用重下整份书目 */
  var bootCache = readBooksCache();
  var catCache = { etag: (bootCache && bootCache.etag) || "", list: (bootCache && bootCache.list) || null };
  function fetchCatalogue() {
    /* 书目必须拉到最新：GitHub API 是权威源（提交完立刻有），但未登录限额
       60次/小时很容易撞满、国内直连还可能卡住，所以给它 6 秒超时；
       API 不行时多路镜像一起拉、等齐（最多 7 秒）选条数最多的那份——
       镜像/Pages 的 books.json 有 CDN 缓存、部署延迟，先到的常常是旧书目，
       旧版谁先到用谁还会把旧书目写回本地缓存，新传的书刷新怎么都不出来。 */
    var timedJson = function (url, ms, headers) {
      var ctrl = ("AbortController" in window) ? new AbortController() : null;
      var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, ms) : null;
      var opts = { cache: "no-store" };
      if (headers) opts.headers = headers;
      if (ctrl) opts.signal = ctrl.signal;
      return fetch(url, opts).then(function (r) {
        if (timer) clearTimeout(timer);
        return r;
      }, function (e) { if (timer) clearTimeout(timer); throw e; });
    };
    var api = "https://api.github.com/repos/" + OWNER + "/" + REPO + "/contents/books.json?ref=" + BRANCH;
    var headers = { "Accept": "application/vnd.github.raw+json" };
    /* 本机存了令牌就带上：未登录调 GitHub API 每小时只有60次，刷新/切页面
       很容易撞满然后走慢镜像；带令牌是每小时5000次。令牌只发给 api.github.com。 */
    try {
      var savedTok = localStorage.getItem("ziyou_gh_token") || sessionStorage.getItem("ziyou_gh_token");
      if (savedTok) headers["Authorization"] = "Bearer " + savedTok;
    } catch (e) {}
    if (catCache.etag) headers["If-None-Match"] = catCache.etag;
    /* 先拉本站 books.json（走浏览器HTTP缓存，没变就304/直接用缓存，
       不再每次刷新先等GitHub API再下13MB）；拉到先显示，
       再后台问API有没有更新的（刚上传的书Pages还没部署时靠它补）。 */
    /* Pages的ETag在两个源站间来回变（实测同份书目两个ETag），
       条件请求时灵时不灵、还会逼着每次全量下载。改法：先看响应头ETag，
       是本地缓存书目见过的ETag就取消正文、用Cache Storage里的书目，
       不下载不解析13MB；没见过才解析，并把ETag记到这份书目名下。 */
    var pagesEtags = { sig: "", etags: [] };
    try { pagesEtags = JSON.parse(localStorage.getItem("ziyou_books_pages_etags") || "null") || pagesEtags; } catch (e) {}
    var pagesFirst = fetch("books.json", {}).then(function (r) {
      if (!r.ok) throw new Error("pages " + r.status);
      var pet = r.headers.get("ETag") || "";
      var cached = catCache.list ? Promise.resolve(catCache.list) : readBooksCacheStorage();
      return cached.then(function (cachedList) {
        if (pet && cachedList && cachedList.length &&
            pagesEtags.sig === booksSig(cachedList) && pagesEtags.etags.indexOf(pet) >= 0) {
          if (r.body && r.body.cancel) r.body.cancel().catch(function () {});
          return cachedList;
        }
        return r.json().then(function (list) {
          if (pet && Array.isArray(list) && list.length) {
            var sig = booksSig(list);
            if (pagesEtags.sig !== sig) pagesEtags = { sig: sig, etags: [] };
            if (pagesEtags.etags.indexOf(pet) < 0) pagesEtags.etags.push(pet);
            pagesEtags.etags = pagesEtags.etags.slice(-4);
            try { localStorage.setItem("ziyou_books_pages_etags", JSON.stringify(pagesEtags)); } catch (e) {}
          }
          return list;
        });
      });
    }).then(function (list) {
      if (!Array.isArray(list) || !list.length) throw new Error("pages empty");
      if (!catCache.list || list.length >= catCache.list.length) {
        catCache.list = list; writeBooksCache(list, catCache.etag);
      } else {
        /* Pages部署延迟时这份比本地缓存还旧：别拿旧书目覆盖/删掉新书 */
        list = catCache.list;
      }
      /* 后台新鲜度核对：API条数更多/首尾不同才合并，不打扰当前显示 */
      timedJson(api, 8000, headers).then(function (r) {
        if (r.status === 304 || !r.ok) return null;
        var et = r.headers.get("ETag");
        return r.json().then(function (fresh) {
          if (Array.isArray(fresh) && fresh.length &&
              (fresh.length !== list.length ||
               (fresh[fresh.length - 1] || {}).id !== (list[list.length - 1] || {}).id)) {
            catCache.list = fresh; catCache.etag = et || "";
            writeBooksCache(fresh, catCache.etag);
            applyServerList(fresh);
          }
        });
      }).catch(function () {});
      return list;
    });
    return pagesFirst.catch(function () {
      return timedJson(api, 6000, headers)
      .then(function (r) {
        if (r.status === 304 && catCache.list) return catCache.list;
        if (!r.ok) throw new Error("api " + r.status);
        var et = r.headers.get("ETag");
        return r.json().then(function (list) {
          if (Array.isArray(list)) { catCache.list = list; catCache.etag = et || ""; writeBooksCache(list, catCache.etag); }
          return list;
        });
      })
      .catch(function () {
        var t0 = Date.now();
        var urls = [
          "books.json?t=" + t0,
          "https://cdn.statically.io/gh/" + OWNER + "/" + REPO + "@" + BRANCH + "/books.json?t=" + t0,
          "https://gcore.jsdelivr.net/gh/" + OWNER + "/" + REPO + "@" + BRANCH + "/books.json?t=" + t0,
          "https://testingcf.jsdelivr.net/gh/" + OWNER + "/" + REPO + "@" + BRANCH + "/books.json?t=" + t0,
          "https://raw.githubusercontent.com/" + OWNER + "/" + REPO + "/" + BRANCH + "/books.json?t=" + t0
        ];
        return new Promise(function (resolve, reject) {
          var results = [], settled = 0, finished = false, graceTimer = null;
          var ctrls = [];
          var finish = function () {
            if (finished) return;
            finished = true;
            clearTimeout(hardTimer);
            if (graceTimer) clearTimeout(graceTimer);
            /* 已定版就掐掉还在下的镜像：每份书目近3MB，五路下满纯浪费流量和时间 */
            ctrls.forEach(function (c) { try { c.abort(); } catch (e) {} });
            if (!results.length) { reject(new Error("catalogue race failed")); return; }
            /* 选条数最多的（最新）；并列时先到的优先 */
            results.sort(function (a, b) { return b.length - a.length; });
            resolve(results[0]);
          };
          var hardTimer = setTimeout(finish, 7000);
          urls.forEach(function (u, i) {
            setTimeout(function () {
              if (finished) return;
              var ctrl = ("AbortController" in window) ? new AbortController() : null;
              if (ctrl) ctrls.push(ctrl);
              var killer = ctrl ? setTimeout(function () { ctrl.abort(); }, 8000) : null;
              fetch(u, { cache: "no-store", signal: ctrl ? ctrl.signal : undefined })
                .then(function (r) {
                  if (killer) clearTimeout(killer);
                  if (!r.ok) throw new Error(u + " " + r.status);
                  return r.json();
                }).then(function (list) {
                  if (Array.isArray(list)) {
                    results.push(list);
                    /* 早结束：已有本地缓存且这份不比缓存旧，就不用等齐五路；
                       没缓存时第一份到后最多再等1.5秒收更长的，避免旧书目抢先定版 */
                    if (catCache.list && list.length >= catCache.list.length) finish();
                    else if (!catCache.list && !graceTimer) graceTimer = setTimeout(finish, 1500);
                  }
                }).catch(function () {}).then(function () {
                  if (++settled >= urls.length) finish();
                });
            }, i * 300);
          });
        })
          .then(function (list) {
            /* 镜像可能比本地缓存还旧：条数更少就不覆盖缓存、也不回退显示 */
            if (catCache.list && list.length < catCache.list.length) return catCache.list;
            catCache.list = list; catCache.etag = ""; writeBooksCache(list, "");
            return list;
          })
          .catch(function () {
            if (catCache.list) return catCache.list;
            throw new Error("catalogue unavailable");
          });
      })
      .then(function (list) { return Array.isArray(list) ? list : []; });
    });
  }
  function invalidateCatalogue() { catCache.etag = ""; }
  /* 服务器书目 + 本机待同步记录 合并，并清理已同步的记录 */
  function mergePending(serverList) {
    var o = readPending(), serverIds = {};
    serverList.forEach(function (b) { if (b && b.id) serverIds[b.id] = 1; });
    var added = o.added.filter(function (b) { return !serverIds[b.id]; });
    var deleted = o.deleted.filter(function (id) { return serverIds[id]; });
    var covers = {}, srvById = {};
    serverList.forEach(function (b) { if (b && b.id) srvById[b.id] = b; });
    Object.keys(o.covers).forEach(function (id) {
      var srv = srvById[id];
      if (srv && srv.coverImg !== o.covers[id]) covers[id] = o.covers[id];
      else if (!srv && added.some(function (b) { return b.id === id; })) covers[id] = o.covers[id];
    });
    if (added.length !== o.added.length || deleted.length !== o.deleted.length ||
        Object.keys(covers).length !== Object.keys(o.covers).length) {
      writePending({ added: added, deleted: deleted, covers: covers });
    }
    serverList.forEach(function (b) { if (b && covers[b.id]) b.coverImg = covers[b.id]; });
    var delSet = {};
    o.deleted.forEach(function (id) { delSet[id] = 1; });
    var out = serverList.filter(function (b) { return b && b.id && !delSet[b.id]; });
    added.forEach(function (b) { out.push(b); });
    return out;
  }

  /* ---------- AI 批量补介绍（intros.json 只填空 desc，不覆盖已有介绍） ----------
     books.json 已 15MB，整文件推送会被 GitHub 拒（413），介绍单独存
     intros.json，加载书目时合并进空 desc，详情页显示位置不变。 */
  var introsMap = null;
  function fillIntros(list) {
    if (!introsMap || !Array.isArray(list)) return false;
    var changed = false;
    list.forEach(function (b) {
      if (b && b.id && !String(b.desc || "").trim() && introsMap[b.id]) {
        b.desc = introsMap[b.id]; changed = true;
      }
    });
    return changed;
  }
  fetch("intros.json", { cache: "no-store" })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (map) {
      if (!map || typeof map !== "object") return;
      introsMap = map;
      if (catCache.list) fillIntros(catCache.list);
      if (Z && fillIntros(Z.BOOKS)) {
        Z.renderList();
        if (location.hash && location.hash.length > 1) Z.openBook(location.hash.slice(1));
      }
    }).catch(function () {});

  /* ---------- 合并 books.json 里的上传书目 ---------- */
  var lastLoadAt = 0;
  function applyServerList(serverList) {
        fillIntros(serverList);
        var extra = mergePending(serverList);
        /* 先清掉页面里已不存在的上传书（刚删除的），再补新上传的 */
        var keep = {};
        extra.forEach(function (b) { keep[b.id] = 1; });
        var changed = false;
        for (var i = Z.BOOKS.length - 1; i >= 0; i--) {
          var b = Z.BOOKS[i];
          if (b && typeof b.id === "string" && b.id.indexOf("up-") === 0 && !keep[b.id]) {
            Z.BOOKS.splice(i, 1); changed = true;
          }
        }
        var have = {}, byId = {};
        Z.BOOKS.forEach(function (b) { have[b.id] = 1; byId[b.id] = b; });
        extra.forEach(function (b) {
          var cur = byId[b.id];
          if (!cur) return;
          ["title", "author", "cat", "rights", "year", "lang", "pages", "size",
           "format", "pdfName", "repo", "desc", "keywords", "color", "zipped"].forEach(function (k) {
            if (b[k] !== undefined && cur[k] !== b[k]) { cur[k] = b[k]; changed = true; }
          });
          if (b.coverImg && cur.coverImg !== b.coverImg) { cur.coverImg = b.coverImg; changed = true; }
        });
        var fresh = extra.filter(function (b) { return b && b.id && !have[b.id]; });
        if (fresh.length) {
          /* 新上传的排前面 */
          fresh.reverse().forEach(function (b) { Z.BOOKS.unshift(b); });
          changed = true;
        }
        /* 完整书目合并后解除首屏快照锁序、重新随机（见index reshuffleHomeOnce） */
        if (extra.length > 100 && Z.reshuffleHomeOnce && Z.reshuffleHomeOnce()) changed = true;
        if (!changed) return;
        Z.renderList();
        if (location.hash && location.hash.length > 1) Z.openBook(location.hash.slice(1));
  }
  function loadExtraBooks(force) {
    if (!Z) return;
    /* 切标签/回页面别每次都拉书目：30 秒内只拉一次；刷新页面必拉最新 */
    if (!force && Date.now() - lastLoadAt < 30000) return;
    lastLoadAt = Date.now();
    fetchCatalogue()
      .then(applyServerList)
      .catch(function () {
        /* 拉失败别等下次刷新：8 秒后自动再拉一次（只重试一轮） */
        lastLoadAt = 0;
        if (!loadExtraBooks._retried) {
          loadExtraBooks._retried = true;
          setTimeout(function () { loadExtraBooks(true); }, 8000);
        }
      });
  }
  /* 刷新先用本机缓存书目立刻渲染（不等网络），最新书目拉到后再合并更新：
     以前缓存只用来发304，刷新要等API/镜像回来才出上传书，慢网像书丢了。 */
  if (catCache.list && catCache.list.length) {
    try { applyServerList(catCache.list.slice()); } catch (e) {}
  } else {
    /* Cache Storage 里的上次全书目：刷新立刻出全书+封面，不等网络 */
    readBooksCacheStorage().then(function (list) {
      if (list && !catCache.list) {
        catCache.list = list;
        try { applyServerList(list.slice()); } catch (e) {}
      }
    });
  }
  loadExtraBooks();
  /* 回到页面/切回标签时再核对一次最新书目 */
  document.addEventListener("visibilitychange", function () { if (!document.hidden) loadExtraBooks(); });
  window.addEventListener("pageshow", function (e) { if (e.persisted) loadExtraBooks(); });

  /* ---------- 令牌保存 ---------- */
  var tokenInput = $("upToken"), remember = $("upRemember");
  try {
    var saved = localStorage.getItem("ziyou_gh_token") || sessionStorage.getItem("ziyou_gh_token");
    if (saved) { tokenInput.value = saved; remember.checked = !!localStorage.getItem("ziyou_gh_token"); }
  } catch (e) {}
  $("upClearToken").addEventListener("click", function () {
    tokenInput.value = "";
    try { localStorage.removeItem("ziyou_gh_token"); sessionStorage.removeItem("ziyou_gh_token"); } catch (e) {}
    setStatus("已清除本机保存的令牌。", "");
  });
  function saveToken(t) {
    try {
      if (remember.checked) { localStorage.setItem("ziyou_gh_token", t); sessionStorage.removeItem("ziyou_gh_token"); }
      else { sessionStorage.setItem("ziyou_gh_token", t); localStorage.removeItem("ziyou_gh_token"); }
    } catch (e) {}
  }

  /* ---------- 工具 ---------- */
  var statusEl = $("upStatus"), submitBtn = $("upSubmit");
  function setStatus(msg, cls) { statusEl.textContent = msg; statusEl.className = "up-status" + (cls ? " " + cls : ""); }
  /* 点“上传并加进书目”跳相册硬修复（v88，用户 v87 仍跳）：
     选文件已改按钮+隐藏 input、去掉 label for 关联；点下上传的
     pointerdown 那一刻先罩全屏拦截层 2.5 秒吃掉键盘收起/页面上移
     带来的幽灵点击（落到哪都吃），同时全站所有 file input（含头像/
     横幅/通知/封面等 image/*）彻底 disabled + pointer-events:none，
     校验没过（同名跳过等）也锁；上传中一直锁，传完再罩 1.5 秒。 */
  var pickerGuardUntil = 0, pickerGuardTimer = null, pickerWasLocked = false;
  var shieldUntil = 0, shieldStart = 0, shieldTimer = null;
  var pickerShield = document.createElement("div");
  pickerShield.style.cssText = "position:fixed;inset:0;z-index:99999;display:none;background:transparent;touch-action:none";
  ["pointerdown","pointerup","click","touchstart","touchend"].forEach(function (t) {
    pickerShield.addEventListener(t, function (e) { e.preventDefault(); e.stopPropagation(); }, true);
  });
  document.body.appendChild(pickerShield);
  function syncShield() {
    var now = Date.now();
    var on = now >= shieldStart && now < shieldUntil;
    pickerShield.style.display = on ? "block" : "none";
    if (shieldTimer) { clearTimeout(shieldTimer); shieldTimer = null; }
    if (now < shieldStart) shieldTimer = setTimeout(syncShield, shieldStart - now + 10);
    else if (on) shieldTimer = setTimeout(syncShield, shieldUntil - now + 30);
  }
  function syncPickerLock() {
    var locked = !!submitBtn.disabled || Date.now() < pickerGuardUntil;
    if (pickerWasLocked && !submitBtn.disabled && Date.now() >= pickerGuardUntil) {
      pickerGuardUntil = Date.now() + 1500; locked = true;
      shieldStart = Date.now(); shieldUntil = Math.max(shieldUntil, Date.now() + 1500); syncShield();
    }
    pickerWasLocked = locked;
    Array.prototype.forEach.call(document.querySelectorAll('input[type="file"]'), function (el) {
      el.disabled = locked;
      el.style.pointerEvents = locked ? "none" : "";
      if (locked && document.activeElement === el) el.blur();
    });
    ["upFileBtn", "upZipBtn"].forEach(function (id) {
      var el = $(id); if (el) { el.disabled = locked; el.style.pointerEvents = locked ? "none" : ""; }
    });
    if (pickerGuardTimer) { clearTimeout(pickerGuardTimer); pickerGuardTimer = null; }
    if (!submitBtn.disabled && Date.now() < pickerGuardUntil) {
      pickerGuardTimer = setTimeout(function () { pickerWasLocked = false; syncPickerLock(); },
        pickerGuardUntil - Date.now() + 30);
    }
  }
  function guardPickers(ms, shieldMs, shieldDelay) {
    var now = Date.now();
    pickerGuardUntil = Math.max(pickerGuardUntil, now + (ms || 2500));
    /* 拦截层晚 350ms 再罩，免得吃掉上传按钮本身那一下 click；
       键盘收起后的幽灵点击在那之后，正好被罩住 */
    shieldStart = now + (shieldDelay == null ? 350 : shieldDelay);
    shieldUntil = Math.max(shieldUntil, shieldStart + (shieldMs || ms || 2500));
    syncShield(); syncPickerLock();
  }
  function pickersLocked() { return Date.now() < pickerGuardUntil || submitBtn.disabled; }
  /* 锁定期内任何 file input 点击一律吞掉（捕获阶段，全站） */
  document.addEventListener("click", function (e) {
    if (pickersLocked() && e.target && e.target.type === "file") {
      e.preventDefault(); e.stopPropagation();
    }
  }, true);
  /* 选文件按钮：只有没锁时才打开隐藏 input */
  var upFileBtn = $("upFileBtn");
  if (upFileBtn) upFileBtn.addEventListener("click", function () {
    if (pickersLocked()) return;
    $("upFile").click();
  });
  function syncUpFileName() {
    var el = $("upFileName"); if (!el) return;
    var fs = $("upFile").files || [];
    el.textContent = !fs.length ? "未选择文件"
      : fs.length === 1 ? fs[0].name : fs.length + " 个文件";
  }
  /* 点下上传先罩拦截层（pointerdown 在 click/submit/键盘收起之前） */
  ["pointerdown", "touchstart", "click"].forEach(function (t) {
    submitBtn.addEventListener(t, function () { guardPickers(2500, 2500); }, true);
  });
  ["upTitle", "upAuthor", "upToken"].forEach(function (id) {
    var el = $(id); if (!el) return;
    el.addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); guardPickers(1500, 800, 0); el.blur(); }
    });
  });
  if (window.MutationObserver) {
    new MutationObserver(syncPickerLock).observe(submitBtn, { attributes: true, attributeFilter: ["disabled"] });
  }
  syncPickerLock();
  function fmtSize(n) {
    if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1).replace(/\.0$/, "") + " MB";
    return Math.max(1, Math.round(n / 1024)) + " KB";
  }
  function bufToB64(buf) {
    var bytes = new Uint8Array(buf), bin = "", CH = 0x8000;
    for (var i = 0; i < bytes.length; i += CH) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    }
    return btoa(bin);
  }
  function utf8ToB64(s) {
    if (window.TextEncoder) return bufToB64(new TextEncoder().encode(s));
    return btoa(unescape(encodeURIComponent(s)));
  }
  /* 书目近3MB：JS逐段拼字符串编码在手机上要卡一下，改走 FileReader 原生转，
     和大文件上传同一条快路。返回 Promise。 */
  function listToB64(list) {
    var bytes = window.TextEncoder ? new TextEncoder().encode(JSON.stringify(list))
                                   : null;
    if (!bytes) return Promise.resolve(utf8ToB64(JSON.stringify(list)));
    return bufToB64Fast(bytes.buffer);
  }
  function b64ToUtf8(s) { return decodeURIComponent(escape(atob(s.replace(/\n/g, "")))); }

  function gh(token, path, opts) {
    opts = opts || {};
    return fetch("https://api.github.com/repos/" + OWNER + "/" + (opts.repo || REPO) + "/contents/" + path, {
      method: opts.method || "GET",
      cache: "no-store",
      headers: {
        "Authorization": "Bearer " + token,
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28"
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        return { status: r.status, ok: r.ok, data: data };
      });
    }).catch(function () {
      /* 网络抖动时 fetch 直接抛 "Failed to fetch"：以前这里没接，
         原样漏给用户且书目写入不重试（2026-12-28 用户实测）。
         统一转成 status 0，上层按网络失败自动重试。 */
      return { status: 0, ok: false, data: { message: "网络中断" } };
    });
  }
  /* 大文件上传走 XHR：能报真实进度；base64 用 FileReader 原生转，
     比 JS 逐段拼字符串快得多（大文件尤其明显）。 */
  function bufToB64Fast(buf) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(String(fr.result).split(",")[1] || ""); };
      fr.onerror = function () { resolve(bufToB64(buf)); };
      fr.readAsDataURL(new Blob([buf]));
    });
  }
  function ghUpload(token, path, bodyObj, onProgress, repo) {
    return new Promise(function (resolve) {
      var xhr = new XMLHttpRequest();
      xhr.open("PUT", "https://api.github.com/repos/" + OWNER + "/" + (repo || REPO) + "/contents/" + path);
      xhr.setRequestHeader("Authorization", "Bearer " + token);
      xhr.setRequestHeader("Accept", "application/vnd.github+json");
      xhr.setRequestHeader("X-GitHub-Api-Version", "2022-11-28");
      xhr.setRequestHeader("Content-Type", "application/json");
      if (xhr.upload && onProgress) {
        xhr.upload.onprogress = function (ev) {
          if (ev.lengthComputable) onProgress(Math.round(ev.loaded / ev.total * 100));
        };
      }
      xhr.onload = function () {
        var data = {};
        try { data = JSON.parse(xhr.responseText || "{}"); } catch (e) {}
        resolve({ status: xhr.status, ok: xhr.status >= 200 && xhr.status < 300, data: data });
      };
      xhr.onerror = function () { resolve({ status: 0, ok: false, data: { message: "网络中断" } }); };
      /* 大文件慢网也给足时间，但别无限挂着没提示 */
      xhr.timeout = 1800000; /* 单请求超时30分钟：200MB分片后单片约8MB，慢网也够 */
      xhr.ontimeout = function () { resolve({ status: 0, ok: false, data: { message: "上传超时，检查网络后重试" } }); };
      xhr.send(JSON.stringify(bodyObj));
    });
  }
  function ghApi(token, apiPath, method, body, repo) {
    return fetch("https://api.github.com/repos/" + OWNER + "/" + (repo || REPO) + "/" + apiPath, {
      method: method || "GET", cache: "no-store",
      headers: { "Authorization": "Bearer " + token, "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        return { status: r.status, ok: r.ok, data: data };
      });
    }).catch(function () { return { status: 0, ok: false, data: { message: "网络中断" } }; });
  }
  function ghBlobUpload(token, b64, onProgress, repo) {
    return new Promise(function (resolve) {
      var xhr = new XMLHttpRequest();
      xhr.open("POST", "https://api.github.com/repos/" + OWNER + "/" + (repo || REPO) + "/git/blobs");
      xhr.setRequestHeader("Authorization", "Bearer " + token);
      xhr.setRequestHeader("Accept", "application/vnd.github+json");
      xhr.setRequestHeader("X-GitHub-Api-Version", "2022-11-28");
      xhr.setRequestHeader("Content-Type", "application/json");
      if (xhr.upload && onProgress) xhr.upload.onprogress = function (ev) {
        if (ev.lengthComputable) onProgress(Math.round(ev.loaded / ev.total * 100));
      };
      xhr.onload = function () {
        var data = {}; try { data = JSON.parse(xhr.responseText || "{}"); } catch (e) {}
        resolve({ status: xhr.status, ok: xhr.status >= 200 && xhr.status < 300, data: data });
      };
      xhr.onerror = function () { resolve({ status: 0, ok: false, data: { message: "网络中断" } }); };
      xhr.timeout = 1800000;
      xhr.ontimeout = function () { resolve({ status: 0, ok: false, data: { message: "上传超时" } }); };
      xhr.send(JSON.stringify({ content: b64, encoding: "base64" }));
    });
  }
  /* 新仓库刚建是空的、没有 main 分支：分片大书走 Git Data API 要先有分支。
     首次上传前探一下，没有就写一个 README 初始化（只需一次，之后缓存）。 */
  var repo2Ready = null;
  var REPO2_READY_KEY = "ziyou_repo2_ready_v1";
  function forgetRepo2() {
    repo2Ready = null;
    try { localStorage.removeItem(REPO2_READY_KEY); } catch (e) {}
  }
  function ensureRepo2(token, force) {
    /* 新仓库确认过有 main 分支就记在本机，以后打开页面不再探活等一趟往返
       （2026-12-28 用户实测新仓库上传慢3-4秒，探活挡在读文件前面是主因之一）。
       万一仓库被清空，分片提交时查不到分支会清掉标记、重新初始化再重试。 */
    if (!force) {
      try { if (localStorage.getItem(REPO2_READY_KEY)) return Promise.resolve(true); } catch (e) {}
      if (repo2Ready) return repo2Ready;
    }
    if (force || !repo2Ready) {
      repo2Ready = ghApi(token, "git/ref/heads/" + BRANCH, "GET", null, REPO2).then(function (ref) {
        if (ref.ok) {
          try { localStorage.setItem(REPO2_READY_KEY, "1"); } catch (e) {}
          return true;
        }
        /* 空仓查分支 GitHub 返回 409 "Git Repository is empty."，不是 404
           （2026-12-28 用户首传实测）。404=分支不存在，409=空仓，都走初始化。 */
        if (ref.status !== 404 && ref.status !== 409) throw new Error(ghErr(ref, "检查新仓库"));
        return gh(token, "README.md", { method: "PUT", repo: REPO2, body: {
          message: "初始化自由档案存书仓库",
          content: utf8ToB64("# 自由档案存书仓库\n\n新上传的书文件存在这里，网站在 https://uhigihedud84-ai.github.io/ziyou-dangan/\n"),
          branch: BRANCH } }).then(function (put) {
          if (put.ok) {
            try { localStorage.setItem(REPO2_READY_KEY, "1"); } catch (e) {}
            return true;
          }
          /* 并发首传时另一路可能已初始化：再查一次分支，有了就算好。 */
          if (put.status === 409 || put.status === 422) {
            return ghApi(token, "git/ref/heads/" + BRANCH, "GET", null, REPO2).then(function (ref2) {
              if (ref2.ok) {
                try { localStorage.setItem(REPO2_READY_KEY, "1"); } catch (e) {}
                return true;
              }
              throw new Error(ghErr(put, "初始化新仓库"));
            });
          }
          throw new Error(ghErr(put, "初始化新仓库"));
        });
      });
      repo2Ready.catch(function () { repo2Ready = null; });
    }
    return repo2Ready;
  }
  /* 选好文件就后台探活（令牌已填时），等用户检查完书名点上传，探活早做完了，
     不占上传时间。探活失败不打扰用户，真正上传时还会再走一遍并报错。 */
  function prefetchRepo2() {
    var t = tokenInput && tokenInput.value.trim();
    if (t) ensureRepo2(t).catch(function () {});
  }
  function ghErr(res, what) {
    if (res.status === 401) return "令牌不对或已过期，重新生成一个再试。";
    if (res.status === 403 || res.status === 404) return what + "失败：令牌没授权到 ziyou-dangan 和 ziyou-dangan-2 两个仓库，或没给 Contents 读写权限。按上面步骤检查。";
    if (res.status === 422) return what + "失败：文件可能已存在或太大了。";
    return what + "失败（" + res.status + "）：" + ((res.data && res.data.message) || "未知错误");
  }
  /* 读取 books.json 全文 + sha。
     books.json 已超过 1 MB：Contents API 的普通 JSON 响应对 >1 MB 文件只给
     encoding:"none"、content 为空（2026-12-24 实测 1,121,125 字节），
     以前靠 res.data.content 解析书目，换封面/删除/加书都会在这里失败，
     乐观显示的新封面随即被换回旧的，看起来就是“换了还是旧画面”。
     改法：sha 从元数据响应取（大文件也有 sha），全文用 raw 媒体类型取，
     raw 不受 1 MB 上限。 */
  function fetchBooks(token) {
    /* sha（元数据）和全文（raw）同时拉，不再串行等两趟往返；
       书目已近3MB，手机代理下串行等待很明显（2026-12-28 提速）。 */
    var metaP = gh(token, "books.json");
    var rawP = fetch("https://api.github.com/repos/" + OWNER + "/" + REPO +
                 "/contents/books.json?ref=" + BRANCH + "&t=" + Date.now(), {
      cache: "no-store",
      headers: {
        "Authorization": "Bearer " + token,
        "Accept": "application/vnd.github.raw+json",
        "X-GitHub-Api-Version": "2022-11-28"
      }
    }).then(function (r) { return r.ok ? r.text() : null; })
      .catch(function () { return null; });
    return Promise.all([metaP, rawP]).then(function (both) {
      var meta = both[0], text = both[1];
      if (meta.status === 404) return { list: [], sha: null, missing: true };
      if (!meta.ok || !meta.data || !meta.data.sha) throw new Error(ghErr(meta, "读取书目"));
      var sha = meta.data.sha;
      if (text) {
        var list;
        try { list = JSON.parse(text); } catch (e) { throw new Error("书目文件读出来不是完整 JSON，稍后重试。"); }
        return { list: Array.isArray(list) ? list : [], sha: sha };
      }
      /* raw 没拉到时退回元数据里的 base64 全文（小文件时有） */
      if (meta.data.content) {
        var list0;
        try { list0 = JSON.parse(b64ToUtf8(meta.data.content)); } catch (e) { list0 = []; }
        return { list: Array.isArray(list0) ? list0 : [], sha: sha };
      }
      throw new Error("读取书目失败，检查网络后重试。");
    });
  }

  /* ---------- 用 PDF 第一页做封面（失败就用文字封面） ---------- */
  function loadPdfJs() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    return new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = "pdf.min.js";
      s.onload = function () {
        if (window.pdfjsLib) {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc =
            "pdf.worker.min.js";
          resolve(window.pdfjsLib);
        } else reject(new Error("no pdfjs"));
      };
      s.onerror = reject;
      document.head.appendChild(s);
      setTimeout(function () { reject(new Error("timeout")); }, 9000);
    });
  }
  /* 封面选页：很多PDF第一页是空白页，拿它做封面就是白图（站里464本）。
     前4页逐页渲染算墨迹占比，挑第一页够有内容的；全空白就不用封面图。 */
  function renderPageCover(doc, pageNo) {
    return doc.getPage(pageNo).then(function (page) {
      var vp = page.getViewport({ scale: 1 });
      var scale = 320 / vp.width;
      var view = page.getViewport({ scale: scale });
      var canvas = document.createElement("canvas");
      canvas.width = Math.round(view.width); canvas.height = Math.round(view.height);
      var ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
      return page.render({ canvasContext: ctx, viewport: view }).promise.then(function () {
        var ink = 0, total = 0;
        try {
          var d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          for (var i = 0; i < d.length; i += 16) {
            total++;
            if (d[i] < 235 || d[i + 1] < 235 || d[i + 2] < 235) ink++;
          }
        } catch (e) {}
        var out = canvas.toDataURL("image/webp", 0.75);
        if (out.indexOf("data:image/webp") !== 0) out = canvas.toDataURL("image/jpeg", 0.72);
        return { cover: out, inkRatio: total ? ink / total : 0 };
      });
    });
  }
  function pickCover(doc) {
    var pages = doc.numPages, best = null;
    var step = function (n) {
      if (n > Math.min(4, pages)) return Promise.resolve(best);
      return renderPageCover(doc, n).then(function (r) {
        if (!best || r.inkRatio > best.inkRatio) best = r;
        if (r.inkRatio > 0.02) return r;
        return step(n + 1);
      }).catch(function () { return best; });
    };
    return step(1).then(function (r) {
      return { pages: pages, cover: (r && r.inkRatio > 0.003) ? r.cover : "" };
    });
  }
  function coverAndPages(buf) {
    return loadPdfJs().then(function (pdfjs) {
      return pdfjs.getDocument({ data: buf.slice(0) }).promise.then(function (doc) {
        return pickCover(doc).then(function (r) {
          if (doc.destroy) doc.destroy();
          return r;
        });
      });
    }).catch(function () { return { pages: 0, cover: "" }; });
  }

  /* ---------- EPUB 封面：解 zip 找 cover 图，找不到就用默认文字封面 ---------- */
  function loadJsZip() {
    if (window.JSZip) return Promise.resolve(window.JSZip);
    return new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = "https://gcore.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js";
      s.onload = function () { window.JSZip ? resolve(window.JSZip) : reject(new Error("no jszip")); };
      s.onerror = reject;
      document.head.appendChild(s);
      setTimeout(function () { reject(new Error("timeout")); }, 9000);
    });
  }
  function epubCover(src) {
    return loadJsZip().then(function (JSZip) {
      return JSZip.loadAsync(src).then(function (zip) {  /* File 懒解压，不整包读入内存 */
        function textOf(path) {
          var f = zip.file(path);
          return f ? f.async("string") : Promise.reject(new Error("missing " + path));
        }
        return textOf("META-INF/container.xml").then(function (xml) {
          var m = xml.match(/full-path="([^"]+)"/);
          if (!m) throw new Error("no opf");
          var opfPath = m[1];
          var base = opfPath.indexOf("/") >= 0 ? opfPath.slice(0, opfPath.lastIndexOf("/") + 1) : "";
          return textOf(opfPath).then(function (opf) {
            var doc = new DOMParser().parseFromString(opf, "application/xml");
            var items = {};
            Array.prototype.forEach.call(doc.getElementsByTagName("item"), function (it) {
              items[it.getAttribute("id")] = {
                href: it.getAttribute("href") || "",
                type: it.getAttribute("media-type") || "",
                props: it.getAttribute("properties") || ""
              };
            });
            var coverId = null;
            Array.prototype.forEach.call(doc.getElementsByTagName("meta"), function (mt) {
              if ((mt.getAttribute("name") || "").toLowerCase() === "cover") coverId = mt.getAttribute("content");
            });
            var pick = null;
            if (coverId && items[coverId]) pick = items[coverId];
            if (!pick) {
              for (var id in items) {
                if (items[id].props.indexOf("cover-image") >= 0) { pick = items[id]; break; }
              }
            }
            if (!pick) {
              for (var id2 in items) {
                if (/cover/i.test(id2 + " " + items[id2].href) && items[id2].type.indexOf("image/") === 0) { pick = items[id2]; break; }
              }
            }
            if (!pick || !pick.href) throw new Error("no cover");
            var href = pick.href.split("#")[0];
            try { href = decodeURIComponent(href); } catch (e) { /* 编码不规范就用原样 */ }
            var path = href.charAt(0) === "/" ? href.slice(1) : base + href;
            /* 归一化 ../ */
            var parts = [];
            path.split("/").forEach(function (seg) {
              if (seg === "..") parts.pop();
              else if (seg && seg !== ".") parts.push(seg);
            });
            var f = zip.file(parts.join("/")) || zip.file(href);
            if (!f) throw new Error("cover file missing");
            return f.async("blob");
          });
        });
      });
    }).then(function (blob) {
      return compressImage(new File([blob], "cover", { type: blob.type || "image/jpeg" }));
    }).then(function (dataUrl) { return { pages: 0, cover: dataUrl }; })
      .catch(function () { return { pages: 0, cover: "" }; });
  }


  function loadJsZipMulti() {
    if (window.JSZip) return Promise.resolve(window.JSZip);
    var mirrors = ["gcore.jsdelivr.net", "testingcf.jsdelivr.net", "fastly.jsdelivr.net", "cdn.jsdelivr.net"];
    var urls = mirrors.map(function(h){ return "https://" + h + "/npm/jszip@3.10.1/dist/jszip.min.js"; });
    urls.push("https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js");
    var i = 0;
    var next = function(){
      if (window.JSZip) return Promise.resolve(window.JSZip);
      if (i >= urls.length) return Promise.reject(new Error("jszip load failed"));
      return new Promise(function(resolve, reject){
        var s = document.createElement("script");
        var timer = setTimeout(function(){ s.remove(); reject(new Error("timeout")); }, 6000);
        s.src = urls[i++];
        s.onload = function(){ clearTimeout(timer); window.JSZip ? resolve(window.JSZip) : reject(new Error("no jszip")); };
        s.onerror = function(){ clearTimeout(timer); s.remove(); reject(new Error("error")); };
        document.head.appendChild(s);
      }).catch(next);
    };
    return next();
  }
  function docxCover(file) {
    return loadJsZipMulti().then(function(JSZip){ return JSZip.loadAsync(file); }).then(function(zip){
      var names = Object.keys(zip.files).filter(function(n){
        return /^word\/media\//.test(n) && /\.(jpe?g|png|webp)$/i.test(n);
      }).sort();
      if (!names.length) throw new Error("no image");
      return zip.file(names[0]).async("blob");
    }).then(function(blob){
      return compressImage(new File([blob], "cover", { type: blob.type || "image/jpeg" }));
    }).then(function(dataUrl){ return { pages: 0, cover: dataUrl }; })
      .catch(function(){ return { pages: 0, cover: "" }; });
  }
  function decodeTxtHead(file) {
    return file.slice(0, 256 * 1024).arrayBuffer().then(function(buf){
      var u = new Uint8Array(buf);
      if (u.length >= 3 && u[0] === 0xEF && u[1] === 0xBB && u[2] === 0xBF)
        return new TextDecoder("utf-8").decode(u.subarray(3));
      if (u.length >= 2 && u[0] === 0xFF && u[1] === 0xFE) return new TextDecoder("utf-16le").decode(u);
      if (u.length >= 2 && u[0] === 0xFE && u[1] === 0xFF) return new TextDecoder("utf-16be").decode(u);
      try { return new TextDecoder("utf-8", { fatal: true }).decode(u); }
      catch (e) { return new TextDecoder("gbk").decode(u); }
    });
  }
  /* 自动介绍清洗：去 HTML/实体/乱码，过滤链接/ISBN/版权行，截断 500 字；拿不准返回空，不编造 */
  function cleanDesc(raw) {
    var t = String(raw || "");
    t = t.replace(/<br\s*\/?>/gi, " ").replace(/<\/p>/gi, " ").replace(/<[^>]+>/g, " ");
    t = t.replace(/&nbsp;/gi, " ").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
         .replace(/&quot;/gi, '"').replace(/&#0?39;|&apos;/gi, "'").replace(/&amp;/gi, "&");
    t = t.replace(/<[^>]+>/g, " ");
    t = t.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd]/g, " ");
    t = t.replace(/\s+/g, " ").trim();
    t = t.replace(/^(内容简介|书籍介绍|简介|摘要|description|abstract)\s*[:：]\s*/i, "").trim();
    if (t.length < 20) return "";
    if (/^https?:\/\/\S+$/i.test(t)) return "";
    if (/^(isbn|issn)\b/i.test(t)) return "";
    if (/\d{4}\s*-\s*\d{4}/.test(t) && t.length < 60 && !/[。.]/.test(t)) return "";  /* 主题词表头，不是介绍 */
    if (/ -- /.test(t) && t.length < 80) return "";
    if (/^(copyright|©|版权所有|出版社[:：]|出版发行|印刷[:：]|定价[:：])/i.test(t)) return "";
    if ((t.match(/https?:\/\//gi) || []).length >= 2 && t.length < 160) return "";
    var bad = (t.match(/[\ufffd]/g) || []).length;
    if (bad > 2) return "";
    if (t.length > 500) {
      t = t.slice(0, 500);
      var cut = Math.max(t.lastIndexOf("。"), t.lastIndexOf("."), t.lastIndexOf("；"), t.lastIndexOf("!"), t.lastIndexOf("？"));
      if (cut > 300) t = t.slice(0, cut + 1);
      t = t.trim();
    }
    return t;
  }
  function txtDescFromText(text) {
    /* TXT：跳过书名/作者/目录/版权等行，取开头像正文的长段落；没有就留空 */
    var paras = String(text || "").split(/\r?\n\s*\r?\n/).map(function (x) {
      return x.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean).join("");
    }).filter(Boolean);
    if (paras.length < 2) {
      paras = String(text || "").split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
    }
    var out = [];
    for (var i = 0; i < paras.length && i < 90; i++) {
      var t = paras[i].replace(/^(内容简介|书籍介绍|简介|摘要)[:：]\s*/, "");
      if (/^(书名|标题|作者|著者|编者|译者|出版社|出版|版权|isbn|issn|目录|contents)\b/i.test(t)) continue;
      if (/^\(?anonymous\)?$/i.test(t) || /^(佚名|无名氏|匿名|未知作者)$/.test(t)) continue;
      if (/^[A-Za-z]{1,4}\d{1,5}$/.test(t)) continue;   /* LX147 这类编号行 */
      if (/^第.{1,12}[章节回卷篇部]\s*$/.test(t) || /^(序言|前言|引言|后记|附录|目录)\s*$/.test(t)) continue;
      if (/\.{3,}\s*\d+$/.test(t) || /…{2,}\s*\d+$/.test(t)) continue;  /* 目录点线页码 */
      if (/https?:\/\//i.test(t) && t.length < 160) continue;
      if (t.length < 35 && !/[。！？.!?]$/.test(t)) continue;  /* 短行多半是标题/目录 */
      if (t.length < 20) continue;
      out.push(t);
      if (out.join("").length >= 320) break;
    }
    return cleanDesc(out.join(" "));
  }
  function txtMeta(file) {
    return decodeTxtHead(file).then(function(text){
      var lines = text.split(/\r?\n/).map(function(s){ return s.trim(); }).filter(Boolean).slice(0, 30);
      var title = "", author = "";
      for (var i = 0; i < lines.length; i++) {
        var m = lines[i].match(/^(?:书名|标题)[:：]\s*(.{2,60})$/);
        if (m && !title) title = cleanMeta(m[1]);
        m = lines[i].match(/^(?:作者|著者|编者)[:：]\s*(.{2,20})$/);
        if (m && !author) author = cleanMeta(m[1], true);
      }
      if (!title && lines.length) {
        var first = lines[0].replace(/^《|》$/g, "");
        if (first.length >= 2 && first.length <= 40 && !/第.+[章节回]|目录|序言|前言/.test(first))
          title = cleanMeta(first);
      }
      return { title: title, author: author, desc: txtDescFromText(text) };
    }).catch(function(){ return { title: "", author: "", desc: "" }; });
  }
  function docxMeta(file) {
    return loadJsZipMulti().then(function(JSZip){ return JSZip.loadAsync(file); }).then(function(zip){
      var core = zip.file("docProps/core.xml");
      var coreP = !core ? Promise.resolve({ title: "", author: "", desc: "" })
        : core.async("string").then(function(xml){
        var doc = new DOMParser().parseFromString(xml, "application/xml");
        function val(local){
          var els = doc.getElementsByTagName("*");
          for (var i = 0; i < els.length; i++)
            if ((els[i].localName || "") === local) return (els[i].textContent || "").trim();
          return "";
        }
        return { title: cleanMeta(val("title")), author: cleanMeta(val("creator"), true),
                 desc: cleanDesc(val("description") || val("comments") || val("subject")) };
        });
      return coreP.then(function(meta){
        if (meta.desc) return meta;
        var docF = zip.file("word/document.xml");
        if (!docF) return meta;
        return docF.async("string").then(function(xml){
          var paras = xml.split(/<w:p[ >]/).map(function(chunk){
            var ts = [], m, re = /<w:t[^>]*>([^<]*)<\/w:t>/g;
            while ((m = re.exec(chunk))) ts.push(m[1]);
            return ts.join("");
          }).filter(Boolean);
          meta.desc = txtDescFromText(paras.join("\n\n"));
          return meta;
        }).catch(function(){ return meta; });
      });
    }).catch(function(){ return { title: "", author: "", desc: "" }; });
  }
  function mobiMeta(file) {
    /* MOBI 头：PalmDB 名(0-31) + EXTH 100作者/503书名，提不到留空 */
    return file.slice(0, 512 * 1024).arrayBuffer().then(function(buf){
      var u = new Uint8Array(buf), dv = new DataView(buf);
      var title = "", author = "", desc = "";
      var name = "";
      for (var i = 0; i < 32 && i < u.length && u[i]; i++) name += String.fromCharCode(u[i]);
      try { title = cleanMeta(new TextDecoder("utf-8", { fatal: true }).decode(u.subarray(0, name.length))); }
      catch (e) { try { title = cleanMeta(new TextDecoder("gbk").decode(u.subarray(0, name.length))); } catch (e2) {} }
      if (/^BOOKMOBI|MOBI/.test(title)) title = "";
      /* 找 EXTH */
      for (var j = 0; j + 12 < u.length; j++) {
        if (u[j] === 0x45 && u[j+1] === 0x58 && u[j+2] === 0x54 && u[j+3] === 0x48) {
          var count = dv.getUint32(j + 8), p = j + 12;
          for (var k = 0; k < count && p + 8 <= u.length; k++) {
            var type = dv.getUint32(p), len = dv.getUint32(p + 4);
            if (len < 8 || p + len > u.length) break;
            var valBytes = u.subarray(p + 8, p + len), val = "";
            try { val = new TextDecoder("utf-8", { fatal: true }).decode(valBytes); }
            catch (e) { try { val = new TextDecoder("gbk").decode(valBytes); } catch (e2) {} }
            if (type === 100 && val) author = cleanMeta(val, true) || author;
            if (type === 503 && val) title = cleanMeta(val) || title;
            if (type === 103 && val) desc = cleanDesc(val) || desc;
            p += len;
          }
          break;
        }
      }
      return { title: title, author: author, desc: desc };
    }).catch(function(){ return { title: "", author: "", desc: "" }; });
  }
  function coverForFile(file, fmt) {
    if (fmt === "epub") return epubCover(file);
    if (fmt === "docx") return docxCover(file);
    if (fmt !== "pdf") return Promise.resolve({ pages: 0, cover: "" });
    if (file.size <= 30 * 1024 * 1024) {
      return file.arrayBuffer().then(coverAndPages)
        .catch(function () { return { pages: 0, cover: "" }; });
    }
    /* 大 PDF 不整读入内存：用 Blob URL 让 pdf.js 分段读，只取第一页做封面；
       读不到就用文字封面，绝不为封面把手机内存撑爆。 */
    return loadPdfJs().then(function (pdfjs) {
      var url = URL.createObjectURL(file);
      return pdfjs.getDocument({ url: url, rangeChunkSize: 1024 * 1024, disableAutoFetch: true }).promise
        .then(function (doc) {
          return pickCover(doc).then(function (r) {
            if (doc.destroy) doc.destroy();
            URL.revokeObjectURL(url);
            return r;
          });
        }).catch(function (e) { URL.revokeObjectURL(url); throw e; });
    }).catch(function () { return { pages: 0, cover: "" }; });
  }

  /* ---------- 上传（一本的核心流程，单本和批量共用） ---------- */
  var stampSeq = 0;
  function makeStamp() {
    /* 批量时多本同毫秒生成，带序号+随机防 id/文件名撞车 */
    stampSeq++;
    return Date.now().toString(36) + stampSeq.toString(36) +
      Math.floor(Math.random() * 1296).toString(36);
  }
  function guessTitle(name) {
    var fm = filenameMeta(name);
    if (fm.title) return fm.title;
    var t = String(name || "").replace(/\.(pdf|epub|txt|docx|mobi)$/i, "");
    t = t.replace(/^[0-9０-９]+[\s._\-、．]*/, "");   /* 去掉 1hongloumeng 这类数字前缀 */
    t = t.replace(/^[A-Za-z]{1,4}\d{1,5}[_\-\s]+/, "");  /* LX147_ 这类编号前缀 */
    t = t.replace(/[_\-\s]*(阅读版|扫描版|文字版|完整版|精校版|校对版)$/, "");
    t = t.replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();
    return t || String(name || "").replace(/\.(pdf|epub|txt|docx|mobi)$/i, "");
  }

  /* ---------- 自动识别作者/书名（选文件后预填，用户可改） ---------- */
  var META_JUNK = /microsoft|word|excel|powerpoint|adobe|acrobat|pdfcreator|pdf creator|wps|scanner|scan|canon|epson|hp |administrator|admin|unknown|untitled|未命名|无标题|default|user|owner|creator|producer| calibre|sigil|kindle|amazon/i;
  /* (anonymous)/佚名/封面/cover 这类等于没识别，绝不能当书名作者，更不能拿去判重（识别不出回退文件名） */
  function isJunkMeta(s) {
    var t = String(s || "").toLowerCase().replace(/[\s\u3000()（）\[\]【】"'“”‘’《》·・.,，。:：;；\-—_~～/\\|]/g, "");
    return !t || /^(anonymous|anon|unknown|unknownauthor|authorunknown|noauthor|untitled|none|null|佚名|无名|无名氏|匿名|未知|未知作者|作者未知|作者不详|不详|无作者|未命名|无标题|封面|封面页|封底|书封|扉页|版权页|目录|目录页|cover|bookcover|frontcover|backcover|titlepage|contents)$/.test(t);
  }
  function cleanMeta(s, isAuthor) {
    s = String(s || "").replace(/\s+/g, " ").trim();
    s = s.replace(/^["'“”‘’]+|["'“”‘’]+$/g, "").trim();
    s = s.replace(/^[（(\[【]+|[）)\]】]+$/g, "").trim();
    if (!s || isJunkMeta(s) || s.length > (isAuthor ? 40 : 60)) return "";
    if (/�/.test(s) || META_JUNK.test(s)) return "";
    if (/^[\d\s._\-]+$/.test(s) || /@/.test(s) || /https?:/i.test(s)) return "";
    if (isAuthor) {
      s = s.replace(/\s*(著|编著|编|主编|译|等著|等编)$/, "").trim();
      if (s.length < 2 || /^[A-Za-z]{1,4}\d{1,5}$/.test(s)) return "";
    } else {
      s = s.replace(/\.(pdf|epub|txt|docx|mobi)$/i, "").trim();
      if (s.length < 2) return "";
    }
    return s;
  }
  function filenameMeta(name) {
    var t = String(name || "").replace(/\.(pdf|epub|txt|docx|mobi)$/i, "")
      .replace(/^[0-9０-９]+[\s._\-、．]*/, "").trim();
    /* 剥掉常见后缀垃圾：[扫描版]【出版社】(2020)（第2版）等 */
    t = t.replace(/[【\[][^】\]]*(扫描|影印|出版社|出版|版|社)[^】\]]*[】\]]/g, " ")
         .replace(/[（(]\s*(19|20)\d{2}\s*[）)]/g, " ")
         .replace(/[（(][^）)]*(第.+版|修订版|增订版|影印本|扫描版)[^）)]*[）)]/g, " ")
         .replace(/\s+/g, " ").trim();
    /* 编号前缀 LX147_、版本后缀 _阅读版 不是书名也不是作者 */
    t = t.replace(/^[A-Za-z]{1,4}\d{1,5}[_\-\s]+/, "")
         .replace(/[_\-\s]*(阅读版|扫描版|文字版|完整版|精校版|校对版)$/, "").trim();
    var m;
    /* 引号里的就是书名：LX147_“意表之外”_阅读版 → 意表之外 */
    if ((m = t.match(/[“"']([^”"']{2,60})[”"']/)) && cleanMeta(m[1])) {
      var rest = t.replace(m[0], " ").replace(/[_\-\s]+/g, " ").trim();
      return { title: cleanMeta(m[1]), author: cleanMeta(rest, true) };
    }
    /* 作者《书名》 / 《书名》作者 / 《书名》- 作者 */
    if ((m = t.match(/^(.{2,20}?)\s*《([^》]{2,60})》\s*$/))) {
      return { title: cleanMeta(m[2]), author: cleanMeta(m[1], true) };
    }
    if ((m = t.match(/^《([^》]{2,60})》\s*[-—–:：]?\s*(.{2,20})$/))) {
      return { title: cleanMeta(m[1]), author: cleanMeta(m[2], true) };
    }
    /* [作者] 书名 / 【作者】书名 */
    if ((m = t.match(/^[【\[]([^】\]]{2,20})[】\]]\s*(.{2,60})$/))) {
      return { title: cleanMeta(m[2]), author: cleanMeta(m[1], true) };
    }
    /* 书名（作者）/ 书名 (作者 著) */
    if ((m = t.match(/^(.{2,60}?)\s*[（(]([^）)]{2,20})[）)]\s*$/))) {
      var a = cleanMeta(m[2], true);
      if (a) return { title: cleanMeta(m[1]), author: a };
    }
    /* 书名 - 作者（作者段短且不含空格长句才拆） */
    if ((m = t.match(/^(.{2,60}?)\s+[-—–]\s+(.{2,20})$/))) {
      var a2 = cleanMeta(m[2], true);
      if (a2 && !/\s/.test(a2)) return { title: cleanMeta(m[1]), author: a2 };
    }
    /* 书名_作者著（先于作者_书名，否则会拆反） */
    if ((m = t.match(/^(.{2,60}?)[_\s]+(.{2,20}?)(?:著|编著|主编|编|译)$/))) {
      var a4 = cleanMeta(m[2], true);
      if (a4) return { title: cleanMeta(m[1]), author: a4 };
    }
    /* 作者_书名 / 作者：书名 */
    if ((m = t.match(/^(.{2,20}?)[_：:]\s*(.{2,60})$/))) {
      var a3 = cleanMeta(m[1], true);
      if (a3 && a3.length <= 6 && !/\s/.test(a3) &&
          !/^(上|中|下)?(册|卷|部|篇|集|版)/.test(m[2]))
        return { title: cleanMeta(m[2]), author: a3 };
    }
    /* 纯《书名》 */
    if ((m = t.match(/^《([^》]{2,60})》$/))) return { title: cleanMeta(m[1]), author: "" };
    /* 纯中文文件名就是书名（新时代的放债法）；拼音/编号文件名不认，让内容识别补 */
    var plain = t.replace(/[_]+/g, " ").trim();
    if (/[\u4e00-\u9fff]/.test(plain) && plain.length >= 2 && plain.length <= 60 &&
        !/^[A-Za-z0-9\s._\-]+$/.test(plain)) {
      return { title: cleanMeta(plain), author: "" };
    }
    return { title: "", author: "" };
  }
  function epubMeta(file) {
    var zipRef = null, opfPath = "";
    return loadJsZip().then(function (JSZip) {
      return JSZip.loadAsync(file);   /* 懒解压，只读 container+OPF，不解全包 */
    }).then(function (zip) {
      zipRef = zip;
      var c = zip.file("META-INF/container.xml");
      if (!c) throw new Error("no container");
      return c.async("string").then(function (xml) {
        var m = xml.match(/full-path="([^"]+)"/);
        if (!m || !zip.file(m[1])) throw new Error("no opf");
        opfPath = m[1];
        return zip.file(m[1]).async("string");
      });
    }).then(function (opf) {
      var doc = new DOMParser().parseFromString(opf, "application/xml");
      function first(local) {
        var els = doc.getElementsByTagName("*");
        for (var i = 0; i < els.length; i++) {
          if ((els[i].localName || "") === local) {
            var v = (els[i].textContent || "").trim();
            if (v) return v;
          }
        }
        return "";
      }
      var creators = [], els2 = doc.getElementsByTagName("*");
      for (var j = 0; j < els2.length; j++) {
        if ((els2[j].localName || "") === "creator") {
          var cv = cleanMeta(els2[j].textContent, true);
          if (cv && creators.indexOf(cv) < 0) creators.push(cv);
        }
      }
      var meta = { title: cleanMeta(first("title")), author: creators.slice(0, 3).join("、"),
               desc: cleanDesc(first("description")) };
      if (meta.desc || !zipRef) return meta;
      /* OPF 没简介就读正文前几章真实开头，不编造 */
      var base = opfPath.indexOf("/") >= 0 ? opfPath.slice(0, opfPath.lastIndexOf("/") + 1) : "";
      var hrefs = [], hm, hre = /<item[^>]+href="([^"]+\.(?:x?html?|xml))"[^>]*>/gi;
      while ((hm = hre.exec(opf)) && hrefs.length < 12) {
        if (/cover|nav|toc|titlepage|copyright/i.test(hm[1])) continue;
        var href = hm[1].split("#")[0];
        try { href = decodeURIComponent(href); } catch (e) {}
        hrefs.push(href.charAt(0) === "/" ? href.slice(1) : base + href);
      }
      var chain = Promise.resolve("");
      hrefs.slice(0, 6).forEach(function (path) {
        chain = chain.then(function (acc) {
          if (acc.length >= 600) return acc;
          var f = zipRef.file(path);
          if (!f) return acc;
          return f.async("string").then(function (html) {
            var text = html.replace(/<script[\s\S]*?<\/script>/gi, " ")
              .replace(/<style[\s\S]*?<\/style>/gi, " ")
              .replace(/<\/p>|<br\s*\/?>|<\/div>|<\/h[1-6]>/gi, "\n\n")
              .replace(/<[^>]+>/g, " ");
            return acc + "\n\n" + text;
          }).catch(function () { return acc; });
        });
      });
      return chain.then(function (text) {
        meta.desc = txtDescFromText(text);
        return meta;
      });
    }).catch(function () { return { title: "", author: "", desc: "" }; });
  }
  function pdfBytesToText(bytes) {
    if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
      var s = "";
      for (var i = 2; i + 1 < bytes.length; i += 2) s += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
      return s;
    }
    try { return new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes)); }
    catch (e) {
      var s2 = "";
      bytes.forEach(function (b) { s2 += String.fromCharCode(b); });
      return s2;
    }
  }
  function pdfMeta(file) {
    /* 只读头尾各1MB找 Info/XMP 元数据，大文件不整读、不卡 */
    var MB = 1024 * 1024;
    var slices = [file.slice(0, 2 * MB)];
    if (file.size > 2 * MB) slices.push(file.slice(Math.max(2 * MB, file.size - 2 * MB)));
    return Promise.all(slices.map(function (b) { return b.arrayBuffer(); })).then(function (bufs) {
      var text = bufs.map(function (buf) {
        var u = new Uint8Array(buf), s = "";
        for (var i = 0; i < u.length; i += 32768) {
          s += String.fromCharCode.apply(null, u.subarray(i, i + 32768));
        }
        return s;
      }).join("\n");
      function xmp(tag) {
        var m = text.match(new RegExp("<dc:" + tag + "[^>]*>[\\s\\S]*?<rdf:li[^>]*>([^<]+)</rdf:li>")) ||
                text.match(new RegExp("<dc:" + tag + "[^>]*>([^<]+)</dc:" + tag + ">"));
        return m ? m[1].trim() : "";
      }
      function info(key) {
        var re = new RegExp("/" + key + "\\s*(?:\\(((?:\\\\.|[^\\\\()])*)\\)|<([0-9A-Fa-f\\s]+)>)");
        var m = text.match(re);
        if (!m) return "";
        if (m[2]) {
          var hex = m[2].replace(/\s+/g, ""), bytes = [];
          for (var i = 0; i + 1 < hex.length; i += 2) bytes.push(parseInt(hex.substr(i, 2), 16));
          return pdfBytesToText(bytes);
        }
        var raw = m[1].replace(/\\([nrtbf()\\])/g, function (_, c) {
          return { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" }[c] || c;
        }).replace(/\\([0-7]{1,3})/g, function (_, o) { return String.fromCharCode(parseInt(o, 8)); });
        var bs = [];
        for (var j = 0; j < raw.length; j++) bs.push(raw.charCodeAt(j) & 0xFF);
        return pdfBytesToText(bs);
      }
      var creators = [], cm, cre = /<dc:creator[^>]*>[\s\S]*?<\/dc:creator>/g, block;
      while ((block = cre.exec(text))) {
        var liRe = /<rdf:li[^>]*>([^<]+)<\/rdf:li>/g;
        while ((cm = liRe.exec(block[0]))) {
          var cv = cleanMeta(cm[1], true);
          if (cv && creators.indexOf(cv) < 0) creators.push(cv);
        }
      }
      return {
        title: cleanMeta(xmp("title") || info("Title")),
        author: creators.length ? creators.slice(0, 3).join("、") : cleanMeta(info("Author"), true),
        desc: cleanDesc(xmp("description")) || cleanDesc(info("Subject")) || cleanDesc(info("Keywords"))
      };
    }).catch(function () { return { title: "", author: "", desc: "" }; });
  }
  /* 首页文本层猜书名/作者：元数据缺失时用。前3页，最大字号行作书名候选，
     “某某 著/编/译”“作者：某某”行作作者。扫描版无文本层就放弃，不编造。 */
  function pdfFirstPagesMeta(file) {
    return loadPdfJs().then(function (pdfjs) {
      var url = URL.createObjectURL(file);
      var done = function (v) { URL.revokeObjectURL(url); return v; };
      return pdfjs.getDocument({ url: url, rangeChunkSize: 1024 * 1024, disableAutoFetch: true }).promise
        .then(function (doc) {
          var pages = Math.min(5, doc.numPages), lines = [];
          var chain = Promise.resolve();
          for (var pi = 1; pi <= pages; pi++) (function (pn) {
            chain = chain.then(function () {
              return doc.getPage(pn).then(function (page) {
                return page.getTextContent().then(function (tc) {
                  tc.items.forEach(function (it) {
                    var txt = String(it.str || "").trim();
                    if (txt) lines.push({ t: txt, h: Math.abs(it.transform[3] || it.height || 0), p: pn });
                  });
                });
              }).catch(function () {});
            });
          })(pi);
          return chain.then(function () {
            if (doc.destroy) doc.destroy();
            var author = "", i, m;
            for (i = 0; i < lines.length && !author; i++) {
              if ((m = lines[i].t.match(/^(?:作者|著者|编者)[:：]\s*(.{2,20})$/)) ||
                  (m = lines[i].t.match(/^(.{2,16}?)\s*(?:著|编著|主编|编|译)$/))) {
                author = cleanMeta(m[1], true);
              }
            }
            var title = "", best = 0;
            lines.forEach(function (ln) {
              if (ln.p > 2 || ln.t.length < 2 || ln.t.length > 40) return;
              if (/出版社|出版|印刷|发行|目录|序言|前言|ISBN|定价|版权/.test(ln.t)) return;
              if (ln.h > best) { best = ln.h; title = cleanMeta(ln.t); }
            });
            /* 介绍取前几页真实正文开头：拼行成段，跳过书名/作者/出版信息行 */
            var body = lines.filter(function (ln) {
              return ln.t !== title && ln.t !== author &&
                !/出版社|出版|印刷|发行|ISBN|定价|版权|目录/.test(ln.t) &&
                !/^\(?anonymous\)?$/i.test(ln.t);
            }).map(function (ln) { return ln.t; }).join("\n");
            return done({ title: title, author: author, desc: txtDescFromText(body) });
          });
        }).catch(function () { return done({ title: "", author: "", desc: "" }); });
    }).catch(function () { return { title: "", author: "", desc: "" }; });
  }
  function fileFormat(file) {
    var m = String(file.name || "").toLowerCase().match(/\.(pdf|epub|txt|docx|mobi)$/);
    if (m) return m[1];
    if (file.type === "application/epub+zip") return "epub";
    if (file.type === "application/pdf") return "pdf";
    if (file.type === "text/plain") return "txt";
    return "";
  }
  /* 判重按书名+格式：同名不同格式（站里PDF、传EPUB）不算重复，照常上传；
     同名同格式才跳过。书名先繁转简、去标点空格再比，左傳/左传算同一本。 */
  var TRAD2SIMP = {};
  (function () {
    var pairs = "傳传錄录詞词夢梦憶忆兒儿國国觀观鏡镜論论筆笔談谈訪访長长門门關关開开書书畫画詩诗經经史史記记漢汉唐唐宋宋明明清清歷历代代選选集集全全書书文文選选編编著著譯译註注釋释義义講讲義义學学術术藝艺術术戲戏劇剧說说話话語语錄录談谈論论議议辯辩證证據据實实錄录聞闻見见聽听讀读寫写畫画圖图譜谱誌志傳传記记年年譜谱錄录編编纂纂輯辑校校訂订補补遺遗續续增增刪删改改定定本本卷卷冊册篇篇章章節节回回目目錄录序序跋跋引引言言緒绪論论總总論论分分論论專专論论雜杂論论散散文文隨随筆笔札札記记日日記记遊游記记行行紀纪實实錄录見见聞闻錄录異异聞闻錄录奇奇聞闻異异事事怪怪現现狀状官官場场現现形形記记老老殘残遊游記记孽孽海海花花漱漱玉玉詞词陶陶庵庵夢梦憶忆日日知知錄录聊聊齋斋誌志異异儒儒林林外外史史封封神神演演義义鏡镜花花緣缘俠侠義义西西廂厢記记牡牡丹丹亭亭桃桃花花扇扇長长生生殿殿論论語语孟孟子子墨墨子子孫孙子子兵兵法法山山海海經经詩诗經经世世說说新新語语搜搜神神記记夢梦溪溪筆笔談谈明明夷夷待待訪访錄录天天工工開开物物徐徐霞霞客客遊游記记古古文文觀观止止浮浮生生六六記记閱阅微微草草堂堂筆笔記记子子不不語语朝朝花花夕夕拾拾野野草草歐欧遊游雜杂記记人人簡简詞词話话文文心心雕雕龍龙李李太太白白集集東东坡坡樂乐府府國国語语左左傳传淮淮南南子子紅红樓楼夢梦三三国国演演義义水水滸浒傳传西西遊游記记金金瓶瓶梅梅聊聊齋斋誌志異异閱阅微微草草堂堂筆笔記记官官場场現现形形記记二二十十年年目目睹睹之之怪怪現现狀状老老殘残遊游記记孽孽海海花花兒儿女女英英雄雄傳传三三俠侠五五義义鏡镜花花緣缘封封神神演演義义濟济公公傳传彭彭公公案案施施公公案案七七俠侠五五義义小小五五義义續续小小五五義义蕩荡寇寇誌志隋隋唐唐演演義义說说唐唐說说岳岳全全傳传楊杨家家將将傳传呼呼家家將将薛薛仁仁貴贵征征東东薛薛丁丁山山征征西西羅罗通通掃扫北北萬万花花樓楼五五虎虎平平南南五五虎虎平平西西粉粉妝妆樓楼綠绿牡牡丹丹龍龙圖图公公案案包包公公案案海海公公案案施施公公奇奇案案彭彭公公案案李李公公案案劉刘公公案案于于公公案案張张公公案案藍蓝公公奇奇案案狄狄公公案案";
    pairs += "間间問问题题實实现现應应该该還还這这么么為为與与於于從从来来時时会会個个們们點点開开关关門门聞闻閱阅覽览觀观書书畫画話话語语說说讀读誰谁謝谢識识議议證证譯译變变讓让講讲買买賣卖費费資资質质購购贊赞贈赠贏赢趙赵趕赶趨趋跡迹踐践踴踊躍跃車车軍军軟软輕轻較较載载輔辅輸输轉转轟轰辭辞農农邊边達达遠远適适選选遺遗遼辽邁迈進进運运過过違违連连遲迟遷迁鄭郑鄰邻醫医釋释鑒鉴鐵铁鑄铸鑽钻閣阁闊阔隊队階阶際际隨随隱隐雙双雜杂雞鸡離离難难雲云電电靈灵靜静韓韩頁页頂顶項项順顺須须預预領领頭头題题額额顏颜顧顾顯显風风飛飞飯饭飲饮館馆馬马驗验驚惊體体魚鱼鳥鸟鹽盐麗丽麥麦黃黄黨党齊齐齒齿齡龄龍龙龜龟萬万與与專专業业東东絲丝丟丢兩两嚴严喪丧個个丫丫豐丰臨临為为麗丽舉举麼么義义烏乌樂乐喬乔習习鄉乡書书買买亂乱爭争於于虧亏亞亚產产畝亩親亲褻亵億亿僅仅僕仆從从侖仑倉仓儀仪們们價价眾众優优會会傘伞偉伟傳传傷伤倫伦偽伪體体餘余傭佣債债傾倾僅仅僑侨儉俭償偿優优儲储兒儿兌兑兇凶黨党蘭兰關关興兴茲兹養养獸兽內内岡冈冊册寫写軍军農农馮冯沖冲決决況况凍冻淨净涼凉減减湊凑凜凛幾几鳳凤凴凭凱凯擊击鑿凿劉刘則则剛刚創创刪删彆别剗铲剝剥劇剧勸劝動动務务勱劢勸劝勻匀匭匦匱匮區区醫医華华協协單单賣卖盧卢卹恤衛卫卻却廠厂廳厅歷历厲厉壓压厭厌參参雙双發发變变敘叙疊叠號号嘆叹嘔呕嘗尝嘜唛嘩哗嘰叽嘵哓嘸呒嘹嘹嘻嘻嘼嘼嘽嘽噁恶噓嘘噠哒噡噡噥哝噦哕噩噩噯哎噰噰噱噱噲哙噳噳噴喷噵噵噶噶噷噷噸吨噹当噺噺噻噻噼噼噽噽噾噾噿噿嚀咛嚁嚁嚂嚂嚃嚃嚄嚄嚅嚅嚆嚆嚇吓嚈嚈嚉嚉嚊嚊嚋嚋嚌嚌嚍嚍嚎嚎嚏嚏嚐尝嚑嚑嚒嚒嚓嚓嚔嚔嚕噜嚖嚖嚗嚗嚘嚘嚙啮嚚嚚嚛嚛嚜嚜嚝嚝嚞嚞嚟哩嚠唠嚡嚡嚢嚢嚣嚣嚤嚤嚥咽嚦呖嚧嚧嚨嚨嚩嚩嚪嚪嚫嚫嚬嚬嚭嚭嚮向嚯嚯嚰嚰嚱嚱嚲嚲嚳嚳嚴严嚵嚵嚶嘤嚷嚷嚸嚸嚹嚹嚺嚺嚻嚻嚼嚼嚽嚽嚾嚾嚿嚿囀啭囁嗫囂嚣囃囃囄囄囅囅囆囆囇囇囈呓囉啰囊囊囋囋囌苏囍囍囎囎囏囏囐囐囑嘱囒囒囓囓囔囔囕囕囖囖囗囗";
    for (var i = 0; i + 1 < pairs.length; i += 2) TRAD2SIMP[pairs[i]] = pairs[i + 1];
  })();
  function normTitle(t) {
    var out = "";
    var str = String(t || "").toLowerCase();
    for (var i = 0; i < str.length; i++) {
      var ch = str[i];
      if (TRAD2SIMP[ch]) ch = TRAD2SIMP[ch];
      out += ch;
    }
    return out.replace(/[\s\u3000《》〈〉「」『』【】\[\]()（）·・.,，。:：;；!！?？'"“”‘’\-—_~～/\\|]/g, "");
  }
  function entryFormat(b) {
    if (!b) return "";
    if (b.format) return String(b.format).toLowerCase();
    var m = String(b.pdfName || b.pdf || b.readUrl || "").toLowerCase().match(/\.(pdf|epub|txt|docx|mobi)(\.b64)?$/);
    return m ? m[1] : "";
  }
  /* 垃圾书名（anonymous/佚名/空）没有判重资格：返回空键，
     不同文件绝不能因为都叫 anonymous 就被误判同名跳过 */
  function bookKey(title, fmt) {
    if (isJunkMeta(title) || !normTitle(title)) return "";
    return normTitle(title) + "|" + (fmt || "");
  }
  function existingKeys() {
    var keys = {};
    if (Z) Z.BOOKS.forEach(function (b) {
      var k = b && bookKey(b.title, entryFormat(b));
      if (k) keys[k] = 1;
    });
    return keys;
  }
  function detectMeta(file) {
    var fromName = filenameMeta(file.name);
    var fmtM = fileFormat(file);
    var isEpub = fmtM === "epub";
    var p = fmtM === "epub" ? epubMeta(file) : fmtM === "txt" ? txtMeta(file)
          : fmtM === "docx" ? docxMeta(file) : fmtM === "mobi" ? mobiMeta(file) : pdfMeta(file);
    return p.then(function (meta) {
      /* 文件名识别优先：文件名里有明确书名就不让内容元数据盖掉
         （内容常是 (anonymous) 这类垃圾）；作者文件名没有再用内容补 */
      var out = { title: fromName.title || cleanMeta(meta.title),
                  author: fromName.author || cleanMeta(meta.author, true),
                  desc: meta.desc || "" };
      if (fmtM === "pdf" && (!out.title || !out.author || !out.desc)) {
        return pdfFirstPagesMeta(file).then(function (fm) {
          return { title: out.title || cleanMeta(fm.title),
                   author: out.author || cleanMeta(fm.author, true),
                   desc: out.desc || fm.desc || "" };
        });
      }
      return out;
    }).catch(function () { return fromName; });
  }
  /* 识别队列：2本同时读（大文件只准1本占重活），批量识别不再一本本排队等 */
  var metaQueue = [], metaRunning = 0, metaHeavy = 0, uploadActive = 0;
  function queueDetect(file, titleEl, authorEl, guess, done, descEl, descLabelEl) {
    metaQueue.push({ file: file, titleEl: titleEl, authorEl: authorEl, guess: guess, done: done,
                     descEl: descEl || null, descLabelEl: descLabelEl || null });
    pumpMeta();
  }
  function pumpMeta() {
    while (metaRunning < 2 && metaQueue.length && !uploadActive) {
      var headHeavy = metaQueue[0].file.size > 25 * 1024 * 1024;
      if (headHeavy && metaHeavy >= 1 && metaRunning > 0) break;
      (function (job) {
        var heavy = job.file.size > 25 * 1024 * 1024;
        metaRunning++; if (heavy) metaHeavy++;
        Promise.race([detectMeta(job.file), new Promise(function(r){setTimeout(function(){r({});},9000);})]).then(function (meta) {
          /* 只预填：用户已改过的不覆盖 */
          if (isJunkMeta(job.titleEl.value)) job.titleEl.value = job.guess;
          if (meta.title && !isJunkMeta(meta.title) &&
              (!job.titleEl.value.trim() || job.titleEl.value === job.guess)) {
            job.titleEl.value = meta.title.slice(0, 60);
          }
          if (isJunkMeta(job.authorEl.value)) job.authorEl.value = "";
          if (meta.author && !isJunkMeta(meta.author) && !job.authorEl.value.trim()) {
            job.authorEl.value = meta.author.slice(0, 40);
          }
          /* 自动介绍只预填空框，用户改过/删掉的不覆盖 */
          if (job.descEl && meta.desc && !job.descEl.value.trim() && !job.descEl.dataset.touched) {
            job.descEl.value = meta.desc.slice(0, 500);
          }
          if (job.descLabelEl) {
            job.descLabelEl.textContent = (job.descEl && job.descEl.value.trim())
              ? "介绍（已自动提取，可改）" : "介绍（没提取到，可自己填）";
          }
          if (job.done) job.done(meta);
        }).catch(function () { if (job.done) job.done({}); })
          .then(function () { metaRunning--; if (heavy) metaHeavy--; pumpMeta(); });
      })(metaQueue.shift());
    }
  }
  /* 传一本的文件+封面，返回书目条目（还没写进 books.json）。
     onProgress(pct) 报文件上传百分比。失败抛 Error，消息可直接给用户看。 */
  function uploadOneFile(token, file, title, author, cat, desc, onProgress) {
    uploadActive++;
    /* 探活和读文件/封面/编码并行，不再挡在最前面串行等。
       小书走 Contents PUT，空仓也能直接建文件，不用探活；
       只有分片大书的 Git Data 提交需要 main 分支先存在。 */
    var ensureP = file.size > 12 * 1024 * 1024
      ? ensureRepo2(token) : Promise.resolve(true);
    ensureP.catch(function () {});
    return file.slice(0, 68).arrayBuffer().then(function (headBuf) {
      var head = new Uint8Array(headBuf);
      var magic = String.fromCharCode.apply(null, head);
      var fmt = fileFormat(file);
      if (!fmt) throw new Error("只收 PDF、EPUB、TXT、DOCX、MOBI 文件，换一个。");
      if ((fmt === "epub" || fmt === "docx") && magic.indexOf("PK") !== 0)
        throw new Error("这个 " + fmt.toUpperCase() + " 文件读不了，换一个。");
      if (fmt === "pdf" && magic.indexOf("%PDF") !== 0)
        throw new Error("这个 PDF 文件读不了，换一个。");
      if (fmt === "mobi" && magic.slice(60, 68) !== "BOOKMOBI")
        throw new Error("这个 MOBI 文件读不了，换一个。");
      var isEpub = fmt === "epub";
      var fmtLabel = fmt.toUpperCase();
      var stamp = makeStamp();
      /* 大文件分片：200MB 整文件 base64 后约267MB，一次 PUT 会被 GitHub 接口拒。
         超过12MB 切成每片8MB 原始字节，存 pdf/up-xxx.1.b64、.2.b64…
         （文件名沿用 .b64，内容是原始字节不是 base64 文本，条目 partRaw=1 标记；
         以前双重 base64 要多传78%，现在只多33%）。
         3 片并行传，单片失败只重试那片。下载/阅读时站内按 partRaw 拼回。 */
      var CHUNK = 8 * 1024 * 1024;
      var parts = file.size > 12 * 1024 * 1024 ? Math.ceil(file.size / CHUNK) : 0;
      var fname = "up-" + stamp + (parts ? ".b64" : "." + fmt);
      var path = fmt + "/" + fname;
      /* 生成封面和上传文件并行 */
      var coverP = Promise.race([coverForFile(file, fmt), new Promise(function(r){setTimeout(function(){r({pages:0,cover:""});},10000);})]);
      var uploadP0;
      if (!parts) {
        uploadP0 = file.arrayBuffer().then(bufToB64Fast).then(function (b64) {
          return ghUpload(token, path,
            { message: "上传《" + title + "》" + fmtLabel, content: b64, branch: BRANCH },
            onProgress, REPO2);
        });
      } else {
        uploadP0 = (function () {
          /* 3 片并行：单连接常吃不满手机带宽，并行能明显提速；
             同分支并发写偶发 409/422，单片退避重试，不整本重来。 */
          var conn = navigator.connection || {};
          var CONC = conn.saveData ? 1 : ((conn.downlink && conn.downlink >= 10 && /4g/.test(conn.effectiveType||"")) ? 3 : 2);
          var loaded = [], sizes = [];
          for (var i = 0; i < parts; i++) {
            sizes[i] = Math.min(file.size, (i + 1) * CHUNK) - i * CHUNK;
            loaded[i] = 0;
          }
          function report() {
            if (!onProgress) return;
            var done = 0;
            for (var j = 0; j < parts; j++) done += loaded[j];
            onProgress(Math.min(100, Math.round(done / file.size * 100)));
          }
          var blobShas = [];
          function uploadChunk(idx, attempt) {
            /* Git Data API: 分片先并行传成 blob（不碰分支、无并发提交冲突），
               全部到齐后一次 tree+commit+更新分支。比逐片 Contents 提交
               少 N-1 次提交往返和 409 重试，是大书提速关键。 */
            return file.slice(idx * CHUNK, Math.min(file.size, (idx + 1) * CHUNK)).arrayBuffer()
              .then(bufToB64Fast)
              .then(function (chunkB64) {
                /* 编码先做，探活好了再发；探活失败直接报，不重试分片 */
                return ensureP.then(function () {
                  return ghBlobUpload(token, chunkB64,
                    function (pct) { loaded[idx] = sizes[idx] * pct / 100; report(); }, REPO2);
                }, function (err) {
                  return { status: 400, ok: false,
                           data: { message: err && err.message ? err.message : "检查新仓库失败" } };
                });
              }).then(function (res) {
                if (res.ok && res.data && res.data.sha) {
                  blobShas[idx] = res.data.sha; loaded[idx] = sizes[idx]; report(); return res;
                }
                if (res.ok) res = { status: 502, ok: false, data: { message: "blob 无 sha" } };
                var retryable = res.status === 0 || res.status === 409 || res.status === 422 ||
                                res.status === 429 || res.status >= 500;
                if (retryable && attempt < 3) {
                  loaded[idx] = 0; report();
                  var wait = 1000 * Math.pow(2, attempt) + Math.floor(Math.random() * 500);
                  return new Promise(function (r) { setTimeout(r, wait); })
                    .then(function () { return uploadChunk(idx, attempt + 1); });
                }
                return res;
              });
          }
          /* 分支 head + tree 在传分片的同时后台拉好，传完直接提交，
             省掉提交前串行两趟往返。拉不到就提交时现拉。 */
          var baseP = ensureP.then(function () {
            return ghApi(token, "git/ref/heads/" + BRANCH, "GET", null, REPO2).then(function (ref) {
              if (!ref.ok) return null;
              var headSha = ref.data.object.sha;
              return ghApi(token, "git/commits/" + headSha, "GET", null, REPO2).then(function (c) {
                return c.ok ? { headSha: headSha, treeSha: c.data.tree.sha } : null;
              });
            });
          }).catch(function () { return null; });
          function commitBlobs(attempt) {
            var baseReady = attempt === 0 ? baseP : Promise.resolve(null);
            return baseReady.then(function (base) {
              if (base) return doCommit(base.headSha, base.treeSha, attempt);
              return ghApi(token, "git/ref/heads/" + BRANCH, "GET", null, REPO2).then(function (ref) {
                if (!ref.ok) {
                  /* 本机记着仓库就绪但分支没了（仓库被清空等）：
                     清标记、重新初始化，再提交，分片不用重传。 */
                  if ((ref.status === 404 || ref.status === 409) && attempt < 3) {
                    forgetRepo2();
                    return ensureRepo2(token, true).then(function () {
                      return commitBlobs(attempt + 1);
                    }, function (err) {
                      return { status: 400, ok: false,
                               data: { message: err && err.message ? err.message : "初始化新仓库失败" } };
                    });
                  }
                  return ref;
                }
                var headSha = ref.data.object.sha;
                return ghApi(token, "git/commits/" + headSha, "GET", null, REPO2).then(function (c) {
                  if (!c.ok) return c;
                  return doCommit(headSha, c.data.tree.sha, attempt);
                });
              });
            });
          }
          function doCommit(headSha, treeSha, attempt) {
            var tree = blobShas.map(function (sha, i) {
              return { path: path.replace(/\.b64$/, "." + (i + 1) + ".b64"),
                       mode: "100644", type: "blob", sha: sha };
            });
            return ghApi(token, "git/trees", "POST",
              { base_tree: treeSha, tree: tree }, REPO2).then(function (tr) {
              if (!tr.ok) return tr;
              return ghApi(token, "git/commits", "POST", {
                message: "上传《" + title + "》" + fmtLabel + "（" + parts + " 分片）",
                tree: tr.data.sha, parents: [headSha]
              }, REPO2).then(function (nc) {
                if (!nc.ok) return nc;
                return ghApi(token, "git/refs/heads/" + BRANCH, "PATCH",
                  { sha: nc.data.sha, force: false }, REPO2).then(function (up) {
                  /* 分支被别人同时推进：拿新 head 重做 tree/commit，blob 不用重传 */
                  if (!up.ok && attempt < 3 &&
                      (up.status === 422 || up.status === 409)) {
                    return new Promise(function (r) { setTimeout(r, 800 * (attempt + 1)); })
                      .then(function () { return commitBlobs(attempt + 1); });
                  }
                  return up;
                });
              });
            });
          }
          return new Promise(function (resolve) {
            var next = 0, running = 0, finished = 0, firstFail = null;
            function pump() {
              while (running < CONC && next < parts && !firstFail) {
                (function (idx) {
                  running++;
                  uploadChunk(idx, 0).then(function (res) {
                    running--; finished++;
                    if (!res.ok && !firstFail) firstFail = res;
                    if (firstFail && running === 0) return resolve(firstFail);
                    if (finished === parts) {
                      commitBlobs(0).then(resolve);
                      return;
                    }
                    pump();
                  });
                })(next++);
              }
            }
            pump();
          });
        })();
      }
      var uploadP = uploadP0;
      return Promise.all([coverP, uploadP]).then(function (both) {
        var cp = both[0], res = both[1];
        if (!res.ok) throw new Error(ghErr(res, "上传 " + fmtLabel));
        var entry = {
          id: "up-" + stamp,
          title: title,
          author: author,
          cat: cat,
          rights: cat === "self" ? "自编公开" : "公版",
          rightsClass: cat === "self" ? "r-self" : "r-pub",
          year: (function () {
            var ms = String(title || "").match(/(1[5-9]\d\d|20[0-2]\d)/g);
            if (ms) for (var yi = 0; yi < ms.length; yi++) {
              var yy = parseInt(ms[yi], 10);
              if (yy >= 1500 && yy <= 2024) return yy + "年";
            }
            return cat === "self" ? new Date().getFullYear() + "年" : "";
          })(),
          lang: /[\u4e00-\u9fff]/.test(title || "") ? "中文" : "英文",
          format: fmt,
          pages: fmt === "pdf" ? (cp.pages ? cp.pages + "页" : "页数未知") : "电子书",
          size: fmtSize(file.size),
          coverAlt: "《" + title + "》封面",
          color: "#33546d",
          desc: desc || "",
          source: cat === "self" ? "编者自编作品，由编者上传并授权在自由档案公开" : "公版书籍，由上传者确认版权已过期",
          readUrl: path,
          pdf: path,
          repo: REPO2,
          pdfName: title + "." + fmt,
          sourceUrl: "https://uhigihedud84-ai.github.io/ziyou-dangan/",
          sourceLabel: "自由档案",
          keywords: title + " " + author
        };
        if (parts) { entry.parts = parts; entry.partRaw = 1; }
        if (cp.cover) entry.coverImg = cp.cover;
        return entry;
      });
    }).then(function(v){ uploadActive--; pumpMeta(); return v; }, function(e){ uploadActive--; pumpMeta(); throw e; });
  }
  /* 把多条新书一次写进 books.json（批量只写一次，避免并发写冲突）。
     写时发现服务器已有同名书就跳过那本，返回 {added:[], skipped:[]}。
     sha 冲突（别人同时在改书目）自动重拉重试。 */
  function addManyToCatalogue(token, entries, attempt, pre) {
    /* pre 是传文件时并行预拉的书目，省掉传完再串行拉近3MB书目；
       预拉失败或 sha 冲突重试时现拉。 */
    var booksP = (pre && !attempt) ? pre.catch(function () { return fetchBooks(token); })
                                   : fetchBooks(token);
    return booksP.then(function (res) {
      var list = res.list, sha = res.sha;
      var titles = {}, ids = {};
      list.forEach(function (b) { if (b) { var bk = bookKey(b.title, entryFormat(b)); if (bk) titles[bk] = 1; ids[b.id] = 1; } });
      if (Z) Z.BOOKS.forEach(function (b) { var bk2 = b && b.id && b.id.indexOf("up-") !== 0 && bookKey(b.title, entryFormat(b)); if (bk2) titles[bk2] = 1; });
      var added = [], skipped = [];
      entries.forEach(function (entry) {
        if (ids[entry.id]) { added.push(entry); return; }
        var k = bookKey(entry.title, entryFormat(entry));
        if (k && titles[k]) { skipped.push(entry); return; }
        if (k) titles[k] = 1;
        list.push(entry);
        added.push(entry);
      });
      if (!added.length || added.every(function (e) { return ids[e.id]; })) {
        return { added: added, skipped: skipped };
      }
      return listToB64(list).then(function (content) {
      var body = {
        message: added.length === 1 ? "书目添加《" + added[0].title + "》"
                                     : "批量添加 " + added.length + " 本书",
        content: content,
        branch: BRANCH
      };
      if (sha) body.sha = sha;
      return gh(token, "books.json", { method: "PUT", body: body }).then(function (put) {
        if (put.ok) { invalidateCatalogue(); return { added: added, skipped: skipped }; }
        /* 网络抖动/服务器忙/sha冲突都自动重试：每次重拉书目，
           上次其实写成功了会按 id 认出来，不重复加、不用重传文件。 */
        var retryable = put.status === 0 || put.status === 409 || put.status === 422 ||
                        put.status === 429 || put.status >= 500;
        if (retryable && attempt < 4) {
          return new Promise(function (r) { setTimeout(r, 800 * Math.pow(2, attempt)); })
            .then(function () { return addManyToCatalogue(token, entries, attempt + 1); });
        }
        throw new Error(ghErr(put, "更新书目") + "（文件已传到仓库，书目没加上，点重试即可，只补书目不用重传文件）");
      });
      });
    }).catch(function (err) {
      /* 拉书目时网络抖动也重试；同名书这类确定性错误不重试 */
      var msg = err && err.message ? err.message : "";
      if (attempt < 4 && /网络|读取书目失败|Failed to fetch/.test(msg)) {
        return new Promise(function (r) { setTimeout(r, 800 * Math.pow(2, attempt)); })
          .then(function () { return addManyToCatalogue(token, entries, attempt + 1); });
      }
      throw err;
    });
  }
  function addToCatalogue(token, entry, attempt, pre) {
    /* 单本沿用预拉书目省等待；冲突时退回 addMany 的重拉重试 */
    if (!pre) return addManyToCatalogue(token, [entry], attempt || 0);
    return pre.catch(function () { return null; }).then(function (res) {
      if (!res) return addManyToCatalogue(token, [entry], 0);
      var list = res.list, sha = res.sha;
      if (list.some(function (b) { return b.id === entry.id; })) return;
      var ek = bookKey(entry.title, entryFormat(entry));
      if (ek && list.some(function (b) { return bookKey(b.title, entryFormat(b)) === ek; })) {
        throw new Error("站里已经有同名同格式的《" + entry.title + "》了，不用重复传。");
      }
      list.push(entry);
      return listToB64(list).then(function (content) {
        var body = {
          message: "书目添加《" + entry.title + "》",
          content: content,
          branch: BRANCH
        };
        if (sha) body.sha = sha;
        return gh(token, "books.json", { method: "PUT", body: body }).then(function (put) {
          if (put.ok) { invalidateCatalogue(); return; }
          if (put.status === 0 || put.status === 409 || put.status === 422 ||
              put.status === 429 || put.status >= 500) {
            return addManyToCatalogue(token, [entry], 0);
          }
          throw new Error(ghErr(put, "更新书目") + "（文件已传到仓库，书目没加上，点上传按钮重试即可，只补书目不用重传文件）");
        });
      });
    });
  }
  function showAddedLocally(entries) {
    entries.forEach(function (entry) { markAdded(entry); });
    invalidateCatalogue();
    if (Z) {
      entries.slice().reverse().forEach(function (entry) {
        if (!Z.BOOKS.some(function (b) { return b.id === entry.id; })) Z.BOOKS.unshift(entry);
      });
      Z.renderList();
    }
    renderMyBooksLocal();
  }

  /* ---------- 批量上传清单 ---------- */
  var MAX_BATCH = 20;
  var zipFiles = null;   /* 导入压缩包当前批解出的书，优先于 upFile；选普通文件时清掉 */
  var zipQueue = null;   /* 压缩包自动下一批队列：保留 zip 对象按批提取，不整包解出占内存 */
  var zipPacks = null;   /* 多个压缩包依次导入：{files, idx, ok, skipped, failed, token, cat} */
  function packPrefix() {
    return (zipPacks && zipPacks.files.length > 1)
      ? "第 " + (zipPacks.idx + 1) + "/" + zipPacks.files.length + " 包：" : "";
  }
  var batchItems = [];   /* {file, titleEl, authorEl, stEl, barEl, retryBtn, state, entry, error} */
  var batchRunning = false;
  var catalogueRetryEntry = null;   /* 单本文件已传、只差书目时记住条目，重试不重传文件 */
  function setItemStatus(item, msg, cls, pct) {
    if (typeof pct === "number") item._pct = pct;
    item.stEl.textContent = msg;
    item.stEl.className = "st" + (cls ? " " + cls : "");
    if (typeof pct === "number") {
      item.barEl.style.display = "block";
      item.barEl.firstChild.style.width = pct + "%";
    } else if (cls === "ok" || cls === "err") {
      item.barEl.style.display = "none";
    }
  }
  function buildBatchList(files) {
    var box = $("upBatchBox"), listEl = $("upBatchList");
    metaQueue.length = 0;   /* 旧清单的待识别作废，别拖慢新一批 */
    batchItems = [];
    listEl.innerHTML = "";
    var over = files.length > MAX_BATCH;
    var shown = files.slice(0, MAX_BATCH);
    shown.forEach(function (file) {
      var wrap = document.createElement("div");
      wrap.className = "up-batch-item" + (file.size > MAX_MB * 1024 * 1024 ? " over" : "");
      var fn = document.createElement("p");
      fn.className = "fn";
      fn.textContent = file.name + " · " + fmtSize(file.size) +
        (file.size > MAX_MB * 1024 * 1024 ? "（超过 " + MAX_MB + " MB，会跳过）" : "");
      var row = document.createElement("div");
      row.className = "row";
      var titleEl = document.createElement("input");
      titleEl.type = "text"; titleEl.maxLength = 60;
      titleEl.value = guessTitle(file.name);
      titleEl.placeholder = "书名";
      var authorEl = document.createElement("input");
      authorEl.type = "text"; authorEl.maxLength = 40;
      authorEl.className = "author";
      authorEl.placeholder = "作者（可不填）";
      row.appendChild(titleEl); row.appendChild(authorEl);
      var descBox = document.createElement("details");
      descBox.className = "up-batch-desc";
      var descSum = document.createElement("summary");
      descSum.textContent = "介绍（自动提取中…）";
      var descEl = document.createElement("textarea");
      descEl.rows = 3; descEl.maxLength = 500;
      descEl.placeholder = "自动提取的介绍会填在这里，可改可删；没有就留空";
      descEl.addEventListener("input", function () { descEl.dataset.touched = "1"; });
      descBox.appendChild(descSum); descBox.appendChild(descEl);
      var bar = document.createElement("div");
      bar.className = "bar"; bar.innerHTML = "<i></i>";
      var st = document.createElement("p");
      st.className = "st"; st.textContent = "识别作者中…";
      var retry = document.createElement("button");
      retry.type = "button"; retry.className = "up-batch-retry";
      retry.textContent = "重试这一本"; retry.hidden = true;
      wrap.appendChild(fn); wrap.appendChild(row); wrap.appendChild(descBox); wrap.appendChild(bar);
      wrap.appendChild(st); wrap.appendChild(retry);
      listEl.appendChild(wrap);
      var item = { file: file, titleEl: titleEl, authorEl: authorEl, descEl: descEl, stEl: st,
                   barEl: bar, retryBtn: retry, state: "wait", entry: null, error: "" };
      retry.addEventListener("click", function () { retryBatchItem(item); });
      batchItems.push(item);
      queueDetect(file, titleEl, authorEl, guessTitle(file.name), function (meta) {
        if (item.state === "wait") {
          st.textContent = meta && meta.author ? "已识别作者，等待上传" : "等待上传";
        }
      }, descEl, descSum);
    });
    box.hidden = false;
    if (zipQueue && zipQueue.total > MAX_BATCH) {
      setStatus("压缩包共 " + zipQueue.total + " 本，分 " + zipTotalBatches() +
        " 批自动传。现在是第 " + zipQueue.batchNo + " 批，检查书名后勾选确认点开始，后面每批自动接着传，别关页面别锁屏。", "");
    } else if (over) {
      setStatus("一次最多传 " + MAX_BATCH + " 本，已先列出前 " + MAX_BATCH + " 本，剩下的下一批再传。", "err");
    } else {
      setStatus("已选 " + shown.length + " 本，检查书名后勾选确认，点批量上传。", "");
    }
  }
  function syncUploadMode() {
    var files = zipFiles || Array.prototype.slice.call($("upFile").files || []);
    if (files.length) prefetchRepo2();
    var batch = zipFiles ? files.length >= 1 : files.length > 1;
    $("upTitleField").hidden = batch;
    $("upAuthorField").hidden = batch;
    $("upDescField").hidden = batch;
    if (batch) {
      buildBatchList(files);
      submitBtn.textContent = (zipQueue && zipQueue.total > MAX_BATCH)
        ? "开始上传全部 " + zipQueue.total + " 本（分 " + zipTotalBatches() + " 批自动传）"
        : "批量上传 " + Math.min(files.length, MAX_BATCH) + " 本";
    } else {
      $("upBatchBox").hidden = true;
      batchItems = [];
      submitBtn.textContent = "上传并加进书目";
      if (files.length === 1) {
        var f0 = files[0], g0 = guessTitle(f0.name);
        if (!$("upTitle").value.trim()) $("upTitle").value = g0;
        queueDetect(f0, $("upTitle"), $("upAuthor"), g0, function (meta) {
          if (meta && meta.author) setStatus("已自动识别作者，检查书名作者后勾选确认。", "");
        }, $("upDesc"));
      }
    }
  }
  $("upFile").addEventListener("change", function () {
    $("upFile").blur(); syncUpFileName();
    if (batchRunning) { setStatus("正在上传，等传完再选文件。", "err"); return; }
    zipFiles = null; zipQueue = null; zipPacks = null; syncUploadMode();
  });

  /* ---------- 导入压缩包：排队分批自动传，每批 20 本传完自动下一批 ---------- */
  var MAX_ZIP_MB = 500;
  var ZIP_MIME = { pdf: "application/pdf", epub: "application/epub+zip", txt: "text/plain",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    mobi: "application/x-mobipocket-ebook" };
  function zipTotalBatches() {
    if (!zipQueue) return 1;
    var remain = zipQueue.books.length - zipQueue.cursor;
    return zipQueue.batchNo + Math.ceil(remain / MAX_BATCH);
  }
  /* 按批提取：只解当前批（最多20本、解出总大小约256MB内防手机内存爆），
     小本2本并行解、大本串行，解包进度实时回报，传完释放下一批再解。
     超大本/解不开跳过计数并记名字，不占批内名额。 */
  var MAX_BATCH_BYTES = 256 * 1024 * 1024;
  function extractZipBatch(onProgress) {
    var q = zipQueue, out = [], reserved = 0, active = 0, extracted = 0;
    return new Promise(function (resolve) {
      function finish() {
        out.sort(function (a, b) { return a.idx - b.idx; });
        resolve(out.map(function (x) { return x.file; }));
      }
      function pump() {
        while (active < 2 && out.length + active < MAX_BATCH && q.cursor < q.books.length) {
          var b = q.books[q.cursor];
          var unc = (b.entry._data && b.entry._data.uncompressedSize) || 0;
          if (unc > MAX_MB * 1024 * 1024) { q.cursor++; q.skipped++; q.huge++; continue; }
          if ((out.length || active) && unc && reserved + unc > MAX_BATCH_BYTES) break;
          if (active && unc > 40 * 1024 * 1024) break; /* 大本等小本解完再单独解 */
          var idx0 = q.cursor;
          q.cursor++; active++; reserved += unc;
          (function (book, at) {
            var lastPct = -1;
            book.entry.async("blob", function (meta) {
              var pct = Math.round(meta.percent || 0);
              if (onProgress && pct !== lastPct) { lastPct = pct; onProgress(extracted, book.name, pct); }
            }).then(function (blob) {
              active--; extracted++;
              if (!blob.size) { q.skipped++; q.extractFailed.push(book.name); }
              else if (blob.size > MAX_MB * 1024 * 1024) { q.skipped++; q.huge++; }
              else out.push({ idx: at, file: new File([blob], book.name, { type: ZIP_MIME[book.fmt] || "" }) });
              if (onProgress) onProgress(extracted, book.name, 100);
              pump();
            }).catch(function () {
              active--; extracted++;
              q.skipped++; q.extractFailed.push(book.name);
              pump();
            });
          })(b, idx0);
        }
        if (!active) {
          if (out.length >= MAX_BATCH || q.cursor >= q.books.length) return finish();
          var nb = q.books[q.cursor];
          var nunc = (nb.entry._data && nb.entry._data.uncompressedSize) || 0;
          if (out.length && nunc && reserved + nunc > MAX_BATCH_BYTES) return finish();
          if (!out.length && q.cursor < q.books.length) return pump();
        }
      }
      pump();
    });
  }
  function importZip(zipFile, auto) {
    if (batchRunning || submitBtn.disabled) { setStatus("正在上传，等传完再导入压缩包。", "err"); return; }
    if (zipFile.size > MAX_ZIP_MB * 1024 * 1024) {
      setStatus("压缩包超过 " + MAX_ZIP_MB + " MB，手机解不动，分成几个小包再导。", "err"); return;
    }
    var btn = $("upZipBtn"); if (btn) btn.disabled = true;
    setStatus(packPrefix() + "正在解开压缩包…", "");
    loadJsZipMulti().then(function (JSZip) {
      var lastPct = -1;
      return JSZip.loadAsync(zipFile, function (meta) {
        var pct = Math.round(meta.percent || 0);
        if (pct !== lastPct) { lastPct = pct; setStatus(packPrefix() + "正在解开压缩包… " + pct + "%", ""); }
      });
    }).then(function (zip) {
      var names = Object.keys(zip.files).sort();
      var books = [], skipped = 0, nested = 0;
      names.forEach(function (name) {
        var entry = zip.files[name];
        var base = name.split("/").pop();
        if (entry.dir || !base) return;
        if (name.indexOf("__MACOSX/") === 0 || base.charAt(0) === ".") { skipped++; return; }
        var m = base.toLowerCase().match(/\.(pdf|epub|txt|docx|mobi|zip)$/);
        if (!m) { skipped++; return; }
        if (m[1] === "zip") { nested++; return; }
        books.push({ name: base, entry: entry, fmt: m[1] });
      });
      if (!books.length) {
        throw new Error("包里没找到 PDF、EPUB、TXT、DOCX、MOBI 书文件" +
          (nested ? "（里面还有压缩包，要先自己解开再导）" : "") + "。");
      }
      zipQueue = { zip: zip, books: books, cursor: 0, total: books.length, batchNo: 1,
        ok: 0, skipped: 0, skippedDup: 0, failed: 0, huge: 0, failedTitles: [], failedItems: [], extractFailed: [], seenTitles: {},
        stopped: false, running: false, batchProcessed: false };
      return extractZipBatch(function (done, name, pct) {
        setStatus(packPrefix() + "正在解出这一批的书… 已解 " + done + " 本" +
          (pct < 100 ? "（《" + name + "》" + pct + "%）" : ""), "");
      }).then(function (files) {
        if (!files.length) {
          var huge0 = zipQueue.huge;
          zipQueue = null;
          throw new Error(huge0 ? "包里的书都超过 " + MAX_MB + " MB 太大了，先压缩再传。"
                                : "包里的书都解不出来，换个包试试。");
        }
        zipFiles = files;
        $("upFile").value = "";
        syncUploadMode();
        var q = zipQueue, notes = [];
        if (q.huge) notes.push("有 " + q.huge + " 本超过 " + MAX_MB + " MB 太大了，会跳过");
        if (nested) notes.push("包里还有 " + nested + " 个压缩包，没解（要先自己解开）");
        if (skipped) notes.push("跳过了 " + skipped + " 个不是书的文件");
        setStatus(packPrefix() + "已从压缩包导入 " + q.total + " 本" +
          (q.total > MAX_BATCH ? "，分 " + zipTotalBatches() + " 批自动传，不用再导包" : "") +
          "。检查书名后勾选确认，点开始上传，别关页面别锁屏。" +
          (notes.length ? "（" + notes.join("；") + "）" : ""), notes.length ? "err" : "");
        var box = $("upBatchBox");
        if (box && box.scrollIntoView) box.scrollIntoView({ behavior: "smooth", block: "start" });
        if (auto && zipPacks) submitZipQueue(zipPacks.token, zipPacks.cat);
      });
    }).catch(function (err) {
      var msg = err && err.message ? err.message : "压缩包解不开，换个包试试。";
      if (auto && zipPacks && zipPacks.idx + 1 < zipPacks.files.length) {
        zipPacks.idx++;
        setStatus(packPrefix() + "上一包没导成（" + msg + "），接着导这一包…", "err");
        importZip(zipPacks.files[zipPacks.idx], true);
      } else {
        setStatus(packPrefix() + msg, "err");
        if (auto) zipPacks = null;
      }
    }).then(function () { if (btn) btn.disabled = !!submitBtn.disabled; });
  }
  if ($("upZipBtn") && $("upZip")) {
    $("upZipBtn").addEventListener("click", function () { if (batchRunning || submitBtn.disabled) { setStatus("正在上传，等传完再导入压缩包。", "err"); return; } $("upZip").click(); });
    $("upZip").addEventListener("change", function () {
      $("upZip").blur();
      var files = Array.prototype.slice.call($("upZip").files || []);
      $("upZip").value = "";   /* 清掉，同个包能再选一次 */
      if (!files.length) return;
      var ok = files.filter(function (f) { return f.size <= MAX_ZIP_MB * 1024 * 1024; });
      var big = files.length - ok.length;
      if (!ok.length) {
        setStatus("选的压缩包都超过 " + MAX_ZIP_MB + " MB，手机解不动，分成几个小包再导。", "err");
        return;
      }
      zipPacks = { files: ok, idx: 0, ok: 0, skipped: 0, failed: 0, token: "", cat: "" };
      if (big) setStatus("有 " + big + " 个包超过 " + MAX_ZIP_MB + " MB 先跳过，剩下 " + ok.length + " 个依次导。", "err");
      importZip(ok[0], false);
    });
  }
  if ($("upZipStop")) {
    $("upZipStop").addEventListener("click", function () {
      if (!zipQueue || !zipQueue.running) return;
      zipQueue.stopped = true;
      var b = $("upZipStop");
      b.disabled = true; b.textContent = "正在停止，等当前批传完…";
      setStatus("好，当前批传完就停，后面的先不传了。", "");
    });
  }
  function zipProgressText(live) {
    var q = zipQueue;
    var processed = typeof live === "number" ? live : q.ok + q.skipped + q.failed;
    var cur = batchItems.filter(function (i) { return i.state === "uploading"; })[0];
    return packPrefix() + "压缩包自动传：第 " + q.batchNo + "/" + zipTotalBatches() + " 批，已处理 " +
      processed + "/" + q.total + " 本（成功 " + q.ok + " 本）" +
      (cur ? "，正在传《" + cur.titleEl.value.trim() + "》" + (cur._pct || 0) + "%" : "") +
      "，别关页面别锁屏…";
  }
  /* 等当前批识别完再传：识别队列一次一本、上传时暂停，
     不等的话第 2 批起书名作者介绍还没识别就传出去了 */
  function waitMetaIdle(onWait) {
    return new Promise(function (resolve) {
      var waited = 0;
      (function check() {
        if ((!metaQueue.length && !metaRunning) || waited >= 100000) return resolve();
        if (onWait) onWait(metaQueue.length + metaRunning);
        waited += 300;
        setTimeout(check, 300);
      })();
    });
  }
  function submitZipQueue(token, cat) {
    if (zipPacks) { zipPacks.token = token; zipPacks.cat = cat; }
    var q = zipQueue;
    q.running = true; q.stopped = false;
    batchRunning = true;
    submitBtn.disabled = true;
    var stopBtn = $("upZipStop");
    if (stopBtn) { stopBtn.hidden = false; stopBtn.disabled = false;
      stopBtn.textContent = "停止自动传（当前批传完就停）"; }
    var phase = "";
    /* 防锁屏把传包掐断：能申请屏幕常亮就申请，传完释放 */
    var wakeLock = null;
    if (navigator.wakeLock && navigator.wakeLock.request) {
      navigator.wakeLock.request("screen").then(function (wl) { wakeLock = wl; }).catch(function () {});
    }
    var progressTimer = setInterval(function () {
      if (!q.running || q.stopped) return;
      var live = q.ok + q.skipped + q.failed + batchItems.filter(function (i) {
        return i.state === "done" || i.state === "skipped" ||
               i.state === "failed" || i.state === "catalogue-failed";
      }).length;
      setStatus(zipProgressText(Math.min(live, q.total)) + phase, "");
    }, 1000);
    function finish(errMsg) {
      clearInterval(progressTimer);
      if (wakeLock) { try { wakeLock.release(); } catch (e) {} wakeLock = null; }
      q.running = false;
      batchRunning = false;
      submitBtn.disabled = false;
      if (stopBtn) stopBtn.hidden = true;
      var processed = q.ok + q.skipped + q.failed;
      var remain = Math.max(0, q.total - processed);
      var failNote = q.failedTitles.length
        ? "失败的是：" + q.failedTitles.slice(0, 5).map(function (t) { return "《" + t + "》"; }).join("") +
          (q.failedTitles.length > 5 ? "等 " + q.failedTitles.length + " 本" : "") + "。"
        : "";
      if (errMsg) {
        setStatus(errMsg + " 已成功 " + q.ok + " 本，还剩 " + remain + " 本没传，弄好再点开始会接着传。", "err");
        submitBtn.textContent = "接着传剩下的 " + remain + " 本";
      } else if (q.stopped) {
        setStatus("已停止：成功 " + q.ok + " 本，跳过 " + q.skipped + " 本，失败 " + q.failed +
          " 本，还剩 " + remain + " 本没传。再点开始会接着传。" + failNote, "err");
        submitBtn.textContent = "接着传剩下的 " + remain + " 本";
      } else if (zipPacks && zipPacks.idx + 1 < zipPacks.files.length) {
        zipPacks.ok += q.ok; zipPacks.skipped += q.skipped; zipPacks.failed += q.failed;
        zipPacks.idx++;
        zipQueue = null; zipFiles = null;
        setStatus(packPrefix() + "上一包传完了，接着导这一包，别关页面别锁屏…", "");
        importZip(zipPacks.files[zipPacks.idx], true);
      } else {
        var packNote = (zipPacks && zipPacks.files.length > 1)
          ? zipPacks.files.length + " 个压缩包全部传完：共成功 " + (zipPacks.ok + q.ok) +
            " 本，跳过 " + (zipPacks.skipped + q.skipped) + " 本，失败 " + (zipPacks.failed + q.failed) + " 本。\n"
          : "";
        zipPacks = null;
        var extractNote = q.extractFailed && q.extractFailed.length
          ? "\n解不开跳过的：" + q.extractFailed.slice(0, 5).map(function (n) { return "《" + n + "》"; }).join("") +
            (q.extractFailed.length > 5 ? "等 " + q.extractFailed.length + " 本" : "") + "。"
          : "";
        var resultText = packNote + "压缩包全部传完：成功 " + q.ok + " 本，跳过 " + q.skipped +
          " 本（其中同名同格式 " + (q.skippedDup || 0) + " 本），失败 " + q.failed + " 本。" + extractNote +
          (q.failedItems.length ? "\n" + q.failedItems.map(function (i) {
            return "《" + i.titleEl.value.trim() + "》：" + (i.error || "上传失败");
          }).join("\n") : "刷新首页就能看到。");
        setStatus("", "");   /* 结果只在下面结果框显示一处，别重复 */
        showUploadResult(resultText, q.failedItems.slice(), cat);
        zipQueue = null;   /* 传完了，清单留着看结果；再点走普通批量，已成功的会跳过 */
        submitBtn.textContent = "批量上传 " + batchItems.length + " 本";
      }
    }
    function loop() {
      if (q.batchProcessed) {
        if (!q.stopped && q.cursor >= q.books.length && q.failedItems.length && !q._retried) {
          q._retried = true;
          phase = " 正在自动重试失败的书…";
          return autoRetryFailed(token, cat, q.failedItems.slice(), function (m) {
            phase = " " + m; setStatus(zipProgressText() + phase, "");
          }).then(function (remaining) {
            var recovered = q.failedItems.length - remaining.length;
            q.ok += recovered; q.failed -= recovered;
            q.failedItems = remaining;
            q.failedTitles = remaining.map(function (i) { return i.titleEl.value.trim(); });
            phase = "";
            finish();
          });
        }
        if (q.stopped || q.cursor >= q.books.length) { finish(); return Promise.resolve(); }
        q.batchNo++;
        phase = " 正在解开下一批…";
        setStatus(zipProgressText() + phase, "");
        return extractZipBatch(function (done, name, pct) {
          phase = " 正在解开下一批… 已解 " + done + " 本" + (pct < 100 ? "（《" + name + "》" + pct + "%）" : "");
          setStatus(zipProgressText() + phase, "");
        }).then(function (files) {
          if (!files.length) { finish(); return; }   /* 剩下的全是超大/解不开，已计数跳过 */
          zipFiles = files;
          q.batchProcessed = false;
          buildBatchList(files);
          return loop();
        }).catch(function (err) {
          finish(err && err.message ? err.message : "下一批解不开。");
        });
      }
      if ((q.batchNo > 1 || (zipPacks && zipPacks.idx > 0)) && (metaQueue.length || metaRunning)) {
        phase = " 正在识别这一批的书名作者介绍…";
        setStatus(zipProgressText() + phase, "");
        return waitMetaIdle(function (left) {
          phase = " 正在识别这一批的书名作者介绍… 还剩 " + left + " 本";
          setStatus(zipProgressText() + phase, "");
        }).then(function () {
          if (q.stopped) { finish(); return; }
          return loop();
        });
      }
      phase = "";
      setStatus(zipProgressText(), "");
      return submitBatch(token, cat, { queue: true, seenTitles: q.seenTitles }).then(function (r) {
        q.ok += r.ok; q.skipped += r.skipped; q.skippedDup += (r.skippedDup || 0); q.failed += r.failed;
        (r.failedTitles || []).forEach(function (t) {
          if (q.failedTitles.indexOf(t) < 0) q.failedTitles.push(t);
        });
        (r.failedItems || []).forEach(function (it) { q.failedItems.push(it); });
        q.batchProcessed = true;
        /* 释放当前批文件内存（失败的留着，最后一批还能点重试） */
        batchItems.forEach(function (it) { if (it.state !== "failed" && it.state !== "catalogue-failed") it.file = null; });
        zipFiles = null;
        return loop();
      }).catch(function (err) {
        finish(err && err.message ? err.message : "上传失败，检查网络后重试。");
      });
    }
    return loop();
  }

  function runBatch(token, cat, items, preCatalogue) {
    /* 有限并行传文件（2 本同时），books.json 最后统一写一次，
       避免多本同时写书目互相冲突。失败的单独标记，可重试。 */
    var queue = items.slice();
    var doneEntries = [];
    /* 书目只拉一次：submitBatch 验令牌时已拉过就复用，别每批重复下近3MB书目 */
    var catalogueP = preCatalogue || fetchBooks(token);
    catalogueP.catch(function () {});
    function worker() {
      var item = queue.shift();
      if (!item) return Promise.resolve();
      item.state = "uploading";
      item.retryBtn.hidden = true;
      setItemStatus(item, "正在上传… 0%", "", 0);
      var title = item.titleEl.value.trim();
      var author = item.authorEl.value.trim() || "佚名";
      return uploadOneFile(token, item.file, title, author, cat,
        item.descEl ? item.descEl.value.trim() : "", function (pct) {
        setItemStatus(item, "正在上传… " + pct + "%", "", pct);
      }).then(function (entry) {
        item.entry = entry;
        item.state = "file-done";
        doneEntries.push(entry);
        setItemStatus(item, "文件传好了，等着加进书目…", "", 100);
      }).catch(function (err) {
        item.state = "failed";
        item.error = err && err.message ? err.message : "上传失败";
        setItemStatus(item, "失败：" + item.error, "err");
        item.retryBtn.hidden = false;
      }).then(worker);
    }
    /* 有大书（>30MB）时只传一本，防两本大书分片编码同时占内存把手机撑爆 */
    var maxSize = Math.max.apply(null, items.map(function (it) { return it.file.size; }).concat([0]));
    var nWorkers = maxSize > 12 * 1024 * 1024 ? 1 : 2;
    var workers = [];
    for (var wi = 0; wi < nWorkers; wi++) workers.push(worker());
    return Promise.all(workers).then(function () {
      if (!doneEntries.length) return { added: [], skipped: [] };
      items.forEach(function (item) {
        if (item.state === "file-done") setItemStatus(item, "正在加进书目…", "");
      });
      return addManyToCatalogue(token, doneEntries, 0, catalogueP).then(function (res) {
        var addedIds = {}, skippedIds = {};
        res.added.forEach(function (e) { addedIds[e.id] = 1; });
        res.skipped.forEach(function (e) { skippedIds[e.id] = 1; });
        items.forEach(function (item) {
          if (item.state !== "file-done" || !item.entry) return;
          if (addedIds[item.entry.id]) {
            item.state = "done";
            setItemStatus(item, "上传成功 ✓", "ok");
          } else if (skippedIds[item.entry.id]) {
            item.state = "skipped";
            setItemStatus(item, "站里已经有同名同格式书，跳过", "err");
          }
        });
        showAddedLocally(res.added);
        return res;
      }).catch(function (err) {
        items.forEach(function (item) {
          if (item.state === "file-done") {
            item.state = "catalogue-failed";
            item.error = err && err.message ? err.message : "加进书目失败";
            setItemStatus(item, "文件已传，书目没加上：" + item.error, "err");
            item.retryBtn.hidden = false;
          }
        });
        throw err;
      });
    });
  }
  /* 失败自动重试：整批/整包传完后失败的再试2轮（退避3秒/8秒），
     不用用户守着逐本点重试。仍失败的留在结果区，可一键再重试。 */
  var lastFailedItems = [], lastFailedCat = "pub";
  function showUploadResult(text, failedItems, cat) {
    lastFailedItems = failedItems || [];
    if (cat) lastFailedCat = cat;
    var box = $("upResult"), txt = $("upResultText"), btn = $("upRetryFailed");
    if (!box || !txt) return;
    box.hidden = false;
    txt.textContent = text;
    if (btn) {
      btn.hidden = !lastFailedItems.length;
      btn.disabled = false;
      btn.textContent = "重试失败的 " + lastFailedItems.length + " 本";
    }
  }
  function retryOneFailed(token, cat, item) {
    if (item.state === "catalogue-failed" && item.entry) {
      return addManyToCatalogue(token, [item.entry], 0).then(function (res) {
        if (res.added.length) {
          item.state = "done"; item.error = "";
          setItemStatus(item, "上传成功 ✓", "ok");
          showAddedLocally(res.added);
          return true;
        }
        item.state = "skipped";
        setItemStatus(item, "站里已经有同名同格式书，跳过", "err");
        return true; /* 不算失败，不再重试 */
      }).catch(function (err) {
        item.error = err && err.message ? err.message : "加进书目失败";
        setItemStatus(item, "文件已传，书目没加上：" + item.error, "err");
        return false;
      });
    }
    if (!item.file) { item.error = item.error || "文件已释放，重新导入压缩包再传"; return Promise.resolve(false); }
    item.entry = null;
    return runBatch(token, cat, [item]).then(function (res) {
      return item.state === "done" || item.state === "skipped";
    }).catch(function () { return item.state === "done" || item.state === "skipped"; });
  }
  function autoRetryFailed(token, cat, items, onProgress) {
    var remaining = (items || []).filter(function (i) {
      return i.state === "failed" || i.state === "catalogue-failed";
    });
    var round = 0;
    function nextRound() {
      if (!remaining.length || round >= 2) return Promise.resolve(remaining);
      round++;
      var wait = round === 1 ? 3000 : 8000;
      var roundTotal = remaining.length;
      if (onProgress) onProgress("有 " + roundTotal + " 本失败，马上自动重试第 " + round + " 轮…");
      return new Promise(function (r) { setTimeout(r, wait); }).then(function () {
        var chain = Promise.resolve(), still = [];
        remaining.forEach(function (item, idx) {
          chain = chain.then(function () {
            var title = item.titleEl.value.trim();
            if (onProgress) onProgress("正在自动重试《" + title + "》（第 " + (idx + 1) +
              "/本轮共 " + roundTotal + " 本，第 " + round + " 轮）…");
            return retryOneFailed(token, cat, item).then(function (ok) {
              if (!ok) still.push(item);
              if (onProgress) onProgress(ok
                ? "《" + title + "》重试成功 ✓（第 " + (idx + 1) + "/本轮共 " + roundTotal +
                  " 本，第 " + round + " 轮）"
                : "《" + title + "》重试仍失败（第 " + (idx + 1) + "/本轮共 " + roundTotal +
                  " 本，第 " + round + " 轮）");
            });
          });
        });
        return chain.then(function () { remaining = still; return nextRound(); });
      });
    }
    return nextRound();
  }
  if ($("upRetryFailed")) {
    $("upRetryFailed").addEventListener("click", function () {
      var token = tokenInput.value.trim();
      if (!token) { setStatus("先填 GitHub 令牌。", "err"); return; }
      if (batchRunning) { setStatus("正在上传，等传完再重试。", "err"); return; }
      if (!lastFailedItems.length) return;
      saveToken(token);
      batchRunning = true; submitBtn.disabled = true;
      var btn = $("upRetryFailed"); btn.disabled = true;
      setStatus("正在重试失败的 " + lastFailedItems.length + " 本…", "");
      autoRetryFailed(token, lastFailedCat, lastFailedItems.slice(), function (m) { setStatus(m, ""); })
        .then(function (remaining) {
          var okCount = lastFailedItems.length - remaining.length;
          var lines = remaining.map(function (i) {
            return "《" + i.titleEl.value.trim() + "》：" + (i.error || "上传失败");
          });
          showUploadResult("重试完成：成功 " + okCount + " 本，仍失败 " + remaining.length + " 本。" +
            (lines.length ? "\n" + lines.join("\n") : "刷新首页就能看到。"), remaining, lastFailedCat);
          setStatus(remaining.length ? "还有 " + remaining.length + " 本没传上，原因在下面结果区。" : "全部传好了！刷新首页就能看到。",
                    remaining.length ? "err" : "ok");
        }).then(function () { batchRunning = false; submitBtn.disabled = false; });
    });
  }
  function retryBatchItem(item) {
    var token = tokenInput.value.trim();
    if (!token) { setStatus("先填 GitHub 令牌。", "err"); return; }
    if (batchRunning) { setStatus("正在批量上传，等这一批传完再重试。", "err"); return; }
    saveToken(token);
    batchRunning = true;
    submitBtn.disabled = true;
    var cat = $("upCat").value;
    var job;
    if (item.state === "catalogue-failed" && item.entry) {
      /* 文件已在仓库，只补写书目，不用重传文件 */
      setItemStatus(item, "正在加进书目…", "");
      item.retryBtn.hidden = true;
      job = addManyToCatalogue(token, [item.entry], 0).then(function (res) {
        if (res.added.length) {
          item.state = "done";
          setItemStatus(item, "上传成功 ✓", "ok");
          showAddedLocally(res.added);
        } else {
          item.state = "skipped";
          setItemStatus(item, "站里已经有同名同格式书，跳过", "err");
        }
      }).catch(function (err) {
        item.error = err && err.message ? err.message : "加进书目失败";
        setItemStatus(item, "文件已传，书目没加上：" + item.error, "err");
        item.retryBtn.hidden = false;
      });
    } else {
      item.entry = null;
      job = runBatch(token, cat, [item]).catch(function () {});
    }
    job.then(function () {
      batchRunning = false;
      submitBtn.disabled = false;
    });
  }
  function submitBatch(token, cat, opts) {
    opts = opts || {};
    /* 先校验：超限/重名/没书名的标出来跳过，其余才传。
       队列模式 seenTitles 跨批共享，包里同名书只传第一本。 */
    var seen = opts.seenTitles || {};
    var existKeys = existingKeys();
    var todo = [], skippedCount = 0, skippedDup = 0;
    var prevFailed = batchItems.filter(function (i) {
      return i.state === "failed" || i.state === "catalogue-failed";
    }).length;
    function countSkip(item) {
      if (opts.queue && item._qCounted) return;
      item._qCounted = 1;
      skippedCount++;
    }
    batchItems.forEach(function (item) {
      if (item.state === "done") { if (!opts.queue) skippedCount++; return; }
      var title = item.titleEl.value.trim();
      if (item.file && isJunkMeta(title)) {   /* 识别成 anonymous 就回退文件名 */
        title = guessTitle(item.file.name);
        item.titleEl.value = title;
      }
      if (isJunkMeta(item.authorEl.value)) item.authorEl.value = "";
      if (!item.file || item.file.size > MAX_MB * 1024 * 1024) {
        item.state = "skipped";
        setItemStatus(item, "超过 " + MAX_MB + " MB，跳过（先压缩再传）", "err");
        countSkip(item); return;
      }
      if (!title) {
        item.state = "skipped";
        setItemStatus(item, "没填书名，跳过", "err");
        countSkip(item); return;
      }
      var key = bookKey(title, fileFormat(item.file));
      if (key && (seen[key] || existKeys[key])) {
        item.state = "skipped";
        setItemStatus(item, "站里已经有同名同格式书，跳过", "err");
        if (!opts.queue || !item._qCounted) skippedDup++;
        countSkip(item); return;
      }
      if (key) seen[key] = 1;
      if (item._qCounted) { item._qCounted = 0; skippedCount--; }
      item.state = "wait";
      item.entry = null;
      setItemStatus(item, "等待上传", "");
      todo.push(item);
    });
    if (!todo.length) {
      if (!opts.queue) setStatus("没有能传的书（都超限、重名或没填书名），改好再点。", "err");
      return Promise.resolve({ ok: 0, skipped: skippedCount, skippedDup: skippedDup, failed: -prevFailed, failedTitles: [], failedItems: [] });
    }
    if (!opts.queue) {
      batchRunning = true;
      submitBtn.disabled = true;
      setStatus("正在批量上传 " + todo.length + " 本，别关页面…", "");
    }
    /* 先验令牌：令牌不对就整批停下说清楚，别一本本失败 */
    var tokenOk = false;
    var catalogueP = fetchBooks(token);
    return catalogueP.then(function () {
      tokenOk = true;
      return runBatch(token, cat, todo, catalogueP);
    }).then(function (res) {
      if (opts.queue) return res;
      var failed0 = batchItems.filter(function (i) {
        return i.state === "failed" || i.state === "catalogue-failed";
      });
      if (!failed0.length) return res;
      return autoRetryFailed(token, cat, failed0, function (m) { setStatus(m, ""); })
        .then(function () { return res; });
    }).then(function (res) {
      var ok = batchItems.filter(function (i) { return i.state === "done"; }).length;
      var failedItems = batchItems.filter(function (i) {
        return i.state === "failed" || i.state === "catalogue-failed";
      });
      if (!opts.queue) {
        var resultText = "批量上传完成：成功 " + ok + " 本，跳过 " + skippedCount +
          " 本（其中同名同格式 " + skippedDup + " 本），失败 " + failedItems.length + " 本。" +
          (failedItems.length ? "\n" + failedItems.map(function (i) {
            return "《" + i.titleEl.value.trim() + "》：" + (i.error || "上传失败");
          }).join("\n") : "刷新首页就能看到。");
        setStatus("", "");   /* 结果只在下面结果框显示一处，别重复 */
        showUploadResult(resultText, failedItems, cat);
      }
      return { ok: ok, skipped: skippedCount, skippedDup: skippedDup, failed: failedItems.length - prevFailed,
               failedTitles: failedItems.map(function (i) { return i.titleEl.value.trim(); }),
               failedItems: failedItems };
    }).catch(function (err) {
      if (!tokenOk) throw err;   /* 令牌/网络问题：整队停下，队列那边报还剩几本 */
      /* 文件传了但书目没加上：这批算失败跳过，不卡住整队 */
      var failedItems = batchItems.filter(function (i) {
        return i.state === "failed" || i.state === "catalogue-failed";
      });
      if (!opts.queue) {
        setStatus(err && err.message ? err.message : "批量上传失败，检查网络后重试。", "err");
      }
      return { ok: 0, skipped: skippedCount, skippedDup: skippedDup, failed: failedItems.length - prevFailed,
               failedTitles: failedItems.map(function (i) { return i.titleEl.value.trim(); }),
               failedItems: failedItems };
    }).then(function (r) {
      if (!opts.queue) { batchRunning = false; submitBtn.disabled = false; }
      return r;
    }, function (err) {
      if (!opts.queue) {
        batchRunning = false; submitBtn.disabled = false;
        setStatus(err && err.message ? err.message : "批量上传失败，检查网络后重试。", "err");
        return { ok: 0, skipped: skippedCount, skippedDup: skippedDup, failed: 0, failedTitles: [], failedItems: [] };
      }
      throw err;
    });
  }

  /* ---------- 上传表单提交（单本走原流程，多本走批量） ---------- */
  $("upForm").addEventListener("submit", function (e) {
    e.preventDefault();
    guardPickers(2500, 2500);
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    var token = tokenInput.value.trim();
    var files = zipFiles || Array.prototype.slice.call($("upFile").files || []);
    var cat = $("upCat").value;

    if (!token) return setStatus("先填 GitHub 令牌（上面有生成步骤）。", "err");
    if (!files.length) return setStatus("先选 PDF、EPUB、TXT、DOCX 或 MOBI 文件，或导入压缩包。", "err");
    if (!$("upRights").checked) return setStatus("请先勾选确认：这些书是自编或公版、可以公开。", "err");
    if (batchRunning) return setStatus("正在上传，等传完再点。", "err");

    if (zipQueue) {
      saveToken(token);
      submitZipQueue(token, cat);
      return;
    }
    if (zipFiles || files.length > 1) {
      saveToken(token);
      submitBatch(token, cat);
      return;
    }

    var file = files[0];
    var title = $("upTitle").value.trim();
    if (isJunkMeta(title)) { title = guessTitle(file.name); $("upTitle").value = title; }
    var author = $("upAuthor").value.trim();
    if (isJunkMeta(author)) { author = ""; $("upAuthor").value = ""; }
    var desc = $("upDesc").value.trim();
    if (!title || !author) return setStatus("书名和作者都要填。", "err");
    if (file.size > MAX_MB * 1024 * 1024) return setStatus("文件超过 " + MAX_MB + " MB，先压缩一下再传。", "err");
    var singleKey = bookKey(title, fileFormat(file));
    if (singleKey && Z && Z.BOOKS.some(function (b) { return bookKey(b.title, entryFormat(b)) === singleKey; })) {
      return setStatus("站里已经有同名同格式的《" + title + "》了，不用重复传。", "err");
    }

    submitBtn.disabled = true;
    saveToken(token);
    setStatus("正在检查文件…", "");
    var catalogueP = fetchBooks(token);
    catalogueP.catch(function () {});
    var fmtLabel = (fileFormat(file) || "pdf").toUpperCase();
    setStatus("正在上传 " + fmtLabel + " 到仓库（" + fmtSize(file.size) + "）… 0%，别关页面", "");
    var fileP = (catalogueRetryEntry && catalogueRetryEntry.title === title)
      ? Promise.resolve(catalogueRetryEntry)
      : uploadOneFile(token, file, title, author, cat, desc, function (pct) {
          setStatus("正在上传 " + fmtLabel + " 到仓库（" + fmtSize(file.size) + "）… " + pct + "%，别关页面", "");
        });
    if (catalogueRetryEntry && catalogueRetryEntry.title === title) {
      setStatus("文件之前已传好，这次只补书目…", "");
    }
    fileP.then(function (entry) {
      setStatus(fmtLabel + " 传好了，正在把书加进书目…", "");
      return addToCatalogue(token, entry, 0, catalogueP).then(function () {
        catalogueRetryEntry = null;
        return entry;
      }, function (err) {
        catalogueRetryEntry = entry;
        throw err;
      });
    }).then(function (entry) {
      showAddedLocally([entry]);
      setStatus("上传成功！《" + entry.title + "》已加进书目，刷新首页立刻就能看到。", "ok");
      $("upForm").reset(); syncUpFileName();
      tokenInput.value = token;
      syncUploadMode();
    }).catch(function (err) {
      setStatus(err && err.message ? err.message : "上传失败，检查网络后重试。", "err");
    }).then(function () { submitBtn.disabled = false; });
  });

  /* ---------- 删除我上传的书（只删 books.json 里的，内置书删不掉） ---------- */
  var myBooksEl = $("upMyBooks"), delStatusEl = $("delStatus");
  function setDelStatus(msg, cls) {
    if (delStatusEl) { delStatusEl.textContent = msg; delStatusEl.className = "up-status" + (cls ? " " + cls : ""); }
  }
  function escHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function isUploaded(b) {
    return b && typeof b.id === "string" && b.id.indexOf("up-") === 0 &&
      typeof b.pdf === "string" && /^(pdf|epub|txt|docx|mobi)\/up-[a-z0-9]+\.(pdf|epub|txt|docx|mobi|b64)$/.test(b.pdf);
  }
  var mySearchEl = $("upMySearch"), lastMyList = null;
  function renderMyBooks(list) {
    if (!myBooksEl) return;
    if (Array.isArray(list)) lastMyList = list;
    var mine = (Array.isArray(lastMyList) ? lastMyList : []).filter(isUploaded);
    var countEl = $("upMyCount");
    if (countEl) countEl.textContent = mine.length ? "（" + mine.length + " 本）" : "";
    if (!mine.length) {
      myBooksEl.innerHTML = '<p class="up-sub">还没有你上传的书。</p>';
      return;
    }
    var q = mySearchEl ? mySearchEl.value.trim().toLowerCase() : "";
    if (q) mine = mine.filter(function (b) {
      return ((b.title || "") + " " + (b.author || "")).toLowerCase().indexOf(q) !== -1;
    });
    if (!mine.length) {
      myBooksEl.innerHTML = '<p class="up-sub">没找到这本书，换个词试试。</p>';
      return;
    }
    myBooksEl.innerHTML = mine.map(function (b) {
      return '<div class="up-mybook">' +
        (b.coverImg ? '<img class="up-thumb" src="' + escHtml(b.coverImg) + '" alt="">' : "") +
        '<div class="t"><b>《' + escHtml(b.title) + '》</b>' +
        '<span>' + escHtml(b.author || "") + (b.size ? " · " + escHtml(b.size) : "") + '</span></div>' +
        '<button type="button" class="up-cover" data-cover="' + escHtml(b.id) + '">换封面</button>' +
        '<button type="button" class="up-del" data-del="' + escHtml(b.id) + '">删除</button></div>';
    }).join("");
    Array.prototype.forEach.call(myBooksEl.querySelectorAll("[data-del]"), function (btn) {
      btn.addEventListener("click", function () { deleteBook(btn.getAttribute("data-del"), btn); });
    });
    Array.prototype.forEach.call(myBooksEl.querySelectorAll("[data-cover]"), function (btn) {
      btn.addEventListener("click", function () { pickCover(btn.getAttribute("data-cover"), btn); });
    });
  }
  function refreshMyBooks() {
    fetchCatalogue()
      .then(function (list) { renderMyBooks(mergePending(list)); })
      .catch(function () { renderMyBooks(mergePending([])); });
  }
  /* 上传/删除/换封面后本地就有最新状态，直接渲染，不再整表重拉书目 */
  function renderMyBooksLocal() {
    if (Z && Z.BOOKS) renderMyBooks(Z.BOOKS.filter(isUploaded));
    else refreshMyBooks();
  }
  function unmarkDeleted(id) {
    var o = readPending();
    o.deleted = o.deleted.filter(function (x) { return x !== id; });
    writePending(o);
  }
  if (mySearchEl) mySearchEl.addEventListener("input", function () { renderMyBooks(); });
  var manageToggle = $("upManageToggle"), manageBody = $("upManageBody");
  if (manageToggle && manageBody) manageToggle.addEventListener("click", function () {
    var open = manageBody.hidden;
    manageBody.hidden = !open;
    manageToggle.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) refreshMyBooks();
  });
  refreshMyBooks();
  if (menuUp) menuUp.addEventListener("click", refreshMyBooks);

  function deleteBook(id, btn) {
    var token = tokenInput.value.trim();
    if (!token) { setDelStatus("先在上面填 GitHub 令牌（已保存的话会自动填好），再删。", "err"); showUpload(); tokenInput.scrollIntoView(); return; }
    var book = Z ? Z.BOOKS.filter(function (b) { return b.id === id; })[0] : null;
    var title = book ? book.title : id;
    if (!window.confirm("确定删除《" + title + "》吗？\n书目和文件都会删掉，删了恢复不了。")) return;
    if (btn) btn.disabled = true;
    saveToken(token);
    setDelStatus("正在删除《" + title + "》…", "");
    if (delStatusEl) delStatusEl.scrollIntoView({ block: "nearest" });
    var entry = null, catalogueDone = false, hiddenAt = -1;
    function hideLocally() {
      /* 乐观移除：点完确认立刻从页面消失，后台慢慢删；书目删除失败再回滚。
         本机待同步记录保证刷新也不会把这本书显示回来。 */
      markDeleted(id);
      if (Z) {
        for (var i = Z.BOOKS.length - 1; i >= 0; i--) {
          if (Z.BOOKS[i].id === id) { hiddenAt = i; Z.BOOKS.splice(i, 1); }
        }
        Z.renderList();
      }
      renderMyBooksLocal();
    }
    function rollback() {
      unmarkDeleted(id);
      if (Z && book && !Z.BOOKS.some(function (b) { return b.id === id; })) {
        Z.BOOKS.splice(hiddenAt >= 0 ? Math.min(hiddenAt, Z.BOOKS.length) : 0, 0, book);
        Z.renderList();
      }
      renderMyBooksLocal();
    }
    /* 文件 sha 与书目删除并行预取，省一趟串行等待 */
    var fileMetaP = (book && isUploaded(book)) ? gh(token, book.pdf, { repo: book.repo || REPO }) : null;
    if (fileMetaP) fileMetaP.catch(function () {});
    if (book && isUploaded(book)) hideLocally();
    function removeFromCatalogue(attempt) {
      return fetchBooks(token).then(function (res) {
        var list = res.list;
        entry = list.filter(function (b) { return b.id === id; })[0] || null;
        if (!entry) {
          /* 半删状态：上次书目已删、文件没删掉，页面靠本机记录还显示着。
             用页面上的条目继续把文件删掉，不再报“不在书目里”。 */
          if (book && isUploaded(book)) { entry = book; catalogueDone = true; return { ok: true, already: true }; }
          throw new Error("这本书不在你上传的书目里，删不了（站里原有的书不能删）。");
        }
        if (!isUploaded(entry)) throw new Error("这本书不在你上传的书目里，删不了（站里原有的书不能删）。");
        var rest = list.filter(function (b) { return b.id !== id; });
        return listToB64(rest).then(function (content) {
          return gh(token, "books.json", {
            method: "PUT",
            body: { message: "删除《" + entry.title + "》书目", content: content, sha: res.sha, branch: BRANCH }
          });
        }).then(function (put) {
          if (put.ok) { catalogueDone = true; invalidateCatalogue(); return put; }
          if ((put.status === 409 || put.status === 422) && attempt < 2) return removeFromCatalogue(attempt + 1);
          throw new Error(ghErr(put, "删除书目"));
        });
      });
    }
    removeFromCatalogue(0).then(function () {
      /* 书目已删（页面上已消失），再删文件（sha 已并行预取）。
         分片书逐片删（entry.parts），普通书删单个文件。 */
      function delOne(p, metaP) {
        return (metaP || gh(token, p, { repo: entry.repo || REPO })).then(function (res) {
          if (res.status === 404) return { ok: true, gone: true };
          if (!res.ok || !res.data || !res.data.sha) throw new Error(ghErr(res, "查找文件"));
          return gh(token, p, {
            method: "DELETE", repo: entry.repo || REPO,
            body: { message: "删除《" + entry.title + "》文件", sha: res.data.sha, branch: BRANCH }
          });
        });
      }
      if (entry.parts && entry.parts > 0 && /\.b64$/.test(entry.pdf || "")) {
        var chain = Promise.resolve({ ok: true });
        for (var i = 1; i <= entry.parts; i++) {
          (function (idx) {
            chain = chain.then(function (prev) {
              if (!prev.ok) return prev;
              return delOne(entry.pdf.replace(/\.b64$/, "." + idx + ".b64"), null);
            });
          })(i);
        }
        return chain;
      }
      return delOne(entry.pdf, fileMetaP);
    }).then(function (del) {
      if (!del.ok) throw new Error(ghErr(del, "删除文件") + "（书目已删，网站上看不到了；文件还留在仓库里，不影响网站）");
      setDelStatus("已删除《" + entry.title + "》，刷新首页立刻就看不到了。", "ok");
      renderMyBooksLocal();
      if (!detailView.hidden && Z && Z.goHome) Z.goHome();
    }).catch(function (err) {
      /* 书目还没删掉就失败：把乐观移除的书放回来；书目已删只剩文件失败则保持隐藏 */
      if (!catalogueDone) rollback();
      setDelStatus(err && err.message ? err.message : "删除失败，检查网络后重试。", "err");
      if (delStatusEl) delStatusEl.scrollIntoView({ block: "nearest" });
      if (btn) btn.disabled = false;
    });
  }

  /* ---------- 换封面（只换你上传的书，压缩后存进 books.json） ---------- */
  var coverInput = document.createElement("input");
  coverInput.type = "file"; coverInput.accept = "image/*"; coverInput.style.display = "none";
  document.body.appendChild(coverInput);
  var coverTarget = null, coverBtn = null;
  function pickCover(id, btn) {
    var token = tokenInput.value.trim();
    if (!token) { setDelStatus("先在上面填 GitHub 令牌（已保存的话会自动填好），再换封面。", "err"); showUpload(); return; }
    coverTarget = id; coverBtn = btn;
    coverInput.value = "";
    coverInput.click();
  }
  function compressImage(file) {
    /* 封面在首页只有约120px宽，320px足够清晰；优先 WebP，体积约为 JPEG 一半，
       books.json 更小、保存和读取都更快。不支持 WebP 时自动退回 JPEG。 */
    var MAXW = 320, MAXH = 480;
    function drawAndEncode(src, sw, sh) {
      var scale = Math.min(1, MAXW / sw, MAXH / sh);
      var w = Math.max(1, Math.round(sw * scale));
      var h = Math.max(1, Math.round(sh * scale));
      var canvas = document.createElement("canvas");
      canvas.width = w; canvas.height = h;
      var ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, w, h);
      ctx.drawImage(src, 0, 0, w, h);
      var out = canvas.toDataURL("image/webp", 0.75);
      if (out.indexOf("data:image/webp") !== 0) out = canvas.toDataURL("image/jpeg", 0.72);
      return out;
    }
    function viaImage() {
      return new Promise(function (resolve, reject) {
        var url = URL.createObjectURL(file);
        var img = new Image();
        img.onload = function () {
          URL.revokeObjectURL(url);
          try { resolve(drawAndEncode(img, img.naturalWidth, img.naturalHeight)); }
          catch (e) { reject(new Error("这张图片读不了，换一张试试。")); }
        };
        img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("这张图片读不了，换一张试试。")); };
        img.src = url;
      });
    }
    /* createImageBitmap 可在解码时就缩小，大照片不用先完整解码，明显更快 */
    if (window.createImageBitmap) {
      return createImageBitmap(file, { resizeWidth: MAXW, resizeQuality: "medium", imageOrientation: "from-image" })
        .then(function (bmp) {
          var out = drawAndEncode(bmp, bmp.width, bmp.height);
          if (bmp.close) bmp.close();
          return out;
        })
        .catch(viaImage);
    }
    return viaImage();
  }
  function saveCover(token, id, dataUrl, attempt, pre) {
    return (pre || fetchBooks(token)).then(function (res) {
      var list = res.list;
      var entry = list.filter(function (b) { return b.id === id; })[0] || null;
      if (!entry || !isUploaded(entry)) throw new Error("这本书不在你上传的书目里，换不了封面（站里原有的书不能改）。");
      entry.coverImg = dataUrl;
      entry.coverAlt = "《" + entry.title + "》封面";
      return listToB64(list).then(function (content) {
        return gh(token, "books.json", {
          method: "PUT",
          body: { message: "《" + entry.title + "》换封面", content: content, sha: res.sha, branch: BRANCH }
        });
      }).then(function (put) {
        if (put.ok) {
          invalidateCatalogue();
          /* 保存成功立刻把本地书目缓存里的封面也更新掉：刷新时先渲染的是缓存，
             缓存里还是旧封面的话，新封面会被旧缓存盖回去（一刷新就没了） */
          if (catCache.list) {
            catCache.list.forEach(function (b) { if (b && b.id === id) b.coverImg = dataUrl; });
            writeBooksCache(catCache.list, "");
          }
          return entry;
        }
        if ((put.status === 409 || put.status === 422) && attempt < 2) return saveCover(token, id, dataUrl, attempt + 1);
        throw new Error(ghErr(put, "保存封面"));
      });
    });
  }
  coverInput.addEventListener("change", function () {
    var file = coverInput.files && coverInput.files[0];
    var id = coverTarget, btn = coverBtn;
    if (!file || !id) return;
    if (file.type && file.type.indexOf("image/") !== 0) { setDelStatus("请选择图片文件。", "err"); return; }
    if (file.size > 20 * 1024 * 1024) { setDelStatus("图片超过 20 MB，换一张小一点的。", "err"); return; }
    var token = tokenInput.value.trim();
    if (!token) { setDelStatus("先填 GitHub 令牌，再换封面。", "err"); showUpload(); return; }
    if (btn) btn.disabled = true;
    saveToken(token);
    setDelStatus("正在换封面…", "");
    var cur0 = Z ? Z.BOOKS.filter(function (b) { return b.id === id; })[0] : null;
    var oldCover = cur0 ? (cur0.coverImg || "") : "";
    /* 压缩图片的同时并行读取书目，省一次等待 */
    var catalogue = fetchBooks(token);
    catalogue.catch(function () {});
    compressImage(file).then(function (dataUrl) {
      /* 先立刻显示新封面，保存放到后台，体感不用等网络 */
      markCover(id, dataUrl);
      if (Z && cur0) { cur0.coverImg = dataUrl; Z.renderList(); }
      if (btn && btn.closest) {
        var row = btn.closest(".up-mybook");
        var thumb = row ? row.querySelector(".up-thumb") : null;
        if (thumb) thumb.src = dataUrl;
      }
      setDelStatus("新封面已显示，正在保存…", "");
      return saveCover(token, id, dataUrl, 0, catalogue).then(function (entry) { return entry; });
    }).then(function (entry) {
      /* PUT 成功即服务器已保存（带 sha 校验）；本地已乐观显示新封面，
         不再整表重拉书目核对（那是以前换封面慢的主因之一）。
         pending 记录保留到下次拉书目时自动清理，防 Pages 缓存把旧封面带回来。 */
      renderMyBooksLocal();
      if (!detailView.hidden && location.hash && Z) Z.openBook(decodeURIComponent(location.hash.slice(1)));
      setDelStatus("封面换好了！《" + entry.title + "》首页立刻就是新封面。", "ok");
    }).catch(function (err) {
      /* 保存失败就把封面换回原来的，不留假象 */
      clearCoverPending(id, oldCover);
      if (Z && cur0) {
        if (oldCover) cur0.coverImg = oldCover; else delete cur0.coverImg;
        Z.renderList();
      }
      setDelStatus(err && err.message ? err.message : "换封面失败，检查网络后重试。", "err");
    }).then(function () { if (btn) btn.disabled = false; });
  });

  /* 详情页：换封面/删除只给始建者/管理者，普通用户和未登录隐藏 */
  function addDetailDelete() {
    var can = !!(window.__ziyouCanManageBooks && window.__ziyouCanManageBooks());
    if (!can) {
      var old = detailView.querySelector(".detail-manage");
      if (old) old.remove();
      return;
    }
    var id = location.hash ? decodeURIComponent(location.hash.slice(1)) : "";
    if (!id || id.indexOf("up-") !== 0 || detailView.hidden) return;
    if (detailView.querySelector(".detail-del")) return;
    var wrap = document.createElement("div");
    wrap.className = "detail-manage";
    var coverBtn2 = document.createElement("button");
    coverBtn2.type = "button"; coverBtn2.className = "detail-cover"; coverBtn2.textContent = "换封面";
    coverBtn2.addEventListener("click", function () { pickCover(id, coverBtn2); });
    var btn = document.createElement("button");
    btn.type = "button"; btn.className = "detail-del"; btn.textContent = "删除这本书";
    btn.addEventListener("click", function () { deleteBook(id, btn); });
    wrap.appendChild(coverBtn2); wrap.appendChild(btn);
    detailView.appendChild(wrap);
  }
  window.__ziyouDetailManageRefresh = addDetailDelete;
  new MutationObserver(addDetailDelete).observe(detailView, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
  window.addEventListener("hashchange", function () { setTimeout(addDetailDelete, 50); });

})();
