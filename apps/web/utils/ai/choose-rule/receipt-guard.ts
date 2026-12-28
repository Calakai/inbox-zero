import { emailToContentForAI } from "@/utils/ai/content-sanitizer";
import type { ParsedMessage } from "@/utils/types";

// Why: filing mail as a receipt takes it out of the inbox, and the model can
// pick the only rule just because a mail matters. Plain code checks that there
// was a purchase. In doubt the mail stays in the inbox.
export function isCompletedPurchase(
  message: Pick<
    ParsedMessage,
    "headers" | "textHtml" | "textPlain" | "snippet"
  >,
) {
  const subject = fold(message.headers.subject ?? "");
  const body = emailToContentForAI(message, { maxLength: 0 });
  const text = fold(`${subject} ${body}`);

  if (JOB_MAIL.test(text) || !MONEY.test(text)) return false;
  if (NOT_A_PURCHASE_SUBJECT.test(subject)) return false;

  // A subject that proves a purchase outweighs the small print, where true
  // receipts speak of refunds and balances. Only an unpaid amount overrules it.
  const subjectProves =
    PURCHASE_PROOF_SUBJECT.test(subject) ||
    (AMOUNT_SUBJECT.test(subject) && PAID_BY_YOU.test(text));
  if (subjectProves) return !BILL.test(subject) && !UNPAID.test(text);

  // Otherwise a mail that asks for money, or tells of money still owed, is a
  // bill and stays, whatever else it says.
  if (BILL.test(text)) return false;
  // Newsletters and sales mail use these words in passing, so bulk mail has to
  // say so in its subject.
  if (message.headers["list-unsubscribe"] && !PURCHASE_SUBJECT.test(subject)) {
    return false;
  }
  return FINISHED_ACT.test(text);
}

function fold(text: string) {
  return text.replace(/\s+/g, " ").replaceAll("’", "'").trim();
}

const JOB_MAIL =
  /\b(your application|job application|applying|applicants?|you(?:'ve| have)? applied|interview\w*|recruit\w*|talent (acquisition|team)|hiring (team|manager|process)|candidates?|candidacy|job offer|offer letter|offer of employment|pleased to offer you|salary|assessment|(this|the|a|our) ([\w-]+ ){0,4}(position|role)|(your|a|the|attached) (cv|resume))\b|r[ée]sumé/i;
// The one list of what makes a mail a bill.
const BILL = new RegExp(
  [
    String.raw`\b(bills?|statement|balance|due(?! to\b)|overdue|outstanding)\b`,
    String.raw`\b(unpaid|owe[ds]?|reminder|auto-?pay|automatic payments?)\b`,
    String.raw`\bplease (pay|ensure|send|settle|remit)\b`,
    String.raw`\bnot (yet )?(been )?(paid|charged|received)\b`,
    String.raw`(\b(will|to|must|should)|'ll) be (charged|billed|debited|paid)\b`,
    String.raw`(\bwill|'ll) (charge|bill|debit)\b`,
    String.raw`\b(to pay|pay (now|by|your))\b`,
    String.raw`\b(payment|card) (failed|was declined|declined|was unsuccessful)\b`,
    String.raw`\b(unable|could not|couldn't) (to )?(process|charge)\b`,
    String.raw`\b(payable|pay invoice|pay now|days to pay|net 30|declined)\b`,
    String.raw`\b(scheduled|upcoming|deposits?|refunds?|refunded|credited|transfers?)\b`,
    // A payment spoken of as conditional or still to come.
    String.raw`(\b(if|once|when|after|until|unless|before|will|would)|'ll)( [\w']+){0,3} (pay|paid|payment)\b`,
  ].join("|"),
  "i",
);
// Money that is still to be paid, said firmly enough to overrule the subject.
const UNPAID =
  /\b(past due|overdue|unpaid|(amount|balance) due(?! ?:? ?\$0\.00)|payment (is due|due (now|today))|due (upon|within|in \d+)|please (pay|ensure|settle|remit)|pay (now|invoice)|days to pay|net 30|not (yet )?(been )?paid|awaiting (your )?payment|payment (is )?pending|(once|when|after) we(?:'ve| have)? received? your payment|declined|payment (failed|was unsuccessful)|(unable|could not|couldn't) (to )?(process|charge)|problem (billing|charging|with your payment))\b/i;
const NOT_A_PURCHASE_SUBJECT =
  /\b(shipped|shipping|out for delivery|delivered|on (its|the) way|tracking|booking|reservation|appointment|trial|renews (on|soon)|renewing soon|upcoming (renewal|charge|payment)|\d+% off|save \d+%|sign-?in|security|suspicious|alert|newsletter|digest|reward|next order|free delivery)|\$\d+ off\b/i;
// Subjects that by themselves say a purchase happened.
const PURCHASE_PROOF_SUBJECT = new RegExp(
  [
    String.raw`^(\[[^\]]+\] )?((re|fwd?): )?(your ([\w-]+ ){0,2}receipt\b|receipt (from|for|#))`,
    String.raw`\b(payment|sales|purchase|order|ordering) receipt\b`,
    String.raw`\b(order|purchase|payment) confirm\w*`,
    String.raw`^ordered:? \d+ items?\b`,
    String.raw`^your ([\w'-]+ ){0,3}order with\b`,
    String.raw`\border received\b`,
    String.raw`^thank(s| you) for your ([\w'&.-]+ ){0,3}(order|purchase)\b`,
    String.raw`^your purchase (from|at)\b`,
    String.raw`\bpayment (has been|was) (applied|received)\b`,
  ].join("|"),
  "i",
);
// A payment service names the merchant and the amount, then says who paid.
const AMOUNT_SUBJECT = /: [$€£]\s?[\d,]+\.\d{2}( [A-Z]{3})?$/;
const PAID_BY_YOU = /\b(you paid|you(?:'ve)? sent (a payment|[$€£]))/i;
const PURCHASE_SUBJECT =
  /\b(receipt|order|payment|invoice|purchase|you(?:'ve| have)? paid)\b/i;
const MONEY =
  /[$€£¥₹]\s?\d|\b(USD|EUR|GBP|CAD|AUD)\s?\d|\d[.,]\d{2}\s?(USD|EUR|GBP|CAD|AUD|€)/;
// Past acts with the buyer or the order as subject, and the labels receipts use.
const FINISHED_ACT =
  /\b(you(?:'ve| have)? paid|you sent a payment|you (were|have been) charged|(was|has been) charged|we(?:'ve| have)? (charged|received your payment)|payment (was |has been )?received|order (is |has been |was )?(confirmed|placed|received)|thank(s| you) for (your )?(order|purchase|payment)|amount paid|total (paid|charged)|date paid)\b|[.:|] paid (on|with|by|via)\b/i;
