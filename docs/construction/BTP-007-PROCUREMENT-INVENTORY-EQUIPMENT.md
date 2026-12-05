# BTP-007 — Achats, fournisseurs, stocks et parc matériel

Version: 0.1.0
État: fondation PostgreSQL et API de lecture tenant-scoped livrées dans la branche; API de mutation, interfaces métier et certification terrain non livrées.
Migration: `146_construction_procurement_inventory_equipment.sql`

## Périmètre persistant

La migration ajoute les registres tenant/organisation-scoped suivants:

- Fournisseurs: code interne, identité légale, coordonnées opérationnelles, statut de qualification.
- Matériaux: SKU, unité canonique, seuil de réapprovisionnement et activation.
- Demandes d'achat: projet/chantier, lignes quantifiées, date de besoin, motif, version et empreinte SHA-256 du dossier soumis.
- Décisions: approbation/rejet append-only, approbateur distinct du demandeur, empreinte du payload identique et MFA récente (fenêtre de cinq minutes).
- Commandes: fournisseur actif et demande préalablement approuvée obligatoires; lignes reliées aux lignes de demande.
- Réceptions: quantités acceptées et rejetées séparées; les lignes sont verrouillées après confirmation.
- Stocks: journal de mouvements append-only et idempotent, projection de solde mise à jour dans la même transaction, interdiction de stock négatif.
- Parc matériel: actifs, affectations et maintenance préventive/corrective; un seul engagement actif par équipement.

## Contrôles PostgreSQL

- FK composites empêchant les références croisées entre tenants, organisations, projets, chantiers, demandes et fournisseurs.
- RLS activé et FORCE RLS sur chaque nouvelle table, avec politiques tenant + organisation.
- Transitions d'état limitées sur les demandes d'achat; les lignes d'une demande ne sont modifiables que pendant le brouillon.
- Décisions immuables et liées à l'empreinte exacte de la demande.
- Une commande d'achat ne peut être créée que pour une demande approuvée et un fournisseur actif.
- Une réception ne peut générer un mouvement de stock qu'après confirmation.
- Les mouvements de stock sont immuables, dédupliqués par clé d'idempotence et appliqués à un solde verrouillé; toute sortie qui rendrait le stock négatif est rejetée.
- Les transferts doivent être modélisés par deux mouvements corrélés dans une même transaction métier (sortie et entrée); l'API devra garantir cette atomicité.

## Limites explicites

Cette livraison est une fondation de persistance et de contraintes, pas un module utilisateur complet. Restent à implémenter avant activation:

1. Services métier transactionnels et API authentifiées de mutation pour fournisseurs, demandes, consultations, commandes et réceptions. Les API GET de lecture sont exposées sous `/v1/construction/suppliers`, `/materials`, `/purchase-requests`, `/purchase-orders`, `/goods-receipts`, `/inventory`, `/equipment` et `/equipment-maintenance`; elles appliquent le contexte tenant/organisation et les permissions `btp.purchase.read`, `btp.inventory.read` ou `btp.equipment.read`.
2. Calcul serveur du payload canonique et SHA-256 avant soumission; les clients ne doivent jamais choisir l'empreinte de référence.
3. Workflow de consultation multi-fournisseurs, comparaison, séparation demandeur/approbateur/acheteur/réceptionnaire et contrôles de délégation.
4. Génération atomique des mouvements de stock à partir des réceptions confirmées, transferts, inventaires et retours.
5. Contrôles de quantités commandées/reçues, reliquats, tolérances, écarts, pièces de réception et rapprochement facture.
6. Interfaces Web/Flutter dédiées, outbox/temps réel métier, rapports et tests de charge. Les routes de lecture sont allowlistées par API Gateway et couvertes par des tests de politique.
7. Affectation engins avec disponibilité calendaire, habilitations opérateur, relevés compteur, carburant et coûts d'utilisation.
8. Règles de rétention documentaire, pièces justificatives privées et pilote terrain.

Les workflows CI, Android et Flutter incluent désormais la branche BTP dans leurs déclencheurs push afin que chaque mise à jour de cette branche puisse être contrôlée sur son SHA exact.\n\nAucun bon de commande ne constitue une écriture comptable. Aucun payable, paiement, remboursement ou solde financier n'est créé par cette migration. Toute facture et tout règlement devront passer par les services autorisés et Financial Core; seul Financial Core écrit le Ledger.

## Validation

Le test PostgreSQL dédié est `tests/construction-btp-007.postgres.test.ts` et est ajouté à la commande `npm run test:postgres`. Les résultats de CI sur le SHA final restent la preuve requise; la présence du test dans le dépôt ne vaut pas exécution réussie.
