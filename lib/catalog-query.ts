import type { Prisma } from "@prisma/client";

export const CATALOG_BATCH_SIZE = 10;

export type CatalogSort = "new" | "price-asc" | "price-desc" | "name";
export type CatalogAvailability = "in-stock" | "coming-soon";

export type CatalogParams = {
  q: string;
  category: string;
  brand: string;
  inStock: boolean;
  occasion: string;
  gender: string;
  min: number | null;
  max: number | null;
  sort: CatalogSort;
  page: number;
  comingPage: number;
};

type RawParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

function positiveInt(value: string, fallback: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(max, Math.floor(n));
}

export function parseCatalogParams(input: RawParams): CatalogParams {
  const minRaw = first(input.min).trim();
  const maxRaw = first(input.max).trim();
  const min = minRaw === "" ? null : Number(minRaw);
  const max = maxRaw === "" ? null : Number(maxRaw);
  const sortRaw = first(input.sort);
  const sort: CatalogSort =
    sortRaw === "price-asc" || sortRaw === "price-desc" || sortRaw === "name"
      ? sortRaw
      : "new";

  return {
    q: first(input.q).trim(),
    category: first(input.category).trim(),
    brand: first(input.brand).trim(),
    inStock: first(input.inStock) === "1",
    occasion: first(input.occasion).trim(),
    gender: first(input.gender).trim(),
    min: min !== null && Number.isFinite(min) ? min : null,
    max: max !== null && Number.isFinite(max) ? max : null,
    sort,
    page: positiveInt(first(input.page), 1, 100_000),
    comingPage: positiveInt(first(input.comingPage), 1, 100_000),
  };
}

export function parseCatalogAvailability(input: RawParams): CatalogAvailability {
  return first(input.availability) === "coming-soon" ? "coming-soon" : "in-stock";
}

export function catalogWhere(
  p: CatalogParams,
  availability: CatalogAvailability = "in-stock",
): Prisma.ProductWhereInput {
  const stockFilter: Prisma.ProductWhereInput =
    availability === "coming-soon"
      ? {
          OR: [
            {
              variants: {
                some: { visible: true, stock: { lte: 0 } },
                every: { OR: [{ visible: false }, { stock: { lte: 0 } }] },
              },
            },
            { variants: { none: { visible: true } }, stock: { lte: 0 } },
          ],
        }
      : {
          OR: [
            { variants: { some: { visible: true, stock: { gt: 0 } } } },
            {
              variants: { none: { visible: true } },
              OR: [{ stock: null }, { stock: { gt: 0 } }],
            },
          ],
        };

  return {
    visible: true,
    AND: [
      stockFilter,
      ...(p.category && p.category !== "all" ? [{ category: p.category }] : []),
      ...(p.brand && p.brand !== "all" ? [{ brand: p.brand }] : []),
      ...(p.occasion && p.occasion !== "all"
        ? [{ OR: [{ occasion: p.occasion }, { occasion: "AMBAS" }] }]
        : []),
      ...(p.gender && p.gender !== "all"
        ? [{ OR: [{ gender: p.gender }, { gender: "UNISEX" }] }]
        : []),
      ...(p.min !== null || p.max !== null
        ? [
            {
              OR: [
                {
                  variants: {
                    some: {
                      visible: true,
                      price: {
                        ...(p.min !== null ? { gte: p.min } : {}),
                        ...(p.max !== null ? { lte: p.max } : {}),
                      },
                    },
                  },
                },
                {
                  variants: { none: { visible: true } },
                  price: {
                    ...(p.min !== null ? { gte: p.min } : {}),
                    ...(p.max !== null ? { lte: p.max } : {}),
                  },
                },
              ],
            },
          ]
        : []),
      ...(p.q
        ? [
            {
              OR: [
                { name: { contains: p.q } },
                { brand: { contains: p.q } },
                { description: { contains: p.q } },
                { notes: { contains: p.q } },
                { category: { contains: p.q } },
              ],
            },
          ]
        : []),
    ],
  };
}

export function catalogOrderBy(p: CatalogParams): Prisma.ProductOrderByWithRelationInput[] {
  if (p.sort === "price-asc") return [{ price: "asc" }, { id: "asc" }];
  if (p.sort === "price-desc") return [{ price: "desc" }, { id: "asc" }];
  if (p.sort === "name") return [{ name: "asc" }, { id: "asc" }];
  return [{ createdAt: "desc" }, { id: "asc" }];
}

export function catalogQueryString(p: CatalogParams): string {
  const params = new URLSearchParams();
  if (p.q) params.set("q", p.q);
  if (p.category && p.category !== "all") params.set("category", p.category);
  if (p.brand && p.brand !== "all") params.set("brand", p.brand);
  if (p.inStock) params.set("inStock", "1");
  if (p.occasion && p.occasion !== "all") params.set("occasion", p.occasion);
  if (p.gender && p.gender !== "all") params.set("gender", p.gender);
  if (p.min !== null) params.set("min", String(p.min));
  if (p.max !== null) params.set("max", String(p.max));
  if (p.sort !== "new") params.set("sort", p.sort);
  if (p.page > 1) params.set("page", String(p.page));
  if (p.comingPage > 1) params.set("comingPage", String(p.comingPage));
  return params.toString();
}
