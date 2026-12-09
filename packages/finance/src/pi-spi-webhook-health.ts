export interface PiSpiWebhookHealthDb {
  query<Row extends Record<string, unknown> = Record<string, unknown>>(
    sql: string, values?: unknown[]
  ): Promise<{ rows: readonly Row[]; rowCount: number | null }>;
}
export interface PiSpiWebhookHealthThresholds {
  readonly warningAgeSeconds: number;
  readonly criticalAgeSeconds: number;
}
export interface PiSpiWebhookHealthSnapshot {
  readonly organizationId: string;
  readonly observedAt: string;
  readonly status: "healthy" | "degraded" | "critical";
  readonly pendingCount: number;
  readonly processingCount: number;
  readonly deadLetterCount: number;
  readonly expiredLeaseCount: number;
  readonly oldestPendingAgeSeconds: number;
  readonly oldestProcessingAgeSeconds: number;
  readonly maxAttempts: number;
}
const DEFAULT_THRESHOLDS: PiSpiWebhookHealthThresholds = {
  warningAgeSeconds: 30,
  criticalAgeSeconds: 120,
};
function positiveNumber(value: unknown, fallback = 0): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}
function required(value: string): string {
  if (!value.trim()) throw new Error("PI_SPI_HEALTH_ORGANIZATION_REQUIRED");
  return value.trim();
}
function validateThresholds(value: PiSpiWebhookHealthThresholds): void {
  if (!Number.isFinite(value.warningAgeSeconds) || value.warningAgeSeconds < 1 ||
      !Number.isFinite(value.criticalAgeSeconds) || value.criticalAgeSeconds <= value.warningAgeSeconds) {
    throw new Error("PI_SPI_HEALTH_THRESHOLDS_INVALID");
  }
}

/**
 * Tenant-scoped read model for operational monitoring.
 * The snapshot is derived from durable inbox rows, not process-local counters.
 */
export class PostgresPiSpiWebhookHealthStore {
  constructor(
    private readonly db: PiSpiWebhookHealthDb,
    private readonly thresholds: PiSpiWebhookHealthThresholds = DEFAULT_THRESHOLDS,
  ) {
    validateThresholds(thresholds);
  }

  async snapshot(organizationId: string, observedAt = new Date().toISOString()): Promise<PiSpiWebhookHealthSnapshot> {
    const organization = required(organizationId);
    if (!Number.isFinite(Date.parse(observedAt))) throw new Error("PI_SPI_HEALTH_TIMESTAMP_INVALID");
    await this.db.query("BEGIN");
    try {
      await this.db.query("SELECT set_config('tpay.organization_id',$1,true)", [organization]);
      const result = await this.db.query(
        "SELECT " +
        "COUNT(*) FILTER (WHERE state='pending')::bigint AS pending_count, " +
        "COUNT(*) FILTER (WHERE state='processing')::bigint AS processing_count, " +
        "COUNT(*) FILTER (WHERE state='dead_letter')::bigint AS dead_letter_count, " +
        "COUNT(*) FILTER (WHERE state='processing' AND lease_until <= $2::timestamptz)::bigint AS expired_lease_count, " +
        "COALESCE(EXTRACT(EPOCH FROM ($2::timestamptz - MIN(received_at) FILTER (WHERE state='pending'))),0)::double precision AS oldest_pending_age_seconds, " +
        "COALESCE(EXTRACT(EPOCH FROM ($2::timestamptz - MIN(received_at) FILTER (WHERE state='processing'))),0)::double precision AS oldest_processing_age_seconds, " +
        "COALESCE(MAX(attempts),0)::integer AS max_attempts " +
        "FROM pi_spi_webhook_inbox WHERE organization_id=$1",
        [organization, observedAt]
      );
      const row = result.rows[0];
      if (!row) throw new Error("PI_SPI_HEALTH_SNAPSHOT_MISSING");
      const pendingCount = positiveNumber(row.pending_count);
      const processingCount = positiveNumber(row.processing_count);
      const deadLetterCount = positiveNumber(row.dead_letter_count);
      const expiredLeaseCount = positiveNumber(row.expired_lease_count);
      const oldestPendingAgeSeconds = positiveNumber(row.oldest_pending_age_seconds);
      const oldestProcessingAgeSeconds = positiveNumber(row.oldest_processing_age_seconds);
      const maxAttempts = positiveNumber(row.max_attempts);
      const oldestAge = Math.max(oldestPendingAgeSeconds, oldestProcessingAgeSeconds);
      const status = deadLetterCount > 0 || expiredLeaseCount > 0 || oldestAge >= this.thresholds.criticalAgeSeconds
        ? "critical"
        : oldestAge >= this.thresholds.warningAgeSeconds
          ? "degraded"
          : "healthy";
      await this.db.query("COMMIT");
      return {
        organizationId: organization,
        observedAt,
        status,
        pendingCount,
        processingCount,
        deadLetterCount,
        expiredLeaseCount,
        oldestPendingAgeSeconds,
        oldestProcessingAgeSeconds,
        maxAttempts,
      };
    } catch (error) {
      try { await this.db.query("ROLLBACK"); } catch { /* preserve original error */ }
      throw error;
    }
  }
}
