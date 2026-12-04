import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createTestLogger } from "@/__tests__/helpers";
import { createEmailProvider } from "@/utils/email/provider";
import { resolveMcpEmailAccount } from "@/utils/mcp/account-selection";
import { searchInboxForMcp, searchInboxInputShape } from "./email-tools";
import {
  gmailAccount,
  heldKey,
  outlookAccount,
  page,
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

function mockSearchPages(pages: Array<ReturnType<typeof page>>) {
  const searchMessages = vi.fn();
  for (const result of pages) searchMessages.mockResolvedValueOnce(result);
  vi.mocked(createEmailProvider).mockResolvedValue({ searchMessages } as never);
  return searchMessages;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(resolveMcpEmailAccount).mockResolvedValue(gmailAccount);
  useRedisMap();
});

describe("search_inbox result size and paging", () => {
  it("returns 40 results by default, fetched as two pages of 20", async () => {
    const searchMessages = mockSearchPages([
      page(20, "t1"),
      page(20, "t2"),
      page(20, "t3"),
    ]);

    const result = await searchInboxForMcp({
      userId: "user_1",
      query: "sale",
      logger,
    });

    expect(searchMessages).toHaveBeenCalledTimes(2);
    expect(searchMessages).toHaveBeenNthCalledWith(1, {
      query: "sale",
      maxResults: 20,
      pageToken: undefined,
    });
    expect(searchMessages).toHaveBeenNthCalledWith(2, {
      query: "sale",
      maxResults: 20,
      pageToken: "t1",
    });
    expect(result.messages).toHaveLength(40);
    expect(result).toMatchObject({ hasMore: true, nextPageToken: "t2" });
  });

  it("returns up to 100 results, five pages of 20, and no more", async () => {
    const searchMessages = mockSearchPages(
      [1, 2, 3, 4, 5, 6].map((n) => page(20, `t${n}`)),
    );

    const result = await searchInboxForMcp({
      userId: "user_1",
      query: "sale",
      maxResults: 100,
      logger,
    });

    expect(searchMessages).toHaveBeenCalledTimes(5);
    expect(result.messages).toHaveLength(100);
    expect(result).toMatchObject({ hasMore: true, nextPageToken: "t5" });
  });

  it("accepts 1 to 100 results and nothing outside that", () => {
    const schema = z.object(searchInboxInputShape);

    expect(schema.safeParse({ maxResults: 1 }).success).toBe(true);
    expect(schema.safeParse({ maxResults: 100 }).success).toBe(true);
    expect(schema.safeParse({ maxResults: 101 }).success).toBe(false);
    expect(schema.safeParse({ maxResults: 0 }).success).toBe(false);
  });

  it("never returns more than asked: 50 gives two whole pages, 30 gives one", async () => {
    mockSearchPages([page(20, "t1"), page(20, "t2"), page(20, "t3")]);
    const fifty = await searchInboxForMcp({
      userId: "user_1",
      query: "sale",
      maxResults: 50,
      logger,
    });
    expect(fifty.messages).toHaveLength(40);
    expect(fifty.nextPageToken).toBe("t2");

    mockSearchPages([page(20, "t1"), page(20, "t2")]);
    const thirty = await searchInboxForMcp({
      userId: "user_1",
      query: "sale",
      maxResults: 30,
      logger,
    });
    expect(thirty.messages).toHaveLength(20);
    expect(thirty.nextPageToken).toBe("t1");
  });

  it("asks the provider for only what it needs below one page", async () => {
    const searchMessages = mockSearchPages([page(5, "t1")]);

    const result = await searchInboxForMcp({
      userId: "user_1",
      query: "sale",
      maxResults: 5,
      logger,
    });

    expect(searchMessages).toHaveBeenCalledTimes(1);
    expect(searchMessages).toHaveBeenCalledWith(
      expect.objectContaining({ maxResults: 5 }),
    );
    expect(result.messages).toHaveLength(5);
  });

  it("stops at the last page and gives no next-page hint", async () => {
    const searchMessages = mockSearchPages([page(12)]);

    const result = await searchInboxForMcp({
      userId: "user_1",
      query: "sale",
      logger,
    });

    expect(searchMessages).toHaveBeenCalledTimes(1);
    expect(result.hasMore).toBe(false);
    expect(result.nextPageToken).toBeUndefined();
    expect(result).not.toHaveProperty("nextPage");
  });

  it("carries on from the page token it is given", async () => {
    const searchMessages = mockSearchPages([page(20)]);

    await searchInboxForMcp({
      userId: "user_1",
      query: "sale",
      pageToken: "t-7",
      maxResults: 20,
      logger,
    });

    expect(searchMessages).toHaveBeenCalledWith(
      expect.objectContaining({ pageToken: "t-7" }),
    );
  });

  it("tells the model how to get the next page when there is more", async () => {
    mockSearchPages([page(20, "t1")]);

    const result = await searchInboxForMcp({
      userId: "user_1",
      query: "sale",
      maxResults: 20,
      logger,
    });

    expect(result.hasMore).toBe(true);
    expect(result).toHaveProperty(
      "nextPage",
      expect.stringContaining("pageToken set to nextPageToken"),
    );
  });

  it("stops after 10 requests when pages keep coming back thin", async () => {
    const searchMessages = vi
      .fn()
      .mockImplementation(async () => page(1, "more"));
    vi.mocked(createEmailProvider).mockResolvedValue({
      searchMessages,
    } as never);

    const result = await searchInboxForMcp({
      userId: "user_1",
      query: "sale",
      maxResults: 100,
      logger,
    });

    expect(searchMessages).toHaveBeenCalledTimes(10);
    expect(result.messages).toHaveLength(10);
    expect(result.hasMore).toBe(true);
  });

  it("records the folders it saw mail in on every page", async () => {
    vi.mocked(resolveMcpEmailAccount).mockResolvedValue(outlookAccount);
    mockSearchPages([page(20, "t1", "receipts"), page(20, "t2", "projects")]);

    await searchInboxForMcp({ userId: "user_1", query: "sale", logger });

    expect(recordedKeys().sort()).toEqual(
      [heldKey("receipts"), heldKey("projects")].sort(),
    );
  });
});
