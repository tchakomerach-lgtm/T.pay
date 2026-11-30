# Microfinance — Gestion financière des Tontines communautaires — 24 séquences

Ce contrôle de construction couvre exclusivement l’interface financière entre une microfinance partenaire et une Tontine communautaire indépendante. Il ne transfère ni gouvernance communautaire ni autorité du Financial Core.

| # | Séquence | Gate de validation |
|---:|---|---|
| 01 | Portefeuille partenaire | groupe, MF, devise et statut correctement scopés |
| 02 | Autorisation RBAC/ABAC | rôle actif, expiration et capacité vérifiés à chaque opération |
| 03 | Isolation multi-MF | une MF ne lit/modifie jamais les données d’une autre |
| 04 | Vue membre financière | identité, service, contribution et payout séparés |
| 05 | KYC/attestation | vérification avant opération sensible |
| 06 | Destination de payout | destination liée au bénéficiaire et à la MF |
| 07 | Collecte | intention, paiement confirmé et écritures distincts |
| 08 | Offline field | opérations signées, séquencées, expirantes, sans mutation Ledger offline |
| 09 | Idempotence | doublons détectés sans double comptabilisation |
| 10 | Préparation payout | maker prépare, jamais d’approbation implicite |
| 11 | Approbation payout | checker distinct du préparateur |
| 12 | Limites | montant, fréquence, exposition et risque bornés |
| 13 | Provider routing | adaptateur fournisseur isolé et état pending explicite |
| 14 | Callback sécurisé | signature, fraîcheur, replay et payload binding |
| 15 | Settlement | Financial Core seul autorise le posting Ledger |
| 16 | Réconciliation | écart => case, aucune correction silencieuse |
| 17 | Incidents | hold ciblé, preuves et chaîne de conservation |
| 18 | Remboursement/reversal | workflow Financial Core, jamais UPDATE du Ledger historique |
| 19 | Audit | événements immuables et actor/action/scope/correlation |
| 20 | Notifications | statut réel uniquement, anti-duplication |
| 21 | Concurrence | verrouillage DB et versioning contre races |
| 22 | Résilience | provider/db/network dégradés sans faux succès |
| 23 | Observabilité | SLA, exceptions, exposition et qualité de données |
| 24 | Release gate | migrations + unit + PostgreSQL + sécurité + séparation de domaine verts |

## Invariants

- La Tontine communautaire reste indépendante de la tontine journalière de microfinance.
- La microfinance fournit un service financier; elle ne devient pas propriétaire des règles de rotation, votes ou constitution.
- Le Financial Core est l’unique autorité de Ledger.
- provider_pending n’est jamais settled.
- Un mismatch attendu/observé ouvre une réconciliation.
- Les commissions sont celles du snapshot applicable; aucun taux n’est codé en dur.
- Aucun minimum universel de contribution n’est codé en dur.
- Une opération critique reste fail-closed en cas d’incertitude.

## État de validation

Les 24 séquences sont traitées comme gates de release; une séquence est validée uniquement lorsque son invariant est couvert par le code, un test et le CI courant. Ce document ne transforme pas une séquence non implémentée en séquence validée.


## Additional hardening — current construction branch

- The partner payout preparation and approval queries revalidate the canonical payout intent against the exact organization, cycle, eligible beneficiary slot, active membership, selected partner microfinance, amount, currency, destination, KYC flag, human-approval flag, and current `approved` state.
- Settlement audit records use an explicit `last_actor_id`; missing actor attribution fails closed. Audit update/delete/truncate are blocked at the database boundary, and public mutation privileges are revoked.
- Settlement instructions enforce immutable payout bindings, maker/checker separation, optimistic version increments, and monotonic state transitions.
- Tontine migrations have been allocated unique numeric versions `100–113`. This avoids collisions with the current main-branch migration versions `044–099`; `tests/tontine-migration-sequence.test.ts` guards against duplicate prefixes.
- A live PostgreSQL test covers partner scope mismatch, immutable replay, source payout state revalidation, maker/checker, audit actor attribution, immutable payout binding, transition rollback rejection, and append-only audit behavior.

## Execution status — 2026-11-29

- The read-only API tranche remains on PR #229: actor-bound portfolio and reconciliation reads, API Gateway allowlisting, and Web/Flutter screens.
- Migration 145 enables and FORCEs RLS on `community_tontine_mf_reconciliation`, with permissive and restrictive policies requiring transaction-local organization and microfinance context.
- Migration 148 enables and FORCEs RLS on `community_tontine_mf_access`. SELECT is bound to the authenticated staff actor; grant INSERT is attributed to `granted_by`; update/delete are actor-bound; a restrictive organization/partner fence applies to every command.
- The API binds organization, requested partner and authenticated actor context before the access-grant lookup. The partner identifier is accepted only after UUID validation and the actor-bound grant lookup must succeed before data is read.
- The PostgreSQL repositories set organization/partner context transaction-locally. Grant creation uses the grantor identity as RLS context, not the target staff actor.
- Migration 146 aligns the persisted role check with the domain's `settlement_supervisor` role. Migration 147 changes active-grant uniqueness to include `actor_id`, allowing multiple staff members to hold the same role without sharing identities.
- Dedicated PostgreSQL tests cover two-partner reconciliation isolation, access-grant actor isolation, no-context denial, tenant mismatch, and the race between a `FOR SHARE` authorized read and grant revocation. They are wired into `npm run test:postgres`. The latest exact-SHA CI run is pending; the tests are not certified until it completes successfully.
- Remaining scope: partner RLS is not yet proven for every portfolio source table, settlement instructions, payout data, member KYC records, or provider callbacks. Grant-management API/workflows, collection commands, KYC review and settlement commands are not complete.
- Sequence 01 is partial (portfolio read only); 02 is partial (actor-bound grants and role checks); 03 is partial (organization/partner/actor RLS on access and reconciliation, broader table coverage pending); 16 is partial (read-only exception listing). Sequences 04–15 and 17–24 are not validated by this tranche.
- No provider is activated, no operator callback is connected, no Financial Core Ledger write is introduced, and no deployment has occurred.
- PR #229 remains draft/unmerged. PR #226 remains untouched. Merge stays blocked until all 24 gates have code, tests and evidence on the same final SHA, including PostgreSQL, Android and Flutter.


- Migration 114 adds composite foreign keys and database guards so membership, cycle, schedule, contribution, beneficiary-slot and payout-intent rows cannot cross organization/group boundaries. Existing mismatches halt migration for explicit remediation rather than being silently accepted.


## CT-MF-ONB-001 — private document upload sequence

```mermaid
sequenceDiagram
  participant W as Web / Flutter
  participant API as HTTPS API
  participant ID as Identity Core
  participant PG as PostgreSQL
  participant R2 as Private Cloudflare R2

  W->>API: POST raw bytes + idempotency key + document type
  API->>ID: Validate session and community.members.manage
  ID-->>API: Subject, tenant, organization and permissions
  API->>PG: Verify live branch_manager and onboarding DRAFT
  API->>PG: Reserve intent with body fingerprint
  PG-->>API: RESERVED / existing idempotent intent
  API->>PG: Claim bounded lease + fencing token
  PG-->>API: UPLOADING + attempt token
  API->>R2: Conditional private PUT (If-None-Match: *)
  R2-->>API: Stored object
  API->>R2: GET readback
  R2-->>API: Original bytes and content metadata
  API->>API: Recompute SHA-256 and verify signature
  API->>PG: Mark UPLOADED with current fencing token
  API->>PG: Insert document + mark intent FINALIZED atomically
  PG-->>API: Document ID
  API-->>W: Finalized status (no R2 reference)
```

Failure semantics:
- Same idempotency key and same fingerprint: return the existing state; finalize an already-uploaded intent without a second R2 PUT.
- Same key with a different fingerprint: HTTP 409; never overwrite the first intent.
- Active lease owned by another worker: HTTP 409; do not steal it.
- Expired lease: a new worker may claim it only with a new fencing token.
- R2 unavailable or readback verification failure: do not finalize; keep the intent recoverable until expiry.
- Database acknowledgement lost after R2 PUT: the private object may become orphaned; do not delete it automatically.
- Missing or partial R2 server configuration: upload fails closed with HTTP 503; read-only API paths remain available.


## CT-MF-ONB-002 — partner onboarding and independent evidence review

```mermaid
sequenceDiagram
  participant BM as Branch manager
  participant API as HTTPS API
  participant PG as PostgreSQL
  participant R2 as Private R2
  participant CA as Community admin

  BM->>API: POST onboarding/drafts
  API->>PG: Verify branch_manager + create DRAFT shell
  PG-->>API: onboardingId
  API-->>BM: DRAFT + onboardingId
  BM->>API: Upload CONTRACT_SIGNED + required evidence
  API->>R2: Conditional private PUT + readback
  API->>PG: Finalize each document intent atomically
  BM->>API: POST onboarding/{id}/contract (documentId + signatory metadata)
  API->>PG: Resolve document ref/hash internally
  API->>R2: Re-read signed contract and verify digest
  API->>PG: Attach verified contract metadata
  BM->>API: POST onboarding/{id}/submit
  API->>PG: Enforce signed contract + DRAFT transition
  CA->>API: POST onboarding/{id}/start-review
  API->>PG: Verify COMMUNITY_ADMIN / FOUNDER role
  loop Every required evidence document
    CA->>API: POST documents/{documentId}/review
    API->>PG: Record VERIFIED / REJECTED + reason
  end
  CA->>API: POST onboarding/{id}/approve
  API->>PG: Enforce maker-checker + four required verified documents
  PG-->>API: APPROVED + immutable audit
```
