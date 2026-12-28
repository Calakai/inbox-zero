import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";
import prisma from "@/utils/__mocks__/prisma";
import { hasCronSecret } from "@/utils/cron";

const getMessagesBatch = vi.fn();

vi.mock("@/utils/prisma");
vi.mock("@/utils/email/provider", () => ({
  createEmailProvider: vi.fn(async () => ({ getMessagesBatch })),
}));
vi.mock("@/utils/cron", () => ({ hasCronSecret: vi.fn(() => true) }));

const message = (id: string, subject: string, textPlain: string) => ({
  id,
  headers: { subject, from: "shop@shop.example", to: "", date: "" },
  textPlain,
  snippet: "",
});

describe("misfiled receipts list", () => {
  beforeEach(() => vi.clearAllMocks());

  it("refuses a call without the cron secret", async () => {
    vi.mocked(hasCronSecret).mockReturnValueOnce(false);

    const response = await GET(
      new NextRequest("http://localhost/api/cron/misfiled-receipts"),
      {} as any,
    );

    expect(response.status).toBe(401);
    expect(prisma.executedRule.findMany).not.toHaveBeenCalled();
  });

  it("asks for at most 100 messages at a time", async () => {
    prisma.executedRule.findMany.mockResolvedValue(
      Array.from({ length: 205 }, (_, index) => ({
        messageId: `message-${index}`,
        emailAccountId: "account-1",
        emailAccount: { account: { provider: "google" } },
      })) as any,
    );
    getMessagesBatch.mockResolvedValue([]);

    await GET(
      new NextRequest("http://localhost/api/cron/misfiled-receipts"),
      {} as any,
    );

    expect(getMessagesBatch.mock.calls.map(([ids]) => ids.length)).toEqual([
      100, 100, 5,
    ]);
  });

  it("leaves out only mail whose move was skipped", async () => {
    prisma.executedRule.findMany.mockResolvedValue([]);

    await GET(
      new NextRequest("http://localhost/api/cron/misfiled-receipts"),
      {} as any,
    );

    expect(
      prisma.executedRule.findMany.mock.calls[0][0]?.where?.actionItems,
    ).toEqual({
      none: {
        type: { in: ["MOVE_FOLDER", "ARCHIVE"] },
        executionStatus: "SKIPPED",
      },
    });
  });

  it("lists only filed mail that fails the purchase check", async () => {
    prisma.executedRule.findMany.mockResolvedValue(
      ["kept", "wrong", "deleted"].map((messageId) => ({
        messageId,
        emailAccountId: "account-1",
        emailAccount: { account: { provider: "microsoft" } },
      })) as any,
    );
    getMessagesBatch.mockResolvedValue([
      message("kept", "Your receipt", "Amount paid: $3.00"),
      message("wrong", "Reward drop", "You've earned $5.00."),
    ]);

    const response = await GET(
      new NextRequest("http://localhost/api/cron/misfiled-receipts"),
      {} as any,
    );
    const result = await response.json();

    expect(result).toMatchObject({ filed: 3, checked: 2 });
    expect(
      result.wrong.map((row: { messageId: string }) => row.messageId),
    ).toEqual(["wrong"]);
  });
});
