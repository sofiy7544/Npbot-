/**
 * Аудит 19.12.2026: позначки для не-текстових повідомлень клієнта + 24-годинна межа старих чернеток ТТН.
 * Без бази й мережі. Запуск: LOG_LEVEL=fatal npx tsx src/presentation/bot/non-text.test.ts
 */
import assert from "node:assert/strict";
import { NON_TEXT_FILTERS, nonTextPlaceholder } from "./handlers.js";
import { DRAFT_MAX_AGE_MS, DRAFT_TOO_OLD_TEXT, draftTooOld } from "../../application/use-cases/CreateTtnUseCase.js";
import { detectHandoff, isReceiptAttachment } from "../../domain/sales-playbook.js";

const p = (m: Parameters<typeof nonTextPlaceholder>[0]) => nonTextPlaceholder(m);

assert.deepEqual(p({ voice: {} }), { kind: "voice", text: "[голосове повідомлення — бот не може його прослухати]" });
assert.equal(p({ video_note: {} })?.kind, "video_note");
assert.match(p({ video_note: {} })!.text, /^\[відеоповідомлення/);
assert.equal(p({ video: {}, caption: " рожевий є? " })?.text, "[відео — бот не може його переглянути]\nрожевий є?");
assert.equal(p({ audio: {} })?.kind, "audio");
assert.equal(p({ sticker: { emoji: "👍" } })?.text, "[стікер 👍]");
assert.equal(p({ sticker: {} })?.text, "[стікер]");
assert.equal(p({ location: {} })?.text, "[геолокація]");
// GIF у Telegram має і animation, і document (а іноді й video) — це анімація, не файл/чек.
assert.equal(p({ animation: {}, video: {} })?.kind, "animation");
assert.equal(p({ animation: {} })?.text, "[GIF-анімація]");
assert.equal(p({}), null);

// Жодна позначка не вважається чеком оплати (чеки — лише фото / файл / PDF).
for (const m of [{ voice: {} }, { video_note: {} }, { video: {} }, { audio: {} }, { sticker: {} }, { animation: {} }, { location: {} }]) {
  const r = p(m)!;
  assert.equal(isReceiptAttachment({ attachments: [r.kind], hasAttachments: true }), false, r.kind);
}
// Фото й документи сюди не входять — їх обробляє окремий обробник чеків.
assert.ok(!NON_TEXT_FILTERS.some((f) => f === ("message:photo" as string) || f === ("message:document" as string) || f === ("message:text" as string)));

// Стара чернетка ТТН.
const now = new Date("2026-12-19T12:00:00Z");
assert.equal(draftTooOld(new Date(now.getTime() - DRAFT_MAX_AGE_MS + 60_000), now), false);
assert.equal(draftTooOld(new Date(now.getTime() - DRAFT_MAX_AGE_MS - 60_000), now), true);
assert.equal(draftTooOld(new Date(now.getTime() - 10 * 60_000), now), false);
assert.equal(DRAFT_TOO_OLD_TEXT, "Чернетка застаріла — надішліть замовлення ще раз");

// Голосове / відео → одразу менеджер (і коли перед ним були інші повідомлення клієнта); стікер — ні.
assert.equal(detectHandoff(p({ voice: {} })!.text)?.reason, "other");
assert.equal(detectHandoff("Добрий день\n" + p({ video_note: {} })!.text)?.reason, "other");
assert.equal(detectHandoff(p({ sticker: { emoji: "👍" } })!.text), null);

console.log("✅ non-text: усі перевірки пройдено");
