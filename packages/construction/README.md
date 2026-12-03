# Construction OS runtime boundary

This package contains BTP domain command governance. It is not an HTTP endpoint and does not infer authorization from model output.

- The authenticated server constructs the principal from Identity Core; never accept principal fields from a prompt or request body.
- The AI may propose only allowlisted command kinds and domain payloads.
- The service checks tenant, organization, actor, permission, payload size and forbidden authority fields.
- Low-risk explicit user requests may execute through an injected domain executor.
- Budget revisions and invoice preparation are held for a different authorized approver, fresh MFA and immutable payload-hash confirmation.
- The executor must use domain repositories, tenant/organization scoped queries, optimistic concurrency and the Financial Core APIs. It must never write the Ledger directly.
- A PostgreSQL implementation of ConstructionCommandStore must enforce row locks, unique idempotency keys, approval state transitions and append-only audit in one transaction. The included in-memory tests are contract tests only, not PostgreSQL evidence.

Before enabling an HTTP route, wire a server-side identity resolver, durable PostgreSQL store, domain-specific validators, rate limits, CSRF/origin controls where applicable, request tracing, audit retention and adversarial integration tests.
