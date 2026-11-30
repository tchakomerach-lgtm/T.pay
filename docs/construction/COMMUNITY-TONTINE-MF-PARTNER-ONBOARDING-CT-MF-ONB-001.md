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


## Private partner-document upload contract — implementation increment

The binary document command is scoped to one organization, tontine group, microfinance partner and onboarding record:

`POST /v1/community-tontine-mf/groups/{groupId}/partners/{microfinanceId}/onboarding/{onboardingId}/documents`

Required request headers:
- `Authorization: Bearer <session>`
- `Content-Type: application/pdf | image/jpeg | image/png`
- `X-Idempotency-Key: 12–128 characters`
- `X-Tpay-Document-Type: LICENSE | REGISTRATION_CERTIFICATE | SIGNATORY_MANDATE | CONTRACT_SIGNED | TAX_DOCUMENT | OTHER`

The body is the raw binary file, not JSON or base64. The server enforces a 15 MiB ceiling while streaming, validates the media signature before reserving an intent, derives the SHA-256 and request fingerprint server-side, and never accepts an object reference, digest, URL or storage key from the client.

The command requires the Identity Core `community.members.manage` permission and a live PostgreSQL `branch_manager` grant in the exact group/partner scope. PostgreSQL reserves the idempotency key for 30 minutes and grants a five-minute upload lease. A worker must claim or reclaim an expired lease with a new fencing token before writing to storage. The R2 adapter uses server-generated scoped keys, conditional `If-None-Match: *`, private S3-compatible access, readback, media-signature validation and SHA-256 recomputation.

After readback verification, PostgreSQL records the verified object metadata and finalizes the partner document and upload intent in one transaction. The API returns only the document ID, final status and replay flag; the private R2 reference is never returned or logged. A lost lease, idempotency mismatch, invalid signature, oversized payload or unavailable storage fails closed. The runtime may start without R2 configured for read-only use; document uploads return HTTP 503 until all required server-side R2 variables are configured.

### Explicitly not certified by this increment

- No live Cloudflare R2 bucket or credentials have been supplied or exercised.
- No orphan-object deletion is implemented; the adapter intentionally has no delete operation. A later reconciliation process must identify inaccessible objects without exposing references and must not delete automatically.
- No scheduled expired-intent cleanup, operational reconciliation dashboard or alerting is certified yet.
- No full browser/Flutter upload UX or end-to-end upload on physical Android device is certified yet.
- This API increment does not activate TMoney/Flooz or add any Ledger write path.


## Identity Core invitation acceptance grant — implementation increment

When a branch manager creates a staff invitation, the provisioning transaction now requires an active invitee Identity Core membership in the same tenant and organization. It creates a domain-scoped `community.tontine.invitation.accept` grant whose validity is capped by the invitation expiry and both membership validity windows. The invitation-to-grant relation is stored in `community_tontine_mf_invitation_permission_grants` under tenant/organization RLS.

Acceptance and manager cancellation revoke the linked permission grant and append an immutable Identity Core `permission_revoked` audit event in the same PostgreSQL transaction. Expired grants stop resolving because Identity Core filters grants by `valid_until > now()`; an operational expiry-audit sweep is still outstanding. The acceptance permission is not a general member-management permission and does not grant access to partner documents or financial operations.


## Onboarding draft and evidence-review API sequence

The onboarding lifecycle no longer requires a contract object before an onboarding row exists. A branch manager first creates a `DRAFT` shell using `POST .../onboarding/drafts`. The server generates the onboarding UUID and returns it; that UUID scopes subsequent private document uploads. This removes the former circular dependency between the onboarding foreign key and contract upload.

The partner then uploads the signed contract as a `CONTRACT_SIGNED` document through the binary upload command. The branch manager attaches it through `POST .../onboarding/{id}/contract`, supplying only the document ID, contract version, partner signatory actor ID and signed timestamp. The server resolves the private reference and digest from PostgreSQL, rereads the object from private R2, recomputes SHA-256, checks PDF media type and persists the evidence. The client cannot provide or override a storage reference or digest.

The branch manager submits through `POST .../{id}/submit`. A separate founder/community administrator starts review, reviews each document as VERIFIED or REJECTED, then approves or rejects the onboarding. Suspension and revocation are separate decisions with mandatory reasons. Identity Core permissions separate `community.members.manage` from `community.admission.decide`; PostgreSQL independently checks branch-manager or community-admin role grants and maker/checker separation.

Approval remains blocked until LICENSE, REGISTRATION_CERTIFICATE, SIGNATORY_MANDATE and the attached CONTRACT_SIGNED document are all independently reviewed as VERIFIED. No onboarding decision creates a wallet entry, ledger posting, payment instruction or operator activation.


## Agent provisioning Web / Flutter command surface

The Web and Flutter partner workspaces now expose:
- staff invitation creation for the allowed roles only, with a maximum seven-day expiry;
- one-time token display and copy, with the invitation ID shown for traceability;
- invitee acceptance with invitation ID, one-time token, partner scope and an explicit consent checkbox/version;
- pending invitation revocation and immediate active-agent access revocation;
- no token retrieval endpoint and no token persistence in application logs.

The invite token must be delivered through a separately approved secure channel by the inviting manager. The interface does not send the token by email, SMS or an unapproved messaging provider. The one-time token is shown only in the creation response and must be copied before leaving the page. The invitee's temporary Identity Core acceptance grant is revoked in the same PostgreSQL transaction that accepts the invitation.
