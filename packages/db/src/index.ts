import { PrismaClient } from "@prisma/client";

export * from "@prisma/client";

// One client per process; PrismaClient opens its pool lazily on first query.
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };
export const prisma: PrismaClient = globalForPrisma.prisma ?? new PrismaClient();
if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;

export * from "./budget.js";
export * from "./artifacts.js";
export * from "./skills.js";
export * from "./crypto.js";
export * from "./llm-keys.js";
export * from "./workspaces.js";
export * from "./secrets.js";
export * from "./audit.js";
