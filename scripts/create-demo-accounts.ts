/**
 * Create (or reset) one demo account per role, for live demos.
 *
 *   DEMO_PASSWORD='...' npm run demo:accounts
 *
 * Accounts: admin@, partner@, contributor@, user@ travelexplore.com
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
  { email: "admin@travelexplore.com", fullName: "Admin", role: UserRole.ADMIN },
  { email: "partner@travelexplore.com", fullName: "Partner", role: UserRole.PARTNER },
  { email: "contributor@travelexplore.com", fullName: "Contributor", role: UserRole.CONTRIBUTOR },
  { email: "user@travelexplore.com", fullName: "User", role: UserRole.USER },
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
