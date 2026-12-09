import { randomUUID } from "node:crypto";
import type { PiSpiPaymentResult } from "./pi-spi-business.js";
import type { PiSpiWebhookRouteRegistrar } from "./pi-spi-webhook-route-registry.js";

export interface PiSpiAttemptDbResult<Row extends Record<string, unknown> = Record<string, unknown>> {
  readonly rows: readonly Row[];
  readonly rowCount: number | null;
}
export interface PiSpiAttemptDbClient {
  query<Row extends Record<string, unknown> = Record<string, unknown>>(sql: string, values?: unknown[]): Promise<PiSpiAttemptDbResult<Row>>;
}
export interface PiSpiPaymentAttemptInput {
  readonly organizationId: string;
  readonly paymentIntentId: string;
  readonly participantId: string;
  readonly transactionId: string;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly amountMinor: bigint;
  readonly currency: "XOF";
  readonly now: string;
}
export interface PiSpiPaymentAttempt {
  readonly id: string;
  readonly organizationId: string;
  readonly paymentIntentId: string;
  readonly participantId: string;
  readonly transactionId: string;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly amountMinor: bigint;
  readonly currency: "XOF";
  readonly status: "created" | "submitted" | "pending" | "provider_confirmed" | "rejected" | "unknown" | "reconciliation_required";
  readonly providerReference?: string;
  readonly endToEndId?: string;
  readonly providerStatus?: string;
}
export interface PiSpiPaymentAttemptReservation {
  readonly attempt: PiSpiPaymentAttempt;
  readonly replayed: boolean;
}
const HASH64 = /^[a-f0-9]{64}$/;
function required(value: string, code: string): string {
  if (!value || !value.trim()) throw new Error(code);
  return value.trim();
}
function mapAttempt(row: Record<string, unknown>): PiSpiPaymentAttempt {
  const amount = row.amount_minor;
  if (typeof amount !== "string" && typeof amount !== "bigint" && typeof amount !== "number") throw new Error("PI_SPI_DB_AMOUNT_INVALID");
  const status = String(row.status) as PiSpiPaymentAttempt["status"];
  const allowed: readonly string[] = ["created", "submitted", "pending", "provider_confirmed", "rejected", "unknown", "reconciliation_required"];
  if (!allowed.includes(status)) throw new Error("PI_SPI_DB_STATUS_INVALID");
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    paymentIntentId: String(row.payment_intent_id),
    participantId: String(row.participant_id),
    transactionId: String(row.transaction_id),
    idempotencyKey: String(row.idempotency_key),
    requestHash: String(row.request_hash),
    amountMinor: BigInt(amount),
    currency: "XOF",
    status,
    ...(typeof row.provider_reference === "string" ? { providerReference: row.provider_reference } : {}),
    ...(typeof row.end_to_end_id === "string" ? { endToEndId: row.end_to_end_id } : {}),
    ...(typeof row.provider_status === "string" ? { providerStatus: row.provider_status } : {}),
  };
}

/**
 * Durable PI-SPI request identity and provider-state repository.
 * It intentionally does not write or settle ledger entries.
 * Provider network calls must occur after reserve() commits.
 */
export class PostgresPiSpiPaymentAttemptStore {
  constructor(
    private readonly client: PiSpiAttemptDbClient,
    private readonly routeRegistry: PiSpiWebhookRouteRegistrar,
  ) {}

  async reserve(input: PiSpiPaymentAttemptInput): Promise<PiSpiPaymentAttemptReservation> {
    required(input.organizationId, "PI_SPI_ORGANIZATION_REQUIRED");
    required(input.paymentIntentId, "PI_SPI_PAYMENT_INTENT_REQUIRED");
    required(input.participantId, "PI_SPI_PARTICIPANT_REQUIRED");
    required(input.transactionId, "PI_SPI_TRANSACTION_ID_REQUIRED");
    required(input.idempotencyKey, "PI_SPI_IDEMPOTENCY_KEY_REQUIRED");
    if (!HASH64.test(input.requestHash)) throw new Error("PI_SPI_REQUEST_HASH_INVALID");
    if (input.amountMinor <= 0n || input.currency !== "XOF") throw new Error("PI_SPI_AMOUNT_OR_CURRENCY_INVALID");
    await this.client.query("BEGIN");
    try {
      await this.client.query("SELECT set_config('tpay.organization_id',$1,true)", [input.organizationId]);
      const inserted = await this.client.query(
        "INSERT INTO pi_spi_payment_attempts " +
        "(id,organization_id,payment_intent_id,participant_id,provider,transaction_id,idempotency_key,request_hash,amount_minor,currency,status,created_at,updated_at) " +
        "VALUES ($1,$2,$3,$4,'PI-SPI',$5,$6,$7,$8::numeric,$9,'created',$10::timestamptz,$10::timestamptz) " +
        "ON CONFLICT (organization_id,idempotency_key) DO NOTHING " +
        "RETURNING id,organization_id,payment_intent_id,participant_id,transaction_id,idempotency_key,request_hash,amount_minor,currency,status,provider_reference,end_to_end_id,provider_status",
        [randomUUID(), input.organizationId, input.paymentIntentId, input.participantId, input.transactionId, input.idempotencyKey, input.requestHash, input.amountMinor.toString(), input.currency, input.now]
      );
      if (inserted.rows[0]) {
        await this.routeRegistry.registerWithinTransaction({
          organizationId: input.organizationId,
          participantId: input.participantId,
          transactionId: input.transactionId,
        });
        await this.client.query("COMMIT");
        return { attempt: mapAttempt(inserted.rows[0]), replayed: false };
      }
      const existing = await this.client.query(
        "SELECT id,organization_id,payment_intent_id,participant_id,transaction_id,idempotency_key,request_hash,amount_minor,currency,status,provider_reference,end_to_end_id,provider_status " +
        "FROM pi_spi_payment_attempts WHERE organization_id=$1 AND idempotency_key=$2 FOR UPDATE",
        [input.organizationId, input.idempotencyKey]
      );
      const row = existing.rows[0];
      if (!row) throw new Error("PI_SPI_IDEMPOTENCY_RECORD_MISSING");
      const attempt = mapAttempt(row);
      if (attempt.paymentIntentId !== input.paymentIntentId || attempt.participantId !== input.participantId ||
          attempt.transactionId !== input.transactionId || attempt.requestHash !== input.requestHash ||
          attempt.amountMinor !== input.amountMinor || attempt.currency !== input.currency) {
        throw new Error("PI_SPI_IDEMPOTENCY_CONFLICT");
      }
      await this.routeRegistry.registerWithinTransaction({
        organizationId: input.organizationId,
        participantId: input.participantId,
        transactionId: input.transactionId,
      });
      await this.client.query("COMMIT");
      return { attempt, replayed: true };
    } catch (error) {
      try { await this.client.query("ROLLBACK"); } catch { /* preserve original failure */ }
      throw error;
    }
  }

  async recordProviderResult(input: {
    organizationId: string;
    participantId: string;
    transactionId: string;
    result: PiSpiPaymentResult;
    now: string;
  }): Promise<PiSpiPaymentAttempt> {
    if (input.result.participantId !== input.participantId || input.result.transactionId !== input.transactionId) {
      throw new Error("PI_SPI_PROVIDER_RESULT_CONTEXT_MISMATCH");
    }
    const nextStatus = input.result.status === "confirmed" ? "provider_confirmed"
      : input.result.status === "rejected" ? "rejected"
      : input.result.status === "unknown" ? "unknown" : "pending";
    await this.client.query("BEGIN");
    try {
      await this.client.query("SELECT set_config('tpay.organization_id',$1,true)", [input.organizationId]);
      const updated = await this.client.query(
        "UPDATE pi_spi_payment_attempts SET " +
        "status=CASE " +
        "WHEN status='provider_confirmed' AND $4<>'provider_confirmed' THEN 'reconciliation_required' " +
        "WHEN status='rejected' AND $4<>'rejected' THEN 'reconciliation_required' " +
        "ELSE $4 END, " +
        "provider_reference=$5,end_to_end_id=$6,provider_status=$7,last_provider_observed_at=$8::timestamptz,updated_at=$8::timestamptz " +
        "WHERE organization_id=$1 AND participant_id=$2 AND transaction_id=$3 " +
        "RETURNING id,organization_id,payment_intent_id,participant_id,transaction_id,idempotency_key,request_hash,amount_minor,currency,status,provider_reference,end_to_end_id,provider_status",
        [input.organizationId, input.participantId, input.transactionId, nextStatus, input.result.providerReference, input.result.endToEndId ?? null, input.result.status, input.now]
      );
      const row = updated.rows[0];
      if (!row) throw new Error("PI_SPI_PAYMENT_ATTEMPT_NOT_FOUND");
      await this.client.query("COMMIT");
      return mapAttempt(row);
    } catch (error) {
      try { await this.client.query("ROLLBACK"); } catch { /* preserve original failure */ }
      throw error;
    }
  }

  async markUnknown(input: { organizationId: string; participantId: string; transactionId: string; now: string }): Promise<void> {
    await this.client.query("BEGIN");
    try {
      await this.client.query("SELECT set_config('tpay.organization_id',$1,true)", [input.organizationId]);
      const result = await this.client.query(
        "UPDATE pi_spi_payment_attempts SET status=CASE WHEN status IN ('provider_confirmed','rejected') THEN status ELSE 'unknown' END,updated_at=$4::timestamptz " +
        "WHERE organization_id=$1 AND participant_id=$2 AND transaction_id=$3",
        [input.organizationId, input.participantId, input.transactionId, input.now]
      );
      if (result.rowCount !== 1) throw new Error("PI_SPI_PAYMENT_ATTEMPT_NOT_FOUND");
      await this.client.query("COMMIT");
    } catch (error) {
      try { await this.client.query("ROLLBACK"); } catch { /* preserve original failure */ }
      throw error;
    }
  }
}
