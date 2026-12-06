# Construction OS — Bible BTP T.Pay
Version: 1.0.0
Statut: SPECIFICATION ACCEPTÉE POUR CONSTRUCTION — NON CERTIFIÉE
Domaine: Organization OS / Construction & BTP
Code organisation: `construction_company`
Date: 2026-12-03

## 1. Mission et périmètre

Construction OS est le vertical métier de T.Pay destiné aux entreprises de bâtiment, travaux publics, génie civil, rénovation, travaux routiers, réseaux et ouvrages. Il réunit la gestion du siège et des chantiers dans un seul contexte organisationnel multi-sites, multi-projets et multi-équipes. Il réutilise Identity Core, Organization Core, Financial Core, Documents, Workflow, Time OS, Notifications, Opportunity, People/RH, AI Core et Design OS. Il ne crée ni identité, ni wallet, ni ledger, ni système de permissions parallèle.

Le produit doit couvrir PME BTP, entreprises générales, bureaux d'études, entreprises spécialisées, sous-traitants et groupements. Les paramètres de pays, devise, fiscalité, unités, normes, assurances et règles de marché sont configurables par juridiction; aucune règle réglementaire n'est supposée universelle.

## 2. Principes non négociables

- Chaque donnée métier porte le tenant et l'organisation canoniques; les objets de chantier portent aussi leur projet/chantier parent.
- Autorisation serveur deny-by-default; FK composites et RLS FORCE PostgreSQL sont l'autorité de séparation.
- Une commande à effet de bord est idempotente, auditée et transactionnelle; concurrence gérée par version/lock/contrainte.
- Les montants sont des entiers en unité mineure XOF ou devise configurée; aucun calcul monétaire en flottants.
- Construction OS produit budgets, engagements, situations, pièces justificatives et demandes; Financial Core reste seul propriétaire des comptes, écritures et règlements.
- Les données offline sont des brouillons/intentions signés et séquencés; elles ne deviennent autoritaires qu'après synchronisation et réconciliation serveur.
- Aucun fournisseur, sous-traitant, ingénieur ou agent de chantier n'obtient un accès global par défaut.
- L'IA assiste et prépare; elle ne certifie pas la conformité, ne signe pas, ne modifie pas un contrat, ne valide pas un décompte et ne déclenche aucun paiement sans autorisation humaine et service métier.
- Les métriques prédictives sont étiquetées estimation, avec sources, date, hypothèses et niveau d'incertitude.

## 3. Domaines fonctionnels

### 3.1 Direction et portefeuille
- Fiche légale et opérationnelle de l'entreprise, agences, établissements et groupements.
- Portefeuille de marchés, appels d'offres, contrats, projets, chantiers et clients.
- Indicateurs consolidés: chiffre d'affaires contractuel, budget initial/révisé, engagé, réalisé, reste à engager, marge prévisionnelle, trésorerie issue de Financial Core, avancement physique, retards, risques et réserves.
- Délégations et comités de validation avec seuils configurables.

### 3.2 Études, appels d'offres et marchés
- Veille et registre d'opportunités; qualification, visite de site, calendrier de soumission.
- Dossier d'appel d'offres, pièces administratives, attestations, cautions et versions.
- DQE/BPU, quantitatifs, métrés, sous-détails de prix, déboursés secs, frais de chantier, frais généraux, aléas et marge.
- Comparaison de variantes, hypothèses et scénarios; validation interne avant dépôt.
- Registre des clarifications, addenda, soumission, attribution, notification et contractualisation.
- Les garanties, cautions et obligations contractuelles sont des dossiers/engagements, jamais une fausse écriture comptable.

### 3.3 Projets et chantiers
- WBS, lots, phases, tâches, jalons, dépendances, chemin critique et calendrier.
- Localisation géographique du chantier, géofencing optionnel et collecte GPS avec consentement/politique.
- Journal de chantier horodaté: météo déclarée/source, équipes, travaux exécutés, incidents, blocages, instructions et photos.
- Avancement quantitatif et physique par poste, lot et période; baseline et historique des changements.
- Planning de référence, planning court terme, look-ahead 2/3/6 semaines, retards et plan de rattrapage.
- Réunions de chantier, ordres de service, demandes d'information, visas et décisions.

### 3.4 Budget, coûts et contrôle de gestion
- Budget initial, révisions versionnées, ventilation par chantier/lot/poste/centre de coût.
- Coûts directs/indirects, main-d'œuvre, matériaux, engins, transport, sous-traitance, frais de site et aléas.
- Engagements, bons de commande, réceptions, factures fournisseurs, situations sous-traitants et rapprochements.
- Coût à terminaison (EAC), coût prévisionnel (ETC), écarts budget/réel et marge estimée.
- Séparation visible entre réel confirmé, engagé, estimé, demandé, approuvé et réglé.
- Toute dépense/paiement passe par l'approbation et Financial Core; aucun solde parallèle.

### 3.5 Achats, fournisseurs et stocks chantier
- Référentiel fournisseurs, qualification, documents, contrats, conditions, délais et évaluations.
- Demande d'achat, consultation, comparaison, bon de commande, livraison, réception contradictoire et facture.
- Stocks par dépôt/chantier: entrées, sorties, transferts, réservations, inventaires, lots, unités et pertes.
- Traçabilité matériaux par lot/fournisseur et pièces de conformité.
- Alertes de seuil, rupture, surconsommation, écart de réception et risque de péremption lorsque pertinent.

### 3.6 Parc matériel, engins et maintenance
- Registre engins/véhicules/outillage, propriété/location, documents, assurance, contrôle et disponibilité.
- Affectation à un chantier, opérateur habilité, heures compteur, carburant, consommables et relevés.
- Réservations et conflits d'utilisation; maintenance préventive/corrective, pannes et immobilisations.
- Coût horaire/journalier et coût total d'utilisation; rapprochement avec le budget chantier.

### 3.7 Personnel, sous-traitants et sécurité au travail
- Réutilisation People/RH: employés, équipes, qualifications, habilitations, contrats et présence.
- Affectations par chantier, pointage, heures normales/supplémentaires, primes et validation hiérarchique.
- Sous-traitants, lots, agréments, assurances, attestations, équipes, livrables et évaluations.
- Accueil sécurité, toolbox talks, permis de travail, inspections, EPI, incidents, presque-accidents et actions correctives.
- Les données personnelles sont cloisonnées; l'accès RH n'est pas accordé automatiquement aux chefs de chantier.

### 3.8 Qualité, conformité et environnement
- Plan assurance qualité, points d'arrêt, inspections, essais, fiches de contrôle et réserves.
- Non-conformités, causes, actions correctives/préventives, responsable, échéance et preuve de clôture.
- Traçabilité matériaux, plans, visas, versions et DOE.
- Registres environnementaux: déchets, nuisances, incidents, consommation et mesures.
- Aucune validation réglementaire automatique par IA; validation par personne qualifiée.

### 3.9 Contrats, situations et facturation
- Contrats clients et sous-traitants versionnés; avenants, ordres de service, prix, quantités et délais.
- Attachements contradictoires, situations mensuelles, décomptes, retenues, avances, pénalités et révisions de prix selon contrat.
- Factures, reçus et avoirs générés via le service documentaire et les commandes financières autorisées.
- Workflow de validation préparateur → contrôle technique → contrôle financier → signataire habilité.
- Les montants calculés restent des propositions tant que les quantités, visas et approbations ne sont pas confirmés.
- Règlement, remboursement, retenue et rapprochement restent sous Financial Core.

### 3.10 Documents et communication
- GED avec métadonnées, versions, empreintes, classification, rétention et accès par chantier/lot.
- Plans, CCTP, CCAP, DQE, contrats, attestations, photos, PV, rapports, factures, DOE.
- Portail client, maître d'œuvre, bureau de contrôle et sous-traitant avec partage limité à un dossier et une durée.
- Journal d'activité, notifications, messagerie et réunions reliés aux objets métier.

## 4. IA BTP — agents spécialisés

Tous les agents passent par AI Core et Tool Gateway; aucun SDK fournisseur directement dans le domaine.

1. **Assistant de direction**: synthèse portefeuille, alertes, arbitrages préparés.
2. **Agent appels d'offres**: extraction structurée des pièces, checklist, échéances et écarts documentaires.
3. **Agent études & métrés**: aide à l'extraction de quantités depuis documents/plans lisibles, hypothèses explicites et revue humaine obligatoire.
4. **Agent planning**: détection de dépendances, risques de retard, simulation de scénarios.
5. **Agent coûts**: comparaison budget/engagé/réel, dérives et prévision EAC/ETC explicable.
6. **Agent achats**: comparaison d'offres, délais, écarts de prix et risques fournisseur.
7. **Agent stock & matériel**: prévision de besoins, anomalies de consommation, maintenance préventive.
8. **Agent qualité/sécurité**: classement des observations et préparation de checklists; jamais une certification ni une décision d'arrêt automatisée.
9. **Agent contrats**: extraction des clauses, échéances, obligations et alertes; aucune interprétation juridique définitive.
10. **Agent reporting chantier**: synthèse des journaux, photos et avancement avec provenance et incertitude.

Chaque recommandation inclut: organisation/chantier, sources et références, date de fraîcheur, hypothèses, limites, confiance si mesurable, risque, action proposée, permission requise et approbateur. Les documents entrants sont non fiables et protégés contre prompt injection; ils ne peuvent pas définir les outils ou politiques de l'agent. Filtrage des données par classification, minimisation, budget tokens/coûts, quotas, rétention et audit.

Outils IA autorisés par défaut: lecture agrégée scoped, classification, extraction en brouillon, génération de checklist, simulation non mutante et préparation de rapport. Outils de mutation: refusés par défaut; approbation humaine, permission métier, idempotency key et confirmation du payload canonique exigées.

## 5. Temps réel, offline et terrain

- API serveur autoritaire; événements métier publiés dans Outbox atomique après transaction.
- SSE/WebSocket selon infrastructure existante; reconnexion, curseur, déduplication et relecture.
- Les écrans affichent dernière synchronisation, fraîcheur, source et état de conflit.
- Cache local limité aux données autorisées; chiffrement natif, expiration et effacement à révocation.
- File offline signée, séquence monotone, horodatage source + réception serveur, idempotence et résolution explicite des conflits.
- Photos compressées, téléversement différé, taille/type/signature vérifiés côté serveur, stockage privé et empreinte SHA-256.
- Aucun mode offline n'autorise l'approbation financière finale, la signature ou la modification d'un contrat.

## 6. Rôles et permissions métier

Rôles indicatifs, toujours attribués par Identity/Organization et limités par portée:
- propriétaire/fondateur, directeur général, directeur technique;
- directeur de projet, conducteur de travaux, chef de chantier;
- ingénieur études, métreur, planificateur, topographe;
- responsable achats, magasinier, logisticien;
- responsable matériel, mécanicien, conducteur d'engin;
- responsable qualité, responsable HSE;
- comptable, contrôleur de gestion, trésorier;
- RH, gestionnaire documentaire, auditeur;
- client/maître d'ouvrage, maître d'œuvre, bureau de contrôle;
- sous-traitant et fournisseur avec accès contractuel limité.

Permissions granulaires: `btp.project.read/manage`, `btp.site.read/manage`, `btp.schedule.read/manage`, `btp.cost.read/manage`, `btp.purchase.request/approve`, `btp.inventory.read/move`, `btp.equipment.assign`, `btp.timesheet.submit/approve`, `btp.quality.inspect/close`, `btp.safety.report/close`, `btp.contract.read/manage`, `btp.invoice.prepare/approve`, `btp.documents.share`, `btp.ai.use`. Séparation des tâches obligatoire pour les achats, réceptions, factures et approbations sensibles.

## 7. Modèle de données cible (à confirmer sur le schéma existant)

Entités candidates: construction_projects, construction_sites, construction_contracts, construction_contract_revisions, construction_work_packages, construction_tasks, construction_schedule_baselines, construction_progress_entries, construction_site_diaries, construction_measurements, construction_budgets, construction_budget_lines, construction_cost_entries, construction_commitments, construction_purchase_requests, construction_purchase_orders, construction_goods_receipts, construction_inventory_items, construction_stock_movements, construction_equipment, construction_equipment_assignments, construction_maintenance_orders, construction_subcontractors, construction_subcontractor_packages, construction_timesheets, construction_quality_inspections, construction_nonconformities, construction_safety_incidents, construction_document_links, construction_approvals.

Ces noms sont conceptuels, pas un ordre de migration. Avant DDL: inventorier les tables génériques Projects/Workflows/Documents/People/Finance; réutiliser les agrégats existants, créer uniquement les extensions BTP nécessaires. Chaque table doit avoir PK, tenant_id, organization_id, FK composite vers parent scoped, contraintes de statut, timestamps, version et index adaptés; FORCE RLS sur les données métier.

## 8. Contrats API et événements (cibles)

Routes sous `/v1/organizations/:organizationId/construction/*`, résolues par le contexte authentifié serveur, sans faire confiance à l'organizationId fourni par le client. Les commandes portent une clé d'idempotence et une version attendue. Lecture paginée/filtrée, validation Zod ou validateur partagé existant, limites de taille et rate limits.

Événements versionnés: project.created/updated, site.diary.recorded, progress.submitted/approved, schedule.baseline.changed, purchase.requested/approved, goods.received, stock.moved, equipment.assigned/maintenance_due, timesheet.submitted/approved, quality.nonconformity.opened/closed, safety.incident.reported, contract.change.proposed/approved, invoice.prepared/approved, ai.recommendation.created/accepted/rejected. Aucun événement ne vaut preuve de règlement.

## 9. Observabilité, conformité et résilience

- Corrélation request/trace, actor, tenant, organization, project/site et version.
- Métriques: délai API, fraîcheur événements, backlog Outbox, échecs sync, conflits, temps d'approbation, variance budget, retard, disponibilité engins.
- Audit append-only pour accès, partage, changement contractuel, validation, export et action IA.
- Alertes sur fuite de scope, export anormal, double approbation, dérive et backlog.
- Sauvegarde, restauration testée, rétention et politique d'archivage par juridiction.
- Aucun secret, document privé ou donnée personnelle brute dans les logs.

## 10. UX / renderer

Un shell T.Pay partagé, Web React et Flutter/Android sur contrats communs. Vue direction, bureau d'études, achats, finance, RH, conducteur et terrain. Tableaux denses sur desktop; cartes et actions tactiles sur mobile; mode sombre, contraste, réduction des mouvements et mode basse consommation. Motion design discret pour progression, synchronisation et changements d'état; aucune animation ne masque une décision.

## 11. Plan de construction et gates

- BTP-001: organisation type + catalogue déclaratif + Bible + ADR + tests de contrat.
- BTP-002: inventaire du code existant Projects/Workflows/Documents/People/Finance; matrice de réutilisation.
- BTP-003: domaine projets/chantiers et migrations scoped + RLS FORCE + tests PostgreSQL 17.
- BTP-004: API authentifiée, idempotence, audit et Outbox.
- BTP-005: Web et Flutter/Android sur contrats API identiques.
- BTP-006: planning, avancement, journal de chantier et offline/reconciliation.
- BTP-007: achats, fournisseurs, stocks, engins et maintenance.
- BTP-008: RH chantier, sous-traitants, HSE, qualité et non-conformités.
- BTP-009: contrats, métrés, situations, facturation et Financial Core.
- BTP-010: agents IA BTP, Tool Gateway, évaluations et approbations.
- BTP-011: observabilité, sauvegarde/restauration, sécurité adversariale et pilote terrain.

Definition of Done de chaque brick: code, tests, migration/rollback si état, sécurité, observabilité, documentation, coûts, CI exacte. Aucun statut VERIFIED sans preuve de test; aucun PRODUCTION-READY sans terrain, exploitation et conformité applicables.

## 12. Critères de pilote Togo

Pilote sur une entreprise et un chantier réel avec données autorisées: création projet, budget versionné, affectation équipe, journal terrain, avancement, demande achat, réception, pièces justificatives, situation client, reporting et synchronisation réseau intermittent. Tester Android bas/milieu de gamme, français, XOF en unités entières, fuseau Africa/Lome, documents imprimables et flux cash/mobile money uniquement via contrats et Financial Core validés. Les obligations légales, fiscales, sociales, assurances et normes techniques doivent être confirmées par professionnels/autorités compétents avant activation.

## 13. État initial

Dans BTP-001, le type d'organisation, le catalogue déclaratif et un agent IA consultatif sans outil de mutation sont intégrés. Les modules métier BTP persistés, migrations, API, UI connectées, workflows terrain et agents IA reliés aux données autorisées restent planifiés jusqu'à implémentation et preuves exactes.

## 3.11 Portail client et maîtrise d'ouvrage

Le portail client est une surface produit de première classe, liée à l'identité T.Pay existante. Il n'est ni un compte chantier partagé, ni un accès générique à l'organisation BTP.

### Capacités client
- Tableau de bord de chacun de ses projets/contrats: avancement physique validé, jalons, dates de référence/révisées, alertes, prochaines étapes et dernière synchronisation.
- Vue par lot/poste: quantité prévue, quantité exécutée déclarée, quantité contrôlée/validée, unité, période, responsable de validation et historique des révisions.
- Journal de chantier publié au client après validation par un rôle autorisé; les notes internes, données RH, incidents confidentiels et coûts internes restent invisibles.
- Galerie photo/vidéo chronologique: média, date de capture déclarée, date de réception serveur, étape/lot associé, légende, auteur professionnel, statut de validation et éventuelle comparaison avant/après.
- Plans, rendus 3D, maquette BIM/IFC ou modèle 3D consultable selon les formats et capacités réellement disponibles; vues par niveau/pièce/zone, annotations et comparaison conception/réalisation. Le rendu 3D ne certifie ni conformité ni quantité exécutée.
- Planning client: jalons contractuels, prévision actualisée, retards expliqués, décisions attendues et prochaines interventions.
- Espace contractuel: contrat et avenants publiés, devis/situations/factures autorisés, reçus issus de Financial Core, documents et procès-verbaux.
- Demandes client: question, observation, demande de modification, pièce jointe, statut, responsable, réponse et historique.
- Notifications configurables pour nouveau rapport, média publié, jalon atteint, retard, demande de validation, échéance et document disponible.
- Réception: convocations, inspection, réserves, responsables, dates cibles, preuves de levée et procès-verbal final.
- Accès web/mobile responsive, français par défaut, faible bande passante, pagination, miniatures, téléchargement autorisé et mode lecture seule en cas de synchronisation indisponible.

### Autorité et publication
- Le client ne modifie jamais le journal terrain, l'avancement officiel, le planning de référence, les quantités validées, le budget interne ou les pièces comptables.
- Les données terrain sont des déclarations tant qu'elles n'ont pas été contrôlées par le rôle métier compétent.
- Seuls les éléments explicitement publiés par l'organisation sont visibles côté client; le partage est limité à un projet/contrat et à une classification de document.
- Les budgets internes, marges, coûts d'achat, paie, évaluations RH, offres concurrentes, incidents confidentiels et échanges internes ne sont pas exposés par défaut.
- Les montants client affichés distinguent contractuel, facturé, reçu/confirmé et reste dû; les règlements sont lus depuis Financial Core et jamais recalculés dans Construction OS.
- Toute publication, révocation, consultation de média sensible, téléchargement, export, validation client et changement de périmètre est auditée.
- L'accès est révocable immédiatement; sessions courtes, step-up auth pour documents sensibles et liens média signés à durée courte.
- Les comptes clients peuvent être invités par invitation à usage unique, avec expiration, acceptation explicite, rattachement au principal Identity Core et vérification de l'appartenance au contrat. Pas de partage de mot de passe ni de compte commun.

## 3.12 Médias de chantier, photos, vidéos et 3D

### Métadonnées et stockage
- Réutiliser Documents/GED et le stockage privé déjà approuvés; ne pas créer de stockage public de médias ni exposer les clés objet.
- Ajouter uniquement les métadonnées métier nécessaires: tenant, organisation, projet, chantier, document/media ID, type, taille, MIME détecté, SHA-256 serveur, auteur, dates, lot/étape, statut de revue, classification, publication client et rétention.
- Les octets sont téléversés par flux HTTPS vers un stockage privé via une intention de téléversement courte, limitée à l'objet, au type, à la taille et au hash attendus.
- Vérifier côté serveur les octets réels, signature binaire/magic bytes, MIME, taille, hash et antivirus/scan disponible; ne jamais faire confiance au nom ou Content-Type envoyé par le navigateur.
- Générer miniatures/versions de lecture via traitement isolé; supprimer métadonnées EXIF sensibles des dérivés publics au client. Conserver les originaux selon la politique de rétention autorisée.
- Vidéos: upload segmenté/reprise, transcodage asynchrone, limites durée/taille, streaming adaptatif si l'infrastructure le permet; jamais rendre public l'original par URL permanente.
- 3D: formats autorisés et bornés (par ex. glTF/GLB pour visualisation Web/mobile; IFC comme document source si le pipeline le prend en charge), analyse des fichiers, limites de triangles/textures/taille, isolation du viewer et interdiction d'exécuter scripts embarqués.
- Une maquette 3D, un rendu ou une vidéo accélérée sont identifiés comme représentation visuelle, jamais comme preuve autonome d'avancement réel.

### Preuve de progression
Chaque média de progression publié doit pointer vers un chantier et, si possible, un lot/jalon; porter auteur, date de capture déclarée, date serveur, hash SHA-256, commentaire et statut de revue. Les modifications sont append-only via nouvelle version ou nouvel événement, sans écraser la preuve originale. Les comparaisons avant/après doivent montrer les dates et le même angle/zone lorsqu'il est vérifiable. La géolocalisation est optionnelle, explicite et soumise au consentement et à la politique de l'organisation; ne jamais inférer une position fiable à partir des seules métadonnées EXIF.

### Permissions client dédiées
- `btp.client.portal.read`: lire le tableau client des projets explicitement attribués.
- `btp.client.progress.read`: lire uniquement les avancements publiés.
- `btp.client.media.read`: lire les médias publiés sur ses projets.
- `btp.client.documents.read`: lire les documents classifiés client et publiés.
- `btp.client.messages.create`: créer une demande/observation sur ses projets.
- `btp.client.milestone.acknowledge`: accuser réception d'un jalon sans modifier son état métier.
- `btp.client.acceptance.submit`: soumettre observations/réserves de réception, sans clôture unilatérale.
Les permissions internes de lecture/gestion ne sont jamais héritées par un rôle client.

### Isolation obligatoire
La résolution du projet client part du principal authentifié et d'une attribution active vérifiée côté serveur; aucun projectId/siteId fourni par le client ne suffit à établir l'accès. Toute lecture doit appliquer tenant + organisation + attribution client + statut de publication. FK composites, RLS FORCE, requêtes scoped et tests adversariaux doivent empêcher l'IDOR, les liens devinés, le rejeu d'invitation, l'accès après révocation, le cache inter-client et les URL média réutilisées hors TTL. Les réponses client ne contiennent jamais de clés de stockage ni de chemins internes.

## 11.1 Plan complémentaire — BTP-012 Portail client et preuves visuelles

1. Inventorier Identity/Organization, Documents/GED, stockage privé, Notifications, Messages, Progress et API Construction déjà présents; ne créer aucune table concurrente avant cette revue.
2. Formaliser l'attribution client ↔ contrat ↔ projet/chantier, invitations à usage unique, révocation, permissions et publication explicite.
3. Ajouter les extensions de persistance minimales, migrations réversibles, FK composites, FORCE RLS et index de lecture client.
4. Construire les routes API de lecture client et commandes d'observation/accusé de réception, avec pagination, validation, rate limiting, audit et idempotence.
5. Intégrer les médias via Documents/GED et stockage privé: upload-intent, validation octets/hash, dérivés, publication et liens signés temporaires.
6. Construire Experience OS React et Flutter à partir du même contrat API: dashboard client, planning, journal publié, galerie, documents, messagerie et réserves.
7. Ajouter le viewer 3D isolé et borné, les formats autorisés, les états d'erreur et le mode faible bande passante; tester sur Android réel.
8. Tester RLS/IDOR, révocation, expiration de liens, cache, médias malformés/surdimensionnés, replay, concurrence, reprise upload et événements.
9. Vérifier la cohérence des montants avec Financial Core; aucune écriture Ledger depuis le portail.
10. Pilote terrain avec un client autorisé, médias réels consentis, mesure de bande passante, audit de partage et procédure de suppression/rétention.

Critère de sortie: code Web + Android/Flutter, migrations et rollback, contrats partagés, tests PostgreSQL adversariaux, revue sécurité, CI exacte verte et pilote documenté. La présence d'une maquette 3D ou de données fictives ne vaut pas intégration ni preuve terrain.


## 3.13 État d'implémentation BTP-012 — 2026-12-05

Les tranches 1 et 2 sont codées sur la branche de Construction OS:
- migrations 147/148: attribution client-projet, publications d'avancement, métadonnées médias privées, demandes client et audit immuable des accès;
- routes de portail, détail projet, demande client, attribution/révocation et publication d'avancement;
- filtrage par sujet Identity Core authentifié, attribution active, validité, tenant/organisation et contenu publié;
- Experience OS React et Flutter Android avec espaces client distincts;
- tests HTTP d'autorisation/IDOR/publication/attribution et test PostgreSQL dédié.

Limites: le stockage R2/S3, l'upload réel et la lecture signée des photos/vidéos/modèles 3D, le viewer 3D, les invitations externes et les notifications restent à implémenter. Les médias présents en base ne sont que des métadonnées privées; aucun accès binaire n'est exposé. Le périmètre BTP-012 n'est donc pas encore complet ni certifié.


## 3.15 État d'implémentation BTP-015 — pipeline privé de vérification média

Les composants suivants sont maintenant présents sur la branche Construction OS :

- Migration 152 : tentatives bornées, bail à jeton non réversible stocké sous forme d'empreinte SHA-256, expiration, verdict moteur et audit append-only protégé par FORCE RLS.
- Migration 153 : persistance de l'expiration de la dernière URL PUT signée et verrouillage de cette preuve dès que l'intention quitte l'état `created`.
- `PostgresConstructionMediaLeaseStore` : réservation atomique d'un média en quarantaine via `FOR UPDATE SKIP LOCKED`; la transaction est validée avant toute lecture réseau.
- `ConstructionMediaScanWorker` : lecture du bucket privé, validation en flux, SHA-256, ClamAV INSTREAM, finalisation sur le bail exact et backoff après erreur.
- Route `POST /v1/construction/media-upload-intents/:intentId/complete` : contrôle du demandeur authentifié, expiration de l'intention et de la dernière URL PUT, puis mise en file `created -> uploaded`. Le worker effectue la lecture réelle du média, la validation signature/MIME/taille/SHA-256 et ClamAV avant la transition transactionnelle `uploaded -> quarantined -> verified` ou `uploaded -> quarantined -> rejected`.
- Le worker est opt-in : `TPAY_MEDIA_SCAN_WORKER_ENABLED=true`, bucket privé configuré, daemon clamd sur réseau privé et scopes tenant/organisation explicitement provisionnés.
- Les réponses API ne contiennent ni clé objet privée ni URL de lecture.

Invariant additionnel : le serveur attend l'expiration de la dernière URL PUT avant l'inspection et la mise en quarantaine. Cela évite qu'un client réutilise une URL encore valide pour remplacer les octets après l'inspection. Une nouvelle URL émise sur la même intention actualise cette échéance et repousse la complétion.

Limites restantes et gates obligatoires :

1. CI PostgreSQL, Android et Flutter doivent être verts sur le même SHA après ce lot.
2. Tests de concurrence PostgreSQL avec deux workers réels, expiration/réattribution du bail et rejet du worker obsolète.
3. Test d'intégration R2/S3 réel : bucket privé, upload PUT, lecture GET, contrôle de l'expiration et tentative de remplacement.
4. Test clamd réel avec verdicts propres/infectés et panne réseau; aucun résultat mock ne remplace cette preuve.
5. API de publication distincte et route de lecture qui revalide à chaque requête l'attribution client active, la publication, le tenant, l'organisation et le statut du média.
6. Galerie Web/Flutter, streaming vidéo et viewer GLB/glTF.

BTP-015 n'est pas déclaré production-ready. Les composants de code et les tests automatisés ne constituent pas une preuve de bucket, de daemon ou de pilote terrain réellement provisionnés.
- Migration 154 indexe les uploads terminés et les médias en quarantaine pour le worker asynchrone.
- Le worker renouvelle son bail pendant les analyses longues; le renouvellement exige le jeton exact et un bail encore valide. Le worker interrompt proprement son attente lors de l'arrêt du runtime.


### BTP-015 — liaison obligatoire entre vérification et publication (migration 155)

- La table de publication média référence désormais l'intention d'upload exacte par tenant, organisation et identifiant.
- Le trigger PostgreSQL refuse toute publication dont la source n'est pas `verified`, dont le verdict antivirus n'est pas `clean` ou dont la date de vérification manque.
- La clé privée, le MIME détecté, la taille et le SHA-256 sont repris depuis l'intention vérifiée; les valeurs proposées par le client ne font pas foi.
- Une nouvelle fiche média commence en `pending_review`; le passage à `published` exige le contexte transactionnel serveur et un acteur de publication.
- Les médias historiques sans preuve d'upload vérifié sont placés en `quarantined` et ne doivent plus apparaître au portail client.
- Le test PostgreSQL couvre la liaison au média vérifié, le rejet d'une source non vérifiée et le refus de publication sans contexte serveur.

Cette migration ferme le raccourci base de données qui permettait de créer directement une ligne média publiée sans preuve de vérification des octets. L'API de publication et la lecture sécurisée avec contrôle des révocations restent à livrer.
