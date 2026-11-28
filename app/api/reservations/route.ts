import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/session";
import { getSettings } from "@/lib/settings";
import { convert, round2, findCurrency, BASE_CURRENCY, formatMoney } from "@/lib/currency";
import { haversineKm, quoteShipping } from "@/lib/shipping";
import { notifyReservation } from "@/lib/whatsapp";
import { notifyAdmins } from "@/lib/push";
import { getRefManager, markedPrice } from "@/lib/manager";
import { z } from "zod";

export const dynamic = "force-dynamic";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function makeCode(): string {
  let out = "";
  for (let i = 0; i < 6; i++) {
    out += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return `MOOD-${out}`;
}

const MAX_PROOF_LENGTH = 2_800_000; // ~2 MB de imagen en base64

const createSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.string().min(1),
        variantId: z.string().nullable().optional(),
        quantity: z.number().int().min(1).max(20),
      }),
    )
    .min(1),
  currency: z.string().min(2).max(6).optional(),
  deliveryType: z.enum(["PICKUP", "DELIVERY"]),
  paymentMethod: z.enum(["CASH", "TRANSFER"]),
  address: z.string().max(300).optional().nullable(),
  latitude: z.number().min(-90).max(90).optional().nullable(),
  longitude: z.number().min(-180).max(180).optional().nullable(),
  customerNote: z.string().max(500).optional().nullable(),
  transferProofUrl: z.string().max(MAX_PROOF_LENGTH).optional().nullable(),
});

/** A user's own reservations. Admins use /api/admin/reservations. */
export async function GET() {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "No autorizado" }, { status: 401 });

  const reservations = await prisma.reservation.findMany({
    where: { userId: user.id },
    include: { items: true },
    orderBy: { createdAt: "desc" },
  });
  return NextResponse.json({ reservations });
}

export async function POST(req: Request) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "No autorizado" }, { status: 401 });

  const parsed = createSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = String(issue?.path?.[0] ?? "");
    const FIELD_LABEL: Record<string, string> = {
      items: "los productos de la reserva",
      deliveryType: "la forma de entrega (retiro o envío)",
      paymentMethod: "la forma de pago (efectivo o transferencia)",
      address: "la dirección de envío",
      latitude: "la ubicación en el mapa",
      longitude: "la ubicación en el mapa",
      customerNote: "la nota",
      transferProofUrl: "el comprobante de la transferencia",
    };
    const message = FIELD_LABEL[field]
      ? `Revisá ${FIELD_LABEL[field]}.`
      : "Revisá los datos de la reserva.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
  const body = parsed.data;
  const settings = await getSettings();
  // El gestor se toma de la COOKIE, nunca del cuerpo: es el enlace por el que
  // el cliente entró, y el recargo debe aplicarlo el servidor.
  const manager = await getRefManager().catch(() => null);

  // La moneda del pedido la fija la tienda (Administración → Ajustes), nunca el
  // navegador: así el precio que ve el cliente es el que se guarda.
  const currencies = settings.currencies;
  const orderCurrency = findCurrency(currencies, settings.displayCurrency);
  const cupCurrency = findCurrency(currencies, BASE_CURRENCY);

  // Prices come from the DATABASE, never from the request.
  const directItems = body.items.filter((i) => !i.productId.startsWith("combo:"));
  const comboRequests = body.items.filter((i) => i.productId.startsWith("combo:"));
  const comboIdOf = (productId: string) => productId.slice("combo:".length);

  const ids = [...new Set(directItems.map((i) => i.productId))];
  const products = await prisma.product.findMany({
    where: { id: { in: ids }, visible: true },
  });
  if (products.length !== ids.length) {
    return NextResponse.json(
      { error: "Algún producto del carrito ya no está disponible." },
      { status: 409 },
    );
  }

  const variantIds = [
    ...new Set(directItems.map((i) => i.variantId).filter((id): id is string => Boolean(id))),
  ];
  const variants = variantIds.length
    ? await prisma.productVariant.findMany({
        where: { id: { in: variantIds }, visible: true },
        select: { id: true, productId: true, ml: true, price: true, stock: true },
      })
    : [];
  const variantById = new Map(variants.map((v) => [v.id, v]));
  const badVariant = directItems.find(
    (i) => i.variantId && variantById.get(i.variantId)?.productId !== i.productId,
  );
  if (badVariant) {
    return NextResponse.json(
      { error: "Una variante del carrito ya no está disponible." },
      { status: 409 },
    );
  }

  const comboIds = [...new Set(comboRequests.map((i) => comboIdOf(i.productId)))];
  const combos = comboIds.length
    ? await prisma.combo.findMany({
        where: { id: { in: comboIds }, visible: true },
        include: { items: { include: { product: true } } },
      })
    : [];
  const comboById = new Map(combos.map((c) => [c.id, c]));
  const missingCombo = comboRequests.find((i) => !comboById.has(comboIdOf(i.productId)));
  if (missingCombo) {
    return NextResponse.json(
      { error: "Una de las ofertas de tu carrito ya no está disponible." },
      { status: 409 },
    );
  }

  type OrderLine = {
    productId: string | null;
    comboId: string | null;
    variantId: string | null;
    variantMl: number | null;
    name: string;
    brand: string;
    priceOriginal: number;
    currencyOriginal: string;
    priceConverted: number;
    /** Recargo por unidad (moneda del pedido) que corresponde al gestor. */
    managerMarkupConverted: number;
    orderCurrency: string;
    quantity: number;
    stock: number | null;
  };

  const lines: OrderLine[] = directItems.map((item) => {
    const product = products.find((p) => p.id === item.productId)!;
    const variant = item.variantId ? variantById.get(item.variantId) ?? null : null;
    const baseOriginal = Number(variant?.price ?? product.price);
    const priceOriginal = markedPrice(baseOriginal, manager);
    const priceConverted = convert(
      priceOriginal,
      product.currency,
      orderCurrency.code,
      currencies,
    );
    const markupConverted = convert(
      round2(priceOriginal - baseOriginal),
      product.currency,
      orderCurrency.code,
      currencies,
    );
    return {
      productId: product.id,
      comboId: null,
      variantId: variant?.id ?? null,
      variantMl: variant?.ml ?? null,
      name: variant ? `${product.name} ${variant.ml} ml` : product.name,
      brand: product.brand,
      priceOriginal,
      currencyOriginal: product.currency,
      priceConverted,
      managerMarkupConverted: markupConverted,
      orderCurrency: orderCurrency.code,
      quantity: item.quantity,
      stock: variant?.stock ?? product.stock,
    };
  });

  // El combo se cobra como una sola línea al precio de la oferta (también con
  // el recargo del gestor, si el visitante vino por su enlace).
  for (const item of comboRequests) {
    const combo = comboById.get(comboIdOf(item.productId))!;
    const baseCombo = Number(combo.price);
    const priceOriginal = markedPrice(baseCombo, manager);
    lines.push({
      productId: null,
      comboId: combo.id,
      variantId: null,
      variantMl: null,
      name: combo.title,
      brand: "Oferta",
      priceOriginal,
      currencyOriginal: combo.currency,
      priceConverted: convert(
        priceOriginal,
        combo.currency,
        orderCurrency.code,
        currencies,
      ),
      managerMarkupConverted: convert(
        round2(priceOriginal - baseCombo),
        combo.currency,
        orderCurrency.code,
        currencies,
      ),
      orderCurrency: orderCurrency.code,
      quantity: item.quantity,
      stock: null,
    });
  }

  // Demanda total de stock por producto: líneas sueltas + componentes de combos.
  const demand = new Map<
    string,
    {
      quantity: number;
      name: string;
      stock: number | null;
      productId: string;
      variantId: string | null;
    }
  >();
  const addDemand = (
    product: { id: string; name: string; stock: number | null },
    qty: number,
    variant?: { id: string; ml: number; stock: number } | null,
  ) => {
    const key = variant ? `v:${variant.id}` : `p:${product.id}`;
    const current = demand.get(key);
    demand.set(key, {
      quantity: (current?.quantity ?? 0) + qty,
      name: variant ? `${product.name} ${variant.ml} ml` : product.name,
      stock: variant?.stock ?? product.stock,
      productId: product.id,
      variantId: variant?.id ?? null,
    });
  };
  for (const item of directItems) {
    const product = products.find((p) => p.id === item.productId)!;
    const variant = item.variantId ? variantById.get(item.variantId) ?? null : null;
    addDemand(product, item.quantity, variant);
  }
  for (const item of comboRequests) {
    const combo = comboById.get(comboIdOf(item.productId))!;
    for (const component of combo.items) {
      addDemand(component.product, component.quantity * item.quantity);
    }
  }

  const shortageEntry = [...demand.values()].find(
    (d) => d.stock !== null && d.quantity > d.stock,
  );
  if (shortageEntry) {
    const left = shortageEntry.stock ?? 0;
    return NextResponse.json(
      {
        error:
          left === 0
            ? `Lo sentimos, ${shortageEntry.name} se agotó. Quitalo del carrito para continuar.`
            : `Solo quedan ${left} unidad(es) de ${shortageEntry.name}. Ajustá la cantidad en el carrito.`,
      },
      { status: 409 },
    );
  }

  const subtotal = round2(
    lines.reduce((sum, l) => sum + l.priceConverted * l.quantity, 0),
  );

  // Recargo total cobrado por el enlace del gestor y su comisión (misma cifra:
  // lo que el cliente paga de más es lo que gana el gestor). Se guarda en la
  // moneda del pedido, que es la que ve el dueño en el panel.
  const managerSurcharge = round2(
    lines.reduce((sum, l) => sum + l.managerMarkupConverted * l.quantity, 0),
  );
  const managerCommission = manager ? managerSurcharge : 0;

  // ---- Envío -------------------------------------------------------------
  // El envío a domicilio se cobra SIEMPRE en CUP (moneda base de la tienda).
  let distanceKm: number | null = null;
  let shippingCup = 0;

  if (body.deliveryType === "DELIVERY") {
    if (
      typeof body.latitude !== "number" ||
      typeof body.longitude !== "number" ||
      !body.address?.trim()
    ) {
      return NextResponse.json(
        { error: "Para envío a domicilio necesitamos dirección y ubicación en el mapa." },
        { status: 400 },
      );
    }
    distanceKm = haversineKm(
      settings.storeLat,
      settings.storeLng,
      body.latitude,
      body.longitude,
    );
    const quote = quoteShipping(distanceKm, {
      baseRate: settings.baseRate,
      perKm: settings.perKm,
      maxRadius: settings.maxRadius,
    });
    if (!quote.ok) {
      return NextResponse.json({ error: quote.error }, { status: 400 });
    }
    shippingCup = round2(quote.cost);
  }

  // El envío se guarda en CUP; el total se expresa en la moneda de la tienda.
  const shippingInOrderCurrency = convert(
    shippingCup,
    cupCurrency.code,
    orderCurrency.code,
    currencies,
  );
  const total = round2(subtotal + shippingInOrderCurrency);

  // ---- Transferencia: el comprobante es obligatorio -----------------------
  const proof =
    body.paymentMethod === "TRANSFER" ? (body.transferProofUrl ?? "").trim() : "";
  if (body.paymentMethod === "TRANSFER") {
    if (!proof) {
      return NextResponse.json(
        { error: "Adjuntá la imagen del comprobante de la transferencia para reservar." },
        { status: 400 },
      );
    }
    const looksLikeUrl = /^https?:\/\//i.test(proof);
    const looksLikeData = /^data:image\//i.test(proof);
    if (!looksLikeUrl && !looksLikeData) {
      return NextResponse.json(
        { error: "El comprobante debe ser una imagen." },
        { status: 400 },
      );
    }
  }

  // ---- Persistir ---------------------------------------------------------
  let reservation = null;
  for (let attempt = 0; attempt < 5 && !reservation; attempt++) {
    const code = makeCode();
    const taken = await prisma.reservation.findUnique({ where: { code } });
    if (taken) continue;
    reservation = await prisma.reservation.create({
      data: {
        code,
        userId: user.id,
        currency: orderCurrency.code,
        subtotal,
        deliveryType: body.deliveryType,
        address: body.deliveryType === "DELIVERY" ? body.address!.trim() : null,
        latitude: body.deliveryType === "DELIVERY" ? body.latitude! : null,
        longitude: body.deliveryType === "DELIVERY" ? body.longitude! : null,
        distanceKm,
        shippingCost: shippingCup,
        total,
        paymentMethod: body.paymentMethod,
        transferProofUrl: proof || null,
        status: "PENDING",
        customerNote: body.customerNote?.trim() || null,
        managerId: manager?.id ?? null,
        managerRateType: manager?.rateType ?? null,
        managerRateValue: manager?.rateValue ?? null,
        managerSurcharge,
        managerCommission,
        items: {
          create: lines.map((l) => ({
            productId: l.productId,
            comboId: l.comboId,
            variantId: l.variantId,
            variantMl: l.variantMl,
            name: l.name,
            brand: l.brand,
            priceOriginal: l.priceOriginal,
            currencyOriginal: l.currencyOriginal,
            priceConverted: l.priceConverted,
            orderCurrency: l.orderCurrency,
            quantity: l.quantity,
          })),
        },
      },
      include: { items: true },
    });
  }

  if (!reservation) {
    return NextResponse.json(
      { error: "No pudimos generar el código de reserva. Intentá de nuevo." },
      { status: 500 },
    );
  }

  // Descuento de stock atómico: si otra persona se llevó las últimas unidades
  // entre la comprobación y ahora, el updateMany afecta 0 filas y deshacemos.
  // Se recorre la DEMANDA calculada, así un combo descuenta el stock de cada
  // producto que lo compone.
  for (const need of demand.values()) {
    if (need.stock === null) continue;
    const moved = need.variantId
      ? await prisma.productVariant.updateMany({
          where: { id: need.variantId, stock: { gte: need.quantity } },
          data: { stock: { decrement: need.quantity } },
        })
      : await prisma.product.updateMany({
          where: { id: need.productId, stock: { gte: need.quantity } },
          data: { stock: { decrement: need.quantity } },
        });
    if (moved.count === 0) {
      await prisma.reservation
        .delete({ where: { id: reservation.id } })
        .catch(() => null);
      return NextResponse.json(
        {
          error: `Lo sentimos, ${need.name} se agotó mientras completabas la reserva. Probá de nuevo.`,
        },
        { status: 409 },
      );
    }
  }

  // The cart has become the order — clear it, and close the abandoned-checkout
  // tracking row so it stops appearing in the "llegó al pago y no terminó" list.
  await prisma.cartItem.deleteMany({ where: { userId: user.id } });
  await prisma.checkoutIntent
    .updateMany({ where: { userId: user.id, status: "OPEN" }, data: { status: "RECOVERED" } })
    .catch(() => null);

  // Aviso por WhatsApp a los números de la administración.
  await notifyReservation({
    code: reservation.code,
    customerName: user.name ?? "",
    customerEmail: user.email,
    total,
    currency: orderCurrency.code,
    deliveryType: body.deliveryType,
    paymentMethod: body.paymentMethod,
    items: lines.map((l) => ({ name: l.name, quantity: l.quantity })),
  });

  // Aviso push al móvil/escritorio de los administradores (aunque tengan la
  // web cerrada). Es un extra: si falla, la reserva ya está guardada.
  await notifyAdmins({
    title: `Nueva reserva ${reservation.code}`,
    body: `${user.name || user.email} · ${formatMoney(total, orderCurrency)} · ${
      body.items.reduce((n, i) => n + i.quantity, 0)
    } artículo(s)`,
    url: "/admin",
    tag: "reserva",
  });

  return NextResponse.json({ reservation }, { status: 201 });
}
