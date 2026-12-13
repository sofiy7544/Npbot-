/**
 * Товари (CRM → «Товари»). Таблиця Product — джерело правди для цін ІІ-асистента
 * і ручних замовлень. Перший запуск: таблиця порожня → заповнюється з каталогу сайту.
 *
 * Після кожної зміни викликається onChanged (перезавантаження каталогу ІІ),
 * щоб нова ціна/наявність діяли одразу, без перезапуску сервера.
 */
import type { Prisma, PrismaClient, Product } from "@prisma/client";
import type { CatalogItem } from "../../../infrastructure/catalog/Catalog.js";
import { makeLogger } from "../../../shared/logger.js";
import { safeDesc } from "../../../domain/product-specs.js";

const log = makeLogger("products");

export type ProductInput = {
  sku: string;
  name: string;
  model?: string;
  volume?: string;
  color?: string | null;
  category?: string;
  price: number;
  oldPrice?: number | null;
  /** Етап 10: власник підтвердив закреслену ціну — лише тоді її видно на сайті, в боті й картках. */
  oldPriceVerified?: boolean;
  inStock?: boolean;
  stockQty?: number | null;
  isActive?: boolean;
  imageUrl?: string | null;
  desc?: string;
};

export type ProductPatch = Partial<Omit<ProductInput, "sku">>;

export function productToCatalogItem(p: Product): CatalogItem {
  return {
    sku: p.sku,
    name: p.name,
    model: p.model,
    volume: p.volume,
    color: p.color,
    category: p.category,
    price: p.price,
    // Залишок 0 при обліку залишків = немає в наявності, навіть якщо прапорець не зняли.
    // Етап 9: рахуємо вільний залишок (мінус резерв під відкриті замовлення).
    inStock: p.inStock && (p.stockQty == null || p.stockQty - (p.reservedQty ?? 0) > 0),
    status: p.isActive ? "active" : "hidden",
    desc: safeDesc(p),
    oldPrice: p.oldPrice,
    oldPriceVerified: p.oldPriceVerified,
    imageUrl: p.imageUrl,
  };
}

function fromCatalogItem(i: CatalogItem): Prisma.ProductCreateManyInput {
  return {
    sku: i.sku,
    name: i.name,
    model: i.model,
    volume: i.volume,
    color: i.color,
    category: i.category,
    price: i.price,
    oldPrice: i.oldPrice ?? null,
    inStock: i.inStock,
    isActive: i.status !== "hidden" && i.status !== "archived",
    imageUrl: i.imageUrl ?? null,
    desc: i.desc,
  };
}

export class ProductService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly onChanged: () => Promise<void> = async () => {},
  ) {}

  /** Для каталогу ІІ: лише активні товари. */
  async catalogItems(): Promise<CatalogItem[]> {
    const rows = await this.prisma.product.findMany({ where: { isActive: true }, orderBy: { sku: "asc" } });
    return rows.map(productToCatalogItem);
  }

  list(opts: { q?: string; filter?: "all" | "active" | "hidden" | "out" } = {}) {
    const q = opts.q?.trim();
    const where: Prisma.ProductWhereInput = {
      ...(opts.filter === "active" ? { isActive: true } : {}),
      ...(opts.filter === "hidden" ? { isActive: false } : {}),
      ...(opts.filter === "out" ? { OR: [{ inStock: false }, { stockQty: { lte: 0 } }] } : {}),
      ...(q
        ? {
            AND: [
              {
                OR: [
                  { sku: { contains: q, mode: "insensitive" } },
                  { name: { contains: q, mode: "insensitive" } },
                  { color: { contains: q, mode: "insensitive" } },
                  { model: { contains: q, mode: "insensitive" } },
                ],
              },
            ],
          }
        : {}),
    };
    return this.prisma.product.findMany({ where, orderBy: [{ isActive: "desc" }, { category: "asc" }, { name: "asc" }] });
  }

  get(id: bigint) {
    return this.prisma.product.findUnique({ where: { id } });
  }

  findBySkus(skus: string[]) {
    return this.prisma.product.findMany({ where: { sku: { in: skus } } });
  }

  async create(input: ProductInput): Promise<Product> {
    const p = await this.prisma.product.create({
      data: {
        sku: input.sku.trim(),
        name: input.name.trim(),
        model: input.model ?? "",
        volume: input.volume ?? "",
        color: input.color ?? null,
        category: input.category ?? "",
        price: Math.round(input.price),
        oldPrice: input.oldPrice ?? null,
        oldPriceVerified: input.oldPrice ? input.oldPriceVerified === true : false,
        inStock: input.inStock ?? true,
        stockQty: input.stockQty ?? null,
        isActive: input.isActive ?? true,
        imageUrl: input.imageUrl ?? null,
        desc: input.desc ?? "",
      },
    });
    await this.changed();
    return p;
  }

  async update(id: bigint, patch: ProductPatch): Promise<Product | null> {
    const exists = await this.prisma.product.findUnique({ where: { id } });
    if (!exists) return null;
    // Нова стара ціна — знову не підтверджена, доки власник не поставить галочку.
    const data = { ...patch };
    if (patch.oldPrice !== undefined && patch.oldPrice !== exists.oldPrice && patch.oldPriceVerified === undefined) data.oldPriceVerified = false;
    if (patch.oldPrice === null) data.oldPriceVerified = false;
    const p = await this.prisma.product.update({ where: { id }, data });
    await this.changed();
    return p;
  }

  /** Перший запуск: порожня таблиця → імпорт з каталогу сайту. Повертає кількість доданих. */
  async seedIfEmpty(items: readonly CatalogItem[]): Promise<number> {
    if (!items.length) return 0;
    if ((await this.prisma.product.count()) > 0) return 0;
    const r = await this.prisma.product.createMany({ data: items.map(fromCatalogItem), skipDuplicates: true });
    log.info({ added: r.count }, "products.seeded");
    if (r.count) await this.changed();
    return r.count;
  }

  /** Кнопка «Додати нові з сайту»: лише нові артикули, наявні (і змінені в CRM) не чіпає. */
  async importMissing(items: readonly CatalogItem[]): Promise<{ added: number; skipped: number }> {
    const r = await this.prisma.product.createMany({ data: items.map(fromCatalogItem), skipDuplicates: true });
    if (r.count) await this.changed();
    return { added: r.count, skipped: items.length - r.count };
  }

  private async changed(): Promise<void> {
    await this.onChanged().catch((e) => log.warn({ err: String(e) }, "products.reload_failed"));
  }
}
