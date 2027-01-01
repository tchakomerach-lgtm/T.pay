import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { applyMigrations } from "../packages/finance/src/postgres-migrations.js";
import { PostgresNotificationOutboxProjector } from "../packages/notifications/src/postgres-notification-outbox-projector.js";

const databaseUrl=process.env.TPAY_DATABASE_URL;
test("live PostgreSQL projects an existing domain outbox event into inbox and replay journal",{skip:!databaseUrl&&"TPAY_DATABASE_URL is not configured"},async()=>{
 const pool=new pg.Pool({connectionString:databaseUrl});
 const organizationId=randomUUID(),recipientId=randomUUID(),eventId=randomUUID();
 try{
  const client=await pool.connect();
  try{await applyMigrations(client,pathToFileURL(join(process.cwd(),"migrations")+"/"));}
  finally{client.release();}
  await pool.query("INSERT INTO organizations(id,name,status,created_at) VALUES($1,'notification-outbox-live-test','active',now())",[organizationId]);
  await pool.query(
   "INSERT INTO outbox_events(id,organization_id,event_type,aggregate_id,occurred_at,payload) VALUES($1,$2,'payment.settled',$1,now(),$3::jsonb)",
   [eventId,organizationId,JSON.stringify({notification:{recipientUserIds:[recipientId],title:"Payment settled",body:"Payment confirmed",resourceType:"payment",resourceId:eventId}})]
  );
  const result=await new PostgresNotificationOutboxProjector(pool,{workerId:"postgres-live-test"}).processBatch();
  assert.deepEqual(result,{claimed:1,projected:1,deduplicated:0,deadLettered:0});
  const inbox=await pool.query("SELECT id,title,category,priority,sent_at FROM notification_intents WHERE event_id=$1 AND recipient_user_id=$2",[eventId,recipientId]);
  assert.equal(inbox.rowCount,1);
  assert.equal(inbox.rows[0]?.title,"Payment settled");
  assert.equal(inbox.rows[0]?.category,"payment");
  const journal=await pool.query("SELECT event_type FROM notification_inbox_events WHERE notification_id=$1",[inbox.rows[0]?.id]);
  assert.deepEqual(journal.rows.map(row=>row.event_type),["notification.created"]);
  const outbox=await pool.query("SELECT published_at,claimed_by FROM outbox_events WHERE id=$1",[eventId]);
  assert.ok(outbox.rows[0]?.published_at);
  assert.equal(outbox.rows[0]?.claimed_by,null);
 }finally{
  await pool.query("DELETE FROM notification_inbox_events WHERE organization_id=$1",[organizationId]).catch(()=>undefined);
  await pool.query("DELETE FROM notification_intents WHERE organization_id=$1",[organizationId]).catch(()=>undefined);
  await pool.query("DELETE FROM notification_outbox_failures WHERE organization_id=$1",[organizationId]).catch(()=>undefined);
  await pool.query("DELETE FROM outbox_events WHERE organization_id=$1",[organizationId]).catch(()=>undefined);
  await pool.query("DELETE FROM organizations WHERE id=$1",[organizationId]).catch(()=>undefined);
  await pool.end();
 }
});
