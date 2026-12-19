import assert from "node:assert/strict";
import test from "node:test";
import { MicrofinanceRealtimeDispatcher, type MicrofinanceDispatchStore, type MicrofinancePublishOutcome } from "../packages/microfinance/src/realtime-dispatcher.js";
import type { MicrofinanceFieldEvent } from "../packages/microfinance/src/realtime-store.js";

const event: MicrofinanceFieldEvent = {
  id: "event-1", organizationId: "org-1", streamSequence: "1",
  eventType: "field.visit.recorded", aggregateId: "aggregate-1",
  correlationId: "correlation-1", occurredAt: "2026-12-13T00:00:00.000Z",
  payload: { visitId: "visit-1" }, payloadHash: "a".repeat(64)
};
function fixture(outcomes: MicrofinancePublishOutcome[], settled = true) {
  const claims: MicrofinanceFieldEvent[] = [event, ...outcomes.slice(1).map((_, i) => ({ ...event, id: "event-" + (i + 2), streamSequence: String(i + 2) }))];
  const published: string[] = [];
  const settlements: Array<Record<string, unknown>> = [];
  const store: MicrofinanceDispatchStore = {
    claimNext: async () => claims.shift(),
    settleClaim: async (input) => { settlements.push(input); return settled; }
  };
  const publisher = { publish: async (row: MicrofinanceFieldEvent) => {
    published.push(row.id);
    const index = Number(row.streamSequence) - 1;
    return outcomes[index] ?? "SENT";
  }};
  return { store, publisher, published, settlements };
}
const now = () => new Date("2026-12-13T00:01:00.000Z");

test("dispatcher claims and settles a published event", async () => {
  const f = fixture(["SENT"]);
  const worker = new MicrofinanceRealtimeDispatcher(f.store, f.publisher, { workerId: "mf-worker-01", now });
  assert.equal(await worker.dispatchOne("org-1"), "SENT");
  assert.deepEqual(f.published, ["event-1"]);
  assert.equal(f.settlements[0]?.outcome, "SENT");
  assert.equal(f.settlements[0]?.workerId, "mf-worker-01");
});

test("dispatcher stores a bounded retry code, never provider exception text", async () => {
  const f = fixture(["RETRY"]);
  const publisher = { publish: async () => { throw new Error("secret=provider-token"); } };
  const worker = new MicrofinanceRealtimeDispatcher(f.store, publisher, { workerId: "mf-worker-01", now });
  assert.equal(await worker.dispatchOne("org-1"), "RETRY");
  assert.equal(f.settlements[0]?.errorCode, "PUBLISHER_UNAVAILABLE");
  assert.equal(JSON.stringify(f.settlements).includes("provider-token"), false);
});

test("dispatcher reports a lost lease instead of claiming delivery", async () => {
  const f = fixture(["SENT"], false);
  const worker = new MicrofinanceRealtimeDispatcher(f.store, f.publisher, { workerId: "mf-worker-01", now });
  assert.equal(await worker.dispatchOne("org-1"), "LEASE_LOST");
});

test("dispatcher batch is bounded and stops when the outbox is empty", async () => {
  const f = fixture(["SENT", "RETRY", "DEAD"]);
  const worker = new MicrofinanceRealtimeDispatcher(f.store, f.publisher, { workerId: "mf-worker-01", batchSize: 5, now });
  assert.deepEqual(await worker.dispatchBatch("org-1"), { processed: 3, sent: 1, retried: 1, dead: 1, leaseLost: 0 });
});

test("dispatcher returns idle when no event is available", async () => {
  const store: MicrofinanceDispatchStore = {
    claimNext: async () => undefined,
    settleClaim: async () => { throw new Error("must not settle"); }
  };
  const worker = new MicrofinanceRealtimeDispatcher(store, { publish: async () => "SENT" }, { workerId: "mf-worker-01", now });
  assert.equal(await worker.dispatchOne("org-1"), "IDLE");
});

test("dispatcher rejects unsafe worker options", () => {
  const f = fixture(["SENT"]);
  assert.throws(() => new MicrofinanceRealtimeDispatcher(f.store, f.publisher, { workerId: "", now }), /MF_DISPATCH_WORKER_INVALID/);
  assert.throws(() => new MicrofinanceRealtimeDispatcher(f.store, f.publisher, { workerId: "worker", batchSize: 251, now }), /MF_DISPATCH_OPTIONS_INVALID/);
});
