import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { applyMigrations } from "../packages/finance/src/postgres-migrations.js";

const databaseUrl = process.env.TPAY_DATABASE_URL;

test("Community Tontine MF access and reconciliation RLS isolate staff actors and partners under a non-owner non-BYPASSRLS role", {
  skip: !databaseUrl && "TPAY_DATABASE_URL is not configured"
}, async () => {
  const owner = new pg.Client({ connectionString: databaseUrl });
  await owner.connect();
  const suffix = randomUUID().replace(/-/g, "");
  const role = `tpay_mf_rls_${suffix}`;
  const org = randomUUID(), group = randomUUID();
  const actor = randomUUID(), actorB = randomUUID(), partnerA = randomUUID(), partnerB = randomUUID();
  const rowA = randomUUID(), rowB = randomUUID();
  const grantA = randomUUID(), grantA2 = randomUUID(), grantB = randomUUID();
  let roleCreated = false, transactionOpen = false;

  try {
    await applyMigrations(owner, pathToFileURL(join(process.cwd(), "migrations") + "/"));
    const privilege = await owner.query<{ rolsuper: boolean; rolcreaterole: boolean }>(
      "SELECT rolsuper,rolcreaterole FROM pg_roles WHERE rolname=current_user"
    );
    assert.ok(privilege.rows[0]?.rolsuper || privilege.rows[0]?.rolcreaterole,
      "PostgreSQL integration account must be able to create a constrained test role");
    await owner.query(`CREATE ROLE "${role}" NOLOGIN NOSUPERUSER NOBYPASSRLS`);
    roleCreated = true;
    await owner.query(`GRANT USAGE ON SCHEMA public TO "${role}"`);
    await owner.query(`GRANT SELECT ON community_tontine_mf_reconciliation,community_tontine_mf_access TO "${role}"`);

    await owner.query("BEGIN");
    transactionOpen = true;
    await owner.query(
      "INSERT INTO organizations(id,name,status,created_at) VALUES ($1,'MF RLS test','active',now())",
      [org]
    );
    await owner.query("SELECT set_config('tpay.organization_id',$1,true)",[org]);
    await owner.query(
      "INSERT INTO tontine_groups(id,organization_id,name,country_code,currency,frequency,contribution_mode,minimum_amount_minor,cycle_number,governance,status,created_by,created_at) VALUES ($1,$2,'MF RLS','TG','XOF','weekly','fixed',1000,1,'member_vote','active',$3,now())",
      [group,org,actor]
    );
    // Domain role must be accepted by the persisted database constraint.
    await owner.query("SELECT set_config('tpay.organization_id',$1,true)",[org]);
    await owner.query("SELECT set_config('tpay.microfinance_id',$1,true)",[partnerA]);
    await owner.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[actor]);
    await owner.query(
      `INSERT INTO community_tontine_mf_access
       (id,organization_id,tontine_group_id,microfinance_id,role,status,granted_by,actor_id,created_at)
       VALUES ($1,$2,$3,$4,'settlement_supervisor','active',$5,$5,now())`,
      [grantA,org,group,partnerA,actor]
    );
    await owner.query(
      `INSERT INTO community_tontine_mf_reconciliation
       (id,organization_id,tontine_group_id,microfinance_id,external_reference,expected_minor,observed_minor,currency,state,opened_at)
       VALUES ($1,$2,$3,$4,'PARTNER-A',100,90,'XOF','open',now())`,
      [rowA,org,group,partnerA]
    );

    // A verified branch manager may create a grant for another staff actor; grantor and subject stay distinct.
    await owner.query(
      `INSERT INTO community_tontine_mf_access
       (id,organization_id,tontine_group_id,microfinance_id,role,status,granted_by,actor_id,created_at)
       VALUES ($1,$2,$3,$4,'settlement_supervisor','active',$5,$6,now())`,
      [grantA2,org,group,partnerA,actor,actorB]
    );
    await owner.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[actorB]);

    await owner.query("SELECT set_config('tpay.microfinance_id',$1,true)",[partnerB]);
    await owner.query(
      `INSERT INTO community_tontine_mf_access
       (id,organization_id,tontine_group_id,microfinance_id,role,status,granted_by,actor_id,created_at)
       VALUES ($1,$2,$3,$4,'settlement_supervisor','active',$5,$5,now())`,
      [grantB,org,group,partnerB,actorB]
    );
    await owner.query(
      `INSERT INTO community_tontine_mf_reconciliation
       (id,organization_id,tontine_group_id,microfinance_id,external_reference,expected_minor,observed_minor,currency,state,opened_at)
       VALUES ($1,$2,$3,$4,'PARTNER-B',200,180,'XOF','open',now())`,
      [rowB,org,group,partnerB]
    );

    await owner.query(`SET LOCAL ROLE "${role}"`);
    await owner.query("SELECT set_config('tpay.organization_id','',true)");
    await owner.query("SELECT set_config('tpay.microfinance_id','',true)");
    await owner.query("SELECT set_config('tpay.microfinance_actor_id','',true)");
    const visible = async () => {
      const result = await owner.query(
        "SELECT id::text FROM community_tontine_mf_reconciliation ORDER BY id"
      );
      return result.rows.map(row => row.id);
    };
    const visibleAccess = async () => {
      const result = await owner.query(
        "SELECT id::text FROM community_tontine_mf_access ORDER BY id"
      );
      return result.rows.map(row => row.id);
    };
    assert.deepEqual(await visible(), [], "missing tenant and partner context must deny all reconciliation rows");
    assert.deepEqual(await visibleAccess(), [], "missing tenant, partner and actor context must deny all access grants");

    await owner.query("SELECT set_config('tpay.organization_id',$1,true)",[org]);
    await owner.query("SELECT set_config('tpay.microfinance_id',$1,true)",[partnerA]);
    await owner.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[actor]);
    assert.deepEqual(await visible(),[rowA],"partner A must see only its own reconciliation rows");
    assert.deepEqual(await visibleAccess(),[grantA],"actor A must see only its own partner A access grant");

    await owner.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[actorB]);
    assert.deepEqual(await visibleAccess(),[grantA2],"actor B must see only its own partner A access grant");

    await owner.query("SELECT set_config('tpay.microfinance_id',$1,true)",[partnerB]);
    assert.deepEqual(await visible(),[rowB],"partner B must see only its own reconciliation rows");
    assert.deepEqual(await visibleAccess(),[grantB],"partner B actor must see only its own grant");

    await owner.query("SELECT set_config('tpay.organization_id',$1,true)",[randomUUID()]);
    assert.deepEqual(await visible(),[],"a different organization must see no partner reconciliation rows");
    assert.deepEqual(await visibleAccess(),[],"a different organization must see no partner access grants");

    await owner.query("ROLLBACK");
    transactionOpen = false;
  } finally {
    try {
      if (transactionOpen) {
        await owner.query("ROLLBACK");
        transactionOpen = false;
      }
    } finally {
      try {
        if (roleCreated) {
          await owner.query(`DROP OWNED BY "${role}"`);
          await owner.query(`DROP ROLE "${role}"`);
          roleCreated = false;
        }
      } finally {
        await owner.end();
      }
    }
  }
});
