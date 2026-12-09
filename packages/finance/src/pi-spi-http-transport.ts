import { request as httpsRequest, Agent } from "node:https";
import { createHmac, timingSafeEqual } from "node:crypto";
import type {
  PiSpiBusinessTransport,
  PiSpiPaymentCommand,
  PiSpiPaymentRequestCommand,
  PiSpiPaymentResult,
  PiSpiReceiveAlias,
  PiSpiReceiveAliasCommand,
  PiSpiTransportEnvironment,
} from "./pi-spi-business.js";

const SANDBOX_API_BASE_URL = "https://sandbox.api.pi-bceao.com/piz/v1";
const SANDBOX_TOKEN_URL = "https://piz-simulateur-business-dev.auth.eu-west-1.amazoncognito.com/oauth2/token";
const MAX_RESPONSE_BYTES = 1_048_576;
const MAX_REQUEST_BYTES = 1_048_576;

export interface PiSpiHttpResponse {
  readonly statusCode: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: string;
}
export interface PiSpiHttpRequest {
  readonly method: "GET" | "POST" | "PUT" | "DELETE";
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly timeoutMs: number;
  readonly certificatePem?: string;
  readonly privateKeyPem?: string;
  readonly caPem?: string;
}
export type PiSpiHttpRequester = (url: URL, request: PiSpiHttpRequest) => Promise<PiSpiHttpResponse>;

export interface PiSpiApiBusinessConfig {
  readonly environment: PiSpiTransportEnvironment;
  readonly apiBaseUrl: string;
  readonly tokenUrl: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly apiKey: string;
  readonly accountNumber: string;
  readonly participantId: string;
  readonly scopePrefix: string;
  readonly paymentSendPath?: string;
  readonly paymentStatusPathPrefix?: string;
  readonly certificatePem?: string;
  readonly privateKeyPem?: string;
  readonly caPem?: string;
  readonly timeoutMs?: number;
}

interface OAuthTokenResponse { access_token?: unknown; expires_in?: unknown; token_type?: unknown; }
interface ProviderApiResponse {
  txId?: unknown;
  endToEndId?: unknown;
  statut?: unknown;
  statutRaison?: unknown;
  alias?: unknown;
  cle?: unknown;
  type?: unknown;
  [key: string]: unknown;
}

function required(value: string | undefined, name: string): string {
  if (!value || !value.trim()) throw new Error(`PI_SPI_CONFIG_${name}_REQUIRED`);
  return value.trim();
}
function assertHttpsUrl(raw: string, name: string): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error(`PI_SPI_CONFIG_${name}_INVALID`); }
  if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search) throw new Error(`PI_SPI_CONFIG_${name}_MUST_BE_HTTPS`);
  return url;
}
function resolveApiUrl(base: URL, path: string): URL {
  if (!path || path.startsWith("//") || path.includes("://") || path.includes("?") || path.includes("#") || path.includes("\\\\") ||
      path.split("/").some((segment) => segment === ".." || segment === ".")) {
    throw new Error("PI_SPI_API_PATH_INVALID");
  }
  const basePath = base.pathname.endsWith("/") ? base.pathname : base.pathname + "/";
  const url = new URL(path.replace(/^\/+/, ""), base.origin + basePath);
  if (url.origin !== base.origin || !url.pathname.startsWith(basePath) || url.search || url.hash) {
    throw new Error("PI_SPI_API_PATH_ESCAPE");
  }
  return url;
}
function safeAmount(amountMinor: bigint): number {
  if (amountMinor <= 0n || amountMinor > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("PI_SPI_AMOUNT_OUT_OF_RANGE");
  return Number(amountMinor);
}
function jsonObject(value: unknown, code: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(code);
  return value as Record<string, unknown>;
}
function stringField(value: unknown, code: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(code);
  return value;
}
function mapStatus(value: unknown): PiSpiPaymentResult["status"] {
  switch (String(value ?? "").toUpperCase()) {
    case "REJETE": return "rejected";
    case "IRREVOCABLE": return "confirmed";
    case "ENVOYE":
    case "INITIE":
    case "CONFIRME":
    case "EN_COURS":
    case "TRAITE": return "pending";
    default: return "unknown";
  }
}
function makePaymentResult(raw: unknown, participantId: string, expectedTransactionId: string): PiSpiPaymentResult {
  const data = jsonObject(raw, "PI_SPI_RESPONSE_INVALID");
  const transactionId = stringField(data.txId, "PI_SPI_RESPONSE_TX_ID_MISSING");
  if (transactionId !== expectedTransactionId) throw new Error("PI_SPI_RESPONSE_TX_ID_MISMATCH");
  const endToEndId = typeof data.endToEndId === "string" && data.endToEndId.length > 0 ? data.endToEndId : undefined;
  const providerReference = endToEndId ?? transactionId;
  const observedAt = new Date().toISOString();
  return {
    participantId,
    providerReference,
    transactionId,
    ...(endToEndId ? { endToEndId } : {}),
    status: mapStatus(data.statut),
    observedAt,
  };
}

export function createPiSpiApiBusinessConfigFromEnv(env: NodeJS.ProcessEnv = process.env): PiSpiApiBusinessConfig {
  const environment = env.PI_SPI_ENVIRONMENT === "production" ? "production" : "sandbox";
  const apiBaseUrl = environment === "sandbox"
    ? (env.PI_SPI_API_BASE_URL?.trim() || SANDBOX_API_BASE_URL)
    : required(env.PI_SPI_API_BASE_URL, "API_BASE_URL");
  const tokenUrl = environment === "sandbox"
    ? (env.PI_SPI_TOKEN_URL?.trim() || SANDBOX_TOKEN_URL)
    : required(env.PI_SPI_TOKEN_URL, "TOKEN_URL");
  const certificatePem = env.PI_SPI_CLIENT_CERT_PEM;
  const privateKeyPem = env.PI_SPI_CLIENT_KEY_PEM;
  if (environment === "production" && (!certificatePem || !privateKeyPem)) throw new Error("PI_SPI_PRODUCTION_MTLS_REQUIRED");
  return {
    environment,
    apiBaseUrl,
    tokenUrl,
    clientId: required(env.PI_SPI_CLIENT_ID, "CLIENT_ID"),
    clientSecret: required(env.PI_SPI_CLIENT_SECRET, "CLIENT_SECRET"),
    apiKey: required(env.PI_SPI_API_KEY, "API_KEY"),
    accountNumber: required(env.PI_SPI_ACCOUNT_NUMBER, "ACCOUNT_NUMBER"),
    participantId: required(env.PI_SPI_PARTICIPANT_ID, "PARTICIPANT_ID"),
    scopePrefix: environment === "sandbox" ? "piz/" : "",
    ...(env.PI_SPI_PAYMENT_SEND_PATH ? { paymentSendPath: env.PI_SPI_PAYMENT_SEND_PATH.trim() } : {}),
    ...(env.PI_SPI_PAYMENT_STATUS_PATH_PREFIX ? { paymentStatusPathPrefix: env.PI_SPI_PAYMENT_STATUS_PATH_PREFIX.trim() } : {}),
    ...(certificatePem ? { certificatePem } : {}),
    ...(privateKeyPem ? { privateKeyPem } : {}),
    ...(env.PI_SPI_CA_CERT_PEM ? { caPem: env.PI_SPI_CA_CERT_PEM } : {}),
    timeoutMs: Number(env.PI_SPI_TIMEOUT_MS || 12_000),
  };
}

function nodeHttpsRequester(url: URL, input: PiSpiHttpRequest): Promise<PiSpiHttpResponse> {
  if (url.protocol !== "https:") return Promise.reject(new Error("PI_SPI_HTTPS_REQUIRED"));
  if (input.body && Buffer.byteLength(input.body, "utf8") > MAX_REQUEST_BYTES) return Promise.reject(new Error("PI_SPI_REQUEST_TOO_LARGE"));
  const agent = new Agent({
    keepAlive: true,
    minVersion: "TLSv1.2",
    ...(input.certificatePem ? { cert: input.certificatePem } : {}),
    ...(input.privateKeyPem ? { key: input.privateKeyPem } : {}),
    ...(input.caPem ? { ca: input.caPem } : {}),
  });
  return new Promise((resolve, reject) => {
    const req = httpsRequest(url, {
      method: input.method,
      headers: input.headers,
      agent,
      minVersion: "TLSv1.2",
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_RESPONSE_BYTES) {
          req.destroy(new Error("PI_SPI_RESPONSE_TOO_LARGE"));
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => {
        agent.destroy();
        resolve({
          statusCode: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        });
      });
    });
    req.setTimeout(input.timeoutMs, () => req.destroy(new Error("PI_SPI_REQUEST_TIMEOUT")));
    req.on("error", (error) => { agent.destroy(); reject(error); });
    if (input.body) req.write(input.body);
    req.end();
  });
}

/**
 * Concrete PI-SPI API-Business transport.
 * Sandbox endpoints and payloads follow the public BCEAO developer guide.
 * Production URLs, client credentials, API key and BCEAO-issued mTLS material
 * must be supplied by the contracted homologated participant.
 */
export class PiSpiApiBusinessHttpTransport implements PiSpiBusinessTransport {
  readonly environment: PiSpiTransportEnvironment;
  private readonly apiBaseUrl: URL;
  private readonly tokenUrl: URL;
  private readonly requester: PiSpiHttpRequester;
  private cachedToken?: { value: string; expiresAt: number };
  private readonly timeoutMs: number;

  constructor(private readonly config: PiSpiApiBusinessConfig, requester: PiSpiHttpRequester = nodeHttpsRequester) {
    this.environment = config.environment;
    this.apiBaseUrl = assertHttpsUrl(config.apiBaseUrl, "API_BASE_URL");
    this.tokenUrl = assertHttpsUrl(config.tokenUrl, "TOKEN_URL");
    this.requester = requester;
    resolveApiUrl(this.apiBaseUrl, config.paymentSendPath ?? "paiements");
    resolveApiUrl(this.apiBaseUrl, `${config.paymentStatusPathPrefix ?? "paiements"}/path-validation`);
    this.timeoutMs = config.timeoutMs ?? 12_000;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs < 1_000 || this.timeoutMs > 60_000) throw new Error("PI_SPI_TIMEOUT_CONFIG_INVALID");
    required(config.clientId, "CLIENT_ID");
    required(config.clientSecret, "CLIENT_SECRET");
    required(config.apiKey, "API_KEY");
    required(config.accountNumber, "ACCOUNT_NUMBER");
    required(config.participantId, "PARTICIPANT_ID");
    if (config.environment === "production" && (!config.certificatePem || !config.privateKeyPem)) throw new Error("PI_SPI_PRODUCTION_MTLS_REQUIRED");
  }

  private async accessToken(scope: string): Promise<string> {
    const now = Date.now();
    if (this.cachedToken && this.cachedToken.expiresAt > now + 30_000) return this.cachedToken.value;
    const form = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      scope: `${this.config.scopePrefix}${scope}`,
    }).toString();
    const response = await this.requester(this.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: form,
      timeoutMs: this.timeoutMs,
      ...(this.config.certificatePem ? { certificatePem: this.config.certificatePem } : {}),
      ...(this.config.privateKeyPem ? { privateKeyPem: this.config.privateKeyPem } : {}),
      ...(this.config.caPem ? { caPem: this.config.caPem } : {}),
    });
    if (response.statusCode < 200 || response.statusCode >= 300) throw new Error(`PI_SPI_OAUTH_HTTP_${response.statusCode}`);
    let parsed: OAuthTokenResponse;
    try { parsed = JSON.parse(response.body) as OAuthTokenResponse; } catch { throw new Error("PI_SPI_OAUTH_RESPONSE_INVALID"); }
    if (typeof parsed.access_token !== "string" || parsed.access_token.length < 10) throw new Error("PI_SPI_OAUTH_TOKEN_MISSING");
    const expiresIn = typeof parsed.expires_in === "number" && Number.isFinite(parsed.expires_in) ? parsed.expires_in : 300;
    this.cachedToken = { value: parsed.access_token, expiresAt: now + Math.max(60, expiresIn) * 1_000 };
    return parsed.access_token;
  }

  private async api<T>(method: PiSpiHttpRequest["method"], path: string, scope: string, payload?: unknown): Promise<{ data: T; headers: PiSpiHttpResponse["headers"]; statusCode: number }> {
    const token = await this.accessToken(scope);
    const url = new URL(path.replace(/^\//, ""), this.apiBaseUrl.toString().replace(/\/$/, "") + "/");
    const response = await this.requester(url, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "x-api-key": this.config.apiKey,
        accept: "application/json",
        ...(payload === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      timeoutMs: this.timeoutMs,
      ...(this.config.certificatePem ? { certificatePem: this.config.certificatePem } : {}),
      ...(this.config.privateKeyPem ? { privateKeyPem: this.config.privateKeyPem } : {}),
      ...(this.config.caPem ? { caPem: this.config.caPem } : {}),
    });
    if (response.statusCode < 200 || response.statusCode >= 300) throw new Error(`PI_SPI_API_HTTP_${response.statusCode}`);
    if (!response.body) return { data: {} as T, headers: response.headers, statusCode: response.statusCode };
    let data: T;
    try { data = JSON.parse(response.body) as T; } catch { throw new Error("PI_SPI_API_RESPONSE_INVALID"); }
    return { data, headers: response.headers, statusCode: response.statusCode };
  }

  async createReceiveAlias(command: PiSpiReceiveAliasCommand): Promise<PiSpiReceiveAlias> {
    const account = encodeURIComponent(this.config.accountNumber);
    const result = await this.api<ProviderApiResponse>("POST", `comptes/${account}/alias`, "alias.write", { type: "SHID" });
    const data = jsonObject(result.data, "PI_SPI_ALIAS_RESPONSE_INVALID");
    const alias = stringField(data.cle ?? data.alias ?? data.shid, "PI_SPI_ALIAS_RESPONSE_MISSING");
    return { participantId: this.config.participantId, alias, createdAt: new Date().toISOString() };
  }

  async sendPayment(command: PiSpiPaymentCommand): Promise<PiSpiPaymentResult> {
    const response = await this.api<ProviderApiResponse>("POST", this.config.paymentSendPath ?? "paiements", "paiement.write", {
      txId: command.transactionId,
      confirmation: false,
      beneficiaireAlias: command.payeeAlias,
      montant: safeAmount(command.amountMinor),
      ...(command.remittanceInformation ? { motif: command.remittanceInformation } : {}),
    });
    return makePaymentResult(response.data, this.config.participantId, command.transactionId);
  }

  async requestPayment(command: PiSpiPaymentRequestCommand): Promise<PiSpiPaymentResult> {
    const response = await this.api<ProviderApiResponse>("POST", "demandes-paiements", "demande_paiement.write", {
      txId: command.transactionId,
      confirmation: false,
      categorie: command.category ?? "500",
      payeurAlias: command.payerAlias,
      payeAlias: command.payeeAlias,
      montant: safeAmount(command.amountMinor),
    });
    return makePaymentResult(response.data, this.config.participantId, command.transactionId);
  }

  async sendBulkPayments(commands: readonly PiSpiPaymentCommand[], batchIdempotencyKey: string): Promise<readonly PiSpiPaymentResult[]> {
    if (commands.length === 0) throw new Error("PI_SPI_BATCH_EMPTY");
    const payerAlias = commands[0]?.payerAlias;
    if (!payerAlias || commands.some((command) => command.payerAlias !== payerAlias)) throw new Error("PI_SPI_BULK_COMMON_PAYER_ALIAS_REQUIRED");
    const response = await this.api<ProviderApiResponse>("POST", "paiements-groupes", "paiement_groupe.write", {
      instructionId: batchIdempotencyKey,
      payeurAlias: payerAlias,
      confirmation: false,
      motif: "T.Pay bulk payment",
      transactions: commands.map((command) => ({
        txId: command.transactionId,
        beneficiaireAlias: command.payeeAlias,
        montant: safeAmount(command.amountMinor),
        ...(command.remittanceInformation ? { motif: command.remittanceInformation } : {}),
      })),
    });
    const location = response.headers.location;
    if (typeof location !== "string" || !location.includes(batchIdempotencyKey)) throw new Error("PI_SPI_BULK_LOCATION_HEADER_MISSING");
    // The bulk API is asynchronous. Each item remains pending until a later status query confirms IRREVOCABLE.
    return commands.map((command) => ({
      participantId: this.config.participantId,
      providerReference: batchIdempotencyKey,
      transactionId: command.transactionId,
      status: "pending",
      observedAt: new Date().toISOString(),
    }));
  }

  async getPaymentStatus(transactionId: string): Promise<PiSpiPaymentResult> {
    const response = await this.api<ProviderApiResponse>("GET", `${this.config.paymentStatusPathPrefix ?? "paiements"}/${encodeURIComponent(transactionId)}`, "paiement.read");
    return makePaymentResult(response.data, this.config.participantId, transactionId);
  }
}

/** Verify the documented HMAC-SHA256 X-Signature over the exact raw request bytes. */
export function verifyPiSpiWebhookSignature(rawBody: Uint8Array, signatureHeader: string | undefined, secret: string): boolean {
  if (!signatureHeader || !secret || rawBody.byteLength > MAX_REQUEST_BYTES) return false;
  const suppliedHex = signatureHeader.startsWith("sha256=") ? signatureHeader.slice(7) : signatureHeader;
  if (!/^[a-f0-9]{64}$/i.test(suppliedHex)) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  const supplied = Buffer.from(suppliedHex, "hex");
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
