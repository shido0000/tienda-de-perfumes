import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "No autorizado" }, { status: 403 });

  const target = await prisma.user.findUnique({
    where: { id },
    select: {
      id: true,
      email: true,
      role: true,
      managerCode: true,
      _count: {
        select: {
          reservations: true,
          managedSales: true,
          payouts: true,
          visits: true,
          withdrawals: true,
        },
      },
    },
  });
  if (!target) return NextResponse.json({ error: "Usuario no encontrado" }, { status: 404 });

  if (target.id === admin.id) {
    return NextResponse.json(
      { error: "No podés eliminar tu propia cuenta." },
      { status: 409 },
    );
  }
  if (target.role !== "CLIENT") {
    return NextResponse.json(
      { error: "Solo se pueden eliminar cuentas de clientes." },
      { status: 409 },
    );
  }

  const reviews = await prisma.review.count({ where: { userId: id } });
  const hasHistory =
    Boolean(target.managerCode) ||
    target._count.reservations > 0 ||
    target._count.managedSales > 0 ||
    target._count.payouts > 0 ||
    target._count.visits > 0 ||
    target._count.withdrawals > 0 ||
    reviews > 0;

  if (hasHistory) {
    return NextResponse.json(
      { error: "Este usuario tiene reservas o historial; no se puede eliminar." },
      { status: 409 },
    );
  }

  await prisma.siteVisit.deleteMany({ where: { userId: id } });
  await prisma.cartAdd.deleteMany({ where: { userId: id } });
  await prisma.stockAlert.deleteMany({ where: { userId: id } });
  await prisma.checkoutIntent.deleteMany({ where: { userId: id } });
  await prisma.launchWaitlist.deleteMany({ where: { userId: id } });
  await prisma.managerVisit.deleteMany({ where: { userId: id } });
  await prisma.passwordResetToken.deleteMany({ where: { userId: id } });
  await prisma.pushSubscription.deleteMany({ where: { userId: id } });
  await prisma.wishlistItem.deleteMany({ where: { userId: id } });
  await prisma.cartItem.deleteMany({ where: { userId: id } });

  const deleted = await prisma.user.delete({ where: { id } }).catch(() => null);
  if (!deleted) return NextResponse.json({ error: "Usuario no encontrado" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
