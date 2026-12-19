import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PostgresMicrofinanceRealtimeStore, type MicrofinanceRealtimeTx } from "../packages/microfinance/src/realtime-store.js";

class FakeTx {
 rows:Record<string,unknown>[]=[];
 notifications:string[]=[];
 sequence=0n;
 async query<T=Record<string,unknown>>(sql:string,values:unknown[]=[]):Promise<{rows:T[];rowCount:number|null}>{
   if(sql.includes("idempotency_key=$2"))return {rows:this.rows.filter(r=>r.idempotencyKey===values[1]).map(r=>r as T),rowCount:this.rows.length};
   if(sql.includes("INSERT INTO microfinance_field_stream_cursors"))return {rows:[],rowCount:1};
   if(sql.includes("SELECT last_sequence::text"))return {rows:[{lastSequence:this.sequence.toString()}] as T[],rowCount:1};
   if(sql.includes("INSERT INTO microfinance_field_events")){
     this.sequence=BigInt(values[2] as string);
     const r={id:values[0],organizationId:values[1],streamSequence:values[2],eventType:values[3],aggregateId:values[4],idempotencyKey:values[5],correlationId:values[6],occurredAt:values[7],payload:JSON.parse(values[8] as string),payloadHash:values[9],dispatch_state:"PENDING",attempts:0,available_at:values[7],claimed_by:null,claimed_at:null};
     this.rows.push(r);return {rows:[r as T],rowCount:1};
   }
   if(sql.includes("WITH candidate AS")){
     const r=this.rows.find(x=>x.organizationId===values[0]&&["PENDING","CLAIMED"].includes(String(x.dispatch_state))&&Date.parse(String(x.available_at))<=Date.parse(String(values[1]))&&(x.dispatch_state==="PENDING"||!x.claimed_at||Date.parse(String(x.claimed_at))<Date.parse(String(values[1]))-Number(values[3])*1000)&&Number(x.attempts)<Number(values[4]));
     if(!r)return {rows:[],rowCount:0};
     r.dispatch_state="CLAIMED";r.claimed_by=values[2];r.claimed_at=values[1];r.attempts=Number(r.attempts)+1;
     return {rows:[r as T],rowCount:1};
   }
   if(sql.includes("dispatch_state=CASE")){
     const r=this.rows.find(x=>x.id===values[0]&&x.organizationId===values[1]&&x.claimed_by===values[2]&&x.dispatch_state==="CLAIMED");
     if(!r)return {rows:[],rowCount:0};
     const outcome=String(values[3]);
     r.dispatch_state=outcome==="SENT"?"SENT":outcome==="DEAD"||Number(r.attempts)>=Number(values[6])?"DEAD":"PENDING";
     if(outcome==="RETRY"&&r.dispatch_state==="PENDING")r.available_at=new Date(Date.parse(String(values[4]))+Math.min(300,Math.pow(2,Math.min(Number(r.attempts),8)))*1000).toISOString();
     r.claimed_by=null;r.claimed_at=null;
     return {rows:[],rowCount:1};
   }
   if(sql.includes("SELECT pg_notify")){this.notifications.push(String(values[1]));return {rows:[{pg_notify:""}] as T[],rowCount:1};}
   if(sql.includes("UPDATE microfinance_field_stream_cursors"))return {rows:[],rowCount:1};
   if(sql.includes("SELECT min(stream_sequence)"))return {rows:[{oldest:this.rows[0]?.streamSequence??null,latest:this.rows.at(-1)?.streamSequence??null}] as T[],rowCount:1};
   if(sql.includes("FROM microfinance_field_events WHERE organization_id=$1 AND stream_sequence>$2"))return {rows:this.rows.filter(r=>BigInt(String(r.streamSequence))>BigInt(values[1] as string)).map(r=>r as T),rowCount:this.rows.length};
   return {rows:[],rowCount:0};
 }
}
class FakeDb extends FakeTx { async transaction<T>(work:(tx:MicrofinanceRealtimeTx)=>Promise<T>):Promise<T>{return work(this);} }
const event=(overrides:Record<string,unknown>={})=>({
 organizationId:randomUUID(),eventType:"field.visit.recorded" as const,aggregateId:randomUUID(),
 idempotencyKey:"visit.event.0001",correlationId:randomUUID(),occurredAt:"2026-12-12T10:00:00.000Z",
 payload:{visitId:randomUUID(),status:"completed"},...overrides
});

test("MF realtime append persists ordered events and returns idempotent replay",async()=>{
 const db=new FakeDb(),store=new PostgresMicrofinanceRealtimeStore(db),input=event();
 const first=await store.appendInTransaction(db,input),second=await store.appendInTransaction(db,input);
 assert.equal(first.streamSequence,"1");assert.equal(second.id,first.id);assert.equal(db.rows.length,1);
 assert.equal(db.notifications.length,1);
 assert.deepEqual(JSON.parse(db.notifications[0]!),{organizationId:input.organizationId,streamSequence:"1"});
});
test("MF realtime rejects same idempotency key with different payload",async()=>{
 const db=new FakeDb(),store=new PostgresMicrofinanceRealtimeStore(db),input=event();
 await store.appendInTransaction(db,input);
 await assert.rejects(store.appendInTransaction(db,{...input,payload:{visitId:randomUUID(),status:"failed"}}),/MF_REALTIME_IDEMPOTENCY_CONFLICT/);
});
test("MF realtime refuses personal and financial data in event payloads",async()=>{
 const db=new FakeDb(),store=new PostgresMicrofinanceRealtimeStore(db);
 await assert.rejects(store.appendInTransaction(db,event({payload:{customerPhone:"+22890000000"}})),/MF_REALTIME_SENSITIVE_PAYLOAD_FIELD/);
 await assert.rejects(store.appendInTransaction(db,event({payload:{amount:1000}})),/MF_REALTIME_SENSITIVE_PAYLOAD_FIELD/);
});
test("MF realtime replay is scoped and bounded",async()=>{
 const db=new FakeDb(),store=new PostgresMicrofinanceRealtimeStore(db),input=event();
 await store.appendInTransaction(db,input);
 const replay=await store.replay(input.organizationId,0n,50);
 assert.equal(replay.state,"OK");if(replay.state==="OK")assert.equal(replay.events.length,1);
 await assert.rejects(store.replay(input.organizationId,-1n),/MF_REALTIME_CURSOR_INVALID/);
});


test("MF realtime dispatcher claims are exclusive, retry with backoff and settle only for the owner",async()=>{
 const db=new FakeDb(),store=new PostgresMicrofinanceRealtimeStore(db),input=event();
 const persisted=await store.appendInTransaction(db,input);
 const now="2026-12-12T10:00:00.000Z";
 const first=await store.claimNext(input.organizationId,"worker-a",now,30,4);
 assert.equal(first?.id,persisted.id);
 assert.equal(await store.claimNext(input.organizationId,"worker-b",now,30,4),undefined);
 assert.equal(await store.settleClaim({eventId:persisted.id,organizationId:input.organizationId,workerId:"worker-b",outcome:"SENT",now}),false);
 assert.equal(await store.settleClaim({eventId:persisted.id,organizationId:input.organizationId,workerId:"worker-a",outcome:"RETRY",now}),true);
 assert.equal(await store.claimNext(input.organizationId,"worker-b",new Date(Date.parse(now)+1000).toISOString(),30,4),undefined);
 const retried=await store.claimNext(input.organizationId,"worker-b",new Date(Date.parse(now)+3000).toISOString(),30,4);
 assert.equal(retried?.id,persisted.id);
 assert.equal(await store.settleClaim({eventId:persisted.id,organizationId:input.organizationId,workerId:"worker-b",outcome:"SENT",now:new Date(Date.parse(now)+3000).toISOString()}),true);
 assert.equal(db.rows[0]?.dispatch_state,"SENT");
 assert.equal(await store.claimNext(input.organizationId,"worker-c",new Date(Date.parse(now)+6000).toISOString(),30,4),undefined);
});

test("MF realtime replay rejects a cursor ahead of the durable stream head",async()=>{
 const db=new FakeDb(),store=new PostgresMicrofinanceRealtimeStore(db),input=event();
 await store.appendInTransaction(db,input);
 const future=await store.replay(input.organizationId,2n,50);
 assert.equal(future.state,"CURSOR_EXPIRED");
 if(future.state==="CURSOR_EXPIRED"){
   assert.equal(future.oldestSequence,"1");
   assert.equal(future.latestSequence,"1");
 }
});
