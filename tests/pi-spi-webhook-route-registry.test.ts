import assert from "node:assert/strict";
import test from "node:test";
import { createHmac } from "node:crypto";
import { PostgresPiSpiWebhookRouteRegistry, type PiSpiWebhookRouteDb } from "../packages/finance/src/pi-spi-webhook-route-registry.js";

class FakeDb implements PiSpiWebhookRouteDb {
  readonly calls: Array<{ sql: string; values: readonly unknown[] }> = [];
  constructor(private readonly responses: Array<{ rows: readonly Record<string, unknown>[]; rowCount: number | null }> = []) {}
  async query<T extends Record<string, unknown> = Record<string, unknown>>(sql: string, values: unknown[] = []) {
    this.calls.push({ sql, values });
    return (this.responses.shift() ?? { rows: [], rowCount: 0 }) as { rows: readonly T[]; rowCount: number | null };
  }
}
const identitySecret = "i".repeat(32);
const keys = [
  { version: "v1", secret: "a".repeat(32) },
  { version: "v2", secret: "b".repeat(32) },
] as const;

test("PI-SPI route registry requires a non-empty versioned HMAC keyring", () => {
  assert.throws(() => new PostgresPiSpiWebhookRouteRegistry(new FakeDb(), [], "v1", identitySecret), /PI_SPI_ROUTE_KEYRING_EMPTY/);
  assert.throws(() => new PostgresPiSpiWebhookRouteRegistry(new FakeDb(), [{ version: "v1", secret: "short" }], "v1", identitySecret), /PI_SPI_ROUTE_KEY_TOO_SHORT/);
  assert.throws(() => new PostgresPiSpiWebhookRouteRegistry(new FakeDb(), [...keys], "missing", identitySecret), /PI_SPI_ROUTE_CURRENT_KEY_MISSING/);
  assert.throws(() => new PostgresPiSpiWebhookRouteRegistry(new FakeDb(), [...keys], "v2", "short"), /PI_SPI_ROUTE_IDENTITY_KEY_TOO_SHORT/);
});

test("PI-SPI route registration uses a keyed digest and can be enlisted in the attempt transaction", async () => {
  const db = new FakeDb();
  const registry = new PostgresPiSpiWebhookRouteRegistry(db, [...keys], "v2", identitySecret);
  await registry.registerWithinTransaction({
    organizationId: "org-1", participantId: "participant-tg", transactionId: "TPAY-TX-1",
  });
  const identityDigest = createHmac("sha256", identitySecret)
    .update("T.PAY:PI-SPI:WEBHOOK-ROUTE-IDENTITY:v1\0")
    .update("participant-tg")
    .update("\0")
    .update("TPAY-TX-1")
    .digest("hex");
  const routeDigest = createHmac("sha256", "b".repeat(32))
    .update("T.PAY:PI-SPI:WEBHOOK-ROUTE:v1\0")
    .update("participant-tg")
    .update("\0")
    .update("TPAY-TX-1")
    .digest("hex");
  assert.match(db.calls[0]?.sql ?? "", /register_pi_spi_webhook_route/);
  assert.deepEqual(db.calls[0]?.values, [identityDigest, "v2", routeDigest, "org-1"]);
  assert.equal(JSON.stringify(db.calls[0]?.values).includes("TPAY-TX-1"), false);
});

test("PI-SPI route resolution tries every active key version and returns the unique organization", async () => {
  const db = new FakeDb([{ rows: [{ organization_id: "org-1" }], rowCount: 1 }]);
  const registry = new PostgresPiSpiWebhookRouteRegistry(db, [...keys], "v2", identitySecret);
  assert.equal(await registry.resolveOrganization("participant-tg", "TPAY-TX-1"), "org-1");
  assert.match(db.calls[0]?.sql ?? "", /resolve_pi_spi_webhook_organization/);
  assert.deepEqual(db.calls[0]?.values?.[0], ["v1", "v2"]);
  assert.equal((db.calls[0]?.values?.[1] as string[]).length, 2);
});

test("PI-SPI route resolution fails closed when key versions point to different organizations", async () => {
  const db = new FakeDb([{ rows: [{ organization_id: "org-1" }, { organization_id: "org-2" }], rowCount: 2 }]);
  const registry = new PostgresPiSpiWebhookRouteRegistry(db, [...keys], "v2", identitySecret);
  await assert.rejects(() => registry.resolveOrganization("participant-tg", "TPAY-TX-1"), /PI_SPI_ROUTE_AMBIGUOUS/);
});

test("PI-SPI route resolution returns null for an unknown provider transaction", async () => {
  const db = new FakeDb([{ rows: [], rowCount: 0 }]);
  const registry = new PostgresPiSpiWebhookRouteRegistry(db, [...keys], "v2", identitySecret);
  assert.equal(await registry.resolveOrganization("participant-tg", "UNKNOWN-TX"), null);
});
