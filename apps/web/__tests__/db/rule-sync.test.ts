import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import {
  ActionType,
  GroupItemSource,
  GroupItemType,
  SystemType,
} from "@/generated/prisma/enums";

const RUN_DB_TESTS = process.env.RUN_DB_TESTS;

// Two copies of Inbox Zero hold the same mailbox in separate databases. Here
// the primary and the backup are two accounts in one test database: the sync
// only ever reads one account and writes the other.
describe.skipIf(!RUN_DB_TESTS)(
  "rule sync between copies (real database)",
  { timeout: 30_000 },
  () => {
    let prisma: typeof import("@/utils/prisma").default;
    let sync: typeof import("@/utils/rule-sync");
    let primaryId: string;
    let backupId: string;

    const primaryEmail = "rule-sync-primary@example.com";
    const backupEmail = "rule-sync-backup@example.com";

    beforeAll(async () => {
      prisma = (await import("@/utils/prisma")).default;
      sync = await import("@/utils/rule-sync");
    });

    beforeEach(async () => {
      await prisma.user.deleteMany({
        where: { email: { in: [primaryEmail, backupEmail] } },
      });
      primaryId = await createEmailAccount(primaryEmail);
      backupId = await createEmailAccount(backupEmail);

      await prisma.rule.create({
        data: {
          name: "Newsletters",
          emailAccount: { connect: { id: primaryId } },
          instructions: "Newsletters and digests",
          actions: {
            create: [
              {
                type: ActionType.LABEL,
                label: "Newsletter",
                emailAccount: { connect: { id: primaryId } },
              },
              {
                type: ActionType.ARCHIVE,
                emailAccount: { connect: { id: primaryId } },
              },
            ],
          },
          group: {
            create: {
              name: "Newsletters",
              emailAccount: { connect: { id: primaryId } },
              items: {
                create: {
                  type: GroupItemType.FROM,
                  value: "news@example.org",
                  source: GroupItemSource.AI,
                  reason: "seen in a thread",
                  threadId: "thread-1",
                  messageId: "message-1",
                },
              },
            },
          },
        },
      });
      await prisma.rule.create({
        data: {
          name: "To Reply",
          systemType: SystemType.TO_REPLY,
          emailAccountId: primaryId,
          actions: {
            create: {
              type: ActionType.LABEL,
              label: "To Reply",
            },
          },
        },
      });
    });

    afterAll(async () => {
      await prisma.user.deleteMany({
        where: { email: { in: [primaryEmail, backupEmail] } },
      });
    });

    test("the backup ends up with the primary's rules, actions and learned patterns", async () => {
      await sync.importRules(backupId, await sync.exportRules(primaryId));

      expect(await sync.exportRules(backupId)).toEqual(
        await sync.exportRules(primaryId),
      );
    });

    test("the file carries no mail details behind a learned pattern", async () => {
      const file = JSON.stringify(await sync.exportRules(primaryId));

      expect(file).not.toContain("thread-1");
      expect(file).not.toContain("message-1");
      expect(file).not.toContain("seen in a thread");
      expect(file).not.toContain(primaryEmail);
    });

    test("a rule the backup already has is updated in place, so its history stays linked", async () => {
      const existing = await prisma.rule.create({
        data: {
          name: "Old name",
          systemType: SystemType.TO_REPLY,
          emailAccountId: backupId,
          actions: {
            create: { type: ActionType.ARCHIVE },
          },
        },
      });
      await prisma.executedRule.create({
        data: {
          emailAccountId: backupId,
          ruleId: existing.id,
          threadId: "t",
          messageId: "m",
          status: "APPLIED",
          automated: true,
        },
      });

      await sync.importRules(backupId, await sync.exportRules(primaryId));

      const updated = await prisma.rule.findUniqueOrThrow({
        where: { id: existing.id },
        include: { actions: true, executedRules: true },
      });
      expect(updated.name).toBe("To Reply");
      expect(updated.actions.map((a) => a.type)).toEqual([ActionType.LABEL]);
      expect(updated.executedRules).toHaveLength(1);
    });

    test("rules and learned patterns the primary no longer has are removed", async () => {
      await prisma.rule.create({
        data: {
          name: "Gone",
          emailAccount: { connect: { id: backupId } },
          group: {
            create: {
              name: "Gone",
              emailAccount: { connect: { id: backupId } },
            },
          },
        },
      });

      const result = await sync.importRules(
        backupId,
        await sync.exportRules(primaryId),
      );

      expect(result.deleted).toBe(1);
      expect(
        await prisma.group.count({
          where: { emailAccountId: backupId, name: "Gone" },
        }),
      ).toBe(0);
    });

    test("a name handed from one rule to another on the primary moves over on the backup", async () => {
      await sync.importRules(backupId, await sync.exportRules(primaryId));
      await prisma.rule.update({
        where: {
          emailAccountId_systemType: {
            emailAccountId: primaryId,
            systemType: SystemType.TO_REPLY,
          },
        },
        data: { name: "Waiting on reply" },
      });
      await prisma.rule.update({
        where: {
          name_emailAccountId: {
            name: "Newsletters",
            emailAccountId: primaryId,
          },
        },
        data: { name: "To Reply" },
      });

      await sync.importRules(backupId, await sync.exportRules(primaryId));

      expect(await sync.exportRules(backupId)).toEqual(
        await sync.exportRules(primaryId),
      );
    });

    test("importing the same file twice changes nothing the second time", async () => {
      const snapshot = await sync.exportRules(primaryId);
      await sync.importRules(backupId, snapshot);
      const result = await sync.importRules(backupId, snapshot);

      expect(result).toEqual({ created: 0, updated: 2, deleted: 0 });
      expect(await sync.exportRules(backupId)).toEqual(snapshot);
    });

    test("a rule whose learned patterns were dropped on the primary drops them on the backup", async () => {
      await sync.importRules(backupId, await sync.exportRules(primaryId));
      await prisma.group.deleteMany({ where: { emailAccountId: primaryId } });
      await prisma.rule.create({
        data: { name: "Newsletters", emailAccountId: primaryId },
      });

      await sync.importRules(backupId, await sync.exportRules(primaryId));

      expect(
        await prisma.group.count({ where: { emailAccountId: backupId } }),
      ).toBe(0);
      expect(
        await prisma.rule.count({
          where: { emailAccountId: backupId, name: "Newsletters" },
        }),
      ).toBe(1);
    });

    async function createEmailAccount(email: string) {
      const user = await prisma.user.create({ data: { email } });
      const account = await prisma.account.create({
        data: {
          userId: user.id,
          provider: "microsoft",
          providerAccountId: email,
          type: "oauth",
        },
      });
      const emailAccount = await prisma.emailAccount.create({
        data: { email, userId: user.id, accountId: account.id },
      });
      return emailAccount.id;
    }
  },
);
