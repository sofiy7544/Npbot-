/* =====================================================================
   PREMIUM PATCH · JS · v1
   - Replaces the broken white-square lightbox with a premium cream viewer
   - Adds keyboard / swipe navigation, thumbnail strip, zoom
   - Adds image skeleton loading on PDP
   (Monobank, direct Telegram bot and the old order backend were removed:
    orders go to the hub server via order-api.js.)
   ===================================================================== */

(function () {
  "use strict";


  const $  = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

  /* ================================================================
     1. PREMIUM LIGHTBOX (replaces the stock one in index.html)
     ================================================================ */

  let lb = null;          // host
  let lbState = {
    images: [],           // [{src, alt}]
    idx: 0,
    isOpen: false,
    isZoomed: false,
    touchStartX: 0,
    touchStartY: 0,
    touchActive: false,
  };

  function buildLb() {
    if (lb) return lb;
    lb = document.createElement("div");
    lb.id = "premium-lb";
    lb.className = "glb";
    lb.setAttribute("role", "dialog");
    lb.setAttribute("aria-modal", "true");
    lb.setAttribute("aria-label", "Product image");
    lb.innerHTML = `
      <div class="glb__stage">
        <div class="glb__cream-stage" data-stage>
          <img alt="" data-img />
        </div>
      </div>
      <span class="glb__hint" data-hint>ESC · ← → · swipe</span>
      <button class="glb__close" data-close aria-label="Close">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M18 6 6 18"/></svg>
      </button>
      <button class="glb__nav glb__nav--prev" data-prev aria-label="Previous">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 6l-6 6 6 6"/></svg>
      </button>
      <button class="glb__nav glb__nav--next" data-next aria-label="Next">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 6l6 6-6 6"/></svg>
      </button>
      <div class="glb__counter" data-counter>1 / 1</div>
      <div class="glb__thumbs" data-thumbs></div>
    `;
    document.body.appendChild(lb);

    /* Close on backdrop click (anywhere except image / nav / close) */
    lb.addEventListener("click", (e) => {
      const stage = lb.querySelector("[data-stage]");
      const img = lb.querySelector("[data-img]");
      if (e.target === lb || e.target.classList.contains("glb__stage")) {
        closeLb();
      } else if (e.target === stage) {
        closeLb();
      } else if (e.target === img) {
        toggleZoom();
      }
    });
    lb.querySelector("[data-close]").addEventListener("click", closeLb);
    lb.querySelector("[data-prev]").addEventListener("click", () => navLb(-1));
    lb.querySelector("[data-next]").addEventListener("click", () => navLb(1));

    /* Keyboard */
    document.addEventListener("keydown", (e) => {
      if (!lbState.isOpen) return;
      if (e.key === "Escape") closeLb();
      else if (e.key === "ArrowLeft") navLb(-1);
      else if (e.key === "ArrowRight") navLb(1);
    });

    /* Touch swipe on the stage */
    const stageEl = lb.querySelector("[data-stage]");
    stageEl.addEventListener("touchstart", (e) => {
      if (lbState.isZoomed) return;
      lbState.touchActive = true;
      lbState.touchStartX = e.touches[0].clientX;
      lbState.touchStartY = e.touches[0].clientY;
    }, { passive: true });
    stageEl.addEventListener("touchend", (e) => {
      if (!lbState.touchActive || lbState.isZoomed) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - lbState.touchStartX;
      const dy = t.clientY - lbState.touchStartY;
      lbState.touchActive = false;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) {
        navLb(dx < 0 ? 1 : -1);
      } else if (dy > 80 && Math.abs(dy) > Math.abs(dx)) {
        closeLb();
      }
    });

    return lb;
  }

  function openLb(images, startIdx) {
    buildLb();
    lbState.images = (images || []).filter(Boolean).map(o => typeof o === "string" ? { src: o, alt: "" } : o);
    if (!lbState.images.length) return;
    lbState.idx = Math.max(0, Math.min(startIdx || 0, lbState.images.length - 1));
    lbState.isOpen = true;
    lbState.isZoomed = false;
    document.body.style.overflow = "hidden";
    lb.classList.add("is-open");
    lb.classList.toggle("has-thumbs", lbState.images.length > 1);
    renderLb();
  }
  function closeLb() {
    if (!lb) return;
    lb.classList.remove("is-open");
    lb.classList.remove("is-zoomed");
    document.body.style.overflow = "";
    lbState.isOpen = false;
    lbState.isZoomed = false;
  }
  function navLb(dir) {
    const n = lbState.images.length;
    if (n < 2) return;
    lbState.idx = (lbState.idx + dir + n) % n;
    lbState.isZoomed = false;
    lb.classList.remove("is-zoomed");
    renderLb();
  }
  function toggleZoom() {
    lbState.isZoomed = !lbState.isZoomed;
    lb.classList.toggle("is-zoomed", lbState.isZoomed);
  }
  function renderLb() {
    const cur = lbState.images[lbState.idx];
    if (!cur) return;
    const img = lb.querySelector("[data-img]");
    img.src = cur.src;
    img.alt = cur.alt || "";
    lb.querySelector("[data-counter]").textContent = (lbState.idx + 1) + " / " + lbState.images.length;

    /* Thumbs (only when more than one image) */
    const thumbs = lb.querySelector("[data-thumbs]");
    if (lbState.images.length > 1) {
      thumbs.style.display = "";
      thumbs.innerHTML = lbState.images.map((im, i) =>
        `<button class="glb__thumbs-item${i === lbState.idx ? " active" : ""}" type="button" data-go="${i}" aria-label="Image ${i+1}"><img src="${im.src}" alt=""/></button>`
      ).join("");
      thumbs.querySelectorAll("[data-go]").forEach(btn => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          lbState.idx = parseInt(btn.getAttribute("data-go"), 10) || 0;
          lbState.isZoomed = false;
          lb.classList.remove("is-zoomed");
          renderLb();
        });
      });
      const active = thumbs.querySelector(".active");
      if (active) active.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
    } else {
      thumbs.style.display = "none";
    }

    /* Nav arrows hide if single image */
    lb.querySelector("[data-prev]").classList.toggle("is-hidden", lbState.images.length < 2);
    lb.querySelector("[data-next]").classList.toggle("is-hidden", lbState.images.length < 2);
  }

  /* ====== HOOK: replace the stock binding ====== */
  /* The stock bindGallery in index.html binds clicks to elements with [data-glb-src].
     We hijack at the document level (capture phase) so our handler fires first
     and the stock one is short-circuited. */
  document.addEventListener("click", function (e) {
    const cell = e.target.closest && e.target.closest("[data-glb-src]");
    if (!cell) return;

    /* Build the image list for context:
       - PDP: use the active main image + all thumbnails (in their order)
       - Gallery section / grid: just the clicked image (or all data-glb-src cells in same scope) */
    let images = [];
    let startIdx = 0;

    const pdpMedia = document.getElementById("pdpMediaWrap");
    if (pdpMedia && (cell === pdpMedia || pdpMedia.contains(cell))) {
      const mainImg = pdpMedia.querySelector("img");
      const thumbs = Array.from(document.querySelectorAll("#pdpThumbs [data-thumb]"));
      if (thumbs.length) {
        images = thumbs.map(t => ({ src: t.getAttribute("data-thumb"), alt: (t.querySelector("img") && t.querySelector("img").alt) || (mainImg && mainImg.alt) || "" }));
        /* Start on currently active thumb */
        const activeIdx = thumbs.findIndex(t => t.classList.contains("active"));
        startIdx = activeIdx >= 0 ? activeIdx : 0;
      } else {
        images = [{ src: pdpMedia.getAttribute("data-glb-src") || (mainImg && mainImg.src), alt: (mainImg && mainImg.alt) || "" }];
      }
    } else {
      /* Gallery / other: collect all data-glb-src in current viewport scope */
      const all = Array.from(document.querySelectorAll("[data-glb-src]"))
        .filter(el => !el.closest("#pdpMediaWrap"));
      images = all.map(el => {
        const im = el.querySelector("img");
        return { src: el.getAttribute("data-glb-src") || (im && im.src), alt: (im && im.alt) || "" };
      });
      startIdx = all.indexOf(cell);
      if (startIdx < 0) startIdx = 0;
    }

    e.stopPropagation();
    e.preventDefault();
    openLb(images, startIdx);
  }, true /* capture phase — beats the stock handler */);

  /* Hide the stock glb element if it exists, so it never flashes */
  const stockGlbHide = () => {
    const stock = document.getElementById("glb-host");
    if (stock) stock.style.display = "none";
  };
  setInterval(stockGlbHide, 500);
  document.addEventListener("DOMContentLoaded", stockGlbHide);

  /* ================================================================
     2. IMAGE LOADING SKELETON ON PDP
     ================================================================ */
  function bindPdpImageLoading() {
    const wrap = document.getElementById("pdpMediaWrap");
    if (!wrap) return;
    const img = wrap.querySelector("img");
    if (!img) return;
    const apply = () => {
      if (img.complete && img.naturalWidth > 0) {
        img.classList.add("is-loaded");
        wrap.classList.remove("is-loading");
      } else {
        wrap.classList.add("is-loading");
        img.classList.remove("is-loaded");
      }
    };
    apply();
    img.addEventListener("load", () => {
      img.classList.add("is-loaded");
      wrap.classList.remove("is-loading");
    });
    img.addEventListener("error", () => {
      wrap.classList.remove("is-loading");
    });
  }

  /* Watch the SPA for PDP renders */
  const pdpObserver = new MutationObserver(() => bindPdpImageLoading());
  pdpObserver.observe(document.body, { childList: true, subtree: true });

  /* ================================================================
     2.5 COLOR-AWARE GALLERY — when selecting a different color on PDP,
     swap the thumbnail strip to show only that color's photos.
     Useful for products like acc-carrier-case where gallery has 4 photos × 4 colors.
     We use a naming convention: gallery URLs that include the color slug
     (e.g. "/case-rose-1.webp", "/case-rose-2.webp") are grouped by color.
     ================================================================ */
  const COLOR_GROUPS = {
    /* product-id : function(gallery, color) -> filtered gallery */
    "acc-carrier-case": function (gallery, color) {
      const filtered = (gallery || []).filter(src => new RegExp("[-/]" + color + "[-.]", "i").test(src));
      return filtered.length ? filtered : gallery;
    },
  };

  function applyColorAwareGallery() {
    const thumbs = document.getElementById("pdpThumbs");
    const wrap = document.getElementById("pdpMediaWrap");
    if (!thumbs || !wrap) return;
    const PRODUCTS = window.PRODUCTS || [];
    /* Resolve current product id from URL hash */
    const hash = location.hash || "";
    const m = hash.match(/[?&]id=([^&]+)/);
    if (!m) return;
    const pid = decodeURIComponent(m[1]);
    const p = PRODUCTS.find(x => x.id === pid);
    if (!p || !COLOR_GROUPS[pid]) return;

    /* Detect currently selected color from the active swatch */
    const activeColor = document.querySelector("#colorRow [aria-checked='true']");
    const color = activeColor ? activeColor.getAttribute("data-color") : (p.colors && p.colors[0]);
    if (!color) return;

    const filtered = COLOR_GROUPS[pid](p.gallery || [], color);
    /* Rebuild thumb strip in-place — preserves the click handler binding from the page */
    thumbs.innerHTML = filtered.map((src, i) =>
      `<button type="button" class="pdp__thumb${i === 0 ? " active" : ""}" data-thumb="${src}" aria-label="${p.id} — ракурс ${i+1}"><img src="${src}" alt="" loading="lazy"/></button>`
    ).join("");
    /* Re-bind clicks */
    Array.from(thumbs.querySelectorAll("[data-thumb]")).forEach(b => {
      b.addEventListener("click", () => {
        const src = b.getAttribute("data-thumb");
        const im = document.getElementById("pdpImg");
        if (im) im.src = src;
        wrap.setAttribute("data-glb-src", src);
        Array.from(thumbs.querySelectorAll("[data-thumb]")).forEach(x => x.classList.toggle("active", x === b));
      });
    });
    /* Update main image to first photo of this color */
    if (filtered[0]) {
      const im = document.getElementById("pdpImg");
      if (im) im.src = filtered[0];
      wrap.setAttribute("data-glb-src", filtered[0]);
    }
  }

  /* Hook color clicks (delegated, after the page's own handler runs) */
  document.addEventListener("click", (e) => {
    const btn = e.target.closest && e.target.closest("#colorRow [data-color]");
    if (!btn) return;
    setTimeout(applyColorAwareGallery, 30);
  });
  /* Initial application on PDP render — only run once per hash change */
  let lastPdpHash = "";
  function maybeApplyColorAware() {
    const hash = location.hash || "";
    if (hash === lastPdpHash) return;
    if (document.getElementById("pdpThumbs") && document.getElementById("colorRow")) {
      lastPdpHash = hash;
      applyColorAwareGallery();
    }
  }
  window.addEventListener("hashchange", () => { lastPdpHash = ""; setTimeout(maybeApplyColorAware, 100); });
  const colorGalleryObs = new MutationObserver(() => maybeApplyColorAware());
  colorGalleryObs.observe(document.body, { childList: true, subtree: true });

  /* ================================================================
     3. PDP MOBILE SWIPE — convert main image into swipeable when on phone
     ================================================================ */
  function bindPdpSwipe() {
    const wrap = document.getElementById("pdpMediaWrap");
    if (!wrap || window.innerWidth > 720) return;
    if (wrap.__swipeBound) return;
    wrap.__swipeBound = true;

    let sx = 0, sy = 0, active = false;
    wrap.addEventListener("touchstart", (e) => {
      active = true;
      sx = e.touches[0].clientX;
      sy = e.touches[0].clientY;
    }, { passive: true });
    wrap.addEventListener("touchend", (e) => {
      if (!active) return;
      active = false;
      const t = e.changedTouches[0];
      const dx = t.clientX - sx;
      const dy = t.clientY - sy;
      if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy)) return;
      /* swipe → click next/prev thumb */
      const thumbs = Array.from(document.querySelectorAll("#pdpThumbs .pdp__thumb"));
      if (thumbs.length < 2) return;
      const idx = thumbs.findIndex(t => t.classList.contains("active"));
      const dir = dx < 0 ? 1 : -1;
      const next = thumbs[(idx + dir + thumbs.length) % thumbs.length];
      if (next) next.click();
    });
  }
  const pdpSwipeObs = new MutationObserver(() => bindPdpSwipe());
  pdpSwipeObs.observe(document.body, { childList: true, subtree: true });
  window.addEventListener("hashchange", () => setTimeout(bindPdpSwipe, 200));

  /* ================================================================
     7. SETUP HEADER + IMAGE PRELOAD (LCP boost)
     ================================================================ */
  document.addEventListener("DOMContentLoaded", () => {
    /* Mark all PDP product images for preload upgrade */
    bindPdpImageLoading();
    bindPdpSwipe();
  });

  /* ================================================================
     8. ANNOUNCE BAR — ensure marquee runs on mobile too (some old
     UAs were pausing animation due to reduced-motion auto-detect).
     ================================================================ */
  document.addEventListener("DOMContentLoaded", () => {
    /* Already runs by CSS. We just nudge to make sure track is laid out
       (duplicate group if not already duplicated). */
    const track = document.querySelector(".announce__track");
    if (!track) return;
    const groups = track.querySelectorAll(".announce__group");
    if (groups.length === 1) {
      track.appendChild(groups[0].cloneNode(true));
    }
  });

  /* ================================================================
     9. SCROLL HEADER — premium shadow on scroll
     ================================================================ */
  let lastY = 0;
  window.addEventListener("scroll", () => {
    const y = window.scrollY;
    const h = document.querySelector("header.site-header, .site-header, header");
    if (h) h.classList.toggle("is-scrolled", y > 8);
    lastY = y;
  }, { passive: true });

})();
