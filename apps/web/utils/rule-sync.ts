import { z } from "zod";
import {
  ActionType,
  GroupItemSource,
  GroupItemType,
  LogicalOperator,
  SystemType,
} from "@/generated/prisma/enums";
import { Prisma } from "@/generated/prisma/client";
import prisma from "@/utils/prisma";

// Only the rule definitions travel. Learned-pattern provenance (the thread,
// message and reason behind each pattern) stays on the copy that learned it.
const groupItemSchema = z.object({
  type: z.nativeEnum(GroupItemType),
  value: z.string(),
  exclude: z.boolean(),
  source: z.nativeEnum(GroupItemSource).nullable(),
});

const actionSchema = z.object({
  type: z.nativeEnum(ActionType),
  label: z.string().nullable(),
  labelId: z.string().nullable(),
  subject: z.string().nullable(),
  content: z.string().nullable(),
  to: z.string().nullable(),
  cc: z.string().nullable(),
  bcc: z.string().nullable(),
  url: z.string().nullable(),
  folderName: z.string().nullable(),
  folderId: z.string().nullable(),
  delayInMinutes: z.number().int().nullable(),
  staticAttachments: z.unknown().nullable(),
  integrationName: z.string().nullable(),
  integrationToolName: z.string().nullable(),
  integrationArgs: z.unknown().nullable(),
});

const ruleSchema = z.object({
  name: z.string(),
  enabled: z.boolean(),
  runOnThreads: z.boolean(),
  conditionalOperator: z.nativeEnum(LogicalOperator),
  instructions: z.string().nullable(),
  from: z.string().nullable(),
  to: z.string().nullable(),
  subject: z.string().nullable(),
  body: z.string().nullable(),
  systemType: z.nativeEnum(SystemType).nullable(),
  promptText: z.string().nullable(),
  actions: z.array(actionSchema),
  group: z
    .object({
      name: z.string(),
      prompt: z.string().nullable(),
      items: z.array(groupItemSchema),
    })
    .nullable(),
});

export const ruleSnapshotSchema = z.object({
  version: z.literal(1),
  rules: z.array(ruleSchema),
});
export type RuleSnapshot = z.infer<typeof ruleSnapshotSchema>;

export async function exportRules(
  emailAccountId: string,
): Promise<RuleSnapshot> {
  const rules = await prisma.rule.findMany({
    where: { emailAccountId, organizationRuleId: null },
    // why: a fixed order, so the same rules export the same file on either copy.
    orderBy: { name: "asc" },
    select: {
      name: true,
      enabled: true,
      runOnThreads: true,
      conditionalOperator: true,
      instructions: true,
      from: true,
      to: true,
      subject: true,
      body: true,
      systemType: true,
      promptText: true,
      actions: {
        orderBy: [{ type: "asc" }, { label: "asc" }, { folderName: "asc" }],
        select: {
          type: true,
          label: true,
          labelId: true,
          subject: true,
          content: true,
          to: true,
          cc: true,
          bcc: true,
          url: true,
          folderName: true,
          folderId: true,
          delayInMinutes: true,
          staticAttachments: true,
          integrationName: true,
          integrationToolName: true,
          integrationArgs: true,
        },
      },
      group: {
        select: {
          name: true,
          prompt: true,
          items: {
            orderBy: [{ type: "asc" }, { value: "asc" }],
            select: { type: true, value: true, exclude: true, source: true },
          },
        },
      },
    },
  });
  return ruleSnapshotSchema.parse({ version: 1, rules });
}

// Makes this copy's rules match the snapshot. Rules are matched by system type,
// then by name, and updated in place so their run history stays linked; rules
// the snapshot no longer has are deleted. One transaction: all or nothing.
export async function importRules(
  emailAccountId: string,
  snapshot: RuleSnapshot,
): Promise<{ created: number; updated: number; deleted: number }> {
  const existing = await prisma.rule.findMany({
    where: { emailAccountId, organizationRuleId: null },
    select: { id: true, name: true, systemType: true, groupId: true },
  });

  const matched = new Map<string, (typeof existing)[number]>();
  for (const rule of snapshot.rules) {
    const match =
      existing.find(
        (e) => rule.systemType && e.systemType === rule.systemType,
      ) ?? existing.find((e) => e.name === rule.name && !e.systemType);
    if (match) matched.set(rule.name, match);
  }
  const keptIds = new Set([...matched.values()].map((rule) => rule.id));
  const removed = existing.filter((rule) => !keptIds.has(rule.id));

  const writes: Prisma.PrismaPromise<unknown>[] = [
    // A group deletes its rule with it, so removed rules go through their groups first.
    prisma.group.deleteMany({
      where: { id: { in: removed.flatMap((rule) => rule.groupId ?? []) } },
    }),
    prisma.rule.deleteMany({
      where: { id: { in: removed.map((rule) => rule.id) } },
    }),
  ];

  // why: a rule or group may take a name another one still holds until its own
  // update runs, so every kept rule and group gives up its name first.
  for (const match of matched.values()) {
    writes.push(
      prisma.rule.update({
        where: { id: match.id },
        data: { name: `rule-sync-${match.id}` },
      }),
    );
    if (match.groupId) {
      writes.push(
        prisma.group.update({
          where: { id: match.groupId },
          data: { name: `rule-sync-${match.groupId}` },
        }),
      );
    }
  }

  for (const rule of snapshot.rules) {
    const match = matched.get(rule.name);
    if (!match) continue;
    writes.push(
      prisma.rule.update({
        where: { id: match.id },
        data: {
          ...ruleData(rule),
          actions: {
            deleteMany: {},
            create: rule.actions.map((action) =>
              actionData(action, emailAccountId),
            ),
          },
          group: groupWrite(rule.group, match.groupId, emailAccountId),
        },
      }),
    );
    if (match.groupId && !rule.group) {
      writes.push(prisma.group.delete({ where: { id: match.groupId } }));
    }
  }

  for (const rule of snapshot.rules) {
    if (matched.has(rule.name)) continue;
    writes.push(
      prisma.rule.create({
        data: {
          ...ruleData(rule),
          emailAccount: { connect: { id: emailAccountId } },
          actions: {
            create: rule.actions.map((action) =>
              actionData(action, emailAccountId),
            ),
          },
          group: rule.group
            ? { create: groupData(rule.group, emailAccountId) }
            : undefined,
        },
      }),
    );
  }

  await prisma.$transaction(writes);
  return {
    created: snapshot.rules.length - matched.size,
    updated: matched.size,
    deleted: removed.length,
  };
}

function groupWrite(
  group: RuleSnapshot["rules"][number]["group"],
  existingGroupId: string | null,
  emailAccountId: string,
) {
  if (!group) return existingGroupId ? { disconnect: true } : undefined;
  if (!existingGroupId) return { create: groupData(group, emailAccountId) };
  return {
    update: {
      name: group.name,
      prompt: group.prompt,
      items: { deleteMany: {}, create: group.items },
    },
  };
}

function ruleData(rule: RuleSnapshot["rules"][number]) {
  const { actions: _actions, group: _group, ...data } = rule;
  return data;
}

function actionData(
  action: RuleSnapshot["rules"][number]["actions"][number],
  emailAccountId: string,
) {
  return {
    ...action,
    emailAccount: { connect: { id: emailAccountId } },
    staticAttachments: jsonOrNull(action.staticAttachments),
    integrationArgs: jsonOrNull(action.integrationArgs),
  };
}

function groupData(
  group: NonNullable<RuleSnapshot["rules"][number]["group"]>,
  emailAccountId: string,
) {
  return {
    emailAccount: { connect: { id: emailAccountId } },
    name: group.name,
    prompt: group.prompt,
    items: { create: group.items },
  };
}

function jsonOrNull(value: unknown) {
  return value === null || value === undefined
    ? Prisma.DbNull
    : (value as Prisma.InputJsonValue);
}
