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

## Agent IA livré dans BTP-001

`ConstructionOperationsAdvisorAgent` est implémenté dans `packages/ai/src/specialist-agents.ts` via AI Core. Il reçoit uniquement un contexte préfiltré par le domaine appelant, borne le nombre et la taille des éléments, traite les documents comme données non fiables, n'expose aucun outil de mutation et ne peut ni approuver ni exécuter une action métier. Il n'est pas encore relié à des routes BTP ni à des données projet persistées.

## Tests

Les tests du type/capacités couvrent l'éligibilité exclusive à `construction_company`, l'état `planned` et le refus d'activation implicite. Les tests IA couvrent le contexte d'organisation, l'absence d'outils et les limites d'entrée. Les workflows CI doivent être vérifiés sur le SHA final exact.

## Résultats et risques

Le BTP-003 ajoute la migration PostgreSQL 143, les tables projets/sites/tâches/commandes IA/approbations/audit, FORCE RLS, FK composites et `PostgresConstructionCommandStore` transactionnel. Le planificateur en langage naturel est relié à la gouvernance et reçoit un request ID serveur comme clé d'idempotence. Les routes API, repositories et exécuteurs métier concrets, écrans Web/Flutter connectés, événements terrain et certification restent à construire et tester.