import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTestLogger, getMockMessage } from "@/__tests__/helpers";
import { createEmailProvider } from "@/utils/email/provider";
import { resolveMcpEmailAccount } from "@/utils/mcp/account-selection";
import { labelThreadForMcp, moveThreadForMcp } from "./email-tools";
import {
  folder,
  gmailAccount,
  heldKey,
  outlookAccount,
  recordedKeys,
  useRedisMap,
} from "./email-tools-test-utils";

vi.mock("server-only", () => ({}));
vi.mock("@/utils/email/provider");
vi.mock("@/utils/ai/choose-rule/run-rules-on-message", () => ({
  runRulesOnMessage: vi.fn(),
}));
vi.mock("@/utils/redis", () => ({ redis: { get: vi.fn(), set: vi.fn() } }));
vi.mock("@/utils/mcp/account-selection", () => ({
  resolveMcpEmailAccount: vi.fn(),
}));

const logger = createTestLogger();

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(resolveMcpEmailAccount).mockResolvedValue(gmailAccount);
  useRedisMap();
});

describe("move_thread with threadIds", () => {
  function mockMoves(failing: string[] = []) {
    const moveThreadToFolder = vi.fn(async (id: string) => {
      if (failing.includes(id)) throw new Error("Graph is down");
    });
    const getThreadFolderIds = vi.fn().mockResolvedValue(["inbox"]);
    vi.mocked(resolveMcpEmailAccount).mockResolvedValue(outlookAccount);
    vi.mocked(createEmailProvider).mockResolvedValue({
      getFolders: vi.fn().mockResolvedValue([
        folder({ id: "inbox-id", displayName: "Inbox", systemType: "INBOX" }),
        folder({ id: "clients-id", displayName: "Clients" }),
        folder({
          id: "trash-id",
          displayName: "Deleted Items",
          systemType: "TRASH",
          childFolders: [folder({ id: "old-id", displayName: "Old" })],
        }),
        folder({
          id: "junk-id",
          displayName: "Junk Email",
          systemType: "SPAM",
          childFolders: [folder({ id: "kept-id", displayName: "Kept" })],
        }),
      ]),
      getThreadFolderIds,
      moveThreadToFolder,
    } as never);
    return { moveThreadToFolder, getThreadFolderIds };
  }

  it("moves every listed thread into the folder and records where each came from", async () => {
    const { moveThreadToFolder } = mockMoves();

    const result = await moveThreadForMcp({
      userId: "user_1",
      threadIds: ["t1", "t2"],
      folderId: "Clients",
      logger,
    });

    expect(moveThreadToFolder).toHaveBeenCalledTimes(2);
    expect(moveThreadToFolder).toHaveBeenCalledWith(
      "t1",
      "owner@example.com",
      "clients-id",
      { requireChange: true, requireAll: true },
    );
    expect(recordedKeys()).toContain(heldKey("inbox"));
    expect(result).toMatchObject({
      summary:
        'Moved 2 conversations to "Clients"; move them back with update_thread unarchive or move_thread.',
      path: "Clients",
      requested: 2,
      done: ["t1", "t2"],
      failed: [],
    });
  });

  it.each([
    "Deleted Items ⦙ Old",
    "Junk Email ⦙ Kept",
  ])("moves no list into %s, which is still the trash or junk", async (path) => {
    const { moveThreadToFolder } = mockMoves();

    await expect(
      moveThreadForMcp({
        userId: "user_1",
        threadIds: ["t1", "t2"],
        folderId: path,
        logger,
      }),
    ).rejects.toThrow("Deleted Items or Junk");
    expect(moveThreadToFolder).not.toHaveBeenCalled();
  });

  it.each([
    "TRASH",
    "SPAM",
  ] as const)("moves no list while the %s folder cannot be told apart", async (identified) => {
    const moveThreadToFolder = vi.fn();
    vi.mocked(resolveMcpEmailAccount).mockResolvedValue(outlookAccount);
    // The provider drops a system type when its folder lookup fails.
    vi.mocked(createEmailProvider).mockResolvedValue({
      getFolders: vi.fn().mockResolvedValue([
        folder({
          id: "only-id",
          displayName: "Identified",
          systemType: identified,
        }),
        folder({ id: "trash-id", displayName: "Deleted Items" }),
      ]),
      getThreadFolderIds: vi.fn().mockResolvedValue(["inbox"]),
      moveThreadToFolder,
    } as never);

    await expect(
      moveThreadForMcp({
        userId: "user_1",
        threadIds: ["t1", "t2"],
        folderId: "Deleted Items",
        logger,
      }),
    ).rejects.toThrow("could not be identified");
    expect(moveThreadToFolder).not.toHaveBeenCalled();
  });

  it("reports the thread that failed to move", async () => {
    mockMoves(["t2"]);

    const result = await moveThreadForMcp({
      userId: "user_1",
      threadIds: ["t1", "t2"],
      folderId: "Clients",
      logger,
    });

    expect(result).toMatchObject({
      summary:
        'Moved 1 of 2 conversations to "Clients"; move them back with update_thread unarchive or move_thread; 1 could not be changed (t2; see failed).',
      failed: [
        {
          threadId: "t2",
          reason: "Graph is down; this thread may be partly changed.",
        },
      ],
    });
  });

  it("moves nothing when the folder is a system folder or unknown", async () => {
    const { moveThreadToFolder } = mockMoves();

    await expect(
      moveThreadForMcp({
        userId: "user_1",
        threadIds: ["t1", "t2"],
        folderId: "Inbox",
        logger,
      }),
    ).rejects.toThrow("system folder");
    await expect(
      moveThreadForMcp({
        userId: "user_1",
        threadIds: ["t1", "t2"],
        folderId: "Nowhere",
        logger,
      }),
    ).rejects.toThrow("list_folders");
    expect(moveThreadToFolder).not.toHaveBeenCalled();
  });

  it("still takes a single threadId", async () => {
    const { moveThreadToFolder } = mockMoves();

    const result = await moveThreadForMcp({
      userId: "user_1",
      threadId: "t1",
      folderId: "Clients",
      logger,
    });

    expect(moveThreadToFolder).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ threadId: "t1", applied: true });
    expect(result).not.toHaveProperty("failed");
  });
});

describe("label_thread with threadIds", () => {
  function mockLabels(messagesByThread: Record<string, number>) {
    const labelMessage = vi.fn().mockResolvedValue({});
    const getLabelByName = vi
      .fn()
      .mockResolvedValue({ id: "label-1", name: "FYI" });
    const removeThreadLabel = vi.fn().mockResolvedValue(undefined);
    const getThreadMessages = vi.fn(async (id: string) =>
      Array.from({ length: messagesByThread[id] ?? 0 }, (_, i) =>
        getMockMessage({ id: `${id}-m${i}`, threadId: id }),
      ),
    );
    vi.mocked(createEmailProvider).mockResolvedValue({
      getLabelByName,
      getLabels: vi.fn().mockResolvedValue([{ id: "l1", name: "Newsletter" }]),
      getThreadMessages,
      labelMessage,
      removeThreadLabel,
    } as never);
    return {
      labelMessage,
      getLabelByName,
      getThreadMessages,
      removeThreadLabel,
    };
  }

  it("labels every message in every listed thread, looking the label up once", async () => {
    const { labelMessage, getLabelByName } = mockLabels({ t1: 2, t2: 1 });

    const result = await labelThreadForMcp({
      userId: "user_1",
      threadIds: ["t1", "t2"],
      labelName: "FYI",
      logger,
    });

    expect(getLabelByName).toHaveBeenCalledTimes(1);
    expect(labelMessage).toHaveBeenCalledTimes(3);
    expect(result).toMatchObject({
      summary: 'Added the label "FYI" to 3 messages in 2 conversations.',
      requested: 2,
      done: ["t1", "t2"],
      failed: [],
    });
  });

  it("reports a thread with no messages as failed, not labelled", async () => {
    mockLabels({ t1: 1, t2: 0 });

    const result = await labelThreadForMcp({
      userId: "user_1",
      threadIds: ["t1", "t2"],
      labelName: "FYI",
      logger,
    });

    expect(result).toMatchObject({
      summary:
        'Added the label "FYI" to 1 message in 1 of 2 conversations; 1 could not be changed (t2; see failed).',
      done: ["t1"],
      failed: [
        {
          threadId: "t2",
          reason: "Conversation not found or it has no messages.",
        },
      ],
    });
  });

  // Outlook removes a label from the messages it finds, so a wrong ID finds none
  // and would otherwise be reported as done.
  it("does not report a wrong thread ID as having the label removed", async () => {
    const { removeThreadLabel } = mockLabels({ t1: 1 });

    const result = await labelThreadForMcp({
      userId: "user_1",
      threadIds: ["t1", "wrong"],
      labelName: "FYI",
      remove: true,
      logger,
    });

    expect(removeThreadLabel).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      summary:
        'The label "FYI" is no longer on 1 of 2 conversations; 1 could not be changed (wrong; see failed).',
      done: ["t1"],
      failed: [{ threadId: "wrong" }],
    });
  });

  it.each([
    false,
    true,
  ])("refuses a system label such as Trash for a list (remove: %s)", async (remove) => {
    const { getLabelByName, labelMessage, removeThreadLabel } = mockLabels({
      t1: 1,
      t2: 1,
    });
    getLabelByName.mockResolvedValue({
      id: "TRASH",
      name: "TRASH",
      type: "system",
    });

    await expect(
      labelThreadForMcp({
        userId: "user_1",
        threadIds: ["t1", "t2"],
        labelName: "Trash",
        remove,
        logger,
      }),
    ).rejects.toThrow("system label");
    expect(labelMessage).not.toHaveBeenCalled();
    expect(removeThreadLabel).not.toHaveBeenCalled();
  });

  it("removes the label from every listed thread", async () => {
    const { removeThreadLabel, labelMessage } = mockLabels({ t1: 1, t2: 1 });

    const result = await labelThreadForMcp({
      userId: "user_1",
      threadIds: ["t1", "t2"],
      labelName: "FYI",
      remove: true,
      logger,
    });

    expect(removeThreadLabel).toHaveBeenCalledTimes(2);
    expect(removeThreadLabel).toHaveBeenCalledWith("t1", "label-1", {
      requireAll: true,
    });
    expect(labelMessage).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      summary: 'The label "FYI" is no longer on 2 conversations.',
      done: ["t1", "t2"],
    });
  });

  it("labels no thread when the label does not exist", async () => {
    const { labelMessage, getLabelByName, getThreadMessages } = mockLabels({
      t1: 1,
    });
    getLabelByName.mockResolvedValue(null);

    await expect(
      labelThreadForMcp({
        userId: "user_1",
        threadIds: ["t1"],
        labelName: "Invented",
        logger,
      }),
    ).rejects.toThrow("Newsletter");
    expect(getThreadMessages).not.toHaveBeenCalled();
    expect(labelMessage).not.toHaveBeenCalled();
  });

  it("still takes a single threadId", async () => {
    mockLabels({ t1: 2 });

    const result = await labelThreadForMcp({
      userId: "user_1",
      threadId: "t1",
      labelName: "FYI",
      logger,
    });

    expect(result).toMatchObject({
      summary: 'Added the label "FYI" to 2 messages in 1 conversation.',
      threadId: "t1",
      applied: true,
    });
    expect(result).not.toHaveProperty("failed");
  });
});
