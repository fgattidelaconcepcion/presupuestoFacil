import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { syncAdvance } from "@/lib/cobros";
import { syncPrestamos } from "@/lib/prestamos";
import { z } from "zod";

const round2 = (n: number) => Math.round(n * 100) / 100;

const updateSchema = z.object({
  name: z.string().min(2).optional(),
  description: z.string().nullable().optional(),
  budget: z.number().positive().optional(),
  advanceAmount: z.number().min(0).optional(),
});

async function getProjectOrFail(id: string, userId: string) {
  const project = await prisma.project.findFirst({ where: { id, userId } });
  if (!project) return null;
  return project;
}

export async function GET(
  _req: NextRequest,
  { params }: { params: { id: string } },
) {
  const session = await getServerSession(authOptions);
  if (!session?.user)
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  const userId = (session.user as { id?: string }).id!;

  const project = await prisma.project.findFirst({
    where: { id: params.id, userId },
    include: {
      employees: { where: { active: true }, orderBy: { createdAt: "asc" } },
      payrolls: {
        orderBy: { weekStart: "desc" },
        include: {
          payments: { include: { employee: true } },
          attendances: true,
        },
      },
      expenses: { orderBy: { date: "desc" } },
      cobros: { orderBy: { date: "desc" } },
      prestamos: { orderBy: { date: "desc" } },
      materialOrders: {
        orderBy: { orderDate: "desc" },
        include: { items: { orderBy: { createdAt: "asc" } } },
      },
    },
  });

  if (!project)
    return NextResponse.json({ error: "No encontrado" }, { status: 404 });
  return NextResponse.json(project);
}

export async function PUT(
  req: NextRequest,
  { params }: { params: { id: string } },
) {
  const session = await getServerSession(authOptions);
  if (!session?.user)
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  const userId = (session.user as { id?: string }).id!;

  const existing = await getProjectOrFail(params.id, userId);
  if (!existing)
    return NextResponse.json({ error: "No encontrado" }, { status: 404 });

  const body = await req.json();
  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.errors[0].message },
      { status: 400 },
    );
  }
  const data = parsed.data;

  const updateData: Record<string, unknown> = {
    name: data.name ?? existing.name,
    description: data.description ?? existing.description,
    budget: data.budget ?? existing.budget,
  };

  // El adelanto solo se edita a mano mientras la obra no tenga cobros
  // cargados: con historial, Project.advanceAmount es la suma de los cobros.
  const cobrosCount = await prisma.cobro.count({
    where: { projectId: params.id },
  });
  const nuevoAdelanto = data.advanceAmount ?? existing.advanceAmount;
  // Subir el adelanto a mano es plata que entra: se guarda como cobro para
  // que recupere los préstamos igual que si se cargara en la pestaña Cobros.
  const adelantoSubio =
    cobrosCount === 0 && nuevoAdelanto > existing.advanceAmount;

  if (cobrosCount === 0 && !adelantoSubio)
    updateData.advanceAmount = nuevoAdelanto;

  if (data.budget !== undefined && data.budget !== existing.budget) {
    const diff = data.budget - existing.budget;
    updateData.budgetRemaining = existing.budgetRemaining + diff;
  }

  const project = await prisma.$transaction(async (tx) => {
    const actualizado = await tx.project.update({
      where: { id: params.id },
      data: updateData,
    });

    if (adelantoSubio) {
      // Lo que ya había es plata vieja: conserva la fecha de la obra para no
      // tapar préstamos cargados después.
      if (existing.advanceAmount > 0) {
        await tx.cobro.create({
          data: {
            projectId: params.id,
            amount: existing.advanceAmount,
            date: existing.createdAt,
            createdAt: existing.createdAt,
            note: "Adelanto inicial",
          },
        });
      }
      await tx.cobro.create({
        data: {
          projectId: params.id,
          amount: round2(nuevoAdelanto - existing.advanceAmount),
          note: "Adelanto",
        },
      });
    }

    if (cobrosCount > 0 || adelantoSubio) {
      // Deja advanceAmount en la suma de los cobros y reparte entre préstamos.
      await syncAdvance(tx, params.id);
    } else {
      // Sin cobros, advanceAmount es el número que se escribió a mano:
      // syncAdvance lo pondría en 0. Solo se rehace el reparto.
      await syncPrestamos(tx, params.id);
    }
    return actualizado;
  });

  return NextResponse.json(project);
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: { id: string } },
) {
  const session = await getServerSession(authOptions);
  if (!session?.user)
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  const userId = (session.user as { id?: string }).id!;

  const existing = await getProjectOrFail(params.id, userId);
  if (!existing)
    return NextResponse.json({ error: "No encontrado" }, { status: 404 });

  await prisma.project.update({
    where: { id: params.id },
    data: { active: false },
  });
  return NextResponse.json({ ok: true });
}
