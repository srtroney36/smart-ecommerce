'use client';
// Print (or "Save as PDF" in the print window) the invoice.
export function PrintButton() {
  return <button type="button" onClick={() => window.print()} className="btn-primary">Print or save as PDF</button>;
}
