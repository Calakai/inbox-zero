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
  const subject = message.headers.subject ?? "";
  const body = emailToContentForAI(message, { maxLength: 0 });
  const text = `${subject}\n${body}`.replaceAll("’", "'");

  if (JOB_MAIL.test(text) || NOT_PAID.test(text)) return false;
  if (NOT_A_PURCHASE_SUBJECT.test(subject) || !MONEY.test(text)) return false;
  // Newsletters and sales mail use receipt words in passing, so bulk mail has to
  // say so in its subject.
  if (message.headers["list-unsubscribe"] && !PURCHASE_SUBJECT.test(subject)) {
    return false;
  }

  return (
    PURCHASE_WORDING.test(text) ||
    (PURCHASE_NUMBER.test(text) && PAID.test(text))
  );
}

const JOB_MAIL =
  /\b(your application|job application|applying|applicants?|you(?:'ve| have)? applied|interview\w*|recruit\w*|talent (acquisition|team)|hiring (team|manager|process)|candidates?|candidacy|job offer|offer letter|offer of employment|pleased to offer you|salary|assessment|(this|the|a|our) ([\w-]+ ){0,4}(position|role)|(your|a|the|attached) (cv|resume))\b|r[ée]sumé/i;
const NOT_PAID =
  /\b(amount due(?!\s*:?\s*\$0\.00)|balance due|payment (is )?due|due (on|by|date)|past due|overdue|pay (now|by|your (bill|balance|invoice))|will (be )?(automatically )?(charged?|billed|debited|renew)|trial (ends|ending|expires|will end)|(this is an?|your) (estimate|quote)|payment (failed|was declined|declined|was unsuccessful)|(unable|could not|couldn't) (to )?(process|charge))\b/i;
const NOT_A_PURCHASE_SUBJECT =
  /\b(shipped|shipping|out for delivery|delivered|on (its|the) way|tracking|booking|reservation|appointment|reminder|statement|trial|renews (on|soon)|renewing soon|upcoming (renewal|charge|payment)|\d+% off|save \d+%|sign-?in|security|suspicious|alert|declined|newsletter|digest)/i;
const PURCHASE_SUBJECT =
  /\b(receipt|order|payment|invoice|purchase|you(?:'ve| have)? paid)\b/i;
const MONEY =
  /[$€£¥₹]\s?\d|\b(USD|EUR|GBP|CAD|AUD)\s?\d|\d[.,]\d{2}\s?(USD|EUR|GBP|CAD|AUD|€)/;
const PURCHASE_WORDING =
  /\b(receipt|(order|purchase) confirm\w*|payment (received|confirmation|successful)|you(?:'ve| have)? paid|amount paid|thank(s| you) for (your )?(purchase|order|payment))\b/i;
const PURCHASE_NUMBER =
  /\b(order|invoice|receipt|transaction)(\s+(number|no\.?|id|reference))?\s*[:#]{0,2}\s*(?=[A-Z0-9-]{4})[A-Z-]*\d/i;
const PAID = /\b(paid|charged|order total|payment method)\b/i;
