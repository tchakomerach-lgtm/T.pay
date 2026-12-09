import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { PiSpiBusinessGateway, type PiSpiBusinessTransport } from "../packages/finance/src/pi-spi-business.js";
import { PiSpiWebhookProcessor } from "../packages/finance/src/pi-spi-webhook-processor.js";
import type { PostgresProviderReplayStore } from "../packages/finance/src/provider-replay-store.js";
import type { PostgresPiSpiPaymentAttemptStore, PiSpiPaymentAttempt } from "../packages/finance/src/pi-spi-payment-attempt-store.js";
const secret = "pi-spi-webhook-test-secret";
const rawBody = Buffer.from(JSON.stringify({ eventId: "evt-001", txId: "TPAY-TX-1", statut: "IRREVOCABLE" }));
const signature = createHmac("sha256", secret).update(rawBody).digest("hex");
const evidence = { participantId: "participant-tg", contractVersion: "sandbox-v1", apiSpiSpecSha256: "a".repeat(64), apiBusinessSpecSha256: "a".repeat(64), effectiveAt: "2026-01-01T00:00:00Z", activationState: "SANDBOX_VALIDATED" as const };
function makeProcessor(options: { claimed?: boolean; failStatus?: boolean; context?: { organizationId?: string; participantId?: string } } = {}) {
  const calls: string[] = [];
  const replay = {
    claim: async (_org: string, _provider: string, _event: string, _hash: string, _at: string) => { calls.push("claim"); return options.claimed ?? true; },
  } as unknown as PostgresProviderReplayStore;
  const attempt: PiSpiPaymentAttempt = {
    id: "attempt-1", organizationId: "org-1", paymentIntentId: "intent-1", participantId: "participant-tg",
    transactionId: "TPAY-TX-1", idempotencyKey: "idem-001", requestHash: "b".repeat(64),
    amountMinor: 5000n, currency: "XOF", status: "provider_confirmed",
  };
  const attempts = {
    recordProviderResult: async () => { calls.push("record"); return attempt; },
  } as unknown as PostgresPiSpiPaymentAttemptStore;
  const transport: PiSpiBusinessTransport = {
    environment: "sandbox",
    createReceiveAlias: async () => ({ participantId: "participant-tg", alias: "alias-1", createdAt: "2026-12-09T00:00:00Z" }),
    sendPayment: async () => { throw new Error("not-used"); },
    requestPayment: async () => { throw new Error("not-used"); },
    sendBulkPayments: async () => [],
    getPaymentStatus: async (transactionId) => {
      calls.push("status");
      if (options.failStatus) throw new Error("provider unavailable");
      return { participantId: "participant-tg", providerReference: "E2E-1", transactionId, endToEndId: "E2E-1", status: "confirmed", observedAt: "2026-12-09T00:00:00Z" };
    },
  };
  const processor = new PiSpiWebhookProcessor({
    replayStore: replay,
    resolveContext: async (input) => { calls.push("resolve:" + input.transactionId + ":" + input.participantId + ":" + input.organizationId); return { organizationId: options.context?.organizationId ?? input.organizationId, participantId: options.context?.participantId ?? input.participantId }; },
    createGateway: () => new PiSpiBusinessGateway("org-1", evidence, transport),
    createAttemptStore: () => attempts,
  }, secret);
  return { processor, calls };
}
test("PI-SPI webhook verifies HMAC before context lookup or replay claim", async () => {
  const { processor, calls } = makeProcessor();
  await assert.rejects(() => processor.process({ rawBody, signatureHeader: "0".repeat(64), eventId: "evt-001", participantId: "participant-tg", organizationId: "org-1", receivedAt: "2026-12-09T00:00:00Z" }), /PI_SPI_WEBHOOK_SIGNATURE_INVALID/);
  assert.deepEqual(calls, []);
});
test("PI-SPI webhook resolves tenant server-side and queries authoritative provider status", async () => {
  const { processor, calls } = makeProcessor();
  const result = await processor.process({ rawBody, signatureHeader: signature, eventId: "evt-001", participantId: "participant-tg", organizationId: "org-1", receivedAt: "2026-12-09T00:00:00Z" });
  assert.equal(result.duplicate, false);
  assert.equal(result.attempt.status, "provider_confirmed");
  assert.deepEqual(calls, ["resolve:TPAY-TX-1:participant-tg:org-1", "claim", "status", "record"]);
});
test("PI-SPI duplicate webhook does not trust callback status and still rechecks provider status", async () => {
  const { processor, calls } = makeProcessor({ claimed: false });
  const result = await processor.process({ rawBody, signatureHeader: signature, eventId: "evt-001", participantId: "participant-tg", organizationId: "org-1", receivedAt: "2026-12-09T00:00:00Z" });
  assert.equal(result.duplicate, true);
  assert.deepEqual(calls, ["resolve:TPAY-TX-1:participant-tg:org-1", "claim", "status", "record"]);
});
test("PI-SPI webhook rejects event ID mismatch and missing transaction reference", async () => {
  const { processor } = makeProcessor();
  const mismatch = Buffer.from(JSON.stringify({ eventId: "evt-other", txId: "TPAY-TX-1" }));
  const mismatchSignature = createHmac("sha256", secret).update(mismatch).digest("hex");
  await assert.rejects(() => processor.process({ rawBody: mismatch, signatureHeader: mismatchSignature, eventId: "evt-001", participantId: "participant-tg", organizationId: "org-1", receivedAt: "2026-12-09T00:00:00Z" }), /PI_SPI_WEBHOOK_EVENT_ID_MISMATCH/);
  const missing = Buffer.from(JSON.stringify({ eventId: "evt-002" }));
  const missingSignature = createHmac("sha256", secret).update(missing).digest("hex");
  await assert.rejects(() => processor.process({ rawBody: missing, signatureHeader: missingSignature, eventId: "evt-002", participantId: "participant-tg", organizationId: "org-1", receivedAt: "2026-12-09T00:00:00Z" }), /PI_SPI_WEBHOOK_TX_ID_REQUIRED/);
});
test("PI-SPI webhook propagates status query failure without trusting callback as settled", async () => {
  const { processor, calls } = makeProcessor({ failStatus: true });
  await assert.rejects(() => processor.process({ rawBody, signatureHeader: signature, eventId: "evt-001", participantId: "participant-tg", organizationId: "org-1", receivedAt: "2026-12-09T00:00:00Z" }), /provider unavailable/);
  assert.deepEqual(calls, ["resolve:TPAY-TX-1:participant-tg:org-1", "claim", "status"]);
});

test("PI-SPI webhook refuses a queued event whose authenticated participant or organization differs from the stored attempt", async () => {
  const { processor, calls } = makeProcessor({ context: { participantId: "participant-tg" } });
  await assert.rejects(() => processor.process({
    rawBody, signatureHeader: signature, eventId: "evt-001",
    participantId: "other-participant", organizationId: "org-1",
    receivedAt: "2026-12-09T00:00:00Z"
  }), /PI_SPI_WEBHOOK_PARTICIPANT_CONTEXT_MISMATCH/);
  assert.deepEqual(calls, ["resolve:TPAY-TX-1:other-participant:org-1"]);
});

test("PI-SPI webhook rejects a stored attempt from another organization before replay or provider calls", async () => {
  const { processor, calls } = makeProcessor({ context: { organizationId: "org-other" } });
  await assert.rejects(() => processor.process({
    rawBody, signatureHeader: signature, eventId: "evt-001",
    participantId: "participant-tg", organizationId: "org-1",
    receivedAt: "2026-12-09T00:00:00Z"
  }), /PI_SPI_WEBHOOK_ORGANIZATION_CONTEXT_MISMATCH/);
  assert.deepEqual(calls, ["resolve:TPAY-TX-1:participant-tg:org-1"]);
});
