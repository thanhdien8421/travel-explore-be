/**
 * Create (or reset) one demo account per role, for live demos.
 *
 *   DEMO_PASSWORD='...' npm run demo:accounts
 *
 * Accounts: demo.admin@, demo.partner@, demo.contributor@, demo.user@ travelexplore.demo
 * Re-running resets their password, role and active flag; no other users are touched.
 * The password is never stored in the repo: pass it via DEMO_PASSWORD.
 */
import "dotenv/config";
import { prisma } from "../src/lib/prisma.ts";
import { hashPassword } from "../src/services/userService.ts";
import { UserRole } from "../src/generated/prisma/client.ts";

const password = process.env.DEMO_PASSWORD;
if (!password || password.length < 8) {
  console.error("Set DEMO_PASSWORD (at least 8 characters).");
  process.exit(1);
}

const accounts: Array<{ email: string; fullName: string; role: UserRole }> = [
  { email: "demo.admin@travelexplore.demo", fullName: "Demo Admin", role: UserRole.ADMIN },
  { email: "demo.partner@travelexplore.demo", fullName: "Demo Partner", role: UserRole.PARTNER },
  { email: "demo.contributor@travelexplore.demo", fullName: "Demo Contributor", role: UserRole.CONTRIBUTOR },
  { email: "demo.user@travelexplore.demo", fullName: "Demo User", role: UserRole.USER },
];

const passwordHash = await hashPassword(password);

for (const account of accounts) {
  await prisma.user.upsert({
    where: { email: account.email },
    create: { ...account, passwordHash, isActive: true },
    update: { fullName: account.fullName, role: account.role, passwordHash, isActive: true },
  });
  console.log(`ok  ${account.role.padEnd(11)} ${account.email}`);
}

await prisma.$disconnect();
