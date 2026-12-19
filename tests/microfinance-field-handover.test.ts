import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { FieldHandoverService, type HandoverDatabase, type HandoverTransaction, type HandoverQueryResult } from "../packages/microfinance/src/field-handover-service.js";

class FakeHandoverDb implements HandoverDatabase {
 handover:Record<string,unknown>|undefined;
 items:Record<string,unknown>[]=[];
 assignments:Record<string,unknown>[]=[];
 events:Record<string,unknown>[]=[];
 outbox:Record<string,unknown>[]=[];
 streamSequence=0n;
 async transaction<T>(work:(tx:HandoverTransaction)=>Promise<T>):Promise<T>{
  const tx:HandoverTransaction={query:async(sql,values=[]):Promise<HandoverQueryResult>=>{
   if(sql.includes("INSERT INTO microfinance_field_stream_cursors"))return {rows:[],rowCount:1};
   if(sql.includes("SELECT last_sequence::text"))return {rows:[{lastSequence:this.streamSequence.toString()}],rowCount:1};
   if(sql.includes("INSERT INTO microfinance_field_events")){
    this.streamSequence=BigInt(String(values[2]));
    const event={id:values[0],organization_id:values[1],stream_sequence:values[2],event_type:values[3],aggregate_id:values[4],correlation_id:values[6],occurred_at:values[7],payload:JSON.parse(String(values[8])),payload_hash:values[9]};
    this.outbox.push(event);
    return {rows:[{id:event.id,organizationId:event.organization_id,streamSequence:String(event.stream_sequence),eventType:event.event_type,aggregateId:event.aggregate_id,correlationId:event.correlation_id,occurredAt:event.occurred_at,payload:event.payload,payloadHash:event.payload_hash}],rowCount:1};
   }
   if(sql.includes("UPDATE microfinance_field_stream_cursors"))return {rows:[],rowCount:1};
   if(sql.includes("SELECT actor_id FROM education_actors")){const agentIds=values[1] as string[];return {rows:[{actor_id:agentIds[0]},{actor_id:agentIds[1]}],rowCount:2};}
   if(sql.includes("SELECT id FROM customer_field_assignments"))return {rows:[{id:randomUUID()}],rowCount:1};
   if(sql.includes("INSERT INTO customer_field_handover_cases")){
    this.handover={id:values[0],organization_id:values[1],source_agent_id:values[2],target_agent_id:values[3],route_id:values[4],status:"proposed",reason:values[5],plan_hash:values[6],plan_expires_at:values[7],proposed_by:values[8]};
    return {rows:[],rowCount:1};
   }
   if(sql.includes("INSERT INTO customer_field_handover_items")){
    this.items.push({organization_id:values[0],handover_id:values[1],customer_id:values[2],previous_agent_id:values[3],next_agent_id:values[4],distance_km:values[5],item_plan_hash:values[6]});
    return {rows:[],rowCount:1};
   }
   if(sql.includes("SELECT event_hash FROM customer_field_handover_events"))return {rows:this.events.length?[{event_hash:this.events.at(-1)!.event_hash}]:[],rowCount:this.events.length};
   if(sql.includes("INSERT INTO customer_field_handover_events")){
    this.events.push({event_type:values[4],event_hash:values[9]});
    return {rows:[],rowCount:1};
   }
   if(sql.includes("SELECT * FROM customer_field_handover_cases"))return {rows:this.handover?[{...this.handover}]:[],rowCount:this.handover?1:0};
   if(sql.includes("SELECT customer_id,previous_agent_id,next_agent_id,distance_km,item_plan_hash"))return {rows:this.items.map(x=>({...x})),rowCount:this.items.length};
   if(sql.includes("SELECT id,route_id FROM customer_field_assignments"))return {rows:[{id:randomUUID(),route_id:"route_id" in (this.handover??{})?this.handover?.route_id:null}],rowCount:1};
   if(sql.includes("UPDATE customer_field_handover_cases SET status='expired'")){if(this.handover)this.handover={...this.handover,status:"expired"};return {rows:[],rowCount:1};}
   if(sql.includes("UPDATE customer_field_handover_cases SET status='approved'")){if(this.handover)this.handover={...this.handover,status:"approved",approved_by:values[2]};return {rows:[],rowCount:1};}
   if(sql.includes("UPDATE customer_field_handover_cases SET status='applied'")){if(this.handover)this.handover={...this.handover,status:"applied"};return {rows:[],rowCount:1};}
   if(sql.includes("UPDATE customer_field_assignments SET status='ended'"))return {rows:[],rowCount:1};
   if(sql.includes("INSERT INTO customer_field_assignments")){this.assignments.push({agent_id:values[4],customer_id:values[2],route_id:values[3],status:"active"});return {rows:[],rowCount:1};}
   return {rows:[],rowCount:0};
  }};
  return work(tx);
 }
}
const fixture=()=>({organizationId:randomUUID(),sourceAgentId:randomUUID(),targetAgentId:randomUUID(),customerId:randomUUID(),proposedBy:randomUUID(),correlationId:randomUUID()});
test("field handover requires maker-checker and atomically transfers operational assignments only",async()=>{
 const db=new FakeHandoverDb(),now=new Date("2026-12-11T12:00:00.000Z"),service=new FieldHandoverService(db,()=>now),x=fixture();
 const proposal=await service.propose({organizationId:x.organizationId,sourceAgentId:x.sourceAgentId,targetAgentId:x.targetAgentId,reason:"coverage_gap",proposedBy:x.proposedBy,expiresAt:"2026-12-11T13:00:00.000Z",correlationId:x.correlationId,items:[{customerId:x.customerId,distanceKm:1.23456}]});
 await assert.rejects(service.approve({organizationId:x.organizationId,handoverId:String(proposal.id),approverId:x.proposedBy,expectedPlanHash:String(proposal.planHash),correlationId:randomUUID()}),/FIELD_HANDOVER_MAKER_CHECKER_REQUIRED/);
 const result=await service.approve({organizationId:x.organizationId,handoverId:String(proposal.id),approverId:randomUUID(),expectedPlanHash:String(proposal.planHash),correlationId:randomUUID()});
 assert.equal(result.status,"applied");
 assert.equal(result.financialOwnershipTransferred,false);
 assert.equal(db.assignments.length,1);
 assert.equal(db.assignments[0]?.agent_id,x.targetAgentId);
 assert.deepEqual(db.events.map(e=>e.event_type),["proposed","approved","applied"]);
 assert.deepEqual(db.outbox.map(e=>e.event_type),["field.handover.applied"]);
 assert.equal((db.outbox[0]?.payload as Record<string,unknown>).financialOwnershipTransferred,false);
});
test("field handover rejects invalid or duplicate customers and short expiry windows",async()=>{
 const service=new FieldHandoverService(new FakeHandoverDb(),()=>new Date("2026-12-11T12:00:00.000Z")),x=fixture();
 const base={organizationId:x.organizationId,sourceAgentId:x.sourceAgentId,targetAgentId:x.targetAgentId,reason:"coverage_gap" as const,proposedBy:x.proposedBy,expiresAt:"2026-12-11T12:00:30.000Z",correlationId:x.correlationId,items:[{customerId:x.customerId,distanceKm:1}]};
 await assert.rejects(service.propose(base),/FIELD_HANDOVER_EXPIRY_INVALID/);
 await assert.rejects(service.propose({...base,expiresAt:"2026-12-11T13:00:00.000Z",items:[{customerId:x.customerId,distanceKm:1},{customerId:x.customerId,distanceKm:2}]}),/FIELD_HANDOVER_DUPLICATE_CUSTOMER/);
});
