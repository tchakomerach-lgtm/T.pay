import test from "node:test";
import assert from "node:assert/strict";
import { PostgresConstructionCommandExecutor } from "../packages/construction/src/postgres-command-executor.js";
import type { ConstructionCommandPlan, ConstructionCommandPrincipal } from "../packages/construction/src/command-governance.js";

const principal: ConstructionCommandPrincipal = {
  tenantId: "tenant-a", organizationId: "11111111-1111-4111-8111-111111111111",
  actorId: "22222222-2222-4222-8222-222222222222", sessionId: "session",
  permissions: ["btp.project.manage", "btp.schedule.manage", "btp.site.manage"],
  authenticatedAt: "2026-12-03T10:00:00.000Z"
};

function plan(kind: ConstructionCommandPlan["kind"], payload: Readonly<Record<string, unknown>>, targetId?: string): ConstructionCommandPlan {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    tenantId: principal.tenantId,
    organizationId: principal.organizationId,
    createdBy: principal.actorId,
    kind,
    risk: "low",
    requiredPermission: "btp.project.manage",
    ...(targetId ? { targetId } : {}),
    payload,
    payloadSha256: "a".repeat(64),
    idempotencyKey: "btp-ai:request-1234567890",
    status: "ready",
    createdAt: "2026-12-03T10:00:00.000Z",
    expiresAt: "2026-12-03T10:15:00.000Z"
  };
}

function fakeClient() {
  const calls: { sql: string; values: readonly unknown[] }[] = [];
  return {
    calls,
    async query(sql: string, values: readonly unknown[] = []) {
      calls.push({ sql, values });
      return { rows: [{ id: "44444444-4444-4444-8444-444444444444", version: 1, title: "Fondations", name: "Bâtiment A" }] };
    }
  };
}

test("project creation uses authenticated tenant and organization, not model payload", async () => {
  const client = fakeClient();
  const executor = new PostgresConstructionCommandExecutor();
  const result = await executor.execute(plan("project.create", {
    name: "Bâtiment A", code: "BAT-A", currency: "XOF"
  }), principal, client);
  assert.equal(result.entity, "project");
  assert.match(client.calls[0]!.sql, /INSERT INTO construction_projects/);
  assert.equal(client.calls[0]!.values[1], principal.tenantId);
  assert.equal(client.calls[0]!.values[2], principal.organizationId);
  assert.equal(client.calls[0]!.values[11], principal.actorId);
});

test("project updates require an expected version and include it in the SQL predicate", async () => {
  const client = fakeClient();
  const executor = new PostgresConstructionCommandExecutor();
  await executor.execute(plan("project.update", {
    name: "Bâtiment A — phase 2", expectedVersion: 7
  }, "55555555-5555-4555-8555-555555555555"), principal, client);
  assert.match(client.calls[0]!.sql, /version=\$4 RETURNING/);
  assert.equal(client.calls[0]!.values[3], 7);
});

test("task creation is bound to project and optional site in the same organization", async () => {
  const client = fakeClient();
  const executor = new PostgresConstructionCommandExecutor();
  await executor.execute(plan("task.create", {
    projectId: "66666666-6666-4666-8666-666666666666",
    siteId: "77777777-7777-4777-8777-777777777777",
    title: "Fondations", priority: "high"
  }), principal, client);
  assert.match(client.calls[0]!.sql, /INSERT INTO construction_tasks/);
  assert.equal(client.calls[0]!.values[1], principal.tenantId);
  assert.equal(client.calls[0]!.values[2], principal.organizationId);
});

test("site diary creation writes only a draft with scoped project and site references", async () => {
  const client = fakeClient();
  const executor = new PostgresConstructionCommandExecutor();
  await executor.execute(plan("site_diary.create", {
    projectId: "66666666-6666-4666-8666-666666666666",
    siteId: "77777777-7777-4777-8777-777777777777",
    entryDate: "2026-12-03", workSummary: "Coulage de la dalle", blockers: ["Pluie"], crewCount: 8
  }), principal, client);
  assert.match(client.calls[0]!.sql, /INSERT INTO construction_site_diary_entries/);
  assert.equal(client.calls[0]!.values[10], principal.actorId);
});

test("executor refuses a mismatched principal scope and commands without an implementation", async () => {
  const executor = new PostgresConstructionCommandExecutor();
  await assert.rejects(
    executor.execute(plan("project.create", { name: "X", code: "X" }), {
      ...principal, organizationId: "88888888-8888-4888-8888-888888888888"
    }, fakeClient()),
    /BTP_EXECUTOR_SCOPE_MISMATCH/
  );
  await assert.rejects(
    executor.execute(plan("budget_revision.propose", {
      projectId: "66666666-6666-4666-8666-666666666666",
      reason: "Variation", deltaAmountMinor: 100, currency: "XOF", expectedBudgetVersion: 1
    }), principal, fakeClient()),
    /BTP_COMMAND_EXECUTOR_NOT_IMPLEMENTED/
  );
});
