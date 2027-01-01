# T.Pay Notification Center — UI, inbox and domain producers

Status: Web notification center, PostgreSQL inbox, authenticated HTTPS/SSE routes, and an outbox-to-inbox projector are implemented in separate reviewable tranches. No production deployment is claimed.

## 1. Client capability

- `apps/experience-web/src/notification-center.tsx`: typed notification model, category/priority filters, unread-only view, unread count, mark-one/read-all callbacks, refresh, pagination, empty/error states, accessible live region and keyboard controls.
- Authenticated SSE client uses the existing HTTPS-only TPayApi, Last-Event-ID replay cursor, bounded exponential reconnect, cancellation and explicit 401/403 handling.
- Persistence, navigation and server authorization remain owned by the caller. A click or received notification is not a confirmed business transaction.

## 2. Inbox backend

Migration `153_notification_inbox_replay_rls.sql` extends the existing `notification_intents` delivery table and creates `notification_inbox_events`.
The repository is `packages/notifications/src/postgres-notification-inbox.ts`.

Routes:
| Method | Route | Behavior |
|---|---|---|
| GET | `/v1/experience/notifications` | Recipient-scoped page and unread count |
| GET | `/v1/experience/notifications/stream` | Authenticated SSE with durable replay |
| POST | `/v1/experience/notifications/{id}/read` | Idempotent read transition |
| POST | `/v1/experience/notifications/read-all` | Mark current recipient's delivered rows read |
| PATCH | `/v1/experience/notification-preferences` | Not implemented |

Actor and organization scope are derived from the authenticated principal. RLS applies transaction-local `tpay.organization_id` and `tpay.actor_id`. Sensitive notification bodies are redacted from the SSE event payload. The replay endpoint polls PostgreSQL every 1.5 seconds with 15-second heartbeat comments; this is durable replay, not yet a broker-backed push fan-out.

## 3. Producers 003 — reuse the existing domain outbox

Do not create a second event bus. The projector consumes the existing `outbox_events` table, whose delivery lease columns were introduced in migration 004. It projects only an explicit allowlist of business event types into existing `notification_intents`.

Implementation:
- `packages/notifications/src/postgres-notification-outbox-projector.ts`
- `scripts/notification-outbox-worker.ts`
- `migrations/154_notification_outbox_projector.sql`
- `tests/notification-outbox-projector.test.ts`
- `tests/notification-outbox-projector.postgres.test.ts`

Worker behavior:
1. Claim a bounded batch using `FOR UPDATE SKIP LOCKED`, with a lease so another replica can recover abandoned claims.
2. Select only allowlisted event types; unrelated outbox events remain untouched.
3. Validate the notification envelope and recipient UUIDs; cap recipients at 100, title at 180 characters and body at 2,000 characters.
4. Insert one in-app intent per recipient using the existing unique key `(event_id, recipient_user_id, channel, template)`.
5. Set `sent_at` for in-app delivery; migration 153's trigger creates the inbox replay event in the same transaction.
6. Acknowledge the source outbox row only after all recipient intents are inserted or found as duplicates.
7. Record malformed projections in `notification_outbox_failures` without storing raw payloads, then acknowledge the poison event to prevent an infinite retry loop.

The worker is independently deployable:
- `npm run notifications:worker` builds and starts it.
- `npm run notifications:worker:run` runs the compiled worker.
- Configure `TPAY_DATABASE_URL`, `TPAY_DATABASE_SSL=require`, `TPAY_NOTIFICATION_WORKER_ID`, `TPAY_NOTIFICATION_BATCH_SIZE`, and `TPAY_NOTIFICATION_LEASE_MS`.

## 4. Allowlisted domain event contract

Each outbox event payload must contain a `notification` object:
- `recipientUserIds`: authorized recipient UUIDs resolved by the originating domain service;
- `title`: short display title;
- `body`: optional bounded display text;
- `sensitivity`: `generic` or `sensitive`;
- `resourceType` and `resourceId`: optional safe navigation reference.

Supported event types:
- Financial Core: `payment.settled`, `payment.failed`, `payment.reversed`.
- Microfinance: `microfinance.installment.due`, `microfinance.installment.overdue`, `microfinance.visit.completed`.
- Tontine: `tontine.contribution.confirmed`, `tontine.contribution.due`, `tontine.distribution.completed`.
- Education: `education.enrollment.created`, `education.attendance.absent`, `education.result.published`.
- Marketplace: `marketplace.order.created`, `marketplace.order.shipped`, `marketplace.order.delivered`.
- Security: `security.device.enrolled`, `security.permission.changed`.

The allowlist is a projection contract, not permission to emit events from arbitrary controllers. Domain services must resolve recipients from authorized domain relationships inside the originating transaction. External callbacks must first pass their existing signature, replay and Financial Core state-transition gates.

## 5. Security and financial invariants

- The worker creates notification intents only; it does not mutate domain aggregates, payment states, balances or Ledger entries.
- Financial Core remains the sole Ledger writer and payment source of truth.
- Notification recipients are selected by the producer, not accepted from a public notification API request.
- Sensitive bodies are retained only in the protected inbox projection and omitted from replay payloads.
- Resource links are references only; the destination module must re-authorize every read.
- Push, SMS and e-mail require separate consent, verified destinations, provider delivery evidence and retry policy; they are not implemented by this tranche.

## 6. Remaining production work

- Add domain-specific producer calls in each service transaction; the generic projector does not fabricate recipients or infer them from a client request.
- Add notification preferences, quiet hours, consent and verified channel endpoints.
- Add provider adapters for push/SMS/e-mail with provider idempotency and delivery receipts.
- Add dead-letter operator review/replay workflow and retention/expiry policy.
- Replace database polling with a durable multi-instance fan-out/broker only after load testing proves it necessary.
- Add cursor-expiry semantics and snapshot refresh for long-disconnected clients.
- Run PostgreSQL, RLS, Security Fortress, Web, Android and Flutter gates on one final SHA.

## 7. Tests and release policy

Unit tests cover event allowlisting, SKIP LOCKED claims, idempotent projection, malformed envelopes and worker bounds. A live PostgreSQL test covers outbox-to-inbox projection and trigger-generated replay events when `TPAY_DATABASE_URL` is configured. These tests are not a substitute for the full repository CI matrix.

No merge, production deployment or successful CI result is asserted until every required gate passes on the same final commit SHA.
