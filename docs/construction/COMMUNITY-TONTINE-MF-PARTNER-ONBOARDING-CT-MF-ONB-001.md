# Community Tontine — microfinance partner onboarding (CT-MF-ONB-001)

## Purpose
Register, verify, contract and obtain explicit community approval before a microfinance institution is linked to an independent community tontine.

## Lifecycle
`DRAFT → SUBMITTED → UNDER_REVIEW → APPROVED`

Exceptional transitions:
- `SUBMITTED → REJECTED`
- `UNDER_REVIEW → REJECTED`
- `APPROVED → SUSPENDED → UNDER_REVIEW`
- `APPROVED|SUSPENDED → REVOKED`

A rejected application is terminal; a new application must be created. No status is inferred from document upload or staff invitation acceptance.

## Required evidence before approval
- Valid institution registration certificate.
- Current license / authorization where required by the applicable regulator.
- Signatory mandate proving the signer's authority.
- Signed partner agreement, exact version, SHA-256 digest, private object reference, partner signatory and signing timestamp.
- Every mandatory document reviewed as VERIFIED.
- Community decision by an authorized FOUNDER or COMMUNITY_ADMIN who is not the applicant submitter. Decision reason and timestamp are mandatory.

Documents are stored outside PostgreSQL in private encrypted object storage. PostgreSQL stores only opaque object references, media type, SHA-256 digest and review metadata. Never put document bytes, access tokens, or signed URLs in audit payloads.

## Security invariants
- Organization + group composite scope is enforced by a foreign key and FORCE RLS.
- Partner identity and application submitter are immutable.
- State transitions are constrained by a database trigger.
- Contract identity is immutable after approval; amendments require a new contract version and review workflow.
- Audit history is append-only.
- Approval does not create a `branch_manager` grant, provision staff, or grant access to member records.
- Partner linkage is not permission to view member data: separate, explicit member selection/consent and staff grants remain required.
- No TMoney/Flooz routing, provider activation, Payment Intent, payout, or Ledger write is performed by onboarding.

## Implementation status (incremental; not production-complete)
- Migration 155 creates the durable application, document metadata and immutable audit tables with organization RLS and lifecycle guards.
- Migration 156 moves critical authorization checks into PostgreSQL: only an active branch manager can create a draft or attach evidence; uploads are frozen after submission; only an independent active FOUNDER/COMMUNITY_ADMIN can review evidence or transition the application; signed-contract metadata is immutable after submission. Write actors are also bound to the transaction-local authenticated actor context, preventing caller-supplied actor-ID substitution. Audit inserts are restricted to lifecycle/document trigger execution; direct audit-row forgery is rejected. It also replaces organization-only RLS with actor-bound partner visibility and group-scoped community-governance visibility for applications, documents and audit history.
- `packages/microfinance/src/community-tontine-mf-partner-onboarding.ts` adds the domain service and PostgreSQL repository for draft creation, document metadata registration, document review, submission, review start, approval, rejection, suspension and revocation. Mutations use database transactions, lock the parent application, set organization scope, recheck the persisted active `branch_manager` grant for partner-side actions, and recheck an active group-scoped `FOUNDER`/`COMMUNITY_ADMIN` grant for community decisions.
- The HTTPS API exposes partner-scoped read-only onboarding list/detail routes under `/v1/community-tontine-mf/groups/{groupId}/partners/{microfinanceId}/onboarding`; reads require Identity Core authentication and a persisted active `branch_manager` grant. Responses omit private object references and raw documents. Both routes are registered in the API Gateway route allowlist; authorization failures return HTTP 403.
- `tests/community-tontine-mf-partner-onboarding.test.ts` adds unit coverage for draft creation, contract URL/digest rejection, signatory separation and mandatory decision reasons.
- `tests/community-tontine-http.test.ts` covers the authenticated partner onboarding list/detail routes, branch-manager role enforcement and omission of private object references.
- The Experience Web workspace and Flutter Microfinance screen now display the partner's onboarding list, lifecycle status and document review metadata through the read-only API. No document bytes, object references or mutation controls are exposed.
- `tests/community-tontine-mf-partner-onboarding.postgres.test.ts` adds an opt-in live PostgreSQL lifecycle test for missing mandatory evidence, branch-manager-only uploads, upload freeze after submission, forged partner-side review rejection, independent community approval, signed-contract immutability, immutable audit rows and partner/community RLS isolation. It is included in `npm run test:postgres`; it has not yet produced a confirmed passing result.
- The service requires an injected `PrivateObjectVerifier` and fails closed if it is absent or if the server-side storage metadata does not match the submitted object reference, SHA-256 or media type. Unit tests cover missing and mismatched verifier responses. No concrete storage-provider adapter or HTTP upload command is wired yet; accepting client-supplied object references would create a document-substitution risk.
- Dedicated live PostgreSQL adversarial tests, HTTP authentication/route wiring, private object-storage upload integration, Web/Flutter workflow screens and same-SHA Android/Flutter validation remain release blockers.

Do not mark partner onboarding complete or expose approval as a production action until all remaining controls and tests are implemented.


## Cloudflare R2 provider decision and adapter (incremental)

The selected private-object provider is Cloudflare R2. The branch now contains
`packages/microfinance/src/cloudflare-r2-private-object-storage.ts`, a dependency-free
S3 Signature V4 adapter using the R2 account endpoint. It implements the existing
`PrivateObjectVerifier` port and adds a server-side `upload` operation.

Adapter invariants:
- Credentials are read only by server-side code from `TPAY_R2_ACCOUNT_ID`,
  `TPAY_R2_ACCESS_KEY_ID`, `TPAY_R2_SECRET_ACCESS_KEY`, and `TPAY_R2_BUCKET`.
  Optional settings: `TPAY_R2_REGION` (default `auto`) and
  `TPAY_R2_MAX_OBJECT_BYTES` (default 15 MiB; hard ceiling 100 MiB).
- The adapter generates a random object key under
  `community-tontine-mf/{organization}/{group}/{microfinance}/{onboarding}/`.
  It accepts only `r2://{configured-bucket}/...` references matching the supplied
  tenant/partner scope; arbitrary URLs, bucket traversal and cross-partner references
  are rejected.
- Uploads are create-only via signed `If-None-Match: *`, and the adapter returns no
  public URL or presigned URL. Supported document media types are PDF, JPEG and PNG.
- Verification downloads the object from R2, enforces the configured size ceiling
  while streaming, reads the actual content type and recomputes SHA-256 from the
  stored bytes. Client-provided digest metadata is not trusted.
- No bucket listing, object deletion, public URL generation or browser credentials
  are implemented.

Tests in `tests/cloudflare-r2-private-object-storage.test.ts` cover signed upload,
create-only headers, scoped references, size/type rejection and stored-byte digest
mismatch. They use a deterministic fake HTTP transport; this is adapter contract
testing, not proof of connectivity to a provisioned R2 account.

**Remaining integration gate:** the adapter is not yet injected into the production
API runtime, no R2 credentials/bucket have been provisioned or connectivity-tested,
and the authenticated HTTP upload/finalize commands are not wired. Do not enable
document upload or partner approval controls yet. Before opening those commands,
wire a bounded HTTPS upload path that derives actor and tenant scope from Identity
Core, invokes this adapter server-side, persists metadata through the onboarding
service in one idempotent workflow, and never returns the opaque object reference
to the browser. Configure the R2 bucket with public access disabled and restrict
the token to the single bucket with only the required object read/write permissions.
