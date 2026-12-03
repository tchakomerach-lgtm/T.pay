# MF-OS-001 — Microfinance Bible and delivery contract

**Date:** 2026-12-03  
**Branch:** feat/microfinance-client-field-registry  
**Base SHA:** a15ea30e85c6900998d53a9818a7b2f368e090b0  
**Status:** Bible contract recorded; implementation remains staged and uncertified.

## References consulted
AGENTS.md; Bible consultation registry; implementation map; TPAY-CONSTRUCTION-001; TPAY-MF-002; TPAY-SEC-001; TPAY-FIN-002; Design Bible; ADR-023; threat model; migrations 101–103; field registry repository; API server and field-registry tests.

## Decisions recorded
- Published canonical Microfinance Bible covering institution/client boundaries, identity/authorization, CRM, KYC/KYB, savings/deposit and credit gates, field operations, collections, disbursement, reconciliation, complaints, reporting, real-time/offline, AI, Web/Android/Flutter and partner activation.
- Extended TPAY-MF-002 with enforceable field-handover, offline, real-time and financial-boundary requirements.
- Registered the Bible as a mandatory source.
- Defined MF-02 as next code brick: supervised handover and agent/device lifecycle.

## Existing implementation facts
- Migrations 101–103 define field profiles, location history, routes, assignments, visit events, handover proposal/item records and device-binding history.
- Current repository persists tenant-scoped routes and offline visit events; API has route/visit reads and offline sync.
- Handover case/item records exist, but complete transactional proposal/approval/application is not implemented.
- Migration 103 has a static structure test in the inspected evidence. Execution on real PostgreSQL is not confirmed.
- CI/Android runs have failed before workflow steps; exact account-level runner cause remains unconfirmed.

## Security gate
No Ledger/payment/balance mutation in field registry or handover. Require distinct proposer/approver, organization scoping, row locks/version checks, atomic all-or-none application, idempotency, append-only audit/outbox, expiry and replay controls. No raw KYC/GPS in logs. Provider integrations remain disabled until contracts and technical proofs exist.

## Validation
This commit records documentation contracts only. No application code or database schema is claimed to have passed tests as a result. CI remains a release blocker until jobs start and required checks pass on the exact SHA.

## Next execution slice
1. Inspect transaction, audit and outbox primitives and API permission patterns.
2. Add approved agent/device enrollment and revocation commands.
3. Add transactional handover repository with proposal, approval and all-or-none apply.
4. Add migration only if existing schema cannot express required version/audit/idempotency invariants; never rewrite migrations 101–103.
5. Add PostgreSQL tests for concurrent approval, stale assignment, expiry, replay, revoked device, cross-tenant access and no Ledger mutation.
6. Add API contract tests and Web/Flutter workflow after backend invariants pass.
7. Require PostgreSQL, Android, Flutter and Web/CI checks green on the same final SHA before merge.
