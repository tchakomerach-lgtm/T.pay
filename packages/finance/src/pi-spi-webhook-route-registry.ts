import { createHmac } from "node:crypto";

export interface PiSpiWebhookRouteDb {
  query<Row extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    values?: unknown[],
  ): Promise<{ rows: readonly Row[]; rowCount: number | null }>;
}

export interface PiSpiWebhookRouteKey {
  readonly version: string;
  readonly secret: string;
}

export interface PiSpiWebhookRouteRegistrar {
  registerWithinTransaction(input: PiSpiWebhookRouteIdentity): Promise<void>;
}

export interface PiSpiWebhookRouteIdentity {
  readonly organizationId: string;
  readonly participantId: string;
  readonly transactionId: string;
}

const VERSION = /^[A-Za-z0-9_-]{1,32}$/;
const PARTICIPANT = /^[A-Za-z0-9._:-]{2,120}$/;
const TRANSACTION = /^[A-Za-z0-9._:-]{1,200}$/;

/**
 * Private cross-tenant routing adapter.
 *
 * The route digest is HMAC-SHA256, not an unkeyed hash, so predictable provider
 * transaction IDs cannot be used to enumerate organization mappings. The DB
 * functions additionally require membership in tpay_pi_spi_route_access.
 */
export class PostgresPiSpiWebhookRouteRegistry {
  private readonly keys: readonly PiSpiWebhookRouteKey[];
  private readonly current: PiSpiWebhookRouteKey;
  private readonly identitySecret: string;

  constructor(
    private readonly db: PiSpiWebhookRouteDb,
    keys: readonly PiSpiWebhookRouteKey[],
    currentVersion: string,
    identitySecret: string,
  ) {
    if (keys.length === 0) throw new Error("PI_SPI_ROUTE_KEYRING_EMPTY");
    const versions = new Set<string>();
    for (const key of keys) {
      if (!VERSION.test(key.version) || versions.has(key.version)) throw new Error("PI_SPI_ROUTE_KEY_VERSION_INVALID");
      if (Buffer.byteLength(key.secret, "utf8") < 32) throw new Error("PI_SPI_ROUTE_KEY_TOO_SHORT");
      versions.add(key.version);
    }
    if (Buffer.byteLength(identitySecret, "utf8") < 32) throw new Error("PI_SPI_ROUTE_IDENTITY_KEY_TOO_SHORT");
    this.identitySecret = identitySecret;
    const current = keys.find((key) => key.version === currentVersion);
    if (!current) throw new Error("PI_SPI_ROUTE_CURRENT_KEY_MISSING");
    this.keys = [...keys];
    this.current = current;
  }

  private digest(key: PiSpiWebhookRouteKey, participantId: string, transactionId: string): string {
    return createHmac("sha256", key.secret)
      .update("T.PAY:PI-SPI:WEBHOOK-ROUTE:v1\0")
      .update(participantId)
      .update("\0")
      .update(transactionId)
      .digest("hex");
  }

  private identityDigest(participantId: string, transactionId: string): string {
    return createHmac("sha256", this.identitySecret)
      .update("T.PAY:PI-SPI:WEBHOOK-ROUTE-IDENTITY:v1\\0")
      .update(participantId)
      .update("\\0")
      .update(transactionId)
      .digest("hex");
  }

  /** Must run inside the same PostgreSQL transaction that reserves the payment attempt. */
  async registerWithinTransaction(input: PiSpiWebhookRouteIdentity): Promise<void> {
    this.validate(input);
    await this.db.query(
      "SELECT public.register_pi_spi_webhook_route($1,$2,$3,$4::uuid)",
      [this.identityDigest(input.participantId, input.transactionId), this.current.version, this.digest(this.current, input.participantId, input.transactionId), input.organizationId],
    );
  }

  /** Lists only organizations with registered routes for the trusted inbox worker scheduler. */
  async listOrganizations(): Promise<readonly string[]> {
    const result = await this.db.query<{ organization_id: string }>(
      "SELECT organization_id::text AS organization_id FROM public.list_pi_spi_webhook_route_organizations()",
    );
    return [...new Set(result.rows.map((row) => row.organization_id).filter((value) => typeof value === "string" && value.length > 0))];
  }

  /** Returns null for unknown routes and rejects conflicting key-version mappings. */
  async resolveOrganization(participantId: string, transactionId: string): Promise<string | null> {
    this.validate({ organizationId: "00000000-0000-0000-0000-000000000000", participantId, transactionId });
    const versions = this.keys.map((key) => key.version);
    const digests = this.keys.map((key) => this.digest(key, participantId, transactionId));
    const result = await this.db.query<{ organization_id: string | null }>(
      "SELECT DISTINCT resolved.organization_id::text AS organization_id " +
      "FROM unnest($1::text[],$2::text[]) AS candidate(version,digest) " +
      "CROSS JOIN LATERAL (SELECT public.resolve_pi_spi_webhook_organization(candidate.version,candidate.digest) AS organization_id) resolved " +
      "WHERE resolved.organization_id IS NOT NULL",
      [versions, digests],
    );
    const organizations = [...new Set(result.rows.map((row) => row.organization_id).filter((value): value is string => typeof value === "string"))];
    if (organizations.length > 1) throw new Error("PI_SPI_ROUTE_AMBIGUOUS");
    return organizations[0] ?? null;
  }

  private validate(input: PiSpiWebhookRouteIdentity): void {
    if (!input.organizationId) throw new Error("PI_SPI_ROUTE_ORGANIZATION_REQUIRED");
    if (!PARTICIPANT.test(input.participantId)) throw new Error("PI_SPI_ROUTE_PARTICIPANT_INVALID");
    if (!TRANSACTION.test(input.transactionId)) throw new Error("PI_SPI_ROUTE_TRANSACTION_INVALID");
  }
}
