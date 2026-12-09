import test from "node:test";
import assert from "node:assert/strict";
import { calculateInvoiceLine, calculateInvoiceTotals, assertInvoiceCanBeIssued, nextInvoicePaymentSnapshot, assertReceiptMayBeIssued } from "../packages/construction/src/invoicing.js";

test("invoice line totals use integer XOF minor units and basis-point tax rounding", () => {
  assert.deepEqual(calculateInvoiceLine({description:"Ciment",quantityMilli:2500n,unitCode:"SAC",unitPriceMinor:5000n,taxRateBps:1800}), {
    subtotalMinor:12500n,taxMinor:2250n,totalMinor:14750n
  });
});
test("invoice totals aggregate exact integer line values", () => {
  const total=calculateInvoiceTotals([
    {description:"Main d'œuvre",quantityMilli:1000n,unitCode:"JOUR",unitPriceMinor:15000n},
    {description:"Sable",quantityMilli:3000n,unitCode:"M3",unitPriceMinor:2500n}
  ]);
  assert.deepEqual(total,{subtotalMinor:22500n,taxMinor:0n,totalMinor:22500n});
});
test("invoice issuance rejects empty, non-draft or inverted-date invoices", () => {
  assert.throws(()=>assertInvoiceCanBeIssued("draft",0n,"2026-12-10","2026-12-09"),/BTP_INVOICE_TOTAL_MUST_BE_POSITIVE|BTP_INVOICE_DATES_INVALID/);
  assert.throws(()=>assertInvoiceCanBeIssued("issued",100n,"2026-12-10","2026-12-09"),/BTP_INVOICE_NOT_DRAFT/);
  assert.throws(()=>assertInvoiceCanBeIssued("draft",100n,"2026-12-08","2026-12-09"),/BTP_INVOICE_DATES_INVALID/);
});
test("invoice payments support partial settlement but reject overpayment and terminal states", () => {
  const issued={invoiceTotalMinor:10000n,paidMinor:0n,currency:"XOF" as const,status:"issued" as const};
  const partial=nextInvoicePaymentSnapshot(issued,4000n);
  assert.equal(partial.status,"partially_paid");
  assert.equal(partial.paidMinor,4000n);
  assert.equal(nextInvoicePaymentSnapshot(partial,6000n).status,"paid");
  assert.throws(()=>nextInvoicePaymentSnapshot(partial,7000n),/BTP_INVOICE_OVERPAYMENT/);
  assert.throws(()=>nextInvoicePaymentSnapshot({...partial,status:"void"},1n),/BTP_INVOICE_NOT_PAYABLE/);
});
test("receipts require settled provider payment and ledger transaction evidence", () => {
  assert.throws(()=>assertReceiptMayBeIssued("pending","TPAY-REF-123","ledger-id"),/BTP_RECEIPT_PAYMENT_NOT_SETTLED/);
  assert.throws(()=>assertReceiptMayBeIssued("settled","TPAY-REF-123",null),/BTP_RECEIPT_LEDGER_TRANSACTION_REQUIRED/);
  assert.doesNotThrow(()=>assertReceiptMayBeIssued("settled","TPAY-REF-123","ledger-id"));
});
