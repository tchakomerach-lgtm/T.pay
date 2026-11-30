import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID,createHash } from "node:crypto";
import { CommunityTontineMfPartnerUploadService } from "../packages/microfinance/src/community-tontine-mf-partner-upload.js";

const uid=()=>randomUUID() as any;
const scope={tenantId:"tenant-upload-test",organizationId:uid(),groupId:uid(),microfinanceId:uid(),onboardingId:uid(),actorId:uid()};
const pdf=new TextEncoder().encode("%PDF-1.7\nprivate evidence fixture");
const sha256=createHash("sha256").update(pdf).digest("hex");
const verifiedRef="r2://private-bucket/community-tontine-mf/private-scope/object";
function fixture(options:{status?:"RESERVED"|"UPLOADED"|"FINALIZED"|"EXPIRED";claimStatus?:"UPLOADING"|"UPLOADED"|"FINALIZED";replayed?:boolean;markError?:Error;storageError?:Error}={}){
 const calls:{reserved:number;storage:number;allocated:any;reviewed:number;marked:any;finalized:number}={reserved:0,storage:0,allocated:null,reviewed:0,marked:null,finalized:0};
 const intentId=uid(),documentId=uid(),attemptId=uid();
 const repository:any={
  reserve:async()=>{calls.reserved++;return {id:intentId,status:options.status??"RESERVED"};},
  claim:async()=>{if(options.claimStatus==="UPLOADING")throw new Error("COMMUNITY_TONTINE_MF_UPLOAD_IN_PROGRESS");return {id:intentId,status:options.claimStatus??"UPLOADING",upload_attempt_id:attemptId};},
  recordAllocatedObject:async(_scope:any,input:any)=>{calls.allocated=input;},
  markReconciliationReviewRequired:async()=>{calls.reviewed++;},
  markUploaded:async(_scope:any,input:any)=>{calls.marked=input;if(options.markError)throw options.markError;},
  finalize:async()=>{calls.finalized++;return {documentId,replayed:options.replayed??false};}
 };
 const storage:any={upload:async(input:any)=>{calls.storage++;assert.equal(input.organizationId,scope.organizationId);await input.onObjectAllocated?.(verifiedRef);if(options.storageError)throw options.storageError;return {privateObjectRef:verifiedRef,sha256,mediaType:"application/pdf"};}};
 return {service:new CommunityTontineMfPartnerUploadService(repository,storage),calls,intentId,documentId,attemptId};
}
test("private partner upload reserves, claims, verifies, marks and finalizes without exposing R2 reference",async()=>{
 const {service,calls,intentId,documentId,attemptId}=fixture();
 const result=await service.upload({...scope,idempotencyKey:"upload-key-0001",documentType:"LICENSE",mediaType:"application/pdf",bytes:pdf});
 assert.deepEqual(result,{intentId,documentId,status:"FINALIZED",replayed:false});
 assert.equal(calls.storage,1);
 assert.equal(calls.allocated.attemptId,attemptId);
 assert.equal(calls.allocated.privateObjectRef,verifiedRef);
 assert.equal(calls.marked.attemptId,attemptId);
 assert.equal(calls.marked.privateObjectRef,verifiedRef);
 assert.equal(calls.finalized,1);
 assert.equal(JSON.stringify(result).includes("r2://"),false);
});
test("an uploaded intent is finalized on retry without uploading bytes a second time",async()=>{
 const {service,calls}=fixture({status:"UPLOADED",replayed:true});
 const result=await service.upload({...scope,idempotencyKey:"upload-key-0002",documentType:"TAX_DOCUMENT",mediaType:"application/pdf",bytes:pdf});
 assert.equal(result.replayed,true);
 assert.equal(calls.storage,0);
 assert.equal(calls.finalized,1);
});
test("a finalized intent returns an idempotent replay without storage access",async()=>{
 const {service,calls}=fixture({status:"FINALIZED",replayed:true});
 const result=await service.upload({...scope,idempotencyKey:"upload-key-0003",documentType:"OTHER",mediaType:"application/pdf",bytes:pdf});
 assert.equal(result.replayed,true);
 assert.equal(calls.storage,0);
});
test("an active upload lease is not stolen by a concurrent worker",async()=>{
 const {service,calls}=fixture({claimStatus:"UPLOADING"});
 await assert.rejects(()=>service.upload({...scope,idempotencyKey:"upload-key-0004",documentType:"LICENSE",mediaType:"application/pdf",bytes:pdf}),/UPLOAD_IN_PROGRESS/);
 assert.equal(calls.storage,0);
});
test("a failed fenced database acknowledgement never finalizes the uploaded object",async()=>{
 const {service,calls}=fixture({markError:new Error("COMMUNITY_TONTINE_MF_UPLOAD_LEASE_LOST")});
 await assert.rejects(()=>service.upload({...scope,idempotencyKey:"upload-key-0005",documentType:"LICENSE",mediaType:"application/pdf",bytes:pdf}),/UPLOAD_LEASE_LOST/);
 assert.equal(calls.storage,1);
 assert.equal(calls.reviewed,1,"an allocated private object is retained for reconciliation when the fenced acknowledgement fails");
 assert.equal(calls.finalized,0);
});
test("an R2 failure after object allocation leaves a private candidate flagged for manual reconciliation",async()=>{
 const {service,calls}=fixture({storageError:new Error("COMMUNITY_TONTINE_MF_R2_REQUEST_FAILED")});
 await assert.rejects(()=>service.upload({...scope,idempotencyKey:"upload-key-0008",documentType:"LICENSE",mediaType:"application/pdf",bytes:pdf}),/R2_REQUEST_FAILED/);
 assert.equal(calls.allocated.privateObjectRef,verifiedRef);
 assert.equal(calls.reviewed,1);
 assert.equal(calls.marked,null);
 assert.equal(calls.finalized,0);
});

test("upload rejects invalid scope, key, document type, media type and oversize payload before reservation",async()=>{
 const {service}=fixture();
 const base={...scope,idempotencyKey:"upload-key-0006",documentType:"LICENSE",mediaType:"application/pdf",bytes:pdf};
 await assert.rejects(()=>service.upload({...base,organizationId:"bad" as any}),/UPLOAD_SCOPE_INVALID/);
 await assert.rejects(()=>service.upload({...base,idempotencyKey:"short"}),/IDEMPOTENCY_KEY_INVALID/);
 await assert.rejects(()=>service.upload({...base,documentType:"ADMIN"}),/DOCUMENT_TYPE_INVALID/);
 await assert.rejects(()=>service.upload({...base,mediaType:"text/plain"}),/MEDIA_TYPE_DENIED/);
 await assert.rejects(()=>service.upload({...base,bytes:new Uint8Array(15*1024*1024+1)}),/SIZE_INVALID/);
});

test("invalid document signatures are rejected before creating a durable upload reservation",async()=>{
 const {service,calls}=fixture();
 await assert.rejects(()=>service.upload({...scope,idempotencyKey:"upload-key-0007",documentType:"LICENSE",mediaType:"application/pdf",bytes:new TextEncoder().encode("not a pdf")}),/SIGNATURE_INVALID/);
 assert.equal(calls.reserved,0);
 assert.equal(calls.storage,0);
});
