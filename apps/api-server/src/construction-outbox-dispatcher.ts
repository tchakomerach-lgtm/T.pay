import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { SchoolRealtimeHub, type SchoolRealtimeEvent } from "../../../packages/education/src/school-realtime.js";

export interface ConstructionOutboxScope {
  readonly tenantId: string;
  readonly organizationId: string;
}

export interface ClaimedOutboxRow {
  id: string;
  tenant_id: string;
  organization_id: string;
  aggregate_type: string;
  aggregate_id: string;
  aggregate_version: number;
  event_type: SchoolRealtimeEvent["type"];
  occurred_at: Date | string;
  payload: Record<string, unknown>;
  lease_token: string;
  attempt_count: number;
}

const EVENT_TYPES = new Set<SchoolRealtimeEvent["type"]>([
  "construction.project.created",
  "construction.project.updated",
  "construction.site.created",
  "construction.site.updated",
  "construction.task.created",
  "construction.task.updated",
  "construction.site_diary.recorded"
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function parseConstructionOutboxScopes(raw: string | undefined): ConstructionOutboxScope[] {
  if (!raw?.trim() || raw.length > 64_000) throw new Error("BTP_OUTBOX_SCOPES_REQUIRED");
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error("BTP_OUTBOX_SCOPES_INVALID_JSON"); }
  if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 500) {
    throw new Error("BTP_OUTBOX_SCOPES_INVALID");
  }
  const seen = new Set<string>();
  return parsed.map((entry) => {
    if (!isRecord(entry) || typeof entry.tenantId !== "string" || typeof entry.organizationId !== "string") {
      throw new Error("BTP_OUTBOX_SCOPE_INVALID");
    }
    const tenantId = entry.tenantId.trim();
    const organizationId = entry.organizationId.trim();
    if (!tenantId || tenantId.length > 128 || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(organizationId)) {
      throw new Error("BTP_OUTBOX_SCOPE_INVALID");
    }
    const key = tenantId + ":" + organizationId;
    if (seen.has(key)) throw new Error("BTP_OUTBOX_SCOPE_DUPLICATE");
    seen.add(key);
    return { tenantId, organizationId };
  });
}

export function mapConstructionOutboxRow(row: ClaimedOutboxRow): SchoolRealtimeEvent {
  if (!EVENT_TYPES.has(row.event_type) || !isRecord(row.payload)) throw new Error("BTP_OUTBOX_EVENT_INVALID");
  const entityId = row.payload.entityId;
  const version = Number(row.aggregate_version);
  if (typeof entityId !== "string" || entityId !== row.aggregate_id || !Number.isSafeInteger(version) || version < 1) {
    throw new Error("BTP_OUTBOX_ENVELOPE_INVALID");
  }
  const occurredAt = row.occurred_at instanceof Date ? row.occurred_at : new Date(row.occurred_at);
  if (!Number.isFinite(occurredAt.getTime())) throw new Error("BTP_OUTBOX_TIMESTAMP_INVALID");
  return {
    id: row.id,
    tenantId: row.tenant_id,
    organizationId: row.organization_id,
    type: row.event_type,
    occurredAt: occurredAt.toISOString(),
    entityId,
    version,
    data: row.payload
  };
}

function retryDelaySeconds(attempt: number): number {
  return Math.min(3600, Math.max(5, 5 * (2 ** Math.max(0, attempt - 1))));
}

function safeErrorCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = String((error as { code: unknown }).code);
    if (/^[A-Z0-9_]{1,80}$/.test(code)) return code;
  }
  if (error instanceof Error && /^[A-Z0-9_]{1,80}$/.test(error.message)) return error.message;
  return "BTP_OUTBOX_DELIVERY_FAILED";
}

/**
 * Polls only explicitly provisioned tenant/organization scopes. The outbox
 * lease, durable realtime append and acknowledgement are performed under the
 * same scope; consumers receive an event only after the durable handoff commits.
 */
export class ConstructionOutboxDispatcher {
  private running = false;
  private loopPromise: Promise<void> | undefined;

  constructor(
    private readonly pool: Pool,
    private readonly hub: SchoolRealtimeHub,
    private readonly scopes: readonly ConstructionOutboxScope[],
    private readonly pollIntervalMs = 1000,
    private readonly batchSize = 25,
    private readonly leaseSeconds = 60
  ) {
    if (!scopes.length || scopes.length > 500) throw new Error("BTP_OUTBOX_SCOPES_INVALID");
    if (!Number.isInteger(pollIntervalMs) || pollIntervalMs < 250 || pollIntervalMs > 30_000) {
      throw new Error("BTP_OUTBOX_POLL_INTERVAL_INVALID");
    }
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) throw new Error("BTP_OUTBOX_BATCH_INVALID");
    if (!Number.isInteger(leaseSeconds) || leaseSeconds < 5 || leaseSeconds > 300) throw new Error("BTP_OUTBOX_LEASE_INVALID");
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loopPromise = this.runLoop();
  }

  async stop(): Promise<void> {
    this.running = false;
    await this.loopPromise;
  }

  async pollOnce(): Promise<number> {
    let delivered = 0;
    for (const scope of this.scopes) {
      let rows: ClaimedOutboxRow[];
      try {
        rows = await this.claim(scope);
      } catch (error) {
        console.error("TPAY_BTP_OUTBOX_SCOPE_CLAIM_FAILED", safeErrorCode(error));
        continue;
      }
      for (const row of rows) {
        try {
          if (row.tenant_id !== scope.tenantId || row.organization_id !== scope.organizationId) {
            throw new Error("BTP_OUTBOX_SCOPE_MISMATCH");
          }
          const event = mapConstructionOutboxRow(row);
          const streamSequence = await this.persistAndAcknowledge(scope, row, event);
          this.hub.publish({ ...event, streamSequence: streamSequence.toString() });
          delivered += 1;
        } catch (error) {
          await this.releaseForRetry(scope, row, error);
        }
      }
    }
    return delivered;
  }

  private async claim(scope: ConstructionOutboxScope): Promise<ClaimedOutboxRow[]> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT set_config('tpay.tenant_id',$1,true), set_config('tpay.organization_id',$2,true)",
        [scope.tenantId, scope.organizationId]
      );
      const result = await client.query<ClaimedOutboxRow>(
        "SELECT * FROM claim_construction_outbox($1,$2)",
        [this.batchSize, this.leaseSeconds]
      );
      await client.query("COMMIT");
      return result.rows;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private async persistAndAcknowledge(
    scope: ConstructionOutboxScope,
    row: ClaimedOutboxRow,
    event: SchoolRealtimeEvent
  ): Promise<bigint> {
    if (event.tenantId !== scope.tenantId || event.organizationId !== scope.organizationId) {
      throw new Error("BTP_OUTBOX_SCOPE_MISMATCH");
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT set_config('tpay.tenant_id',$1,true), set_config('tpay.organization_id',$2,true)",
        [scope.tenantId, scope.organizationId]
      );
      const payload = JSON.stringify(event.data);
      const payloadHash = createHash("sha256").update(payload, "utf8").digest("hex");
      const existing = await client.query<{
        stream_sequence: string;
        event_type: string;
        entity_id: string;
        version: string;
        payload_hash: string;
      }>(
        `SELECT stream_sequence::text,event_type,entity_id,version::text,payload_hash
           FROM education_realtime_events
          WHERE tenant_id=$1 AND organization_id=$2 AND id=$3
          FOR UPDATE`,
        [event.tenantId, event.organizationId, event.id]
      );
      let sequence: bigint;
      if (existing.rows[0]) {
        const current = existing.rows[0];
        if (
          current.event_type !== event.type ||
          current.entity_id !== event.entityId ||
          Number(current.version) !== event.version ||
          current.payload_hash !== payloadHash
        ) throw new Error("BTP_OUTBOX_EVENT_ID_COLLISION");
        sequence = BigInt(current.stream_sequence);
      } else {
        await client.query(
          `INSERT INTO education_realtime_stream_cursors(tenant_id,organization_id,last_sequence)
           VALUES($1,$2,0) ON CONFLICT(tenant_id,organization_id) DO NOTHING`,
          [event.tenantId, event.organizationId]
        );
        const cursor = await client.query<{ last_sequence: string }>(
          `SELECT last_sequence::text FROM education_realtime_stream_cursors
            WHERE tenant_id=$1 AND organization_id=$2 FOR UPDATE`,
          [event.tenantId, event.organizationId]
        );
        sequence = BigInt(cursor.rows[0]!.last_sequence) + 1n;
        await client.query(
          `INSERT INTO education_realtime_events
           (id,tenant_id,organization_id,stream_sequence,event_type,occurred_at,entity_id,version,data,payload_hash)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)`,
          [
            event.id, event.tenantId, event.organizationId, sequence.toString(),
            event.type, event.occurredAt, event.entityId, event.version, payload, payloadHash
          ]
        );
        await client.query(
          `UPDATE education_realtime_stream_cursors SET last_sequence=$3,updated_at=now()
            WHERE tenant_id=$1 AND organization_id=$2`,
          [event.tenantId, event.organizationId, sequence.toString()]
        );
      }
      const acknowledged = await client.query<{ acknowledged: boolean }>(
        "SELECT acknowledge_construction_outbox($1,$2) AS acknowledged",
        [row.id, row.lease_token]
      );
      if (acknowledged.rows[0]?.acknowledged !== true) throw new Error("BTP_OUTBOX_LEASE_ACK_REJECTED");
      await client.query("COMMIT");
      return sequence;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private async releaseForRetry(scope: ConstructionOutboxScope, row: ClaimedOutboxRow, error: unknown): Promise<void> {
    const client: PoolClient = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT set_config('tpay.tenant_id',$1,true), set_config('tpay.organization_id',$2,true)",
        [scope.tenantId, scope.organizationId]
      );
      await client.query(
        "SELECT fail_construction_outbox($1,$2,$3,$4)",
        [row.id, row.lease_token, retryDelaySeconds(Number(row.attempt_count)), safeErrorCode(error)]
      );
      await client.query("COMMIT");
    } catch {
      await client.query("ROLLBACK").catch(() => undefined);
      // A lost/expired lease is expected when another worker has reclaimed it.
    } finally {
      client.release();
    }
  }

  private async runLoop(): Promise<void> {
    while (this.running) {
      try {
        await this.pollOnce();
      } catch (error) {
        // Never log event payloads, tenant IDs, credentials, or database errors.
        console.error("TPAY_BTP_OUTBOX_POLL_FAILED", safeErrorCode(error));
      }
      if (this.running) await new Promise(resolve => setTimeout(resolve, this.pollIntervalMs));
    }
  }
}

export function createConstructionOutboxDispatcherFromEnv(
  pool: Pool,
  hub: SchoolRealtimeHub,
  source: NodeJS.ProcessEnv = process.env
): ConstructionOutboxDispatcher | null {
  if (source.TPAY_BTP_OUTBOX_ENABLED !== "true") return null;
  const scopes = parseConstructionOutboxScopes(source.TPAY_BTP_OUTBOX_SCOPES);
  const pollMs = Number(source.TPAY_BTP_OUTBOX_POLL_MS ?? "1000");
  return new ConstructionOutboxDispatcher(pool, hub, scopes, pollMs);
}
