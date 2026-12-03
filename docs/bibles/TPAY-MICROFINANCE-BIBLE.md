# T.Pay Microfinance Bible — MF-OS-001

**Status:** ACTIVE — domain contract and staged implementation plan  
**Version:** 2026.12  
**Scope:** Institution operations, partner integration, field service and digital channels  
**Default language:** French  
**Financial authority:** T.Pay Financial Core only for T.Pay-owned ledger entries

## 1. Mission and institutional boundary

Microfinance OS provides a secure operational workspace for an authorized microfinance institution and its staff: client onboarding, KYC casework, account references, savings/credit servicing where legally and contractually in scope, field agents, collections, disbursement requests, reconciliation, complaints, reporting and partner integrations.

T.Pay is not automatically the institution's core banking system, custodian, lender, deposit taker, guarantor or insurer. The institution remains authoritative for its regulated accounts, contractual terms, eligibility decisions and source records unless a signed integration contract explicitly defines a delegated role.

Hard boundaries:
- Each institution is an isolated organization/tenant; no cross-tenant access.
- Partner account references are not silently converted into T.Pay wallet accounts.
- Financial Core is the only component allowed to append T.Pay Ledger entries.
- Microfinance creates intents and requests; it never writes balances or ledger rows.
- Provider callbacks are untrusted until signature, freshness, replay, amount, currency, reference and tenant checks pass.
- No production provider activation without signed commercial/technical contracts, sandbox evidence, certification where required and reconciliation proof.
- GPS, device possession, agent presence, AI output and notifications are not identity proof or payment authorization.

## 2. Actors and authorization

Identity, account, profile, organization membership, role, job position and field-agent record are distinct concepts.

Actor classes: client/member; field agent/collector; branch manager; credit officer/analyst; KYC reviewer; cashier/teller; accountant/reconciliation officer; operations supervisor; compliance/risk officer; auditor; organization administrator.

Permissions are action- and resource-scoped, organization-bound and checked server-side on every request. A role name alone is insufficient. Sensitive actions require step-up authentication and contextual policy evaluation.

Maker-checker applies to high-impact actions: proposer cannot approve their own action. Temporary delegation has scope, start/end, expiry, reason and immutable audit evidence. Revocation takes effect on the next authorization check.

## 3. Bounded contexts

### 3.1 Client Registry and CRM
Institution-scoped client profile and external account references; deduplication candidates without destructive auto-merge; contact preferences and consent history; justified household/business relationships; service requests, complaints, follow-ups and interaction timeline; document inventory with classified access and retention; data correction workflow with before/after audit. CRM is not accounting truth. Social data is never KYC evidence.

### 3.2 KYC, KYB and compliance casework
Configurable document/checklist requirements by product, risk and jurisdiction; capture metadata, source, reviewer, decision, expiry and re-verification trigger; approved screening providers only; manual review queues, reason codes, escalation and appeal; consent, purpose limitation, retention and legal hold; immutable decision history. Corrections create new versions.

Raw identity documents must not enter ordinary logs or public storage. Encrypt private evidence, use short-lived authorized access, record access, scan uploads and restrict exports. OCR/AI extraction is not a legal KYC decision.

### 3.3 Accounts and products
Represent institution-owned account references and product contracts with explicit ownership and source system. Product configuration is versioned/effective-dated: eligibility, fees, rate basis, schedule, grace period, penalties, limits, currency and disclosure version. No rate, fee or installment may be inferred from a label. Calculations use integer minor units or explicitly specified decimal/rate representation, documented rounding and reproducible snapshots. Contract changes never rewrite historical snapshots.

### 3.4 Savings and deposits
Model requests, instructions, institution/provider confirmations and reconciliation separately from T.Pay wallets. Deposit-taking features remain disabled until institution authorization, contract, operational controls and authoritative account interface are verified.

### 3.5 Credit lifecycle
Lead/application → consent → KYC/KYB → affordability/data completeness → assessment → authorized decision → offer disclosure → acceptance → institution disbursement instruction → confirmed disbursement → schedule servicing → repayment allocation → arrears/workout → closure.

Separate application, assessment, decision, offer, contract, disbursement and repayment. Record rule/model version, source data, explanation, reviewer and override reason. AI may summarize or prepare recommendations; it cannot approve, price, sign, disburse, collect or change a credit contract. Scoring is not activated until data quality, bias/fairness, explainability, appeal, validation and jurisdictional requirements are approved. No adverse decision solely from opaque model output. Rescheduling, waiver, write-off and restructuring require policy, authority, reason, maker-checker and audit.

### 3.6 Field operations and collections
Institution-owned client location, route and visit history; agent/device enrollment, expiry, revocation and audit; route planning based on authorization, capacity, freshness, workload and service constraints; supervisor-controlled assignment; visit evidence with event sequence, timestamp, device, customer confirmation and optional location; offline capture with signed local envelope, monotonic sequence, idempotency and server reconciliation; collection intent separated from payment intent and confirmed settlement; cash custody, handover, counted amount, receipt, variance and dual control.

A field visit is not a collection. An offline receipt is provisional until authoritative settlement/reconciliation. GPS is optional evidence, never identity proof. Provide a non-GPS path for accessibility, safety or device constraints.

### 3.7 Payments, disbursement and settlement
Canonical flow: business request → authorized payment intent → provider/institution adapter → signed callback or verified statement → canonical Financial Core command → Ledger transaction → receipt/outbox → reconciliation.

Each intent has tenant, purpose, exact amount/currency, beneficiary reference, initiator, idempotency key, expiry and state. Provider references remain linked to the internal intent. Replay, stale timestamps, mismatched amount/currency, wrong tenant and unknown payment IDs fail closed.

TMoney, Flooz, PI-SPI and other rails are capability-gated adapters, not assumptions. No fabricated endpoint or payload. Production activation requires signed operator/aggregator contracts and technical acceptance.

### 3.8 Reconciliation and cash control
Quarantined statement ingestion; original file hash, source, uploader, period and parser version; staging normalization; deterministic matching; deduplicated exceptions for unmatched, duplicate, partial, reversed or late entries; separate preparer/reviewer/resolver; canonical Financial Core corrections and compensating entries; daily branch cash count, custody transfer and variance escalation. Imported rows never become Ledger commands directly.

### 3.9 Branch, staff and workforce
Branch hierarchy, hours, service queues, shifts, attendance, cash limits, agent capacity, device inventory, leave/absence and temporary replacement. HR-sensitive records remain in People/RH; Microfinance consumes only required operational attributes.

### 3.10 Complaints and client protection
Case intake, classification, owner, SLA, evidence, communication consent, escalation, resolution, appeal and closure. Preserve full timeline. Complaint status never silently changes a financial transaction.

### 3.11 Reporting and risk monitoring
KPIs: active clients, onboarding aging, KYC expiries, visits due/completed, collection attempts, confirmed settlements, cash variance, arrears buckets, pending approvals, reconciliation aging, complaint SLA and agent workload. Every metric declares source, calculation, time zone, freshness, denominator, exclusions and permission. Distinguish actual, pending, estimated and forecast. Anomaly is not automatically fraud.

## 4. Workflow state contracts

Use explicit, versioned state machines; never infer state from UI labels.

- KYC: draft → submitted → in_review → approved / rejected / needs_information → expired / revoked.
- Client case: open → assigned → in_progress → waiting_client / escalated → resolved → closed.
- Credit application: draft → submitted → checks_pending → assessment → decision_pending → approved / declined / withdrawn → offer_issued → accepted / expired.
- Disbursement: not_requested → requested → authorized → processing → confirmed / failed / reversed.
- Collection intent: planned → assigned → attempted → payment_pending → confirmed / failed / disputed / cancelled.
- Reconciliation exception: open → investigating → proposed_resolution → approved → resolved / rejected.
- Field handover: proposed → approved → applied; or rejected / expired / cancelled.

Transitions are server-side commands with preconditions, actor/permission checks, optimistic version checks, idempotency and audit. Terminal states are not overwritten; create a new case or compensating event.

## 5. Supervised field-agent handover — MF-FIELD-002

This is the next implementation brick.

Proposal: proposer holds reassignment permission in the active organization; capture reason, source/target agent, route, exact customer set, plan hash, profile/assignment versions, proposer and expiry. Target agent must be active, enrolled, authorized, within capacity and in the same organization. Proposal changes no assignment.

Approval: distinct actor with explicit approval permission; re-evaluate agent status, capacity, device revocation, customer exceptions, route and expiry; step-up for bulk/high-risk handover; approval binds to exact immutable proposal hash and item count.

Application: one database transaction; lock case and affected customer profiles/active assignments in deterministic order; compare expected versions and source assignments; reject stale, expired, changed or partially invalid plans; no silent partial apply; close old assignment and create new assignment with effective timestamps; update profile reference only under schema contract; append audit/outbox in same transaction; idempotent retry returns recorded result; no Ledger, wallet, contribution, payment or balance mutation.

Concurrency/recovery: database uniqueness is authoritative for one active primary assignment; serializable transaction or explicit row locks with bounded retry; all items apply or none; same idempotency key + same canonical payload replays, different payload conflicts; expired proposal cannot be revived; rollback leaves old assignment intact; audit records proposer, approver, executor, versions, reason, timestamps and result.

## 6. Real-time and offline operating model

Real-time is event-driven, not whole-screen polling. Use tenant-scoped transactional outbox, durable sequence/cursor, replay/catch-up, deduplication and reconnect semantics. Events are facts, not commands.

Suggested event families: mf.client.updated; mf.kyc.status_changed; mf.field.route_changed; mf.field.visit_recorded; mf.handover.proposed; mf.handover.approved; mf.handover.applied; mf.collection.status_changed; mf.reconciliation.exception_opened; mf.case.sla_breached.

Store event ID, organization, aggregate ID/version, event type, occurred/recorded time, actor, correlation and schema version. Never broadcast raw KYC, exact GPS, account credentials or full financial data to general feeds. Authorize subscriptions by organization/resource permission and re-check after revocation. Client displays last update, stale/reconnecting/offline/sync-conflict state. Offline queue is encrypted, bounded, observable and idempotent. Conflict resolution is explicit; never last-write-wins for money, KYC decisions or assignments.

## 7. Organization Social, CRM and communications

Social OS and CRM are shared platform capabilities, not duplicate microfinance databases. Publish approved operational notices, staff knowledge and non-sensitive service updates. Client case, KYC, credit and payment details remain private domain records. Notifications are delivery attempts, not payment or consent evidence. Use channel preference, opt-out, rate limit, template version, generic previews and delivery audit. Never include OTP, raw KYC, full account identifier or payment secret.

## 8. AI Core integration

Microfinance specialists use AI Core and approved read-only/proposal tools. Each tool declares organization scope, data classification, permission, side effects, rate limit and audit. Permitted: summarize an authorized case, flag missing documents, explain route capacity, draft reconciliation exception summary. Prohibited without human-authorized domain command: approve KYC/credit, alter fees/rates, disburse, collect, waive debt, change beneficiary, reassign agent, post Ledger or contact client without consent. AI output is advisory and provenance-aware; no direct vendor SDK/API call in the domain module.

## 9. Data protection and audit

Tenant scope is mandatory on every row/query. Composite foreign keys enforce tenant-consistent relationships; RLS is defense in depth, not a replacement for application authorization. Sensitive evidence is encrypted, access-logged and served with short-lived authorization. Minimize GPS retention; define purpose, TTL, legal hold and deletion before production. Append-only audit for privileged and financial-adjacent actions; redact secrets. Exports are privileged and audited. Backups encrypted; restore drills verify tenant boundaries and audit continuity.

## 10. Observability and operational objectives

Structured dimensions: organization, branch, actor, workflow, aggregate, event ID, correlation ID, idempotency outcome, app version and channel. Never log tokens, raw KYC, OTP, full account numbers or exact GPS in general telemetry.

Track API availability/latency; event lag/replay; offline queue age/conflicts; KYC and approval aging; collection-intent-to-confirmation duration; reconciliation aging; failed/replayed commands; tenant authorization denials; cash variance and unresolved incidents. Calibrate service objectives from pilot telemetry, not invented targets. Alert on cross-tenant attempts, duplicate callbacks, unbalanced settlement, unusual exports, device revocation failures and stale cash reconciliation.

## 11. Web, Android and Flutter

Reuse global Design Bible and shared tokens; do not create a parallel design system. Web and Flutter consume the same API contracts/state semantics.

Workspaces: overview/control tower; clients/CRM/KYC; products/account references; credit; branches/teams/agents; routes/map/visits/handovers; collections/disbursement; cash/reconciliation; complaints; reports/audit/settings.

Mobile field screens are thumb-friendly, low-bandwidth, offline-aware and accessible. Motion is restrained and purposeful; reduced-motion is respected. 3D must never obscure amount, status, approval or offline state.

## 12. Regulatory and partner activation gates

This Bible is an engineering contract, not legal advice or regulatory certification. Before enabling a product in Togo/WAEMU or another market, obtain current legal/compliance review for institutional authorization, outsourcing, KYC/AML, consumer protection, data protection, electronic transactions, retention, payment services, credit disclosure, complaints and reporting.

For every partner/provider, record legal entity, authorization evidence, signed contract, controller/processor roles, scope, API spec/version, security assessment, sandbox evidence, callback signature, idempotency/reference rules, settlement timetable, fees, reconciliation format, disputes, support/SLA, incident contacts, retention and termination/export plan.

PI-SPI, TMoney, Flooz and other providers remain disabled until contracts and technical acceptance evidence exist. A public website or successful sandbox call does not prove production capability.

## 13. Release and rollout

Stages: deterministic local tests; ephemeral PostgreSQL migration/integration; API authorization/contracts; Android/Flutter/Web tests on same commit; security review; partner sandbox; controlled pilot with synthetic/non-production data; supervised canary; progressive rollout with rollback and incident playbooks.

Definition of Done requires code, migrations, rollback/compatibility plan, tests, authorization, audit, observability, documentation, field validation and green CI for exact release SHA. Compilation or UI alone is insufficient.

## 14. Delivery roadmap

- MF-01 Field registry: partially implemented by migrations 101–103, repository and read/offline-sync routes. Live PostgreSQL execution and full CI remain unverified.
- MF-02 Supervised agent/device lifecycle and handover: next priority. Add enrollment/revocation, transactional proposal/approval/application, immutable audit/outbox and PostgreSQL concurrency/replay/expiry/tenant tests.
- MF-03 Collection intent and cash custody: separate visit, intent, cash received, provisional receipt, cash handover and confirmed settlement; connect only through Financial Core.
- MF-04 KYC/client registry: durable documents, consent, review queues, expiry, appeal, minimization and field-level access.
- MF-05 Reconciliation: statement ingestion, deterministic matching, exception ownership, dual control and compensating corrections.
- MF-06 Credit/savings servicing: only after partner contract, authoritative source and jurisdictional compliance review.
- MF-07 Realtime/API/Web/Flutter: tenant-scoped outbox/replay, live boards, offline conflict UX and shared contracts.
- MF-08 Partner rails/pilot: adapters, sandbox evidence, security/certification and controlled rollout.

## 15. Open decisions — never guess

Institution account system/authoritative identifiers; legal role and authorization of pilot institution; KYC/AML checklist and retention per jurisdiction; credit formulas/rate conventions/fees/rounding; cash custody policy; controller/processor roles and data residency; provider contracts/API versions/signatures/settlement files; service objectives/support coverage from pilot evidence.

Any decision changing a hard boundary requires ADR and domain/security/finance approval before implementation.
