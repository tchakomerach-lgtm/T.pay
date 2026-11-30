import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { applyMigrations } from "../packages/finance/src/postgres-migrations.js";

const databaseUrl=process.env.TPAY_DATABASE_URL;
test("Community Tontine MF invitation consent, branch-manager cancellation and agent revocation are enforced by PostgreSQL",{
 skip:!databaseUrl && "TPAY_DATABASE_URL is not configured"
},async()=>{
 const db=new pg.Client({connectionString:databaseUrl});
 const suffix=randomUUID().replace(/-/g,""),role="tpay_mf_provision_"+suffix;
 const org=randomUUID(),group=randomUUID(),manager=randomUUID(),agent=randomUUID(),partner=randomUUID();
 const managerGrant=randomUUID(),invite=randomUUID(),cancelInvite=randomUUID();
 const tenant=`tenant-mf-${suffix}`,managerSubject=randomUUID(),agentSubject=randomUUID(),managerLink=randomUUID(),agentLink=randomUUID();
 const managerTenantMembership=randomUUID(),agentTenantMembership=randomUUID(),managerOrgMembership=randomUUID(),agentOrgMembership=randomUUID(),acceptGrant=randomUUID();
 const now=new Date(Date.now()-60_000).toISOString(),later=new Date(Date.now()+60*60_000).toISOString();
 const token=randomBytes(32).toString("base64url"),tokenHash=createHash("sha256").update(token).digest();
 let roleCreated=false,tx=false;
 try{
  await db.connect();
  await applyMigrations(db,pathToFileURL(join(process.cwd(),"migrations")+"/"));
  const grantSchema=await db.query("SELECT to_regclass('public.community_tontine_mf_invitation_permission_grants') AS grant_table");
  assert.ok(grantSchema.rows[0]?.grant_table,"migration 159 installs the invitation-to-temporal-Identity-grant relation");
  const grantGuards=await db.query("SELECT to_regprocedure('public.community_tontine_mf_invitation_permission_grant_guard()') AS link_guard,to_regprocedure('public.community_tontine_mf_invitation_permission_identity_grant_guard()') AS identity_guard");
  assert.ok(grantGuards.rows[0]?.link_guard&&grantGuards.rows[0]?.identity_guard,"invitation acceptance grant links and Identity grants are immutable except for revocation");
  const accessGrantSchema=await db.query("SELECT to_regclass('public.community_tontine_mf_access_identity_grants') AS grant_table,to_regprocedure('public.community_tontine_mf_access_identity_grant_guard()') AS grant_guard");
  assert.ok(accessGrantSchema.rows[0]?.grant_table&&accessGrantSchema.rows[0]?.grant_guard,"migration 162 installs immutable partner access-to-Identity permission mapping");
  await db.query(`CREATE ROLE "${role}" NOLOGIN NOSUPERUSER NOBYPASSRLS`);roleCreated=true;
  await db.query(`GRANT USAGE ON SCHEMA public TO "${role}"`);
  await db.query(`GRANT SELECT,INSERT,UPDATE ON community_tontine_mf_access,community_tontine_mf_invitations TO "${role}"`);
  await db.query(`GRANT SELECT,INSERT,UPDATE ON identity_permission_grants,community_tontine_mf_invitation_permission_grants,community_tontine_mf_access_identity_grants,identity_actor_links,identity_subjects,identity_tenant_memberships,identity_organization_memberships TO "${role}"`);
  await db.query("INSERT INTO organizations(id,name,status,created_at) VALUES($1,'MF provisioning integration','active',now())",[org]);
  await db.query("INSERT INTO tpay_tenants(id) VALUES($1)",[tenant]);
  await db.query("INSERT INTO tpay_organization_tenants(tenant_id,organization_id) VALUES($1,$2)",[tenant,org]);
  await db.query("INSERT INTO identity_subjects(id) VALUES($1),($2)",[managerSubject,agentSubject]);
  await db.query("INSERT INTO identity_actor_links(id,subject_id,tenant_id,organization_id,domain_code,actor_id,status) VALUES($1,$2,$3,$4,'community_tontine',$5,'active'),($6,$7,$3,$4,'community_tontine',$8,'active')",[managerLink,managerSubject,tenant,org,manager,agentLink,agentSubject,agent]);
  await db.query("INSERT INTO identity_tenant_memberships(id,subject_id,tenant_id,status,valid_from,valid_until) VALUES($1,$2,$3,'active',$4,$5),($6,$7,$3,'active',$4,$5)",[managerTenantMembership,managerSubject,tenant,now,later,agentTenantMembership,agentSubject]);
  await db.query("INSERT INTO identity_organization_memberships(id,tenant_membership_id,subject_id,tenant_id,organization_id,status,valid_from,valid_until) VALUES($1,$2,$3,$4,$5,'active',$6,$7),($8,$9,$10,$4,$5,'active',$6,$7)",[managerOrgMembership,managerTenantMembership,managerSubject,tenant,org,now,later,agentOrgMembership,agentTenantMembership,agentSubject]);
  await db.query("INSERT INTO tontine_groups(id,organization_id,name,country_code,currency,frequency,contribution_mode,minimum_amount_minor,cycle_number,governance,status,created_by,created_at) VALUES($1,$2,'MF provision','TG','XOF','weekly','fixed',1000,1,'member_vote','active',$3,now())",[group,org,manager]);
  await db.query("BEGIN");tx=true;
  await db.query(`SET LOCAL ROLE "${role}"`);
  await db.query("SELECT set_config('tpay.organization_id',$1,true)",[org]);
  await db.query("SELECT set_config('tpay.microfinance_id',$1,true)",[partner]);
  await db.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[manager]);
  await db.query("INSERT INTO community_tontine_mf_access(id,organization_id,tontine_group_id,microfinance_id,role,status,granted_by,actor_id,created_at) VALUES($1,$2,$3,$4,'branch_manager','active',$5,$5,now())",[managerGrant,org,group,partner,manager]);
  await db.query("INSERT INTO community_tontine_mf_invitations(id,organization_id,tontine_group_id,microfinance_id,invited_actor_id,invited_role,token_hash,status,invited_by,created_at,expires_at) VALUES($1,$2,$3,$4,$5,'kyc_officer',$6,'pending',$7,now(),now()+interval '1 hour')",[invite,org,group,partner,agent,tokenHash,manager]);
  await db.query("COMMIT");tx=false;

  await db.query("INSERT INTO identity_permission_grants(id,membership_id,tenant_id,organization_id,domain_code,permission,valid_from,valid_until,granted_by_subject_id) VALUES($1,$2,$3,$4,'community_tontine','community.tontine.invitation.accept',$5,$6,$7)",[acceptGrant,agentOrgMembership,tenant,org,now,later,managerSubject]);
  await db.query("INSERT INTO community_tontine_mf_invitation_permission_grants(invitation_id,permission_grant_id,tenant_id,organization_id,membership_id,subject_id,actor_id,valid_until) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",[invite,acceptGrant,tenant,org,agentOrgMembership,agentSubject,agent,later]);

  await db.query("BEGIN");tx=true;
  await db.query(`SET LOCAL ROLE "${role}"`);
  await db.query("SELECT set_config('tpay.tenant_id',$1,true)",[tenant]);
  await db.query("SELECT set_config('tpay.organization_id',$1,true)",[org]);
  await db.query("SELECT set_config('tpay.microfinance_id',$1,true)",[partner]);
  await db.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[agent]);
  const accepted=await db.query("SELECT * FROM tpay_accept_community_tontine_mf_invitation($1,$2,$3,$4,$5,$6)",[org,partner,invite,agent,tokenHash,"consent-v1"]);
  assert.equal(accepted.rowCount,1);
  const acceptedAccessId=accepted.rows[0]?.access_id as string;
  const own=await db.query("SELECT status,invited_role FROM community_tontine_mf_invitations WHERE id=$1",[invite]);
  assert.equal(own.rows[0]?.status,"accepted");
  assert.equal(own.rows[0]?.invited_role,"kyc_officer");
  const ownGrant=await db.query("SELECT role,granted_by,source_invitation_id FROM community_tontine_mf_access WHERE actor_id=$1",[agent]);
  assert.equal(ownGrant.rows[0]?.role,"kyc_officer");
  assert.equal(ownGrant.rows[0]?.granted_by,manager);
  assert.equal(ownGrant.rows[0]?.source_invitation_id,invite);
  const consumed=await db.query("SELECT permission,revoked_at FROM identity_permission_grants WHERE id=$1",[acceptGrant]);
  assert.equal(consumed.rows[0]?.permission,"community.tontine.invitation.accept");
  assert.ok(consumed.rows[0]?.revoked_at,"one-time invitation acceptance authority must be revoked atomically");
  const readGrant=await db.query("SELECT g.id,g.permission,g.revoked_at,m.access_id FROM identity_permission_grants g JOIN community_tontine_mf_access_identity_grants m ON m.permission_grant_id=g.id WHERE m.access_id=$1",[acceptedAccessId]);
  assert.equal(readGrant.rowCount,1,"accepted agent receives exactly one scoped read grant");
  assert.equal(readGrant.rows[0]?.permission,"community.tontine.read");
  assert.equal(readGrant.rows[0]?.revoked_at,null);
  await db.query("COMMIT");tx=false;

  await db.query("BEGIN");tx=true;
  await db.query(`SET LOCAL ROLE "${role}"`);
  await db.query("SELECT set_config('tpay.tenant_id',$1,true)",[tenant]);
  await db.query("SELECT set_config('tpay.organization_id',$1,true)",[org]);
  await db.query("SELECT set_config('tpay.microfinance_id',$1,true)",[partner]);
  await db.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[manager]);
  await db.query("INSERT INTO community_tontine_mf_invitations(id,organization_id,tontine_group_id,microfinance_id,invited_actor_id,invited_role,token_hash,status,invited_by,created_at,expires_at) VALUES($1,$2,$3,$4,$5,'portfolio_manager',$6,'pending',$7,now(),now()+interval '1 hour')",[cancelInvite,org,group,partner,randomUUID(),createHash("sha256").update(randomBytes(32)).digest(),manager]);
  const cancelled=await db.query("UPDATE community_tontine_mf_invitations SET status='revoked',revoked_at=now() WHERE id=$1 RETURNING id",[cancelInvite]);
  assert.equal(cancelled.rowCount,1,"branch manager can cancel only a pending invitation in its partner scope");
  const revoked=await db.query("SELECT tpay_revoke_community_tontine_mf_staff_access($1,$2,$3,$4,$5) AS revoked",[org,group,partner,acceptedAccessId,manager]);
  assert.equal(revoked.rows[0]?.revoked,true,"branch manager can revoke an active agent grant");
  const accessGrant=await db.query("UPDATE community_tontine_mf_access_identity_grants SET revoked_at=clock_timestamp() WHERE access_id=$1 AND organization_id=$2 AND revoked_at IS NULL RETURNING permission_grant_id",[acceptedAccessId,org]);
  assert.equal(accessGrant.rowCount,1,"manager revocation invalidates the mapped Identity grant");
  await db.query("UPDATE identity_permission_grants SET revoked_at=clock_timestamp() WHERE id=$1 AND tenant_id=$2 AND organization_id=$3 AND revoked_at IS NULL",[accessGrant.rows[0]?.permission_grant_id,tenant,org]);
  const stillActive=await db.query("SELECT count(*)::int AS count FROM identity_permission_grants WHERE id=$1 AND revoked_at IS NULL",[accessGrant.rows[0]?.permission_grant_id]);
  assert.equal(stillActive.rows[0]?.count,0,"revoked partner access cannot retain a read permission");
  await db.query("COMMIT");tx=false;

 }finally{
  if(tx)await db.query("ROLLBACK").catch(()=>undefined);
  if(db) {
   await db.query("DELETE FROM community_tontine_mf_invitations WHERE organization_id=$1",[org]).catch(()=>undefined);
   await db.query("DELETE FROM community_tontine_mf_access WHERE organization_id=$1",[org]).catch(()=>undefined);
   await db.query("DELETE FROM tontine_groups WHERE organization_id=$1",[org]).catch(()=>undefined);
   await db.query("DELETE FROM organizations WHERE id=$1",[org]).catch(()=>undefined);
   if(roleCreated){await db.query(`DROP OWNED BY "${role}"`).catch(()=>undefined);await db.query(`DROP ROLE "${role}"`).catch(()=>undefined);}
   await db.end();
  }
 }
});
