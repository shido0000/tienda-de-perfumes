import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/session";
import { normalizeProduct } from "@/lib/normalize-product";
import { withPublicImages } from "@/lib/image-url";
import { handleRestock } from "@/lib/restock";
import { getRefManager, withManagerPrice } from "@/lib/manager";
import { stringifyJson, parseJson } from "@/lib/json";
import { variantsInputSchema } from "@/lib/variant-schema";
import { z } from "zod";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  brand: z.string().min(1).max(80).optional(),
  description: z.string().min(1).max(2000).optional(),
  category: z.string().min(1).max(80).optional(),
  categoryId: z.string().nullable().optional(),
  notes: z.string().max(300).nullable().optional(),
  price: z.number().positive().max(100_000_000).optional(),
  compareAtPrice: z.number().positive().max(100_000_000).nullable().optional(),
  currency: z.string().min(2).max(6).optional(),
  costCup: z.number().min(0).max(100_000_000).nullable().optional(),
  images: z.array(z.string().min(1)).max(6).optional(),
  visible: z.boolean().optional(),
  stock: z.number().int().min(0).nullable().optional(),
  duration: z.string().max(40).nullable().optional(),
  occasion: z.enum(["DIA", "NOCHE", "AMBAS"]).nullable().optional(),
  gender: z.enum(["HOMBRE", "MUJER", "UNISEX"]).optional(),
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

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const product = await prisma.product.findFirst({
    where: { id, visible: true },
    include: {
      variants: {
        where: { visible: true },
        orderBy: { ml: "asc" },
        select: { id: true, ml: true, price: true, stock: true, visible: true },
      },
    },
  });
  if (!product) {
    return NextResponse.json({ error: "Producto no encontrado" }, { status: 404 });
  }
  const { costCup: _cost, ...rest } = product;
  // Números, no Decimal serializado: las tarjetas hacen aritmética con price.
  // Fotos por /api/img (con caché) en vez de base64 inline.
  // Con enlace de gestor, el precio del detalle también lleva su recargo.
  const manager = await getRefManager().catch(() => null);
  return NextResponse.json({
    product: withManagerPrice(normalizeProduct(withPublicImages(rest)), manager),
  });
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "No autorizado" }, { status: 403 });

  const parsed = patchSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Datos inválidos" },
      { status: 400 },
    );
  }

  // Una categoría vacía llega como "" desde el formulario: se guarda como null
  // para no romper la relación con Category.
  const { images, faqs, variants, ...fields } = parsed.data;

  // El panel ve las fotos como /api/img/{id}/{n} (nunca el data URL crudo).
  // Si al editar no se tocó la foto, vuelve esa MISMA URL: guardarla tal cual
  // reemplazaría el base64 original en la BD y la imagen se rompería (la ruta
  // terminaría redirigiéndose a sí misma). Se resuelve a lo que hay guardado.
  let imagesToSave = images;
  if (images) {
    const currentRow = await prisma.product
      .findUnique({ where: { id }, select: { images: true } })
      .catch(() => null);
    const stored = parseJson<string[]>(currentRow?.images, []);
    imagesToSave = images.map((url) => {
      const match = /^\/api\/img\/[^/]+(?:\/(\d+))?$/.exec(url);
      if (!match) return url;
      const storedIndex = match[1] !== undefined ? Number(match[1]) : 0;
      return (Array.isArray(stored) && stored[storedIndex]) || url;
    });
  }

  const data = {
    ...fields,
    ...(fields.categoryId === "" ? { categoryId: null } : {}),
    ...(fields.currency ? { currency: fields.currency.toUpperCase() } : {}),
    ...(imagesToSave ? { images: stringifyJson(imagesToSave) } : {}),
    ...(faqs ? { faqs: stringifyJson(faqs) } : {}),
  };

  const before = await prisma.product.findUnique({
    where: { id },
    select: { stock: true, name: true },
  });

  const product = await prisma.product
    .update({
      where: { id },
      data,
      include: { variants: { orderBy: { ml: "asc" } } },
    })
    .catch(() => null);

  if (!product) {
    return NextResponse.json({ error: "Producto no encontrado" }, { status: 404 });
  }

  if (variants) {
    const current = await prisma.productVariant.findMany({
      where: { productId: id },
      select: { id: true },
    });
    const keepIds = new Set(variants.map((v) => v.id).filter((v): v is string => Boolean(v)));
    const removedIds = current.filter((v) => !keepIds.has(v.id)).map((v) => v.id);
    if (removedIds.length) {
      await prisma.cartItem.deleteMany({ where: { variantId: { in: removedIds } } });
      await prisma.reservationItem.updateMany({
        where: { variantId: { in: removedIds } },
        data: { variantId: null },
      });
      await prisma.productVariant.deleteMany({
        where: { id: { in: removedIds }, productId: id },
      });
    }
    for (const v of variants) {
      const variantData = {
        ml: v.ml,
        price: v.price,
        costCup: v.costCup ?? null,
        stock: v.stock,
        visible: v.visible ?? true,
      };
      if (v.id) {
        await prisma.productVariant.updateMany({
          where: { id: v.id, productId: id },
          data: variantData,
        });
      } else {
        await prisma.productVariant.create({ data: { productId: id, ...variantData } });
      }
    }
  }

  const saved = await prisma.product.findUnique({
    where: { id },
    include: { variants: { orderBy: { ml: "asc" } } },
  });
  if (!saved) {
    return NextResponse.json({ error: "Producto no encontrado" }, { status: 404 });
  }

  // Si se repuso un perfume agotado, los avisos "volvió este perfume" se
  // disparan solos: se marcan como avisados y el panel los muestra listos.
  const restock = await handleRestock({
    productId: product.id,
    productName: product.name,
    previousStock: before?.stock,
    nextStock: product.stock,
  });

  // Decimal -> number: el panel formatea el precio con .toFixed().
  return NextResponse.json({ product: normalizeProduct(saved), restock });
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "No autorizado" }, { status: 403 });

  const deleted = await prisma.product.delete({ where: { id } }).catch(() => null);
  if (!deleted) {
    return NextResponse.json({ error: "Producto no encontrado" }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}
