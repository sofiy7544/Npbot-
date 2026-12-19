/**
 * Виписка ФОП (monobank) і запис оплати — чисті правила (без БД і мережі). Дані вигадані.
 * Запуск: npx tsx src/domain/bank-statement.test.ts
 */
import assert from "node:assert/strict";
import { codPrepayNeed, exactDueAmounts, incomingPaymentPlan, type IncomingPaymentView } from "./incoming-payment.js";
import {
  classifyStatementItem,
  maskIban,
  maskName,
  matchTransfer,
  mentionedNumbers,
  nameKey,
  orderDigits,
  refusedText,
  shortPayer,
  textHasLastName,
  transferNoticeText,
  transferRecordedText,
  type CandidateOrder,
  type IncomingTransfer,
  type StatementItem,
} from "./bank-statement.js";

// ── incomingPaymentPlan: арифметика однакова для всіх каналів ──
const cod: IncomingPaymentView = { paymentType: "COD", total: 2200, shippingCost: 0, prepaidAmount: 0, prepayRequired: 200, isPaid: false, status: "NEW" };
const full: IncomingPaymentView = { ...cod, paymentType: "PREPAID", prepayRequired: 0, total: 2999 };
{
  assert.equal(codPrepayNeed(cod), 200);
  assert.equal(codPrepayNeed({ ...cod, prepayRequired: 0, total: 150 }), 150, "старе замовлення дешевше 200 — уся сума");
  assert.deepEqual(incomingPaymentPlan(cod, 200), { ok: true, patch: { prepaidAmount: 200 }, paidTotal: 200, overpaid: 0 }, "наложка: передоплата 200");
  assert.deepEqual(incomingPaymentPlan(cod, 2200), { ok: true, patch: { isPaid: true, prepaidAmount: 2200 }, paidTotal: 2200, overpaid: 0 }, "наложка: уся сума — «оплачено» + prepaid = товари");
  assert.equal(incomingPaymentPlan(cod, 150).ok, false, "наложка: менше передоплати — не записуємо");
  const pre = { ...cod, prepaidAmount: 200 };
  assert.deepEqual(incomingPaymentPlan(pre, 2000), { ok: true, patch: { isPaid: true, prepaidAmount: 2200 }, paidTotal: 2200, overpaid: 0 }, "наложка: решта після передоплати → оплачено (ДОДАЄМО)");
  const part = incomingPaymentPlan(pre, 500);
  assert.ok(!part.ok && part.reason === "short", "наложка: частина решти — не «оплачено» й не записуємо (SB-1028)");
  assert.deepEqual(incomingPaymentPlan(full, 2999), { ok: true, patch: { isPaid: true }, paidTotal: 2999, overpaid: 0 }, "повна оплата");
  assert.equal(incomingPaymentPlan(full, 1000).ok, false, "повна оплата: частина — ні");
  const over = incomingPaymentPlan(full, 3100);
  assert.ok(over.ok && over.overpaid === 101, "переплата — записуємо й повідомляємо скільки зайвого");
  assert.ok(!incomingPaymentPlan({ ...cod, isPaid: true }, 200).ok, "уже оплачено");
  assert.ok(!incomingPaymentPlan({ ...cod, status: "CANCELLED" }, 200).ok, "скасоване");
  assert.ok(!incomingPaymentPlan({ ...cod, prepaidAmount: 2200 }, 200).ok, "нічого не винні");
  assert.ok(!incomingPaymentPlan(cod, 0).ok && !incomingPaymentPlan(cod, -5).ok && !incomingPaymentPlan(cod, Number.NaN).ok, "сума ≤ 0 / NaN");

  assert.deepEqual(exactDueAmounts(cod), [200, 2200], "наложка: передоплата або вся сума");
  assert.deepEqual(exactDueAmounts(pre), [2000], "передоплату внесено — лише решта");
  assert.deepEqual(exactDueAmounts(full), [2999]);
  assert.deepEqual(exactDueAmounts({ ...full, shippingCost: 100, total: 3099 }), [2999, 3099], "старе замовлення з доставкою в сумі");
  assert.deepEqual(exactDueAmounts({ ...cod, isPaid: true }), []);
}

// ── Імена ──
{
  assert.equal(nameKey("Іваненко"), nameKey("IVANENKO"));
  assert.equal(nameKey("Иваненко"), nameKey("Ivanenko"));
  assert.equal(nameKey("Шевчук"), nameKey("Shevchuk"));
  assert.equal(nameKey("Ткачук"), nameKey("TKACHUK"));
  assert.equal(nameKey("Гнатюк"), nameKey("Hnatiuk"));
  assert.equal(nameKey("Гнатюк"), nameKey("Gnatyuk"), "ru-транслітерація г→g, ю→yu");
  assert.equal(nameKey("Цибуленко"), nameKey("Tsybulenko"));
  assert.equal(nameKey("Марія"), nameKey("Mariia"));
  assert.equal(nameKey("Мария"), nameKey("Mariya"));
  assert.equal(nameKey("Коваль"), nameKey("Koval"));
  assert.equal(nameKey("Григор'єв"), nameKey("Григорьев"));
  assert.equal(nameKey("Хоменко"), nameKey("Khomenko"));
  assert.notEqual(nameKey("Коваль"), nameKey("Ковальчук"));
  assert.ok(textHasLastName("ТЕСТОВИЧЕНКО ІВАН ПЕТРОВИЧ", "Тестовиченко"));
  assert.ok(textHasLastName("TESTOVYCHENKO IVAN", "Тестовиченко"), "латиниця в банку, кирилиця в CRM");
  assert.ok(textHasLastName("Ivan Testovychenko-Petrenko", "Петренко"), "подвійне прізвище");
  assert.ok(!textHasLastName("ТЕСТОВИЧЕНКО ІВАН", "Ів"), "коротке (< 3) — ніколи не ознака");
  assert.ok(!textHasLastName("Коваленко Ірина", "Коваль"), "частина слова — не збіг");
}

// ── Номери замовлень у тексті ──
{
  assert.equal(orderDigits("SB-1234"), "1234");
  const m = mentionedNumbers("Оплата за замовлення SB-1234, тел 0670000000, сума 200");
  assert.ok(m.prefixed.has("1234") && m.bare.size === 0, "голі цифри серед тексту — не номер: " + JSON.stringify([...m.bare]));
  assert.ok(mentionedNumbers("сб1240").prefixed.has("1240"));
  assert.ok(mentionedNumbers("СБ 1240").prefixed.has("1240"), "кирилиця «СБ»");
  assert.ok(mentionedNumbers("№1240").prefixed.has("1240"));
  assert.ok(mentionedNumbers("#1234").prefixed.has("1234"), "«#1234»");
  assert.ok(mentionedNumbers("замовлення 1234").prefixed.has("1234"), "«замовлення 1234»");
  assert.ok(mentionedNumbers("Замовлення №1234").prefixed.has("1234"));
  assert.ok(mentionedNumbers("заказ 1240").prefixed.has("1240"));
  assert.ok(mentionedNumbers("order 1240").prefixed.has("1240"));
  // «Голий» номер — лише коли ВЕСЬ коментар — це 3–7 цифр; цифри з опису / масок карток — ніколи.
  assert.ok(mentionedNumbers("1234", " 1234 ").bare.has("1234"), "коментар — лише номер");
  assert.equal(mentionedNumbers("Переказ з картки 5375 **** **** 1234", "").bare.size, 0, "маска картки — не номер");
  assert.equal(mentionedNumbers("передоплата 19.12.2026", "передоплата 19.12.2026").bare.size, 0, "дата — не номер");
  assert.equal(mentionedNumbers("тел 067 000 1234", "тел 067 000 1234").bare.size, 0, "кінець телефону — не номер");
  assert.equal(mentionedNumbers("відділення 125", "відділення 125").bare.size, 0, "відділення — не номер");
  assert.equal(mentionedNumbers("Переказ з картки 5375 **** **** 1234", "").prefixed.size, 0);
}

// ── Класифікація рядків виписки ──
const own = { ibans: ["UA000000000000000000000000001", "UA000000000000000000000000002"], ownerName: "Власниченко Олена Петрівна" };
const base: StatementItem = { id: "tx-1", time: 1_766_000_000, amount: 20_000, currencyCode: 980, description: "Оплата за товар", counterName: "ТЕСТОВИЧЕНКО ІВАН ПЕТРОВИЧ", counterIban: "UA009999990000000000000001234" };
{
  const c = classifyStatementItem(base, own);
  assert.ok(c.kind === "incoming" && c.transfer.amountUah === 200 && c.transfer.whole && c.transfer.ibanLast4 === "…1234" && c.transfer.payer.includes("ТЕСТОВИЧЕНКО") && !c.transfer.manualOnly, JSON.stringify(c));
  const ign = (p: Partial<StatementItem>) => {
    const r = classifyStatementItem({ ...base, ...p }, own);
    return r.kind === "ignore" ? r.reason : "incoming";
  };
  assert.equal(ign({ amount: -20_000 }), "outgoing");
  assert.equal(ign({ currencyCode: 840 }), "currency");
  assert.equal(ign({ description: "Зарахування коштів за інтернет-еквайринг", counterName: "" }), "acquiring");
  assert.equal(ign({ description: "Acquiring settlement" }), "acquiring");
  assert.equal(ign({ description: "Плата від mono", counterName: "" }), "acquiring", "«Плата від mono»");
  assert.equal(ign({ description: "плата від моно", counterName: "" }), "acquiring", "«плата від моно»");
  assert.equal(ign({ description: "Моно пей: зарахування", counterName: "" }), "acquiring", "«моно пей»");
  assert.equal(ign({ counterName: "АТ «Універсал Банк»", description: "Переказ" }), "acquiring");
  assert.equal(ign({ counterName: "monobank", description: "Відшкодування" }), "acquiring");
  assert.equal(ign({ description: "Кешбек", counterName: "" }), "cashback");
  const refund = classifyStatementItem({ ...base, description: "Повернення коштів" }, own);
  assert.ok(refund.kind === "incoming" && refund.transfer.manualOnly && refund.transfer.manualWhy === "refund", "повернення — не мовчки, лише повідомлення");
  assert.equal(ign({ counterIban: "UA000000000000000000000000002" }), "own", "свій IBAN");
  assert.equal(ign({ counterName: "ВЛАСНИЧЕНКО ОЛЕНА ПЕТРІВНА", counterIban: "" }), "own", "ім'я власника ФОП");
  assert.equal(ign({ description: "Переказ між своїми рахунками", counterName: "", counterIban: "" }), "own");
  // Без платника (немає ні імені, ні IBAN, ні «Від: …») — НЕ мовчки: повідомлення менеджерам, сам не записує.
  const noCp = classifyStatementItem({ ...base, description: "З картки monobank *1234", counterName: "", counterIban: "" }, own);
  assert.ok(noCp.kind === "incoming" && noCp.transfer.manualOnly && noCp.transfer.manualWhy === "no_counterpart", JSON.stringify(noCp));
  assert.ok(transferNoticeText(noCp.transfer, { kind: "manual", reason: "manual_only", suggestions: [] }).includes("немає ні імені, ні рахунку платника"));
  // Частковий збіг з іменем власника (лише прізвище, інше ім'я) — це не «свій рахунок», а звичайний переказ.
  assert.equal(ign({ counterName: "ВЛАСНИЧЕНКО ІВАН", counterIban: "" }), "incoming", "лише прізвище власника — не «свій»");
  assert.equal(ign({ counterName: "ВЛАСНИЧЕНКО ОЛЕНА", counterIban: "" }), "own", "прізвище + ім'я власника — свій");
  assert.equal(ign({ id: "" }), "bad");
  // «Від: …» з картки на картку — платник з опису.
  const p2p = classifyStatementItem({ ...base, counterName: undefined, counterIban: undefined, description: "Від: Іван Тестовиченко" }, own);
  assert.ok(p2p.kind === "incoming" && p2p.transfer.payer === "Іван Тестовиченко");
  const legal = classifyStatementItem({ ...base, counterEdrpou: "12345678" }, own);
  assert.ok(legal.kind === "incoming" && legal.transfer.manualOnly && legal.transfer.manualWhy === "legal", "юрособа — лише повідомлення");
  const hold = classifyStatementItem({ ...base, hold: true }, own);
  assert.ok(hold.kind === "incoming" && hold.transfer.hold && hold.transfer.manualOnly && hold.transfer.manualWhy === "hold", "hold — не записуємо");
  const withComment = classifyStatementItem({ ...base, comment: "1001" }, own);
  assert.ok(withComment.kind === "incoming" && withComment.transfer.comment === "1001");
  const kop = classifyStatementItem({ ...base, amount: 20_050 }, own);
  assert.ok(kop.kind === "incoming" && !kop.transfer.whole && kop.transfer.amountUah === 200.5);
}

// ── Пошук замовлення ──
const T0 = 1_766_000_000; // секунди
const order = (n: number, p: Partial<CandidateOrder> = {}): CandidateOrder => ({
  id: BigInt(n), number: `SB-${1000 + n}`, lastName: "Тестовиченко", firstName: "Іван", createdAt: new Date((T0 - 3600) * 1000),
  paymentType: "COD", total: 2200, shippingCost: 0, prepaidAmount: 0, prepayRequired: 200, isPaid: false, status: "NEW", ...p,
});
const tr = (p: Partial<IncomingTransfer> = {}): IncomingTransfer => ({ txId: "tx", time: T0, amountUah: 200, whole: true, payer: "ТЕСТОВИЧЕНКО ІВАН ПЕТРОВИЧ", ibanLast4: "…1234", text: "Оплата за товар", manualOnly: false, ...p });
{
  const a = order(1);
  const r = matchTransfer(tr(), [a, order(2, { lastName: "Інший", total: 3000, prepayRequired: 200, prepaidAmount: 200 })]);
  assert.ok(r.kind === "auto" && r.order === a && r.signal === "last_name" && r.due === 200, "одне замовлення на 200 + прізвище платника → авто");

  const byNo = matchTransfer(tr({ payer: "ПЕТРЕНКО ОЛЕНА", text: "оплата SB-1001" }), [a]);
  assert.ok(byNo.kind === "auto" && byNo.signal === "number", "номер замовлення в коментарі → авто (платить інша людина)");

  const noSig = matchTransfer(tr({ payer: "ПЕТРЕНКО ОЛЕНА", text: "Оплата" }), [a]);
  assert.ok(noSig.kind === "manual" && noSig.reason === "no_signal" && noSig.suggestions[0]?.order === a, "лише сума — НЕ записуємо, підказуємо");

  const two = matchTransfer(tr(), [a, order(3)]);
  assert.ok(two.kind === "manual" && two.reason === "several" && two.suggestions.length === 2, "два замовлення чекають 200 — не вгадуємо");

  const wrongAmount = matchTransfer(tr({ amountUah: 300 }), [a]);
  assert.ok(wrongAmount.kind === "manual" && wrongAmount.reason === "no_candidate" && wrongAmount.suggestions[0]?.order === a, "сума інша — підказка за прізвищем");

  const none = matchTransfer(tr({ amountUah: 777, payer: "НЕХТО" }), [a]);
  assert.ok(none.kind === "manual" && none.reason === "no_candidate" && none.suggestions.length === 0);

  const other = matchTransfer(tr({ text: "оплата SB-1099" }), [a]);
  assert.ok(other.kind === "manual" && other.reason === "other_number", "у коментарі інший номер — не записуємо");

  const amountAsNumber = matchTransfer(tr({ payer: "ПЕТРЕНКО", text: "1200", comment: "1200" }), [order(200, { number: "SB-1200", total: 1200, prepayRequired: 1200 })]);
  assert.ok(amountAsNumber.kind === "manual", "«1200» у коментарі = сума, а не номер без префікса");

  // Номер без префікса: лише коли весь коментар — номер; маска картки / дата / телефон / відділення — НІКОЛИ.
  const stranger = (n: number) => order(n, { lastName: "Коваль", firstName: "Марія" });
  const bareOnly = matchTransfer(tr({ payer: "СИДОРЕНКО ОЛЕГ", text: "1234", comment: "1234" }), [stranger(234)]);
  assert.ok(bareOnly.kind === "auto" && bareOnly.signal === "number", "коментар «1234» — номер SB-1234");
  const card = matchTransfer(tr({ payer: "СИДОРЕНКО ОЛЕГ", text: "Переказ з картки 5375 **** **** 1234", comment: "" }), [stranger(234)]);
  assert.ok(card.kind === "manual" && card.reason === "no_signal", "цифри маски картки — не номер замовлення");
  const date = matchTransfer(tr({ payer: "СИДОРЕНКО ОЛЕГ", text: "передоплата 19.12.2026", comment: "передоплата 19.12.2026" }), [stranger(1026)]);
  assert.ok(date.kind === "manual", "дата — не номер SB-2026");
  const phone = matchTransfer(tr({ payer: "СИДОРЕНКО ОЛЕГ", text: "тел 067 000 1234", comment: "тел 067 000 1234" }), [stranger(234)]);
  assert.ok(phone.kind === "manual", "кінець телефону — не номер");
  const branch = matchTransfer(tr({ payer: "СИДОРЕНКО ОЛЕГ", text: "відділення 1125", comment: "відділення 1125" }), [stranger(125)]);
  assert.ok(branch.kind === "manual", "відділення — не номер");
  const hash = matchTransfer(tr({ payer: "СИДОРЕНКО ОЛЕГ", text: "#1234" }), [stranger(234)]);
  assert.ok(hash.kind === "auto" && hash.signal === "number", "«#1234» → авто");
  const word = matchTransfer(tr({ payer: "СИДОРЕНКО ОЛЕГ", text: "замовлення 1234" }), [stranger(234)]);
  assert.ok(word.kind === "auto" && word.signal === "number", "«замовлення 1234» → авто");

  // Прізвище збіглось, а ім'я інше — це може бути інша людина: лише вручну.
  const petrenko = order(30, { lastName: "Петренко", firstName: "Олена" });
  const mism = matchTransfer(tr({ payer: "ПЕТРЕНКО АНДРІЙ", text: "Оплата" }), [petrenko]);
  assert.ok(mism.kind === "manual" && mism.reason === "name_mismatch" && mism.suggestions[0]?.order === petrenko, JSON.stringify(mism.kind === "manual" && mism.reason));
  assert.ok(transferNoticeText(tr(), { kind: "manual", reason: "name_mismatch", suggestions: [] }).includes("ім'я платника інше"));
  assert.equal(matchTransfer(tr({ payer: "PETRENKO OLENA", text: "Оплата" }), [petrenko]).kind, "auto", "латиниця, те саме ім'я");
  assert.equal(matchTransfer(tr({ payer: "ПЕТРЕНКО О.", text: "Оплата" }), [petrenko]).kind, "auto", "ініціал збігається");
  assert.equal(matchTransfer(tr({ payer: "ПЕТРЕНКО А.", text: "Оплата" }), [petrenko]).kind, "manual", "ініціал інший");
  assert.equal(matchTransfer(tr({ payer: "ПЕТРЕНКО", text: "Оплата" }), [petrenko]).kind, "auto", "лише прізвище — не порівняти ім'я");
  assert.equal(matchTransfer(tr({ payer: "ПЕТРЕНКО АНДРІЙ", text: "SB-1030" }), [petrenko]).kind, "auto", "номер замовлення важить більше за ім'я");

  // Передоплату внесено ВРУЧНУ (не автоматично з відомим переказом) — можливо, це той самий переказ: лише вручну.
  const codHalf = order(40, { total: 1000, prepayRequired: 500, prepaidAmount: 500 });
  const pm = matchTransfer(tr({ amountUah: 500 }), [codHalf]);
  assert.ok(pm.kind === "manual" && pm.reason === "prepaid_manual", "передоплата вручну + той самий переказ — не рахуємо двічі");
  assert.ok(transferNoticeText(tr(), pm.kind === "manual" ? pm : { kind: "manual", reason: "several", suggestions: [] }).includes("Передоплату вже внесено вручну"), "текст «Передоплату вже внесено вручну»");
  const auto500 = matchTransfer(tr({ amountUah: 500 }), [{ ...codHalf, autoPrepaid: 500 }]);
  assert.ok(auto500.kind === "auto", "передоплату записано автоматично (переказ / інвойс) — решту можна записати");
  assert.equal(matchTransfer(tr({ amountUah: 500 }), [{ ...codHalf, autoPrepaid: 200 }]).kind, "manual", "частину внесли вручну — лише вручну");

  assert.ok(matchTransfer(tr({ manualOnly: true }), [a]).kind === "manual", "юрособа / hold — лише вручну");
  assert.ok(matchTransfer(tr({ whole: false, amountUah: 200.5 }), [a]).kind === "manual", "копійки — лише вручну");

  const fullPay = matchTransfer(tr({ amountUah: 2200 }), [a]);
  assert.ok(fullPay.kind === "auto" && fullPay.due === 2200, "наложка: уся сума одразу — теж точний збіг");

  // Вікно: старіше 14 днів, створене пізніше ніж за 30 хв після переказу, скасоване / оплачене / відправлене — не кандидати.
  assert.equal(matchTransfer(tr(), [order(4, { createdAt: new Date((T0 - 15 * 86400) * 1000) })]).kind, "manual");
  assert.equal(matchTransfer(tr(), [order(5, { createdAt: new Date((T0 + 3600) * 1000) })]).kind, "manual");
  assert.equal(matchTransfer(tr(), [order(6, { createdAt: new Date((T0 + 600) * 1000) })]).kind, "auto", "менеджер вніс замовлення через 10 хв після оплати");
  assert.equal(matchTransfer(tr(), [order(7, { status: "CANCELLED" })]).kind, "manual");
  assert.equal(matchTransfer(tr(), [order(8, { isPaid: true })]).kind, "manual");
  assert.equal(matchTransfer(tr(), [order(9, { status: "SHIPPED" })]).kind, "manual", "відправлене — лише вручну (ТТН уже з наложкою)");
  // Друге замовлення того ж клієнта на іншу суму не заважає.
  assert.equal(matchTransfer(tr(), [a, order(10, { total: 5000, prepaidAmount: 200 })]).kind, "auto");
}

// ── Тексти: екранування, маски ──
{
  assert.equal(maskIban("UA00 0000 0000 0000 0000 0000 1234"), "…1234");
  assert.equal(maskIban(""), "");
  assert.equal(maskName("Тестовиченко"), "Т***");
  const n = transferNoticeText(tr({ payer: "<b>X</b>", text: "a<script>" }), { kind: "manual", reason: "several", suggestions: [{ order: order(1), due: 200 }] }, "https://hub.example.com/crm");
  assert.ok(n.includes("💳 <b>Надходження на рахунок ФОП: 200 ₴</b>") && n.includes("&lt;b&gt;X") && n.includes("a&lt;script&gt;") && n.includes('href="https://hub.example.com/crm#order-1"') && n.includes("до сплати 200 ₴") && n.includes("Кілька замовлень"), n);
  assert.ok(transferNoticeText(tr(), { kind: "manual", reason: "no_candidate", suggestions: [] }).includes("не знайшли"));
  const ok = transferRecordedText(tr(), { number: "SB-1001", id: 1n }, "Статус не змінено.");
  assert.ok(ok.startsWith("✅ <b>Оплату переказом записано:</b> SB-1001 · 200 ₴ · ТЕСТОВИЧЕНКО"), ok);
  const ref = transferNoticeText(tr(), { kind: "manual", reason: "record_refused", detail: "already_paid", suggestions: [{ order: order(1), due: 200 }] });
  assert.ok(ref.includes("записати автоматично не вдалося (замовлення вже оплачене)") && !ref.includes("немає ні номера"), ref);
  assert.equal(refusedText("<x>"), "код <x>");
  assert.ok(transferNoticeText(tr(), { kind: "manual", reason: "error", suggestions: [] }).includes("⚠️ помилка обробки"));
  assert.ok(transferNoticeText(tr({ manualWhy: "hold" }), { kind: "manual", reason: "manual_only", suggestions: [] }).includes("ще не завершено банком"));
  assert.equal(shortPayer("ТЕСТОВИЧЕНКО ІВАН ПЕТРОВИЧ", "Тестовиченко"), "ТЕСТОВИЧЕНКО І.");
  assert.equal(shortPayer("Іван Тестовиченко", "Тестовиченко"), "Тестовиченко І.", "прізвище другим словом");
  assert.equal(shortPayer("", "Тестовиченко"), "");
}

console.log("bank-statement: OK");
