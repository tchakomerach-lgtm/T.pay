import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { applyMigrations } from "../packages/finance/src/postgres-migrations.js";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const databaseUrl = process.env.TPAY_DATABASE_URL;

test("Community Tontine MF partner reads stay scoped and access revocation serializes against active reads", { skip: !databaseUrl }, async () => {
  if (!databaseUrl) return;
  const reader = new pg.Client({ connectionString: databaseUrl });
  const revoker = new pg.Client({ connectionString: databaseUrl });
  const org = randomUUID(), actorA = randomUUID(), actorB = randomUUID();
  const group = randomUUID(), partnerA = randomUUID(), partnerB = randomUUID();
  const grantA = randomUUID(), grantB = randomUUID();
  const reconA = randomUUID(), reconB = randomUUID();
  let readerTx = false, revokerTx = false;

  try {
    await reader.connect();
    await revoker.connect();
    await applyMigrations(reader, pathToFileURL(join(process.cwd(), "migrations") + "/"));
    await reader.query("BEGIN");
    readerTx = true;

    await reader.query(
      "INSERT INTO organizations (id,name,status,created_at) VALUES ($1,'MF isolation test','active',now())",
      [org]
    );
    await reader.query("SELECT set_config('tpay.organization_id',$1,true)",[org]);
    await reader.query(
      "INSERT INTO tontine_groups (id,organization_id,name,country_code,currency,frequency,contribution_mode,minimum_amount_minor,cycle_number,governance,status,created_by,created_at) VALUES ($1,$2,'MF isolation','TG','XOF','weekly','fixed',1000,1,'member_vote','active',$3,now())",
      [group, org, actorA]
    );
    await reader.query("SELECT set_config('tpay.organization_id',$1,true)",[org]);
    await reader.query("SELECT set_config('tpay.microfinance_id',$1,true)",[partnerA]);
    await reader.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[actorA]);
    await reader.query(
      `INSERT INTO community_tontine_mf_access
       (id,organization_id,tontine_group_id,microfinance_id,role,status,granted_by,actor_id,created_at)
       VALUES ($1,$2,$3,$4,'portfolio_manager','active',$5,$5,now())`,
      [grantA, org, group, partnerA, actorA]
    );
    await reader.query(
      `INSERT INTO community_tontine_mf_reconciliation
       (id,organization_id,tontine_group_id,microfinance_id,external_reference,expected_minor,observed_minor,currency,state)
       VALUES ($1,$2,$3,$4,'A-REF',100,90,'XOF','open')`,
      [reconA, org, group, partnerA]
    );

    await reader.query("SELECT set_config('tpay.microfinance_id',$1,true)",[partnerB]);
    await reader.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[actorB]);
    await reader.query(
      `INSERT INTO community_tontine_mf_access
       (id,organization_id,tontine_group_id,microfinance_id,role,status,granted_by,actor_id,created_at)
       VALUES ($1,$2,$3,$4,'portfolio_manager','active',$5,$5,now())`,
      [grantB, org, group, partnerB, actorB]
    );
    await reader.query(
      `INSERT INTO community_tontine_mf_reconciliation
       (id,organization_id,tontine_group_id,microfinance_id,external_reference,expected_minor,observed_minor,currency,state)
       VALUES ($1,$2,$3,$4,'B-REF',200,180,'XOF','open')`,
      [reconB, org, group, partnerB]
    );

    await reader.query("SELECT set_config('tpay.microfinance_id',$1,true)",[partnerA]);
    await reader.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[actorA]);
    const partnerAItems = await reader.query(
      "SELECT id,microfinance_id FROM community_tontine_mf_reconciliation WHERE organization_id=$1 AND tontine_group_id=$2 AND microfinance_id=$3",
      [org, group, partnerA]
    );
    assert.deepEqual(partnerAItems.rows.map(row => row.id), [reconA]);

    await reader.query("SELECT set_config('tpay.microfinance_id',$1,true)",[partnerB]);
    await reader.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[actorB]);
    const partnerBItems = await reader.query(
      "SELECT id,microfinance_id FROM community_tontine_mf_reconciliation WHERE organization_id=$1 AND tontine_group_id=$2 AND microfinance_id=$3",
      [org, group, partnerB]
    );
    assert.deepEqual(partnerBItems.rows.map(row => row.id), [reconB]);

    // Commit fixture rows first so the second connection can see and contend on the grant.
    await reader.query("COMMIT");
    readerTx = false;
    await reader.query("BEGIN");
    readerTx = true;
    await reader.query("SELECT set_config('tpay.organization_id',$1,true)",[org]);
    await reader.query("SELECT set_config('tpay.microfinance_id',$1,true)",[partnerA]);
    await reader.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[actorA]);

    // A live read holds FOR SHARE on the actor-bound grant. Revocation must wait.
    const lockedGrant = await reader.query(
      "SELECT id FROM community_tontine_mf_access WHERE organization_id=$1 AND tontine_group_id=$2 AND microfinance_id=$3 AND actor_id=$4 AND status='active' FOR SHARE",
      [org, group, partnerA, actorA]
    );
    assert.equal(lockedGrant.rowCount,1,"authorized actor must lock exactly its own active grant");
    await revoker.query("BEGIN");
    revokerTx = true;
    await revoker.query("SELECT set_config('tpay.organization_id',$1,true)",[org]);
    await revoker.query("SELECT set_config('tpay.microfinance_id',$1,true)",[partnerA]);
    await revoker.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[actorA]);
    await revoker.query("SET LOCAL lock_timeout = '150ms'");
    let lockError: unknown;
    try {
      await revoker.query(
        "UPDATE community_tontine_mf_access SET status='revoked',access_version=access_version+1,last_modified_at=now() WHERE id=$1",
        [grantA]
      );
    } catch (error) { lockError = error; }
    assert.ok(lockError && typeof lockError === "object" && "code" in lockError &&
      (lockError as {code:string}).code === "55P03",
      "revocation must not pass an in-flight authorized read lock");

    await reader.query("COMMIT");
    readerTx = false;
    await revoker.query("ROLLBACK");
    revokerTx = false;
    await revoker.query("BEGIN");
    revokerTx = true;
    await revoker.query("SELECT set_config('tpay.organization_id',$1,true)",[org]);
    await revoker.query("SELECT set_config('tpay.microfinance_id',$1,true)",[partnerA]);
    await revoker.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[actorA]);
    await revoker.query(
      "UPDATE community_tontine_mf_access SET status='revoked',access_version=access_version+1,last_modified_at=now() WHERE id=$1",
      [grantA]
    );
    const active = await revoker.query(
      "SELECT id FROM community_tontine_mf_access WHERE organization_id=$1 AND tontine_group_id=$2 AND microfinance_id=$3 AND actor_id=$4 AND status='active' AND (expires_at IS NULL OR expires_at>now())",
      [org, group, partnerA, actorA]
    );
    assert.equal(active.rowCount, 0);
    await revoker.query("COMMIT");
    revokerTx = false;

    await reader.query("BEGIN");
    readerTx = true;
    await reader.query("SELECT set_config('tpay.organization_id',$1,true)",[org]);
    await reader.query("SELECT set_config('tpay.microfinance_id',$1,true)",[partnerA]);
    await reader.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[actorA]);
    await reader.query("DELETE FROM community_tontine_mf_reconciliation WHERE organization_id=$1 AND tontine_group_id=$2 AND microfinance_id=$3", [org,group,partnerA]);
    await reader.query("DELETE FROM community_tontine_mf_access WHERE organization_id=$1 AND tontine_group_id=$2 AND microfinance_id=$3 AND actor_id=$4", [org,group,partnerA,actorA]);
    await reader.query("SELECT set_config('tpay.microfinance_id',$1,true)",[partnerB]);
    await reader.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[actorB]);
    await reader.query("DELETE FROM community_tontine_mf_reconciliation WHERE organization_id=$1 AND tontine_group_id=$2 AND microfinance_id=$3", [org,group,partnerB]);
    await reader.query("DELETE FROM community_tontine_mf_access WHERE organization_id=$1 AND tontine_group_id=$2 AND microfinance_id=$3 AND actor_id=$4", [org,group,partnerB,actorB]);
    await reader.query("DELETE FROM tontine_groups WHERE organization_id=$1 AND id=$2", [org,group]);
    await reader.query("DELETE FROM organizations WHERE id=$1", [org]);
    await reader.query("COMMIT");
    readerTx = false;
  } finally {
    if (revokerTx) await revoker.query("ROLLBACK").catch(() => undefined);
    if (readerTx) await reader.query("ROLLBACK").catch(() => undefined);
    await revoker.end().catch(() => undefined);
    await reader.end().catch(() => undefined);
  }
});
