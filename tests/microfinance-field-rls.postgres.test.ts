import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { applyMigrations } from "../packages/finance/src/postgres-migrations.js";

const databaseUrl = process.env.TPAY_DATABASE_URL;
const role = "tpay_field_registry_rls_" + randomUUID().replaceAll("-", "");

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
    await client.query("CREATE ROLE " + role + " NOLOGIN");
    roleCreated = true;
    await client.query("GRANT SELECT, INSERT ON customer_field_profiles TO " + role);
    await client.query("GRANT SELECT, INSERT ON microfinance_realtime_stream_cursors TO " + role);
    await client.query("GRANT SELECT, INSERT ON microfinance_realtime_events TO " + role);
    await client.query("INSERT INTO organizations (id,name,status,created_at) VALUES ($1,'RLS A','active',now()),($2,'RLS B','active',now())", [orgA,orgB]);
    await client.query("INSERT INTO customer_field_profiles (organization_id,customer_id) VALUES ($1,$2),($3,$4)", [orgA,customerA,orgB,customerB]);
    await client.query("INSERT INTO microfinance_realtime_stream_cursors (organization_id,last_sequence) VALUES ($1,1),($2,1)", [orgA,orgB]);
    const eventA=randomUUID(),eventB=randomUUID();
    await client.query(
      "INSERT INTO microfinance_realtime_events (id,organization_id,stream_sequence,event_type,entity_id,occurred_at,payload,payload_hash) VALUES ($1,$2,1,'field.visit.recorded',$3,now(),'{}'::jsonb,$4),($5,$6,1,'field.visit.recorded',$7,now(),'{}'::jsonb,$4)",
      [eventA,orgA,customerA,"a".repeat(64),eventB,orgB,customerB],
    );

    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE " + role);
    await client.query("SELECT set_config('tpay.organization_id',$1,true)", [orgA]);
    const visible = await client.query("SELECT customer_id FROM customer_field_profiles");
    assert.deepEqual(visible.rows.map(row => row.customer_id), [customerA]);
    await assert.rejects(
      client.query("INSERT INTO customer_field_profiles (organization_id,customer_id) VALUES ($1,$2)", [orgB,randomUUID()]),
      { code: "42501" },
    );
    const visibleEvents=await client.query("SELECT id FROM microfinance_realtime_events ORDER BY id");
    assert.deepEqual(visibleEvents.rows.map(row=>row.id),[eventA]);
    await assert.rejects(
      client.query(
        "INSERT INTO microfinance_realtime_events (id,organization_id,stream_sequence,event_type,entity_id,occurred_at,payload,payload_hash) VALUES ($1,$2,2,'field.visit.recorded',$3,now(),'{}'::jsonb,$4)",
        [randomUUID(),orgB,customerB,"b".repeat(64)],
      ),
      { code: "42501" },
    );
    await assert.rejects(
      client.query("INSERT INTO microfinance_realtime_stream_cursors (organization_id,last_sequence) VALUES ($1,2)", [orgB]),
      { code: "42501" },
    );
    await client.query("ROLLBACK");
  } finally {
    try { await client.query("DELETE FROM microfinance_realtime_events WHERE organization_id = ANY($1::uuid[])", [[orgA,orgB]]); } catch {}
    try { await client.query("DELETE FROM microfinance_realtime_stream_cursors WHERE organization_id = ANY($1::uuid[])", [[orgA,orgB]]); } catch {}
    try { await client.query("DELETE FROM customer_field_profiles WHERE organization_id = ANY($1::uuid[])", [[orgA,orgB]]); } catch {}
    try { await client.query("DELETE FROM organizations WHERE id = ANY($1::uuid[])", [[orgA,orgB]]); } catch {}
    if (roleCreated) {
      try { await client.query("REVOKE ALL ON customer_field_profiles FROM " + role); } catch {}
      try { await client.query("REVOKE ALL ON microfinance_realtime_stream_cursors FROM " + role); } catch {}
      try { await client.query("REVOKE ALL ON microfinance_realtime_events FROM " + role); } catch {}
      try { await client.query("DROP ROLE IF EXISTS " + role); } catch {}
    }
    await client.end();
  }
});
