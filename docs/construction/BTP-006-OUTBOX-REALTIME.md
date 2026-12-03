# BTP-006 — Outbox transactionnelle PostgreSQL

Statut: migration et tests d'intégration ajoutés sur la branche du PR #231; diffusion externe et vues temps réel non encore livrées.

## Contrat livré

Migration: `144_construction_transactional_outbox.sql`.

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

## Exploitation non encore livrée

Cette migration ne crée pas encore de WebSocket/SSE, de broker, de worker déployé ni de tableau de bord. Aucun événement n'est annoncé comme diffusé aux appareils tant qu'un worker authentifié, son mécanisme de reprise, sa supervision, ses tests de charge et ses connexions Web/Flutter ne sont pas intégrés.

## Tests

Le test PostgreSQL Construction OS vérifie:
- l'émission transactionnelle pour projet, site et tâche;
- le cloisonnement de l'enveloppe projet (absence de siteId);
- la réservation concurrente et le jeton de bail;
- le refus d'un accusé de réception avec jeton incorrect;
- l'accusé de réception valide;
- la remise en attente après erreur;
- l'immutabilité de l'enveloppe.

Les preuves restent à obtenir sur le SHA final: migrations PostgreSQL complètes, tests d'intégration, TypeScript, Android et Flutter. Le déploiement, le worker temps réel, le mode offline et le pilote terrain restent des gates distinctes.
