import type { PostgresPiSpiWebhookInbox } from "./pi-spi-webhook-inbox.js";
import type { PiSpiWebhookProcessor } from "./pi-spi-webhook-processor.js";

export interface PiSpiWebhookWorkerResult {
  readonly claimed: boolean;
  readonly processed: boolean;
  readonly deadLettered?: boolean;
}

/** One-event worker tick. Run under a scheduler/worker process; never inside the webhook HTTP request. */
export class PiSpiWebhookInboxWorker {
  constructor(
    private readonly inbox: PostgresPiSpiWebhookInbox,
    private readonly processor: PiSpiWebhookProcessor,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async runOnce(organizationId: string, workerId: string): Promise<PiSpiWebhookWorkerResult> {
    const claimedAt = this.now().toISOString();
    const lease = await this.inbox.claim({ organizationId, workerId, now: claimedAt, leaseSeconds: 60 });
    if (!lease) return { claimed: false, processed: false };
    try {
      await this.processor.process({
        rawBody: lease.rawPayload,
        signatureHeader: lease.signatureHeader,
        eventId: lease.eventId,
        participantId: lease.participantId,
        organizationId: lease.organizationId,
        receivedAt: claimedAt,
      });
      await this.inbox.complete({ organizationId, id: lease.id, workerId: lease.leaseOwner, now: this.now().toISOString() });
      return { claimed: true, processed: true };
    } catch (error) {
      const code = error instanceof Error ? error.message : "PI_SPI_WEBHOOK_PROCESSING_FAILED";
      await this.inbox.retry({
        organizationId, id: lease.id, workerId: lease.leaseOwner, now: this.now().toISOString(),
        errorCode: code, maxAttempts: 12,
      });
      return { claimed: true, processed: false, deadLettered: lease.attempts >= 12 };
    }
  }
}
