/**
 * Каталог товарів для ІІ-асистента та цін замовлень із соцмереж.
 *
 * Джерело правди — сайт (docs/catalog-data.json). Сервер бере каталог:
 *   1. з CATALOG_URL (за замовчуванням живий сайт), оновлює раз на годину;
 *   2. якщо сайт недоступний — з локального файлу (CATALOG_PATH, ../docs/catalog-data.json
 *      у монорепо або server/data/catalog-data.json у Docker-образі).
 * Ціни для замовлень завжди беруться звідси, а не з тексту ІІ.
 */
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { makeLogger } from "../../shared/logger.js";

const log = makeLogger("catalog");

export type CatalogItem = {
  sku: string;
  name: string;
  model: string;
  volume: string;
  color: string | null;
  category: string;
  price: number;
  inStock: boolean;
  status: string;
  desc: string;
};

type RawProduct = {
  id?: unknown; name?: unknown; model?: unknown; volume?: unknown; color?: unknown; category?: unknown;
  price?: unknown; inStock?: unknown; status?: unknown; desc?: unknown;
};

export function parseCatalog(json: unknown): CatalogItem[] {
  const products = (json as { products?: RawProduct[] })?.products;
  if (!Array.isArray(products)) throw new Error("catalog: no products[]");
  return products
    .filter((p) => typeof p.id === "string" && typeof p.price === "number" && p.price > 0)
    .map((p) => ({
      sku: String(p.id),
      name: String(p.name ?? p.id),
      model: String(p.model ?? ""),
      volume: String(p.volume ?? ""),
      color: typeof p.color === "string" && p.color.trim() ? p.color : null,
      category: String(p.category ?? ""),
      price: Math.round(p.price as number),
      inStock: p.inStock === true,
      status: String(p.status ?? "active"),
      desc: String(p.desc ?? ""),
    }))
    .sort((a, b) => a.sku.localeCompare(b.sku)); // стабільний порядок → стабільний кеш промпту
}

const SERVER_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

export class Catalog {
  private items: CatalogItem[] = [];
  private loadedAt = 0;

  constructor(
    private readonly opts: { url?: string; path?: string; refreshMs?: number } = {},
  ) {}

  /** Для тестів: каталог із готових даних. */
  static fromItems(items: CatalogItem[]): Catalog {
    const c = new Catalog();
    c.items = items;
    c.loadedAt = Date.now();
    return c;
  }

  get all(): readonly CatalogItem[] {
    return this.items;
  }

  get(sku: string): CatalogItem | undefined {
    return this.items.find((i) => i.sku === sku);
  }

  /** Пошук за словами з назви, моделі, кольору, об'єму, категорії. Порожній запит — усе. */
  search(query: string, limit = 15): CatalogItem[] {
    const words = query.toLowerCase().split(/[\s,.;]+/).filter((w) => w.length > 1);
    if (!words.length) return this.items.slice(0, limit);
    const scored = this.items
      .map((i) => {
        const hay = `${i.sku} ${i.name} ${i.model} ${i.volume} ${i.color ?? ""} ${i.category}`.toLowerCase();
        return { i, score: words.filter((w) => hay.includes(w)).length };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || Number(b.i.inStock) - Number(a.i.inStock));
    return scored.slice(0, limit).map((x) => x.i);
  }

  /** Завантажує каталог; не кидає винятків — залишає попередній, якщо новий недоступний. */
  async load(): Promise<void> {
    if (this.opts.url) {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 10_000);
        const res = await fetch(this.opts.url, { signal: ctrl.signal });
        clearTimeout(t);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        this.items = parseCatalog(await res.json());
        this.loadedAt = Date.now();
        log.info({ source: this.opts.url, count: this.items.length }, "catalog.loaded");
        return;
      } catch (e) {
        log.warn({ url: this.opts.url, err: String(e) }, "catalog.url_failed");
      }
    }
    const candidates = [
      this.opts.path,
      resolve(SERVER_ROOT, "../docs/catalog-data.json"),
      resolve(SERVER_ROOT, "data/catalog-data.json"),
    ].filter((p): p is string => !!p);
    for (const p of candidates) {
      if (!existsSync(p)) continue;
      try {
        this.items = parseCatalog(JSON.parse(await readFile(p, "utf8")));
        this.loadedAt = Date.now();
        log.info({ source: p, count: this.items.length }, "catalog.loaded");
        return;
      } catch (e) {
        log.warn({ path: p, err: String(e) }, "catalog.file_failed");
      }
    }
    if (!this.items.length) log.error("catalog.empty — ІІ-асистент не зможе називати ціни");
  }

  /** Перезавантажує, якщо каталог старший за refreshMs (за замовчуванням 1 год). */
  async ensureFresh(): Promise<void> {
    if (Date.now() - this.loadedAt > (this.opts.refreshMs ?? 3_600_000)) await this.load();
  }
}
