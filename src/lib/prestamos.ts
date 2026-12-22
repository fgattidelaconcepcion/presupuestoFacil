import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";

type Tx = Prisma.TransactionClient;

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Reparte la plata cobrada entre los préstamos de la obra y guarda cuánto
 * se recuperó de cada uno.
 *
 * Reglas:
 *  - Un cobro solo recupera préstamos que ya estaban cargados cuando se
 *    registró ese cobro. Se mira createdAt (cuándo lo cargaste en la app),
 *    NO la fecha que tipeaste: esa es para el papel y puede ser cualquiera,
 *    y si quedaba posterior a la del cobro el préstamo no se descontaba
 *    nunca.
 *  - Se paga el préstamo más viejo primero (FIFO).
 *  - Es idempotente: recalcula todo desde cero, así que sirve igual cuando
 *    se agrega, edita o borra un cobro o un préstamo.
 *
 * Devuelve el resumen de la obra.
 */
export async function syncPrestamos(tx: Tx, projectId: string) {
  const [prestamos, cobros] = await Promise.all([
    tx.prestamo.findMany({
      where: { projectId },
      orderBy: { createdAt: "asc" },
    }),
    tx.cobro.findMany({
      where: { projectId },
      orderBy: { createdAt: "asc" },
    }),
  ]);

  // Cuánto se recupera de cada préstamo, arrancando de cero.
  const recuperado = new Map<string, number>(
    prestamos.map((p: { id: string }) => [p.id, 0] as [string, number]),
  );

  for (const cobro of cobros) {
    let disponible = cobro.amount;
    if (disponible <= 0) continue;

    for (const prestamo of prestamos) {
      if (disponible <= 0) break;
      // El préstamo tiene que haberse cargado antes que el cobro.
      if (prestamo.createdAt.getTime() > cobro.createdAt.getTime()) continue;

      const yaRecuperado = recuperado.get(prestamo.id) ?? 0;
      const pendiente = round2(prestamo.amount - yaRecuperado);
      if (pendiente <= 0) continue;

      const aplica = Math.min(pendiente, disponible);
      recuperado.set(prestamo.id, round2(yaRecuperado + aplica));
      disponible = round2(disponible - aplica);
    }
  }

  // Guardar solo lo que cambió.
  for (const prestamo of prestamos) {
    const nuevo = round2(recuperado.get(prestamo.id) ?? 0);
    if (round2(prestamo.recovered) !== nuevo) {
      await tx.prestamo.update({
        where: { id: prestamo.id },
        data: { recovered: nuevo },
      });
    }
  }

  const totalPrestado = round2(
    prestamos.reduce((s: number, p: { amount: number }) => s + p.amount, 0),
  );
  const totalRecuperado = round2(
    prestamos.reduce(
      (s: number, p: { id: string }) => s + (recuperado.get(p.id) ?? 0),
      0,
    ),
  );

  return {
    totalPrestado,
    totalRecuperado,
    pendiente: round2(totalPrestado - totalRecuperado),
  };
}

/** Verifica que el préstamo pertenezca a una obra del usuario. */
export async function getPrestamoOwned(id: string, userId: string) {
  const prestamo = await prisma.prestamo.findUnique({
    where: { id },
    include: { project: true },
  });
  if (!prestamo || prestamo.project.userId !== userId) return null;
  return prestamo;
}
