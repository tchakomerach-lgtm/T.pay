import { createHash } from "node:crypto";

export interface MicrofinanceRealtimeQueryResult {
  rows: Record<string, unknown>[];
  rowCount: number | null;
}
export interface MicrofinanceRealtimeClient {
  query(sql: string, values?: unknown[]): Promise<MicrofinanceRealtimeQueryResult>;
}
export type MicrofinanceRealtimeEventType =
  | "field.visit.recorded"
  | "field.device.enrollment_approved"
  | "field.device.revoked"
  | "field.handover.applied";
export interface MicrofinanceRealtimeEvent {
  id: string;
  organizationId: string;
  type: MicrofinanceRealtimeEventType;
  entityId: string;
  occurredAt: string;
  payload: Record<string, unknown>;
  streamSequence?: string;
}
export type MicrofinanceRealtimeReplay =
  | { state: "OK"; events: MicrofinanceRealtimeEvent[]; oldestSequence: bigint | null; latestSequence: bigint | null }
  | { state: "CURSOR_EXPIRED"; events: []; oldestSequence: bigint | null; latestSequence: bigint | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EVENT_TYPES = new Set<MicrofinanceRealtimeEventType>([
  "field.visit.recorded",
  "field.device.enrollment_approved",
  "field.device.revoked",
  "field.handover.applied",
]);
const hash = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

function validateEvent(event: MicrofinanceRealtimeEvent): void {
  if (!UUID.test(event.id)) throw new Error("MF_REALTIME_EVENT_ID_INVALID");
  if (!UUID.test(event.organizationId)) throw new Error("MF_REALTIME_ORGANIZATION_ID_INVALID");
  if (!UUID.test(event.entityId)) throw new Error("MF_REALTIME_ENTITY_ID_INVALID");
  if (!EVENT_TYPES.has(event.type)) throw new Error("MF_REALTIME_EVENT_TYPE_INVALID");
  if (!Number.isFinite(Date.parse(event.occurredAt))) throw new Error("MF_REALTIME_EVENT_TIME_INVALID");
  if (!event.payload || typeof event.payload !== "object" || Array.isArray(event.payload)) {
    throw new Error("MF_REALTIME_PAYLOAD_INVALID");
  }
  const serialized = JSON.stringify(event.payload);
  if (Buffer.byteLength(serialized, "utf8") > 64 * 1024) throw new Error("MF_REALTIME_PAYLOAD_TOO_LARGE");
}

/**
 * Durable organization-scoped event stream.
 * Call append() after a domain transaction has committed, or appendInTransaction()
 * from the same PostgreSQL transaction as the domain write to obtain atomic outbox
 * semantics. The latter is the required path for production event producers.
 */
export class PostgresMicrofinanceRealtimeStore {
  constructor(private readonly client: MicrofinanceRealtimeClient) {}

  async append(event: MicrofinanceRealtimeEvent): Promise<bigint> {
    await this.client.query("BEGIN");
    try {
      await this.client.query("SELECT set_config('tpay.organization_id',$1,true)", [event.organizationId]);
      const sequence = await this.appendInTransaction(event);
      await this.client.query("COMMIT");
      return sequence;
    } catch (error) {
      await this.client.query("ROLLBACK");
      throw error;
    }
  }

  async appendInTransaction(event: MicrofinanceRealtimeEvent): Promise<bigint> {
    validateEvent(event);
    const payload = JSON.stringify(event.payload);
    const payloadHash = hash(JSON.stringify({
      type: event.type,
      entityId: event.entityId,
      occurredAt: new Date(event.occurredAt).toISOString(),
      payload: event.payload,
    }));
    const existing = await this.client.query(
      `SELECT stream_sequence::text, payload_hash
         FROM microfinance_realtime_events
        WHERE organization_id=$1 AND id=$2
        FOR UPDATE`,
      [event.organizationId, event.id],
    );
    if (existing.rows[0]) {
      if (existing.rows[0].payload_hash !== payloadHash) {
        throw new Error("MF_REALTIME_IDEMPOTENCY_CONFLICT");
      }
      return BigInt(String(existing.rows[0].stream_sequence));
    }

    await this.client.query(
      `INSERT INTO microfinance_realtime_stream_cursors (organization_id,last_sequence)
       VALUES ($1,0) ON CONFLICT (organization_id) DO NOTHING`,
      [event.organizationId],
    );
    const cursor = await this.client.query(
      `SELECT last_sequence::text FROM microfinance_realtime_stream_cursors
        WHERE organization_id=$1 FOR UPDATE`,
      [event.organizationId],
    );
    if (!cursor.rows[0]) throw new Error("MF_REALTIME_CURSOR_NOT_FOUND");
    // Recheck after locking the organization cursor: concurrent retries of the
    // same event ID serialize here and must resolve as idempotent replays.
    const raced = await this.client.query(
      `SELECT stream_sequence::text, payload_hash
         FROM microfinance_realtime_events
        WHERE organization_id=$1 AND id=$2
        FOR UPDATE`,
      [event.organizationId, event.id],
    );
    if (raced.rows[0]) {
      if (raced.rows[0].payload_hash !== payloadHash) throw new Error("MF_REALTIME_IDEMPOTENCY_CONFLICT");
      return BigInt(String(raced.rows[0].stream_sequence));
    }
    const next = BigInt(String(cursor.rows[0].last_sequence)) + 1n;
    await this.client.query(
      `INSERT INTO microfinance_realtime_events
        (id,organization_id,stream_sequence,event_type,entity_id,occurred_at,payload,payload_hash)
       VALUES ($1,$2,$3,$4,$5,$6::timestamptz,$7::jsonb,$8)`,
      [event.id,event.organizationId,next.toString(),event.type,event.entityId,
        new Date(event.occurredAt).toISOString(),payload,payloadHash],
    );
    await this.client.query(
      `UPDATE microfinance_realtime_stream_cursors
          SET last_sequence=$2,updated_at=now()
        WHERE organization_id=$1`,
      [event.organizationId,next.toString()],
    );
    return next;
  }

  async replay(organizationId: string, afterSequence: bigint, limit = 100): Promise<MicrofinanceRealtimeReplay> {
    if (!UUID.test(organizationId)) throw new Error("MF_REALTIME_ORGANIZATION_ID_INVALID");
    if (afterSequence < 0n) throw new Error("MF_REALTIME_CURSOR_INVALID");
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error("MF_REALTIME_LIMIT_INVALID");
    await this.client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    try {
      await this.client.query("SELECT set_config('tpay.organization_id',$1,true)", [organizationId]);
      const bounds = await this.client.query(
        `SELECT min(stream_sequence)::text AS oldest,max(stream_sequence)::text AS latest
           FROM microfinance_realtime_events WHERE organization_id=$1`,
        [organizationId],
      );
      const oldest = bounds.rows[0]?.oldest ? BigInt(String(bounds.rows[0].oldest)) : null;
      const latest = bounds.rows[0]?.latest ? BigInt(String(bounds.rows[0].latest)) : null;
      if (oldest !== null && afterSequence < oldest - 1n) {
        await this.client.query("COMMIT");
        return { state: "CURSOR_EXPIRED", events: [], oldestSequence: oldest, latestSequence: latest };
      }
      const result = await this.client.query(
        `SELECT id,stream_sequence::text,event_type,entity_id,occurred_at,payload
           FROM microfinance_realtime_events
          WHERE organization_id=$1 AND stream_sequence>$2
          ORDER BY stream_sequence ASC LIMIT $3`,
        [organizationId,afterSequence.toString(),limit],
      );
      await this.client.query("COMMIT");
      return {
        state: "OK", oldestSequence: oldest, latestSequence: latest,
        events: result.rows.map(row => ({
          id: String(row.id),
          organizationId,
          type: String(row.event_type) as MicrofinanceRealtimeEventType,
          entityId: String(row.entity_id),
          occurredAt: new Date(String(row.occurred_at)).toISOString(),
          payload: row.payload as Record<string, unknown>,
          streamSequence: String(row.stream_sequence),
        })),
      };
    } catch (error) {
      await this.client.query("ROLLBACK");
      throw error;
    }
  }
}
