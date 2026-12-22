import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createTestLogger } from "@/__tests__/helpers";
import { createEmailProvider } from "@/utils/email/provider";
import { resolveMcpEmailAccount } from "@/utils/mcp/account-selection";
import { OutlookThreadNotFoundError } from "@/utils/outlook/thread-helpers";
import { checkRateLimit } from "@/utils/rate-limit";
import { redis } from "@/utils/redis";
import {
  deleteFolderForMcp,
  labelThreadInputShape,
  moveThreadInputShape,
  updateThreadForMcp,
  updateThreadInputShape,
} from "./email-tools";
import {
  folder,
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
vi.mock("@/utils/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/rate-limit")>()),
  checkRateLimit: vi.fn(),
}));
vi.mock("@/utils/redis", () => ({ redis: { get: vi.fn(), set: vi.fn() } }));
vi.mock("@/utils/mcp/account-selection", () => ({
  resolveMcpEmailAccount: vi.fn(),
}));

const logger = createTestLogger();

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(checkRateLimit).mockResolvedValue({
    limited: false,
    limit: 2,
    remaining: 1,
  });
  useRedisMap();
});

describe("update_thread with threadIds", () => {
  const ids = ["t1", "t2", "t3"];

  function mockOutlookThreads({
    folderIds = async () => ["inbox"],
    archiveThread = async () => {},
    markReadThread = async () => {},
    trashThread = async () => {},
  }: {
    folderIds?: (threadId: string) => Promise<string[]>;
    archiveThread?: (threadId: string) => Promise<void>;
    markReadThread?: (threadId: string) => Promise<void>;
    trashThread?: (threadId: string) => Promise<void>;
  } = {}) {
    const provider = {
      getThreadFolderIds: vi.fn(folderIds),
      archiveThread: vi.fn(archiveThread),
      markReadThread: vi.fn(markReadThread),
      trashThread: vi.fn(trashThread),
    };
    vi.mocked(resolveMcpEmailAccount).mockResolvedValue(outlookAccount);
    vi.mocked(createEmailProvider).mockResolvedValue(provider as never);
    return provider;
  }

  it("archives every listed thread in one call and says how many", async () => {
    const provider = mockOutlookThreads();

    const result = await updateThreadForMcp({
      userId: "user_1",
      threadIds: ids,
      action: "archive",
      logger,
    });

    expect(provider.archiveThread.mock.calls.map(([id]) => id).sort()).toEqual(
      ids,
    );
    expect(provider.archiveThread).toHaveBeenCalledWith(
      "t1",
      "owner@example.com",
      { requireChange: true, requireAll: true },
    );
    expect(result).toMatchObject({
      summary: "Archived 3 conversations; unarchive moves them back.",
      action: "archive",
      requested: 3,
      done: ids,
      failed: [],
    });
  });

  it("fails only the thread ID the mailbox does not have, and says which", async () => {
    const provider = mockOutlookThreads({
      folderIds: async (id) => (id === "wrong" ? [] : ["inbox"]),
    });

    const result = await updateThreadForMcp({
      userId: "user_1",
      threadIds: ["t1", "wrong", "t3"],
      action: "archive",
      logger,
    });

    expect(provider.archiveThread).not.toHaveBeenCalledWith(
      "wrong",
      expect.anything(),
      expect.anything(),
    );
    expect(result).toMatchObject({
      done: ["t1", "t3"],
      failed: [
        {
          threadId: "wrong",
          reason: expect.stringContaining("not found"),
        },
      ],
    });
  });

  it.each([
    "trash",
    "unarchive",
    "mark_read",
    "mark_unread",
  ] as const)("refuses a list for %s and changes nothing", async (action) => {
    const provider = mockOutlookThreads();

    for (const threadIds of [ids, ["t1"]])
      await expect(
        updateThreadForMcp({
          userId: "user_1",
          threadIds,
          action,
          logger,
        }),
      ).rejects.toThrow("only with archive");

    expect(provider.trashThread).not.toHaveBeenCalled();
    expect(provider.archiveThread).not.toHaveBeenCalled();
    expect(provider.markReadThread).not.toHaveBeenCalled();
    expect(createEmailProvider).not.toHaveBeenCalled();
  });

  it("still takes a single threadId and answers as it always did", async () => {
    const provider = mockOutlookThreads();

    const result = await updateThreadForMcp({
      userId: "user_1",
      threadId: "t1",
      action: "archive",
      logger,
    });

    expect(provider.archiveThread).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      summary: "Archived 1 conversation; unarchive moves it back.",
      threadId: "t1",
      applied: true,
    });
    expect(result).not.toHaveProperty("failed");
  });

  it("names the threads that failed and still changes the rest", async () => {
    const provider = mockOutlookThreads({
      archiveThread: async (id) => {
        if (id === "t2") throw new OutlookThreadNotFoundError();
        if (id === "t3") throw new Error("Graph is down.");
      },
    });

    const result = await updateThreadForMcp({
      userId: "user_1",
      threadIds: ids,
      action: "archive",
      logger,
    });

    expect(provider.archiveThread).toHaveBeenCalledTimes(3);
    expect(result).toMatchObject({
      summary:
        "Archived 1 of 3 conversations; unarchive moves them back; 2 could not be changed (t2, t3; see failed).",
      requested: 3,
      done: ["t1"],
      failed: [
        {
          threadId: "t2",
          reason:
            "Conversation not found or it has no messages; nothing was changed.",
        },
        {
          threadId: "t3",
          reason: "Graph is down; this thread may be partly changed.",
        },
      ],
    });
  });

  it("says nothing was done when every thread fails", async () => {
    mockOutlookThreads({
      archiveThread: async () => {
        throw new Error("Graph is down");
      },
    });

    const result = await updateThreadForMcp({
      userId: "user_1",
      threadIds: ["t1", "t2"],
      action: "archive",
      logger,
    });

    expect(result).toMatchObject({
      summary:
        "Archived nothing: all 2 conversations could not be changed (t1, t2; see failed).",
      done: [],
    });
  });

  it("records a thread's folders before moving it and holds back only the thread it could not check", async () => {
    const calls: string[] = [];
    const provider = mockOutlookThreads({
      folderIds: async (id) => {
        calls.push(`read ${id}`);
        if (id === "t2") throw new Error("429");
        return id === "t1" ? ["inbox"] : ["receipts"];
      },
      archiveThread: async (id) => {
        calls.push(`move ${id}`);
      },
    });

    const result = await updateThreadForMcp({
      userId: "user_1",
      threadIds: ids,
      action: "archive",
      logger,
    });

    expect(provider.archiveThread.mock.calls.map(([id]) => id).sort()).toEqual([
      "t1",
      "t3",
    ]);
    for (const id of ["t1", "t3"])
      expect(calls.indexOf(`read ${id}`)).toBeLessThan(
        calls.indexOf(`move ${id}`),
      );
    expect(recordedKeys().sort()).toEqual(
      [heldKey("inbox"), heldKey("receipts")].sort(),
    );
    expect(result).toMatchObject({
      done: ["t1", "t3"],
      failed: [
        {
          threadId: "t2",
          reason: expect.stringContaining("nothing was moved"),
        },
      ],
    });
  });

  it("moves nothing for a thread whose folders cannot be recorded", async () => {
    vi.mocked(redis.set).mockRejectedValue(new Error("redis down"));
    const provider = mockOutlookThreads();

    const result = await updateThreadForMcp({
      userId: "user_1",
      threadIds: ["t1", "t2"],
      action: "archive",
      logger,
    });

    expect(provider.archiveThread).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      done: [],
      failed: [
        { reason: expect.stringContaining("nothing was moved") },
        { reason: expect.stringContaining("nothing was moved") },
      ],
    });
  });

  it("keeps a folder from being deleted without the user's yes after a batch moved its mail", async () => {
    mockOutlookThreads({ folderIds: async () => ["inbox", "receipts"] });
    await updateThreadForMcp({
      userId: "user_1",
      threadIds: ["t1", "t2"],
      action: "archive",
      logger,
    });
    const deleteFolder = vi.fn().mockResolvedValue(undefined);
    vi.mocked(createEmailProvider).mockResolvedValue({
      getFolders: vi
        .fn()
        .mockResolvedValue([
          folder({ id: "receipts", displayName: "Receipts" }),
        ]),
      deleteFolder,
    } as never);

    await expect(
      deleteFolderForMcp({ userId: "user_1", folderId: "receipts", logger }),
    ).rejects.toThrow("Ask the user first");
    expect(deleteFolder).not.toHaveBeenCalled();
  });

  it("does not read folders to mark one thread read", async () => {
    const provider = mockOutlookThreads();

    await updateThreadForMcp({
      userId: "user_1",
      threadId: "t1",
      action: "mark_read",
      logger,
    });

    expect(provider.getThreadFolderIds).not.toHaveBeenCalled();
    expect(provider.markReadThread).toHaveBeenCalledWith("t1", true, {
      requireChange: true,
    });
  });

  it("changes a thread once however many times it is listed", async () => {
    const provider = mockOutlookThreads();

    const result = await updateThreadForMcp({
      userId: "user_1",
      threadIds: ["t1", "t1", "t2"],
      action: "archive",
      logger,
    });

    expect(provider.archiveThread).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ requested: 2, done: ["t1", "t2"] });
  });

  it("works on at most 4 threads at a time", async () => {
    let running = 0;
    let most = 0;
    mockOutlookThreads({
      archiveThread: async () => {
        running++;
        most = Math.max(most, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running--;
      },
    });

    await updateThreadForMcp({
      userId: "user_1",
      threadIds: Array.from({ length: 10 }, (_, i) => `t${i}`),
      action: "archive",
      logger,
    });

    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(4);
  });

  it("reports the threads it ran out of time for as not attempted", async () => {
    let now = 1_000_000;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const provider = mockOutlookThreads({
        archiveThread: async () => {
          now += 100_000;
        },
      });

      const result = await updateThreadForMcp({
        userId: "user_1",
        threadIds: ["t1", "t2", "t3", "t4", "t5", "t6"],
        action: "archive",
        logger,
      });

      expect(provider.archiveThread).toHaveBeenCalledTimes(4);
      expect(result).toMatchObject({
        done: ["t1", "t2", "t3", "t4"],
        failed: [
          { threadId: "t5", reason: expect.stringContaining("Not attempted") },
          { threadId: "t6", reason: expect.stringContaining("Not attempted") },
        ],
      });
    } finally {
      clock.mockRestore();
    }
  });

  it("refuses a call with both threadId and threadIds, or neither, before touching the mailbox", async () => {
    const provider = mockOutlookThreads();

    await expect(
      updateThreadForMcp({
        userId: "user_1",
        threadId: "t1",
        threadIds: ["t2"],
        action: "archive",
        logger,
      }),
    ).rejects.toThrow("not both");
    await expect(
      updateThreadForMcp({ userId: "user_1", action: "archive", logger }),
    ).rejects.toThrow("Give a threadId");
    expect(provider.archiveThread).not.toHaveBeenCalled();
  });

  it("accepts 1 to 100 thread IDs on every thread tool and nothing outside that", () => {
    for (const shape of [
      updateThreadInputShape,
      labelThreadInputShape,
      moveThreadInputShape,
    ]) {
      const schema = z.object(shape);
      const base = { action: "archive", labelName: "FYI", folderId: "x" };
      const withIds = (n: number) => ({
        ...base,
        threadIds: Array.from({ length: n }, (_, i) => `t${i}`),
      });

      expect(schema.safeParse(withIds(1)).success).toBe(true);
      expect(schema.safeParse(withIds(100)).success).toBe(true);
      expect(schema.safeParse(withIds(101)).success).toBe(false);
      expect(schema.safeParse(withIds(0)).success).toBe(false);
      expect(schema.safeParse({ ...base, threadId: "t1" }).success).toBe(true);
      // A blank ID refuses the whole call and points at the one that is blank.
      expect(
        schema.safeParse({ ...base, threadIds: ["t1", " "] }).error?.issues[0]
          .path,
      ).toEqual(["threadIds", 1]);
    }
  });
});
