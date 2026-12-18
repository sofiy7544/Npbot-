/**
 * Вага й коробка товару для ТТН (18.12.2026, власник: «знайди в інтернеті»).
 * Джерела: stanley1913.com, Dick's, Target, Stanley NZ/CA; вага товару без коробки + оцінка коробки (~2–3 см на бік).
 * Точніше — зважити й поміряти одну запаковану одиницю кожної моделі й поправити тут.
 * Ключ — початок SKU. Немає збігу → стандарт із налаштувань (NP_DEFAULT_WEIGHT_KG / NP_DEFAULT_VOLUME_M3).
 */
export type Parcel = { kg: number; cm: readonly [number, number, number] };

const BY_SKU: ReadonlyArray<readonly [prefix: string, parcel: Parcel]> = [
  ["q40-", { kg: 0.8, cm: [34, 17, 13] }],          // Quencher H2.0 FlowState 40oz: 0.64 кг, 14.8×9.8×31.2 см без коробки
  ["lsf-", { kg: 0.9, cm: [35, 18, 14] }],          // × LoveShackFancy 40oz: той самий корпус, подарункова коробка
  ["pt30-", { kg: 0.75, cm: [27, 13, 13] }],        // ProTour Flip Straw 30oz: 0.55 кг; упаковка 26.8×12.4×12.2 см, 0.72 кг
  ["pt20-", { kg: 0.5, cm: [21, 13, 13] }],         // ProTour Flip Straw 20oz: 0.38 кг, 13.4×9×19.2 см
  ["acc-carryall", { kg: 0.35, cm: [23, 13, 10] }], // Carry-All 40oz: 0.22 кг; відправний розмір Target 23×13×10
  ["acc-bootstraw", { kg: 0.1, cm: [12, 12, 4] }],  // силіконовий захист + кришечки трубочки: 0.07 кг
  ["acc-lid", { kg: 0.1, cm: [12, 12, 8] }],        // змінна кришка 40oz (оцінка)
  ["acc-straws", { kg: 0.06, cm: [32, 8, 2] }],     // 4 трубочки: 0.046 кг, 30×6.6×1 см
  ["acc-ornament", { kg: 0.05, cm: [12, 6, 6] }],   // брелок-міні Quencher: 0.05 кг, 11.6×5.5×5.1 см
];

export function parcelOf(sku: string): Parcel | null {
  const s = sku.toLowerCase();
  return BY_SKU.find(([p]) => s.startsWith(p))?.[1] ?? null;
}

/** Об'єм коробки, м³. */
export function parcelM3(p: Parcel): number {
  return (p.cm[0] * p.cm[1] * p.cm[2]) / 1_000_000;
}

/** Вага й об'єм усього замовлення (кожна одиниця — своя коробка). Невідомий товар — вага з сайту або стандарт. */
export function orderParcel(items: ReadonlyArray<{ sku: string; qty: number; weightKg?: number | null }>, def: { kg: number; m3: number }): { kg: number; m3: number } {
  let kg = 0;
  let m3 = 0;
  for (const it of items) {
    const p = parcelOf(it.sku);
    // Вага з коробкою (тут) важливіша за вагу товару з сайту.
    kg += (p?.kg ?? (it.weightKg != null && it.weightKg > 0 ? it.weightKg : def.kg)) * it.qty;
    m3 += (p ? parcelM3(p) : def.m3) * it.qty;
  }
  return { kg: Math.max(0.1, Math.round(kg * 1000) / 1000), m3: Math.max(0.0001, Math.round(m3 * 10000) / 10000) };
}
