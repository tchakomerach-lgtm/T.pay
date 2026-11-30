import { randomUUID } from "node:crypto";
import type { UUID } from "../../domain/src/types.js";
import type { TontineSqlExecutor } from "./tontine-repositories.js";

export type PartnerOnboardingStatus = "DRAFT" | "SUBMITTED" | "UNDER_REVIEW" | "APPROVED" | "REJECTED" | "SUSPENDED" | "REVOKED";
export type PartnerDocumentType = "LICENSE" | "REGISTRATION_CERTIFICATE" | "SIGNATORY_MANDATE" | "CONTRACT_SIGNED" | "TAX_DOCUMENT" | "OTHER";
export type CommunityDecisionRole = "FOUNDER" | "COMMUNITY_ADMIN";

export interface PartnerOnboardingDraft {
  id: UUID;
  organizationId: UUID;
  groupId: UUID;
  microfinanceId: UUID;
  legalName: string;
  registrationNumber: string;
  countryCode: string;
  contactEmail?: string;
  contactPhone?: string;
  contractVersion?: string;
  contractSha256?: string;
  contractDocumentRef?: string;
  partnerSignatoryActorId?: UUID;
  partnerSignedAt?: string;
  submittedBy: UUID;
}
export interface PartnerOnboardingDocument {
  id: UUID;
  organizationId: UUID;
  groupId: UUID;
  microfinanceId: UUID;
  onboardingId: UUID;
  documentType: PartnerDocumentType;
  privateObjectRef: string;
  sha256: string;
  mediaType: string;
  uploadedBy: UUID;
}
export interface PartnerOnboardingRecord {
  id: UUID;
  organizationId: UUID;
  groupId: UUID;
  microfinanceId: UUID;
  legalName: string;
  registrationNumber: string;
  countryCode: string;
  status: PartnerOnboardingStatus;
  submittedBy: UUID;
  version: number;
  createdAt: string;
  submittedAt?: string;
  approvedBy?: UUID;
  approvedAt?: string;
  decisionReason?: string;
  contractAttached: boolean;
}
export interface VerifiedPrivateObject {
  privateObjectRef: string;
  sha256: string;
  mediaType: string;
}
export interface PrivateObjectVerifier {
  /** Must read the immutable object from private storage and recompute its digest server-side. */
  verify(input: {
    organizationId: UUID;
    groupId: UUID;
    microfinanceId: UUID;
    onboardingId: UUID;
    privateObjectRef: string;
    expectedSha256: string;
    expectedMediaType: string;
  }): Promise<VerifiedPrivateObject>;
  read?(input: {
    organizationId: UUID;
    groupId: UUID;
    microfinanceId: UUID;
    onboardingId: UUID;
    privateObjectRef: string;
    expectedSha256: string;
    expectedMediaType: string;
  }): Promise<VerifiedPrivateObject & { bytes: Uint8Array }>;
}

export interface PartnerOnboardingRepository {
  createDraft(input: PartnerOnboardingDraft, actorId: UUID): Promise<PartnerOnboardingRecord>;
  getContractDocument(input:{organizationId:UUID;groupId:UUID;microfinanceId:UUID;onboardingId:UUID;documentId:UUID},actorId:UUID):Promise<{privateObjectRef:string;sha256:string;mediaType:string}|null>;
  getDocumentEvidence(input:{organizationId:UUID;groupId:UUID;microfinanceId:UUID;onboardingId:UUID;documentId:UUID},actorId:UUID):Promise<{privateObjectRef:string;sha256:string;mediaType:string;documentType:string}|null>;
  recordDocumentViewed(input:{organizationId:UUID;groupId:UUID;microfinanceId:UUID;onboardingId:UUID;documentId:UUID;sha256:string},actorId:UUID):Promise<void>;
  attachSignedContract(input:{organizationId:UUID;groupId:UUID;microfinanceId:UUID;onboardingId:UUID;documentId:UUID;contractVersion:string;contractSha256:string;contractDocumentRef:string;partnerSignatoryActorId:UUID;partnerSignedAt:string},actorId:UUID):Promise<void>;
  addDocument(input: PartnerOnboardingDocument, actorId: UUID): Promise<void>;
  reviewDocument(input: { organizationId: UUID; groupId: UUID; microfinanceId: UUID; onboardingId: UUID; documentId: UUID; decision: "VERIFIED" | "REJECTED"; reason: string }, actorId: UUID): Promise<void>;
  transition(input: { organizationId: UUID; groupId: UUID; microfinanceId: UUID; onboardingId: UUID; to: PartnerOnboardingStatus; reason?: string }, actorId: UUID): Promise<PartnerOnboardingRecord>;
}

const HEX_SHA256 = /^[a-f0-9]{64}$/i;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PRIVATE_REF_PATTERN = /^(?!https?:\/\/)(?!.*(?:access_token|signature|sig=))[^\s]{1,1024}$/i;

function required(value: string, code: string, max: number): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > max) throw new Error(code);
  return normalized;
}
function mapRecord(row: Record<string, unknown>): PartnerOnboardingRecord {
  return {
    id: row.id as UUID, organizationId: row.organization_id as UUID, groupId: row.tontine_group_id as UUID,
    microfinanceId: row.microfinance_id as UUID, legalName: String(row.legal_name),
    registrationNumber: String(row.registration_number), countryCode: String(row.country_code),
    status: row.status as PartnerOnboardingStatus, submittedBy: row.submitted_by as UUID,
    version: Number(row.version), createdAt: new Date(String(row.created_at)).toISOString(),
    contractAttached: row.contract_document_ref != null,
    ...(row.submitted_at != null ? { submittedAt: new Date(String(row.submitted_at)).toISOString() } : {}),
    ...(row.community_approved_by != null ? { approvedBy: row.community_approved_by as UUID } : {}),
    ...(row.community_approved_at != null ? { approvedAt: new Date(String(row.community_approved_at)).toISOString() } : {}),
    ...(row.decision_reason != null ? { decisionReason: String(row.decision_reason) } : {})
  };
}

/**
 * The service accepts only opaque references returned by a trusted private-object
 * storage adapter. It never accepts document bytes or client-supplied URLs.
 * HTTP handlers must derive actorId/organizationId from Identity Core, never body data.
 */
export class CommunityTontineMfPartnerOnboardingService {
  constructor(
    private readonly repository: PartnerOnboardingRepository,
    private readonly now: () => Date = () => new Date(),
    private readonly privateObjects?: PrivateObjectVerifier
  ) {}

  private async verifyPrivateObject(input: {
    organizationId: UUID; groupId: UUID; microfinanceId: UUID; onboardingId: UUID;
    privateObjectRef: string; expectedSha256: string; expectedMediaType: string;
  }): Promise<void> {
    if (!this.privateObjects) throw new Error("COMMUNITY_TONTINE_MF_PRIVATE_STORAGE_NOT_CONFIGURED");
    const verified = await this.privateObjects.verify(input);
    if (verified.privateObjectRef !== input.privateObjectRef
      || verified.sha256.toLowerCase() !== input.expectedSha256.toLowerCase()
      || verified.mediaType.toLowerCase() !== input.expectedMediaType.toLowerCase()) {
      throw new Error("COMMUNITY_TONTINE_MF_PRIVATE_OBJECT_VERIFICATION_FAILED");
    }
  }

  async createDraft(input: Omit<PartnerOnboardingDraft, "id" | "submittedBy"> & { id?: UUID; contractVersion:string; contractSha256:string; contractDocumentRef:string; partnerSignatoryActorId:UUID; partnerSignedAt:string }, actorId: UUID): Promise<PartnerOnboardingRecord> {
    if (![actorId,input.organizationId,input.groupId,input.microfinanceId,input.partnerSignatoryActorId].every(value => UUID_PATTERN.test(value))) throw new Error("COMMUNITY_TONTINE_MF_UUID_INVALID");
    if (input.partnerSignatoryActorId === actorId) throw new Error("COMMUNITY_TONTINE_MF_PARTNER_SIGNATORY_INDEPENDENCE_REQUIRED");
    if (!/^[A-Z]{2}$/.test(input.countryCode)) throw new Error("COMMUNITY_TONTINE_MF_COUNTRY_CODE_INVALID");
    if (!HEX_SHA256.test(input.contractSha256)) throw new Error("COMMUNITY_TONTINE_MF_CONTRACT_DIGEST_INVALID");
    if (!PRIVATE_REF_PATTERN.test(input.contractDocumentRef)) throw new Error("COMMUNITY_TONTINE_MF_PRIVATE_OBJECT_REF_REQUIRED");
    const signedAt = Date.parse(input.partnerSignedAt);
    if (!Number.isFinite(signedAt) || signedAt > this.now().getTime() + 60_000) throw new Error("COMMUNITY_TONTINE_MF_PARTNER_SIGNED_AT_INVALID");
    const contractSha256=input.contractSha256.toLowerCase();
    const contractDocumentRef=input.contractDocumentRef.trim();
    const onboardingId=input.id ?? randomUUID() as UUID;
    if (!UUID_PATTERN.test(onboardingId)) throw new Error("COMMUNITY_TONTINE_MF_ONBOARDING_ID_INVALID");
    await this.verifyPrivateObject({
      organizationId:input.organizationId,groupId:input.groupId,microfinanceId:input.microfinanceId,onboardingId,
      privateObjectRef:contractDocumentRef,expectedSha256:contractSha256,expectedMediaType:"application/pdf"
    });
    return this.repository.createDraft({
      ...input, id: onboardingId, submittedBy: actorId,
      legalName: required(input.legalName, "COMMUNITY_TONTINE_MF_LEGAL_NAME_REQUIRED", 240),
      registrationNumber: required(input.registrationNumber, "COMMUNITY_TONTINE_MF_REGISTRATION_NUMBER_REQUIRED", 120),
      contractVersion: required(input.contractVersion, "COMMUNITY_TONTINE_MF_CONTRACT_VERSION_REQUIRED", 80),
      contractSha256, contractDocumentRef
    }, actorId);
  }

  async createDraftShell(input: Omit<PartnerOnboardingDraft,"id"|"submittedBy"|"contractVersion"|"contractSha256"|"contractDocumentRef"|"partnerSignatoryActorId"|"partnerSignedAt"> & {id?:UUID},actorId:UUID):Promise<PartnerOnboardingRecord>{
    if(!UUID_PATTERN.test(actorId)||![input.organizationId,input.groupId,input.microfinanceId].every(value=>UUID_PATTERN.test(value)))throw new Error("COMMUNITY_TONTINE_MF_UUID_INVALID");
    if(!/^[A-Z]{2}$/.test(input.countryCode))throw new Error("COMMUNITY_TONTINE_MF_COUNTRY_CODE_INVALID");
    const onboardingId=input.id??randomUUID() as UUID;
    if(!UUID_PATTERN.test(onboardingId))throw new Error("COMMUNITY_TONTINE_MF_ONBOARDING_ID_INVALID");
    return this.repository.createDraft({
      ...input,id:onboardingId,submittedBy:actorId,
      legalName:required(input.legalName,"COMMUNITY_TONTINE_MF_LEGAL_NAME_REQUIRED",240),
      registrationNumber:required(input.registrationNumber,"COMMUNITY_TONTINE_MF_REGISTRATION_NUMBER_REQUIRED",120)
    },actorId);
  }

  async attachSignedContract(input:{organizationId:UUID;groupId:UUID;microfinanceId:UUID;onboardingId:UUID;documentId:UUID;contractVersion:string;partnerSignatoryActorId:UUID;partnerSignedAt:string},actorId:UUID):Promise<void>{
    if(![actorId,input.organizationId,input.groupId,input.microfinanceId,input.onboardingId,input.documentId,input.partnerSignatoryActorId].every(value=>UUID_PATTERN.test(value)))throw new Error("COMMUNITY_TONTINE_MF_UUID_INVALID");
    if(input.partnerSignatoryActorId===actorId)throw new Error("COMMUNITY_TONTINE_MF_PARTNER_SIGNATORY_INDEPENDENCE_REQUIRED");
    const contractVersion=required(input.contractVersion,"COMMUNITY_TONTINE_MF_CONTRACT_VERSION_REQUIRED",80);
    const signedAt=Date.parse(input.partnerSignedAt);
    if(!Number.isFinite(signedAt)||signedAt>this.now().getTime()+60_000)throw new Error("COMMUNITY_TONTINE_MF_PARTNER_SIGNED_AT_INVALID");
    const evidence=await this.repository.getContractDocument({organizationId:input.organizationId,groupId:input.groupId,microfinanceId:input.microfinanceId,onboardingId:input.onboardingId,documentId:input.documentId},actorId);
    if(!evidence||evidence.mediaType!=="application/pdf")throw new Error("COMMUNITY_TONTINE_MF_SIGNED_CONTRACT_DOCUMENT_REQUIRED");
    if(!HEX_SHA256.test(evidence.sha256)||!PRIVATE_REF_PATTERN.test(evidence.privateObjectRef))throw new Error("COMMUNITY_TONTINE_MF_CONTRACT_EVIDENCE_INVALID");
    await this.verifyPrivateObject({organizationId:input.organizationId,groupId:input.groupId,microfinanceId:input.microfinanceId,onboardingId:input.onboardingId,privateObjectRef:evidence.privateObjectRef,expectedSha256:evidence.sha256,expectedMediaType:"application/pdf"});
    await this.repository.attachSignedContract({...input,contractVersion,contractSha256:evidence.sha256.toLowerCase(),contractDocumentRef:evidence.privateObjectRef},actorId);
  }

  async addDocument(input: Omit<PartnerOnboardingDocument, "id" | "uploadedBy">, actorId: UUID): Promise<void> {
    if (!UUID_PATTERN.test(actorId) || !HEX_SHA256.test(input.sha256)) throw new Error("COMMUNITY_TONTINE_MF_DOCUMENT_METADATA_INVALID");
    if (!PRIVATE_REF_PATTERN.test(input.privateObjectRef)) throw new Error("COMMUNITY_TONTINE_MF_PRIVATE_OBJECT_REF_REQUIRED");
    if (!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(input.mediaType)) throw new Error("COMMUNITY_TONTINE_MF_MEDIA_TYPE_INVALID");
    const sha256=input.sha256.toLowerCase();
    const privateObjectRef=input.privateObjectRef.trim();
    const mediaType=input.mediaType.toLowerCase();
    await this.verifyPrivateObject({
      organizationId:input.organizationId,groupId:input.groupId,microfinanceId:input.microfinanceId,onboardingId:input.onboardingId,
      privateObjectRef,expectedSha256:sha256,expectedMediaType:mediaType
    });
    await this.repository.addDocument({
      ...input, id: randomUUID() as UUID, uploadedBy: actorId, sha256,
      privateObjectRef, mediaType
    }, actorId);
  }

  async readDocumentContent(input:{organizationId:UUID;groupId:UUID;microfinanceId:UUID;onboardingId:UUID;documentId:UUID},actorId:UUID):Promise<{bytes:Uint8Array;mediaType:string;documentType:string;sha256:string}>{
    if(!this.privateObjects?.read)throw new Error("COMMUNITY_TONTINE_MF_PRIVATE_STORAGE_READ_NOT_CONFIGURED");
    const evidence=await this.repository.getDocumentEvidence(input,actorId);
    if(!evidence)throw new Error("COMMUNITY_TONTINE_MF_DOCUMENT_NOT_FOUND");
    const verified=await this.privateObjects.read({
      ...input,
      privateObjectRef:evidence.privateObjectRef,
      expectedSha256:evidence.sha256,
      expectedMediaType:evidence.mediaType
    });
    if(verified.mediaType!==evidence.mediaType||verified.sha256!==evidence.sha256.toLowerCase())throw new Error("COMMUNITY_TONTINE_MF_PRIVATE_OBJECT_VERIFICATION_FAILED");
    await this.repository.recordDocumentViewed({...input,sha256:verified.sha256},actorId);
    return {bytes:verified.bytes,mediaType:verified.mediaType,documentType:evidence.documentType,sha256:verified.sha256};
  }

  async reviewDocument(input: { organizationId: UUID; groupId: UUID; microfinanceId: UUID; onboardingId: UUID; documentId: UUID; decision: "VERIFIED" | "REJECTED"; reason: string }, actorId: UUID): Promise<void> {
    if(input.decision!=="VERIFIED"&&input.decision!=="REJECTED")throw new Error("COMMUNITY_TONTINE_MF_DOCUMENT_REVIEW_DECISION_INVALID");
    const reason = required(input.reason, "COMMUNITY_TONTINE_MF_DOCUMENT_REVIEW_REASON_REQUIRED", 1000);
    await this.repository.reviewDocument({ ...input, reason }, actorId);
  }

  async submit(input: { organizationId: UUID; groupId: UUID; microfinanceId: UUID; onboardingId: UUID }, actorId: UUID): Promise<PartnerOnboardingRecord> {
    return this.repository.transition({ ...input, to: "SUBMITTED" }, actorId);
  }
  async startReview(input: { organizationId: UUID; groupId: UUID; microfinanceId: UUID; onboardingId: UUID }, actorId: UUID): Promise<PartnerOnboardingRecord> {
    return this.repository.transition({ ...input, to: "UNDER_REVIEW" }, actorId);
  }
  async approve(input: { organizationId: UUID; groupId: UUID; microfinanceId: UUID; onboardingId: UUID; reason: string }, actorId: UUID): Promise<PartnerOnboardingRecord> {
    return this.repository.transition({ ...input, to: "APPROVED", reason: required(input.reason, "COMMUNITY_TONTINE_MF_APPROVAL_REASON_REQUIRED", 1000) }, actorId);
  }
  async reject(input: { organizationId: UUID; groupId: UUID; microfinanceId: UUID; onboardingId: UUID; reason: string }, actorId: UUID): Promise<PartnerOnboardingRecord> {
    return this.repository.transition({ ...input, to: "REJECTED", reason: required(input.reason, "COMMUNITY_TONTINE_MF_REJECTION_REASON_REQUIRED", 1000) }, actorId);
  }
  async suspend(input: { organizationId: UUID; groupId: UUID; microfinanceId: UUID; onboardingId: UUID; reason: string }, actorId: UUID): Promise<PartnerOnboardingRecord> {
    return this.repository.transition({ ...input, to: "SUSPENDED", reason: required(input.reason, "COMMUNITY_TONTINE_MF_SUSPENSION_REASON_REQUIRED", 1000) }, actorId);
  }
  async revoke(input: { organizationId: UUID; groupId: UUID; microfinanceId: UUID; onboardingId: UUID; reason: string }, actorId: UUID): Promise<PartnerOnboardingRecord> {
    return this.repository.transition({ ...input, to: "REVOKED", reason: required(input.reason, "COMMUNITY_TONTINE_MF_REVOCATION_REASON_REQUIRED", 1000) }, actorId);
  }
}

export class PostgresCommunityTontineMfPartnerOnboardingRepository implements PartnerOnboardingRepository {
  constructor(private readonly db: TontineSqlExecutor) {}

  private async scope(tx: TontineSqlExecutor, organizationId: UUID): Promise<void> {
    await tx.query("SELECT set_config('tpay.organization_id',$1,true)", [organizationId]);
  }
  private async assertPartnerManager(tx: TontineSqlExecutor, input: { organizationId: UUID; groupId: UUID; microfinanceId: UUID }, actorId: UUID): Promise<void> {
    await tx.query("SELECT set_config('tpay.microfinance_id',$1,true)", [input.microfinanceId]);
    await tx.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)", [actorId]);
    const result = await tx.query(
      `SELECT id FROM community_tontine_mf_access
       WHERE organization_id=$1 AND tontine_group_id=$2 AND microfinance_id=$3
         AND actor_id=$4 AND role='branch_manager' AND status='active'
         AND (expires_at IS NULL OR expires_at>now()) FOR SHARE`,
      [input.organizationId, input.groupId, input.microfinanceId, actorId]
    );
    if (!result.rows[0]) throw new Error("COMMUNITY_TONTINE_MF_BRANCH_MANAGER_REQUIRED");
  }
  private async assertCommunityDecisionRole(tx: TontineSqlExecutor, input: { organizationId: UUID; groupId: UUID }, actorId: UUID): Promise<void> {
    await tx.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)", [actorId]);
    const result = await tx.query(
      `SELECT id FROM community_tontine_role_grants
       WHERE organization_id=$1 AND group_id=$2 AND actor_id=$3
         AND role IN ('FOUNDER','COMMUNITY_ADMIN') AND revoked_at IS NULL
         AND valid_from<=now() AND expires_at>now() FOR SHARE`,
      [input.organizationId, input.groupId, actorId]
    );
    if (!result.rows[0]) throw new Error("COMMUNITY_TONTINE_MF_COMMUNITY_ADMIN_REQUIRED");
  }

  async createDraft(input: PartnerOnboardingDraft, actorId: UUID): Promise<PartnerOnboardingRecord> {
    return this.db.transaction(async tx => {
      await this.scope(tx, input.organizationId);
      if (input.submittedBy !== actorId) throw new Error("COMMUNITY_TONTINE_MF_ACTOR_MISMATCH");
      await this.assertPartnerManager(tx, input, actorId);
      const result = await tx.query(
        `INSERT INTO community_tontine_mf_partner_onboarding
         (id,organization_id,tontine_group_id,microfinance_id,legal_name,registration_number,country_code,
          contact_email,contact_phone,contract_version,contract_sha256,contract_document_ref,
          partner_signatory_actor_id,partner_signed_at,submitted_by,last_actor_id,status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::timestamptz,$15,$16,'DRAFT')
         RETURNING *`,
        [input.id,input.organizationId,input.groupId,input.microfinanceId,input.legalName,input.registrationNumber,
         input.countryCode,input.contactEmail ?? null,input.contactPhone ?? null,input.contractVersion ?? null,input.contractSha256 ?? null,
         input.contractDocumentRef ?? null,input.partnerSignatoryActorId ?? null,input.partnerSignedAt ?? null,input.submittedBy,actorId]
      );
      if (!result.rows[0]) throw new Error("COMMUNITY_TONTINE_MF_ONBOARDING_CREATE_FAILED");
      return mapRecord(result.rows[0]);
    });
  }

  async getContractDocument(input:{organizationId:UUID;groupId:UUID;microfinanceId:UUID;onboardingId:UUID;documentId:UUID},actorId:UUID):Promise<{privateObjectRef:string;sha256:string;mediaType:string}|null>{
    return this.db.transaction(async tx=>{
      await this.scope(tx,input.organizationId);
      await tx.query("SELECT set_config('tpay.microfinance_id',$1,true)",[input.microfinanceId]);
      await tx.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[actorId]);
      await this.assertPartnerManager(tx,input,actorId);
      const parent=await tx.query("SELECT microfinance_id,status FROM community_tontine_mf_partner_onboarding WHERE organization_id=$1 AND tontine_group_id=$2 AND id=$3 FOR SHARE",[input.organizationId,input.groupId,input.onboardingId]);
      if(!parent.rows[0]||parent.rows[0].status!=="DRAFT"||parent.rows[0].microfinance_id!==input.microfinanceId)throw new Error("COMMUNITY_TONTINE_MF_ONBOARDING_NOT_EDITABLE");
      const result=await tx.query("SELECT private_object_ref,sha256,media_type FROM community_tontine_mf_partner_documents WHERE organization_id=$1 AND tontine_group_id=$2 AND onboarding_id=$3 AND id=$4 AND document_type='CONTRACT_SIGNED'",[input.organizationId,input.groupId,input.onboardingId,input.documentId]);
      const row=result.rows[0];
      return row?{privateObjectRef:String(row.private_object_ref),sha256:String(row.sha256).trim(),mediaType:String(row.media_type).toLowerCase()}:null;
    });
  }

  async getDocumentEvidence(input:{organizationId:UUID;groupId:UUID;microfinanceId:UUID;onboardingId:UUID;documentId:UUID},actorId:UUID):Promise<{privateObjectRef:string;sha256:string;mediaType:string;documentType:string}|null>{
    return this.db.transaction(async tx=>{
      await this.scope(tx,input.organizationId);
      await tx.query("SELECT set_config('tpay.microfinance_id',$1,true)",[input.microfinanceId]);
      await tx.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[actorId]);
      await this.assertCommunityDecisionRole(tx,input,actorId);
      const parent=await tx.query("SELECT microfinance_id,status FROM community_tontine_mf_partner_onboarding WHERE organization_id=$1 AND tontine_group_id=$2 AND id=$3",[input.organizationId,input.groupId,input.onboardingId]);
      if(!parent.rows[0]||parent.rows[0].microfinance_id!==input.microfinanceId)throw new Error("COMMUNITY_TONTINE_MF_ONBOARDING_NOT_FOUND");
      if(parent.rows[0].status==="DRAFT")throw new Error("COMMUNITY_TONTINE_MF_DOCUMENT_NOT_REVIEWABLE");
      const result=await tx.query("SELECT private_object_ref,sha256,media_type,document_type FROM community_tontine_mf_partner_documents WHERE organization_id=$1 AND tontine_group_id=$2 AND onboarding_id=$3 AND id=$4",[input.organizationId,input.groupId,input.onboardingId,input.documentId]);
      const row=result.rows[0];
      return row?{privateObjectRef:String(row.private_object_ref),sha256:String(row.sha256).trim(),mediaType:String(row.media_type).toLowerCase(),documentType:String(row.document_type)}:null;
    });
  }

  async recordDocumentViewed(input:{organizationId:UUID;groupId:UUID;microfinanceId:UUID;onboardingId:UUID;documentId:UUID;sha256:string},actorId:UUID):Promise<void>{
    await this.db.transaction(async tx=>{
      await this.scope(tx,input.organizationId);
      await tx.query("SELECT set_config('tpay.microfinance_id',$1,true)",[input.microfinanceId]);
      await tx.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[actorId]);
      await this.assertCommunityDecisionRole(tx,input,actorId);
      const parent=await tx.query("SELECT microfinance_id,status FROM community_tontine_mf_partner_onboarding WHERE organization_id=$1 AND tontine_group_id=$2 AND id=$3",[input.organizationId,input.groupId,input.onboardingId]);
      if(!parent.rows[0]||parent.rows[0].microfinance_id!==input.microfinanceId||parent.rows[0].status==="DRAFT")throw new Error("COMMUNITY_TONTINE_MF_DOCUMENT_NOT_REVIEWABLE");
      const document=await tx.query("SELECT sha256,document_type FROM community_tontine_mf_partner_documents WHERE organization_id=$1 AND tontine_group_id=$2 AND onboarding_id=$3 AND id=$4",[input.organizationId,input.groupId,input.onboardingId,input.documentId]);
      if(!document.rows[0]||String(document.rows[0].sha256).trim().toLowerCase()!==input.sha256.toLowerCase())throw new Error("COMMUNITY_TONTINE_MF_DOCUMENT_EVIDENCE_CHANGED");
      await tx.query(
        "INSERT INTO community_tontine_mf_partner_onboarding_audit(organization_id,tontine_group_id,onboarding_id,actor_id,action,metadata,occurred_at) VALUES($1,$2,$3,$4,'DOCUMENT_VIEWED',$5::jsonb,clock_timestamp())",
        [input.organizationId,input.groupId,input.onboardingId,actorId,JSON.stringify({documentId:input.documentId,sha256:input.sha256.toLowerCase(),documentType:String(document.rows[0].document_type)})]
      );
    });
  }

  async attachSignedContract(input:{organizationId:UUID;groupId:UUID;microfinanceId:UUID;onboardingId:UUID;documentId:UUID;contractVersion:string;contractSha256:string;contractDocumentRef:string;partnerSignatoryActorId:UUID;partnerSignedAt:string},actorId:UUID):Promise<void>{
    await this.db.transaction(async tx=>{
      await this.scope(tx,input.organizationId);
      await tx.query("SELECT set_config('tpay.microfinance_id',$1,true)",[input.microfinanceId]);
      await tx.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[actorId]);
      const parent=await tx.query("SELECT microfinance_id,status,submitted_by,contract_document_ref,contract_sha256,partner_signatory_actor_id,partner_signed_at FROM community_tontine_mf_partner_onboarding WHERE organization_id=$1 AND tontine_group_id=$2 AND id=$3 FOR UPDATE",[input.organizationId,input.groupId,input.onboardingId]);
      if(!parent.rows[0]||parent.rows[0].status!=="DRAFT"||parent.rows[0].microfinance_id!==input.microfinanceId)throw new Error("COMMUNITY_TONTINE_MF_ONBOARDING_NOT_EDITABLE");
      await this.assertPartnerManager(tx,input,actorId);
      if(parent.rows[0].submitted_by===input.partnerSignatoryActorId||input.partnerSignatoryActorId===actorId)throw new Error("COMMUNITY_TONTINE_MF_PARTNER_SIGNATORY_INDEPENDENCE_REQUIRED");
      if(parent.rows[0].contract_document_ref!=null){
        const same=String(parent.rows[0].contract_document_ref)===input.contractDocumentRef
          &&String(parent.rows[0].contract_sha256).trim().toLowerCase()===input.contractSha256.toLowerCase()
          &&String(parent.rows[0].partner_signatory_actor_id)===input.partnerSignatoryActorId
          &&new Date(String(parent.rows[0].partner_signed_at)).getTime()===new Date(input.partnerSignedAt).getTime();
        if(same)return;
        throw new Error("COMMUNITY_TONTINE_MF_CONTRACT_ALREADY_ATTACHED");
      }
      const document=await tx.query("SELECT private_object_ref,sha256,media_type FROM community_tontine_mf_partner_documents WHERE organization_id=$1 AND tontine_group_id=$2 AND onboarding_id=$3 AND id=$4 AND document_type='CONTRACT_SIGNED'",[input.organizationId,input.groupId,input.onboardingId,input.documentId]);
      const evidence=document.rows[0];
      if(!evidence||String(evidence.private_object_ref)!==input.contractDocumentRef||String(evidence.sha256).trim().toLowerCase()!==input.contractSha256.toLowerCase()||String(evidence.media_type).toLowerCase()!=="application/pdf")throw new Error("COMMUNITY_TONTINE_MF_SIGNED_CONTRACT_EVIDENCE_CHANGED");
      const updated=await tx.query("UPDATE community_tontine_mf_partner_onboarding SET contract_version=$4,contract_sha256=$5,contract_document_ref=$6,partner_signatory_actor_id=$7,partner_signed_at=$8::timestamptz,last_actor_id=$9,last_modified_at=now(),version=version+1 WHERE organization_id=$1 AND tontine_group_id=$2 AND id=$3 AND status='DRAFT' RETURNING id",[input.organizationId,input.groupId,input.onboardingId,input.contractVersion,input.contractSha256,input.contractDocumentRef,input.partnerSignatoryActorId,input.partnerSignedAt,actorId]);
      if(!updated.rows[0])throw new Error("COMMUNITY_TONTINE_MF_SIGNED_CONTRACT_ATTACH_FAILED");
      await tx.query("INSERT INTO community_tontine_mf_partner_onboarding_audit(organization_id,tontine_group_id,onboarding_id,actor_id,action,reason,metadata) VALUES($1,$2,$3,$4,'DOCUMENT_ADDED','Signed contract metadata attached',$5::jsonb)",[input.organizationId,input.groupId,input.onboardingId,actorId,JSON.stringify({documentId:input.documentId,contractVersion:input.contractVersion,partnerSignatoryActorId:input.partnerSignatoryActorId})]);
    });
  }

  async addDocument(input: PartnerOnboardingDocument, actorId: UUID): Promise<void> {
    await this.db.transaction(async tx => {
      await this.scope(tx, input.organizationId);
      await tx.query("SELECT set_config('tpay.microfinance_id',$1,true)", [input.microfinanceId]);
      await tx.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)", [actorId]);
      const parent = await tx.query(
        "SELECT microfinance_id,status FROM community_tontine_mf_partner_onboarding WHERE organization_id=$1 AND tontine_group_id=$2 AND id=$3 FOR UPDATE",
        [input.organizationId,input.groupId,input.onboardingId]
      );
      if (!parent.rows[0] || parent.rows[0].status !== "DRAFT") throw new Error("COMMUNITY_TONTINE_MF_ONBOARDING_NOT_EDITABLE");
      if (parent.rows[0].microfinance_id !== input.microfinanceId) throw new Error("COMMUNITY_TONTINE_MF_SCOPE_DENIED");
      await this.assertPartnerManager(tx,{organizationId:input.organizationId,groupId:input.groupId,microfinanceId:input.microfinanceId},actorId);
      await tx.query(
        `INSERT INTO community_tontine_mf_partner_documents
         (id,organization_id,tontine_group_id,onboarding_id,document_type,private_object_ref,sha256,media_type,uploaded_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [input.id,input.organizationId,input.groupId,input.onboardingId,input.documentType,input.privateObjectRef,input.sha256,input.mediaType,actorId]
      );
    });
  }

  async reviewDocument(input: { organizationId: UUID; groupId: UUID; microfinanceId: UUID; onboardingId: UUID; documentId: UUID; decision: "VERIFIED" | "REJECTED"; reason: string }, actorId: UUID): Promise<void> {
    await this.db.transaction(async tx => {
      await this.scope(tx,input.organizationId);
      await this.assertCommunityDecisionRole(tx,input,actorId);
      const parent = await tx.query(
        "SELECT microfinance_id,status,submitted_by,partner_signatory_actor_id FROM community_tontine_mf_partner_onboarding WHERE organization_id=$1 AND tontine_group_id=$2 AND id=$3 FOR UPDATE",
        [input.organizationId,input.groupId,input.onboardingId]
      );
      const row = parent.rows[0];
      if (!row || row.microfinance_id!==input.microfinanceId) throw new Error("COMMUNITY_TONTINE_MF_ONBOARDING_NOT_FOUND");
      if (row.status !== "UNDER_REVIEW") throw new Error("COMMUNITY_TONTINE_MF_ONBOARDING_NOT_UNDER_REVIEW");
      if (row.submitted_by === actorId || row.partner_signatory_actor_id === actorId) throw new Error("COMMUNITY_TONTINE_MF_REVIEWER_INDEPENDENCE_REQUIRED");
      const updated = await tx.query(
        `UPDATE community_tontine_mf_partner_documents SET review_status=$5,reviewed_by=$6,reviewed_at=now(),review_reason=$7
         WHERE organization_id=$1 AND tontine_group_id=$2 AND onboarding_id=$3 AND id=$4 AND review_status='PENDING'
         RETURNING id`,
        [input.organizationId,input.groupId,input.onboardingId,input.documentId,input.decision,actorId,input.reason]
      );
      if (!updated.rows[0]) throw new Error("COMMUNITY_TONTINE_MF_DOCUMENT_NOT_REVIEWABLE");
    });
  }

  async transition(input: { organizationId: UUID; groupId: UUID; microfinanceId: UUID; onboardingId: UUID; to: PartnerOnboardingStatus; reason?: string }, actorId: UUID): Promise<PartnerOnboardingRecord> {
    return this.db.transaction(async tx => {
      await this.scope(tx,input.organizationId);
      await tx.query("SELECT set_config('tpay.microfinance_id',$1,true)", [input.microfinanceId]);
      await tx.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)", [actorId]);
      const current = await tx.query(
        "SELECT * FROM community_tontine_mf_partner_onboarding WHERE organization_id=$1 AND tontine_group_id=$2 AND id=$3 FOR UPDATE",
        [input.organizationId,input.groupId,input.onboardingId]
      );
      const row = current.rows[0];
      if (!row) throw new Error("COMMUNITY_TONTINE_MF_ONBOARDING_NOT_FOUND");
      const status = String(row.status) as PartnerOnboardingStatus;
      const microfinanceId = row.microfinance_id as UUID;
      if (microfinanceId !== input.microfinanceId) throw new Error("COMMUNITY_TONTINE_MF_SCOPE_DENIED");
      if (input.to === "SUBMITTED") {
        await this.assertPartnerManager(tx,{organizationId:input.organizationId,groupId:input.groupId,microfinanceId},actorId);
        if (row.submitted_by !== actorId) throw new Error("COMMUNITY_TONTINE_MF_SUBMITTER_MISMATCH");
        if (status !== "DRAFT") throw new Error("COMMUNITY_TONTINE_MF_ONBOARDING_TRANSITION_DENIED");
      } else {
        await this.assertCommunityDecisionRole(tx,input,actorId);
        if (row.submitted_by === actorId || row.partner_signatory_actor_id === actorId) throw new Error("COMMUNITY_TONTINE_MF_REVIEWER_INDEPENDENCE_REQUIRED");
      }
      const allowed: Record<PartnerOnboardingStatus, readonly PartnerOnboardingStatus[]> = {
        DRAFT:["SUBMITTED"], SUBMITTED:["UNDER_REVIEW","REJECTED"], UNDER_REVIEW:["APPROVED","REJECTED"],
        APPROVED:["SUSPENDED","REVOKED"], SUSPENDED:["UNDER_REVIEW","REVOKED"], REJECTED:[], REVOKED:[]
      };
      if (!allowed[status].includes(input.to)) throw new Error("COMMUNITY_TONTINE_MF_ONBOARDING_TRANSITION_DENIED");
      if (["REJECTED","SUSPENDED","REVOKED"].includes(input.to) && !input.reason?.trim()) throw new Error("COMMUNITY_TONTINE_MF_DECISION_REASON_REQUIRED");
      const result = await tx.query(
        `UPDATE community_tontine_mf_partner_onboarding SET status=$4,last_actor_id=$5,
          submitted_at=CASE WHEN $4='SUBMITTED' THEN now() ELSE submitted_at END,
          community_approved_by=CASE WHEN $4='APPROVED' THEN $5 ELSE community_approved_by END,
          community_approved_at=CASE WHEN $4='APPROVED' THEN now() ELSE community_approved_at END,
          decision_reason=$6
         WHERE organization_id=$1 AND tontine_group_id=$2 AND id=$3 RETURNING *`,
        [input.organizationId,input.groupId,input.onboardingId,input.to,actorId,input.reason ?? null]
      );
      if (!result.rows[0]) throw new Error("COMMUNITY_TONTINE_MF_ONBOARDING_TRANSITION_FAILED");
      return mapRecord(result.rows[0]);
    });
  }
}
