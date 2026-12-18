/* StanSmay CRM — сезонний ефект (зима, весна, літо, осінь) у фоні CRM після входу.
 *
 * Пора року — за датою в Києві: зима — гру/січ/лют, весна — бер/кві/тра, літо — чер/лип/сер, осінь — вер/жов/лис.
 * Особисті налаштування (/me/prefs, i18n.js): season = null («Авто») | winter | spring | summer | autumn | off,
 * seasonLevel = null/"subtle" («Ледь помітно», удвічі менше об'єктів) | "normal" («Звичайно»: до 60 на комп'ютері, 25 на телефоні).
 * Чисті функції (seasonOf, resolve, limit) працюють і без браузера — їх перевіряє `npm run test:seasons`.
 *
 * Малюнок — Canvas 2D, усе процедурно (без картинок): сніжинки-точки й шестипроменеві кристали; пелюстки й квіти вишні;
 * насіння кульбаби; листя клена, дуба, берези й гінкго (градієнт, жилки, зворотний бік). 3 шари глибини (далекий — дрібний
 * і трохи розмитий, близький — великий і не у фокусі), вітер = бриз + рідкі пориви фронтом + завихрення (simplex/curl noise).
 * Цей самий файл запускається як Web Worker і малює в OffscreenCanvas (CSP: воркер із нашого ж адреса, без blob:);
 * без OffscreenCanvas — у основному потоці. Шар «за картками» + «ледь помітно поверх» (лише різкі шари, 35 %), кліки не ловить.
 * Пауза: прихована вкладка, на телефоні — відкрита нижня панель. prefers-reduced-motion — вимкнено. Слабкий пристрій
 * (< 40 кадрів/с у перші секунди) — удвічі менше, далі вимкнено до кінця сесії. Екран входу (swarm.js) не чіпає.
 */
(function (root) {
  "use strict";

  var SEASONS = ["winter", "spring", "summer", "autumn"];
  var BY_MONTH = ["winter", "winter", "spring", "spring", "spring", "summer", "summer", "summer", "autumn", "autumn", "autumn", "winter"];
  var KYIV = null;
  try { KYIV = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Kyiv", month: "numeric" }); } catch (e) { KYIV = null; }

  /** Місяць (1–12) у Києві. Без підтримки часових поясів — UTC+2 (помилка можлива лише в першу годину місяця влітку). */
  function kyivMonth(d) {
    if (KYIV) return Number(KYIV.format(d));
    return new Date(d.getTime() + 2 * 3600 * 1000).getUTCMonth() + 1;
  }
  /** Дата → пора року в Києві. */
  function seasonOf(d) { return BY_MONTH[kyivMonth(d || new Date()) - 1]; }
  /** Налаштування користувача → пора року для показу або null (вимкнено). */
  function resolve(pref, d) {
    if (pref === "off") return null;
    return SEASONS.indexOf(pref) >= 0 ? pref : seasonOf(d);
  }
  /** Скільки об'єктів: «Звичайно» — 60 на комп'ютері, 25 на телефоні; «Ледь помітно» — удвічі менше. */
  function limit(level, phone) {
    var n = phone ? 25 : 60;
    return level === "normal" ? n : Math.floor(n / 2);
  }

  var api = { seasons: SEASONS, seasonOf: seasonOf, resolve: resolve, limit: limit, refresh: function () {}, state: function () { return null; } };
  root.CRM_SEASONS = api;
  var IS_WORKER = typeof root.document === "undefined" && typeof root.importScripts === "function";
  if (!root.document && !IS_WORKER) return; // тести у vm — лише чисті функції
  var G = root;

  // ══ Рушій: шум, вітер, форми, спрайти, симуляція (однаковий у воркері й у вікні) ══

  // ── Випадковість із зерном ──
  function rng(seed) {
    return function () {
      seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
      var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ── Simplex noise 3D (алгоритм Перліна/Густавсона, написано з нуля) ──
  var GRAD = [1,1,0, -1,1,0, 1,-1,0, -1,-1,0, 1,0,1, -1,0,1, 1,0,-1, -1,0,-1, 0,1,1, 0,-1,1, 0,1,-1, 0,-1,-1];
  function makeNoise(rand) {
    var p = new Uint8Array(256), perm = new Uint8Array(512), pm12 = new Uint8Array(512), i;
    for (i = 0; i < 256; i++) p[i] = i;
    for (i = 255; i > 0; i--) { var j = Math.floor(rand() * (i + 1)), s = p[i]; p[i] = p[j]; p[j] = s; }
    for (i = 0; i < 512; i++) { perm[i] = p[i & 255]; pm12[i] = perm[i] % 12; }
    var F3 = 1 / 3, G3 = 1 / 6;
    return function (x, y, z) {
      var s = (x + y + z) * F3, i = Math.floor(x + s), j = Math.floor(y + s), k = Math.floor(z + s);
      var t = (i + j + k) * G3, x0 = x - (i - t), y0 = y - (j - t), z0 = z - (k - t);
      var i1, j1, k1, i2, j2, k2;
      if (x0 >= y0) {
        if (y0 >= z0) { i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 1; k2 = 0; }
        else if (x0 >= z0) { i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 0; k2 = 1; }
        else { i1 = 0; j1 = 0; k1 = 1; i2 = 1; j2 = 0; k2 = 1; }
      } else {
        if (y0 < z0) { i1 = 0; j1 = 0; k1 = 1; i2 = 0; j2 = 1; k2 = 1; }
        else if (x0 < z0) { i1 = 0; j1 = 1; k1 = 0; i2 = 0; j2 = 1; k2 = 1; }
        else { i1 = 0; j1 = 1; k1 = 0; i2 = 1; j2 = 1; k2 = 0; }
      }
      var x1 = x0 - i1 + G3, y1 = y0 - j1 + G3, z1 = z0 - k1 + G3;
      var x2 = x0 - i2 + 2 * G3, y2 = y0 - j2 + 2 * G3, z2 = z0 - k2 + 2 * G3;
      var x3 = x0 - 1 + 3 * G3, y3 = y0 - 1 + 3 * G3, z3 = z0 - 1 + 3 * G3;
      var ii = i & 255, jj = j & 255, kk = k & 255, n = 0, tt, g;
      tt = 0.6 - x0 * x0 - y0 * y0 - z0 * z0;
      if (tt > 0) { g = pm12[ii + perm[jj + perm[kk]]] * 3; tt *= tt; n += tt * tt * (GRAD[g] * x0 + GRAD[g + 1] * y0 + GRAD[g + 2] * z0); }
      tt = 0.6 - x1 * x1 - y1 * y1 - z1 * z1;
      if (tt > 0) { g = pm12[ii + i1 + perm[jj + j1 + perm[kk + k1]]] * 3; tt *= tt; n += tt * tt * (GRAD[g] * x1 + GRAD[g + 1] * y1 + GRAD[g + 2] * z1); }
      tt = 0.6 - x2 * x2 - y2 * y2 - z2 * z2;
      if (tt > 0) { g = pm12[ii + i2 + perm[jj + j2 + perm[kk + k2]]] * 3; tt *= tt; n += tt * tt * (GRAD[g] * x2 + GRAD[g + 1] * y2 + GRAD[g + 2] * z2); }
      tt = 0.6 - x3 * x3 - y3 * y3 - z3 * z3;
      if (tt > 0) { g = pm12[ii + 1 + perm[jj + 1 + perm[kk + 1]]] * 3; tt *= tt; n += tt * tt * (GRAD[g] * x3 + GRAD[g + 1] * y3 + GRAD[g + 2] * z3); }
      return 32 * n; // ≈ [-1, 1]
    };
  }

  function smooth(a, b, x) { var t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }

  // ── Вітер: бриз, що повільно «дихає», рідкі м'які пориви, які проходять екран фронтом, і завихрення ──
  function Wind(rand, noise) {
    this.r = rand; this.n = noise; this.t = 0;
    this.gusts = []; this.next = 5 + rand() * 6;
  }
  Wind.prototype.step = function (dt) {
    this.t += dt;
    if (this.t > this.next) {
      var dir = this.r() < 0.78 ? 1 : -1; // переважно в один бік — як справжній вітер
      this.gusts.push({ t0: this.t, dur: 4 + this.r() * 4, amp: dir * (35 + this.r() * 55), lift: 8 + this.r() * 14 });
      this.next = this.t + 9 + this.r() * 14;
    }
    this.gusts = this.gusts.filter(function (g) { return this.t - g.t0 < g.dur + 2.5; }, this);
  };
  /** Пориви на висоті екрана: фронт іде зліва направо (або навпаки) — частинки підхоплюються не одночасно. */
  Wind.prototype.gustAt = function (xn) {
    var gx = 0, gl = 0;
    for (var i = 0; i < this.gusts.length; i++) {
      var g = this.gusts[i], lag = (g.amp > 0 ? xn : 1 - xn) * 1.6;
      var u = (this.t - g.t0 - lag) / g.dur;
      if (u <= 0 || u >= 1) continue;
      var env = u < 0.3 ? smooth(0, 0.3, u) : 1 - smooth(0.3, 1, u);
      gx += g.amp * env; gl += g.lift * env * env;
    }
    return { x: gx, lift: gl };
  };
  Wind.prototype.breeze = function () { return 10 + 12 * this.n(this.t * 0.045, 7.3, 1.1); };
  /** Локальне завихрення (curl від поля шуму) — частинки розходяться, а не падають строєм. */
  Wind.prototype.curl = function (x, y, out) {
    var s = 0.0022, e = 1.5, tz = this.t * 0.07, n = this.n;
    var dy = (n(x * s, (y + e) * s, tz) - n(x * s, (y - e) * s, tz)) / (2 * e);
    var dx = (n((x + e) * s, y * s, tz) - n((x - e) * s, y * s, tz)) / (2 * e);
    out.x = dy * 9000; out.y = -dx * 9000;
    return out;
  };

  // ── Шари глибини: далекий (малий, повільний, прозорий, трохи розмитий), середній (різкий), близький (великий, не у фокусі) ──
  var LAYERS = [
    { share: 0.46, scale: 0.55, speed: 0.55, alpha: 0.5, blur: 1 },
    { share: 0.40, scale: 1.0, speed: 1.0, alpha: 0.88, blur: 0 },
    { share: 0.14, scale: 1.75, speed: 1.45, alpha: 0.5, blur: 2 },
  ];

  // ── Палітри ──
  var PAL = {
    winter: {
      light: { flake: [150, 172, 196], core: [236, 242, 249], glow: 0.0 },
      dark: { flake: [236, 243, 255], core: [255, 255, 255], glow: 0.35 },
    },
    autumn: {
      // охра, бордо, золото, мідь, іржа, клен-червоний; гінкго — окремо, яскраве золото
      leaves: ["#C8902E", "#7E2533", "#D9A62B", "#B5602E", "#C4542A", "#A8322A", "#9C6B2F"],
      ginkgo: ["#E3B23C", "#D9A62B"],
      dark: { mult: 0.82, alpha: 0.78 },
    },
  };

  // ── Форми (одиниці: довжина листка = 1, черешок унизу, вершина вгорі; центр у (0,0)) ──
  function poly(ctx, pts) { ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]); ctx.closePath(); }

  var SHAPES = {
    maple: function (v) { // гострий клен: 5 широких лопатей із загостреними кінчиками й кількома великими зубцями
      var c = [0, 0.1], lobes = [[0, 0.5], [0.96, 0.46], [-0.96, 0.46], [1.98, 0.3], [-1.98, 0.3]], pts = [], N = 420;
      function bump(d, w, p) { var x = Math.abs(d) / w; return x >= 1 ? 0 : Math.pow(1 - x, p); }
      for (var i = 0; i < N; i++) {
        var th = -Math.PI + (i / N) * Math.PI * 2, r = 0.12;
        for (var k = 0; k < lobes.length; k++) {
          var d = th - lobes[k][0], L = lobes[k][1] * (1 + (v - 0.5) * 0.08), wd = k < 3 ? 0.62 : 0.55;
          r = Math.max(r, 0.12 + L * (0.55 * Math.pow(Math.max(0, Math.cos(d / wd * 1.5707)), 0.9) + 0.45 * bump(d, 0.16, 1.6)));
          r = Math.max(r, 0.12 + L * 0.78 * bump(d - 0.33, 0.1, 1.4), 0.12 + L * 0.78 * bump(d + 0.33, 0.1, 1.4));
        }
        var notch = Math.exp(-Math.pow((Math.abs(th) - Math.PI) / 0.25, 2)) * 0.1;
        r = Math.max(0.06, r - notch);
        pts.push([c[0] + Math.sin(th) * r, c[1] - Math.cos(th) * r]);
      }
      return {
        outline: pts,
        veins: lobes.map(function (l) { return [[c[0], c[1]], [c[0] + Math.sin(l[0]) * (0.1 + l[1] * 0.95), c[1] - Math.cos(l[0]) * (0.1 + l[1] * 0.95)]]; }),
        stem: [[0, 0.1], [0.015, 0.32], [0.04, 0.47]],
      };
    },
    oak: function (v) { // дуб звичайний: заокруглені лопаті, трохи несиметричні
      var L = [], R = [], N = 120, base = 0.4, tip = -0.5;
      function w(t, ph) {
        var env = 0.25 * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.9)), 0.85);
        var lobe = Math.pow(Math.abs(Math.sin(Math.PI * (t * 4.6 + ph))), 0.55);
        return env * (0.5 + 0.5 * lobe) + 0.012;
      }
      for (var i = 0; i <= N; i++) {
        var t = i / N, y = base + (tip - base) * t;
        L.push([-w(t, 0.25 + v * 0.1), y]); R.push([w(t, 0.12 + v * 0.1), y]);
      }
      var veins = [[[0, base], [0, tip + 0.04]]];
      for (var k = 0; k < 4; k++) {
        var tt = (k + 0.25) / 4.6, yy = base + (tip - base) * tt;
        veins.push([[0, yy + 0.06], [-w(tt, 0.25) * 0.85, yy]]); veins.push([[0, yy + 0.05], [w(tt + 0.03, 0.12) * 0.85, yy - 0.01]]);
      }
      return { outline: L.concat(R.reverse()), veins: veins, stem: [[0, base], [-0.01, 0.47], [0.005, 0.52]] };
    },
    birch: function (v) { // береза: ромбічно-яйцеподібний, загострений, двопилчастий край
      var L = [], R = [], N = 140, base = 0.34, tip = -0.5;
      function w(t) {
        var env = 0.3 * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.62)), 1.05);
        var saw = t > 0.06 && t < 0.96 ? 1 - 0.07 * ((t * 23) % 1) - 0.03 * ((t * 11.5) % 1) : 1;
        return env * saw + 0.004;
      }
      for (var i = 0; i <= N; i++) { var t = i / N, y = base + (tip - base) * t; L.push([-w(t) * (1 + v * 0.06), y]); R.push([w(t), y]); }
      var veins = [[[0, base], [0, tip + 0.03]]];
      for (var k = 1; k <= 6; k++) {
        var tt = k / 7.5, yy = base + (tip - base) * tt;
        veins.push([[0, yy], [-w(tt + 0.08) * 0.9, yy - 0.09]]); veins.push([[0, yy], [w(tt + 0.08) * 0.9, yy - 0.09]]);
      }
      return { outline: L.concat(R.reverse()), veins: veins, stem: [[0, base], [0.01, 0.44], [0.03, 0.52]] };
    },
    ginkgo: function (v) { // гінкго: віяло з хвилястим краєм і виїмкою посередині
      var p0 = [0, 0.4], pts = [], N = 160, a = 0.95;
      pts.push([p0[0] - 0.012, p0[1]]);
      for (var i = 0; i <= N; i++) {
        var th = -a + (i / N) * 2 * a;
        var r = 0.74 - 0.2 * Math.exp(-Math.pow(th / 0.075, 2)) * (0.8 + v * 0.4) + 0.015 * Math.sin(th * 21 + v * 3) - 0.1 * Math.pow(Math.abs(th) / a, 4);
        pts.push([p0[0] + Math.sin(th) * r, p0[1] - Math.cos(th) * r]);
      }
      pts.push([p0[0] + 0.012, p0[1]]);
      var veins = [];
      for (var k = -7; k <= 7; k++) { var tk = (k / 7.5) * a; veins.push([[p0[0], p0[1]], [p0[0] + Math.sin(tk) * 0.62, p0[1] - Math.cos(tk) * 0.62]]); }
      return { outline: pts, veins: veins, stem: [[0, 0.4], [0.01, 0.48], [0.03, 0.56]], fine: true };
    },
  };

  /** Сніжинка-кристал: 6 променів із гілочками; v — варіант (форма різна). */
  function crystal(ctx, rand, s, color, core) {
    var branches = [], nb = 2 + Math.floor(rand() * 3), plate = rand() < 0.35;
    for (var b = 0; b < nb; b++) branches.push({ at: 0.28 + (b / nb) * 0.55 + rand() * 0.06, len: 0.18 + rand() * 0.26, ang: 0.85 + rand() * 0.25 });
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    ctx.strokeStyle = color;
    for (var a = 0; a < 6; a++) {
      var th = a * Math.PI / 3, ca = Math.cos(th), sa = Math.sin(th);
      ctx.lineWidth = s * 0.085;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(sa * s, -ca * s); ctx.stroke();
      ctx.lineWidth = s * 0.065;
      for (var k = 0; k < branches.length; k++) {
        var B = branches[k], bx = sa * s * B.at, by = -ca * s * B.at, L = s * B.len * (1 - B.at * 0.5);
        for (var sg = -1; sg <= 1; sg += 2) {
          var t2 = th + sg * B.ang * 0.62;
          ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(bx + Math.sin(t2) * L, by - Math.cos(t2) * L); ctx.stroke();
        }
      }
    }
    if (plate) {
      ctx.fillStyle = color; ctx.beginPath();
      for (var h = 0; h < 6; h++) { var t3 = h * Math.PI / 3 + Math.PI / 6; ctx[h ? "lineTo" : "moveTo"](Math.sin(t3) * s * 0.22, -Math.cos(t3) * s * 0.22); }
      ctx.closePath(); ctx.fill();
    }
    ctx.fillStyle = core; ctx.beginPath(); ctx.arc(0, 0, s * 0.07, 0, Math.PI * 2); ctx.fill();
  }

  // ── Кольори ──
  function hex(h) { return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]; }
  function rgb(c, a) { return "rgba(" + Math.round(c[0]) + "," + Math.round(c[1]) + "," + Math.round(c[2]) + "," + (a == null ? 1 : a) + ")"; }
  function mix(c, d, k) { return [c[0] + (d[0] - c[0]) * k, c[1] + (d[1] - c[1]) * k, c[2] + (d[2] - c[2]) * k]; }

  // ── Розмиття спрайта (box blur ×3 ≈ гаус) — однаково в усіх браузерах, лише під час підготовки ──
  function blurImage(ctx, w, h, r) {
    if (r < 1) return;
    var img = ctx.getImageData(0, 0, w, h), px = img.data, d = new Float32Array(px.length), tmp = new Float32Array(w * h * 4), x, y, c, i;
    for (i = 0; i < px.length; i += 4) { var al = px[i + 3] / 255; d[i] = px[i] * al; d[i + 1] = px[i + 1] * al; d[i + 2] = px[i + 2] * al; d[i + 3] = px[i + 3]; } // премультиплікація: краї не темніють
    for (var pass = 0; pass < 3; pass++) {
      for (y = 0; y < h; y++) for (c = 0; c < 4; c++) { // по горизонталі
        var acc = 0, row = y * w * 4 + c;
        for (x = -r; x <= r; x++) acc += d[row + Math.min(w - 1, Math.max(0, x)) * 4];
        for (x = 0; x < w; x++) {
          tmp[row + x * 4] = acc / (2 * r + 1);
          acc += d[row + Math.min(w - 1, x + r + 1) * 4] - d[row + Math.max(0, x - r) * 4];
        }
      }
      for (x = 0; x < w; x++) for (c = 0; c < 4; c++) { // по вертикалі
        var acc2 = 0, col = x * 4 + c;
        for (y = -r; y <= r; y++) acc2 += tmp[col + Math.min(h - 1, Math.max(0, y)) * w * 4];
        for (y = 0; y < h; y++) {
          d[col + y * w * 4] = acc2 / (2 * r + 1);
          acc2 += tmp[col + Math.min(h - 1, y + r + 1) * w * 4] - tmp[col + Math.max(0, y - r) * w * 4];
        }
      }
    }
    for (i = 0; i < px.length; i += 4) { var a2 = d[i + 3] / 255; px[i + 3] = d[i + 3]; if (a2 > 0.001) { px[i] = d[i] / a2; px[i + 1] = d[i + 1] / a2; px[i + 2] = d[i + 2] / a2; } }
    ctx.putImageData(img, 0, 0);
  }

  function newCanvas(w, h) {
    if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
    var c = document.createElement("canvas"); c.width = w; c.height = h; return c;
  }

  /** Спрайт листка: градієнт (темніша основа → світліший край), край, жилки; зворотний бік — блідіший, жилки світлі. */
  function leafSprite(kind, v, color, px, blurPx, back, dark) {
    px = Math.max(4, Math.round(px));
    var pad = Math.ceil(blurPx * 2.2) + 2, S = px + pad * 2, cv = newCanvas(S, S), ctx = cv.getContext("2d");
    var shape = SHAPES[kind](v), base = hex(color);
    if (dark) base = mix(base, [20, 18, 16], 1 - PAL.autumn.dark.mult);
    if (back) base = mix(base, [226, 206, 168], 0.32);
    ctx.translate(S / 2, S / 2); ctx.scale(px, px);
    var g = ctx.createLinearGradient(0, 0.45, 0, -0.5);
    g.addColorStop(0, rgb(mix(base, [40, 22, 10], 0.28)));
    g.addColorStop(0.55, rgb(base));
    g.addColorStop(1, rgb(mix(base, [255, 236, 190], 0.22)));
    // черешок
    ctx.strokeStyle = rgb(mix(base, [60, 35, 15], 0.45)); ctx.lineWidth = 0.022; ctx.lineCap = "round";
    ctx.beginPath(); ctx.moveTo(shape.stem[0][0], shape.stem[0][1]); ctx.quadraticCurveTo(shape.stem[1][0], shape.stem[1][1], shape.stem[2][0], shape.stem[2][1]); ctx.stroke();
    poly(ctx, shape.outline); ctx.fillStyle = g; ctx.fill();
    // легкий об'єм: світла пляма ближче до верху
    var hl = ctx.createRadialGradient(-0.08, -0.12, 0.02, -0.08, -0.12, 0.55);
    hl.addColorStop(0, "rgba(255,240,205," + (back ? 0.12 : 0.2) + ")"); hl.addColorStop(1, "rgba(255,240,205,0)");
    ctx.save(); poly(ctx, shape.outline); ctx.clip(); ctx.fillStyle = hl; ctx.fillRect(-1, -1, 2, 2);
    // жилки
    ctx.strokeStyle = back ? rgb(mix(base, [255, 245, 220], 0.45), 0.75) : rgb(mix(base, [255, 225, 160], 0.3), 0.55);
    ctx.lineWidth = shape.fine ? 0.006 : 0.012;
    for (var i = 0; i < shape.veins.length; i++) { var ve = shape.veins[i]; ctx.beginPath(); ctx.moveTo(ve[0][0], ve[0][1]); ctx.lineTo(ve[1][0], ve[1][1]); ctx.stroke(); }
    ctx.restore();
    poly(ctx, shape.outline); ctx.strokeStyle = rgb(mix(base, [50, 25, 10], 0.4), 0.45); ctx.lineWidth = 0.008; ctx.stroke();
    if (blurPx) { ctx.setTransform(1, 0, 0, 1, 0, 0); blurImage(ctx, S, S, Math.round(blurPx)); }
    return { canvas: cv, size: S / px }; // size — розмір спрайта в одиницях листка (із полями)
  }

  function flakeSprite(kind, rand, px, blurPx, pal) {
    px = Math.max(3, Math.round(px));
    var pad = Math.ceil(blurPx * 2.2) + 3, S = px + pad * 2, cv = newCanvas(S, S), ctx = cv.getContext("2d");
    ctx.translate(S / 2, S / 2);
    var col = rgb(pal.flake), core = rgb(mix(pal.flake, pal.core, 0.7));
    if (pal.glow) { var g0 = ctx.createRadialGradient(0, 0, 0, 0, 0, px * 0.5); g0.addColorStop(0, rgb(pal.flake, pal.glow * 0.5)); g0.addColorStop(1, rgb(pal.flake, 0)); ctx.fillStyle = g0; ctx.fillRect(-S, -S, S * 2, S * 2); }
    if (kind === "dot") {
      var g = ctx.createRadialGradient(0, 0, 0, 0, 0, px * 0.5);
      if (pal.glow) { g.addColorStop(0, core); g.addColorStop(0.45, col); }
      else { g.addColorStop(0, col); g.addColorStop(0.5, rgb(pal.flake, 0.8)); }
      g.addColorStop(1, rgb(pal.flake, 0));
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, px * 0.5, 0, Math.PI * 2); ctx.fill();
    } else crystal(ctx, rand, px * 0.5, col, core);
    if (blurPx) { ctx.setTransform(1, 0, 0, 1, 0, 0); blurImage(ctx, S, S, Math.round(blurPx)); }
    return { canvas: cv, size: S / px };
  }


  // ── Весна: пелюстки вишні (з виїмкою на кінчику) і зрідка цілий квітка ──
  var PETALS = ["#F4B3C5", "#EE9FB6", "#F7C6D3", "#EA93AE"];
  function petalPath(ctx, v) {
    var pts = [], N = 40, base = 0.46, top = -0.42;
    for (var i = 0; i <= N; i++) { // ліва половина від основи до кінчика
      var t = i / N, y = base + (top - base) * t;
      var w = 0.37 * Math.pow(Math.sin(Math.PI * Math.min(1, Math.pow(t, 1.6) * 0.84 + 0.012)), 0.7) * (1 + (v - 0.5) * 0.12); // вузька основа, найширше ближче до кінчика
      pts.push([-w, y]);
    }
    var wt = pts[N][0];
    ctx.beginPath(); ctx.moveTo(0, base);
    for (var a = 0; a <= N; a++) ctx.lineTo(pts[a][0], pts[a][1]);
    ctx.quadraticCurveTo(wt * 0.4, top - 0.07, 0, top + 0.09 + v * 0.03); // виїмка
    ctx.quadraticCurveTo(-wt * 0.4, top - 0.07, -wt, top);
    for (var b = N; b >= 0; b--) ctx.lineTo(-pts[b][0], pts[b][1]);
    ctx.closePath();
  }
  function petalSprite(v, color, px, blurPx, back, dark) {
    px = Math.max(4, Math.round(px));
    var pad = Math.ceil(blurPx * 2.2) + 2, S = px + pad * 2, cv = newCanvas(S, S), ctx = cv.getContext("2d"), c = hex(color);
    if (dark) c = mix(c, [40, 26, 32], 0.18);
    if (back) c = mix(c, [255, 246, 248], 0.35);
    ctx.translate(S / 2, S / 2); ctx.scale(px, px);
    var g = ctx.createLinearGradient(0, 0.46, 0, -0.42);
    g.addColorStop(0, rgb(mix(c, [205, 90, 125], 0.35))); g.addColorStop(0.45, rgb(c)); g.addColorStop(1, rgb(mix(c, [255, 248, 250], 0.55)));
    petalPath(ctx, v); ctx.fillStyle = g; ctx.fill();
    ctx.save(); petalPath(ctx, v); ctx.clip();
    ctx.strokeStyle = rgb(mix(c, [190, 80, 115], 0.4), back ? 0.18 : 0.28); ctx.lineWidth = 0.012;
    for (var k = -2; k <= 2; k++) { ctx.beginPath(); ctx.moveTo(0, 0.44); ctx.quadraticCurveTo(k * 0.06, 0.05, k * 0.11, -0.36); ctx.stroke(); }
    ctx.restore();
    petalPath(ctx, v); ctx.strokeStyle = rgb(mix(c, [190, 90, 120], 0.45), 0.35); ctx.lineWidth = 0.014; ctx.stroke();
    if (blurPx) { ctx.setTransform(1, 0, 0, 1, 0, 0); blurImage(ctx, S, S, Math.round(blurPx)); }
    return { canvas: cv, size: S / px };
  }
  function blossomSprite(v, color, px, blurPx, back, dark) {
    px = Math.max(6, Math.round(px));
    var pad = Math.ceil(blurPx * 2.2) + 2, S = px + pad * 2, cv = newCanvas(S, S), ctx = cv.getContext("2d");
    for (var i = 0; i < 5; i++) {
      var pet = petalSprite((v + i * 0.13) % 1, color, px * 0.46, 0, back, dark), d = px * 0.46 * pet.size;
      ctx.setTransform(1, 0, 0, 1, S / 2, S / 2); ctx.rotate(i * Math.PI * 2 / 5 + v);
      ctx.drawImage(pet.canvas, -d / 2, -px * 0.22 - d / 2, d, d);
    }
    ctx.setTransform(1, 0, 0, 1, S / 2, S / 2);
    var c = hex(color); if (dark) c = mix(c, [40, 26, 32], 0.18);
    ctx.fillStyle = rgb(mix(c, [200, 70, 105], 0.55), 0.9); ctx.beginPath(); ctx.arc(0, 0, px * 0.07, 0, Math.PI * 2); ctx.fill();
    if (!back) { // тичинки
      ctx.strokeStyle = "rgba(190,90,110,0.55)"; ctx.lineWidth = Math.max(0.6, px * 0.012); ctx.fillStyle = "rgba(232,196,96,0.95)";
      for (var k = 0; k < 12; k++) {
        var a = k / 12 * Math.PI * 2 + v * 3, L = px * (0.14 + ((k * 37) % 7) / 70);
        ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.cos(a) * L, Math.sin(a) * L); ctx.stroke();
        ctx.beginPath(); ctx.arc(Math.cos(a) * L, Math.sin(a) * L, Math.max(0.7, px * 0.016), 0, Math.PI * 2); ctx.fill();
      }
    }
    if (blurPx) { ctx.setTransform(1, 0, 0, 1, 0, 0); blurImage(ctx, S, S, Math.round(blurPx)); }
    return { canvas: cv, size: S / px };
  }

  // ── Літо: насінина кульбаби — «парашутик» із тонких волосинок, ніжка й насінинка ──
  function dandelionSprite(rand, px, blurPx, dark) {
    px = Math.max(8, Math.round(px));
    var pad = Math.ceil(blurPx * 2.2) + 2, S = px + pad * 2, cv = newCanvas(S, S), ctx = cv.getContext("2d");
    var hair = dark ? [242, 238, 230] : [108, 98, 86], ha = dark ? 0.78 : 0.8;
    ctx.translate(S / 2, S / 2); ctx.scale(px, px); ctx.lineCap = "round";
    var top = -0.2, R = 0.3 + rand() * 0.04, n = 26 + Math.floor(rand() * 8);
    if (dark) { var gl = ctx.createRadialGradient(0, top, 0, 0, top, R * 1.1); gl.addColorStop(0, "rgba(255,250,235,0.07)"); gl.addColorStop(1, "rgba(255,250,235,0)"); ctx.fillStyle = gl; ctx.fillRect(-0.5, -0.5, 1, 1); }
    for (var i = 0; i < n; i++) {
      var a = -Math.PI / 2 + (i / (n - 1) - 0.5) * Math.PI * (1.15 + rand() * 0.1) + (rand() - 0.5) * 0.08;
      var L = R * (0.82 + rand() * 0.22), ex = Math.cos(a) * L, ey = top + Math.sin(a) * L * 0.92, bend = (rand() - 0.5) * 0.05;
      ctx.strokeStyle = rgb(hair, ha * (0.55 + rand() * 0.45)); ctx.lineWidth = 0.0075;
      ctx.beginPath(); ctx.moveTo(0, top); ctx.quadraticCurveTo(ex * 0.5 + bend, top + (ey - top) * 0.5 - 0.02, ex, ey); ctx.stroke();
      ctx.lineWidth = 0.005; // пушок на кінчику
      for (var f = 0; f < 3; f++) {
        var u = 0.7 + f * 0.1, fx = ex * u, fy = top + (ey - top) * u, fa = a + (f % 2 ? 0.5 : -0.5), fl = 0.03 + rand() * 0.02;
        ctx.beginPath(); ctx.moveTo(fx, fy); ctx.lineTo(fx + Math.cos(fa) * fl, fy + Math.sin(fa) * fl); ctx.stroke();
      }
    }
    ctx.strokeStyle = rgb(dark ? [225, 215, 195] : [120, 104, 84], 0.85); ctx.lineWidth = 0.011;
    ctx.beginPath(); ctx.moveTo(0, top); ctx.quadraticCurveTo(0.012, 0.08, 0.004, 0.3); ctx.stroke(); // ніжка
    ctx.fillStyle = rgb(dark ? [190, 160, 120] : [126, 92, 58], 0.95);
    ctx.beginPath(); ctx.ellipse(0.004, 0.38, 0.022, 0.085, 0, 0, Math.PI * 2); ctx.fill(); // насінинка
    if (blurPx) { ctx.setTransform(1, 0, 0, 1, 0, 0); blurImage(ctx, S, S, Math.round(blurPx)); }
    return { canvas: cv, size: S / px };
  }

  // ── Симуляція ──
  /**
   * opts: { season: "winter"|"spring"|"summer"|"autumn", count, W, H, dark, dpr, seed }
   * Спрайти будуються тут (для Canvas 2D їх малюють напряму; WebGL складає з них атлас).
   */
  function Sim(opts) {
    this.o = opts; this.r = rng(opts.seed || 7); this.noise = makeNoise(this.r);
    this.wind = new Wind(this.r, this.noise); this.t = 0; this.parts = []; this.tmp = { x: 0, y: 0 };
    this.buildSprites(); this.resize(opts.W, opts.H);
    for (var i = 0; i < opts.count; i++) this.parts.push(this.spawn(i, true));
  }
  Sim.prototype.buildSprites = function () {
    var o = this.o, r = this.r, dpr = Math.min(2, o.dpr || 1), sp = this.sprites = [];
    if (o.season === "winter") {
      var pal = PAL.winter[o.dark ? "dark" : "light"];
      // для кожного шару: 2 точки + 4 кристали
      LAYERS.forEach(function (L, li) {
        var base = (li === 2 ? 40 : 26) * L.scale * dpr, bl = L.blur * (li === 2 ? 2.2 : 1.1) * dpr;
        sp[li] = [];
        sp[li].push(flakeSprite("dot", r, base * 0.55, bl, pal), flakeSprite("dot", r, base * 0.45, bl, pal));
        for (var k = 0; k < 4; k++) sp[li].push(flakeSprite("crystal", r, base * (0.9 + r() * 0.4), bl, pal));
      });
    } else if (o.season === "spring") {
      // 4 пелюстки + 2 квітки на шар, лицьовий і зворотний бік
      LAYERS.forEach(function (L, li) {
        var px = 32 * L.scale * dpr, bl = L.blur * (li === 2 ? 2.2 : 1.1) * dpr;
        sp[li] = [];
        for (var k = 0; k < 4; k++) { var v = r(), col = PETALS[k]; sp[li].push({ front: petalSprite(v, col, px, bl, false, o.dark), back: petalSprite(v, col, px, bl, true, o.dark) }); }
        for (var f = 0; f < 2; f++) { var v2 = r(), c2 = PETALS[f * 2]; sp[li].push({ front: blossomSprite(v2, c2, px * 1.5, bl, false, o.dark), back: blossomSprite(v2, c2, px * 1.5, bl, true, o.dark) }); }
      });
    } else if (o.season === "summer") {
      LAYERS.forEach(function (L, li) {
        var px = 56 * L.scale * dpr, bl = L.blur * (li === 2 ? 2.0 : 0.9) * dpr;
        sp[li] = [];
        for (var k = 0; k < 3; k++) sp[li].push(dandelionSprite(r, px, bl, o.dark));
      });
    } else {
      var A = PAL.autumn, kinds = ["maple", "maple", "oak", "birch", "ginkgo"];
      LAYERS.forEach(function (L, li) {
        var px = 50 * L.scale * dpr, bl = L.blur * (li === 2 ? 2.4 : 1.2) * dpr;
        sp[li] = [];
        for (var k = 0; k < 7; k++) {
          var kind = kinds[k % kinds.length], col = kind === "ginkgo" ? A.ginkgo[k % 2] : A.leaves[(k * 3 + li) % A.leaves.length], v = r();
          sp[li].push({ kind: kind, front: leafSprite(kind, v, col, px, bl, false, o.dark), back: leafSprite(kind, v, col, px, bl, true, o.dark) });
        }
      });
    }
  };
  Sim.prototype.resize = function (W, H) { this.W = W; this.H = H; };
  /** Пласкі (сніг, кульбаба) — один спрайт без перевороту; «кружляють» (листя, пелюстки) — дві сторони й переворот. */
  function tumbles(season) { return season === "autumn" || season === "spring"; }
  Sim.prototype.spawn = function (i, initial) {
    var r = this.r, o = this.o, W = this.W, H = this.H, u = r(), li = u < LAYERS[0].share ? 0 : u < LAYERS[0].share + LAYERS[1].share ? 1 : 2, L = LAYERS[li];
    var season = o.season, tum = tumbles(season);
    var p = {
      li: li, age: initial ? -r() * 1.5 : 0, seed: r() * 100,
      x: -0.15 * W + r() * 1.3 * W, y: initial ? -40 + r() * (H + 40) : -60 - r() * 120,
      vx: 0, vy: 0, rot: tum ? r() * Math.PI * 2 : 0, spin: (r() - 0.5) * (season === "winter" ? 0.5 : season === "spring" ? 2.2 : 1.4),
      flip: r() * Math.PI * 2, flipV: (tum ? 1.3 + r() * 2.2 : 0) * (r() < 0.5 ? -1 : 1),
      swing: r() * Math.PI * 2, swingF: 0.9 + r() * 0.9, glide: 14 + r() * 26,
      sail: 0.6 + r() * 0.8, size: 0, spr: 0,
    };
    if (season === "winter") {
      var isDot = r() < 0.62;
      p.spr = isDot ? Math.floor(r() * 2) : 2 + Math.floor(r() * 4);
      p.size = (isDot ? 5 + r() * 6 : 14 + r() * 10) * L.scale;
      p.fall = (16 + r() * 16) * L.speed * (isDot ? 1 : 0.85);
      p.rot = r() * Math.PI * 2;
    } else if (season === "spring") {
      var flower = r() < 0.14;
      p.spr = flower ? 4 + Math.floor(r() * 2) : Math.floor(r() * 4);
      p.size = (flower ? 30 + r() * 10 : 20 + r() * 10) * L.scale;
      p.fall = (17 + r() * 10) * L.speed * (flower ? 1.25 : 1);
      p.flipV *= flower ? 0.5 : 0.9; p.glide = 8 + r() * 14; p.sail = 1 + r() * 0.7; // легкі — вітер несе їх навскоси
    } else if (season === "summer") {
      p.spr = Math.floor(r() * 3);
      p.size = (36 + r() * 20) * L.scale;
      p.fall = (6 + r() * 7) * L.speed; p.sail = 1.2 + r() * 0.7; // парять і підіймаються від поривів
      if (!initial && r() < 0.6) { p.x = -p.size * 1.5; p.y = r() * H * 0.75; } // насіння прилітає збоку, з вітром
    } else {
      p.spr = Math.floor(r() * 7);
      p.size = (34 + r() * 20) * L.scale;
      p.fall = (28 + r() * 18) * L.speed;
    }
    return p;
  };
  /** Крок симуляції; out — масив для відмальовки: [x, y, rot, sx, sy, alpha, layer, sprite, back] на частинку. */
  Sim.prototype.step = function (dt) {
    dt = Math.min(dt, 0.05);
    this.t += dt; this.wind.step(dt);
    var W = this.W, H = this.H, n = this.noise, season = this.o.season, tum = tumbles(season), breeze = this.wind.breeze(), c = this.tmp;
    for (var i = 0; i < this.parts.length; i++) {
      var p = this.parts[i], L = LAYERS[p.li];
      p.age += dt;
      var g = this.wind.gustAt(Math.min(1, Math.max(0, p.x / W)));
      this.wind.curl(p.x + p.li * 900, p.y, c);
      var sway = n(p.seed, this.t * 0.28, p.li) * (season === "winter" ? 16 : season === "summer" ? 22 : 10);
      var gx = g.x * (season === "summer" ? 0.5 : season === "spring" ? 0.7 : 1); // легким — м'якші пориви, щоб їх не здувало з екрана
      var tvx = (breeze + gx) * p.sail * L.speed + c.x * L.speed + sway * L.speed;
      var tvy = p.fall + c.y * (season === "summer" ? 0.7 : 0.35) * L.speed - g.lift * p.sail * L.speed * (season === "summer" ? 1.6 : 1);
      if (tum) {
        // листок / пелюстка: маятникове ковзання (частота «пливе» за шумом), сповільнення на краях розмаху, переворот
        var f = p.swingF * (1 + 0.35 * n(p.seed + 3, this.t * 0.2, 0));
        p.swing += f * dt * Math.PI;
        var s = Math.sin(p.swing);
        tvx += s * p.glide * p.sail;
        tvy *= 0.55 + 0.45 * Math.abs(Math.cos(p.swing));
        var gustSpin = 1 + Math.abs(g.x) / 40;
        p.flip += p.flipV * dt * gustSpin * (0.7 + 0.3 * (1 + n(p.seed + 9, this.t * 0.3, 1)));
        tvy *= 0.8 + 0.5 * (1 - Math.abs(Math.cos(p.flip))); // ребром — падає швидше
        p.rot += (p.spin * gustSpin + s * 0.6 * Math.cos(p.swing) * f) * dt;
      } else if (season === "summer") {
        // парашутик тримається «куполом догори» й лише нахиляється за рухом, трохи гойдається
        var tilt = Math.max(-0.6, Math.min(0.6, p.vx / 70)) + 0.12 * n(p.seed + 5, this.t * 0.4, 2);
        p.rot += (tilt - p.rot) * Math.min(1, dt * 1.5);
      } else p.rot += p.spin * dt;
      var k = Math.min(1, dt * (season === "winter" ? 1.4 : season === "summer" ? 0.9 : 2.2));
      p.vx += (tvx - p.vx) * k; p.vy += (tvy - p.vy) * k;
      p.x += p.vx * dt; p.y += p.vy * dt;
      var m = p.size * 2 + 20;
      if (p.y > H + m || p.y < -H * 0.6) this.parts[i] = this.spawn(i, false);
      else if (p.x < -m || p.x > W + m) { // винесло вбік — повертається з навітряного боку на випадковій висоті (м'яко проявляється)
        var q = this.spawn(i, false), r = this.r;
        q.x = p.x > W ? -m * 0.6 : W + m * 0.6; q.y = r() * H * 0.8; q.vx = p.vx * 0.6;
        this.parts[i] = q;
      }
    }
  };
  Sim.prototype.render = function (out) {
    var H = this.H, W = this.W, tum = tumbles(this.o.season), j = 0;
    for (var i = 0; i < this.parts.length; i++) {
      var p = this.parts[i], L = LAYERS[p.li];
      var a = L.alpha * smooth(0, 1.4, p.age) * smooth(-p.size, 50, p.y) * (1 - smooth(H - 70, H + p.size, p.y));
      a *= smooth(-p.size, 30, p.x) * (1 - smooth(W - 30, W + p.size, p.x));
      if (tum && this.o.dark) a *= PAL.autumn.dark.alpha;
      if (a <= 0.003) continue;
      var cf = tum ? Math.cos(p.flip) : 1;
      out[j++] = p.x; out[j++] = p.y; out[j++] = p.rot;
      out[j++] = tum ? (Math.abs(cf) * 0.92 + 0.08) : 1; out[j++] = 1; out[j++] = a;
      out[j++] = p.li; out[j++] = p.spr; out[j++] = tum && cf < 0 ? 1 : 0;
      out[j++] = p.size; out[j++] = tum ? Math.sin(p.flip) : 0;
    }
    return j / 11;
  };


  // ── Відмальовка Canvas 2D ──
  var C = { Sim: Sim, STRIDE: 11, tumbles: tumbles };

  function RendererA(canvas, opts, report) {
    this.cv = canvas; this.ctx = canvas.getContext("2d");
    this.ghost = opts.ghostCanvas || null; this.gctx = this.ghost ? this.ghost.getContext("2d") : null; this.ghostA = opts.ghost || 0;
    this.o = opts; this.report = report || function () {};
    this.sim = new C.Sim({ season: opts.season, count: opts.count, W: opts.W, H: opts.H, dark: opts.dark, dpr: opts.dpr, seed: opts.seed });
    this.buf = new Float32Array((opts.count + 1) * C.STRIDE);
    this.size(opts.W, opts.H, opts.dpr);
    this.running = false; this.last = 0; this.frames = 0; this.work = 0; this.winStart = 0; this.maxWork = 0;
    var self = this;
    this.raf = typeof G.requestAnimationFrame === "function" ? G.requestAnimationFrame.bind(G) : function (f) { return setTimeout(function () { f(performance.now()); }, 16); };
    this.caf = typeof G.cancelAnimationFrame === "function" ? G.cancelAnimationFrame.bind(G) : clearTimeout;
    this.tick = function (ts) { self.frame(ts); };
  }
  RendererA.prototype.size = function (W, H, dpr) {
    this.W = W; this.H = H; this.dpr = Math.min(2, dpr || 1);
    this.cv.width = Math.round(W * this.dpr); this.cv.height = Math.round(H * this.dpr);
    if (this.ghost) { this.ghost.width = this.cv.width; this.ghost.height = this.cv.height; }
    this.sim.resize(W, H);
  };
  RendererA.prototype.start = function () { if (this.running) return; this.running = true; this.last = 0; this.id = this.raf(this.tick); };
  RendererA.prototype.stop = function () { this.running = false; this.caf(this.id); };
  RendererA.prototype.frame = function (ts) {
    if (!this.running) return;
    this.id = this.raf(this.tick);
    var dt = this.last ? (ts - this.last) / 1000 : 0.016; this.last = ts;
    var t0 = performance.now();
    this.sim.step(dt);
    this.draw();
    var w = performance.now() - t0;
    this.frames++; this.work += w; if (w > this.maxWork) this.maxWork = w;
    if (!this.winStart) this.winStart = ts;
    if (ts - this.winStart >= 1000) {
      this.report({ fps: this.frames * 1000 / (ts - this.winStart), workMs: this.work / this.frames, maxWorkMs: this.maxWork, n: this.sim.parts.length });
      this.frames = 0; this.work = 0; this.maxWork = 0; this.winStart = ts;
    }
  };
  RendererA.prototype.draw = function () {
    var ctx = this.ctx, b = this.buf, n = this.sim.render(b), D = this.dpr, sp = this.sim.sprites, winter = !C.tumbles(this.o.season); // «пласкі» сезони — один спрайт
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.cv.width, this.cv.height);
    for (var i = 0; i < n; i++) {
      var o = i * C.STRIDE, x = b[o], y = b[o + 1], rot = b[o + 2], sx = b[o + 3], sy = b[o + 4], a = b[o + 5], li = b[o + 6], si = b[o + 7], back = b[o + 8], size = b[o + 9];
      var s = winter ? sp[li][si] : sp[li][si][back ? "back" : "front"];
      var d = size * s.size, cs = Math.cos(rot) * D, sn = Math.sin(rot) * D;
      ctx.globalAlpha = a;
      ctx.setTransform(cs * sx, sn * sx, -sn * sy, cs * sy, x * D, y * D);
      ctx.drawImage(s.canvas, -d / 2, -d / 2, d, d);
    }
    if (this.gctx) { // «ледь помітно поверх»: лише різкі далекий і середній шари, без розмитих ближніх плям
      var g = this.gctx; g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, this.ghost.width, this.ghost.height);
      for (var k = 0; k < n; k++) {
        var o2 = k * C.STRIDE; if (b[o2 + 6] > 1) continue;
        var s2 = winter ? sp[b[o2 + 6]][b[o2 + 7]] : sp[b[o2 + 6]][b[o2 + 7]][b[o2 + 8] ? "back" : "front"];
        var d2 = b[o2 + 9] * s2.size, c2 = Math.cos(b[o2 + 2]) * D, n2 = Math.sin(b[o2 + 2]) * D;
        g.globalAlpha = b[o2 + 5] * this.ghostA;
        g.setTransform(c2 * b[o2 + 3], n2 * b[o2 + 3], -n2 * b[o2 + 4], c2 * b[o2 + 4], b[o2] * D, b[o2 + 1] * D);
        g.drawImage(s2.canvas, -d2 / 2, -d2 / 2, d2, d2);
      }
    }
  };
  RendererA.prototype.destroy = function () {
    this.stop(); this.sim = null; this.buf = null;
    this.cv.width = 1; this.cv.height = 1; if (this.ghost) { this.ghost.width = 1; this.ghost.height = 1; }
  };

  // ══ У Web Worker: малює в OffscreenCanvas, основний потік (замовлення, прокрутка) вільний ══
  if (IS_WORKER) {
    var R = null;
    root.onmessage = function (e) {
      var m = e.data;
      if (m.type === "init") {
        var o = m.opts; o.ghostCanvas = m.ghost || null;
        R = new RendererA(m.canvas, o, function (s) { root.postMessage({ type: "stats", s: s }); });
        R.start();
        return;
      }
      if (!R) return;
      if (m.type === "resize") R.size(m.W, m.H, m.dpr);
      else if (m.type === "pause") R.stop();
      else if (m.type === "resume") R.start();
      else if (m.type === "destroy") { R.destroy(); R = null; root.close(); }
    };
    return;
  }

  // ══ У вікні CRM: коли й що показувати ══
  var doc = root.document;
  var SRC = (doc.currentScript && doc.currentScript.src) || "/crm/seasons.js";
  var I18N = root.CRM_I18N;
  var app = doc.getElementById("app"), drawer = doc.getElementById("drawer");
  function mq(q) { return root.matchMedia ? root.matchMedia(q) : null; }
  var reduce = mq("(prefers-reduced-motion: reduce)"), darkMq = mq("(prefers-color-scheme: dark)");
  var WEAK = "stanley_crm_seasons_weak"; // слабкий пристрій у цій сесії: "half" — удвічі менше, "off" — вимкнено
  var MAIN = "stanley_crm_seasons_main"; // "1" — малювати в основному потоці (для запису відео й перевірок), лише на цю сесію
  var GHOST = 0.35; // «ледь помітно поверх» карток: лише різкі шари, 35 %
  var cur = null;

  function session(k, v) {
    try { if (v === undefined) return root.sessionStorage.getItem(k); root.sessionStorage.setItem(k, v); } catch (e) { /* приватний режим */ }
    return null;
  }
  function lowEnd() { var mem = navigator.deviceMemory || 8, cpu = navigator.hardwareConcurrency || 8; return mem <= 2 || cpu <= 2; }
  function isDark() {
    var t = doc.documentElement.getAttribute("data-theme");
    return t ? t === "dark" : !!(darkMq && darkMq.matches);
  }
  function isPhone() { return root.innerWidth < 768; }

  /** Що показати зараз: { season, level, count, dark } або null. Ефект — лише після входу (екран входу має свою анімацію). */
  api.state = function () {
    if (!app || app.hidden) return null;
    if (reduce && reduce.matches) return null;
    var weak = session(WEAK);
    if (weak === "off") return null;
    var season = resolve(I18N && I18N.season ? I18N.season() : null, new Date());
    if (!season) return null;
    var level = I18N && I18N.seasonLevel ? I18N.seasonLevel() || "subtle" : "subtle";
    var count = limit(level, isPhone());
    if (weak === "half" || lowEnd()) count = Math.max(6, Math.ceil(count / 2));
    return { season: season, level: level, count: count, dark: isDark() };
  };

  function canvas(cls) {
    var c = doc.createElement("canvas");
    c.className = "seasons " + cls;
    c.setAttribute("aria-hidden", "true");
    doc.body.insertBefore(c, doc.body.firstChild);
    return c;
  }

  function start(s, forceMain) {
    var behind = canvas("seasons--behind"), over = canvas("seasons--over");
    var run = { s: s, key: key(s), cvs: [behind, over], worker: null, R: null, mode: "", reports: 0, low: 0, fps: 0, paused: false };
    var opts = {
      season: s.season, count: s.count, W: root.innerWidth, H: root.innerHeight, dark: s.dark,
      dpr: Math.min(lowEnd() ? 1 : 2, root.devicePixelRatio || 1), seed: (Math.random() * 1e9) | 0, ghost: GHOST,
    };
    var onStats = function (st) { if (cur === run) checkSpeed(run, st); };
    if (!forceMain && behind.transferControlToOffscreen && root.Worker && root.OffscreenCanvas) {
      try {
        var ob = behind.transferControlToOffscreen(), oo = over.transferControlToOffscreen();
        var w = new Worker(SRC);
        w.onmessage = function (e) { if (e.data && e.data.type === "stats") onStats(e.data.s); };
        w.onerror = function (e) { // напр., немає 2D в OffscreenCanvas — малюємо в основному потоці
          if (e && e.preventDefault) e.preventDefault();
          if (cur !== run) return;
          drop(run, true); cur = null; start(s, true);
        };
        w.postMessage({ type: "init", canvas: ob, ghost: oo, opts: opts }, [ob, oo]);
        run.worker = w; run.mode = "worker";
      } catch (e) { drop(run, true); return start(s, true); } // полотна вже передані — потрібні нові
    } else {
      try {
        opts.ghostCanvas = over;
        run.R = new RendererA(behind, opts, onStats); run.R.start(); run.mode = "main";
      } catch (e2) { drop(run, true); return; }
    }
    cur = run;
    sync();
    root.requestAnimationFrame(function () { run.cvs.forEach(function (c) { c.classList.add("is-on"); }); });
  }

  /** Прибрати шар: м'яко згасає, далі звільняємо пам'ять (воркер закривається, полотна видаляються). */
  function drop(run, now) {
    run.cvs.forEach(function (c) { c.classList.remove("is-on"); });
    var kill = function () {
      if (run.worker) { try { run.worker.postMessage({ type: "destroy" }); } catch (e) { /* уже закритий */ } run.worker.terminate(); run.worker = null; }
      if (run.R) { run.R.destroy(); run.R = null; }
      run.cvs.forEach(function (c) { if (c.parentNode) c.parentNode.removeChild(c); });
    };
    if (now) kill(); else setTimeout(kill, 900);
  }

  function key(s) { return [s.season, s.count, s.dark ? "d" : "l"].join(":"); }

  /** Перші ~10 с після старту стежимо, чи ефект не заважає: слабкий пристрій — це коли наш кадр рахується > 4 мс
   *  або кадрів < 20/с (обмеження 30/с в режимі енергозбереження — норма). Двічі поспіль — удвічі менше; не допомогло — вимкнено. */
  function checkSpeed(run, st) {
    run.fps = st.fps; run.work = st.workMs; run.reports++;
    if (run.reports < 2 || run.reports > 10 || run.paused) return;
    run.low = st.workMs > 4 || st.fps < 20 ? run.low + 1 : 0;
    if (run.low < 2) return;
    session(WEAK, session(WEAK) === "half" ? "off" : "half");
    refresh();
  }

  function message(m) { if (cur && cur.worker) cur.worker.postMessage(m); }
  /** Пауза: вкладку сховано, або на телефоні відкрито нижню панель (вона закриває весь екран). */
  function sync() {
    if (!cur) return;
    var pause = doc.hidden || (isPhone() && drawer && !drawer.hidden);
    if (pause === cur.paused) return;
    cur.paused = pause; cur.reports = 0; cur.low = 0;
    if (cur.worker) message({ type: pause ? "pause" : "resume" });
    else if (cur.R) { if (pause) cur.R.stop(); else cur.R.start(); }
  }

  function refresh() {
    var s = api.state();
    if (!s) { if (cur) { drop(cur); cur = null; } return; }
    if (cur && cur.key === key(s)) return;
    if (cur) drop(cur);
    cur = null;
    start(s, session(MAIN) === "1");
  }
  api.refresh = refresh;
  api.stats = function () {
    return cur ? { mode: cur.mode, season: cur.s.season, count: cur.s.count, dark: cur.s.dark, fps: Math.round(cur.fps * 10) / 10, workMs: Math.round((cur.work || 0) * 100) / 100, paused: cur.paused } : null;
  };

  var rz = 0, wasPhone = isPhone();
  root.addEventListener("resize", function () {
    clearTimeout(rz);
    rz = setTimeout(function () {
      if (!cur) return;
      if (isPhone() !== wasPhone) { wasPhone = isPhone(); refresh(); return; } // інша кількість об'єктів
      var W = root.innerWidth, H = root.innerHeight, dpr = Math.min(lowEnd() ? 1 : 2, root.devicePixelRatio || 1);
      if (cur.worker) message({ type: "resize", W: W, H: H, dpr: dpr }); else if (cur.R) cur.R.size(W, H, dpr);
    }, 200);
  });
  doc.addEventListener("visibilitychange", sync);
  function watch(m) { if (!m) return; if (m.addEventListener) m.addEventListener("change", refresh); else if (m.addListener) m.addListener(refresh); }
  watch(reduce); watch(darkMq);
  if (root.MutationObserver) {
    if (app) new MutationObserver(refresh).observe(app, { attributes: true, attributeFilter: ["hidden"] });
    if (drawer) new MutationObserver(sync).observe(drawer, { attributes: true, attributeFilter: ["hidden"] });
    new MutationObserver(refresh).observe(doc.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  }
  setInterval(refresh, 10 * 60 * 1000); // нова пора року опівночі 1-го числа — без перезавантаження
  refresh();
})(typeof self !== "undefined" ? self : typeof window !== "undefined" ? window : globalThis);
