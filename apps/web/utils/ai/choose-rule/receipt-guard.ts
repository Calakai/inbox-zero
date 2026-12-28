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

  if (JOB_MAIL.test(text) || STILL_OWED.test(text)) return false;
  if (PAYMENT_NOT_YET.test(text)) return false;
  if (NOT_A_PURCHASE_SUBJECT.test(subject) || !MONEY.test(text)) return false;
  // Newsletters and sales mail use these words in passing, so bulk mail has to
  // say so in its subject.
  if (message.headers["list-unsubscribe"] && !PURCHASE_SUBJECT.test(subject)) {
    return false;
  }

  // The one rule: an amount, and the mail says it was paid or ordered. A noun
  // like "receipt" or "confirmation" says so only in the subject.
  return (
    ALREADY_PAID_OR_ORDERED.test(text) ||
    RECEIPT_SUBJECT.test(subject) ||
    CONFIRMATION_SUBJECT.test(subject)
  );
}

function fold(text: string) {
  return text.replace(/\s+/g, " ").replaceAll("’", "'").trim();
}

const JOB_MAIL =
  /\b(your application|job application|applying|applicants?|you(?:'ve| have)? applied|interview\w*|recruit\w*|talent (acquisition|team)|hiring (team|manager|process)|candidates?|candidacy|job offer|offer letter|offer of employment|pleased to offer you|salary|assessment|(this|the|a|our) ([\w-]+ ){0,4}(position|role)|(your|a|the|attached) (cv|resume))\b|r[ée]sumé/i;
const STILL_OWED =
  /\b(due\b(?! to\b)(?! ?:? ?\$0\.00)|overdue|unpaid|pay (now|by|your (bill|balance|invoice))|payment (failed|was declined|declined|was unsuccessful)|(unable|could not|couldn't) (to )?(process|charge))\b/i;
// A payment that is conditional or still to come, a few words ahead of it.
const PAYMENT_NOT_YET =
  /(\b(if|once|when|after|until|unless|before|will|would)|'ll)( [\w']+){0,3} (pay|paid|payment)\b/i;
const NOT_A_PURCHASE_SUBJECT =
  /\b(shipped|shipping|out for delivery|delivered|on (its|the) way|tracking|booking|reservation|appointment|reminder|statement|trial|renews (on|soon)|renewing soon|upcoming (renewal|charge|payment)|\d+% off|save \d+%|sign-?in|security|suspicious|alert|declined|newsletter|digest)/i;
const PURCHASE_SUBJECT =
  /\b(receipt|order|payment|invoice|purchase|you(?:'ve| have)? paid)\b/i;
const MONEY =
  /[$€£¥₹]\s?\d|\b(USD|EUR|GBP|CAD|AUD)\s?\d|\d[.,]\d{2}\s?(USD|EUR|GBP|CAD|AUD|€)/;
const ALREADY_PAID_OR_ORDERED =
  /\b(amount (paid|charged)|total (paid|charged)|date paid|(?<!be )paid (on|with|by|via)|you(?:'ve| have)? paid|(was|were|has been|have been) (charged|billed)|we(?:'ve| have)? charged|received your payment|payment (received|successful)|thank(s| you) for (your )?(payment|purchase|order)|your order (is|has been) (confirmed|placed|received))\b/i;
const CONFIRMATION_SUBJECT = /\b(order|purchase|payment) confirm\w*/i;
const RECEIPT_SUBJECT =
  /^((re|fwd?): )?(your ([\w-]+ ){0,2}receipt\b|(payment )?receipt (from|for|#))/i;
