import { describe, expect, it } from "vitest";
import { isCompletedPurchase } from "@/utils/ai/choose-rule/receipt-guard";
import {
  ALERT_FIXTURES,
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
