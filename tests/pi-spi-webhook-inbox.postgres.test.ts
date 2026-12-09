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
    const routeFunctionOwners = await owner.query<{ owner: string; prosecdef: boolean }>(
      "SELECT pg_get_userbyid(p.proowner) AS owner,p.prosecdef " +
      "FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace " +
      "WHERE n.nspname='public' AND p.proname IN (" +
      "'register_pi_spi_webhook_route','resolve_pi_spi_webhook_organization','list_pi_spi_webhook_route_organizations')"
    );
    assert.equal(routeFunctionOwners.rowCount, 3);
    assert.ok(routeFunctionOwners.rows.every(row => row.owner === "tpay_pi_spi_route_owner" && row.prosecdef),
      "PI-SPI SECURITY DEFINER functions must be owned by the restricted non-login route owner");
    const routeOwnerRole = await owner.query<{ rolcanlogin: boolean; rolsuper: boolean; rolbypassrls: boolean }>(
      "SELECT rolcanlogin,rolsuper,rolbypassrls FROM pg_roles WHERE rolname='tpay_pi_spi_route_owner'"
    );
    assert.deepEqual(routeOwnerRole.rows[0], { rolcanlogin: false, rolsuper: false, rolbypassrls: false });
    const privilege = await owner.query<{ rolsuper: boolean; rolcreaterole: boolean }>(
      "SELECT rolsuper,rolcreaterole FROM pg_roles WHERE rolname=current_user"
    );
    assert.ok(privilege.rows[0]?.rolsuper || privilege.rows[0]?.rolcreaterole,
      "PostgreSQL integration account must be able to create a constrained test role");

    await owner.query(`CREATE ROLE "${role}" NOLOGIN NOSUPERUSER NOBYPASSRLS`);
    roleCreated = true;
    await owner.query(`GRANT USAGE ON SCHEMA public TO "${role}"`);
    await owner.query(`GRANT SELECT,INSERT,UPDATE ON pi_spi_webhook_inbox TO "${role}"`);
    await owner.query(`GRANT tpay_pi_spi_route_access TO "${role}"`);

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

    const routeIdentityDigest = "f".repeat(64);
    const routeDigest = "e".repeat(64);
    await owner.query("SELECT public.register_pi_spi_webhook_route($1,$2,$3,$4::uuid)", [routeIdentityDigest, "test-v1", routeDigest, orgA]);
    const resolvedRoute = await owner.query<{ organization_id: string | null }>(
      "SELECT public.resolve_pi_spi_webhook_organization($1,$2)::text AS organization_id",
      ["test-v1", routeDigest]
    );
    assert.equal(resolvedRoute.rows[0]?.organization_id, orgA,
      "authenticated route reader must resolve the registered organization");
    const rotatedRouteDigest = "d".repeat(64);
    await owner.query(
      "SELECT public.register_pi_spi_webhook_route($1,$2,$3,$4::uuid)",
      [routeIdentityDigest, "test-v2", rotatedRouteDigest, orgA]
    );
    const resolvedRotatedRoute = await owner.query<{ organization_id: string | null }>(
      "SELECT public.resolve_pi_spi_webhook_organization($1,$2)::text AS organization_id",
      ["test-v2", rotatedRouteDigest]
    );
    assert.equal(resolvedRotatedRoute.rows[0]?.organization_id, orgA,
      "rotated route keys must preserve the same stable organization identity");
    const routedOrganizations = await owner.query<{ organization_id: string }>(
      "SELECT organization_id::text AS organization_id FROM public.list_pi_spi_webhook_route_organizations()"
    );
    assert.deepEqual(routedOrganizations.rows.map(row => row.organization_id), [orgA],
      "worker scheduler may enumerate only organizations with registered PI-SPI routes");

    await owner.query("SAVEPOINT route_collision");
    let routeCollision: unknown;
    try {
      await owner.query("SELECT public.register_pi_spi_webhook_route($1,$2,$3,$4::uuid)", [routeIdentityDigest, "test-v1", routeDigest, orgB]);
    } catch (error) {
      routeCollision = error;
    }
    assert.ok(routeCollision && typeof routeCollision === "object" &&
      "code" in routeCollision && (routeCollision as { code: string }).code === "23505",
      "one participant/transaction route digest cannot map to two organizations");
    await owner.query("ROLLBACK TO SAVEPOINT route_collision");

    await owner.query("SAVEPOINT route_table_direct_read");
    let directRouteRead: unknown;
    try {
      await owner.query("SELECT organization_id FROM public.pi_spi_webhook_route_identities");
    } catch (error) {
      directRouteRead = error;
    }
    assert.ok(directRouteRead && typeof directRouteRead === "object" &&
      "code" in directRouteRead && (directRouteRead as { code: string }).code === "42501",
      "runtime route role must not read the global route table directly");
    await owner.query("ROLLBACK TO SAVEPOINT route_table_direct_read");
    await owner.query("SAVEPOINT route_key_table_direct_read");
    let directRouteKeyRead: unknown;
    try {
      await owner.query("SELECT route_key_hmac FROM public.pi_spi_webhook_route_keys");
    } catch (error) {
      directRouteKeyRead = error;
    }
    assert.ok(directRouteKeyRead && typeof directRouteKeyRead === "object" &&
      "code" in directRouteKeyRead && (directRouteKeyRead as { code: string }).code === "42501",
      "runtime route role must not read versioned route keys directly");
    await owner.query("ROLLBACK TO SAVEPOINT route_key_table_direct_read");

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
      await owner.query(`REVOKE tpay_pi_spi_route_access FROM "${role}"`).catch(() => undefined);
      await owner.query(`DROP ROLE IF EXISTS "${role}"`).catch(() => undefined);
    }
    await owner.end().catch(() => undefined);
  }
});
