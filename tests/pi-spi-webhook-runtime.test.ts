import assert from "node:assert/strict";
import test from "node:test";
import type { Pool } from "pg";
import { buildPiSpiWebhookRuntime, PiSpiRuntimeTransactionClient } from "../apps/api-server/src/pi-spi-webhook-runtime.js";

test("PI-SPI webhook runtime remains disabled unless explicitly enabled", async () => {
  const pool = {} as Pool;
  assert.equal(await buildPiSpiWebhookRuntime(pool, { TPAY_PI_SPI_WEBHOOK_ENABLED: "false" }), null);
  assert.equal(await buildPiSpiWebhookRuntime(pool, {}), null);
});

test("PI-SPI webhook runtime refuses activation without production transport and activation evidence", async () => {
  const pool = {} as Pool;
  await assert.rejects(
    () => buildPiSpiWebhookRuntime(pool, { TPAY_PI_SPI_WEBHOOK_ENABLED: "true" }),
    /PI_SPI_WEBHOOK_PRODUCTION_ACTIVATION_REQUIRED/,
  );
});

test("PI-SPI webhook runtime refuses sandbox transport even if the feature flag is enabled", async () => {
  const pool = {} as Pool;
  await assert.rejects(
    () => buildPiSpiWebhookRuntime(pool, {
      TPAY_PI_SPI_WEBHOOK_ENABLED: "true",
      PI_SPI_ENVIRONMENT: "sandbox",
      PI_SPI_ACTIVATION_STATE: "PRODUCTION",
    }),
    /PI_SPI_WEBHOOK_PRODUCTION_ACTIVATION_REQUIRED/,
  );
});

test("PI-SPI pooled transaction client rolls back before releasing a failed transaction", async () => {
  const calls: string[] = [];
  let released = false;
  const client = {
    async query(sql: string) {
      calls.push(sql);
      if (sql === "BROKEN QUERY") throw new Error("simulated database failure");
      return { rows: [], rowCount: 0 };
    },
    release() { released = true; },
  };
  const pool = { async connect() { return client; } } as unknown as Pool;
  const tx = new PiSpiRuntimeTransactionClient(pool);
  await tx.query("BEGIN");
  await assert.rejects(() => tx.query("BROKEN QUERY"), /simulated database failure/);
  assert.deepEqual(calls, ["BEGIN", "BROKEN QUERY", "ROLLBACK"]);
  assert.equal(released, true);
});

test("PI-SPI pooled transaction client rolls back an abandoned transaction on release", async () => {
  const calls: string[] = [];
  let released = false;
  const client = {
    async query(sql: string) { calls.push(sql); return { rows: [], rowCount: 0 }; },
    release() { released = true; },
  };
  const pool = { async connect() { return client; } } as unknown as Pool;
  const tx = new PiSpiRuntimeTransactionClient(pool);
  await tx.query("BEGIN");
  await tx.release();
  assert.deepEqual(calls, ["BEGIN", "ROLLBACK"]);
  assert.equal(released, true);
});
