/**
 * Щоденний звіт на справжній базі (лише локальна тестова БД!): цифри, один раз на добу,
 * вимикач, повтор, якщо Telegram не доставив. Запуск: DATABASE_URL=… npx tsx scripts/daily-report-db.ts
 */
import "./_guard-test-db.js"; // має бути першим: тести з базою — лише на локальній тестовій БД (аудит 19.12.2026)
import { PrismaClient } from "@prisma/client";
import { DailyReportService } from "../src/application/use-cases/admin/DailyReportService.js";

const url = process.env.DATABASE_URL ?? "";
if (!/localhost|127\.0\.0\.1/.test(url)) {
  console.log("daily-report-db: пропущено (потрібна локальна тестова база)");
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

const DAY = "2031-03-10"; // день, у якому немає інших тестових даних
const at = (h: number, m = 0) => new Date(Date.UTC(2031, 2, 10, h - 2, m)); // Київ UTC+2 у березні до переходу
const tag = "drtest-" + Date.now();
const PREV_KEY = "report.daily:2031-03-09";

async function main() {
  const sent: string[] = [];
  let deliver = true;
  let enabled = true;
  let now = at(21, 5);
  const svc = new DailyReportService({
    prisma,
    dm: () => ({
      sendEach: async (text: string) => {
        sent.push(text);
        return [{ chatId: 1, ok: deliver }];
      },
    }),
    enabled: async () => enabled,
    now: () => now,
  });

  const mk = (n: number, status: string, total: number, createdAt: Date, closedAt: Date | null) =>
    prisma.order.create({
      data: {
        number: `${tag}-${n}`,
        status: status as never,
        total,
        subtotal: total,
        source: "SITE",
        cityName: "Київ",
        firstName: "Тест",
        lastName: "Звіт",
        phone: "+380500000" + String(100 + n),
        createdAt,
        closedAt,
      } as never,
    });
  await mk(1, "NEW", 1000, at(10), null);
  await mk(2, "CONFIRMED", 2000, at(11), null);
  await mk(3, "CANCELLED", 5000, at(12), null);
  await mk(4, "DELIVERED", 1500, new Date(Date.UTC(2031, 2, 5)), at(15));
  await mk(5, "REFUSED", 900, new Date(Date.UTC(2031, 2, 6)), at(16));

  const data = await svc.collect(DAY, now);
  check("створені сьогодні без скасованих", data.created.n === 2 && data.created.sum === 3000, data.created);
  check("отримано сьогодні", data.delivered.n === 1 && data.delivered.sum === 1500, data.delivered);
  check("відмови сьогодні", data.failed === 1, data.failed);

  // Аудит 22.12.2026: вечір учора після звіту. Учора: 20:00 (було у вчорашньому звіті), 21:30 і 23:00 — ні.
  const yAt = (h: number, m = 0) => new Date(at(h, m).getTime() - 24 * 3600_000);
  await mk(6, "NEW", 700, yAt(20), null);
  await mk(7, "NEW", 1100, yAt(21, 30), null);
  await mk(8, "CONFIRMED", 1300, yAt(23), null);
  await mk(9, "DELIVERED", 800, new Date(Date.UTC(2031, 2, 4)), yAt(22));
  const l1 = (await svc.collect(DAY, now)).lateYesterday;
  check("учора звіту не було → рахуємо з 21:00", l1?.since === "21:00" && l1.created.n === 2 && l1.created.sum === 2400 && l1.delivered.n === 1 && l1.delivered.sum === 800, l1);
  await prisma.setting.create({ data: { key: PREV_KEY, value: { at: yAt(22, 10).toISOString() }, updatedBy: "test" } });
  const l2 = (await svc.collect(DAY, now)).lateYesterday;
  check("учорашній звіт пішов о 22:10 → рахуємо після нього", l2?.since === "22:10" && l2.created.n === 1 && l2.created.sum === 1300 && l2.delivered.n === 0, l2);
  const again = await svc.collect(DAY, now);
  check("цифри дня від учорашніх не залежать", again.created.n === 2 && again.created.sum === 3000, again.created);

  now = at(20, 59);
  check("до 21:00 — нічого", (await svc.runIfDue()) === null && sent.length === 0);

  enabled = false;
  now = at(21, 5);
  check("вимкнено — нічого", (await svc.runIfDue()) === null && sent.length === 0);

  enabled = true;
  deliver = false;
  const r0 = await svc.runIfDue();
  check("не доставлено — 0 надіслано", r0?.sent === 0 && sent.length === 1, r0);
  check("ключ знято, щоб повторити", (await prisma.setting.findUnique({ where: { key: "report.daily:" + DAY } })) === null);

  deliver = true;
  now = at(21, 15);
  const r1 = await svc.runIfDue();
  check("повтор доставлено", r1?.sent === 1 && sent.length === 2, r1);
  check("текст містить суму", sent[1]!.includes("<b>2</b> на 3 000 ₴"), sent[1]);

  now = at(22, 0);
  const [a, b] = await Promise.all([svc.runIfDue(), svc.runIfDue()]);
  check("вдруге за день — нічого (і паралельно теж)", a === null && b === null && sent.length === 2);

}

main()
  .catch((e) => {
    fail++;
    console.error(e);
  })
  .finally(async () => {
    await prisma.order.deleteMany({ where: { number: { startsWith: tag } } });
    await prisma.setting.deleteMany({ where: { key: PREV_KEY } });
    await prisma.setting.deleteMany({ where: { key: "report.daily:" + DAY } });
    await prisma.$disconnect();
    console.log(`daily-report-db: ${ok} passed, ${fail} failed`);
    if (fail) process.exit(1);
  });
