import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PostgresMicrofinanceRealtimeStore, type MicrofinanceRealtimeTx } from "../packages/microfinance/src/realtime-store.js";

class FakeTx {
 rows:Record<string,unknown>[]=[];
 sequence=0n;
 async query<T=Record<string,unknown>>(sql:string,values:unknown[]=[]):Promise<{rows:T[];rowCount:number|null}>{
   if(sql.includes("SELECT id,organization_id AS"))return {rows:this.rows.filter(r=>r.idempotencyKey===values[1]).map(r=>r as T),rowCount:this.rows.length};
   if(sql.includes("INSERT INTO microfinance_field_stream_cursors"))return {rows:[],rowCount:1};
   if(sql.includes("SELECT last_sequence::text"))return {rows:[{lastSequence:this.sequence.toString()}] as T[],rowCount:1};
   if(sql.includes("INSERT INTO microfinance_field_events")){
     this.sequence=BigInt(values[2] as string);
     const r={id:values[0],organizationId:values[1],streamSequence:values[2],eventType:values[3],aggregateId:values[4],idempotencyKey:values[5],correlationId:values[6],occurredAt:values[7],payload:JSON.parse(values[8] as string),payloadHash:values[9]};
     this.rows.push(r);return {rows:[r as T],rowCount:1};
   }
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
