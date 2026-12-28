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

  // Sorted first: a mail that asks for money, or tells of money still owed, is a
  // bill and stays, whatever else it says.
  if (BILL.test(text) || JOB_MAIL.test(text)) return false;
  if (NOT_A_PURCHASE_SUBJECT.test(subject) || !MONEY.test(text)) return false;
  // Newsletters and sales mail use these words in passing, so bulk mail has to
  // say so in its subject.
  if (message.headers["list-unsubscribe"] && !PURCHASE_SUBJECT.test(subject)) {
    return false;
  }

  // Only then proof: an amount, and a finished act. A noun like "receipt" or
  // "confirmation" counts only in the subject.
  return (
    FINISHED_ACT.test(text) ||
    RECEIPT_SUBJECT.test(subject) ||
    CONFIRMATION_SUBJECT.test(subject)
  );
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
const NOT_A_PURCHASE_SUBJECT =
  /\b(shipped|shipping|out for delivery|delivered|on (its|the) way|tracking|booking|reservation|appointment|trial|renews (on|soon)|renewing soon|upcoming (renewal|charge|payment)|\d+% off|save \d+%|sign-?in|security|suspicious|alert|newsletter|digest)/i;
const PURCHASE_SUBJECT =
  /\b(receipt|order|payment|invoice|purchase|you(?:'ve| have)? paid)\b/i;
const MONEY =
  /[$€£¥₹]\s?\d|\b(USD|EUR|GBP|CAD|AUD)\s?\d|\d[.,]\d{2}\s?(USD|EUR|GBP|CAD|AUD|€)/;
// Past acts with the buyer or the order as subject, and the labels receipts use.
const FINISHED_ACT =
  /\b(you(?:'ve| have)? paid|you (were|have been) charged|(was|has been) charged|we(?:'ve| have)? (charged|received your payment)|payment (was |has been )?received|order (is |has been |was )?(confirmed|placed|received)|thank(s| you) for (your )?(order|purchase|payment)|amount paid|total (paid|charged)|date paid)\b|[.:|] paid (on|with|by|via)\b/i;
const CONFIRMATION_SUBJECT = /\b(order|purchase|payment) confirm\w*/i;
const RECEIPT_SUBJECT =
  /^((re|fwd?): )?(your ([\w-]+ ){0,2}receipt\b|(payment )?receipt (from|for|#))/i;
