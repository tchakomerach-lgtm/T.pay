import type { MicrofinanceFieldEvent, PostgresMicrofinanceRealtimeStore } from "./realtime-store.js";

export type MicrofinancePublishOutcome = "SENT" | "RETRY" | "DEAD";
export interface MicrofinanceRealtimePublisher {
  publish(event: MicrofinanceFieldEvent): Promise<MicrofinancePublishOutcome>;
}
export type MicrofinanceDispatchOutcome = "SENT" | "RETRY" | "DEAD" | "IDLE" | "LEASE_LOST";
export type MicrofinanceDispatchStore = Pick<PostgresMicrofinanceRealtimeStore, "claimNext" | "settleClaim">;

export interface MicrofinanceDispatcherOptions {
  workerId: string;
  leaseSeconds?: number;
  maxAttempts?: number;
  batchSize?: number;
  now?: () => Date;
}

/**
 * Durable outbox worker. PostgreSQL owns leases/retries; the publisher must be
 * idempotent on (organizationId, streamSequence). A process crash after publish
 * but before settle can redeliver the same event, so consumers must deduplicate.
 */
export class MicrofinanceRealtimeDispatcher {
  private readonly leaseSeconds: number;
  private readonly maxAttempts: number;
  private readonly batchSize: number;
  private readonly now: () => Date;

  constructor(
    private readonly store: MicrofinanceDispatchStore,
    private readonly publisher: MicrofinanceRealtimePublisher,
    private readonly options: MicrofinanceDispatcherOptions
  ) {
    if (!options.workerId || options.workerId.length > 128) throw new Error("MF_DISPATCH_WORKER_INVALID");
    this.leaseSeconds = options.leaseSeconds ?? 30;
    this.maxAttempts = options.maxAttempts ?? 12;
    this.batchSize = options.batchSize ?? 25;
    this.now = options.now ?? (() => new Date());
    if (!Number.isInteger(this.leaseSeconds) || this.leaseSeconds < 1 ||
        !Number.isInteger(this.maxAttempts) || this.maxAttempts < 1 ||
        !Number.isInteger(this.batchSize) || this.batchSize < 1 || this.batchSize > 250) {
      throw new Error("MF_DISPATCH_OPTIONS_INVALID");
    }
  }

  async dispatchOne(organizationId: string): Promise<MicrofinanceDispatchOutcome> {
    const claimedAt = this.now().toISOString();
    const event = await this.store.claimNext(
      organizationId, this.options.workerId, claimedAt, this.leaseSeconds, this.maxAttempts
    );
    if (!event) return "IDLE";

    let outcome: MicrofinancePublishOutcome = "RETRY";
    let errorCode: string | undefined;
    try {
      outcome = await this.publisher.publish(event);
    } catch {
      // Never persist raw provider errors; they can contain URLs, credentials or PII.
      errorCode = "PUBLISHER_UNAVAILABLE";
    }
    const settled = await this.store.settleClaim({
      eventId: event.id,
      organizationId,
      workerId: this.options.workerId,
      outcome,
      now: this.now().toISOString(),
      ...(errorCode ? { errorCode } : outcome === "RETRY" ? { errorCode: "PUBLISH_RETRY" } : {}),
      maxAttempts: this.maxAttempts
    });
    return settled ? outcome : "LEASE_LOST";
  }

  async dispatchBatch(organizationId: string): Promise<{
    processed: number; sent: number; retried: number; dead: number; leaseLost: number;
  }> {
    const result = { processed: 0, sent: 0, retried: 0, dead: 0, leaseLost: 0 };
    for (let index = 0; index < this.batchSize; index++) {
      const outcome = await this.dispatchOne(organizationId);
      if (outcome === "IDLE") break;
      result.processed++;
      if (outcome === "SENT") result.sent++;
      else if (outcome === "RETRY") result.retried++;
      else if (outcome === "DEAD") result.dead++;
      else if (outcome === "LEASE_LOST") result.leaseLost++;
    }
    return result;
  }
}
