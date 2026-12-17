// Shared course settings: used by the sign-up form on /sikkerhetskurs and the
// payment step on /sikkerhetskurs/takk.

export const COURSE_FEE_NOK = 2000;

// Vipps MobilePay payment link for the course fee. Create it in
// portal.vippsmobilepay.com (sales unit → "Betalingslenker") and paste the
// https:// URL here. While this is empty, the thank-you page tells people
// that the payment link will be sent by e-mail instead.
export const VIPPS_PAYMENT_LINK = "";

export const hasVippsPaymentLink = VIPPS_PAYMENT_LINK.startsWith("https://");

export const courseFeeLabel = `${COURSE_FEE_NOK.toLocaleString("nb-NO")} kr`;
