import test from "node:test";
import assert from "node:assert/strict";
import { PostgresNotificationInbox } from "../packages/notifications/src/postgres-notification-inbox.js";

const actor="11111111-1111-4111-8111-111111111111";
const org="22222222-2222-4222-8222-222222222222";
function fakePool(handler:(sql:string,values?:unknown[])=>Promise<any>|any){
 const calls:Array<{sql:string;values?:unknown[]}>=[];
 const client={
  query:async(sql:string,values?:unknown[])=>{calls.push({sql,values});return await handler(sql,values)},
  release:()=>{calls.push({sql:"RELEASE"})}
 };
 return {pool:{connect:async()=>client} as any,calls};
}

test("notification inbox applies authenticated tenant and actor context before reading",async()=>{
 const {pool,calls}=fakePool(sql=>{
  if(sql.startsWith("SELECT id,category"))return {rows:[{id:"33333333-3333-4333-8333-333333333333",category:"payment",priority:"high",title:"Payment updated",body:"Status changed",created_at:"2027-01-01T10:00:00.000Z",read_at:null,expires_at:null,resource_type:"payment",resource_id:"pay-1"}],rowCount:1};
  if(sql.startsWith("SELECT count(*)"))return {rows:[{count:1}],rowCount:1};
  return {rows:[],rowCount:0};
 });
 const inbox=new PostgresNotificationInbox(pool);
 const page=await inbox.list({organizationId:org,actorId:actor});
 assert.equal(page.items.length,1);
 assert.equal(page.unreadCount,1);
 assert.ok(calls.some(call=>call.sql.includes("set_config('tpay.organization_id'")&&call.values?.[0]===org&&call.values?.[1]===actor));
 assert.ok(calls.some(call=>call.sql.includes("tpay_current_notification_actor_id()")));
});

test("notification inbox rejects malformed principal and untrusted cursor before database access",async()=>{
 const {pool,calls}=fakePool(()=>({rows:[],rowCount:0}));
 const inbox=new PostgresNotificationInbox(pool);
 await assert.rejects(()=>inbox.list({organizationId:"not-a-uuid",actorId:actor}),/NOTIFICATION_ORGANIZATION_ID_INVALID/);
 await assert.rejects(()=>inbox.list({organizationId:org,actorId:actor},{cursor:"../../other-tenant"}),/NOTIFICATION_CURSOR_INVALID/);
 assert.equal(calls.length,0);
});

test("notification replay validates monotonic numeric cursor and returns server event sequence",async()=>{
 const {pool,calls}=fakePool(sql=>{
  if(sql.startsWith("SELECT sequence_id"))return {rows:[{sequence_id:"18",event_id:"44444444-4444-4444-8444-444444444444",event_type:"notification.created",occurred_at:"2027-01-01T10:00:00.000Z",notification_id:"33333333-3333-4333-8333-333333333333",payload:{title:"Hello"}}],rowCount:1};
  return {rows:[],rowCount:0};
 });
 const inbox=new PostgresNotificationInbox(pool);
 const result=await inbox.replay({organizationId:org,actorId:actor},{afterSequence:"17",limit:10});
 assert.equal(result.events[0]?.sequenceId,"18");
 assert.equal(result.nextSequence,"18");
 assert.ok(calls.some(call=>call.sql.includes("sequence_id>$1::bigint")&&call.values?.[0]==="17"));
 await assert.rejects(()=>inbox.replay({organizationId:org,actorId:actor},{afterSequence:"-1"}),/NOTIFICATION_REPLAY_CURSOR_INVALID/);
});

test("mark-read uses an idempotent timestamp update and returns committed projection",async()=>{
 const {pool,calls}=fakePool(sql=>{
  if(sql.startsWith("UPDATE notification_intents"))return {rows:[{read_at:"2027-01-01T10:00:00.000Z"}],rowCount:1};
  return {rows:[],rowCount:0};
 });
 const inbox=new PostgresNotificationInbox(pool,{now:()=>new Date("2027-01-01T10:00:00.000Z")});
 const result=await inbox.markRead({organizationId:org,actorId:actor},"33333333-3333-4333-8333-333333333333");
 assert.equal(result.updated,true);
 const update=calls.find(call=>call.sql.startsWith("UPDATE notification_intents"));
 assert.equal(update?.values?.length,2);
});
