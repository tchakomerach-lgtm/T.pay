import { createHash, randomUUID } from "node:crypto";

export interface PiSpiInboxDb {
  query<Row extends Record<string, unknown> = Record<string, unknown>>(
    sql: string, values?: unknown[]
  ): Promise<{ rows: readonly Row[]; rowCount: number | null }>;
}
export interface PiSpiInboxEvent {
  readonly organizationId: string;
  readonly participantId: string;
  readonly eventId: string;
  readonly transactionId: string;
  readonly rawPayload: Uint8Array;
  readonly signatureHeader: string;
  readonly certificateFingerprintSha256: string;
  readonly receivedAt: string;
}
export interface PiSpiInboxLease {
  readonly id: string;
  readonly organizationId: string;
  readonly participantId: string;
  readonly eventId: string;
  readonly transactionId: string;
  readonly rawPayload: Uint8Array;
  readonly signatureHeader: string;
  readonly attempts: number;
  readonly leaseOwner: string;
}
const HEX64 = /^[a-f0-9]{64}$/i;
const IDENTIFIER = /^[A-Za-z0-9._:-]{1,200}$/;
function required(value: string, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(code);
  return value.trim();
}

/** Durable ingress queue. Every operation is tenant-scoped and fenced by a lease owner. */
export class PostgresPiSpiWebhookInbox {
  constructor(private readonly db: PiSpiInboxDb) {}

  async enqueue(input: PiSpiInboxEvent): Promise<{ duplicate: boolean; conflict: boolean }> {
    required(input.organizationId, "PI_SPI_INBOX_ORGANIZATION_REQUIRED");
    required(input.participantId, "PI_SPI_INBOX_PARTICIPANT_REQUIRED");
    if (!IDENTIFIER.test(input.eventId) || !IDENTIFIER.test(input.transactionId)) throw new Error("PI_SPI_INBOX_IDENTIFIER_INVALID");
    if (input.rawPayload.byteLength < 1 || input.rawPayload.byteLength > 1_048_576) throw new Error("PI_SPI_INBOX_PAYLOAD_SIZE_INVALID");
    if (!HEX64.test(input.certificateFingerprintSha256)) throw new Error("PI_SPI_INBOX_CERTIFICATE_FINGERPRINT_INVALID");
    if (!input.signatureHeader || input.signatureHeader.length > 512) throw new Error("PI_SPI_INBOX_SIGNATURE_REQUIRED");
    const payloadHash = createHash("sha256").update(input.rawPayload).digest("hex");
    await this.db.query("BEGIN");
    try {
      await this.db.query("SELECT set_config('tpay.organization_id',$1,true)", [input.organizationId]);
      const inserted = await this.db.query(
        "INSERT INTO pi_spi_webhook_inbox (id,organization_id,participant_id,event_id,transaction_id,payload_sha256,raw_payload,signature_header,certificate_fingerprint_sha256,state,received_at,next_attempt_at) " +
        "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending',$10::timestamptz,$10::timestamptz) " +
        "ON CONFLICT (organization_id,participant_id,event_id) DO NOTHING RETURNING id",
        [randomUUID(), input.organizationId, input.participantId, input.eventId, input.transactionId, payloadHash, Buffer.from(input.rawPayload), input.signatureHeader, input.certificateFingerprintSha256.toUpperCase(), input.receivedAt]
      );
      if (inserted.rowCount === 1) {
        await this.db.query("COMMIT");
        return { duplicate: false, conflict: false };
      }
      const existing = await this.db.query<{ payload_sha256: string; transaction_id: string }>(
        "SELECT payload_sha256,transaction_id FROM pi_spi_webhook_inbox WHERE organization_id=$1 AND participant_id=$2 AND event_id=$3 FOR UPDATE",
        [input.organizationId, input.participantId, input.eventId]
      );
      const row = existing.rows[0];
      if (!row) throw new Error("PI_SPI_INBOX_DEDUPLICATION_STATE_MISSING");
      await this.db.query("COMMIT");
      return { duplicate: true, conflict: row.payload_sha256 !== payloadHash || row.transaction_id !== input.transactionId };
    } catch (error) {
      try { await this.db.query("ROLLBACK"); } catch { /* preserve original error */ }
      throw error;
    }
  }

  /** Claim only one organization at a time; SKIP LOCKED supports horizontally scaled workers. */
  async claim(input: { organizationId: string; workerId: string; now: string; leaseSeconds?: number }): Promise<PiSpiInboxLease | null> {
    required(input.organizationId, "PI_SPI_INBOX_ORGANIZATION_REQUIRED");
    required(input.workerId, "PI_SPI_INBOX_WORKER_REQUIRED");
    const leaseSeconds = input.leaseSeconds ?? 60;
    // A fresh fencing token per claim prevents a stale execution from completing after lease takeover.
    const leaseOwner = input.workerId + ":" + randomUUID();
    if (!Number.isInteger(leaseSeconds) || leaseSeconds < 10 || leaseSeconds > 900) throw new Error("PI_SPI_INBOX_LEASE_INVALID");
    await this.db.query("BEGIN");
    try {
      await this.db.query("SELECT set_config('tpay.organization_id',$1,true)", [input.organizationId]);
      const result = await this.db.query(
        "WITH candidate AS (" +
        " SELECT id FROM pi_spi_webhook_inbox WHERE organization_id=$1 " +
        " AND next_attempt_at <= $2::timestamptz AND (state='pending' OR (state='processing' AND lease_until <= $2::timestamptz)) " +
        " ORDER BY received_at,id FOR UPDATE SKIP LOCKED LIMIT 1" +
        ") UPDATE pi_spi_webhook_inbox i SET state='processing',lease_owner=$3," +
        " lease_until=$2::timestamptz + ($4::text || ' seconds')::interval,attempts=i.attempts+1,updated_at=$2::timestamptz " +
        " FROM candidate c WHERE i.id=c.id " +
        " RETURNING i.id,i.organization_id,i.participant_id,i.event_id,i.transaction_id,i.raw_payload,i.signature_header,i.attempts,i.lease_owner",
        [input.organizationId, input.now, leaseOwner, leaseSeconds]
      );
      const row = result.rows[0];
      await this.db.query("COMMIT");
      if (!row) return null;
      return {
        id: String(row.id), organizationId: String(row.organization_id), participantId: String(row.participant_id),
        eventId: String(row.event_id), transactionId: String(row.transaction_id),
        rawPayload: row.raw_payload as Uint8Array, signatureHeader: String(row.signature_header),
        attempts: Number(row.attempts), leaseOwner: String(row.lease_owner)
      };
    } catch (error) {
      try { await this.db.query("ROLLBACK"); } catch { /* preserve original error */ }
      throw error;
    }
  }

  async complete(input: { organizationId: string; id: string; workerId: string; now: string }): Promise<void> {
    await this.db.query("BEGIN");
    try {
      await this.db.query("SELECT set_config('tpay.organization_id',$1,true)", [input.organizationId]);
      const result = await this.db.query(
        "UPDATE pi_spi_webhook_inbox SET state='processed',processed_at=$4::timestamptz,lease_owner=NULL,lease_until=NULL,last_error_code=NULL,updated_at=$4::timestamptz " +
        "WHERE organization_id=$1 AND id=$2 AND state='processing' AND lease_owner=$3",
        [input.organizationId, input.id, input.workerId, input.now]
      );
      if (result.rowCount !== 1) throw new Error("PI_SPI_INBOX_LEASE_LOST");
      await this.db.query("COMMIT");
    } catch (error) {
      try { await this.db.query("ROLLBACK"); } catch { /* preserve original error */ }
      throw error;
    }
  }

  async retry(input: { organizationId: string; id: string; workerId: string; now: string; errorCode: string; maxAttempts?: number }): Promise<void> {
    const maxAttempts = input.maxAttempts ?? 12;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 50) throw new Error("PI_SPI_INBOX_MAX_ATTEMPTS_INVALID");
    await this.db.query("BEGIN");
    try {
      await this.db.query("SELECT set_config('tpay.organization_id',$1,true)", [input.organizationId]);
      const result = await this.db.query(
        "UPDATE pi_spi_webhook_inbox SET state=CASE WHEN attempts >= $6 THEN 'dead_letter' ELSE 'pending' END," +
        " next_attempt_at=$4::timestamptz + LEAST(3600, power(2,LEAST(attempts,10))) * interval '1 second'," +
        " lease_owner=NULL,lease_until=NULL,last_error_code=$5,updated_at=$4::timestamptz " +
        "WHERE organization_id=$1 AND id=$2 AND state='processing' AND lease_owner=$3",
        [input.organizationId, input.id, input.workerId, input.now, input.errorCode.slice(0,120), maxAttempts]
      );
      if (result.rowCount !== 1) throw new Error("PI_SPI_INBOX_LEASE_LOST");
      await this.db.query("COMMIT");
    } catch (error) {
      try { await this.db.query("ROLLBACK"); } catch { /* preserve original error */ }
      throw error;
    }
  }
}
