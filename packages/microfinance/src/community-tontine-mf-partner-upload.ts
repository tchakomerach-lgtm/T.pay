import { createHash, randomUUID } from "node:crypto";
import type { UUID } from "../../domain/src/types.js";
import { CloudflareR2PrivateObjectStorage } from "./cloudflare-r2-private-object-storage.js";
import type { TontineSqlExecutor } from "./tontine-repositories.js";

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const DOCUMENT_TYPES = new Set(["LICENSE","REGISTRATION_CERTIFICATE","SIGNATORY_MANDATE","CONTRACT_SIGNED","TAX_DOCUMENT","OTHER"]);
const MEDIA_TYPES = new Set(["application/pdf","image/jpeg","image/png"]);

export interface CommunityTontineMfUploadInput {
  tenantId: string;
  organizationId: UUID;
  groupId: UUID;
  microfinanceId: UUID;
  onboardingId: UUID;
  actorId: UUID;
  idempotencyKey: string;
  documentType: string;
  mediaType: string;
  bytes: Uint8Array;
}
interface UploadIntentRow {
  id: UUID;
  status: "RESERVED"|"UPLOADING"|"UPLOADED"|"FINALIZED"|"EXPIRED";
  request_fingerprint: string;
  upload_attempt_id: UUID|null;
  lease_expires_at: Date|string|null;
  private_object_ref: string|null;
  content_sha256: string|null;
  actual_size_bytes: number|string|null;
}
interface UploadIntentScope {
  tenantId:string;organizationId:UUID;groupId:UUID;microfinanceId:UUID;onboardingId:UUID;actorId:UUID;
}
export interface FinalizedCommunityTontineMfUpload {
  intentId:UUID;
  documentId:UUID;
  status:"FINALIZED";
  replayed:boolean;
}

function digest(bytes:Uint8Array):string {
  return createHash("sha256").update(bytes).digest("hex");
}
function assertUploadSignature(bytes:Uint8Array,mediaType:string):void {
  const pdf=mediaType==="application/pdf"&&bytes.byteLength>=5&&bytes[0]===0x25&&bytes[1]===0x50&&bytes[2]===0x44&&bytes[3]===0x46&&bytes[4]===0x2d;
  const jpeg=mediaType==="image/jpeg"&&bytes.byteLength>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff;
  const pngSignature=[0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a];
  const png=mediaType==="image/png"&&bytes.byteLength>=pngSignature.length&&pngSignature.every((value,index)=>bytes[index]===value);
  if(!pdf&&!jpeg&&!png)throw new Error("COMMUNITY_TONTINE_MF_PRIVATE_OBJECT_SIGNATURE_INVALID");
}
function validUuid(value:string):boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
function scopeValues(scope:UploadIntentScope):unknown[] {
  return [scope.organizationId,scope.groupId,scope.microfinanceId,scope.onboardingId,scope.actorId];
}

export class PostgresCommunityTontineMfPartnerUploadRepository {
  constructor(private readonly db:TontineSqlExecutor) {}
  private async setScope(tx:TontineSqlExecutor,scope:UploadIntentScope):Promise<void> {
    await tx.query("SELECT set_config('tpay.tenant_id',$1,true)",[scope.tenantId]);
    await tx.query("SELECT set_config('tpay.organization_id',$1,true)",[scope.organizationId]);
    await tx.query("SELECT set_config('tpay.microfinance_id',$1,true)",[scope.microfinanceId]);
    await tx.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[scope.actorId]);
  }
  async reserve(scope:UploadIntentScope,input:{idempotencyKey:string;fingerprint:string;documentType:string;mediaType:string;size:number}):Promise<UploadIntentRow> {
    return this.db.transaction(async tx=>{
      await this.setScope(tx,scope);
      await tx.query(
        "INSERT INTO community_tontine_mf_partner_upload_intents(id,organization_id,tontine_group_id,microfinance_id,onboarding_id,actor_id,idempotency_key,request_fingerprint,document_type,media_type,declared_size_bytes,status,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'RESERVED',clock_timestamp()+interval '30 minutes') ON CONFLICT(organization_id,actor_id,idempotency_key) DO NOTHING",
        [randomUUID(),...scopeValues(scope),input.idempotencyKey,input.fingerprint,input.documentType,input.mediaType,input.size]
      );
      const found=await tx.query<UploadIntentRow>(
        "SELECT id,status,request_fingerprint,upload_attempt_id,lease_expires_at,private_object_ref,content_sha256,actual_size_bytes FROM community_tontine_mf_partner_upload_intents WHERE organization_id=$1 AND actor_id=$2 AND idempotency_key=$3 FOR UPDATE",
        [scope.organizationId,scope.actorId,input.idempotencyKey]
      );
      const row=found.rows[0];
      if(!row)throw new Error("COMMUNITY_TONTINE_MF_UPLOAD_INTENT_RESERVATION_FAILED");
      if(String(row.request_fingerprint).trim()!==input.fingerprint)throw new Error("COMMUNITY_TONTINE_MF_IDEMPOTENCY_CONFLICT");
      if(row.status==="EXPIRED")throw new Error("COMMUNITY_TONTINE_MF_UPLOAD_INTENT_EXPIRED");
      return row;
    });
  }
  async claim(scope:UploadIntentScope,intentId:UUID):Promise<UploadIntentRow> {
    return this.db.transaction(async tx=>{
      await this.setScope(tx,scope);
      await tx.query(
        "UPDATE community_tontine_mf_partner_upload_intents SET status='EXPIRED',upload_attempt_id=NULL,lease_expires_at=NULL WHERE organization_id=$1 AND tontine_group_id=$2 AND microfinance_id=$3 AND onboarding_id=$4 AND actor_id=$5 AND id=$6 AND status IN ('RESERVED','UPLOADING') AND expires_at<=clock_timestamp()",
        [...scopeValues(scope),intentId]
      );
      const attemptId=randomUUID() as UUID;
      const claimed=await tx.query<UploadIntentRow>(
        "UPDATE community_tontine_mf_partner_upload_intents SET status='UPLOADING',upload_attempt_id=$6,lease_expires_at=clock_timestamp()+interval '9 minutes' WHERE organization_id=$1 AND tontine_group_id=$2 AND microfinance_id=$3 AND onboarding_id=$4 AND actor_id=$5 AND id=$7 AND expires_at>clock_timestamp() AND (status='RESERVED' OR (status='UPLOADING' AND lease_expires_at<=clock_timestamp())) RETURNING id,status,request_fingerprint,upload_attempt_id,lease_expires_at,private_object_ref,content_sha256,actual_size_bytes",
        [...scopeValues(scope),attemptId,intentId]
      );
      if(claimed.rows[0])return claimed.rows[0];
      const existing=await tx.query<UploadIntentRow>(
        "SELECT id,status,request_fingerprint,upload_attempt_id,lease_expires_at,private_object_ref,content_sha256,actual_size_bytes,expires_at FROM community_tontine_mf_partner_upload_intents WHERE organization_id=$1 AND tontine_group_id=$2 AND microfinance_id=$3 AND onboarding_id=$4 AND actor_id=$5 AND id=$6 FOR UPDATE",
        [...scopeValues(scope),intentId]
      );
      const row=existing.rows[0];
      if(!row)throw new Error("COMMUNITY_TONTINE_MF_UPLOAD_INTENT_NOT_FOUND");
      if(row.status==="UPLOADED"||row.status==="FINALIZED")return row;
      if(row.status==="UPLOADING")throw new Error("COMMUNITY_TONTINE_MF_UPLOAD_IN_PROGRESS");
      if(row.status==="EXPIRED")throw new Error("COMMUNITY_TONTINE_MF_UPLOAD_INTENT_EXPIRED");
      throw new Error("COMMUNITY_TONTINE_MF_UPLOAD_LEASE_CLAIM_FAILED");
    });
  }
  async recordAllocatedObject(scope:UploadIntentScope,input:{intentId:UUID;attemptId:UUID;privateObjectRef:string;sha256:string;mediaType:string;size:number}):Promise<void> {
    await this.db.transaction(async tx=>{
      await this.setScope(tx,scope);
      const inserted=await tx.query(
        "INSERT INTO community_tontine_mf_upload_reconciliation(id,intent_id,tenant_id,organization_id,tontine_group_id,microfinance_id,onboarding_id,actor_id,upload_attempt_id,private_object_ref,expected_sha256,media_type,expected_size_bytes,state,created_at,updated_at) SELECT $1,i.id,$2,i.organization_id,i.tontine_group_id,i.microfinance_id,i.onboarding_id,i.actor_id,$3,$4,$5,$6,$7,'ALLOCATED',clock_timestamp(),clock_timestamp() FROM community_tontine_mf_partner_upload_intents i WHERE i.id=$8 AND i.organization_id=$9 AND i.tontine_group_id=$10 AND i.microfinance_id=$11 AND i.onboarding_id=$12 AND i.actor_id=$13 AND i.status='UPLOADING' AND i.upload_attempt_id=$3 AND i.lease_expires_at>clock_timestamp() RETURNING id",
        [randomUUID(),scope.tenantId,input.attemptId,input.privateObjectRef,input.sha256,input.mediaType,input.size,input.intentId,scope.organizationId,scope.groupId,scope.microfinanceId,scope.onboardingId,scope.actorId]
      );
      if(!inserted.rows[0])throw new Error("COMMUNITY_TONTINE_MF_UPLOAD_RECONCILIATION_RESERVATION_FAILED");
    });
  }
  async markReconciliationReviewRequired(scope:UploadIntentScope,input:{intentId:UUID;attemptId:UUID}):Promise<void> {
    await this.db.transaction(async tx=>{
      await this.setScope(tx,scope);
      await tx.query(
        "UPDATE community_tontine_mf_upload_reconciliation SET state='REVIEW_REQUIRED',updated_at=clock_timestamp() WHERE intent_id=$1 AND organization_id=$2 AND tontine_group_id=$3 AND microfinance_id=$4 AND onboarding_id=$5 AND actor_id=$6 AND upload_attempt_id=$7 AND state='ALLOCATED'",
        [input.intentId,scope.organizationId,scope.groupId,scope.microfinanceId,scope.onboardingId,scope.actorId,input.attemptId]
      );
    });
  }
  async listOpenReconciliationCandidates(scope:UploadIntentScope,limit=50):Promise<Array<{
    intentId:UUID;attemptId:UUID;privateObjectRef:string;sha256:string;mediaType:string;size:number;state:"ALLOCATED"|"VERIFIED"|"REVIEW_REQUIRED";createdAt:Date|string
  }>> {
    if(!Number.isInteger(limit)||limit<1||limit>100)throw new Error("COMMUNITY_TONTINE_MF_RECONCILIATION_LIMIT_INVALID");
    return this.db.transaction(async tx=>{
      await this.setScope(tx,scope);
      const result=await tx.query<{
        intent_id:UUID;upload_attempt_id:UUID;private_object_ref:string;expected_sha256:string;
        media_type:string;expected_size_bytes:number|string;state:"ALLOCATED"|"VERIFIED"|"REVIEW_REQUIRED";created_at:Date|string
      }>(
        "SELECT intent_id,upload_attempt_id,private_object_ref,expected_sha256,media_type,expected_size_bytes,state,created_at FROM community_tontine_mf_upload_reconciliation WHERE tenant_id=$1 AND organization_id=$2 AND tontine_group_id=$3 AND microfinance_id=$4 AND onboarding_id=$5 AND actor_id=$6 AND state IN ('ALLOCATED','VERIFIED','REVIEW_REQUIRED') ORDER BY created_at ASC LIMIT $7",
        [scope.tenantId,scope.organizationId,scope.groupId,scope.microfinanceId,scope.onboardingId,scope.actorId,limit]
      );
      return result.rows.map(row=>({
        intentId:row.intent_id,attemptId:row.upload_attempt_id,privateObjectRef:row.private_object_ref,
        sha256:row.expected_sha256.trim(),mediaType:row.media_type,size:Number(row.expected_size_bytes),
        state:row.state,createdAt:row.created_at
      }));
    });
  }
  async markUploaded(scope:UploadIntentScope,input:{intentId:UUID;attemptId:UUID;privateObjectRef:string;sha256:string;size:number}):Promise<void> {
    await this.db.transaction(async tx=>{
      await this.setScope(tx,scope);
      const updated=await tx.query(
        "UPDATE community_tontine_mf_partner_upload_intents SET status='UPLOADED',private_object_ref=$7,content_sha256=$8,actual_size_bytes=$9,uploaded_at=clock_timestamp(),lease_expires_at=NULL WHERE organization_id=$1 AND tontine_group_id=$2 AND microfinance_id=$3 AND onboarding_id=$4 AND actor_id=$5 AND id=$6 AND status='UPLOADING' AND upload_attempt_id=$10 AND lease_expires_at>clock_timestamp() AND expires_at>clock_timestamp() RETURNING id",
        [...scopeValues(scope),input.intentId,input.privateObjectRef,input.sha256,input.size,input.attemptId]
      );
      if(!updated.rows[0])throw new Error("COMMUNITY_TONTINE_MF_UPLOAD_LEASE_LOST");
      const candidate=await tx.query(
        "UPDATE community_tontine_mf_upload_reconciliation SET state='VERIFIED',updated_at=clock_timestamp() WHERE intent_id=$1 AND organization_id=$2 AND tontine_group_id=$3 AND microfinance_id=$4 AND onboarding_id=$5 AND actor_id=$6 AND upload_attempt_id=$7 AND private_object_ref=$8 AND expected_sha256=$9 AND expected_size_bytes=$10 AND state='ALLOCATED' RETURNING id",
        [input.intentId,scope.organizationId,scope.groupId,scope.microfinanceId,scope.onboardingId,scope.actorId,input.attemptId,input.privateObjectRef,input.sha256,input.size]
      );
      if(!candidate.rows[0])throw new Error("COMMUNITY_TONTINE_MF_UPLOAD_RECONCILIATION_CANDIDATE_MISSING");
    });
  }
  async finalize(scope:UploadIntentScope,intentId:UUID):Promise<{documentId:UUID;replayed:boolean}> {
    return this.db.transaction(async tx=>{
      await this.setScope(tx,scope);
      const selected=await tx.query<UploadIntentRow>(
        "SELECT id,status,request_fingerprint,upload_attempt_id,lease_expires_at,private_object_ref,content_sha256,actual_size_bytes FROM community_tontine_mf_partner_upload_intents WHERE organization_id=$1 AND tontine_group_id=$2 AND microfinance_id=$3 AND onboarding_id=$4 AND actor_id=$5 AND id=$6 FOR UPDATE",
        [...scopeValues(scope),intentId]
      );
      const row=selected.rows[0];
      if(!row)throw new Error("COMMUNITY_TONTINE_MF_UPLOAD_INTENT_NOT_FOUND");
      if(row.status==="FINALIZED"){
        const existing=await tx.query<{id:UUID}>(
          "SELECT id FROM community_tontine_mf_partner_documents WHERE organization_id=$1 AND tontine_group_id=$2 AND onboarding_id=$3 AND private_object_ref=$4 LIMIT 1",
          [scope.organizationId,scope.groupId,scope.onboardingId,row.private_object_ref]
        );
        if(!existing.rows[0])throw new Error("COMMUNITY_TONTINE_MF_FINALIZED_DOCUMENT_MISSING");
        return {documentId:existing.rows[0].id,replayed:true};
      }
      if(row.status!=="UPLOADED"||!row.private_object_ref||!row.content_sha256||!row.actual_size_bytes)throw new Error("COMMUNITY_TONTINE_MF_UPLOAD_NOT_READY_TO_FINALIZE");
      const documentId=randomUUID() as UUID;
      const document=await tx.query<{id:UUID}>(
        "INSERT INTO community_tontine_mf_partner_documents(id,organization_id,tontine_group_id,onboarding_id,document_type,private_object_ref,sha256,media_type,uploaded_by) SELECT $1,i.organization_id,i.tontine_group_id,i.onboarding_id,i.document_type,i.private_object_ref,i.content_sha256,i.media_type,i.actor_id FROM community_tontine_mf_partner_upload_intents i WHERE i.id=$2 AND i.organization_id=$3 AND i.tontine_group_id=$4 AND i.microfinance_id=$5 AND i.onboarding_id=$6 AND i.actor_id=$7 RETURNING id",
        [documentId,intentId,scope.organizationId,scope.groupId,scope.microfinanceId,scope.onboardingId,scope.actorId]
      );
      if(!document.rows[0])throw new Error("COMMUNITY_TONTINE_MF_DOCUMENT_FINALIZATION_INSERT_FAILED");
      const finalized=await tx.query(
        "UPDATE community_tontine_mf_partner_upload_intents SET status='FINALIZED',finalized_at=clock_timestamp() WHERE id=$1 AND organization_id=$2 AND tontine_group_id=$3 AND microfinance_id=$4 AND onboarding_id=$5 AND actor_id=$6 AND status='UPLOADED' RETURNING id",
        [intentId,scope.organizationId,scope.groupId,scope.microfinanceId,scope.onboardingId,scope.actorId]
      );
      if(!finalized.rows[0])throw new Error("COMMUNITY_TONTINE_MF_UPLOAD_FINALIZATION_RACE");
      const reconciled=await tx.query(
        "UPDATE community_tontine_mf_upload_reconciliation SET state='FINALIZED',updated_at=clock_timestamp() WHERE intent_id=$1 AND organization_id=$2 AND tontine_group_id=$3 AND microfinance_id=$4 AND onboarding_id=$5 AND actor_id=$6 AND upload_attempt_id=$7 AND state='VERIFIED' RETURNING id",
        [intentId,scope.organizationId,scope.groupId,scope.microfinanceId,scope.onboardingId,scope.actorId,row.upload_attempt_id]
      );
      if(!reconciled.rows[0])throw new Error("COMMUNITY_TONTINE_MF_UPLOAD_RECONCILIATION_FINALIZATION_FAILED");
      return {documentId,replayed:false};
    });
  }
}

export class CommunityTontineMfPartnerUploadService {
  constructor(private readonly repository:PostgresCommunityTontineMfPartnerUploadRepository,private readonly storage:CloudflareR2PrivateObjectStorage) {}
  async upload(input:CommunityTontineMfUploadInput):Promise<FinalizedCommunityTontineMfUpload> {
    if(![input.tenantId].every(value=>typeof value==="string"&&value.length>0)||![input.organizationId,input.groupId,input.microfinanceId,input.onboardingId,input.actorId].every(validUuid))throw new Error("COMMUNITY_TONTINE_MF_UPLOAD_SCOPE_INVALID");
    if(!/^[A-Za-z0-9._:-]{12,128}$/.test(input.idempotencyKey))throw new Error("COMMUNITY_TONTINE_MF_IDEMPOTENCY_KEY_INVALID");
    if(!DOCUMENT_TYPES.has(input.documentType))throw new Error("COMMUNITY_TONTINE_MF_DOCUMENT_TYPE_INVALID");
    const mediaType=input.mediaType.trim().toLowerCase();
    if(!MEDIA_TYPES.has(mediaType))throw new Error("COMMUNITY_TONTINE_MF_PRIVATE_OBJECT_MEDIA_TYPE_DENIED");
    if(!(input.bytes instanceof Uint8Array)||input.bytes.byteLength<1||input.bytes.byteLength>MAX_UPLOAD_BYTES)throw new Error("COMMUNITY_TONTINE_MF_PRIVATE_OBJECT_SIZE_INVALID");
    assertUploadSignature(input.bytes,mediaType);
    const sha256=digest(input.bytes);
    const fingerprint=digest(new TextEncoder().encode(JSON.stringify({
      organizationId:input.organizationId,groupId:input.groupId,microfinanceId:input.microfinanceId,
      onboardingId:input.onboardingId,documentType:input.documentType,mediaType,size:input.bytes.byteLength,sha256
    })));
    const scope:UploadIntentScope={tenantId:input.tenantId,organizationId:input.organizationId,groupId:input.groupId,microfinanceId:input.microfinanceId,onboardingId:input.onboardingId,actorId:input.actorId};
    const intent=await this.repository.reserve(scope,{idempotencyKey:input.idempotencyKey,fingerprint,documentType:input.documentType,mediaType,size:input.bytes.byteLength});
    if(intent.status==="FINALIZED"){
      const result=await this.repository.finalize(scope,intent.id);
      return {intentId:intent.id,documentId:result.documentId,status:"FINALIZED",replayed:true};
    }
    if(intent.status==="UPLOADED"){
      const result=await this.repository.finalize(scope,intent.id);
      return {intentId:intent.id,documentId:result.documentId,status:"FINALIZED",replayed:result.replayed};
    }
    const claimed=await this.repository.claim(scope,intent.id);
    if(claimed.status==="UPLOADED"||claimed.status==="FINALIZED"){
      const result=await this.repository.finalize(scope,intent.id);
      return {intentId:intent.id,documentId:result.documentId,status:"FINALIZED",replayed:result.replayed};
    }
    if(claimed.status!=="UPLOADING"||!claimed.upload_attempt_id)throw new Error("COMMUNITY_TONTINE_MF_UPLOAD_LEASE_CLAIM_FAILED");
    let allocated=false;
    try {
      const verified=await this.storage.upload({
        organizationId:input.organizationId,groupId:input.groupId,microfinanceId:input.microfinanceId,
        onboardingId:input.onboardingId,bytes:input.bytes,mediaType,
        onObjectAllocated:async(privateObjectRef:string)=>{
          await this.repository.recordAllocatedObject(scope,{
            intentId:intent.id,attemptId:claimed.upload_attempt_id!,privateObjectRef,
            sha256,mediaType,size:input.bytes.byteLength
          });
          allocated=true;
        }
      });
      if(verified.sha256!==sha256||verified.mediaType!==mediaType)throw new Error("COMMUNITY_TONTINE_MF_PRIVATE_OBJECT_VERIFICATION_FAILED");
      await this.repository.markUploaded(scope,{intentId:intent.id,attemptId:claimed.upload_attempt_id,privateObjectRef:verified.privateObjectRef,sha256:verified.sha256,size:input.bytes.byteLength});
    } catch(error) {
      if(allocated) await this.repository.markReconciliationReviewRequired(scope,{intentId:intent.id,attemptId:claimed.upload_attempt_id}).catch(()=>undefined);
      throw error;
    }
    const result=await this.repository.finalize(scope,intent.id);
    return {intentId:intent.id,documentId:result.documentId,status:"FINALIZED",replayed:result.replayed};
  }
}
