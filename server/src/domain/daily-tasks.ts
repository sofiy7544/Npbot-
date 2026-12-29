/**
 * «Завдання дня» — чисті правила (без бази й мережі).
 *
 * Офіційного способу лайкати й коментувати ЧУЖІ пости в Instagram немає, а за ботів акаунт блокують.
 * Тому сервер раз на день (вдень) готує короткий список: де знайти живі пости і що написати, — а натискає людина.
 * Окремо: нові коментарі під НАШИМИ постами Instagram помічаємо за лічильником comments_count (вебхуки Meta ще не приходять).
 */
import { dayNumber, kyivDate, kyivHour } from "../shared/kyiv-time.js";

/** Список надсилаємо з 11:00; після 20:00 уже ні (пропущений день не наздоганяємо вночі). */
export const TASKS_HOUR_FROM = 11;
export const TASKS_HOUR_TO = 20;
/** О 21:00 повідомлення зі списком прибираємо з чату — щоб не накопичувались. */
export const TASKS_CLEAN_HOUR = 21;
/** Коментарі під нашими постами перевіряємо й сповіщаємо лише вдень. */
export const COMMENTS_HOUR_FROM = 9;
export const COMMENTS_HOUR_TO = 21;
/** Перший запуск: нагадуємо про коментарі лише під постами за останні стільки днів. */
export const FIRST_LOOK_DAYS = 14;

export const LIKES_PER_DAY = 10;
export const COMMENTS_PER_DAY = 3;

export const tasksKey = (day: string) => `tasks.day:${day}`;

/** День, за який пора надіслати список, або null. */
export function tasksDue(now: Date): string | null {
  const h = kyivHour(now);
  return h >= TASKS_HOUR_FROM && h < TASKS_HOUR_TO ? kyivDate(now) : null;
}

export function commentsWindow(now: Date): boolean {
  const h = kyivHour(now);
  return h >= COMMENTS_HOUR_FROM && h < COMMENTS_HOUR_TO;
}

export type Scene = { id: string; label: string; tags: string[]; texts: string[] };

/** Живі питання до фото: без товару, цін, посилань і «пишіть у Direct» (перевіряє marketing/daily-tasks.test.ts). */
export const SCENES: Scene[] = [
  {
    id: "coffee",
    label: "під кавою",
    tags: ["кавазсобою", "ранковакава", "кавомани"],
    texts: [
      "Це той кадр, після якого хочеться встати й зварити каву ☕ Який у вас сьогодні варіант: з молоком чи без?",
      "Дуже затишно вийшло! А кава тут для бадьорості чи просто для настрою?",
      "Ранок явно вдався 🙂 Це щоденний ритуал чи сьогодні особливий випадок?",
      "Аж запах крізь екран відчувається. Підкажіть, що за напій?",
      "Гарне світло на фото! Ви каву берете з дому чи по дорозі?",
    ],
  },
  {
    id: "gift",
    label: "під подарунком",
    tags: ["подарунокподрузі", "ідеяподарунка", "пакуванняподарунків"],
    texts: [
      "Як гарно зібрано! Довго підбирали чи одразу знали, що саме подарувати?",
      "Дуже тепло виглядає 🎁 Цікаво, чи вдалося втримати сюрприз до кінця?",
      "Люблю, коли в подарунку видно, що думали про людину. Що тут ваше улюблене?",
      "Оце увага до дрібниць! Пакували самі?",
      "Гарна ідея 🙂 А для кого збирали?",
    ],
  },
  {
    id: "sport",
    label: "під тренуванням",
    tags: ["тренування", "фітнесукраїна", "ранковапробіжка"],
    texts: [
      "Повага за регулярність 💪 Що найбільше допомагає не пропускати?",
      "Сильно! Вам легше тренуватися зранку чи ввечері?",
      "Оце настрій! Скільки вже тримаєте такий темп?",
      "Гарна робота 👏 А що у вас завжди з собою на тренуванні?",
      "Прямо мотивує зібратися. З чого радите почати після перерви?",
    ],
  },
  {
    id: "desk",
    label: "під робочим столом",
    tags: ["робочемісце", "роботавдома", "офіснебудні"],
    texts: [
      "Дуже охайне робоче місце! Порядок тримається весь день чи до обіду? 🙂",
      "Гарно все продумано. Без якої дрібниці на столі вже не можете працювати?",
      "Тут точно хочеться працювати. Це дім чи офіс?",
      "Затишно й нічого зайвого 👌 Довго збирали такий куточок?",
      "Класне світло! Вам краще працюється в тиші чи з музикою?",
    ],
  },
  {
    id: "travel",
    label: "під подорожжю",
    tags: ["подорожіукраїною", "автоподорож", "вихіднізагородом"],
    texts: [
      "Яка краса! Підкажіть, де це?",
      "Оце маршрут! Скільки часу зайняла дорога?",
      "Гарний день вийшов 🙂 Що обов'язково берете з собою в дорогу?",
      "Аж захотілося кудись поїхати. Порадите це місце на вихідні?",
      "Дуже атмосферно! Їхали з планом чи куди очі дивляться?",
    ],
  },
  {
    id: "home",
    label: "під домашнім затишком",
    tags: ["домашнійзатишок", "затишнийдім", "вечірвдома"],
    texts: [
      "Скільки затишку в одному кадрі ✨ Що створює його найбільше?",
      "Дуже тепла картинка. Це ваш улюблений куточок удома?",
      "Саме так і має виглядати вечір після довгого дня 🙂 Чай чи какао?",
      "Гарно поєднали кольори! Самі добирали?",
      "Хочеться загорнутися в плед і нікуди не йти. Що у вас сьогодні в планах?",
    ],
  },
];

/**
 * Готові відповіді під НАШИМИ постами Instagram (текст коментаря Meta нам поки не віддає — людина обирає за змістом).
 * Кожна ще й запрошує: посилання в коментарях Instagram не натискаються, тому кличемо в профіль і Direct.
 */
export const IG_REPLIES: { label: string; text: string }[] = [
  { label: "питають ціну", text: "Дякуємо за інтерес! 🤍 Ціни й усі кольори — за посиланням у профілі. А що є в наявності сьогодні, підкажемо в Direct." },
  { label: "хвалять", text: "Дякуємо, дуже приємно! 🤍 У профілі показуємо й інші кольори. Який би ви обрали собі?" },
  { label: "де магазин", text: "Ми працюємо онлайн, фізичного магазину немає. Відправляємо з Одеси Новою Поштою за 1–2 дні. Усі моделі — за посиланням у профілі 🤍" },
];

/** Пошук у Threads: одне-два слова (довші запити видають випадкове). */
export const THREADS_QUERIES = ["термочашка", "що подарувати", "термокружка", "подарунок мамі", "термокухоль", "подарунок подрузі", "кава з собою", "подарунок колезі"];

export type DayPlan = {
  day: string;
  threads: { label: string; url: string }[];
  instagram: { label: string; url: string }[];
  comments: { label: string; text: string }[];
};

const at = <T>(list: readonly T[], i: number): T => list[((i % list.length) + list.length) % list.length]!;

/** План на день: щодня 3 інші теми, той самий текст — не раніше ніж за 10 днів. */
export function planDay(day: string): DayPlan {
  const n = dayNumber(day);
  const turn = Math.floor(n / 2);
  const half = SCENES.length / 2;
  const scenes = Array.from({ length: half }, (_, i) => SCENES[(((n % 2) + 2) % 2) * half + i]!);
  return {
    day,
    threads: [0, 1].map((i) => {
      const q = at(THREADS_QUERIES, n * 2 + i);
      return { label: q, url: `https://www.threads.com/search?q=${encodeURIComponent(q)}&serp_type=default` };
    }),
    instagram: scenes.map((s) => {
      const tag = at(s.tags, turn);
      return { label: `#${tag}`, url: `https://www.instagram.com/explore/tags/${encodeURIComponent(tag)}/` };
    }),
    comments: scenes.map((s) => ({ label: s.label, text: at(s.texts, turn) })),
  };
}

// ── Нові коментарі під нашими постами Instagram ─────────────

export type IgMedia = { id: string; url: string; caption: string; comments: number; at: Date };
export type OpenComment = { id: string; url: string; title: string; n: number };

/** Перший рядок підпису — щоб упізнати пост. */
export function postTitle(caption: string): string {
  const line = caption.split("\n").map((x) => x.trim()).find(Boolean) ?? "";
  if (!line) return "пост без підпису";
  return line.length > 60 ? `${line.slice(0, 59).trimEnd()}…` : line;
}

/**
 * Де з'явилися нові коментарі. seen — лічильники з минулої перевірки (null — перевіряємо вперше: тоді
 * лише пости за FIRST_LOOK_DAYS днів, щоб не піднімати старе). У лічильник входять і наші відповіді.
 */
export function freshComments(seen: Record<string, number> | null, media: IgMedia[], now: Date): OpenComment[] {
  const out: OpenComment[] = [];
  for (const m of media) {
    if (!seen && now.getTime() - m.at.getTime() > FIRST_LOOK_DAYS * 86_400_000) continue;
    const n = m.comments - (seen?.[m.id] ?? 0);
    if (n > 0) out.push({ id: m.id, url: m.url, title: postTitle(m.caption), n });
  }
  return out;
}

/** Непрочитані + нові: той самий пост — один рядок із сумою. */
export function mergeOpen(open: OpenComment[], fresh: OpenComment[]): OpenComment[] {
  const map = new Map(open.map((o) => [o.id, o]));
  for (const f of fresh) map.set(f.id, { ...f, n: (map.get(f.id)?.n ?? 0) + f.n });
  return [...map.values()];
}
