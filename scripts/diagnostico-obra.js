/**
 * Diagnóstico de una obra: SOLO LEE, no modifica nada.
 *
 * Imprime el detalle de la plata y, sobre todo, el CUADRE:
 *   budget − (jornales + gastos extras + materiales recibidos + préstamos)
 * tiene que dar igual al budgetRemaining guardado. Si no da, hay algo que
 * se descontó de menos (o de más).
 *
 * Uso:
 *   node scripts/diagnostico-obra.js monarca
 */
const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();

const r2 = (n) => Math.round(n * 100) / 100;
const $ = (n) => `$${r2(n).toFixed(2)}`;
const fecha = (d) => new Date(d).toLocaleDateString("es-UY");

async function main() {
  const texto = process.argv[2];
  if (!texto) {
    console.error("Uso: node scripts/diagnostico-obra.js <parte del nombre>");
    process.exit(1);
  }

  const obras = await prisma.project.findMany({
    where: { name: { contains: texto, mode: "insensitive" } },
    include: {
      prestamos: { orderBy: { createdAt: "asc" } },
      cobros: { orderBy: { createdAt: "asc" } },
      expenses: true,
      payrolls: true,
      materialOrders: { include: { items: true } },
    },
  });

  if (obras.length === 0) {
    console.log(`No encontré ninguna obra que contenga "${texto}".`);
    return;
  }

  for (const o of obras) {
    const jornales = r2(o.payrolls.reduce((s, p) => s + p.totalPaid, 0));
    const gastos = r2(o.expenses.reduce((s, e) => s + e.amount, 0));
    const items = o.materialOrders.flatMap((m) => m.items);
    const materiales = r2(
      items.reduce((s, i) => s + (i.unitPrice ?? 0) * i.quantityReceived, 0),
    );
    const prestados = r2(o.prestamos.reduce((s, p) => s + p.amount, 0));
    const prestadosAplicados = r2(
      o.prestamos.reduce((s, p) => s + (p.budgetApplied ? p.amount : 0), 0),
    );
    const recuperado = r2(o.prestamos.reduce((s, p) => s + p.recovered, 0));
    const cobrado = r2(o.cobros.reduce((s, c) => s + c.amount, 0));

    const esperado = r2(
      o.budget - jornales - gastos - materiales - prestadosAplicados,
    );
    const diff = r2(o.budgetRemaining - esperado);

    console.log(`\n=== ${o.name} (${o.status}) ===`);
    console.log(`  Presupuesto      ${$(o.budget)}`);
    console.log(`  Saldo guardado   ${$(o.budgetRemaining)}`);
    console.log(`  Adelanto/cobrado ${$(o.advanceAmount)}   (suma de cobros: ${$(cobrado)})`);
    console.log(`\n  Salidas registradas:`);
    console.log(`    jornales        ${$(jornales)}`);
    console.log(`    gastos extras   ${$(gastos)}`);
    console.log(`    materiales      ${$(materiales)}`);
    console.log(`    préstamos       ${$(prestadosAplicados)}  (cargados: ${$(prestados)})`);
    console.log(`    ---------------------------`);
    console.log(`    saldo esperado  ${$(esperado)}`);
    console.log(
      `    diferencia      ${$(diff)}  ${diff === 0 ? "OK, cuadra" : "<<< NO CUADRA"}`,
    );

    console.log(`\n  Préstamos (${o.prestamos.length}):`);
    for (const p of o.prestamos) {
      console.log(
        `    ${fecha(p.date)}  ${$(p.amount)}  recuperado ${$(p.recovered)}  descontado:${p.budgetApplied ? "sí" : "NO"}  — ${p.description}`,
      );
    }
    console.log(`  Cobros (${o.cobros.length}):`);
    for (const c of o.cobros) {
      console.log(`    ${fecha(c.date)}  ${$(c.amount)}  ${c.note ?? ""}`);
    }
    console.log(
      `\n  Te deben de tu bolsillo: ${$(prestados - recuperado)}  (prestado ${$(prestados)} − recuperado ${$(recuperado)})`,
    );

    if (diff !== 0) {
      console.log(`\n  --- detalle, buscando los ${$(Math.abs(diff))} ---`);
      console.log(`  Semanas (${o.payrolls.length}):`);
      for (const p of o.payrolls) {
        console.log(
          `    ${fecha(p.weekStart)}  ${$(p.totalPaid)}  ${p.status}`,
        );
      }
      console.log(`  Gastos extras (${o.expenses.length}):`);
      for (const e of o.expenses) {
        console.log(`    ${fecha(e.date)}  ${$(e.amount)}  — ${e.description}`);
      }
      console.log(`  Materiales con precio:`);
      for (const m of o.materialOrders) {
        for (const i of m.items.filter((x) => (x.unitPrice ?? 0) > 0)) {
          const desc = (i.unitPrice ?? 0) * i.quantityReceived;
          console.log(
            `    ${i.name}: ${i.quantityReceived}/${i.quantityOrdered} ${i.unit} x ${$(i.unitPrice)} = descontado ${$(desc)}`,
          );
        }
      }
      const candidatos = [
        ...o.expenses.map((e) => [e.amount, `gasto "${e.description}"`]),
        ...o.payrolls.map((p) => [p.totalPaid, `semana ${fecha(p.weekStart)}`]),
        ...o.prestamos.map((p) => [p.amount, `préstamo "${p.description}"`]),
        ...o.materialOrders.flatMap((m) =>
          m.items.map((i) => [
            (i.unitPrice ?? 0) * i.quantityReceived,
            `material "${i.name}"`,
          ]),
        ),
      ].filter(([monto]) => Math.abs(r2(monto) - Math.abs(diff)) < 0.01);
      if (candidatos.length > 0) {
        console.log(`\n  Movimientos que valen justo ${$(Math.abs(diff))}:`);
        for (const [, que] of candidatos) console.log(`    - ${que}`);
      } else {
        console.log(
          `\n  Ningún movimiento suelto vale ${$(Math.abs(diff))}: el saldo se desfasó por una suma de varios o por una edición vieja.`,
        );
      }
    }
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
