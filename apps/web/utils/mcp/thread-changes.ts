import { z } from "zod";
import { mapWithConcurrency } from "@/utils/async";
import { SafeError } from "@/utils/error";
import { isMicrosoftProvider } from "@/utils/email/provider-types";
import type { resolveMcpEmailAccount } from "@/utils/mcp/account-selection";
import { OutlookThreadNotFoundError } from "@/utils/outlook/thread-helpers";
import { markFolderHeldMail } from "@/utils/redis/mcp-folder-held-mail";
import type { EmailLabel, EmailProvider } from "@/utils/email/types";
import type { Logger } from "@/utils/logger";

export const THREAD_BATCH_MAX = 100;
// Outlook allows 4 requests at a time per mailbox, and each thread takes
// several, so threads run 4 at a time.
const THREAD_BATCH_CONCURRENCY = 4;
// The failover proxy cancels a call after 120 s. Threads not started by 90 s
// are reported as not attempted so the model can send just those again.
const THREAD_BATCH_TIME_BUDGET_MS = 90_000;
const THREAD_FAILURE_REASON_MAX_LENGTH = 200;

export const threadTargetShape = {
  threadId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "threadId from search_inbox or read_thread, for one thread. For several, use threadIds instead.",
    ),
  threadIds: z
    .array(z.string().trim().min(1))
    .min(1)
    .max(THREAD_BATCH_MAX)
    .optional()
    .describe(
      `Up to ${THREAD_BATCH_MAX} threadIds from search_inbox, to change them all in one call instead of one call each. Give this or threadId, not both.`,
    ),
};

type McpEmailAccount = Awaited<ReturnType<typeof resolveMcpEmailAccount>>;
export type ThreadAction =
  | "archive"
  | "unarchive"
  | "trash"
  | "mark_read"
  | "mark_unread";

// The schema can't require one of two fields without a refinement, which
// models may not see, so the tools check it here.
export function pickThreadTarget({
  threadId,
  threadIds,
}: {
  threadId?: string;
  threadIds?: string[];
}) {
  if (threadId && threadIds)
    throw new SafeError(
      "Give threadId or threadIds, not both; nothing was changed.",
    );
  if (threadIds)
    return { kind: "many" as const, threadIds: [...new Set(threadIds)] };
  if (threadId) return { kind: "one" as const, threadId };
  throw new SafeError(
    "Give a threadId, or threadIds for several threads; nothing was changed.",
  );
}

// Runs one thread at a time per worker and never throws for a thread: a failure
// is reported against its thread so the others still go through.
export async function runThreadBatch<T>({
  threadIds,
  logger,
  run,
}: {
  threadIds: string[];
  logger: Logger;
  run: (threadId: string) => Promise<T>;
}) {
  const deadline = Date.now() + THREAD_BATCH_TIME_BUDGET_MS;
  const outcomes = await mapWithConcurrency(
    threadIds,
    THREAD_BATCH_CONCURRENCY,
    async (threadId): Promise<{ result: T } | { reason: string }> => {
      if (Date.now() > deadline)
        return {
          reason: "Not attempted: the call ran out of time. Send it again.",
        };
      try {
        return { result: await run(threadId) };
      } catch (error) {
        logger.warn("A thread in a batch could not be changed", { error });
        return { reason: threadFailureReason(error) };
      }
    },
  );

  const results: T[] = [];
  const done: string[] = [];
  const failed: Array<{ threadId: string; reason: string }> = [];
  outcomes.forEach((outcome, index) => {
    if ("reason" in outcome)
      failed.push({ threadId: threadIds[index], reason: outcome.reason });
    else {
      results.push(outcome.result);
      done.push(threadIds[index]);
    }
  });
  return { results, done, failed };
}

// A refusal says nothing changed; anything else may have failed partway.
function threadFailureReason(error: unknown) {
  if (error instanceof SafeError) return error.message;
  const message = (error instanceof Error ? error.message : String(error))
    .trim()
    .replace(/\.+$/, "")
    .slice(0, THREAD_FAILURE_REASON_MAX_LENGTH);
  return `${message}; this thread may be partly changed.`;
}

// A thread's moves can empty folders no tool showed the model, so every folder
// it leaves is recorded first, and a failed read or record stops that thread's
// move: otherwise the folder could be deleted without the user's yes.
async function recordThreadFolders({
  emailProvider,
  emailAccount,
  threadId,
  logger,
}: {
  emailProvider: EmailProvider;
  emailAccount: McpEmailAccount;
  threadId: string;
  logger: Logger;
}) {
  let folderIds: string[];
  try {
    folderIds = await emailProvider.getThreadFolderIds(threadId);
  } catch (error) {
    logger.warn("Could not read the folders a thread sits in", { error });
    throw new SafeError(
      "Not moved: could not check which folders this thread is in for the delete check; nothing was moved.",
    );
  }
  // The Outlook moves skip a thread with no messages without failing.
  if (folderIds.length === 0)
    throw new SafeError(
      "Not moved: the conversation was not found or has no messages; nothing was moved.",
    );
  const recorded = await Promise.all(
    folderIds.map((folderId) =>
      markFolderHeldMail({
        emailAccountId: emailAccount.id,
        folderId,
        logger,
      }),
    ),
  );
  if (recorded.includes(false))
    throw new SafeError(
      "Not moved: could not record this thread's folders for the delete check; nothing was moved.",
    );
}

export async function changeThread({
  emailProvider,
  emailAccount,
  threadId,
  action,
  requireAll,
  logger,
}: {
  emailProvider: EmailProvider;
  emailAccount: McpEmailAccount;
  threadId: string;
  action: ThreadAction;
  requireAll?: boolean;
  logger: Logger;
}) {
  // Archive, unarchive and trash move every message in the conversation. The
  // archive fallback for a rejected thread read still moves mail, so the record
  // has to come first and stop the move when it fails.
  if (
    isMicrosoftProvider(emailAccount.provider) &&
    action !== "mark_read" &&
    action !== "mark_unread"
  )
    await recordThreadFolders({
      emailProvider,
      emailAccount,
      threadId,
      logger,
    });

  try {
    // The summary claims the change, so the provider must fail rather than
    // return quietly when nothing changed.
    if (action === "archive")
      await emailProvider.archiveThread(threadId, emailAccount.email, {
        requireChange: true,
        ...(requireAll && { requireAll }),
      });
    else if (action === "unarchive")
      await emailProvider.unarchiveThread(threadId);
    else if (action === "trash")
      await emailProvider.trashThread(
        threadId,
        emailAccount.email,
        "automation",
      );
    else
      await emailProvider.markReadThread(threadId, action === "mark_read", {
        requireChange: true,
      });
  } catch (error) {
    // Nothing changed, so it reaches the client as a refusal.
    if (error instanceof OutlookThreadNotFoundError)
      throw new SafeError(error.message);
    throw error;
  }
}

export async function moveOneThread({
  emailProvider,
  emailAccount,
  threadId,
  folderId,
  requireAll,
  logger,
}: {
  emailProvider: EmailProvider;
  emailAccount: McpEmailAccount;
  threadId: string;
  folderId: string;
  requireAll?: boolean;
  logger: Logger;
}) {
  await recordThreadFolders({ emailProvider, emailAccount, threadId, logger });

  try {
    await emailProvider.moveThreadToFolder(
      threadId,
      emailAccount.email,
      folderId,
      { requireChange: true, ...(requireAll && { requireAll }) },
    );
  } catch (error) {
    if (error instanceof OutlookThreadNotFoundError)
      throw new SafeError(error.message);
    throw error;
  }
}

// Returns how many messages were labelled; removing a label counts none.
export async function labelOneThread({
  emailProvider,
  label,
  threadId,
  remove,
  requireAll,
}: {
  emailProvider: EmailProvider;
  label: EmailLabel;
  threadId: string;
  remove?: boolean;
  requireAll?: boolean;
}) {
  if (remove) {
    await emailProvider.removeThreadLabel(threadId, label.id, { requireAll });
    return 0;
  }

  const messages = await emailProvider.getThreadMessages(threadId);
  for (const message of messages) {
    await emailProvider.labelMessage({
      messageId: message.id,
      labelId: label.id,
      labelName: label.name,
    });
  }
  return messages.length;
}
