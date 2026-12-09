# BTP-015 — Private media verification pipeline

## Objective

Deliver a server-controlled lifecycle for construction photos, videos, plans and 3D assets. An upload is never client-readable merely because bytes reached object storage. Verification requires an actual private-object read, byte-level format validation, server SHA-256, and a positive ClamAV verdict. Publication remains a separate professional action.

## Implemented in this tranche

- Migration 152 adds bounded scan attempts, hashed lease tokens, lease expiry, scanner evidence and append-only scan audit.
- Migration 153 records the expiry of the latest presigned PUT URL and prevents changing it after the intent leaves `created`.
- `PostgresConstructionMediaLeaseStore` claims work with `FOR UPDATE SKIP LOCKED`, commits the claim before network I/O, and uses a random one-time token whose SHA-256 is stored in PostgreSQL.
- A worker inspects the private object from S3-compatible storage, streams the same bytes through signature/MIME/size/SHA-256 validation and ClamAV INSTREAM, then records a clean or infected verdict against the exact live lease.
- Worker failures release the lease and create a sanitized audit event. The worker backs off after retryable failures.
- `POST /v1/construction/media-upload-intents/:intentId/complete` verifies the authenticated requester, tenant, organization, intent expiry and latest PUT URL expiry, then queues `created -> uploaded`. It does not read a large object inside the client HTTP request. The worker performs the actual private-object read, byte signature/MIME/size/SHA-256 validation and ClamAV scan, then atomically moves `uploaded -> quarantined -> verified` or `uploaded -> quarantined -> rejected`.
- The completion route returns metadata only. It never returns the private object key or a read URL.

## Runtime activation

The scan worker is opt-in and remains disabled unless `TPAY_MEDIA_SCAN_WORKER_ENABLED=true`.

Required when enabled:

- `TPAY_OBJECT_STORAGE_ENDPOINT`
- `TPAY_OBJECT_STORAGE_BUCKET`
- `TPAY_OBJECT_STORAGE_REGION`
- `TPAY_OBJECT_STORAGE_ACCESS_KEY_ID`
- `TPAY_OBJECT_STORAGE_SECRET_ACCESS_KEY`
- `TPAY_CLAMAV_HOST`
- `TPAY_CLAMAV_PORT` (default 3310)
- `TPAY_MEDIA_SCAN_SCOPES`: JSON array of provisioned `{ "tenantId": "...", "organizationId": "..." }` scopes

Optional: `TPAY_MEDIA_SCAN_POLL_INTERVAL_MS` (100–30000; default 1000).

ClamAV must be reachable only over a private, firewall-restricted network. Do not expose the clamd TCP port publicly. Storage credentials and scanner configuration are runtime secrets and must not be committed.

## Security invariants

1. A still-valid PUT URL blocks quarantine. The completion route waits until the most recently issued URL has expired, preventing a later overwrite after inspection.
2. The server reads the object from the private bucket. Client-provided MIME, size or digest values are not accepted as evidence.
3. The worker uses a bounded lease and never holds a database transaction open during object storage or antivirus I/O.
4. Only the exact unexpired lease token can finalize a verdict. Stale workers cannot promote or reject an object after lease expiry/reassignment.
5. Scanner errors are not clean verdicts. They release the lease for a bounded retry and leave the object quarantined.
6. A clean scan transitions to `verified`; an infected verdict transitions to `rejected`. Rejected objects remain private and are never publishable.
7. Verification is not publication. Client media delivery still requires an explicit publication record and fresh project-assignment authorization on every read.
8. No client endpoint receives a private object key, provider credential or presigned GET URL.

## Not yet certified

- PostgreSQL concurrency proof with two real workers and lease-expiry recovery.
- Live R2/S3 integration with a private bucket and overwrite attempt after URL expiry.
- Live clamd integration and controlled clean/infected test fixtures.
- Media publication API and authorized streaming route with revocation checks on every request.
- Web and Flutter gallery, video playback and GLB/glTF viewer.
- Final PostgreSQL, Android and Flutter success on one final SHA after this tranche.

No production deployment or terrain pilot is claimed by this record.
- Migration 154 indexes completed uploads and quarantined retries for the asynchronous worker.
- The worker renews its lease during long-running media inspection; renewal requires the exact token hash and an unexpired current lease. Shutdown interrupts the worker's polling sleep cleanly.


## Publication database gate — migration 155

- `construction_client_media_publications.upload_intent_id` binds every new publication record to its exact tenant, organization and upload intent.
- The database trigger rejects media whose source upload is not `verified`, lacks `verified_at`, or lacks a `clean` antivirus verdict.
- The object key, detected MIME type, byte size and SHA-256 are copied from the verified upload intent. Caller-supplied metadata is not authoritative.
- New media records must start in `pending_review`; publication requires the transaction-local server publication context and an authenticated publisher identity.
- Publication metadata and source identity are immutable after publication. Withdrawal is an explicit terminal transition.
- Existing media rows without a verified upload reference are moved to `quarantined` so legacy metadata cannot continue to appear as client-published media.
- PostgreSQL integration coverage now verifies metadata binding, rejection of unverified uploads, and refusal of publication without server publication context.

This closes the database-level gap between “a media publication row exists” and “the exact private object was byte-verified and scanned clean”.

## Remaining delivery gates

The publication storage invariant is now enforced, but the authenticated publication HTTP workflow and revocation-aware streaming route are still separate work. No client gallery should render a private object until those routes re-check the active project grant and published status for each request.


## BTP-015 tranche 6 — bounded streaming and terminal invalid-media rejection

- Native ReadableStream.tee() was replaced by a two-consumer fan-out with bounded per-consumer queues (four chunks each). The source reader stops pulling while either consumer queue is full; scanner and inspector no longer cause an unbounded tee buffer.
- Deterministic content failures (empty body, unknown signature, media-type mismatch, declared MIME mismatch, invalid declared size, size mismatch/limit, invalid GLB header) are now terminally rejected under the current lease.
- Network/storage/scanner errors remain retryable and continue to release the lease; they never create a clean verdict.
- Migration 156 adds the append-only invalid scan audit event shape. completeInvalid transitions uploaded/quarantined to rejected, clears the lease, persists a stable rejection code, and writes the token hash to audit.
- Unit tests cover a slow antivirus consumer under bounded backpressure and deterministic invalid media rejection.

## BTP-015 tranche 7 — publication and revocation-aware client streaming

- POST /v1/construction/projects/:projectId/media/:intentId/publish requires the dedicated btp.client.media.publish permission and a verified upload with a clean ClamAV verdict. It creates a pending publication and promotes it inside the same transaction using the server-only publication context.
- Publication retries are idempotent when the same upload intent is already published. The database trigger remains the final authority and copies the object key, MIME, size and SHA-256 from the verified upload intent.
- GET /v1/construction/client/media/:mediaId/content re-checks the authenticated client subject, active project grant, non-revoked validity window, published media state and clean verified upload before contacting private storage.
- The media bytes are proxied through the API; neither the object key nor the signed storage URL is returned. Responses are private, no-store, use nosniff, and support a single validated byte range for video seeking.
- A revoked or expired grant returns not-found before the storage fetch. Every new request repeats the authorization query; previously completed downloads cannot be clawed back.
- HTTP and route-policy tests cover publication, private byte streaming and revocation before storage access.

## Identity provisioning correction

The dedicated `btp.client.media.publish` permission is included in both the API identity permission allowlist and the Construction domain allowlist. The organization capability catalog exposes private-media upload/publication as an approval-required capability. This prevents a permission from being valid at the HTTP route layer but silently filtered out during Identity Core resolution. Organization administrators must still provision the grant explicitly; the capability does not auto-grant access.

## Operational limits still requiring external proof

The repository tests exercise injected storage/scanner adapters. They do not prove that production R2 credentials, bucket policy, CORS, lifecycle retention, ClamAV daemon capacity, malware signature updates, network isolation, backups or alerting are provisioned. Run the signed-object integration suite against a dedicated private bucket and a real ClamAV daemon before production enablement. Do not enable the worker on an unprovisioned scope.
