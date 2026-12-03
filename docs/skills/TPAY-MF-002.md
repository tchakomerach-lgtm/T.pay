# TPAY-MF-002 — Microfinance Operations and Field Continuity

## Canonical flow
Client/institution account reference → KYC and consent → authorized product workflow → planned service or collection → field visit → collection intent → payment intent → verified provider/institution evidence → Financial Core → receipt/outbox → reconciliation.

The institution remains authoritative for its regulated account and contractual records unless a signed integration contract explicitly defines otherwise. T.Pay Financial Core is the only writer of T.Pay Ledger entries.

## Mandatory boundaries
- Client routes are institution-owned and not permanently owned by one agent.
- Supervisor reassignment requires distinct proposer/approver, expiry, version checks, idempotency, atomic application and append-only audit.
- A field visit is not a payment; an offline receipt is provisional until authoritative settlement.
- GPS is evidence, not authorization or identity proof.
- Device identity, timestamp, client confirmation and payment reference must be correlated.
- Offline collection requires signed local envelope, monotonic sequence, bounded storage, idempotency and later reconciliation.
- Posted collections are never duplicated; reversals are compensating entries through Financial Core.
- No direct Ledger, balance, wallet or contribution mutation from Microfinance.
- Provider activation requires signed contract, technical specification, security review, sandbox and reconciliation evidence.
- AI is advisory; KYC/credit/financial/assignment decisions require authorized human commands.

## Field handover state machine
proposed → approved → applied; terminal alternatives: rejected, expired, cancelled.

Proposal captures organization, source/target agent, route, reason, exact customer set, immutable plan hash, expected profile/assignment versions, proposer and expiry. Approval requires a different actor with explicit permission and step-up where policy demands it. Application rechecks agent status/capacity/device binding and every expected version, locks affected rows deterministically, applies all items or none, records audit/outbox in the same transaction and never changes financial state.

Same idempotency key and same canonical payload returns original result. Same key with different payload conflicts. Expired/stale proposals require a new proposal; no silent partial application.

## Data and security
Every query and relationship is organization-scoped. Composite foreign keys and RLS provide defense in depth. Sensitive KYC and location evidence are minimized, encrypted, access-logged and retained only under approved purpose/retention. Never log credentials, raw identity evidence, OTP or exact GPS in general telemetry.

## Offline and real-time
Use tenant-scoped transactional outbox, event IDs, aggregate versions, sequence/cursor, replay/catch-up and deduplication. Events are facts, not commands. Offline queues are encrypted, bounded and conflict-aware. Never use last-write-wins for money, KYC decisions or assignments. UI displays last-sync time and stale/reconnecting/conflict state.

## Validation gates
Targeted unit tests, real PostgreSQL migration/integration, concurrency, expiry, replay, cross-tenant denial, revoked-device denial, API authorization, no-Ledger-side-effect assertions, Web/Android/Flutter contract tests and CI green on exact SHA are required. Compilation or static migration tests alone do not certify production readiness.

Canonical domain contract: docs/bibles/TPAY-MICROFINANCE-BIBLE.md.
