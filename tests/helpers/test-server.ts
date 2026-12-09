/**
 * Boots the Express app on a random local port WITHOUT a database connection.
 *
 * DATABASE_URL points at a closed local port, so a test that accidentally reaches
 * Prisma fails fast instead of touching the real Supabase database. Only use this
 * for behaviour that is decided before any query runs (auth, validation, CORS, ...).
 */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import jwt from "jsonwebtoken";

export const TEST_JWT_SECRET = "test-secret-for-api-tests";
export const TEST_FRONTEND_ORIGIN = "https://allowed.example.com";

// Must be set before the app (and dotenv inside it) is imported: dotenv never
// overrides variables that already exist.
process.env.DATABASE_URL = "postgresql://nobody:nothing@127.0.0.1:1/none";
process.env.JWT_SECRET = TEST_JWT_SECRET;
process.env.FRONTEND_URL = TEST_FRONTEND_ORIGIN;
process.env.LOG_REQUESTS = "false";

export async function startTestServer(): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const { default: app } = await import("../../src/app.ts");
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

export function tokenFor(role: "ADMIN" | "PARTNER" | "CONTRIBUTOR" | "USER", id = "00000000-0000-4000-8000-000000000001") {
  return jwt.sign({ id, role }, TEST_JWT_SECRET, { expiresIn: "5m" });
}
