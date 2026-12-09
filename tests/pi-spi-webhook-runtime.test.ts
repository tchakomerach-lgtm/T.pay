import assert from "node:assert/strict";
import test from "node:test";
import type { Pool } from "pg";
import { buildPiSpiWebhookRuntime } from "../apps/api-server/src/pi-spi-webhook-runtime.js";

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
