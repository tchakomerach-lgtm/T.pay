import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { applyMigrations } from "../packages/finance/src/postgres-migrations.js";

const databaseUrl=process.env.TPAY_DATABASE_URL;

test("BTP-013 persists scoped upload intents and enforces lifecycle transitions",{
 skip:!databaseUrl&&"TPAY_DATABASE_URL is not configured"
},async()=>{
 const client=new pg.Client({connectionString:databaseUrl});
 await client.connect();
 const tenantId="btp-013-"+randomUUID(),organizationId=randomUUID(),projectId=randomUUID();
 const actorId=randomUUID(),intentId=randomUUID();
 try{
  await applyMigrations(client,pathToFileURL(join(process.cwd(),"migrations")+"/"));
  await client.query("BEGIN");
  await client.query("INSERT INTO organizations (id,name,status,created_at) VALUES ($1,'BTP-013 media test','active',now())",[organizationId]);
  await client.query("INSERT INTO tpay_tenants (id,status) VALUES ($1,'active')",[tenantId]);
  await client.query("INSERT INTO tpay_organization_tenants (tenant_id,organization_id,status) VALUES ($1,$2,'active')",[tenantId,organizationId]);
  await client.query("SELECT set_config('tpay.tenant_id',$1,true),set_config('tpay.organization_id',$2,true)",[tenantId,organizationId]);
  await client.query("INSERT INTO construction_projects (id,tenant_id,organization_id,code,name,currency,created_by) VALUES ($1,$2,$3,'BTP013-P1','Media upload test','XOF',$4)",[projectId,tenantId,organizationId,actorId]);
  await client.query(
   "INSERT INTO construction_client_media_upload_intents(id,tenant_id,organization_id,project_id,media_type,title,declared_mime_type,declared_byte_size,private_object_key,idempotency_key,requested_by,expires_at) VALUES ($1,$2,$3,$4,'photo','Façade principale','image/jpeg',4096,$5,'btp013-media-upload-0001',$6,now()+interval '10 minutes')",
   [intentId,tenantId,organizationId,projectId,"private/"+tenantId+"/"+organizationId+"/"+projectId+"/"+intentId,actorId]
  );
  await client.query("UPDATE construction_client_media_upload_intents SET status='uploaded',uploaded_at=now() WHERE id=$1",[intentId]);
  await client.query(
   "UPDATE construction_client_media_upload_intents SET status='quarantined',actual_mime_type='image/jpeg',actual_byte_size=4096,sha256=$2 WHERE id=$1",
   [intentId,"a".repeat(64)]
  );
  const row=await client.query("SELECT status,private_object_key FROM construction_client_media_upload_intents WHERE id=$1",[intentId]);
  assert.equal(row.rows[0]?.status,"quarantined");
  assert.ok(String(row.rows[0]?.private_object_key).startsWith("private/"+tenantId+"/"));
  await client.query("SAVEPOINT invalid_transition");
  await assert.rejects(
   client.query("UPDATE construction_client_media_upload_intents SET status='verified',verified_at=now() WHERE id=$1",[intentId]),
   /BTP_MEDIA_VERIFICATION_SERVER_ONLY/
  );
  await client.query("ROLLBACK TO SAVEPOINT invalid_transition");
  await client.query("SAVEPOINT immutable_fields");
  await assert.rejects(
   client.query("UPDATE construction_client_media_upload_intents SET private_object_key='other/key' WHERE id=$1",[intentId]),
   /BTP_MEDIA_UPLOAD_INTENT_IMMUTABLE_FIELDS/
  );
  await client.query("ROLLBACK TO SAVEPOINT immutable_fields");
  const flags=await client.query("SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE relname='construction_client_media_upload_intents'");
  assert.equal(flags.rows[0]?.relrowsecurity,true);
  assert.equal(flags.rows[0]?.relforcerowsecurity,true);
  await client.query("ROLLBACK");
 }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
 finally{await client.end();}
});
