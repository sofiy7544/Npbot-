/**
 * Товарний файл для Google Merchant Center (безкоштовні покази): RSS 2.0 з полями g:*.
 * Тексти, фото й посилання — зі сторінок сайту (docs/p/products.json, scripts/build-product-pages.mjs),
 * ціна й наявність — з CRM, тож збігаються з тим, що бачить покупець.
 */
export type FeedProduct = {
  id: string;
  title: string;
  description: string;
  link: string;
  images: string[];
  /** Модель: усі її кольори — варіанти одного товару. */
  group: string;
  type: string;
  color: string;
  /** Штрихкод із коробки. Немає — поле не передаємо (identifier_exists=no було б неправдою: код на товарі є). */
  gtin?: string;
};
export type FeedStock = { id: string; price: number; inStock: boolean; visible: boolean };

/** Google приймає до 10 додаткових фото. */
const MAX_EXTRA_IMAGES = 10;
const ENTITY: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };
const xml = (s: string) => s.replace(/[&<>"']/g, (c) => ENTITY[c]!);

/** Товари, прихованих або невідомих CRM, у файлі немає; розпродані — out_of_stock. */
export function googleFeedXml(products: readonly FeedProduct[], stock: readonly FeedStock[], siteUrl: string): string {
  const live = new Map(stock.map((s) => [s.id, s]));
  const items = products.flatMap((p) => {
    const s = live.get(p.id);
    if (!s?.visible || s.price <= 0) return [];
    const fields: Array<[string, string | undefined]> = [
      ["id", p.id],
      ["title", p.title],
      ["description", p.description],
      ["link", p.link],
      ["image_link", p.images[0]],
      ...p.images.slice(1, 1 + MAX_EXTRA_IMAGES).map((u): [string, string] => ["additional_image_link", u]),
      ["price", `${s.price.toFixed(2)} UAH`],
      ["availability", s.inStock ? "in_stock" : "out_of_stock"],
      ["condition", "new"],
      ["brand", "Stanley"],
      ["gtin", p.gtin],
      ["item_group_id", p.group],
      ["color", p.color],
      ["product_type", p.type],
    ];
    return [`<item>${fields.map(([k, v]) => (v ? `<g:${k}>${xml(v)}</g:${k}>` : "")).join("")}</item>`];
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0"><channel><title>StanSmay</title><link>${xml(siteUrl)}</link><description>Термокухлі й аксесуари Stanley</description>
${items.join("\n")}
</channel></rss>
`;
}
