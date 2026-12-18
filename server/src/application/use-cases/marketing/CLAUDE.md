# Content autopilot and ads

Threads specifics → `../threads/CLAUDE.md`.

## Notes (moved from the root CLAUDE.md, 18.12.2026)

**Autopilot quality gate** (`domain/content-quality.ts`, migration `9z_content_quality`): `ContentService.publishOne` checks every
post right before it goes out — product still sellable (AI posts), empty/stub/AI-refusal text, Ukrainian (AI texts), prices in the
text = `Product.price`/old price/200/20, Threads ≤ 500 (no silent clipping anywhere), near-duplicate of Threads posts from 30 days.
A failed check = FAILED at once + admin DM (`deps.alert`); in «auto» mode a flagged draft is NOT queued. Retries (attempts > 0) first
look for the post on Instagram / Facebook / Threads (`findRecent`) and never publish blind if that lookup fails; posts stuck in
PUBLISHING > 15 min go back as retries. After success every channel is re-read (`verify*`) → `checkNote` ("ok" or the mismatch) + DM.
Autopilot photos come only from media tagged with this exact product (`photoMatchesProduct`); production refuses a card without the
product photo (`requireProductPhoto`). Threads posts: `threadsFormat` — 4 useful (tip/question/story/compare/fact, text only, no price
or links) per 1 «sell» (`nextThreadsFormat`). «⛔ Зупинити все» also turns off `autopilot.threads` and removes Threads from the queue.
Test: `npm run test:content`.
