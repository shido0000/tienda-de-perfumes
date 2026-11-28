import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/session";
import { normalizeProduct } from "@/lib/normalize-product";
import { publicImages } from "@/lib/image-url";
import { getRefManager, withManagerPrice } from "@/lib/manager";
import { stringifyJson } from "@/lib/json";
import { variantsInputSchema } from "@/lib/variant-schema";
import {
  CATALOG_PAGE_SIZE,
  catalogOrderBy,
  catalogWhere,
  parseCatalogParams,
} from "@/lib/catalog-query";
import { z } from "zod";

export const dynamic = "force-dynamic";

/**
 * Catálogo público. Nunca incluye `costCup` (precio de costo, solo admin).
 * Filtros: q (texto), category, brand, min/max de precio (en la moneda del
 * producto), inStock, sort.
 */
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const raw = Object.fromEntries(searchParams.entries());
  const params = parseCatalogParams(raw);
  const where = catalogWhere(params);

  const [products, total] = await Promise.all([
    prisma.product.findMany({
      where,
      orderBy: catalogOrderBy(params),
      skip: (params.page - 1) * CATALOG_PAGE_SIZE,
      take: CATALOG_PAGE_SIZE,
      select: {
        id: true,
        name: true,
        brand: true,
        description: true,
        category: true,
        categoryId: true,
        notes: true,
        price: true,
        compareAtPrice: true,
        currency: true,
        images: true,
        visible: true,
        stock: true,
        duration: true,
        occasion: true,
        gender: true,
        variants: {
          where: { visible: true },
          orderBy: { ml: "asc" },
          select: { id: true, ml: true, price: true, stock: true, visible: true },
        },
      },
    }),
    prisma.product.count({ where }),
  ]);

  const manager = await getRefManager().catch(() => null);
  const safe = products.map((product) =>
    withManagerPrice(
      normalizeProduct({
        ...product,
        images: publicImages(product.id, product.images).slice(0, 1),
      }),
      manager,
    ),
  );
  return NextResponse.json({
    products: safe,
    total,
    page: params.page,
    pageSize: CATALOG_PAGE_SIZE,
    totalPages: Math.max(1, Math.ceil(total / CATALOG_PAGE_SIZE)),
  });
}

const productSchema = z.object({
  name: z.string().min(1).max(120),
  brand: z.string().min(1).max(80),
  description: z.string().min(1).max(2000),
  category: z.string().min(1).max(80),
  categoryId: z.string().nullable().optional(),
  notes: z.string().max(300).optional().nullable(),
  price: z.number().positive().max(100_000_000),
  /** Precio anterior (rebaja). null/omitido = sin rebaja. */
  compareAtPrice: z.number().positive().max(100_000_000).nullable().optional(),
  currency: z.string().min(2).max(6),
  costCup: z.number().min(0).max(100_000_000).nullable().optional(),
  images: z.array(z.string().min(1)).max(6).default([]),
  visible: z.boolean().default(true),
  stock: z.number().int().min(0).nullable().optional(),
  duration: z.string().max(40).nullable().optional(),
  occasion: z.enum(["DIA", "NOCHE", "AMBAS"]).nullable().optional(),
  gender: z.enum(["HOMBRE", "MUJER", "UNISEX"]).default("UNISEX"),
  faqs: z
    .array(
      z.object({
        q: z.string().trim().min(1).max(200),
        a: z.string().trim().min(1).max(2000),
      }),
    )
    .max(15)
    .optional(),
  variants: variantsInputSchema,
});

export async function POST(req: Request) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "No autorizado" }, { status: 403 });

  const parsed = productSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Datos inválidos" },
      { status: 400 },
    );
  }

  const { variants, ...fields } = parsed.data;
  const product = await prisma.product.create({
    data: {
      ...fields,
      images: stringifyJson(fields.images),
      currency: fields.currency.toUpperCase(),
      notes: fields.notes ?? null,
      categoryId: fields.categoryId ?? null,
      costCup: fields.costCup ?? null,
      stock: fields.stock ?? null,
      duration: fields.duration ?? null,
      occasion: fields.occasion ?? null,
      gender: fields.gender ?? "UNISEX",
      faqs: stringifyJson(fields.faqs ?? []),
      variants: {
        create: (variants ?? []).map((v) => ({
          ml: v.ml,
          price: v.price,
          costCup: v.costCup ?? null,
          stock: v.stock,
          visible: v.visible ?? true,
        })),
      },
    },
    include: { variants: { orderBy: { ml: "asc" } } },
  });
  return NextResponse.json({ product: normalizeProduct(product) }, { status: 201 });
}
