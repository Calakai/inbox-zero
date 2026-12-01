import type { Client } from "@microsoft/microsoft-graph-client";
import type { Subscription } from "@microsoft/microsoft-graph-types";
import { NextResponse } from "next/server";
import { env } from "@/env";
import { getOutlookClientForEmailId } from "@/utils/email-account-client";
import type { Logger } from "@/utils/logger";
import prisma from "@/utils/prisma";
import { redis } from "@/utils/redis";
import { getOutlookNotificationUrl } from "@/utils/outlook/watch";
import { withMicrosoftGraphWriteRetry } from "@/utils/outlook/retry";

// Each self-hosted copy points its Outlook webhook at its own address, and
// Microsoft lists every webhook the app holds for the mailbox. That list is the
// only state two copies with separate databases share, so it decides which copy
// owns the mailbox. The others stand by so rules never run twice. The answer
// is read fresh every time: a cached "owner" would let a copy that was just
// taken over keep running cron jobs alongside the new owner. The last answer
// is kept only as a fallback for when Microsoft can't be reached.

export type MailboxClaim =
  | { status: "owner" }
  | { status: "standby"; ownerHosts: string[] };

export async function checkMailboxClaim({
  emailAccountId,
  logger,
}: {
  emailAccountId: string;
  logger: Logger;
}): Promise<MailboxClaim> {
  const client = await getGraphClient(emailAccountId, logger);
  const subscriptions = await listLiveMessageSubscriptions(client);
  const ownUrl = getOutlookNotificationUrl().toString();

  const ownSubscriptions = subscriptions.filter(
    (subscription) => subscription.notificationUrl === ownUrl,
  );
  const otherHosts = [
    ...new Set(
      subscriptions
        .filter((subscription) => subscription.notificationUrl !== ownUrl)
        .map((subscription) => getHost(subscription.notificationUrl)),
    ),
  ];

  const claim = resolveClaim({
    ownHost: getHost(ownUrl),
    hasOwnSubscription: ownSubscriptions.length > 0,
    otherHosts,
    primaryHost: env.MAILBOX_PRIMARY_HOST,
  });

  if (claim.status === "standby" && ownSubscriptions.length > 0) {
    // Both copies held a webhook. The loser drops its own so the owner
    // stops seeing a conflict.
    logger.warn("Mailbox owned by another copy; dropping own webhook", {
      ownerHosts: claim.ownerHosts,
    });
    for (const subscription of ownSubscriptions) {
      await deleteSubscription(client, subscription.id, logger);
    }
  }

  return claim;
}

export async function takeOverMailbox({
  emailAccountId,
  logger,
}: {
  emailAccountId: string;
  logger: Logger;
}) {
  const client = await getGraphClient(emailAccountId, logger);
  const ownUrl = getOutlookNotificationUrl().toString();
  const others = (await listLiveMessageSubscriptions(client)).filter(
    (subscription) => subscription.notificationUrl !== ownUrl,
  );

  for (const subscription of others) {
    await deleteSubscription(client, subscription.id, logger);
  }

  return {
    releasedHosts: [...new Set(others.map((s) => getHost(s.notificationUrl)))],
  };
}

export function isPrimaryCopy() {
  const primaryHost = env.MAILBOX_PRIMARY_HOST;
  return (
    Boolean(primaryHost) &&
    getHost(getOutlookNotificationUrl().toString()) === primaryHost
  );
}

export async function getOtherCopiesWebhookUrls({
  emailAccountId,
  logger,
}: {
  emailAccountId: string;
  logger: Logger;
}) {
  const client = await getGraphClient(emailAccountId, logger);
  const ownUrl = getOutlookNotificationUrl().toString();
  return (await listLiveMessageSubscriptions(client))
    .map((subscription) => subscription.notificationUrl)
    .filter((url) => url !== ownUrl);
}

/**
 * Cron jobs act on mail without a webhook, so a copy that stands by must skip
 * them too. Returns a response to send instead when any Outlook mailbox on this
 * copy is owned elsewhere.
 */
export async function getStandbyResponse(logger: Logger) {
  const [first] = await getStandbyEmailAccounts(logger);
  if (!first) return null;

  return NextResponse.json({
    skipped: "standby",
    ownerHosts: first.ownerHosts,
  });
}

export async function getStandbyEmailAccounts(logger: Logger) {
  const emailAccounts = await prisma.emailAccount.findMany({
    where: { account: { provider: "microsoft" } },
    select: { id: true, userId: true },
  });

  const standby: { id: string; userId: string; ownerHosts: string[] }[] = [];

  for (const { id, userId } of emailAccounts) {
    const claim = await checkClaimOrFailOpen(id, logger);
    if (claim?.status === "standby") {
      logger.warn("Skipping cron job: mailbox owned by another copy", {
        emailAccountId: id,
        ownerHosts: claim.ownerHosts,
      });
      standby.push({ id, userId, ownerHosts: claim.ownerHosts });
    }
  }

  return standby;
}

export function resolveClaim({
  ownHost,
  hasOwnSubscription,
  otherHosts,
  primaryHost,
}: {
  ownHost: string;
  hasOwnSubscription: boolean;
  otherHosts: string[];
  primaryHost?: string;
}): MailboxClaim {
  if (otherHosts.length === 0) return { status: "owner" };
  if (!hasOwnSubscription) return { status: "standby", ownerHosts: otherHosts };

  // Both copies hold a webhook and must reach the same answer without talking
  // to each other: the configured primary keeps it, else the first host by name.
  if (ownHost === primaryHost) return { status: "owner" };
  if (primaryHost && otherHosts.includes(primaryHost))
    return { status: "standby", ownerHosts: otherHosts };
  const sorted = [...otherHosts].sort();
  if (ownHost < sorted[0]) return { status: "owner" };
  return { status: "standby", ownerHosts: otherHosts };
}

async function checkClaimOrFailOpen(
  emailAccountId: string,
  logger: Logger,
): Promise<MailboxClaim | null> {
  const key = `outlook-mailbox-claim:last:${emailAccountId}`;
  let claim: MailboxClaim;
  try {
    claim = await checkMailboxClaim({ emailAccountId, logger });
  } catch (error) {
    logger.warn("Failed to check mailbox claim", { emailAccountId, error });
    // A copy that last stood by keeps standing by. Failing open is only for a
    // copy with no earlier answer, so a lone copy still works offline.
    try {
      return (await redis.get<MailboxClaim>(key)) ?? null;
    } catch (redisError) {
      logger.warn("Failed to read last mailbox claim", { error: redisError });
      return null;
    }
  }
  try {
    await redis.set(key, claim);
  } catch (error) {
    logger.warn("Failed to store last mailbox claim", { error });
  }
  return claim;
}

async function getGraphClient(emailAccountId: string, logger: Logger) {
  const outlook = await getOutlookClientForEmailId({ emailAccountId, logger });
  return outlook.getClient();
}

async function listLiveMessageSubscriptions(client: Client) {
  const response: { value?: Subscription[] } = await client
    .api("/subscriptions")
    .get();
  const now = Date.now();

  return (response.value ?? []).flatMap((subscription) => {
    if (!subscription.id || !subscription.notificationUrl) return [];
    if (!isMessagesResource(subscription.resource)) return [];
    if (
      !subscription.expirationDateTime ||
      new Date(subscription.expirationDateTime).getTime() <= now
    )
      return [];
    return [
      { id: subscription.id, notificationUrl: subscription.notificationUrl },
    ];
  });
}

async function deleteSubscription(
  client: Client,
  subscriptionId: string,
  logger: Logger,
) {
  try {
    await withMicrosoftGraphWriteRetry(
      () => client.api(`/subscriptions/${subscriptionId}`).delete(),
      logger,
    );
  } catch (error) {
    logger.warn("Failed to delete Outlook subscription", {
      subscriptionId,
      error,
    });
  }
}

function isMessagesResource(resource: string | null | undefined) {
  const normalized = resource?.replace(/^\//, "").toLowerCase();
  if (!normalized) return false;
  return (
    normalized === "me/messages" || /^users\/[^/]+\/messages$/.test(normalized)
  );
}

function getHost(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
