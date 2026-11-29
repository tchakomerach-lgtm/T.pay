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

## Implementation status
Migration 155 creates the durable application, document metadata and immutable audit tables with organization RLS and lifecycle guards. The authenticated HTTP command handlers, private object-storage upload integration, community-role authorization at the service boundary, mandatory-evidence review transaction and PostgreSQL adversarial tests are still required. Do not mark partner onboarding complete or expose approval as a production action until those pieces are implemented and tested.
