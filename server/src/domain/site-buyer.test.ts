/** Номер відділення з тексту, мітка замовлення з сайту. Запуск: npx tsx src/domain/site-buyer.test.ts */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ttnRequestState } from "./ttn-request.js";
import { warehouseNumberFromText as wh } from "./np-warehouses.js";
import { parseSiteOrderToken, siteOrderToken } from "./site-order-token.js";

// Копія правила на сайті (docs/np-number.js) має відповідати так само.
const win: { npNumberFromText?: (t: string) => string } = {};
new Function("window", readFileSync(new URL("../../../docs/np-number.js", import.meta.url), "utf8"))(win);

let n = 0;
const eq = (text: string, want: string | null) => {
  assert.equal(wh(text), want, `«${text}»`);
  assert.equal(win.npNumberFromText!(text) || null, want, `сайт: «${text}»`);
  n++;
};
eq("Відділення №5", "5");
eq("Відділення №5 (до 30 кг на одне місце): вул. Садова, 12", "5");
eq('Поштомат "Нова Пошта" №12345: вул. Садова, 12', "12345");
eq("поштомат 12345", "12345");
eq("відд. 7", "7");
eq("від 5", "5");
eq("НП 5", "5");
eq("отделение 14", "14");
eq("№ 3", "3");
eq("12", "12");
eq("5, вул. Садова 12", "5");
eq("5-те відділення", "5");
eq("5 відділення", "5");
eq("вул. Садова 5, відділення 3", "3");
eq("біля школи, відділення 1", "1");
eq("вул. Садова 5", null);
eq("вул Хрещатик 22, кв 5", null);
eq("Садова 5", null);
eq("вул. Садова №5", null);
eq("просп. Миру, буд. №12", null);
eq("вул. Садова 5 поштомат", null);
eq("Пункт приймання-видачі (до 30 кг): вул. Миру, 5", null);
eq("Відділення на Садовій 5", null);
eq("вул. 12 Квітня", null);
eq("12 Квітня вулиця", null);
eq("5А", null);
eq("5/7", null);
eq("біля дому", null);
eq("", null);

const t = siteOrderToken(1050n, "test-key")!;
assert.match(t, /^[A-Za-z0-9_-]{1,64}$/, "мітка підходить для /start");
assert.equal(parseSiteOrderToken(t, "test-key"), 1050n);
assert.equal(parseSiteOrderToken(t.replace("1050", "1051"), "test-key"), null, "чужий номер з тим самим підписом");
assert.equal(parseSiteOrderToken(t, "other-key"), null);
assert.equal(parseSiteOrderToken("ord_1050_", "test-key"), null);
assert.equal(parseSiteOrderToken("go_q40-cream", "test-key"), null);
assert.equal(siteOrderToken(1n, ""), null);
assert.equal(parseSiteOrderToken(t, ""), null);
const now = new Date("2026-12-26T12:00:00Z"), ago = (h: number) => new Date(now.getTime() - h * 3_600_000);
assert.equal(ttnRequestState([{ id: 1n, type: "ttn_requested", createdAt: ago(1) }], now)?.state, "pending");
assert.equal(ttnRequestState([{ id: 1n, type: "ttn_requested", createdAt: ago(25) }], now)?.state, "expired");
assert.equal(ttnRequestState([{ id: 2n, type: "ttn_approved", createdAt: ago(1) }, { id: 1n, type: "ttn_requested", createdAt: ago(2) }], now), null);
assert.equal(ttnRequestState([], now), null);
console.log(`site-buyer: ${n + 12} passed`);
