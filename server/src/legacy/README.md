# src/legacy — перший бот (до hexagonal-архітектури)

**У продакшені не працює.** Railway запускає `dist/main.js` (`src/main.ts`), а цей шар — лише через
`npm run dev:legacy`, `start-local.sh/.bat` і `ecosystem.config.cjs` (PM2), для запуску бота без Postgres/Redis.

⚠️ Не запускайте його з тим самим `TG_BOT_TOKEN`, що й продакшн: Telegram дозволяє лише один процес
опитування (помилка 409), і робочий бот перестане отримувати повідомлення.

Що тут: `index.ts` (вхід), `handlers.ts`, `format.ts`, `state.ts`, `np-client.ts` + `np-mock.ts`, `logger.ts`, `parser.ts`
і тести парсера `parser*.test.ts` (`npm run test:parser:legacy` — 4 з 10 файлів).

Важливо: `legacy/parser.ts` розійшовся з робочим `infrastructure/parser/parser.ts` — у старому є
`payment-classifier` (оцінка «наложка/передоплата»), розширений словник міст (`cities-ua.ts`) і більше слів для кур'єра.
Переносити це в робочий парсер — окреме рішення (змінить розбір текстових замовлень), потрібні тести на реальних прикладах.

Новий код сюди не додавати й звідси не імпортувати.
