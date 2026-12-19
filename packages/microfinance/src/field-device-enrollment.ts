import { createHash, randomUUID } from "node:crypto";

export interface EnrollmentQueryResult { rows: Record<string, unknown>[]; rowCount: number | null }
export interface EnrollmentTransaction { query(sql: string, values?: unknown[]): Promise<EnrollmentQueryResult> }
export interface EnrollmentDatabase { transaction<T>(work: (tx: EnrollmentTransaction) => Promise<T>): Promise<T> }
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const THUMBPRINT=/^[0-9a-f]{64}$/;
const validUuid=(value:string,name:string)=>{if(!UUID.test(value))throw new Error("FIELD_ENROLLMENT_INVALID_"+name.toUpperCase());};
const hash=(value:string)=>createHash("sha256").update(value).digest("hex");


async function appendEnrollmentAudit(tx:EnrollmentTransaction,input:{organizationId:string;actorId:string;agentId:string;deviceId:string;eventType:"enrollment_requested"|"enrollment_rejected";correlationId:string;eventAt:string;metadata:Record<string,unknown>}):Promise<void>{
 const previous=await tx.query("SELECT event_hash FROM customer_field_device_audit WHERE organization_id=$1 AND device_id=$2 ORDER BY event_at DESC,id DESC LIMIT 1",[input.organizationId,input.deviceId]);
 const previousHash=previous.rows[0]?.event_hash??null,id=randomUUID(),eventAt=input.eventAt;
 const canonical=JSON.stringify({id,organizationId:input.organizationId,actorId:input.actorId,agentId:input.agentId,deviceId:input.deviceId,eventType:input.eventType,eventAt,correlationId:input.correlationId,bindingVersion:1,metadata:input.metadata,previousEventHash:previousHash});
 const eventHash=hash(canonical);
 await tx.query("INSERT INTO customer_field_device_audit (id,organization_id,actor_id,agent_id,device_id,event_type,event_at,correlation_id,binding_version,metadata,previous_event_hash,event_hash) VALUES ($1,$2,$3,$4,$5,$6,$7::timestamptz,$8,1,$9::jsonb,$10,$11)",
  [id,input.organizationId,input.actorId,input.agentId,input.deviceId,input.eventType,eventAt,input.correlationId,JSON.stringify(input.metadata),previousHash,eventHash]);
}

export class FieldDeviceEnrollmentService {
 constructor(private readonly db:EnrollmentDatabase, private readonly now:()=>Date=()=>new Date()) {}

 async request(input:{organizationId:string;actorId:string;agentId:string;deviceId:string;deviceKeyThumbprint:string;correlationId:string}):Promise<Record<string,unknown>> {
  for(const [k,v] of Object.entries(input)) if(k!=="deviceKeyThumbprint") validUuid(v,k);
  if(input.actorId!==input.agentId)throw new Error("FIELD_ENROLLMENT_SELF_DEVICE_ONLY");
  if(!THUMBPRINT.test(input.deviceKeyThumbprint))throw new Error("FIELD_ENROLLMENT_THUMBPRINT_INVALID");
  return this.db.transaction(async tx=>{
   const actor=await tx.query("SELECT actor_id FROM education_actors WHERE organization_id=$1 AND actor_id=$2 AND active=true AND EXISTS (SELECT 1 FROM api_actor_permissions p WHERE p.organization_id=education_actors.organization_id AND p.actor_id=education_actors.actor_id AND p.permission='field.sync') LIMIT 1",[input.organizationId,input.agentId]);
   if(!actor.rows.length)throw new Error("FIELD_ENROLLMENT_AGENT_NOT_ACTIVE_IN_ORGANIZATION");
   const id=randomUUID(), expiresAt=new Date(this.now().getTime()+30*60_000).toISOString();
   const result=await tx.query(
    `INSERT INTO customer_field_device_enrollment_requests
     (id,organization_id,actor_id,agent_id,device_id,device_key_thumbprint,status,expires_at,correlation_id)
     VALUES ($1,$2,$3,$4,$5,$6,'pending',$7::timestamptz,$8)
     RETURNING id,status,requested_at,expires_at`,
    [id,input.organizationId,input.actorId,input.agentId,input.deviceId,input.deviceKeyThumbprint,expiresAt,input.correlationId]);
   await appendEnrollmentAudit(tx,{organizationId:input.organizationId,actorId:input.actorId,agentId:input.agentId,deviceId:input.deviceId,eventType:"enrollment_requested",correlationId:input.correlationId,eventAt:this.now().toISOString(),metadata:{requestId:id,keyThumbprint:input.deviceKeyThumbprint}});
   return result.rows[0]!;
  });
 }

 async approve(input:{organizationId:string;approverId:string;requestId:string;correlationId:string}):Promise<Record<string,unknown>> {
  validUuid(input.organizationId,"organization_id");validUuid(input.approverId,"approver_id");validUuid(input.requestId,"request_id");validUuid(input.correlationId,"correlation_id");
  const outcome=await this.db.transaction(async tx=>{
   const q=await tx.query("SELECT * FROM customer_field_device_enrollment_requests WHERE organization_id=$1 AND id=$2 FOR UPDATE",[input.organizationId,input.requestId]);
   const req=q.rows[0];
   if(!req)throw new Error("FIELD_ENROLLMENT_REQUEST_NOT_FOUND");
   if(req.status!=="pending")throw new Error("FIELD_ENROLLMENT_REQUEST_NOT_PENDING");
   if(Date.parse(String(req.expires_at))<=this.now().getTime()){
    await tx.query("UPDATE customer_field_device_enrollment_requests SET status='expired',decided_by=$3,decided_at=$4::timestamptz,decision_reason='approval_window_expired' WHERE organization_id=$1 AND id=$2",[input.organizationId,input.requestId,input.approverId,this.now().toISOString()]);
    return {expired:true as const};
   }
   if(req.actor_id===input.approverId)throw new Error("FIELD_DEVICE_MAKER_CHECKER_REQUIRED");
   await tx.query("SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))",[input.organizationId,String(req.device_id)]);
   const active=await tx.query("SELECT binding_id FROM customer_field_agent_bindings WHERE organization_id=$1 AND device_id=$2 AND active=true FOR UPDATE",[input.organizationId,req.device_id]);
   if(active.rows.length)throw new Error("FIELD_DEVICE_ALREADY_BOUND");
   const bindingId=randomUUID(), now=this.now().toISOString();
   await tx.query(
    `INSERT INTO customer_field_agent_bindings
     (binding_id,organization_id,actor_id,agent_id,device_id,active,bound_by,bound_at,
      device_key_thumbprint,approved_by,binding_version)
     VALUES ($1,$2,$3,$4,$5,true,$6,$7::timestamptz,$8,$9,1)`,
    [bindingId,input.organizationId,req.actor_id,req.agent_id,req.device_id,input.approverId,now,req.device_key_thumbprint,input.approverId]);
   await tx.query("UPDATE customer_field_device_enrollment_requests SET status='approved',decided_by=$3,decided_at=$4::timestamptz,binding_id=$5 WHERE organization_id=$1 AND id=$2",[input.organizationId,input.requestId,input.approverId,now,bindingId]);
   const previous=await tx.query("SELECT event_hash FROM customer_field_device_audit WHERE organization_id=$1 AND device_id=$2 ORDER BY event_at DESC,id DESC LIMIT 1",[input.organizationId,req.device_id]);
   const auditId=randomUUID(), previousHash=previous.rows[0]?.event_hash??null;
   const metadata={requestId:input.requestId,bindingId,keyThumbprint:req.device_key_thumbprint};
   const canonical=JSON.stringify({id:auditId,organizationId:input.organizationId,actorId:input.approverId,agentId:req.agent_id,deviceId:req.device_id,eventType:"enrollment_approved",eventAt:now,correlationId:input.correlationId,bindingVersion:1,metadata,previousEventHash:previousHash});
   const eventHash=hash(canonical);
   await tx.query(
    `INSERT INTO customer_field_device_audit
     (id,organization_id,actor_id,agent_id,device_id,event_type,event_at,correlation_id,binding_version,metadata,previous_event_hash,event_hash)
     VALUES ($1,$2,$3,$4,$5,'enrollment_approved',$6::timestamptz,$7,1,$8::jsonb,$9,$10)`,
    [auditId,input.organizationId,input.approverId,req.agent_id,req.device_id,now,input.correlationId,JSON.stringify(metadata),previousHash,eventHash]);
   return {requestId:input.requestId,bindingId,agentId:req.agent_id,deviceId:req.device_id,status:"approved",bindingVersion:1};
  });
  if("expired" in outcome)throw new Error("FIELD_ENROLLMENT_REQUEST_EXPIRED");
  return outcome;
 }

 async reject(input:{organizationId:string;approverId:string;requestId:string;reason:string;correlationId:string}):Promise<{requestId:string;status:"rejected"}> {
  for(const [k,v] of Object.entries({organization_id:input.organizationId,approver_id:input.approverId,request_id:input.requestId,correlation_id:input.correlationId}))validUuid(v,k);
  if(input.reason.trim().length<8||input.reason.length>500)throw new Error("FIELD_ENROLLMENT_REASON_INVALID");
  return this.db.transaction(async tx=>{
   const q=await tx.query("SELECT actor_id,agent_id,device_id,status FROM customer_field_device_enrollment_requests WHERE organization_id=$1 AND id=$2 FOR UPDATE",[input.organizationId,input.requestId]);
   const row=q.rows[0];if(!row)throw new Error("FIELD_ENROLLMENT_REQUEST_NOT_FOUND");
   if(row.status!=="pending")throw new Error("FIELD_ENROLLMENT_REQUEST_NOT_PENDING");
   if(row.actor_id===input.approverId)throw new Error("FIELD_DEVICE_MAKER_CHECKER_REQUIRED");
   await tx.query("UPDATE customer_field_device_enrollment_requests SET status='rejected',decided_by=$3,decided_at=now(),decision_reason=$4 WHERE organization_id=$1 AND id=$2",[input.organizationId,input.requestId,input.approverId,input.reason.trim()]);
   await appendEnrollmentAudit(tx,{organizationId:input.organizationId,actorId:input.approverId,agentId:String(row.agent_id),deviceId:String(row.device_id),eventType:"enrollment_rejected",correlationId:input.correlationId,eventAt:this.now().toISOString(),metadata:{requestId:input.requestId,reason:input.reason.trim()}});
   return {requestId:input.requestId,status:"rejected"};
  });
 }
}
