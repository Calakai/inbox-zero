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
  ["purchase", "Thank You For Your Purchase", "Pro plugin $29.00."],
  ["store order", "Thank you for your Pine & Co order!", "Lamp $34.00."],
  ["merchant", "Your purchase from Fern Studio", "Print $22.00."],
];

const stays: [shape: string, subject: string, body: string][] = [
  // True receipts under general subjects: small print keeps them, by choice.
  [
    "local app",
    "Munchly Local - Order Received",
    `2 loaves. Total $12.00. ${SMALL_PRINT}`,
  ],
  [
    "lender",
    "Your payment has been applied",
    "We applied $150.00. Remaining balance $900.00. Next payment due June 1.",
  ],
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

// From the review of the first version; each was wrong then.
const reviewed: [
  subject: string,
  body: string,
  moved: boolean,
  bulk?: boolean,
][] = [
  [
    "Payment confirmation",
    "Your payment of $80.00 is scheduled for May 1.",
    false,
  ],
  ["Order confirmation", "Total due: $64.10. Due date: May 1.", false],
  [
    "Order received",
    "Your payment could not be processed. Total $12.00.",
    false,
  ],
  [
    "Your recent order with Munchly was cancelled",
    "Order total $18.12.",
    false,
  ],
  [
    "Your first order with Munchly is free",
    "Get up to $15. Use it by Friday.",
    false,
    true,
  ],
  ["No payment has been received", "We expected $64.10 on May 1.", false],
  [
    "Order Confirmation #88412",
    "You were charged $499.99. If you did not order this, call 1-800-555-0100 for a refund.",
    false,
  ],
  [
    "Your order with Fern Studio has been dispatched",
    "Order total $18.40.",
    false,
  ],
  [
    "Order #5531",
    "Thank you for your order. Total $12.00. Payment pending.",
    false,
  ],
  ["Your receipt from Fern Studio", "Paid £22.00. Balance due £0.00.", true],
  ["Order confirmation", "Total $34.00. Returns are due within 30 days.", true],
  [
    "Your receipt from Coho Coffee",
    "Total $4.75. Problem with your payment? Contact us.",
    true,
  ],
];

// Ten more each way, written after that fix to look for what it missed.
const probes: [
  subject: string,
  body: string,
  moved: boolean,
  bulk?: boolean,
][] = [
  [
    "Order confirmation",
    "Total $20.00. We will collect payment on delivery.",
    false,
  ],
  ["Your purchase from Fern Studio", "Refund of $22.00 issued.", false],
  ["Your order with Munchly is on hold", "Total $18.00.", false],
  [
    "Payment receipt",
    "This is a sample. Amount due: USD 40.00 by Friday.",
    false,
  ],
  ["Order received", "Invoice total €90,00. Payable within 14 days.", false],
  [
    "Thank you for your order",
    "Total $12.00. Your card could not be charged.",
    false,
  ],
  [
    "Your receipt from Fern Studio",
    "You were charged $99.00. Not you? Call +1 (800) 555-0100 to cancel.",
    false,
  ],
  ["Save 30% on your order", "Thank you for your order. $5.00.", false],
  ["Action needed: update payment for your order", "Total $12.00.", false],
  [
    "Complete your purchase",
    "Your cart total is $42.00. Order confirmation follows.",
    false,
  ],
  [
    "Your Fern Studio receipt",
    "Total $8.00. Refunds take five days if you return an item.",
    true,
  ],
  ["Receipt from Coho Coffee #2231", "$4.75 Visa 1111.", true],
  [
    "Order confirmation",
    "Total $34.00. Call us on 1-800-555-0100 with questions.",
    true,
  ],
  [
    "Thank you for your order!",
    "Total $34.00. Free returns. Payment method: Visa.",
    true,
  ],
  ["Ordered: 1 item", "Order total $9.99.", true],
  ["Payment received", "We received your payment of $60.00.", true],
  // A true receipt that stays: an invoice subject proves nothing, and "due" is
  // a bill word there.
  [
    "Your invoice from Litware",
    "Amount paid $12.00. Amount due $0.00. Date due May 1.",
    false,
  ],
  [
    "Pine & Co sales receipt",
    "Total $15.00. You can cancel your membership any time.",
    true,
  ],
  ["Fern Studio: €12.00 EUR", "You sent €12.00 EUR to Fern Studio.", true],
  [
    "Your purchase from Fern Studio",
    "$22.00. Didn't make this purchase? Contact us.",
    true,
  ],
];

// From the third review: general subjects must not hide a bill.
const hidden: [subject: string, body: string, moved: boolean][] = [
  [
    "Payment confirmation",
    "Your payment of $85.00 will be processed on January 5.",
    false,
  ],
  [
    "Order confirmation #2291",
    "Total $480.00. Payment due: January 15, 2027.",
    false,
  ],
  [
    "Order received",
    "Total $64.00. Your payment didn't go through, so please update your card.",
    false,
  ],
  [
    "Order Confirmation #PP-88213",
    "Thank you for your order. $399.99 will be debited from your account within 24 hours. If you did not authorize this, contact our help desk at +1 (888) 555-0142.",
    false,
  ],
  [
    "Did you make this purchase?",
    "Your card ending 1111 was charged $950.00 at Fern Electronics. If this wasn't you, contact us right away.",
    false,
  ],
  [
    "Your receipt from Fern Studio",
    "Paid $5.00. Total due: USD 0.00. Balance due €0,00.",
    true,
  ],
  [
    "Order confirmation",
    "Thank you for your order. Total $5.00. Amount due: 0,00 €.",
    true,
  ],
  [
    "Your receipt from Fern Studio",
    "$9.00. If you didn't make this purchase, ring +1 (888) 555-0142.",
    false,
  ],
];

// From the fourth review: the live version stopped all four.
const regressed: [subject: string, body: string][] = [
  ["Thank you for your order", "Total $480.00. Payment is due January 15."],
  [
    "Your receipt from Fern Studio",
    "Paid $0.00 today. You will be charged $99.00 on January 5.",
  ],
  [
    "Your Sunday evening order with Munchly",
    "Your order was cancelled. You have not been charged the $18.12.",
  ],
  ["Order confirmation", "Total $12.00. Your card failed."],
  // From the final review: a day range is not a zero due, and a polite ask to
  // send the money is a bill.
  [
    "Your receipt from Fern Studio",
    "Paid $5.00. Balance due 0-30 days: $400.00.",
  ],
  [
    "Thank you for your order",
    "Total €480.00. Please transfer the amount to our bank account within 7 days.",
  ],
];

const PURCHASE_FORMS: [subject: string, body: string][] = [
  ["Your receipt from Fern Studio", ""],
  ["[Codeyard] Payment Receipt for sam-dev", ""],
  ["Corner Deli Mobile Ordering Receipt", ""],
  ["Ordered 2 items: Office Supplies", ""],
  ["Thank you for your order", ""],
  ["Your purchase from Fern Studio", ""],
  ["Your Sunday evening order with Munchly", ""],
  ["Fern Studio: $30.00 USD", "You paid $30.00 USD."],
];

// One sentence for every word the live list stops on, except the small-print
// words: statement, balance, refund, deposit, transfer, credited, reminder.
const LIVE_STRONG = [
  "Your bill.",
  "Your bills.",
  "Due May 1.",
  "It is overdue.",
  "Outstanding.",
  "Unpaid.",
  "You owe.",
  "Amount owed.",
  "He owes.",
  "AutoPay.",
  "Auto-pay.",
  "Automatic payment.",
  "Automatic payments.",
  "Please pay.",
  "Please ensure.",
  "Please send it.",
  "Please settle.",
  "Please remit.",
  "Not paid.",
  "Not charged.",
  "Not received.",
  "Not yet been paid.",
  "You will be charged.",
  "You’ll be billed.",
  "It must be debited.",
  "It should be paid.",
  "Due to be charged.",
  "We will charge you.",
  "We'll bill you.",
  "We will debit it.",
  "How to pay.",
  "Pay now.",
  "Pay by card.",
  "Pay your share.",
  "Payment failed.",
  "Your card failed.",
  "Payment was declined.",
  "Card declined.",
  "Payment was unsuccessful.",
  "Unable to process.",
  "Could not charge.",
  "Couldn't process.",
  "Payable.",
  "Pay invoice.",
  "30 days to pay.",
  "Net 30.",
  "Declined.",
  "Scheduled.",
  "Upcoming.",
  "If you pay.",
  "Once we get payment.",
  "When paid.",
  "After your payment.",
  "Until paid.",
  "Unless you pay.",
  "Before payment.",
  "It will take payment.",
  "We would need payment.",
  "We'll take payment.",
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
  it.each([...reviewed, ...probes])("%s: %j", (subject, body, moved, bulk) => {
    expect(isCompletedPurchase(message(subject, body, bulk))).toBe(moved);
  });

  it.each(regressed)("stays again: %s: %j", (subject, body) => {
    expect(isCompletedPurchase(message(subject, body))).toBe(false);
  });

  it.each(PURCHASE_FORMS)("%s is filed on its own", (subject, proof) => {
    expect(isCompletedPurchase(message(subject, `$30.00. ${proof}`))).toBe(
      true,
    );
  });

  it.each(LIVE_STRONG)("a purchase subject never hides: %s", (phrase) => {
    const moved = PURCHASE_FORMS.filter(([subject, proof]) =>
      isCompletedPurchase(message(subject, `$30.00. ${proof} ${phrase}`)),
    );

    expect(moved).toEqual([]);
  });

  it.each(hidden)("%s: %j", (subject, body, moved) => {
    expect(isCompletedPurchase(message(subject, body))).toBe(moved);
  });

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
