/* 自由档案 AI 小助手（前端）
- 首页右下角 52px 圆按钮，点开聊天面板：推荐书/找书/客服答疑
- 详情页「问AI这本书讲什么」；传书页介绍框旁「AI写介绍」
- 只从站内 books.json 书目里挑书，候选书发给 Supabase Edge Function，
智谱 key 在后端 secret 里，前端没有 key。登录后可用。
部署：在 index.html 里 upload.js 后面加 <script src="ai.js?v=版本号" defer></script> */
(function () {
"use strict";
var SUPA_URL = "https://wetfwagruuepgbtiwgjl.supabase.co";
var SUPA_KEY = "sb_publishable_kxvhfKigEVbQZ01Ztbv08A_P4oKdZxv";
var FN_URL = SUPA_URL + "/functions/v1/ziyou-ai";
var ICON = "data:image/webp;base64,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";
var CAT_LABEL = { self: "本站自编", pub: "公版经典"};

/* ---------- 书目匹配（纯逻辑，可单测） ---------- */
function norm(s) {
return String(s || "").toLowerCase()
.replace(/[\s　《》〈〉「」『』\[\]()（）·・.,，。:：;；!！?？'"“”‘’\-—_~～\/\\|]/g, "");
}
var STOP = ["推荐", "一本", "有没有", "有没", "的书", "书籍", "图书", "小说", "想看", "看看",
"找找", "找一下", "帮我", "请问", "什么", "哪些", "哪本", "作者", "写的", "关于", "讲什么",
"介绍", "一下", "给我", "来一本", "几本", "书", "的", "了", "吗", "呢", "啊", "吧"];
function queryTerms(q) {
var t = norm(q);
STOP.forEach(function (w) { t = t.split(w).join(" ");});
var terms = t.split(/\s+/).filter(function (x) { return x.length >= 2;});
if (!terms.length && norm(q).length >= 2) terms = [norm(q)];
return terms;
}
function scoreBook(book, terms, rawNorm) {
var title = norm(book.title), author = norm(book.author);
var hay = title + " " + author + " " + norm(book.keywords || "") + " " +
norm(CAT_LABEL[book.cat] || "") + " " + norm(book.desc || "");
var score = 0;
if (rawNorm && title && rawNorm.indexOf(title) >= 0) score += 100;
if (rawNorm && author && author.length >= 2 && rawNorm.indexOf(author) >= 0) score += 80;
terms.forEach(function (term) {
if (title.indexOf(term) >= 0) score += 30 + term.length * 2;
else if (author.indexOf(term) >= 0) score += 25 + term.length * 2;
else if (hay.indexOf(term) >= 0) score += 8;
// 中文逐字兜底：词没整段命中时，按二字片段给分
if (term.length > 2 && title.indexOf(term) < 0 && author.indexOf(term) < 0) {
for (var i = 0; i + 2 <= term.length; i++) {
var pair = term.slice(i, i + 2);
if (title.indexOf(pair) >= 0) score += 4;
else if (hay.indexOf(pair) >= 0) score += 1;
}
}
});
return score;
}
function matchBooks(books, query, limit) {
var terms = queryTerms(query), rawNorm = norm(query);
return (books || [])
.map(function (b) { return { b: b, s: scoreBook(b, terms, rawNorm)};})
.filter(function (x) { return x.s > 0;})
.sort(function (a, b2) { return b2.s - a.s;})
.slice(0, limit || 12)
.map(function (x) { return x.b;});
}
function slim(b) {
return {
id: b.id, title: b.title, author: b.author || "",
cat: CAT_LABEL[b.cat] || b.cat || "",
desc: String(b.desc || "").slice(0, 220)
};
}
/* 站内详情没有 hashchange 路由，只改 #书id 不会跳；
   必须调 index.html 暴露的 window.__ziyou.openBook(id) */
function openBookCard(id, win) {
if (win.__ziyou && typeof win.__ziyou.openBook === "function") {
win.__ziyou.openBook(id);
return true;
}
win.location.hash = "#" + id;
return false;
}
if (typeof module!== "undefined" && module.exports) {
module.exports = { norm: norm, queryTerms: queryTerms, scoreBook: scoreBook, matchBooks: matchBooks, slim: slim, openBookCard: openBookCard};
return;
}

/* ---------- 浏览器部分 ---------- */
function session() {
try {
var s = JSON.parse(localStorage.getItem("ziyou_auth_v1") || "null");
return s && s.access_token? s: null;
} catch (e) { return null;}
}
function esc(s) {
return String(s == null? "": s).replace(/[&<>"]/g, function (c) {
return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"}[c];
});
}

var catalog = null, catalogP = null;
function loadCatalog() {
if (catalog) return Promise.resolve(catalog);
if (catalogP) return catalogP;
catalogP = fetch("books.json").then(function (r) { return r.json();})
.then(function (list) {
catalog = (Array.isArray(list)? list: []).filter(function (b) { return b && b.id && b.title;});
return catalog;
}).catch(function () { catalogP = null; return [];});
return catalogP;
}

function callAI(payload) {
var s = session();
if (!s) return Promise.reject({ message: "登录后才能用 AI 小助手，先点右上角登录。"});
return fetch(FN_URL, {
method: "POST",
headers: {
"apikey": SUPA_KEY,
"Authorization": "Bearer " + s.access_token,
"Content-Type": "application/json"
},
body: JSON.stringify(payload)
}).then(function (r) {
return r.json().catch(function () { return {};}).then(function (data) {
if (!r.ok ||!data.ok) {
throw { message: data.message || "AI 暂时没回应，稍后再试。", status: r.status};
}
return data.reply;
});
}, function () { throw { message: "网络不通，检查一下再问。"};});
}

/* ---------- 样式与面板 ---------- */
var css = document.createElement("style");
css.textContent =
"#zaiBtn{position:fixed;right:16px;bottom:22px;width:52px;height:52px;border-radius:50%;" +
"border:2px solid rgba(255,210,90,.85);padding:0;cursor:pointer;z-index:9998;overflow:hidden;" +
"box-shadow:0 6px 18px rgba(0,0,0,.45);background:#0d1426}" +
"#zaiBtn img{width:100%;height:100%;display:block;border-radius:50%}" +
"#zaiPanel{position:fixed;right:12px;bottom:86px;width:min(380px,calc(100vw - 24px));" +
"height:min(560px,calc(100dvh - 110px));z-index:9999;display:flex;flex-direction:column;" +
"background:var(--bg,#101827);color:var(--ink,#e8eef7);border:1px solid var(--line,#2a3a55);" +
"border-radius:16px;box-shadow:0 12px 40px rgba(0,0,0,.5);overflow:hidden}" +
"#zaiPanel[hidden]{display:none}" +
".zai-head{display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid var(--line,#2a3a55);font-weight:700}" +
".zai-head img{width:28px;height:28px;border-radius:50%}" +
".zai-head button{margin-left:auto;background:none;border:none;color:inherit;font-size:20px;cursor:pointer}" +
"#zaiMsgs{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:10px}" +
".zai-msg{max-width:88%;padding:9px 12px;border-radius:14px;line-height:1.55;font-size:14.5px;white-space:pre-wrap;word-break:break-word}" +
".zai-me{align-self:flex-end;background:#1e6fb8;color:#fff;border-bottom-right-radius:4px}" +
".zai-ai{align-self:flex-start;background:rgba(127,160,200,.16);border-bottom-left-radius:4px}" +
".zai-ai a{color:#5ec8e6;font-weight:600;text-decoration:none}" +
".zai-cards{display:flex;flex-direction:column;gap:6px;margin-top:8px}" +
".zai-card{display:block;padding:8px 10px;border:1px solid var(--line,#2a3a55);border-radius:10px;color:inherit;text-decoration:none;font-size:13.5px}" +
".zai-card b{display:block;font-size:14.5px}" +
".zai-chips{display:flex;gap:6px;flex-wrap:wrap;padding:0 12px 8px}" +
".zai-chips button{border:1px solid var(--line,#2a3a55);background:none;color:inherit;border-radius:999px;padding:5px 11px;font-size:13px;cursor:pointer}" +
".zai-foot{display:flex;gap:8px;padding:10px;border-top:1px solid var(--line,#2a3a55)}" +
".zai-foot input{flex:1;min-width:0;padding:10px 12px;border-radius:10px;border:1px solid var(--line,#2a3a55);background:var(--bg,#101827);color:inherit;font-size:15px}" +
".zai-foot button{padding:10px 16px;border:none;border-radius:10px;background:#1e6fb8;color:#fff;font-size:15px;cursor:pointer}" +
".zai-foot button:disabled{opacity:.55}" +
".zai-inline-btn{margin-left:8px;padding:3px 10px;border-radius:999px;border:1px solid #1e6fb8;" +
"background:none;color:#5ec8e6;font-size:12.5px;cursor:pointer;vertical-align:middle}";
document.head.appendChild(css);

var btn = document.createElement("button");
btn.id = "zaiBtn"; btn.type = "button"; btn.title = "AI 小助手";
btn.setAttribute("aria-label", "AI 小助手");
btn.innerHTML = '<img alt="AI" src="' + ICON + '">';
document.body.appendChild(btn);

var panel = document.createElement("div");
panel.id = "zaiPanel"; panel.hidden = true;
panel.innerHTML =
'<div class="zai-head"><img alt="" src="' + ICON + '">AI 小助手' +
'<button type="button" id="zaiClose" aria-label="关闭">×</button></div>' +
'<div id="zaiMsgs"></div>' +
'<div class="zai-chips">' +
'<button type="button" data-q="推荐一本好看的小说">推荐一本小说</button>' +
'<button type="button" data-q="中国近代史有什么书">近代史的书</button>' +
'<button type="button" data-q="每天能下载几本书？">下载限额</button></div>' +
'<form class="zai-foot" id="zaiForm"><input id="zaiInput" maxlength="300" ' +
'placeholder="想看什么书，直接问我" autocomplete="off">' +
'<button type="submit" id="zaiSend">发送</button></form>';
document.body.appendChild(panel);

var msgs = panel.querySelector("#zaiMsgs");
var input = panel.querySelector("#zaiInput");
var sendBtn = panel.querySelector("#zaiSend");
var greeted = false, busy = false;

function addMsg(text, mine, cards) {
var div = document.createElement("div");
div.className = "zai-msg " + (mine? "zai-me": "zai-ai");
div.textContent = text;
if (cards && cards.length) {
var wrap = document.createElement("div");
wrap.className = "zai-cards";
cards.forEach(function (b) {
var a = document.createElement("a");
a.className = "zai-card"; a.href = "#" + b.id;
a.innerHTML = "<b>《" + esc(b.title) + "》</b>" + esc(b.author || "") +
(b.cat? " · " + esc(CAT_LABEL[b.cat] || b.cat): "");
a.addEventListener("click", function (e) {
e.preventDefault();
panel.hidden = true;
var opened = openBookCard(b.id, window);
if (opened) {
// 书刚加进站、首页书目还没合并时 openBook 找不到书会静默不动；
// 详情没打开就带 #书id 刷新，走初始化路由进详情
setTimeout(function () {
var dv = document.getElementById("detailView");
if (!dv || dv.hidden) { location.hash = "#" + b.id; location.reload();}
}, 80);
}
});
wrap.appendChild(a);
});
div.appendChild(wrap);
}
msgs.appendChild(div);
msgs.scrollTop = msgs.scrollHeight;
return div;
}
function openPanel(prefill) {
panel.hidden = false;
if (!greeted) {
greeted = true;
addMsg(session()
? "你好，我是自由档案的 AI 小助手。想看什么书、找哪位作者的书，或者问网站怎么用，都可以直接问我。"
: "你好，我是自由档案的 AI 小助手。登录后就能让我帮你找书、推荐书。");
}
if (prefill) input.value = prefill;
setTimeout(function () { input.focus();}, 50);
}
btn.addEventListener("click", function () {
if (panel.hidden) openPanel(); else panel.hidden = true;
});
panel.querySelector("#zaiClose").addEventListener("click", function () { panel.hidden = true;});
panel.querySelectorAll(".zai-chips button").forEach(function (c) {
c.addEventListener("click", function () { ask(c.getAttribute("data-q"));});
});
panel.querySelector("#zaiForm").addEventListener("submit", function (e) {
e.preventDefault();
var q = input.value.trim();
if (q) { input.value = ""; ask(q);}
});

function ask(q, aboutBook) {
if (busy) return;
openPanel();
addMsg(q, true);
if (!session()) { addMsg("登录后才能用 AI 小助手，先点右上角登录。"); return;}
busy = true; sendBtn.disabled = true;
var wait = addMsg("正在想…");
loadCatalog().then(function (books) {
var payload, cards = [];
if (aboutBook) {
payload = { mode: "about", message: q, book: slim(aboutBook)};
} else {
cards = matchBooks(books, q, 12);
payload = { mode: "chat", message: q, books: cards.map(slim)};
}
return callAI(payload).then(function (reply) {
wait.remove();
// 只把 AI 真提到的书做成卡片，最多5本；没提到的不硬塞
var mentioned = cards.filter(function (b) {
return reply.indexOf(b.title) >= 0;
}).slice(0, 5);
addMsg(reply, false, mentioned);
});
}).catch(function (err) {
wait.remove();
addMsg((err && err.message) || "AI 暂时没回应，稍后再试。");
}).then(function () { busy = false; sendBtn.disabled = false;});
}
window.__ziyouAI = { ask: ask, open: openPanel};

/* ---------- 详情页「问AI这本书讲什么」 ---------- */
function injectDetailBtn() {
var actions = document.querySelector("#detailView.d-actions");
if (!actions || actions.querySelector(".zai-about-btn")) return;
var id = decodeURIComponent((location.hash || "").replace(/^#/, ""));
if (!id) return;
var b = document.createElement("button");
b.type = "button"; b.className = "big-btn zai-about-btn";
b.textContent = "问 AI 这本书讲什么";
b.addEventListener("click", function () {
loadCatalog().then(function (books) {
var book = books.filter(function (x) { return x.id === id;})[0];
if (!book) {
var t = document.querySelector("#detailView.d-title");
var a = document.querySelector("#detailView.d-author");
book = { id: id, title: t? t.textContent.trim(): "", author: a? a.textContent.trim(): "", desc: ""};
}
ask("《" + book.title + "》讲什么？", book);
});
});
actions.appendChild(b);
}

/* ---------- 传书页「AI写介绍」 ---------- */
function decodeHead(file) {
return file.slice(0, 256 * 1024).arrayBuffer().then(function (buf) {
var u = new Uint8Array(buf);
if (u.length >= 3 && u[0] === 0xEF && u[1] === 0xBB && u[2] === 0xBF)
return new TextDecoder("utf-8").decode(u.subarray(3));
if (u.length >= 2 && u[0] === 0xFF && u[1] === 0xFE) return new TextDecoder("utf-16le").decode(u);
if (u.length >= 2 && u[0] === 0xFE && u[1] === 0xFF) return new TextDecoder("utf-16be").decode(u);
try { return new TextDecoder("utf-8", { fatal: true}).decode(u);}
catch (e) { return new TextDecoder("gbk").decode(u);}
});
}
function extractExcerpt(file) {
var ext = (file.name.toLowerCase().match(/\.(pdf|epub|txt|docx|mobi)$/) || [])[1] || "";
if (ext === "txt") return decodeHead(file);
if ((ext === "epub" || ext === "docx") && window.__ziyouLoadJSZip) {
return window.__ziyouLoadJSZip().then(function (JSZip) { return JSZip.loadAsync(file);})
.then(function (zip) {
var names = Object.keys(zip.files).filter(function (n) {
return ext === "docx"? n === "word/document.xml"
: /\.(x?html?|xml)$/i.test(n) &&!/toc|nav|cover/i.test(n);
}).sort().slice(0, 6);
return Promise.all(names.map(function (n) {
return zip.file(n).async("string").catch(function () { return "";});
})).then(function (parts) {
return parts.join("\n").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
});
});
}
if (ext === "pdf" && window.pdfjsLib) {
return file.arrayBuffer().then(function (buf) {
return window.pdfjsLib.getDocument({ data: buf}).promise;
}).then(function (doc) {
var pages = [], chain = Promise.resolve();
for (var p = 1; p <= Math.min(5, doc.numPages); p++) {
(function (pn) {
chain = chain.then(function () {
return doc.getPage(pn).then(function (page) { return page.getTextContent();})
.then(function (tc) {
pages.push(tc.items.map(function (it) { return it.str;}).join(" "));
}).catch(function () {});
});
})(p);
}
return chain.then(function () { return pages.join("\n");});
});
}
return Promise.resolve(""); // MOBI 等抽不到文字：AI 只凭书名作者概括，提示里已约束不编造
}
function injectIntroBtn(descId, fileId, titleId, authorId) {
var desc = document.getElementById(descId);
if (!desc || desc.dataset.zaiBtn) return;
var label = document.querySelector('label[for="' + descId + '"]');
if (!label) return;
desc.dataset.zaiBtn = "1";
var b = document.createElement("button");
b.type = "button"; b.className = "zai-inline-btn"; b.textContent = "AI 写介绍";
label.appendChild(b);
b.addEventListener("click", function (e) {
e.preventDefault();
if (desc.value.trim()) { b.textContent = "已有介绍，不覆盖"; setTimeout(function () { b.textContent = "AI 写介绍";}, 2000); return;}
if (!session()) { b.textContent = "先登录"; setTimeout(function () { b.textContent = "AI 写介绍";}, 2000); return;}
var titleEl = document.getElementById(titleId);
var authorEl = document.getElementById(authorId);
var fileEl = document.getElementById(fileId);
var file = fileEl && fileEl.files && fileEl.files[0];
b.disabled = true; b.textContent = "AI 正在写…";
extractExcerpt(file || { name: "", slice: function () { return new Blob([]);}})
.catch(function () { return "";})
.then(function (excerpt) {
return callAI({
mode: "intro",
title: titleEl? titleEl.value.trim(): "",
author: authorEl? authorEl.value.trim(): "",
excerpt: String(excerpt || "").slice(0, 6000)
});
})
.then(function (reply) {
if (!desc.value.trim()) { // 写好直接补进介绍位置，不用多走审核一步（用户定版）
desc.value = reply.slice(0, 500);
desc.dispatchEvent(new Event("input", { bubbles: true}));
}
b.textContent = "写好了";
})
.catch(function (err) { b.textContent = (err && err.message) || "没写成，再试一次";})
.then(function () {
b.disabled = false;
setTimeout(function () { b.textContent = "AI 写介绍";}, 3000);
});
});
}
function injectAll() {
injectDetailBtn();
injectIntroBtn("upDesc", "upFile", "upTitle", "upAuthor");
injectIntroBtn("pubUpDesc", "pubUpFile", "pubUpTitle", "pubUpAuthor");
}
new MutationObserver(function () { injectAll();})
.observe(document.body, { childList: true, subtree: true});
injectAll();
loadCatalog(); // 预拉书目，第一次问不用等
})();
