/**
 * Migración: los préstamos pasan a descontar del presupuesto.
 *
 * Antes, un préstamo solo anotaba la plata puesta del bolsillo propio y no
 * tocaba el presupuesto de la obra. Ahora el préstamo ES el gasto, así que
 * al crearse descuenta:
 *
 *     budgetRemaining -= importe del préstamo
 *
 * Los préstamos cargados con la regla vieja nunca descontaron. Este script
 * les aplica el descuento pendiente.
 *
 * Corre solo sobre los préstamos con budgetApplied = false, y los deja en
 * true, así que correrlo dos veces no descuenta de nuevo.
 *
 * Uso:
 *   node scripts/descontar-prestamos-existentes.js           (simulación)
 *   node scripts/descontar-prestamos-existentes.js --apply   (aplica)
 */
const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();

const APLICAR = process.argv.includes("--apply");
const plata = (n) => `$${(Math.round(n * 100) / 100).toFixed(2)}`;

async function main() {
  const pendientes = await prisma.prestamo.findMany({
    where: { budgetApplied: false },
    include: { project: { select: { id: true, name: true, budgetRemaining: true } } },
    orderBy: { createdAt: "asc" },
  });

  if (pendientes.length === 0) {
    console.log("No hay préstamos pendientes de descontar. Nada que hacer.");
    return;
  }

  // Agrupar por obra para mostrar el saldo final de cada una.
  const porObra = new Map();
  for (const p of pendientes) {
    const actual = porObra.get(p.projectId) ?? {
      nombre: p.project.name,
      saldo: p.project.budgetRemaining,
      total: 0,
      items: [],
    };
    actual.total = Math.round((actual.total + p.amount) * 100) / 100;
    actual.items.push(p);
    porObra.set(p.projectId, actual);
  }

  console.log(
    `${pendientes.length} préstamo(s) en ${porObra.size} obra(s)\n`,
  );
  for (const [, obra] of porObra) {
    console.log(`  ${obra.nombre}`);
    for (const p of obra.items) {
      console.log(`    - ${p.description}: ${plata(p.amount)}`);
    }
    console.log(
      `    saldo ${plata(obra.saldo)} -> ${plata(obra.saldo - obra.total)}\n`,
    );
  }

  if (!APLICAR) {
    console.log("Simulación. Para aplicarlo: --apply");
    return;
  }

  for (const [projectId, obra] of porObra) {
    await prisma.$transaction(async (tx) => {
      await tx.project.update({
        where: { id: projectId },
        data: { budgetRemaining: { decrement: obra.total } },
      });
      await tx.prestamo.updateMany({
        where: { id: { in: obra.items.map((p) => p.id) } },
        data: { budgetApplied: true },
      });
    });
    console.log(`OK ${obra.nombre}: -${plata(obra.total)}`);
  }
  console.log("\nListo.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
