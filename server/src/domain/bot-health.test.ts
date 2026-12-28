/** npx tsx src/domain/bot-health.test.ts */
import assert from "node:assert/strict";
import { BOT_SILENT_MS, botOutage } from "./bot-health.js";

const now = Date.parse("2026-12-28T12:40:00Z");
const ago = (ms: number) => new Date(now - ms).toISOString();

assert.equal(botOutage({ wanted: true, silentSince: null }, now), null, "зв'язок є");
assert.equal(botOutage({ wanted: false, silentSince: ago(BOT_SILENT_MS * 10) }, now), null, "бота вимкнено — це не збій");
assert.equal(botOutage({ wanted: true, silentSince: ago(BOT_SILENT_MS - 1) }, now), null, "коротка пауза — викладка, а не збій");
assert.deepEqual(botOutage({ wanted: true, silentSince: ago(BOT_SILENT_MS) }, now), { since: ago(BOT_SILENT_MS), minutes: 3 });
assert.equal(botOutage({ wanted: true, silentSince: "2026-12-28T03:58:00Z" }, now)?.minutes, 522);
assert.equal(botOutage({ wanted: true, silentSince: "не дата" }, now), null);
console.log("bot-health: ok");
