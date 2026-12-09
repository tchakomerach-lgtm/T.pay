# BTP-020 — API de facturation Construction

## Livré dans cette tranche
La tranche ajoute un premier cycle API authentifié de facturation BTP :
- création d'une facture brouillon sur un projet existant ;
- attribution d'un numéro annuel atomique de type `BTP-AAAA-000001` ;
- ajout de lignes à un brouillon, avec quantité en millièmes, prix en XOF mineurs et taxe en points de base ;
- recalcul des totaux côté serveur en arithmétique entière ;
- émission contrôlée après vérification d'un total positif et des dates ;
- verrouillage des lignes après émission ;
- liste des factures pour les utilisateurs autorisés de l'organisation ;
- lecture de facture, lignes, événements et reçus depuis le profil client, après contrôle de l'accès actif au projet.

## Routes
- `POST /v1/construction/projects/:projectId/invoices/create` — permission `btp.invoice.prepare`.
- `POST /v1/construction/invoices/:invoiceId/items` — permission `btp.invoice.prepare`.
- `POST /v1/construction/invoices/:invoiceId/issue` — permission `btp.invoice.approve`.
- `GET /v1/construction/projects/:projectId/invoices` — permission `btp.invoice.read`.
- `GET /v1/construction/client/invoices` — permission `btp.client.portal.read`.
- `GET /v1/construction/client/invoices/:invoiceId` — permission `btp.client.portal.read`.

Les routes client filtrent sur le sujet authentifié et sur un grant projet actif, non révoqué et dans sa période de validité. Les identifiants reçus du navigateur ne remplacent jamais le contrôle SQL.

## Modèle de contrôle
- Chaque mutation s'exécute dans une transaction PostgreSQL avec contexte tenant/organisation.
- Les requêtes de création et mutation passent par la barrière d'idempotence de l'API Gateway.
- Le numéro de facture est attribué par une séquence atomique tenant/organisation/année ; les trous de séquence sont acceptés.
- Les montants ne transitent jamais en virgule flottante.
- Le client ne reçoit que ses propres factures, lignes, événements commerciaux et reçus.
- Les reçus sont liés à une allocation réglée, à sa référence prestataire et au Ledger transaction ID correspondant.
- Une facture émise ne peut pas être supprimée ou réécrite ; les changements financiers doivent passer par un contexte serveur dédié.
- Les lignes d'une facture ne peuvent pas être déplacées vers un autre brouillon pour contourner le verrouillage.
- Le module Construction ne poste aucun mouvement Ledger.

## Limites non négociables
Cette tranche ne déclare pas le paiement T.Pay Profile actif. Le repository Payment Intent existant demande des comptes payeur et bénéficiaire Financial Core ; le dépôt ne fournit pas encore un résolveur de comptes/wallet client Construction prouvé ni une passerelle checkout profil à brancher dans cette route. Ne jamais prendre un `payerAccountId` ou un `payeeAccountId` fourni par le navigateur. La prochaine tranche doit établir la résolution serveur des comptes et la politique de bénéficiaire/encaissement, puis créer l'intention Financial Core avec idempotence.

Aucune route publique ne doit accepter une capture d'écran, une référence client ou un callback navigateur comme preuve de paiement. Le règlement, la mise à jour du solde de facture et le reçu doivent être produits dans le workflow Financial Core atomique après callback fournisseur vérifié, avec montant/devise/organisation/intention concordants.

## Prochaines étapes
1. Tests PostgreSQL réels pour la migration 158, RLS, séquences concurrentes, verrouillage des lignes et immutabilité.
2. Vérifier la distribution effective des permissions `btp.invoice.read`, `btp.invoice.prepare`, `btp.invoice.approve` aux rôles organisationnels.
3. Résolveur serveur wallet/compte client + compte d'encaissement Construction.
4. API de demande de paiement depuis le profil T.Pay, sans accepter d'identifiants de compte du client.
5. Settlement worker Financial Core : callback signé, anti-rejeu, allocation atomique, mise à jour du montant payé, reçu et outbox.
6. Avenants/devis/situations de travaux, échéanciers, relances, avoirs et remboursements compensatoires.
7. Interfaces Web et Flutter et PDF privé généré à partir de snapshots émis.

## Release gate
La PR reste non fusionnée jusqu'à réussite de T.Pay CI, PostgreSQL, Android et Flutter sur le même SHA. Une CI verte ne prouve pas les credentials, contrats opérateurs, compte de collecte, callback live, ni l'exploitation en production.
