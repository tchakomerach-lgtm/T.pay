import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { applyMigrations } from "../packages/finance/src/postgres-migrations.js";

const databaseUrl = process.env.TPAY_DATABASE_URL;

test("PI-SPI webhook inbox enforces FORCE RLS for a non-BYPASSRLS runtime role", {
  skip: !databaseUrl && "TPAY_DATABASE_URL is not configured"
}, async () => {
  if (!databaseUrl) return;
  const owner = new pg.Client({ connectionString: databaseUrl });
  const role = "tpay_pi_spi_inbox_rls_" + randomUUID().replace(/-/g, "");
  const orgA = randomUUID();
  const orgB = randomUUID();
  const inboxA = randomUUID();
  const inboxB = randomUUID();
  let roleCreated = false;
  let transactionOpen = false;

  try {
    await owner.connect();
    await applyMigrations(owner, pathToFileURL(join(process.cwd(), "migrations") + "/"));
    const privilege = await owner.query<{ rolsuper: boolean; rolcreaterole: boolean }>(
      "SELECT rolsuper,rolcreaterole FROM pg_roles WHERE rolname=current_user"
    );
    assert.ok(privilege.rows[0]?.rolsuper || privilege.rows[0]?.rolcreaterole,
      "PostgreSQL integration account must be able to create a constrained test role");

    await owner.query(`CREATE ROLE "${role}" NOLOGIN NOSUPERUSER NOBYPASSRLS`);
    roleCreated = true;
    await owner.query(`GRANT USAGE ON SCHEMA public TO "${role}"`);
    await owner.query(`GRANT SELECT,INSERT,UPDATE ON pi_spi_webhook_inbox TO "${role}"`);

    await owner.query("BEGIN");
    transactionOpen = true;
    await owner.query(
      "INSERT INTO organizations(id,name,status,created_at) VALUES ($1,'PI-SPI Inbox A','active',now()),($2,'PI-SPI Inbox B','active',now())",
      [orgA, orgB]
    );
    await owner.query(
      "INSERT INTO pi_spi_webhook_inbox " +
      "(id,organization_id,participant_id,event_id,transaction_id,payload_sha256,raw_payload,signature_header,certificate_fingerprint_sha256,state,received_at,next_attempt_at) " +
      "VALUES ($1,$2,'participant-a','event-a','tx-a',$3,$4,'sha256=test',$5,'pending',now(),now())," +
      "($6,$7,'participant-b','event-b','tx-b',$3,$4,'sha256=test',$5,'pending',now(),now())",
      [inboxA, orgA, "a".repeat(64), Buffer.from('{"txId":"tx-a"}'), "b".repeat(64), inboxB, orgB]
    );

    const metadata = await owner.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      "SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid='public.pi_spi_webhook_inbox'::regclass"
    );
    assert.equal(metadata.rows[0]?.relrowsecurity, true);
    assert.equal(metadata.rows[0]?.relforcerowsecurity, true);

    const policies = await owner.query<{ policyname: string; permissive: string; qual: string | null; with_check: string | null }>(
      "SELECT policyname,permissive,qual,with_check FROM pg_policies WHERE schemaname='public' AND tablename='pi_spi_webhook_inbox'"
    );
    const access = policies.rows.find(row => row.policyname === "pi_spi_webhook_inbox_org_access");
    const fence = policies.rows.find(row => row.policyname === "pi_spi_webhook_inbox_tenant_fence");
    assert.ok(access, "permissive organization access policy must exist");
    assert.equal(access.permissive, "PERMISSIVE");
    assert.match(access.qual ?? "", /tpay_current_organization_id/);
    assert.match(access.with_check ?? "", /tpay_current_organization_id/);
    assert.ok(fence, "restrictive tenant fence must exist");
    assert.equal(fence.permissive, "RESTRICTIVE");
    assert.match(fence.qual ?? "", /tpay_current_organization_id/);
    assert.match(fence.with_check ?? "", /tpay_current_organization_id/);

    await owner.query(`SET LOCAL SESSION AUTHORIZATION "${role}"`);
    const identity = await owner.query<{ current_user: string; rolsuper: boolean; rolbypassrls: boolean }>(
      "SELECT current_user,r.rolsuper,r.rolbypassrls FROM pg_roles r WHERE r.rolname=current_user"
    );
    assert.equal(identity.rows[0]?.current_user, role);
    assert.equal(identity.rows[0]?.rolsuper, false);
    assert.equal(identity.rows[0]?.rolbypassrls, false);

    const withoutContext = await owner.query("SELECT id FROM pi_spi_webhook_inbox");
    assert.equal(withoutContext.rowCount, 0, "missing organization context must fail closed");

    await owner.query("SELECT set_config('tpay.organization_id',$1,true)", [orgA]);
    const visibleA = await owner.query<{ id: string }>(
      "SELECT id::text AS id FROM pi_spi_webhook_inbox ORDER BY id"
    );
    assert.deepEqual(visibleA.rows.map(row => row.id), [inboxA],
      "organization A must not read organization B webhook evidence");

    const crossTenantUpdate = await owner.query(
      "UPDATE pi_spi_webhook_inbox SET last_error_code='cross-tenant-probe' WHERE id=$1",
      [inboxB]
    );
    assert.equal(crossTenantUpdate.rowCount, 0,
      "organization A must not update organization B webhook evidence");

    await owner.query("SAVEPOINT cross_tenant_insert");
    let crossTenantError: unknown;
    try {
      await owner.query(
        "INSERT INTO pi_spi_webhook_inbox " +
        "(id,organization_id,participant_id,event_id,transaction_id,payload_sha256,raw_payload,signature_header,certificate_fingerprint_sha256,state,received_at,next_attempt_at) " +
        "VALUES ($1,$2,'participant-a','event-cross','tx-cross',$3,$4,'sha256=test',$5,'pending',now(),now())",
        [randomUUID(), orgB, "c".repeat(64), Buffer.from('{"txId":"tx-cross"}'), "d".repeat(64)]
      );
    } catch (error) {
      crossTenantError = error;
    }
    assert.ok(crossTenantError && typeof crossTenantError === "object" &&
      "code" in crossTenantError && (crossTenantError as { code: string }).code === "42501",
      "organization A must not insert webhook evidence for organization B");
    await owner.query("ROLLBACK TO SAVEPOINT cross_tenant_insert");
    await owner.query("COMMIT");
    transactionOpen = false;
  } finally {
    if (transactionOpen) await owner.query("ROLLBACK").catch(() => undefined);
    if (roleCreated) {
      await owner.query(`REVOKE ALL PRIVILEGES ON pi_spi_webhook_inbox FROM "${role}"`).catch(() => undefined);
      await owner.query(`REVOKE USAGE ON SCHEMA public FROM "${role}"`).catch(() => undefined);
      await owner.query(`DROP ROLE IF EXISTS "${role}"`).catch(() => undefined);
    }
    await owner.end().catch(() => undefined);
  }
});
