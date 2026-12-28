import { describe, expect, it } from "vitest";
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

const toMessage = ({
  subject,
  body,
  bulk,
}: {
  subject: string;
  body: string;
  bulk?: boolean;
}) => ({
  headers: {
    subject,
    from: "",
    to: "",
    date: "",
    ...(bulk && { "list-unsubscribe": "<mailto:stop@shop.example>" }),
  },
  textPlain: body,
  textHtml: undefined,
  snippet: "",
});

describe("isCompletedPurchase", () => {
  it.each(JOB_MAIL_FIXTURES)("keeps job mail: $subject", (fixture) => {
    expect(isCompletedPurchase(toMessage(fixture))).toBe(false);
  });

  it.each(RECEIPT_FIXTURES)("files a receipt: $subject", (fixture) => {
    expect(isCompletedPurchase(toMessage(fixture))).toBe(true);
  });

  it.each(NEAR_MISS_FIXTURES)("keeps a near miss: $subject", (fixture) => {
    expect(isCompletedPurchase(toMessage(fixture))).toBe(false);
  });

  it.each(MARKETING_FIXTURES)("keeps marketing: $subject", (fixture) => {
    expect(isCompletedPurchase(toMessage(fixture))).toBe(false);
  });

  it.each(ALERT_FIXTURES)("keeps an alert: $subject", (fixture) => {
    expect(isCompletedPurchase(toMessage(fixture))).toBe(false);
  });

  it("files a shop receipt that carries an unsubscribe header", () => {
    const fixture = { ...RECEIPT_FIXTURES[0], bulk: true };

    expect(isCompletedPurchase(toMessage(fixture))).toBe(true);
  });

  it.each(HELD_OUT_NON_RECEIPTS)("keeps held-out: $subject", (fixture) => {
    expect(isCompletedPurchase(toMessage(fixture))).toBe(false);
  });

  it.each(HELD_OUT_RECEIPTS)("files held-out: $subject", (fixture) => {
    expect(isCompletedPurchase(toMessage(fixture))).toBe(true);
  });

  it.each([
    ["Plan", "Amount paid: $9.99.\nYour plan will renew May 1.", true],
    ["Order", "Thank you for your\r\norder. Total $12.00.", true],
    ["Account", "Amount\npaid $5.00, balance due $40.00.", false],
    [
      "Invoice",
      "Invoice #77120, $64.10. Payment method: Visa. We'll charge you May 1.",
      false,
    ],
    ["Weekend", "Order by Friday. From $19. Keep your receipt.", false],
    ["Card", "Your $12.00 will be\npaid with Visa on May 1.", false],
    ["Card", "You have not been charged the $12.00.", false],
    [
      "Invoice",
      "Invoice $64.10 due May 1. You'll receive a payment confirmation.",
      false,
    ],
    ["Invoice", "Invoice $64.10. You’ll get a payment confirmation.", false],
    ["Water", "$64.10. If not paid by May 1, a fee applies.", false],
    ["Water", "$64.10. Once we've received your payment, we ship.", false],
    ["Water", "Thank you for your order. $64.10 is due 05/01.", false],
    [
      "Order",
      "Thank you for your order. $5.00. If you have questions about your payment, write us.",
      true,
    ],
    ["Invoice", "Invoice $64.10. A payment confirmation will follow.", false],
    ["Invoice", "Invoice $64.10. An order confirmation follows.", false],
    ["Order confirmation", "Total $64.10.", true],
    ["Payment confirmation", "$64.10", true],
  ])("%s: %j", (subject, body, moved) => {
    expect(isCompletedPurchase(toMessage({ subject, body }))).toBe(moved);
  });

  const BILL_PHRASES = [
    "Your bill is ready.",
    "Your statement is available.",
    "New balance: $80.00.",
    "Due May 1.",
    "AutoPay runs June 5.",
    "Please pay.",
    "Please ensure it is paid by the 5th.",
    "It has not been paid.",
    "Amount owed: $9.",
    "A friendly reminder.",
    "You will be charged.",
    "You’ll be billed.",
    "It must be paid.",
    "If not paid by May 1, a fee applies.",
    "Payable within 10 days.",
    "Pay invoice.",
    "Pay now.",
    "Scheduled for May 1.",
    "Upcoming.",
    "Deposit.",
    "Refund.",
    "You were refunded.",
    "Your card was credited.",
    "Transfer.",
    "Declined.",
    "You have 30 days to pay.",
    "Net 30.",
  ];
  const PROOF_PHRASES = [
    "You paid.",
    "Payment received.",
    "We received your payment.",
    "Your order is confirmed.",
    "Thank you for your order.",
    "Thank you for your purchase.",
    "Amount paid.",
    "Total charged.",
    "Paid with Visa.",
  ];

  it.each(PROOF_PHRASES)("files on proof alone: %s", (proof) => {
    const message = toMessage({ subject: "Hello", body: `$75.00. ${proof}` });

    expect(isCompletedPurchase(message)).toBe(true);
  });

  it.each(BILL_PHRASES)("keeps a bill whatever it also says: %s", (bill) => {
    const moved = PROOF_PHRASES.flatMap((proof) => [
      `$75.00. ${proof} ${bill}`,
      `$75.00. ${bill} ${proof}`,
    ]).filter((body) =>
      // A subject that proves a purchase is held to fewer words; see shapes.
      isCompletedPurchase(toMessage({ subject: "Hello", body })),
    );

    expect(moved).toEqual([]);
  });

  it('does not take "was paid" as proof on its own', () => {
    const body = "$75.00. Your invoice was paid.";

    expect(isCompletedPurchase(toMessage({ subject: "Hello", body }))).toBe(
      false,
    );
  });

  it("keeps an empty message", () => {
    expect(isCompletedPurchase(toMessage({ subject: "", body: "" }))).toBe(
      false,
    );
  });

  it("reads past the text the model is shown", () => {
    const body = `${"Thank you for your order.\n".repeat(200)}Order total: $5.00\nWindows line\r\n`;

    expect(isCompletedPurchase(toMessage({ subject: "Order", body }))).toBe(
      true,
    );
  });

  it("reads an HTML-only receipt", () => {
    const message = {
      ...toMessage({ subject: "Your receipt", body: "" }),
      textPlain: undefined,
      textHtml:
        "<html><body><p>Amount paid</p><table><tr><td>$3.00</td></tr></table></body></html>",
    };

    expect(isCompletedPurchase(message)).toBe(true);
  });
});
