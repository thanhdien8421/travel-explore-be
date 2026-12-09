import { PrismaClient } from "../generated/prisma/client.js"
import { PrismaPg } from "@prisma/adapter-pg";
import { logger, sqlLoggingEnabled } from "./logger.js";

if (process.env.NODE_ENV !== "production") {
  try {
    const dotenv = await import("dotenv");
    dotenv.config();
  } catch {}
}

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Add it to your .env file locally, or provide it as an environment variable in the deployment."
  );
}

// Each serverless instance gets its own pool; keep it small so concurrent
// instances do not exhaust the Supabase connection limit.
const adapter = new PrismaPg({
  connectionString,
  max: Number(process.env.PG_POOL_MAX) || 5,
  idleTimeoutMillis: 10_000,
});

// Queries are emitted as events so LOG_SQL=true can print them with their duration.
export const prisma = new PrismaClient({
  adapter,
  log: [{ emit: "event", level: "query" }],
});

if (sqlLoggingEnabled()) {
  prisma.$on("query", (event) => {
    logger.debug(`SQL ${event.duration}ms ${event.query}`, { params: event.params });
  });
}
