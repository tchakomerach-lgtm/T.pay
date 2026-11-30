import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { applyMigrations } from "../packages/finance/src/postgres-migrations.js";
import type { UUID } from "../packages/domain/src/types.js";
import {
  CommunityTontineMfPartnerOnboardingService,
  PostgresCommunityTontineMfPartnerOnboardingRepository,
  type PrivateObjectVerifier
} from "../packages/microfinance/src/community-tontine-mf-partner-onboarding.js";
import type { TontineSqlExecutor } from "../packages/microfinance/src/tontine-repositories.js";

const databaseUrl=process.env.TPAY_DATABASE_URL;

test("Community Tontine MF partner onboarding enforces database authorization, evidence lifecycle and immutable audit",{
  skip:!databaseUrl && "TPAY_DATABASE_URL is not configured"
},async()=>{
  if(!databaseUrl)return;
  const db=new pg.Client({connectionString:databaseUrl});
  const organizationId=randomUUID() as UUID,groupId=randomUUID() as UUID,partnerId=randomUUID() as UUID;
  const tenantId="tenant-mf-upload-"+randomUUID().replace(/-/g,"");
  const managerId=randomUUID() as UUID,signatoryId=randomUUID() as UUID,communityAdminId=randomUUID() as UUID,grantorId=randomUUID() as UUID;
  const suffix=randomUUID().replace(/-/g,"");
  let connected=false,outerTransaction=false,savepointCounter=0,roleCreated=false;
  const rlsRole="tpay_mf_onb_"+suffix.slice(0,24);
  const executor:TontineSqlExecutor={
    query:async<Row=Record<string,unknown>>(sql:string,values?:readonly unknown[])=>{
      const result=await db.query(sql,values?[...values]:undefined);
      return {rows:result.rows as Row[],...(result.rowCount==null?{}:{rowCount:result.rowCount})};
    },
    transaction:async<T>(work:(tx:TontineSqlExecutor)=>Promise<T>)=>{
      const savepoint="partner_onboarding_sp_"+(++savepointCounter);
      await db.query("SAVEPOINT "+savepoint);
      try{const result=await work(executor);await db.query("RELEASE SAVEPOINT "+savepoint);return result;}
      catch(error){await db.query("ROLLBACK TO SAVEPOINT "+savepoint);await db.query("RELEASE SAVEPOINT "+savepoint);throw error;}
    }
  };
  const captureSqlError=async(savepoint:string,work:()=>Promise<unknown>)=>{
    await db.query("SAVEPOINT "+savepoint);
    let captured:unknown;
    try{await work();}catch(error){captured=error;}
    await db.query("ROLLBACK TO SAVEPOINT "+savepoint);
    await db.query("RELEASE SAVEPOINT "+savepoint);
    return captured;
  };
  try{
    await db.connect();connected=true;
    await applyMigrations(db,pathToFileURL(join(process.cwd(),"migrations")+"/"));
    const reconciliationSchema=await db.query(
      "SELECT c.relrowsecurity,c.relforcerowsecurity,to_regprocedure('public.community_tontine_mf_upload_reconciliation_guard()') AS guard FROM pg_class c WHERE c.oid='public.community_tontine_mf_upload_reconciliation'::regclass"
    );
    assert.equal(reconciliationSchema.rows[0]?.relrowsecurity,true,"private upload reconciliation metadata must enable RLS");
    assert.equal(reconciliationSchema.rows[0]?.relforcerowsecurity,true,"private upload reconciliation metadata must force RLS");
    assert.ok(reconciliationSchema.rows[0]?.guard,"private upload reconciliation must have immutable transition guards");
    const reconciliationPolicies=await db.query(
      "SELECT policyname FROM pg_policies WHERE schemaname='public' AND tablename='community_tontine_mf_upload_reconciliation' ORDER BY policyname"
    );
    assert.deepEqual(reconciliationPolicies.rows.map(row=>String(row.policyname)),[
      "community_tontine_mf_upload_reconciliation_insert",
      "community_tontine_mf_upload_reconciliation_select",
      "community_tontine_mf_upload_reconciliation_update"
    ]);
    const privilege=await db.query<{rolsuper:boolean;rolcreaterole:boolean}>("SELECT rolsuper,rolcreaterole FROM pg_roles WHERE rolname=current_user");
    assert.ok(privilege.rows[0]?.rolsuper||privilege.rows[0]?.rolcreaterole,"PostgreSQL integration account must be able to create a constrained RLS test role");
    await db.query(`CREATE ROLE "${rlsRole}" NOLOGIN NOSUPERUSER NOBYPASSRLS`);roleCreated=true;
    await db.query(`GRANT USAGE ON SCHEMA public TO "${rlsRole}"`);
    await db.query(`GRANT SELECT ON community_tontine_mf_access,community_tontine_role_grants,community_tontine_mf_partner_onboarding,community_tontine_mf_partner_documents,community_tontine_mf_partner_onboarding_audit,community_tontine_mf_upload_reconciliation TO "${rlsRole}"`);
    await db.query(`GRANT SELECT,INSERT ON community_tontine_mf_partner_upload_intents TO "${rlsRole}"`);
    await db.query(`GRANT UPDATE ON community_tontine_mf_partner_onboarding TO "${rlsRole}"`);
    await db.query("BEGIN");outerTransaction=true;
    await db.query("INSERT INTO organizations(id,name,status,created_at) VALUES($1,$2,'active',now())",[organizationId,"MF partner onboarding integration"]);
    await db.query("INSERT INTO tpay_tenants(id) VALUES($1)",[tenantId]);
    await db.query("INSERT INTO tpay_organization_tenants(tenant_id,organization_id) VALUES($1,$2)",[tenantId,organizationId]);
    await db.query("SELECT set_config('tpay.tenant_id',$1,false)",[tenantId]);
    await db.query("SELECT set_config('tpay.organization_id',$1,false)",[organizationId]);
    await db.query("SELECT set_config('tpay.microfinance_id',$1,true)",[partnerId]);
    await db.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[managerId]);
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

    const privateObjects:PrivateObjectVerifier={
      verify:async input=>({privateObjectRef:input.privateObjectRef,sha256:input.expectedSha256,mediaType:input.expectedMediaType})
    };
    const service=new CommunityTontineMfPartnerOnboardingService(
      new PostgresCommunityTontineMfPartnerOnboardingRepository(executor),()=>new Date(),privateObjects
    );
    const makeDraft=()=>service.createDraft({
      organizationId,groupId,microfinanceId:partnerId,legalName:"Institution financière de test",
      registrationNumber:"TG-MF-"+suffix.slice(0,12),countryCode:"TG",
      contractVersion:"contract-v1",contractSha256:"a".repeat(64),
      contractDocumentRef:"tpay-private://integration/"+suffix+"/signed-contract",
      partnerSignatoryActorId:signatoryId,partnerSignedAt:new Date(Date.now()-60_000).toISOString()
    },managerId);

    // A first application without evidence must never be approved.
    const incomplete=await makeDraft();

    // Verify upload-intent authorization while the onboarding is still DRAFT.
    await db.query(`SET LOCAL ROLE "${rlsRole}"`);
    await db.query("SELECT set_config('tpay.tenant_id',$1,true)",[tenantId]);
    await db.query("SELECT set_config('tpay.organization_id',$1,true)",[organizationId]);
    await db.query("SELECT set_config('tpay.microfinance_id',$1,true)",[partnerId]);
    await db.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[communityAdminId]);
    const deniedIntentId=randomUUID();
    const deniedUploadError=await captureSqlError("upload_intent_branch_manager_required",()=>db.query(
      `INSERT INTO community_tontine_mf_partner_upload_intents
       (id,organization_id,tontine_group_id,microfinance_id,onboarding_id,actor_id,idempotency_key,
        request_fingerprint,document_type,media_type,declared_size_bytes,expires_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,'OTHER','application/pdf',8,clock_timestamp()+interval '10 minutes')`,
      [deniedIntentId,organizationId,groupId,partnerId,incomplete.id,communityAdminId,"denied-upload-"+suffix.slice(0,20),"c".repeat(64)]
    ));
    assert.match(String(deniedUploadError),/COMMUNITY_TONTINE_MF_BRANCH_MANAGER_REQUIRED/i,
      "a community administrator without a partner branch_manager grant cannot reserve a partner document upload");
    await db.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[managerId]);
    const managerIntentId=randomUUID();
    const managerIntent=await db.query(
      `INSERT INTO community_tontine_mf_partner_upload_intents
       (id,organization_id,tontine_group_id,microfinance_id,onboarding_id,actor_id,idempotency_key,
        request_fingerprint,document_type,media_type,declared_size_bytes,expires_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,'OTHER','application/pdf',8,clock_timestamp()+interval '10 minutes')
       RETURNING id`,
      [managerIntentId,organizationId,groupId,partnerId,incomplete.id,managerId,"manager-upload-"+suffix.slice(0,20),"b".repeat(64)]
    );
    assert.equal(managerIntent.rowCount,1,"an active branch_manager may reserve a document upload in its own partner scope");
    await db.query("RESET ROLE");
    await db.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[managerId]);

    // Upload-intent lease fencing: only one claim may own a reservation; an expired lease is reclaimable.
    const intentId=randomUUID(),firstAttempt=randomUUID(),secondAttempt=randomUUID();
    const idempotencyKey="partner-upload-"+suffix.slice(0,24);
    await db.query(
      `INSERT INTO community_tontine_mf_partner_upload_intents
       (id,organization_id,tontine_group_id,microfinance_id,onboarding_id,actor_id,idempotency_key,
        request_fingerprint,document_type,media_type,declared_size_bytes,expires_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,'OTHER','application/pdf',8,now()+interval '10 minutes')`,
      [intentId,organizationId,groupId,partnerId,incomplete.id,managerId,idempotencyKey,"f".repeat(64)]
    );
    const firstClaim=await db.query(
      `UPDATE community_tontine_mf_partner_upload_intents
       SET status='UPLOADING',upload_attempt_id=$2,lease_expires_at=clock_timestamp()+interval '1 second'
       WHERE id=$1 AND status='RESERVED' AND expires_at>clock_timestamp()
       RETURNING id`,
      [intentId,firstAttempt]
    );
    assert.equal(firstClaim.rowCount,1,"the first worker atomically claims the reservation");
    const competingClaim=await db.query(
      `UPDATE community_tontine_mf_partner_upload_intents
       SET status='UPLOADING',upload_attempt_id=$2,lease_expires_at=clock_timestamp()+interval '1 second'
       WHERE id=$1 AND (status='RESERVED' OR (status='UPLOADING' AND lease_expires_at<=clock_timestamp()))
       RETURNING id`,
      [intentId,randomUUID()]
    );
    assert.equal(competingClaim.rowCount,0,"a second worker cannot steal a live lease");
    await db.query("SELECT pg_sleep(1.1)");
    const reclaimed=await db.query(
      `UPDATE community_tontine_mf_partner_upload_intents
       SET upload_attempt_id=$2,lease_expires_at=clock_timestamp()+interval '30 seconds'
       WHERE id=$1 AND status='UPLOADING' AND lease_expires_at<=clock_timestamp()
       RETURNING id`,
      [intentId,secondAttempt]
    );
    assert.equal(reclaimed.rowCount,1,"a worker can reclaim an expired lease with a new fencing token");

    const objectRef="r2://integration-private/community-tontine-mf/"+organizationId+"/"+groupId+"/"+partnerId+"/"+incomplete.id+"/"+randomUUID();
    const reconciliationId=randomUUID();
    await db.query(
      `INSERT INTO community_tontine_mf_upload_reconciliation
       (id,intent_id,tenant_id,organization_id,tontine_group_id,microfinance_id,onboarding_id,actor_id,
        upload_attempt_id,private_object_ref,expected_sha256,media_type,expected_size_bytes,state,created_at,updated_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'application/pdf',8,'ALLOCATED',clock_timestamp(),clock_timestamp())`,
      [reconciliationId,intentId,tenantId,organizationId,groupId,partnerId,incomplete.id,managerId,secondAttempt,objectRef,"e".repeat(64)]
    );
    await db.query(
      `UPDATE community_tontine_mf_partner_upload_intents
       SET status='UPLOADED',private_object_ref=$2,content_sha256=$3,actual_size_bytes=8,
           uploaded_at=clock_timestamp(),lease_expires_at=NULL
       WHERE id=$1 AND status='UPLOADING' AND upload_attempt_id=$4 AND lease_expires_at>clock_timestamp()`,
      [intentId,objectRef,"e".repeat(64),secondAttempt]
    );
    const verifiedCandidate=await db.query(
      "UPDATE community_tontine_mf_upload_reconciliation SET state='VERIFIED' WHERE id=$1 RETURNING id",
      [reconciliationId]
    );
    assert.equal(verifiedCandidate.rowCount,1,"the R2 candidate is verified only after the intent stores matching verified metadata");
    await db.query(
      `INSERT INTO community_tontine_mf_partner_documents
       (id,organization_id,tontine_group_id,onboarding_id,document_type,private_object_ref,sha256,media_type,uploaded_by)
       VALUES($1,$2,$3,$4,'OTHER',$5,$6,'application/pdf',$7)`,
      [randomUUID(),organizationId,groupId,incomplete.id,objectRef,"e".repeat(64),managerId]
    );
    const finalized=await db.query(
      `UPDATE community_tontine_mf_partner_upload_intents
       SET status='FINALIZED',finalized_at=now()
       WHERE id=$1 AND status='UPLOADED' AND upload_attempt_id=$2
       RETURNING id`,
      [intentId,secondAttempt]
    );
    assert.equal(finalized.rowCount,1,"the uploaded intent can be finalized once with its document metadata");
    const finalizedCandidate=await db.query(
      "UPDATE community_tontine_mf_upload_reconciliation SET state='FINALIZED' WHERE id=$1 RETURNING id",
      [reconciliationId]
    );
    assert.equal(finalizedCandidate.rowCount,1,"the reconciliation marker is finalized atomically after document finalization");

    const expiryIntentId=randomUUID();
    await db.query(
      `INSERT INTO community_tontine_mf_partner_upload_intents
       (id,organization_id,tontine_group_id,microfinance_id,onboarding_id,actor_id,idempotency_key,
        request_fingerprint,document_type,media_type,declared_size_bytes,expires_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,'OTHER','application/pdf',8,clock_timestamp()+interval '1 second')`,
      [expiryIntentId,organizationId,groupId,partnerId,incomplete.id,managerId,"expiry-upload-"+suffix.slice(0,20),"d".repeat(64)]
    );
    await db.query("SELECT pg_sleep(1.1)");
    const expired=await db.query(
      "UPDATE community_tontine_mf_partner_upload_intents SET status='EXPIRED' WHERE id=$1 AND status='RESERVED' AND expires_at<=clock_timestamp() RETURNING id",
      [expiryIntentId]
    );
    assert.equal(expired.rowCount,1,"intent expiry uses wall-clock time even inside a long-running transaction");

    await service.submit({organizationId,groupId,microfinanceId:partnerId,onboardingId:incomplete.id},managerId);
    await service.startReview({organizationId,groupId,microfinanceId:partnerId,onboardingId:incomplete.id},communityAdminId);
    await assert.rejects(
      ()=>service.approve({organizationId,groupId,microfinanceId:partnerId,onboardingId:incomplete.id,reason:"Missing mandatory evidence"},communityAdminId),
      /COMMUNITY_TONTINE_MF_REQUIRED_EVIDENCE_NOT_VERIFIED/
    );
    await service.reject({organizationId,groupId,microfinanceId:partnerId,onboardingId:incomplete.id,reason:"Mandatory evidence missing"},communityAdminId);

    // A fresh application can be submitted after rejection. Evidence must be uploaded while DRAFT.
    const draft=await makeDraft();
    const contractRef="tpay-private://integration/"+suffix+"/signed-contract";
    const evidence=[
      {type:"LICENSE" as const,ref:"tpay-private://integration/"+suffix+"/license",hash:"b".repeat(64)},
      {type:"REGISTRATION_CERTIFICATE" as const,ref:"tpay-private://integration/"+suffix+"/registration",hash:"c".repeat(64)},
      {type:"SIGNATORY_MANDATE" as const,ref:"tpay-private://integration/"+suffix+"/mandate",hash:"d".repeat(64)},
      {type:"CONTRACT_SIGNED" as const,ref:contractRef,hash:"a".repeat(64)}
    ];
    for(const item of evidence){
      await service.addDocument({
        organizationId,groupId,microfinanceId:partnerId,onboardingId:draft.id,documentType:item.type,
        privateObjectRef:item.ref,sha256:item.hash,mediaType:"application/pdf"
      },managerId);
    }
    await service.submit({organizationId,groupId,microfinanceId:partnerId,onboardingId:draft.id},managerId);
    await service.startReview({organizationId,groupId,microfinanceId:partnerId,onboardingId:draft.id},communityAdminId);
    await db.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[managerId]);

    const lateUploadError=await captureSqlError("late_document",()=>db.query(
      "INSERT INTO community_tontine_mf_partner_documents(id,organization_id,tontine_group_id,onboarding_id,document_type,private_object_ref,sha256,media_type,uploaded_by) VALUES($1,$2,$3,$4,'OTHER',$5,$6,'application/pdf',$7)",
      [randomUUID(),organizationId,groupId,draft.id,"tpay-private://integration/"+suffix+"/late","e".repeat(64),managerId]
    ));
    assert.match(String(lateUploadError),/COMMUNITY_TONTINE_MF_DOCUMENT_UPLOAD_DRAFT_ONLY/);

    const listed=await db.query(
      "SELECT id FROM community_tontine_mf_partner_documents WHERE organization_id=$1 AND tontine_group_id=$2 AND onboarding_id=$3 ORDER BY id",
      [organizationId,groupId,draft.id]
    );
    const forgedReviewError=await captureSqlError("forged_review",()=>db.query(
      "UPDATE community_tontine_mf_partner_documents SET review_status='VERIFIED',reviewed_by=$5,reviewed_at=now(),review_reason='forged' WHERE organization_id=$1 AND tontine_group_id=$2 AND onboarding_id=$3 AND id=$4",
      [organizationId,groupId,draft.id,listed.rows[0]?.id,managerId]
    ));
    assert.match(String(forgedReviewError),/COMMUNITY_TONTINE_MF_(?:COMMUNITY_ADMIN_REQUIRED|REVIEWER_INDEPENDENCE_REQUIRED)/);

    for(const row of listed.rows){
      await service.reviewDocument({
        organizationId,groupId,microfinanceId:partnerId,onboardingId:draft.id,documentId:String(row.id) as UUID,
        decision:"VERIFIED",reason:"Evidence checked in PostgreSQL integration test"
      },communityAdminId);
    }

    await assert.rejects(
      ()=>service.approve({organizationId,groupId,microfinanceId:partnerId,onboardingId:draft.id,reason:"Invalid approval actor"},managerId),
      /COMMUNITY_TONTINE_MF_COMMUNITY_ADMIN_REQUIRED/
    );
    const approved=await service.approve({organizationId,groupId,microfinanceId:partnerId,onboardingId:draft.id,reason:"All mandatory documents verified"},communityAdminId);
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

    const contractTamperError=await captureSqlError("contract_tamper",()=>db.query(
      "UPDATE community_tontine_mf_partner_onboarding SET contract_sha256=$4,last_actor_id=$5 WHERE organization_id=$1 AND tontine_group_id=$2 AND id=$3",
      [organizationId,groupId,draft.id,"f".repeat(64),communityAdminId]
    ));
    assert.match(String(contractTamperError),/COMMUNITY_TONTINE_MF_CONTRACT_IMMUTABLE_AFTER_SUBMISSION/);

    const auditTamperError=await captureSqlError("audit_tamper",()=>db.query(
      "UPDATE community_tontine_mf_partner_onboarding_audit SET reason='tampered' WHERE organization_id=$1 AND onboarding_id=$2",
      [organizationId,draft.id]
    ));
    assert.match(String(auditTamperError),/COMMUNITY_TONTINE_MF_ONBOARDING_AUDIT_IMMUTABLE/);
    const auditInsertError=await captureSqlError("audit_insert",()=>db.query(
      "INSERT INTO community_tontine_mf_partner_onboarding_audit(organization_id,tontine_group_id,onboarding_id,actor_id,action,reason) VALUES($1,$2,$3,$4,'CREATED','forged event')",
      [organizationId,groupId,draft.id,communityAdminId]
    ));
    assert.match(String(auditInsertError),/COMMUNITY_TONTINE_MF_AUDIT_TRIGGER_INSERT_ONLY/);

    // FORCE RLS: the partner manager sees only its own partner; community admins see the group.
    await db.query(`SET LOCAL ROLE "${rlsRole}"`);
    await db.query("SELECT set_config('tpay.tenant_id',$1,true)",[tenantId]);
    await db.query("SELECT set_config('tpay.organization_id',$1,true)",[organizationId]);
    await db.query("SELECT set_config('tpay.microfinance_id',$1,true)",[partnerId]);
    await db.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[managerId]);
    const managerRows=await db.query("SELECT id FROM community_tontine_mf_partner_onboarding WHERE organization_id=$1",[organizationId]);
    assert.equal(managerRows.rowCount,2,"partner manager sees only the two applications for its own partner");
    const managerDocuments=await db.query("SELECT id FROM community_tontine_mf_partner_documents WHERE organization_id=$1",[organizationId]);
    assert.equal(managerDocuments.rowCount,5,"partner manager sees all five documents belonging to its own partner, including the finalized upload-intent document");
    const managerReconciliation=await db.query("SELECT state FROM community_tontine_mf_upload_reconciliation WHERE organization_id=$1",[organizationId]);
    assert.equal(managerReconciliation.rowCount,1,"the branch manager can inspect its own private upload reconciliation metadata");
    assert.equal(managerReconciliation.rows[0]?.state,"FINALIZED");
    const managerAudit=await db.query("SELECT id FROM community_tontine_mf_partner_onboarding_audit WHERE organization_id=$1",[organizationId]);
    assert.equal(managerAudit.rowCount,17,"partner manager sees all audit history for its own partner applications, including the finalized upload-intent document");

    await db.query("SELECT set_config('tpay.microfinance_id',$1,true)",[randomUUID()]);
    assert.equal((await db.query("SELECT id FROM community_tontine_mf_partner_onboarding WHERE organization_id=$1",[organizationId])).rowCount,0,
      "a different microfinance context cannot read this partner's applications");
    await db.query("SELECT set_config('tpay.microfinance_id',$1,true)",[partnerId]);
    await db.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[communityAdminId]);
    assert.equal((await db.query("SELECT id FROM community_tontine_mf_partner_onboarding WHERE organization_id=$1",[organizationId])).rowCount,2,
      "an active community administrator can review all partner applications in its group");

    await db.query("SELECT set_config('tpay.organization_id',$1,true)",[randomUUID()]);
    assert.equal((await db.query("SELECT id FROM community_tontine_mf_partner_onboarding")).rowCount,0,
      "another organization cannot read partner applications");
  }finally{
    if(connected){
      if(outerTransaction)await db.query("ROLLBACK").catch(()=>undefined);
      if(roleCreated){
        await db.query(`DROP OWNED BY "${rlsRole}"`).catch(()=>undefined);
        await db.query(`DROP ROLE "${rlsRole}"`).catch(()=>undefined);
      }
      await db.end();
    }
  }
});
