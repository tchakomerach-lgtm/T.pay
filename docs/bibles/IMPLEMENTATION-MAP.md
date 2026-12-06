# T.Pay Bible Implementation Map

Les Bibles générale, Design, Sécurité, AI, Microfinance, Éducation, Investissement, Organisation, Finance et Construction BTP sont implémentées progressivement par domaines, invariants, tests et interfaces.

Ordre: Foundation → Identity/Org → Security → Ledger → Wallet/Payments → Social/Opportunity/Marketplace → Microfinance/Education/Investment → AI Core → Integrations → Observability → Hardening → Production.

Avant chaque nouveau lot: rechercher l'existant, réutiliser les invariants, éviter toute duplication.

Vertical Construction OS / BTP: `docs/bibles/TPAY-CONSTRUCTION-BTP-OS-001.md` (BTP-001 à BTP-011), enregistré par ADR-026. Le type `construction_company` et le catalogue déclaratif sont ajoutés; les capacités BTP restent `planned` jusqu'à leur implémentation et validation réelle.

BTP-015 — pipeline de médias privés : migrations 152/153, service de baux PostgreSQL, worker d'inspection R2/S3 + ClamAV et route de complétion vers quarantaine. L'activation runtime et les preuves réelles restent conditionnées aux tests de concurrence, au bucket privé, au daemon antivirus et aux trois pipelines sur un même SHA. Dossier : `docs/construction/BTP-015-PRIVATE-MEDIA-VERIFICATION-PIPELINE.md`.

BTP-015 publication hardening: migration 155 lie les médias publiés à une intention vérifiée, impose un verdict antivirus clean et place les anciens médias non prouvés en quarantaine. L'API de publication et le streaming avec revalidation d'accès restent à construire.
