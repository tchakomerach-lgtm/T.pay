import assert from "node:assert/strict";
import test from "node:test";
import {
  ConstructionOutboxDispatcher,
  mapConstructionOutboxRow,
  parseConstructionOutboxScopes,
  type ClaimedOutboxRow
} from "../apps/api-server/src/construction-outbox-dispatcher.js";
import { SchoolRealtimeHub } from "../packages/education/src/school-realtime.js";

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


test("BTP outbox dispatcher durably appends and acknowledges before publishing to the scoped hub", async () => {
  const row: ClaimedOutboxRow = {
    id: "33333333-3333-4333-8333-333333333333",
    tenant_id: tenantId,
    organization_id: organizationId,
    aggregate_type: "project",
    aggregate_id: entityId,
    aggregate_version: 1,
    event_type: "construction.project.created",
    occurred_at: "2026-12-03T20:00:00.000Z",
    payload: { entityId, projectId: entityId, siteId: null, status: "draft", version: 1 },
    lease_token: "44444444-4444-4444-8444-444444444444",
    attempt_count: 1
  };
  const calls: string[] = [];
  class FakeClient {
    async query(sql: string) {
      const statement = sql.trim();
      calls.push(statement);
      if (statement.startsWith("SELECT * FROM claim_construction_outbox")) {
        return { rows: [row], rowCount: 1 };
      }
      if (statement.includes("FROM education_realtime_events")) return { rows: [], rowCount: 0 };
      if (statement.includes("SELECT last_sequence::text")) return { rows: [{ last_sequence: "0" }], rowCount: 1 };
      if (statement.includes("acknowledge_construction_outbox")) return { rows: [{ acknowledged: true }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    }
    release() {}
  }
  const pool = { async connect() { return new FakeClient(); } } as never;
  const hub = new SchoolRealtimeHub();
  const received: unknown[] = [];
  hub.subscribe({
    id: "btp-subscriber",
    tenantId,
    organizationId,
    eventTypes: ["construction.project.created"],
    send: message => received.push(message),
    close() {}
  });
  const dispatcher = new ConstructionOutboxDispatcher(pool, hub, [{ tenantId, organizationId }]);
  const delivered = await dispatcher.pollOnce();
  assert.equal(delivered, 1);
  assert.equal(received.length, 1);
  assert.equal((received[0] as { event: { id: string; streamSequence?: string } }).event.id, row.id);
  assert.equal((received[0] as { event: { streamSequence?: string } }).event.streamSequence, "1");
  assert.ok(calls.some(statement => statement.includes("acknowledge_construction_outbox")));
  assert.equal(calls.at(-1), "COMMIT");
});
