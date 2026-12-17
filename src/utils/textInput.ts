// Shared input cleaning and validation for member forms.

const CONTROL_OR_BIDI = "\\u0000-\\u001F\\u007F-\\u009F\\u200B-\\u200F\\u202A-\\u202E\\u2066-\\u2069\\uFEFF";
const CONTROL_OR_BIDI_GLOBAL_RE = new RegExp(`[${CONTROL_OR_BIDI}]`, "g");
const CONTROL_OR_BIDI_RE = new RegExp(`[${CONTROL_OR_BIDI}]`);

/** Removes control/bidi characters, collapses whitespace, trims and caps the length. */
export function sanitizeSingleLine(raw: string, maxLen: number): string {
  return raw.replace(CONTROL_OR_BIDI_GLOBAL_RE, "").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

export function isValidEmail(email: string): boolean {
  if (!email || email.length > 254 || CONTROL_OR_BIDI_RE.test(email) || email.includes(" ") || email.split("@").length !== 2) {
    return false;
  }
  const [local, domain] = email.split("@");
  return Boolean(local && domain && domain.includes(".") && !domain.startsWith(".") && !domain.endsWith("."));
}

/** Empty is valid (the phone number is optional). */
export function isValidPhone(phone: string): boolean {
  if (!phone) return true;
  if (phone.length > 25 || !/^[0-9+ ()\-]+$/.test(phone)) return false;
  const digits = phone.replace(/\D/g, "");
  return digits.length >= 5 && digits.length <= 15;
}
