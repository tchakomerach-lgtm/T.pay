import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { UUID } from "../packages/domain/src/types.js";
import {
  CommunityTontineMfPartnerOnboardingService,
  type PartnerOnboardingDraft,
  type PartnerOnboardingRecord,
  type PartnerOnboardingRepository,
  type PrivateObjectVerifier
} from "../packages/microfinance/src/community-tontine-mf-partner-onboarding.js";

class FakeRepository implements PartnerOnboardingRepository {
  draft?: PartnerOnboardingDraft;
  transitionInput?: Parameters<PartnerOnboardingRepository["transition"]>[0];
  documentReview?: Parameters<PartnerOnboardingRepository["reviewDocument"]>[0];
  contractAttachment?: Parameters<PartnerOnboardingRepository["attachSignedContract"]>[0];
  documentViewed=false;
  async createDraft(input: PartnerOnboardingDraft): Promise<PartnerOnboardingRecord> {
    this.draft=input;
    return {id:input.id,organizationId:input.organizationId,groupId:input.groupId,microfinanceId:input.microfinanceId,
      legalName:input.legalName,registrationNumber:input.registrationNumber,countryCode:input.countryCode,
      status:"DRAFT",submittedBy:input.submittedBy,version:1,createdAt:new Date().toISOString(),contractAttached:input.contractDocumentRef!=null};
  }
  async getContractDocument():Promise<{privateObjectRef:string;sha256:string;mediaType:string}|null>{
    return {privateObjectRef:"r2://private-bucket/community-tontine-mf/scope/contract",sha256:"b".repeat(64),mediaType:"application/pdf"};
  }
  async getDocumentEvidence():Promise<{privateObjectRef:string;sha256:string;mediaType:string;documentType:string}|null>{
    return {privateObjectRef:"r2://private-bucket/community-tontine-mf/scope/document",sha256:"c".repeat(64),mediaType:"application/pdf",documentType:"LICENSE"};
  }
  async recordDocumentViewed():Promise<void>{this.documentViewed=true;}
  async attachSignedContract(input:Parameters<PartnerOnboardingRepository["attachSignedContract"]>[0]):Promise<void>{this.contractAttachment=input;}
  async addDocument(): Promise<void> {}
  async reviewDocument(input: Parameters<PartnerOnboardingRepository["reviewDocument"]>[0]): Promise<void> { this.documentReview=input; }
  async transition(input: Parameters<PartnerOnboardingRepository["transition"]>[0]): Promise<PartnerOnboardingRecord> {
    this.transitionInput=input;
    return {id:input.onboardingId,organizationId:input.organizationId,groupId:input.groupId,microfinanceId:randomUUID() as UUID,
      legalName:"Institution test",registrationNumber:"REG-001",countryCode:"TG",status:input.to,
      submittedBy:randomUUID() as UUID,version:2,createdAt:new Date().toISOString(),contractAttached:true};
  }
}
const privateObjects:PrivateObjectVerifier={
  verify:async input=>({privateObjectRef:input.privateObjectRef,sha256:input.expectedSha256,mediaType:input.expectedMediaType})
};
const validInput=():Omit<PartnerOnboardingDraft,"id"|"submittedBy"> & {contractVersion:string;contractSha256:string;contractDocumentRef:string;partnerSignatoryActorId:UUID;partnerSignedAt:string}=>({
  organizationId:randomUUID() as UUID,groupId:randomUUID() as UUID,microfinanceId:randomUUID() as UUID,
  legalName:"Institution de microfinance",registrationNumber:"REG-2026-01",countryCode:"TG",
  contractVersion:"v1.0",contractSha256:"a".repeat(64),contractDocumentRef:"tpay-private://contracts/contract-001",
  partnerSignatoryActorId:randomUUID() as UUID,partnerSignedAt:"2026-11-28T10:00:00.000Z"
});

test("partner onboarding creates a draft with immutable applicant identity",async()=>{
  const repository=new FakeRepository(),service=new CommunityTontineMfPartnerOnboardingService(repository,()=>new Date("2026-11-29T10:00:00.000Z"),privateObjects);
  const actor=randomUUID() as UUID;
  const result=await service.createDraft(validInput(),actor);
  assert.equal(result.status,"DRAFT");
  assert.equal(repository.draft?.submittedBy,actor);
  assert.equal(repository.draft?.contractSha256,"a".repeat(64));
});

test("partner onboarding fails closed when private storage verification is absent or mismatched",async()=>{
  const repository=new FakeRepository();
  const actor=randomUUID() as UUID;
  const noStorage=new CommunityTontineMfPartnerOnboardingService(repository);
  await assert.rejects(()=>noStorage.createDraft(validInput(),actor),/COMMUNITY_TONTINE_MF_PRIVATE_STORAGE_NOT_CONFIGURED/);
  const badStorage:PrivateObjectVerifier={
    verify:async input=>({privateObjectRef:input.privateObjectRef,sha256:"0".repeat(64),mediaType:input.expectedMediaType})
  };
  const mismatched=new CommunityTontineMfPartnerOnboardingService(repository,()=>new Date(),badStorage);
  await assert.rejects(()=>mismatched.createDraft(validInput(),actor),/COMMUNITY_TONTINE_MF_PRIVATE_OBJECT_VERIFICATION_FAILED/);
  assert.equal(repository.draft,undefined);
});

test("partner onboarding rejects public contract URLs and malformed digests",async()=>{
  const service=new CommunityTontineMfPartnerOnboardingService(new FakeRepository());
  const input=validInput();
  await assert.rejects(()=>service.createDraft({...input,contractDocumentRef:"https://example.com/contract.pdf"},randomUUID() as UUID),
    /COMMUNITY_TONTINE_MF_PRIVATE_OBJECT_REF_REQUIRED/);
  await assert.rejects(()=>service.createDraft({...input,contractSha256:"not-a-digest"},randomUUID() as UUID),
    /COMMUNITY_TONTINE_MF_CONTRACT_DIGEST_INVALID/);
});

test("partner onboarding requires a different partner signatory",async()=>{
  const service=new CommunityTontineMfPartnerOnboardingService(new FakeRepository());
  const actor=randomUUID() as UUID;
  await assert.rejects(()=>service.createDraft({...validInput(),partnerSignatoryActorId:actor},actor),
    /COMMUNITY_TONTINE_MF_PARTNER_SIGNATORY_INDEPENDENCE_REQUIRED/);
});

test("partner onboarding requires a reason for community approval",async()=>{
  const repository=new FakeRepository(),service=new CommunityTontineMfPartnerOnboardingService(repository);
  const scope={organizationId:randomUUID() as UUID,groupId:randomUUID() as UUID,microfinanceId:randomUUID() as UUID,onboardingId:randomUUID() as UUID};
  await assert.rejects(()=>service.approve({...scope,reason:" "},randomUUID() as UUID),
    /COMMUNITY_TONTINE_MF_APPROVAL_REASON_REQUIRED/);
  assert.equal(repository.transitionInput,undefined);
});


test("partner onboarding can create an empty DRAFT shell before the signed contract is uploaded",async()=>{
  const repository=new FakeRepository();
  const service=new CommunityTontineMfPartnerOnboardingService(repository);
  const actor=randomUUID() as UUID;
  const result=await service.createDraftShell({
    organizationId:randomUUID() as UUID,groupId:randomUUID() as UUID,microfinanceId:randomUUID() as UUID,
    legalName:"Institution de microfinance",registrationNumber:"REG-2026-02",countryCode:"TG"
  },actor);
  assert.equal(result.status,"DRAFT");
  assert.equal(repository.draft?.contractDocumentRef,undefined);
  assert.equal(repository.draft?.partnerSignatoryActorId,undefined);
});

test("signed contract attachment resolves document metadata server-side and verifies R2 before persisting",async()=>{
  const repository=new FakeRepository();
  const service=new CommunityTontineMfPartnerOnboardingService(repository,()=>new Date("2026-11-29T10:00:00.000Z"),privateObjects);
  const actor=randomUUID() as UUID,signatory=randomUUID() as UUID;
  await service.attachSignedContract({
    organizationId:randomUUID() as UUID,groupId:randomUUID() as UUID,microfinanceId:randomUUID() as UUID,
    onboardingId:randomUUID() as UUID,documentId:randomUUID() as UUID,contractVersion:"v1.0",
    partnerSignatoryActorId:signatory,partnerSignedAt:"2026-11-28T10:00:00.000Z"
  },actor);
  assert.equal(repository.contractAttachment?.contractSha256,"b".repeat(64));
  assert.equal(repository.contractAttachment?.contractDocumentRef,"r2://private-bucket/community-tontine-mf/scope/contract");
});


test("community reviewer receives only verified private document bytes, never the storage reference",async()=>{
 const repository=new FakeRepository();
 const bytes=new TextEncoder().encode("%PDF-1.7 reviewer evidence");
 const digest=createHash("sha256").update(bytes).digest("hex");
 repository.getDocumentEvidence=async()=>({privateObjectRef:"r2://private-bucket/key",sha256:digest,mediaType:"application/pdf",documentType:"LICENSE"});
 const storage={
  async verify(){return {privateObjectRef:"r2://private-bucket/key",sha256:digest,mediaType:"application/pdf"};},
  async read(){return {privateObjectRef:"r2://private-bucket/key",sha256:digest,mediaType:"application/pdf",bytes};}
 };
 const service=new CommunityTontineMfPartnerOnboardingService(repository,()=>new Date(),storage as any);
 const result=await service.readDocumentContent({organizationId:randomUUID() as UUID,groupId:randomUUID() as UUID,microfinanceId:randomUUID() as UUID,onboardingId:randomUUID() as UUID,documentId:randomUUID() as UUID},randomUUID() as UUID);
 assert.deepEqual(result.bytes,bytes);
 assert.equal(result.mediaType,"application/pdf");
 assert.equal(result.documentType,"LICENSE");
 assert.equal("privateObjectRef" in result,false);
 assert.equal(repository.documentViewed,true,"verified evidence delivery must be recorded in the audit trail");
});
