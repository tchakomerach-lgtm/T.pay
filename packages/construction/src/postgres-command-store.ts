import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type {
  ConstructionCommandApproval,
  ConstructionCommandPlan,
  ConstructionCommandStore
} from "./command-governance.js";

type DbRow = Record<string, unknown>;

function asIso(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) throw new Error("BTP_COMMAND_DB_TIMESTAMP_INVALID");
  return date.toISOString();
}

function mapPlan(row: DbRow): ConstructionCommandPlan {
  const payload = row.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("BTP_COMMAND_DB_PAYLOAD_INVALID");
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    organizationId: String(row.organization_id),
    createdBy: String(row.created_by),
    kind: String(row.command_kind) as ConstructionCommandPlan["kind"],
    risk: String(row.risk) as ConstructionCommandPlan["risk"],
    requiredPermission: String(row.required_permission),
    ...(row.target_id ? { targetId: String(row.target_id) } : {}),
    payload: payload as Readonly<Record<string, unknown>>,
    payloadSha256: String(row.payload_sha256).trim(),
    idempotencyKey: String(row.idempotency_key),
    status: String(row.status) as ConstructionCommandPlan["status"],
    createdAt: asIso(row.created_at),
    expiresAt: asIso(row.expires_at)
  };
}

/**
 * PostgreSQL command store. All operations set transaction-local tenant/org
 * context. executeOnce holds the command row lock while the domain executor
 * uses the same PoolClient, then commits domain writes, result, state and audit
 * together. The executor must not open a second connection for this command.
 */
export class PostgresConstructionCommandStore implements ConstructionCommandStore {
  constructor(private readonly pool: Pool) {}

  private async scoped<T>(tenantId: string, organizationId: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT set_config('tpay.tenant_id',$1,true), set_config('tpay.organization_id',$2,true)",
        [tenantId, organizationId]
      );
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async reserveAiRequest(tenantId: string, organizationId: string, actorId: string, requestId: string): Promise<void> {
    if (!/^[A-Za-z0-9._:-]{16,128}$/.test(requestId)) throw new Error("BTP_AI_REQUEST_ID_INVALID");
    await this.scoped(tenantId, organizationId, async client => {
      const existing = await client.query(
        "SELECT actor_id FROM construction_ai_request_events WHERE tenant_id=$1 AND organization_id=$2 AND request_id=$3",
        [tenantId, organizationId, requestId]
      );
      if (existing.rows[0]) {
        if (String(existing.rows[0].actor_id) !== actorId) throw new Error("BTP_AI_REQUEST_ID_COLLISION");
        throw new Error("BTP_AI_REQUEST_REPLAY");
      }
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))", [
        tenantId + ":" + organizationId, "btp-ai-org-request-rate"
      ]);
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))", [
        tenantId + ":" + organizationId, actorId
      ]);
      const rechecked = await client.query(
        "SELECT actor_id FROM construction_ai_request_events WHERE tenant_id=$1 AND organization_id=$2 AND request_id=$3",
        [tenantId, organizationId, requestId]
      );
      if (rechecked.rows[0]) {
        if (String(rechecked.rows[0].actor_id) !== actorId) throw new Error("BTP_AI_REQUEST_ID_COLLISION");
        throw new Error("BTP_AI_REQUEST_REPLAY");
      }
      const actorRate = await client.query(
        "SELECT count(*)::int AS count FROM construction_ai_request_events WHERE tenant_id=$1 AND organization_id=$2 AND actor_id=$3 AND created_at>now()-interval '1 minute'",
        [tenantId, organizationId, actorId]
      );
      if (Number(actorRate.rows[0]?.count ?? 0) >= 20) throw new Error("BTP_AI_RATE_LIMITED");
      const organizationRate = await client.query(
        "SELECT count(*)::int AS count FROM construction_ai_request_events WHERE tenant_id=$1 AND organization_id=$2 AND created_at>now()-interval '1 minute'",
        [tenantId, organizationId]
      );
      if (Number(organizationRate.rows[0]?.count ?? 0) >= 100) throw new Error("BTP_AI_ORGANIZATION_RATE_LIMITED");
      const eventId = randomUUID();
      await client.query(
        "INSERT INTO construction_ai_request_events (id,tenant_id,organization_id,actor_id,request_id) VALUES ($1,$2,$3,$4,$5)",
        [eventId, tenantId, organizationId, actorId, requestId]
      );
      await client.query(
        "INSERT INTO construction_audit (tenant_id,organization_id,actor_id,entity_type,entity_id,action,reason,correlation_id) VALUES ($1,$2,$3,'ai_request',$4,'btp.ai.request.accepted','natural_language_command',$5)",
        [tenantId, organizationId, actorId, eventId, requestId]
      );
    });
  }

  async createPending(plan: ConstructionCommandPlan): Promise<ConstructionCommandPlan> {
    return this.scoped(plan.tenantId, plan.organizationId, async client => {
      const existing = await client.query(
        "SELECT * FROM construction_ai_commands WHERE tenant_id=$1 AND organization_id=$2 AND idempotency_key=$3 FOR UPDATE",
        [plan.tenantId, plan.organizationId, plan.idempotencyKey]
      );
      if (existing.rows[0]) {
        const existingPlan = mapPlan(existing.rows[0] as DbRow);
        if (existingPlan.payloadSha256 !== plan.payloadSha256 || existingPlan.kind !== plan.kind || existingPlan.createdBy !== plan.createdBy) {
          throw new Error("BTP_AI_IDEMPOTENCY_COLLISION");
        }
        return existingPlan;
      }
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))", [
        plan.tenantId + ":" + plan.organizationId, "btp-ai-org-rate"
      ]);
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))", [
        plan.tenantId + ":" + plan.organizationId, plan.createdBy
      ]);
      const actorRate = await client.query(
        "SELECT count(*)::int AS count FROM construction_ai_commands WHERE tenant_id=$1 AND organization_id=$2 AND created_by=$3 AND created_at>now()-interval '1 minute'",
        [plan.tenantId, plan.organizationId, plan.createdBy]
      );
      if (Number(actorRate.rows[0]?.count ?? 0) >= 20) throw new Error("BTP_AI_RATE_LIMITED");
      const organizationRate = await client.query(
        "SELECT count(*)::int AS count FROM construction_ai_commands WHERE tenant_id=$1 AND organization_id=$2 AND created_at>now()-interval '1 minute'",
        [plan.tenantId, plan.organizationId]
      );
      if (Number(organizationRate.rows[0]?.count ?? 0) >= 100) throw new Error("BTP_AI_ORGANIZATION_RATE_LIMITED");
      const inserted = await client.query(
        "INSERT INTO construction_ai_commands (id,tenant_id,organization_id,created_by,command_kind,risk,required_permission,target_id,payload,payload_sha256,idempotency_key,status,created_at,expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13::timestamptz,$14::timestamptz) ON CONFLICT (tenant_id,organization_id,idempotency_key) DO NOTHING RETURNING id",
        [
          plan.id, plan.tenantId, plan.organizationId, plan.createdBy, plan.kind, plan.risk,
          plan.requiredPermission, plan.targetId ?? null, JSON.stringify(plan.payload),
          plan.payloadSha256, plan.idempotencyKey, plan.status, plan.createdAt, plan.expiresAt
        ]
      );
      if (!inserted.rows[0]) {
        const raced = await client.query(
          "SELECT * FROM construction_ai_commands WHERE tenant_id=$1 AND organization_id=$2 AND idempotency_key=$3 FOR UPDATE",
          [plan.tenantId, plan.organizationId, plan.idempotencyKey]
        );
        if (!raced.rows[0]) throw new Error("BTP_AI_IDEMPOTENCY_LOOKUP_FAILED");
        const racedPlan = mapPlan(raced.rows[0] as DbRow);
        if (racedPlan.payloadSha256 !== plan.payloadSha256 || racedPlan.kind !== plan.kind || racedPlan.createdBy !== plan.createdBy) {
          throw new Error("BTP_AI_IDEMPOTENCY_COLLISION");
        }
        return racedPlan;
      }
      await client.query(
        "INSERT INTO construction_audit (tenant_id,organization_id,actor_id,entity_type,entity_id,action,reason,correlation_id) VALUES ($1,$2,$3,'ai_command',$4,'btp.ai.command.proposed',$5,$6)",
        [plan.tenantId, plan.organizationId, plan.createdBy, plan.id, plan.kind, plan.idempotencyKey]
      );
      return plan;
    });
  }

  async findById(tenantId: string, organizationId: string, commandId: string): Promise<ConstructionCommandPlan | null> {
    return this.scoped(tenantId, organizationId, async client => {
      const result = await client.query(
        "SELECT * FROM construction_ai_commands WHERE tenant_id=$1 AND organization_id=$2 AND id=$3",
        [tenantId, organizationId, commandId]
      );
      return result.rows[0] ? mapPlan(result.rows[0] as DbRow) : null;
    });
  }

  async appendApproval(tenantId: string, organizationId: string, commandId: string, approval: ConstructionCommandApproval): Promise<void> {
    await this.scoped(tenantId, organizationId, async client => {
      await client.query(
        "INSERT INTO construction_ai_command_approvals (id,tenant_id,organization_id,command_id,approver_id,payload_sha256,reason,mfa_verified_at,approved_at) VALUES (gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7::timestamptz,$8::timestamptz) ON CONFLICT (tenant_id,organization_id,command_id,approver_id) DO NOTHING",
        [tenantId, organizationId, commandId, approval.approverId, approval.payloadSha256, approval.reason, approval.mfaVerifiedAt, approval.approvedAt]
      );
    });
  }

  async executeOnce<T>(
    tenantId: string,
    organizationId: string,
    commandId: string,
    payloadSha256: string,
    actorId: string,
    operation: (transaction: unknown) => Promise<T>
  ): Promise<T> {
    return this.scoped(tenantId, organizationId, async client => {
      const locked = await client.query(
        "SELECT * FROM construction_ai_commands WHERE tenant_id=$1 AND organization_id=$2 AND id=$3 FOR UPDATE",
        [tenantId, organizationId, commandId]
      );
      const row = locked.rows[0] as DbRow | undefined;
      if (!row) throw new Error("BTP_AI_COMMAND_NOT_FOUND");
      if (String(row.payload_sha256).trim() !== payloadSha256) throw new Error("BTP_AI_PAYLOAD_CHANGED");
      if (row.status === "executed") {
        const result = row.result_jsonb;
        if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("BTP_AI_EXECUTION_RESULT_MISSING");
        return result as T;
      }
      if (row.status === "pending_approval") {
        const approval = await client.query(
          "SELECT approver_id FROM construction_ai_command_approvals WHERE tenant_id=$1 AND organization_id=$2 AND command_id=$3 AND payload_sha256=$4 ORDER BY approved_at DESC LIMIT 1",
          [tenantId, organizationId, commandId, payloadSha256]
        );
        if (!approval.rows[0] || String(approval.rows[0].approver_id) === String(row.created_by)) {
          throw new Error("BTP_AI_HUMAN_APPROVAL_REQUIRED");
        }
      } else if (row.status !== "ready") {
        throw new Error("BTP_AI_COMMAND_NOT_EXECUTABLE");
      }
      if (new Date(String(row.expires_at)).getTime() <= Date.now()) throw new Error("BTP_AI_APPROVAL_EXPIRED");
      const result = await operation(client);
      await client.query(
        "UPDATE construction_ai_commands SET status='executed',executed_at=now(),result_jsonb=$4::jsonb WHERE tenant_id=$1 AND organization_id=$2 AND id=$3",
        [tenantId, organizationId, commandId, JSON.stringify(result)]
      );
      await client.query(
        "INSERT INTO construction_audit (tenant_id,organization_id,actor_id,entity_type,entity_id,action,reason,correlation_id) VALUES ($1,$2,$3,'ai_command',$4,'btp.ai.command.executed',$5,$6)",
        [tenantId, organizationId, actorId, commandId, String(row.command_kind), String(row.idempotency_key)]
      );
      return result;
    });
  }

}
