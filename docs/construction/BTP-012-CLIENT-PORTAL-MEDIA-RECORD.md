# BTP-012 — Portail client et preuves visuelles de chantier

Version: 0.1.0
Statut: spécification enregistrée; implémentation applicative et certification non livrées
Bible: `docs/bibles/TPAY-CONSTRUCTION-BTP-OS-001.md`
Date: 2026-12-05

## Résultat utilisateur attendu

Un client T.Pay invité sur un contrat peut consulter depuis Web et Android l'état réel et publiable de chacun de ses chantiers: avancement validé, planning, journal publié, photos, vidéos, rendus/maquette 3D, documents, demandes et réception. Il ne voit jamais un autre client, les données internes de l'entreprise ni les informations non publiées.

## Périmètre fonctionnel

### Portail client
- Invitation individuelle, acceptation explicite, expiration, révocation immédiate et rattachement Identity Core.
- Tableau de bord multi-projets limité aux contrats attribués au principal.
- Avancement global et par lot avec distinction déclaré / contrôlé / validé.
- Planning de jalons, dates de référence et prévision actualisée, retards et explications publiées.
- Journal terrain après validation et publication par un rôle interne autorisé.
- Galerie photos/vidéos par date, chantier, lot et jalon; avant/après avec provenance et horodatage.
- Viewer 3D isolé pour les formats validés, comparaison visuelle conception/réalisation, annotations non-certifiantes.
- Contrat, avenants, devis, situations, factures et reçus autorisés; statut financier lu de Financial Core.
- Messagerie/demandes, observations, pièces jointes, statut et historique.
- Notifications, accusés de réception de jalon et soumission de réserves.
- Dossier de réception, inspection, réserves, preuves de levée et PV.

### Médias
- Documents/GED et stockage privé existants sont les autorités; aucun bucket public.
- Métadonnées minimales tenant/org/projet/chantier/lot, auteur, dates, type détecté, taille, hash SHA-256 serveur, classification, publication, revue et rétention.
- Upload intent court, limité à un objet, taille/type/hash; contrôle des octets réels, signature binaire, MIME, hash et scan disponible.
- Traitement isolé des miniatures, transcodage vidéo et dérivés; EXIF sensible supprimé des dérivés client.
- Liens de lecture signés à durée courte, sans clé objet ni chemin interne dans les réponses.
- 3D: GLB/glTF pour visualisation lorsque supporté; IFC comme source documentaire seulement tant que le pipeline IFC n'est pas prouvé. Limites de taille, géométrie et textures; aucun script embarqué exécuté.
- Média et rendu 3D sont des supports de visualisation, pas une preuve autonome de quantité, conformité ou avancement.

## Contrat de sécurité

- Identity Core est l'unique source d'identité; Organization Core est l'unique source de tenant/organisation.
- L'autorisation se résout depuis le principal authentifié et l'attribution active client-contrat-projet; un identifiant fourni par le navigateur ne donne jamais accès.
- Autorisation deny-by-default à chaque route, lecture média et génération de lien signé.
- FK composites et RLS FORCE tenant/organisation; filtrage supplémentaire par attribution client et publication explicite.
- Pas d'héritage des permissions internes vers le rôle client.
- Audit append-only des invitations, révocations, publications, lectures sensibles, téléchargements, exports, observations et validations.
- Cache privé partitionné par principal/projet; purge à révocation; pas de CDN public pour les médias privés.
- Protection IDOR, replay, enumeration, upload polyglotte, MIME falsifié, fichier surdimensionné, archive bomb, prompt injection dans documents et XSS de métadonnées.
- Données hors ligne minimisées, chiffrées, expirables et effacées à révocation; aucune validation financière ou contractuelle hors ligne.

## Contrat financier

Le portail n'écrit jamais dans le Ledger. Les montants présentés sont des lectures autorisées de Financial Core ou des snapshots contractuels explicitement versionnés. Toujours distinguer montant contractuel, facture émise, montant reçu/confirmé et solde calculé par Financial Core. Une capture d'écran, une photo de reçu ou un accusé client ne vaut pas règlement.

## Contrat de progression

Chaque événement de progression conserve la source, la version, l'auteur, la date de déclaration, la date serveur, la quantité/unité, le lot/jalon et le statut de revue. Une correction ajoute une nouvelle révision et ne détruit pas la preuve initiale. L'affichage client ne mélange jamais quantité déclarée et quantité validée.

## Permissions minimales

- `btp.client.portal.read`
- `btp.client.progress.read`
- `btp.client.media.read`
- `btp.client.documents.read`
- `btp.client.messages.create`
- `btp.client.milestone.acknowledge`
- `btp.client.acceptance.submit`

Les permissions de gestion sont séparées et limitées aux rôles internes autorisés.

## Matrice d'acceptation requise

| Scénario | Résultat attendu |
|---|---|
| Client A lit son chantier | Autorisé uniquement si attribution active |
| Client A remplace projectId par celui de B | 404/403 sans fuite de métadonnées |
| Client révoqué relit une URL média | Refus après expiration/révocation |
| Invitation expirée ou rejouée | Refus; aucune attribution créée |
| Média avec MIME mensonger ou hash incorrect | Quarantaine/refus |
| Vidéo trop volumineuse ou modèle 3D non supporté | Refus contrôlé, sans épuisement ressources |
| Journal non publié | Invisible côté client |
| Avancement déclaré mais non validé | Libellé distinct, jamais présenté comme validé |
| Reçu photographié mais non confirmé par Financial Core | Aucun statut payé affiché |
| Deux publications concurrentes | Idempotence/version optimiste, aucune duplication |
| Perte réseau pendant upload | Reprise bornée, aucune publication partielle |
| Révocation pendant session active | Nouvelle lecture refusée et cache invalidé |

## Séquence de livraison

1. Inventaire du code courant: Identity, Documents/GED, médias privés, API Construction, progress, notifications et renderer React/Flutter.
2. Matrice de réutilisation et contrat API versionné commun Web/Flutter.
3. Modèle d'attribution client et publication, migration minimale réversible avec RLS/FORCE RLS.
4. Services d'invitation/révocation et routes de lecture scoped.
5. Upload média privé, vérification serveur et traitement asynchrone.
6. UI React et Flutter: tableau de bord, timeline, galerie, documents, demandes et réception.
7. Viewer 3D isolé, borné, accessible et dégradé sur appareils modestes.
8. Tests PostgreSQL, tests adversariaux, tests upload et E2E sur même contrat.
9. Vérification de la cohérence Financial Core, observabilité, coût stockage/transcodage et rétention.
10. Pilote réel avec consentement, client autorisé et preuves terrain.

## Gates de release

- TypeScript/tests unitaires et API contract.
- Migration PostgreSQL complète + tests RLS/IDOR/concurrence/révocation.
- Build React production.
- Android + Flutter analyse/tests/build sur le même SHA.
- Security Fortress, audit dépendances, tests médias et accessibilité.
- Vérification de stockage privé et liens temporaires avec fournisseur réellement provisionné.
- Pilote terrain et audit de partage documentés.

Aucun merge tant que les pipelines PostgreSQL, Android et Flutter ne sont pas verts sur le même SHA final. Aucun statut production-ready sans déploiement et pilote vérifiés.

## Limites au moment de l'enregistrement

Cette livraison met à jour la Bible et formalise le contrat BTP-012. Elle ne prétend pas avoir livré les routes, tables, viewer 3D, uploads, notifications ni interfaces du portail client. La prochaine étape de code doit inventorier les composants réutilisables avant d'ajouter une migration ou un stockage spécifique.
