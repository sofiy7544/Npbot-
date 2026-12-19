/**
 * Запобіжник тестової бази (scripts/_guard-test-db.ts) — без бази й мережі. Запуск: npx tsx scripts/_guard-test-db.test.ts
 * Адреси вигадані.
 */
import assert from "node:assert/strict";

// Сам модуль при імпорті перевіряє поточний DATABASE_URL — тут дозволяємо, бо перевіряємо лише чисту функцію.
process.env.ALLOW_TEST_DB = "1";
const { testDbRefusal } = await import("./_guard-test-db.js");

const ok = (url: string) => assert.equal(testDbRefusal(url, undefined), null, url);
const no = (url: string) => assert.notEqual(testDbRefusal(url, undefined), null, url);

ok("");
ok("postgresql://u:p@localhost:5432/test");
ok("postgresql://u:p@127.0.0.1:5432/test");
ok("postgresql://u:p@[::1]:5432/test");
ok("postgresql:///test?host=/tmp");
ok("postgresql://u:p@/test?host=/var/run/postgresql");
ok("postgres://u:p@db.local:5432/test");
ok("postgresql://u:p@localhost:5432/test?schema=public");

no("postgresql://u:p@postgres.railway.internal:5432/railway");
no("postgresql://u:p@example.proxy.rlwy.net:12345/railway");
no("postgresql://localhost:p@db.example.com:5432/x"); // «localhost» у логіні — не обманює
no("postgresql://u:p@localhost:5432/x?host=db.example.com");
no("postgresql://u:p@10.0.0.5:5432/x");
no("not a url");

// Пароль у пояснення не потрапляє.
assert.ok(!String(testDbRefusal("postgresql://u:SECRETPW@db.example.com:5432/x", undefined)).includes("SECRETPW"));
// Свідомий дозвіл.
assert.equal(testDbRefusal("postgresql://u:p@db.example.com:5432/x", "1"), null);
assert.notEqual(testDbRefusal("postgresql://u:p@db.example.com:5432/x", "true"), null);

console.log("✅ _guard-test-db: усі перевірки пройдено");
