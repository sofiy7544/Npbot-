/**
 * Робочі групи на справжній базі (лише локальна тестова БД!):
 *   - ТТН через підтвердження в Posta: запит → одна картка; повторний запит не дублює; ✅ створює ТТН рівно раз
 *     (навіть два натискання одночасно); ❌ — без ТТН; помилка НП → «Спробувати ще раз»; вимкнено / Posta не
 *     активна → «direct» (як раніше); стара картка нічого не робить.
 *   - TelegramChatService.purposeChat: лише ACTIVE.
 *   - тексти груп: екранування, без зайвого.
 * Запуск: DATABASE_URL=… npx tsx scripts/group-posts-db.ts
 */
import "./_guard-test-db.js"; // має бути першим: тести з базою — лише на локальній тестовій БД (аудит 19.12.2026)
import { PrismaClient } from "@prisma/client";
import { TtnApprovalService, type Button } from "../src/application/use-cases/orders/TtnApprovalService.js";
import { TelegramChatService } from "../src/application/use-cases/admin/TelegramChatService.js";
import { codOf, receiptText, suppliesArrivalText, ttnRequestText } from "../src/domain/group-posts.js";
import { ok as okR, err as errR, AppError } from "../src/shared/result.js";

const url = process.env.DATABASE_URL ?? "";
if (!/localhost|127\.0\.0\.1/.test(url)) {
  console.log("group-posts-db: пропущено (потрібна локальна тестова база)");
  process.exit(0);
}
const prisma = new PrismaClient();
let passed = 0, failed = 0;
const check = (name: string, cond: boolean, extra?: unknown) => {
  if (cond) { passed++; console.log("✅", name); } else { failed++; console.error("❌", name, JSON.stringify(extra ?? "").slice(0, 400)); }
};
const tag = "gptest-" + Date.now();

async function main() {
  // ── тексти ──
  const view = {
    number: "SB-1013", firstName: "Олена", lastName: "Коваль <script>", phone: "+380501234567", cityName: "Одеса",
    deliveryType: "NP_BRANCH", warehouseNumber: "5", warehouseText: null, courierAddress: null,
    paymentType: "COD", isPaid: false, total: 2400, shippingCost: 0, prepaidAmount: 200,
    items: [{ name: "Quencher 40oz", color: "Rose", qty: 2 }],
  };
  const req = ttnRequestText(view, "Власник");
  check("запит ТТН: номер, відділення, наложка, екранування", req.includes("SB-1013") && req.includes("відділення №5") && req.includes("2 200 ₴") && !req.includes("<script>") && req.includes("&lt;script&gt;"), req);
  check("наложка = сума − доставка − передоплата", codOf(view) === 2200 && codOf({ ...view, isPaid: true }) === 0 && codOf({ ...view, paymentType: "PREPAID" }) === 0);
  const rc = receiptText({ number: "SB-1013", customer: "Олена", channel: "TELEGRAM", total: 2400, dueNow: 200, paymentType: "COD", crmUrl: "https://x.test/crm" }, true);
  check("чек: замовлення, сума до сплати, файл наступним", rc.includes("SB-1013") && rc.includes("200 ₴") && rc.includes("наступним"), rc);
  const sa = suppliesArrivalText({ no: "З-0007", supplier: "Опт & Ко", lines: [{ name: "Quencher · Rose", sku: "q40-rose", qty: 10, stockAfter: 12 }, { name: "Cup", sku: "c", qty: 5, stockAfter: null }], by: "Софія" });
  check("поставка: рядки, разом, екранування", sa.includes("+10 шт (тепер на складі 12)") && sa.includes("Разом: 15 шт") && sa.includes("Опт &amp; Ко"), sa);

  // ── purposeChat ──
  const chatA = -999_000_000_000 - Math.floor(Math.random() * 1000);
  await prisma.telegramChat.create({ data: { chatId: BigInt(chatA), title: tag, type: "channel", mode: "OBSERVE", purpose: "shipping_" + tag } });
  const chats = new TelegramChatService(prisma, [], null);
  check("purposeChat: OBSERVE → null", (await chats.purposeChat("shipping_" + tag)) === null);
  await prisma.telegramChat.update({ where: { chatId: BigInt(chatA) }, data: { mode: "ACTIVE" } });
  const chats2 = new TelegramChatService(prisma, [], null);
  check("purposeChat: ACTIVE → chat id", (await chats2.purposeChat("shipping_" + tag)) === chatA);

  // ── ТТН через Posta ──
  const mkOrder = (n: number) => prisma.order.create({
    data: {
      number: `${tag}-${n}`, status: "CONFIRMED", total: 2400, subtotal: 2400, source: "SITE", cityName: "Одеса",
      firstName: "Тест", lastName: "Пошта", phone: "+38050000" + String(1000 + n), paymentType: "COD", prepaidAmount: 200,
      items: { create: [{ sku: "q40-rose", name: "Quencher 40oz", color: "Rose", qty: 2, unitPrice: 1200 }] },
    } as never,
  });
  const posts: Array<{ chatId: number; html: string; buttons: Button[]; id: number }> = [];
  const edits: Array<{ chatId: number; messageId: number; html: string; buttons: Button[] }> = [];
  let ttnCalls = 0;
  let npFail = false;
  let posta: number | null = chatA;
  let enabled = true;
  const svc = new TtnApprovalService({
    prisma,
    createTtn: {
      execute: async (orderId) => {
        ttnCalls++;
        await new Promise((r) => setTimeout(r, 50));
        if (npFail) return errR(new AppError("np.api_error", "Відділення не знайдено"));
        const ttn = "2045" + String(orderId).padStart(10, "0");
        await prisma.shipment.create({ data: { orderId, idempotencyKey: `t:${orderId}:${ttnCalls}`, ttn, recipientName: "Т", recipientPhone: "+380500000000", cityName: "Одеса", cityRef: "c", warehouseType: "BRANCH", cost: 2400, weightKg: 1, description: "t", paymentMethod: "CASH", payerType: "RECIPIENT", rawNpResponse: {} } as never });
        return okR({ ttn });
      },
    },
    postaChat: async () => posta,
    enabled: async () => enabled,
    post: async (chatId, html, buttons) => { const id = 100 + posts.length; posts.push({ chatId, html, buttons, id }); return id; },
    edit: async (chatId, messageId, html, buttons) => { edits.push({ chatId, messageId, html, buttons }); },
  });

  check("увімкнено + Posta ACTIVE → approval", (await svc.mode()) === "approval");
  enabled = false;
  check("вимкнено → direct", (await svc.mode()) === "direct");
  enabled = true; posta = null;
  check("Posta не активна → direct", (await svc.mode()) === "direct");
  posta = chatA;

  const o1 = await mkOrder(1);
  const r1 = await svc.request(o1.id, "crm:owner");
  check("запит → одна картка в Posta з кнопками", r1.ok && !r1.value.already && posts.length === 1 && posts[0]!.buttons.map((b) => b.data).join(",") === `ttnc_ok:${o1.id},ttnc_no:${o1.id}`, { r1, posts });
  const r1b = await svc.request(o1.id, "crm:owner");
  check("повторний запит не дублює картку", r1b.ok && r1b.value.already && posts.length === 1, r1b);
  check("до підтвердження ТТН не створюється", ttnCalls === 0);

  const at1 = { chatId: chatA, messageId: posts[0]!.id };
  const [a, b] = await Promise.all([
    svc.decide(o1.id, true, "telegram:1:Адмін", "Адмін", at1),
    svc.decide(o1.id, true, "telegram:1:Адмін", "Адмін", at1),
  ]);
  check("два натискання одночасно → одна ТТН", ttnCalls === 1 && [a, b].filter((x) => /створено/.test(x)).length === 1, { a, b, ttnCalls });
  check("картка → «ТТН створено» з номером, без кнопок", edits.some((e) => /ТТН створено/.test(e.html) && /2045/.test(e.html) && e.buttons.length === 0), edits);
  const again = await svc.decide(o1.id, true, "telegram:1:Адмін", "Адмін", at1);
  check("натискання після створення — нічого не робить", ttnCalls === 1 && /уже є|уже не діє/.test(again), again);
  const r1c = await svc.request(o1.id, "crm:owner");
  check("новий запит, коли ТТН уже є → відмова", !r1c.ok && posts.length === 1, r1c);

  const o2 = await mkOrder(2);
  await svc.request(o2.id, "crm:owner");
  const at2 = { chatId: chatA, messageId: posts[1]!.id };
  const no = await svc.decide(o2.id, false, "telegram:1:Адмін", "Адмін", at2);
  check("❌ → без ТТН, картка «не створено»", ttnCalls === 1 && /Скасовано/.test(no) && edits.some((e) => /ТТН не створено/.test(e.html) && e.messageId === at2.messageId));
  const r2 = await svc.request(o2.id, "crm:owner");
  check("після ❌ можна надіслати новий запит", r2.ok && !r2.value.already && posts.length === 3, r2);

  const o3 = await mkOrder(3);
  await svc.request(o3.id, "crm:owner");
  const at3 = { chatId: chatA, messageId: posts[3]!.id };
  npFail = true;
  const f = await svc.decide(o3.id, true, "telegram:1:Адмін", "Адмін", at3);
  check("помилка НП → текст помилки + «Спробувати ще раз»", /Помилка/.test(f) && edits.some((e) => e.messageId === at3.messageId && /Не вдалося/.test(e.html) && e.buttons[0]?.data === `ttnc_ok:${o3.id}`), f);
  npFail = false;
  const f2 = await svc.decide(o3.id, true, "telegram:1:Адмін", "Адмін", at3);
  check("повтор після виправлення → ТТН створено", /створено/.test(f2) && ttnCalls === 3, { f2, ttnCalls });

  const stale = await svc.decide(o2.id, true, "telegram:1:Адмін", "Адмін", at2);
  check("стара картка (є новіша) нічого не створює", /уже не діє/.test(stale) && edits.some((e) => e.messageId === at2.messageId && /Запит застарів — ТТН НЕ створено/.test(e.html)) && ttnCalls === 3, stale);

  // ── 27.12.2026: оплату підтверджено → запит ТТН сам іде в Posta; накладна — лише після ✅ ──
  const n0 = posts.length, t0 = ttnCalls;
  const o4 = await mkOrder(4);
  check("оплата → запит у Posta сам, ТТН ще не створено", (await svc.requestAfterPayment(o4.id)) === "sent" && posts.length === n0 + 1 && ttnCalls === t0);
  check("друга подія оплати картку не дублює", (await svc.requestAfterPayment(o4.id)) === "skipped" && posts.length === n0 + 1);
  await prisma.order.update({ where: { id: o4.id }, data: { warehouseNumber: "77" } });
  await svc.refresh(o4.id);
  check("замовлення змінили → картка запиту з новим відділенням і кнопками", edits.at(-1)!.messageId === posts.at(-1)!.id && /№77/.test(edits.at(-1)!.html) && edits.at(-1)!.buttons.length === 2, edits.at(-1));
  const o5 = await mkOrder(5);
  await prisma.order.update({ where: { id: o5.id }, data: { paymentType: "PREPAID", prepaidAmount: 0 } });
  check("повна оплата без грошей → запиту немає", (await svc.requestAfterPayment(o5.id)) === "skipped" && posts.length === n0 + 1);
  const o6 = await mkOrder(6);
  await prisma.order.update({ where: { id: o6.id }, data: { status: "CANCELLED" } });
  check("скасоване → запиту немає", (await svc.requestAfterPayment(o6.id)) === "skipped" && posts.length === n0 + 1);
  enabled = false;
  const o7 = await mkOrder(7);
  check("підтвердження вимкнено → сама оплата ТТН не створює", (await svc.requestAfterPayment(o7.id)) === "skipped" && ttnCalls === t0 && posts.length === n0 + 1);
  enabled = true;

  const evs = await prisma.orderEvent.findMany({ where: { orderId: o1.id }, orderBy: { id: "asc" }, select: { type: true } });
  check("журнал замовлення: запит → підтверджено", evs.map((e) => e.type).join(",").includes("ttn_requested") && evs.some((e) => e.type === "ttn_approved"), evs);
}

main()
  .catch((e) => { failed++; console.error(e); })
  .finally(async () => {
    console.log(`group-posts-db: ${passed} passed, ${failed} failed`);
    await prisma.$disconnect();
    process.exit(failed ? 1 : 0);
  });
