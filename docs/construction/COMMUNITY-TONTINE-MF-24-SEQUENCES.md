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

- The read-only API tranche is present on PR #229: actor-bound portfolio and reconciliation reads, explicit API Gateway allowlisting, and initial Web/Flutter screens.
- Exact SHA `3d473aafff3c0e82647b105225fbc6b64c963ceb`: T.Pay CI, Android and Flutter workflows completed successfully. This validates that SHA only; it does not establish that the newly added PostgreSQL partner-isolation test below has run.
- A dedicated PostgreSQL test has now been added for two-partner reconciliation scoping and the race between an authorized `FOR SHARE` read and grant revocation. It is wired into `npm run test:postgres`; execution on CI and against a real `TPAY_DATABASE_URL` is pending.
- RLS coverage for these specific multi-microfinance tables/endpoints is still not proven by this test. SQL partner predicates and actor-bound grants are not substitutes for PostgreSQL RLS. This remains a release blocker until explicit cross-partner and cross-tenant RLS tests run on the production-equivalent role.
- Sequence 01 is partial (portfolio read only); 02 is partial (actor-bound grant and role gate); 03 is partial (query scoping, but dedicated RLS proof pending); 16 is partial (read-only exception listing). Sequences 04–15 and 17–24 are not validated by this tranche.
- No provider is activated, no operator callback is connected, no Financial Core Ledger write is introduced, and no deployment has occurred.
- PR #229 remains draft/unmerged. PR #226 remains untouched. Merge stays blocked until all 24 gates have code, tests and evidence on the same final SHA, including PostgreSQL, Android and Flutter.


- Migration 114 adds composite foreign keys and database guards so membership, cycle, schedule, contribution, beneficiary-slot and payout-intent rows cannot cross organization/group boundaries. Existing mismatches halt migration for explicit remediation rather than being silently accepted.
