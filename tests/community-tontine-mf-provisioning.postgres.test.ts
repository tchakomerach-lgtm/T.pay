import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { applyMigrations } from "../packages/finance/src/postgres-migrations.js";

const databaseUrl=process.env.TPAY_DATABASE_URL;
test("Community Tontine MF invitation consumes temporary Identity authority and revokes agent read access atomically",{
 skip:!databaseUrl && "TPAY_DATABASE_URL is not configured"
},async()=>{
 const db=new pg.Client({connectionString:databaseUrl});
 const suffix=randomUUID().replace(/-/g,""),role="tpay_mf_provision_"+suffix;
 const tenant="tenant-mf-"+suffix,org=randomUUID(),group=randomUUID(),partner=randomUUID();
 const manager=randomUUID(),agent=randomUUID(),managerSubject=randomUUID(),agentSubject=randomUUID();
 const managerLink=randomUUID(),agentLink=randomUUID(),managerTenantMembership=randomUUID(),agentTenantMembership=randomUUID();
 const managerOrgMembership=randomUUID(),agentOrgMembership=randomUUID(),managerGrant=randomUUID();
 const invitation=randomUUID(),cancelInvitation=randomUUID(),acceptGrant=randomUUID(),forgedReadGrant=randomUUID();
 const tokenHash=createHash("sha256").update(randomBytes(32)).digest();
 const now=new Date(Date.now()-60_000).toISOString(),later=new Date(Date.now()+60*60_000).toISOString();
 let roleCreated=false,tx=false;
 try{
  await db.connect();
  await applyMigrations(db,pathToFileURL(join(process.cwd(),"migrations")+"/"));
  const invitationGuards=await db.query("SELECT to_regprocedure('public.community_tontine_mf_invitation_permission_grant_guard()') AS link_guard,to_regprocedure('public.community_tontine_mf_invitation_permission_identity_grant_guard()') AS identity_guard");
  assert.ok(invitationGuards.rows[0]?.link_guard&&invitationGuards.rows[0]?.identity_guard,"migration 159 protects temporary invitation grants");
  const accessGuards=await db.query("SELECT to_regclass('public.community_tontine_mf_access_identity_grants') AS mapping,to_regprocedure('public.community_tontine_mf_access_identity_grant_guard()') AS guard");
  assert.ok(accessGuards.rows[0]?.mapping&&accessGuards.rows[0]?.guard,"migration 162 installs immutable agent access permission mapping");
  const accessRls=await db.query("SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid='public.community_tontine_mf_access_identity_grants'::regclass");
  assert.equal(accessRls.rows[0]?.relrowsecurity,true,"agent access grants must enable RLS");
  assert.equal(accessRls.rows[0]?.relforcerowsecurity,true,"agent access grants must force RLS");

  const privilege=await db.query("SELECT rolsuper,rolcreaterole FROM pg_roles WHERE rolname=current_user");
  assert.ok(privilege.rows[0]?.rolsuper||privilege.rows[0]?.rolcreaterole,"PostgreSQL integration account must create a constrained RLS role");
  await db.query(`CREATE ROLE "${role}" NOLOGIN NOSUPERUSER NOBYPASSRLS`);roleCreated=true;
  await db.query(`GRANT USAGE ON SCHEMA public TO "${role}"`);
  await db.query(`GRANT SELECT,INSERT,UPDATE ON community_tontine_mf_access,community_tontine_mf_invitations TO "${role}"`);
  await db.query(`GRANT SELECT,INSERT,UPDATE ON identity_permission_grants,community_tontine_mf_invitation_permission_grants,community_tontine_mf_access_identity_grants,identity_actor_links,identity_subjects,identity_tenant_memberships,identity_organization_memberships TO "${role}"`);

  await db.query("BEGIN");tx=true;
  await db.query("INSERT INTO organizations(id,name,status,created_at) VALUES($1,'MF provisioning integration','active',now())",[org]);
  await db.query("INSERT INTO tpay_tenants(id) VALUES($1)",[tenant]);
  await db.query("INSERT INTO tpay_organization_tenants(tenant_id,organization_id) VALUES($1,$2)",[tenant,org]);
  await db.query("INSERT INTO identity_subjects(id) VALUES($1),($2)",[managerSubject,agentSubject]);
  await db.query("INSERT INTO identity_actor_links(id,subject_id,tenant_id,organization_id,domain_code,actor_id,status) VALUES($1,$2,$3,$4,'community_tontine',$5,'active'),($6,$7,$3,$4,'community_tontine',$8,'active')",[managerLink,managerSubject,tenant,org,manager,agentLink,agentSubject,agent]);
  await db.query("INSERT INTO identity_tenant_memberships(id,subject_id,tenant_id,status,valid_from,valid_until) VALUES($1,$2,$3,'active',$4,$5),($6,$7,$3,'active',$4,$5)",[managerTenantMembership,managerSubject,tenant,now,later,agentTenantMembership,agentSubject]);
  await db.query("INSERT INTO identity_organization_memberships(id,tenant_membership_id,subject_id,tenant_id,organization_id,status,valid_from,valid_until) VALUES($1,$2,$3,$4,$5,'active',$6,$7),($8,$9,$10,$4,$5,'active',$6,$7)",[managerOrgMembership,managerTenantMembership,managerSubject,tenant,org,now,later,agentOrgMembership,agentTenantMembership,agentSubject]);
  await db.query("INSERT INTO tontine_groups(id,organization_id,name,country_code,currency,frequency,contribution_mode,minimum_amount_minor,cycle_number,governance,status,created_by,created_at) VALUES($1,$2,'MF provision','TG','XOF','weekly','fixed',1000,1,'member_vote','active',$3,now())",[group,org,manager]);

  await db.query(`SET LOCAL ROLE "${role}"`);
  await db.query("SELECT set_config('tpay.organization_id',$1,true)",[org]);
  await db.query("SELECT set_config('tpay.microfinance_id',$1,true)",[partner]);
  await db.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[manager]);
  await db.query("INSERT INTO community_tontine_mf_access(id,organization_id,tontine_group_id,microfinance_id,role,status,granted_by,actor_id,created_at) VALUES($1,$2,$3,$4,'branch_manager','active',$5,$5,now())",[managerGrant,org,group,partner,manager]);
  await db.query("INSERT INTO community_tontine_mf_invitations(id,organization_id,tontine_group_id,microfinance_id,invited_actor_id,invited_role,token_hash,status,invited_by,created_at,expires_at) VALUES($1,$2,$3,$4,$5,'kyc_officer',$6,'pending',$7,now(),$8)",[invitation,org,group,partner,agent,tokenHash,manager,later]);

  await db.query("RESET ROLE");
  await db.query("SELECT set_config('tpay.tenant_id',$1,true)",[tenant]);
  await db.query("SELECT set_config('tpay.organization_id',$1,true)",[org]);
  await db.query("INSERT INTO identity_permission_grants(id,membership_id,tenant_id,organization_id,domain_code,permission,valid_from,valid_until,granted_by_subject_id) VALUES($1,$2,$3,$4,'community_tontine','community.tontine.invitation.accept',$5,$6,$7)",[acceptGrant,agentOrgMembership,tenant,org,now,later,managerSubject]);
  await db.query("INSERT INTO community_tontine_mf_invitation_permission_grants(invitation_id,permission_grant_id,tenant_id,organization_id,membership_id,subject_id,actor_id,valid_until) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",[invitation,acceptGrant,tenant,org,agentOrgMembership,agentSubject,agent,later]);
  await db.query("INSERT INTO identity_permission_grants(id,membership_id,tenant_id,organization_id,domain_code,permission,valid_from,valid_until,granted_by_subject_id) VALUES($1,$2,$3,$4,'community_tontine','community.tontine.read',$5,$6,$7)",[forgedReadGrant,agentOrgMembership,tenant,org,now,later,managerSubject]);

  await db.query(`SET LOCAL ROLE "${role}"`);
  await db.query("SELECT set_config('tpay.tenant_id',$1,true)",[tenant]);
  await db.query("SELECT set_config('tpay.organization_id',$1,true)",[org]);
  await db.query("SELECT set_config('tpay.microfinance_id',$1,true)",[partner]);
  await db.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[agent]);
  await db.query("SAVEPOINT forged_agent_scope");
  let forgedScopeDenied=false;
  try{
   await db.query("INSERT INTO community_tontine_mf_access_identity_grants(access_id,permission_grant_id,tenant_id,organization_id,tontine_group_id,microfinance_id,membership_id,subject_id,actor_id,permission,valid_until) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'community.tontine.read',$10)",[managerGrant,forgedReadGrant,tenant,org,group,partner,agentOrgMembership,agentSubject,agent,later]);
  }catch{forgedScopeDenied=true;}
  await db.query("ROLLBACK TO SAVEPOINT forged_agent_scope");
  await db.query("RELEASE SAVEPOINT forged_agent_scope");
  assert.equal(forgedScopeDenied,true,"agent permission cannot be bound to another actor's branch-manager access");
  const accepted=await db.query("SELECT * FROM tpay_accept_community_tontine_mf_invitation($1,$2,$3,$4,$5,$6)",[org,partner,invitation,agent,tokenHash,"consent-v1"]);
  assert.equal(accepted.rowCount,1);
  const accessId=accepted.rows[0]?.access_id as string;
  const invitationState=await db.query("SELECT status,invited_role FROM community_tontine_mf_invitations WHERE id=$1",[invitation]);
  assert.equal(invitationState.rows[0]?.status,"accepted");
  assert.equal(invitationState.rows[0]?.invited_role,"kyc_officer");
  const access=await db.query("SELECT role,granted_by,source_invitation_id FROM community_tontine_mf_access WHERE actor_id=$1",[agent]);
  assert.equal(access.rows[0]?.role,"kyc_officer");
  assert.equal(access.rows[0]?.granted_by,manager);
  assert.equal(access.rows[0]?.source_invitation_id,invitation);
  const consumed=await db.query("SELECT permission,revoked_at FROM identity_permission_grants WHERE id=$1",[acceptGrant]);
  assert.equal(consumed.rows[0]?.permission,"community.tontine.invitation.accept");
  assert.ok(consumed.rows[0]?.revoked_at,"one-time invitation acceptance authority must be revoked");
  const readGrant=await db.query("SELECT g.id,g.permission,g.revoked_at,m.access_id FROM identity_permission_grants g JOIN community_tontine_mf_access_identity_grants m ON m.permission_grant_id=g.id WHERE m.access_id=$1",[accessId]);
  assert.equal(readGrant.rowCount,1,"accepted agent receives one scoped read grant");
  assert.equal(readGrant.rows[0]?.permission,"community.tontine.read");
  assert.equal(readGrant.rows[0]?.revoked_at,null);

  await db.query("RESET ROLE");
  await db.query(`SET LOCAL ROLE "${role}"`);
  await db.query("SELECT set_config('tpay.tenant_id',$1,true)",[tenant]);
  await db.query("SELECT set_config('tpay.organization_id',$1,true)",[org]);
  await db.query("SELECT set_config('tpay.microfinance_id',$1,true)",[partner]);
  await db.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[manager]);
  await db.query("INSERT INTO community_tontine_mf_invitations(id,organization_id,tontine_group_id,microfinance_id,invited_actor_id,invited_role,token_hash,status,invited_by,created_at,expires_at) VALUES($1,$2,$3,$4,$5,'portfolio_manager',$6,'pending',$7,now(),$8)",[cancelInvitation,org,group,partner,randomUUID(),createHash("sha256").update(randomBytes(32)).digest(),manager,later]);
  const cancelled=await db.query("UPDATE community_tontine_mf_invitations SET status='revoked',revoked_at=clock_timestamp() WHERE id=$1 RETURNING id",[cancelInvitation]);
  assert.equal(cancelled.rowCount,1,"branch manager can cancel a pending invitation in its partner scope");
  const managerScope=await db.query("SELECT public.tpay_current_tenant_id() AS tenant_id,public.tpay_current_organization_id() AS organization_id,public.tpay_current_microfinance_actor_id() AS actor_id,public.tpay_is_current_mf_branch_manager($1,$2,$3) AS is_manager",[org,group,partner]);
  assert.equal(managerScope.rows[0]?.tenant_id,tenant);
  assert.equal(managerScope.rows[0]?.organization_id,org);
  assert.equal(managerScope.rows[0]?.actor_id,manager);
  assert.equal(managerScope.rows[0]?.is_manager,true,"the current actor must retain a live branch_manager grant during revocation");
  const revoked=await db.query("SELECT tpay_revoke_community_tontine_mf_staff_access($1,$2,$3,$4,$5) AS revoked",[org,group,partner,accessId,manager]).catch((error:any)=>{throw new Error("REVOKE_FUNCTION_FAILED: "+String(error));});
  assert.equal(revoked.rows[0]?.revoked,true,"branch manager can revoke an active agent access");
  const managerScopeAfter=await db.query("SELECT public.tpay_current_tenant_id() AS tenant_id,public.tpay_current_organization_id() AS organization_id,public.tpay_current_microfinance_actor_id() AS actor_id,public.tpay_is_current_mf_branch_manager($1,$2,$3) AS is_manager",[org,group,partner]);
  assert.equal(managerScopeAfter.rows[0]?.is_manager,true,"branch-manager authority must remain active after revoking the agent");
  const visibleMapping=await db.query("SELECT permission_grant_id,tenant_id,organization_id,tontine_group_id,microfinance_id,actor_id,revoked_at FROM community_tontine_mf_access_identity_grants WHERE access_id=$1 AND organization_id=$2 AND revoked_at IS NULL",[accessId,org]).catch((error:any)=>{throw new Error("MAPPING_SELECT_FAILED: "+String(error));});
  assert.equal(visibleMapping.rowCount,1,"a current branch manager can inspect only active mappings in its own partner scope");
  assert.equal(visibleMapping.rows[0]?.tenant_id,tenant);
  assert.equal(visibleMapping.rows[0]?.organization_id,org);
  assert.equal(visibleMapping.rows[0]?.tontine_group_id,group);
  assert.equal(visibleMapping.rows[0]?.microfinance_id,partner);
  assert.equal(visibleMapping.rows[0]?.actor_id,agent);
  const policies=await db.query("SELECT cmd,qual,with_check FROM pg_policies WHERE schemaname='public' AND tablename='community_tontine_mf_access_identity_grants' AND cmd='UPDATE'");
  assert.equal(policies.rowCount,1);
  const mapping=await db.query("UPDATE community_tontine_mf_access_identity_grants SET revoked_at=clock_timestamp() WHERE access_id=$1 AND organization_id=$2 AND revoked_at IS NULL RETURNING permission_grant_id",[accessId,org]).catch((error:any)=>{throw new Error("MAPPING_UPDATE_FAILED: "+String(error));});
  assert.equal(mapping.rowCount,1,"manager revocation invalidates the linked Identity grant");
  await db.query("UPDATE identity_permission_grants SET revoked_at=clock_timestamp() WHERE id=$1 AND tenant_id=$2 AND organization_id=$3 AND revoked_at IS NULL",[mapping.rows[0]?.permission_grant_id,tenant,org]);
  const stillActive=await db.query("SELECT count(*)::int AS count FROM identity_permission_grants WHERE id=$1 AND revoked_at IS NULL",[mapping.rows[0]?.permission_grant_id]);
  assert.equal(stillActive.rows[0]?.count,0,"revoked partner access cannot retain a read permission");
  await db.query("ROLLBACK");tx=false;
 }finally{
  if(tx)await db.query("ROLLBACK").catch(()=>undefined);
  if(roleCreated){
   await db.query(`DROP OWNED BY "${role}"`).catch(()=>undefined);
   await db.query(`DROP ROLE IF EXISTS "${role}"`).catch(()=>undefined);
  }
  await db.end();
 }
});
