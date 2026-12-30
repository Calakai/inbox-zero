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
  // Neither is money owed, so both are taken out before anything is judged.
  const text = fold(`${subject} ${body}`)
    .replace(NOTHING_DUE, "")
    .replace(RETURN_WINDOW, "");

  if (JOB_MAIL.test(text) || !MONEY.test(text)) return false;
  if (NOT_A_PURCHASE_SUBJECT.test(subject)) return false;
  // Checked before anything can pass the mail.
  if (STRONG.test(text) || CALL_TO_UNDO.test(text)) return false;

  // A subject whose form names a finished purchase outweighs the small print,
  // where true receipts speak of refunds and balances.
  const namesPurchase =
    FINISHED_PURCHASE_SUBJECT.test(subject) ||
    (AMOUNT_SUBJECT.test(subject) && PAID_BY_YOU.test(text));
  if (namesPurchase) return !MILD.test(subject);

  // Under any other subject even a mild bill word keeps the mail.
  if (MILD.test(text)) return false;
  // Newsletters and sales mail use these words in passing, so bulk mail has to
  // say so in its subject.
  if (message.headers["list-unsubscribe"] && !PURCHASE_SUBJECT.test(subject)) {
    return false;
  }
  return FINISHED_ACT.test(text) || CONFIRMATION_SUBJECT.test(subject);
}

function fold(text: string) {
  return text.replace(/\s+/g, " ").replaceAll("’", "'").trim();
}

const JOB_MAIL =
  /\b(your application|job application|applying|applicants?|you(?:'ve| have)? applied|interview\w*|recruit\w*|talent (acquisition|team)|hiring (team|manager|process)|candidates?|candidacy|job offer|offer letter|offer of employment|pleased to offer you|salary|assessment|(this|the|a|our) ([\w-]+ ){0,4}(position|role)|(your|a|the|attached) (cv|resume))\b|r[ée]sumé/i;
// Stops every subject: money owed, to come, given back, or not gone through.
// Dropping a line here lets bills with a receipt-like subject be filed.
const STRONG = new RegExp(
  [
    String.raw`\b(bills?|due(?! to\b)|overdue|outstanding)\b`,
    String.raw`\b(unpaid|owe[ds]?|auto-?pay|automatic payments?)\b`,
    String.raw`\bplease (pay|ensure|send|settle|remit)\b`,
    String.raw`\bnot (yet )?(been )?(paid|charged|received)\b`,
    String.raw`(\b(will|to|must|should)|'ll) be (charged|billed|debited|paid)\b`,
    String.raw`(\bwill|'ll) (charge|bill|debit)\b`,
    String.raw`\b(to pay|pay (now|by|your))\b`,
    String.raw`\b(payment|card) (failed|was declined|declined|was unsuccessful)\b`,
    String.raw`\b(unable|could not|couldn't) (to )?(process|charge)\b`,
    String.raw`\b(payable|pay invoice|pay now|days to pay|net 30|declined)\b`,
    String.raw`\b(scheduled|upcoming)\b`,
    // A payment spoken of as conditional or still to come.
    String.raw`(\b(if|once|when|after|until|unless|before|will|would)|'ll)( [\w']+){0,3} (pay|paid|payment)\b`,
    String.raw`\b(amount|balance|total) due\b|\bpayment due ?:`,
    String.raw`\b(will|'ll) be (debited|withdrawn|deducted|processed on)\b`,
    String.raw`\b(didn't|did not|couldn't) go through\b`,
    // "Returns are due in 30 days" is not money, so a money word must lead.
    String.raw`\b(invoice|payment|balance|amount)\b([^.!?]|\.\d){0,30}\bdue (now|today|on|by|upon|within|in)\b`,
    String.raw`\b(please (pay|ensure|settle|remit)|pay (now|invoice)|pay by (\d|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))`,
    String.raw`\b(not (yet )?(been )?paid|no payment (has been |was )?received|awaiting (your )?payment)\b`,
    String.raw`\bpayment\b([^.!?]|\.\d){0,30}\b(pending|scheduled|failed|unsuccessful)\b`,
    String.raw`\b(once|when|after) we(?:'ve| have)? received? your payment\b`,
    String.raw`(\b(unable to|could not|couldn't|cannot|can't)) (be )?(process|charge|complete)`,
    String.raw`\bproblem (billing|charging)\b`,
    String.raw`\bplease (transfer|deposit|make (a |the |your )?(bank )?(transfer|deposit))\b`,
    String.raw`\bpayable (within|by|on|upon|in)\b`,
    String.raw`\b((will|'ll) (collect|take) payment|(payment|cash) (on|upon) delivery)\b`,
    String.raw`\b(refund of [$€£]|(has been|was|we(?:'ve| have)?) refunded|refund (issued|processed))`,
  ].join("|"),
  "i",
);
const NOTHING_DUE =
  /\b(total|amount|balance) due ?:? ?((USD|EUR|GBP|CAD|AUD) ?)?[$€£]? ?0([.,]00)?(?![.,]?\d)(?! ?[-–] ?\d)( ?(USD|EUR|GBP|CAD|AUD|€))?/gi;
// The shape of a fake receipt: ring this number to cancel, get the money back,
// or say it was not you.
const CALL_TO_UNDO =
  /\bcall\b[^!?]{0,40}?\d[\d ().-]{7,}\d[^.!?]{0,40}\b(cancel|refund|dispute)|\b(cancel|refund|dispute)\w*\b[^.!?]{0,40}?\bcall(ing)?\b[^!?]{0,30}?\d[\d ().-]{7,}\d|\b(did not|didn't) (authori[sz]e|make|place)\b.{0,80}?\d[\d ().-]{7,}\d/i;
// The bare words true receipts carry in their small print.
const MILD =
  /\b(statement|balance|refunds?|refunded|deposits?|transfers?|credited|reminder)\b/i;
// A window for sending goods back is not money due.
const RETURN_WINDOW = /\breturns? (are |is )?due within \d+ days\b/gi;
const NOT_A_PURCHASE_SUBJECT =
  /\b(shipped|shipping|dispatched|out for delivery|delivered|on (its|the) way|tracking|booking|reservation|appointment|on hold|cancell?ed|cancellation|trial|renews (on|soon)|renewing soon|upcoming (renewal|charge|payment)|\d+% off|save \d+%|sign-?in|security|suspicious|alert|newsletter|digest|reward|next order|is free|free delivery|did you (make|authori[sz]e))|\$\d+ off\b/i;
// Subjects that name a finished purchase by their form. No general ones such as
// "Order received": a bill can carry those.
const FINISHED_PURCHASE_SUBJECT = new RegExp(
  [
    String.raw`^(\[[^\]]+\] )?((re|fwd?): )?(your ([\w-]+ ){0,2}receipt\b|receipt (from|for|#))`,
    String.raw`\b(payment|sales|purchase|order|ordering) receipt\b`,
    String.raw`^ordered:? \d+ items?\b`,
    String.raw`^your ([\w'-]+ ){0,3}order with\b`,
    String.raw`^thank(s| you) for your ([\w'&.-]+ ){0,3}(order|purchase)\b`,
    String.raw`^your purchase (from|at)\b`,
  ].join("|"),
  "i",
);
// The noun counts as proof, but the body is still read for bill words.
const CONFIRMATION_SUBJECT = /\b(order|purchase|payment) confirm\w*/i;
// A payment service names the merchant and the amount, then says who paid.
const AMOUNT_SUBJECT = /: [$€£]\s?[\d,]+\.\d{2}( [A-Z]{3})?$/;
const PAID_BY_YOU = /\b(you paid|you(?:'ve)? sent (a payment|[$€£]))/i;
const PURCHASE_SUBJECT =
  /\b(receipt|order|payment|invoice|purchase|you(?:'ve| have)? paid)\b/i;
const MONEY =
  /[$€£¥₹]\s?\d|\b(USD|EUR|GBP|CAD|AUD)\s?\d|\d[.,]\d{2}\s?(USD|EUR|GBP|CAD|AUD|€)/;
// Past acts with the buyer or the order as subject, and the labels receipts use.
const FINISHED_ACT =
  /\b(you(?:'ve| have)? paid|you sent a payment|you (were|have been) charged|(was|has been) charged|we(?:'ve| have)? (charged|received your payment)|payment (was |has been )?(received|applied)|order (is |has been |was )?(confirmed|placed|received)|thank(s| you) for (your )?(order|purchase|payment)|amount paid|total (paid|charged)|date paid)\b|[.:|] paid (on|with|by|via)\b/i;
