// grok-share groklist: 悬浮快捷菜单 / 换车 / 返回选车 / 返回首页 / 主题切换 / 导出对话。
//
// 本文件随镜像出厂为默认版本，网关在 /__grok/groklist.js 提供它，并注入到
// 每个 grok.com 页面的 <head>。docker-compose 可以通过 bind mount 把宿主机的
// groklist.js 覆盖到镜像里的 web/js/groklist.js —— 客户可以热改本文件来调整
// 菜单项、文案、配色、导出格式等，不需要重新打镜像（改完刷新页面即可生效，
// 该脚本为 no-cache 下发）。
//
// 本文件不依赖 enhance.js，enhance.js 也不依赖本文件，加载顺序无所谓。
// 跨文件接口：
//   - 本文件挂 window.downloadConversation(format, options)，format 为 "md" | "pdf"，
//     返回 Promise<boolean>。其他脚本（例如账号失效时自动导出）可以直接调用。
//   - 菜单根节点带 data-grok-share-ui 属性，enhance.js 的隐藏规则会跳过它。
//
// 导出依赖的第三方库（markdown-it / html2canvas / jsPDF）放在
// /__grok/vendor/ 下，只有用户真正导出 PDF 时才按需加载。

(function () {
  "use strict";
  if (window.__grokListLoaded) return;
  window.__grokListLoaded = true;

  // ==================== 可配置项（客户主要改这里） ====================
  var CONFIG = {
    // 高级导出：点"导出对话"弹框让用户选 Markdown / PDF；关掉则直接下载 Markdown。
    advancedExport: true,
    menuTitle: "快捷菜单",
    menuSubtitle: "换车 / 导出 / 主题",
    // 每个菜单项的开关。
    items: {
      switchCar: true,
      selectCar: true,
      home: true,
      exportConversation: true,
      theme: true
    },
    switchNextAPI: "/auth/accounts/switch-next",
    clearAccountAPI: "/auth/accounts/clear",
    afterSwitchURL: "/",
    selectCarURL: "/__grok/car-select",
    loginURL: "/__grok/login",
    vendorBase: "/__grok/vendor/",
    exportFilenamePrefix: "grok-export-",
    userLabel: "用户",
    assistantLabel: "Grok"
  };

  // 注入脚本的 CSP nonce：grok.com 的 CSP 带 'strict-dynamic'，按需加载 vendor
  // 脚本时顺手带上 nonce，兼容不支持 strict-dynamic 的浏览器。
  var SCRIPT_NONCE = (function () {
    try {
      var cur = document.currentScript;
      if (cur && (cur.nonce || cur.getAttribute("nonce"))) return cur.nonce || cur.getAttribute("nonce");
      var any = document.querySelector("script[nonce]");
      if (any) return any.nonce || any.getAttribute("nonce") || "";
    } catch (e) {}
    return "";
  })();

  // ==================== 用户首页（用户中心）地址 ====================
  // "返回首页"按钮的目标 URL。优先级：
  //   1. URL 参数 ?shareUrl=https://...   ← 用户中心给链接里带上
  //   2. document.referrer 的 origin     ← 来自用户中心的跳转
  //   3. localStorage 缓存               ← 之前两步成功过就一直用
  // 任何来源都必须是 http/https 协议（防 javascript:、data: 之类的注入）。
  // 必须在 IIFE 顶部立刻执行 —— SPA 启动后可能 replaceState 掉 query string。
  var HOME_URL_KEY = "gateway_home_url";

  function isSafeURL(u) {
    return typeof u === "string" && /^https?:\/\//i.test(u);
  }

  (function captureHomeOnLoad() {
    try {
      var param = new URLSearchParams(window.location.search).get("shareUrl");
      if (isSafeURL(param)) {
        localStorage.setItem(HOME_URL_KEY, param);
        return;
      }
    } catch (e) {}
    try {
      var cached = localStorage.getItem(HOME_URL_KEY);
      if (cached && isSafeURL(cached)) return;
      if (!document.referrer) return;
      var r = new URL(document.referrer);
      if (r.origin === window.location.origin) return;
      if (r.protocol !== "http:" && r.protocol !== "https:") return;
      localStorage.setItem(HOME_URL_KEY, r.origin);
    } catch (e) {}
  })();

  function getHomeURL() {
    try {
      var v = localStorage.getItem(HOME_URL_KEY);
      if (isSafeURL(v)) return v;
    } catch (e) {}
    return null;
  }

  function backToHome() {
    var url = getHomeURL();
    if (!url) {
      toast("未识别到首页地址，请从用户中心重新进入", 3500);
      return;
    }
    window.location.href = url;
  }

  // ==================== 小工具：提示 / 遮罩 / 弹框 ====================
  var UI_ATTR = "data-grok-share-ui";

  function isDarkPage() {
    return document.documentElement.classList.contains("dark");
  }

  function mountUI(el) {
    el.setAttribute(UI_ATTR, "");
    (document.body || document.documentElement).appendChild(el);
    return el;
  }

  function toast(message, time) {
    var el = document.createElement("div");
    el.className = "__gl_toast";
    el.textContent = String(message == null ? "" : message);
    mountUI(el);
    setTimeout(function () { el.remove(); }, typeof time === "number" ? time : 2500);
  }

  function showLoading(text) {
    var shade = document.createElement("div");
    shade.className = "__gl_shade";
    var panel = document.createElement("div");
    panel.className = "__gl_loading";
    panel.innerHTML = '<span class="__gl_spinner"></span><span class="__gl_loading_text"></span>';
    panel.querySelector(".__gl_loading_text").textContent = text || "处理中...";
    shade.appendChild(panel);
    mountUI(shade);
    return {
      setText: function (t) { panel.querySelector(".__gl_loading_text").textContent = t; },
      close: function () { shade.remove(); }
    };
  }

  var activeDialog = null;

  function closeDialog() {
    if (activeDialog) {
      activeDialog.remove();
      activeDialog = null;
    }
  }

  function openDialog(buildBody) {
    closeDialog();
    var shade = document.createElement("div");
    shade.className = "__gl_shade";
    var panel = document.createElement("div");
    panel.className = "__gl_dialog";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    var closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "__gl_dialog_close";
    closeBtn.setAttribute("aria-label", "关闭");
    closeBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>';
    closeBtn.addEventListener("click", closeDialog);
    panel.appendChild(closeBtn);
    buildBody(panel);
    shade.appendChild(panel);
    shade.addEventListener("click", function (e) {
      if (e.target === shade) closeDialog();
    });
    activeDialog = shade;
    mountUI(shade);
  }

  // ==================== 网关请求：换车 / 返回选车 ====================
  function postGateway(url) {
    return fetch(url, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (payload) {
        if (!res.ok || (payload && typeof payload.code === "number" && payload.code !== 200)) {
          var err = new Error((payload && payload.msg) || "请求失败");
          err.status = res.status;
          throw err;
        }
        return payload || {};
      });
    });
  }

  function handleGatewayError(err, fallback) {
    if (err && err.status === 401) {
      window.location.href = CONFIG.loginURL;
      return;
    }
    toast((err && err.message) || fallback, 3000);
  }

  function switchCar() {
    var loading = showLoading("正在换车...");
    postGateway(CONFIG.switchNextAPI)
      .then(function () {
        loading.setText("已换车，正在进入...");
        window.location.href = CONFIG.afterSwitchURL;
      })
      .catch(function (err) {
        loading.close();
        handleGatewayError(err, "换车失败");
      });
  }

  function backToSelect() {
    var loading = showLoading("正在返回选车...");
    postGateway(CONFIG.clearAccountAPI)
      .then(function () {
        window.location.href = CONFIG.selectCarURL;
      })
      .catch(function (err) {
        loading.close();
        handleGatewayError(err, "返回选车失败");
      });
  }

  // ==================== 主题切换 ====================
  // grok.com 用 next-themes（storageKey "theme"，class 挂在 <html> 上）。原生的
  // 主题入口在设置里，而设置入口被 enhance.js 隐藏、/settings 也被重定向，
  // 所以在菜单里补一个。写 localStorage 后再派发一个 storage 事件，让 next-themes
  // 的 React 状态同步更新；同时直接改 class，保证即时生效。
  var THEME_KEY = "theme";

  function toggleTheme() {
    var next = isDarkPage() ? "light" : "dark";
    var old = null;
    try {
      old = localStorage.getItem(THEME_KEY);
      localStorage.setItem(THEME_KEY, next);
    } catch (e) {}
    var root = document.documentElement;
    root.classList.remove("light", "dark");
    root.classList.add(next);
    root.style.colorScheme = next;
    if (root.hasAttribute("data-desktop-ui")) root.setAttribute("data-desktop-ui", next);
    try {
      window.dispatchEvent(new StorageEvent("storage", {
        key: THEME_KEY,
        oldValue: old,
        newValue: next,
        storageArea: window.localStorage
      }));
    } catch (e) {}
    toast(next === "light" ? "已切换到浅色主题" : "已切换到深色主题", 1600);
    refreshThemeItem();
  }

  // ==================== 对话导出 ====================
  function getConversationID() {
    var m = /^\/(?:c|chat)\/([^/?#]+)/.exec(window.location.pathname || "");
    if (!m) return "";
    try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
  }

  function pad2(n) { return String(n).padStart(2, "0"); }

  function formatTime(date, forFilename) {
    var d = date instanceof Date ? date : new Date(date);
    if (isNaN(d.getTime())) return "";
    var day = d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
    var sep = forFilename ? "-" : ":";
    return day + (forFilename ? "_" : " ") + pad2(d.getHours()) + sep + pad2(d.getMinutes()) + sep + pad2(d.getSeconds());
  }

  function fetchJSON(url, init) {
    return fetch(url, Object.assign({ credentials: "same-origin" }, init || {})).then(function (res) {
      if (!res.ok) {
        var err = new Error("HTTP " + res.status);
        err.status = res.status;
        throw err;
      }
      return res.json();
    });
  }

  function conversationAPI(convID, suffix) {
    return "/rest/app-chat/conversations/" + encodeURIComponent(convID) + (suffix || "");
  }

  function fetchTitle(convID) {
    return fetchJSON(conversationAPI(convID))
      .then(function (payload) {
        var conv = payload && (payload.conversation || payload);
        var t = conv && typeof conv.title === "string" ? conv.title.trim() : "";
        return t || titleFromDocument();
      })
      .catch(titleFromDocument);
  }

  function titleFromDocument() {
    var t = String(document.title || "").replace(/\s*[-|·]\s*Grok\s*$/i, "").trim();
    return t && !/^grok$/i.test(t) ? t : "Grok 对话";
  }

  function isHumanSender(sender) {
    var s = String(sender || "").toLowerCase();
    return s === "human" || s === "user";
  }

  // 对话是一棵树（编辑/重新生成会分叉）。导出时取"最新的那条分支"：
  // 找 createTime 最新的叶子，沿 parentResponseId 往上走到根。
  // 没有父子信息（例如本地记录不完整）时退化为按时间排序的全部消息。
  function pickBranch(responses, nodes) {
    var byID = {};
    var parentOf = {};
    var order = {};
    (nodes || []).forEach(function (n, i) {
      if (!n || !n.responseId) return;
      order[n.responseId] = i;
      if (n.parentResponseId) parentOf[n.responseId] = n.parentResponseId;
    });
    responses.forEach(function (r, i) {
      if (!r || !r.responseId) return;
      byID[r.responseId] = r;
      if (order[r.responseId] == null) order[r.responseId] = 100000 + i;
      if (r.parentResponseId) parentOf[r.responseId] = r.parentResponseId;
    });
    var hasChild = {};
    Object.keys(parentOf).forEach(function (id) {
      if (byID[parentOf[id]]) hasChild[parentOf[id]] = true;
    });
    function ts(r) {
      var t = Date.parse(r && r.createTime);
      return isNaN(t) ? 0 : t;
    }
    var leaf = null;
    Object.keys(byID).forEach(function (id) {
      if (hasChild[id]) return;
      var r = byID[id];
      if (!leaf || ts(r) > ts(leaf) || (ts(r) === ts(leaf) && order[id] > order[leaf.responseId])) leaf = r;
    });
    var chain = [];
    var seen = {};
    var cur = leaf;
    while (cur && !seen[cur.responseId]) {
      seen[cur.responseId] = true;
      chain.push(cur);
      cur = byID[parentOf[cur.responseId]];
    }
    chain.reverse();
    if (chain.length >= 2 || Object.keys(byID).length <= 1) return chain;
    return Object.keys(byID).map(function (id) { return byID[id]; }).sort(function (a, b) {
      return ts(a) - ts(b) || order[a.responseId] - order[b.responseId];
    });
  }

  // grok 的回复里夹着 <grok:render ...> 之类的内部标签（引用卡片等），导出前去掉。
  function cleanMessage(text) {
    return String(text || "")
      .replace(/<grok:render\b[\s\S]*?<\/grok:render>/gi, "")
      .replace(/<\/?grok:[^>]*>/gi, "")
      .replace(/<\/?xai:[^>]*>/gi, "")
      .trim();
  }

  function imageURL(path, sameOrigin) {
    var p = String(path || "").trim();
    if (!p) return "";
    if (/^https?:\/\//i.test(p)) {
      if (sameOrigin) return p.replace(/^https?:\/\/assets\.grok\.com\//i, "/__grok_assets/");
      return p;
    }
    p = p.replace(/^\/+/, "");
    return sameOrigin ? "/__grok_assets/" + p : "https://assets.grok.com/" + p;
  }

  function messageMarkdown(r, sameOriginImages) {
    var body = cleanMessage(r.message);
    var images = Array.isArray(r.generatedImageUrls) ? r.generatedImageUrls : [];
    images.forEach(function (u, i) {
      var src = imageURL(u, sameOriginImages);
      if (src) body += (body ? "\n\n" : "") + "![image-" + (i + 1) + "](" + src + ")";
    });
    return body;
  }

  function roleHeading(r) {
    var human = isHumanSender(r.sender);
    var label = human ? CONFIG.userLabel : CONFIG.assistantLabel;
    var extra = [];
    if (!human && r.model) extra.push(String(r.model));
    var t = r.createTime ? formatTime(r.createTime, false) : "";
    if (t) extra.push(t);
    return label + (extra.length ? " · " + extra.join(" · ") : "");
  }

  function buildMarkdown(title, messages) {
    var lines = ["# " + title, "", "> 导出时间：" + formatTime(new Date(), false), ""];
    messages.forEach(function (r) {
      lines.push("---", "", "### " + roleHeading(r), "", messageMarkdown(r, false) || "_（空）_", "");
    });
    return lines.join("\n");
  }

  function getConversationContent(convID) {
    return fetchJSON(conversationAPI(convID, "/response-node") + "?includeThreads=true").then(function (nodePayload) {
      var nodes = (nodePayload && nodePayload.responseNodes) || [];
      var ids = [];
      var seen = {};
      nodes.forEach(function (n) {
        if (n && n.responseId && !seen[n.responseId]) {
          seen[n.responseId] = true;
          ids.push(n.responseId);
        }
      });
      if (!ids.length) throw new Error("对话内容为空");
      return Promise.all([
        fetchJSON(conversationAPI(convID, "/load-responses"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ responseIds: ids })
        }),
        fetchTitle(convID)
      ]).then(function (results) {
        var responses = (results[0] && results[0].responses) || [];
        var messages = pickBranch(responses, nodes);
        if (!messages.length) throw new Error("对话内容为空");
        var title = results[1];
        return { id: convID, title: title, messages: messages, content: buildMarkdown(title, messages) };
      });
    });
  }

  function sanitizeFilename(s) {
    return String(s || "grok").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").replace(/\s+/g, "_").slice(0, 80) || "grok";
  }

  function downloadBlob(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  // ---------- vendor 库按需加载 ----------
  var scriptPromises = {};

  function loadScript(file, globalName) {
    if (window[globalName]) return Promise.resolve();
    if (scriptPromises[file]) return scriptPromises[file];
    scriptPromises[file] = new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = CONFIG.vendorBase + file;
      s.async = true;
      if (SCRIPT_NONCE) s.nonce = SCRIPT_NONCE;
      s.onload = function () {
        if (window[globalName]) resolve();
        else reject(new Error(file + " 加载后未找到 " + globalName));
      };
      s.onerror = function () { reject(new Error("加载 " + file + " 失败")); };
      (document.head || document.documentElement).appendChild(s);
    }).catch(function (err) {
      delete scriptPromises[file];
      throw err;
    });
    return scriptPromises[file];
  }

  function loadPdfLibs() {
    return Promise.all([
      loadScript("markdown-it.min.js", "markdownit"),
      loadScript("html2canvas.min.js", "html2canvas"),
      loadScript("jspdf.umd.min.js", "jspdf")
    ]);
  }

  function escapeHTML(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  var PDF_CSS = [
    ".__gl_pdf{position:absolute;left:-10000px;top:0;width:794px;background:#fff;color:#1f2328;",
    "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;font-size:14px;line-height:1.75;}",
    ".__gl_pdf *{box-sizing:border-box;}",
    ".__gl_pdf_block{padding:12px 40px;background:#fff;}",
    ".__gl_pdf_head{padding:40px 40px 20px;text-align:center;border-bottom:2px solid #e5e7eb;}",
    ".__gl_pdf_head h1{font-size:26px;margin:0 0 8px;line-height:1.3;}",
    ".__gl_pdf_head p{margin:0;color:#6b7280;font-size:13px;}",
    ".__gl_pdf_role{font-weight:700;font-size:13px;margin:8px 0 6px;color:#0f766e;}",
    ".__gl_pdf_role.is-ai{color:#c2410c;}",
    ".__gl_pdf_msg{padding:10px 14px;border-radius:10px;background:#f8fafc;border:1px solid #eef2f7;}",
    ".__gl_pdf_msg.is-ai{background:#fff;border-color:#f1f1f1;}",
    ".__gl_pdf h1,.__gl_pdf h2,.__gl_pdf h3,.__gl_pdf h4{margin:16px 0 10px;line-height:1.3;color:#111827;}",
    ".__gl_pdf_msg h1{font-size:22px;}.__gl_pdf_msg h2{font-size:19px;}.__gl_pdf_msg h3{font-size:16px;}",
    ".__gl_pdf p{margin:0 0 10px;}",
    ".__gl_pdf code{background:#f3f4f6;padding:1px 4px;border-radius:4px;font-family:Consolas,Monaco,monospace;font-size:12.5px;color:#be185d;}",
    ".__gl_pdf pre{background:#f6f8fa;border:1px solid #e5e7eb;border-radius:6px;padding:12px;margin:0 0 10px;white-space:pre-wrap;word-break:break-word;}",
    ".__gl_pdf pre code{background:none;padding:0;color:#1f2328;}",
    ".__gl_pdf blockquote{border-left:4px solid #94a3b8;margin:0 0 10px;padding-left:12px;color:#4b5563;}",
    ".__gl_pdf ul,.__gl_pdf ol{margin:0 0 10px;padding-left:26px;}",
    ".__gl_pdf li{margin-bottom:4px;}",
    ".__gl_pdf table{border-collapse:collapse;width:100%;margin:0 0 10px;}",
    ".__gl_pdf th,.__gl_pdf td{border:1px solid #d1d5db;padding:6px 10px;text-align:left;}",
    ".__gl_pdf th{background:#f3f4f6;}",
    ".__gl_pdf img{max-width:100%;height:auto;}",
    ".__gl_pdf a{color:#2563eb;text-decoration:none;word-break:break-all;}"
  ].join("");

  // 每个块（标题、每条消息）单独截图再排版进 A4，避免整段对话一张超长 canvas
  // 超出浏览器 canvas 尺寸上限。截图时忽略页面上其它节点，克隆开销很小。
  function exportAsPdf(data, filename, loading) {
    return loadPdfLibs().then(function () {
      var md = window.markdownit({ html: false, breaks: true, linkify: true });
      var host = document.createElement("div");
      host.className = "__gl_pdf";
      host.setAttribute(UI_ATTR, "");
      var style = document.createElement("style");
      style.textContent = PDF_CSS;
      host.appendChild(style);

      var head = document.createElement("div");
      head.className = "__gl_pdf_head";
      head.innerHTML = "<h1>" + escapeHTML(data.title) + "</h1><p>导出时间：" + escapeHTML(formatTime(new Date(), false)) + "</p>";
      host.appendChild(head);
      var blocks = [head];
      data.messages.forEach(function (r) {
        var ai = !isHumanSender(r.sender);
        var block = document.createElement("div");
        block.className = "__gl_pdf_block";
        block.innerHTML =
          '<div class="__gl_pdf_role' + (ai ? " is-ai" : "") + '">' + escapeHTML(roleHeading(r)) + "</div>" +
          '<div class="__gl_pdf_msg' + (ai ? " is-ai" : "") + '">' + md.render(messageMarkdown(r, true) || "（空）") + "</div>";
        host.appendChild(block);
        blocks.push(block);
      });
      document.body.appendChild(host);

      var ignore = function (el) {
        if (el === host || host.contains(el)) return false;
        if (el.parentNode === document.body) return true;
        var tag = el.tagName;
        return tag === "LINK" || tag === "STYLE" || tag === "SCRIPT" || tag === "IFRAME";
      };

      var jsPDF = window.jspdf.jsPDF;
      var pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
      var pageW = 210, pageH = 297, margin = 10;
      var contentW = pageW - margin * 2;
      var bottom = pageH - margin;
      var cursor = margin;

      function maskMargins() {
        pdf.setFillColor(255, 255, 255);
        pdf.rect(0, 0, pageW, margin, "F");
        pdf.rect(0, bottom, pageW, margin, "F");
      }

      var imgSeq = 0;
      function place(canvas) {
        if (!canvas.width || !canvas.height) return;
        var img = canvas.toDataURL("image/jpeg", 0.92);
        var alias = "gl_block_" + (imgSeq++);
        var h = (canvas.height * contentW) / canvas.width;
        // 能在一整页放下但当前页剩余空间不够：换页，避免块被拦腰截断。
        if (h <= bottom - margin && h > bottom - cursor + 0.01 && cursor > margin) {
          pdf.addPage();
          cursor = margin;
        }
        var offset = 0;
        for (;;) {
          var avail = bottom - cursor;
          pdf.addImage(img, "JPEG", margin, cursor - offset, contentW, h, alias);
          maskMargins();
          if (h - offset <= avail + 0.01) {
            cursor += h - offset;
            return;
          }
          offset += avail;
          pdf.addPage();
          cursor = margin;
        }
      }

      var i = 0;
      function next() {
        if (i >= blocks.length) return Promise.resolve();
        var block = blocks[i++];
        if (loading) loading.setText("正在生成 PDF（" + i + "/" + blocks.length + "）...");
        var height = block.offsetHeight || 1;
        // 单张 canvas 高度控制在 ~14000px 以内（移动端 Safari 上限更低）。
        var scale = Math.max(0.75, Math.min(2, 14000 / height));
        return window.html2canvas(block, {
          scale: scale,
          useCORS: true,
          logging: false,
          backgroundColor: "#ffffff",
          ignoreElements: ignore
        }).then(function (canvas) {
          place(canvas);
          return next();
        });
      }

      return next().then(function () {
        host.remove();
        pdf.save(filename);
      }, function (err) {
        host.remove();
        throw err;
      });
    });
  }

  var exporting = false;

  // 公开接口：window.downloadConversation(format, options)
  //   format: "md"（默认）| "pdf"
  //   options.conversationId: 不传则取当前页面 /c/<id>
  // 返回 Promise<boolean>，失败时只弹提示不抛异常。
  function downloadConversation(format, options) {
    closeDialog();
    var fmt = format === "pdf" ? "pdf" : "md";
    var convID = (options && options.conversationId) || getConversationID();
    if (!convID) {
      toast("当前未在对话页面");
      return Promise.resolve(false);
    }
    if (exporting) {
      toast("正在导出，请稍候");
      return Promise.resolve(false);
    }
    exporting = true;
    var loading = showLoading("正在获取对话内容...");
    return getConversationContent(convID)
      .then(function (data) {
        var base = CONFIG.exportFilenamePrefix + sanitizeFilename(data.title) + "_" + formatTime(new Date(), true);
        if (fmt === "md") {
          downloadBlob(new Blob([data.content], { type: "text/markdown;charset=utf-8" }), base + ".md");
          toast("Markdown 导出成功");
          return true;
        }
        loading.setText("正在加载 PDF 组件...");
        return exportAsPdf(data, base + ".pdf", loading).then(function () {
          toast("PDF 导出成功");
          return true;
        });
      })
      .catch(function (err) {
        console.error("[grok-list] export failed:", err);
        toast("导出失败：" + ((err && err.message) || "未知错误"), 3500);
        return false;
      })
      .then(function (ok) {
        exporting = false;
        loading.close();
        return ok;
      });
  }

  window.downloadConversation = downloadConversation;

  function showExportDialog() {
    if (!getConversationID()) {
      toast("当前未在对话页面");
      return;
    }
    if (!CONFIG.advancedExport) {
      downloadConversation("md");
      return;
    }
    openDialog(function (panel) {
      var wrap = document.createElement("div");
      wrap.className = "__gl_export";
      wrap.innerHTML = [
        '<div class="__gl_export_title">选择导出格式</div>',
        '<div class="__gl_export_sub">导出当前对话（最新分支）的全部内容</div>',
        '<div class="__gl_export_grid">',
        '  <button type="button" class="__gl_export_opt" data-format="md" style="--gl-tone:#3b82f6">',
        '    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 13h8M8 17h5"/></svg>',
        '    <span class="__gl_export_name">Markdown</span>',
        '    <span class="__gl_export_desc">原始格式，支持再次编辑</span>',
        "  </button>",
        '  <button type="button" class="__gl_export_opt" data-format="pdf" style="--gl-tone:#f97316">',
        '    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M9 15h6"/><path d="M12 12v6"/></svg>',
        '    <span class="__gl_export_name">PDF</span>',
        '    <span class="__gl_export_desc">便于分享和打印阅读</span>',
        "  </button>",
        "</div>"
      ].join("");
      Array.prototype.forEach.call(wrap.querySelectorAll(".__gl_export_opt"), function (btn) {
        btn.addEventListener("click", function () {
          downloadConversation(btn.getAttribute("data-format"));
        });
      });
      panel.appendChild(wrap);
    });
  }

  // ==================== 样式 ====================
  var ICONS = {
    menu: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16"/><path d="M4 12h16"/><path d="M4 17h16"/></svg>',
    switchCar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><path d="M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>',
    selectCar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5"/><path d="M12 19l-7-7 7-7"/></svg>',
    home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 22V12h6v10"/></svg>',
    exportConversation: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5"/><path d="M12 15V3"/></svg>',
    sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4.5"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/></svg>',
    moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>'
  };

  var FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif";

  var CSS = [
    // 悬浮菜单（深色为默认，html 没有 .dark 时切浅色配色）
    "#__grok_list{position:fixed;right:calc(20px + env(safe-area-inset-right,0px));top:calc(75px + env(safe-area-inset-top,0px));z-index:99999;width:44px;height:44px;font-family:" + FONT + ";}",
    // 菜单绝对定位在按钮下方；按钮靠近屏幕下半部时改到上方（is-up），靠左时左对齐（is-left）。
    "#__grok_list_menu{position:absolute;top:calc(100% + 12px);right:0;min-width:220px;max-width:calc(100vw - 28px);max-height:calc(100vh - 140px);overflow:auto;overscroll-behavior:contain;padding:10px;border-radius:24px;border:1px solid rgba(255,255,255,0.1);background:linear-gradient(180deg,rgba(15,23,42,0.88),rgba(2,6,23,0.96));box-shadow:0 24px 60px rgba(2,6,23,0.4);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);opacity:0;visibility:hidden;pointer-events:none;transform:translateY(-10px) scale(0.96);transform-origin:top right;transition:opacity .22s ease,transform .22s ease,visibility .22s ease;}",
    "#__grok_list.is-up #__grok_list_menu{top:auto;bottom:calc(100% + 12px);transform:translateY(10px) scale(0.96);transform-origin:bottom right;}",
    "#__grok_list.is-left #__grok_list_menu{right:auto;left:0;transform-origin:top left;}",
    "#__grok_list.is-up.is-left #__grok_list_menu{transform-origin:bottom left;}",
    "#__grok_list.is-open #__grok_list_menu{opacity:1;visibility:visible;pointer-events:auto;transform:translateY(0) scale(1);}",
    ".__gl_menu_header{padding:4px 6px 10px;color:rgba(226,232,240,0.94);}",
    ".__gl_menu_title{font-size:13px;font-weight:700;letter-spacing:.04em;}",
    ".__gl_menu_subtitle{font-size:11px;color:rgba(148,163,184,0.86);}",
    ".__gl_menu_actions{display:flex;flex-direction:column;gap:8px;}",
    ".__gl_action{width:100%;display:flex;align-items:center;gap:12px;padding:10px 12px;border-radius:18px;border:1px solid rgba(148,163,184,0.2);border:1px solid color-mix(in srgb,var(--gl-tone) 26%,transparent);background:rgba(148,163,184,0.12);background:linear-gradient(135deg,color-mix(in srgb,var(--gl-tone) 22%,transparent),color-mix(in srgb,var(--gl-tone) 8%,transparent));cursor:pointer;color:#f8fafc;text-align:left;font-family:inherit;transition:transform .18s ease,box-shadow .18s ease,border-color .18s ease;}",
    ".__gl_action:hover{transform:translateY(-1px);border-color:color-mix(in srgb,var(--gl-tone) 45%,transparent);box-shadow:0 14px 28px color-mix(in srgb,var(--gl-tone) 20%,transparent);}",
    ".__gl_action_icon{width:36px;height:36px;border-radius:13px;display:inline-flex;align-items:center;justify-content:center;color:#fff;flex-shrink:0;background:var(--gl-tone);}",
    ".__gl_action_icon svg{width:18px;height:18px;}",
    ".__gl_action_text{display:flex;flex-direction:column;gap:2px;min-width:0;}",
    ".__gl_action_label{font-size:14px;font-weight:700;line-height:1.2;}",
    ".__gl_action_hint{font-size:11px;color:rgba(203,213,225,0.78);line-height:1.25;}",
    "#__grok_list_toggle{display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;padding:0;border:1px solid rgba(255,255,255,0.12);border-radius:14px;background:linear-gradient(135deg,rgba(30,41,59,0.96),rgba(15,23,42,0.98));color:#f8fafc;box-shadow:0 14px 32px rgba(15,23,42,0.26);cursor:pointer;touch-action:none;transition:transform .2s ease,box-shadow .2s ease,border-color .2s ease;}",
    "#__grok_list_toggle:hover{transform:translateY(-1px);border-color:rgba(251,146,60,0.35);}",
    "#__grok_list_toggle:active{transform:scale(0.98);}",
    "#__grok_list_toggle svg{width:18px;height:18px;}",
    "html:not(.dark) #__grok_list_menu{border-color:rgba(15,23,42,0.08);background:linear-gradient(180deg,rgba(255,255,255,0.94),rgba(248,250,252,0.98));box-shadow:0 24px 60px rgba(15,23,42,0.16);}",
    "html:not(.dark) .__gl_menu_header{color:#0f172a;}",
    "html:not(.dark) .__gl_menu_subtitle{color:#64748b;}",
    "html:not(.dark) .__gl_action{color:#0f172a;background:linear-gradient(135deg,color-mix(in srgb,var(--gl-tone) 14%,#fff),color-mix(in srgb,var(--gl-tone) 5%,#fff));}",
    "html:not(.dark) .__gl_action_hint{color:#64748b;}",
    "html:not(.dark) #__grok_list_toggle{border-color:rgba(15,23,42,0.1);background:linear-gradient(135deg,#ffffff,#f1f5f9);color:#0f172a;box-shadow:0 10px 26px rgba(15,23,42,0.14);}",
    "@media (max-width:640px){#__grok_list{right:14px;}#__grok_list_menu{min-width:196px;}.__gl_action{padding:9px 10px;}}",
    // 提示 / 遮罩 / 弹框
    ".__gl_toast{position:fixed;left:50%;bottom:calc(32px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);z-index:2147483647;max-width:min(86vw,560px);padding:10px 16px;border-radius:12px;background:rgba(17,24,39,0.94);color:#fff;font:14px/1.45 " + FONT + ";box-shadow:0 8px 24px rgba(0,0,0,0.28);pointer-events:none;}",
    ".__gl_shade{position:fixed;inset:0;z-index:2147483646;background:rgba(0,0,0,0.45);display:flex;align-items:center;justify-content:center;padding:16px;font-family:" + FONT + ";}",
    ".__gl_loading{display:flex;align-items:center;gap:12px;min-width:180px;max-width:min(86vw,420px);padding:16px 20px;border-radius:14px;background:#111827;color:#f9fafb;font-size:14px;box-shadow:0 12px 32px rgba(0,0,0,0.3);}",
    ".__gl_spinner{width:18px;height:18px;border-radius:50%;border:2px solid rgba(255,255,255,0.25);border-top-color:#fb923c;animation:__gl_spin .8s linear infinite;flex-shrink:0;}",
    "@keyframes __gl_spin{to{transform:rotate(360deg);}}",
    ".__gl_dialog{position:relative;width:min(100%,440px);max-height:85vh;overflow:auto;border-radius:20px;background:#1e1f22;color:#f3f4f6;border:1px solid rgba(255,255,255,0.08);box-shadow:0 24px 60px rgba(0,0,0,0.45);}",
    "html:not(.dark) .__gl_dialog{background:#fff;color:#111827;border-color:rgba(15,23,42,0.08);box-shadow:0 24px 60px rgba(15,23,42,0.2);}",
    ".__gl_dialog_close{position:absolute;top:12px;right:12px;width:32px;height:32px;display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:10px;background:transparent;color:inherit;opacity:.6;cursor:pointer;}",
    ".__gl_dialog_close:hover{opacity:1;background:rgba(127,127,127,0.15);}",
    ".__gl_dialog_close svg{width:18px;height:18px;}",
    ".__gl_export{padding:28px 24px 24px;}",
    ".__gl_export_title{font-size:18px;font-weight:600;text-align:center;}",
    ".__gl_export_sub{font-size:13px;opacity:.6;text-align:center;margin:8px 0 22px;}",
    ".__gl_export_grid{display:grid;grid-template-columns:1fr 1fr;gap:14px;}",
    ".__gl_export_opt{display:flex;flex-direction:column;align-items:center;gap:6px;padding:18px 10px 14px;border-radius:14px;border:1px solid rgba(127,127,127,0.18);background:rgba(127,127,127,0.08);color:inherit;font-family:inherit;cursor:pointer;transition:transform .18s ease,border-color .18s ease,background .18s ease;}",
    ".__gl_export_opt:hover{transform:translateY(-2px);border-color:var(--gl-tone);background:color-mix(in srgb,var(--gl-tone) 12%,transparent);}",
    ".__gl_export_opt svg{width:30px;height:30px;color:var(--gl-tone);}",
    ".__gl_export_name{font-size:14px;font-weight:600;}",
    ".__gl_export_desc{font-size:11px;opacity:.6;}",
    "@media (max-width:380px){.__gl_export_grid{grid-template-columns:1fr;}}"
  ].join("\n");

  function ensureStyle() {
    if (document.getElementById("__grok_list_style")) return;
    var style = document.createElement("style");
    style.id = "__grok_list_style";
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  // ==================== 菜单项定义 ====================
  // 想加自定义菜单项：往这个数组里加 {key, tone, label, hint, icon, onClick} 即可。
  function menuItems() {
    return [
      { key: "switchCar", tone: "#f97316", label: "一键换车", hint: "切到下一台可用车辆", icon: ICONS.switchCar, onClick: switchCar },
      { key: "selectCar", tone: "#14b8a6", label: "返回选车", hint: "清空当前车辆后返回选车页", icon: ICONS.selectCar, onClick: backToSelect },
      { key: "home", tone: "#3b82f6", label: "返回首页", hint: "回到用户中心", icon: ICONS.home, onClick: backToHome },
      { key: "exportConversation", tone: "#8b5cf6", label: "导出对话", hint: "导出为 Markdown / PDF", icon: ICONS.exportConversation, onClick: showExportDialog },
      { key: "theme", tone: "#eab308", label: "切换主题", hint: "", icon: ICONS.sun, onClick: toggleTheme }
    ].filter(function (item) {
      return CONFIG.items[item.key] !== false;
    });
  }

  function refreshThemeItem() {
    var btn = document.querySelector('#__grok_list [data-key="theme"]');
    if (!btn) return;
    var dark = isDarkPage();
    btn.querySelector(".__gl_action_icon").innerHTML = dark ? ICONS.sun : ICONS.moon;
    btn.querySelector(".__gl_action_label").textContent = dark ? "浅色主题" : "深色主题";
    btn.querySelector(".__gl_action_hint").textContent = dark ? "切换到浅色界面" : "切换到深色界面";
  }

  function refreshExportItem() {
    var btn = document.querySelector('#__grok_list [data-key="exportConversation"]');
    if (!btn) return;
    btn.style.display = getConversationID() ? "" : "none";
  }

  // ==================== 菜单 DOM ====================
  var POS_KEY = "grok_list_position";

  function setOpen(open) {
    var root = document.getElementById("__grok_list");
    var toggle = document.getElementById("__grok_list_toggle");
    if (!root || !toggle) return;
    if (open) {
      var rect = toggle.getBoundingClientRect();
      root.classList.toggle("is-up", rect.top > window.innerHeight * 0.55);
      root.classList.toggle("is-left", rect.left + rect.width / 2 < window.innerWidth / 2);
      var menu = document.getElementById("__grok_list_menu");
      if (menu) {
        var avail = root.classList.contains("is-up") ? rect.top - 24 : window.innerHeight - rect.bottom - 24;
        menu.style.maxHeight = Math.max(160, Math.floor(avail)) + "px";
      }
      refreshThemeItem();
      refreshExportItem();
    }
    root.classList.toggle("is-open", !!open);
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
  }

  function clampPosition(root) {
    var right = parseFloat(root.style.right);
    var top = parseFloat(root.style.top);
    if (isNaN(right) || isNaN(top)) return;
    root.style.right = Math.max(6, Math.min(right, window.innerWidth - 50)) + "px";
    root.style.top = Math.max(6, Math.min(top, window.innerHeight - 50)) + "px";
  }

  function enableDrag(root, handle) {
    var dragging = false, moved = false, startX = 0, startY = 0, startRight = 0, startTop = 0;

    handle.addEventListener("pointerdown", function (e) {
      if (e.button != null && e.button !== 0) return;
      dragging = true;
      moved = false;
      startX = e.clientX;
      startY = e.clientY;
      var rect = root.getBoundingClientRect();
      startRight = window.innerWidth - rect.right;
      startTop = rect.top;
      try { handle.setPointerCapture(e.pointerId); } catch (err) {}
    });
    handle.addEventListener("pointermove", function (e) {
      if (!dragging) return;
      var dx = e.clientX - startX;
      var dy = e.clientY - startY;
      if (!moved && Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
      if (!moved) setOpen(false);
      moved = true;
      root.style.right = (startRight - dx) + "px";
      root.style.top = (startTop + dy) + "px";
      clampPosition(root);
    });
    function end() {
      if (!dragging) return;
      dragging = false;
      if (!moved) return;
      try {
        localStorage.setItem(POS_KEY, JSON.stringify({ right: parseFloat(root.style.right), top: parseFloat(root.style.top) }));
      } catch (err) {}
    }
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
    // 拖动结束后吞掉紧随的 click，避免误开菜单。
    handle.addEventListener("click", function (e) {
      if (moved) {
        moved = false;
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    }, true);

    try {
      var saved = JSON.parse(localStorage.getItem(POS_KEY) || "null");
      if (saved && typeof saved.right === "number" && typeof saved.top === "number") {
        root.style.right = saved.right + "px";
        root.style.top = saved.top + "px";
        clampPosition(root);
      }
    } catch (err) {}
  }

  function createAction(item) {
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "__gl_action";
    btn.setAttribute("data-key", item.key);
    btn.style.setProperty("--gl-tone", item.tone);
    btn.innerHTML =
      '<span class="__gl_action_icon">' + item.icon + "</span>" +
      '<span class="__gl_action_text"><span class="__gl_action_label"></span><span class="__gl_action_hint"></span></span>';
    btn.querySelector(".__gl_action_label").textContent = item.label;
    btn.querySelector(".__gl_action_hint").textContent = item.hint || "";
    btn.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      try { item.onClick(); } catch (err) { console.error("[grok-list]", err); }
    });
    return btn;
  }

  var globalEventsInstalled = false;

  function ensureMenu() {
    if (!document.body) return;
    ensureStyle();
    if (document.getElementById("__grok_list")) return;

    var root = document.createElement("div");
    root.id = "__grok_list";

    var menu = document.createElement("div");
    menu.id = "__grok_list_menu";
    menu.innerHTML =
      '<div class="__gl_menu_header"><div class="__gl_menu_title"></div><div class="__gl_menu_subtitle"></div></div>' +
      '<div class="__gl_menu_actions"></div>';
    menu.querySelector(".__gl_menu_title").textContent = CONFIG.menuTitle;
    menu.querySelector(".__gl_menu_subtitle").textContent = CONFIG.menuSubtitle;
    var actions = menu.querySelector(".__gl_menu_actions");
    menuItems().forEach(function (item) { actions.appendChild(createAction(item)); });
    root.appendChild(menu);

    var toggle = document.createElement("button");
    toggle.type = "button";
    toggle.id = "__grok_list_toggle";
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("aria-controls", "__grok_list_menu");
    toggle.setAttribute("aria-label", "快捷菜单");
    toggle.title = "快捷菜单（可拖动）";
    toggle.innerHTML = ICONS.menu;
    toggle.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(!root.classList.contains("is-open"));
    });
    root.appendChild(toggle);

    mountUI(root);
    enableDrag(root, toggle);
    refreshThemeItem();

    if (!globalEventsInstalled) {
      globalEventsInstalled = true;
      document.addEventListener("click", function (e) {
        var r = document.getElementById("__grok_list");
        if (r && !r.contains(e.target)) setOpen(false);
      });
      window.addEventListener("keydown", function (e) {
        if (e.key !== "Escape") return;
        setOpen(false);
        closeDialog();
      });
      window.addEventListener("resize", function () {
        var r = document.getElementById("__grok_list");
        if (r) clampPosition(r);
      });
    }
  }

  // ==================== 启动 ====================
  // React 水合 / 路由切换可能把 body 下的节点清掉，定时 + MutationObserver 兜底重建。
  function start() {
    ensureMenu();
    setInterval(ensureMenu, 1000);
    if (typeof MutationObserver !== "undefined") {
      new MutationObserver(function () {
        if (!document.getElementById("__grok_list")) ensureMenu();
      }).observe(document.body, { childList: true });
    }
  }

  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });
})();
