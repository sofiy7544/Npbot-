/**
 * Назви для покупця у Telegram-магазині (Mini App) — такі самі, як на сайті (docs/app.js: COLORS і short аксесуарів).
 * У CRM кольори записані англійською (Ash, Peri): у замовлення й на склад іде назва CRM, перекладається лише показ.
 * Збіг із сайтом перевіряє product-labels.test.ts.
 */
const COLOR_UK: Record<string, string> = {
  cream: "Ваніль", black: "Чорний", rose: "Рожевий кварц", ash: "Попелястий", frost: "Іній", lilac: "Бузковий",
  peri: "Перивінкл", peach: "Персиковий", daffodil: "Нарцис", spring: "Весняна зелень", purple: "Пурпуровий",
  blossom: "Квітковий", cashmere: "Кашемір", chili: "Чилі", mocha: "Мокко", orange: "Помаранчевий", orchid: "Орхідея",
  pine: "Сосна", seaglass: "Морське скло", spiral: "Спіраль", juniper: "Ялівець", pink: "Рожевий", chantilly: "Шантильї",
  ice: "Зимовий лід", blue: "Блакитний", coral: "Корал", mist: "Серпанок", stone: "Камінь", clear: "Прозора",
  milky: "Молочна", white: "Біла", neutral: "Нейтральні", green: "Зелені", gold: "Золото", pomegranate: "Гранат", celadon: "Селадон",
};

/** «Ash» → «Попелястий»; null — українською не знаємо. */
export const colorUk = (color: string): string | null => COLOR_UK[color.trim().toLowerCase()] ?? null;

/** «Ash» → «Попелястий (Ash)», як на сайті. Невідомий колір лишається, як у CRM. */
export function colorLabel(color: string): string {
  const uk = colorUk(color);
  return uk ? `${uk} (${color.trim()})` : color;
}

/** Початкова назва аксесуара в CRM → назва на сайті. Якщо власник перейменує товар у CRM, показуємо його назву. */
const ACCESSORY_TITLE: Record<string, string> = {
  "BootStraw — захист трубочки": "Чохол на дно + накладка",
  "Carryall — сумка-тримач": "Сумка Carry-All 30oz",
  "Змінна кришка": "Кришка FlowState 14oz",
  "Прикраса-підвіс (gift)": "Прикраса міні-Quencher",
  "Набір трубочок": "Запасні трубочки",
};

export function titleLabel(title: string): string {
  return ACCESSORY_TITLE[title] ?? title;
}
