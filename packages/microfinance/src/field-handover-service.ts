import { createHash, randomUUID } from "node:crypto";
import { PostgresMicrofinanceRealtimeStore } from "./realtime-store.js";

export interface HandoverQueryResult { rows: Record<string, unknown>[]; rowCount: number | null }
export interface HandoverTransaction { query(sql:string,values?:unknown[]):Promise<HandoverQueryResult> }
export interface HandoverDatabase { transaction<T>(work:(tx:HandoverTransaction)=>Promise<T>):Promise<T> }
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const validUuid=(v:string,n:string)=>{if(!UUID.test(v))throw new Error("FIELD_HANDOVER_INVALID_"+n.toUpperCase());};
const hash=(v:string)=>createHash("sha256").update(v).digest("hex");

export interface HandoverItemInput { customerId:string; distanceKm:number }
export class FieldHandoverService {
 private readonly realtime:PostgresMicrofinanceRealtimeStore;
 constructor(private readonly db:HandoverDatabase,private readonly now:()=>Date=()=>new Date()){
  this.realtime=new PostgresMicrofinanceRealtimeStore(db as unknown as import("./realtime-store.js").MicrofinanceRealtimeDatabase);
 }
 async propose(input:{organizationId:string;sourceAgentId:string;targetAgentId:string;routeId?:string;reason:"agent_unavailable"|"coverage_gap"|"route_rebalance"|"device_lost";proposedBy:string;expiresAt:string;correlationId:string;items:HandoverItemInput[]}):Promise<Record<string,unknown>>{
  for(const [n,v] of Object.entries({organization_id:input.organizationId,source_agent_id:input.sourceAgentId,target_agent_id:input.targetAgentId,proposed_by:input.proposedBy,correlation_id:input.correlationId}))validUuid(v,n);
  if(input.routeId)validUuid(input.routeId,"route_id");
  if(input.sourceAgentId===input.targetAgentId)throw new Error("FIELD_HANDOVER_TARGET_MUST_DIFFER");
  if(!["agent_unavailable","coverage_gap","route_rebalance","device_lost"].includes(input.reason))throw new Error("FIELD_HANDOVER_REASON_INVALID");
  const expires=Date.parse(input.expiresAt),now=this.now().getTime();
  if(!Number.isFinite(expires)||expires<=now+60_000||expires>now+24*60*60_000)throw new Error("FIELD_HANDOVER_EXPIRY_INVALID");
  if(!Array.isArray(input.items)||input.items.length<1||input.items.length>500)throw new Error("FIELD_HANDOVER_ITEMS_INVALID");
  const ids=new Set<string>();
  for(const item of input.items){validUuid(item.customerId,"customer_id");if(ids.has(item.customerId))throw new Error("FIELD_HANDOVER_DUPLICATE_CUSTOMER");ids.add(item.customerId);if(!Number.isFinite(item.distanceKm)||item.distanceKm<0||item.distanceKm>1000)throw new Error("FIELD_HANDOVER_DISTANCE_INVALID");}
  return this.db.transaction(async tx=>{
   const agents=await tx.query("SELECT actor_id FROM education_actors WHERE organization_id=$1 AND actor_id=ANY($2::uuid[]) AND active=true AND EXISTS (SELECT 1 FROM api_actor_permissions p WHERE p.organization_id=education_actors.organization_id AND p.actor_id=education_actors.actor_id AND p.permission='field.sync')",[input.organizationId,[input.sourceAgentId,input.targetAgentId]]);
   if(agents.rows.length!==2)throw new Error("FIELD_HANDOVER_AGENT_NOT_ACTIVE");
   const customers=[...input.items].sort((a,b)=>a.customerId.localeCompare(b.customerId));
   for(const item of customers){
    const assignment=await tx.query(
     "SELECT id FROM customer_field_assignments WHERE organization_id=$1 AND customer_id=$2 AND agent_id=$3 AND assignment_role='primary' AND status='active' AND valid_from<=now() AND (valid_until IS NULL OR valid_until>=now()) AND ($4::uuid IS NULL OR route_id=$4) FOR UPDATE",
     [input.organizationId,item.customerId,input.sourceAgentId,input.routeId??null]);
    if(!assignment.rows.length)throw new Error("FIELD_HANDOVER_SOURCE_ASSIGNMENT_CHANGED");
   }
   const id=randomUUID(),plan=customers.map(x=>({customerId:x.customerId,distanceKm:Number(x.distanceKm.toFixed(3))}));
   const planHash=hash(JSON.stringify({organizationId:input.organizationId,sourceAgentId:input.sourceAgentId,targetAgentId:input.targetAgentId,routeId:input.routeId??null,reason:input.reason,items:plan,expiresAt:new Date(expires).toISOString()}));
   await tx.query(
    "INSERT INTO customer_field_handover_cases (id,organization_id,source_agent_id,target_agent_id,route_id,status,reason,plan_hash,plan_expires_at,proposed_by) VALUES ($1,$2,$3,$4,$5,'proposed',$6,$7,$8::timestamptz,$9)",
    [id,input.organizationId,input.sourceAgentId,input.targetAgentId,input.routeId??null,input.reason,planHash,new Date(expires).toISOString(),input.proposedBy]);
   for(const item of customers){
    await tx.query(
     "INSERT INTO customer_field_handover_items (organization_id,handover_id,customer_id,previous_agent_id,next_agent_id,distance_km,item_plan_hash) VALUES ($1,$2,$3,$4,$5,$6,$7)",
     [input.organizationId,id,item.customerId,input.sourceAgentId,input.targetAgentId,Number(item.distanceKm.toFixed(3)),hash([input.organizationId,id,item.customerId,input.sourceAgentId,input.targetAgentId,Number(item.distanceKm.toFixed(3))].join("|"))]);
   }
   await this.appendEvent(tx,{organizationId:input.organizationId,handoverId:id,actorId:input.proposedBy,eventType:"proposed",correlationId:input.correlationId,payload:{sourceAgentId:input.sourceAgentId,targetAgentId:input.targetAgentId,itemCount:customers.length,planHash}});
   return {id,status:"proposed",planHash,itemCount:customers.length,expiresAt:new Date(expires).toISOString()};
  });
 }

 async approve(input:{organizationId:string;handoverId:string;approverId:string;expectedPlanHash:string;correlationId:string}):Promise<Record<string,unknown>>{
  for(const [n,v] of Object.entries({organization_id:input.organizationId,handover_id:input.handoverId,approver_id:input.approverId,correlation_id:input.correlationId}))validUuid(v,n);
  if(!/^[0-9a-f]{64}$/.test(input.expectedPlanHash))throw new Error("FIELD_HANDOVER_PLAN_HASH_INVALID");
  const outcome=await this.db.transaction(async tx=>{
   const q=await tx.query("SELECT * FROM customer_field_handover_cases WHERE organization_id=$1 AND id=$2 FOR UPDATE",[input.organizationId,input.handoverId]);
   const handover=q.rows[0];if(!handover)throw new Error("FIELD_HANDOVER_NOT_FOUND");
   if(handover.status!=="proposed")throw new Error("FIELD_HANDOVER_NOT_PENDING");
   if(handover.proposed_by===input.approverId)throw new Error("FIELD_HANDOVER_MAKER_CHECKER_REQUIRED");
   if(Date.parse(String(handover.plan_expires_at))<=this.now().getTime()){
    const expiredAt=this.now().toISOString();
    await tx.query("UPDATE customer_field_handover_cases SET status='expired' WHERE organization_id=$1 AND id=$2",[input.organizationId,input.handoverId]);
    await this.appendEvent(tx,{organizationId:input.organizationId,handoverId:input.handoverId,actorId:input.approverId,eventType:"expired",correlationId:input.correlationId,payload:{expiredAt}});
    return {expired:true as const};
   }
   if(handover.plan_hash!==input.expectedPlanHash)throw new Error("FIELD_HANDOVER_PLAN_CHANGED");
   const target=await tx.query("SELECT actor_id FROM education_actors WHERE organization_id=$1 AND actor_id=$2 AND active=true AND EXISTS (SELECT 1 FROM api_actor_permissions p WHERE p.organization_id=education_actors.organization_id AND p.actor_id=education_actors.actor_id AND p.permission='field.sync') LIMIT 1",[input.organizationId,handover.target_agent_id]);
   if(!target.rows.length)throw new Error("FIELD_HANDOVER_TARGET_AGENT_NO_LONGER_AUTHORIZED");
   const items=await tx.query("SELECT customer_id,previous_agent_id,next_agent_id,distance_km,item_plan_hash FROM customer_field_handover_items WHERE organization_id=$1 AND handover_id=$2 ORDER BY customer_id FOR UPDATE",[input.organizationId,input.handoverId]);
   if(!items.rows.length)throw new Error("FIELD_HANDOVER_ITEMS_MISSING");
   const canonicalItems=items.rows.map(item=>({customerId:String(item.customer_id),distanceKm:Number(Number(item.distance_km).toFixed(3))}));
   const recomputedPlanHash=hash(JSON.stringify({
    organizationId:input.organizationId,
    sourceAgentId:String(handover.source_agent_id),
    targetAgentId:String(handover.target_agent_id),
    routeId:handover.route_id??null,
    reason:String(handover.reason),
    items:canonicalItems,
    expiresAt:new Date(String(handover.plan_expires_at)).toISOString()
   }));
   if(recomputedPlanHash!==handover.plan_hash)throw new Error("FIELD_HANDOVER_PLAN_HASH_MISMATCH");
   const currentRoutes=new Map<string,string|null>();
   for(const item of items.rows){
    const itemHash=hash([input.organizationId,input.handoverId,item.customer_id,item.previous_agent_id,item.next_agent_id,Number(item.distance_km)].join("|"));
    if(itemHash!==item.item_plan_hash)throw new Error("FIELD_HANDOVER_ITEM_HASH_MISMATCH");
    const current=await tx.query("SELECT id,route_id FROM customer_field_assignments WHERE organization_id=$1 AND customer_id=$2 AND agent_id=$3 AND assignment_role='primary' AND status='active' AND valid_from<=now() AND (valid_until IS NULL OR valid_until>=now()) AND ($4::uuid IS NULL OR route_id=$4) FOR UPDATE",[input.organizationId,item.customer_id,handover.source_agent_id,handover.route_id??null]);
    if(!current.rows.length)throw new Error("FIELD_HANDOVER_SOURCE_ASSIGNMENT_CHANGED");
    currentRoutes.set(String(item.customer_id),current.rows[0]!.route_id===null?null:String(current.rows[0]!.route_id));
   }
   const approvedAt=this.now().toISOString();
   await tx.query("UPDATE customer_field_handover_cases SET status='approved',approved_by=$3,approved_at=$4::timestamptz WHERE organization_id=$1 AND id=$2",[input.organizationId,input.handoverId,input.approverId,approvedAt]);
   await this.appendEvent(tx,{organizationId:input.organizationId,handoverId:input.handoverId,actorId:input.approverId,eventType:"approved",correlationId:input.correlationId,payload:{planHash:handover.plan_hash}});
   const appliedAt=this.now().toISOString();
   for(const item of items.rows){
    await tx.query("UPDATE customer_field_assignments SET status='ended',valid_until=$4::timestamptz WHERE organization_id=$1 AND customer_id=$2 AND agent_id=$3 AND assignment_role='primary' AND status='active'",[input.organizationId,item.customer_id,handover.source_agent_id,appliedAt]);
    await tx.query(
     "INSERT INTO customer_field_assignments (id,organization_id,customer_id,route_id,agent_id,assignment_role,status,valid_from,proposed_by,approved_by,approved_at,plan_hash) VALUES ($1,$2,$3,$4,$5,'primary','active',$6::timestamptz,$7,$8,$6::timestamptz,$9)",
     [randomUUID(),input.organizationId,item.customer_id,handover.route_id??currentRoutes.get(String(item.customer_id))??null,handover.target_agent_id,appliedAt,handover.proposed_by,input.approverId,handover.plan_hash]);
   }
   await tx.query("UPDATE customer_field_handover_cases SET status='applied',applied_at=$3::timestamptz WHERE organization_id=$1 AND id=$2",[input.organizationId,input.handoverId,appliedAt]);
   await this.appendEvent(tx,{organizationId:input.organizationId,handoverId:input.handoverId,actorId:input.approverId,eventType:"applied",correlationId:input.correlationId,payload:{transferredCustomers:items.rows.length,financialOwnershipTransferred:false,planHash:handover.plan_hash}});
   await this.realtime.appendInTransaction(tx as unknown as import("./realtime-store.js").MicrofinanceRealtimeTx,{
    organizationId:input.organizationId,eventType:"field.handover.applied",aggregateId:input.handoverId,
    idempotencyKey:"handover.applied."+input.handoverId,correlationId:input.correlationId,occurredAt:appliedAt,
    payload:{handoverId:input.handoverId,transferredCustomers:items.rows.length,financialOwnershipTransferred:false,planHash:String(handover.plan_hash)}
   });
   return {id:input.handoverId,status:"applied",approvedBy:input.approverId,appliedAt,transferredCustomers:items.rows.length,financialOwnershipTransferred:false};
  });
  if("expired" in outcome)throw new Error("FIELD_HANDOVER_EXPIRED");
  return outcome;
 }
 private async appendEvent(tx:HandoverTransaction,input:{organizationId:string;handoverId:string;actorId:string;eventType:"proposed"|"approved"|"applied"|"expired"|"rejected";correlationId:string;payload:Record<string,unknown>}):Promise<void>{
  const previous=await tx.query("SELECT event_hash FROM customer_field_handover_events WHERE organization_id=$1 AND handover_id=$2 ORDER BY sequence DESC LIMIT 1",[input.organizationId,input.handoverId]);
  const previousHash=previous.rows[0]?.event_hash??null,id=randomUUID(),occurredAt=this.now().toISOString();
  const eventHash=hash(JSON.stringify({id,...input,occurredAt,previousEventHash:previousHash}));
  await tx.query(
   "INSERT INTO customer_field_handover_events (id,organization_id,handover_id,actor_id,event_type,occurred_at,correlation_id,payload,previous_event_hash,event_hash) VALUES ($1,$2,$3,$4,$5,$6::timestamptz,$7,$8::jsonb,$9,$10)",
   [id,input.organizationId,input.handoverId,input.actorId,input.eventType,occurredAt,input.correlationId,JSON.stringify(input.payload),previousHash,eventHash]);
 }

}
