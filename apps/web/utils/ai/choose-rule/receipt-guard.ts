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
  // Checked before anything can pass the mail.
  if (UNPAID.test(text) || CALL_TO_UNDO.test(text)) return false;

  // A subject that proves a purchase outweighs the small print, where true
  // receipts speak of refunds and balances.
  const subjectProves =
    PURCHASE_PROOF_SUBJECT.test(subject) ||
    (AMOUNT_SUBJECT.test(subject) && PAID_BY_YOU.test(text));
  if (subjectProves) return !BILL.test(subject);

  // Otherwise even a mild bill word keeps the mail, whatever else it says.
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
// Money still to be paid, given back, or a payment that did not happen: firm
// enough to overrule any subject.
const UNPAID = new RegExp(
  [
    String.raw`\b(past due|overdue|unpaid|days to pay|net 30|declined)\b`,
    String.raw`\b(amount|balance|total) due\b(?! ?:? ?[$€£]? ?0\.00)`,
    // "Returns are due in 30 days" is not money, so a money word must lead.
    String.raw`\b(invoice|payment|balance|amount)\b([^.!?]|\.\d){0,30}\bdue (now|today|on|by|upon|within|in)\b`,
    String.raw`\b(please (pay|ensure|settle|remit)|pay (now|invoice)|pay by (\d|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))`,
    String.raw`\b(not (yet )?(been )?paid|no payment (has been |was )?received|awaiting (your )?payment)\b`,
    String.raw`\bpayment\b([^.!?]|\.\d){0,30}\b(pending|scheduled|failed|unsuccessful)\b`,
    String.raw`\b(once|when|after) we(?:'ve| have)? received? your payment\b`,
    String.raw`(\b(unable to|could not|couldn't|cannot|can't)) (be )?(process|charge|complete)`,
    String.raw`\bproblem (billing|charging)\b`,
    String.raw`\bpayable (within|by|on|upon|in)\b`,
    String.raw`\b((will|'ll) (collect|take) payment|(payment|cash) (on|upon) delivery)\b`,
    String.raw`\b(refund of [$€£]|(has been|was|we(?:'ve| have)?) refunded|refund (issued|processed))`,
  ].join("|"),
  "i",
);
// The shape of a fake receipt: ring this number to cancel or get the money back.
const CALL_TO_UNDO =
  /\bcall\b[^!?]{0,40}?\d[\d ().-]{7,}\d[^.!?]{0,40}\b(cancel|refund|dispute)|\b(cancel|refund|dispute)\w*\b[^.!?]{0,40}?\bcall(ing)?\b[^!?]{0,30}?\d[\d ().-]{7,}\d/i;
// Milder words, for mail whose subject proves nothing.
const BILL = new RegExp(
  [
    String.raw`\b(bills?|statement|balance|due(?! to\b)|outstanding|payable)\b`,
    String.raw`\b(owe[ds]?|reminder|auto-?pay|automatic payments?)\b`,
    String.raw`\bplease send\b`,
    String.raw`\bnot (yet )?(been )?(charged|received)\b`,
    String.raw`(\b(will|to|must|should)|'ll) be (charged|billed|debited|paid)\b`,
    String.raw`(\bwill|'ll) (charge|bill|debit)\b`,
    String.raw`\b(to pay|pay (by|your))\b`,
    String.raw`\b(scheduled|upcoming|deposits?|refunds?|refunded|credited|transfers?)\b`,
    // A payment spoken of as conditional or still to come.
    String.raw`(\b(if|once|when|after|until|unless|before|will|would)|'ll)( [\w']+){0,3} (pay|paid|payment)\b`,
  ].join("|"),
  "i",
);
const NOT_A_PURCHASE_SUBJECT =
  /\b(shipped|shipping|dispatched|out for delivery|delivered|on (its|the) way|tracking|booking|reservation|appointment|on hold|cancell?ed|cancellation|trial|renews (on|soon)|renewing soon|upcoming (renewal|charge|payment)|\d+% off|save \d+%|sign-?in|security|suspicious|alert|newsletter|digest|reward|next order|is free|free delivery)|\$\d+ off\b/i;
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
