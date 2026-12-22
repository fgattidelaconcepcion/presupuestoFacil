import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getPrestamoOwned, syncPrestamos } from "@/lib/prestamos";
import { z } from "zod";

const updateSchema = z.object({
  description: z.string().min(1).max(200).optional(),
  amount: z.number().positive("El monto debe ser mayor a 0").optional(),
  date: z.string().optional(),
});

export async function PUT(
  req: NextRequest,
  { params }: { params: { id: string } },
) {
  const session = await getServerSession(authOptions);
  if (!session?.user)
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  const userId = (session.user as { id?: string }).id!;

  const existing = await getPrestamoOwned(params.id, userId);
  if (!existing)
    return NextResponse.json({ error: "No encontrado" }, { status: 404 });

  const body = await req.json();
  const parsed = updateSchema.safeParse(body);
  if (!parsed.success)
    return NextResponse.json(
      { error: parsed.error.errors[0].message },
      { status: 400 },
    );

  const d = parsed.data;

  const nuevoMonto = d.amount ?? existing.amount;

  const prestamo = await prisma.$transaction(async (tx) => {
    await tx.prestamo.update({
      where: { id: params.id },
      data: {
        description: d.description ?? existing.description,
        amount: nuevoMonto,
        budgetApplied: true,
        date: d.date ? new Date(d.date) : existing.date,
      },
    });

    // Devolver al presupuesto lo que descontaba antes y restar lo nuevo.
    const devolver = existing.budgetApplied ? existing.amount : 0;
    const ajuste = Math.round((nuevoMonto - devolver) * 100) / 100;
    if (ajuste !== 0) {
      await tx.project.update({
        where: { id: existing.projectId },
        data: { budgetRemaining: { decrement: ajuste } },
      });
    }

    await syncPrestamos(tx, existing.projectId);
    return tx.prestamo.findUnique({ where: { id: params.id } });
  });

  return NextResponse.json(prestamo);
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: { id: string } },
) {
  const session = await getServerSession(authOptions);
  if (!session?.user)
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  const userId = (session.user as { id?: string }).id!;

  const existing = await getPrestamoOwned(params.id, userId);
  if (!existing)
    return NextResponse.json({ error: "No encontrado" }, { status: 404 });

  await prisma.$transaction(async (tx) => {
    await tx.prestamo.delete({ where: { id: params.id } });
    // Si descontaba del presupuesto, se devuelve.
    if (existing.budgetApplied) {
      await tx.project.update({
        where: { id: existing.projectId },
        data: { budgetRemaining: { increment: existing.amount } },
      });
    }
    await syncPrestamos(tx, existing.projectId);
  });

  return NextResponse.json({ ok: true });
}
