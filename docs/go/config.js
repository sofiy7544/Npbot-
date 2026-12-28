/* =====================================================================
   НАЛАШТУВАННЯ ЛЕНДИНГУ /go/ — моделі, ціни, кольори, фото, тексти.

   Правила:
   • Рядки — у лапках "…". Після кожного елемента — кома.
   • Порожнє значення ("" або null) = блок/рядок НЕ показується на сайті.
   • Фото лежать у спільній папці сайту docs/img/ → шлях "../img/назва.webp".
   • sku — артикул кольору в CRM (як "id" у ../catalog-data.json).
     За ним сторінка бере з сервера живу ціну й наявність
     (GET {STANLEY_API_BASE}/api/public/catalog), і він же йде в замовлення.
     sku: "" — кольору немає в CRM. Модель, де ЖОДЕН колір не має sku, на сторінці не показується
     (з 22.12.2026): спершу додайте товар у CRM і впишіть сюди його артикул.
   • price / oldPrice нижче — запасні: показуються, поки сервер не відповів
     або якщо артикула немає в CRM.

   Адреса сервера (STANLEY_API_BASE) і назва магазину (SITE_BRAND) —
   у ../site-config.js, спільному для всього сайту.

   Посилання на конкретну модель (для реклами / шапки профілю):
     https://stanleybrand.com.ua/go/?model=q40   ← Quencher 40 oz
     https://stanleybrand.com.ua/go/?model=q30   ← Quencher 30 oz
     https://stanleybrand.com.ua/go/?model=pt30  ← ProTour 30 oz
     https://stanleybrand.com.ua/go/?model=pt20  ← ProTour 20 oz
   Додайте &utm_source=instagram | facebook | threads | telegram | tiktok —
   джерело потрапить у коментар замовлення в CRM.
   ===================================================================== */
window.LANDING_CONFIG = {

  /* ---------- Бренд ----------
     Назва магазину, Telegram-бот та Instagram беруться з ../site-config.js (SITE_BRAND),
     значення нижче — запасні. Stanley — бренд товару, який ми продаємо, а не назва магазину. */
  brand: {
    name: "StanSmay",
    instagram: "https://www.instagram.com/stansmay.ua/",
    telegram: "https://t.me/StanSmayBot",
    phone: "",            // напр. "+380 67 123 45 67"
    email: "",
  },

  /* Плашка над сторінкою (сезонна). "" — не показувати. Після свят — поставте "". */
  promo: "🎄 До Нового року: відправка з Одеси 1–2 дні",

  currency: "₴",
  maxQty: 10,             // максимум штук в одному замовленні
  defaultModel: "q40",    // яка модель відкривається без ?model=

  /* ---------- Моделі ----------
     Порядок у списку = порядок кнопок вибору моделі.
     oldPrice — стара (закреслена) ціна; null — без знижки.
     colors: перший колір — за замовчуванням; images: перше фото — головне.
     livePhoto — живе фото цього кольору (квадрат) для першого екрана; немає — показуємо images[0]. */
  products: [
    {
      slug: "q40",
      id: "stanley-quencher-40",
      name: "Stanley Quencher 40 oz",
      short: "Quencher 40 oz",
      tagline: "Кава о 8:00 ще тепла о 15:00. Холод тримає до 11 годин.",
      description: "Лінія 2.0 — оновлена палітра й покриття. Кришка FlowState з трьома позиціями, ручка, трубочка. Поміщається у підстаканник авто.",
      price: 2200,
      oldPrice: null,
      badge: "Подарунок, який зігріває",
      colors: [
        { id: "cream", sku: "q40-cream", name: "Ваніль", hex: "#EFE9DA", livePhoto: "../img/live-q40-cream.webp", images: ["../img/q40-cream-front.webp", "../img/q40-cream-back.webp", "../img/q40-cream-lid.webp"] },
        { id: "black", sku: "q40-black", name: "Чорний", hex: "#2B2B2B", livePhoto: "../img/live-q40-black.webp", images: ["../img/q40-black-front.webp", "../img/q40-black-back.webp", "../img/q40-black-lid.webp"] },
        { id: "rose", sku: "q40-rose", name: "Рожевий кварц", hex: "#D8A5A0", images: ["../img/q40-rose-front.webp", "../img/q40-rose-back.webp"] },
        { id: "ash", sku: "q40-ash", name: "Попелястий", hex: "#B7B2A8", images: ["../img/q40-ash-front.webp", "../img/q40-ash-back.webp", "../img/q40-ash-lid.webp"] },
        { id: "frost", sku: "q40-frost", name: "Іній", hex: "#CFD9D8", images: ["../img/q40-frost-front.webp", "../img/q40-frost-back.webp", "../img/q40-frost-lid.webp"] },
        { id: "lilac", sku: "q40-lilac", name: "Бузковий", hex: "#C4B6D6", images: ["../img/q40-lilac-front.webp", "../img/q40-lilac-lid.webp", "../img/q40-lilac-detail.webp"] },
        { id: "peri", sku: "q40-peri", name: "Перивінкл", hex: "#9AA6D6", images: ["../img/q40-peri-front.webp", "../img/q40-peri-lid.webp", "../img/q40-peri-detail.webp"] },
        { id: "peach", sku: "q40-peach", name: "Персиковий", hex: "#E8B59A", images: ["../img/q40-peach-front.webp", "../img/q40-peach-back.webp"] },
        { id: "daffodil", sku: "q40-daffodil", name: "Нарцис", hex: "#F2D774", images: ["../img/q40-daffodil-front.webp", "../img/q40-daffodil-back.webp", "../img/q40-daffodil-lid.webp"] },
        { id: "spring", sku: "q40-spring", name: "Весняна зелень", hex: "#B9C9A6", images: ["../img/q40-spring-front.webp", "../img/q40-spring-back.webp"] },
        { id: "purple", sku: "q40-purple", name: "Пурпуровий", hex: "#7D6B9E", images: ["../img/q40-purple-front.webp", "../img/q40-purple-back.webp"] },
      ],
      highlights: [
        { icon: "cold",   value: "11 год",  label: "тримає холод" },
        { icon: "hot",    value: "7 год",   label: "тримає тепло" },
        { icon: "volume", value: "1180 мл", label: "обʼєм (40 oz)" },
        { icon: "steel",  value: "18/8",    label: "нержавіюча сталь" },
      ],
      specs: [
        { label: "Обʼєм",        value: "1180 мл (40 oz)" },
        { label: "Тримає холод", value: "до 11 годин" },
        { label: "Тримає тепло", value: "до 7 годин" },
        { label: "Тримає лід",   value: "до 2 діб" },
        { label: "Матеріал",     value: "Нержавіюча сталь 18/8, подвійні стінки" },
        { label: "Кришка",       value: "FlowState, 3 позиції" },
        { label: "Висота",       value: "36 см" },
        { label: "Діаметр",      value: "верх 9,5 см · низ 7 см" },
        { label: "Вага",         value: "600 г" },
        { label: "Догляд",       value: "За інструкцією виробника на упаковці" },
        { label: "Безпека",      value: "BPA-free" },
        { label: "Гарантія",     value: "" },
      ],
      inBox: ["Термокухоль — 1 шт.", "Кришка FlowState", "Трубочка"],
    },

    {
      slug: "q30",
      id: "stanley-quencher-30",
      name: "Stanley Quencher 30 oz",
      short: "Quencher 30 oz",
      tagline: "Класичний Quencher: 887 мл, холод до 11 годин.",
      description: "Подвійні стінки з нержавіючої сталі 18/8. Кришка FlowState з трьома позиціями, ручка, трубочка. Поміщається у підстаканник авто.",
      price: 1999,
      oldPrice: null,
      badge: "",
      colors: [
        { id: "black", sku: "",            name: "Графітовий",  hex: "#1A1A18", images: ["../img/q30-black-front.webp"] },
        { id: "navy", sku: "",             name: "Темно-синій", hex: "#37414B", images: ["../img/q30-navy-front.webp"] },
      ],
      highlights: [
        { icon: "cold",   value: "11 год", label: "тримає холод" },
        { icon: "hot",    value: "7 год",  label: "тримає тепло" },
        { icon: "volume", value: "887 мл", label: "обʼєм (30 oz)" },
        { icon: "car",    value: "Авто",   label: "поміщається у підстаканник" },
      ],
      specs: [
        { label: "Обʼєм",        value: "887 мл (30 oz)" },
        { label: "Тримає холод", value: "до 11 годин" },
        { label: "Тримає тепло", value: "до 7 годин" },
        { label: "Тримає лід",   value: "до 2 діб" },
        { label: "Матеріал",     value: "Нержавіюча сталь 18/8, подвійні стінки" },
        { label: "Кришка",       value: "FlowState, 3 позиції" },
        { label: "Висота",       value: "31 см" },
        { label: "Діаметр",      value: "верх 9 см · низ 7 см" },
        { label: "Вага",         value: "510 г" },
        { label: "Догляд",       value: "За інструкцією виробника на упаковці" },
        { label: "Безпека",      value: "BPA-free" },
        { label: "Гарантія",     value: "" },
      ],
      inBox: ["Термокухоль — 1 шт.", "Кришка FlowState", "Трубочка"],
    },

    {
      slug: "pt30",
      id: "stanley-protour-30",
      name: "Stanley ProTour 30 oz",
      short: "ProTour 30 oz",
      tagline: "Кришка Flip Straw з кнопкою-фіксатором — менше ризику розлити в дорозі.",
      description: "Натиснув кнопку — трубочка відкрилась, попив, закрив. Кришка Flip Straw з кнопкою-фіксатором — менше ризику розлити в дорозі. 887 мл, підходить для більшості автомобільних підстаканників.",
      price: 2999,
      oldPrice: null,
      badge: "Новинка",
      colors: [
        { id: "cream", sku: "pt30-cream",   name: "Ваніль",        hex: "#E2DED2", images: ["../img/pt30-cream-front.webp", "../img/pt30-cream-back.webp", "../img/pt30-cream-lid.webp"] },
        { id: "rose", sku: "pt30-rose",     name: "Рожевий кварц", hex: "#E9DCD7", images: ["../img/pt30-rose-front.webp", "../img/pt30-rose-back.webp"] },
        { id: "frost", sku: "pt30-frost",   name: "Іній",          hex: "#D6DEDF", images: ["../img/pt30-frost-front.webp", "../img/pt30-frost-back.webp"] },
        { id: "orchid", sku: "pt30-orchid", name: "Орхідея",       hex: "#DEBBDE", images: ["../img/pt30-orchid-front.webp", "../img/pt30-orchid-back.webp"] },
        { id: "mocha", sku: "pt30-mocha",   name: "Мокко-латте",   hex: "#A8705F", images: ["../img/pt30-mocha-front.webp", "../img/pt30-mocha-back.webp"] },
      ],
      highlights: [
        { icon: "lid",    value: "Flip Straw", label: "кнопка-фіксатор" },
        { icon: "cold",   value: "11 год",     label: "тримає холод" },
        { icon: "hot",    value: "7 год",      label: "тримає тепло" },
        { icon: "volume", value: "887 мл",     label: "обʼєм (30 oz)" },
      ],
      specs: [
        { label: "Обʼєм",        value: "887 мл (30 oz)" },
        { label: "Тримає холод", value: "до 11 годин" },
        { label: "Тримає тепло", value: "до 7 годин" },
        { label: "Кришка",       value: "Flip Straw з фіксацією" },
        { label: "Герметичність", value: "Кнопка-фіксатор — менше ризику розлити в дорозі" },
        { label: "Матеріал",     value: "Нержавіюча сталь 18/8" },
        { label: "Висота",       value: "30 см" },
        { label: "Діаметр",      value: "верх 9 см · низ 7 см" },
        { label: "Вага",         value: "540 г" },
        { label: "Догляд",       value: "За інструкцією виробника на упаковці" },
        { label: "Безпека",      value: "BPA-free" },
        { label: "Гарантія",     value: "" },
      ],
      inBox: ["Термокухоль — 1 шт.", "Кришка Flip Straw", "Трубочка"],
    },

    {
      slug: "pt20",
      id: "stanley-protour-20",
      name: "Stanley ProTour 20 oz",
      short: "ProTour 20 oz",
      tagline: "Компактний термокухоль 591 мл з кришкою Flip Straw — для авто, спорту, поїздок.",
      description: "Натиснув кнопку — трубочка відкрилась, попив, закрив. Кришка Flip Straw з кнопкою-фіксатором — менше ризику розлити в дорозі. Підходить для більшості автомобільних підстаканників.",
      price: 1999,
      oldPrice: null,
      badge: "Новинка",
      colors: [
        { id: "cream", sku: "pt20-cream",   name: "Ваніль",        hex: "#E5DED0", images: ["../img/pt20-cream-front.webp", "../img/pt20-cream-back.webp", "../img/pt20-cream-lid.webp"] },
        { id: "peach", sku: "pt20-peach",   name: "Персиковий",    hex: "#F1B9B3", images: ["../img/pt20-peach-front.webp", "../img/pt20-peach-back.webp"] },
        { id: "rose", sku: "pt20-rose",     name: "Рожевий кварц", hex: "#E8DBD6", images: ["../img/pt20-rose-front.webp", "../img/pt20-rose-back.webp"] },
        { id: "frost", sku: "pt20-frost",   name: "Іній",          hex: "#E3E6E9", images: ["../img/pt20-frost-front.webp", "../img/pt20-frost-back.webp"] },
        { id: "orchid", sku: "pt20-orchid", name: "Орхідея",       hex: "#DFBCDF", images: ["../img/pt20-orchid-front.webp", "../img/pt20-orchid-back.webp"] },
      ],
      highlights: [
        { icon: "lid",    value: "Flip Straw", label: "кнопка-фіксатор" },
        { icon: "cold",   value: "9 год",      label: "тримає холод" },
        { icon: "hot",    value: "5 год",      label: "тримає тепло" },
        { icon: "volume", value: "591 мл",     label: "обʼєм (20 oz)" },
      ],
      specs: [
        { label: "Обʼєм",        value: "591 мл (20 oz)" },
        { label: "Тримає холод", value: "до 9 годин" },
        { label: "Тримає тепло", value: "до 5 годин" },
        { label: "Кришка",       value: "Flip Straw з фіксацією" },
        { label: "Герметичність", value: "Кнопка-фіксатор — менше ризику розлити в дорозі" },
        { label: "Матеріал",     value: "Нержавіюча сталь 18/8" },
        { label: "Висота",       value: "24 см" },
        { label: "Діаметр",      value: "верх 8 см · низ 6,5 см" },
        { label: "Вага",         value: "410 г" },
        { label: "Догляд",       value: "За інструкцією виробника на упаковці" },
        { label: "Безпека",      value: "BPA-free" },
        { label: "Гарантія",     value: "" },
      ],
      inBox: ["Термокухоль — 1 шт.", "Кришка Flip Straw", "Трубочка"],
    },
  ],

  /* Фото «в житті» під галереєю. "" — не показувати. */
  lifestyleImage: "../img/hero/pastel.webp",

  /* Короткі пункти довіри під кнопкою «Купити». [] — не показувати.
     Лише правдиві факти: без вигаданих відгуків, лічильників, «гарантій» і значків. */
  trust: [
    "Оригінальна продукція Stanley",
    "Відправка Новою Поштою за 1–2 дні",
    "Накладений платіж з передоплатою 200 ₴ або повна оплата — карткою онлайн",
    "Обмін, якщо товар не був у використанні; брак — обмін",
  ],

  /* ---------- Доставка й оплата — як магазин пише в Instagram і як на основному сайті
     (server/src/domain/shop-rules.ts). Змінили там — змініть і тут.
     Доставку покупець оплачує Новій Пошті за тарифами (у суму не входить);
     накладений платіж — з передоплатою карткою онлайн, НП бере за наложку 20 грн + 2%. 18.12.2026: без переказу на ФОП. ---------- */
  shipping: {
    prepay: 200,           // мінімальна передоплата для накладеного платежу, ₴
    npCodFee: "20 грн + 2%", // комісія НП за накладений платіж (платить отримувач на пошті)
  },

  /* Примітка в підвалі. {brand} — назва магазину. */
  disclaimer: "{brand} — незалежний продавець, не повʼязаний зі Stanley / PMI. ФОП Сміян Павло Олександрович, Україна.",

  /* ---------- Прийом замовлень ----------
     Замовлення йдуть на POST {STANLEY_API_BASE}/api/orders (адреса — ../site-config.js).
     Порожній STANLEY_API_BASE → сайт чесно покаже, що замовлення не надіслано,
     і запропонує написати в Telegram / Instagram. */
  order: {
    path: "/api/orders",
    timeoutMs: 20000,
    repeatWindowMin: 15,
    /* Сервер вимагає місто. Якщо покупець не заповнив доставку —
       надсилаємо цей текст, менеджер уточнить під час дзвінка. */
    cityPlaceholder: "Уточнити під час дзвінка",
  },

  /* ---------- Рекламні пікселі ----------
     "" — піксель вимкнено (нічого не завантажується). */
  pixels: {
    tiktok: "",            // ID пікселя TikTok Ads
    meta: "1936991867285912", // ID пікселя Meta (Facebook / Instagram) — «StanSmay сайт»
  },

  /* ---------- Тексти інтерфейсу ---------- */
  texts: {
    buy: "Купити",
    buyFor: "Купити за {price}",
    buyNote: "Передоплата {prepay}, решта після огляду у відділенні",
    livePhoto: "Живе фото",
    telegramBuy: "Замовити в Telegram",
    submit: "Оформити замовлення",
    sending: "Надсилаємо…",
    discount: "Знижка",
    model: "Модель",
    modelsTitle: "Інші моделі",
    color: "Колір",
    galleryTitle: "З усіх боків",
    highlightsTitle: "Коротко про головне",
    specsTitle: "Характеристики",
    inBoxTitle: "У комплекті",
    orderTitle: "Оформлення замовлення",
    orderLead: "Вкажіть контакти й відділення Нової Пошти та оплатіть карткою онлайн. Або залиште лише телефон — менеджер зв'яжеться з вами й допоможе оформити.",
    name: "Імʼя та прізвище",
    namePh: "Наприклад, Олена Коваль",
    phone: "Телефон",
    qty: "Кількість",
    summaryTitle: "Ваше замовлення",
    total: "Разом",
    note: "Оплата: накладений платіж з передоплатою {prepay} або повна оплата (без комісії) — карткою онлайн: Apple Pay, Google Pay або картка. Відправка з Одеси за 1–2 дні.",
    shippingLbl: "Доставка Новою Поштою",
    shippingFree: "за тарифами НП",
    codLbl: "Передоплата для накладеного платежу",
    freeHint: "Доставку оплачуєте Новій Пошті за її тарифами. За накладений платіж НП бере {codFee}; при повній оплаті комісії немає.",
    successTitle: "Дякуємо! Ваше замовлення прийнято.",
    successText: "Менеджер зв'яжеться з вами за вказаним номером і надішле посилання на оплату карткою: передоплата 200 грн (решта — на пошті) або повна оплата.",
    successTextPay: "Оплатіть карткою за кнопкою нижче — Apple Pay, Google Pay або картка. Щойно оплата надійде, замовлення підтвердиться, і ми відправимо його за 1–2 дні.",
    payBtn: "💳 Оплатити карткою онлайн",
    successTextRetry: "Замовлення прийнято, але банк не встиг створити посилання на оплату. Натисніть кнопку нижче — або його надішле менеджер.",
    successTextPaid: "Оплату вже отримано. Дякуємо!",
    payRetryBtn: "Отримати посилання на оплату",
    payRetryWait: "Звертаємось до банку…",
    payRetryErr: "Банк поки не відповідає. Спробуйте за хвилину — менеджер уже знає.",
    tgStatusBtn: "Статус замовлення в Telegram",
    errWarehouse: "Не бачимо номера відділення — оберіть зі списку або напишіть, напр. «Відділення №5»",
    orderNo: "Номер замовлення",
    newOrder: "Оформити ще одне",
    errName: "Вкажіть імʼя (лише літери)",
    errPhone: "Введіть номер повністю: +380 XX XXX XX XX",
    errNetwork: "Не вдалося надіслати замовлення. Перевірте інтернет і спробуйте ще раз.",
    errServer: "Замовлення не надіслано через помилку сервера. Спробуйте ще раз або напишіть нам.",
    errRejected: "Сервер не прийняв замовлення. Спробуйте ще раз або напишіть нам — оформимо вручну.",
    errNotConfigured: "Онлайн-прийом замовлень тимчасово недоступний. Замовлення НЕ надіслано — напишіть нам, і ми все оформимо.",
    errRateLimit: "Забагато спроб. Зачекайте кілька хвилин і спробуйте ще раз.",
    repeatWarn: "Ви вже оформили таке замовлення {min} хв тому (№ {id}). Надіслати ще одне?",
    writeUs: "Напишіть нам",
    outOfStock: "Немає в наявності",
    outOfStockNote: "Цього кольору зараз немає. Оберіть інший колір або напишіть нам — повідомимо, коли зʼявиться.",
    deliveryTitle: "Доставка Новою Поштою",
    deliveryOptional: "",
    payTitle: "Оплата",
    payCod: "Накладений платіж",
    payCodSub: "Передоплата {prepay} карткою онлайн, решта — на пошті. НП бере за накладений платіж {codFee}.",
    payFull: "Повна оплата карткою онлайн",
    payFullSub: "Без комісії за накладений платіж. Apple Pay · Google Pay · картка.",
    fullLbl: "Оплата карткою онлайн",
    fullHint: "Доставку оплачуєте Новій Пошті за її тарифами. Комісії за накладений платіж немає.",
    comment: "Коментар",
    commentOpt: "необовʼязково",
    commentPh: "Напр. подарунок, зручний час для дзвінка",
    city: "Місто",
    cityPh: "Почніть вводити назву міста",
    warehouse: "Відділення або поштомат",
    warehousePh: "Номер або адреса",
    npPickCity: "Спершу оберіть місто зі списку",
    npNoCity: "Місто не знайдено — перевірте назву",
    npNoWarehouse: "Не знайдено — потрібен номер, напр. «Відділення №5»",
  },
};
