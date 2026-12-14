import type { PrismaClient } from "@prisma/client";
import { createDatabaseClient } from "./connection.cjs";

// Route bundles and development reloads share this process's connection pool.
const prismaProcess = globalThis as typeof globalThis & { seedPrisma?: PrismaClient };
const prisma = prismaProcess.seedPrisma ?? createDatabaseClient(process.env.DATABASE_URL);
prismaProcess.seedPrisma = prisma;

export default prisma;
