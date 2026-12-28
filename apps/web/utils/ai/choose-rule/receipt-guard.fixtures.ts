// Made-up mail only: no company, person, or message here is real.
type Fixture = {
  from: string;
  subject: string;
  body: string;
  // Set on bulk mail, as the List-Unsubscribe header is on real newsletters.
  bulk?: boolean;
};

export const MARKETING_FIXTURES: Fixture[] = [
  {
    from: "rewards@coho.example",
    subject: "Reward drop",
    body: "You've earned $5.00. Show your receipt from any visit to double it. Order now.",
    bulk: true,
  },
  {
    from: "deals@tailspin.example",
    subject: "Final hours to save 30%",
    body: "Desk lamps from $19.99. Thank you for your order last month!",
    bulk: true,
  },
  {
    from: "daily@adatum-news.example",
    subject: "Your morning briefing",
    body: "The city paid $2,000,000 for the bridge. Ask for your receipt, says the watchdog.",
    bulk: true,
  },
  {
    from: "weekly@litware.example",
    subject: "What's new this week",
    body: "Pro is now $8 a month. Members get a receipt for every order number 10482.",
    bulk: true,
  },
  {
    from: "shop@wingtip.example",
    subject: "You left something in your cart",
    body: "Your $42.00 item is waiting. Complete your purchase.",
  },
  {
    from: "hello@bluewing.example",
    subject: "Free delivery all weekend",
    body: "Orders over $25 ship free. Payment methods accepted: all cards.",
    bulk: true,
  },
  {
    from: "offers@contoso-store.example",
    subject: "A $10 gift for you",
    body: "Spend $50, get $10. Your order confirmation will show the discount.",
    bulk: true,
  },
  {
    from: "news@fabrikam.example",
    subject: "October newsletter",
    body: "We raised $1,200 for the library. Thank you for your purchase of raffle tickets.",
    bulk: true,
  },
  {
    from: "promo@margie.example",
    subject: "Members: 2 nights for $199",
    body: "Book by Sunday. You will get your receipt at checkout.",
    bulk: true,
  },
  {
    from: "events@proseware.example",
    subject: "Tickets on sale Friday",
    body: "Early bird $35. No booking fee charged.",
    bulk: true,
  },
  {
    from: "app@northwind.example",
    subject: "50% off Premium, today only",
    body: "Just $29.99. Amount paid yearly. Cancel any time.",
  },
  {
    from: "digest@jobboard.example",
    subject: "12 new jobs for you",
    body: "Designer roles paying up to $140,000. Order #5531 of our guide is popular.",
    bulk: true,
  },
];

export const ALERT_FIXTURES: Fixture[] = [
  {
    from: "alerts@bank.example",
    subject: "Your card was declined",
    body: "Your card ending 1111 was declined for a $42.00 charge. Transaction ID: 88231.",
  },
  {
    from: "alerts@bank.example",
    subject: "Large transaction alert",
    body: "A charge of $512.00 was made with your card. If this was not you, call us.",
  },
  {
    from: "security@litware.example",
    subject: "New sign-in to your account",
    body: "A new device signed in. If you paid $0 attention to this, review your activity.",
  },
  {
    from: "alerts@bank.example",
    subject: "Suspicious activity on your card",
    body: "Did you try to pay $301.20 to Tailspin? Reply YES or NO. Your card is locked.",
  },
];

// Written after the first review, before the check was changed again.
export const HELD_OUT_NON_RECEIPTS: Fixture[] = [
  {
    from: "drive@library.example",
    subject: "Help us reach the goal",
    body: "Give $25 by Friday and we will send your receipt for tax time.",
  },
  {
    from: "accounts@fence.example",
    subject: "Invoice 30871",
    body: "Invoice 30871 for $210.00 is attached. Please settle it by the 5th.",
  },
  {
    from: "team@cloudbox.example",
    subject: "A change to your plan",
    body: "Starting next month your plan costs $14.99. There is nothing to do; we will charge the card on file.",
  },
  {
    from: "sam@repairs.example",
    subject: "Price for your repair",
    body: "The work comes to $850. Reply to approve and we will send an invoice with an order number.",
  },
];

export const HELD_OUT_RECEIPTS: Fixture[] = [
  {
    from: "parking@citypark.example",
    subject: "Your parking receipt",
    body: "Session ended. $6.40 was charged to your Mastercard.",
  },
  {
    from: "billing@cloudbox.example",
    subject: "Payment for June",
    body: "We charged $15.00 to your card on June 2.\nYour next charge will be\non July 2.",
  },
];

export const JOB_MAIL_FIXTURES: Fixture[] = [
  {
    from: "talent@northwind.example",
    subject: "Your application to Northwind",
    body: "Thank you for your interest. After careful review we will not be moving forward with your application.",
  },
  {
    from: "maria@fabrikam.example",
    subject: "Interview invitation: Product Designer",
    body: "We would love to invite you to a 45 minute interview next week. Which times work for you?",
  },
  {
    from: "no-reply@contoso-store.example",
    subject: "Thanks for applying to Contoso Store",
    body: "Thanks for applying! We received your application for the UX Designer role. Reference number: 88213.",
  },
  {
    from: "people@adatum.example",
    subject: "Your offer from Adatum",
    body: "We are pleased to offer you the position of Designer at a salary of $95,000. Your offer letter is attached.",
  },
  {
    from: "hiring@litware.example",
    subject: "Next step: design assessment",
    body: "Please complete the take-home assessment by Friday. It takes about two hours.",
  },
  {
    from: "orders@tailspin.example",
    subject: "Update on your Tailspin application",
    body: "You usually get receipts from us, but this is about the role you applied for. We have chosen other candidates.",
  },
  {
    from: "recruiter@proseware.example",
    subject: "Quick chat about a role?",
    body: "I am a recruiter at Proseware and your portfolio caught my eye. Are you open to a short call?",
  },
  {
    from: "careers@wingtip.example",
    subject: "Application received",
    body: "Application ID: 553021. Our hiring team will be in touch within two weeks.",
  },
  {
    from: "jobs@bluewing.example",
    subject: "Schedule your phone screen",
    body: "Thanks for your time. Pick a slot for a phone screen with our hiring manager.",
  },
  {
    from: "billing@coho.example",
    subject: "Coho Coffee careers: your candidacy",
    body: "We reviewed your resume and would like to discuss next steps. Parking costs $8.00 and we reimburse it with a receipt.",
  },
  {
    from: "hr@margie.example",
    subject: "Reference and background check",
    body: "Before we finalise your job offer, please send two references.",
  },
  {
    from: "alerts@jobboard.example",
    subject: "Your application was viewed",
    body: "An employer viewed your application for Senior Designer. Upgrade to Premium for $19.99.",
  },
];

export const RECEIPT_FIXTURES: Fixture[] = [
  {
    from: "orders@contoso-store.example",
    subject: "Order confirmation #CS-10482",
    body: "Thank you for your order. Order number: CS-10482. Desk lamp $34.00. Order total: $36.72. Estimated delivery Tuesday.",
  },
  {
    from: "receipts@coho.example",
    subject: "Your receipt from Coho Coffee",
    body: "Latte 4.75 USD. Paid with Visa ending 1111.",
  },
  {
    from: "billing@litware.example",
    subject: "Receipt for your Litware subscription",
    body: "Amount paid: $12.00. Invoice number: INV-2231. Date paid: March 3.",
  },
  {
    from: "service@paypal-like.example",
    subject: "You've paid £18.50 to Fabrikam Books",
    body: "Transaction ID: 7HX88231KD. This payment will show on your account.",
  },
  {
    from: "shop@tailspin.example",
    subject: "Invoice 004512",
    body: "Invoice #004512. Total €59,00. Paid on 2 April by card.",
  },
  {
    from: "noreply@adatum.example",
    subject: "Payment received",
    body: "We received your payment of $80.00. Thank you.",
  },
  {
    from: "store@wingtip.example",
    subject: "Thanks for your purchase",
    body: "Thanks for your purchase of the Pro plugin. You were charged $29.00.",
  },
  {
    from: "eats@bluewing.example",
    subject: "Your order from Bluewing Kitchen",
    body: "Order # 5531-9920. Pad thai $14.00, tip $3.00. Total charged: $18.12.",
  },
];

export const NEAR_MISS_FIXTURES: Fixture[] = [
  {
    from: "orders@contoso-store.example",
    subject: "Your order has shipped",
    body: "Order number CS-10482 is on its way. Order total: $36.72. Track your package.",
  },
  {
    from: "billing@power.example",
    subject: "Your bill is ready",
    body: "Invoice #77120. Amount due: $64.10. Payment is due April 20. Pay now.",
  },
  {
    from: "team@litware.example",
    subject: "Your free trial ends in 3 days",
    body: "Your trial ends Friday. You will be charged $12.00 unless you cancel.",
  },
  {
    from: "stay@margie.example",
    subject: "Booking confirmed: 2 nights",
    body: "Confirmation number 88120. Total $240.00, paid at the hotel.",
  },
  {
    from: "clinic@proseware.example",
    subject: "Appointment confirmation",
    body: "See you Monday at 10:00. A $25.00 copay is collected at the visit.",
  },
  {
    from: "deals@tailspin.example",
    subject: "40% off ends tonight",
    body: "Everything from $9.99. Order now.",
  },
  {
    from: "news@adatum.example",
    subject: "Your statement is available",
    body: "Your monthly statement is ready. Closing balance $1,204.00.",
  },
  {
    from: "billing@wingtip.example",
    subject: "Payment failed",
    body: "We were unable to process your payment of $29.00 for invoice INV-9001.",
  },
];
