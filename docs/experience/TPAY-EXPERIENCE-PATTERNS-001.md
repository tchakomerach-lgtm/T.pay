# T.Pay Experience Patterns 001 — Cross-module UX and conversion contract

Status: PROPOSED IMPLEMENTATION CONTRACT
Scope: T.Pay global shell, personal experiences, organization OS and domain modules
Baseline: `docs/bibles/TPAY-DESIGN-BIBLE-IMPLEMENTATION.md`, `docs/design/TPAY-DESIGN-SYSTEM-001.md`, DB-072 quality gates
Principle: extend the existing T.Pay Design System; do not create a parallel design system.

## 1. Objective

Translate the 15 interaction patterns shown in the supplied e-commerce reference into reusable T.Pay experience capabilities. The source patterns are:
1. add to cart;
2. side cart;
3. free delivery;
4. product color selection;
5. material zoom;
6. automatic video;
7. sticky action button;
8. photo reviews;
9. animated rating stars;
10. actual delivery date;
11. favorite;
12. before/after;
13. back-in-stock alert;
14. automatic gift;
15. multi-pack offer.

These patterns are not copied literally into every module. Their underlying UX jobs are mapped to each domain: reduce friction, preview impact, show trustworthy evidence, make the next action obvious, preserve user intent, and surface a relevant next step.

## 2. Non-negotiable product rules

- Reuse existing semantic tokens, components, navigation and action grammar.
- French remains the default UI language; localize country, currency, date, delivery and terminology without changing domain meaning.
- One-handed mobile operation, responsive Web, Android Flutter parity, low-bandwidth and offline-first behavior.
- Never use fake urgency, fake scarcity, fake ratings, deceptive delivery promises, hidden fees or preselected paid add-ons.
- Never label an operation successful until the authoritative domain service confirms it.
- Money, balance, payment, credit, commissions and subsidies remain in their existing engines. UI patterns cannot bypass Financial Core, risk, authorization or audit.
- User-generated reviews/media require moderation, consent, ownership checks, privacy controls and abuse reporting.
- Animations are informative, optional and reduced-motion aware; no animation is required to understand a state.
- Recommendations, estimates and predicted dates must be labeled as such and carry freshness/source context.
- Every action must expose loading, success, pending, rejected, offline, syncing, stale, conflict and permission-denied states as applicable.

## 3. Reusable experience capabilities

### XP-01 — Contextual primary action (source: add to cart)
A persistent, context-aware primary action for the current object: add to basket, pay installment, enroll, book, submit application, record visit, approve request, save draft or contact provider. Action labels and availability come from server-authorized domain capabilities, not UI assumptions.

### XP-02 — Action drawer / side summary (source: side cart)
A right-side drawer on Web and bottom sheet on mobile that summarizes pending selections, quantities, totals, required documents, dependencies, fees, schedule and next step. It must support edit/remove, save draft, clear, and return-to-context. Financial totals are estimates until confirmed by the authoritative quote/checkout service.

### XP-03 — Benefit and eligibility disclosure (source: free delivery)
Show applicable benefits, waivers, subsidies, free service, delivery thresholds or membership entitlements with eligibility, expiry, conditions and payer clearly stated. No benefit is presented as guaranteed before eligibility is checked.

### XP-04 — Variant and configuration selector (source: product color)
Select legitimate variants: size/color/model, course/session, service tier, account destination, repayment plan, organization role, appointment slot or delivery mode. Changing a variant recalculates dependent data and revalidates eligibility.

### XP-05 — Evidence/detail zoom (source: material zoom)
Provide high-resolution inspection for product images, document pages, identity evidence, maps, charts, transaction receipts, site photos and learning materials. Preserve privacy, redact restricted data and provide accessible alternatives.

### XP-06 — Contextual media preview (source: automatic video)
Use user-initiated or muted, non-disruptive media previews for product demos, lessons, service explainers, property/site progress and organization pages. Autoplay with sound is prohibited. Respect data-saver, reduced-motion, battery and accessibility settings.

### XP-07 — Persistent next action (source: sticky button)
Keep the next valid action reachable on long pages, with safe-area-aware mobile placement. The control must not cover content, consent, totals or security confirmations; it disappears or changes when action is unavailable.

### XP-08 — Evidence-backed feedback (source: photo reviews)
Allow verified, permissioned feedback with optional photos/video/documents. Display verification method, date, moderation state and context. Never imply that all reviews are verified if only some are.

### XP-09 — Explainable quality indicators (source: animated stars)
Use meaningful scores and status summaries for service quality, learning progress, supplier performance, agent reliability or satisfaction. Show sample size, time window, methodology and distribution. Avoid decorative stars where the metric is not a rating. Motion is optional and never changes the numeric result.

### XP-10 — Reliable date and ETA (source: actual delivery date)
Show confirmed, estimated or requested dates as separate states. Include timezone, source, last update, confidence/uncertainty and delay notification. Never convert an estimate into a promise.

### XP-11 — Watchlist / saved items (source: favorite heart)
Save products, organizations, providers, jobs, projects, lessons, documents, routes or transactions to a personal/organization watchlist. Support alert preferences and privacy. Saved does not imply approval, reservation or ownership.

### XP-12 — Progress comparison (source: before/after)
Compare authorized snapshots: construction progress, health/service improvement, learning outcomes, portfolio/project status, document versions or process quality. Show dates, measurement basis and consent. No misleading crop, scale or selective baseline.

### XP-13 — Availability / status alert (source: back in stock)
Subscribe to stock, appointment, class capacity, service availability, credit-review status, route change, document readiness or task dependency alerts. Use opt-in, frequency controls, expiry and unsubscribe. Do not expose private resource availability.

### XP-14 — Contextual entitlement / bonus (source: automatic gift)
Attach eligible bonus services, onboarding help, training, delivery, fee waiver or loyalty reward to a qualifying action. Show conditions and value before confirmation; no hidden paid option, no forced add-on.

### XP-15 — Bundles and plans (source: multi-pack offer)
Offer coherent bundles: product packs, school supplies, course bundles, organization subscriptions, service packages, microfinance products, transport passes or business tools. Show itemized price, discount calculation, eligibility, duration, cancellation and total cost. Never bundle credit or financial products in a way that hides fees or risk.

## 4. Domain adaptation matrix

| T.Pay surface / module | Contextual action and drawer | Evidence, variants and comparison | Watchlists, alerts and plans |
|---|---|---|---|
| Personal Experience OS | Quick action center, checkout/intent summary, profile completion | Activity evidence, profile/service previews | Saved services, reminders, personal plans |
| Identity, security and access | Sign in, verify, authorize, recover, review access | Credential/device evidence, permission impact preview | Trusted-device and access-change alerts; no gamified security |
| Wallet and payments | Pay, request, transfer, top-up intent summary | Receipt/detail inspection, payment status timeline | Favorite beneficiaries, scheduled payment alerts; no success before settlement |
| Financial Core | Authorized payment/settlement actions only | Transaction evidence, reconciliation and before/after ledger views | Exception alerts, scheduled reports; never expose direct ledger mutation |
| Microfinance | Collect/record visit, request review, repayment intent | Field evidence, portfolio history, visit comparison | Customer follow-up, arrears and route alerts, approved product plans |
| Community Tontine | Join group, contribute intent, view cycle and beneficiary queue | Contribution receipts, cycle timeline and governance evidence | Cycle/beneficiary alerts, contribution schedules; payout remains gated |
| Marketplace and commerce | Add to basket, quick checkout, side summary | Variant selection, zoom, demos, verified reviews, comparison | Favorite items, restock alerts, delivery ETA, eligible bundles |
| Organizations / Organization OS | Join, request service, create workspace, approve workflow | Public organization proof, service catalog, document preview | Saved organizations/providers, capacity and subscription alerts |
| Education / School OS | Enroll, pay fees, register attendance, submit work | Course/session variants, lesson previews, progress comparisons | Saved courses, class capacity, exam/results alerts, learning bundles |
| Opportunity / recruitment | Apply, save, book interview, submit portfolio | Employer evidence, role variants, work samples, application timeline | Saved jobs, deadline/status alerts, training bundles |
| Social / community | Follow, join, RSVP, support, report | Media preview, verified community feedback, event recap | Saved posts/events, moderation and event alerts, transparent membership perks |
| Projects / tasks / construction | Assign, approve, report progress, attach evidence | Photo/video progress, plan variants, before/after, milestones | Watch projects/tasks, material and delay alerts, service packages |
| Procurement / stock | Add purchase request, approve basket, receive goods | SKU/lot variants, evidence zoom, supplier ratings | Reorder alerts, stock thresholds, supplier watchlists, bulk packs |
| Logistics / transport | Book, dispatch, confirm delivery, track | Vehicle/service variants, route and proof-of-delivery media | Saved routes/providers, reliable ETA, capacity alerts, passes/bundles |
| Health / pharmacy / hospital | Request appointment/service, order eligible items, confirm visit | Consent-based records, service variants, document/media inspection | Refill/appointment alerts, care bundles only with clinical governance |
| Investment | Explore, save, request information, submit eligible intent | Risk disclosures, scenario comparison, verified documents | Watchlists, maturity/filing alerts, product grouping with risk transparency |
| AI Core / agents | Preview proposed action, approve, execute authorized tool | Evidence/source cards, confidence, before/after simulation | Saved prompts/workflows, task completion alerts, governed agent plans |
| Admin / Super Admin | Review, approve, suspend, investigate | Audit evidence, policy diff, access comparison | Incident alerts, expiring access and compliance reminders |

## 5. Module-specific acceptance examples

### Marketplace
- Basket and side summary show quantities, itemized totals, delivery/service charges, taxes where applicable, discount conditions and final quote expiry.
- Delivery date is explicitly confirmed or estimated.
- Product variant, media, review and restock states are tied to live inventory and seller authorization.
- Bundle savings are computed from the same pricing authority as checkout.

### Wallet / Financial Core
- The sticky action is an intent action, never a shortcut around confirmation or step-up authentication.
- Drawer previews recipient, amount, currency, fees, source/destination, limits and risk checks.
- Payment states distinguish draft, initiated, pending provider, confirmed, settled, failed, reversed and disputed as supported by the authoritative engine.
- Receipt and audit evidence remain retrievable; idempotency prevents duplicate execution.

### Microfinance / Tontine
- Field agents see route, visit, due date and sync status in low-connectivity mode.
- Offline actions remain visibly queued until server reconciliation.
- Customer alerts require lawful purpose, permission and channel consent.
- Credit and payout plans disclose fees, conditions, human approvals and risk; UI never changes ledger balance.

### Education
- Enrollment drawers disclose class, capacity, schedule, fees, required documents and payer.
- Progress comparisons show assessment dates and methodology.
- Result notifications follow publication permissions and privacy rules.

### Organization OS / enterprise
- Every service card exposes eligibility, owner, SLA, availability and the next authorized action.
- Workflow drawers show blockers, approvers, documents and impact.
- Staff presence, performance and HR evidence remain role-restricted.

## 6. Real-time and offline architecture contract

- Domain events are authoritative; UI subscribes to authorized projections, not direct database writes.
- Use event IDs, tenant scope, monotonic stream cursors where required, deduplication, ordering policy, replay and reconnect catch-up.
- Push/SSE/WebSocket transports are delivery channels only, not authorization sources.
- Client acknowledgements distinguish received, displayed and actioned; they do not imply business completion.
- Coalesce high-frequency updates and patch only changed cards/rows.
- Every live surface exposes last-updated time and stale/reconnecting state.
- Offline commands are durable intents with idempotency keys, actor/device binding, expiry and conflict resolution.
- Optimistic UI is permitted only for reversible, non-financial presentation state. Financial, access, credit, payout and other high-impact outcomes remain server-authoritative.
- Notification preferences support category, urgency, quiet hours, channel consent, digest and unsubscribe.

## 7. Design and accessibility requirements

- Reuse current T.Pay tokens and semantic components; do not add an e-commerce-only palette.
- WCAG 2.2 AA, keyboard/focus semantics, screen reader announcements, contrast, reflow and minimum touch target rules remain mandatory.
- Mobile action drawers become bottom sheets with safe-area handling.
- Reduced motion and data-saver settings suppress non-essential media and animation.
- All meaningful statuses use icon + text + semantic state, not color alone.
- Avoid sticky overlays that hide critical content or confirmations.

## 8. Measurement and observability

Measure by module and cohort, with privacy-preserving analytics:
- task completion rate;
- time to first valid action;
- abandonment by step and reason;
- quote-to-confirmation conversion;
- duplicate command rate;
- failed/retried synchronization;
- notification delivery, open, mute and unsubscribe rates;
- ETA accuracy and delay rate;
- support contacts per workflow;
- accessibility and low-end-device performance.

Do not optimize conversion by hiding cost, increasing notification pressure or weakening consent/security.

## 9. Delivery plan

1. **XP Foundation:** audit existing component inventory; define reusable action drawer, sticky action, status/ETA, watchlist, evidence gallery, comparison, notification preference and bundle primitives.
2. **Commerce pilot:** apply XP-01–XP-15 to Marketplace using real catalog, inventory, pricing, order and delivery contracts.
3. **Finance safety pilot:** apply action preview, receipt, status and alert patterns to Wallet/Payments without changing Financial Core boundaries.
4. **Organization OS:** extend the same primitives to Education, Microfinance, Tontine, Projects, Procurement, Logistics and other verticals.
5. **AI / admin:** add explainable proposals, approval previews, audit evidence and policy alerts.
6. **Migration:** progressively migrate existing screens; do not rewrite all modules in one unreviewable change.

Every phase requires unit/component, API contract, integration, PostgreSQL/RLS, accessibility, responsive, offline/reconnect, security and performance tests appropriate to the surface. Web, Android and Flutter must be verified on the same final SHA before release. No production-complete label from documentation or compilation alone.

## 10. Explicit non-goals

- Do not turn every T.Pay module into a shop.
- Do not force ratings/stars onto financial, identity or sensitive workflows.
- Do not autoplay audio.
- Do not create fake delivery/availability promises or artificial urgency.
- Do not use UI state as proof of payment, identity, consent, approval or settlement.
- Do not create a parallel design system or domain-specific duplicate of an existing shared component.

## 11. Definition of Done

A pattern is accepted only when its domain contract, permissions, states, data source, error/recovery path, analytics, accessibility, responsive behavior, offline/realtime behavior, tests and observability are documented and verified. A design proposal is not evidence of implementation.
