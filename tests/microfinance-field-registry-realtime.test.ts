import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { PostgresFieldRegistryRepository, type FieldRegistryDatabase, type FieldRegistryDb, type FieldRegistryQueryResult } from "../packages/microfinance/src/field-registry-repository.js";

class FakeDb implements FieldRegistryDatabase {
  activeBinding = true;
  transactionCalls = 0;
  insideTransaction = false;
  visit: Record<string, unknown> | undefined;
  outbox: Record<string, unknown>[] = [];
  notifications: Array<{ channel: string; payload: string }> = [];
  sequence = 0n;
  async query(): Promise<FieldRegistryQueryResult> { throw new Error("FIELD_REGISTRY_QUERY_OUTSIDE_TRANSACTION"); }
  async transaction<T>(work: (tx: FieldRegistryDb) => Promise<T>): Promise<T> {
    this.transactionCalls++;
    this.insideTransaction = true;
    const tx: FieldRegistryDb = { query: async (sql, values = []): Promise<FieldRegistryQueryResult> => {
      assert.equal(this.insideTransaction, true);
      if (sql.includes("pg_advisory_xact_lock")) return { rows: [], rowCount: 1 };
      if (sql.includes("FROM microfinance_field_events") && sql.includes("idempotency_key=$2")) return { rows: [], rowCount: 0 };
      if (sql.includes("SELECT binding_id FROM customer_field_agent_bindings")) {
        return { rows: this.activeBinding ? [{ binding_id: randomUUID() }] : [], rowCount: this.activeBinding ? 1 : 0 };
      }
      if (sql.includes("SELECT id, idempotency_key, evidence_hash FROM customer_field_visit_events")) {
        return { rows: this.visit ? [{ id: this.visit.id, idempotency_key: this.visit.idempotency_key, evidence_hash: this.visit.evidence_hash }] : [], rowCount: this.visit ? 1 : 0 };
      }
      if (sql.includes("INSERT INTO customer_field_visit_events")) {
        this.visit = { id: values[0], idempotency_key: values[8], evidence_hash: values[13], visit_status: values[6] };
        return { rows: [{ ...this.visit }], rowCount: 1 };
      }
      if (sql.includes("INSERT INTO microfinance_field_stream_cursors")) return { rows: [], rowCount: 1 };
      if (sql.includes("SELECT last_sequence::text")) return { rows: [{ lastSequence: this.sequence.toString() }], rowCount: 1 };
      if (sql.includes("INSERT INTO microfinance_field_events")) {
        this.sequence = BigInt(String(values[2]));
        const event = { id: values[0], organization_id: values[1], stream_sequence: values[2],
          event_type: values[3], aggregate_id: values[4], correlation_id: values[6],
          occurred_at: values[7], payload: JSON.parse(String(values[8])), payload_hash: values[9] };
        this.outbox.push(event);
        return { rows: [{ id: event.id, organizationId: event.organization_id, streamSequence: String(event.stream_sequence),
          eventType: event.event_type, aggregateId: event.aggregate_id, correlationId: event.correlation_id,
          occurredAt: event.occurred_at, payload: event.payload, payloadHash: event.payload_hash }], rowCount: 1 };
      }
      if (sql.includes("UPDATE microfinance_field_stream_cursors")) return { rows: [], rowCount: 1 };
      if (sql.includes("SELECT pg_notify")) {
        this.notifications.push({ channel: String(values[0]), payload: String(values[1]) });
        return { rows: [{ pg_notify: "" }], rowCount: 1 };
      }
      throw new Error("UNEXPECTED_SQL:" + sql);
    }};
    try { return await work(tx); }
    finally { this.insideTransaction = false; }
  }
}
const fixture = () => ({
  organizationId: randomUUID(), customerId: randomUUID(), authorizedAgentId: randomUUID(),
  trustedDeviceId: randomUUID(), correlationId: randomUUID(), idempotencyKey: "visit.offline.0001",
  visitStatus: "completed" as const, eventSequence: 1, eventAt: "2026-12-13T06:00:00.000Z",
  latitude: 6.1319, longitude: 1.2228, accuracyMeters: 8,
});

test("offline visit and realtime outbox append share one transaction", async () => {
  const db = new FakeDb(), repository = new PostgresFieldRegistryRepository(db), input = fixture();
  const result = await repository.recordOfflineVisit(input);
  assert.equal(result.outcome, "accepted");
  assert.equal(db.transactionCalls, 1);
  assert.equal(db.outbox.length, 1);
  assert.equal(db.outbox[0]?.event_type, "field.visit.recorded");
  assert.equal(db.outbox[0]?.aggregate_id, db.visit?.id);
  assert.deepEqual(db.notifications, [{
    channel: "tpay_microfinance_field_events",
    payload: JSON.stringify({ organizationId: input.organizationId, streamSequence: "1" }),
  }]);
});

test("revoked or unbound device cannot sync a field visit", async () => {
  const db = new FakeDb(); db.activeBinding = false;
  const repository = new PostgresFieldRegistryRepository(db);
  await assert.rejects(repository.recordOfflineVisit(fixture()), /FIELD_VISIT_DEVICE_REVOKED_OR_UNBOUND/);
  assert.equal(db.outbox.length, 0);
  assert.equal(db.visit, undefined);
});
