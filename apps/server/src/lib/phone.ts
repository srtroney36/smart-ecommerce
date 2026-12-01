// Bangladeshi mobile numbers, normalised to 01XXXXXXXXX (11 digits) — the form couriers, SMS gateways and
// customers all use. Accepts +8801..., 8801..., 01..., Bangla digits, spaces and dashes.
const BN_DIGITS = '০১২৩৪৫৬৭৮৯';

export function toLatinDigits(s: string) {
  return s.replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)));
}

export function normalizePhone(input: string | null | undefined): string | null {
  if (!input) return null;
  let d = toLatinDigits(String(input)).replace(/\D/g, '');
  if (d.startsWith('880')) d = d.slice(2);
  else if (d.startsWith('88') && d.length === 13) d = d.slice(2);
  if (d.length === 10 && d.startsWith('1')) d = `0${d}`;
  return /^01[3-9]\d{8}$/.test(d) ? d : null;
}

export const isValidPhone = (input: string | null | undefined) => normalizePhone(input) !== null;

// The international form for gateways that want it (WhatsApp, some SMS APIs).
export const toE164 = (phone: string) => `+88${phone}`;
