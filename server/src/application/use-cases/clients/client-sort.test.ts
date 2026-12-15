/**
 * Редизайн, крок 5: сортування таблиці клієнтів.
 *   npx tsx src/application/use-cases/clients/client-sort.test.ts
 */
import { CLIENT_SORTS, clientOrderBy } from "./ClientService.js";

let passed = 0, failed = 0;
function ok(name: string, cond: boolean, info?: unknown) {
  if (cond) passed++; else { failed++; console.error(`✗ ${name}`, info ?? ""); }
}
const j = (v: unknown) => JSON.stringify(v);

ok("default = recent contact first", j(clientOrderBy()) === j(clientOrderBy("recent")));
ok("recent keeps nulls last", j(clientOrderBy("recent")[0]) === j({ lastContactAt: { sort: "desc", nulls: "last" } }));
ok("spent desc", j(clientOrderBy("spent")[0]) === j({ totalSpent: "desc" }));
ok("name asc, nulls last", j(clientOrderBy("name")[0]) === j({ fullName: { sort: "asc", nulls: "last" } }));
ok("lastOrder nulls last", j(clientOrderBy("lastOrder")[0]) === j({ lastOrderAt: { sort: "desc", nulls: "last" } }));
// Стабільні сторінки: id — завжди останній ключ, інакше «Показати ще» може повторити або пропустити клієнта.
for (const s of CLIENT_SORTS) ok(`${s}: id is the final tie-breaker`, j(clientOrderBy(s).at(-1)) === j({ id: "desc" }));

console.log(`client-sort: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
