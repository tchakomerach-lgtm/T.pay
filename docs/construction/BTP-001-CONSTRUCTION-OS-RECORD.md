# BTP-001 — Construction OS: registre organisationnel et contrat initial

Date: 2026-12-03
Branch: `feat/organization-construction-btp-os-001`
Status: IMPLEMENTATION EN COURS — NON CERTIFIÉ

## Références consultées

- `AGENTS.md`
- `docs/bibles/IMPLEMENTATION-MAP.md`
- `docs/bibles/TPAY-BIBLE-CONSULTATION-REGISTRY.md`
- `docs/skills/TPAY-CONSTRUCTION-001.md`
- `docs/skills/TPAY-SEC-001.md`
- `docs/skills/TPAY-AI-001.md`
- `docs/bibles/TPAY-DESIGN-BIBLE-IMPLEMENTATION.md`
- `docs/architecture/ADR-006-identity-global-multi-organization.md`
- `docs/architecture/ADR-025-ai-core-multi-provider-orchestration.md`
- `packages/organization/src/capability-catalog.ts`
- `packages/domain/src/types.ts`

## Décisions

- Nouveau type `construction_company` dans OrganizationType.
- Nouveau groupe de capacités `btp.*`, descriptif uniquement.
- État initial `planned`, provisionnement `approval_required`; aucune capacité métier n'est déclarée implémentée.
- La Bible BTP et ADR-026 définissent les frontières; pas de migration métier avant inventaire des agrégats génériques.
- Financial Core demeure seul propriétaire du Ledger.

## Menaces traitées dans le contrat

Isolation tenant/organisation/projet, rôles externes limités, prompt injection documentaire, approbation humaine, idempotence, replay, concurrence, mode offline non autoritaire et exposition de documents privés.

## Tests

BTP-001 doit couvrir le type organisation, présence de toutes les capacités, eligibility exclusive au type construction_company, état planned et refus d'activation implicite. Les commandes globales de tests et CI restent à exécuter sur le SHA final.

## Résultats et risques

Aucune migration PostgreSQL, route API, interface connectée, agent IA runtime, déploiement ni certification n'est revendiqué par ce record. Le prochain bloc obligatoire est l'inventaire Projects/Workflows/Documents/People/Finance et des tests actuels, puis BTP-002.