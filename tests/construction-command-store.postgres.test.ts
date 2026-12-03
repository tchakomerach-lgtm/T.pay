import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { applyMigrations } from "../packages/finance/src/postgres-migrations.js";
import { ConstructionCommandGovernance, type ConstructionCommandPrincipal } from "../packages/construction/src/command-governance.js";
import { PostgresConstructionCommandStore } from "../packages/construction/src/postgres-command-store.js";
import { PostgresConstructionCommandExecutor } from "../packages/construction/src/postgres-command-executor.js";

const databaseUrl = process.env.TPAY_DATABASE_URL;

test("BTP-004 live PostgreSQL AI command executes, audits, replays idempotently and enforces optimistic version", {
  skip: !databaseUrl && "TPAY_DATABASE_URL is not configured"
}, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const admin = await pool.connect();
  const tenantId = "btp-runtime-" + randomUUID();
  const organizationId = randomUUID();
  const actorId = randomUUID();
  const projectCode = "AI-" + randomUUID().slice(0, 8);
  const requestId = "req-" + randomUUID();
  try {
    await applyMigrations(admin, pathToFileURL(join(process.cwd(), "migrations") + "/"));
    await admin.query("INSERT INTO organizations (id,name,status,created_at) VALUES ($1,'BTP AI runtime test','active',now())", [organizationId]);
    await admin.query("BEGIN");
    await admin.query("SELECT set_config('tpay.tenant_id',$1,true),set_config('tpay.organization_id',$2,true)", [tenantId, organizationId]);
    await admin.query("INSERT INTO tpay_tenants (id,status) VALUES ($1,'active')", [tenantId]);
    await admin.query("INSERT INTO tpay_organization_tenants (tenant_id,organization_id,status) VALUES ($1,$2,'active')", [tenantId, organizationId]);
    await admin.query("COMMIT");

    const principal: ConstructionCommandPrincipal = {
      tenantId, organizationId, actorId, sessionId: randomUUID(),
      permissions: ["btp.project.manage", "btp.schedule.manage", "btp.site.manage"],
      authenticatedAt: new Date().toISOString()
    };
    const store = new PostgresConstructionCommandStore(pool);
    await store.reserveAiRequest(tenantId, organizationId, actorId, "request-limit-123456789");
    await assert.rejects(
      store.reserveAiRequest(tenantId, organizationId, actorId, "request-limit-123456789"),
      /BTP_AI_REQUEST_REPLAY/
    );
    const executor = new PostgresConstructionCommandExecutor();
    const governance = new ConstructionCommandGovernance(store, executor, {
      now: () => new Date(),
      newId: randomUUID,
      newIdempotencyKey: () => "idem-" + randomUUID(),
      maxPayloadBytes: 8192,
      planLifetimeMs: 15 * 60_000,
      maxMfaAgeMs: 5 * 60_000
    });

    const createIntent = {
      kind: "project.create" as const,
      userInstruction: "Crée un chantier pilote",
      requestId,
      payload: { name: "Chantier pilote IA", code: projectCode, currency: "XOF" }
    };
    const created = await governance.submit(createIntent, principal);
    assert.equal(created.status, "executed");
    if (created.status !== "executed") throw new Error("BTP_PROJECT_CREATE_NOT_EXECUTED");
    const projectId = String(created.result.id);
    assert.ok(projectId);

    const replay = await governance.submit(createIntent, principal);
    assert.equal(replay.status, "executed");
    if (replay.status !== "executed") throw new Error("BTP_PROJECT_REPLAY_NOT_EXECUTED");
    assert.equal(replay.commandId, created.commandId);
    assert.equal(replay.result.id, created.result.id);

    const updated = await governance.submit({
      kind: "project.update",
      targetId: projectId,
      userInstruction: "Modifie le nom du chantier",
      requestId: "req-update-" + randomUUID(),
      payload: { name: "Chantier pilote IA — phase 2", expectedVersion: 1 }
    }, principal);
    assert.equal(updated.status, "executed");
    if (updated.status !== "executed") throw new Error("BTP_PROJECT_UPDATE_NOT_EXECUTED");
    assert.equal(updated.result.version, 2);

    await assert.rejects(
      governance.submit({
        kind: "project.update",
        targetId: projectId,
        userInstruction: "Réapplique une ancienne version",
        requestId: "req-stale-" + randomUUID(),
        payload: { name: "Stale update", expectedVersion: 1 }
      }, principal),
      /BTP_PROJECT_NOT_FOUND_OR_VERSION_CONFLICT/
    );

    const scoped = await pool.connect();
    try {
      await scoped.query("BEGIN");
      await scoped.query("SELECT set_config('tpay.tenant_id',$1,true),set_config('tpay.organization_id',$2,true)", [tenantId, organizationId]);
      const persisted = await scoped.query(
        "SELECT code,name,version FROM construction_projects WHERE tenant_id=$1 AND organization_id=$2 AND id=$3",
        [tenantId, organizationId, projectId]
      );
      assert.deepEqual(persisted.rows[0], { code: projectCode, name: "Chantier pilote IA — phase 2", version: 2 });
      const requestEvents = await scoped.query(
        "SELECT count(*)::int AS count FROM construction_ai_request_events WHERE tenant_id=$1 AND organization_id=$2 AND actor_id=$3 AND request_id=$4",
        [tenantId, organizationId, actorId, "request-limit-123456789"]
      );
      assert.equal(requestEvents.rows[0]?.count, 1);
      const audit = await scoped.query(
        "SELECT action FROM construction_audit WHERE tenant_id=$1 AND organization_id=$2 AND entity_id=$3 ORDER BY id",
        [tenantId, organizationId, created.commandId]
      );
      assert.deepEqual(audit.rows.map(row => row.action), ["btp.ai.command.proposed", "btp.ai.command.executed"]);
      await scoped.query("ROLLBACK");
    } finally {
      scoped.release();
    }
  } finally {
    await admin.query("ROLLBACK").catch(() => undefined);
    admin.release();
    await pool.end();
  }
});
