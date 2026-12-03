# BTP-002 — Audit de réutilisation des fondations T.Pay

Date: 2026-12-03
Référence: branche `feat/organization-construction-btp-os-001`
Statut: audit de structure et contrats de code — validation runtime restante

## Constat du dépôt

L'inventaire du dépôt montre les packages transverses suivants:
- `packages/identity`: contexte de session et d'organisation, membership, grants temporels et assertion de permission.
- `packages/organization`: service d'organisation et catalogue déclaratif de capacités.
- `packages/people`: projection contrôlée de compétences/emplois; à réutiliser pour les équipes, sans exposer les dossiers RH complets.
- `packages/finance`: services de paiement, ledger et contrats de fournisseurs; le domaine Construction ne doit pas écrire le ledger.
- `packages/events`: contrats d'événements et Outbox.
- `packages/ai`: AI Core, registre des fournisseurs, agents spécialisés et Tool Registry.
- `packages/operations`: observabilité et reprise opérationnelle.

## Écart constaté

L'arborescence `packages` examinée ne présente pas de package métier générique `projects`, `tasks`, `documents` ou `workflow` autonome. Le catalogue Organization référence bien des capacités transverses `org.workflows`, mais cela ne prouve pas qu'un moteur de projets/tâches persistant soit disponible. Le dossier `apps/investor-demo` contient une surface prototype et ne doit pas être réutilisé comme service de production ni comme source de données réelles.

## Décision de réutilisation

| Domaine | Source commune | Décision BTP |
|---|---|---|
| Identité / tenant / membership | Identity | Réutiliser exclusivement |
| Organisations / types / capacités | Organization | Réutiliser exclusivement |
| Équipes / habilitations RH | People | Adapter avec scopes et minimisation |
| Ledger / paiements / facturation | Finance | Aucun ledger local; préparer des commandes pour Financial Core |
| Événements / Outbox | Events | Réutiliser pour publication post-commit |
| IA / fournisseurs / orchestration | AI Core | Réutiliser exclusivement |
| Observabilité | Operations | Réutiliser les conventions et corrélation |
| Projets / chantiers / tâches | Aucun domaine générique confirmé | Construire dans Construction OS |
| GED / stockage documentaire métier | Aucun package Documents confirmé dans l'inventaire | Intégration à définir après audit stockage privé et contrats fichiers |
| Workflow d'approbation générique | Catalogue uniquement identifié | Construire l'adaptateur BTP ou étendre un moteur confirmé après inspection |

## Premier runtime BTP ajouté

`packages/construction/src/command-governance.ts` fournit le point de contrôle applicatif des commandes proposées par IA:
- principal construit par le serveur depuis Identity, jamais depuis le prompt;
- permission exigée par type de commande;
- allowlist des opérations et des champs payload;
- refus des champs d'autorité, de tenant, d'approbation et de Ledger;
- hash SHA-256 du payload canonique et clé d'idempotence;
- exécution directe uniquement pour les opérations à faible risque explicitement demandées;
- validation distincte avec approbateur différent et MFA récente pour révision budgétaire et préparation de facture;
- audit de proposition, exécution et approbation;
- exécuteur injecté, qui doit appeler les services métier scoped et ne jamais écrire le Ledger.

## Limites

Le contrat `ConstructionCommandStore` est une interface. Aucune implémentation PostgreSQL durable n'est encore livrée; le test en mémoire n'est pas une preuve de concurrence, RLS, transaction ou persistance. L'agent de planification en langage naturel, les routes API, les validateurs métier complets et l'exécuteur réel restent à construire. Aucun module ne doit être activé en production avant ces preuves.

## Suite BTP-003

1. Inspecter les conventions de migrations, test PostgreSQL, RLS et outbox.
2. Concevoir le schéma des projets/chantiers/tâches avec FK tenant + organization et parent scoped.
3. Implémenter repository PostgreSQL et FORCE RLS, tests inter-tenant et concurrence.
4. Brancher le command store avec verrouillage, idempotence, approbations et audit atomiques.
5. Exécuter CI TypeScript, PostgreSQL, Android et Flutter sur un même SHA.
