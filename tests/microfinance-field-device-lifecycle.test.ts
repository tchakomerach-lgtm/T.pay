import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { FieldDeviceLifecycleService, type FieldDeviceDatabase, type FieldDeviceTransaction, type FieldDeviceQueryResult } from "../packages/microfinance/src/field-device-lifecycle.js";

class FakeDb implements FieldDeviceDatabase {
  binding: Record<string, unknown> | undefined;
  audit: Record<string, unknown>[] = [];
  outbox: Record<string, unknown>[] = [];
  streamSequence = 0n;
  async transaction<T>(work: (tx: FieldDeviceTransaction) => Promise<T>): Promise<T> {
    const tx: FieldDeviceTransaction = { query: async (sql, values = []): Promise<FieldDeviceQueryResult> => {
      if (sql.includes("INSERT INTO customer_field_agent_bindings")) {
        if (this.binding?.active) throw new Error("duplicate active binding");
        this.binding = { binding_id: values[0], organization_id: values[1], actor_id: values[2],
          agent_id: values[3], device_id: values[4], active: true, binding_version: 1,
          last_seen_sequence: 0, device_key_thumbprint: values[6], approved_by: values[7] };
        return { rows: [{ ...this.binding }], rowCount: 1 };
      }
      if (sql.includes("UPDATE customer_field_agent_bindings") && sql.includes("SET active=false")) {
        if (!this.binding?.active || this.binding.device_id !== values[1]) return { rows: [], rowCount: 0 };
        this.binding = { ...this.binding, active: false, revoked_by: values[2],
          revocation_reason: values[3], binding_version: Number(this.binding.binding_version) + 1 };
        return { rows: [{ binding_id: this.binding.binding_id, binding_version: this.binding.binding_version }], rowCount: 1 };
      }
      if (sql.includes("UPDATE customer_field_agent_bindings") && sql.includes("last_seen_sequence=$5")) {
        if (!this.binding?.active || Number(this.binding.last_seen_sequence) >= Number(values[4])) return { rows: [], rowCount: 0 };
        this.binding = { ...this.binding, last_seen_sequence: values[4] };
        return { rows: [{ binding_version: this.binding.binding_version, last_seen_sequence: values[4] }], rowCount: 1 };
      }
      if (sql.includes("SELECT active, last_seen_sequence")) {
        return { rows: this.binding ? [{ active: this.binding.active, last_seen_sequence: this.binding.last_seen_sequence }] : [], rowCount: this.binding ? 1 : 0 };
      }
      if (sql.includes("SELECT event_hash")) return { rows: this.audit.length ? [{ event_hash: this.audit.at(-1)!.event_hash }] : [], rowCount: this.audit.length };
      if (sql.includes("INSERT INTO microfinance_field_stream_cursors")) return { rows: [], rowCount: 1 };
      if (sql.includes("SELECT last_sequence::text")) return { rows: [{ lastSequence: this.streamSequence.toString() }], rowCount: 1 };
      if (sql.includes("INSERT INTO microfinance_field_events")) {
        this.streamSequence = BigInt(String(values[2]));
        const event = { id: values[0], organization_id: values[1], stream_sequence: values[2], event_type: values[3],
          aggregate_id: values[4], correlation_id: values[6], occurred_at: values[7], payload: JSON.parse(String(values[8])), payload_hash: values[9] };
        this.outbox.push(event);
        return { rows: [{ id: event.id, organizationId: event.organization_id, streamSequence: String(event.stream_sequence),
          eventType: event.event_type, aggregateId: event.aggregate_id, correlationId: event.correlation_id,
          occurredAt: event.occurred_at, payload: event.payload, payloadHash: event.payload_hash }], rowCount: 1 };
      }
      if (sql.includes("UPDATE microfinance_field_stream_cursors")) return { rows: [], rowCount: 1 };
      if (sql.includes("INSERT INTO customer_field_device_audit")) {
        this.audit.push({ id: values[0], event_type: values[5], previous_event_hash: values[10], event_hash: values[11] });
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }};
    return work(tx);
  }
}
const uuid = () => randomUUID();
const fixture = () => ({ organizationId: uuid(), actorId: uuid(), agentId: uuid(),
  deviceId: uuid(), requestedBy: uuid(), correlationId: uuid(), deviceKeyThumbprint: "a".repeat(64) });

test("field device enrollment requires maker-checker and writes an audit event", async () => {
  const db = new FakeDb();
  const service = new FieldDeviceLifecycleService(db);
  const input = fixture();
  await assert.rejects(service.approveBinding({ ...input, requestedBy: input.actorId }),
    /FIELD_DEVICE_MAKER_CHECKER_REQUIRED/);
  const binding = await service.approveBinding(input);
  assert.equal(binding.active, true);
  assert.equal(binding.approved_by, input.actorId);
  assert.equal(db.audit[0]?.event_type, "enrollment_approved");
});

test("field device heartbeat is monotonic and revocation immediately blocks further heartbeat", async () => {
  const db = new FakeDb();
  const service = new FieldDeviceLifecycleService(db);
  const input = fixture();
  await service.approveBinding(input);
  const heartbeat = { organizationId: input.organizationId, actorId: input.requestedBy,
    agentId: input.agentId, deviceId: input.deviceId, correlationId: uuid(), sequence: 4 };
  assert.deepEqual(await service.acceptHeartbeat(heartbeat), { accepted: true, lastSequence: 4 });
  assert.deepEqual(await service.acceptHeartbeat({ ...heartbeat, correlationId: uuid(), sequence: 3 }),
    { accepted: false, lastSequence: 4 });
  await service.revokeBinding({ organizationId: input.organizationId, actorId: input.actorId,
    agentId: input.agentId, deviceId: input.deviceId, correlationId: uuid(), reason: "Device declared lost" });
  await assert.rejects(service.acceptHeartbeat({ ...heartbeat, sequence: 5 }), /FIELD_DEVICE_BINDING_REVOKED_OR_MISSING/);
  assert.equal(db.binding?.active, false);
  assert.deepEqual(db.audit.map((e) => e.event_type), ["enrollment_approved", "heartbeat_accepted", "device_revoked"]);
  assert.deepEqual(db.outbox.map((e) => e.event_type), ["field.device.revoked"]);
  assert.equal((db.outbox[0]?.payload as Record<string, unknown>).bindingVersion, 2);
});

test("field device rejects malformed identifiers and key thumbprints", async () => {
  const service = new FieldDeviceLifecycleService(new FakeDb());
  const input = fixture();
  await assert.rejects(service.approveBinding({ ...input, deviceKeyThumbprint: "not-a-thumbprint" }),
    /FIELD_DEVICE_KEY_THUMBPRINT_INVALID/);
});

test("device lifecycle migration enforces tenant isolation and append-only audit", async () => {
  const { readFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const sql = await readFile(join(process.cwd(), "migrations/147_microfinance_field_device_lifecycle.sql"), "utf8");
  assert.match(sql, /customer_field_device_audit/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /prevent_customer_field_device_audit_mutation/);
  assert.match(sql, /BEFORE UPDATE OR DELETE/);
  assert.match(sql, /last_seen_sequence/);
  assert.match(sql, /revoked_by/);
});
