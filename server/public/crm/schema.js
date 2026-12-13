/* Stanley CRM — вкладка «Схема»: що з чим з'єднано і що відбувається зараз.
 * Події приходять потоком SSE (/api/crm/live?token=…): токен короткий (2 хв), тому при кожному
 * перепідключенні береться новий. Без бібліотек: вузли — HTML, лінії — SVG поверх них. */
(function () {
  "use strict";

  // Порядок у DOM = порядок на телефоні (вертикально): джерела → сервер → сховища й сервіси.
  var NODES = [
    { id: "site", ico: "🌐", c: 1, r: 1, cfg: "site" },
    { id: "instagram", ico: "📸", c: 2, r: 1, cfg: "instagram" },
    { id: "facebook", ico: "💙", c: 3, r: 1, cfg: "facebook" },
    { id: "tgbot", ico: "✈️", c: 4, r: 1, cfg: "telegram" },
    { id: "tggroups", ico: "👥", c: 5, r: 1, cfg: "groups" },
    { id: "ai", ico: "🤖", c: 2, r: 2, cfg: "ai" },
    { id: "api", ico: "🖥", c: 3, r: 2 },
    { id: "crm", ico: "🧑‍💼", c: 4, r: 2 },
    { id: "postgres", ico: "🗄", c: 1, r: 3 },
    { id: "redis", ico: "⚡", c: 2, r: 3 },
    { id: "np", ico: "📦", c: 3, r: 3, cfg: "np" },
    { id: "ads", ico: "📈", c: 4, r: 3, cfg: "ads" },
    { id: "autopilot", ico: "🛸", c: 5, r: 3, cfg: "marketing" },
    { id: "threads", ico: "🧵", c: 5, r: 2, cfg: "threads" },
  ];
  var EDGES = [
    ["site", "api"], ["instagram", "api"], ["facebook", "api"], ["tgbot", "api"], ["tggroups", "api"],
    ["ai", "api"], ["crm", "api"], ["api", "postgres"], ["api", "redis"], ["api", "np"], ["api", "ads"], ["api", "autopilot"],
    ["autopilot", "instagram"], ["autopilot", "facebook"], ["ads", "facebook"],
    ["threads", "api"], ["autopilot", "threads"],
  ];

  var S = null; // стан змонтованої вкладки

  function edgeKey(a, b) { return a < b ? a + "|" + b : b + "|" + a; }

  function mount(el, crm, owner) {
    unmount();
    S = { el: el, crm: crm, owner: owner, es: null, retry: 0, timer: null, snap: null, status: {}, online: [], feed: [], sel: null, hot: {}, ro: null };
    var t = crm.t, esc = crm.esc;
    el.innerHTML =
      '<div class="sch">' +
        '<div class="sch__bar"><span class="sch__live" id="schLive"><i></i><span>' + esc(t("schema.connecting")) + "</span></span>" +
        '<span id="schOnline"></span><span style="flex:1"></span><span class="sub">' + esc(t("schema.hint")) + "</span></div>" +
        '<div class="sch__canvas" id="schCanvas"><svg id="schSvg" aria-hidden="true"></svg><div class="sch__nodes" id="schNodes">' +
          NODES.map(function (n) {
            return '<button class="nd" data-node="' + n.id + '" style="grid-column:' + n.c + ";grid-row:" + n.r + '">' +
              '<span class="nd__top"><i class="dot" data-dot></i><span class="nd__ico">' + n.ico + "</span><span>" + esc(t("node." + n.id)) + "</span></span>" +
              '<span class="nd__note" data-note>…</span><span class="nd__m" data-m></span><span class="nd__at" data-at></span></button>';
          }).join("") +
        "</div></div>" +
        '<div id="schPanel"></div>' +
        '<h3 class="h" style="font-size:14px;margin:14px 0 4px">' + esc(t("schema.feed")) + '</h3><div class="sch__feed" id="schFeed"><p class="sub">' + esc(t("schema.noEvents")) + "</p></div>" +
      "</div>";
    el.querySelector("#schNodes").addEventListener("click", function (e) {
      var b = e.target.closest("[data-node]");
      if (b) openNode(b.dataset.node);
    });
    el.querySelector("#schPanel").addEventListener("click", function (e) {
      var go = e.target.closest("[data-cfg]");
      if (go) { e.preventDefault(); goConfigure(go.dataset.cfg); }
      if (e.target.closest("[data-close]")) { S.sel = null; el.querySelector("#schPanel").innerHTML = ""; }
    });
    if (window.ResizeObserver) {
      S.ro = new ResizeObserver(drawEdges);
      S.ro.observe(el.querySelector("#schCanvas"));
    }
    window.addEventListener("resize", drawEdges);
    drawEdges();
    connect();
  }

  function unmount() {
    if (!S) return;
    if (S.es) S.es.close();
    clearTimeout(S.timer);
    if (S.ro) S.ro.disconnect();
    window.removeEventListener("resize", drawEdges);
    S = null;
  }

  function setLive(on, text) {
    if (!S) return;
    var l = S.el.querySelector("#schLive");
    l.classList.toggle("is-on", on);
    l.querySelector("span").textContent = text;
  }

  // ── Потік подій ───────────────────────────────────────────
  function connect() {
    if (!S) return;
    var my = S;
    setLive(false, my.crm.t("schema.connecting"));
    my.crm.api("/live/token", { method: "POST" }).then(function (r) {
      if (S !== my) return;
      var es = new EventSource("/api/crm/live?token=" + encodeURIComponent(r.token));
      my.es = es;
      es.addEventListener("open", function () { my.retry = 0; setLive(true, my.crm.t("schema.live")); });
      es.addEventListener("snapshot", function (e) { var d = JSON.parse(e.data); my.snap = d; my.online = d.online || []; renderAll(); });
      es.addEventListener("status", function (e) { my.status = JSON.parse(e.data); renderAll(); });
      es.addEventListener("presence", function (e) { my.online = JSON.parse(e.data); renderOnline(); });
      es.addEventListener("event", function (e) { onEvent(JSON.parse(e.data)); });
      es.addEventListener("error", function () {
        // Сервер перезапустився або токен прострочився: беремо новий токен і пробуємо знову.
        es.close();
        if (S !== my) return;
        setLive(false, my.crm.t("schema.reconnecting"));
        my.timer = setTimeout(connect, Math.min(30000, 2000 * Math.pow(2, my.retry++)));
      });
    }).catch(function () {
      if (S !== my) return;
      setLive(false, my.crm.t("schema.reconnecting"));
      my.timer = setTimeout(connect, Math.min(30000, 2000 * Math.pow(2, my.retry++)));
    });
  }

  function onEvent(ev) {
    if (!S) return;
    var n = S.snap && S.snap.nodes[ev.node];
    if (n) { n.count++; n.lastAt = ev.at; n.last = ev; }
    S.feed.unshift(ev);
    if (S.feed.length > 50) S.feed.length = 50;
    renderNode(ev.node);
    renderFeed();
    flash(ev);
    if (S.sel === ev.node) openNode(ev.node);
  }

  function flash(ev) {
    var path = ev.path && ev.path.length ? ev.path : [ev.node];
    path.forEach(function (id) {
      var b = S.el.querySelector('[data-node="' + id + '"]');
      if (!b) return;
      b.classList.add("is-flash");
      setTimeout(function () { b.classList.remove("is-flash"); }, 900);
    });
    for (var i = 1; i < path.length; i++) {
      var k = edgeKey(path[i - 1], path[i]);
      S.hot[k] = { until: Date.now() + 1500, bad: ev.ok === false };
    }
    drawEdges();
    setTimeout(drawEdges, 1600);
  }

  // ── Малювання ─────────────────────────────────────────────
  function time(s) {
    if (!s) return "";
    var d = new Date(s);
    return d.toLocaleTimeString(S.crm.loc(), { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  }
  function ago(s) {
    if (!s) return S.crm.t("schema.never");
    var sec = Math.max(0, Math.round((Date.now() - new Date(s).getTime()) / 1000));
    if (sec < 60) return S.crm.t("schema.secAgo", { n: sec });
    if (sec < 3600) return S.crm.t("schema.minAgo", { n: Math.round(sec / 60) });
    return time(s);
  }
  function metrics(id) {
    var st = S.status[id] || {}, m = st.metrics || {}, t = S.crm.t, esc = S.crm.esc;
    var count = S.snap ? S.snap.nodes[id].count : 0;
    var parts = ["<span>" + esc(t("schema.today")) + " <b>" + count + "</b></span>"];
    if (id === "site" && m.views != null) parts.push("<span>👁 <b>" + m.views + "</b></span><span>🟢 <b>" + (m.online || 0) + "</b></span>");
    if (id === "crm") parts.push("<span>🟢 <b>" + S.online.length + "</b></span>");
    if (id === "autopilot" && m.awaiting != null) parts.push("<span>⏳ <b>" + m.awaiting + "</b></span>");
    if (id === "threads" && m.followers != null) parts.push("<span>👥 <b>" + m.followers + "</b></span>");
    if (id === "threads" && m.drafts) parts.push("<span>⏳ <b>" + m.drafts + "</b></span>");
    // Етап 8: «ШІ (авто)» — авто-відповіді сьогодні; 🙋 — чекають менеджера.
    if (id === "threads" && m.autoReplies != null) parts.push('<span title="ШІ (авто): відповіді під нашими постами сьогодні' + (m.autoOn ? "" : " — вимкнено") + '">🤖 <b>' + m.autoReplies + "</b>" + (m.autoOn ? "" : " ⏸") + "</span>");
    if (id === "threads" && m.handoffs) parts.push('<span title="потрібен менеджер">🙋 <b>' + m.handoffs + "</b></span>");
    return parts.join("");
  }
  function renderNode(id) {
    var b = S.el.querySelector('[data-node="' + id + '"]');
    if (!b) return;
    var st = S.status[id];
    b.querySelector("[data-dot]").className = "dot dot--" + (st ? st.state : "off");
    b.querySelector("[data-note]").textContent = st ? st.note : "…";
    b.querySelector("[data-note]").title = st ? st.note : "";
    b.querySelector("[data-m]").innerHTML = metrics(id);
    var n = S.snap && S.snap.nodes[id];
    b.querySelector("[data-at]").textContent = n && n.lastAt ? S.crm.t("schema.last") + " " + ago(n.lastAt) : S.crm.t("schema.never");
  }
  function renderOnline() {
    var o = S.el.querySelector("#schOnline");
    o.textContent = S.online.length ? S.crm.t("schema.online") + " " + S.online.map(function (p) { return (window.CRM_I18N && window.CRM_I18N.tr(p.name)) || p.name; }).join(", ") : "";
    renderNode("crm");
  }
  function renderFeed() {
    var f = S.el.querySelector("#schFeed"), esc = S.crm.esc, t = S.crm.t;
    if (!S.feed.length) return;
    f.innerHTML = S.feed.map(function (ev) {
      return "<div><time>" + esc(time(ev.at)) + "</time><b>" + esc(t("node." + ev.node)) + '</b><span class="' + (ev.ok === false ? "is-bad" : "") + '">' + esc(ev.text) + "</span></div>";
    }).join("");
  }
  function renderAll() {
    if (!S) return;
    NODES.forEach(function (n) { renderNode(n.id); });
    renderOnline();
    if (!S.feed.length && S.snap) {
      // Перший показ: останні події з усіх вузлів.
      S.feed = NODES.map(function (n) { return S.snap.nodes[n.id].last; }).filter(Boolean)
        .sort(function (a, b) { return a.at < b.at ? 1 : -1; });
      renderFeed();
    }
  }
  function drawEdges() {
    if (!S) return;
    var canvas = S.el.querySelector("#schCanvas"), svg = S.el.querySelector("#schSvg");
    if (!canvas || !svg) return;
    var cr = canvas.getBoundingClientRect();
    var now = Date.now();
    var center = function (id) {
      var b = S.el.querySelector('[data-node="' + id + '"]');
      if (!b) return null;
      var r = b.getBoundingClientRect();
      return { x: r.left - cr.left + r.width / 2, y: r.top - cr.top + r.height / 2 };
    };
    svg.setAttribute("viewBox", "0 0 " + Math.max(1, cr.width) + " " + Math.max(1, cr.height));
    svg.innerHTML = EDGES.map(function (e) {
      var a = center(e[0]), b = center(e[1]);
      if (!a || !b) return "";
      var h = S.hot[edgeKey(e[0], e[1])];
      var cls = "sch__edge" + (h && h.until > now ? " is-hot" + (h.bad ? " is-bad" : "") : "");
      var my = (a.y + b.y) / 2;
      return '<path class="' + cls + '" d="M' + a.x + "," + a.y + " C" + a.x + "," + my + " " + b.x + "," + my + " " + b.x + "," + b.y + '"/>';
    }).join("");
  }

  // ── Панель вузла ──────────────────────────────────────────
  function openNode(id) {
    if (!S) return;
    S.sel = id;
    var my = S, t = S.crm.t, esc = S.crm.esc;
    var node = NODES.filter(function (n) { return n.id === id; })[0];
    S.crm.api("/live/node/" + id).then(function (r) {
      if (S !== my || S.sel !== id) return;
      var st = S.status[id] || {};
      var evs = r.events;
      var cfg = node.cfg && S.owner ? '<a href="#" class="btn btn--sm" data-cfg="' + node.cfg + '">' + esc(t("schema.configure")) + " →</a>" : "";
      S.el.querySelector("#schPanel").innerHTML =
        '<section class="box" style="margin-top:12px"><div class="ig__head"><i class="dot dot--' + esc(st.state || "off") + '"></i><h3>' + node.ico + " " + esc(t("node." + id)) + "</h3>" + cfg +
        ' <button class="btn btn--sm btn--ghost" data-close>✕</button></div>' +
        '<p class="sub">' + esc(st.note || "") + "</p>" +
        (evs.length ? '<div class="evs">' + evs.map(function (ev) {
          return "<div><time>" + esc(time(ev.at)) + '</time><span class="' + (ev.ok === false ? "is-bad" : "") + '">' + esc(ev.text) + "</span></div>";
        }).join("") + "</div>" : '<p class="sub">' + esc(t("schema.noEvents")) + "</p>") + "</section>";
    }).catch(function (e) { S && S.crm.toast(e.message, true); });
  }
  function goConfigure(cfg) {
    var crm = S.crm;
    if (cfg === "marketing") { document.querySelector('.tab[data-tab="marketing"]').click(); return; }
    crm.showSettings();
    setTimeout(function () {
      var card = document.querySelector('[data-ig="' + cfg + '"]');
      if (card) { card.scrollIntoView({ behavior: "smooth", block: "center" }); card.classList.add("is-flash"); }
    }, 700);
  }

  window.CRM_SCHEMA = { mount: mount, unmount: unmount, nodes: NODES.map(function (n) { return n.id; }) };
})();
