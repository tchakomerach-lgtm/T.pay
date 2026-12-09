import test from "node:test";
import assert from "node:assert/strict";
import { PostgresConstructionContextRepository } from "../packages/construction/src/postgres-context-repository.js";

test("BTP context repository scopes read-only facts by authenticated tenant and organization", async () => {
  const calls: { sql: string; values: readonly unknown[] }[] = [];
  const client = {
    async query(sql: string, values: readonly unknown[] = []) {
      calls.push({ sql, values });
      if (sql.includes("FROM construction_projects")) return { rows: [{ id: "p1", name: "Site A" }] };
      if (sql.includes("FROM construction_sites")) return { rows: [{ id: "s1", project_id: "p1", name: "Lot 1" }] };
      if (sql.includes("FROM construction_tasks")) return { rows: [{ id: "t1", project_id: "p1", title: "Fondations" }] };
      return { rows: [] };
    },
    release() {}
  };
  const repository = new PostgresConstructionContextRepository({
    async connect() { return client; }
  } as never);
  const facts = await repository.getAuthorizedFacts({
    tenantId: "tenant-1", organizationId: "org-1", actorId: "actor-1", sessionId: "session-1",
    permissions: ["btp.ai.use"], authenticatedAt: "2026-12-03T10:00:00.000Z"
  });
  assert.equal(facts.length, 3);
  assert.ok(calls.some(call => call.sql.includes("BEGIN READ ONLY")));
  assert.ok(calls.some(call => call.sql.includes("set_config('tpay.tenant_id'") && call.values[0] === "tenant-1" && call.values[1] === "org-1"));
  assert.ok(calls.filter(call => call.sql.includes("FROM construction_")).every(call => call.sql.includes("WHERE tenant_id=$1 AND organization_id=$2")));
  assert.ok(calls.some(call => call.sql.includes("LIMIT 15")));
});
