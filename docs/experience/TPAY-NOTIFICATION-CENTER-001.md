# T.Pay Notification Center 001 — UI and streaming contract

Status: reusable Experience Web implementation + PostgreSQL inbox backend and authenticated HTTPS/SSE routes.
Depends on XP Foundation 001 and Experience Patterns 001.
This tranche does not claim the server endpoints below already exist.

## 1. Delivered client capability

- `apps/experience-web/src/notification-center.tsx`
  - typed notification model, category and priority;
  - category filtering and unread-only filtering;
  - unread count, mark-one-read and mark-all-read callbacks;
  - explicit refresh, pagination and empty/error states;
  - accessibility live region and keyboard-operable controls;
  - typed SSE stream consumer with bearer-authenticated requests through the existing HTTPS-only TPayApi;
  - Last-Event-ID replay cursor, bounded exponential reconnect delay, cancellation and explicit 401/403 denied state.
- `apps/experience-web/src/style.css`
  - responsive center, mobile filters, unread state, critical priority, dark-token compatibility and reduced motion.

The component is callback-driven: persistence, navigation and server authorization remain owned by the caller. No local click is treated as a confirmed business event.

## 2. Backend API implemented in this tranche

These are proposed routes, not assertions about deployed routes:

| Method | Route | Contract |
|---|---|---|
| GET | `/v1/experience/notifications?limit=30&cursor=<opaque>` | Implemented: tenant/recipient-scoped page, unread count and next cursor |
| GET | `/v1/experience/notifications/stream` | Implemented: authenticated SSE polling, Last-Event-ID replay and heartbeat |
| POST | `/v1/experience/notifications/{id}/read` | Implemented: idempotently mark own notification read |
| POST | `/v1/experience/notifications/read-all` | Implemented: mark current recipient's delivered inbox rows read |
| PATCH | `/v1/experience/notification-preferences` | Not implemented in this tranche |

Every route must:
- derive actor, tenant and organization scope from the authenticated server session; never trust tenant/user IDs from query/body;
- enforce notification ownership and category-level permissions;
- use stable opaque event IDs and server timestamps;
- return bounded page sizes and validate cursors;
- rate-limit reads and writes, audit preference and read-state changes as required;
- avoid leaking sensitive payment, identity, health or customer data in push/email/SMS payloads;
- expose only safe resource references; navigation must re-authorize the target resource;
- use HTTPS and existing gateway authentication/authorization conventions.

### Backend implementation details\n\n- Migration: `153_notification_inbox_replay_rls.sql` (reserved above the Microfinance field-registry migration range 143–150).\n- Repository: `packages/notifications/src/postgres-notification-inbox.ts`.\n- API wiring: `apps/api-server/src/main.ts` and `packages/education/src/education-http.ts`.\n- Route authorization: `packages/api-gateway/src/policy.ts`; permission: `notification.read`.\n- Database trigger writes `notification.created` and `notification.read` events in the same transaction as in-app delivery/read changes.\n- SSE uses database replay polling every 1.5 seconds and 15-second heartbeat comments. It is durable replay, but not yet a low-latency push/fan-out worker.\n\n## 3. SSE event envelope

Supported event types:
- `notification.created`
- `notification.updated`
- `notification.read`
- `notification.deleted`
- `heartbeat`

Envelope fields:
- `id`: stable event identifier;
- `type`: event type;
- `occurredAt`: server-generated ISO timestamp;
- `notification`: full authorized notification projection for create/update;
- `notificationId`: opaque identifier for read/delete where appropriate.

SSE requirements:
- Send `id: <opaque-cursor>`, `event: <type>`, and JSON `data:` lines.
- Reconnect from Last-Event-ID with bounded retention and explicit cursor-expired response semantics (client refreshes snapshot then resumes).
- Heartbeat comments must not contain personal data.
- Authorize each stream and each replayed event against the current actor/tenant scope.
- Multi-instance fan-out must use durable outbox or equivalent; in-memory pub/sub alone is insufficient.
- Delivery is at-least-once; clients deduplicate by event ID and apply events idempotently.
- Stream delivery is not proof of payment settlement or completion of a domain command.

## 4. Domain event production

Domain services publish notification intents only after their own committed transaction/outbox record. Examples:
- Financial Core: settled, failed, reversed or disputed payment status;
- Microfinance: assigned visit, due installment, field sync conflict;
- Tontine: contribution recorded, cycle deadline, governance decision;
- Education: enrollment accepted, schedule changed, result published under access policy;
- Marketplace: order status, availability, delivery estimate changed;
- Security: new device, access change, high-risk authentication event.

No frontend, webhook or notification worker may write Ledger balances or declare a financial operation successful. Financial Core remains the sole ledger writer and source of payment truth.

## 5. Preferences and delivery policy

- In-app is the canonical inbox.
- Push/email/SMS are secondary delivery channels with explicit consent and verified destination.
- Category preferences, urgency, quiet hours, digest and unsubscribe must be supported.
- Critical security/financial notices follow legally approved policy and must not be silently muted where prohibited.
- Store minimal content in external channel payloads; deep links resolve only after authentication and authorization.
- Expiry and retention are category-specific, documented and auditable.

## 6. Client integration

1. Fetch an authorized snapshot through the caller's API adapter.
2. Render `NotificationCenter` with the current list and server-reported state.
3. Connect `useTPayNotificationStream` to the server-provided stream route.
4. Apply events idempotently by event ID and notification ID; refresh the snapshot on cursor expiry or unknown event version.
5. Mark read through the authorized command endpoint; update UI only after server confirmation.
6. On 401/403, stop reconnecting and require session/permission refresh.
7. On offline/reconnect, show stale/offline state; never claim new events were delivered until received.

## 7. Tests required before release

- Unit: filtering, unread count, malformed SSE frame, duplicate event, cursor, reconnect backoff, abort cleanup.
- API: tenant isolation, ownership, read idempotency, pagination, cursor expiry, rate limits.
- PostgreSQL: RLS and outbox durability/replay across restart and multiple instances.
- Security: token expiry, 401/403, cross-tenant replay, sensitive payload redaction.
- UX: keyboard, screen reader, mobile viewport, reduced motion, stale/offline/error states.
- Release gates: TypeScript, unit, PostgreSQL/RLS, security, Web, Android and Flutter on the same final SHA.

## 8. Not delivered in this tranche

- No backend notification tables, outbox worker, push provider or migration.
- No production endpoint is asserted to exist.
- No preferences are persisted by the visual component alone.
- No all-module integration is claimed.
