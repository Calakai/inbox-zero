// Copies one mailbox's rules between two self-hosted copies of Inbox Zero.
// Each side uses only its own database: the primary exports to a file, the file
// is carried across, and the backup imports it. See scripts/local/README.md.
//
// Run with: `pnpm --filter inbox-zero-ai exec tsx scripts/rule-sync.ts export <account email> <file>`
//      and: `pnpm --filter inbox-zero-ai exec tsx scripts/rule-sync.ts import <account email> <file>`

import "dotenv/config";
import { readFile, writeFile } from "node:fs/promises";
import prisma from "@/utils/prisma";
import {
  exportRules,
  importRules,
  ruleSnapshotSchema,
} from "@/utils/rule-sync";

async function main() {
  const [command, email, file] = process.argv.slice(2);
  if (!(command === "export" || command === "import") || !email || !file) {
    throw new Error("Usage: rule-sync.ts export|import <account email> <file>");
  }

  const account = await prisma.emailAccount.findUnique({
    where: { email },
    select: { id: true },
  });
  if (!account) throw new Error("No email account with that address here.");

  if (command === "export") {
    const snapshot = await exportRules(account.id);
    await writeFile(file, JSON.stringify(snapshot), { mode: 0o600 });
    console.log(`Exported ${snapshot.rules.length} rules.`);
    return;
  }

  const snapshot = ruleSnapshotSchema.parse(
    JSON.parse(await readFile(file, "utf8")),
  );
  const result = await importRules(account.id, snapshot);
  console.log(
    `Imported: ${result.created} created, ${result.updated} updated, ${result.deleted} deleted.`,
  );
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
