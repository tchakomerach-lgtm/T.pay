import { createHash, randomUUID } from "node:crypto";
import { PostgresMicrofinanceRealtimeStore } from "./realtime-store.js";

export interface FieldDeviceQueryResult { rows: Record<string, unknown>[]; rowCount: number | null }
export interface FieldDeviceTransaction {
  query(sql: string, values?: unknown[]): Promise<FieldDeviceQueryResult>;
}
export interface FieldDeviceDatabase {
  transaction<T>(work: (tx: FieldDeviceTransaction) => Promise<T>): Promise<T>;
}
export interface ApproveFieldDeviceInput {
  organizationId: string; actorId: string; agentId: string; deviceId: string;
  requestedBy: string; deviceKeyThumbprint: string; correlationId: string;
}
export interface RevokeFieldDeviceInput {
  organizationId: string; actorId: string; agentId: string; deviceId: string;
  reason: string; correlationId: string;
}
export interface FieldDeviceHeartbeatInput {
  organizationId: string; actorId: string; agentId: string; deviceId: string;
  sequence: number; correlationId: string;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const THUMBPRINT = /^[0-9a-f]{64}$/;
const requiredUuid = (v: string, field: string) => { if (!UUID.test(v)) throw new Error("FIELD_DEVICE_INVALID_" + field.toUpperCase()); };
const digest = (v: string) => createHash("sha256").update(v).digest("hex");

/**
 * Server-only lifecycle commands. Callers must derive actorId and deviceId
 * from authenticated session/device attestation, never from untrusted JSON.
 * The database adapter must provide a real PostgreSQL transaction.
 */
export class FieldDeviceLifecycleService {
  private readonly realtime: PostgresMicrofinanceRealtimeStore;
  constructor(private readonly db: FieldDeviceDatabase) {
    this.realtime = new PostgresMicrofinanceRealtimeStore(db as unknown as import("./realtime-store.js").MicrofinanceRealtimeDatabase);
  }

  async approveBinding(input: ApproveFieldDeviceInput): Promise<Record<string, unknown>> {
    for (const [field, value] of Object.entries({
      organization_id: input.organizationId, actor_id: input.actorId,
      agent_id: input.agentId, device_id: input.deviceId,
      requested_by: input.requestedBy, correlation_id: input.correlationId,
    })) requiredUuid(value, field);
    if (input.actorId === input.requestedBy) throw new Error("FIELD_DEVICE_MAKER_CHECKER_REQUIRED");
    if (!THUMBPRINT.test(input.deviceKeyThumbprint)) throw new Error("FIELD_DEVICE_KEY_THUMBPRINT_INVALID");

    return this.db.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))", [input.organizationId, input.deviceId]);
      const active = await tx.query(
        "SELECT binding_id FROM customer_field_agent_bindings WHERE organization_id=$1 AND device_id=$2 AND active=true FOR UPDATE",
        [input.organizationId, input.deviceId],
      );
      if (active.rows.length) throw new Error("FIELD_DEVICE_ALREADY_BOUND");
      const bindingId = randomUUID();
      const inserted = await tx.query(
        `INSERT INTO customer_field_agent_bindings
          (binding_id, organization_id, actor_id, agent_id, device_id, active, bound_by,
           bound_at, device_key_thumbprint, approved_by, binding_version)
         VALUES ($1,$2,$3,$4,$5,true,$6,now(),$7,$8,1)
         RETURNING binding_id, organization_id, actor_id, agent_id, device_id, active,
           bound_at, approved_by, binding_version`,
        [bindingId, input.organizationId, input.requestedBy, input.agentId, input.deviceId,
          input.requestedBy, input.deviceKeyThumbprint, input.actorId],
      );
      await this.appendAudit(tx, {
        organizationId: input.organizationId, actorId: input.actorId, agentId: input.agentId,
        deviceId: input.deviceId, eventType: "enrollment_approved", correlationId: input.correlationId,
        bindingVersion: 1, metadata: { bindingId, keyThumbprint: input.deviceKeyThumbprint },
      });
      return inserted.rows[0]!;
    });
  }

  async revokeBinding(input: RevokeFieldDeviceInput): Promise<Record<string, unknown>> {
    for (const [field, value] of Object.entries({
      organization_id: input.organizationId, actor_id: input.actorId,
      agent_id: input.agentId, device_id: input.deviceId, correlation_id: input.correlationId,
    })) requiredUuid(value, field);
    if (input.reason.trim().length < 8 || input.reason.length > 500) throw new Error("FIELD_DEVICE_REVOCATION_REASON_INVALID");

    return this.db.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))", [input.organizationId, input.deviceId]);
      const result = await tx.query(
        `UPDATE customer_field_agent_bindings
         SET active=false, revoked_at=now(), revoked_by=$3, revocation_reason=$4,
             binding_version=binding_version+1
         WHERE organization_id=$1 AND device_id=$2 AND agent_id=$5 AND active=true
         RETURNING binding_id, binding_version`,
        [input.organizationId, input.deviceId, input.actorId, input.reason.trim(), input.agentId],
      );
      if (!result.rows.length) throw new Error("FIELD_DEVICE_ACTIVE_BINDING_NOT_FOUND");
      const version = Number(result.rows[0]!.binding_version);
      await this.appendAudit(tx, {
        organizationId: input.organizationId, actorId: input.actorId, agentId: input.agentId,
        deviceId: input.deviceId, eventType: "device_revoked", correlationId: input.correlationId,
        bindingVersion: version, metadata: { bindingId: result.rows[0]!.binding_id, reason: input.reason.trim() },
      });
      await this.realtime.appendInTransaction(tx as unknown as import("./realtime-store.js").MicrofinanceRealtimeTx, {
        organizationId: input.organizationId, eventType: "field.device.revoked",
        aggregateId: input.deviceId, idempotencyKey: "device.revoked." + String(result.rows[0]!.binding_id) + "." + version,
        correlationId: input.correlationId, occurredAt: new Date().toISOString(),
        payload: { bindingId: String(result.rows[0]!.binding_id), agentId: input.agentId, bindingVersion: version },
      });
      return result.rows[0]!;
    });
  }

  async acceptHeartbeat(input: FieldDeviceHeartbeatInput): Promise<{ accepted: boolean; lastSequence: number }> {
    for (const [field, value] of Object.entries({
      organization_id: input.organizationId, actor_id: input.actorId,
      agent_id: input.agentId, device_id: input.deviceId, correlation_id: input.correlationId,
    })) requiredUuid(value, field);
    if (!Number.isSafeInteger(input.sequence) || input.sequence < 1) throw new Error("FIELD_DEVICE_SEQUENCE_INVALID");

    return this.db.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))", [input.organizationId, input.deviceId]);
      const result = await tx.query(
        `UPDATE customer_field_agent_bindings
         SET last_seen_at=now(), last_seen_sequence=$5
         WHERE organization_id=$1 AND actor_id=$2 AND agent_id=$3 AND device_id=$4
           AND active=true AND last_seen_sequence < $5
         RETURNING binding_version, last_seen_sequence`,
        [input.organizationId, input.actorId, input.agentId, input.deviceId, input.sequence],
      );
      if (!result.rows.length) {
        const current = await tx.query(
          "SELECT active, last_seen_sequence FROM customer_field_agent_bindings WHERE organization_id=$1 AND actor_id=$2 AND agent_id=$3 AND device_id=$4",
          [input.organizationId, input.actorId, input.agentId, input.deviceId],
        );
        if (!current.rows.length || current.rows[0]!.active !== true) throw new Error("FIELD_DEVICE_BINDING_REVOKED_OR_MISSING");
        return { accepted: false, lastSequence: Number(current.rows[0]!.last_seen_sequence) };
      }
      await this.appendAudit(tx, {
        organizationId: input.organizationId, actorId: input.actorId, agentId: input.agentId,
        deviceId: input.deviceId, eventType: "heartbeat_accepted", correlationId: input.correlationId,
        bindingVersion: Number(result.rows[0]!.binding_version), metadata: { sequence: input.sequence },
      });
      return { accepted: true, lastSequence: input.sequence };
    });
  }

  private async appendAudit(tx: FieldDeviceTransaction, input: {
    organizationId: string; actorId: string; agentId: string; deviceId: string;
    eventType: "enrollment_approved" | "device_revoked" | "heartbeat_accepted";
    correlationId: string; bindingVersion: number; metadata: Record<string, unknown>;
  }): Promise<void> {
    const previous = await tx.query(
      "SELECT event_hash FROM customer_field_device_audit WHERE organization_id=$1 AND device_id=$2 ORDER BY event_at DESC, id DESC LIMIT 1",
      [input.organizationId, input.deviceId],
    );
    const previousHash = previous.rows[0]?.event_hash;
    const id = randomUUID();
    const eventAt = new Date().toISOString();
    const canonical = JSON.stringify({
      id, ...input, eventAt, previousEventHash: previousHash ?? null,
    });
    const eventHash = digest(canonical);
    await tx.query(
      `INSERT INTO customer_field_device_audit
       (id, organization_id, actor_id, agent_id, device_id, event_type, event_at, correlation_id,
        binding_version, metadata, previous_event_hash, event_hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7::timestamptz,$8,$9,$10::jsonb,$11,$12)`,
      [id, input.organizationId, input.actorId, input.agentId, input.deviceId,
        input.eventType, input.correlationId, input.bindingVersion, JSON.stringify(input.metadata),
        previousHash ?? null, eventHash],
    );
  }
}
