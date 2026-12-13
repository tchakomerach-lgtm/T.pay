import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { FieldDeviceEnrollmentService, type EnrollmentDatabase, type EnrollmentTransaction, type EnrollmentQueryResult } from "../packages/microfinance/src/field-device-enrollment.js";

class FakeEnrollmentDb implements EnrollmentDatabase {
 requestRow:Record<string,unknown>|undefined;
 binding:Record<string,unknown>|undefined;
 audit:Record<string,unknown>[]=[];
 async transaction<T>(work:(tx:EnrollmentTransaction)=>Promise<T>):Promise<T>{
  const tx:EnrollmentTransaction={query:async(sql,values=[]):Promise<EnrollmentQueryResult>=>{
   if(sql.includes("SELECT actor_id FROM education_actors"))return {rows:[{actor_id:values[1]}],rowCount:1};
   if(sql.includes("INSERT INTO customer_field_device_enrollment_requests")){
    this.requestRow={id:values[0],organization_id:values[1],actor_id:values[2],agent_id:values[3],device_id:values[4],device_key_thumbprint:values[5],status:"pending",expires_at:values[6],correlation_id:values[7]};
    return {rows:[{id:values[0],status:"pending",expires_at:values[6]}],rowCount:1};
   }
   if(sql.includes("SELECT * FROM customer_field_device_enrollment_requests"))return {rows:this.requestRow?[{...this.requestRow}]:[],rowCount:this.requestRow?1:0};
   if(sql.includes("SELECT actor_id,agent_id,device_id,status FROM customer_field_device_enrollment_requests"))return {rows:this.requestRow?[{actor_id:this.requestRow.actor_id,status:this.requestRow.status}]:[],rowCount:this.requestRow?1:0};
   if(sql.includes("UPDATE customer_field_device_enrollment_requests SET status='expired'")){
    if(this.requestRow)this.requestRow={...this.requestRow,status:"expired",decided_by:values[2],decided_at:values[3]};
    return {rows:[],rowCount:1};
   }
   if(sql.includes("SELECT binding_id FROM customer_field_agent_bindings"))return {rows:this.binding?.active?[{binding_id:this.binding.binding_id}]:[],rowCount:this.binding?.active?1:0};
   if(sql.includes("INSERT INTO customer_field_agent_bindings")){
    this.binding={binding_id:values[0],organization_id:values[1],actor_id:values[2],agent_id:values[3],device_id:values[4],active:true,approved_by:values[8]};
    return {rows:[],rowCount:1};
   }
   if(sql.includes("UPDATE customer_field_device_enrollment_requests SET status='approved'")){
    if(this.requestRow)this.requestRow={...this.requestRow,status:"approved",decided_by:values[2],decided_at:values[3],binding_id:values[4]};
    return {rows:[],rowCount:1};
   }
   if(sql.includes("UPDATE customer_field_device_enrollment_requests SET status='rejected'")){
    if(this.requestRow)this.requestRow={...this.requestRow,status:"rejected",decided_by:values[2],decision_reason:values[3]};
    return {rows:[],rowCount:1};
   }
   if(sql.includes("SELECT event_hash"))return {rows:this.audit.length?[{event_hash:this.audit.at(-1)!.event_hash}]:[],rowCount:this.audit.length};
   if(sql.includes("INSERT INTO customer_field_device_audit")){
    this.audit.push({event_type:sql.includes("'enrollment_approved'")?"enrollment_approved":values[5],event_hash:values.at(-1)});
    return {rows:[],rowCount:1};
   }
   return {rows:[],rowCount:0};
  }};
  return work(tx);
 }
}
const fixture=()=>{const actorId=randomUUID();return {organizationId:randomUUID(),actorId,agentId:actorId,deviceId:randomUUID(),deviceKeyThumbprint:"b".repeat(64),correlationId:randomUUID()};};

test("field device enrollment requires a distinct supervisor and creates a trusted binding only after approval",async()=>{
 const db=new FakeEnrollmentDb(),now=new Date("2026-12-11T12:00:00.000Z"),service=new FieldDeviceEnrollmentService(db,()=>now);
 const input=fixture();
 const request=await service.request(input);
 assert.equal(request.status,"pending");
 await assert.rejects(service.approve({organizationId:input.organizationId,approverId:input.actorId,requestId:String(request.id),correlationId:randomUUID()}),/FIELD_DEVICE_MAKER_CHECKER_REQUIRED/);
 const approved=await service.approve({organizationId:input.organizationId,approverId:randomUUID(),requestId:String(request.id),correlationId:randomUUID()});
 assert.equal(approved.status,"approved");
 assert.equal(db.binding?.active,true);
 assert.deepEqual(db.audit.map(e=>e.event_type),["enrollment_requested","enrollment_approved"]);
});

test("expired field device enrollment is persisted as expired and cannot be approved",async()=>{
 const db=new FakeEnrollmentDb(),now=new Date("2026-12-11T12:00:00.000Z"),service=new FieldDeviceEnrollmentService(db,()=>now);
 const input=fixture();
 const request=await service.request(input);
 db.requestRow={...db.requestRow,expires_at:"2026-12-11T11:59:59.000Z"};
 await assert.rejects(service.approve({organizationId:input.organizationId,approverId:randomUUID(),requestId:String(request.id),correlationId:randomUUID()}),/FIELD_ENROLLMENT_REQUEST_EXPIRED/);
 assert.equal(db.requestRow?.status,"expired");
 assert.equal(db.binding,undefined);
});

test("field device enrollment rejects malformed key thumbprints",async()=>{
 const service=new FieldDeviceEnrollmentService(new FakeEnrollmentDb());
 const input=fixture();
 await assert.rejects(service.request({...input,deviceKeyThumbprint:"invalid"}),/FIELD_ENROLLMENT_THUMBPRINT_INVALID/);
});

test("field device enrollment migration is tenant-scoped and requires explicit approval",async()=>{
 const {readFile}=await import("node:fs/promises");
 const {join}=await import("node:path");
 const sql=await readFile(join(process.cwd(),"migrations/148_microfinance_field_device_enrollment_queue.sql"),"utf8");
 assert.match(sql,/status IN \('pending','approved','rejected','expired','cancelled'\)/);
 assert.match(sql,/ENABLE ROW LEVEL SECURITY/);
 assert.match(sql,/FORCE ROW LEVEL SECURITY/);
 assert.match(sql,/ux_customer_field_enrollment_one_pending_device/);
 assert.match(sql,/FOREIGN KEY \(organization_id, device_id\) REFERENCES api_devices \(organization_id, id\)/);
});
