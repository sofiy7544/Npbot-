/** 27.12.2026: одна картка замовлення в групі — зміна клієнта замінює стару, оплата оновлює її на місці. */
import assert from "node:assert/strict";
import type { Api } from "grammy";
import type { OrderCards, OrderWithItems } from "../../application/ports/notifier.js";
import { TelegramOrderNotifier } from "./TelegramOrderNotifier.js";

const order = (over: Record<string, unknown> = {}) =>
  ({
    id: 35n, number: "SB-35", source: "FACEBOOK", status: "NEW", paymentType: "PREPAID", paymentMethod: null, prepayRequired: 0, prepaidAmount: 0, isPaid: false,
    total: 3448, subtotal: 3448, discount: 0, shippingCost: 0, codFee: 0, firstName: "Тест", lastName: "Тестова", phone: "+380670000000", email: null,
    deliveryType: "NP_BRANCH", cityName: "Харків", warehouseNumber: "148", warehouseText: null, courierAddress: null, comment: null, receiptAt: null,
    items: [{ name: "ProTour", color: "Chili", qty: 1, unitPrice: 3448 }],
    ...over,
  }) as unknown as OrderWithItems;

function setup() {
  const live = new Map<string, string>();
  const log: string[] = [];
  const store = new Map<string, OrderCards>();
  const fail = { send: new Set<number>(), del: false };
  let id = 0;
  const api = {
    sendMessage: async (chat: number, text: string) => {
      await new Promise((r) => setTimeout(r, 5));
      if (fail.send.has(chat)) throw new Error("send failed");
      live.set(`${chat}:${++id}`, text);
      log.push(`send ${chat}:${id}`);
      return { message_id: id };
    },
    deleteMessage: async (chat: number, m: number) => {
      if (fail.del) throw new Error("message can't be deleted");
      live.delete(`${chat}:${m}`);
      log.push(`del ${chat}:${m}`);
    },
    editMessageText: async (chat: number, m: number, text: string) => { live.set(`${chat}:${m}`, text); },
  } as unknown as Api;
  const cards = { load: async (o: bigint) => store.get(String(o)) ?? null, save: async (o: bigint, c: OrderCards) => void store.set(String(o), c) };
  return { live, log, fail, n: new TelegramOrderNotifier(api, [-1, -2], "https://hub.example.com", cards) };
}

const COD = { paymentType: "COD", prepayRequired: 200 };
const CHANGE = ["оплата: PREPAID→COD", "побажання: <b>швидше</b>"];

{ // зміна одразу після створення (без очікування) — у кожній групі лишається одна, нова картка
  const t = setup();
  await Promise.all([t.n.orderCreated(order(), { unknownSkus: ["x-1"] }), t.n.orderRevised(order(COD), CHANGE)]);
  assert.equal(t.live.size, 2);
  for (const text of t.live.values()) {
    assert.match(text, /Змінене замовлення SB-35/);
    assert.match(text, /Передоплата → Накладений платіж/);
    assert.match(text, /&lt;b&gt;швидше/);
    assert.match(text, /Перевірте ціну/); // попередження не губиться
  }
  assert.ok(t.log.findIndex((l) => l.startsWith("del")) > t.log.map((l) => l.startsWith("send")).lastIndexOf(true), "спершу нова, потім видаляємо стару");
  await t.n.orderRevised(order(COD), ["телефон"]);
  assert.equal(t.live.size, 2);
}
{ // нова картка в одну з груп не дійшла — там лишається стара
  const t = setup();
  await t.n.orderCreated(order());
  t.fail.send.add(-2);
  await t.n.orderRevised(order(COD), CHANGE);
  const of = (c: number) => [...t.live].filter(([k]) => k.startsWith(`${c}:`)).map(([, v]) => v);
  assert.equal(of(-1).length, 1);
  assert.match(of(-1)[0]!, /Змінене/);
  assert.equal(of(-2).length, 1);
  assert.match(of(-2)[0]!, /Нове замовлення/);
}
{ // видалити не можна (старша за 48 год) — стара стає коротким рядком
  const t = setup();
  await t.n.orderCreated(order());
  t.fail.del = true;
  await t.n.orderRevised(order(COD), CHANGE);
  assert.equal([...t.live.values()].filter((v) => /дивіться нову картку/.test(v)).length, 2);
}
{ // оплата — та сама картка, без нових повідомлень
  const t = setup();
  await t.n.orderCreated(order());
  const sends = t.log.length;
  const before = [...t.live.values()][0];
  await t.n.orderPaid(order({ isPaid: true, prepaidAmount: 3448 }));
  assert.equal(t.log.length, sends);
  assert.notEqual([...t.live.values()][0], before);
}
console.log("order-cards: ok");
