# BTP-013 — Adaptateur de signature d'objets privés S3-compatible

Date: 2026-12-05
Statut: adaptateur de signature, inspection binaire locale et migration d'intentions livrés; API de transfert, bucket et pilote non certifiés.

## Décision
Créer une frontière de stockage compatible S3 (Cloudflare R2 ou fournisseur équivalent) sans SDK fournisseur ni secret dans le dépôt. Les URL présignées sont limitées à 300 secondes maximum; valeurs par défaut: 120 secondes pour téléverser, 60 secondes pour lire. HTTPS est obligatoire. Le type MIME d'un PUT est signé et doit être envoyé à l'identique.

## Code livré
- `packages/storage/src/s3-compatible-presigner.ts`: validation de configuration, validation des clés, signature AWS Signature Version 4, URL PUT/GET présignée.
- `tests/s3-compatible-presigner.test.ts`: tests de signature, durée, headers, configuration HTTPS, traversal, CRLF et TTL excessif.
- Aucun SDK externe ni secret n'est ajouté.

## Garde de sécurité
Une URL présignée n'est pas une preuve de publication. La route appelante devra vérifier l'attribution client/projet et l'état de publication avant de signer. Les clés doivent être générées côté serveur et liées au tenant/organisation/projet. Le client ne choisit jamais le bucket ni le chemin d'objet. Les objets restent privés; aucune URL permanente/public ACL n'est autorisée.

La signature ne valide pas les octets réellement reçus. Avant publication, l'intégration doit faire HEAD puis contrôler taille et type; calculer SHA-256 sur le contenu réel via un flux serveur ou checksum vérifié par le fournisseur; mettre en quarantaine les écarts; scanner et dériver les miniatures/transcodages hors du processus API. Les téléchargements client exigent une nouvelle vérification de l'accès actif et du statut publié au moment de la signature.

## Limites actuelles
Pas encore de migration d'upload-intent, API d'upload/complétion, vérification binaire, worker de traitement, interface galerie/3D, secrets R2 ni bucket provisionné. Le composant est un adaptateur de signature testé, pas un service média opérationnel. Ne pas annoncer l'upload ni la lecture média comme disponibles.

## Prochaines étapes obligatoires
1. Persister les intents et transitions `created -> uploaded -> verified -> published` / `rejected`, avec unicité/idempotence et RLS FORCE.
2. Routes serveur d'intent, vérification HEAD/checksum et lecture, avec autorisation client revalidée.
3. Provisionner bucket privé et credentials hors Git, vérifier CORS, politiques IAM minimales, lifecycle et chiffrement.
4. Tests PostgreSQL/IDOR/révocation/replay, tests binaires polyglottes et E2E sur les vrais octets.
5. UI Web/Flutter, puis pilote terrain avant toute revendication de production.


## Tranche 2 — validation binaire et intentions persistantes
- Migration 149: intentions d'upload idempotentes, clés privées immuables, expiration, RLS/FORCE RLS et transitions d'état contrôlées par trigger.
- Inspection serveur locale des signatures JPEG/PNG/WebP/MP4/WebM/GLB/glTF JSON/PDF, limites par type, SHA-256 recalculé et refus des ressources externes glTF.
- Tests locaux des signatures et de la machine d'état; test PostgreSQL pour la migration, l'isolation RLS et les transitions.
- Limite: aucune route HTTP ne crée encore l'intention ou ne lit le vrai objet R2/S3. Ne pas ouvrir le téléversement client tant que cette intégration et le scan de sécurité ne sont pas livrés.
