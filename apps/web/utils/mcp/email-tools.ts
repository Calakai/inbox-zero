import chunk from "lodash/chunk";
import { z } from "zod";
import { runRulesOnMessage } from "@/utils/ai/choose-rule/run-rules-on-message";
import { extractEmailAddress, extractEmailAddresses } from "@/utils/email";
import { createEmailProvider } from "@/utils/email/provider";
import { SafeError } from "@/utils/error";
import { isMicrosoftProvider } from "@/utils/email/provider-types";
import { getEmailForLLM } from "@/utils/get-email-from-message";
import { emailToContent } from "@/utils/mail";
import { resolveMcpEmailAccount } from "@/utils/mcp/account-selection";
import { extractMailFacts } from "@/utils/mcp/mail-facts";
import {
  NEXT_PAGE_HINT,
  SEARCH_INBOX_DEFAULT_RESULTS,
  SEARCH_INBOX_MAX_RESULTS,
  SEARCH_PAGE_SIZE,
  searchPages,
} from "@/utils/mcp/search-pages";
import {
  archiveFolderSummary,
  createDraftSummary,
  deleteFolderSummary,
  labelThreadsSummary,
  labelThreadSummary,
  markReadSummary,
  moveFolderToInboxSummary,
  moveThreadsSummary,
  moveThreadSummary,
  runRulesSummary,
  updateThreadsSummary,
  updateThreadSummary,
} from "@/utils/mcp/summaries";
import {
  changeThread,
  labelOneThread,
  moveOneThread,
  pickThreadTarget,
  runThreadBatch,
  THREAD_BATCH_MAX,
  threadTargetShape,
  type ThreadAction,
} from "@/utils/mcp/thread-changes";
import {
  FOLDER_SEPARATOR,
  flattenOutlookFolders,
  type OutlookFolder,
} from "@/utils/outlook/folders";
import { checkRateLimit, createRateLimitKey } from "@/utils/rate-limit";
import {
  markFolderHeldMail,
  markFoldersSeenHoldingMail,
  wasFolderRecentlyHeldMail,
} from "@/utils/redis/mcp-folder-held-mail";
import { textToHtmlParagraphs } from "@/utils/string";
import type { EmailProvider } from "@/utils/email/types";
import type { Logger } from "@/utils/logger";
import type { ParsedMessage } from "@/utils/types";

const READ_THREAD_MAX_MESSAGES = 20;
const READ_MESSAGE_MAX_LENGTH = 4000;
const LABEL_NAMES_IN_ERROR = 50;
const ARCHIVE_FOLDER_MAX_MESSAGES = 1000;
const MOVE_TO_INBOX_CHUNK_SIZE = 20;
const MARK_READ_CHUNK_SIZE = 20;
// Each delete takes one call, so a model that misreads a vague follow-up can
// walk the whole folder list; the cap stops it after a couple.
const FOLDER_DELETE_LIMIT = { limit: 2, windowSeconds: 10 * 60 };

export const mcpAccountSelectorShape = {
  emailAccountId: z.string().optional(),
  emailAddress: z.string().email().optional(),
};

export const searchInboxInputShape = {
  ...mcpAccountSelectorShape,
  query: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "Search query using the mailbox provider's search syntax (Gmail or Outlook). Required unless folderId is given.",
    ),
  folderId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "Folder name or folderId, as list_folders shows them; prefer the name, since IDs are long and easy to miscopy. Limits results to that Outlook folder; without a query it lists the folder's mail, newest first.",
    ),
  maxResults: z
    .number()
    .int()
    .min(1)
    .max(SEARCH_INBOX_MAX_RESULTS)
    .optional()
    .describe(
      `How many results to return, default ${SEARCH_INBOX_DEFAULT_RESULTS}, at most ${SEARCH_INBOX_MAX_RESULTS}. Results come in pages of ${SEARCH_PAGE_SIZE}, so a number above ${SEARCH_PAGE_SIZE} rounds down to a whole number of pages. A large page is heavy to read; ask for only what the task needs.`,
    ),
  pageToken: z
    .string()
    .optional()
    .describe(
      "nextPageToken from the previous search_inbox call, to get the next page of the same search.",
    ),
};

export const readThreadInputShape = {
  ...mcpAccountSelectorShape,
  threadId: z.string().trim().min(1).describe("Thread ID from search_inbox."),
  maxMessages: z.number().int().min(1).max(READ_THREAD_MAX_MESSAGES).optional(),
};

export const createDraftInputShape = {
  ...mcpAccountSelectorShape,
  to: z
    .string()
    .trim()
    .min(1)
    .describe("Recipient email address or comma-separated addresses."),
  subject: z.string().trim().min(1).max(300),
  body: z
    .string()
    .trim()
    .min(1)
    .describe(
      "Draft body. Plain text is converted to HTML. This creates a mailbox draft and does not send.",
    ),
  replyToMessageId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "messageId from search_inbox or read_thread. Set it to save the draft as a reply in that message's thread; omit it for a new message.",
    ),
};

export const updateThreadInputShape = {
  ...mcpAccountSelectorShape,
  ...threadTargetShape,
  threadIds: threadTargetShape.threadIds.describe(
    `Up to ${THREAD_BATCH_MAX} threadIds from search_inbox, to archive them all in one call. Only with action archive. Give this or threadId, not both.`,
  ),
  action: z
    .enum(["archive", "unarchive", "trash", "mark_read", "mark_unread"])
    .describe(
      "archive moves the thread out of the inbox (nothing is deleted); unarchive moves it back; trash moves it to Deleted Items (Outlook) or Trash (Gmail), where it can still be restored; mark_read and mark_unread set its read state.",
    ),
};

export const labelThreadInputShape = {
  ...mcpAccountSelectorShape,
  ...threadTargetShape,
  labelName: z
    .string()
    .trim()
    .min(1)
    .describe(
      "Name of an existing label (Outlook category or Gmail label), matched exactly.",
    ),
  remove: z
    .boolean()
    .optional()
    .describe("true removes the label from the thread; omit to add it."),
};

export const runRulesInputShape = {
  ...mcpAccountSelectorShape,
  messageId: z
    .string()
    .trim()
    .min(1)
    .describe("messageId from search_inbox or read_thread."),
  apply: z
    .boolean()
    .describe(
      "false previews which rule would match and its actions without changing anything. true runs the matched rule's actions.",
    ),
};

export const listFoldersInputShape = mcpAccountSelectorShape;

const folderInputShape = {
  ...mcpAccountSelectorShape,
  folderId: z
    .string()
    .trim()
    .min(1)
    .describe(
      "Folder name or folderId, as list_folders shows them; prefer the name, since IDs are long and easy to miscopy.",
    ),
};

export const archiveFolderInputShape = folderInputShape;

export const moveThreadInputShape = {
  ...mcpAccountSelectorShape,
  ...threadTargetShape,
  folderId: z
    .string()
    .trim()
    .min(1)
    .describe(
      "Destination folder name or folderId, as list_folders shows them; prefer the name. Must be a custom folder: use update_thread for Archive, Inbox or Deleted Items.",
    ),
};

export const moveFolderToInboxInputShape = folderInputShape;

export const markReadInputShape = {
  ...mcpAccountSelectorShape,
  folderId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "Folder name or folderId, as list_folders shows them; system folders such as Inbox are allowed. Give this, sender, or both.",
    ),
  sender: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "One sender's exact email address, matched across the whole mailbox (or within folderId when given).",
    ),
  read: z
    .boolean()
    .optional()
    .describe("false marks the emails unread instead; omit to mark them read."),
};

export const deleteFolderInputShape = {
  ...folderInputShape,
  userConfirmed: z
    .boolean()
    .optional()
    .describe(
      "Set true only after the user has said yes to deleting this folder; the client may ask the user to approve the call. Required when the folder held email or subfolders until recently.",
    ),
};

export async function searchInboxForMcp({
  userId,
  query,
  folderId,
  maxResults,
  pageToken,
  emailAccountId,
  emailAddress,
  logger,
}: {
  userId: string;
  query?: string;
  folderId?: string;
  maxResults?: number;
  pageToken?: string;
  emailAccountId?: string;
  emailAddress?: string;
  logger: Logger;
}) {
  if (!query && !folderId)
    throw new SafeError("Give a query or folderId to search.");

  const emailAccount = await resolveMcpEmailAccount({
    userId,
    emailAccountId,
    emailAddress,
  });
  if (folderId && !isMicrosoftProvider(emailAccount.provider))
    throw new SafeError(
      "folderId is only available for Outlook accounts. Gmail uses labels; search with a label: query instead.",
    );

  const emailProvider = await createEmailProvider({
    emailAccountId: emailAccount.id,
    provider: emailAccount.provider,
    logger,
  });
  const folder = folderId
    ? findFolder(
        flattenOutlookFolders(await emailProvider.getFolders()),
        folderId,
      )
    : undefined;
  const searchResult = await searchPages(emailProvider, {
    query: query ?? "",
    folderId: folder?.id,
    limit: maxResults ?? SEARCH_INBOX_DEFAULT_RESULTS,
    pageToken,
  });

  // Seeing mail in a folder is how a model finds what to remove one by one,
  // whether it searched that folder or the whole mailbox. A whole-mailbox hit
  // may sit in a system folder; delete_folder refuses those anyway.
  const seenFolderIds = folder
    ? folder.systemType || searchResult.messages.length === 0
      ? []
      : [folder.id]
    : [
        ...new Set(
          searchResult.messages.flatMap(({ parentFolderId }) =>
            parentFolderId ? [parentFolderId] : [],
          ),
        ),
      ];
  await markFoldersSeenHoldingMail({
    emailAccountId: emailAccount.id,
    folderIds: seenFolderIds,
    logger,
  });

  return {
    emailAccount,
    query,
    folderId: folder?.id,
    nextPageToken: searchResult.nextPageToken,
    hasMore: Boolean(searchResult.nextPageToken),
    ...(searchResult.nextPageToken ? { nextPage: NEXT_PAGE_HINT } : {}),
    messages: searchResult.messages.map(toSearchResultMessage),
  };
}

export async function readThreadForMcp({
  userId,
  threadId,
  maxMessages,
  emailAccountId,
  emailAddress,
  logger,
}: {
  userId: string;
  threadId: string;
  maxMessages?: number;
  emailAccountId?: string;
  emailAddress?: string;
  logger: Logger;
}) {
  const emailAccount = await resolveMcpEmailAccount({
    userId,
    emailAccountId,
    emailAddress,
  });
  const emailProvider = await createEmailProvider({
    emailAccountId: emailAccount.id,
    provider: emailAccount.provider,
    logger,
  });
  const messages = await emailProvider.getThreadMessages(threadId);
  const limit = maxMessages ?? 10;
  const selected = messages.slice(-limit);

  return {
    emailAccount,
    threadId,
    truncated: messages.length > selected.length,
    messages: selected.map(toThreadMessage),
  };
}

export async function createDraftForMcp({
  userId,
  to,
  subject,
  body,
  replyToMessageId,
  emailAccountId,
  emailAddress,
  logger,
}: {
  userId: string;
  to: string;
  subject: string;
  body: string;
  replyToMessageId?: string;
  emailAccountId?: string;
  emailAddress?: string;
  logger: Logger;
}) {
  const emailAccount = await resolveMcpEmailAccount({
    userId,
    emailAccountId,
    emailAddress,
  });
  const emailProvider = await createEmailProvider({
    emailAccountId: emailAccount.id,
    provider: emailAccount.provider,
    logger,
  });
  const draft = await emailProvider.createDraft({
    to,
    subject,
    messageHtml: bodyToHtml(body),
    replyToMessageId,
  });
  if (!draft.id) {
    throw new Error("Mailbox draft could not be created.");
  }

  return {
    summary: createDraftSummary({ to, reply: Boolean(replyToMessageId) }),
    emailAccount,
    draftId: draft.id,
    to,
    subject,
    replyToMessageId: replyToMessageId ?? null,
    sent: false,
  };
}

export async function updateThreadForMcp({
  userId,
  threadId,
  threadIds,
  action,
  emailAccountId,
  emailAddress,
  logger,
}: {
  userId: string;
  threadId?: string;
  threadIds?: string[];
  action: ThreadAction;
  emailAccountId?: string;
  emailAddress?: string;
  logger: Logger;
}) {
  const target = pickThreadTarget({ threadId, threadIds });
  // One approval stands for every email in a list, so a list never reaches trash.
  if (target.kind === "many" && action !== "archive")
    throw new SafeError(
      "threadIds works only with archive; send one threadId for any other action. Nothing was changed.",
    );
  const emailAccount = await resolveMcpEmailAccount({
    userId,
    emailAccountId,
    emailAddress,
  });
  const emailProvider = await createEmailProvider({
    emailAccountId: emailAccount.id,
    provider: emailAccount.provider,
    logger,
  });
  const trashFolder = isMicrosoftProvider(emailAccount.provider)
    ? "Deleted Items"
    : "Trash";
  const change = (id: string) =>
    changeThread({
      emailProvider,
      emailAccount,
      threadId: id,
      action,
      requireAll: target.kind === "many",
      logger,
    });

  if (target.kind === "one") {
    await change(target.threadId);
    return {
      summary: updateThreadSummary({ action, trashFolder }),
      emailAccount,
      threadId: target.threadId,
      action,
      applied: true,
    };
  }

  const { done, failed } = await runThreadBatch({
    threadIds: target.threadIds,
    logger,
    run: change,
  });
  return {
    summary: updateThreadsSummary({
      action,
      trashFolder,
      total: target.threadIds.length,
      failedThreadIds: failed.map((thread) => thread.threadId),
    }),
    emailAccount,
    action,
    requested: target.threadIds.length,
    done,
    failed,
  };
}

export async function moveThreadForMcp({
  userId,
  threadId,
  threadIds,
  folderId,
  emailAccountId,
  emailAddress,
  logger,
}: {
  userId: string;
  threadId?: string;
  threadIds?: string[];
  folderId: string;
  emailAccountId?: string;
  emailAddress?: string;
  logger: Logger;
}) {
  const target = pickThreadTarget({ threadId, threadIds });
  const { emailAccount, emailProvider, folders } =
    await getOutlookFoldersForMcp({
      userId,
      emailAccountId,
      emailAddress,
      logger,
    });

  const folder = findFolder(folders, folderId);
  if (folder.systemType)
    throw new SafeError(
      `Not moved: "${folder.path}" is a system folder; use update_thread to archive, unarchive or trash.`,
    );
  const listBlocker =
    target.kind === "many" && getListMoveBlocker(folders, folder);
  if (listBlocker)
    throw new SafeError(`Not moved: ${listBlocker}; nothing was moved.`);

  const move = (id: string) =>
    moveOneThread({
      emailProvider,
      emailAccount,
      threadId: id,
      folderId: folder.id,
      requireAll: target.kind === "many",
      logger,
    });

  if (target.kind === "one") {
    await move(target.threadId);
    return {
      summary: moveThreadSummary({ path: folder.path }),
      emailAccount,
      threadId: target.threadId,
      folderId: folder.id,
      path: folder.path,
      applied: true,
    };
  }

  const { done, failed } = await runThreadBatch({
    threadIds: target.threadIds,
    logger,
    run: move,
  });
  return {
    summary: moveThreadsSummary({
      path: folder.path,
      total: target.threadIds.length,
      failedThreadIds: failed.map((thread) => thread.threadId),
    }),
    emailAccount,
    folderId: folder.id,
    path: folder.path,
    requested: target.threadIds.length,
    done,
    failed,
  };
}

export async function labelThreadForMcp({
  userId,
  threadId,
  threadIds,
  labelName,
  remove,
  emailAccountId,
  emailAddress,
  logger,
}: {
  userId: string;
  threadId?: string;
  threadIds?: string[];
  labelName: string;
  remove?: boolean;
  emailAccountId?: string;
  emailAddress?: string;
  logger: Logger;
}) {
  const target = pickThreadTarget({ threadId, threadIds });
  const emailAccount = await resolveMcpEmailAccount({
    userId,
    emailAccountId,
    emailAddress,
  });
  const emailProvider = await createEmailProvider({
    emailAccountId: emailAccount.id,
    provider: emailAccount.provider,
    logger,
  });

  const label = await emailProvider.getLabelByName(labelName);
  if (!label) {
    const labels = await emailProvider.getLabels();
    const names = labels.map((l) => l.name).slice(0, LABEL_NAMES_IN_ERROR);
    throw new SafeError(
      `Label "${labelName}" not found. Existing labels: ${names.join(", ") || "none"}.`,
    );
  }

  // Gmail's system labels include Trash and Spam.
  if (target.kind === "many" && label.type === "system")
    throw new SafeError(
      `Not changed: "${label.name}" is a system label, which a list cannot add or remove; nothing was changed.`,
    );

  const labelOne = (id: string) =>
    labelOneThread({
      emailProvider,
      label,
      threadId: id,
      remove,
      requireAll: target.kind === "many",
    });

  if (target.kind === "one") {
    const labelled = await labelOne(target.threadId);
    return {
      summary: labelThreadSummary({
        labelName: label.name,
        removed: Boolean(remove),
        messages: labelled,
      }),
      emailAccount,
      threadId: target.threadId,
      labelName: label.name,
      removed: Boolean(remove),
      applied: true,
    };
  }

  const { results, done, failed } = await runThreadBatch({
    threadIds: target.threadIds,
    logger,
    run: async (id) => {
      const notFound = new SafeError(
        "Conversation not found or it has no messages.",
      );
      // Outlook removes a label from the messages it finds, so a wrong ID finds
      // none and would pass as done.
      if (remove && (await emailProvider.getThreadMessages(id)).length === 0)
        throw notFound;
      const labelled = await labelOne(id);
      if (!remove && labelled === 0) throw notFound;
      return labelled;
    },
  });
  return {
    summary: labelThreadsSummary({
      labelName: label.name,
      removed: Boolean(remove),
      total: target.threadIds.length,
      messages: results.reduce((sum, labelled) => sum + labelled, 0),
      failedThreadIds: failed.map((thread) => thread.threadId),
    }),
    emailAccount,
    labelName: label.name,
    removed: Boolean(remove),
    requested: target.threadIds.length,
    done,
    failed,
  };
}

export async function listFoldersForMcp({
  userId,
  emailAccountId,
  emailAddress,
  logger,
}: {
  userId: string;
  emailAccountId?: string;
  emailAddress?: string;
  logger: Logger;
}) {
  const { emailAccount, folders } = await getOutlookFoldersForMcp({
    userId,
    emailAccountId,
    emailAddress,
    logger,
  });

  await markFoldersSeenHoldingMail({
    emailAccountId: emailAccount.id,
    folderIds: folders.filter(isCustomFolderWithContent).map(({ id }) => id),
    logger,
  });

  return {
    emailAccount,
    folders: folders.map((folder) => {
      const blocker = getFolderDeleteBlocker(folder);
      return {
        folderId: folder.id,
        path: folder.path,
        total: folder.totalItemCount ?? 0,
        unread: folder.unreadItemCount ?? 0,
        subfolders: subfolderCount(folder),
        ...(folder.systemType ? { systemType: folder.systemType } : {}),
        canDelete: blocker === null,
        ...(blocker ? { deleteBlockedReason: blocker } : {}),
      };
    }),
  };
}

export async function deleteFolderForMcp({
  userId,
  folderId,
  userConfirmed,
  emailAccountId,
  emailAddress,
  logger,
}: {
  userId: string;
  folderId: string;
  userConfirmed?: boolean;
  emailAccountId?: string;
  emailAddress?: string;
  logger: Logger;
}) {
  const { emailAccount, emailProvider, folders } =
    await getOutlookFoldersForMcp({
      userId,
      emailAccountId,
      emailAddress,
      logger,
    });

  const folder = findFolder(folders, folderId);

  // Enforced here rather than in the tool description, so a client that skips
  // list_folders still cannot delete mail along with a folder.
  const blocker = getFolderDeleteBlocker(folder);
  if (blocker) {
    // It refuses anyway, so a lost record changes nothing here.
    if (isCustomFolderWithContent(folder))
      await markFoldersSeenHoldingMail({
        emailAccountId: emailAccount.id,
        folderIds: [folder.id],
        logger,
      });
    throw new SafeError(`Not deleted: "${folder.path}" ${blocker}.`);
  }

  // A model can empty a folder and delete it in one go, so a folder that held
  // mail until recently needs the user's yes, which the client collects.
  if (
    userConfirmed !== true &&
    (await wasFolderRecentlyHeldMail({
      emailAccountId: emailAccount.id,
      folderId: folder.id,
      logger,
    }))
  )
    throw new SafeError(
      `Not deleted: "${folder.path}" held email or subfolders until recently (now moved). Ask the user first; delete it only after they say yes, by calling delete_folder again with userConfirmed: true.`,
    );

  const budget = await checkRateLimit({
    rule: {
      key: createRateLimitKey([
        "rate-limit",
        "mcp",
        "folder-delete",
        emailAccount.id,
      ]),
      ...FOLDER_DELETE_LIMIT,
    },
    logger,
  });
  if (budget.limited)
    throw new SafeError(
      `Not deleted: "${folder.path}". At most ${FOLDER_DELETE_LIMIT.limit} folders can be deleted every ${FOLDER_DELETE_LIMIT.windowSeconds / 60} minutes. Tell the user which folders are left; they can delete them in Outlook or ask again later.`,
    );

  // Recorded before deleting: a failed record must not leave the parent
  // deletable without the user's yes.
  const parent = folders.find((candidate) =>
    candidate.childFolders.some((child) => child.id === folder.id),
  );
  if (
    parent &&
    !(await markFolderHeldMail({
      emailAccountId: emailAccount.id,
      folderId: parent.id,
      logger,
    }))
  )
    throw new SafeError(
      `Not deleted: could not record "${parent.path}" for the delete check; nothing was deleted.`,
    );

  await emailProvider.deleteFolder(folder.id);
  logger.info("Deleted empty folder via MCP", { folderId: folder.id });

  return {
    summary: deleteFolderSummary(folder.path),
    emailAccount,
    folderId: folder.id,
    path: folder.path,
    deleted: true,
  };
}

export async function archiveFolderForMcp({
  userId,
  folderId,
  emailAccountId,
  emailAddress,
  logger,
}: {
  userId: string;
  folderId: string;
  emailAccountId?: string;
  emailAddress?: string;
  logger: Logger;
}) {
  const { emailAccount, emailProvider, folders } =
    await getOutlookFoldersForMcp({
      userId,
      emailAccountId,
      emailAddress,
      logger,
    });

  const folder = findFolder(folders, folderId);
  if (folder.systemType)
    throw new SafeError(`Not archived: "${folder.path}" is a system folder.`);

  const { messages, pageToken } = await collectFolderMessages(emailProvider, {
    folderId: folder.id,
  });
  // Only this folder's messages move, so a thread's replies elsewhere stay put.
  const threads = new Map<string, string[]>();
  for (const message of messages) {
    threads.set(message.threadId, [
      ...(threads.get(message.threadId) ?? []),
      message.id,
    ]);
  }
  const collected = messages.length;

  // Recorded before anything moves: if the record fails, the folder could
  // later be deleted without the user's yes.
  if (
    messages.length > 0 &&
    !(await markFolderHeldMail({
      emailAccountId: emailAccount.id,
      folderId: folder.id,
      logger,
    }))
  )
    throw new SafeError(
      `Not archived: could not record "${folder.path}" for the delete check; nothing was moved.`,
    );

  const result = await emailProvider.bulkArchiveThreads(
    [...threads].map(([threadId, messageIds]) => ({ threadId, messageIds })),
    emailAccount.email,
  );
  const failed = new Set(result.failedThreadIds);
  const archived = [...threads]
    .filter(([threadId]) => !failed.has(threadId))
    .reduce((sum, [, messageIds]) => sum + messageIds.length, 0);
  logger.info("Archived folder via MCP", {
    folderId: folder.id,
    archived,
    failedThreads: failed.size,
  });

  const failedCount = collected - archived;
  const moreLeft = Boolean(pageToken);

  return {
    summary: archiveFolderSummary({
      path: folder.path,
      archived,
      failed: failedCount,
      moreLeft,
    }),
    emailAccount,
    folderId: folder.id,
    path: folder.path,
    archived,
    failed: failedCount,
    moreLeft,
  };
}

export async function moveFolderToInboxForMcp({
  userId,
  folderId,
  emailAccountId,
  emailAddress,
  logger,
}: {
  userId: string;
  folderId: string;
  emailAccountId?: string;
  emailAddress?: string;
  logger: Logger;
}) {
  const { emailAccount, emailProvider, folders } =
    await getOutlookFoldersForMcp({
      userId,
      emailAccountId,
      emailAddress,
      logger,
    });

  const folder = findFolder(folders, folderId);
  if (folder.systemType)
    throw new SafeError(`Not moved: "${folder.path}" is a system folder.`);

  const { messages, pageToken } = await collectFolderMessages(emailProvider, {
    folderId: folder.id,
  });

  // Recorded before anything moves: if the record fails, the folder could
  // later be deleted without the user's yes.
  if (
    messages.length > 0 &&
    !(await markFolderHeldMail({
      emailAccountId: emailAccount.id,
      folderId: folder.id,
      logger,
    }))
  )
    throw new SafeError(
      `Not moved: could not record "${folder.path}" for the delete check; nothing was moved.`,
    );

  // unarchiveMessages moves each message to the inbox from any folder and
  // throws on the first failure, so a failed chunk is retried one by one to
  // count exactly what stayed behind.
  let moved = 0;
  for (const ids of chunk(
    messages.map((message) => message.id),
    MOVE_TO_INBOX_CHUNK_SIZE,
  )) {
    try {
      await emailProvider.unarchiveMessages(ids);
      moved += ids.length;
    } catch (error) {
      logger.warn("Moving a chunk to the inbox failed; retrying one by one", {
        error,
      });
      for (const id of ids) {
        try {
          await emailProvider.unarchiveMessages([id]);
          moved++;
        } catch {
          // Counted as failed below.
        }
      }
    }
  }
  const failed = messages.length - moved;
  const moreLeft = Boolean(pageToken);
  logger.info("Moved folder to inbox via MCP", {
    folderId: folder.id,
    moved,
    failed,
  });

  return {
    summary: moveFolderToInboxSummary({
      path: folder.path,
      moved,
      failed,
      moreLeft,
    }),
    emailAccount,
    folderId: folder.id,
    path: folder.path,
    moved,
    failed,
    moreLeft,
  };
}

export async function markReadForMcp({
  userId,
  folderId,
  sender,
  read = true,
  emailAccountId,
  emailAddress,
  logger,
}: {
  userId: string;
  folderId?: string;
  sender?: string;
  read?: boolean;
  emailAccountId?: string;
  emailAddress?: string;
  logger: Logger;
}) {
  if (!folderId && !sender)
    throw new SafeError(
      "Not marked: give a folderId or sender; nothing was changed.",
    );
  // An empty sender filter would match the whole mailbox.
  const fromEmail = sender ? extractEmailAddress(sender) : undefined;
  if (sender && !fromEmail)
    throw new SafeError(
      `Not marked: "${sender}" is not an email address. Find the sender's address with search_inbox first; nothing was changed.`,
    );
  if (sender && extractEmailAddresses(sender).length > 1)
    throw new SafeError(
      "Not marked: give one sender address per call; nothing was changed.",
    );

  const emailAccount = await resolveMcpEmailAccount({
    userId,
    emailAccountId,
    emailAddress,
  });
  if (!isMicrosoftProvider(emailAccount.provider))
    throw new SafeError(
      "mark_read is only available for Outlook accounts. Gmail: use update_thread per thread.",
    );

  const emailProvider = await createEmailProvider({
    emailAccountId: emailAccount.id,
    provider: emailAccount.provider,
    logger,
  });
  const folder = folderId
    ? findFolder(
        flattenOutlookFolders(await emailProvider.getFolders()),
        folderId,
      )
    : undefined;

  const { messages, pageToken } = await collectFolderMessages(emailProvider, {
    folderId: folder?.id,
    fromEmail,
    readState: read ? "unread" : "read",
  });

  // markMessagesReadState throws on the first failure, so a failed chunk is
  // retried one by one to count exactly what stayed unchanged.
  let marked = 0;
  for (const ids of chunk(
    messages.map((message) => message.id),
    MARK_READ_CHUNK_SIZE,
  )) {
    try {
      await emailProvider.markMessagesReadState(ids, read);
      marked += ids.length;
    } catch (error) {
      logger.warn("Marking a chunk failed; retrying one by one", { error });
      for (const id of ids) {
        try {
          await emailProvider.markMessagesReadState([id], read);
          marked++;
        } catch {
          // Counted as failed below.
        }
      }
    }
  }
  const failed = messages.length - marked;
  const moreLeft = Boolean(pageToken);
  logger.info("Marked mail via MCP", {
    folderId: folder?.id,
    read,
    marked,
    failed,
  });

  return {
    summary: markReadSummary({
      path: folder?.path,
      sender: fromEmail,
      read,
      marked,
      failed,
      moreLeft,
    }),
    emailAccount,
    folderId: folder?.id,
    path: folder?.path,
    sender: fromEmail,
    read,
    marked,
    failed,
    moreLeft,
  };
}

export async function runRulesForMcp({
  userId,
  messageId,
  apply,
  emailAccountId,
  emailAddress,
  logger,
}: {
  userId: string;
  messageId: string;
  apply: boolean;
  emailAccountId?: string;
  emailAddress?: string;
  logger: Logger;
}) {
  const emailAccount = await resolveMcpEmailAccount({
    userId,
    emailAccountId,
    emailAddress,
  });
  const results = await runRulesOnMessage({
    emailAccountId: emailAccount.id,
    provider: emailAccount.provider,
    messageId,
    isTest: !apply,
    logger: logger.with({ messageId }),
  });

  const ruleResults = results.map((result) => ({
    ruleName: result.rule?.name ?? null,
    reason: result.reason ?? null,
    status: result.status,
    alreadyProcessed: result.existing ?? false,
    actions: (result.actionItems ?? []).map((item) => ({
      type: item.type,
      label: item.label ?? null,
      folderName: item.folderName ?? null,
      ...(item.delayInMinutes ? { delayInMinutes: item.delayInMinutes } : {}),
    })),
  }));

  return {
    summary: runRulesSummary({ preview: !apply, results: ruleResults }),
    emailAccount,
    messageId,
    preview: !apply,
    results: ruleResults,
  };
}

function toSearchResultMessage(message: ParsedMessage) {
  return {
    messageId: message.id,
    threadId: message.threadId,
    subject: message.subject,
    from: message.headers.from,
    to: message.headers.to,
    date: message.date,
    snippet: message.snippet,
    ...extractMailFacts({
      subject: message.subject,
      snippet: message.snippet,
      body: emailToContent(message, { maxLength: READ_MESSAGE_MAX_LENGTH }),
    }),
  };
}

function toThreadMessage(message: ParsedMessage) {
  const email = getEmailForLLM(message, { maxLength: READ_MESSAGE_MAX_LENGTH });
  return {
    messageId: message.id,
    threadId: message.threadId,
    from: email.from,
    to: email.to,
    cc: email.cc,
    subject: email.subject,
    date: email.date?.toISOString() ?? message.date,
    content: email.content,
    attachments: email.attachments,
  };
}

function bodyToHtml(body: string) {
  if (/<[a-z][\s\S]*>/i.test(body)) return body;
  return textToHtmlParagraphs(body);
}

async function getOutlookFoldersForMcp({
  userId,
  emailAccountId,
  emailAddress,
  logger,
}: {
  userId: string;
  emailAccountId?: string;
  emailAddress?: string;
  logger: Logger;
}) {
  const emailAccount = await resolveMcpEmailAccount({
    userId,
    emailAccountId,
    emailAddress,
  });
  if (!isMicrosoftProvider(emailAccount.provider))
    throw new SafeError(
      "Folders are only available for Outlook accounts. Gmail uses labels.",
    );

  const emailProvider = await createEmailProvider({
    emailAccountId: emailAccount.id,
    provider: emailAccount.provider,
    logger,
  });
  const folders = flattenOutlookFolders(await emailProvider.getFolders());

  return { emailAccount, emailProvider, folders };
}

type OutlookFlatFolder = ReturnType<typeof flattenOutlookFolders>[number];

function getFolderDeleteBlocker(folder: OutlookFolder) {
  if (folder.systemType) return "is a system folder";
  const total = folder.totalItemCount ?? 0;
  if (total > 0)
    return `still holds ${total} email${total === 1 ? "" : "s"}; archive or move them first`;
  const subfolders = subfolderCount(folder);
  if (subfolders > 0)
    return `has ${subfolders} subfolder${subfolders === 1 ? "" : "s"}; delete those first`;
  return null;
}

function isCustomFolderWithContent(folder: OutlookFolder) {
  return (
    !folder.systemType &&
    ((folder.totalItemCount ?? 0) > 0 || subfolderCount(folder) > 0)
  );
}

function subfolderCount(folder: OutlookFolder) {
  return Math.max(folder.childFolderCount ?? 0, folder.childFolders.length);
}

// Only Deleted Items and Junk themselves carry a system type; a folder inside one
// does not, though mail moved there is just as binned. A failed provider lookup
// leaves them untagged, so without both a list cannot be checked.
function getListMoveBlocker(
  folders: OutlookFlatFolder[],
  folder: OutlookFlatFolder,
) {
  const bins = folders.filter(
    ({ systemType }) => systemType === "TRASH" || systemType === "SPAM",
  );
  if (bins.length < 2)
    return "Deleted Items and Junk could not be identified, so a list cannot be moved right now";
  if (
    bins.some((bin) => folder.path.startsWith(`${bin.path}${FOLDER_SEPARATOR}`))
  )
    return `"${folder.path}" is inside Deleted Items or Junk, which a list cannot move into`;
  return null;
}

function findFolder(folders: OutlookFlatFolder[], nameOrId: string) {
  const byId = folders.find((folder) => folder.id === nameOrId);
  if (byId) return byId;

  const wanted = nameOrId.toLowerCase();
  for (const field of ["path", "displayName"] as const) {
    const matches = folders.filter(
      (folder) => folder[field].toLowerCase() === wanted,
    );
    if (matches.length === 1) return matches[0];
    if (matches.length > 1)
      throw new SafeError(
        `"${nameOrId}" matches more than one folder: ${matches.map((folder) => `"${folder.path}"`).join(", ")}. Use the full path.`,
      );
  }

  const close = folders
    .filter((folder) => {
      const name = folder.displayName.toLowerCase();
      return name.includes(wanted) || wanted.includes(name);
    })
    .slice(0, 5)
    .map((folder) => `"${folder.path}"`);
  throw new SafeError(
    `Folder "${nameOrId}" not found.${close.length > 0 ? ` Close matches: ${close.join(", ")}.` : ""} Call list_folders for current folder names.`,
  );
}

// Pages are collected before anything changes: Graph pages by offset, so
// moving mail out of the folder (or out of a read-state filter) mid-listing
// would skip a page for every page changed.
async function collectFolderMessages(
  emailProvider: EmailProvider,
  filter: {
    folderId?: string;
    fromEmail?: string;
    readState?: "read" | "unread";
  },
) {
  const messages: Array<{ id: string; threadId: string }> = [];
  let pageToken: string | undefined;
  do {
    const page = await emailProvider.searchMessages({
      query: "",
      ...filter,
      maxResults: SEARCH_PAGE_SIZE,
      pageToken,
    });
    for (const message of page.messages)
      messages.push({ id: message.id, threadId: message.threadId });
    pageToken = page.nextPageToken;
  } while (pageToken && messages.length < ARCHIVE_FOLDER_MAX_MESSAGES);

  return { messages, pageToken };
}
