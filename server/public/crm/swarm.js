/* StanSmay CRM — екран входу «Swarm Rebuild».
 *
 * ~300 різних термосів, намальованих процедурно на Canvas 2D (без завантаження картинок):
 * 6 моделей × розміри × ~40 кольорів × фактури (матова, глянець, метал, «хаммертон») × візерунки
 * (омбре, леопард, квіти, смуги, клітинка, камуфляж, мармур, блискітки). Кожен — окремий «стікер» з білим контуром і тінню.
 *
 * Хронологія (10 с, лише перший показ за сесію браузера; далі — швидко, ~2.5 с):
 *   0–3 с  поява: термоси виникають у центрі, щільна закручена композиція;
 *   3–7 с  Swarm Rebuild: кожен летить власною дугою до свого місця по периметру (без перетинів — порядок за кутом);
 *   7–10 с форма входу проявляється в звільненому центрі;
 *   далі   легкий дрейф, паралакс за курсором, «дихання» глибини.
 * prefers-reduced-motion — одразу фінальна композиція без руху. Слабкий пристрій — менше об'єктів і нижча щільність пікселів.
 * Спрайти малюються частинами між кадрами (бюджет ~7 мс), тож старт не підвисає.
 */
(function () {
  "use strict";

  var root = document.getElementById("login");
  if (!root) return;
  var canvas = document.createElement("canvas");
  canvas.className = "swarm";
  canvas.setAttribute("aria-hidden", "true");
  var ctx = canvas.getContext && canvas.getContext("2d");
  if (!ctx) return; // без Canvas — звичайна форма, як раніше
  root.insertBefore(canvas, root.firstChild);
  var glow = document.createElement("div");
  glow.className = "login__glow";
  glow.setAttribute("aria-hidden", "true");
  root.insertBefore(glow, canvas.nextSibling);
  var skip = document.createElement("button");
  skip.type = "button";
  skip.className = "swarm-skip";
  skip.textContent = "Пропустити";
  root.appendChild(skip);

  var form = document.getElementById("loginForm");
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)");
  var SEEN = "stanley_crm_swarm_seen";

  // ── Випадковість із зерном: однаковий «рій» при кожному відкритті ──
  function rng(seed) {
    return function () {
      seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
      var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ── Палітра (назви — лише для читабельності) ──
  var COLORS = [
    ["rose quartz", "#e8b7c0"], ["frost", "#dfe6ea"], ["cream", "#efe4cf"], ["black", "#1e1f22"], ["ash", "#9c9a96"],
    ["citron", "#e9e27a"], ["lilac", "#c6b3e2"], ["pool", "#7fc7d9"], ["fuchsia", "#d64a8f"], ["eucalyptus", "#9cbaa2"],
    ["alpine", "#e9ecef"], ["tigerlily", "#f08a4b"], ["hammertone green", "#4c6b4f"], ["polar", "#f4f6f7"], ["stone", "#b9ae9e"],
    ["charcoal", "#3b3d42"], ["navy", "#24365a"], ["sky", "#9ccbea"], ["sage", "#a9b89a"], ["blush", "#f2c6c2"],
    ["lavender", "#b9a8d8"], ["mint", "#a9e0c9"], ["butter", "#f4dc8e"], ["coral", "#ef7d6c"], ["cobalt", "#2f58b8"],
    ["plum", "#6c3a5c"], ["sand", "#d8c3a0"], ["moss", "#6f7f4f"], ["ice", "#cfe7f0"], ["peach", "#f6b996"],
    ["red", "#c23b3b"], ["olive", "#6b6b3a"], ["teal", "#2f7f7a"], ["lemon", "#f3ea9b"], ["berry", "#9b2f5f"],
    ["slate", "#5d6b78"], ["pink", "#f39ac0"], ["aqua", "#5fd0c6"], ["mocha", "#8b6a55"], ["white", "#fbfbfa"],
  ];
  var MODELS = ["quencher", "quencher", "quencher", "iceflow", "classic", "mug", "slim", "jar", "quencher", "slim"];
  var FINISH = ["matte", "matte", "gloss", "gloss", "metal", "hammer"];
  var PATTERN = [null, null, null, null, null, "ombre", "ombre", "leopard", "floral", "stripes", "check", "camo", "marble", "glitter", "chrome"];

  function hex(h) { return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]; }
  function shade(h, k) { // k<0 темніше, k>0 світліше
    var c = hex(h);
    return "rgb(" + c.map(function (v) { return Math.round(k < 0 ? v * (1 + k) : v + (255 - v) * k); }).join(",") + ")";
  }
  function lum(h) { var c = hex(h); return (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255; }

  function makeSpec(i, r) {
    var c = COLORS[Math.floor(r() * COLORS.length)];
    var c2 = COLORS[Math.floor(r() * COLORS.length)];
    var finish = FINISH[Math.floor(r() * FINISH.length)];
    var model = MODELS[Math.floor(r() * MODELS.length)];
    var pattern = PATTERN[Math.floor(r() * PATTERN.length)];
    if (model === "classic" && r() < 0.6) { c = COLORS[12]; finish = "hammer"; pattern = null; }
    if (finish === "metal") pattern = r() < 0.5 ? null : pattern === "chrome" ? null : pattern;
    var lidMode = r();
    return {
      model: model, body: c[1], second: c2[1], finish: finish, pattern: pattern,
      lid: lidMode < 0.55 ? shade(c[1], -0.12) : lidMode < 0.75 ? "#1f2023" : lidMode < 0.9 ? "#f2f1ee" : shade(c2[1], -0.05),
      straw: r() < 0.5 ? shade(c[1], -0.08) : r() < 0.5 ? "#f5f5f2" : "#2a2b2e",
      size: 0.86 + r() * 0.24, flip: r() < 0.5, seed: (i + 1) * 7919,
    };
  }

  // ── Геометрія моделей (умовні одиниці 160×200) ──
  function rr(p, x, y, w, h, rad) {
    rad = Math.min(rad, w / 2, h / 2);
    p.moveTo(x + rad, y); p.lineTo(x + w - rad, y); p.quadraticCurveTo(x + w, y, x + w, y + rad);
    p.lineTo(x + w, y + h - rad); p.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    p.lineTo(x + rad, y + h); p.quadraticCurveTo(x, y + h, x, y + h - rad);
    p.lineTo(x, y + rad); p.quadraticCurveTo(x, y, x + rad, y); p.closePath();
    return p;
  }
  function geom(m) {
    var cx = 70, body = new Path2D(), g = { cx: cx };
    if (m === "quencher") {
      body.moveTo(cx - 38, 60); body.lineTo(cx + 38, 60); body.lineTo(cx + 37, 118);
      body.bezierCurveTo(cx + 34, 150, cx + 27, 168, cx + 26, 186); body.quadraticCurveTo(cx + 25, 194, cx + 16, 194);
      body.lineTo(cx - 16, 194); body.quadraticCurveTo(cx - 25, 194, cx - 26, 186);
      body.bezierCurveTo(cx - 27, 168, cx - 34, 150, cx - 37, 118); body.closePath();
      g.top = 60; g.bottom = 194; g.l = cx - 38; g.r = cx + 38;
      g.lid = rr(new Path2D(), cx - 41, 42, 82, 21, 7); g.rim = [44, 52];
      g.straw = [cx + 8, 4, 8, 44, 0.08];
      g.handle = function (c, col, w) { c.strokeStyle = col; c.lineWidth = w; c.lineCap = "round"; c.beginPath(); c.moveTo(cx + 36, 74); c.bezierCurveTo(cx + 74, 72, cx + 74, 140, cx + 34, 142); c.stroke(); };
    } else if (m === "iceflow") {
      rr(body, cx - 34, 66, 68, 128, 12); g.top = 66; g.bottom = 194; g.l = cx - 34; g.r = cx + 34;
      g.lid = new Path2D(); g.lid.moveTo(cx - 36, 70); g.lid.quadraticCurveTo(cx - 36, 44, cx, 42); g.lid.quadraticCurveTo(cx + 36, 44, cx + 36, 70); g.lid.closePath();
      g.rim = [64, 70]; g.straw = [cx + 14, 26, 9, 22, 0.55];
      g.handle = function (c, col, w) { c.strokeStyle = col; c.lineWidth = w * 0.8; c.lineCap = "round"; c.beginPath(); c.moveTo(cx - 24, 50); c.bezierCurveTo(cx - 24, 14, cx + 24, 14, cx + 24, 50); c.stroke(); };
    } else if (m === "classic") {
      body.moveTo(cx - 32, 78); body.quadraticCurveTo(cx - 32, 62, cx - 18, 60); body.lineTo(cx + 18, 60); body.quadraticCurveTo(cx + 32, 62, cx + 32, 78);
      body.lineTo(cx + 32, 186); body.quadraticCurveTo(cx + 32, 196, cx + 22, 196); body.lineTo(cx - 22, 196); body.quadraticCurveTo(cx - 32, 196, cx - 32, 186); body.closePath();
      g.top = 60; g.bottom = 196; g.l = cx - 32; g.r = cx + 32;
      g.lid = rr(new Path2D(), cx - 27, 16, 54, 46, 8); g.rim = [52, 60]; g.straw = null;
      g.handle = function (c, col, w) { c.strokeStyle = col; c.lineWidth = w * 0.7; c.lineCap = "round"; c.beginPath(); c.moveTo(cx - 31, 92); c.bezierCurveTo(cx - 56, 96, cx - 56, 150, cx - 31, 154); c.stroke(); };
    } else if (m === "mug") {
      rr(body, cx - 44, 96, 88, 98, 14); g.top = 96; g.bottom = 194; g.l = cx - 44; g.r = cx + 44;
      g.lid = rr(new Path2D(), cx - 46, 84, 92, 16, 6); g.rim = [86, 92]; g.straw = null;
      g.handle = function (c, col, w) { c.strokeStyle = col; c.lineWidth = w * 1.1; c.lineCap = "round"; c.beginPath(); c.moveTo(cx + 42, 112); c.bezierCurveTo(cx + 78, 110, cx + 78, 176, cx + 42, 174); c.stroke(); };
    } else if (m === "slim") {
      body.moveTo(cx - 31, 50); body.lineTo(cx + 31, 50); body.lineTo(cx + 24, 188); body.quadraticCurveTo(cx + 23, 195, cx + 15, 195);
      body.lineTo(cx - 15, 195); body.quadraticCurveTo(cx - 23, 195, cx - 24, 188); body.closePath();
      g.top = 50; g.bottom = 195; g.l = cx - 31; g.r = cx + 31;
      g.lid = rr(new Path2D(), cx - 33, 34, 66, 18, 6); g.rim = [36, 44]; g.straw = [cx - 4, 0, 7, 38, -0.06]; g.handle = null;
    } else { // jar
      rr(body, cx - 46, 92, 92, 102, 18); g.top = 92; g.bottom = 194; g.l = cx - 46; g.r = cx + 46;
      g.lid = rr(new Path2D(), cx - 44, 62, 88, 32, 9); g.rim = [66, 90]; g.straw = null; g.handle = null; g.ribs = true;
    }
    g.body = body;
    return g;
  }

  // ── Візерунки (малюються в межах корпусу) ──
  function pattern(c, s, g, r) {
    var w = g.r - g.l, h = g.bottom - g.top, i, x, y;
    switch (s.pattern) {
      case "ombre": {
        var gr = c.createLinearGradient(0, g.top, 0, g.bottom);
        gr.addColorStop(0, s.body); gr.addColorStop(1, s.second);
        c.fillStyle = gr; c.fillRect(g.l, g.top, w, h); break;
      }
      case "leopard":
        for (i = 0; i < 26; i++) {
          x = g.l + r() * w; y = g.top + r() * h;
          c.fillStyle = "rgba(60,38,20,.55)"; c.beginPath(); c.ellipse(x, y, 4 + r() * 3, 3 + r() * 2.5, r() * 3, 0, 7); c.fill();
          c.fillStyle = "rgba(25,18,12,.7)"; c.lineWidth = 1.6; c.strokeStyle = "rgba(25,18,12,.75)";
          c.beginPath(); c.arc(x, y, 6 + r() * 2, r() * 3, r() * 3 + 2.4); c.stroke();
        }
        break;
      case "floral":
        for (i = 0; i < 14; i++) {
          x = g.l + r() * w; y = g.top + r() * h;
          var pc = lum(s.body) > 0.6 ? s.second : "rgba(255,255,255,.85)";
          for (var k = 0; k < 5; k++) { c.fillStyle = pc; c.beginPath(); c.ellipse(x + Math.cos(k * 1.256) * 3.4, y + Math.sin(k * 1.256) * 3.4, 2.6, 1.8, k * 1.256, 0, 7); c.fill(); }
          c.fillStyle = "#f6d36b"; c.beginPath(); c.arc(x, y, 1.6, 0, 7); c.fill();
        }
        break;
      case "stripes":
        c.fillStyle = lum(s.body) > 0.6 ? shade(s.second, -0.1) : "rgba(255,255,255,.75)";
        for (y = g.top + 10; y < g.bottom; y += 15) c.fillRect(g.l, y, w, 5);
        break;
      case "check":
        c.fillStyle = lum(s.body) > 0.55 ? "rgba(30,30,32,.75)" : "rgba(255,255,255,.75)";
        for (y = g.top; y < g.bottom; y += 10) for (x = g.l; x < g.r; x += 10) if (((x - g.l) / 10 + (y - g.top) / 10) % 2 === 0) c.fillRect(x, y, 10, 10);
        break;
      case "camo": {
        var cam = [shade(s.body, -0.3), shade(s.body, 0.25), shade(s.second, -0.2)];
        for (i = 0; i < 22; i++) { c.fillStyle = cam[i % 3]; c.beginPath(); c.ellipse(g.l + r() * w, g.top + r() * h, 6 + r() * 9, 4 + r() * 6, r() * 3, 0, 7); c.fill(); }
        break;
      }
      case "marble":
        c.lineWidth = 1.4;
        for (i = 0; i < 9; i++) {
          c.strokeStyle = i % 2 ? "rgba(255,255,255,.55)" : "rgba(40,40,45,.35)";
          c.beginPath(); x = g.l - 10; y = g.top + r() * h; c.moveTo(x, y);
          for (var t = 0; t < 5; t++) { x += w / 4; c.quadraticCurveTo(x - w / 8, y + (r() - 0.5) * 40, x, y + (r() - 0.5) * 24); }
          c.stroke();
        }
        break;
      case "glitter":
        for (i = 0; i < 160; i++) { c.fillStyle = r() < 0.5 ? "rgba(255,255,255,.8)" : shade(s.second, 0.3); c.fillRect(g.l + r() * w, g.top + r() * h, 1.2, 1.2); }
        break;
      case "chrome": {
        var ch = c.createLinearGradient(g.l, g.top, g.r, g.bottom);
        ch.addColorStop(0, "#d9c7f2"); ch.addColorStop(0.3, "#bfe3ef"); ch.addColorStop(0.55, "#f2d7e6"); ch.addColorStop(0.8, "#c9d6f6"); ch.addColorStop(1, "#e9dcc4");
        c.fillStyle = ch; c.fillRect(g.l, g.top, w, h); break;
      }
    }
  }

  function bodyFill(c, s, g) {
    var w = g.r - g.l;
    if (s.finish === "metal") {
      var m = c.createLinearGradient(g.l, 0, g.r, 0);
      m.addColorStop(0, "#8d9196"); m.addColorStop(0.2, "#e4e6e8"); m.addColorStop(0.42, "#a9adb2"); m.addColorStop(0.62, "#f3f4f5"); m.addColorStop(1, "#7c8086");
      c.fillStyle = m;
    } else c.fillStyle = s.body;
    c.fill(g.body);
    c.save(); c.clip(g.body);
    if (s.finish === "metal" && s.pattern === null) { c.globalAlpha = 0.25; c.fillStyle = s.body; c.fillRect(g.l, g.top, w, g.bottom - g.top); c.globalAlpha = 1; }
    return w;
  }

  // Об'єм циліндра: тінь по краях, відблиск; глянець — яскрава смуга; хаммертон — крапчастість.
  function volume(c, s, g, r) {
    var w = g.r - g.l, sh = c.createLinearGradient(g.l, 0, g.r, 0);
    var hi = s.finish === "gloss" ? 0.34 : s.finish === "matte" ? 0.12 : 0.22;
    sh.addColorStop(0, "rgba(0,0,0,.34)"); sh.addColorStop(0.16, "rgba(0,0,0,.06)"); sh.addColorStop(0.3, "rgba(255,255,255," + hi + ")");
    sh.addColorStop(0.42, "rgba(255,255,255,0)"); sh.addColorStop(0.78, "rgba(0,0,0,.1)"); sh.addColorStop(1, "rgba(0,0,0,.42)");
    c.fillStyle = sh; c.fillRect(g.l, g.top, w, g.bottom - g.top);
    if (s.finish === "gloss") {
      var sp = c.createLinearGradient(g.l + w * 0.2, 0, g.l + w * 0.34, 0);
      sp.addColorStop(0, "rgba(255,255,255,0)"); sp.addColorStop(0.5, "rgba(255,255,255,.55)"); sp.addColorStop(1, "rgba(255,255,255,0)");
      c.fillStyle = sp; c.fillRect(g.l + w * 0.2, g.top + 6, w * 0.14, g.bottom - g.top - 16);
    }
    if (s.finish === "hammer") for (var i = 0; i < 220; i++) {
      c.fillStyle = r() < 0.5 ? "rgba(255,255,255,.12)" : "rgba(0,0,0,.14)";
      c.beginPath(); c.arc(g.l + r() * w, g.top + r() * (g.bottom - g.top), 0.8 + r() * 1.4, 0, 7); c.fill();
    }
    // Нижня тінь корпусу
    var bt = c.createLinearGradient(0, g.bottom - 22, 0, g.bottom);
    bt.addColorStop(0, "rgba(0,0,0,0)"); bt.addColorStop(1, "rgba(0,0,0,.22)");
    c.fillStyle = bt; c.fillRect(g.l, g.bottom - 22, w, 22);
  }

  function drawTumbler(c, s) {
    var g = geom(s.model), r = rng(s.seed);
    var handleCol = s.finish === "metal" ? "#a6aaaf" : shade(s.body, -0.06);
    // Ручка — за корпусом
    if (g.handle) { g.handle(c, shade(s.body, -0.32), 13); g.handle(c, handleCol, 10); }
    // Соломинка
    if (g.straw) {
      c.save(); c.translate(g.straw[0] + g.straw[2] / 2, g.straw[1] + g.straw[3]); c.rotate(g.straw[4]);
      var sg = c.createLinearGradient(-g.straw[2] / 2, 0, g.straw[2] / 2, 0);
      sg.addColorStop(0, shade(s.straw.charAt(0) === "#" ? s.straw : "#888888", -0.25)); sg.addColorStop(0.4, s.straw); sg.addColorStop(1, shade(s.straw.charAt(0) === "#" ? s.straw : "#888888", -0.3));
      c.fillStyle = sg; c.fill(rr(new Path2D(), -g.straw[2] / 2, -g.straw[3], g.straw[2], g.straw[3] + 4, 3)); c.restore();
    }
    bodyFill(c, s, g);
    if (s.pattern && s.finish !== "metal") pattern(c, s, g, r);
    else if (s.pattern && s.finish === "metal" && s.pattern !== "ombre") { c.globalAlpha = 0.6; pattern(c, s, g, r); c.globalAlpha = 1; }
    volume(c, s, g, r);
    // Табличка-логотип: проста металева пластинка (без чужого знака)
    var pw = Math.min(22, (g.r - g.l) * 0.32), py = g.top + Math.min(26, (g.bottom - g.top) * 0.22);
    c.fillStyle = lum(s.body) > 0.6 && s.finish !== "metal" ? "rgba(40,40,44,.55)" : "rgba(255,255,255,.7)";
    c.fill(rr(new Path2D(), g.cx - pw / 2, py, pw, pw * 0.42, 2));
    c.restore(); // кліп корпусу
    // Кришка
    var lg = c.createLinearGradient(g.l - 4, 0, g.r + 4, 0);
    lg.addColorStop(0, shade(s.lid.charAt(0) === "#" ? s.lid : "#777777", -0.3)); lg.addColorStop(0.32, s.lid); lg.addColorStop(1, shade(s.lid.charAt(0) === "#" ? s.lid : "#777777", -0.38));
    c.fillStyle = lg; c.fill(g.lid);
    c.save(); c.clip(g.lid);
    c.fillStyle = "rgba(255,255,255,.16)"; c.fillRect(0, g.rim[0], 200, 2);
    if (g.ribs) for (var x = g.l; x < g.r; x += 5) { c.fillStyle = "rgba(0,0,0,.16)"; c.fillRect(x, 60, 1.6, 40); }
    c.restore();
    // Тонка лінія між кришкою й корпусом
    c.fillStyle = "rgba(0,0,0,.25)"; c.fillRect(g.l + 2, g.top - 1, g.r - g.l - 4, 2);
  }

  // Стікер: малюємо термос, обводимо білим контуром (зсуви силуету), «запікаємо» м'яку тінь.
  function makeSprite(s, px) {
    var base = 160, k = px / 200, pad = 12;
    var W = Math.ceil(base * k + pad * 2 * k + 8), H = Math.ceil(px + pad * 2 * k + 8);
    var a = document.createElement("canvas"); a.width = W; a.height = H;
    var ac = a.getContext("2d");
    ac.translate(W / 2, H / 2); if (s.flip) ac.scale(-1, 1); ac.scale(k * s.size, k * s.size); ac.translate(-80, -100);
    drawTumbler(ac, s);
    var o = document.createElement("canvas"); o.width = W; o.height = H;
    var oc = o.getContext("2d"), rad = Math.max(1.5, 4.2 * k);
    for (var i = 0; i < 16; i++) oc.drawImage(a, Math.cos(i * 0.3927) * rad, Math.sin(i * 0.3927) * rad);
    oc.globalCompositeOperation = "source-in"; oc.fillStyle = "#fbfbf9"; oc.fillRect(0, 0, W, H);
    var out = document.createElement("canvas"); out.width = W; out.height = H;
    var tc = out.getContext("2d");
    tc.shadowColor = "rgba(0,0,0,.42)"; tc.shadowBlur = 9 * k + 2; tc.shadowOffsetY = 4 * k + 1;
    tc.drawImage(o, 0, 0); tc.shadowColor = "transparent"; tc.drawImage(a, 0, 0);
    return out;
  }

  // ── Сцена ──
  var W = 0, H = 0, DPR = 1, objs = [], N = 300, baseH = 120;
  var raf = 0, running = false, clock = 0, last = 0, speed = 1, formShown = false, built = 0, slowFrames = 0;
  var mouse = { x: 0, y: 0, tx: 0, ty: 0 };
  var genQueue = [];

  function lowEnd() {
    var mem = navigator.deviceMemory || 8, cpu = navigator.hardwareConcurrency || 8;
    return mem <= 3 || cpu <= 3;
  }

  function excl() {
    var fr = form.getBoundingClientRect(), rr0 = root.getBoundingClientRect();
    var fw = Math.max(fr.width, Math.min(400, W - 32)), fh = Math.max(fr.height, 440);
    var cx = W / 2, cy = fr.height ? fr.top - rr0.top + fr.height / 2 : H / 2;
    var m = Math.max(18, Math.min(W, H) * 0.035);
    return { x0: cx - fw / 2 - m, x1: cx + fw / 2 + m, y0: cy - fh / 2 - m, y1: cy + fh / 2 + m, cx: cx, cy: cy };
  }

  // Цілі по периметру: «джитер»-сітка навколо вільного центру; ближче до країв — більші (глибина як у тунелі).
  function targets(n, r) {
    var ex = excl(), pts = [], area = W * H - (ex.x1 - ex.x0) * (ex.y1 - ex.y0);
    var cell = Math.sqrt(Math.max(area, W * H * 0.3) / (n * 1.04));
    var ox = -cell * 0.35, oy = -cell * 0.35;
    for (var y = oy; y < H + cell * 0.3; y += cell) for (var x = ox; x < W + cell * 0.3; x += cell) {
      var px = x + cell / 2 + (r() - 0.5) * cell * 0.7, py = y + cell / 2 + (r() - 0.5) * cell * 0.7;
      var pad = baseH * 0.32;
      if (px > ex.x0 - pad && px < ex.x1 + pad && py > ex.y0 - pad && py < ex.y1 + pad) continue;
      pts.push({ x: px, y: py });
    }
    while (pts.length > n) pts.splice(Math.floor(r() * pts.length), 1);
    var maxD = Math.hypot(Math.max(ex.cx, W - ex.cx), Math.max(ex.cy, H - ex.cy));
    pts.forEach(function (p) {
      p.a = Math.atan2(p.y - ex.cy, p.x - ex.cx);
      p.d = Math.hypot(p.x - ex.cx, p.y - ex.cy) / maxD;
    });
    return { pts: pts, ex: ex };
  }

  function layout(rebuildSprites) {
    var rect = root.getBoundingClientRect();
    W = Math.max(320, rect.width); H = Math.max(480, rect.height);
    var cap = lowEnd() ? 1 : 1.75;
    DPR = Math.min(window.devicePixelRatio || 1, cap);
    canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
    canvas.style.width = W + "px"; canvas.style.height = H + "px";
    baseH = Math.max(58, Math.min(132, Math.min(W, H) * 0.145));
    var small = W < 700;
    var want = lowEnd() ? 140 : small ? 170 : 300;
    var r = rng(20260216), t = targets(want, r);
    var pts = t.pts.slice().sort(function (a, b) { return a.a - b.a; });
    if (!rebuildSprites && objs.length) {
      // Зміна розміру вікна: ті самі термоси м'яко переїжджають на нові місця.
      pts = pts.slice(0, objs.length);
      objs.forEach(function (o, i) { var p = pts[i % pts.length]; o.ox = o.x; o.oy = o.y; o.tx = p.x; o.ty = p.y; o.moveT = clock; });
      return;
    }
    N = pts.length; objs = []; genQueue = [];
    var R = Math.min(W, H) * (small ? 0.2 : 0.17);
    for (var i = 0; i < N; i++) {
      var p = pts[i], z = Math.min(1.12, 0.4 + Math.pow(p.d, 0.9) * 0.74 + (r() - 0.5) * 0.12);
      var spec = makeSpec(i, r);
      var cr = R * Math.sqrt(0.08 + r() * 0.92);
      var o = {
        spec: spec, z: z, sprite: null,
        tx: p.x, ty: p.y, trot: (r() - 0.5) * 0.7,
        ca: p.a + (r() - 0.5) * 0.5, cr: cr, crot: (r() - 0.5) * 1.1,
        spawn: 0.15 + Math.pow(i / N, 0.9) * 2.2 + r() * 0.35,
        fly: 3 + ((p.a + Math.PI) / (Math.PI * 2)) * 0.75 + (1 - p.d) * 0.3 + r() * 0.2,
        dur: 2.25 + r() * 0.5, spin: (r() - 0.5) * 1.2, bend: 0.28 + r() * 0.18,
        ph: r() * 6.283, ph2: r() * 6.283, f: 0.7 + r() * 0.6, amp: 3 + r() * 5, x: p.x, y: p.y,
      };
      objs.push(o);
    }
    // Порядок малювання: дальні (менші) спершу
    objs.sort(function (a, b) { return a.z - b.z; });
    // Черга генерації: у порядку появи
    genQueue = objs.slice().sort(function (a, b) { return a.spawn - b.spawn; });
    built = 0;
  }

  function buildSome(budgetMs) {
    var t0 = performance.now();
    while (genQueue.length && performance.now() - t0 < budgetMs) {
      var o = genQueue.shift();
      o.sprite = makeSprite(o.spec, Math.max(40, Math.round(baseH * o.z * DPR)));
      built++;
    }
  }

  function easeIO(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function easeOutBack(t) { var c1 = 1.5, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); }
  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

  function frame(now) {
    if (!running) return;
    raf = requestAnimationFrame(frame);
    var dt = Math.min(0.05, (now - (last || now)) / 1000);
    last = now;
    clock += dt * speed;
    // Повільні кадри рахуємо лише коли спрайти вже готові (їх малювання — разове).
    if (!genQueue.length && dt > 0.034 && !document.hidden) slowFrames++; else if (dt < 0.02 && slowFrames > 0) slowFrames--;
    if (genQueue.length) buildSome(clock < 3 ? 7 : 12);
    draw(clock, now / 1000);
    if (!formShown && clock >= 7) showForm();
    if (slowFrames > 90) { slowFrames = 0; degrade(); }
  }

  // Повільний пристрій: нижча щільність пікселів і менше дальніх об'єктів.
  function degrade() {
    if (DPR > 1) { DPR = 1; canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR); return; }
    if (objs.length > 120) objs.splice(0, Math.floor(objs.length * 0.2)); // спершу найдальші (найменші)
  }

  function centerOf(o, t) {
    var swirl = t * 0.32;
    var a = o.ca + swirl, ex = objs.ex || null;
    return { x: W / 2 + Math.cos(a) * o.cr * 1.25, y: (ex ? ex.cy : H / 2) + Math.sin(a) * o.cr, rot: o.crot + swirl * 0.6 };
  }

  function draw(t, wall) {
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.clearRect(0, 0, W, H);
    mouse.x += (mouse.tx - mouse.x) * 0.05; mouse.y += (mouse.ty - mouse.y) * 0.05;
    var still = reduce && reduce.matches;
    for (var i = 0; i < objs.length; i++) {
      var o = objs[i];
      if (!o.sprite || t < o.spawn) continue;
      var x, y, rot, sc, al = 1, z = o.z;
      if (t < o.fly) { // фаза 1: щільний закручений центр
        var c0 = centerOf(o, t), pop = clamp01((t - o.spawn) / 0.6);
        x = c0.x; y = c0.y; rot = c0.rot; sc = 0.62 * easeOutBack(pop); al = clamp01((t - o.spawn) / 0.25);
      } else if (t < o.fly + o.dur) { // фаза 2: дуга до місця на периметрі
        var e = easeIO((t - o.fly) / o.dur), s0 = centerOf(o, o.fly);
        var mx = (s0.x + o.tx) / 2, my = (s0.y + o.ty) / 2, dx = o.tx - s0.x, dy = o.ty - s0.y;
        var cx = mx - dy * o.bend, cy = my + dx * o.bend, u = 1 - e;
        x = u * u * s0.x + 2 * u * e * cx + e * e * o.tx; y = u * u * s0.y + 2 * u * e * cy + e * e * o.ty;
        rot = s0.rot + (o.trot - s0.rot) * e + Math.sin(e * Math.PI) * o.spin; sc = 0.62 + (1 - 0.62) * e;
      } else { // фаза 4: легкий дрейф
        var k = still ? 0 : clamp01((t - o.fly - o.dur) / 1.5);
        x = o.tx; y = o.ty;
        if (o.moveT !== undefined) { var mv = easeIO(clamp01((t - o.moveT) / 0.9)); x = o.ox + (o.tx - o.ox) * mv; y = o.oy + (o.ty - o.oy) * mv; o.x = x; o.y = y; }
        x += (Math.sin(wall * 0.35 * o.f + o.ph) * o.amp + mouse.x * 14) * z * k;
        y += (Math.cos(wall * 0.3 * o.f + o.ph2) * o.amp + mouse.y * 10) * z * k;
        rot = o.trot + Math.sin(wall * 0.25 * o.f + o.ph) * 0.035 * k;
        sc = 1 + Math.sin(wall * 0.2 * o.f + o.ph2) * 0.018 * k;
      }
      if (o.moveT === undefined) { o.x = x; o.y = y; }
      var img = o.sprite, hw = img.width / DPR / 2, hh = img.height / DPR / 2;
      ctx.globalAlpha = al * (0.72 + 0.28 * Math.min(1, z));
      ctx.setTransform(DPR * sc * Math.cos(rot), DPR * sc * Math.sin(rot), -DPR * sc * Math.sin(rot), DPR * sc * Math.cos(rot), x * DPR, y * DPR);
      ctx.drawImage(img, -hw, -hh, hw * 2, hh * 2);
    }
    ctx.globalAlpha = 1;
  }

  function showForm() {
    formShown = true;
    root.classList.add("is-in");
    skip.hidden = true;
    try { sessionStorage.setItem(SEEN, "1"); } catch (e) { /* приватний режим */ }
    setTimeout(function () { var f = document.getElementById("loginName"); if (f && document.activeElement === document.body) f.focus({ preventScroll: true }); }, 900);
  }

  function skipIntro() {
    if (formShown) return;
    while (genQueue.length) buildSome(1000);
    clock = Math.max(clock, 7 + 2.8 + 0.2); // одразу фінальна композиція
    objs.forEach(function (o) { o.spawn = Math.min(o.spawn, 0); });
    showForm();
  }

  function start() {
    if (running) return;
    // Без анімації переходу: форма має зникнути миттєво, а не «мерехтіти».
    root.classList.add("swarm-init", "swarm-on");
    root.classList.remove("is-in");
    void form.offsetWidth;
    requestAnimationFrame(function () { root.classList.remove("swarm-init"); });
    formShown = false; clock = 0; last = 0; slowFrames = 0;
    var seen = false;
    try { seen = sessionStorage.getItem(SEEN) === "1"; } catch (e) { /* */ }
    speed = seen ? 4 : 1;
    skip.hidden = !!(reduce && reduce.matches);
    // Розмір форми потрібен для вільного центру — міряємо, поки вона прозора.
    layout(true);
    objs.ex = excl();
    running = true;
    if (reduce && reduce.matches) {
      while (genQueue.length) buildSome(1000);
      clock = 11; showForm(); draw(clock, 0); running = false; return;
    }
    raf = requestAnimationFrame(frame);
  }

  function stop() {
    running = false;
    cancelAnimationFrame(raf);
    root.classList.remove("swarm-on", "is-in");
    objs = []; genQueue = [];
    canvas.width = 1; canvas.height = 1; // звільнити пам'ять
  }

  skip.addEventListener("click", skipIntro);
  root.addEventListener("keydown", function (e) { if (!formShown && (e.key === "Escape" || e.key === "Enter" || e.key === " ")) { e.preventDefault(); skipIntro(); } });
  root.addEventListener("pointermove", function (e) {
    if (e.pointerType !== "mouse") return;
    mouse.tx = (e.clientX / W - 0.5) * 2; mouse.ty = (e.clientY / H - 0.5) * 2;
  });
  var rz = 0;
  window.addEventListener("resize", function () {
    if (root.hidden || !objs.length) return;
    clearTimeout(rz);
    rz = setTimeout(function () {
      var prevW = W, prevH = H;
      layout(false);
      canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
      objs.ex = excl();
      if (Math.abs(prevW - W) > 1 || Math.abs(prevH - H) > 1) { if (!running) draw(clock, 0); }
    }, 150);
  });
  document.addEventListener("visibilitychange", function () {
    if (root.hidden) return;
    if (document.hidden) { if (running) { running = false; cancelAnimationFrame(raf); } }
    else if (objs.length && !(reduce && reduce.matches)) { running = true; last = 0; raf = requestAnimationFrame(frame); }
  });

  // Екран входу показує / ховає app.js через атрибут hidden.
  function sync() { if (root.hidden) stop(); else start(); }
  new MutationObserver(sync).observe(root, { attributes: true, attributeFilter: ["hidden"] });
  if (!root.hidden) start();

  window.CRM_SWARM = { start: start, stop: stop, skip: skipIntro, stats: function () { return { objects: objs.length, built: built, dpr: DPR, clock: clock, formShown: formShown }; } };
})();
