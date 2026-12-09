export type ConstructionInvoiceStatus = "draft" | "issued" | "partially_paid" | "paid" | "overdue" | "void";
export type ConstructionPaymentStatus = "pending" | "settled" | "failed" | "reversed";
export interface InvoiceLineInput {
  description: string;
  quantityMilli: bigint;
  unitCode: string;
  unitPriceMinor: bigint;
  taxRateBps?: number;
}
export interface InvoiceLineTotal {
  subtotalMinor: bigint;
  taxMinor: bigint;
  totalMinor: bigint;
}
export interface InvoiceTotals extends InvoiceLineTotal {}
export interface InvoicePaymentSnapshot {
  invoiceTotalMinor: bigint;
  paidMinor: bigint;
  currency: "XOF";
  status: ConstructionInvoiceStatus;
}
const UNIT_CODE = /^[A-Z0-9]{1,12}$/;
export function calculateInvoiceLine(input: InvoiceLineInput): InvoiceLineTotal {
  if (!input.description.trim() || input.description.trim().length > 1000) throw new Error("BTP_INVOICE_DESCRIPTION_INVALID");
  if (input.quantityMilli <= 0n || input.unitPriceMinor < 0n) throw new Error("BTP_INVOICE_LINE_AMOUNT_INVALID");
  if (!UNIT_CODE.test(input.unitCode)) throw new Error("BTP_INVOICE_UNIT_INVALID");
  const rate = input.taxRateBps ?? 0;
  if (!Number.isInteger(rate) || rate < 0 || rate > 10000) throw new Error("BTP_INVOICE_TAX_RATE_INVALID");
  const subtotalMinor = (input.quantityMilli * input.unitPriceMinor + 500n) / 1000n;
  const taxMinor = (subtotalMinor * BigInt(rate) + 5000n) / 10000n;
  return { subtotalMinor, taxMinor, totalMinor: subtotalMinor + taxMinor };
}
export function calculateInvoiceTotals(lines: readonly InvoiceLineInput[]): InvoiceTotals {
  if (lines.length < 1 || lines.length > 500) throw new Error("BTP_INVOICE_LINES_INVALID");
  return lines.reduce((sum, line) => {
    const item = calculateInvoiceLine(line);
    return { subtotalMinor: sum.subtotalMinor + item.subtotalMinor, taxMinor: sum.taxMinor + item.taxMinor, totalMinor: sum.totalMinor + item.totalMinor };
  }, { subtotalMinor: 0n, taxMinor: 0n, totalMinor: 0n });
}
export function assertInvoiceCanBeIssued(status: ConstructionInvoiceStatus, totalMinor: bigint, dueDate: string, issueDate: string): void {
  if (status !== "draft") throw new Error("BTP_INVOICE_NOT_DRAFT");
  if (totalMinor <= 0n) throw new Error("BTP_INVOICE_TOTAL_MUST_BE_POSITIVE");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(issueDate) || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate) || dueDate < issueDate) throw new Error("BTP_INVOICE_DATES_INVALID");
}
export function nextInvoicePaymentSnapshot(current: InvoicePaymentSnapshot, amountMinor: bigint): InvoicePaymentSnapshot {
  if (current.status === "draft" || current.status === "void" || current.status === "paid") throw new Error("BTP_INVOICE_NOT_PAYABLE");
  if (amountMinor <= 0n) throw new Error("BTP_INVOICE_PAYMENT_AMOUNT_INVALID");
  const paidMinor = current.paidMinor + amountMinor;
  if (paidMinor > current.invoiceTotalMinor) throw new Error("BTP_INVOICE_OVERPAYMENT");
  return { ...current, paidMinor, status: paidMinor === current.invoiceTotalMinor ? "paid" : "partially_paid" };
}
export function assertReceiptMayBeIssued(paymentStatus: ConstructionPaymentStatus, providerReference: string, ledgerTransactionId: string | null): void {
  if (paymentStatus !== "settled") throw new Error("BTP_RECEIPT_PAYMENT_NOT_SETTLED");
  if (providerReference.trim().length < 3) throw new Error("BTP_RECEIPT_PROVIDER_REFERENCE_REQUIRED");
  if (!ledgerTransactionId) throw new Error("BTP_RECEIPT_LEDGER_TRANSACTION_REQUIRED");
}
