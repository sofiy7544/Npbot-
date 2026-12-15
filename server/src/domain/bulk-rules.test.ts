/** npx tsx src/domain/bulk-rules.test.ts */
import { bulkOrderSkip, clientDeleteBlock, bulkSummary } from "./bulk-rules.js";

let passed = 0, failed = 0;
const ok = (n: string, c: boolean) => { if (c) passed++; else { failed++; console.error("✗", n); } };

ok("NEW → CONFIRMED allowed", bulkOrderSkip("NEW", "CONFIRMED") === null);
ok("CONFIRMED → CONFIRMED skipped", bulkOrderSkip("CONFIRMED", "CONFIRMED") === "вже в цьому статусі");
ok("SHIPPED → CONFIRMED skipped", bulkOrderSkip("SHIPPED", "CONFIRMED") !== null);
ok("NEW → CANCELLED allowed", bulkOrderSkip("NEW", "CANCELLED") === null);
ok("CONFIRMED → CANCELLED allowed", bulkOrderSkip("CONFIRMED", "CANCELLED") === null);
ok("SHIPPED → CANCELLED blocked (needs return)", /повернення/.test(bulkOrderSkip("SHIPPED", "CANCELLED") ?? ""));
ok("DELIVERED → CANCELLED blocked", bulkOrderSkip("DELIVERED", "CANCELLED") !== null);
ok("RETURNED → CANCELLED blocked (closed)", bulkOrderSkip("RETURNED", "CANCELLED") === "замовлення вже закрите");
ok("CANCELLED → CANCELLED skipped", bulkOrderSkip("CANCELLED", "CANCELLED") === "вже в цьому статусі");

const empty = { orders: 0, archiveOrders: 0, conversations: 0, shipments: 0 };
ok("empty client deletable", clientDeleteBlock(empty) === null);
ok("client with orders kept", clientDeleteBlock({ ...empty, orders: 1 }) === "є замовлення");
ok("client with archive orders kept", clientDeleteBlock({ ...empty, archiveOrders: 2 }) === "є замовлення");
ok("client with dialog kept", clientDeleteBlock({ ...empty, conversations: 1 }) === "є переписка");
ok("client with shipment kept", clientDeleteBlock({ ...empty, shipments: 1 }) === "є відправлення");

const s = bulkSummary([{ id: "1", ok: true }, { id: "2", ok: false, reason: "a" }, { id: "3", ok: false, reason: "a" }, { id: "4", ok: false }]);
ok("summary counts", s.done === 1 && s.skipped.a === 2 && s.skipped["помилка"] === 1);

console.log(`bulk-rules: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
