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
    await prisma.setting.deleteMany({ where: { key: "report.daily:" + DAY } });
    await prisma.$disconnect();
    console.log(`daily-report-db: ${ok} passed, ${fail} failed`);
    if (fail) process.exit(1);
  });
