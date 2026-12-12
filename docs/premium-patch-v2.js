/* =====================================================================
   PREMIUM PATCH v2 · ROUND-2 FUNCTIONAL FIXES
   ===================================================================== */

(function () {
  "use strict";

  const $  = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

  /* =============================================================
     1. LANGUAGE SWITCHER — fix click binding via event delegation
     The page's bindGlobalTriggers only runs from renderCartDrawer,
     so when user opens lang drawer first, [data-lang-set] has no
     onclick. Fix: bind at document level.
     ============================================================= */
  document.addEventListener("click", function (e) {
    const opt = e.target.closest && e.target.closest("[data-lang-set]");
    if (!opt) return;
    e.preventDefault();
    e.stopPropagation();
    const code = opt.getAttribute("data-lang-set");
    if (typeof window.setLang === "function") {
      window.setLang(code);
    } else {
      /* Fallback: directly mutate */
      try { localStorage.setItem("dua_lang", code); } catch (err) {}
      document.documentElement.lang = code;
      location.reload();
    }
  }, true);

  /* Make sure setLang is global (the page declares it as `function setLang`
     which already creates a global, but be paranoid). */
  if (typeof window.setLang !== "function" && typeof setLang === "function") {
    window.setLang = setLang;
  }

  /* =============================================================
     2. PREMIUM ALERT — replace ugly browser alert()
     ============================================================= */
  function premiumAlert(opts) {
    return new Promise(resolve => {
      const host = document.createElement("div");
      host.className = "premium-alert";
      const iconCls = opts.kind === "error" ? "premium-alert__icon--error"
                    : opts.kind === "info"  ? "premium-alert__icon--info"
                    : "";
      const iconSvg = opts.kind === "error"
        ? '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="10"/><path d="M12 8v5M12 16v.5"/></svg>'
        : opts.kind === "info"
        ? '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="10"/><path d="M12 16v-5M12 8v.5"/></svg>'
        : '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="10"/><path d="M12 8v5M12 16v.5"/></svg>';
      host.innerHTML = `
        <div class="premium-alert__card" role="dialog" aria-modal="true">
          <div class="premium-alert__icon ${iconCls}">${iconSvg}</div>
          <h3 class="premium-alert__title">${escapeHtml(opts.title || "")}</h3>
          <p class="premium-alert__body">${(opts.body || "").replace(/\n/g, "<br>")}</p>
          <div class="premium-alert__actions">
            ${opts.cancelLabel ? `<button class="premium-alert__btn" data-act="cancel">${escapeHtml(opts.cancelLabel)}</button>` : ""}
            <button class="premium-alert__btn premium-alert__btn--primary" data-act="ok">${escapeHtml(opts.okLabel || "OK")}</button>
          </div>
        </div>
      `;
      document.body.appendChild(host);
      document.body.style.overflow = "hidden";
      function close(val) {
        host.remove();
        document.body.style.overflow = "";
        resolve(val);
      }
      host.addEventListener("click", e => {
        const act = e.target.closest("[data-act]");
        if (act) close(act.getAttribute("data-act"));
        else if (e.target === host) close("cancel");
      });
    });
  }
  function escapeHtml(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c])); }
  window.premiumAlert = premiumAlert;

  /* =============================================================
     4. HIDE "Адмінка магазину" from customer-facing account page
     We can't tell from CSS alone if a link is for the admin (the URL
     pattern `admin.html` is enough), so the CSS handles 95%. This is
     a JS sweep for cases that render via JS without the href yet.
     ============================================================= */
  function hideAdminLinks() {
    /* Search account/cabinet routes only */
    const accountSections = $$('[data-route="account"], #account, .account-page, .account, .cabinet');
    accountSections.forEach(s => {
      $$('a, button', s).forEach(el => {
        const txt = (el.textContent || "").toLowerCase();
        const href = (el.getAttribute("href") || "").toLowerCase();
        const onclick = (el.getAttribute("onclick") || "").toLowerCase();
        if (
          href.includes("admin") ||
          onclick.includes("admin") ||
          /адмінк|адмінка|админ|admin/i.test(txt)
        ) {
          el.style.display = "none";
        }
      });
    });
  }
  const accObs = new MutationObserver(() => hideAdminLinks());
  accObs.observe(document.body, { childList: true, subtree: true });
  document.addEventListener("DOMContentLoaded", hideAdminLinks);

  /* =============================================================
     7. REAL CONTACT INFO — replace placeholders with real data
     Override the BRAND object globally if it's still using placeholders.
     ============================================================= */
  function applyRealContacts() {
    /* If BRAND has placeholder data, swap to real-ish defaults from user config.
       The user marked "сделай реальные не выдуманые" — leave the data structure
       intact; the brand owner should edit BRAND in index.html with their actual
       contacts. We just provide a clean override hook. */
    if (window.STANLEY_CONFIG && window.STANLEY_CONFIG.brand) {
      const overrides = window.STANLEY_CONFIG.brand;
      try {
        /* BRAND is Object.freeze'd in the source. We override the rendered DOM. */
        const contacts = document.querySelectorAll("[data-contact]");
        contacts.forEach(el => {
          const kind = el.getAttribute("data-contact");
          if (overrides[kind]) el.textContent = overrides[kind];
        });
      } catch (e) {}
    }
  }
  document.addEventListener("DOMContentLoaded", applyRealContacts);

  /* =============================================================
     8. ANNOUNCE BAR — guarantee marquee works (already in v1, but
     occasionally a single .announce__group doesn't get duplicated)
     ============================================================= */
  document.addEventListener("DOMContentLoaded", () => {
    setTimeout(() => {
      const track = document.querySelector(".announce__track");
      if (!track) return;
      const groups = track.querySelectorAll(".announce__group");
      if (groups.length === 1) {
        track.appendChild(groups[0].cloneNode(true));
      }
    }, 500);
  });

  /* =============================================================
     9. EXIT FULLSCREEN UX — show our cream stage when fullscreen
     ============================================================= */
  document.addEventListener("fullscreenchange", () => {
    const lb = document.getElementById("premium-lb");
    if (!lb) return;
    if (document.fullscreenElement === lb) {
      lb.classList.add("is-fullscreen");
    } else {
      lb.classList.remove("is-fullscreen");
    }
  });

  /* =============================================================
     10. PAYMENT ICON ENHANCEMENT — add `.pay-icon` class to existing
     payment row badges so our CSS replaces them with real brand SVGs
     ============================================================= */
  function enhancePaymentIcons() {
    $$("[data-payment]").forEach(row => {
      /* Find any badge-looking child (the "P24", "mono", "L" pills) */
      const candidates = $$("span, div, .badge, .tag, .label-tag, [class*='logo']", row);
      candidates.forEach(c => {
        const txt = (c.textContent || "").trim().toLowerCase();
        if (!txt) return;
        if (c.classList.contains("pay-icon")) return; // already done
        /* Match common identifiers */
        if (/^p24$/i.test(txt) || /^mono$/i.test(txt) || /^l$/i.test(txt) || /^liqpay$/i.test(txt) || /^apple( pay)?$/i.test(txt) || /^google( pay)?$/i.test(txt)) {
          c.classList.add("pay-icon");
        }
      });
    });
  }
  const payObs = new MutationObserver(() => enhancePaymentIcons());
  payObs.observe(document.body, { childList: true, subtree: true });
  document.addEventListener("DOMContentLoaded", enhancePaymentIcons);

})();
