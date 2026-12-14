/**
 * Порядок міграцій Prisma: папки застосовуються ЗА АЛФАВІТОМ («10_…» іде одразу після «0_init», до «2_…»).
 * Тест перевіряє, що кожна таблиця, яку міграція змінює (ALTER TABLE / UPDATE / INSERT INTO / DELETE FROM /
 * CREATE INDEX … ON), уже створена в тій самій або попередній (за алфавітом) міграції — інакше відновлення
 * бази з нуля (`prisma migrate deploy` на порожній базі) падає. Виняток — запит під захистом
 * `to_regclass('"Table"') IS NOT NULL` (див. 10_stock_flag).
 * Без бази й мережі: npm run test:migrations
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const dir = join(import.meta.dirname, "..", "prisma", "migrations");
const names = readdirSync(dir)
  .filter((n) => statSync(join(dir, n)).isDirectory())
  .sort(); // так само, як Prisma

let passed = 0;
let failed = 0;
const assert = (ok: boolean, msg: string) => {
  if (ok) passed++;
  else {
    failed++;
    console.error(`✗ ${msg}`);
  }
};

const created = new Set<string>();
const strip = (sql: string) => sql.replace(/--[^\n]*/g, "");
for (const name of names) {
  const sql = strip(readFileSync(join(dir, name, "migration.sql"), "utf8"));
  for (const m of sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?"([^"]+)"/g)) created.add(m[1]);
  const guarded = new Set([...sql.matchAll(/to_regclass\('"([^"]+)"'\)/g)].map((m) => m[1]));
  const used = [
    ...sql.matchAll(/(?:ALTER TABLE|UPDATE|INSERT INTO|DELETE FROM)\s+(?:ONLY\s+)?"([^"]+)"/g),
    ...sql.matchAll(/CREATE (?:UNIQUE )?INDEX[^;]*? ON "([^"]+)"/g),
  ].map((m) => m[1]);
  for (const t of new Set(used)) {
    assert(created.has(t) || guarded.has(t), `${name}: таблиця "${t}" ще не створена на цей момент (порядок за алфавітом) і запит без to_regclass`);
  }
}
assert(names[0] === "0_init", "перша міграція має бути 0_init");
assert(created.has("Product") && created.has("Order"), "основні таблиці створюються міграціями");

console.log(`${failed ? "❌" : "✅"} migrations-order: ${passed} passed, ${failed} failed (${names.length} migrations: ${names.join(", ")})`);
if (failed) process.exit(1);
