/**
 * ТТН «з тексту» (чернетка → ✅ Створити ТТН) на справжній базі (лише локальна тестова БД!) із заглушкою Нової пошти.
 * Аудит 22.12.2026: накладений платіж із тексту йде в запит до НП і в запис ТТН; без суми ТТН не створюється.
 * Запуск: DATABASE_URL=… npx tsx scripts/text-ttn-cod.test.ts
 */
import "./_guard-test-db.js"; // має бути першим: тести з базою — лише на локальній тестовій БД
import { PrismaClient } from "@prisma/client";
import { CreateTtnUseCase } from "../src/application/use-cases/CreateTtnUseCase.js";
import type { CreateTtnInput, NovaPoshtaClient } from "../src/application/ports/nova-poshta.js";
import { parseOrder } from "../src/infrastructure/parser/parser.js";
import { PrismaDraftRepo } from "../src/infrastructure/persistence/repositories/PrismaDraftRepo.js";
import { PrismaCustomerRepo, PrismaFailedRequestRepo } from "../src/infrastructure/persistence/repositories/index.js";
import { PrismaShipmentRepo } from "../src/infrastructure/persistence/repositories/PrismaShipmentRepo.js";
import { PrismaUserRepo } from "../src/infrastructure/persistence/repositories/PrismaUserRepo.js";
import { ok as okResult } from "../src/shared/result.js";

const url = process.env.DATABASE_URL ?? "";
if (!/localhost|127\.0\.0\.1/.test(url)) {
  console.log("text-ttn-cod: пропущено (потрібна локальна тестова база)");
  process.exit(0);
}
const prisma = new PrismaClient();
let ok = 0;
let fail = 0;
const check = (name: string, cond: boolean, extra?: unknown) => {
  if (cond) ok++;
  else {
    fail++;
    console.error("❌", name, extra ?? "");
  }
};

const PHONE = "0670009911"; // вигаданий
const TG_ID = BigInt(9_900_000_000 + (Date.now() % 1_000_000));
const CHAT_ID = -BigInt(1_009_900_000_000 + (Date.now() % 1_000_000));
let msgSeq = Date.now() % 1_000_000_000;
let ttnSeq = 0;
const run = Date.now().toString().slice(-9);

async function main() {
  const npCalls: CreateTtnInput[] = [];
  const np = {
    findCity: async (q: string) => okResult({ ref: "CITY-TEST", description: q, descriptionRu: q, area: "", areaRef: "" }),
    findWarehouse: async (o: { number: string; isPostomat: boolean }) =>
      okResult({ ref: "WH-" + o.number, number: o.number, description: "Відділення №" + o.number, shortAddress: "", cityRef: "CITY-TEST", typeOfWarehouseRef: "", isPostomat: o.isPostomat }),
    createTtn: async (input: CreateTtnInput) => {
      npCalls.push(input);
      return okResult({ ttn: `7777${run}${++ttnSeq}`, ref: `ref-${run}-${ttnSeq}`, costOnSite: 93, estimatedDelivery: null, rawResponse: {} });
    },
  } as unknown as NovaPoshtaClient;

  const users = new PrismaUserRepo(prisma);
  const drafts = new PrismaDraftRepo(prisma);
  const uc = new CreateTtnUseCase(drafts, new PrismaShipmentRepo(prisma), new PrismaCustomerRepo(prisma), new PrismaFailedRequestRepo(prisma), np);
  const user = await users.upsertOnFirstSeen({ telegramId: TG_ID, username: null, firstName: "Тест", lastName: "ТТН", languageCode: "uk" });

  /** Те саме, що робить IngestMessageUseCase: текст → чернетка. */
  const draftFrom = async (text: string) => {
    const p = parseOrder(text);
    return drafts.createOrReplace({
      userId: user.id,
      sourceChatId: CHAT_ID,
      sourceMessageId: BigInt(++msgSeq),
      sourceText: text,
      recipientName: p.recipientName ?? null,
      recipientPhone: p.recipientPhone ?? null,
      cityName: p.cityName ?? null,
      warehouseType: p.warehouseType === "postomat" ? "POSTOMAT" : p.warehouseType === "courier" ? "COURIER" : "BRANCH",
      warehouseNumber: p.warehouseNumber ?? null,
      courierAddress: p.courierAddress ?? null,
      cost: p.cost ?? null,
      weightKg: p.weightKg ?? null,
      description: p.description ?? null,
      paymentMethod: p.paymentMethod === "NonCash" ? "NON_CASH" : "CASH",
      payerType: p.payerType === "Sender" ? "SENDER" : "RECIPIENT",
      parseConfidence: 1,
      fieldStatus: p.fieldStatus,
      warnings: p.warnings,
      expiresAt: new Date(Date.now() + 3_600_000),
    });
  };
  const create = async (text: string) => {
    const d = await draftFrom(text);
    const before = npCalls.length;
    const r = await uc.execute({ draftId: d.id, actorUserId: TG_ID });
    return { r, call: npCalls.length > before ? npCalls.at(-1)! : null };
  };
  const head = `Тестова Олена\n${PHONE}\nКиїв 70\n`;

  // 1. «наложка 2800» → НП отримує накладений платіж 2800, він же в записі ТТН.
  const a = await create(head + "наложка 2800");
  check("наложка 2800: ТТН створено", a.r.ok, a.r);
  check("наложка 2800: у запиті до НП codAmount = 2800", a.call?.codAmount === 2800, a.call);
  check("наложка 2800: оголошена вартість не менша за наложку", (a.call?.cost ?? 0) >= 2800, a.call?.cost);
  if (a.r.ok) {
    const row = await prisma.shipment.findUnique({ where: { id: a.r.value.id }, select: { codAmount: true } });
    check("наложка 2800: у записі ТТН codAmount = 2800", row?.codAmount === 2800 && a.r.value.codAmount === 2800, { row, value: a.r.value.codAmount });
  }

  // 2. Оплачене замовлення → без накладеного платежу.
  const b = await create(head + "сума 1500, оплачено");
  check("оплачено: ТТН створено", b.r.ok, b.r);
  check("оплачено: у запиті до НП накладеного платежу немає", !!b.call && !b.call.codAmount, b.call);
  if (b.r.ok) {
    const row = await prisma.shipment.findUnique({ where: { id: b.r.value.id }, select: { codAmount: true } });
    check("оплачено: у записі ТТН codAmount порожній", row?.codAmount == null, row);
  }

  // 3. «передоплата 200, наложка 1600» → 1600, а не 200.
  const c = await create(head + "передоплата 200, наложка 1600");
  check("передоплата 200 + наложка 1600: у запиті до НП 1600", c.r.ok && c.call?.codAmount === 1600, c.call);

  // 4. «наложка» без суми → ТТН не створюємо, у НП не йдемо.
  const d = await create(head + "наложка");
  check("наложка без суми: відмова", !d.r.ok && /суми не знайшов/.test(d.r.ok ? "" : d.r.error.message), d.r);
  check("наложка без суми: запиту до НП не було", d.call === null, d.call);

  // 5. Повторне натискання — та сама ТТН, другого запиту до НП немає.
  const e = await draftFrom(head + "наложка 1999");
  const r1 = await uc.execute({ draftId: e.id, actorUserId: TG_ID });
  const n = npCalls.length;
  const r2 = await uc.execute({ draftId: e.id, actorUserId: TG_ID });
  check("повторне натискання: та сама ТТН, без другого запиту", r1.ok && r2.ok && r1.value.ttn === r2.value.ttn && npCalls.length === n && r2.value.codAmount === 1999, { n, calls: npCalls.length });
}

main()
  .catch((e) => {
    fail++;
    console.error(e);
  })
  .finally(async () => {
    const u = await prisma.user.findUnique({ where: { telegramId: TG_ID }, select: { id: true } }).catch(() => null);
    if (u) {
      await prisma.shipment.deleteMany({ where: { userId: u.id } }).catch(() => undefined);
      await prisma.shipmentDraft.deleteMany({ where: { userId: u.id } }).catch(() => undefined);
      await prisma.user.delete({ where: { id: u.id } }).catch(() => undefined);
    }
    await prisma.customer.deleteMany({ where: { phone: "+38" + PHONE, orders: { none: {} }, shipments: { none: {} } } }).catch(() => undefined);
    await prisma.$disconnect();
    console.log(`text-ttn-cod: ${ok} passed, ${fail} failed`);
    if (fail) process.exit(1);
  });
