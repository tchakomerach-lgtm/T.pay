import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { applyMigrations } from "../packages/finance/src/postgres-migrations.js";
import {
  CommunityTontineMfPartnerOnboardingService,
  PostgresCommunityTontineMfPartnerOnboardingRepository
} from "../packages/microfinance/src/community-tontine-mf-partner-onboarding.js";
import type { TontineSqlExecutor } from "../packages/microfinance/src/tontine-repositories.js";

const databaseUrl=process.env.TPAY_DATABASE_URL;

test("Community Tontine MF partner onboarding enforces contract evidence, actor separation, lifecycle and append-only audit in PostgreSQL",{
  skip:!databaseUrl && "TPAY_DATABASE_URL is not configured"
},async()=>{
  if(!databaseUrl)return;
  const db=new pg.Client({connectionString:databaseUrl});
  const organizationId=randomUUID(),groupId=randomUUID(),partnerId=randomUUID();
  const managerId=randomUUID(),signatoryId=randomUUID(),communityAdminId=randomUUID(),grantorId=randomUUID();
  const suffix=randomUUID().replace(/-/g,"");
  let connected=false;
  const executor:TontineSqlExecutor={
    query:async<Row=Record<string,unknown>>(sql:string,values?:readonly unknown[])=>{
      const result=await db.query(sql,values?[...values]:undefined);
      return {rows:result.rows as Row[],rowCount:result.rowCount??undefined};
    },
    transaction:async<T>(work:(tx:TontineSqlExecutor)=>Promise<T>)=>{
      await db.query("BEGIN");
      try{const result=await work(executor);await db.query("COMMIT");return result;}
      catch(error){await db.query("ROLLBACK");throw error;}
    }
  };
  try{
    await db.connect();connected=true;
    await applyMigrations(db,pathToFileURL(join(process.cwd(),"migrations")+"/"));
    await db.query("INSERT INTO organizations(id,name,status,created_at) VALUES($1,$2,'active',now())",[organizationId,"MF partner onboarding integration"]);
    await db.query("SELECT set_config('tpay.organization_id',$1,false)",[organizationId]);
    await db.query(
      "INSERT INTO tontine_groups(id,organization_id,name,country_code,currency,frequency,contribution_mode,minimum_amount_minor,cycle_number,governance,status,created_by,created_at) VALUES($1,$2,'MF onboarding','TG','XOF','weekly','fixed',1000,1,'member_vote','active',$3,now())",
      [groupId,organizationId,managerId]
    );
    await db.query(
      "INSERT INTO community_tontine_mf_access(id,organization_id,tontine_group_id,microfinance_id,role,status,granted_by,actor_id,created_at) VALUES($1,$2,$3,$4,'branch_manager','active',$5,$6,now())",
      [randomUUID(),organizationId,groupId,partnerId,grantorId,managerId]
    );
    await db.query(
      "INSERT INTO community_tontine_role_grants(id,organization_id,group_id,actor_id,role,permissions,granted_by,valid_from,expires_at) VALUES($1,$2,$3,$4,'COMMUNITY_ADMIN','{}',$5,now()-interval '1 minute',now()+interval '1 day')",
      [randomUUID(),organizationId,groupId,communityAdminId,grantorId]
    );

    const service=new CommunityTontineMfPartnerOnboardingService(
      new PostgresCommunityTontineMfPartnerOnboardingRepository(executor)
    );
    const contractRef="tpay-private://integration/"+suffix+"/signed-contract";
    const contractHash="a".repeat(64);
    const draft=await service.createDraft({
      organizationId,groupId,microfinanceId:partnerId,legalName:"Institution financière de test",
      registrationNumber:"TG-MF-"+suffix.slice(0,12),countryCode:"TG",
      contractVersion:"contract-v1",contractSha256:contractHash,contractDocumentRef:contractRef,
      partnerSignatoryActorId:signatoryId,partnerSignedAt:new Date(Date.now()-60_000).toISOString()
    },managerId);
    assert.equal(draft.status,"DRAFT");

    await service.submit({organizationId,groupId,onboardingId:draft.id},managerId);
    await service.startReview({organizationId,groupId,onboardingId:draft.id},communityAdminId);

    await assert.rejects(
      ()=>service.approve({organizationId,groupId,onboardingId:draft.id,reason:"Approve test"},communityAdminId),
      /COMMUNITY_TONTINE_MF_REQUIRED_EVIDENCE_NOT_VERIFIED/
    );

    const evidence=[
      {type:"LICENSE" as const,ref:"tpay-private://integration/"+suffix+"/license",hash:"b".repeat(64)},
      {type:"REGISTRATION_CERTIFICATE" as const,ref:"tpay-private://integration/"+suffix+"/registration",hash:"c".repeat(64)},
      {type:"SIGNATORY_MANDATE" as const,ref:"tpay-private://integration/"+suffix+"/mandate",hash:"d".repeat(64)},
      {type:"CONTRACT_SIGNED" as const,ref:contractRef,hash:contractHash}
    ];
    const documentIds:string[]=[];
    for(const item of evidence){
      const documentId=randomUUID();
      documentIds.push(documentId);
      await db.query(
        "INSERT INTO community_tontine_mf_partner_documents(id,organization_id,tontine_group_id,onboarding_id,document_type,private_object_ref,sha256,media_type,uploaded_by) VALUES($1,$2,$3,$4,$5,$6,$7,'application/pdf',$8)",
        [documentId,organizationId,groupId,draft.id,item.type,item.ref,item.hash,managerId]
      );
      await service.reviewDocument({organizationId,groupId,onboardingId:draft.id,documentId,decision:"VERIFIED",reason:"Evidence checked in PostgreSQL integration test"},communityAdminId);
    }

    await assert.rejects(
      ()=>service.approve({organizationId,groupId,onboardingId:draft.id,reason:"Invalid self-approval"},managerId),
      /COMMUNITY_TONTINE_MF_COMMUNITY_ADMIN_REQUIRED/
    );
    const approved=await service.approve({organizationId,groupId,onboardingId:draft.id,reason:"All mandatory documents verified"},communityAdminId);
    assert.equal(approved.status,"APPROVED");
    assert.equal(approved.approvedBy,communityAdminId);

    const audit=await db.query(
      "SELECT action FROM community_tontine_mf_partner_onboarding_audit WHERE organization_id=$1 AND tontine_group_id=$2 AND onboarding_id=$3 ORDER BY id",
      [organizationId,groupId,draft.id]
    );
    const actions=audit.rows.map(row=>String(row.action));
    assert.ok(actions.includes("CREATED"));
    assert.ok(actions.includes("SUBMITTED"));
    assert.ok(actions.includes("REVIEW_STARTED"));
    assert.equal(actions.filter(action=>action==="DOCUMENT_ADDED").length,4);
    assert.equal(actions.filter(action=>action==="DOCUMENT_REVIEWED").length,4);
    assert.ok(actions.includes("APPROVED"));

    await assert.rejects(
      ()=>db.query("UPDATE community_tontine_mf_partner_onboarding_audit SET reason='tampered' WHERE organization_id=$1 AND onboarding_id=$2",[organizationId,draft.id]),
      /COMMUNITY_TONTINE_MF_ONBOARDING_AUDIT_IMMUTABLE/
    );
  }finally{
    if(connected){
      await db.query("DELETE FROM community_tontine_mf_partner_onboarding_audit WHERE organization_id=$1",[organizationId]).catch(()=>undefined);
      await db.query("DELETE FROM community_tontine_mf_partner_documents WHERE organization_id=$1",[organizationId]).catch(()=>undefined);
      await db.query("DELETE FROM community_tontine_mf_partner_onboarding WHERE organization_id=$1",[organizationId]).catch(()=>undefined);
      await db.query("DELETE FROM community_tontine_role_grants WHERE organization_id=$1",[organizationId]).catch(()=>undefined);
      await db.query("DELETE FROM community_tontine_mf_access WHERE organization_id=$1",[organizationId]).catch(()=>undefined);
      await db.query("DELETE FROM tontine_groups WHERE organization_id=$1",[organizationId]).catch(()=>undefined);
      await db.query("DELETE FROM organizations WHERE id=$1",[organizationId]).catch(()=>undefined);
      await db.end();
    }
  }
});
