import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { applyMigrations } from "../packages/finance/src/postgres-migrations.js";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const databaseUrl=process.env.TPAY_DATABASE_URL;
test("notification inbox migration projects committed delivery and read transitions into durable replay journal",{skip:!databaseUrl&&"TPAY_DATABASE_URL is not configured"},async()=>{
 const client=new pg.Client({connectionString:databaseUrl});
 await client.connect();
 const organizationId=randomUUID(),recipient=randomUUID(),notificationId=randomUUID(),eventId=randomUUID();
 try{
  await applyMigrations(client,pathToFileURL(join(process.cwd(),"migrations")+"/"));
  await client.query("INSERT INTO organizations(id,name,status,created_at) VALUES($1,'notification-inbox-live-test','active',now())",[organizationId]);
  await client.query(
   "INSERT INTO notification_intents(id,organization_id,recipient_user_id,channel,template,event_id,event_type,sensitivity,created_at,category,priority,title,body,sent_at) VALUES($1,$2,$3,'in_app','test_template',$4,'test.notification','generic',now(),'system','normal','Test notification','Durable inbox body',now())",
   [notificationId,organizationId,recipient,eventId]
  );
  const created=await client.query("SELECT event_type,payload FROM notification_inbox_events WHERE notification_id=$1",[notificationId]);
  assert.equal(created.rowCount,1);
  assert.equal(created.rows[0]?.event_type,"notification.created");
  assert.equal(created.rows[0]?.payload.title,"Test notification");
  await client.query("UPDATE notification_intents SET read_at=now() WHERE id=$1",[notificationId]);
  const events=await client.query("SELECT event_type FROM notification_inbox_events WHERE notification_id=$1 ORDER BY sequence_id",[notificationId]);
  assert.deepEqual(events.rows.map(row=>row.event_type),["notification.created","notification.read"]);
  const policies=await client.query("SELECT policyname FROM pg_policies WHERE tablename='notification_inbox_events' AND policyname='notification_inbox_events_recipient_scope'");
  assert.equal(policies.rowCount,1);
 }finally{
  await client.query("DELETE FROM notification_inbox_events WHERE notification_id=$1",[notificationId]).catch(()=>undefined);
  await client.query("DELETE FROM notification_intents WHERE id=$1",[notificationId]).catch(()=>undefined);
  await client.query("DELETE FROM organizations WHERE id=$1",[organizationId]).catch(()=>undefined);
  await client.end();
 }
});
