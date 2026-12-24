/* 自由档案：上传新书
   原理：静态站没有服务器，用户用自己的 GitHub 细粒度令牌（只授权 ziyou-dangan 仓库 Contents 读写）
   直接调用 GitHub API：先把 PDF 传到 pdf/ 文件夹，再把书目追加进 books.json。
   首页打开时会自动合并 books.json 里的书。令牌只存在用户自己浏览器里，只发给 api.github.com。 */
(function () {
  "use strict";
  var OWNER = "uhigihedud84-ai", REPO = "ziyou-dangan", BRANCH = "main";
  var MAX_MB = 20;
  var Z = window.__ziyou || null;

  function $(id) { return document.getElementById(id); }
  var uploadView = $("uploadView"), homeView = $("homeView"), detailView = $("detailView");
  if (!uploadView) return;

  /* ---------- 视图切换 ---------- */
  function showUpload() {
    homeView.hidden = true; detailView.hidden = true; uploadView.hidden = false;
    $("navUpload").setAttribute("aria-pressed", "true");
    $("navHome").setAttribute("aria-pressed", "false");
    window.scrollTo(0, 0);
  }
  function hideUpload() {
    uploadView.hidden = true;
    $("navUpload").setAttribute("aria-pressed", "false");
  }
  $("navUpload").addEventListener("click", showUpload);
  ["navHome", "navShelf", "logoBtn"].forEach(function (id) {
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
    try {
      var covers = o.covers || {};
      if (!o.added.length && !o.deleted.length && !Object.keys(covers).length) localStorage.removeItem(PENDING_KEY);
      else localStorage.setItem(PENDING_KEY, JSON.stringify({ added: o.added, deleted: o.deleted, covers: covers, ts: Date.now() }));
    } catch (e) {}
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
  var catCache = { etag: "", list: null };
  function fetchCatalogue() {
    var api = "https://api.github.com/repos/" + OWNER + "/" + REPO + "/contents/books.json?ref=" + BRANCH;
    var headers = { "Accept": "application/vnd.github.raw+json" };
    if (catCache.etag && catCache.list) headers["If-None-Match"] = catCache.etag;
    return fetch(api, { cache: "no-store", headers: headers })
      .then(function (r) {
        if (r.status === 304 && catCache.list) return catCache.list;
        if (!r.ok) throw new Error("api " + r.status);
        var et = r.headers.get("ETag");
        return r.json().then(function (list) {
          if (Array.isArray(list)) { catCache.list = list; catCache.etag = et || ""; }
          return list;
        });
      })
      .catch(function () {
        if (catCache.list) return catCache.list;
        return fetch("books.json?t=" + Date.now(), { cache: "no-store" })
          .then(function (r) { if (!r.ok) throw new Error("books " + r.status); return r.json(); });
      })
      .then(function (list) { return Array.isArray(list) ? list : []; });
  }
  function invalidateCatalogue() { catCache.etag = ""; }
  /* 服务器书目 + 本机待同步记录 合并，并清理已同步的记录 */
  function mergePending(serverList) {
    var o = readPending(), serverIds = {};
    serverList.forEach(function (b) { if (b && b.id) serverIds[b.id] = 1; });
    var added = o.added.filter(function (b) { return !serverIds[b.id]; });
    var deleted = o.deleted.filter(function (id) { return serverIds[id]; });
    var covers = {};
    Object.keys(o.covers).forEach(function (id) {
      var srv = serverList.filter(function (b) { return b && b.id === id; })[0];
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

  /* ---------- 合并 books.json 里的上传书目 ---------- */
  var lastLoadAt = 0;
  function loadExtraBooks(force) {
    if (!Z) return;
    /* 切标签/回页面别每次都拉书目：45 秒内只拉一次（ETag 命中时本来也便宜） */
    if (!force && Date.now() - lastLoadAt < 45000) return;
    lastLoadAt = Date.now();
    fetchCatalogue()
      .then(function (serverList) {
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
        var have = {};
        Z.BOOKS.forEach(function (b) { have[b.id] = 1; });
        extra.forEach(function (b) {
          var cur = Z.BOOKS.filter(function (x) { return x.id === b.id; })[0];
          if (cur && b.coverImg && cur.coverImg !== b.coverImg) { cur.coverImg = b.coverImg; changed = true; }
        });
        var fresh = extra.filter(function (b) { return b && b.id && !have[b.id]; });
        if (fresh.length) {
          /* 新上传的排前面 */
          fresh.reverse().forEach(function (b) { Z.BOOKS.unshift(b); });
          changed = true;
        }
        if (!changed) return;
        Z.renderList();
        if (location.hash && location.hash.length > 1) Z.openBook(location.hash.slice(1));
      })
      .catch(function () { /* 书目读取失败时静默，保留内置书 */ });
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
  function b64ToUtf8(s) { return decodeURIComponent(escape(atob(s.replace(/\n/g, "")))); }

  function gh(token, path, opts) {
    opts = opts || {};
    return fetch("https://api.github.com/repos/" + OWNER + "/" + REPO + "/contents/" + path, {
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
    });
  }
  /* 大文件上传走 XHR：能报真实进度；base64 用 FileReader 原生转，
     比 JS 逐段拼字符串快得多（20MB 文件尤其明显）。 */
  function bufToB64Fast(buf) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(String(fr.result).split(",")[1] || ""); };
      fr.onerror = function () { resolve(bufToB64(buf)); };
      fr.readAsDataURL(new Blob([buf]));
    });
  }
  function ghUpload(token, path, bodyObj, onProgress) {
    return new Promise(function (resolve) {
      var xhr = new XMLHttpRequest();
      xhr.open("PUT", "https://api.github.com/repos/" + OWNER + "/" + REPO + "/contents/" + path);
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
      xhr.send(JSON.stringify(bodyObj));
    });
  }
  function ghErr(res, what) {
    if (res.status === 401) return "令牌不对或已过期，重新生成一个再试。";
    if (res.status === 403 || res.status === 404) return what + "失败：令牌没授权到 ziyou-dangan 仓库，或没给 Contents 读写权限。按上面步骤检查。";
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
    return gh(token, "books.json").then(function (meta) {
      if (meta.status === 404) return { list: [], sha: null, missing: true };
      if (!meta.ok || !meta.data || !meta.data.sha) throw new Error(ghErr(meta, "读取书目"));
      var sha = meta.data.sha;
      /* 小文件时元数据里就有 base64 全文，直接用，省一次请求 */
      if (meta.data.content) {
        var list0;
        try { list0 = JSON.parse(b64ToUtf8(meta.data.content)); } catch (e) { list0 = []; }
        return { list: Array.isArray(list0) ? list0 : [], sha: sha };
      }
      return fetch("https://api.github.com/repos/" + OWNER + "/" + REPO +
                   "/contents/books.json?ref=" + BRANCH + "&t=" + Date.now(), {
        cache: "no-store",
        headers: {
          "Authorization": "Bearer " + token,
          "Accept": "application/vnd.github.raw+json",
          "X-GitHub-Api-Version": "2022-11-28"
        }
      }).then(function (r) {
        if (!r.ok) throw new Error("读取书目失败（" + r.status + "），检查网络后重试。");
        return r.text();
      }).then(function (text) {
        var list;
        try { list = JSON.parse(text); } catch (e) { throw new Error("书目文件读出来不是完整 JSON，稍后重试。"); }
        return { list: Array.isArray(list) ? list : [], sha: sha };
      });
    });
  }

  /* ---------- 用 PDF 第一页做封面（失败就用文字封面） ---------- */
  function loadPdfJs() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    return new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
      s.onload = function () {
        if (window.pdfjsLib) {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc =
            "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
          resolve(window.pdfjsLib);
        } else reject(new Error("no pdfjs"));
      };
      s.onerror = reject;
      document.head.appendChild(s);
      setTimeout(function () { reject(new Error("timeout")); }, 9000);
    });
  }
  function coverAndPages(buf) {
    return loadPdfJs().then(function (pdfjs) {
      return pdfjs.getDocument({ data: buf.slice(0) }).promise.then(function (doc) {
        var pages = doc.numPages;
        return doc.getPage(1).then(function (page) {
          var vp = page.getViewport({ scale: 1 });
          var scale = 320 / vp.width;
          var view = page.getViewport({ scale: scale });
          var canvas = document.createElement("canvas");
          canvas.width = Math.round(view.width); canvas.height = Math.round(view.height);
          return page.render({ canvasContext: canvas.getContext("2d"), viewport: view }).promise.then(function () {
            /* WebP 封面约为 JPEG 一半体积，books.json 更小、以后每次保存都更快 */
            var out = canvas.toDataURL("image/webp", 0.75);
            if (out.indexOf("data:image/webp") !== 0) out = canvas.toDataURL("image/jpeg", 0.72);
            return { pages: pages, cover: out };
          });
        });
      });
    }).catch(function () { return { pages: 0, cover: "" }; });
  }

  /* ---------- EPUB 封面：解 zip 找 cover 图，找不到就用默认文字封面 ---------- */
  function loadJsZip() {
    if (window.JSZip) return Promise.resolve(window.JSZip);
    return new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = "https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js";
      s.onload = function () { window.JSZip ? resolve(window.JSZip) : reject(new Error("no jszip")); };
      s.onerror = reject;
      document.head.appendChild(s);
      setTimeout(function () { reject(new Error("timeout")); }, 9000);
    });
  }
  function epubCover(buf) {
    return loadJsZip().then(function (JSZip) {
      return JSZip.loadAsync(buf.slice(0)).then(function (zip) {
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
            var href = decodeURIComponent(pick.href.split("#")[0]);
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

  /* ---------- 上传 ---------- */
  $("upForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var token = tokenInput.value.trim();
    var file = $("upFile").files[0];
    var title = $("upTitle").value.trim();
    var author = $("upAuthor").value.trim();
    var cat = $("upCat").value;
    var desc = $("upDesc").value.trim();

    if (!token) return setStatus("先填 GitHub 令牌（上面有生成步骤）。", "err");
    if (!file) return setStatus("先选 PDF 或 EPUB 文件。", "err");
    if (!title || !author) return setStatus("书名和作者都要填。", "err");
    if (!$("upRights").checked) return setStatus("请先勾选确认：这本书是自编或公版、可以公开。", "err");
    if (file.size > MAX_MB * 1024 * 1024) return setStatus("文件超过 " + MAX_MB + " MB，先压缩一下再传。", "err");
    if (Z && Z.BOOKS.some(function (b) { return b.title === title; })) {
      return setStatus("站里已经有《" + title + "》了，不用重复传。", "err");
    }

    submitBtn.disabled = true;
    saveToken(token);
    setStatus("正在检查文件…", "");

    file.arrayBuffer().then(function (buf) {
      var head = new Uint8Array(buf.slice(0, 5));
      var magic = String.fromCharCode.apply(null, head);
      var isEpub = /\.epub$/i.test(file.name) || file.type === "application/epub+zip";
      if (isEpub) {
        if (magic.indexOf("PK") !== 0) throw new Error("这个 EPUB 文件读不了，换一个。");
      } else if (magic.indexOf("%PDF") !== 0) {
        throw new Error("只收 PDF 或 EPUB 文件，换一个。");
      }
      var fmt = isEpub ? "epub" : "pdf";
      var fmtLabel = isEpub ? "EPUB" : "PDF";

      /* 三件事并行：生成封面、上传文件、预拉书目（等下加书目直接用，省一次等待）。
         以前是串行排队，大文件光等封面和书目就好几秒。 */
      var stamp = Date.now().toString(36);
      var fname = "up-" + stamp + "." + fmt;
      var path = (isEpub ? "epub/" : "pdf/") + fname;
      var coverP = isEpub ? epubCover(buf) : coverAndPages(buf);
      var catalogueP = fetchBooks(token);
      catalogueP.catch(function () {});
      setStatus("正在上传 " + fmtLabel + " 到仓库（" + fmtSize(file.size) + "）… 0%，别关页面", "");
      var uploadP = bufToB64Fast(buf).then(function (b64) {
        return ghUpload(token, path,
          { message: "上传《" + title + "》" + fmtLabel, content: b64, branch: BRANCH },
          function (pct) {
            setStatus("正在上传 " + fmtLabel + " 到仓库（" + fmtSize(file.size) + "）… " + pct + "%，别关页面", "");
          });
      });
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
            year: new Date().getFullYear() + "年",
            lang: "中文",
            format: fmt,
            pages: isEpub ? "电子书" : (cp.pages ? cp.pages + "页" : "页数未知"),
            size: fmtSize(file.size),
            coverAlt: "《" + title + "》封面",
            color: "#33546d",
            desc: desc || ("《" + title + "》，" + author + "。" + (cat === "self" ? "编者自编并公开。" : "版权已过期的公版经典。")),
            source: cat === "self" ? "编者自编作品，由编者上传并授权在自由档案公开" : "公版书籍，由上传者确认版权已过期",
            readUrl: path,
            pdf: path,
            pdfName: title + "." + fmt,
            sourceUrl: "https://uhigihedud84-ai.github.io/ziyou-dangan/",
            sourceLabel: "自由档案",
            keywords: title + " " + author
          };
          if (cp.cover) entry.coverImg = cp.cover;
          setStatus(fmtLabel + " 传好了，正在把书加进书目…", "");
          return addToCatalogue(token, entry, 0, catalogueP).then(function () { return entry; });
      });
    }).then(function (entry) {
      markAdded(entry);
      invalidateCatalogue();
      if (Z) { Z.BOOKS.unshift(entry); Z.renderList(); }
      setStatus("上传成功！《" + entry.title + "》已加进书目，刷新首页立刻就能看到。", "ok");
      renderMyBooksLocal();
      $("upForm").reset();
      tokenInput.value = token;
    }).catch(function (err) {
      setStatus(err && err.message ? err.message : "上传失败，检查网络后重试。", "err");
    }).then(function () { submitBtn.disabled = false; });
  });

  function addToCatalogue(token, entry, attempt, pre) {
    return (pre || fetchBooks(token)).then(function (res) {
      var list = res.list, sha = res.sha;
      if (!list.some(function (b) { return b.id === entry.id; })) list.push(entry);
      var body = {
        message: "书目添加《" + entry.title + "》",
        /* 紧凑 JSON：不带缩进，书目文件更小、上传更快 */
        content: utf8ToB64(JSON.stringify(list)),
        branch: BRANCH
      };
      if (sha) body.sha = sha;
      return gh(token, "books.json", { method: "PUT", body: body }).then(function (put) {
        if (put.ok) { invalidateCatalogue(); return; }
        if ((put.status === 409 || put.status === 422) && attempt < 2) return addToCatalogue(token, entry, attempt + 1);
        throw new Error(ghErr(put, "更新书目") + "（文件已传到仓库，书目没加上，稍后再传一次即可）");
      });
    });
  }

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
      typeof b.pdf === "string" && /^(pdf|epub)\/up-[a-z0-9]+\.(pdf|epub)$/.test(b.pdf);
  }
  function renderMyBooks(list) {
    if (!myBooksEl) return;
    var mine = (Array.isArray(list) ? list : []).filter(isUploaded);
    if (!mine.length) {
      myBooksEl.innerHTML = '<p class="up-sub">还没有你上传的书。</p>';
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
  refreshMyBooks();
  $("navUpload").addEventListener("click", refreshMyBooks);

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
    var fileMetaP = (book && isUploaded(book)) ? gh(token, book.pdf) : null;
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
        return gh(token, "books.json", {
          method: "PUT",
          body: { message: "删除《" + entry.title + "》书目", content: utf8ToB64(JSON.stringify(rest)), sha: res.sha, branch: BRANCH }
        }).then(function (put) {
          if (put.ok) { catalogueDone = true; invalidateCatalogue(); return put; }
          if ((put.status === 409 || put.status === 422) && attempt < 2) return removeFromCatalogue(attempt + 1);
          throw new Error(ghErr(put, "删除书目"));
        });
      });
    }
    removeFromCatalogue(0).then(function () {
      /* 书目已删（页面上已消失），再删文件（sha 已并行预取） */
      return (fileMetaP || gh(token, entry.pdf)).then(function (res) {
        if (res.status === 404) return { ok: true, gone: true };
        if (!res.ok || !res.data || !res.data.sha) throw new Error(ghErr(res, "查找文件"));
        return gh(token, entry.pdf, {
          method: "DELETE",
          body: { message: "删除《" + entry.title + "》文件", sha: res.data.sha, branch: BRANCH }
        });
      });
    }).then(function (del) {
      if (!del.ok) throw new Error(ghErr(del, "删除文件") + "（书目已删，网站上看不到了，文件还留在仓库里，再点一次删除可继续删文件）");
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
      return gh(token, "books.json", {
        method: "PUT",
        body: { message: "《" + entry.title + "》换封面", content: utf8ToB64(JSON.stringify(list)), sha: res.sha, branch: BRANCH }
      }).then(function (put) {
        if (put.ok) { invalidateCatalogue(); return entry; }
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

  /* 详情页：你上传的书才显示删除按钮 */
  function addDetailDelete() {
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
  new MutationObserver(addDetailDelete).observe(detailView, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
  window.addEventListener("hashchange", function () { setTimeout(addDetailDelete, 50); });

})();
