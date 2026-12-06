import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { applyMigrations } from "../packages/finance/src/postgres-migrations.js";

const databaseUrl=process.env.TPAY_DATABASE_URL;

test("BTP-012 PostgreSQL persists client grants, published progress, verified media and scoped requests",{
 skip:!databaseUrl&&"TPAY_DATABASE_URL is not configured"
},async()=>{
 const client=new pg.Client({connectionString:databaseUrl});
 await client.connect();
 const tenantId="btp-012-"+randomUUID(),organizationId=randomUUID(),projectId=randomUUID(),siteId=randomUUID();
 const actorId=randomUUID(),clientSubjectId=randomUUID(),publicationId=randomUUID();
 try{
  await applyMigrations(client,pathToFileURL(join(process.cwd(),"migrations")+"/"));
  await client.query("BEGIN");
  await client.query("INSERT INTO organizations (id,name,status,created_at) VALUES ($1,'BTP-012 client test','active',now())",[organizationId]);
  await client.query("INSERT INTO tpay_tenants (id,status) VALUES ($1,'active')",[tenantId]);
  await client.query("INSERT INTO tpay_organization_tenants (tenant_id,organization_id,status) VALUES ($1,$2,'active')",[tenantId,organizationId]);
  await client.query("SELECT set_config('tpay.tenant_id',$1,true),set_config('tpay.organization_id',$2,true)",[tenantId,organizationId]);
  await client.query("INSERT INTO construction_projects (id,tenant_id,organization_id,code,name,currency,created_by) VALUES ($1,$2,$3,'BTP012-P1','Client portal test','XOF',$4)",[projectId,tenantId,organizationId,actorId]);
  await client.query("INSERT INTO construction_sites (id,tenant_id,organization_id,project_id,code,name,created_by) VALUES ($1,$2,$3,$4,'BTP012-S1','Site client test',$5)",[siteId,tenantId,organizationId,projectId,actorId]);
  const access=await client.query(
   "INSERT INTO construction_client_project_access(id,tenant_id,organization_id,project_id,client_subject_id,granted_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
   [randomUUID(),tenantId,organizationId,projectId,clientSubjectId,actorId]
  );
  assert.ok(access.rows[0]?.id);
  await client.query(
   "INSERT INTO construction_client_progress_publications(id,tenant_id,organization_id,project_id,site_id,milestone_code,title,summary,progress_percent,published_by) VALUES ($1,$2,$3,$4,$5,'FOUNDATIONS','Fondations terminées','Les fondations ont été contrôlées et publiées.',35,$6)",
   [publicationId,tenantId,organizationId,projectId,siteId,actorId]
  );

  const mediaId=randomUUID(),uploadIntentId=randomUUID();
  const objectKey="private/"+tenantId+"/"+organizationId+"/"+projectId+"/"+uploadIntentId;
  await client.query(
   "INSERT INTO construction_client_media_upload_intents(id,tenant_id,organization_id,project_id,media_type,title,declared_mime_type,declared_byte_size,private_object_key,idempotency_key,requested_by,expires_at) VALUES ($1,$2,$3,$4,'photo','Fondations - vue nord','image/jpeg',1024,$5,$6,$7,now()+interval '10 minutes')",
   [uploadIntentId,tenantId,organizationId,projectId,objectKey,"btp012-media-"+uploadIntentId,actorId]
  );
  await client.query("UPDATE construction_client_media_upload_intents SET upload_url_expires_at=now()-interval '1 second' WHERE id=$1",[uploadIntentId]);
  await client.query("UPDATE construction_client_media_upload_intents SET status='uploaded',uploaded_at=clock_timestamp() WHERE id=$1",[uploadIntentId]);
  await client.query(
   "UPDATE construction_client_media_upload_intents SET status='quarantined',actual_mime_type='image/jpeg',actual_byte_size=1024,sha256=$2 WHERE id=$1",
   [uploadIntentId,"a".repeat(64)]
  );
  await client.query("SELECT set_config('tpay.media_verification_context','server_verified',true)");
  await client.query(
   "UPDATE construction_client_media_upload_intents SET status='verified',verified_at=clock_timestamp(),scanner_engine='clamav-instream-test',scanner_verdict='clean',scanner_completed_at=clock_timestamp() WHERE id=$1",
   [uploadIntentId]
  );

  await client.query(
   "INSERT INTO construction_client_media_publications(id,tenant_id,organization_id,project_id,progress_publication_id,upload_intent_id,media_type,title,private_object_key,detected_mime_type,byte_size,sha256,uploaded_by,status) VALUES ($1,$2,$3,$4,$5,$6,'photo','Fondations - vue nord','untrusted/client/key','image/png',999,'$7',$8,'pending_review')",
   [mediaId,tenantId,organizationId,projectId,publicationId,uploadIntentId,"b".repeat(64),actorId]
  );
  const pending=await client.query(
   "SELECT private_object_key,detected_mime_type,byte_size,sha256,status FROM construction_client_media_publications WHERE id=$1",
   [mediaId]
  );
  assert.equal(pending.rows[0]?.private_object_key,objectKey);
  assert.equal(pending.rows[0]?.detected_mime_type,"image/jpeg");
  assert.equal(Number(pending.rows[0]?.byte_size),1024);
  assert.equal(pending.rows[0]?.sha256,"a".repeat(64));
  assert.equal(pending.rows[0]?.status,"pending_review");

  await client.query("SAVEPOINT publication_requires_server_context");
  await assert.rejects(
   client.query("UPDATE construction_client_media_publications SET status='published',published_by=$2 WHERE id=$1",[mediaId,actorId]),
   /BTP_MEDIA_PUBLICATION_SERVER_ONLY/
  );
  await client.query("ROLLBACK TO SAVEPOINT publication_requires_server_context");
  await client.query("SELECT set_config('tpay.media_publication_context','server_publish',true)");
  await client.query(
   "UPDATE construction_client_media_publications SET status='published',published_by=$2 WHERE id=$1",
   [mediaId,actorId]
  );

  const unverifiedIntentId=randomUUID();
  await client.query(
   "INSERT INTO construction_client_media_upload_intents(id,tenant_id,organization_id,project_id,media_type,title,declared_mime_type,declared_byte_size,private_object_key,idempotency_key,requested_by,expires_at) VALUES ($1,$2,$3,$4,'photo','Non vérifié','image/jpeg',100,$5,$6,$7,now()+interval '10 minutes')",
   [unverifiedIntentId,tenantId,organizationId,projectId,"private/"+tenantId+"/"+unverifiedIntentId,"btp012-unverified-"+unverifiedIntentId,actorId]
  );
  await client.query("SAVEPOINT publication_requires_clean_scan");
  await assert.rejects(
   client.query(
    "INSERT INTO construction_client_media_publications(id,tenant_id,organization_id,project_id,upload_intent_id,media_type,title,private_object_key,detected_mime_type,byte_size,sha256,uploaded_by,status) VALUES ($1,$2,$3,$4,$5,'photo','Non vérifié','private/fake','image/jpeg',100,$6,$7,'pending_review')",
    [randomUUID(),tenantId,organizationId,projectId,unverifiedIntentId,"c".repeat(64),actorId]
   ),
   /BTP_MEDIA_PUBLICATION_MEDIA_NOT_VERIFIED/
  );
  await client.query("ROLLBACK TO SAVEPOINT publication_requires_clean_scan");

  await client.query(
   "INSERT INTO construction_client_requests(id,tenant_id,organization_id,project_id,client_subject_id,request_type,subject,message,idempotency_key) VALUES ($1,$2,$3,$4,$5,'observation','Question sur les fondations','Merci de préciser le prochain jalon.','btp012-client-request-0001')",
   [randomUUID(),tenantId,organizationId,projectId,clientSubjectId]
  );
  const flags=await client.query(
   "SELECT relname,relrowsecurity,relforcerowsecurity FROM pg_class WHERE relname=ANY($1::text[]) ORDER BY relname",
   [["construction_client_project_access","construction_client_progress_publications","construction_client_media_publications","construction_client_requests","construction_client_access_audit"]]
  );
  assert.equal(flags.rows.length,5);
  assert.ok(flags.rows.every(row=>row.relrowsecurity===true&&row.relforcerowsecurity===true));
  const visible=await client.query(
   "SELECT p.progress_percent,m.id AS media_id,m.private_object_key FROM construction_client_progress_publications p JOIN construction_client_media_publications m ON m.tenant_id=p.tenant_id AND m.organization_id=p.organization_id AND m.progress_publication_id=p.id WHERE p.tenant_id=$1 AND p.organization_id=$2 AND p.project_id=$3 AND p.status='published' AND m.status='published'",
   [tenantId,organizationId,projectId]
  );
  assert.equal(visible.rows[0]?.progress_percent,"35.00");
  assert.equal(visible.rows[0]?.media_id,mediaId);
  assert.equal(visible.rows[0]?.private_object_key,objectKey);
  await client.query("ROLLBACK");
 }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
 finally{await client.end();}
});
