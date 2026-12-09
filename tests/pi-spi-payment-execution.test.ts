import test from "node:test";
import assert from "node:assert/strict";
import { PiSpiBusinessGateway, type PiSpiBusinessTransport, type PiSpiPaymentCommand, type PiSpiPaymentResult } from "../packages/finance/src/pi-spi-business.js";
import { PiSpiPaymentExecutionService } from "../packages/finance/src/pi-spi-payment-execution.js";
import type { PostgresPiSpiPaymentAttemptStore, PiSpiPaymentAttempt, PiSpiPaymentAttemptReservation } from "../packages/finance/src/pi-spi-payment-attempt-store.js";
import type { PaymentIntent } from "../packages/finance/src/payment-intent.js";
const evidence = { participantId: "participant-tg", contractVersion: "sandbox-v1", apiBusinessSpecSha256: "a".repeat(64), effectiveAt: "2026-01-01T00:00:00Z", activationState: "SANDBOX_VALIDATED" as const };
const intent: PaymentIntent = {
  id: "intent-1", organizationId: "org-1", idempotencyKey: "idem-0001", payloadHash: "b".repeat(64),
  payerAccountId: "payer-account", payeeAccountId: "payee-account", amountMinor: 5000n, currency: "XOF",
  state: "approved", requiresHumanApproval: true, approvedBy: "approver-1", approvedAt: "2026-12-09T00:00:00Z",
  createdAt: "2026-12-09T00:00:00Z", updatedAt: "2026-12-09T00:00:00Z",
};
const providerResult: PiSpiPaymentResult = {
  participantId: "participant-tg", providerReference: "E2E-1", transactionId: "TPAY-TX-1",
  endToEndId: "E2E-1", status: "pending", observedAt: "2026-12-09T00:00:00Z",
};
function transport(send: (command: PiSpiPaymentCommand) => Promise<PiSpiPaymentResult> = async () => providerResult): PiSpiBusinessTransport {
  return {
    environment: "sandbox",
    createReceiveAlias: async () => ({ participantId: "participant-tg", alias: "alias-1", createdAt: "2026-12-09T00:00:00Z" }),
    sendPayment: send,
    requestPayment: async () => providerResult,
    sendBulkPayments: async () => [],
    getPaymentStatus: async () => ({ ...providerResult, status: "confirmed" }),
  };
}
function attempt(status: PiSpiPaymentAttempt["status"] = "created"): PiSpiPaymentAttempt {
  return {
    id: "attempt-1", organizationId: "org-1", paymentIntentId: "intent-1", participantId: "participant-tg",
    transactionId: "TPAY-TX-1", idempotencyKey: "idem-0001", requestHash: "b".repeat(64),
    amountMinor: 5000n, currency: "XOF", status,
  };
}
function store(replayed = false, initialStatus: PiSpiPaymentAttempt["status"] = "created") {
  const calls: string[] = [];
  const fake = {
    reserve: async (): Promise<PiSpiPaymentAttemptReservation> => { calls.push("reserve"); return { attempt: attempt(initialStatus), replayed }; },
    recordProviderResult: async (): Promise<PiSpiPaymentAttempt> => { calls.push("record"); return attempt("provider_confirmed"); },
    markUnknown: async (): Promise<void> => { calls.push("unknown"); },
  };
  return { fake: fake as unknown as PostgresPiSpiPaymentAttemptStore, calls };
}
const input = {
  intent, participantId: "participant-tg", transactionId: "TPAY-TX-1", payerAlias: "payer-shid",
  payeeAlias: "payee-shid", now: "2026-12-09T00:00:00Z",
};
test("PI-SPI execution refuses unapproved payment intents before reservation", async () => {
  const db = store();
  const service = new PiSpiPaymentExecutionService(db.fake, new PiSpiBusinessGateway("org-1", evidence, transport()));
  await assert.rejects(() => service.execute({ ...input, intent: { ...intent, state: "pending_approval" } }), /PI_SPI_PAYMENT_INTENT_NOT_APPROVED/);
  assert.deepEqual(db.calls, []);
});
test("PI-SPI execution reserves before network call and records provider evidence only", async () => {
  const db = store();
  let sent = 0;
  const service = new PiSpiPaymentExecutionService(db.fake, new PiSpiBusinessGateway("org-1", evidence, transport(async () => { sent += 1; return providerResult; })));
  const result = await service.execute(input);
  assert.equal(sent, 1);
  assert.deepEqual(db.calls, ["reserve", "record"]);
  assert.equal(result.attempt.status, "provider_confirmed");
  assert.equal(result.replayed, false);
});
test("PI-SPI replay queries status instead of sending a second payment", async () => {
  const db = store(true);
  let sent = 0;
  const service = new PiSpiPaymentExecutionService(db.fake, new PiSpiBusinessGateway("org-1", evidence, transport(async () => { sent += 1; return providerResult; })));
  const result = await service.execute(input);
  assert.equal(sent, 0);
  assert.deepEqual(db.calls, ["reserve", "record"]);
  assert.equal(result.replayed, true);
});
test("PI-SPI timeout or provider error leaves durable unknown state and never retries blindly", async () => {
  const db = store();
  const service = new PiSpiPaymentExecutionService(db.fake, new PiSpiBusinessGateway("org-1", evidence, transport(async () => { throw new Error("network timeout"); })));
  await assert.rejects(() => service.execute(input), /PI_SPI_PROVIDER_OUTCOME_UNKNOWN_RECONCILIATION_REQUIRED/);
  assert.deepEqual(db.calls, ["reserve", "unknown"]);
});
test("PI-SPI already confirmed attempt is returned without another provider call", async () => {
  const db = store(true, "provider_confirmed");
  let sent = 0;
  const service = new PiSpiPaymentExecutionService(db.fake, new PiSpiBusinessGateway("org-1", evidence, transport(async () => { sent += 1; return providerResult; })));
  const result = await service.execute(input);
  assert.equal(sent, 0);
  assert.deepEqual(db.calls, ["reserve"]);
  assert.equal(result.attempt.status, "provider_confirmed");
});
