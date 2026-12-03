import test from "node:test";
import assert from "node:assert/strict";
import { createSchoolApiServer } from "../packages/education/src/education-http.js";
import { SchoolRealtimeHub } from "../packages/education/src/school-realtime.js";
import type { ConstructionCommandPrincipal } from "../packages/construction/src/command-governance.js";

test("POST construction command route authenticates, enforces permission and passes server principal", async () => {
  const organizationId = "11111111-1111-4111-8111-111111111111";
  const actorId = "22222222-2222-4222-8222-222222222222";
  let received: { instruction: string; principal: ConstructionCommandPrincipal; requestId: string } | undefined;
  const server = createSchoolApiServer({
    db: {
      async query() { return { rows: [], rowCount: 1 }; }
    } as never,
    async authenticate() {
      return {
        principal: {
          userId: "33333333-3333-4333-8333-333333333333",
          organizationId,
          sessionId: "44444444-4444-4444-8444-444444444444",
          permissions: ["btp.ai.use"]
        },
        actorId,
        tenantId: "tenant-btp",
        session: {
          sessionId: "44444444-4444-4444-8444-444444444444",
          userId: "33333333-3333-4333-8333-333333333333",
          organizationId,
          createdAt: Date.now(),
          expiresAt: Date.now() + 60_000,
          assurance: "standard" as const
        }
      };
    },
    async syncClient() { throw new Error("NOT_USED"); },
    constructionCommands: {
      async handle(instruction, principal, requestId) {
        received = { instruction, principal, requestId };
        return { status: "executed", commandId: "55555555-5555-4555-8555-555555555555" };
      },
      async approve() { return { status: "executed" }; }
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("TEST_SERVER_ADDRESS_UNAVAILABLE");
  try {
    const response = await fetch("http://127.0.0.1:" + address.port + "/v1/construction/commands", {
      method: "POST",
      headers: {
        "authorization": "Bearer test-session",
        "content-type": "application/json",
        "x-idempotency-key": "request-1234567890"
      },
      body: JSON.stringify({ instruction: "Crée le chantier BAT-A" })
    });
    assert.equal(response.status, 200);
    assert.equal(received?.instruction, "Crée le chantier BAT-A");
    assert.equal(received?.requestId, "request-1234567890");
    assert.equal(received?.principal.actorId, actorId);
    assert.equal(received?.principal.organizationId, organizationId);
    assert.equal(received?.principal.tenantId, "tenant-btp");
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test("construction command API rejects callers without the AI permission", async () => {
  const organizationId = "11111111-1111-4111-8111-111111111111";
  const server = createSchoolApiServer({
    db: { async query() { return { rows: [], rowCount: 1 }; } } as never,
    async authenticate() {
      return {
        principal: {
          userId: "33333333-3333-4333-8333-333333333333",
          organizationId,
          sessionId: "44444444-4444-4444-8444-444444444444",
          permissions: []
        },
        tenantId: "tenant-btp",
        session: {
          sessionId: "44444444-4444-4444-8444-444444444444",
          userId: "33333333-3333-4333-8333-333333333333",
          organizationId,
          createdAt: Date.now(),
          expiresAt: Date.now() + 60_000,
          assurance: "standard" as const
        }
      };
    },
    async syncClient() { throw new Error("NOT_USED"); },
    constructionCommands: {
      async handle() { throw new Error("MUST_NOT_EXECUTE"); },
      async approve() { throw new Error("MUST_NOT_EXECUTE"); }
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("TEST_SERVER_ADDRESS_UNAVAILABLE");
  try {
    const response = await fetch("http://127.0.0.1:" + address.port + "/v1/construction/commands", {
      method: "POST",
      headers: {
        "authorization": "Bearer test-session",
        "content-type": "application/json",
        "x-idempotency-key": "request-1234567890"
      },
      body: JSON.stringify({ instruction: "Crée un chantier" })
    });
    assert.equal(response.status, 403);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});


test("Construction SSE stream requires its dedicated permission and replays scoped durable events", async () => {
  const organizationId = "11111111-1111-4111-8111-111111111111";
  const tenantId = "tenant-btp";
  let replayScope: { tenantId: string; organizationId: string; cursor: bigint } | undefined;
  const server = createSchoolApiServer({
    db: { async query() { return { rows: [], rowCount: 1 }; } } as never,
    async authenticate() {
      return {
        principal: {
          userId: "33333333-3333-4333-8333-333333333333",
          organizationId,
          sessionId: "44444444-4444-4444-8444-444444444444",
          permissions: ["btp.realtime.read"]
        },
        tenantId,
        session: {
          sessionId: "44444444-4444-4444-8444-444444444444",
          userId: "33333333-3333-4333-8333-333333333333",
          organizationId,
          createdAt: Date.now(),
          expiresAt: Date.now() + 60_000,
          assurance: "standard" as const
        }
      };
    },
    async syncClient() { throw new Error("NOT_USED"); },
    realtime: new SchoolRealtimeHub(),
    realtimeStore: {
      async append() { return 1n; },
      async replay(scopeTenant, scopeOrganization, cursor) {
        replayScope = { tenantId: scopeTenant, organizationId: scopeOrganization, cursor };
        return { state: "OK" as const, events: [], oldestSequence: null, latestSequence: null };
      }
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("TEST_SERVER_ADDRESS_UNAVAILABLE");
  try {
    const response = await fetch("http://127.0.0.1:" + address.port + "/v1/construction/events/stream", {
      method: "GET",
      headers: {
        authorization: "Bearer test-session",
        "last-event-id": "0"
      }
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
    assert.deepEqual(replayScope, { tenantId, organizationId, cursor: 0n });
    await response.body?.cancel();
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
