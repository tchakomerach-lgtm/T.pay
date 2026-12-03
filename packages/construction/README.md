# Construction OS runtime boundary

This package contains BTP domain command governance. It is not an HTTP endpoint and does not infer authorization from model output.

- The authenticated server constructs the principal from Identity Core; never accept principal fields from a prompt or request body.
- The AI may propose only allowlisted command kinds and domain payloads.
- The service checks tenant, organization, actor, permission, payload size and forbidden authority fields.
- Low-risk explicit user requests may execute through an injected domain executor.
- Budget revisions and invoice preparation are held for a different authorized approver, fresh MFA and immutable payload-hash confirmation.
- The executor must use domain repositories, tenant/organization scoped queries, optimistic concurrency and the Financial Core APIs. It must never write the Ledger directly.
- `PostgresConstructionCommandStore` is implemented in `src/postgres-command-store.ts`; migration `143_construction_os_core_and_ai_command_governance.sql` persists the scoped command and approval state. It sets tenant/org context transaction-locally, locks the command row, passes the same `PoolClient` to the domain executor, and commits domain writes, execution result, state transition and audit together. The executor must use that transaction handle. Implemented PostgreSQL executors currently support project create/update, task create/update and site-diary draft creation. Budget revision, invoice preparation and purchase requests remain blocked from the natural-language planner until their domain executors and workflows are implemented. The PostgreSQL tests cover database constraints and command replay; concurrency and least-privileged-role evidence must still pass in CI.

The authenticated API routes are wired at `POST /v1/construction/commands` and `POST /v1/construction/commands/:commandId/approve`; Identity Core resolves the `construction` domain actor link. Runtime AI is disabled unless `TPAY_BTP_AI_ENABLED=true`, `OPENAI_API_KEY` and `TPAY_BTP_AI_MODEL` are present. A durable append-only PostgreSQL request ledger reserves before model invocation and enforces 20 requests/minute/actor and 100/minute/organization. The planner receives only a bounded read-only context of projects, sites and tasks from the authenticated organization. Review `docs/construction/BTP-005-API-AI-ENABLEMENT.md` before enabling the flag.


Migration `144_construction_transactional_outbox.sql` adds a tenant/organization-scoped transactional outbox for project, site, task and site-diary events. Domain triggers write the event envelope in the same transaction as the source mutation. Claims use `FOR UPDATE SKIP LOCKED`, expiring lease tokens and bounded retries; acknowledgement requires the exact lease token. Delivery is at-least-once, so consumers must deduplicate by event ID. The outbox is persistence and delivery control only: a deployed publisher, WebSocket/SSE gateway, Web/Flutter subscriptions and offline reconciliation are not yet implemented. See `docs/construction/BTP-006-OUTBOX-REALTIME.md`.
