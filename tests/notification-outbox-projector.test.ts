import test from "node:test";
import assert from "node:assert/strict";
import { PostgresNotificationOutboxProjector,NOTIFICATION_DOMAIN_EVENT_RULES } from "../packages/notifications/src/postgres-notification-outbox-projector.js";

const org="22222222-2222-4222-8222-222222222222";
const recipient="11111111-1111-4111-8111-111111111111";
const eventId="33333333-3333-4333-8333-333333333333";
function fakePool(events:Array<Record<string,unknown>>,insertCount=1){
 const calls:Array<{sql:string;values?:unknown[]}>=[];
 const client={
  query:async(sql:string,values?:unknown[])=>{
   calls.push({sql,values});
   if(sql.includes("WITH picked AS"))return {rows:events,rowCount:events.length};
   if(sql.startsWith("INSERT INTO notification_intents"))return {rows:insertCount?[{id:"44444444-4444-4444-8444-444444444444"}]:[],rowCount:insertCount};
   return {rows:[],rowCount:1};
  },
  release:()=>calls.push({sql:"RELEASE"})
 };
 return {pool:{connect:async()=>client} as any,calls};
}
const event=(payload:unknown,event_type="payment.settled")=>({
 id:eventId,organization_id:org,event_type,aggregate_id:eventId,
 occurred_at:"2027-01-01T10:00:00.000Z",payload,attempts:1
});

test("projector allowlists business event categories and priorities",()=>{
 assert.equal(NOTIFICATION_DOMAIN_EVENT_RULES["payment.settled"]?.category,"payment");
 assert.equal(NOTIFICATION_DOMAIN_EVENT_RULES["payment.reversed"]?.priority,"critical");
 assert.equal(NOTIFICATION_DOMAIN_EVENT_RULES["microfinance.installment.overdue"]?.category,"microfinance");
 assert.equal(NOTIFICATION_DOMAIN_EVENT_RULES["tontine.contribution.confirmed"]?.category,"tontine");
 assert.equal(NOTIFICATION_DOMAIN_EVENT_RULES["education.attendance.absent"]?.category,"education");
 assert.equal(NOTIFICATION_DOMAIN_EVENT_RULES["marketplace.order.delivered"]?.category,"marketplace");
});

test("projector claims with SKIP LOCKED, creates recipient-scoped inbox intents and acknowledges atomically",async()=>{
 const {pool,calls}=fakePool([event({notification:{recipientUserIds:[recipient],title:"Payment settled",body:"Payment confirmed",resourceType:"payment",resourceId:eventId}})]);
 const projector=new PostgresNotificationOutboxProjector(pool,{workerId:"worker-a",batchSize:10});
 const result=await projector.processBatch();
 assert.deepEqual(result,{claimed:1,projected:1,deduplicated:0,deadLettered:0});
 const claim=calls.find(x=>x.sql.includes("WITH picked AS"));
 assert.ok(claim?.sql.includes("FOR UPDATE SKIP LOCKED"));
 const insert=calls.find(x=>x.sql.startsWith("INSERT INTO notification_intents"));
 assert.equal(insert?.values?.[2],recipient);
 assert.equal(insert?.values?.[4],eventId);
 assert.equal(insert?.values?.[8],"payment");
 assert.ok(calls.some(x=>x.sql.includes("SET published_at=now()")));
 assert.ok(calls.some(x=>x.sql==="COMMIT"));
});

test("projector deduplicates retries using existing notification_intents idempotency key",async()=>{
 const {pool}=fakePool([event({notification:{recipientUserIds:[recipient],title:"Payment settled"}})],0);
 const result=await new PostgresNotificationOutboxProjector(pool,{workerId:"worker-b"}).processBatch();
 assert.equal(result.projected,0);assert.equal(result.deduplicated,1);assert.equal(result.deadLettered,0);
});

test("invalid notification projection is recorded in dead-letter evidence without raw payload",async()=>{
 const {pool,calls}=fakePool([event({notification:{recipientUserIds:["not-a-uuid"],title:"Invalid"}})]);
 const result=await new PostgresNotificationOutboxProjector(pool,{workerId:"worker-c"}).processBatch();
 assert.equal(result.deadLettered,1);
 const dead=calls.find(x=>x.sql.includes("INSERT INTO notification_outbox_failures"));
 assert.equal(dead?.values?.[3],"NOTIFICATION_RECIPIENTS_INVALID");
 assert.ok(!JSON.stringify(dead?.values).includes("not-a-uuid"));
 assert.ok(calls.some(x=>x.sql.includes("SET published_at=now()")));
});

test("worker configuration rejects unbounded batch and lease values",async()=>{
 const {pool}=fakePool([]);
 assert.throws(()=>new PostgresNotificationOutboxProjector(pool,{batchSize:1000}),/NOTIFICATION_BATCH_SIZE_INVALID/);
 assert.throws(()=>new PostgresNotificationOutboxProjector(pool,{leaseMs:10}),/NOTIFICATION_LEASE_INVALID/);
});
