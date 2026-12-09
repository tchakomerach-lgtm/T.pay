import { createHash } from "node:crypto";
import type { PostgresProviderReplayStore } from "./provider-replay-store.js";
import type { PiSpiBusinessGateway } from "./pi-spi-business.js";
import type { PiSpiPaymentAttempt, PostgresPiSpiPaymentAttemptStore } from "./pi-spi-payment-attempt-store.js";
import { verifyPiSpiWebhookSignature } from "./pi-spi-http-transport.js";

export interface PiSpiWebhookPaymentContext {
  readonly organizationId: string;
  readonly participantId: string;
}
export interface PiSpiWebhookProcessorDependencies {
  readonly replayStore: PostgresProviderReplayStore;
  readonly resolveContext: (input: { transactionId: string; participantId: string; organizationId: string }) => Promise<PiSpiWebhookPaymentContext>;
  readonly createGateway: (context: PiSpiWebhookPaymentContext) => PiSpiBusinessGateway;
  readonly createAttemptStore: (context: PiSpiWebhookPaymentContext) => PostgresPiSpiPaymentAttemptStore;
}
export interface PiSpiWebhookInput {
  /** Exact request bytes, before JSON parsing or body normalization. */
  readonly rawBody: Uint8Array;
  readonly signatureHeader?: string;
  readonly eventId: string;
  /** Authenticated participant resolved from the mTLS certificate at ingress. */
  readonly participantId: string;
  /** Organization resolved from the durable T.Pay payment attempt at ingress. */
  readonly organizationId: string;
  readonly receivedAt: string;
}
export interface PiSpiWebhookResult {
  readonly duplicate: boolean;
  readonly attempt: PiSpiPaymentAttempt;
}

/**
 * Processes a signed PI-SPI notification only after the HTTP listener has
 * authenticated the participant certificate with mTLS. It never trusts the
 * webhook status as settlement: it re-queries the API Business transaction.
 */
export class PiSpiWebhookProcessor {
  constructor(
    private readonly dependencies: PiSpiWebhookProcessorDependencies,
    private readonly webhookSecret: string,
  ) {
    if (!webhookSecret) throw new Error("PI_SPI_WEBHOOK_SECRET_REQUIRED");
  }

  async process(input: PiSpiWebhookInput): Promise<PiSpiWebhookResult> {
    if (!verifyPiSpiWebhookSignature(input.rawBody, input.signatureHeader, this.webhookSecret)) {
      throw new Error("PI_SPI_WEBHOOK_SIGNATURE_INVALID");
    }
    if (input.rawBody.byteLength > 1_048_576) throw new Error("PI_SPI_WEBHOOK_TOO_LARGE");
    let body: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(Buffer.from(input.rawBody).toString("utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not-object");
      body = parsed as Record<string, unknown>;
    } catch {
      throw new Error("PI_SPI_WEBHOOK_BODY_INVALID");
    }
    const transactionId = typeof body.txId === "string" ? body.txId : "";
    if (!transactionId || transactionId.length > 200) throw new Error("PI_SPI_WEBHOOK_TX_ID_REQUIRED");
    if (typeof body.eventId === "string" && body.eventId !== input.eventId) throw new Error("PI_SPI_WEBHOOK_EVENT_ID_MISMATCH");
    if (!input.eventId || input.eventId.length > 200) throw new Error("PI_SPI_WEBHOOK_EVENT_ID_INVALID");

    // Organization and participant are resolved from T.Pay's own payment-attempt row,
    // never accepted from webhook JSON or a client-supplied tenant identifier.
    const context = await this.dependencies.resolveContext({
      transactionId,
      participantId: input.participantId,
      organizationId: input.organizationId,
    });
    if (!context.organizationId || !context.participantId) throw new Error("PI_SPI_WEBHOOK_CONTEXT_NOT_FOUND");
    // Bind the queued event to the exact mTLS participant and tenant resolved at ingress.
    // This prevents a valid participant from probing or advancing another participant's txId.
    if (context.participantId !== input.participantId) throw new Error("PI_SPI_WEBHOOK_PARTICIPANT_CONTEXT_MISMATCH");
    if (context.organizationId !== input.organizationId) throw new Error("PI_SPI_WEBHOOK_ORGANIZATION_CONTEXT_MISMATCH");
    const providerId = `PI-SPI:${context.participantId}`;
    if (providerId.length > 64) throw new Error("PI_SPI_WEBHOOK_PARTICIPANT_ID_INVALID");
    const payloadHash = createHash("sha256").update(input.rawBody).digest("hex");
    const claimed = await this.dependencies.replayStore.claim(
      context.organizationId, providerId, input.eventId, payloadHash, input.receivedAt,
    );

    // Even a duplicate event triggers a status query, so a previous transient
    // failure after claiming cannot permanently strand the attempt.
    const status = await this.dependencies.createGateway(context).getPaymentStatus(transactionId);
    const attempt = await this.dependencies.createAttemptStore(context).recordProviderResult({
      organizationId: context.organizationId,
      participantId: context.participantId,
      transactionId,
      result: status,
      now: input.receivedAt,
    });
    return { duplicate: !claimed, attempt };
  }
}
