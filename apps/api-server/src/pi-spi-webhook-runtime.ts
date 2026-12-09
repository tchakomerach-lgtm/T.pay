import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { type Pool, type PoolClient, type QueryResultRow } from "pg";
import { PiSpiBusinessGateway, type PiSpiBusinessContractEvidence } from "../../../packages/finance/src/pi-spi-business.js";
import {
  createPiSpiApiBusinessConfigFromEnv,
  PiSpiApiBusinessHttpTransport,
} from "../../../packages/finance/src/pi-spi-http-transport.js";
import { PostgresProviderReplayStore } from "../../../packages/finance/src/provider-replay-store.js";
import { PostgresPiSpiPaymentAttemptStore } from "../../../packages/finance/src/pi-spi-payment-attempt-store.js";
import { PostgresPiSpiWebhookInbox } from "../../../packages/finance/src/pi-spi-webhook-inbox.js";
import { PiSpiWebhookInboxWorker } from "../../../packages/finance/src/pi-spi-webhook-inbox-worker.js";
import { createPiSpiWebhookIngressServer } from "../../../packages/finance/src/pi-spi-webhook-ingress.js";
import { PiSpiWebhookProcessor, type PiSpiWebhookPaymentContext } from "../../../packages/finance/src/pi-spi-webhook-processor.js";
import {
  PostgresPiSpiWebhookRouteRegistry,
  type PiSpiWebhookRouteKey,
} from "../../../packages/finance/src/pi-spi-webhook-route-registry.js";

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error("PI_SPI_RUNTIME_CONFIG_REQUIRED:" + name);
  return value;
}
function parseJson(value: string, code: string): unknown {
  try { return JSON.parse(value) as unknown; } catch { throw new Error(code); }
}
function parseRouteKeys(env: NodeJS.ProcessEnv): { keys: PiSpiWebhookRouteKey[]; currentVersion: string } {
  const raw = parseJson(required(env, "PI_SPI_ROUTE_KEYRING_JSON"), "PI_SPI_ROUTE_KEYRING_JSON_INVALID");
  if (!Array.isArray(raw)) throw new Error("PI_SPI_ROUTE_KEYRING_JSON_INVALID");
  const keys = raw.map((item): PiSpiWebhookRouteKey => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("PI_SPI_ROUTE_KEYRING_JSON_INVALID");
    const row = item as Record<string, unknown>;
    if (typeof row.version !== "string" || typeof row.secret !== "string") throw new Error("PI_SPI_ROUTE_KEYRING_JSON_INVALID");
    return { version: row.version, secret: row.secret };
  });
  return { keys, currentVersion: required(env, "PI_SPI_ROUTE_CURRENT_KEY_VERSION") };
}
function parseCertificateAllowlist(raw: string, expectedParticipantId: string): ReadonlyMap<string, string> {
  const value = parseJson(raw, "PI_SPI_WEBHOOK_CERTIFICATE_ALLOWLIST_INVALID");
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("PI_SPI_WEBHOOK_CERTIFICATE_ALLOWLIST_INVALID");
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0 || entries.length > 100) throw new Error("PI_SPI_WEBHOOK_CERTIFICATE_ALLOWLIST_INVALID");
  const result = new Map<string, string>();
  for (const [fingerprint, participant] of entries) {
    const normalized = fingerprint.toUpperCase();
    if (!/^[A-F0-9]{64}$/.test(normalized) || typeof participant !== "string" || participant !== expectedParticipantId) {
      throw new Error("PI_SPI_WEBHOOK_CERTIFICATE_ALLOWLIST_INVALID");
    }
    result.set(normalized, participant);
  }
  return result;
}
function parsePort(value: string | undefined, fallback: number): number {
  const port = Number(value ?? String(fallback));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PI_SPI_WEBHOOK_PORT_INVALID");
  return port;
}
function parseBodyLimit(value: string | undefined): number {
  const limit = Number(value ?? "1048576");
  if (!Number.isInteger(limit) || limit < 1 || limit > 1_048_576) throw new Error("PI_SPI_WEBHOOK_BODY_LIMIT_INVALID");
  return limit;
}

export class PiSpiRuntimeTransactionClient {
  private client: PoolClient | undefined;
  private inTransaction = false;
  constructor(private readonly pool: Pool) {}

  async query<Row extends QueryResultRow = Record<string, unknown>>(
    sql: string,
    values?: unknown[],
  ): Promise<{ rows: Row[]; rowCount: number | null }> {
    if (!this.client) this.client = await this.pool.connect();
    const command = sql.trim().replace(/;+\s*$/, "").split(/\s+/)[0]?.toUpperCase();
    try {
      const result = await this.client.query<Row>(sql, values);
      if (command === "BEGIN") this.inTransaction = true;
      if (command === "COMMIT" || command === "ROLLBACK") {
        this.inTransaction = false;
        this.client.release();
        this.client = undefined;
      }
      return { rows: result.rows, rowCount: result.rowCount };
    } catch (error) {
      const client = this.client;
      const rollbackRequired = this.inTransaction;
      this.client = undefined;
      this.inTransaction = false;
      if (client) {
        if (rollbackRequired) await client.query("ROLLBACK").catch(() => undefined);
        client.release();
      }
      throw error;
    }
  }

  async release(): Promise<void> {
    const client = this.client;
    const rollbackRequired = this.inTransaction;
    this.client = undefined;
    this.inTransaction = false;
    if (!client) return;
    if (rollbackRequired) await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
}

class PiSpiRuntimePoolQuery {
  constructor(private readonly pool: Pool) {}
  async query<Row extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    values?: readonly unknown[],
  ): Promise<{ rows: readonly Row[]; rowCount: number | null }> {
    const result = await this.pool.query<Row>(sql, values ? [...values] : undefined);
    return { rows: result.rows, rowCount: result.rowCount };
  }
}

export interface PiSpiWebhookRuntime {
  readonly server: ReturnType<typeof createPiSpiWebhookIngressServer>;
  readonly host: string;
  readonly port: number;
  startWorker(): void;
  stopWorker(): Promise<void>;
}

/**
 * Production composition root. It remains disabled unless the operator explicitly
 * enables it and supplies the participant contract, mTLS material, HMAC keyring,
 * certificate allowlist and restricted PostgreSQL role membership.
 */
export async function buildPiSpiWebhookRuntime(
  pool: Pool,
  env: NodeJS.ProcessEnv = process.env,
): Promise<PiSpiWebhookRuntime | null> {
  if (env.TPAY_PI_SPI_WEBHOOK_ENABLED !== "true") return null;
  if (env.PI_SPI_ENVIRONMENT !== "production" || env.PI_SPI_ACTIVATION_STATE !== "PRODUCTION") {
    throw new Error("PI_SPI_WEBHOOK_PRODUCTION_ACTIVATION_REQUIRED");
  }

  const apiConfig = createPiSpiApiBusinessConfigFromEnv(env);
  const evidence: PiSpiBusinessContractEvidence = {
    participantId: apiConfig.participantId,
    contractVersion: required(env, "PI_SPI_CONTRACT_VERSION"),
    apiBusinessSpecSha256: required(env, "PI_SPI_API_BUSINESS_SPEC_SHA256"),
    effectiveAt: required(env, "PI_SPI_CONTRACT_EFFECTIVE_AT"),
    activationState: "PRODUCTION",
    ...(env.PI_SPI_CONTRACT_EXPIRES_AT?.trim() ? { expiresAt: env.PI_SPI_CONTRACT_EXPIRES_AT.trim() } : {}),
  };
  const webhookSecret = required(env, "PI_SPI_WEBHOOK_SECRET");
  if (Buffer.byteLength(webhookSecret, "utf8") < 32) throw new Error("PI_SPI_WEBHOOK_SECRET_TOO_SHORT");
  const { keys, currentVersion } = parseRouteKeys(env);
  const identitySecret = required(env, "PI_SPI_ROUTE_IDENTITY_KEY");
  const trustedCertificateParticipants = parseCertificateAllowlist(
    required(env, "PI_SPI_WEBHOOK_CERTIFICATE_ALLOWLIST_JSON"),
    apiConfig.participantId,
  );
  const [tlsKey, tlsCert, tlsCa] = await Promise.all([
    readFile(required(env, "TPAY_PI_SPI_WEBHOOK_TLS_KEY_FILE")),
    readFile(required(env, "TPAY_PI_SPI_WEBHOOK_TLS_CERT_FILE")),
    readFile(required(env, "TPAY_PI_SPI_WEBHOOK_TLS_CA_FILE")),
  ]);

  const role = await pool.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
    "SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user",
  );
  if (!role.rows[0] || role.rows[0].rolsuper || role.rows[0].rolbypassrls) {
    throw new Error("PI_SPI_RUNTIME_DATABASE_ROLE_MUST_NOT_BYPASS_RLS");
  }
  const privileges = await pool.query<{
    attempts_select: boolean; attempts_insert: boolean; attempts_update: boolean;
    inbox_select: boolean; inbox_insert: boolean; inbox_update: boolean;
    replay_select: boolean; replay_insert: boolean;
  }>(
    "SELECT " +
    "has_table_privilege(current_user,'public.pi_spi_payment_attempts','SELECT') AS attempts_select," +
    "has_table_privilege(current_user,'public.pi_spi_payment_attempts','INSERT') AS attempts_insert," +
    "has_table_privilege(current_user,'public.pi_spi_payment_attempts','UPDATE') AS attempts_update," +
    "has_table_privilege(current_user,'public.pi_spi_webhook_inbox','SELECT') AS inbox_select," +
    "has_table_privilege(current_user,'public.pi_spi_webhook_inbox','INSERT') AS inbox_insert," +
    "has_table_privilege(current_user,'public.pi_spi_webhook_inbox','UPDATE') AS inbox_update," +
    "has_table_privilege(current_user,'public.provider_callback_claims','SELECT') AS replay_select," +
    "has_table_privilege(current_user,'public.provider_callback_claims','INSERT') AS replay_insert",
  );
  const permission = privileges.rows[0];
  if (!permission || Object.values(permission).some((allowed) => allowed !== true)) {
    throw new Error("PI_SPI_RUNTIME_DATABASE_PRIVILEGES_INCOMPLETE");
  }

  const poolQuery = new PiSpiRuntimePoolQuery(pool);
  const routeRegistry = new PostgresPiSpiWebhookRouteRegistry(poolQuery, keys, currentVersion, identitySecret);
  // This call also proves that the runtime login is a member of the narrowly scoped route-access group.
  await routeRegistry.listOrganizations();

  const transport = new PiSpiApiBusinessHttpTransport(apiConfig);
  const replayStore = new PostgresProviderReplayStore(poolQuery);
  const processor = new PiSpiWebhookProcessor({
    replayStore,
    resolveContext: async (input): Promise<PiSpiWebhookPaymentContext> => {
      const tx = new PiSpiRuntimeTransactionClient(pool);
      await tx.query("BEGIN");
      try {
        await tx.query("SELECT set_config('tpay.organization_id',$1,true)", [input.organizationId]);
        const result = await tx.query<{ organization_id: string; participant_id: string }>(
          "SELECT organization_id::text AS organization_id,participant_id " +
          "FROM pi_spi_payment_attempts " +
          "WHERE organization_id=$1 AND participant_id=$2 AND transaction_id=$3 LIMIT 2",
          [input.organizationId, input.participantId, input.transactionId],
        );
        if (result.rows.length !== 1) throw new Error(result.rows.length === 0
          ? "PI_SPI_WEBHOOK_PAYMENT_ATTEMPT_NOT_FOUND"
          : "PI_SPI_WEBHOOK_PAYMENT_ATTEMPT_AMBIGUOUS");
        const row = result.rows[0];
        if (!row) throw new Error("PI_SPI_WEBHOOK_PAYMENT_ATTEMPT_NOT_FOUND");
        await tx.query("COMMIT");
        return { organizationId: row.organization_id, participantId: row.participant_id };
      } catch (error) {
        await tx.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        await tx.release();
      }
    },
    createGateway: (context) => {
      if (context.participantId !== apiConfig.participantId) throw new Error("PI_SPI_WEBHOOK_PARTICIPANT_NOT_CONFIGURED");
      return new PiSpiBusinessGateway(context.organizationId, evidence, transport);
    },
    createAttemptStore: () => {
      const tx = new PiSpiRuntimeTransactionClient(pool);
      const transactionalRoutes = new PostgresPiSpiWebhookRouteRegistry(tx, keys, currentVersion, identitySecret);
      return new PostgresPiSpiPaymentAttemptStore(tx, transactionalRoutes);
    },
  }, webhookSecret);

  const server = createPiSpiWebhookIngressServer(
    { key: tlsKey, cert: tlsCert, ca: tlsCa },
    {
      webhookSecret,
      trustedCertificateParticipants,
      maxBodyBytes: parseBodyLimit(env.PI_SPI_WEBHOOK_MAX_BODY_BYTES),
    },
    {
      createInbox: () => new PostgresPiSpiWebhookInbox(new PiSpiRuntimeTransactionClient(pool)),
      resolveOrganization: (participantId, transactionId) => routeRegistry.resolveOrganization(participantId, transactionId),
    },
  );

  const host = env.TPAY_PI_SPI_WEBHOOK_HOST?.trim() || "0.0.0.0";
  const port = parsePort(env.TPAY_PI_SPI_WEBHOOK_PORT, 9444);
  const workerId = "pi-spi-webhook-" + randomUUID();
  let stopped = true;
  let timer: NodeJS.Timeout | undefined;
  let inFlight: Promise<void> | undefined;

  const tick = async (): Promise<void> => {
    if (stopped) return;
    const task = (async () => {
      const organizations = await routeRegistry.listOrganizations();
      for (const organizationId of organizations) {
        if (stopped) break;
        const worker = new PiSpiWebhookInboxWorker(
          new PostgresPiSpiWebhookInbox(new PiSpiRuntimeTransactionClient(pool)),
          processor,
        );
        await worker.runOnce(organizationId, workerId);
      }
    })();
    inFlight = task;
    try {
      await task;
    } catch {
      // Do not log provider payloads, credentials, certificates or SQL parameters.
      process.stderr.write("PI_SPI_WEBHOOK_WORKER_TICK_FAILED\n");
    } finally {
      if (inFlight === task) inFlight = undefined;
      if (!stopped) timer = setTimeout(() => { void tick(); }, 1_000);
    }
  };

  return {
    server,
    host,
    port,
    startWorker: () => {
      if (!stopped) return;
      stopped = false;
      void tick();
    },
    stopWorker: async () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (inFlight) await inFlight;
    },
  };
}
