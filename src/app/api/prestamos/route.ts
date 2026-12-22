import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { syncPrestamos } from "@/lib/prestamos";
import { z } from "zod";

const createSchema = z.object({
  projectId: z.string().min(1),
  description: z.string().min(1, "Poné de qué fue el pago").max(200),
  amount: z.number().positive("El monto debe ser mayor a 0"),
  date: z.string().optional(),
});

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user)
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  const userId = (session.user as { id?: string }).id!;

  const projectId = req.nextUrl.searchParams.get("projectId");
  if (!projectId)
    return NextResponse.json({ error: "Falta projectId" }, { status: 400 });

  const project = await prisma.project.findFirst({
    where: { id: projectId, userId },
  });
  if (!project)
    return NextResponse.json({ error: "No encontrado" }, { status: 404 });

  const prestamos = await prisma.prestamo.findMany({
    where: { projectId },
    orderBy: { date: "desc" },
  });
  return NextResponse.json(prestamos);
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user)
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  const userId = (session.user as { id?: string }).id!;

  const body = await req.json();
  const parsed = createSchema.safeParse(body);
  if (!parsed.success)
    return NextResponse.json(
      { error: parsed.error.errors[0].message },
      { status: 400 },
    );

  const { projectId, description, amount, date } = parsed.data;

  const project = await prisma.project.findFirst({
    where: { id: projectId, userId },
  });
  if (!project)
    return NextResponse.json({ error: "No encontrado" }, { status: 404 });

  const prestamo = await prisma.$transaction(async (tx) => {
    const creado = await tx.prestamo.create({
      data: {
        projectId,
        description,
        amount,
        budgetApplied: true,
        date: date ? new Date(date) : new Date(),
      },
    });
    // El préstamo ES el gasto: lo que se pagó del bolsillo propio sale del
    // presupuesto igual que un gasto extra o un material.
    await tx.project.update({
      where: { id: projectId },
      data: { budgetRemaining: { decrement: amount } },
    });
    // Por si ya había cobros posteriores que lo cubren.
    await syncPrestamos(tx, projectId);
    return tx.prestamo.findUnique({ where: { id: creado.id } });
  });

  return NextResponse.json(prestamo, { status: 201 });
}
