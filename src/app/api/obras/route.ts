import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { z } from "zod";

const createSchema = z.object({
  name: z.string().min(2),
  description: z.string().optional(),
  budget: z.number().positive(),
  /** Plata ya cobrada al cliente (adelanto / seña). Opcional, default 0. */
  advanceAmount: z.number().min(0).optional(),
});

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user)
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });

  const userId = (session.user as { id?: string }).id!;
  const projects = await prisma.project.findMany({
    where: { userId, active: true },
    include: {
      _count: { select: { employees: { where: { active: true } } } },
      prestamos: { select: { amount: true, recovered: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  const round2 = (n: number) => Math.round(n * 100) / 100;
  const sumar = (
    lista: { amount: number; recovered: number }[],
    campo: "amount" | "recovered",
  ) => round2(lista.reduce((s, x) => s + x[campo], 0));

  return NextResponse.json(
    projects.map((p) => {
      const prestamos = p.prestamos ?? [];
      const prestamoTotal = sumar(prestamos, "amount");
      const prestamoRecuperado = sumar(prestamos, "recovered");
      return {
        ...p,
        prestamos: undefined,
        employeeCount: p._count.employees,
        prestamoTotal,
        /** Plata propia que todavia no se recupero. */
        prestamoPendiente: Math.max(
          0,
          round2(prestamoTotal - prestamoRecuperado),
        ),
      };
    }),
  );
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user)
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });

  const userId = (session.user as { id?: string }).id!;
  const body = await req.json();
  const { name, description, budget, advanceAmount } = createSchema.parse(body);

  const project = await prisma.project.create({
    data: {
      name,
      description,
      budget,
      budgetRemaining: budget,
      advanceAmount: advanceAmount ?? 0,
      userId,
    },
  });

  return NextResponse.json(project, { status: 201 });
}
