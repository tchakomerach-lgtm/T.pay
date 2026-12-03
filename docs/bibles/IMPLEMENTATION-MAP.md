# T.Pay Bible Implementation Map

Les Bibles générale, Design, Sécurité, AI, Microfinance, Éducation, Investissement, Organisation, Finance et Construction BTP sont implémentées progressivement par domaines, invariants, tests et interfaces.

Ordre: Foundation → Identity/Org → Security → Ledger → Wallet/Payments → Social/Opportunity/Marketplace → Microfinance/Education/Investment → AI Core → Integrations → Observability → Hardening → Production.

Avant chaque nouveau lot: rechercher l'existant, réutiliser les invariants, éviter toute duplication.

Vertical Construction OS / BTP: `docs/bibles/TPAY-CONSTRUCTION-BTP-OS-001.md` (BTP-001 à BTP-011), enregistré par ADR-026. Le type `construction_company` et le catalogue déclaratif sont ajoutés; les capacités BTP restent `planned` jusqu'à leur implémentation et validation réelle.