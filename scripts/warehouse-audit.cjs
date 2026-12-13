const { openWorkspaceDatabase } = require("./workspace-services.cjs");

async function main() {
  const db = await openWorkspaceDatabase();
  try {
    const audit = await db.warehouseBackfillAudit.aggregate({
      _count: true,
      _sum: {
        rowCount: true, quantity: true, reservedQty: true, availableQty: true,
        inconsistentRows: true, crossBusinessRows: true, movementCount: true,
      },
    });
    console.log(JSON.stringify(audit, (_, value) => typeof value === "bigint" ? value.toString() : value, 2));
    if (audit._sum.inconsistentRows || audit._sum.crossBusinessRows) {
      console.error("The migration preserved legacy discrepancies. Review affected businesses before reconciling stock.");
      console.table(await db.warehouseBackfillAudit.findMany({
        where: { OR: [{ inconsistentRows: { gt: 0 } }, { crossBusinessRows: { gt: 0 } }] },
        select: { businessId: true, inconsistentRows: true, crossBusinessRows: true },
      }));
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
