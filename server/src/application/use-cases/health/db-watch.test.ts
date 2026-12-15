/** npx tsx src/application/use-cases/health/db-watch.test.ts */
import { dbWatchStep, dbWatchText, initialDbWatch, FAIL_AFTER } from "./db-watch.js";

let passed = 0, failed = 0;
const ok = (n: string, c: boolean) => { if (c) passed++; else { failed++; console.error("✗", n); } };

let s = initialDbWatch();
let r = dbWatchStep(s, false, 1000, "conn refused"); s = r.state;
ok("one failure is not an alert", r.event === null && FAIL_AFTER === 2);
r = dbWatchStep(s, false, 61_000, "conn refused"); s = r.state;
ok("second failure alerts once", r.event?.kind === "down" && r.event.since === 1000);
let more = 0;
for (let i = 0; i < 30; i++) { r = dbWatchStep(s, false, 61_000 + i * 60_000); s = r.state; if (r.event) more++; }
ok("no repeats while still down", more === 0);
r = dbWatchStep(s, true, 1000 + 10 * 60_000); s = r.state;
ok("recovery reported once with duration", r.event?.kind === "up" && r.event.downMs === 10 * 60_000);
r = dbWatchStep(s, true, 2_000_000);
ok("healthy stays quiet", r.event === null);
s = dbWatchStep(initialDbWatch(), false, 0).state;
r = dbWatchStep(s, true, 5000);
ok("blip that recovered before alert stays quiet", r.event === null && r.state.fails === 0);
ok("down text says orders are not accepted", /НЕ приймаються/.test(dbWatchText({ kind: "down", since: 0, error: "x" })));
ok("up text has minutes", /~10 хв/.test(dbWatchText({ kind: "up", downMs: 600_000 })));

console.log(`db-watch: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
