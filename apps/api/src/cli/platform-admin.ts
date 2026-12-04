/**
 * Bootstrap a P3 Hub platform admin (§5). The first admin can't be created through the API,
 * because only admins can grant admin access, so it's done on the server with this script.
 *
 *   pnpm --filter @p3/api platform:admin -- <email> [name]
 *
 * Existing account: it gets platform-admin access (password unchanged).
 * New account: set the password in PLATFORM_ADMIN_PASSWORD (12+ characters), so it never
 * appears in shell history as an argument.
 * Production (compiled into the image):
 *   docker compose run --rm -e PLATFORM_ADMIN_PASSWORD=... api node dist/cli/platform-admin.js <email> [name]
 */
import { PrismaClient } from '@prisma/client';
import argon2 from 'argon2';

const prisma = new PrismaClient();

async function main() {
  const [emailArg, ...nameParts] = process.argv.slice(2).filter((a) => a !== '--');
  const email = emailArg?.trim().toLowerCase();
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    throw new Error('Usage: pnpm --filter @p3/api platform:admin -- <email> [name]');
  }
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    await prisma.user.update({ where: { id: existing.id }, data: { isPlatformAdmin: true, disabledAt: null } });
    await prisma.auditLog.create({ data: { action: 'platform.admin.grant', entity: 'user', entityId: existing.id, diff: { email, via: 'cli' } } });
    console.log(`${email} is now a platform admin (existing account; sign in again to pick it up).`);
    return;
  }
  const password = process.env.PLATFORM_ADMIN_PASSWORD ?? '';
  if (password.length < 12) throw new Error('New account: set PLATFORM_ADMIN_PASSWORD (12+ characters)');
  const name = nameParts.join(' ').trim() || 'P3 Hub Admin';
  const user = await prisma.user.create({
    data: { email, name, isPlatformAdmin: true, passwordHash: await argon2.hash(password, { type: argon2.argon2id }) },
  });
  await prisma.auditLog.create({ data: { action: 'platform.admin.grant', entity: 'user', entityId: user.id, diff: { email, via: 'cli', created: true } } });
  console.log(`Created platform admin ${email}.`);
}

main()
  .catch((e) => {
    console.error((e as Error).message);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
