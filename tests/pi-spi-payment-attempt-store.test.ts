import test from "node:test";
import assert from "node:assert/strict";
import { PostgresPiSpiPaymentAttemptStore, type PiSpiAttemptDbClient, type PiSpiAttemptDbResult } from "../packages/finance/src/pi-spi-payment-attempt-store.js";
import type { PiSpiPaymentResult } from "../packages/finance/src/pi-spi-business.js";
type Row = Record<string, unknown>;
class FakeDb implements PiSpiAttemptDbClient {
  readonly calls: Array<{ sql: string; values: readonly unknown[] }> = [];
  constructor(private readonly handlers: Array<(sql: string, values: readonly unknown[]) => PiSpiAttemptDbResult> = []) {}
  async query<T extends Record<string, unknown> = Record<string, unknown>>(sql: string, values: readonly unknown[] = []): Promise<PiSpiAttemptDbResult<T>> {
    this.calls.push({ sql, values });
    const handler = this.handlers.shift();
    return (handler ? handler(sql, values) : { rows: [], rowCount: 0 }) as PiSpiAttemptDbResult<T>;
  }
}
const row = (overrides: Partial<Row> = {}): Row => ({
  id: "attempt-1", organization_id: "org-1", payment_intent_id: "intent-1", participant_id: "bdm-tg",
  transaction_id: "TPAY-001", idempotency_key: "idem-001", request_hash: "a".repeat(64),
  amount_minor: "5000", currency: "XOF", status: "created", provider_reference: null, end_to_end_id: null, provider_status: null,
  ...overrides,
});
const routeRegistry = { registerWithinTransaction: async () => undefined };
const input = {
  organizationId: "org-1", paymentIntentId: "intent-1", participantId: "bdm-tg",
  transactionId: "TPAY-001", idempotencyKey: "idem-001", requestHash: "a".repeat(64),
  amountMinor: 5000n, currency: "XOF" as const, now: "2026-12-09T00:00:00.000Z",
};
test("PI-SPI attempt reservation binds organization and persists before provider call", async () => {
  const db = new FakeDb([
    () => ({ rows: [], rowCount: 0 }),
    () => ({ rows: [], rowCount: 0 }),
    () => ({ rows: [row()], rowCount: 1 }),
    () => ({ rows: [], rowCount: 0 }),
  ]);
  const result = await new PostgresPiSpiPaymentAttemptStore(db, routeRegistry).reserve(input);
  assert.equal(result.replayed, false);
  assert.equal(result.attempt.status, "created");
  assert.equal(db.calls[1]?.sql.includes("set_config('tpay.organization_id'"), true);
  assert.equal(db.calls[2]?.sql.includes("ON CONFLICT (organization_id,idempotency_key) DO NOTHING"), true);
  assert.equal(db.calls.at(-1)?.sql, "COMMIT");
});
test("PI-SPI attempt reservation registers its webhook route before commit", async () => {
  const db = new FakeDb([
    () => ({ rows: [], rowCount: 0 }),
    () => ({ rows: [], rowCount: 0 }),
    () => ({ rows: [row()], rowCount: 1 }),
    () => ({ rows: [], rowCount: 0 }),
  ]);
  const registered: unknown[] = [];
  const registrar = { registerWithinTransaction: async (value: unknown) => { registered.push(value); } };
  await new PostgresPiSpiPaymentAttemptStore(db, registrar).reserve(input);
  assert.deepEqual(registered, [{
    organizationId: input.organizationId,
    participantId: input.participantId,
    transactionId: input.transactionId,
  }]);
  assert.equal(db.calls.at(-1)?.sql, "COMMIT");
});
test("PI-SPI same idempotency key and same payload returns existing attempt", async () => {
  const db = new FakeDb([
    () => ({ rows: [], rowCount: 0 }),
    () => ({ rows: [], rowCount: 0 }),
    () => ({ rows: [], rowCount: 0 }),
    () => ({ rows: [row()], rowCount: 1 }),
    () => ({ rows: [], rowCount: 0 }),
  ]);
  const result = await new PostgresPiSpiPaymentAttemptStore(db, routeRegistry).reserve(input);
  assert.equal(result.replayed, true);
  assert.equal(result.attempt.id, "attempt-1");
  assert.equal(db.calls[3]?.sql.includes("FOR UPDATE"), true);
});
test("PI-SPI idempotency key cannot be reused with another payload", async () => {
  const db = new FakeDb([
    () => ({ rows: [], rowCount: 0 }),
    () => ({ rows: [], rowCount: 0 }),
    () => ({ rows: [], rowCount: 0 }),
    () => ({ rows: [row({ request_hash: "b".repeat(64) })], rowCount: 1 }),
    () => ({ rows: [], rowCount: 0 }),
  ]);
  await assert.rejects(() => new PostgresPiSpiPaymentAttemptStore(db, routeRegistry).reserve(input), /PI_SPI_IDEMPOTENCY_CONFLICT/);
  assert.equal(db.calls.at(-1)?.sql, "ROLLBACK");
});
test("PI-SPI provider confirmation is persisted as evidence and never writes the ledger", async () => {
  const db = new FakeDb([
    () => ({ rows: [], rowCount: 0 }), // BEGIN
    () => ({ rows: [], rowCount: 0 }), // tenant context
    () => ({ rows: [row({ status: "provider_confirmed", provider_reference: "E2E-001", end_to_end_id: "E2E-001", provider_status: "confirmed" })], rowCount: 1 }), // UPDATE ... RETURNING
    () => ({ rows: [], rowCount: 0 }), // COMMIT
  ]);
  const providerResult: PiSpiPaymentResult = {
    participantId: "bdm-tg", providerReference: "E2E-001", transactionId: "TPAY-001",
    endToEndId: "E2E-001", status: "confirmed", observedAt: "2026-12-09T00:00:00.000Z",
  };
  const result = await new PostgresPiSpiPaymentAttemptStore(db, routeRegistry).recordProviderResult({
    organizationId: "org-1", participantId: "bdm-tg", transactionId: "TPAY-001", result: providerResult, now: "2026-12-09T00:00:01.000Z",
  });
  assert.equal(result.status, "provider_confirmed");
  assert.equal(db.calls.some((call) => /ledger_transactions|ledger_lines/.test(call.sql)), false);
  assert.match(db.calls[2]?.sql ?? "", /provider_confirmed/);
});
test("PI-SPI result context mismatch is rejected before database mutation", async () => {
  const db = new FakeDb();
  const result: PiSpiPaymentResult = {
    participantId: "wrong-participant", providerReference: "ref", transactionId: "TPAY-001",
    status: "pending", observedAt: "2026-12-09T00:00:00.000Z",
  };
  await assert.rejects(() => new PostgresPiSpiPaymentAttemptStore(db, routeRegistry).recordProviderResult({
    organizationId: "org-1", participantId: "bdm-tg", transactionId: "TPAY-001", result, now: input.now,
  }), /PI_SPI_PROVIDER_RESULT_CONTEXT_MISMATCH/);
  assert.equal(db.calls.length, 0);
});
