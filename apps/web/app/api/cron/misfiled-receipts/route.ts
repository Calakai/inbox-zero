import { NextResponse } from "next/server";
import groupBy from "lodash/groupBy";
import { ExecutedRuleStatus, SystemType } from "@/generated/prisma/enums";
import { isCompletedPurchase } from "@/utils/ai/choose-rule/receipt-guard";
import { hasCronSecret } from "@/utils/cron";
import { createEmailProvider } from "@/utils/email/provider";
import { withError } from "@/utils/middleware";
import prisma from "@/utils/prisma";

export const maxDuration = 300;

const DAYS = 14;

// Why: the app keeps no mail text, so judging what was filed means reading it
// again. Read only: nothing is moved or recorded.
export const GET = withError("cron/misfiled-receipts", async (request) => {
  if (!hasCronSecret(request)) {
    return new Response("Unauthorized", { status: 401 });
  }

  const filed = await prisma.executedRule.findMany({
    where: {
      status: ExecutedRuleStatus.APPLIED,
      rule: { systemType: SystemType.RECEIPT },
      createdAt: { gt: new Date(Date.now() - DAYS * 24 * 60 * 60 * 1000) },
    },
    distinct: ["emailAccountId", "messageId"],
    orderBy: { createdAt: "desc" },
    select: {
      messageId: true,
      emailAccountId: true,
      emailAccount: {
        select: { account: { select: { provider: true } } },
      },
    },
  });

  let checked = 0;
  const wrong: {
    date: string;
    from: string;
    subject: string;
    messageId: string;
  }[] = [];

  for (const rows of Object.values(groupBy(filed, "emailAccountId"))) {
    const provider = await createEmailProvider({
      emailAccountId: rows[0].emailAccountId,
      provider: rows[0].emailAccount.account.provider,
      logger: request.logger,
    });
    const messages = await provider.getMessagesBatch(
      rows.map((row) => row.messageId),
    );
    checked += messages.length;

    for (const message of messages) {
      if (isCompletedPurchase(message)) continue;
      wrong.push({
        date: message.headers.date,
        from: message.headers.from,
        subject: message.headers.subject,
        messageId: message.id,
      });
    }
  }

  return NextResponse.json({ filed: filed.length, checked, wrong });
});
