// SKUs and barcodes, the same rules as the server (apps/server/src/modules/catalog/codes.ts), to show them as you
// type: a SKU made from the product's initials and each option value's code (TBV-RED-M); a GTIN's check digit.
const words = (s: string) => s.normalize('NFKD').replace(/[^A-Za-z0-9 ]+/g, ' ').trim().split(/\s+/).filter(Boolean);

export function skuPrefix(title: string) {
  const w = words(title);
  if (!w.length) return 'SKU';
  const p = w.length >= 3 ? w.slice(0, 4).map((x) => x[0]).join('') : w.length === 2 ? w.map((x) => x.slice(0, 3)).join('') : w[0].slice(0, 4);
  return p.toUpperCase();
}
export function optionCode(value: string) {
  const c = words(value).join('').toUpperCase();
  return c.length <= 4 ? c : c.slice(0, 3);
}
export const skuFor = (prefix: string, values: string[]) => [prefix.trim().toUpperCase(), ...values.map(optionCode)].filter(Boolean).join('-');

export function checkDigit(body: string) {
  let sum = 0;
  for (let i = 0; i < body.length; i++) sum += Number(body[body.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10;
}
// What kind of code it is (for the barcode's picture), and what's wrong with it, if anything.
export function barcodeInfo(code: string): { format: 'EAN13' | 'UPC' | 'EAN8' | 'ITF14' | 'CODE128'; problem: string | null } {
  if (!/^[\x21-\x7E]{1,48}$/.test(code)) return { format: 'CODE128', problem: 'Letters, digits and - . / + only, no spaces' };
  const gtin = /^\d+$/.test(code) && [8, 12, 13, 14].includes(code.length);
  const format = !gtin ? 'CODE128' : code.length === 13 ? 'EAN13' : code.length === 12 ? 'UPC' : code.length === 8 ? 'EAN8' : 'ITF14';
  if (gtin) {
    const want = checkDigit(code.slice(0, -1));
    if (Number(code.at(-1)) !== want) return { format, problem: `Check digit should be ${want}` };
  }
  return { format, problem: null };
}
export const FORMAT_NAME: Record<string, string> = { EAN13: 'EAN-13', UPC: 'UPC-A', EAN8: 'EAN-8', ITF14: 'GTIN-14', CODE128: 'Code 128' };
