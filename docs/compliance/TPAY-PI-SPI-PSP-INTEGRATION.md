# PI-SPI, établissements de paiement et mobile money — intégration T.Pay

Date de vérification : 9 décembre 2026. Ce registre n'est ni un contrat opérateur ni un avis juridique.

## Architecture et vocabulaire

T.Pay doit distinguer trois couches :
- Mobile money : Mixx by Yas/T-Money et Moov Money/Flooz.
- Prestataires de services de paiement (PSP) et établissements de paiement (EP), partenaires contractuels possibles selon leur agrément et leur mandat.
- PI-SPI BCEAO : plateforme interopérable de paiement instantané UEMOA et API-Business exposées par les participants homologués. PI-SPI n'est pas un opérateur mobile money et ne constitue pas un agrément détenu par T.Pay.

Le sigle « ISP » n'est pas assez précis. Le besoin est traité ici comme intégration des PSP/EP et de PI-SPI; le terme réglementaire de l'Instruction BCEAO est « établissement de paiement ».

## Écosystème confirmé par les sources publiques

Instruction BCEAO n°001-01-2024 : définit les services de paiement et limite les services fournis par un EP au périmètre de son agrément/enregistrement. Les partenariats entre prestataires sont encadrés et ne peuvent comporter de clause d'exclusivité.

Liste BCEAO des EP agréés au 31 août 2026 :
- INTOUCH Togo — EP.TG.001/2025
- OLLO AFRICA — EP.TG.002/2025
- SEMOA Togo — EP.TG.003/2026

Liste de la Commission Bancaire UMOA, mise à jour au 29 juin 2026 : T-Money est répertorié comme établissement de monnaie électronique EME.TG.026/2025.

Liste des participants PI-SPI publiée au 30 septembre 2026 : au Togo, elle comprend notamment des banques, Mixx Togo, Moov Money et COFINA. Être participant PI-SPI ne prouve pas à lui seul qu'une API-Business donnée est homologuée ni qu'un contrat marchand avec T.Pay existe.

La liste officielle BCEAO des API-Business PI-SPI homologuées, mise à jour au 1er décembre 2026, recense 43 API dans l'UEMOA. Pour le Togo, elle nomme deux participants : BDM et ECOBANK. Ce sont les deux premiers interlocuteurs à solliciter pour l'accès API-Business PI-SPI au Togo. Cette homologation ne signifie pas que T.Pay dispose déjà d'un contrat, d'un accès sandbox, de certificats ou d'identifiants.

## Partenaires à approcher — aucun contrat n'est réputé signé

| Candidat | Statut public vérifié | Dossier à obtenir |
|---|---|---|
| Mixx by Yas / T-Money | EME Togo référencé; parcours marchand publié par Yas | Contrat marchand, API versionnée, sandbox, callbacks, sécurité, frais, remboursements et règlement |
| Moov Money / Flooz | Service mobile money présent au Togo; procédure marchande publique historique | Contrat actuel, spécification API officielle, sandbox, signature callback, frais et règlement |
| INTOUCH Togo | EP agréé EP.TG.001/2025 | Mandat, produits/canaux, contrat, API, preuves de conformité et sous-traitants |
| OLLO AFRICA | EP agréé EP.TG.002/2025; communication publique mentionne PIS/AIS | Contrat, périmètre autorisé, API et statut PI-SPI homologué applicable |
| SEMOA Togo | EP agréé EP.TG.003/2026 | Offre entreprise, contrat, API, sandbox, responsabilités de règlement et statut PI-SPI |
| BDM et ECOBANK Togo | Deux API-Business PI-SPI homologuées au Togo au 1er décembre 2026 | Contrat API-Business entreprise, dossier marchand, accès sandbox, certificats, clés, webhooks et règles de règlement |
| Autres participants PI-SPI au Togo (banques, Mixx, Moov Money, COFINA) | Participants autorisés au public selon la liste du 30 septembre 2026; leur présence ne vaut pas homologation API-Business au 9 novembre | Vérifier l'homologation API-Business exacte et le contrat avant intégration |

Les agréments publics ne remplacent ni le contrat commercial ni l'autorisation contractuelle d'utiliser une API.

## Capacités API-Business PI-SPI annoncées par le portail développeur

- Création d'alias de compte et QR codes pour recevoir des paiements.
- Paiements unitaires et groupés.
- Demandes de paiement adressées au client.
- Suivi des transactions et rapprochement des factures/paiements.
- Notifications temps réel par webhooks sécurisés avec signature et mécanismes de reprise.

L'intégration comporte maintenant deux couches :
- packages/finance/src/pi-spi-business.ts : port métier interne, contrôle tenant/XOF et verrou d'activation contractuelle.
- packages/finance/src/pi-spi-http-transport.ts : client HTTPS API-Business concret, OAuth2 client_credentials, X-API-Key, mTLS optionnel en sandbox et obligatoire en production, création d'alias SHID, paiement unitaire, Request-to-Pay, paiement groupé asynchrone et interrogation de statut.
- verifyPiSpiWebhookSignature : vérification HMAC-SHA256 du corps brut via X-Signature, comparaison en temps constant.
- packages/finance/src/pi-spi-webhook-processor.ts : vérifie la signature, résout organisation/participant depuis les tentatives T.Pay (jamais depuis le payload), revendique durablement l’événement via PostgresProviderReplayStore, puis interroge le participant pour confirmer le statut réel avant mise à jour.

Les URL sandbox et exemples de payload suivent le portail développeur BCEAO public. Les URL de production, certificats, clés, scopes et détails de version doivent venir du participant contractant. Le guide public présente une divergence de libellé entre son tableau (paiements-envoyes) et son exemple curl (/paiements) : le chemin de paiement est configurable via PI_SPI_PAYMENT_SEND_PATH et doit être confirmé dans le schéma OpenAPI exact du compte enrôlé avant toute recette.

## Pièces contractuelles à obtenir pour chaque partenaire

1. Contrat signé et annexes tarifaires.
2. Entité juridique, numéro d'agrément/enregistrement et périmètre des services.
3. Spécification API officielle, version, URLs sandbox et production.
4. Schémas de requêtes/réponses, statuts et transitions.
5. Authentification, signature callbacks, canonicalisation, rotation et révocation des clés.
6. mTLS/certificats, IP allowlist, exigences TLS et gestion des incidents.
7. Identifiants d'événements, idempotence, retries, timeouts et limites.
8. Règlement, compte bénéficiaire, cut-off, frais, taxes, remboursements et réversals.
9. KYC/AML, réclamations, fraude et support opérationnel.
10. Jeux d'essai officiels, procès-verbal de recette et autorisation de mise en production.

## Garde-fous de production

- Secrets dans un coffre/secret manager, jamais dans Git.
- Aucun appel production sans contrat actuel, spécification versionnée et environnement certifié.
- Callbacks vérifiés sur le corps brut, authentifiés, datés, protégés contre le rejeu et rapprochés de l'intention exacte.
- Montants en unités mineures entières XOF; organisation, bénéficiaire, référence et idempotency key doivent correspondre.
- « accepted », « pending » et timeout ne sont jamais un règlement confirmé.
- Seul le Settlement Orchestrator effectue le règlement atomique Financial Core.
- Paiements ambigus mis en quarantaine et rapprochés; aucun crédit optimiste.
- Pilote plafonné par organisation et partenaire, puis activé par approbation humaine.
- T.Pay ne doit pas se présenter comme établissement de paiement sans agrément applicable.

## Registre de routage webhook multi-organisation

La migration 145 ajoute deux tables internes de routage PI-SPI : une identité stable et des clés de résolution versionnées. Aucun identifiant brut du fournisseur n'est stocké. L'identité utilise un HMAC-SHA256 stable de `participantId + transactionId`; chaque version de clé de routage utilise un HMAC distinct. Chaque secret doit faire au moins 32 octets. La réservation de la tentative et l'enregistrement de l'identité et de sa clé doivent appartenir à la même transaction PostgreSQL.

Le registre n'est volontairement pas exposé par RLS tenant : c'est un index de routage transversal strictement interne, protégé autrement. Les deux tables n'accordent aucun accès direct à `PUBLIC` ni au rôle runtime. Trois fonctions `SECURITY DEFINER` à `search_path` fixe réalisent l'enregistrement, la résolution et l'énumération des organisations pour le worker; elles vérifient l'appartenance de `session_user` au groupe non connectable `tpay_pi_spi_route_access`. Une collision d'identité stable entre organisations déclenche une erreur et annule la transaction. Plusieurs versions de clés peuvent être maintenues simultanément pendant une rotation, sans permettre à une même transaction de changer d'organisation.

**Provisionnement obligatoire avant runtime :**
1. Le compte de migration doit pouvoir créer les rôles `tpay_pi_spi_route_owner` et `tpay_pi_spi_route_access`, et disposer du droit de créer des objets dans le schéma `public`. Le rôle owner est `NOLOGIN NOSUPERUSER NOBYPASSRLS`; les fonctions `SECURITY DEFINER` lui appartiennent, jamais au superuser de migration. Il ne reçoit sur `organizations` que le privilège `REFERENCES` nécessaire à la clé étrangère du registre. À défaut, un DBA préprovisionne ces deux rôles, accorde l'appartenance du compte de migration au rôle owner, puis configure les droits de schéma et le privilège `REFERENCES` avant d'exécuter la migration.
2. Le DBA doit accorder ce groupe au rôle de connexion dédié au service PI-SPI, jamais à un rôle utilisateur applicatif général.
3. Le rôle runtime doit rester `NOSUPERUSER NOBYPASSRLS`; il ne reçoit que l'exécution des deux fonctions, pas de lecture directe du registre.
4. Injecter un keyring HMAC versionné dans le gestionnaire de secrets. Conserver les anciennes versions actives jusqu'à expiration/archivage contrôlé de tous les routages qui en dépendent.
5. Exécuter les tests PostgreSQL de migration, collision, résolution et refus d'accès direct avant activation.

Cette migration et ces fonctions ne raccordent pas, à elles seules, le listener mTLS au processus API. Le provisionnement des rôles, des secrets, des certificats et du worker reste une étape opérationnelle distincte.

## Runtime PI-SPI optionnel

Le composition root `apps/api-server/src/pi-spi-webhook-runtime.ts` est maintenant raccordé au démarrage de l'API. Il reste désactivé par défaut. Quand `TPAY_PI_SPI_WEBHOOK_ENABLED=true`, le démarrage échoue si les preuves, certificats, droits SQL ou secrets nécessaires manquent; aucun mode dégradé ne démarre le listener sans authentification.

Variables opérationnelles attendues dans le gestionnaire de secrets et la configuration de déploiement :
- `TPAY_PI_SPI_WEBHOOK_ENABLED=true`, `TPAY_PI_SPI_WEBHOOK_HOST`, `TPAY_PI_SPI_WEBHOOK_PORT`.
- `TPAY_PI_SPI_WEBHOOK_TLS_KEY_FILE`, `TPAY_PI_SPI_WEBHOOK_TLS_CERT_FILE`, `TPAY_PI_SPI_WEBHOOK_TLS_CA_FILE`.
- `PI_SPI_WEBHOOK_SECRET` (minimum 32 octets) et `PI_SPI_WEBHOOK_CERTIFICATE_ALLOWLIST_JSON` (empreinte SHA-256 du certificat client vers l'identifiant du participant).
- `PI_SPI_ROUTE_KEYRING_JSON` et `PI_SPI_ROUTE_CURRENT_KEY_VERSION` (clés HMAC de routage versionnées, minimum 32 octets), plus `PI_SPI_ROUTE_IDENTITY_KEY` (clé HMAC stable d'identité, minimum 32 octets, à conserver lors des rotations).
- `PI_SPI_ENVIRONMENT=production`, `PI_SPI_ACTIVATION_STATE=PRODUCTION`, `PI_SPI_CONTRACT_VERSION`, `PI_SPI_API_BUSINESS_SPEC_SHA256`, `PI_SPI_CONTRACT_EFFECTIVE_AT`, et éventuellement `PI_SPI_CONTRACT_EXPIRES_AT`.
- Les variables de transport sortant déjà définies dans le dossier : `PI_SPI_API_BASE_URL`, `PI_SPI_TOKEN_URL`, `PI_SPI_CLIENT_ID`, `PI_SPI_CLIENT_SECRET`, `PI_SPI_API_KEY`, `PI_SPI_ACCOUNT_NUMBER`, `PI_SPI_PARTICIPANT_ID`, `PI_SPI_CLIENT_CERT_PEM`, `PI_SPI_CLIENT_KEY_PEM`, `PI_SPI_CA_CERT_PEM`, chemins API homologués.
- `PI_SPI_WEBHOOK_CERTIFICATE_ALLOWLIST_JSON` ne peut associer que le participant configuré pour ce premier runtime; un second participant exige une configuration de transport distincte et validée.

Au démarrage, le runtime vérifie que le rôle PostgreSQL n'est ni superuser ni `BYPASSRLS`, qu'il possède les droits strictement nécessaires sur les tentatives, l'inbox et les preuves de callback, et qu'il appartient au groupe `tpay_pi_spi_route_access`. Le worker traite les organisations enregistrées par le registre HMAC et utilise des clients transactionnels isolés; l'arrêt du processus arrête le worker puis ferme les deux listeners et le pool.

Le runtime de code est intégré, mais il n'est pas activé dans cet environnement : aucun certificat participant, secret HMAC/webhook, compte contractuel, clé API ou procès-verbal de recette réel n'a été fourni ici. **Ne pas définir le feature flag en production avant provisionnement et recette sandbox authentifiée.**

### Gate restant : exécution sortante depuis le Financial Core

`PiSpiPaymentExecutionService` existe et exige un `PaymentIntent` déjà approuvé, mais il n'est pas encore exposé par une route HTTP authentifiée dans `apps/api-server/src/main.ts`. Le serveur principal monte actuellement les routes École/Tontine; il ne récupère pas encore un PaymentIntent approuvé depuis le Financial Core, ne résout pas l'alias bénéficiaire depuis un mapping serveur contrôlé et ne transmet pas une commande de paiement à ce service.

En conséquence, le listener webhook et son worker sont maintenant composés dans le runtime, mais **aucun flux de paiement client complet n'est encore activable**. Le registre de routage restera vide tant qu'une réservation d'essai n'est pas créée par le flux sortant autorisé. La prochaine tranche doit relier un endpoint financier authentifié au Financial Core, vérifier les permissions `finance.initiate` / `finance.approve`, charger l'intention depuis la base (jamais depuis le corps client), résoudre les alias côté serveur, réserver l'idempotency key, puis appeler `PiSpiPaymentExecutionService`. Le Ledger reste exclusivement écrit par Financial Core après callback signé et statut fournisseur autoritaire.


## État GitHub de cette brique

La branche ajoute :
- packages/finance/src/pi-spi-business.ts : port PI-SPI avec preuve contractuelle, contrôle d'activation, isolation tenant, XOF, alias, paiement unitaire, demande, bulk et interrogation.
- packages/finance/src/pi-spi-http-transport.ts : transport HTTPS concret, gestion OAuth2, API key, mTLS, alias, paiements, demandes, bulk et statuts.
- packages/finance/src/pi-spi-payment-attempt-store.ts et migrations/143_pi_spi_payment_attempts.sql : persistance des tentatives PI-SPI avec idempotence et RLS par organisation.
- packages/finance/src/pi-spi-payment-execution.ts : raccordement d'une PaymentIntent approuvée au transport PI-SPI; réservation PostgreSQL avant appel réseau; interrogation de statut plutôt que renvoi aveugle après reprise; statut inconnu en cas de timeout. Le module ne poste jamais au Ledger.
- tests/pi-spi-business.test.ts, tests/pi-spi-http-transport.test.ts, tests/pi-spi-payment-attempt-store.test.ts et tests/pi-spi-payment-execution.test.ts : tests des garde-fous et du transport simulé.
- Configuration serveur : PI_SPI_ENVIRONMENT, PI_SPI_API_BASE_URL, PI_SPI_TOKEN_URL, PI_SPI_CLIENT_ID, PI_SPI_CLIENT_SECRET, PI_SPI_API_KEY, PI_SPI_ACCOUNT_NUMBER, PI_SPI_PARTICIPANT_ID, PI_SPI_CLIENT_CERT_PEM, PI_SPI_CLIENT_KEY_PEM, PI_SPI_CA_CERT_PEM, PI_SPI_PAYMENT_SEND_PATH et PI_SPI_PAYMENT_STATUS_PATH_PREFIX. Les secrets doivent être injectés par le gestionnaire de secrets, jamais committés.
- Aucun compte sandbox, credential, certificat, contrat ou résultat de transaction BCEAO réel n'a été fourni dans le dépôt à cette date.
- Le handler webhook HTTP mTLS dédié, la déduplication durable des événements, la transaction atomique de règlement Financial Core, l'intégration au runtime API et la recette sandbox authentifiée restent à finaliser avant de considérer le flux bout en bout.

## Sources

- BCEAO, Instruction n°001-01-2024 : https://www.bceao.int/sites/default/files/inline-files/Instruction-No001-01-2024_relative_aux_services_de_paiement_dans_l-UMOA.pdf
- BCEAO, liste EP agréés au 31 août 2026 : https://downloads.bceao.int/index.php/fr/communique-presse/liste-des-etablissements-de-paiement-agrees-dans-lumoa-au-31-aout-2026
- Commission Bancaire UMOA, établissements assujettis : https://www.cb-umoa.org/fr/etablissements-assujettis-au-controle-de-la-commission-bancaire-de-lumoa
- BCEAO, liste PDF des API-Business PI-SPI homologuées mise à jour au 1er décembre 2026 : https://ns2.bceao.int/sites/default/files/2026-12/liste_des_api-business_pi-spi_homologuees_2%20D%C3%A9c%202026.pdf
- BCEAO, participants PI-SPI autorisés au public au 30 septembre 2026 : https://downloads.bceao.int/index.php/fr/communique-presse/liste-des-participants-autorises-ouvrir-les-services-de-pi-spi-au-public-au-30
- Portail développeur PI-SPI : https://developer.pispi.bceao.int/home
- Yas Togo, accepter les paiements Mixx : https://togocom.zendesk.com/hc/fr/articles/40486059403410-Accepter-les-paiements-Mixx-sur-votre-site-ou-votre-application
- Procédure marchande Flooz publique historique, à revalider auprès de Moov : https://github.com/Tech228/FloozAPI/blob/master/Procedures.md

## Onboarding PI-SPI au Togo — BDM et Ecobank

La liste officielle BCEAO mise à jour au 1er décembre 2026 comporte 43 API-Business homologuées; la rubrique TOGO cite BDM et ECOBANK. T.Pay doit solliciter les deux établissements pour comparer les conditions d'accès à leurs API-Business PI-SPI homologuées, sans confondre celles-ci avec une API bancaire générique ou un produit e-commerce.

Coordonnées publiques Corporate & Investment Banking Ecobank Togo (à solliciter en parallèle de BDM) :
- Email : edc-clientservice-uemoa@ecobank.com
- Adresse : 2365, Boulevard du Mono, Lomé, Togo
- Téléphone : +228 22 21 03 03
- Portail développeur Ecobank (sandbox API bancaire généraliste) : https://apimuat-developer.ecobank.com/documentation

Le portail développeur généraliste présente notamment des APIs de compte, collecte, paiement domestique/interbancaire, notification et prélèvement. Il ne doit pas être assimilé à l'API-Business PI-SPI homologuée. Obtenir du service Corporate une confirmation écrite de l'API PI-SPI concernée, sa version homologuée, le processus d'enrôlement, les certificats et les jeux de tests.

Demande à transmettre :
1. Confirmation que l'API-Business PI-SPI Ecobank Togo homologuée BCEAO est ouverte aux entreprises/éditeurs de logiciels tiers et sous quelles conditions.
2. Contrat d'accès et modèle de partenariat, frais, limites, délais de règlement et responsabilités.
3. Spécification API-Business PI-SPI versionnée, endpoints sandbox/production, schémas exacts et machine d'état.
4. Authentification, certificats, mTLS, signatures, rotation/révocation et procédure d'incident.
5. Webhooks, identifiants d'événements, anti-rejeu, retries, idempotence, rapprochement et réversals.
6. Procédure de recette/homologation marchand et autorisation de mise en production.
