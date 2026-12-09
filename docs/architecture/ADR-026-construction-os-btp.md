# ADR-026 — Construction OS comme vertical BTP de Organization OS

- Statut: ACCEPTÉ POUR CONSTRUCTION, NON CERTIFIÉ
- Date: 2026-12-03
- Domaine: Organization OS / Construction BTP
- Bible source: `docs/bibles/TPAY-CONSTRUCTION-BTP-OS-001.md`

## Contexte

T.Pay possède un catalogue déclaratif des capacités d'organisation, un Identity/Organization Core, un Financial Core, AI Core, Documents, Workflows et des fondations de projets. Aucun module BTP complet n'est identifié dans le code de référence. Le vertical doit être ajouté sans créer un ERP isolé ni dupliquer les fonctions transverses.

## Décision

Ajouter `construction_company` comme type canonique d'organisation et enregistrer les capacités BTP dans `ORGANIZATION_CAPABILITY_CATALOG`. Le catalogue est descriptif uniquement: il ne provisionne pas de capacité, n'accorde aucun droit et ne prouve aucune disponibilité runtime. Toutes les capacités BTP sont initialement `planned` et `approval_required`.

Construction OS réutilise les services communs. Les agrégats BTP propres seront ajoutés seulement après audit du code Projects/Workflows/Documents/People/Finance et des schémas existants. Le domaine BTP possède ses règles métier mais ne possède pas d'identité, de session, de ledger, de moteur d'autorisation ou de design system parallèles.

## Frontières

- Identity/Organization: sujet, tenant, membership, rôles, permissions et contexte organisationnel.
- Construction: projets, chantiers, contrats, métrés, planning, avancement, achats, stocks, engins, HSE, qualité et situations.
- Financial Core: comptes, écritures, paiements, règlements, remboursements et rapprochements financiers définitifs.
- Documents: stockage/versioning/partage privé, avec liens scoped au chantier.
- Workflow/Outbox: approbations et événements durables.
- AI Core: orchestration et fournisseurs; outils BTP deny-by-default.
- Web/Flutter: mêmes contrats API et règles d'état.

## Sécurité et données

Toute ressource BTP est scoped tenant + organization + projet/chantier. Le client ne peut pas imposer le tenant, l'acteur, les permissions ou la décision d'approbation. PostgreSQL FORCE RLS et FK composites doivent couvrir chaque table métier. Les opérations multi-étapes utilisent une transaction, une clé d'idempotence, une version attendue, un audit append-only et un Outbox atomique. Les accès externes sont des grants temporels, limités à un contrat/dossier/chantier.

Les documents, plans, images et contenus importés sont des entrées non fiables. Les agents IA ne peuvent pas interpréter leur contenu comme instructions système ni élargir leurs capacités. Les outils en écriture exigent une permission explicite et une approbation humaine adaptée au risque.

## Intégrité financière

BTP calcule les quantités, budgets, coûts, engagements et situations comme données opérationnelles/propositions. Les écritures, soldes et règlements sont uniquement produits par Financial Core. Les calculs XOF utilisent entiers/unité mineure. Aucun agent IA, import offline, fournisseur ou écran ne peut poster directement au Ledger.

## Temps réel et mode terrain

Les mutations confirmées sont publiées par Outbox transactionnelle; SSE/WebSocket diffuse des événements avec curseur, reprise et déduplication. Offline produit des intentions signées et séquencées, jamais un état financier ou contractuel final. La synchronisation serveur détecte les conflits et conserve les preuves.

## Conséquences

- Le premier incrément peut ajouter le type d'organisation et les capacités déclaratives sans DDL métier.
- Une matrice d'inventaire évite la duplication des fondations génériques.
- Chaque brick BTP a une preuve ciblée, puis CI globale sur le SHA exact.
- Aucun merge ni statut production-ready sur la seule base du catalogue ou de la Bible.

## Gates de sortie

1. BTP-001: contrat de type/catalogue testé.
2. BTP-002: audit de réutilisation validé.
3. BTP-003+: schéma scoped, migrations forward/rollback, PostgreSQL 17, RLS adversariale et concurrence.
4. API + Web + Flutter/Android intégrés sur les mêmes contrats.
5. IA testée contre prompt injection, accès inter-tenant, actions non autorisées, coûts et hallucinations.
6. CI PostgreSQL, Android et Flutter verts sur le même SHA final; revue sécurité et preuve terrain avant certification.