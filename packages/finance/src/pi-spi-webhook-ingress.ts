import { createServer, type Server } from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import type { TLSSocket } from "node:tls";
import { verifyPiSpiWebhookSignature } from "./pi-spi-http-transport.js";
import type { PostgresPiSpiWebhookInbox } from "./pi-spi-webhook-inbox.js";

export interface PiSpiWebhookIngressConfig {
  readonly key: Buffer;
  readonly cert: Buffer;
  readonly ca: Buffer;
  readonly webhookSecret: string;
  /** SHA-256 certificate fingerprint -> participant ID, provisioned out of band. */
  readonly trustedCertificateParticipants: ReadonlyMap<string,string>;
  readonly maxBodyBytes?: number;
}
export interface PiSpiWebhookIngressDependencies {
  readonly inbox?: PostgresPiSpiWebhookInbox;
  /** Create an isolated transaction client per concurrent request. */
  readonly createInbox?: () => PostgresPiSpiWebhookInbox;
  readonly resolveOrganization: (participantId: string, transactionId: string) => Promise<string | null>;
  readonly now?: () => Date;
}
function respond(res: ServerResponse, status: number): void {
  res.statusCode = status;
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Length", "0");
  res.end();
}
function fingerprint(socket: TLSSocket): string | null {
  const cert = socket.getPeerCertificate(true);
  if (!socket.authorized || !cert || !cert.raw) return null;
  return createHash("sha256").update(cert.raw).digest("hex").toUpperCase();
}
async function readRawBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += part.length;
    if (size > maxBytes) throw new Error("PI_SPI_WEBHOOK_TOO_LARGE");
    chunks.push(part);
  }
  return Buffer.concat(chunks, size);
}
function parseWebhookIdentity(raw: Buffer): { transactionId: string; eventId?: string } | null {
  try {
    const value: unknown = JSON.parse(raw.toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const body = value as Record<string,unknown>;
    const transactionId = body.txId;
    const eventId = body.eventId;
    if (typeof transactionId !== "string" || !/^[A-Za-z0-9._:-]{1,200}$/.test(transactionId)) return null;
    if (eventId !== undefined && (typeof eventId !== "string" || !/^[A-Za-z0-9._:-]{1,200}$/.test(eventId))) return null;
    return { transactionId, ...(typeof eventId === "string" ? { eventId } : {}) };
  } catch { return null; }
}

/** Dedicated BCEAO webhook listener. A 204 is returned only after durable inbox commit. */
export function createPiSpiWebhookIngressServer(
  tls: { key: Buffer; cert: Buffer; ca: Buffer },
  config: Omit<PiSpiWebhookIngressConfig,"key"|"cert"|"ca">,
  dependencies: PiSpiWebhookIngressDependencies
): Server {
  if (!config.webhookSecret) throw new Error("PI_SPI_WEBHOOK_SECRET_REQUIRED");
  if (!dependencies.inbox && !dependencies.createInbox) throw new Error("PI_SPI_WEBHOOK_INBOX_REQUIRED");
  if (config.trustedCertificateParticipants.size === 0) throw new Error("PI_SPI_MTLS_TRUST_ALLOWLIST_REQUIRED");
  const maxBytes = config.maxBodyBytes ?? 1_048_576;
  if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > 1_048_576) throw new Error("PI_SPI_WEBHOOK_BODY_LIMIT_INVALID");
  const server = createServer({
    key: tls.key, cert: tls.cert, ca: tls.ca,
    requestCert: true, rejectUnauthorized: true, minVersion: "TLSv1.2"
  }, async (req, res) => {
    if (req.method !== "POST" || req.url !== "/v1/webhooks/pi-spi") { respond(res,404); return; }
    const peer = fingerprint(req.socket as TLSSocket);
    if (!peer) { respond(res, 401); return; }
    const participantId = config.trustedCertificateParticipants.get(peer);
    if (!participantId) { respond(res, 403); return; }
    const headerEventId = String(req.headers["x-event-id"] ?? "");
    const signature = String(req.headers["x-signature"] ?? "");
    if (!signature || signature.length > 512) { respond(res,400); return; }
    if (req.headers["content-type"] && !/^application\/json(?:\s*;|$)/i.test(String(req.headers["content-type"]))) { respond(res,415); return; }
    try {
      const raw = await readRawBody(req,maxBytes);
      if (!verifyPiSpiWebhookSignature(raw,signature,config.webhookSecret)) { respond(res,401); return; }
      const identity = parseWebhookIdentity(raw);
      if (!identity) { respond(res,400); return; }
      const eventId = headerEventId || identity.eventId || "";
      if (!/^[A-Za-z0-9._:-]{1,200}$/.test(eventId) || (identity.eventId && identity.eventId !== eventId)) { respond(res,400); return; }
      const transactionId = identity.transactionId;
      const organizationId = await dependencies.resolveOrganization(participantId,transactionId);
      if (!organizationId) { respond(res,404); return; }
      const now = (dependencies.now ?? (()=>new Date()))().toISOString();
      const inbox = dependencies.createInbox?.() ?? dependencies.inbox;
      if (!inbox) throw new Error("PI_SPI_WEBHOOK_INBOX_REQUIRED");
      const result = await inbox.enqueue({
        organizationId,participantId,eventId,transactionId,rawPayload:raw,
        signatureHeader:signature,certificateFingerprintSha256:peer,receivedAt:now
      });
      if (result.conflict) { respond(res,409); return; }
      // Duplicates with identical bytes are idempotently acknowledged after checking durable state.
      respond(res,204);
    } catch (error) {
      respond(res, error instanceof Error && error.message === "PI_SPI_WEBHOOK_TOO_LARGE" ? 413 : 503);
    }
  });
  server.requestTimeout = 5_000;
  server.headersTimeout = 4_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 50;
  return server;
}
