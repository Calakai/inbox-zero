import { describe, test, vi } from "vitest";
import { shouldRunEvalTests } from "@/__tests__/eval/models";
import { getEmail, getEmailAccount, getRule } from "@/__tests__/helpers";
import { aiChooseRule } from "@/utils/ai/choose-rule/ai-choose-rule";
import { isCompletedPurchase } from "@/utils/ai/choose-rule/receipt-guard";
import {
  ALERT_FIXTURES,
  HELD_OUT_NON_RECEIPTS,
  HELD_OUT_RECEIPTS,
  JOB_MAIL_FIXTURES,
  MARKETING_FIXTURES,
  NEAR_MISS_FIXTURES,
  RECEIPT_FIXTURES,
} from "@/utils/ai/choose-rule/receipt-guard.fixtures";
import { createScopedLogger } from "@/utils/logger";

// pnpm test-ai eval/receipt-purchase
// One receipt rule, one request at a time. Prints counts, not a pass or fail.

vi.mock("@/utils/redis/usage", async (importActual) => ({
  ...(await importActual<typeof import("@/utils/redis/usage")>()),
  saveUsage: vi.fn(),
}));
vi.mock("@inboxzero/tinybird-ai-analytics", () => ({ publishAiCall: vi.fn() }));

const logger = createScopedLogger("eval-receipt-purchase");

const receipt = getRule(
  "Only official purchase receipts: emails whose primary purpose is a completed order confirmation, purchase/payment receipt, invoice, or transaction record with an order number and amount paid. Do NOT match marketing emails, newsletters, promotions, product announcements, feature announcements, account or security alerts, statements, bills, payment reminders, appointment or booking confirmations, subscriptions/renewal notices, job applications, or social notifications.",
  [],
  "Receipt",
);
const emailAccount = {
  ...getEmailAccount(),
  about:
    process.env.EVAL_ABOUT ||
    "I am looking for a job. Job applications, interviews, and recruiter replies are very high priority for me.",
};

describe.runIf(shouldRunEvalTests())("Eval: receipts need a purchase", () => {
  test("counts wrongly moved and wrongly left", async () => {
    const counts = {
      modelMovedNonReceipts: 0,
      modelLeftReceipts: 0,
      finalMovedNonReceipts: 0,
      finalLeftReceipts: 0,
    };
    const nonReceipts = [
      ...JOB_MAIL_FIXTURES,
      ...NEAR_MISS_FIXTURES,
      ...MARKETING_FIXTURES,
      ...ALERT_FIXTURES,
      ...HELD_OUT_NON_RECEIPTS,
    ];
    const receipts = [...RECEIPT_FIXTURES, ...HELD_OUT_RECEIPTS];

    for (const fixture of [...nonReceipts, ...receipts]) {
      const unsubscribe =
        "bulk" in fixture && fixture.bulk
          ? "<mailto:stop@shop.example>"
          : undefined;
      const { rules } = await aiChooseRule({
        email: getEmail({
          ...fixture,
          content: fixture.body,
          listUnsubscribe: unsubscribe,
        }),
        rules: [receipt],
        emailAccount,
        logger,
      });
      const modelMoved = rules.length > 0;
      const finalMoved =
        modelMoved &&
        isCompletedPurchase({
          headers: {
            ...fixture,
            to: "",
            date: "",
            "list-unsubscribe": unsubscribe,
          },
          textPlain: fixture.body,
          snippet: "",
        });

      if (nonReceipts.includes(fixture)) {
        if (modelMoved) counts.modelMovedNonReceipts++;
        if (finalMoved) counts.finalMovedNonReceipts++;
      } else {
        if (!modelMoved) counts.modelLeftReceipts++;
        if (!finalMoved) {
          counts.finalLeftReceipts++;
          console.log("receipt-purchase { left:", fixture.subject, "}");
        }
      }
    }

    console.log("receipt-purchase", counts);
  }, 1_200_000);
});
