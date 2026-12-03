import assert from "node:assert/strict";
import test from "node:test";
import {
  mapConstructionOutboxRow,
  parseConstructionOutboxScopes,
  type ClaimedOutboxRow
} from "../apps/api-server/src/construction-outbox-dispatcher.js";

const tenantId = "tenant-btp-test";
const organizationId = "11111111-1111-4111-8111-111111111111";
const entityId = "22222222-2222-4222-8222-222222222222";

test("BTP outbox scope configuration is strict and rejects duplicate organization scopes", () => {
  assert.deepEqual(
    parseConstructionOutboxScopes(JSON.stringify([{ tenantId, organizationId }])),
    [{ tenantId, organizationId }]
  );
  assert.throws(
    () => parseConstructionOutboxScopes(JSON.stringify([
      { tenantId, organizationId },
      { tenantId, organizationId }
    ])),
    /BTP_OUTBOX_SCOPE_DUPLICATE/
  );
  assert.throws(
    () => parseConstructionOutboxScopes(JSON.stringify([{ tenantId, organizationId: "not-a-uuid" }])),
    /BTP_OUTBOX_SCOPE_INVALID/
  );
  assert.throws(() => parseConstructionOutboxScopes(undefined), /BTP_OUTBOX_SCOPES_REQUIRED/);
});

test("BTP outbox row maps to a tenant-scoped realtime event without changing its envelope", () => {
  const row: ClaimedOutboxRow = {
    id: "33333333-3333-4333-8333-333333333333",
    tenant_id: tenantId,
    organization_id: organizationId,
    aggregate_type: "project",
    aggregate_id: entityId,
    aggregate_version: 2,
    event_type: "construction.project.updated",
    occurred_at: "2026-12-03T20:00:00.000Z",
    payload: { entityId, projectId: entityId, siteId: null, status: "active", version: 2 },
    lease_token: "44444444-4444-4444-8444-444444444444",
    attempt_count: 1
  };
  assert.deepEqual(mapConstructionOutboxRow(row), {
    id: row.id,
    tenantId,
    organizationId,
    type: "construction.project.updated",
    occurredAt: "2026-12-03T20:00:00.000Z",
    entityId,
    version: 2,
    data: row.payload
  });
});

test("BTP outbox mapper rejects mismatched aggregate identity and unsupported events", () => {
  const base: ClaimedOutboxRow = {
    id: "33333333-3333-4333-8333-333333333333",
    tenant_id: tenantId,
    organization_id: organizationId,
    aggregate_type: "project",
    aggregate_id: entityId,
    aggregate_version: 1,
    event_type: "construction.project.created",
    occurred_at: "2026-12-03T20:00:00.000Z",
    payload: { entityId, version: 1 },
    lease_token: "44444444-4444-4444-8444-444444444444",
    attempt_count: 1
  };
  assert.throws(
    () => mapConstructionOutboxRow({ ...base, payload: { entityId: "55555555-5555-4555-8555-555555555555" } }),
    /BTP_OUTBOX_ENVELOPE_INVALID/
  );
  assert.throws(
    () => mapConstructionOutboxRow({ ...base, event_type: "student.changed" }),
    /BTP_OUTBOX_EVENT_INVALID/
  );
});
