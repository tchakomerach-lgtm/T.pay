# BTP-005 — API sécurisée et activation IA

Statut: code d'intégration livré; activation runtime dépendante des secrets et du provisionnement Identity.

## Routes

- `POST /v1/construction/commands`
  - Authentification: session API valide + acteur lié au domaine `construction`.
  - Permission de route: `btp.ai.use`.
  - En-tête `x-idempotency-key`: obligatoire, 16 à 128 caractères.
  - Corps JSON: `instruction` (1 à 4000 caractères).
  - Le serveur fournit le principal et les faits autorisés; le modèle ne peut pas les fournir.
- `POST /v1/construction/commands/:commandId/approve`
  - Permission de route: `btp.ai.command.approve`.
  - Corps JSON: `payloadSha256` (64 caractères hexadécimaux) et `reason`.
  - Le service vérifie en plus la permission métier de la commande, le tenant, l'organisation, l'approbateur distinct, le hash exact et la session step-up récente.

## Activation du fournisseur IA

Ne jamais committer les secrets. Configurer dans le gestionnaire de secrets du runtime:
- `TPAY_BTP_AI_ENABLED=true`
- `OPENAI_API_KEY=<secret fourni au runtime>`
- `TPAY_BTP_AI_MODEL=<identifiant du modèle autorisé pour le projet>`

Si le flag est faux, les routes renvoient un service non configuré. Si le flag est vrai et qu'une variable obligatoire manque, le démarrage échoue explicitement. Le fournisseur utilise l'API Responses sur HTTPS, sans redirection, avec timeout, limite d'entrée/sortie et erreurs sans corps sensible. Un registre append-only PostgreSQL réserve chaque requête avant l'appel modèle, limite à 20 par minute et par acteur et 100 par minute et par organisation, avec verrous transactionnels. La réutilisation d'un même request ID HTTP est refusée (409) avant un second appel modèle; le store de commandes protège séparément les exécutions par idempotence et hash du payload. Le planner reçoit un contexte réduit de projets, chantiers et tâches, lu en transaction read-only et filtré par tenant/organisation.

## Provisionnement Identity

Créer les liens d'acteurs globaux validés avec `domain_code='construction'` pour les acteurs autorisés, et leur attribuer uniquement les permissions requises:
- `btp.ai.use` pour demander des commandes IA;
- `btp.project.manage`, `btp.schedule.manage`, `btp.site.manage` selon les responsabilités;
- `btp.ai.command.approve` séparément pour les approbateurs, avec permission métier complémentaire `btp.cost.manage` ou `btp.invoice.prepare` si applicable.

Aucun acteur n'est provisionné automatiquement par ce lot. Aucun droit n'est donné à tous les membres par défaut.

## Limites

Les commandes actuellement planifiées et exécutables sont la création/modification de projets, la création/modification de tâches et la création de journaux de chantier en brouillon. Les demandes d'achat, révisions budgétaires et factures ne sont pas exposées par le planner jusqu'à livraison de leurs exécuteurs et workflows. Le mode temps réel, le renderer Web/Flutter et l'Outbox métier restent des lots suivants.

## Tests / gates

- Tests de politique API et permissions ajoutés.
- Tests provider Responses API, gouvernance et exécuteurs ajoutés.
- Tests PostgreSQL migration et commande transactionnelle ajoutés.
- Avant activation: CI TypeScript + PostgreSQL + Android + Flutter sur un SHA identique, rôle PostgreSQL runtime least-privilege, tests de concurrence/RLS et validation des secrets dans l'environnement cible.
