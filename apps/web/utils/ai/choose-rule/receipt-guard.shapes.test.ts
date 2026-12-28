import { describe, expect, it } from "vitest";
import { isCompletedPurchase } from "@/utils/ai/choose-rule/receipt-guard";

// Made-up mail only. Shapes of true receipts, with the small print that real
// ones carry, and shapes that must stay in the inbox.
const SMALL_PRINT =
  "Questions about a refund? See your account balance and monthly statement. Bank transfer and deposit options are in settings.";

const receipts: [shape: string, subject: string, body: string][] = [
  [
    "code host",
    "[Codeyard] Payment Receipt for sam-dev",
    "Total: $4.00 USD. Charged to Visa ending 1111.",
  ],
  ["payment service, paid", "Fern Studio: $30.00 USD", "You paid $30.00 USD."],
  [
    "payment service, sent",
    "Fern Studio: $30.00 USD",
    "You sent a payment of $30.00 USD.",
  ],
  [
    "store",
    "Ordered 2 items: Office Supplies",
    "Arriving Friday. Order total: $18.40.",
  ],
  [
    "food app",
    "Your Sunday evening order with Munchly",
    "Pad thai $14.00. Total $18.12.",
  ],
  ["deli", "Corner Deli Mobile Ordering Receipt", "Reuben $11.50."],
  ["local app", "Munchly Local - Order Received", "2 loaves. Total $12.00."],
  ["purchase", "Thank You For Your Purchase", "Pro plugin $29.00."],
  ["store order", "Thank you for your Pine & Co order!", "Lamp $34.00."],
  ["merchant", "Your purchase from Fern Studio", "Print $22.00."],
  [
    "lender",
    "Your payment has been applied",
    "We applied $150.00. Remaining balance $900.00. Next payment due June 1.",
  ],
];

const stays: [shape: string, subject: string, body: string][] = [
  [
    "billing problem",
    "We had a problem billing your account",
    "We could not charge $9.99. Thank you for your purchase history.",
  ],
  ["invoice", "Your invoice is available", "Invoice total $64.10."],
  [
    "declined",
    "Your debit card was declined",
    "You paid nothing. $42.00 at Fern Studio.",
  ],
  ["upcoming", "Upcoming Payment", "$15.00 will leave your account."],
  ["statement", "Your latest statement", "Payment received: $75.00."],
  ["refund", "We've refunded $29.00", "Thank you for your order."],
  ["shipped", "Shipped 2 items", "Order total: $18.40."],
  ["delivered", "Delivered 2 items", "Order total: $18.40."],
  ["reward", "Reward drop! $5 Off $20+", "Order now. Show your receipt."],
  [
    "free shipping",
    "Free shipping on your next order",
    "Thank you for your order last month. Orders over $25.",
  ],
  [
    "ad naming the next order",
    "$5 off your next order with Munchly",
    "Use it by Friday.",
  ],
  ["unpaid order", "Order Received", "Total $12.00. Amount due: $12.00."],
  [
    "unpaid purchase",
    "Thank you for your order",
    "Total $12.00. Please pay within 10 days.",
  ],
  [
    "declined order",
    "Your Sunday evening order with Munchly",
    "Your card was declined for $18.12.",
  ],
  ["bare amount", "Fern Studio: $30.00 USD", "Fern Studio sent you a request."],
];

const message = (subject: string, body: string, bulk = false) => ({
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

describe("receipt shapes", () => {
  it.each(receipts)("passes: %s", (_shape, subject, body) => {
    const full = `${body}\n\n${SMALL_PRINT}`;

    expect(isCompletedPurchase(message(subject, full))).toBe(true);
    expect(isCompletedPurchase(message(subject, full, true))).toBe(true);
  });

  it.each(stays)("stays: %s", (_shape, subject, body) => {
    expect(isCompletedPurchase(message(subject, body))).toBe(false);
    expect(
      isCompletedPurchase(message(subject, `${body}\n\n${SMALL_PRINT}`, true)),
    ).toBe(false);
  });
});
