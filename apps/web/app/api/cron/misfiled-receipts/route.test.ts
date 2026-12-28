import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";
import prisma from "@/utils/__mocks__/prisma";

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
