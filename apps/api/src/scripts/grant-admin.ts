import { readConfig } from "../config/env.js";
import { createDatabaseClient } from "../database/client.js";

// Provisioning امن: فقط با نام کاربری مشخص و از ترمینال اجرا می‌شود؛ هیچ مسیر عمومی یا «اولین کاربر» وجود ندارد.
async function main(): Promise<void> {
  const username = process.env.ADMIN_USERNAME?.trim().toLowerCase();
  if (!username) {
    console.error("ADMIN_USERNAME را تنظیم کنید. مثال: $env:ADMIN_USERNAME='my-user'; npm run admin:grant");
    process.exitCode = 1;
    return;
  }
  const config = readConfig();
  const prisma = createDatabaseClient(
    config.databaseUrl,
    config.databasePoolMax,
    config.databaseSslCaFile,
  );
  try {
    const user = await prisma.user.findUnique({ where: { username } });
    if (!user) {
      console.error(`کاربر «${username}» پیدا نشد.`);
      process.exitCode = 1;
      return;
    }
    await prisma.user.update({ where: { id: user.id }, data: { role: "ADMIN" } });
    console.info(`نقش ADMIN به کاربر «${username}» داده شد.`);
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error("Grant admin failed:", {
    name: error instanceof Error ? error.name : "UnknownError",
  });
  process.exitCode = 1;
});
