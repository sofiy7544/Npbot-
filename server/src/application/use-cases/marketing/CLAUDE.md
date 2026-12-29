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

**19.12.2026 (audit):** autopilot off → `publishDue` skips its posts (`slotKey`); turning it off or auto→approve moves its
SCHEDULED posts back to DRAFT (`autopilotChanged`, called by PATCH /marketing/autopilot and detected in `tick` for changes
made elsewhere; approve → new ✅ cards). `POST /marketing/content/stop-all` (owner) = autopilot off + every SCHEDULED post
→ DRAFT. Product cards are redrawn with the CURRENT price right before publishing; headline/subline go through the price
and sale check (`card` in `contentProblems`). The product photo is loaded BEFORE the LLM call; a SKU whose photo failed is
skipped by `pickProduct` for 24 h (in memory) with one admin DM per SKU/day. «Опублікувати»/✅ after an attempt keeps
attempts = 1 and the slot time → `findRecent` runs first (no double post). Pure test:
`npx tsx src/application/use-cases/marketing/content-autopilot.test.ts`.

**22.12.2026 (audit, owner «да, исправь»):** (1) photo tags: a phrase without commas («quencher 40oz cream») is one tag —
`photoMatchesProduct` now also splits tags into words and finds the volume inside a phrase; every owner hint uses
`PHOTO_TAG_HINT` (SKU «q40-cream» or «quencher, 40oz, cream»). (2) No photo repeats: `nextPhoto` = never used first,
then least recently used; `MediaLibrary.photoFreshness` → `pickProduct` puts a product whose next photo went out in
the last 7 days (`PHOTO_REST_MS`) last. (3) Threads does not wait for live photos: when a POST slot has no live photo
and `autopilot.threads` is on, `plan()` creates a text-only Threads post on its own slot `threadsSlotKey(key)`
(`<key>#threads`, no image, no Instagram LLM call); when a photo appears, the main slot is filled with Instagram /
Facebook only. An autopilot Threads-only post is always text-only (`textOnly` in `create`, same in `regenerate`).
(4) `dropDrawnCards()` in `tick`: autopilot posts with a drawn card (DRAFT / SCHEDULED / FAILED, nothing published yet)
→ REJECTED + Telegram buttons removed — `publishOne` would block them anyway. Also: `regenerate` keeps `manager:*`
authorship (before, «Інший варіант» turned a manager post into an "ai" one and the live-photo rule blocked it).

**Live photos only** (20.12.2026, owner: autopilot posts looked like «site screenshots»): `livePhotoOnly` (on in `main.container.ts`). Autopilot (`by "autopilot"`, slot posts in `regenerate`) picks only products that have an autopilot photo in the media library matching the product (`MediaLibrary.skusWithPhoto` / `photoMatchesProduct`); no photo → no post + one admin reminder a day (no LLM call). `publishOne` blocks generated (ai/template) IG/FB posts without `mediaId` (old drawn cards). Manager posts in CRM are unchanged. Photos need model/colour tags, e.g. «quencher 40oz cream».

**26.12.2026 (owner: «не питати дозвіл, лише писати, що закінчились фото»):** «auto» mode never sends ✅ cards or quality DMs —
a flagged text is regenerated (`AUTO_TEXT_TRIES` = 3), then stays a DRAFT in CRM only. An autopilot photo is not repeated within
`PHOTO_REST_DAYS` = 14 (hard rule, replaces the 7-day «last in the queue»); no fresh photo → slot skipped + «Закінчились фото…» to
admins once a day (`remindLivePhotos`). Failed-publish DMs stay.

**26.12.2026 (owner: «видаляй після закінчення дня все»):** every ✅-request message is remembered in Setting `content.tg_cleanup`
and deleted from Telegram on the first tick after its Kyiv day ends (`cleanupApprovals`), answered or not. Posts stay in CRM; other bot
messages are never touched. Telegram lets a bot delete only messages younger than 48 h.

**28.12.2026 (owner: «щоб усі фото лягли акуратно»):** an autopilot slot picks product + photo together (`ContentService.pickLayout` →
pure `domain/feed-layout.ts`): near-identical shots far apart in the Instagram grid, no same colour next to / above each other, a scene's
only photo is kept for the feed. These are preferences (never a reason to skip); the 14-day photo rest stays hard. Optional photo tags in
CRM → Медіа: «сцена:крісло» (one shoot / look-alikes), «лише сторіс», «кадр:верх|центр|низ» (which part of a tall photo stays in a 4:5 post).
Test: `npx tsx src/domain/feed-layout.test.ts`.

**28.12.2026 (owner: hooks in design and texts, «Да, делай»):** AI posts on a live photo now carry a phrase + price: every STORY, every third
feed POST (`domain/photo-text.ts` `wantsText`, neighbours by slot time). Drawn by `photoTextCard` (DejaVu Sans Condensed from the Docker image;
phrase goes on top of a story only when there is no skin tone there, else at the bottom). Photo tags: «текст:верх|низ|ні». The file name keeps the look:
`t-story-…` / `t-post-…` = with text, `c-…` = clean (no DB column) — `ensureImage` redraws `t-` files with the current price before publishing.
Posts with the owner's own text stay clean. Captions: first line = situation/question, never the product name (`nameInsteadOfHook`); clock and hour
promises ≤ the model's hours (`timeClaimProblem`). The generator gets the photo's «сцена:» tag and today's date. To preview with the server font on a Mac:
`PANGOCAIRO_BACKEND=fontconfig` + a `FONTCONFIG_FILE` that lists the DejaVu folder. Test: `npx tsx src/domain/photo-text.test.ts`.

**29.12.2026 (owner: «на автопілот… на кожен день завдання»):** `DailyTasksService` + pure `domain/daily-tasks.ts`, setting `autopilot.tasks`
(default ON, checkbox in the autopilot form). (1) Once a day from 11:00 Kyiv — a list to admin DMs: hashtags to open, 3 ready comments with a
copy button (same text not sooner than 10 days), Threads searches; key `tasks.day:<day>`, removed from the chat at 21:00. (2) Every 20 min, 9–21:
`comments_count` of OUR Instagram posts (needs only `instagram_basic`, webhooks not required) → DM at once; state in `tasks.ig_comments`; the count
includes our own replies, so «✅ Відповів» re-reads it. The server NEVER likes or comments on other people's Instagram posts: there is no official
API, and browser bots get accounts blocked. When Threads search really returns other people's posts and `threadsObs.mode` = auto, the list drops
the Threads part. The «Новий коментар в Instagram» message carries ready replies as copy buttons (`IG_REPLIES`: each one invites to the
profile / Direct; links are not clickable in Instagram comments). Bot buttons `dt_ok|dt_skip|igc_ok` — admins in DM only. Test: `npx tsx src/application/use-cases/marketing/daily-tasks.test.ts`.
