/**
 * Shared phone-number detection.
 *
 * pdf.js extraction joins text items with spaces, so a number typeset as
 * "706-436-9695" routinely arrives as "706 - 436 - 9695" — and Word/PDF
 * exports swap in Unicode dashes (en dash, non-breaking hyphen, …).
 * Detection therefore normalizes dashes and tolerates any run of
 * spaces/dots/dashes between the digit groups, while keeping the strict
 * 3-3-4 digit structure so IDs and dates don't false-positive.
 *
 * Every consumer (structured parse, ATS score, ATS simulator) must use
 * this helper — the score page once carried its own stricter regex that
 * allowed a single separator character and reported real header phone
 * numbers as missing.
 */

/** Unicode dash variants (hyphens, en/em dashes, minus sign) → ASCII "-". */
export function normalizeDashes(text: string): string {
  return (text ?? "").replace(/[\u2010-\u2015\u2212]/g, "-");
}

export const PHONE_RE = /(\+?1[\s.-]*)?\(?\d{3}\)?[\s.-]*\d{3}[\s.-]*\d{4}/;

/** The first phone number in the text (dash-normalized), or "". */
export function findPhone(text: string): string {
  return normalizeDashes(text).match(PHONE_RE)?.[0] ?? "";
}

export function hasPhoneInText(text: string): boolean {
  return findPhone(text) !== "";
}
