import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { groupCatalog, type CatalogItem } from "./miniapp.js";
import { colorLabel, titleLabel } from "./product-labels.js";

const site = readFileSync(new URL("../../../docs/app.js", import.meta.url), "utf8");
const map = readFileSync(new URL("../../../docs/catalog-map.js", import.meta.url), "utf8");
const { products } = JSON.parse(readFileSync(new URL("../../../docs/catalog-data.json", import.meta.url), "utf8")) as {
  products: Array<{ id: string; name: string; color?: string }>;
};

// Кольори — ті самі, що на сайті.
const colors = [...site.matchAll(/name_uk: "([^"]+)", en: "([^"]+)"/g)];
assert.ok(colors.length > 30);
for (const [, uk, en] of colors) assert.equal(colorLabel(en!), `${uk} (${en})`);
for (const p of products) if (p.color) assert.notEqual(colorLabel(p.color), p.color, `немає української назви кольору ${p.color}`);
assert.equal(colorLabel("Mint"), "Mint");

// Аксесуари — short із сайту за артикулом CRM.
let checked = 0;
for (const [, siteId, sku] of map.matchAll(/"(acc-[^"]+)": \{ sku: "([^"]+)" \}/g)) {
  const short = new RegExp(`id: "${siteId}"[\\s\\S]*?short: "([^"]+)"`).exec(site)?.[1];
  assert.equal(titleLabel(products.find((p) => p.id === sku)!.name), short);
  checked++;
}
assert.equal(checked, 5);
assert.equal(titleLabel("Нова назва власника"), "Нова назва власника");

// Mini App показує українські назви, а в замовлення йдуть назви CRM.
const item = (o: Partial<CatalogItem>): CatalogItem => ({
  sku: "q40-ash", name: "Stanley Quencher H2.0 FlowState 40oz · Ash", model: "Quencher H2.0 FlowState", volume: "40oz", color: "Ash",
  category: "Термокухлі", price: 2200, inStock: true, status: "active", desc: "", ...o,
});
const models = groupCatalog([item({}), item({ sku: "acc-lid", name: "Змінна кришка", model: "Змінна кришка", volume: "—", color: "White", category: "Аксесуари" })], "https://example.com/");
const [cup, lid] = [models.find((m) => m.thermo)!, models.find((m) => !m.thermo)!];
assert.deepEqual([cup.colors[0]!.name, cup.colors[0]!.label], ["Ash", "Попелястий (Ash)"]);
assert.deepEqual([lid.title, lid.orderName], ["Кришка FlowState 14oz", "Змінна кришка"]);
console.log("✅ product-labels: назви в Mini App збігаються із сайтом");
