import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { applyMigrations } from "../packages/finance/src/postgres-migrations.js";

const databaseUrl=process.env.TPAY_DATABASE_URL;
const role="tpay_mf_realtime_rls_"+randomUUID().replaceAll("-","");

test("MF realtime migration is rerunnable, tenant-isolated and append-only",{
 skip:!databaseUrl&&"TPAY_DATABASE_URL is not configured"
},async()=>{
 const client=new pg.Client({connectionString:databaseUrl});
 await client.connect();
 const orgA=randomUUID(),orgB=randomUUID(),eventA=randomUUID(),eventB=randomUUID();
 const aggregateA=randomUUID(),aggregateB=randomUUID(),correlation=randomUUID();
 let roleCreated=false,seeded=false;
 try{
  const migrations=pathToFileURL(join(process.cwd(),"migrations")+"/");
  await applyMigrations(client,migrations);
  await applyMigrations(client,migrations);
  await client.query("CREATE ROLE "+role+" NOLOGIN");
  roleCreated=true;
  await client.query("GRANT SELECT,INSERT,UPDATE,DELETE ON microfinance_field_events TO "+role);
  await client.query("BEGIN");
  await client.query("INSERT INTO organizations(id,name,status,created_at) VALUES($1,'MF realtime A','active',now()),($2,'MF realtime B','active',now())",[orgA,orgB]);
  await client.query(`INSERT INTO microfinance_field_events
   (id,organization_id,stream_sequence,event_type,aggregate_id,idempotency_key,correlation_id,
    occurred_at,payload,payload_hash)
   VALUES($1,$2,1,'field.visit.recorded',$3,'mf-event-key-a-0001',$4,now(),'{"status":"completed"}',repeat('a',64)),
         ($5,$6,1,'field.visit.recorded',$7,'mf-event-key-b-0001',$4,now(),'{"status":"completed"}',repeat('b',64))`,
   [eventA,orgA,aggregateA,correlation,eventB,orgB,aggregateB]);
  seeded=true;
  await client.query("SET LOCAL ROLE "+role);
  await client.query("SELECT set_config('tpay.organization_id',$1,true)",[orgA]);
  const visible=await client.query("SELECT id FROM microfinance_field_events ORDER BY id");
  assert.deepEqual(visible.rows.map(x=>x.id),[eventA]);
  await client.query("SAVEPOINT cross_tenant_insert");
  await assert.rejects(
   client.query(`INSERT INTO microfinance_field_events
    (id,organization_id,stream_sequence,event_type,aggregate_id,idempotency_key,correlation_id,
     occurred_at,payload,payload_hash)
    VALUES($1,$2,2,'field.visit.recorded',$3,'mf-event-cross-tenant',$4,now(),'{}',repeat('c',64))`,
    [randomUUID(),orgB,randomUUID(),correlation]),
   {code:"42501"}
  );
  await client.query("ROLLBACK TO SAVEPOINT cross_tenant_insert");
  await client.query("SAVEPOINT immutable_delete");
  await assert.rejects(client.query("DELETE FROM microfinance_field_events WHERE id=$1",[eventA]),/MICROFINANCE_FIELD_EVENT_APPEND_ONLY/);
  await client.query("ROLLBACK TO SAVEPOINT immutable_delete");
  await client.query("ROLLBACK");
 }finally{
  try{await client.query("ROLLBACK")}catch{}
  if(seeded)try{await client.query("DELETE FROM microfinance_field_events WHERE organization_id=ANY($1::uuid[])",[[orgA,orgB]])}catch{}
  try{await client.query("DELETE FROM microfinance_field_stream_cursors WHERE organization_id=ANY($1::uuid[])",[[orgA,orgB]])}catch{}
  try{await client.query("DELETE FROM organizations WHERE id=ANY($1::uuid[])",[[orgA,orgB]])}catch{}
  if(roleCreated){try{await client.query("REVOKE ALL ON microfinance_field_events FROM "+role)}catch{};try{await client.query("DROP ROLE IF EXISTS "+role)}catch{}}
  await client.end();
 }
});
