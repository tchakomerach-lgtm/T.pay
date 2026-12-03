# BTP-006 — Outbox transactionnelle PostgreSQL

Statut: Outbox, dispatcher API et endpoint SSE ajoutés sur la branche du PR #231; déploiement runtime et clients Web/Flutter restent à valider.

## Contrat livré

Migrations: `144_construction_transactional_outbox.sql` (Outbox) et `145_realtime_stream_tenant_org_rls.sql` (RLS forcée sur les curseurs et événements du flux durable).

Les mutations des tables `construction_projects`, `construction_sites`, `construction_tasks` et `construction_site_diary_entries` produisent un événement dans la même transaction PostgreSQL que l'écriture métier. Un rollback de la mutation annule donc aussi l'événement.

Événements versionnés:
- `construction.project.created` / `construction.project.updated`
- `construction.site.created` / `construction.site.updated`
- `construction.task.created` / `construction.task.updated`
- `construction.site_diary.recorded`

L'enveloppe transporte l'identifiant d'agrégat, le projet/site associé, le statut et la version. Elle ne transporte ni pièce jointe, ni donnée personnelle, ni corps de journal; le consommateur doit relire les données par une API authentifiée et autorisée.

## Livraison et concurrence

- RLS activée et forcée sur l'Outbox; chaque lecture/écriture est limitée au tenant et à l'organisation de la transaction.
- `claim_construction_outbox(limit, lease_seconds)` réserve un lot via `FOR UPDATE SKIP LOCKED`, avec une limite de 100 événements et un bail de 5 à 300 secondes.
- Chaque réservation émet un jeton de bail distinct. L'accusé de réception exige l'identifiant d'événement, le jeton exact, le bon scope et un bail non expiré.
- `fail_construction_outbox` remet l'événement en attente avec un délai borné; après 12 tentatives, l'événement passe en dead-letter.
- L'enveloppe est immuable; seul l'état de livraison peut évoluer. Les consommateurs doivent dédupliquer par `id`: la livraison est at-least-once, pas exactly-once.

## Dispatcher et diffusion SSE livrés dans le code

Le dispatcher `apps/api-server/src/construction-outbox-dispatcher.ts` est intégré au processus HTTPS de l'API. Il ne balaie jamais toute la base: il ne traite que les couples tenant/organisation explicitement provisionnés dans `TPAY_BTP_OUTBOX_SCOPES`.

Activation runtime:
- `TPAY_BTP_OUTBOX_ENABLED=true`
- `TPAY_BTP_OUTBOX_SCOPES=[{"tenantId":"tenant-code","organizationId":"11111111-1111-4111-8111-111111111111"}]`
- `TPAY_BTP_OUTBOX_POLL_MS=1000` (optionnel; 250 à 30000 ms)

Pour chaque événement, le dispatcher ouvre une transaction scoped, écrit l'événement dans le flux durable `education_realtime_events`, puis accuse réception de l'Outbox avec le jeton de bail exact dans cette même transaction. Si la transaction échoue, l'événement n'est pas confirmé et sera retenté. Le flux durable déduplique par identifiant d'événement et vérifie le hash de l'enveloppe avant de réutiliser un événement déjà écrit. Le hub local est notifié après le commit.

API de lecture disponibles:
- `GET /v1/construction/dashboard` exige `btp.dashboard.read`, permission dédiée car il agrège plusieurs domaines métier.
- `GET /v1/construction/projects` et `/projects/:projectId` exigent `btp.project.read`.
- `GET /v1/construction/sites` et `/site-diary` exigent `btp.site.read`.
- `GET /v1/construction/tasks` exige `btp.schedule.read`.
Chaque route utilise une transaction scoped avec contexte tenant/organisation et un périmètre SQL explicite. Les interfaces Web/Flutter tolèrent les permissions partielles et ne remplacent pas une absence d'autorisation par des données de démonstration.

Endpoint: `GET /v1/construction/events/stream`.
- Exige une session Identity Core du domaine Construction et la permission dédiée `btp.realtime.read`.
- Accepte `Last-Event-ID` pour reprendre le flux durable.
- Les nouvelles connexions commencent à la tête du flux; les anciennes données ne sont pas rejouées sans curseur explicite.
- Les connexions interrogent aussi le flux durable toutes les secondes. Cela permet de recevoir les événements même si une autre instance API a traité le bail.
- Les clients doivent dédupliquer par `event.id` et traiter `resync_required` en rechargeant les ressources via les API autorisées.
- Pour le Web, utiliser un flux `fetch` authentifié ou un mécanisme de session équivalent: l'API attend le bearer token et l'EventSource natif du navigateur ne permet pas de définir librement cet en-tête.

Le rôle PostgreSQL runtime doit avoir les privilèges minimaux nécessaires sur l'Outbox et les tables du flux temps réel, ainsi que l'exécution des fonctions de claim/ack/fail. Les transactions des stores Education et Construction posent maintenant le contexte local tenant/organisation requis par la RLS. Ne pas accorder `BYPASSRLS` ni des privilèges superuser au rôle runtime. Les scopes d'environnement doivent correspondre à des organisations réellement provisionnées.

## Limites restantes

- Le code dispatcher/SSE est intégré, mais son activation effective dépend de la configuration runtime et des privilèges PostgreSQL.
- Aucun déploiement Vercel ou terrain n'est revendiqué par ce commit.
- Les espaces React et Flutter Construction sont raccordés aux routes dashboard/projets/chantiers/tâches et au flux SSE authentifié; les commandes IA BTP sont exposées depuis les deux interfaces.
- Le mode offline, la synchronisation différée idempotente, les photos/pièces jointes, les écrans détaillés par chantier, les workflows achats/stocks/engins, WebSocket et les tests de charge multi-régions restent à livrer.
- Le SSE est un flux d'événements métier, pas une API de données: les clients relisent les ressources après réception d'un événement.

## Tests

Le test PostgreSQL Construction OS vérifie:
- l'émission transactionnelle pour projet, site et tâche;
- le cloisonnement de l'enveloppe projet (absence de siteId);
- la réservation concurrente et le jeton de bail;
- le refus d'un accusé de réception avec jeton incorrect;
- l'accusé de réception valide;
- la remise en attente après erreur;
- l'immutabilité de l'enveloppe.

Les tests unitaires du parseur de scopes et du mapping d'événements, le test HTTP du SSE authentifié, le test de polling durable inter-instance et les tests des routes de lecture Construction sont ajoutés. Les preuves restent à obtenir sur le SHA final: migrations PostgreSQL complètes, tests d'intégration, TypeScript, Android et Flutter. L'activation runtime, le déploiement, les clients terrain, le mode offline et le pilote terrain restent des gates distinctes.
