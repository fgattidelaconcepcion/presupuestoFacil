/**
 * Recalcula el saldo (budgetRemaining) de las obras desde sus movimientos.
 *
 * La verdad son los movimientos cargados:
 *
 *   saldo = presupuesto − jornales − gastos extras − materiales recibidos
 *           − préstamos descontados
 *
 * Si el saldo guardado quedó distinto (por una edición vieja, un bloqueo de
 * cuando la app no dejaba pasarse, o una migración a medias), esto lo deja
 * en su valor correcto. No toca ningún movimiento, solo el saldo de la obra.
 *
 * Uso:
 *   node scripts/recalcular-saldos.js            (simulación, todas las obras)
 *   node scripts/recalcular-saldos.js monarca    (simulación, filtra por nombre)
 *   node scripts/recalcular-saldos.js --apply    (aplica)
 */
const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();

const r2 = (n) => Math.round(n * 100) / 100;
const $ = (n) => `$${r2(n).toFixed(2)}`;

const APLICAR = process.argv.includes("--apply");
const filtro = process.argv.slice(2).find((a) => !a.startsWith("--"));

async function main() {
  const obras = await prisma.project.findMany({
    where: filtro ? { name: { contains: filtro, mode: "insensitive" } } : {},
    include: {
      prestamos: true,
      expenses: true,
      payrolls: true,
      materialOrders: { include: { items: true } },
    },
    orderBy: { createdAt: "asc" },
  });

  const descuadradas = [];

  for (const o of obras) {
    const jornales = o.payrolls.reduce((s, p) => s + p.totalPaid, 0);
    const gastos = o.expenses.reduce((s, e) => s + e.amount, 0);
    const materiales = o.materialOrders
      .flatMap((m) => m.items)
      .reduce((s, i) => s + (i.unitPrice ?? 0) * i.quantityReceived, 0);
    const prestamos = o.prestamos.reduce(
      (s, p) => s + (p.budgetApplied ? p.amount : 0),
      0,
    );
    const esperado = r2(o.budget - jornales - gastos - materiales - prestamos);
    const diff = r2(esperado - o.budgetRemaining);
    if (Math.abs(diff) < 0.01) continue;

    descuadradas.push({ o, esperado, diff });
    console.log(
      `${o.name} (${o.status})\n  saldo ${$(o.budgetRemaining)} -> ${$(esperado)}   (${diff > 0 ? "+" : ""}${$(diff)})`,
    );
  }

  if (descuadradas.length === 0) {
    console.log(
      `Todas las obras cuadran${filtro ? ` (filtro "${filtro}")` : ""}. Nada que hacer.`,
    );
    return;
  }

  console.log(`\n${descuadradas.length} obra(s) descuadrada(s).`);

  if (!APLICAR) {
    console.log("Simulación. Para aplicarlo: --apply");
    return;
  }

  for (const { o, esperado } of descuadradas) {
    await prisma.project.update({
      where: { id: o.id },
      data: { budgetRemaining: esperado },
    });
    console.log(`OK ${o.name}: saldo = ${$(esperado)}`);
  }
  console.log("\nListo.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
