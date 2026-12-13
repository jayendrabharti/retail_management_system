const { PrismaPg } = require("@prisma/adapter-pg");
const { PrismaClient } = require("@prisma/client");

/** @param {string | undefined} connectionString */
function createDatabaseClient(connectionString) {
  if (!connectionString) throw new Error("Database connection URL is required");
  const schema = new URL(connectionString).searchParams.get("schema") ?? undefined;
  const adapter = new PrismaPg({ connectionString, connectionTimeoutMillis: 5000 }, { schema });
  return new PrismaClient({ adapter });
}

module.exports = { createDatabaseClient };
