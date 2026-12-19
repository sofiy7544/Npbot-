/**
 * Social Browser — правила, база (лише локальна тестова БД!) і справжній Chrome (headless, тимчасова тека).
 *   - статуси: AUTHENTICATED лише з підтвердженим ніком; сесія без ніка → LIMITED; вихід після входу → SESSION_EXPIRED;
 *   - адреси: лише https і офіційні домени платформи;
 *   - пара помічника: токен лише раз, у базі хеш, відкликаний → 401;
 *   - команда забирається рівно раз двома помічниками одночасно; акаунт прив'язується до першого;
 *     чужий помічник не бачить і не звітує по чужих акаунтах;
 *   - повний цикл з реальним Chrome: відкрити Instagram → LOGIN_REQUIRED, перевірити, закрити, видалити профіль (тека зникла),
 *     два акаунти — дві окремі теки профілю.
 * Запуск: DATABASE_URL=… npx tsx scripts/social-browser-db.ts   (SKIP_CHROME=1 — без браузера)
 */
import "./_guard-test-db.js"; // має бути першим: тести з базою — лише на локальній тестовій БД (аудит 19.12.2026)
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { SocialBrowserService, SocialBrowserError, hashToken } from "../src/application/use-cases/social/SocialBrowserService.js";
import { allowedUrl, detectState, normalizeUsername, shortcutUrl } from "../src/domain/social-browser.js";
import { HelperRunner, type CrmClient } from "../src/helper/runner.js";
import { profileDir } from "../src/helper/store.js";

let passed = 0, failed = 0;
const check = (name: string, cond: boolean, extra?: unknown) => {
  if (cond) { passed++; console.log("✅", name); } else { failed++; console.error("❌", name, JSON.stringify(extra ?? "", (_k, v) => (typeof v === "bigint" ? String(v) : v)).slice(0, 400)); }
};
const rejects = async (p: Promise<unknown>, status: number) => { try { await p; return false; } catch (e) { return e instanceof SocialBrowserError && e.status === status; } };

function pure() {
  const p = (x: Partial<Parameters<typeof detectState>[0]>) => detectState({ platform: "INSTAGRAM", url: "https://www.instagram.com/", hasSession: true, ownProfileLink: true, loginVisible: false, ...x });
  check("сесія + свій профіль на сторінці → AUTHENTICATED", p({}).status === "AUTHENTICATED");
  check("сесія, але профілю не видно → LIMITED (не «підключено»)", p({ ownProfileLink: false }).status === "LIMITED");
  check("сесія без ніка акаунта → LIMITED", p({ ownProfileLink: null }).status === "LIMITED");
  check("сторінка входу → LOGIN_REQUIRED", p({ url: "https://www.instagram.com/accounts/login/", hasSession: false }).status === "LOGIN_REQUIRED");
  check("вихід після підтвердженого входу → SESSION_EXPIRED", detectState({ platform: "INSTAGRAM", url: "https://www.instagram.com/", hasSession: false, ownProfileLink: false, loginVisible: true }, true).status === "SESSION_EXPIRED");
  check("challenge / checkpoint → VERIFICATION_REQUIRED", p({ url: "https://www.instagram.com/challenge/abc/" }).status === "VERIFICATION_REQUIRED" && detectState({ platform: "FACEBOOK", url: "https://www.facebook.com/checkpoint/1", hasSession: true, ownProfileLink: null, loginVisible: false }).status === "VERIFICATION_REQUIRED");
  check("мережа → ERROR", p({ loadError: "timeout" }).status === "ERROR");
  check("адреси: лише https і офіційний домен", !!allowedUrl("INSTAGRAM", "https://www.instagram.com/p/x/") && !allowedUrl("INSTAGRAM", "http://www.instagram.com/") && !allowedUrl("INSTAGRAM", "https://instagram.com.evil.io/") && !allowedUrl("THREADS", "https://www.instagram.com/") && !!allowedUrl("FACEBOOK", "https://www.messenger.com/t/1") && !allowedUrl("FACEBOOK", "https://user:pw@www.facebook.com/"));
  check("нік: @, посилання, регістр", normalizeUsername("INSTAGRAM", "https://www.instagram.com/Stan.Smay/") === "stan.smay" && normalizeUsername("INSTAGRAM", "") === null && normalizeUsername("FACEBOOK", "") === "");
  check("швидкі переходи", shortcutUrl("INSTAGRAM", "direct", "x") === "https://www.instagram.com/direct/inbox/" && shortcutUrl("THREADS", "profile", "stan") === "https://www.threads.com/@stan" && shortcutUrl("INSTAGRAM", "profile", "") === null);
  let bad = false; try { profileDir("../../etc"); } catch { bad = true; }
  check("шлях профілю: лише uuid (не вийти за межі теки)", bad);
}

async function db() {
  if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")) { console.log("social-browser-db: базу пропущено (потрібна локальна тестова)"); return; }
  const prisma = new PrismaClient();
  const svc = new SocialBrowserService({ prisma });
  const tag = "sbt" + Date.now().toString(36);
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "sb-helper-"));
  const helperIds: bigint[] = [];
  try {
    const h1 = await svc.pairHelper("Mac " + tag, "owner");
    const h2 = await svc.pairHelper("Mac2 " + tag, "owner");
    helperIds.push(BigInt(h1.id), BigInt(h2.id));
    const row = await prisma.socialHelper.findUniqueOrThrow({ where: { id: BigInt(h1.id) } });
    check("токен помічника: у базі лише хеш", row.tokenHash === hashToken(h1.token) && !JSON.stringify(row, (_k, v) => (typeof v === "bigint" ? String(v) : v)).includes(h1.token));
    const a = await svc.create({ platform: "INSTAGRAM", label: "Магазин", username: "@" + tag + ".ig" }, "owner");
    check("акаунт: нік нормалізовано, статус NOT_CONNECTED", a.username === tag + ".ig" && a.status === "NOT_CONNECTED");
    check("той самий акаунт двічі — відмова", await rejects(svc.create({ platform: "INSTAGRAM", label: "x", username: tag + ".ig" }, "owner"), 409));
    check("Instagram без ніка — відмова (вхід не підтвердити)", await rejects(svc.create({ platform: "INSTAGRAM", label: "x" }, "owner"), 400));
    check("чужий домен у «Відкрити» — відмова", await rejects(svc.command(BigInt(a.id), "open", { url: "https://evil.example/" }, "m"), 400));

    const c1 = await svc.command(BigInt(a.id), "open", { shortcut: "direct" }, "manager:a");
    const c1b = await svc.command(BigInt(a.id), "open", { shortcut: "direct" }, "manager:a");
    check("подвійне натискання — одна команда", c1.commandId === c1b.commandId);
    const auth1 = await svc.authHelper(h1.token), auth2 = await svc.authHelper(h2.token);
    const [p1, p2] = await Promise.all([svc.poll(auth1.id), svc.poll(auth2.id)]);
    check("команду забрав рівно один помічник", [p1, p2].filter(Boolean).length === 1, { p1, p2 });
    const winner = p1 ? auth1.id : auth2.id, loser = p1 ? auth2.id : auth1.id;
    const bound = await prisma.socialAccount.findUniqueOrThrow({ where: { id: BigInt(a.id) } });
    check("акаунт прив'язано до того, хто забрав", bound.helperId === winner);
    check("адреса команди — Direct", (p1 ?? p2)!.url === "https://www.instagram.com/direct/inbox/");
    check("чужий помічник не може звітувати по команді", await rejects(svc.report(loser, BigInt((p1 ?? p2)!.id), { ok: true, status: "AUTHENTICATED" }), 404));
    await svc.report(winner, BigInt((p1 ?? p2)!.id), { ok: true, status: "LOGIN_REQUIRED", note: "увійдіть", browserOpen: true });
    const dup = await svc.report(winner, BigInt((p1 ?? p2)!.id), { ok: true, status: "AUTHENTICATED" });
    const s1 = await prisma.socialAccount.findUniqueOrThrow({ where: { id: BigInt(a.id) } });
    check("звіт записано, повторний звіт ігнорується", dup.duplicate === true && s1.status === "LOGIN_REQUIRED" && s1.browserOpen);
    await svc.command(BigInt(a.id), "check", {}, "m");
    check("наступна команда акаунта йде лише його помічнику", (await svc.poll(loser)) === null && (await svc.poll(winner))?.kind === "check");
    check("чужий помічник не змінює чужий акаунт", await rejects(svc.observe(loser, BigInt(a.id), { ok: true, status: "AUTHENTICATED" }), 404));
    check("невідомий статус від помічника ігнорується", await (async () => { await svc.observe(winner, BigInt(a.id), { ok: true, status: "HACKED" }); return (await prisma.socialAccount.findUniqueOrThrow({ where: { id: BigInt(a.id) } })).status === "LOGIN_REQUIRED"; })());
    check("аватар лише https", await (async () => { await svc.observe(winner, BigInt(a.id), { ok: true, avatarUrl: "javascript:alert(1)" }); return (await prisma.socialAccount.findUniqueOrThrow({ where: { id: BigInt(a.id) } })).avatarUrl === null; })());

    await svc.saveLink(BigInt(a.id), { url: "https://www.instagram.com/p/ABC/", note: "питання про ціну" }, "manager:a");
    check("посилання на чужий сайт не зберігається", await rejects(svc.saveLink(BigInt(a.id), { url: "https://evil.example/p" }, "m"), 400));
    const g = await svc.get(BigInt(a.id));
    check("журнал: створено, команди, статус, посилання", ["created", "command", "status", "link", "helper"].every((k) => g.events.some((e) => e.kind === k)) && g.links.length === 1, g.events.map((e) => e.kind));

    await svc.disconnect(BigInt(a.id), "manager:a");
    check("після «Відключити» перевірка недоступна, «Відкрити» — доступне", await rejects(svc.command(BigInt(a.id), "check", {}, "m"), 409) && !!(await svc.command(BigInt(a.id), "open", {}, "m")).commandId);

    // Відкликаний помічник
    await svc.revokeHelper(loser, "owner");
    check("відкликаний помічник → 401", await rejects(svc.authHelper(loser === auth1.id ? h1.token : h2.token), 401));

    // ── Повний цикл зі справжнім Chrome ──
    if (process.env.SKIP_CHROME === "1") { console.log("Chrome пропущено (SKIP_CHROME=1)"); return; }
    const token = winner === auth1.id ? h1.token : h2.token;
    // Клієнт помічника, що викликає той самий сервіс (замість HTTP), — перевіряємо логіку помічника + реальний браузер.
    const crm = {
      async call(method: string, p: string, body?: Record<string, unknown>) {
        const h = await svc.authHelper(token);
        if (p === "/commands/next") return { ok: true, command: await svc.poll(h.id) };
        let m = /^\/commands\/(\d+)\/result$/.exec(p);
        if (m) return { ok: true, ...(await svc.report(h.id, BigInt(m[1]!), body as never)) };
        m = /^\/accounts\/(\d+)\/state$/.exec(p);
        if (m) { await svc.observe(h.id, BigInt(m[1]!), body as never); return { ok: true }; }
        throw new Error("unexpected " + method + " " + p);
      },
    } as unknown as CrmClient;
    const runner = new HelperRunner(crm, { home, headless: true, log: () => undefined });
    await prisma.socialCommand.updateMany({ where: { accountId: BigInt(a.id), status: { in: ["queued", "taken"] } }, data: { status: "expired" } });
    await svc.command(BigInt(a.id), "open", {}, "manager:a");
    await runner.tick();
    const r1 = await prisma.socialAccount.findUniqueOrThrow({ where: { id: BigInt(a.id) } });
    check("Chrome: Instagram відкрито, вхід не виконано → LOGIN_REQUIRED, вікно відкрите", r1.status === "LOGIN_REQUIRED" && r1.browserOpen, { status: r1.status, note: r1.statusNote, err: r1.lastError });
    const dir = profileDir(r1.profileKey, home);
    check("Chrome: профіль акаунта створено в окремій теці", await fs.stat(dir).then(() => true, () => false));

    const b = await svc.create({ platform: "THREADS", label: "Threads", username: tag + ".th" }, "owner");
    await svc.command(BigInt(b.id), "open", {}, "manager:a");
    await runner.tick();
    const rb = await prisma.socialAccount.findUniqueOrThrow({ where: { id: BigInt(b.id) } });
    check("Chrome: другий акаунт — інша тека профілю, обидва вікна окремі", rb.profileKey !== r1.profileKey && runner.browser.openIds().length === 2 && (await fs.stat(profileDir(rb.profileKey, home)).then(() => true, () => false)));

    await svc.command(BigInt(a.id), "check", {}, "m");
    await runner.tick();
    check("Chrome: перевірка відкритого вікна — без помилки", (await prisma.socialAccount.findUniqueOrThrow({ where: { id: BigInt(a.id) } })).lastError === null);

    await svc.command(BigInt(b.id), "close", {}, "m");
    await runner.tick();
    check("Chrome: «Закрити» закриває лише вікно цього акаунта", !runner.browser.isOpen(b.id) && runner.browser.isOpen(a.id) && !(await prisma.socialAccount.findUniqueOrThrow({ where: { id: BigInt(b.id) } })).browserOpen);

    const del = await svc.remove(BigInt(a.id), "owner");
    await runner.tick();
    const gone = await prisma.socialAccount.findUniqueOrThrow({ where: { id: BigInt(a.id) } });
    check("Chrome: видалення — спершу помічник стирає профіль, потім акаунт зникає", del.pending && !!gone.deletedAt && !(await fs.stat(dir).then(() => true, () => false)) && (await fs.stat(profileDir(rb.profileKey, home)).then(() => true, () => false)));
    await runner.browser.closeAll();
  } finally {
    const accs = await prisma.socialAccount.findMany({ where: { OR: [{ username: { startsWith: tag } }, { label: { contains: tag } }] }, select: { id: true } });
    const ids = accs.map((x) => x.id);
    await prisma.socialAccountEvent.deleteMany({ where: { accountId: { in: ids } } });
    await prisma.socialCommand.deleteMany({ where: { accountId: { in: ids } } });
    await prisma.socialAccount.deleteMany({ where: { id: { in: ids } } });
    await prisma.socialHelper.deleteMany({ where: { id: { in: helperIds } } });
    await fs.rm(home, { recursive: true, force: true });
    await prisma.$disconnect();
  }
}

pure();
db()
  .then(() => { console.log(`\n${failed ? "❌" : "✅"} social-browser: ${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })
  .catch((e) => { console.error(e); process.exit(1); });
