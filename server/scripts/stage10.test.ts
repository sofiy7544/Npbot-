// Знеособлено: телефони клієнтів замінено вигаданими — той самий код оператора, абонентський номер
// 000-00-01, 000-00-02 … (таких номерів немає); імена й прізвища — вигадані тієї ж довжини з тим самим закінченням.
/**
 * Етап 10 — ШІ-продавець голосом магазину, умови як в Instagram, клієнти, лист очікування, нагадування, медіатека.
 *
 *  - golden-діалоги: голос магазину (форма, «До сплати N гривень» + умови), ціни лише з каталогу,
 *    реквізити лише з налаштувань CRM (сервер, а не ШІ), чек → «чек отримано — перевірити» (без автопідтвердження),
 *    явні випадки «до менеджера» (опт, гравіювання, повернення…), без вигаданої наявності й годин;
 *  - умови: накладений платіж з передоплатою 200 грн або повна оплата на ФОП; доставка за тарифами НП (не в сумі);
 *    сайт (docs/) — ті самі умови, без «безкоштовно від 5000» і «оплати після огляду»; тіла сайту приймаються;
 *  - Нова Пошта: у продакшені ПУБЛІЧНІ довідники ніколи не тестові (без ключа — справжня НП з порожнім ключем),
 *    недоступна → 503 і порожній список; замовлення з довільним текстом міста/відділення приймається;
 *  - клієнти: імпорт (ідемпотентно за телефоном, лише власник), сегменти, аналітика, аудиторія Meta (без «стоп»);
 *  - лист очікування: бот повідомляє один раз; нагадування: одне, 10:00–21:00 Київ, не після «стоп» / передачі;
 *  - медіатека: завантаження (≤ 8 МБ, 1600 + 400), публічні лише «для сайту», автопілот бере фото з медіатеки;
 *    пост лише текстом у Threads, власний підпис + фото з медіатеки; стара ціна — лише підтверджена.
 *
 * Реальні Telegram / Нова Пошта / Meta НЕ викликаються.
 * УВАГА: очищає тестові записи (s10-*, телефони +38050777…) у тестовій базі.
 *   npm run test:stage10
 */
import "./stage10.env.js"; // має бути першим
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import sharp from "sharp";
import type { Conversation } from "@prisma/client";
import { renderNewOrder } from "../src/infrastructure/telegram/TelegramOrderNotifier.js";
import { buildContainer } from "../src/main.container.js";
import { buildHttpServer } from "../src/presentation/http/server.js";
import { closePrisma } from "../src/infrastructure/persistence/prisma.js";
import { closeRedis } from "../src/infrastructure/redis/redis.js";
import { Catalog, type CatalogItem } from "../src/infrastructure/catalog/Catalog.js";
import { MockChannelSender } from "../src/infrastructure/channels/senders.js";
import { ConversationService } from "../src/application/use-cases/conversations/ConversationService.js";
import { SalesAgent, TOOL_SPECS, type LlmCreate } from "../src/application/use-cases/conversations/SalesAgent.js";
import { HandleIncomingMessageUseCase } from "../src/application/use-cases/conversations/HandleIncomingMessageUseCase.js";
import { FollowUpService } from "../src/application/use-cases/conversations/FollowUpService.js";
import { OrderService } from "../src/application/use-cases/orders/OrderService.js";
import { WaitlistService } from "../src/application/use-cases/waitlist/WaitlistService.js";
import { ClientError, ClientService } from "../src/application/use-cases/clients/ClientService.js";
import { NovaPoshtaHttpClient } from "../src/infrastructure/nova-poshta/NovaPoshtaHttpClient.js";
import type { NpCacheRepository, FailedRequestRepository } from "../src/application/ports/repositories.js";
import type { OrderNotifier } from "../src/application/ports/notifier.js";
import type { NovaPoshtaClient } from "../src/application/ports/nova-poshta.js";
import { ok as okResult } from "../src/shared/result.js";
import {
  NP_COD_FEE_FIXED,
  PREPAY_MIN,
  TERMS_BLOCK,
  codFee,
  codPaidShortfall,
  npCodFeeEstimate,
  orderTerms,
  paymentState,
  prepayRequired,
  shippingCost,
  shopRulesText,
} from "../src/domain/shop-rules.js";
import {
  ORDER_FORM,
  PAID_BY_LINK_NOTE,
  RECEIPT_THANKS,
  REQUISITES_BY_MANAGER,
  detectHandoff,
  followUpDue,
  followUpText,
  greeting,
  inSendWindow,
  isOptOut,
  isReceiptAttachment,
  paymentDetailsLeak,
  stockClaimIssue,
  totalMessage,
  type FollowUpConv,
} from "../src/domain/sales-playbook.js";
import { TEMP_SHOP, cardFooter, safeDesc, shownOldPrice, stripThermoClaims, thermoClaimIssue, thermoText } from "../src/domain/product-specs.js";
import { audienceRow, computeSegments } from "../src/domain/client-segments.js";
import * as site from "./fixtures/site-bodies.js";

let passed = 0;
let failed = 0;
function assert(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`✅ ${label}`);
  } else {
    failed++;
    console.log(`❌ ${label}`, detail === undefined ? "" : JSON.stringify(detail, (_k, v) => (typeof v === "bigint" ? String(v) : v)).slice(0, 900));
  }
}

const OWNER = process.env.ADMIN_API_TOKEN!;
const ADMINS = [6967457696, 6194446543];
const OBSERVE_CHATS = [-1002422353912, -4855060591, -1002611951728];
const PH = (n: number) => `+38050777${String(n).padStart(4, "0")}`;
const DOCS = resolve(import.meta.dirname, "../../docs");
const read = (p: string) => readFileSync(resolve(DOCS, p), "utf8");
/** Київ: 2026-12-13 14:00 (UTC+2) і 23:30. */
const DAY = new Date("2026-12-13T12:00:00.000Z");
const NIGHT = new Date("2026-12-13T21:30:00.000Z");

// ── Заглушка моделі (як в agent.test.ts) ───────────────────────
type Params = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
type Block = Anthropic.Beta.Messages.BetaContentBlock;
let seq = 0;
function msg(content: Block[], stop: Anthropic.Beta.Messages.BetaStopReason): Anthropic.Beta.Messages.BetaMessage {
  return { id: `msg_${++seq}`, type: "message", role: "assistant", model: "stub", content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } } as unknown as Anthropic.Beta.Messages.BetaMessage;
}
const text = (t: string) => ({ type: "text", text: t, citations: null }) as unknown as Block;
const toolUse = (name: string, input: unknown) => ({ type: "tool_use", id: `toolu_${++seq}`, name, input }) as unknown as Block;
function scripted(steps: Array<(p: Params) => Anthropic.Beta.Messages.BetaMessage>) {
  const calls: Params[] = [];
  const llm: LlmCreate = async (p) => {
    calls.push(structuredClone(p));
    const step = steps[calls.length - 1];
    if (!step) throw new Error(`unexpected LLM call #${calls.length}`);
    return step(p);
  };
  return { llm, calls };
}
const toolResults = (p: Params) =>
  p.messages.flatMap((m) => (m.role === "user" && Array.isArray(m.content) ? m.content : [])).filter((b) => (b as { type: string }).type === "tool_result") as Array<{ content: string; is_error?: boolean }>;
const systemText = (p: Params) => (Array.isArray(p.system) ? p.system.map((s) => (s as { text: string }).text).join("\n") : String(p.system ?? ""));

async function main() {
  // ═══ 1. Умови магазину (як в Instagram) ═════════════════════════
  assert(shippingCost("NP_BRANCH", 1000) === 0 && shippingCost("NP_COURIER", 9000) === 0, "доставка не входить у суму (оплачує покупець за тарифами НП)");
  assert(codFee("COD") === 0 && codFee("PREPAID") === 0, "комісію за наложку бере НП з отримувача — у суму не додаємо");
  assert(PREPAY_MIN === 200 && prepayRequired("COD", 4400) === 200 && prepayRequired("COD", 150) === 150 && prepayRequired("PREPAID", 4400) === 0, "наложка — передоплата 200 грн (не більше суми); повна оплата — 0");
  assert(NP_COD_FEE_FIXED === 20 && npCodFeeEstimate(4200) === 104 && npCodFeeEstimate(0) === 0, "орієнтовна комісія НП: 20 грн + 2%");
  const t1 = orderTerms({ paymentType: "COD", total: 4400, shippingCost: 0, prepaidAmount: 0, prepayRequired: 200 });
  assert(t1.toPay === 4400 && t1.prepay === 200 && t1.cod === 4200 && t1.npFee === 104 && !t1.legacy, "наложка: 200 передоплата, 4200 на пошті + комісія НП", t1);
  const legacy = orderTerms({ paymentType: "COD", total: 2300, shippingCost: 80, prepaidAmount: 0, prepayRequired: 0 });
  assert(legacy.legacy && legacy.cod === 2220, "старі замовлення (до етапу 10) рахуються як раніше", legacy);
  const base = { paymentType: "COD" as const, total: 4400, shippingCost: 0, prepaidAmount: 0, prepayRequired: 200, isPaid: false };
  assert(paymentState(base).label === "Очікує передоплату 200 грн", "нове замовлення з наложкою — «очікує передоплату 200 грн»", paymentState(base));
  assert(paymentState({ ...base, receiptAt: new Date() }).label === "Чек отримано — перевірити", "чек від клієнта — лише «чек отримано — перевірити»");
  assert(paymentState({ ...base, receiptAt: new Date(), prepaidAmount: 200 }).code === "PREPAY_OK" && paymentState({ ...base, isPaid: true }).code === "PAID", "оплату підтверджує менеджер (prepaidAmount / isPaid)");
  assert(paymentState({ ...base, paymentType: "PREPAID", prepayRequired: 0 }).label === "Очікує оплату 4400 грн", "повна оплата на ФОП — «очікує оплату»");
  // 18.12.2026 (SB-1028): наложка + «оплачено» при сплаченій лише передоплаті → ТТН без наложки.
  assert(codPaidShortfall({ ...base, prepaidAmount: 200, isPaid: true }) === 4200, "наложка «оплачено», сплачено 200 із 4400 → недоплата 4200");
  assert(
    codPaidShortfall({ ...base, prepaidAmount: 200 }) === 0 && codPaidShortfall({ ...base, prepaidAmount: 4400, isPaid: true }) === 0 &&
      codPaidShortfall({ ...base, paymentType: "PREPAID", isPaid: true }) === 0,
    "недоплати немає: не «оплачено», сплачено все або не наложка",
  );
  assert(
    TERMS_BLOCK.includes("передоплатою 200 грн") && TERMS_BLOCK.includes("Повна оплата карткою онлайн") && !TERMS_BLOCK.includes("ФОП") && /20 грн \+ 2%/.test(TERMS_BLOCK) && /тарифами «Нової пошти»/.test(TERMS_BLOCK),
    "блок умов — дослівно як в Instagram",
    TERMS_BLOCK,
  );
  const rules = shopRulesText();
  assert(!/5000|5 000|без передоплати|після огляду/i.test(rules + TERMS_BLOCK) && /не був у використанні/.test(rules), "правила для ШІ: без «безкоштовно від 5000» і «оплати після огляду»; обмін — якщо не у використанні", rules);

  // ═══ 2. Голос магазину, «до менеджера», запобіжники ═════════════════
  assert(greeting(new Date("2026-12-13T07:00:00Z")) === "Добрий ранок" && greeting(DAY) === "Доброго дня" && greeting(new Date("2026-12-13T17:00:00Z")) === "Добрий вечір", "привітання за часом доби (Київ)");
  assert(/ПІБ/.test(ORDER_FORM) && /Відділення Нової пошти/.test(ORDER_FORM) && /Номер телефону/.test(ORDER_FORM), "форма замовлення — дослівно");
  assert(totalMessage(4400).startsWith("До сплати 4400 гривень") && totalMessage(4400).includes(TERMS_BLOCK), "«До сплати N гривень» + блок умов");
  const ho: Array<[string, string | null]> = [
    ["Хочу замовити 15 штук для офісу", "b2b"],
    ["Можна оптом?", "b2b"],
    ["А гравіювання робите? Хочу іменний напис", "engraving"],
    ["Пропоную співпрацю, я блогер", "collab"],
    ["Можна привезти під замовлення з США?", "us_order"],
    ["Хочу повернути кухоль, він протікає", "return"],
    ["Платіж не пройшов, гроші повернулись", "payment_failed"],
    ["А знижка є?", "discount"],
    ["Це обман, жахливий сервіс", "complaint"],
    ["Скільки коштує рожевий 40oz?", null],
    ["Добрий день! Чи є в наявності чорний?", null],
  ];
  for (const [t, want] of ho) assert((detectHandoff(t)?.reason ?? null) === want, `до менеджера: «${t}» → ${want ?? "веде ШІ"}`, detectHandoff(t));
  assert(isOptOut("стоп") && isOptOut("Stop") && !isOptOut("стоп, а скільки коштує?"), "«стоп» — відписка");
  assert(isReceiptAttachment({ attachments: ["image"] }) && isReceiptAttachment({ attachments: ["file"] }) && !isReceiptAttachment({}) && !isReceiptAttachment(null), "чек — фото чи файл");
  const FAKE_REQ = "ФОП Тестовий Т. Т. (тест)\nIBAN: UA00 0000 0000 0000 0000 0000 0000 0\nПризначення: оплата за товар";
  assert(paymentDetailsLeak("Оплатіть на UA11 2233 4455 6677 8899 0011 2233 4", FAKE_REQ) !== null && paymentDetailsLeak("Оплата на картку 4111 1111 1111 1111", "") !== null, "ШІ не може «вигадати» IBAN чи картку");
  assert(paymentDetailsLeak(FAKE_REQ, FAKE_REQ) !== null, "19.12: навіть збережені реквізити ШІ не надсилає — це порушення");
  assert(paymentDetailsLeak("Ціна 2200 гривень", "") === null && paymentDetailsLeak("Телефон +380670000000, ТТН 20450000000000", FAKE_REQ) === null, "звичайні числа, телефон і ТТН — не порушення");
  const cat: CatalogItem[] = [
    { sku: "S10-Q40-ROSE", name: "Stanley Quencher H2.0 FlowState 40oz", model: "Quencher", volume: "1.18 л", color: "Rose Quartz", category: "cups", price: 2200, inStock: true, status: "", desc: "Тримає тепло до 8 год і холод до 30 год. Кришка FlowState." },
    { sku: "S10-PT30-BLACK", name: "Stanley ProTour 30oz", model: "ProTour", volume: "887 мл", color: "Black", category: "cups", price: 2999, inStock: false, status: "", desc: "" },
  ];
  assert(stockClaimIssue("Чорний є в наявності 🤍", cat) !== null && stockClaimIssue("Рожевий є в наявності", cat) === null && stockClaimIssue("Чорного, на жаль, немає в наявності", cat) === null, "без вигаданої наявності (лише з каталогу CRM)");

  // ═══ 3. Години тепла/холоду, стара ціна, підпис картки ═══════════════
  assert(thermoText({ name: "Stanley Quencher H2.0 40oz", model: "Quencher" }) === "холод до 11 годин, тепло до 7 годин", "Quencher 40oz — «холод до 11 годин»");
  assert(thermoText({ name: "Stanley Ice Flow", model: "IceFlow", category: "bottle" }) === TEMP_SHOP && TEMP_SHOP === "тепло 5–7 годин, холод 10–12 годин залежно від моделі", "невідома модель — загальне формулювання магазину");
  assert(thermoText({ name: "Трубочки Stanley", category: "acc" }) === null, "аксесуари — без годин");
  assert(!/30 год|8 год/.test(safeDesc(cat[0]!)) && /Кришка FlowState/.test(safeDesc(cat[0]!)) && /холод до 11 годин/.test(safeDesc(cat[0]!)), "опис: чужі цифри прибрано, свої — з одного місця", safeDesc(cat[0]!));
  assert(stripThermoClaims("Тримає холод до 30 год. Сталь 18/8.") === "Сталь 18/8.", "stripThermoClaims прибирає лише твердження про години");
  assert(thermoClaimIssue("Тримає холод до 30 годин 🧊", null) !== null && thermoClaimIssue(`Тримає ${TEMP_SHOP}`, null) === null && thermoClaimIssue("Холод до 11 годин, тепло до 7 годин", null) === null, "ШІ не називає інших годин");
  assert(shownOldPrice({ price: 2200, oldPrice: 2600, oldPriceVerified: false }) === null && shownOldPrice({ price: 2200, oldPrice: 2600 }) === null, "стара ціна без підтвердження власника — не показується");
  assert(shownOldPrice({ price: 2200, oldPrice: 2600, oldPriceVerified: true }) === 2600 && shownOldPrice({ price: 2200, oldPrice: 2000, oldPriceVerified: true }) === null, "підтверджена й більша за ціну — показується");
  assert(!/Direct/.test(cardFooter(["THREADS"])) && /stanleybrand\.com\.ua/.test(cardFooter(["THREADS"])) && /@StanSmayBot/.test(cardFooter(["THREADS"])) && /Direct/.test(cardFooter(["INSTAGRAM", "FACEBOOK"])), "підпис картки — під канал (Threads без «Direct»)");

  // ═══ 4. Сайт (docs/): ті самі умови й цифри ═══════════════════════
  const app = read("app.js");
  const index = read("index.html");
  const goCfg = read("go/config.js");
  const goJs = read("go/assets/landing.js");
  const catalogJson = read("catalog-data.json");
  const sync = read("catalog-sync.js");
  const orderApi = read("order-api.js");
  const allSite = [app, index, goCfg, goJs, catalogJson, read("go/index.html")].join("\n");
  assert(!/до 30 год|до 8 год|холод до 30/.test(allSite), "сайт: жодних «холод до 30 год / тепло до 8 год»");
  assert(!/FREE_SHIPPING_FROM|freeFrom|5&nbsp;000|безкоштовна доставка від|доставка безкоштовна/i.test(allSite), "сайт: прибрано «безкоштовна доставка від 5000»");
  assert(!/оплат\S* після огляду|Без передоплати|огляд перед оплатою|оглядаєте посилку/i.test(allSite), "сайт: прибрано «оплату після огляду без передоплати»");
  assert(/PREPAY_MIN: 200/.test(app) && /Повна оплата карткою онлайн/.test(app) && !/на рахунок ФОП/.test(app) && /Накладений платіж з передоплатою/.test(app) && /20 грн \+ 2%/.test(app) && /Одеси/.test(app), "сайт: наложка з передоплатою 200 / повна оплата карткою (без переказу на ФОП) / комісія НП 20 грн + 2% / відправка з Одеси");
  assert(/не був у використанні/.test(app) && /Брак чи пошкодження — обмін/.test(app), "сайт: обмін — якщо не у використанні; брак — обмін");
  // Етап 13: клієнту з сайту бот сам не пише — менеджер пише в Telegram або дзвонить і надсилає посилання на оплату.
  assert(/посилання на оплату карткою/.test(app) && /Менеджер напише в Telegram або зателефонує/.test(app) && /Оплатити карткою онлайн/.test(app), "сайт: після замовлення — кнопка «Оплатити карткою онлайн» (або менеджер надішле посилання), без реквізитів ФОП");
  assert(/paymentAccepted": "Накладений платіж з передоплатою 200 грн/.test(index) && !/shippingRate/.test(app), "структуровані дані: оплата як в Instagram, без вигаданої вартості доставки");
  assert(/prepay: 200/.test(goCfg) && /посилання на оплату карткою/.test(goCfg) && !/на рахунок ФОП|реквізити ФОП/.test(goCfg + goJs) && /data\.payUrl/.test(goJs) && /total: subtotal \}/.test(goJs), "лендинг /go/: передоплата 200, сума = товари, оплата лише карткою (кнопка з payUrl)");
  assert(/compareAtVerified === true/.test(sync) && !/e\.item\.compareAt/.test(sync), "сайт: стара ціна — лише підтверджена (oldPriceVerified)");
  assert(/\/api\/public\/media\?tag=site/.test(app) && /Реальні фото від StanSmay/.test(app) && /loading="lazy"/.test(app) && /hidden/.test(app), "сайт: блок «Реальні фото від StanSmay» (ліниво, прихований, коли порожньо)");
  assert(/\/api\/public\/waitlist/.test(app) && /start=" \+ encodeURIComponent\("wl_"/.test(app), "сайт: «Повідомити, коли з'явиться» (телефон або Telegram-бот)");
  assert(/npDown/.test(orderApi) && /npDown/.test(goJs), "сайт і лендинг: НП недоступна → звичайні текстові поля");
  const mig = readFileSync(resolve(import.meta.dirname, "../prisma/migrations/9_stage10/migration.sql"), "utf8");
  assert(!/\bDROP\s+(TABLE|COLUMN)/i.test(mig) && /"oldPriceVerified" BOOLEAN NOT NULL DEFAULT false/.test(mig) && !/"mode"/.test(mig), "міграція 9 лише додає (OBSERVE-чати не чіпає)");

  // ═══ 5. Сегменти й аудиторія (чисті правила) ══════════════════════
  const s1 = computeSegments({ tags: [], texts: ["Хочу подарувати дружині на день народження"], qtys: [1], orders: 1, colors: ["Rose Quartz"] });
  assert(s1.segments.includes("подарунок") && s1.segments.includes("чоловік-дарувальник") && s1.favColors.length === 1 && s1.lossReason === null, "сегменти: подарунок, чоловік-дарувальник; улюблений колір", s1);
  const s2 = computeSegments({ tags: [], texts: ["Для себе в зал"], qtys: [12], orders: 2, colors: [] });
  assert(s2.segments.includes("для себе") && s2.segments.includes("опт") && s2.segments.includes("повторний"), "сегменти: для себе, опт (10+ шт), повторний", s2);
  const s3 = computeSegments({ tags: [], texts: ["Я подумаю"], qtys: [], orders: 0, colors: [] });
  assert(s3.lossReason === "think" && computeSegments({ tags: [], texts: ["Я подумаю"], qtys: [1], orders: 1, colors: [] }).lossReason === null, "причина втрати — лише для тих, хто не купив");
  const ar = audienceRow({ phone: "+380501234567", fullName: "Сепасенко Олена Петрівна", cityName: "м. Київ" });
  assert(!!ar && ar.phone === "380501234567" && ar.fn === "олена" && ar.ln === "сепасенко" && ar.ct === "київ" && ar.country === "UA", "аудиторія Meta: 380…, ім'я/прізвище з ПІБ, місто, UA", ar);
  assert(audienceRow({ phone: "12345", fullName: "X", cityName: null }) === null, "невалідний телефон не вивантажується");
  let bigStatus = 0;
  try {
    ClientService.parseImport(Array.from({ length: 5001 }, () => ({ name: "x" })));
  } catch (e) {
    bigStatus = e instanceof ClientError ? e.status : -1;
  }
  assert(bigStatus === 413, "імпорт > 5000 рядків — 413", bigStatus);
  const pi0 = ClientService.parseImport({ clients: [{ name: "А", phone: "0501112233" }, { name: "B", extra: 1 }] });
  assert(pi0.rows.length === 1 && pi0.invalid.length === 1, "імпорт: {clients:[…]} теж приймається; зайві поля — невалідний рядок", pi0);

  // ═══ 6. Контейнер ═════════════════════════════════════════════
  const c = await buildContainer();
  const prisma = c.prisma;
  const cleanup = async () => {
    await prisma.contentPost.deleteMany({ where: { createdBy: { startsWith: "s10" } } });
    await prisma.contentPost.deleteMany({ where: { productSku: { startsWith: "s10-" } } });
    await prisma.mediaItem.deleteMany({ where: { originalName: { startsWith: "s10-" } } });
    await prisma.waitlistEntry.deleteMany({ where: { sku: { startsWith: "s10-" } } });
    const convs = await prisma.conversation.findMany({ where: { externalThreadId: { startsWith: "s10-" } }, select: { id: true } });
    const tgConvs = await prisma.conversation.findMany({ where: { channel: "TELEGRAM", externalThreadId: { startsWith: "77010" } }, select: { id: true } });
    const ids = [...convs, ...tgConvs].map((x) => x.id);
    await prisma.order.deleteMany({ where: { OR: [{ phone: { startsWith: "+38050777" } }, { conversationId: { in: ids } }] } });
    await prisma.conversation.deleteMany({ where: { id: { in: ids } } });
    await prisma.customer.deleteMany({ where: { OR: [{ phone: { startsWith: "+38050777" } }, { igLogin: { startsWith: "s10_" } }] } });
    await prisma.product.deleteMany({ where: { sku: { startsWith: "s10-" } } });
    await prisma.crmSession.deleteMany({ where: { staff: { login: { startsWith: "s10" } } } });
    await prisma.staffUser.deleteMany({ where: { login: { startsWith: "s10" } } });
  };
  await cleanup();
  const reqBefore = await prisma.setting.findUnique({ where: { key: "secret.requisites" } });
  await c.telegramChats.ensureDefaults();
  for (const id of OBSERVE_CHATS) assert((await c.telegramChats.modeOf(id)) === "OBSERVE", `робочий чат ${id} — у «Спостереженні» (бот туди не пише)`);

  // ═══ 7. Golden-діалоги ШІ-продавця ═════════════════════════════
  const sender = new MockChannelSender();
  const conversations = new ConversationService(prisma, sender);
  const notified: string[] = [];
  const notifier: OrderNotifier = { async orderCreated() {}, async orderUpdate() {}, async conversationAlert(_c, t) { notified.push(t); } };
  const orders = new OrderService(prisma, notifier, "TS10");
  const admins: string[] = [];
  const adminDm = { send: async (t: string) => { admins.push(t); return ADMINS.length; } };
  const npStub = {
    async searchCities() { return okResult([{ ref: "CITY-KYIV", description: "Київ", area: "Київська" }]); },
    async listWarehouses() { return okResult([{ ref: "WH-5", number: "5", description: "Відділення №5: вул. Федорова, 32", shortAddress: "Федорова, 32" }]); },
  } as unknown as NovaPoshtaClient;
  const catalog = Catalog.fromItems(cat);
  let requisites = "";
  let payLinkOn = false; // 18.12.2026: клієнту — лише посилання monobank; реквізити ФОП не надсилаються
  const waitCalls: string[] = [];
  const mkAgent = (llm: LlmCreate) =>
    new SalesAgent({
      llm, model: "claude-opus-5-5", effort: "medium", maxIterations: 8, catalog, np: npStub, orders, conversations, notifier,
      requisites: async () => requisites, admins: adminDm,
      paymentLink: async (o) => (payLinkOn ? `https://pay.mbnk.biz/s10-${o.amountUah}` : null),
      waitlist: { subscribe: async (v) => { waitCalls.push(v.sku); return { notifyByBot: v.conversation.channel === "TELEGRAM" }; } },
      now: () => DAY,
    });
  const handler = (llm: LlmCreate | null) => new HandleIncomingMessageUseCase({ conversations, notifier, agent: llm ? mkAgent(llm) : null, orders, admins: adminDm });
  let tid = 0;
  const thread = () => `77010${String(++tid).padStart(4, "0")}`;
  const say = async (h: HandleIncomingMessageUseCase, threadId: string, t: string, meta?: Record<string, unknown>) => {
    const r = await h.execute({ channel: "TELEGRAM", externalThreadId: threadId, externalId: `s10-${threadId}-${++seq}`, text: t, title: "Олена", meta });
    if (r.status === "ai") await r.done;
    return r;
  };
  const sentTo = (threadId: string) => sender.sent.filter((s) => s.target.externalThreadId === threadId).map((s) => s.text);
  const conv = (threadId: string) => prisma.conversation.findUniqueOrThrow({ where: { channel_externalThreadId: { channel: "TELEGRAM", externalThreadId: threadId } } }) as Promise<Conversation>;

  // 7.1 Ціна → форма → сума → наложка → реквізити → чек
  {
    const th = thread();
    const orderInput = {
      first_name: "Олена", last_name: "Сепасенко", phone: PH(1), city_name: "Київ", city_ref: "CITY-KYIV", delivery_type: "NP_BRANCH",
      warehouse_number: "5", warehouse_ref: "WH-5", warehouse_text: "Відділення №5: вул. Федорова, 32", courier_address: null, payment_type: "COD",
      items: [{ sku: "S10-Q40-ROSE", qty: 2 }], comment: null,
    };
    let quoted = "";
    const { llm, calls } = scripted([
      () => msg([text(`Доброго дня, ціна 2200 гривень 🤍 Бажаєте замовити?`)], "end_turn"),
      () => msg([text(ORDER_FORM)], "end_turn"),
      () => msg([toolUse("quote_total", { items: [{ sku: "S10-Q40-ROSE", qty: 2 }] })], "tool_use"),
      (p) => {
        quoted = toolResults(p).at(-1)?.content ?? "";
        const block = quoted.split("ДОСЛІВНО:\n")[1] ?? "";
        return msg([text(block)], "end_turn");
      },
      () => msg([toolUse("create_order", orderInput)], "tool_use"),
      (p) => msg([toolUse("send_requisites", { amount: Number(/amount (\d+)/.exec(toolResults(p).at(-1)?.content ?? "")?.[1] ?? 0) })], "tool_use"),
      () => msg([text("Дякуємо! Після оплати надішліть, будь ласка, чек 🫶🏼")], "end_turn"),
    ]);
    const h = handler(llm);
    await say(h, th, "Скільки коштує рожевий Quencher?");
    const sys = systemText(calls[0]!);
    assert(/продавчиня магазину StanSmay/.test(sys) && /S10-Q40-ROSE[^\n]*2200/.test(sys) && /холод до 11 годин/.test(sys) && /send_requisites/.test(sys), "промпт: голос магазину, ціни з каталогу CRM, години з одного місця", sys.slice(0, 400));
    assert(TOOL_SPECS.some((t) => t.name === "send_requisites") && TOOL_SPECS.some((t) => t.name === "waitlist_subscribe"), "інструменти: send_requisites, waitlist_subscribe");
    assert(sentTo(th).at(-1) === "Доброго дня, ціна 2200 гривень 🤍 Бажаєте замовити?", "golden: ціна з каталогу + «Бажаєте замовити?»");
    await say(h, th, "Так, хочу дві");
    assert(sentTo(th).at(-1) === ORDER_FORM && (await conv(th)).funnelStage === "form", "golden: форма замовлення дослівно; воронка «form»");
    await say(h, th, "Сепасенко Олена, Київ, відділення 5, 0507770001");
    assert(/До сплати 4400 гривень/.test(quoted) && sentTo(th).at(-1) === totalMessage(4400) && (await conv(th)).funnelStage === "total", "golden: «До сплати 4400 гривень» + умови дослівно; воронка «total»", sentTo(th).at(-1));
    requisites = "";
    await say(h, th, "Накладений платіж");
    const c1 = await conv(th);
    const o1 = await prisma.order.findFirst({ where: { conversationId: c1.id } });
    assert(!!o1 && Number(o1.total) === 4400 && Number(o1.shippingCost) === 0 && Number(o1.codFee) === 0 && o1.prepayRequired === 200 && !o1.isPaid, "замовлення: 4400 (ціна з каталогу), доставка не в сумі, передоплата 200", o1 && { total: o1.total, prepay: o1.prepayRequired });
    assert(c1.handoffReason !== null && sentTo(th).at(-1) !== undefined && admins.some((a) => /посилання monobank не створилось/.test(a)), "посилання на оплату не створилось → менеджеру (бот реквізити не вигадує)", { reason: c1.handoffReason, last: sentTo(th).at(-1) });
    assert(!sentTo(th).some((t) => /UA\d{2}/.test(t)), "без реквізитів у CRM клієнт не отримує жодного IBAN");
    assert(c1.aiEnabled === true, "«реквізити не налаштовані» — лише позначка менеджеру, ШІ далі відповідає клієнту", { aiEnabled: c1.aiEnabled });
    {
      const adminsN = admins.length;
      const sNext = scripted([() => msg([text("Так, рожевий є 🤍 Ще щось підказати?")], "end_turn")]);
      const r = await say(handler(sNext.llm), th, "А рожевий 40 oz ще є?");
      assert(r.status === "ai" && sNext.calls.length === 1 && sentTo(th).at(-1) === "Так, рожевий є 🤍 Ще щось підказати?", "після замовлення без реквізитів клієнт і далі отримує відповідь ШІ", { status: r.status, last: sentTo(th).at(-1) });
      assert(admins.length === adminsN, "повторного «потрібен менеджер» про реквізити немає");
    }

    // Ті самі кроки, але реквізити задані в CRM.
    const th2 = thread();
    requisites = FAKE_REQ;
    payLinkOn = true;
    const s2 = scripted([
      () => msg([toolUse("create_order", { ...orderInput, phone: PH(2) })], "tool_use"),
      (p) => msg([toolUse("send_requisites", { amount: Number(/amount (\d+)/.exec(toolResults(p).at(-1)?.content ?? "")?.[1] ?? 0) })], "tool_use"),
      () => msg([text("Дякуємо! Після оплати надішліть, будь ласка, чек 🫶🏼")], "end_turn"),
    ]);
    const h2 = handler(s2.llm);
    await say(h2, th2, "Сепасенко Олена, Київ, 5, 0507770002, накладений платіж, рожевий 2 шт");
    const sys2 = s2.calls.map(systemText).join("\n");
    assert(!sys2.includes("UA00") && !sys2.includes("ФОП Тестовий") && JSON.stringify(s2.calls).split("UA00").length <= 2, "реквізитів немає в промпті ШІ (лише сервер надсилає їх клієнту)");
    const reqMsg = sentTo(th2).find((t) => t.includes("https://pay.mbnk.biz/s10-200"));
    assert(!!reqMsg && reqMsg.startsWith("Оплатити 200 грн карткою онлайн") && reqMsg.endsWith(PAID_BY_LINK_NOTE) && !sentTo(th2).some((t) => t.includes(FAKE_REQ) || /ФОП/.test(t)), "оплата: сервер надсилає лише посилання monobank на 200 грн (реквізити ФОП — ніколи)", reqMsg);
    const c2 = await conv(th2);
    const { toApiMessages } = await import("../src/application/use-cases/conversations/SalesAgent.js");
    const hist = await prisma.message.findMany({ where: { conversationId: c2.id }, orderBy: { createdAt: "asc" } });
    assert(!JSON.stringify(toApiMessages(hist)).includes("UA00") && /Посилання на оплату карткою/.test(JSON.stringify(toApiMessages(hist))), "у наступних зверненнях до ШІ повідомлення з оплатою замінено позначкою");
    assert(!!c2.requisitesSentAt && c2.funnelStage === "ordered", "позначка «реквізити надіслано»");
    const adminsBefore = admins.length;
    await say(h2, th2, "", { attachments: ["image"] });
    const o2 = await prisma.order.findFirstOrThrow({ where: { conversationId: c2.id } });
    const c2b = await conv(th2);
    assert(!!o2.receiptAt && !o2.isPaid && o2.prepaidAmount === 0 && !!c2b.receiptAt, "чек після реквізитів → «чек отримано — перевірити»; оплату НЕ підтверджено автоматично", { receipt: o2.receiptAt, paid: o2.isPaid });
    assert(paymentState({ ...o2, total: Number(o2.total), shippingCost: Number(o2.shippingCost) }).label === "Чек отримано — перевірити", "стан оплати в CRM — «Чек отримано — перевірити»");
    assert(admins.slice(adminsBefore).some((a) => /Чек отримано — перевірити/.test(a)) && notified.some((n) => /Чек отримано — перевірити/.test(n)), "адмінам в особисті й у діалог — «чек отримано — перевірити»");
    assert(sentTo(th2).at(-1) === RECEIPT_THANKS && s2.calls.length === 3, "клієнту — подяка за чек (ШІ не викликався)");
  }

  // 7.1b 18.12.2026 (SB-1028): наложку не можна позначити «оплачено» при частковій оплаті; ТТН без наложки не створюється.
  {
    const o = await prisma.order.create({
      data: {
        number: "TS10-COD-1", source: "MANUAL", firstName: "Тест", lastName: "Наложка", phone: PH(901), cityName: "Київ",
        paymentType: "COD", subtotal: 2200, total: 2200, prepayRequired: 200,
      },
    });
    const r1 = await orders.update(o.id, { isPaid: true }, "test");
    assert(!r1.ok && r1.error.code === "validation.cod_paid_partial" && /2200 ₴/.test(r1.error.message), "наложка: «оплачено» без оплати — відмова", r1.ok ? null : r1.error.message);
    const r2 = await orders.update(o.id, { prepaidAmount: 200 }, "test");
    assert(r2.ok && r2.value.prepaidAmount === 200 && !r2.value.isPaid, "«Передоплату отримано» — 200 ₴, наложка лишається");
    const r3 = await orders.update(o.id, { isPaid: true }, "test");
    assert(!r3.ok && r3.error.code === "validation.cod_paid_partial" && /2000 ₴/.test(r3.error.message), "сплачено 200 із 2200 — «оплачено» не ставиться (на пошті 2000)", r3.ok ? null : r3.error.message);
    const r4 = await orders.update(o.id, { isPaid: true, prepaidAmount: 2200 }, "test");
    assert(r4.ok && r4.value.isPaid && r4.value.prepaidAmount === 2200, "«Оплачено повністю» — уся сума, без наложки");
    const r5 = await orders.update(o.id, { isPaid: false, prepaidAmount: 200 }, "test");
    assert(r5.ok && !r5.value.isPaid, "зняти «оплачено» можна завжди");
    // Старий запис у стані SB-1028 (поставлено напряму): ТТН не створюється, до НП не звертаємось.
    await prisma.order.update({ where: { id: o.id }, data: { isPaid: true, status: "CONFIRMED" } });
    const { CreateTtnForOrderUseCase } = await import("../src/application/use-cases/orders/CreateTtnForOrderUseCase.js");
    let npCalled = false;
    const npSpy = new Proxy({}, { get: () => () => { npCalled = true; throw new Error("NP must not be called"); } }) as unknown as NovaPoshtaClient;
    const ttnUc = new CreateTtnForOrderUseCase(prisma, npSpy, notifier, {} as never);
    const t = await ttnUc.execute(o.id, "test");
    assert(!t.ok && t.error.code === "validation.cod_paid_partial" && !npCalled, "ТТН для «оплачено» з недоплатою 2000 ₴ — відмова, НП не викликано", t.ok ? null : t.error.message);
    const ev = await prisma.orderEvent.findFirst({ where: { orderId: o.id, type: "ttn_failed" } });
    assert(!!ev, "відмова записана в історію замовлення (ttn_failed)");
    const r6 = await orders.update(o.id, { managerNote: "нотатка" }, "test");
    assert(r6.ok, "старий запис можна редагувати (нотатки тощо) — перевірка лише при зміні оплати");
  }

  // 18.12.2026: вага й коробка для ТТН за моделлю (замість 0,6 кг / 0,0004 м³).
  {
    const pc = await import("../src/domain/parcel.js");
    const def = { kg: 0.6, m3: 0.0004 };
    const q = pc.orderParcel([{ sku: "q40-lilac", qty: 1, weightKg: 0.6 }], def);
    assert(q.kg === 0.8 && q.m3 === 0.0075, "Quencher 40oz: 0,8 кг, коробка 34×17×13 (0,0075 м³) — важливіше за 0,6 кг із сайту", q);
    const mix = pc.orderParcel([{ sku: "pt20-rose", qty: 2 }, { sku: "acc-straws", qty: 1 }, { sku: "unknown-x", qty: 1, weightKg: null }], def);
    assert(mix.kg === 1.66 && Math.abs(mix.m3 - (2 * 0.003549 + 0.000512 + 0.0004)) < 0.0002, "кілька товарів: вага й об'єм сумуються; невідомий — стандарт", mix);
    assert(pc.parcelOf("LSF-pink")?.kg === 0.9 && pc.parcelOf("acc-unknown") === null, "SKU без різниці регістру; невідомий аксесуар — null");
  }

  // 7.1e 18.12.2026: «🗑 Видалити ТТН» — лише поки посилку не передано НП; замовлення повертається, «оплачено» в наложки знімається.
  {
    const { DeleteTtnForOrderUseCase } = await import("../src/application/use-cases/orders/DeleteTtnForOrderUseCase.js");
    await prisma.shipmentEvent.deleteMany({ where: { shipment: { ttn: { startsWith: "TS10DEL" } } } });
    await prisma.shipment.deleteMany({ where: { ttn: { startsWith: "TS10DEL" } } });
    await prisma.orderEvent.deleteMany({ where: { order: { number: { startsWith: "TS10-DEL-" } } } });
    await prisma.order.deleteMany({ where: { number: { startsWith: "TS10-DEL-" } } });
    const mkShip = async (n: number, extra: Record<string, unknown> = {}) => {
      const o = await prisma.order.create({
        data: { number: `TS10-DEL-${n}`, externalId: `conv-ts10-del-${n}`, source: "TELEGRAM", firstName: "Тест", lastName: "ТТН", phone: PH(960 + n), cityName: "Боярка",
          paymentType: "COD", subtotal: 2200, total: 2200, prepayRequired: 200, prepaidAmount: 200, isPaid: true, status: "SHIPPED", shippedAt: new Date(), ...extra },
      });
      await prisma.shipment.create({
        data: { orderId: o.id, idempotencyKey: `order:ts10del:${n}`, ttn: `TS10DEL${n}`, ttnRef: `ref-${n}`, recipientName: "Тест ТТН", recipientPhone: o.phone, cityName: "Боярка",
          cityRef: "c", warehouseType: "BRANCH", cost: 2200, weightKg: 1, description: "Термос", paymentMethod: "CASH", payerType: "RECIPIENT", rawNpResponse: {} },
      });
      return o;
    };
    let code = "1";
    const deleted: string[] = [];
    const npDel = {
      trackTtn: async () => ({ ok: true as const, value: { status: code === "1" ? "Відправник самостійно створив цю накладну" : "Прямує до міста", statusCode: code, warehouseRecipient: null } }),
      deleteTtn: async (ref: string) => { deleted.push(ref); return { ok: true as const, value: true as const }; },
    } as unknown as NovaPoshtaClient;
    const uc = new DeleteTtnForOrderUseCase(prisma, npDel, null);
    const a = await mkShip(1);
    const r = await uc.execute(a.id, "crm:owner");
    const a2 = await prisma.order.findUniqueOrThrow({ where: { id: a.id }, include: { shipments: true } });
    assert(r.ok && deleted.join() === "ref-1" && a2.shipments[0]?.status === "CANCELLED" && a2.status === "CONFIRMED" && !a2.isPaid && a2.prepaidAmount === 200 && a2.shippedAt === null,
      "ТТН видалено в НП (за Ref), відправка CANCELLED, замовлення «Підтверджене», помилкове «оплачено» знято (передоплата 200 лишається)", r.ok ? a2 : r.error.message);
    assert(!!(await prisma.orderEvent.findFirst({ where: { orderId: a.id, type: "ttn_deleted" } })), "видалення записане в історію (ttn_deleted)");
    const again = await uc.execute(a.id, "crm:owner");
    assert(!again.ok && /немає ТТН/.test(again.error.message), "вдруге — «немає ТТН»");
    code = "5";
    const b = await mkShip(2);
    const rb = await uc.execute(b.id, "crm:owner");
    const b2 = await prisma.order.findUniqueOrThrow({ where: { id: b.id }, include: { shipments: true } });
    assert(!rb.ok && /вже передано/.test(rb.error.message) && deleted.length === 1 && b2.status === "SHIPPED" && b2.shipments[0]?.status === "CREATED", "посилку вже передано НП — не видаляємо, нічого не змінюємо", rb.ok ? null : rb.error.message);
    code = "2";
    const c2 = await mkShip(3, { paymentType: "PREPAID", prepayRequired: 0, prepaidAmount: 2200, isPaid: true });
    const rc = await uc.execute(c2.id, "crm:owner");
    const c3 = await prisma.order.findUniqueOrThrow({ where: { id: c2.id } });
    assert(rc.ok && rc.value.alreadyDeletedInNp && deleted.length === 1 && c3.status === "CONFIRMED" && c3.isPaid, "уже видалена в кабінеті НП — лише прибираємо з CRM; повна оплата лишається «оплачено»", rc.ok ? rc.value : rc.error.message);
  }

  // 7.1d 18.12.2026: замовлення з кошика сайту — спершу оплата, потім підтвердження й ТТН. Інші канали — як раніше.
  {
    const sp = await import("../src/domain/site-payment.js");
    assert(sp.sitePaymentApplies({ externalId: "site:abc", callback: false }) && !sp.sitePaymentApplies({ externalId: "site:abc", callback: true }) &&
      !sp.sitePaymentApplies({ externalId: "tg:1:abc", callback: false }) && !sp.sitePaymentApplies({ externalId: "conv-1-x", callback: false }) && !sp.sitePaymentApplies({ externalId: null }),
      "правило лише для кошика сайту (не «Передзвоніть», не Mini App, не діалоги, не CRM)");
    const v = { externalId: "site:x", paymentType: "COD", total: 2200, shippingCost: 0, prepaidAmount: 0, prepayRequired: 200, isPaid: false };
    assert(sp.sitePaymentDue(v) === 200 && sp.sitePaymentDue({ ...v, paymentType: "PREPAID", prepayRequired: 0 }) === 2200 && sp.sitePaymentDue({ ...v, total: 150, prepayRequired: 150 }) === 150, "до підтвердження: наложка — 200 ₴ (або вся сума, якщо дешевше), повна оплата — уся сума");
    assert(sp.sitePhoneLooksFake("+380670000000") && sp.sitePhoneLooksFake("0991111111") && !sp.sitePhoneLooksFake("+380501234567") && !sp.sitePhoneLooksFake(PH(1)), "вигаданий телефон: 000 00 00 / 111 11 11; 123 45 67 і звичайні — ні");

    const mk = (n: number, extra: Record<string, unknown>) =>
      prisma.order.create({
        data: { number: `TS10-SP-${n}`, externalId: `site:ts10-sp-${n}`, source: "INSTAGRAM", firstName: "Тест", lastName: "Сайт", phone: PH(930 + n), cityName: "Одеса",
          paymentType: "COD", subtotal: 2200, total: 2200, prepayRequired: 200, ...extra },
      });
    const a = await mk(1, {});
    const c1 = await orders.update(a.id, { status: "CONFIRMED" }, "crm:owner");
    assert(!c1.ok && c1.error.code === "validation.site_unpaid" && /передоплату 200 ₴/.test(c1.error.message), "сайт (прийшов з Instagram-реклами): «Підтвердити» без передоплати — відмова", c1.ok ? null : c1.error.message);
    const c2 = await orders.update(a.id, { status: "SHIPPED" }, "crm:owner");
    assert(!c2.ok && c2.error.code === "validation.site_unpaid", "«Позначити відправленим» без оплати — відмова");
    const { CreateTtnForOrderUseCase } = await import("../src/application/use-cases/orders/CreateTtnForOrderUseCase.js");
    let npHit = false;
    const npNo = new Proxy({}, { get: () => () => { npHit = true; throw new Error("NP must not be called"); } }) as unknown as NovaPoshtaClient;
    const tt = await new CreateTtnForOrderUseCase(prisma, npNo, notifier, {} as never).execute(a.id, "crm:owner");
    assert(!tt.ok && tt.error.code === "validation.site_unpaid" && !npHit, "ТТН без оплати — відмова, до НП не звертаємось", tt.ok ? null : tt.error.message);
    assert((await orders.update(a.id, { managerNote: "дзвонили" }, "crm:owner")).ok, "нотатки / правки до оплати — можна");
    const pre = await orders.update(a.id, { prepaidAmount: 200 }, "crm:owner");
    const aEv = await prisma.orderEvent.findMany({ where: { orderId: a.id, type: "status_changed" } });
    assert(pre.ok && pre.value.status === "CONFIRMED" && !pre.value.isPaid && aEv.some((e) => JSON.stringify(e.payload).includes("CONFIRMED")), "«Передоплату отримано» → замовлення з сайту підтвердилось саме (наложка лишається)", pre.ok ? pre.value.status : pre.error.message);

    // Mono: банк підтвердив оплату — записуємо самі; замовлення з сайту ще й підтверджується.
    const b = await mk(2, { paymentType: "PREPAID", prepayRequired: 0, total: 2999, subtotal: 2999 });
    assert(!(await orders.recordBankPayment(b.id, 100, "mono:acquiring")).recorded && (await prisma.order.findUniqueOrThrow({ where: { id: b.id } })).status === "NEW", "mono: сплачено менше — нічого не підтверджуємо");
    const rb = await orders.recordBankPayment(b.id, 2999, "mono:acquiring", { invoiceId: "inv-ts10" });
    const b2 = await prisma.order.findUniqueOrThrow({ where: { id: b.id } });
    assert(rb.recorded && rb.confirmed && b2.isPaid && b2.status === "CONFIRMED", "mono: повна оплата — «оплачено» і підтверджено", rb);
    assert((await prisma.orderEvent.count({ where: { orderId: b.id, type: "payment_recorded" } })) === 1, "подія payment_recorded з джерелом");
    assert(!(await orders.recordBankPayment(b.id, 2999, "mono:acquiring")).recorded, "повторний вебхук — без змін");
    const d = await mk(3, {});
    const rd = await orders.recordBankPayment(d.id, 200, "mono:acquiring");
    const d2 = await prisma.order.findUniqueOrThrow({ where: { id: d.id } });
    assert(rd.confirmed && d2.prepaidAmount === 200 && !d2.isPaid && d2.status === "CONFIRMED", "mono: передоплата 200 — записано, підтверджено, наложка 2000 лишається", { p: d2.prepaidAmount, paid: d2.isPaid, st: d2.status });
    // 19.12.2026: решта переказом (виписка ФОП) — ДОДАЄМО: тепер оплачено повністю, prepaid = товари (SB-1028).
    const rd2 = await orders.recordBankPayment(d.id, 2000, "mono:statement", { txId: "tx-ts10" });
    const d3 = await prisma.order.findUniqueOrThrow({ where: { id: d.id } });
    assert(rd2.recorded && d3.isPaid && d3.prepaidAmount === 2200, "решта 2000 після передоплати → «оплачено», prepaid 2200", { p: d3.prepaidAmount, paid: d3.isPaid });

    // 19.12.2026 (власник): інші канали теж — оплату записуємо, але СТАТУС не змінюємо (було: «бот: mono не підтверджує сам»).
    const e = await prisma.order.create({
      data: { number: "TS10-SP-9", externalId: "conv-ts10-sp-9", source: "TELEGRAM", firstName: "Бот", lastName: "Клієнт", phone: PH(939), cityName: "Київ", paymentType: "COD", subtotal: 2200, total: 2200, prepayRequired: 200 },
    });
    const re = await orders.recordBankPayment(e.id, 200, "mono:acquiring");
    const e2 = await prisma.order.findUniqueOrThrow({ where: { id: e.id } });
    assert(re.recorded && !re.confirmed && e2.prepaidAmount === 200 && !e2.isPaid && e2.status === "NEW", "бот: mono записує передоплату, статус лишається NEW (підтверджує менеджер)", { p: e2.prepaidAmount, st: e2.status });
    assert(!(await orders.recordBankPayment(e.id, 500, "mono:statement")).recorded, "частина решти (500 з 2000) — не записуємо (наложка «оплачено» лише за всю суму)");
    assert((await orders.update(e.id, { status: "CONFIRMED" }, "crm:owner")).ok, "бот: менеджер підтверджує — як і раніше");
    const ig = await prisma.order.create({
      data: { number: "TS10-SP-10", externalId: "crm:ts10-sp-10", source: "INSTAGRAM", firstName: "Інста", lastName: "Клієнтка", phone: PH(940), cityName: "Львів", paymentType: "PREPAID", subtotal: 1500, total: 1500, prepayRequired: 0 },
    });
    const ri = await orders.recordBankPayment(ig.id, 1500, "mono:statement", { txId: "tx-ts10-ig" });
    const ig2 = await prisma.order.findUniqueOrThrow({ where: { id: ig.id } });
    assert(ri.recorded && ig2.isPaid && ig2.status === "NEW", "Instagram / CRM: повна оплата переказом — «оплачено», статус не чіпаємо");
    const cx = await prisma.order.create({
      data: { number: "TS10-SP-11", externalId: "crm:ts10-sp-11", source: "INSTAGRAM", firstName: "Скас", lastName: "Клієнт", phone: PH(941), cityName: "Львів", paymentType: "PREPAID", subtotal: 1500, total: 1500, prepayRequired: 0, status: "CANCELLED" },
    });
    assert((await orders.recordBankPayment(cx.id, 1500, "mono:acquiring")).reason === "cancelled", "скасоване — не записуємо");
    // Оптимістичне оновлення: оплату саме змінили — db.conflict (а не перезапис чужої суми).
    const cf = await orders.update(ig.id, { prepaidAmount: 100 }, "mono:statement", { expect: { prepaidAmount: 999, isPaid: false } });
    assert(!cf.ok && cf.error.code === "db.conflict", "expect не збігся — db.conflict", cf.ok ? "ok" : cf.error.code);
    // Старе замовлення з наложкою без prepayRequired: автоматична передоплата 200 → «Чеки» (codPrepayNeed), як і для нових.
    const old = await prisma.order.create({
      data: { number: "TS10-SP-12", externalId: "crm:ts10-sp-12", source: "INSTAGRAM", firstName: "Стара", lastName: "Наложка", phone: PH(942), cityName: "Київ", paymentType: "COD", subtotal: 2200, total: 2200, prepayRequired: 0 },
    });
    const hookBefore = orders.onPaymentConfirmed;
    const hooked: string[] = [];
    orders.onPaymentConfirmed = async (o) => { hooked.push(String(o.id)); };
    const ro = await orders.recordBankPayment(old.id, 200, "mono:statement", { txId: "tx-ts10-old" });
    orders.onPaymentConfirmed = hookBefore;
    assert(ro.recorded && hooked.includes(String(old.id)), "стара наложка (prepayRequired 0): передоплата 200 → «Чеки»", { ro, hooked });

    // 18.12.2026: «Оплату отримано» у «Чеки» / «Платежі ФОП» — дата, передоплата, наложка.
    const gp = await import("../src/domain/group-posts.js");
    const at = new Date("2026-12-18T17:52:00Z");
    const prePost = gp.paymentReceivedText({ at, number: "SB-1031", customer: "Тестовий <b>Тест</b>", channel: "SITE", paymentType: "COD", total: 2200, shippingCost: 0, prepaidAmount: 200, isPaid: false, actor: "mono:acquiring", crmUrl: "https://hub.example.com/crm#order-31" });
    assert(prePost.split("\n").length === 3 && prePost.includes("💰 <b><a href=\"https://hub.example.com/crm#order-31\">SB-1031</a></b> · 18.12 19:52 · mono ✓") && prePost.includes("Передоплата <b>200 ₴</b> · наложка <b>2 000 ₴</b>") && prePost.includes("· сайт") && prePost.includes("&lt;b&gt;"), "пост «Оплату отримано»: 3 рядки, дата за Києвом, передоплата 200, наложка 2000, ім'я екрановано", prePost);
    const full = gp.paymentReceivedText({ at, number: "SB-2", customer: null, channel: "TELEGRAM", paymentType: "PREPAID", total: 2999, shippingCost: 0, prepaidAmount: 0, isPaid: true, actor: "crm:owner" });
    assert(full.includes("Оплачено повністю <b>2 999 ₴</b>") && !full.includes("наложка") && full.includes("менеджер") && full.split("\n").length === 3, "повна оплата: уся сума, без наложки, 3 рядки", full);
    const seenPay: string[] = [];
    const prevHook = orders.onPaymentConfirmed;
    orders.onPaymentConfirmed = async (o, actor) => { seenPay.push(`${o.number}:${actor}`); };
    const f = await mk(4, {});
    await orders.update(f.id, { managerNote: "x" }, "crm:owner");
    await orders.update(f.id, { prepaidAmount: 200 }, "crm:owner");
    await orders.update(f.id, { prepaidAmount: 200 }, "crm:owner");
    orders.onPaymentConfirmed = prevHook;
    assert(seenPay.join() === "TS10-SP-4:crm:owner", "оплату в групу пишемо рівно раз — коли її записали (з тим, хто записав)", seenPay);

    // Галочка «Оплати» для іншої групи (напр. «Платежі ФОП»): призначення payments_log; Posta / Чеки / ПОСТАВКИ не чіпаємо.
    const tg = c.telegramChats;
    await prisma.telegramChat.deleteMany({ where: { chatId: -100777000111n } });
    const fop = await prisma.telegramChat.create({ data: { chatId: -100777000111n, title: "Платежі ФОП (тест)", type: "supergroup", mode: "OFF" } });
    const on = await tg.update(fop.id, { paymentsLog: true });
    assert(on?.purpose === "payments_log" && on.mode === "ACTIVE", "«Оплати» ✓ → призначення payments_log і режим «Активний»", on);
    const posta = await prisma.telegramChat.findFirst({ where: { purpose: "shipping" } });
    if (posta) assert((await tg.update(posta.id, { paymentsLog: true }))?.purpose === "shipping", "Posta лишається Posta (галочка не перезаписує призначення)");
    assert((await tg.update(fop.id, { paymentsLog: false }))?.purpose === null, "«Оплати» знято → призначення прибрано");
    await prisma.telegramChat.deleteMany({ where: { chatId: -100777000111n } });
  }

  // 7.1c 18.12.2026: «Мої замовлення» + клієнт сам скасовує НЕОПЛАЧЕНЕ замовлення кнопкою (без менеджера).
  {
    const { CustomerOrders, CUSTOMER_CANCEL_REASON } = await import("../src/application/use-cases/bot/CustomerOrders.js");
    const { customerCancelCheck, CANCEL_CB_RE } = await import("../src/domain/customer-cancel.js");
    const base = { status: "CONFIRMED", isPaid: false, prepaidAmount: 0, receiptAt: null, stockState: "RESERVED", hasShipment: false };
    assert(customerCancelCheck(base).ok, "скасувати можна: підтверджене, без оплати й посилки");
    assert(
      !customerCancelCheck({ ...base, isPaid: true }).ok && !customerCancelCheck({ ...base, prepaidAmount: 200 }).ok &&
        !customerCancelCheck({ ...base, receiptAt: new Date() }).ok && !customerCancelCheck({ ...base, hasShipment: true }).ok &&
        !customerCancelCheck({ ...base, status: "SHIPPED" }).ok && !customerCancelCheck({ ...base, status: "CANCELLED" }).ok,
      "не можна: оплачено, є передоплата, надіслано чек, є ТТН, відправлено, уже скасоване",
    );
    assert(CANCEL_CB_RE.test("oca:12") && CANCEL_CB_RE.test("ocx:12") && !CANCEL_CB_RE.test("ocx:12;DROP"), "дані кнопок — лише oc[a|x|n]:<число>");

    const th = thread();
    const tgId = Number(th);
    const cv = await prisma.conversation.create({ data: { channel: "TELEGRAM", externalThreadId: th, title: "Олена" } });
    const mk = (n: number, extra: Record<string, unknown> = {}) =>
      prisma.order.create({
        data: {
          number: `TS10-OC-${n}`, source: "TELEGRAM", status: "CONFIRMED", firstName: "Олена", lastName: "Тестова", phone: PH(910 + n), cityName: "Київ",
          paymentType: "PREPAID", subtotal: 2999, total: 2999, conversationId: cv.id,
          items: { create: [{ sku: "S10-PT30", name: "Stanley ProTour 30oz", qty: 1, unitPrice: 2999 }] },
          ...extra,
        },
      });
    const unpaid = await mk(1);
    const paid = await mk(2, { isPaid: true });
    const stranger = await prisma.order.create({
      data: { number: "TS10-OC-9", source: "TELEGRAM", status: "NEW", firstName: "Інша", lastName: "Людина", phone: PH(919), cityName: "Львів", paymentType: "COD", subtotal: 2200, total: 2200 },
    });
    const adminTexts: string[] = [];
    const co = new CustomerOrders({ prisma, orders, conversations, admins: () => ({ send: async (t: string) => { adminTexts.push(t); return 1; } }) });

    // ШІ: клієнт «Отмените все» → my_orders (список із кнопкою), а НЕ менеджер.
    const { llm, calls } = scripted([
      () => msg([toolUse("my_orders", {})], "tool_use"),
      () => msg([text("Натисніть «Скасувати» під потрібним замовленням 🤍")], "end_turn"),
    ]);
    const agent = new SalesAgent({
      llm, model: "claude-opus-5-5", effort: "medium", maxIterations: 8, catalog, np: npStub, orders, conversations, notifier,
      requisites: async () => requisites, admins: adminDm, customerOrders: co, now: () => DAY,
    });
    const h = new HandleIncomingMessageUseCase({ conversations, notifier, agent, orders, admins: adminDm });
    const sentBefore = sender.sent.length;
    await say(h, th, "Отмените все");
    const out = sender.sent.slice(sentBefore).filter((s) => s.target.externalThreadId === th);
    const list = out.find((s) => s.text.includes("Ваші активні замовлення"));
    const btns = (list?.target.buttons ?? []).flat();
    assert(!!list && list.text.includes("№1") && list.text.includes("Stanley ProTour 30oz"), "клієнту — список його замовлень", list?.text);
    assert(btns.length === 1 && btns[0]!.data === `oca:${unpaid.id}`, "кнопка «Скасувати» — лише під неоплаченим (оплачене — без кнопки)", btns);
    assert(String(toolResults(calls[1]!).at(-1)?.content ?? "").includes("Сам не скасовуй"), "ШІ знає: скасовує клієнт кнопкою, а не він");
    const cvAfter = await prisma.conversation.findUniqueOrThrow({ where: { id: cv.id } });
    assert(!cvAfter.handoffReason && !!out.at(-1)?.text.includes("Натисніть «Скасувати»"), "менеджера не кличемо заради скасування неоплаченого");

    // Кнопка: чуже / оплачене — ні; своє неоплачене — так (один раз).
    assert(!(await co.cancel(tgId, stranger.id, "Олена")).ok, "чуже замовлення скасувати не можна");
    assert((await co.ownedLine(tgId, stranger.id)) === null, "чуже замовлення навіть не показуємо");
    const rPaid = await co.cancel(tgId, paid.id, "Олена");
    assert(!rPaid.ok && /оплата/.test(rPaid.reason), "оплачене — до менеджера", rPaid);
    const before = sender.sent.length;
    const r = await co.cancel(tgId, unpaid.id, "Олена");
    const o1 = await prisma.order.findUniqueOrThrow({ where: { id: unpaid.id }, include: { events: true } });
    assert(r.ok && r.toldInDialog && o1.status === "CANCELLED", "своє неоплачене — скасовано", r);
    assert(o1.events.some((e) => e.type === "status_changed" && JSON.stringify(e.payload).includes(CUSTOMER_CANCEL_REASON) && e.actor === `customer:telegram:${tgId}`), "в історії замовлення: хто й чому скасував");
    assert(sender.sent.slice(before).some((s) => s.target.externalThreadId === th && s.text.includes("скасовано")), "клієнту — підтвердження в діалог (бачать ШІ і CRM)");
    assert(adminTexts.length === 1 && adminTexts[0]!.includes("TS10-OC-1") && adminTexts[0]!.includes("сам скасував") && !adminTexts[0]!.includes(PH(911)), "адмінам — сповіщення (без телефону клієнта)", adminTexts);
    const again = await co.cancel(tgId, unpaid.id, "Олена");
    assert(!again.ok && /вже скасоване/.test(again.reason) && adminTexts.length === 1, "повторне натискання — «вже скасоване», без другого сповіщення");
    assert((await co.openForTg(tgId)).map((l) => l.number).join() === "TS10-OC-2", "у списку лишилось тільки оплачене");
    await prisma.order.deleteMany({ where: { id: stranger.id } });
  }

  // 7.2 Явні випадки «до менеджера» — без ШІ
  {
    const th = thread();
    const { llm, calls } = scripted([]);
    const before = admins.length;
    await say(handler(llm), th, "Добрий день, хочемо замовити 15 штук для офісу");
    const cv = await conv(th);
    assert(calls.length === 0 && cv.handoffReason !== null && /оптові/.test(sentTo(th).at(-1) ?? ""), "опт ≥10 → менеджеру, ШІ не викликається", { reason: cv.handoffReason, last: sentTo(th).at(-1) });
    assert(admins.slice(before).some((a) => /Потрібен менеджер/.test(a) && /Чернетка/.test(a)), "адмінам — «потрібен менеджер» з чернеткою відповіді");
    // Діалог веде менеджер, а він мовчить: клієнт отримує одне «передали менеджеру» (не частіше ніж раз на 6 год).
    {
      const { HOLD_ACK } = await import("../src/application/use-cases/conversations/HandleIncomingMessageUseCase.js");
      const r0 = await say(handler(scripted([]).llm), th, "Ну що там?");
      assert(r0.status === "manager" && !sentTo(th).includes(HOLD_ACK), "щойно відповіли (<30 хв) — без зайвого «передали менеджеру»");
      await prisma.message.updateMany({ where: { conversationId: cv.id }, data: { createdAt: new Date(Date.now() - 3600_000) } });
      await say(handler(scripted([]).llm), th, "Алло, є хто?");
      assert(sentTo(th).at(-1) === HOLD_ACK, "менеджер мовчить годину — клієнту «передали менеджеру»", sentTo(th).at(-1));
      await prisma.message.updateMany({ where: { conversationId: cv.id }, data: { createdAt: new Date(Date.now() - 3600_000) } });
      await say(handler(scripted([]).llm), th, "???");
      assert(sentTo(th).filter((t) => t === HOLD_ACK).length === 1, "і не частіше ніж раз на 6 год");
    }
    const th3 = thread();
    await say(handler(scripted([]).llm), th3, "Можна зробити гравіювання імені?");
    assert((await conv(th3)).handoffReason !== null, "гравіювання → менеджеру");
  }

  // 7.3 Запобіжники: вигаданий IBAN, вигадана наявність, вигадані години
  {
    const th = thread();
    requisites = FAKE_REQ;
    const s = scripted([() => msg([text("Оплатіть на UA11 2233 4455 6677 8899 0011 2233 4, дякуємо!")], "end_turn")]);
    await say(handler(s.llm), th, "Куди платити?");
    assert(!sentTo(th).some((t) => /UA11/.test(t)) && (await conv(th)).handoffReason !== null, "ШІ вигадав IBAN → не надіслано, менеджеру");
    const th2 = thread();
    await say(handler(scripted([() => msg([text("Так, чорний є в наявності! Бажаєте замовити?")], "end_turn")]).llm), th2, "Чорний ProTour є?");
    assert(!/чорний є в наявності/i.test(sentTo(th2).join("\n")) && /Уточню наявність/.test(sentTo(th2).at(-1) ?? ""), "ШІ вигадав наявність → «уточню наявність», менеджеру", sentTo(th2));
    const th3 = thread();
    await say(handler(scripted([() => msg([text("Тримає холод до 30 годин 🧊 Бажаєте замовити?")], "end_turn")]).llm), th3, "Скільки тримає холод?");
    assert(sentTo(th3).at(-1) === `Термокухлі Stanley тримають ${TEMP_SHOP} 🤍 Яка саме модель Вас цікавить?`, "ШІ назвав інші години → обережна фраза магазину", sentTo(th3));
    const th4 = thread();
    const s4 = scripted([() => msg([toolUse("waitlist_subscribe", { sku: "S10-PT30-BLACK" })], "tool_use"), () => msg([text("Записали 🤍 Повідомимо, щойно з'явиться.")], "end_turn")]);
    await say(handler(s4.llm), th4, "Повідомте, коли буде чорний ProTour");
    assert(waitCalls.includes("S10-PT30-BLACK") && /Бот напише клієнту один раз/.test(toolResults(s4.calls[1]!).at(-1)?.content ?? ""), "немає в наявності → лист очікування (бот напише один раз)");
    const th5 = thread();
    await say(handler(scripted([]).llm), th5, "стоп");
    assert((await conv(th5)).optOut === true, "«стоп» → без нагадувань і розсилок");
  }

  // ═══ 8. Нагадування: одне, 10:00–21:00 Київ ═════════════════════════
  {
    assert(inSendWindow(DAY) && !inSendWindow(NIGHT) && !inSendWindow(new Date("2026-12-13T06:30:00Z")), "вікно надсилання 10:00–21:00 (Київ)");
    const fc: FollowUpConv = { channel: "TELEGRAM", funnelStage: "total", funnelAt: null, followUpAt: null, optOut: false, handoffReason: null, aiEnabled: true, lastMessageAt: new Date(DAY.getTime() - 25 * 3_600_000), lastFromUs: true, hasOrder: false };
    assert(followUpDue(fc, DAY).due, "через ~24 год після нашої відповіді — так");
    assert(followUpDue(fc, NIGHT).why === "quiet_hours" && followUpDue({ ...fc, optOut: true }, DAY).why === "opt_out" && followUpDue({ ...fc, handoffReason: "опт" }, DAY).why === "handoff", "не вночі, не після «стоп», не в передачі менеджеру");
    assert(followUpDue({ ...fc, followUpAt: DAY }, DAY).why === "already_sent" && followUpDue({ ...fc, hasOrder: true }, DAY).why === "ordered" && followUpDue({ ...fc, channel: "INSTAGRAM" }, DAY).why === "channel", "лише раз, не після замовлення, лише Telegram");
    assert(followUpDue({ ...fc, lastMessageAt: new Date(DAY.getTime() - 3 * 3_600_000) }, DAY).why === "too_early" && followUpDue({ ...fc, lastFromUs: false }, DAY).why === "customer_wrote_last", "не раніше 24 год і не коли клієнт написав останнім");
    assert(/стоп/.test(followUpText("total", DAY)) && /Доброго дня/.test(followUpText("total", DAY)), "текст нагадування — голосом магазину з підказкою «стоп»");
    const mk = async (ext: string, patch: Record<string, unknown>) => {
      const cv = await prisma.conversation.create({ data: { channel: "TELEGRAM", externalThreadId: ext, title: "s10", funnelStage: "total", funnelAt: new Date(DAY.getTime() - 26 * 3_600_000), lastMessageAt: new Date(DAY.getTime() - 25 * 3_600_000), ...patch } });
      await prisma.message.create({ data: { conversationId: cv.id, direction: "OUT", author: "ai", text: totalMessage(2200), createdAt: new Date(DAY.getTime() - 25 * 3_600_000) } });
      return cv;
    };
    const due = await mk("770109001", {});
    const stop = await mk("770109002", { optOut: true });
    const hand = await mk("770109003", { handoffReason: "опт" });
    const sent: bigint[] = [];
    const fu = new FollowUpService({ prisma, send: async (cv) => { sent.push(cv.id); return { ok: true }; }, now: () => DAY });
    const night = new FollowUpService({ prisma, send: async (cv) => { sent.push(cv.id); return { ok: true }; }, now: () => NIGHT });
    await night.run();
    assert(!sent.length, "вночі нічого не надсилається");
    await fu.run(100);
    await fu.run(100);
    assert(sent.filter((x) => x === due.id).length === 1, "нагадування — рівно один раз", sent.map(String));
    assert(!sent.includes(stop.id) && !sent.includes(hand.id), "не після «стоп» і не в передачі менеджеру");
    const off = new FollowUpService({ prisma, send: async (cv) => { sent.push(cv.id); return { ok: true }; }, enabled: async () => false, now: () => DAY });
    assert((await off.run()).checked === 0, "вимикач у налаштуваннях");
  }

  // ═══ 9. HTTP: власник / менеджер ═════════════════════════════════
  const http = await buildHttpServer({
    cfg: c.config, prisma, redis: c.redis, np: c.np, orders: c.orderService, createTtn: c.createTtnForOrder, sync: c.syncOrderStatuses,
    conversations: c.conversationService, incoming: c.handleIncoming,
    admin: { products: c.products, settings: c.settings, staff: c.staff, dashboard: c.dashboard, telegramChats: c.telegramChats, catalog: c.catalog, fetchSiteCatalog: async () => [] },
    marketing: { ads: c.ads, pages: c.pages, content: c.content, settings: c.settings, media: c.media, publishLive: () => false, aiLive: () => false, threadsLive: () => false },
    analytics: c.analytics,
    stage10: { prisma, requisites: c.requisites, clients: c.clients, media: c.mediaLibrary, waitlist: c.waitlist, conversations: c.conversationService },
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Res = { status: number; json: any; body: string; headers: Record<string, unknown> };
  const call = async (method: string, url: string, token: string | null, body?: unknown, raw?: { type: string; data: Buffer }): Promise<Res> => {
    const r = await http.inject({
      method: method as "GET",
      url,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(raw ? { "content-type": raw.type } : body !== undefined ? { "content-type": "application/json" } : {}) },
      payload: raw ? raw.data : body === undefined ? undefined : JSON.stringify(body),
    });
    let json: unknown = null;
    try {
      json = r.json();
    } catch {
      json = null;
    }
    return { status: r.statusCode, json, body: r.body, headers: r.headers as Record<string, unknown> };
  };
  await call("POST", "/api/crm/staff", OWNER, { login: "s10olena", name: "Олена", role: "MANAGER", password: "olena-pass-10101" });
  const M = (await call("POST", "/api/crm/login", null, { login: "s10olena", password: "olena-pass-10101" })).json.token as string;
  assert(typeof M === "string" && M.length > 10, "менеджер увійшов");

  // 9.1 Реквізити — лише власник, зашифровано
  {
    const put = await call("PUT", "/api/crm/settings/requisites", OWNER, { text: FAKE_REQ });
    const row = await prisma.setting.findUnique({ where: { key: "secret.requisites" } });
    assert(put.status === 200 && !JSON.stringify(row?.value).includes("UA00") && (await c.requisites.get()) === FAKE_REQ, "реквізити: зберігаються зашифрованими (SecretBox), читаються сервером", put.json);
    assert((await call("GET", "/api/crm/settings/requisites", M)).status === 403 && (await call("PUT", "/api/crm/settings/requisites", M, { text: "x" })).status === 403, "реквізити — лише власник");
  }

  // 9.2 Тіла сайту: умови, вільний текст міста/відділення
  {
    await prisma.product.createMany({
      data: [
        { sku: "s10-q40-rose", name: "Stanley Quencher H2.0 FlowState 40oz", model: "Quencher", volume: "1.18 л", color: "Rose", category: "cups", price: 2200, oldPrice: 2600, inStock: true },
        { sku: "s10-pt20-black", name: "Stanley ProTour 20oz", model: "ProTour", volume: "591 мл", color: "Black", category: "cups", price: 1500, inStock: false },
      ],
    });
    await c.catalog.load();
    const item = { id: "s10-q40-rose", qty: 2, color: "Rose", name: "Quencher", price: 1 };
    const withItems = <T extends { order: Record<string, unknown> }>(b: T, phone: string, extra: Record<string, unknown> = {}) => ({ ...b, order: { ...b.order, items: [item], contact: { phone }, ...extra } });
    const free = withItems(site.landingOrder() as never, PH(10), { shipping: { method: "np-branch", firstName: "Хабас", lastName: "Хехко", city: "Якесь село Одеської обл.", locker: "біля школи, відділення 1" } });
    const r1 = await call("POST", "/api/orders", null, free);
    const o1 = r1.json?.number ? await prisma.order.findFirst({ where: { number: r1.json.number } }) : null;
    assert(r1.status === 201 && !!o1 && o1.cityName === "Якесь село Одеської обл." && !o1.cityRef && o1.paymentType === "COD", "замовлення з довільним текстом міста й відділення (без довідника НП) — приймається", r1.json);
    assert(!!o1 && Number(o1.total) === 4400 && Number(o1.shippingCost) === 0 && Number(o1.codFee) === 0 && o1.prepayRequired === 200, "сайт: сума = товари з CRM (4400), доставка й комісія не в сумі, передоплата 200 (навіть якщо сайт надіслав старі 80/20)", o1 && { total: o1.total, ship: o1.shippingCost, cod: o1.codFee, prepay: o1.prepayRequired });
    const card = withItems(site.checkoutOrder() as never, PH(11));
    delete (card as Record<string, unknown>).np;
    const r2 = await call("POST", "/api/orders", null, card);
    const o2 = r2.json?.number ? await prisma.order.findFirst({ where: { number: r2.json.number } }) : null;
    assert(r2.status === 201 && !!o2 && o2.paymentType === "PREPAID" && o2.prepayRequired === 0 && Number(o2.total) === 4400, "кошик: повна оплата на ФОП — без передоплати й комісії", r2.json);
    const cb = withItems(site.checkoutCallback() as never, PH(12));
    const r3 = await call("POST", "/api/orders", null, cb);
    assert(r3.status === 201, "кошик: «Передзвоніть мені» — як і раніше", r3.json);
    const legacyBody = withItems(site.landingCallback() as never, PH(13));
    const r4 = await call("POST", "/api/orders", null, legacyBody);
    assert(r4.status === 201, "старе тіло лендингу (shippingCost 80, codFee 20) — приймається", r4.json);

    // Аудит 18.12.2026: підставлена знижка, велике замовлення, кількість понад кошик сайту.
    const evil = withItems(site.checkoutOrder() as never, PH(14), { discount: 4399, total: 1 });
    delete (evil as Record<string, unknown>).np;
    const r5 = await call("POST", "/api/orders", null, evil);
    const o5 = r5.json?.number ? await prisma.order.findFirst({ where: { number: r5.json.number }, include: { events: true } }) : null;
    assert(r5.status === 201 && !!o5 && Number(o5.total) === 4400 && Number(o5.discount) === 0, "знижка з запиту не застосовується — сума за цінами CRM", { status: r5.status, total: o5?.total, discount: o5?.discount });
    assert(!!o5 && o5.events.some((e) => e.type === "warning" && (e.payload as { kind?: string })?.kind === "total_mismatch"), "підроблене «Разом» видно як розбіжність суми");
    const reservedBefore = (await prisma.product.findUniqueOrThrow({ where: { sku: "s10-q40-rose" } })).reservedQty;
    const big = withItems(site.checkoutOrder() as never, PH(15));
    (big as { order: { items: unknown[] } }).order.items = [{ ...item, qty: 20 }];
    delete (big as Record<string, unknown>).np;
    const r6 = await call("POST", "/api/orders", null, big);
    const o6 = r6.json?.number ? await prisma.order.findFirst({ where: { number: r6.json.number }, include: { events: true } }) : null;
    const reservedAfter = (await prisma.product.findUniqueOrThrow({ where: { sku: "s10-q40-rose" } })).reservedQty;
    assert(r6.status === 201 && o6?.stockState === "RELEASED" && reservedAfter === reservedBefore, "велике замовлення без входу — приймається, але склад не резервує", { status: r6.status, state: o6?.stockState, reservedBefore, reservedAfter });
    assert(!!o6 && o6.events.some((e) => (e.payload as { kind?: string })?.kind === "stock_deferred"), "у картці замовлення — позначка «зарезервується після підтвердження»");
    if (o6) await c.stock.orderStatus(o6.id, "CONFIRMED", "test");
    const reservedConfirmed = (await prisma.product.findUniqueOrThrow({ where: { sku: "s10-q40-rose" } })).reservedQty;
    assert(reservedConfirmed === reservedBefore + 20, "менеджер підтвердив → товар зарезервовано", { reservedBefore, reservedConfirmed });
    const tooMany = withItems(site.checkoutOrder() as never, PH(16));
    (tooMany as { order: { items: unknown[] } }).order.items = [{ ...item, qty: 51 }];
    assert((await call("POST", "/api/orders", null, tooMany)).status === 400, "понад 50 шт. на позицію (більше, ніж дає кошик сайту) — відхиляється");
    const fake = withItems(site.checkoutOrder() as never, "+380670000000");
    delete (fake as Record<string, unknown>).np;
    const rf = await call("POST", "/api/orders", null, fake);
    assert(rf.status === 400 && /вигаданий/.test(String(rf.json?.error)), "сайт: телефон +380 67 000 00 00 — відхиляється з поясненням", rf.json);
    if (o1) {
      const cf = await call("PATCH", `/api/crm/orders/${o1.id}`, M, { status: "CONFIRMED" });
      assert(cf.status >= 400 && /не оплачене/.test(String(cf.json?.error)), "CRM: замовлення з сайту без передоплати не підтверджується (пояснення менеджеру)", cf.json);
      const pl = await call("POST", `/api/crm/orders/${o1.id}/pay-link`, M);
      assert(pl.status === 503 && /Mono не підключено/.test(String(pl.json?.error)), "CRM «Посилання на оплату»: без токена Mono — зрозуміла відмова", pl.json);
      assert((await call("POST", `/api/crm/orders/${o1.id}/pay-link`, null)).status === 401, "«Посилання на оплату» — лише після входу в CRM");
    }
    // 26.12.2026: артикул іншим регістром / з пробілом — ціна все одно з CRM; невідомий — з попередженням.
    const odd = withItems(site.checkoutOrder() as never, PH(17));
    (odd as { order: { items: unknown[] } }).order.items = [{ ...item, id: ` ${String(item.id).toUpperCase()} `, price: 1, qty: 1 }];
    delete (odd as Record<string, unknown>).np;
    const r7 = await call("POST", "/api/orders", null, odd);
    const o7 = r7.json?.number ? await prisma.order.findFirst({ where: { number: r7.json.number }, include: { items: true } }) : null;
    assert(!!o7 && o7.items[0]!.sku === item.id && o7.items[0]!.unitPrice > 1000, "артикул «ІНШИМ регістром» не дає замовити за 1 грн", { status: r7.status, items: o7?.items });
    assert(renderNewOrder({ ...o7!, items: o7!.items } as never, ["x<1>"]).includes("Перевірте ціну</b>: немає в «Товарах» — x&lt;1&gt;"), "невідомий товар — попередження в картці для групи");
    if (o7) {
      const P = (b: unknown) => call("PATCH", `/api/crm/orders/${o7.id}`, M, b);
      const T = o7.total;
      const over = await P({ prepaidAmount: T * 10 });
      assert(over.status === 400 && /більша за суму/.test(String(over.json?.error)), "передоплата більша за суму — відмова", over.json);
      const toFull = await P({ paymentType: "PREPAID" });
      assert(toFull.status === 200 && toFull.json.order.paymentType === "PREPAID" && toFull.json.order.prepayRequired === 0, "спосіб оплати змінюється в картці, передоплата перерахована", toFull.json);
      await P({ prepaidAmount: 200 });
      const part = await P({ isPaid: true });
      assert(part.status === 400 && /сплачено лише 200/.test(String(part.json?.error)), "повна оплата, записано 200 — «оплачено» без усієї суми не ставиться", part.json);
      const bank = await orders.recordBankPayment(o7.id, T - 200, "mono:acquiring");
      assert(bank.recorded && bank.isPaid === true, "банк доплатив решту — «оплачено»", bank);
      await P({ isPaid: false, prepaidAmount: 0 });
      const all = await P({ prepaidAmount: T });
      assert(all.status === 200 && all.json.order.isPaid === true, "внесли всю суму → «оплачено» само", all.json);
    }

    // Стара ціна — лише підтверджена
    const pub1 = await call("GET", "/api/catalog", null);
    const row1 = (pub1.json?.items ?? []).find((x: { id?: string; sku?: string }) => (x.id ?? x.sku) === "s10-q40-rose");
    assert(pub1.status === 200 && !!row1 && !row1.compareAt && !row1.oldPrice, "/api/catalog: стара ціна без підтвердження — не віддається", row1);
    const prod = await prisma.product.findUniqueOrThrow({ where: { sku: "s10-q40-rose" } });
    assert((await call("PATCH", `/api/crm/products/${prod.id}`, M, { oldPriceVerified: true })).status === 403, "менеджер не може підтвердити стару ціну");
    const pv = await call("PATCH", `/api/crm/products/${prod.id}`, OWNER, { oldPriceVerified: true });
    const pub2 = await call("GET", "/api/catalog", null);
    const row2 = (pub2.json?.items ?? []).find((x: { id?: string; sku?: string }) => (x.id ?? x.sku) === "s10-q40-rose");
    assert(pv.status === 200 && !!row2 && (row2.compareAt === 2600 || row2.oldPrice === 2600), "власник підтвердив → стара ціна показується", { pv: pv.json, row2 });
    await call("PATCH", `/api/crm/products/${prod.id}`, OWNER, { oldPrice: 2700 });
    assert((await prisma.product.findUniqueOrThrow({ where: { sku: "s10-q40-rose" } })).oldPriceVerified === false, "змінили стару ціну → підтвердження скинуто");
  }

  // 9.3 Лист очікування: сайт, бот — один раз
  {
    const w1 = await call("POST", "/api/public/waitlist", null, { sku: "s10-pt20-black", phone: "050 777 0020", website: "" });
    const w1b = await call("POST", "/api/public/waitlist", null, { sku: "s10-pt20-black", phone: "+380507770020", website: "" });
    assert(w1.status === 200 || w1.status === 201, "сайт: «повідомити, коли з'явиться» за телефоном", w1.json);
    assert(w1b.json?.duplicate === true || (await prisma.waitlistEntry.count({ where: { sku: "s10-pt20-black", phone: "+380507770020" } })) === 1, "повторний запис — без дубля");
    assert((await call("POST", "/api/public/waitlist", null, { sku: "s10-q40-rose", phone: "+380507770021" })).json?.available === true, "товар у наявності — запис не потрібен");
    assert((await call("POST", "/api/public/waitlist", null, { sku: "s10-pt20-black", phone: "+380507770022", website: "spam" })).status !== 201 && (await prisma.waitlistEntry.count({ where: { phone: "+380507770022" } })) === 0, "пастка для ботів (website) — не записується");
    const tg: Array<{ chat: number; text: string }> = [];
    const wl = new WaitlistService({ prisma, sendTelegram: async (chat, t) => { tg.push({ chat, text: t }); }, siteUrl: () => "https://stanleybrand.com.ua" });
    await wl.subscribe({ sku: "s10-pt20-black", source: "bot", tgChatId: 770109777 });
    let bad = false;
    try {
      await wl.subscribe({ sku: "s10-pt20-black", source: "bot", tgChatId: -1002611951728 });
    } catch {
      bad = true;
    }
    assert(bad, "лист очікування — лише особисті чати (не групи «Спостереження»)");
    assert((await wl.checkRestock()).notified === 0, "товару ще немає — нікому не пишемо");
    await prisma.product.update({ where: { sku: "s10-pt20-black" }, data: { inStock: true } });
    const n1 = await wl.checkRestock();
    const n2 = await wl.checkRestock();
    assert(n1.notified === 1 && n2.notified === 0 && tg.length === 1 && tg[0]!.chat === 770109777 && /знову в наявності/.test(tg[0]!.text) && /product\.html\?id=s10-pt20-black/.test(tg[0]!.text), "з'явився → бот пише один раз (з посиланням на товар)", tg);
    const phoneOnly = await prisma.waitlistEntry.findFirst({ where: { sku: "s10-pt20-black", phone: "+380507770020" } });
    assert(!!phoneOnly && phoneOnly.notifiedAt === null, "запис лише з телефоном — менеджеру (бот не пише, SMS не надсилаємо)");
    const ov = await call("GET", "/api/crm/waitlist", M);
    assert(ov.status === 200 && JSON.stringify(ov.json).includes("s10-pt20-black"), "CRM: лист очікування бачить і менеджер");
    const done = await call("POST", `/api/crm/waitlist/${phoneOnly!.id}/done`, M);
    assert(done.status === 200 && !!(await prisma.waitlistEntry.findUniqueOrThrow({ where: { id: phoneOnly!.id } })).notifiedAt, "«✓ Повідомили» — менеджер");
  }

  // 9.4 Клієнти: імпорт, сегменти, аналітика, аудиторія
  {
    const rows = [
      { name: "Сепасенко Олена", phones: ["0507770101"], igLogin: "s10_olena", city: "Київ", orderCount: 2, tags: ["подарунок"], firstContact: "2025-08-01", lastContact: "2026-05-01" },
      { name: "Олена К.", phone: "+380507770101", igName: "Олена", orderCount: 1, tags: ["рожевий"], firstContact: "2025-07-15" },
      { name: "Вутхник Амбрій", phone: "0507770102", city: "Львів", orderCount: 0 },
      { name: "Без буркакту" },
      { name: "Декдар Упона", phone: "0507770103", city: "Одеса", orderCount: 1 },
      { name: "Bad", phone: 12345 },
    ];
    assert((await call("POST", "/api/crm/clients/import", M, rows)).status === 403, "імпорт — лише власник");
    const i1 = await call("POST", "/api/crm/clients/import", OWNER, rows);
    assert(i1.status === 200 && i1.json.created === 3 && i1.json.invalid === 1 && i1.json.mergedRows === 1 && i1.json.skippedNoContact === 1, "імпорт: 3 нових, 1 невалідний, 2 рядки одного клієнта злито, без буркакту — пропущено", i1.json);
    const i2 = await call("POST", "/api/crm/clients/import", OWNER, { items: rows });
    assert(i2.status === 200 && i2.json.created === 0 && i2.json.updated === 0, "повторний імпорт — ідемпотентний (за телефоном)", i2.json);
    const k = await prisma.customer.findFirstOrThrow({ where: { phone: "+380507770101" } });
    assert(k.igLogin === "s10_olena" && k.archiveOrders === 2 && k.tags.includes("рожевий") && k.segments.includes("подарунок") && k.segments.includes("повторний") && k.source === "Instagram-архів 2025-2026", "профіль: Instagram, архівні замовлення, теги, сегменти, джерело", k);
    assert(k.firstContactAt?.toISOString().startsWith("2025-07-15") === true, "перший контакт — найраніший");
    const audit = await prisma.auditLog.findFirst({ where: { action: "clients.import" }, orderBy: { id: "desc" } });
    assert(!!audit && !JSON.stringify(audit.after).includes("Сепасенко") && !JSON.stringify(audit.after).includes("0507770101"), "журнал імпорту — лише кількості, без персональних даних");
    const l = await call("GET", "/api/crm/clients?segment=%D0%BF%D0%BE%D0%B4%D0%B0%D1%80%D1%83%D0%BD%D0%BE%D0%BA&q=s10_olena", M);
    assert(l.status === 200 && l.json.items?.length === 1, "фільтр за сегментом і пошук", l.json);
    const an = await call("GET", "/api/crm/clients/analytics", OWNER);
    assert(an.status === 200 && an.json.segments.some((s: { key: string; count: number }) => s.key === "подарунок" && s.count >= 1) && an.json.imported >= 3, "аналітика «Клієнти»: сегменти, імпортовані", an.json);
    const irina = await prisma.customer.findFirstOrThrow({ where: { phone: "+380507770103" } });
    const optOut = await call("PATCH", `/api/crm/clients/${irina.id}`, M, { optOut: true });
    assert(optOut.status === 200, "менеджер може позначити «не писати»");
    assert((await call("POST", "/api/crm/clients/audience", M, { confirm: true })).status === 403, "аудиторія Meta — лише власник");
    assert((await call("POST", "/api/crm/clients/audience", OWNER, {})).status === 400, "аудиторія — лише з підтвердженням");
    const au = await call("POST", "/api/crm/clients/audience", OWNER, { confirm: true });
    assert(au.status === 200 && au.body.startsWith("phone,fn,ln,ct,country\n") && /380507770101,олена,сепасенко,київ,UA/.test(au.body), "CSV: phone, fn, ln, ct, country (покупці)", au.body.slice(0, 200));
    assert(!au.body.includes("380507770103") && !au.body.includes("380507770102"), "без «не писати» і без тих, хто не купував (за замовчуванням)");
    const all = await call("POST", "/api/crm/clients/audience", OWNER, { confirm: true, all: true });
    assert(all.body.includes("380507770102") && !all.body.includes("380507770103"), "«усі» — з тими, хто не купував, але без «не писати»");
    assert(!!(await prisma.auditLog.findFirst({ where: { action: "clients.audience_export" } })), "вивантаження аудиторії — у журналі");
  }

  // 9.5 Медіатека, автопілот, Threads лише текстом, власний підпис + фото
  {
    const noise = (w: number, h: number, seed: number) => {
      const buf = Buffer.alloc(w * h * 3);
      let x = seed;
      for (let i = 0; i < buf.length; i++) {
        x = (x * 1103515245 + 12345) & 0x7fffffff;
        buf[i] = x & 0xff;
      }
      return sharp(buf, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
    };
    const photo = await noise(2400, 1800, 10);
    assert((await call("POST", "/api/crm/media?name=s10-a.jpg", M, undefined, { type: "image/jpeg", data: photo })).status === 403, "медіатека — лише власник");
    const up = await call("POST", "/api/crm/media?name=s10-a.jpg&tags=s10-q40-rose,quencher,рожевий&site=1&autopilot=1", OWNER, undefined, { type: "image/jpeg", data: photo });
    assert(up.status === 201 && up.json.item.width === 1600 && up.json.item.height === 1200 && up.json.item.tags.includes("рожевий"), "завантаження: зменшено до 1600, теги", up.json);
    const dup = await call("POST", "/api/crm/media?name=s10-a.jpg", OWNER, undefined, { type: "image/jpeg", data: photo });
    assert(dup.status === 200 && dup.json.duplicate === true && dup.json.item.id === up.json.item.id, "те саме фото вдруге — без дубля");
    const png = await sharp({ create: { width: 300, height: 500, channels: 3, background: "#d8a5a0" } }).png().toBuffer();
    const up2 = await call("POST", "/api/crm/media", OWNER, { data: png.toString("base64"), name: "s10-private.png", tags: ["ящик"], site: false, autopilot: false });
    assert(up2.status === 201 && up2.json.item.width === 300, "завантаження JSON (base64), без збільшення", up2.json);
    const tooBig = await call("POST", "/api/crm/media?name=s10-big.jpg", OWNER, undefined, { type: "image/jpeg", data: Buffer.alloc(8 * 1024 * 1024 + 10, 1) });
    assert(tooBig.status === 413, "більше 8 МБ — 413", tooBig.status);
    const notImg = await call("POST", "/api/crm/media?name=s10-x.jpg", OWNER, undefined, { type: "image/jpeg", data: Buffer.from("not an image at all") });
    assert(notImg.status === 415, "не картинка — 415", notImg.status);
    const pub = await call("GET", "/api/public/media?tag=site", null);
    const ids = (pub.json?.items ?? []).map((x: { id: string }) => x.id);
    assert(pub.status === 200 && ids.includes(up.json.item.id) && !ids.includes(up2.json.item.id), "публічно — лише «для сайту»", pub.json);
    const pi = pub.json.items.find((x: { id: string }) => x.id === up.json.item.id);
    assert(pi.width === 1600 && pi.height === 1200 && pi.thumbWidth === 400 && pi.thumbHeight === 300 && pi.url === `/media/lib/${pi.id}.jpg`, "розміри для сайту (без зсуву макета)", pi);
    const f1 = await call("GET", pi.url, null);
    const f2 = await call("GET", pi.thumb, null);
    const meta2 = await sharp(Buffer.from(f2.body, "binary")).metadata().catch(() => null);
    assert(f1.status === 200 && String(f1.headers["content-type"]).startsWith("image/jpeg") && f2.status === 200 && (meta2 === null || (meta2.width ?? 0) <= 400), "файли /media/lib/:id.jpg і _thumb.jpg", { s1: f1.status, s2: f2.status });
    assert((await call("GET", `/media/lib/${up2.json.item.id}.jpg`, null)).status === 404, "нeсхвалене фото без підпису — 404");
    const signed = up2.json.item.url as string;
    assert(/[?&]k=/.test(signed) && (await call("GET", signed, null)).status === 200, "у CRM — за підписаним посиланням");

    // Автопілот бере фото з медіатеки (за тегом артикулу).
    const post = await c.content.create({ kind: "POST", sku: "s10-q40-rose", by: "s10-test", channels: ["INSTAGRAM", "THREADS"] });
    assert(String(post.mediaId) === up.json.item.id && !!post.imageFile, "автопілот: фото з медіатеки замість картки", { mediaId: post.mediaId });
    const used = await prisma.mediaItem.findUniqueOrThrow({ where: { id: BigInt(up.json.item.id) }, select: { usedCount: true } });
    assert(used.usedCount >= 1, "лічильник використань фото");
    assert(!/30 год|8 год/.test(`${post.caption}\n${post.threadsCaption ?? ""}`) && !/2600|2700/.test(post.caption), "підпис: без чужих годин і без непідтвердженої старої ціни", post.caption);

    // Threads лише текстом (API).
    const txt = await call("POST", "/api/crm/marketing/content", OWNER, { kind: "POST", channels: ["THREADS"], text: "Ранкова кава в улюбленому кухлі ☕\nА ви з чим п'єте?" });
    assert(txt.status === 200 || txt.status === 201, "Threads: пост лише текстом (власний підпис, без ШІ)", txt.json);
    const tp = await prisma.contentPost.findUniqueOrThrow({ where: { id: BigInt(txt.json.post.id) } });
    assert(tp.imageFile === null && tp.mediaId === null && tp.productSku === null && tp.threadsCaption?.startsWith("Ранкова кава") === true && tp.channels.join() === "THREADS", "текстовий пост: без фото й товару", tp);
    const igNoPhoto = await call("POST", "/api/crm/marketing/content", OWNER, { kind: "POST", channels: ["INSTAGRAM"], text: "Лише текст" });
    assert(igNoPhoto.status === 422, "Instagram без фото — 422 (Meta вимагає фото)", igNoPhoto.json);
    const own = await call("POST", "/api/crm/marketing/content", OWNER, { kind: "POST", channels: ["THREADS"], text: "Наш рожевий Quencher на прогулянці 🤍", mediaId: up.json.item.id });
    const op = own.json ? await prisma.contentPost.findUnique({ where: { id: BigInt(own.json.post?.id ?? 0) } }) : null;
    assert((own.status === 200 || own.status === 201) && !!op && String(op.mediaId) === up.json.item.id && !!op.imageFile && op.caption.startsWith("Наш рожевий"), "власний підпис + фото з медіатеки (API: text + mediaId)", own.json);
    const missing = await call("POST", "/api/crm/marketing/content", OWNER, { kind: "POST", channels: ["THREADS"], text: "x", mediaId: "999999999" });
    assert(missing.status === 404, "неіснуюче фото — 404", missing.json);
    await prisma.contentPost.deleteMany({ where: { id: { in: [post.id, tp.id, ...(op ? [op.id] : [])] } } });
    const del = await call("DELETE", `/api/crm/media/${up2.json.item.id}`, OWNER);
    assert(del.status === 200 && !(await prisma.mediaItem.findUnique({ where: { id: BigInt(up2.json.item.id) } })), "видалення фото — власник");
  }

  // ═══ 10. Нова Пошта: у продакшені публічні довідники — ніколи не тестові ════════
  {
    const store = new Map<string, unknown>();
    const cache: NpCacheRepository = { get: async (k) => store.get(k) ?? null, set: async (k, _m, _a, v) => void store.set(k, v), delete: async (k) => void store.delete(k), sweepExpired: async () => 0 };
    const failedRepo = { log: async () => undefined } as unknown as FailedRequestRepository;
    const prodCfg = { ...c.config, NODE_ENV: "production", NP_API_KEY: "", NP_API_MAX_RETRIES: 0 } as typeof c.config;
    const prevMock = process.env.NP_MOCK_MODE;
    const prevKey = process.env.NP_API_KEY;
    process.env.NP_MOCK_MODE = ""; // авто: ключа немає → «тестовий режим», як у продакшені без NP_API_KEY
    process.env.NP_API_KEY = "";
    const realFetch = globalThis.fetch;
    const bodies: Array<{ apiKey: string; calledMethod: string }> = [];
    let npUp = true;
    globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
      const b = JSON.parse(String(init?.body ?? "{}"));
      bodies.push(b);
      if (!npUp) return new Response(JSON.stringify({ success: false, data: [], errors: ["NP is down"], warnings: [] }), { status: 200, headers: { "content-type": "application/json" } });
      const data =
        b.calledMethod === "getCities"
          ? [{ Ref: "8d5a980d-391c-11dd-90d9-001a92567626", Description: "Київ", DescriptionRu: "Киев", Area: "a", AreaDescription: "Київська" }]
          : [{ Ref: "1ec09d88-e1c2-11e3-8c4a-0050568002cf", Number: "1", Description: "Відділення №1: вул. Пирогівський шлях, 135", DescriptionRu: "", ShortAddress: "Пирогівський шлях, 135", CategoryOfWarehouse: "Branch", TypeOfWarehouse: "t" }];
      return new Response(JSON.stringify({ success: true, data, errors: [], warnings: [] }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    try {
      const prodNp = new NovaPoshtaHttpClient(prodCfg, cache, failedRepo);
      const npHttp = await buildHttpServer({
        cfg: prodCfg, prisma, redis: c.redis, np: prodNp, orders: c.orderService, createTtn: c.createTtnForOrder, sync: c.syncOrderStatuses,
        conversations: c.conversationService, incoming: c.handleIncoming,
        admin: { products: c.products, settings: c.settings, staff: c.staff, dashboard: c.dashboard, telegramChats: c.telegramChats, catalog: c.catalog, fetchSiteCatalog: async () => [] },
      });
      const cities = await npHttp.inject({ method: "GET", url: "/api/np/cities?q=%D0%9A%D0%B8%D1%97%D0%B2" });
      const wh = await npHttp.inject({ method: "GET", url: "/api/np/warehouses?cityRef=8d5a980d-391c-11dd-90d9-001a92567626&type=branch" });
      const all = cities.body + wh.body;
      assert(cities.statusCode === 200 && wh.statusCode === 200 && /Київ/.test(cities.body) && /Пирогівський/.test(wh.body), "продакшен без ключа: міста й відділення — справжня НП", { c: cities.body.slice(0, 200), w: wh.body.slice(0, 200) });
      assert(!/Тестова|Тестов/.test(all), "продакшен: публічні /api/np/* НІКОЛИ не повертають тестових відділень", all.slice(0, 300));
      assert(bodies.length >= 2 && bodies.every((b) => b.apiKey === ""), "запити до НП — з порожнім apiKey (безключовий режим)", bodies.map((b) => b.apiKey));
      const n0 = bodies.length;
      await npHttp.inject({ method: "GET", url: "/api/np/cities?q=%D0%9A%D0%B8%D1%97%D0%B2" });
      assert(bodies.length === n0, "довідники кешуються");
      npUp = false;
      // 18.12.2026: довідник міст уже в пам'яті — пошук міста працює й коли НП лежить.
      const kyivAgain = await npHttp.inject({ method: "GET", url: "/api/np/cities?q=%D0%9A%D0%B8" });
      assert(kyivAgain.statusCode === 200 && /Київ/.test(kyivAgain.body) && bodies.length === n0, "НП недоступна: міста — з довідника в пам'яті", kyivAgain.body.slice(0, 200));
      // Відділення міста, яке ще не завантажували, — справді недоступні.
      const down = await npHttp.inject({ method: "GET", url: "/api/np/warehouses?cityRef=db5c88f0-391c-11dd-90d9-001a92567626&type=branch" });
      const dj = down.json() as { ok: boolean; items: unknown[] };
      assert(down.statusCode === 503 && dj.ok === false && Array.isArray(dj.items) && dj.items.length === 0 && !/Тестова/.test(down.body), "НП недоступна → 503 і порожній список (сайт — звичайні поля)", down.body);
      const ttn = await prodNp.createTtn({} as never);
      assert(!ttn.ok, "продакшен без ключа: тестову ТТН не створюємо");
      await npHttp.close();
    } finally {
      globalThis.fetch = realFetch;
      process.env.NP_MOCK_MODE = prevMock;
      process.env.NP_API_KEY = prevKey;
    }
    // 18.12.2026: живий сервер — НП відповідала «To many requests» на 8 паралельних сторінок Києва.
    {
      const store2 = new Map<string, unknown>();
      const cache2: NpCacheRepository = { get: async (k) => store2.get(k) ?? null, set: async (k, _m, _a, v) => void store2.set(k, v), delete: async (k) => void store2.delete(k), sweepExpired: async () => 0 };
      const cfg2 = { ...c.config, NODE_ENV: "production", NP_API_KEY: "", NP_API_MAX_RETRIES: 2 } as typeof c.config;
      const prevMock2 = process.env.NP_MOCK_MODE;
      process.env.NP_MOCK_MODE = "";
      const realFetch2 = globalThis.fetch;
      let inFlight = 0, maxInFlight = 0, throttledOnce = false, calls = 0;
      const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json" } });
      globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
        const b = JSON.parse(String(init?.body ?? "{}"));
        calls++;
        inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          await new Promise((r) => setTimeout(r, 5));
          if (inFlight > 1) return json({ success: false, data: [], errors: ["To many requests"], warnings: [] });
          const page = Number(b.methodProperties.Page);
          if (page === 2 && !throttledOnce) { throttledOnce = true; return json({ success: false, data: [], errors: ["To many requests"], warnings: [] }); }
          const total = 2500, size = Number(b.methodProperties.Limit);
          const n = Math.max(0, Math.min(size, total - (page - 1) * size));
          const data = Array.from({ length: n }, (_, i) => {
            const num = (page - 1) * size + i + 1;
            return { Ref: `w${num}`, Number: String(num), Description: `Відділення №${num}`, ShortAddress: "вул. Тестова", CityRef: "big", TypeOfWarehouse: "t" };
          });
          return json({ success: true, data, errors: [], warnings: [], info: { totalCount: total } });
        } finally { inFlight--; }
      }) as typeof fetch;
      try {
        const np2 = new NovaPoshtaHttpClient(cfg2, cache2, { log: async () => undefined } as unknown as FailedRequestRepository);
        const r = await np2.listWarehouses({ cityRef: "big", kind: "branch", query: "2500", limit: 5 });
        assert(r.ok && r.value.some((w) => w.number === "2500"), "НП: велике місто (3 сторінки) — останнє відділення знайдено", r);
        assert(maxInFlight === 1, "НП: сторінки довідника — по черзі, не паралельно", { maxInFlight });
        assert(throttledOnce && calls === 4, "НП: «To many requests» — пауза й повтор, а не помилка", { calls });
      } finally {
        globalThis.fetch = realFetch2;
        process.env.NP_MOCK_MODE = prevMock2;
      }
    }
    const devCities = await c.np.searchCities("Київ", 5);
    assert(devCities.ok, "поза продакшеном (тести) — тестовий режим НП як і раніше");
  }

  await http.close();
  // Реквізити — як були до тесту.
  if (reqBefore) await prisma.setting.update({ where: { key: "secret.requisites" }, data: { value: reqBefore.value as object, updatedBy: reqBefore.updatedBy } });
  else await prisma.setting.deleteMany({ where: { key: "secret.requisites" } });
  await cleanup();
  console.log(`\n${failed ? "❌" : "✅"} stage10: ${passed} passed, ${failed} failed`);
}

main()
  .catch((e) => {
    console.error(e);
    failed++;
  })
  .finally(async () => {
    await closePrisma().catch(() => undefined);
    await closeRedis().catch(() => undefined);
    process.exit(failed ? 1 : 0);
  });
