# BTP-014 — Portail client immersif, suivi multimédia et visualisation 3D

Date: 2026-12-06
Statut: incrément de production planifié; aucune galerie binaire ni viewer 3D n'est réputé opérationnel avant les gates décrits ci-dessous.

## Objectif produit

Donner à chaque client un espace Web et Android personnel, comparable aux espaces clients des autres verticales T.Pay, pour suivre les contrats et chantiers qui lui sont explicitement attribués. Le client consulte des informations publiées et datées, peut commenter, transmettre une observation, demander une modification et valider la réception d'une étape. Il ne peut jamais accéder aux dossiers internes ni aux projets d'un autre client.

## Capacités du portail client

- Profil client Identity Core, coordonnées vérifiées, organisation contractante et contrats actifs.
- Tableau de bord des projets attribués, statut, responsable, adresse du chantier, calendrier contractuel et jalons.
- Fiche chantier: lots, étapes, tâches publiées, avancement déclaré/contrôlé/validé, retards motivés et prochaines interventions.
- Journal de chantier publié: date/heure serveur, auteur professionnel, équipe, présence, heure d'arrivée/départ, travaux réalisés, quantités/unité, matériaux, incidents, météo facultative et observations HSE.
- Galerie chronologique photos et vidéos avec légendes, date de capture, date d'envoi, jalon/lot, auteur, révision et statut de revue.
- Comparateur avant/après par jalon; lecture vidéo progressive et miniatures générées par worker isolé.
- Plans PDF et documents contractuels autorisés, versions et historique des publications.
- Viewer 3D GLB/glTF: rotation, zoom, vues prédéfinies, visibilité par lot/étage, annotations et comparaison de maquette. IFC reste téléchargeable comme document source tant que le pipeline de conversion n'est pas certifié.
- Demandes client, questions, observations, demandes de modification, réserves et historique des réponses.
- Notifications in-app des nouvelles publications, changements de planning, réponses et demandes de validation.
- Espace financier en lecture seule: contrat, devis/avenants approuvés, factures émises, paiements confirmés et soldes issus de Financial Core. Le portail ne crée aucune écriture Ledger.

## Publication professionnelle et terrain

- Capture Web/Android avec projet, chantier, lot, tâche, jalon, horodatage serveur et géolocalisation facultative soumise au consentement.
- Enregistrement des heures d'arrivée et de départ avec correction append-only, motif et identité de l'auteur.
- Journal quotidien en brouillon, revue par conducteur de travaux, puis publication explicite au client.
- Progression en trois états distincts: déclarée, contrôlée, validée. Les quantités et pourcentages ne sont jamais promus automatiquement.
- Les corrections créent une nouvelle révision; l'historique publié reste auditable.
- Upload reprenable par parties pour les gros médias, idempotence par intention et checksum, sans publier un objet partiellement transféré.

## Pipeline média obligatoire

1. Créer une intention courte liée au tenant, organisation, projet, chantier, utilisateur et type MIME autorisé.
2. Envoyer directement vers un bucket privé avec URL PUT présignée courte; le client ne choisit ni clé ni bucket.
3. Marquer l'intention comme uploaded seulement après preuve de réception du fournisseur.
4. Lire réellement l'objet depuis le stockage privé; vérifier longueur réelle, signature binaire, MIME, format, SHA-256 serveur et limites.
5. Placer en quarantaine avant toute publication; aucun objet n'est consultable pendant cette phase.
6. Scanner antivirus avec moteur configuré, résultat positif explicite, identifiant du moteur et version/signature conservés.
7. Refuser en cas de scanner absent, erreur, timeout, lecture partielle, verdict inconnu ou infecté.
8. Après contrôle propre, passer à verified par une capacité transactionnelle serveur non accessible au client.
9. Générer miniatures/transcodages dans un worker isolé; supprimer EXIF sensible des dérivés publics au client.
10. Un rôle autorisé publie explicitement le média. Les liens GET sont signés à durée courte seulement après revalidation de l'attribution active et de la publication.
11. Révocation d'accès: les prochaines lectures et signatures sont refusées; les caches privés sont invalidés.

Formats initiaux: JPEG, PNG, WebP, MP4, WebM, GLB v2, glTF JSON sans URI externe, PDF. Les limites par type restent celles de la politique Storage. Pas de SVG actif, HTML, archive, script ou ressource distante dans les maquettes.

## Sécurité et isolation

- Identity Core est l'unique autorité d'identité; tenant/organisation proviennent de la session serveur.
- Attribution client-projet active, contrat valide et publication explicite requis à chaque lecture.
- Vérifier l'autorisation à chaque téléchargement et à chaque émission de lien présigné; ne jamais se fier au projectId fourni par le navigateur.
- RLS + FORCE RLS, clés étrangères composites et contexte transactionnel tenant/organisation.
- Séparer permissions professionnelles et client; deny-by-default.
- Ne jamais exposer clé d'objet, URL fournisseur permanente, bucket, secret, journal interne ou média quarantined.
- Audit append-only des uploads, vérifications, publications, lectures sensibles, téléchargements, observations, validations et révocations.
- Pas de cache partagé/public; cache privé partitionné par identité et projet, invalidé à la révocation.
- Le viewer 3D est sandboxé, sans scripts, sans liens externes, avec limites géométriques/textures, taille, mémoire et durée.
- Le rendu 3D et les photos sont des supports de visualisation, jamais une preuve autonome de conformité ou de paiement.

## Contrat Web / Flutter

Les deux clients utilisent les mêmes routes, états, codes d'erreur et permissions:
- GET /v1/construction/client/portal
- GET /v1/construction/client/projects/:projectId
- POST /v1/construction/client/projects/:projectId/requests
- POST /v1/construction/projects/:projectId/media-upload-intents
- route serveur de complétion/vérification d'upload, à livrer avec scanner réel
- route de lecture média temporaire, après contrôle d'attribution/publication
- API de journal de chantier, de jalons et de validation de réception, avec permissions distinctes

Le contrat doit distinguer explicitement les métadonnées disponibles, les médias en attente, les médias vérifiés, les médias publiés et les médias rejetés. Les UI ne doivent pas présenter un bouton actif si le backend n'est pas configuré.

## Tests d'acceptation

- Client A ne peut lire, signer ou deviner un média du client B (IDOR multi-tenant).
- Révocation pendant une session: toute nouvelle lecture média est refusée.
- Upload tronqué, taille/MIME/signature/hash incorrects: quarantaine ou rejet, jamais verified.
- Antivirus absent, infecté, en erreur ou incomplet: jamais verified ni published.
- Rejeu d'intention ou de callback: pas de seconde publication.
- Deux complétions concurrentes: transition atomique, une seule vérification.
- Client ne peut pas créer une intention au nom d'un autre sujet.
- Journal non publié, média non publié et maquette en quarantaine: invisibles au client.
- Les dérivés vidéo/3D sont limités en taille, temps CPU, mémoire et ressources externes.
- Android et Web affichent les mêmes états; appareils modestes peuvent ouvrir les photos/vidéos sans charger le viewer 3D lourd.
- Financial Core reste l'unique autorité des paiements et soldes.

## Release gates

- TypeScript, tests unitaires et invariants.
- Chaîne complète des migrations et tests PostgreSQL/RLS.
- Tests HTTP d'autorisation, IDOR, révocation, idempotence et concurrence.
- Security Fortress et audit dépendances.
- Build Web production, Android et Flutter sur le même SHA.
- Test avec bucket privé réellement provisionné, scanner antivirus réellement opérationnel et lecture binaire réelle.
- E2E multi-clients avec deux projets séparés, plus pilote terrain documenté.

Aucun merge sans CI/PostgreSQL, Android et Flutter verts sur le même SHA final. Aucun statut production-ready sans stockage privé, scan antivirus positif, liens temporaires, déploiement vérifié et preuve terrain.

## Journal d'implémentation — 2026-12-06

### BTP-015 — Scanner antivirus réseau

- Ajout de `packages/storage/src/clamav-instream-scanner.ts`: adaptateur ClamAV `INSTREAM` sur TCP, transmission en flux avec trames de longueur, limite de réponse, timeout et validation de la taille totale.
- Verdict `clean` uniquement sur réponse ClamAV explicite `OK`; verdict `FOUND` conservé comme infecté; réponse inconnue, connexion coupée, timeout, dépassement de taille ou flux incomplet = erreur fermée.
- Ajout de tests avec faux daemon TCP: verdict propre, détection infectée, taille de flux incorrecte et configuration invalide.
- Cet adaptateur implémente le contrat scanner déjà consommé par `inspectPrivateConstructionObject`; il n'est pas encore raccordé à une route API ni à un daemon ClamAV provisionné. Aucune analyse antivirus réelle n'est donc revendiquée.

### Suite obligatoire avant activation

1. Ajouter la configuration runtime explicite de l'hôte/port ClamAV et un health check fail-closed.
2. Ajouter l'endpoint authentifié de complétion d'upload: lecture du binaire depuis le bucket privé, inspection + ClamAV, transition atomique uploaded -> quarantined -> verified ou rejected.
3. Conserver moteur, version/signature, hash, taille réelle et timestamps dans une preuve d'audit non modifiable.
4. Ajouter endpoint de publication explicite et endpoint de lecture temporaire revalidant l'accès client à chaque demande.
5. Tests PostgreSQL de concurrence, révocation et séparation de clients, puis tests Web/Flutter et bucket R2/S3 réel.


### BTP-015 — Correction du protocole de réponse ClamAV

- La CI #4992 sur le HEAD `f0ab9837587e29668cce11844f95eefab9ee42e0` a exécuté 549 tests: 506 réussis, 2 échecs et 41 ignorés. Les deux échecs concernaient les verdicts `OK` et `FOUND` du faux daemon ClamAV.
- Cause confirmée dans les logs: le parseur conservait le terminateur NUL envoyé par `clamd` et comparait ensuite une chaîne contenant cet octet à ` OK` / ` FOUND`.
- Correctif `043bc3a18d9e991e74c9b7a1b2f6298f5fe89875`: retirer uniquement un terminateur final NUL ou CRLF/LF, refuser les séparateurs internes et tout contenu de réponse après le terminateur, puis interpréter le verdict. Aucun verdict incomplet ou inconnu n'est accepté.
- Ce correctif est une correction de protocole, pas une preuve de scan antivirus réel. Le daemon, la configuration runtime et le raccordement à la route de vérification restent à livrer.

### BTP-015 — seconde analyse CI et correctifs de tests asynchrones

- Sur le HEAD 996c69d479ab20d007dcabf5c6b313d258aad344, Android #2556 est vert, Flutter #1167 est encore en cours et T.Pay CI #4998 échoue sur le test CRLF.
- Le log de CI montre BTP_CLAMAV_CONNECTION_CLOSED pour ce test : le faux serveur envoyait les caractères littéraux \\r\\n, pas les octets CR (13) et LF (10). Le test est corrigé pour transmettre les octets réels.
- Le même run a signalé une activité asynchrone non consommée dans le test de flux incomplet. Le scanner attache désormais immédiatement un observateur de rejet à la promesse de réponse, tout en conservant le rejet observable par le chemin normal qui attend le verdict.
- Commits de correction : 17efb96aceb6857e9186efa14872ef9127c0c82f (terminateur CRLF réel dans le test), puis f1d9fb3cc88a43eba0dd9be4974ebc7fccb3b753 (gestion du rejet asynchrone).
- Ces modifications doivent être confirmées par une nouvelle exécution complète. Elles ne constituent ni une preuve d'antivirus provisionné ni une intégration API/stockage.

### BTP-015 — bail de vérification et preuve PostgreSQL

- Migration 152 ajoute un bail de scan borné (compteur de tentatives, empreinte SHA-256 du jeton, expiration, début de scan) sur chaque intention média.
- La table construction_client_media_scan_audit enregistre les événements de scan par tentative, avec RLS/FORCE RLS tenant-organisation et interdiction UPDATE/DELETE. Aucun octet, secret ou URL signée n'est stocké dans l'audit.
- Une ligne ne peut atteindre verified que si le verdict enregistré est clean, qu'un moteur et une date de fin sont présents, que le bail est libéré et que le contexte transactionnel serveur est posé. Les champs de preuve deviennent immuables à l'état terminal.
- Le test PostgreSQL existant est étendu pour vérifier la transition refusée sans contexte serveur, la transition vérifiée avec verdict clean, la libération du bail et l'immutabilité de l'audit.
- Migration et test établissent des primitives de persistance seulement : la réservation atomique du bail, l'exécution du scanner sur l'objet réel, le traitement de reprise/expiration et la route API restent à raccorder et à tester en concurrence.
