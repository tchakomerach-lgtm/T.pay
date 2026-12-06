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
  await client.query("UPDATE construction_client_media_upload_intents SET upload_url_expires_at=now()+interval '2 minutes' WHERE id=$1",[intentId]);
  await client.query("SAVEPOINT upload_url_must_expire");
  await assert.rejects(
   client.query("UPDATE construction_client_media_upload_intents SET status='uploaded',uploaded_at=now() WHERE id=$1",[intentId]),
   /BTP_MEDIA_UPLOAD_URL_STILL_VALID/
  );
  await client.query("ROLLBACK TO SAVEPOINT upload_url_must_expire");
  await client.query("UPDATE construction_client_media_upload_intents SET upload_url_expires_at=now()-interval '1 second' WHERE id=$1",[intentId]);
  await client.query("UPDATE construction_client_media_upload_intents SET status='uploaded',uploaded_at=now() WHERE id=$1",[intentId]);
  await client.query(
   "UPDATE construction_client_media_upload_intents SET status='quarantined',actual_mime_type='image/jpeg',actual_byte_size=4096,sha256=$2 WHERE id=$1",
   [intentId,"a".repeat(64)]
  );
  const row=await client.query("SELECT status,private_object_key FROM construction_client_media_upload_intents WHERE id=$1",[intentId]);
  assert.equal(row.rows[0]?.status,"quarantined");
  assert.ok(String(row.rows[0]?.private_object_key).startsWith("private/"+tenantId+"/"));
  await client.query("SAVEPOINT upload_url_expiry_immutable");
  await assert.rejects(
   client.query("UPDATE construction_client_media_upload_intents SET upload_url_expires_at=now()+interval '3 minutes' WHERE id=$1",[intentId]),
   /BTP_MEDIA_UPLOAD_URL_EXPIRY_IMMUTABLE/
  );
  await client.query("ROLLBACK TO SAVEPOINT upload_url_expiry_immutable");
  await client.query("SAVEPOINT invalid_transition");
  await assert.rejects(
   client.query("UPDATE construction_client_media_upload_intents SET status='verified',verified_at=now() WHERE id=$1",[intentId]),
   /BTP_MEDIA_VERIFICATION_SERVER_ONLY/
  );
  await client.query("ROLLBACK TO SAVEPOINT invalid_transition");

  const leaseHash="b".repeat(64);
  await client.query(
   "UPDATE construction_client_media_upload_intents SET scan_attempts=1,scan_lease_token_hash=$2,scan_lease_expires_at=clock_timestamp()+interval '2 minutes',scan_started_at=clock_timestamp() WHERE id=$1",
   [intentId,leaseHash]
  );
  await client.query(
   "INSERT INTO construction_client_media_scan_audit(id,tenant_id,organization_id,upload_intent_id,attempt_number,event_type,lease_token_hash) VALUES($1,$2,$3,$4,1,'claimed',$5)",
   [randomUUID(),tenantId,organizationId,intentId,leaseHash]
  );
  await client.query("SELECT set_config('tpay.media_verification_context','server_verified',true)");
  await client.query(
   "UPDATE construction_client_media_upload_intents SET status='verified',verified_at=clock_timestamp(),scanner_engine='clamav-clamd-instream',scanner_verdict='clean',scanner_completed_at=clock_timestamp(),scan_lease_token_hash=NULL,scan_lease_expires_at=NULL WHERE id=$1",
   [intentId]
  );
  await client.query(
   "INSERT INTO construction_client_media_scan_audit(id,tenant_id,organization_id,upload_intent_id,attempt_number,event_type,lease_token_hash,object_sha256,object_byte_size,detected_mime_type,scanner_engine) VALUES($1,$2,$3,$4,1,'clean',$5,$6,4096,'image/jpeg','clamav-clamd-instream')",
   [randomUUID(),tenantId,organizationId,intentId,leaseHash,"a".repeat(64)]
  );
  const verified=await client.query("SELECT status,scanner_verdict,scanner_engine,scan_lease_token_hash FROM construction_client_media_upload_intents WHERE id=$1",[intentId]);
  assert.equal(verified.rows[0]?.status,"verified");
  assert.equal(verified.rows[0]?.scanner_verdict,"clean");
  assert.equal(verified.rows[0]?.scanner_engine,"clamav-clamd-instream");
  assert.equal(verified.rows[0]?.scan_lease_token_hash,null);
  await client.query("SAVEPOINT immutable_scan_audit");
  await assert.rejects(
   client.query("UPDATE construction_client_media_scan_audit SET error_code='tampered' WHERE upload_intent_id=$1",[intentId]),
   /BTP_MEDIA_SCAN_AUDIT_IMMUTABLE/
  );
  await client.query("ROLLBACK TO SAVEPOINT immutable_scan_audit");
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
