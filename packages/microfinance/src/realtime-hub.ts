import type { MicrofinanceFieldEvent } from "./realtime-store.js";

export type MicrofinanceRealtimeMessage =
  | { kind: "event"; event: MicrofinanceFieldEvent }
  | { kind: "resync_required"; reason: "QUEUE_OVERFLOW" | "CURSOR_EXPIRED"; lastEventId: string | null };

export interface MicrofinanceRealtimeSubscriber {
  id: string;
  organizationId: string;
  send(message: MicrofinanceRealtimeMessage): void;
  close(): void;
}

/**
 * Process-local fanout only. PostgreSQL remains the durable source of truth;
 * clients recover missed messages through the replay endpoint on reconnect.
 */
export class MicrofinanceRealtimeHub {
  private readonly subscribers = new Map<string, MicrofinanceRealtimeSubscriber>();
  private readonly queues = new Map<string, number>();
  private readonly lastPublished = new Map<string, bigint>();

  constructor(private readonly maxQueue = 100) {
    if (!Number.isInteger(maxQueue) || maxQueue < 1 || maxQueue > 10_000) {
      throw new Error("MF_REALTIME_INVALID_QUEUE_LIMIT");
    }
  }

  ack(subscriberId: string): void {
    const depth = this.queues.get(subscriberId);
    if (depth !== undefined) this.queues.set(subscriberId, Math.max(0, depth - 1));
  }

  subscribe(subscriber: MicrofinanceRealtimeSubscriber): () => void {
    if (!subscriber.id || !subscriber.organizationId) throw new Error("MF_REALTIME_SUBSCRIBER_SCOPE_REQUIRED");
    if (this.subscribers.has(subscriber.id)) throw new Error("MF_REALTIME_DUPLICATE_SUBSCRIBER");
    this.subscribers.set(subscriber.id, subscriber);
    this.queues.set(subscriber.id, 0);
    return () => {
      this.subscribers.delete(subscriber.id);
      this.queues.delete(subscriber.id);
    };
  }

  publish(event: MicrofinanceFieldEvent): void {
    const sequence=BigInt(event.streamSequence);
    const previous=this.lastPublished.get(event.organizationId)??0n;
    if(sequence<=previous)return;
    this.lastPublished.set(event.organizationId,sequence);
    for (const [id, subscriber] of this.subscribers) {
      if (subscriber.organizationId !== event.organizationId) continue;
      const depth = (this.queues.get(id) ?? 0) + 1;
      if (depth > this.maxQueue) {
        try {
          subscriber.send({ kind: "resync_required", reason: "QUEUE_OVERFLOW", lastEventId: event.streamSequence });
        } catch {
          // A broken transport must not prevent fanout to other subscribers.
        } finally {
          try { subscriber.close(); } catch { /* Transport cleanup is best effort. */ }
          this.subscribers.delete(id);
          this.queues.delete(id);
        }
        continue;
      }
      this.queues.set(id, depth);
      try {
        subscriber.send({ kind: "event", event });
      } catch {
        try { subscriber.close(); } catch { /* Transport cleanup is best effort. */ }
        this.subscribers.delete(id);
        this.queues.delete(id);
      }
    }
  }
}

export function toMicrofinanceSseMessage(message: MicrofinanceRealtimeMessage): string {
  const id = message.kind === "event" ? message.event.streamSequence : "resync";
  return `id: ${id}\nevent: ${message.kind}\ndata: ${JSON.stringify(message)}\n\n`;
}
