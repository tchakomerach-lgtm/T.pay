import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { applyMigrations } from "../packages/finance/src/postgres-migrations.js";

const databaseUrl = process.env.TPAY_DATABASE_URL;
const role = "tpay_field_registry_rls_test";

test("field registry RLS hides cross-organization rows and rejects cross-tenant writes", {
  skip: !databaseUrl && "TPAY_DATABASE_URL is not configured",
}, async () => {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  const orgA = randomUUID();
  const orgB = randomUUID();
  const customerA = randomUUID();
  const customerB = randomUUID();
  let roleCreated = false;
  try {
    await applyMigrations(client, pathToFileURL(join(process.cwd(), "migrations") + "/"));
    await client.query("DO $role$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=$$" + role + "$$) THEN CREATE ROLE " + role + " NOLOGIN; END IF; END $role$");
    roleCreated = true;
    await client.query("GRANT SELECT, INSERT ON customer_field_profiles TO " + role);
    await client.query("INSERT INTO organizations (id,name,status,created_at) VALUES ($1,'RLS A','active',now()),($2,'RLS B','active',now())", [orgA,orgB]);
    await client.query("INSERT INTO customer_field_profiles (organization_id,customer_id) VALUES ($1,$2),($3,$4)", [orgA,customerA,orgB,customerB]);

    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE " + role);
    await client.query("SELECT set_config('tpay.organization_id',$1,true)", [orgA]);
    const visible = await client.query("SELECT customer_id FROM customer_field_profiles");
    assert.deepEqual(visible.rows.map(row => row.customer_id), [customerA]);
    await assert.rejects(
      client.query("INSERT INTO customer_field_profiles (organization_id,customer_id) VALUES ($1,$2)", [orgB,randomUUID()]),
      { code: "42501" },
    );
    await client.query("ROLLBACK");
  } finally {
    try { await client.query("DELETE FROM customer_field_profiles WHERE organization_id = ANY($1::uuid[])", [[orgA,orgB]]); } catch {}
    try { await client.query("DELETE FROM organizations WHERE id = ANY($1::uuid[])", [[orgA,orgB]]); } catch {}
    if (roleCreated) {
      try { await client.query("REVOKE ALL ON customer_field_profiles FROM " + role); } catch {}
      try { await client.query("DROP ROLE IF EXISTS " + role); } catch {}
    }
    await client.end();
  }
});
