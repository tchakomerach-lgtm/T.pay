import test from "node:test";
import assert from "node:assert/strict";
import { PostgresMicrofinanceRealtimeStore } from "../packages/microfinance/src/postgres-microfinance-realtime-store.js";

const org = "11111111-1111-4111-8111-111111111111";
const entity = "22222222-2222-4222-8222-222222222222";
const eventId = "33333333-3333-4333-8333-333333333333";
const event = (payload: Record<string, unknown> = { status: "completed" }) => ({
  id: eventId, organizationId: org, type: "field.visit.recorded" as const,
  entityId: entity, occurredAt: "2026-12-31T12:00:00.000Z", payload,
});

class FakeClient {
  queries: string[] = [];
  existing: Record<string, unknown>[] = [];
  cursor = "0";
  rows: Record<string, unknown>[] = [];
  async query(sql: string, values: unknown[] = []) {
    this.queries.push(sql.trim());
    if (sql.includes("SELECT stream_sequence::text, payload_hash")) return { rows: this.existing, rowCount: this.existing.length };
    if (sql.includes("SELECT last_sequence::text")) return { rows: [{ last_sequence: this.cursor }], rowCount: 1 };
    if (sql.includes("SELECT min(stream_sequence)")) return { rows: [{ oldest: "4", latest: "6" }], rowCount: 1 };
    if (sql.includes("SELECT id,stream_sequence::text,event_type")) return { rows: this.rows, rowCount: this.rows.length };
    if (sql.includes("UPDATE microfinance_realtime_stream_cursors")) this.cursor = String(values[1]);
    return { rows: [], rowCount: 1 };
  }
}

test("MF realtime append allocates a durable monotonic sequence in a transaction", async () => {
  const client = new FakeClient();
  const store = new PostgresMicrofinanceRealtimeStore(client);
  const sequence = await store.append(event());
  assert.equal(sequence, 1n);
  assert.equal(client.queries[0], "BEGIN");
  assert.equal(client.queries.at(-1), "COMMIT");
  assert.ok(client.queries.some(sql => sql.includes("FOR UPDATE")));
});

test("MF realtime append is idempotent for the same event and payload", async () => {
  const client = new FakeClient();
  const store = new PostgresMicrofinanceRealtimeStore(client);
  const first = await store.append(event());
  client.existing = [{ stream_sequence: "1", payload_hash: (await storeHash(event())) }];
  const replay = await store.append(event());
  assert.equal(first, 1n);
  assert.equal(replay, 1n);
});

test("MF realtime append rejects event-id reuse with a different payload", async () => {
  const client = new FakeClient();
  const store = new PostgresMicrofinanceRealtimeStore(client);
  client.existing = [{ stream_sequence: "1", payload_hash: "0".repeat(64) }];
  await assert.rejects(store.append(event({ status: "disputed" })), /MF_REALTIME_IDEMPOTENCY_CONFLICT/);
});

test("MF realtime replay returns ordered events and preserves sequence cursors", async () => {
  const client = new FakeClient();
  client.rows = [{ id: eventId, stream_sequence: "5", event_type: "field.visit.recorded",
    entity_id: entity, occurred_at: "2026-12-31T12:00:00.000Z", payload: { status: "completed" } }];
  const replay = await new PostgresMicrofinanceRealtimeStore(client).replay(org, 4n, 50);
  assert.equal(replay.state, "OK");
  if (replay.state === "OK") {
    assert.equal(replay.events[0]?.streamSequence, "5");
    assert.equal(replay.events[0]?.organizationId, org);
  }
  assert.equal(client.queries[0], "BEGIN ISOLATION LEVEL REPEATABLE READ");
  assert.equal(client.queries.at(-1), "COMMIT");
});

test("MF realtime replay explicitly requests resync when retained history has expired", async () => {
  const client = new FakeClient();
  const replay = await new PostgresMicrofinanceRealtimeStore(client).replay(org, 1n, 50);
  assert.equal(replay.state, "CURSOR_EXPIRED");
  assert.equal(replay.events.length, 0);
});

test("MF realtime validates cursor, scope, and bounded replay limits", async () => {
  const store = new PostgresMicrofinanceRealtimeStore(new FakeClient());
  await assert.rejects(store.replay("bad", 0n), /MF_REALTIME_ORGANIZATION_ID_INVALID/);
  await assert.rejects(store.replay(org, -1n), /MF_REALTIME_CURSOR_INVALID/);
  await assert.rejects(store.replay(org, 0n, 1001), /MF_REALTIME_LIMIT_INVALID/);
});

async function storeHash(value: ReturnType<typeof event>): Promise<string> {
  const { createHash } = await import("node:crypto");
  return createHash("sha256").update(JSON.stringify({
    type: value.type,
    entityId: value.entityId,
    occurredAt: new Date(value.occurredAt).toISOString(),
    payload: value.payload,
  }), "utf8").digest("hex");
}
