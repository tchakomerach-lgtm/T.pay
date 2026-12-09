import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  PiSpiApiBusinessHttpTransport,
  createPiSpiApiBusinessConfigFromEnv,
  verifyPiSpiWebhookSignature,
  type PiSpiApiBusinessConfig,
  type PiSpiHttpRequester,
  type PiSpiHttpResponse,
  type PiSpiHttpRequest,
} from "../packages/finance/src/pi-spi-http-transport.js";
const config: PiSpiApiBusinessConfig = {
  environment: "sandbox",
  apiBaseUrl: "https://sandbox.api.pi-bceao.com/piz/v1",
  tokenUrl: "https://piz-simulateur-business-dev.auth.eu-west-1.amazoncognito.com/oauth2/token",
  clientId: "sandbox-client",
  clientSecret: "sandbox-secret",
  apiKey: "sandbox-api-key",
  accountNumber: "business-account-01",
  participantId: "sandbox-participant",
  scopePrefix: "piz/",
};
function response(statusCode: number, body = "", headers: Record<string, string> = {}): PiSpiHttpResponse {
  return { statusCode, body, headers };
}
function fakeRequester(handler: (url: URL, request: PiSpiHttpRequest) => PiSpiHttpResponse | Promise<PiSpiHttpResponse>) {
  const calls: Array<{ url: URL; request: PiSpiHttpRequest }> = [];
  const requester: PiSpiHttpRequester = async (url, request) => {
    calls.push({ url, request });
    return handler(url, request);
  };
  return { requester, calls };
}
test("PI-SPI obtains scoped OAuth token and sends a payment using the documented sandbox contract", async () => {
  const fake = fakeRequester((url, request) => {
    if (url.hostname.includes("auth.")) return response(200, JSON.stringify({ access_token: "sandbox-access-token-123", expires_in: 3600 }));
    return response(200, JSON.stringify({ txId: "TPAY-TX-001", endToEndId: "E2E-001", statut: "ENVOYE" }));
  });
  const transport = new PiSpiApiBusinessHttpTransport(config, fake.requester);
  const result = await transport.sendPayment({
    organizationId: "org-1", idempotencyKey: "idem-001", amountMinor: 12500n, currency: "XOF",
    payerAlias: "payer-shid", payeeAlias: "payee-shid", transactionId: "TPAY-TX-001",
  });
  assert.equal(result.transactionId, "TPAY-TX-001");
  assert.equal(result.endToEndId, "E2E-001");
  assert.equal(result.status, "pending");
  assert.equal(fake.calls.length, 2);
  assert.equal(fake.calls[0]?.url.href, config.tokenUrl);
  assert.match(fake.calls[0]?.request.body ?? "", /scope=piz%2Fpaiement.write/);
  assert.equal(fake.calls[1]?.url.href, "https://sandbox.api.pi-bceao.com/piz/v1/paiements");
  assert.equal(fake.calls[1]?.request.headers["x-api-key"], "sandbox-api-key");
  assert.equal(fake.calls[1]?.request.headers.authorization, "Bearer sandbox-access-token-123");
  const body = JSON.parse(fake.calls[1]?.request.body ?? "{}") as Record<string, unknown>;
  assert.equal(body.txId, "TPAY-TX-001");
  assert.equal(body.montant, 12500);
  assert.equal(body.confirmation, false);
  assert.equal(body.beneficiaireAlias, "payee-shid");
});
test("PI-SPI token is cached and not requested again for subsequent operations", async () => {
  let tokenCalls = 0;
  const fake = fakeRequester((url) => {
    if (url.hostname.includes("auth.")) { tokenCalls += 1; return response(200, JSON.stringify({ access_token: "sandbox-access-token-123", expires_in: 3600 })); }
    return response(200, JSON.stringify({ txId: "TPAY-TX-002", statut: "IRREVOCABLE", endToEndId: "E2E-002" }));
  });
  const transport = new PiSpiApiBusinessHttpTransport(config, fake.requester);
  const command = { organizationId: "org-1", idempotencyKey: "idem-002", amountMinor: 1000n, currency: "XOF" as const, payeeAlias: "payee-shid", transactionId: "TPAY-TX-002" };
  assert.equal((await transport.sendPayment(command)).status, "confirmed");
  assert.equal((await transport.getPaymentStatus("TPAY-TX-002")).status, "confirmed");
  assert.equal(tokenCalls, 1);
});
test("PI-SPI Request-to-Pay and account alias use their documented API Business routes", async () => {
  const fake = fakeRequester((url) => {
    if (url.hostname.includes("auth.")) return response(200, JSON.stringify({ access_token: "sandbox-access-token-123", expires_in: 3600 }));
    if (url.pathname.endsWith("/alias")) return response(201, JSON.stringify({ cle: "alias-generated-uuid" }));
    return response(200, JSON.stringify({ txId: "TPAY-RTP-001", statut: "ENVOYE", endToEndId: "E2E-RTP-001" }));
  });
  const transport = new PiSpiApiBusinessHttpTransport(config, fake.requester);
  const alias = await transport.createReceiveAlias({ organizationId: "org-1", customerReference: "customer-1", idempotencyKey: "alias-idem-1" });
  assert.equal(alias.alias, "alias-generated-uuid");
  const result = await transport.requestPayment({
    organizationId: "org-1", idempotencyKey: "rtp-idem-1", amountMinor: 3000n, currency: "XOF",
    payerAlias: "customer-shid", payeeAlias: "business-shid", transactionId: "TPAY-RTP-001",
  });
  assert.equal(result.status, "pending");
  const request = fake.calls.find((call) => call.url.pathname.endsWith("/demandes-paiements"));
  assert.ok(request);
  const body = JSON.parse(request.request.body ?? "{}") as Record<string, unknown>;
  assert.equal(body.categorie, "500");
  assert.equal(body.payeurAlias, "customer-shid");
  assert.equal(body.payeAlias, "business-shid");
});
test("PI-SPI bulk is submitted asynchronously and remains pending until status confirmation", async () => {
  const fake = fakeRequester((url) => {
    if (url.hostname.includes("auth.")) return response(200, JSON.stringify({ access_token: "sandbox-access-token-123", expires_in: 3600 }));
    return response(202, "", { location: "/paiements-groupes/BATCH-001" });
  });
  const transport = new PiSpiApiBusinessHttpTransport(config, fake.requester);
  const command = { organizationId: "org-1", idempotencyKey: "idem-bulk-1", amountMinor: 1000n, currency: "XOF" as const, payerAlias: "business-shid", payeeAlias: "staff-shid", transactionId: "PAY-001" };
  const result = await transport.sendBulkPayments([command], "BATCH-001");
  assert.equal(result.length, 1);
  assert.equal(result[0]?.status, "pending");
  assert.equal(fake.calls[1]?.url.pathname, "/piz/v1/paiements-groupes");
});
test("PI-SPI refuses insecure endpoints, missing mTLS production material and bad provider responses", async () => {
  assert.throws(() => new PiSpiApiBusinessHttpTransport({ ...config, apiBaseUrl: "http://localhost" }), /PI_SPI_CONFIG_API_BASE_URL_MUST_BE_HTTPS/);
  assert.throws(() => new PiSpiApiBusinessHttpTransport({ ...config, paymentSendPath: "https://attacker.example/collect" }), /PI_SPI_API_PATH_INVALID/);
  assert.throws(() => new PiSpiApiBusinessHttpTransport({ ...config, environment: "production" }), /PI_SPI_PRODUCTION_MTLS_REQUIRED/);
  const fake = fakeRequester((url) => url.hostname.includes("auth.")
    ? response(200, JSON.stringify({ access_token: "sandbox-access-token-123", expires_in: 3600 }))
    : response(200, JSON.stringify({ txId: "OTHER-TX", statut: "ENVOYE" })));
  const transport = new PiSpiApiBusinessHttpTransport(config, fake.requester);
  await assert.rejects(() => transport.sendPayment({
    organizationId: "org-1", idempotencyKey: "idem-003", amountMinor: 100n, currency: "XOF",
    payeeAlias: "payee-shid", transactionId: "EXPECTED-TX",
  }), /PI_SPI_RESPONSE_TX_ID_MISMATCH/);
});
test("PI-SPI webhook HMAC verifies exact raw bytes and rejects altered payloads", () => {
  const raw = Buffer.from('{"txId":"TPAY-001","statut":"IRREVOCABLE"}');
  const secret = "webhook-secret-for-test";
  const signature = createHmac("sha256", secret).update(raw).digest("hex");
  assert.equal(verifyPiSpiWebhookSignature(raw, signature, secret), true);
  assert.equal(verifyPiSpiWebhookSignature(Buffer.from(raw.toString() + " "), signature, secret), false);
  assert.equal(verifyPiSpiWebhookSignature(raw, undefined, secret), false);
});
test("PI-SPI environment configuration defaults to sandbox and requires explicit production credentials", () => {
  const env = {
    PI_SPI_CLIENT_ID: "client", PI_SPI_CLIENT_SECRET: "secret", PI_SPI_API_KEY: "key",
    PI_SPI_ACCOUNT_NUMBER: "account", PI_SPI_PARTICIPANT_ID: "participant",
  } as NodeJS.ProcessEnv;
  assert.equal(createPiSpiApiBusinessConfigFromEnv(env).environment, "sandbox");
  assert.throws(() => createPiSpiApiBusinessConfigFromEnv({ ...env, PI_SPI_ENVIRONMENT: "production" }), /PI_SPI_CONFIG_API_BASE_URL_REQUIRED/);
  assert.throws(() => createPiSpiApiBusinessConfigFromEnv({ ...env, PI_SPI_ENVIRONMENT: "production", PI_SPI_API_BASE_URL: "https://api.example.test", PI_SPI_TOKEN_URL: "https://auth.example.test" }), /PI_SPI_PRODUCTION_MTLS_REQUIRED/);
});
