import type { Logger } from "@/utils/logger";
import prisma from "@/utils/prisma";
import { redis } from "@/utils/redis";
import {
  checkMailboxClaim,
  getOtherCopiesWebhookUrls,
  isPrimaryCopy,
  takeOverMailbox,
} from "@/utils/outlook/mailbox-claim";
import { createManagedOutlookSubscription } from "@/utils/outlook/subscription-manager";

// Every copy's cron runs this every few minutes so the mailbox moves without a
// hand-run takeover. A backup takes over once the owner has missed
// OWNER_DOWN_CHECKS checks in a row, so a short blip moves nothing. The primary
// (MAILBOX_PRIMARY_HOST) takes the mailbox back as soon as it runs again.
export const OWNER_DOWN_CHECKS = 3;
const PROBE_TIMEOUT_MS = 10_000;

export async function autoSwitchMailboxes(logger: Logger) {
  const emailAccounts = await prisma.emailAccount.findMany({
    where: { account: { provider: "microsoft" } },
    select: { id: true },
  });

  const results = [];
  for (const { id: emailAccountId } of emailAccounts) {
    results.push({
      emailAccountId,
      ...(await autoSwitchMailbox({ emailAccountId, logger })),
    });
  }
  return results;
}

export async function moveMailboxHere({
  emailAccountId,
  logger,
}: {
  emailAccountId: string;
  logger: Logger;
}) {
  const { releasedHosts } = await takeOverMailbox({ emailAccountId, logger });
  const subscription = await createManagedOutlookSubscription({
    emailAccountId,
    logger,
    forceRefresh: true,
  });
  return { releasedHosts, watching: Boolean(subscription) };
}

async function autoSwitchMailbox({
  emailAccountId,
  logger,
}: {
  emailAccountId: string;
  logger: Logger;
}) {
  const missesKey = `outlook-mailbox-claim:owner-misses:${emailAccountId}`;
  const claim = await checkMailboxClaim({ emailAccountId, logger });

  if (claim.status === "owner") {
    await redis.del(missesKey);
    return { action: "owner" as const };
  }

  if (isPrimaryCopy()) {
    logger.info("Primary copy taking the mailbox back", {
      ownerHosts: claim.ownerHosts,
    });
    await redis.del(missesKey);
    return {
      action: "took-over" as const,
      ...(await moveMailboxHere({ emailAccountId, logger })),
    };
  }

  const ownerUrls = await getOtherCopiesWebhookUrls({ emailAccountId, logger });
  const answers = await Promise.all(ownerUrls.map(isReachable));
  if (answers.some(Boolean)) {
    await redis.del(missesKey);
    return { action: "standby" as const };
  }

  const misses = await redis.incr(missesKey);
  await redis.expire(missesKey, 3600);
  logger.warn("Mailbox owner did not answer", {
    ownerHosts: claim.ownerHosts,
    misses,
  });
  if (misses < OWNER_DOWN_CHECKS) {
    return { action: "standby" as const, ownerMisses: misses };
  }

  await redis.del(missesKey);
  return {
    action: "took-over" as const,
    ...(await moveMailboxHere({ emailAccountId, logger })),
  };
}

// A GET on a live copy's webhook gets a 4xx (it only accepts POST); a paused
// copy behind Tailscale Funnel gets a 5xx, and a machine that is off fails to
// connect.
async function isReachable(url: string) {
  try {
    const response = await fetch(url, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    return response.status < 500;
  } catch {
    // why: a failed connection is the answer here (the copy is down), not an error
    return false;
  }
}
