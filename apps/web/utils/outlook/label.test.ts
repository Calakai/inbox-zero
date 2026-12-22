import type { OutlookCategory } from "@microsoft/microsoft-graph-types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveLabelNameAndId } from "@/utils/label/resolve-label";
import type { EmailProvider } from "@/utils/email/types";
import type { OutlookClient } from "@/utils/outlook/client";
import { createTestLogger } from "@/__tests__/helpers";
import {
  archiveThread,
  createLabel,
  getLabel,
  getOrCreateLabels,
  labelThread,
  markReadThread,
  markStarredMessage,
  unarchiveThread,
  untrashThread,
  updateMessageCategories,
} from "./label";
import { OutlookThreadNotFoundError } from "./thread-helpers";

const mockGetFolderIds = vi.fn();

vi.mock("@inboxzero/tinybird", () => ({ publishArchive: vi.fn() }));

vi.mock("@/utils/outlook/message", () => ({
  getFolderIds: (...args: Parameters<typeof mockGetFolderIds>) =>
    mockGetFolderIds(...args),
}));

vi.mock("@/env", async (importActual) => {
  const actual = await importActual<typeof import("@/env")>();
  return {
    ...actual,
    env: {
      ...actual.env,
      AXIOM_TOKEN: undefined,
      NEXT_PUBLIC_LOG_SCOPES: undefined,
    },
  };
});

describe("createLabel", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    "Category already exists",
    "Unexpected provider failure",
  ])("does not classify a category name as an account failure: %s", async (message) => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const client = createMockOutlookClient(
      vi.fn().mockReturnValue({
        post: vi.fn().mockRejectedValue(new Error(message)),
        get: vi.fn().mockResolvedValue({ value: [] }),
      }),
    );

    await expect(
      resolveLabelNameAndId({
        label: "invalid_grant",
        emailProvider: {
          getLabelByName: vi.fn().mockResolvedValue(null),
          createLabel: (name: string) =>
            createLabel({ client, name, logger: createTestLogger() }),
        } as unknown as EmailProvider,
      }),
    ).resolves.toEqual({ label: "invalid_grant", labelId: null });

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("Error resolving label"),
    );
    expect(warnSpy).not.toHaveBeenCalledWith(
      expect.stringContaining("Error resolving label"),
    );
  });

  it("sanitizes comma-containing category names before Graph API call", async () => {
    const post = vi.fn().mockResolvedValue({
      id: "cat-1",
      displayName: "Notification property update",
      color: "preset1",
    } satisfies OutlookCategory);
    const api = vi.fn().mockReturnValue({ post });
    const client = createMockOutlookClient(api);

    const created = await createLabel({
      client,
      name: "Notification, property update",
      logger: createTestLogger(),
    });

    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        displayName: "Notification property update",
      }),
    );
    expect(created.displayName).toBe("Notification property update");
    expect(client.invalidateCategoryMapCache).toHaveBeenCalledTimes(1);
  });
});

describe("getLabel", () => {
  it("matches existing category names using sanitized normalization", async () => {
    const api = vi.fn().mockReturnValue({
      get: vi.fn().mockResolvedValue({
        value: [
          {
            id: "cat-2",
            displayName: "System Notification Property Update",
          },
        ],
      }),
    });
    const client = createMockOutlookClient(api);

    const label = await getLabel({
      client,
      name: "system notification, property update",
    });

    expect(label?.id).toBe("cat-2");
  });
});

describe("getOrCreateLabels", () => {
  it("rejects raw input names that normalize to the same Outlook key", async () => {
    const api = vi.fn();
    const client = createMockOutlookClient(api);

    await expect(
      getOrCreateLabels({
        client,
        names: ["Finance, Updates", "Finance Updates"],
        logger: createTestLogger(),
      }),
    ).rejects.toThrow("normalize to the same value");

    expect(api).not.toHaveBeenCalled();
  });

  it("throws when multiple existing categories share the same normalized key", async () => {
    const get = vi.fn().mockResolvedValue({
      value: [
        { id: "cat-1", displayName: "Finance-Updates" },
        { id: "cat-2", displayName: "Finance Updates" },
      ] satisfies OutlookCategory[],
    });
    const post = vi.fn();
    const api = vi.fn().mockReturnValue({ get, post });
    const client = createMockOutlookClient(api);

    await expect(
      getOrCreateLabels({
        client,
        names: ["Finance Updates"],
        logger: createTestLogger(),
      }),
    ).rejects.toThrow("Ambiguous Outlook category match");

    expect(post).not.toHaveBeenCalled();
  });
});

// Graph returns a conversation 10 messages at a time unless asked for more, so
// these threads span two pages to prove the later messages are not skipped.
const SECOND_PAGE_LINK =
  "https://graph.microsoft.com/v1.0/me/messages?$skip=100";

describe("archiveThread", () => {
  it("archives every message in a thread that spans more than one page", async () => {
    const { client, post, postedPaths } = createPagingClient([
      { value: [{ id: "m1" }, { id: "m2" }], next: SECOND_PAGE_LINK },
      { value: [{ id: "m3" }] },
    ]);

    await archiveThread({
      client,
      threadId: "thread-1",
      ownerEmail: "user@example.com",
      actionSource: "user",
      logger: createTestLogger(),
    });

    expect(post).toHaveBeenCalledWith({ destinationId: "archive" });
    expect(postedPaths).toEqual([
      "/me/messages/m1/move",
      "/me/messages/m2/move",
      "/me/messages/m3/move",
    ]);
  });

  it("fails without archiving part of the thread when a later page fails", async () => {
    const { client, post } = createPagingClient([
      { value: [{ id: "m1" }], next: SECOND_PAGE_LINK },
      { error: Object.assign(new Error("Access denied"), { statusCode: 403 }) },
    ]);

    await expect(
      archiveThread({
        client,
        threadId: "thread-1",
        ownerEmail: "user@example.com",
        actionSource: "user",
        logger: createTestLogger(),
      }),
    ).rejects.toThrow("Access denied");

    expect(post).not.toHaveBeenCalled();
  });

  describe("with requireChange, for callers that must not report a change that didn't happen", () => {
    it("fails when the thread has no messages", async () => {
      const { client, post } = createPagingClient([{ value: [] }]);

      await expect(archive(client, true)).rejects.toBeInstanceOf(
        OutlookThreadNotFoundError,
      );
      expect(post).not.toHaveBeenCalled();
    });

    it("fails when the filter fails and the fallback finds no messages", async () => {
      const { client, post } = createPagingClient([
        { error: new Error("Invalid filter clause") },
        { value: [] },
      ]);

      await expect(archive(client, true)).rejects.toBeInstanceOf(
        OutlookThreadNotFoundError,
      );
      expect(post).not.toHaveBeenCalled();
    });

    it("fails when every message move fails", async () => {
      const { client, post } = createPagingClient([
        { value: [{ id: "m1" }, { id: "m2" }] },
      ]);
      post.mockRejectedValue(new Error("Mailbox is read-only"));

      await expect(archive(client, true)).rejects.toThrow(
        "Mailbox is read-only",
      );
    });

    it("fails as not found when Graph says every message is gone", async () => {
      const { client, post } = createPagingClient([{ value: [{ id: "m1" }] }]);
      post.mockRejectedValue(new Error("Requested entity was not found."));

      await expect(archive(client, true)).rejects.toBeInstanceOf(
        OutlookThreadNotFoundError,
      );
    });

    it("still succeeds when only some message moves fail", async () => {
      const { client, post } = createPagingClient([
        { value: [{ id: "m1" }, { id: "m2" }] },
      ]);
      post.mockRejectedValueOnce(new Error("Throttled"));

      await expect(archive(client, true)).resolves.toEqual({ status: 200 });
    });

    it("with requireAll, fails on a partial move", async () => {
      const { client, post } = createPagingClient([
        { value: [{ id: "m1" }, { id: "m2" }] },
      ]);
      // Not "not found": the other message did move.
      post.mockRejectedValueOnce(new Error("Requested entity was not found."));

      await expect(archive(client, true, undefined, true)).rejects.toThrow(
        "1 of 2 messages could not be changed",
      );
    });

    it("with requireAll, moves nothing when the whole thread cannot be read", async () => {
      const { client, post } = createPagingClient([
        { error: new Error("Invalid filter clause") },
        // The fallback read sees only part of the mailbox.
        { value: [{ id: "m1" }] },
      ]);

      await expect(archive(client, true, undefined, true)).rejects.toThrow(
        "Invalid filter clause",
      );
      expect(post).not.toHaveBeenCalled();
    });

    it("fails without moving anything when a custom destination folder is missing", async () => {
      const { client, post } = createPagingClient([
        { error: new Error("The specified folder could not be found") },
      ]);

      await expect(archive(client, true, "custom-folder-id")).rejects.toThrow(
        "Destination folder not found; nothing was moved.",
      );
      expect(post).not.toHaveBeenCalled();
    });
  });

  describe("by default, as every non-MCP caller relies on", () => {
    it("returns quietly when the thread has no messages", async () => {
      const { client, post } = createPagingClient([{ value: [] }]);

      await expect(archive(client)).resolves.toEqual({ status: 200 });
      expect(post).not.toHaveBeenCalled();
    });

    it("returns quietly when the fallback finds no messages", async () => {
      const { client } = createPagingClient([
        { error: new Error("Invalid filter clause") },
        { value: [] },
      ]);

      await expect(archive(client)).resolves.toEqual({ status: 200 });
    });

    it("returns quietly when every message is already gone", async () => {
      const { client, post } = createPagingClient([{ value: [{ id: "m1" }] }]);
      post.mockRejectedValue(new Error("Requested entity was not found."));

      await expect(archive(client)).resolves.toEqual({ status: 200 });
    });

    it("returns quietly when every message move fails", async () => {
      const { client, post } = createPagingClient([{ value: [{ id: "m1" }] }]);
      post.mockRejectedValue(new Error("Mailbox is read-only"));

      await expect(archive(client)).resolves.toEqual({ status: 200 });
    });

    it("skips the move when a custom destination folder is missing", async () => {
      const { client, post } = createPagingClient([
        { error: new Error("The specified folder could not be found") },
      ]);

      await expect(
        archive(client, false, "custom-folder-id"),
      ).resolves.toBeUndefined();
      expect(post).not.toHaveBeenCalled();
    });
  });

  function archive(
    client: OutlookClient,
    requireChange?: boolean,
    folderId?: string,
    requireAll?: boolean,
  ) {
    return archiveThread({
      client,
      threadId: "thread-1",
      ownerEmail: "user@example.com",
      actionSource: "user",
      ...(folderId ? { folderId } : {}),
      ...(requireChange ? { requireChange } : {}),
      ...(requireAll ? { requireAll } : {}),
      logger: createTestLogger(),
    });
  }
});

describe("markReadThread", () => {
  it.each([
    ["the thread has no messages", [{ value: [] }]],
    [
      "the filter fails and the fallback finds no messages",
      [{ error: new Error("Invalid filter clause") }, { value: [] }],
    ],
  ])("with requireChange, fails when %s", async (_case, pages) => {
    const { client, patch } = createPagingClient(pages);

    await expect(
      markReadThread({
        client,
        threadId: "thread-1",
        read: true,
        requireChange: true,
        logger: createTestLogger(),
      }),
    ).rejects.toBeInstanceOf(OutlookThreadNotFoundError);
    expect(patch).not.toHaveBeenCalled();
  });

  it.each([
    ["the thread has no messages", [{ value: [] }]],
    [
      "the filter fails and the fallback finds no messages",
      [{ error: new Error("Invalid filter clause") }, { value: [] }],
    ],
  ])("by default, returns quietly when %s", async (_case, pages) => {
    const { client } = createPagingClient(pages);

    await expect(
      markReadThread({
        client,
        threadId: "thread-1",
        read: false,
        logger: createTestLogger(),
      }),
    ).resolves.toBeUndefined();
  });

  it("marks every message read in a thread that spans more than one page", async () => {
    const { client, patch, patchedPaths } = createPagingClient([
      { value: [{ id: "m1" }], next: SECOND_PAGE_LINK },
      { value: [{ id: "m2" }] },
    ]);

    await markReadThread({
      client,
      threadId: "thread-1",
      read: true,
      logger: createTestLogger(),
    });

    expect(patch).toHaveBeenCalledWith({ isRead: true });
    expect(patchedPaths).toEqual(["/me/messages/m1", "/me/messages/m2"]);
  });
});

describe("labelThread", () => {
  it("labels every message in a thread that spans more than one page", async () => {
    const { client, patchedPaths } = createPagingClient([
      { value: [{ id: "m1" }], next: SECOND_PAGE_LINK },
      { value: [{ id: "m2" }] },
    ]);

    await labelThread({
      client,
      threadId: "thread-1",
      categories: ["Receipts"],
      logger: createTestLogger(),
    });

    expect(patchedPaths).toEqual(["/me/messages/m1", "/me/messages/m2"]);
  });
});

describe("unarchiveThread", () => {
  it.each([
    true,
    false,
  ])("moves every archived message back with a live archive folder lookup: %s", async (liveFolderKnown) => {
    mockGetFolderIds.mockResolvedValue(
      liveFolderKnown ? { archive: "archive-id" } : {},
    );
    const { client, post, filters } = createPagingClient([
      {
        value: [{ id: "m1" }, { id: "m2" }],
        next: "https://graph.microsoft.com/v1.0/me/messages?$skip=100",
      },
      { value: [{ id: "m3" }] },
    ]);

    await unarchiveThread({
      client,
      threadId: "thread-1",
      archiveFolderId: "recorded-archive-id",
      logger: createTestLogger(),
    });

    // Without following @odata.nextLink, m3 would silently stay archived.
    expect(post).toHaveBeenCalledTimes(3);
    expect(post).toHaveBeenCalledWith({ destinationId: "inbox" });
    const sourceFolder = liveFolderKnown ? "archive-id" : "recorded-archive-id";
    expect(filters[0]).toContain(`parentFolderId eq '${sourceFolder}'`);
  });

  it("refuses to run when the archive folder cannot be resolved", async () => {
    mockGetFolderIds.mockResolvedValue({});
    const { client, post } = createPagingClient([{ value: [] }]);

    await expect(
      unarchiveThread({
        client,
        threadId: "thread-1",
        logger: createTestLogger(),
      }),
    ).rejects.toThrow("Archive folder not found");

    expect(post).not.toHaveBeenCalled();
  });
});

describe("untrashThread", () => {
  it("moves every deleted message back, following paged results", async () => {
    mockGetFolderIds.mockResolvedValue({ deleteditems: "deleted-id" });
    const { client, post, filters } = createPagingClient([
      {
        value: [{ id: "m1" }, { id: "m2" }],
        next: "https://graph.microsoft.com/v1.0/me/messages?$skip=100",
      },
      { value: [{ id: "m3" }] },
    ]);

    await untrashThread({
      client,
      threadId: "thread-1",
      logger: createTestLogger(),
    });

    expect(post).toHaveBeenCalledTimes(3);
    expect(post).toHaveBeenCalledWith({ destinationId: "inbox" });
    // Scoping to Deleted Items is what keeps the thread's sent messages put.
    expect(filters[0]).toContain("parentFolderId eq 'deleted-id'");
  });

  it("refuses to run when the deleted items folder cannot be resolved", async () => {
    mockGetFolderIds.mockResolvedValue({ archive: "archive-id" });
    const { client, post } = createPagingClient([{ value: [] }]);

    await expect(
      untrashThread({
        client,
        threadId: "thread-1",
        logger: createTestLogger(),
      }),
    ).rejects.toThrow("Deleted items folder not found");

    expect(post).not.toHaveBeenCalled();
  });
});

describe("updateMessageCategories", () => {
  it("re-reads categories and retries when Graph rejects a concurrent write", async () => {
    let storedCategories = ["Newsletter"];
    const patch = vi
      .fn()
      .mockImplementationOnce(async () => {
        // Another write landed between our read and our PATCH.
        storedCategories = [...storedCategories, "To Reply"];
        throw Object.assign(new Error("change key mismatch"), {
          statusCode: 412,
          code: "ErrorIrresolvableConflict",
        });
      })
      .mockImplementation(async ({ categories }: { categories: string[] }) => {
        storedCategories = categories;
      });
    const client = createCategoryClient(() => storedCategories, patch);

    const changed = await updateMessageCategories({
      client,
      messageId: "message-1",
      update: (categories) => [...categories, "Marketing"],
      logger: createTestLogger(),
    });

    expect(changed).toBe(true);
    expect(patch).toHaveBeenCalledTimes(2);
    expect(storedCategories).toEqual(["Newsletter", "To Reply", "Marketing"]);
    // Each write is conditioned on the version it was computed from.
    expect(client.header.mock.calls).toEqual([
      ["If-Match", 'W/"Newsletter"'],
      ["If-Match", 'W/"Newsletter|To Reply"'],
    ]);
  });

  it("does not write when the categories are unchanged", async () => {
    const patch = vi.fn();
    const client = createCategoryClient(() => ["Newsletter"], patch);

    const changed = await updateMessageCategories({
      client,
      messageId: "message-1",
      update: (categories) => categories.filter((c) => c !== "To Reply"),
      logger: createTestLogger(),
    });

    expect(changed).toBe(false);
    expect(patch).not.toHaveBeenCalled();
  });

  it("does not retry errors other than conflicts", async () => {
    const patch = vi
      .fn()
      .mockRejectedValue(
        Object.assign(new Error("Not found"), { statusCode: 404 }),
      );
    const client = createCategoryClient(() => [], patch);

    await expect(
      updateMessageCategories({
        client,
        messageId: "message-1",
        update: (categories) => [...categories, "Marketing"],
        logger: createTestLogger(),
      }),
    ).rejects.toThrow("Not found");
    expect(patch).toHaveBeenCalledTimes(1);
  });
});

describe("markStarredMessage", () => {
  it("retries the flag write when a concurrent write on the message conflicts", async () => {
    const patch = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error("change key mismatch"), {
          statusCode: 412,
          code: "ErrorIrresolvableConflict",
        }),
      )
      .mockResolvedValue({});
    const client = createMockOutlookClient(vi.fn().mockReturnValue({ patch }));

    await markStarredMessage({
      client,
      messageId: "message-1",
      logger: createTestLogger(),
    });

    expect(patch).toHaveBeenCalledTimes(2);
    expect(patch).toHaveBeenLastCalledWith({
      flag: { flagStatus: "flagged" },
    });
  });
});

function createCategoryClient(
  getCategories: () => string[],
  patch: ReturnType<typeof vi.fn>,
) {
  const header = vi.fn();
  const api = vi.fn().mockImplementation(() => {
    const builder = {
      select: () => builder,
      header: (name: string, value: string) => {
        header(name, value);
        return builder;
      },
      get: async () => ({
        categories: getCategories(),
        "@odata.etag": `W/"${getCategories().join("|")}"`,
      }),
      patch,
    };
    return builder;
  });
  return Object.assign(createMockOutlookClient(api), { header });
}

function createPagingClient(
  pages: ({ value: { id: string }[]; next?: string } | { error: Error })[],
) {
  const post = vi.fn().mockResolvedValue(undefined);
  const patch = vi.fn().mockResolvedValue(undefined);
  const postedPaths: string[] = [];
  const patchedPaths: string[] = [];
  const filters: string[] = [];
  let pageIndex = 0;

  const api = vi.fn().mockImplementation((path: string) => {
    if (path.includes("/move")) {
      return {
        post: (body: unknown) => {
          postedPaths.push(path);
          return post(body);
        },
      };
    }
    if (/^\/me\/messages\/[^/?]+$/.test(path)) {
      return {
        patch: (body: unknown) => {
          patchedPaths.push(path);
          return patch(body);
        },
      };
    }

    const builder = {
      filter: (value: string) => {
        filters.push(decodeURIComponent(value));
        return builder;
      },
      select: () => builder,
      top: () => builder,
      get: vi.fn().mockImplementation(() => {
        const page = pages[pageIndex++];
        if ("error" in page) return Promise.reject(page.error);
        return Promise.resolve({
          value: page.value,
          ...(page.next ? { "@odata.nextLink": page.next } : {}),
        });
      }),
    };
    return builder;
  });

  return {
    client: createMockOutlookClient(api),
    api,
    post,
    patch,
    postedPaths,
    patchedPaths,
    filters,
  };
}

function createMockOutlookClient(api: ReturnType<typeof vi.fn>) {
  return {
    getClient: vi.fn().mockReturnValue({ api }),
    invalidateCategoryMapCache: vi.fn(),
  } as unknown as OutlookClient & {
    invalidateCategoryMapCache: ReturnType<typeof vi.fn>;
  };
}
