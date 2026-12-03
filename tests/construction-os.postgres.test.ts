import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { applyMigrations } from "../packages/finance/src/postgres-migrations.js";

const databaseUrl = process.env.TPAY_DATABASE_URL;

test("BTP-003 PostgreSQL creates scoped projects, sites, tasks and immutable AI approvals", {
  skip: !databaseUrl && "TPAY_DATABASE_URL is not configured"
}, async () => {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  const tenantId = "btp-test-" + randomUUID();
  const organizationId = randomUUID();
  const otherOrganizationId = randomUUID();
  const projectId = randomUUID();
  const siteId = randomUUID();
  const taskId = randomUUID();
  const otherProjectId = randomUUID();
  const commandId = randomUUID();
  const creatorId = randomUUID();
  const approverId = randomUUID();
  const now = new Date().toISOString();
  try {
    await applyMigrations(client, pathToFileURL(join(process.cwd(), "migrations") + "/"));
    await client.query("BEGIN");
    const expectRejected = async (query: () => Promise<unknown>, pattern: RegExp) => {
      await client.query("SAVEPOINT expected_rejection");
      await assert.rejects(query(), pattern);
      await client.query("ROLLBACK TO SAVEPOINT expected_rejection");
      await client.query("RELEASE SAVEPOINT expected_rejection");
    };
    await client.query("INSERT INTO organizations (id,name,status,created_at) VALUES ($1,$2,'active',$3),($4,$5,'active',$3)", [
      organizationId, "BTP live test", now, otherOrganizationId, "BTP other org"
    ]);
    await client.query("SELECT set_config('tpay.tenant_id',$1,true), set_config('tpay.organization_id',$2,true)", [tenantId, organizationId]);
    await client.query("INSERT INTO tpay_tenants (id,status) VALUES ($1,'active')", [tenantId]);
    await client.query("INSERT INTO tpay_organization_tenants (tenant_id,organization_id,status) VALUES ($1,$2,'active')", [tenantId, organizationId]);
    await client.query(
      "INSERT INTO construction_projects (id,tenant_id,organization_id,code,name,currency,created_by) VALUES ($1,$2,$3,'BTP-001','Chantier pilote','XOF',$4)",
      [projectId, tenantId, organizationId, creatorId]
    );
    await client.query(
      "INSERT INTO construction_sites (id,tenant_id,organization_id,project_id,code,name,created_by) VALUES ($1,$2,$3,$4,'SITE-01','Site principal',$5)",
      [siteId, tenantId, organizationId, projectId, creatorId]
    );
    await client.query(
      "INSERT INTO construction_tasks (id,tenant_id,organization_id,project_id,site_id,title,created_by) VALUES ($1,$2,$3,$4,$5,'Fondations',$6)",
      [taskId, tenantId, organizationId, projectId, siteId, creatorId]
    );
    await expectRejected(() => client.query(
        "INSERT INTO construction_tasks (id,tenant_id,organization_id,project_id,site_id,title,created_by) VALUES ($1,$2,$3,$4,$5,'Cross-site task',$6)",
        [randomUUID(), tenantId, organizationId, randomUUID(), siteId, creatorId]
      ), /foreign key constraint/i);
    await expectRejected(() => client.query(
        "INSERT INTO construction_projects (id,tenant_id,organization_id,code,name,currency,created_by) VALUES ($1,$2,$3,'BTP-001','Duplicate code','XOF',$4)",
        [randomUUID(), tenantId, organizationId, creatorId]
      ), /unique constraint/i);

    await client.query("SELECT set_config('tpay.organization_id',$1,true)", [otherOrganizationId]);
    await client.query("INSERT INTO tpay_organization_tenants (tenant_id,organization_id,status) VALUES ($1,$2,'active')", [tenantId, otherOrganizationId]);
    await client.query(
      "INSERT INTO construction_projects (id,tenant_id,organization_id,code,name,currency,created_by) VALUES ($1,$2,$3,'OTHER-01','Other project','XOF',$4)",
      [otherProjectId, tenantId, otherOrganizationId, creatorId]
    );
    await expectRejected(() => client.query(
        "INSERT INTO construction_tasks (id,tenant_id,organization_id,project_id,title,created_by) VALUES ($1,$2,$3,$4,'Cross-organization task',$5)",
        [randomUUID(), tenantId, organizationId, otherProjectId, creatorId]
      ), /foreign key constraint/i);

    await client.query("SELECT set_config('tpay.organization_id',$1,true)", [organizationId]);
    const payload = { projectId, reason: "Variation technique", deltaAmountMinor: 100000, currency: "XOF" };
    const payloadHash = "a".repeat(64);
    await client.query(
      "INSERT INTO construction_ai_commands (id,tenant_id,organization_id,created_by,command_kind,risk,required_permission,payload,payload_sha256,idempotency_key,expires_at) VALUES ($1,$2,$3,$4,'budget_revision.propose','high','btp.cost.manage',$5::jsonb,$6,$7,now()+interval '15 minutes')",
      [commandId, tenantId, organizationId, creatorId, JSON.stringify(payload), payloadHash, "btp-idem-" + commandId]
    );
    await expectRejected(() => client.query(
        "INSERT INTO construction_ai_command_approvals (id,tenant_id,organization_id,command_id,approver_id,payload_sha256,reason,mfa_verified_at,approved_at) VALUES ($1,$2,$3,$4,$5,$6,'Self approval',now(),now())",
        [randomUUID(), tenantId, organizationId, commandId, creatorId, payloadHash]
      ), /CONSTRUCTION_AI_APPROVAL_REJECTED/);
    await expectRejected(() => client.query(
        "INSERT INTO construction_ai_command_approvals (id,tenant_id,organization_id,command_id,approver_id,payload_sha256,reason,mfa_verified_at,approved_at) VALUES ($1,$2,$3,$4,$5,$6,'Stale MFA',now()-interval '10 minutes',now())",
        [randomUUID(), tenantId, organizationId, commandId, approverId, payloadHash]
      ), /CONSTRUCTION_AI_APPROVAL_MFA_STALE/);
    await client.query(
      "INSERT INTO construction_ai_command_approvals (id,tenant_id,organization_id,command_id,approver_id,payload_sha256,reason,mfa_verified_at,approved_at) VALUES ($1,$2,$3,$4,$5,$6,'Budget evidence checked',now()-interval '1 minute',now())",
      [randomUUID(), tenantId, organizationId, commandId, approverId, payloadHash]
    );
    await expectRejected(() => client.query("UPDATE construction_ai_commands SET payload=$2::jsonb WHERE id=$1", [commandId, JSON.stringify({ ...payload, deltaAmountMinor: 999999 })]), /CONSTRUCTION_AI_COMMAND_IMMUTABLE_FIELDS/);
    await expectRejected(() => client.query("UPDATE construction_ai_command_approvals SET reason='tampered' WHERE command_id=$1", [commandId]), /CONSTRUCTION_AI_APPROVAL_IMMUTABLE/);
    await client.query("UPDATE construction_ai_commands SET status='executed',executed_at=now(),result_jsonb='{}'::jsonb WHERE id=$1", [commandId]);
    await expectRejected(() => client.query("UPDATE construction_ai_commands SET status='pending_approval',executed_at=NULL WHERE id=$1", [commandId]), /CONSTRUCTION_AI_COMMAND_TRANSITION_DENIED/);

    const rls = await client.query("SELECT row_security_active('public.construction_projects'::regclass) AS active");
    if (rls.rows[0]?.active === true) {
      await client.query("SELECT set_config('tpay.organization_id',$1,true)", [otherOrganizationId]);
      const hidden = await client.query("SELECT count(*)::int AS count FROM construction_projects WHERE id=$1", [projectId]);
      assert.equal(hidden.rows[0]?.count, 0);
    }
    await client.query("ROLLBACK");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
});
