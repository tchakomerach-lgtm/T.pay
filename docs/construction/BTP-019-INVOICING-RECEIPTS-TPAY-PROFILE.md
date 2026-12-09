# BTP-019 — Invoicing, receipts and T.Pay Profile settlement

## Scope and authority
Construction invoices are commercial documents scoped to one tenant, organization and project. XOF is the initial currency. Invoice issuance freezes the client snapshot and line items. Amendments after issuance must be represented by a new revision/credit note, never by rewriting an issued invoice.

Financial Core remains the sole authority for payment intents, provider callbacks, settlement, Ledger postings, reversals and reconciliation. The construction module may request a payment intent for the invoice balance and store a scoped allocation. It must not accept a client-declared payment as settled and must not write Ledger entries.

## Lifecycle
- Draft: editable lines and terms; no payment allowed.
- Issued: immutable numbered invoice with issue/due dates, client snapshot and exact integer XOF amounts.
- Partially paid: at least one confirmed settlement and remaining balance greater than zero.
- Paid: settled allocations exactly equal invoice total.
- Overdue: unpaid balance after due date; this is a derived operational state, not a payment failure.
- Void: explicit authorized action with actor, timestamp and reason; never delete the invoice.

Each payment request uses an idempotency key and creates a Financial Core Payment Intent through the authenticated T.Pay Profile. The payer sees the invoice number, project, beneficiary, amount, remaining balance and expiry before confirming. Provider choice is determined by the user's available T.Pay Profile funding rails and existing Financial Core policy; no direct Mixx/Flooz API call is added here.

## Receipts
A receipt is generated only after Financial Core confirms settlement, supplies a stable provider reference and Ledger transaction ID, and the allocation is committed as settled. The receipt is immutable, numbered, hashed and downloadable from the client's authorized project portal. A pending, failed, cancelled or client-reported transfer never generates a receipt.

## Controls
- Tenant/org/project/client access checked server-side on every request; never trust project or invoice IDs from the browser.
- Draft invoice write and issue permissions are separate. Human approval is mandatory for issue/void/payment adjustments unless an audited policy explicitly changes it.
- Amounts use integer XOF minor units; quantity uses thousandths; tax uses basis points. No floating-point money.
- Unique invoice number, payment idempotency key, payment intent and receipt allocation prevent duplicate business actions.
- Partial payments are allowed; overpayment is rejected unless a separately authorized credit/refund workflow exists.
- Refund/reversal changes invoice allocation and creates an audit event; issued receipts are not silently deleted.
- Customer profile is read-only for invoice truth. Payment is confirmed only from Financial Core settlement, not screenshots or frontend callbacks.
- Documents and receipt downloads are private, no-store, and require an active client-project grant.
- The migration adds scoped persistence and immutability guards only. It does not claim live T.Pay Profile checkout or production PDF delivery until the authenticated API, Financial Core bridge, renderer and integration tests are complete.

## Next integration gates
1. Add authenticated API routes for draft creation, line management, issue, list/detail, payment-intent request and receipt read/download.
2. Wire payment intent creation to the existing Financial Core command handler and expose only the invoice-scoped payment request to T.Pay Profile.
3. Add trusted settlement callback/worker that atomically settles the allocation, updates paid balance and creates receipt evidence.
4. Add Web and Flutter invoice views, payment confirmation handoff, receipt history and PDF rendering.
5. Prove PostgreSQL RLS, idempotent retries, replay resistance, partial settlement, overpayment rejection, reversal, client grant revocation and cross-tenant isolation.
6. Require CI, PostgreSQL, Android and Flutter green on the same SHA; production remains blocked until provider and settlement evidence exist.
