import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PostgresCommunityTontineMfProvisioningRepository } from "../packages/microfinance/src/community-tontine-mf-provisioning.js";

const uid=()=>randomUUID() as any;
const scope={tenantId:"tenant-mf-identity-test",organizationId:uid(),tontineGroupId:uid(),microfinanceId:uid(),invitedActorId:uid(),invitedBy:uid()};
const membershipId=uid(),invitedSubjectId=uid(),inviterSubjectId=uid(),grantId=uid(),invitationId=uid();
const validFrom=new Date(Date.now()-60_000).toISOString(),validUntil=new Date(Date.now()+60*60_000).toISOString();
function executor(){
 const calls:{sql:string;values?:unknown[]}[]=[];
 const tx:any={async query(sql:string,values?:unknown[]){
  calls.push({sql,...(values===undefined?{}:{values})});
  if(sql.includes("SELECT id FROM community_tontine_mf_access"))return {rows:[{id:uid()}],rowCount:1};
  if(sql.includes("tpay_revoke_community_tontine_mf_staff_access"))return {rows:[{revoked:true}],rowCount:1};
  if(sql.includes("UPDATE community_tontine_mf_access_identity_grants"))return {rows:[{permission_grant_id:grantId,subject_id:invitedSubjectId,tenant_id:scope.tenantId}],rowCount:1};
  if(sql.includes("UPDATE identity_permission_grants"))return {rows:[{id:grantId}],rowCount:1};
  if(sql.includes("SELECT invited_membership.id AS membership_id"))return {rows:[{membership_id:membershipId,invited_subject_id:invitedSubjectId,invited_actor_id:scope.invitedActorId,inviter_subject_id:inviterSubjectId,inviter_actor_id:scope.invitedBy,valid_from:validFrom,valid_until:validUntil}],rowCount:1};
  if(sql.includes("UPDATE community_tontine_mf_invitation_permission_grants"))return {rows:[{permission_grant_id:grantId,subject_id:invitedSubjectId}],rowCount:1};
  if(sql.includes("SELECT actor_id FROM identity_actor_links"))return {rows:[{actor_id:scope.invitedBy}],rowCount:1};
  if(sql.includes("SELECT * FROM tpay_accept_community_tontine_mf_invitation"))return {rows:[{invitation_id:invitationId,access_id:uid(),granted_role:"kyc_officer"}],rowCount:1};
  if(sql.includes("SELECT id,organization_id,tontine_group_id,microfinance_id,invited_actor_id"))return {rows:[{id:invitationId,organization_id:scope.organizationId,tontine_group_id:scope.tontineGroupId,microfinance_id:scope.microfinanceId,invited_actor_id:scope.invitedActorId,invited_role:"kyc_officer",invited_by:scope.invitedBy,status:"accepted",expires_at:validUntil}],rowCount:1};
  if(sql.includes("UPDATE community_tontine_mf_invitations"))return {rows:[{id:invitationId}],rowCount:1};
  return {rows:[],rowCount:1};
 }};
 return {calls,db:{transaction:async(work:(client:any)=>Promise<any>)=>work(tx)} as any};
}
test("creating a staff invitation inserts a time-bounded Identity Core acceptance grant and immutable audit",async()=>{
 const {calls,db}=executor();const repository=new PostgresCommunityTontineMfProvisioningRepository(db);
 await repository.createPending({id:invitationId,...scope,role:"kyc_officer" as any,status:"pending",expiresAt:validUntil,tokenHash:Buffer.alloc(32),tenantId:scope.tenantId});
 const grant=calls.find(call=>call.sql.includes("INSERT INTO identity_permission_grants"));
 assert.ok(grant);
 assert.ok(grant?.sql.includes("'community_tontine'"));
 assert.ok(grant?.sql.includes("'community.tontine.invitation.accept'"));
 assert.equal(grant?.values?.[4],validFrom);
 assert.equal(grant?.values?.[5],validUntil);
 assert.equal(grant?.values?.[6],inviterSubjectId);
 assert.ok(calls.some(call=>call.sql.includes("INSERT INTO community_tontine_mf_invitation_permission_grants")));
 assert.ok(calls.some(call=>call.sql.includes("'permission_granted'")));
 assert.ok(calls.some(call=>call.sql.includes("set_config('tpay.tenant_id'")));
});
test("accepting an invitation revokes its temporary Identity Core grant in the same transaction",async()=>{
 const {calls,db}=executor();const repository=new PostgresCommunityTontineMfProvisioningRepository(db);
 const result=await repository.accept({tenantId:scope.tenantId,organizationId:scope.organizationId,microfinanceId:scope.microfinanceId,invitationId,actorId:scope.invitedActorId,tokenHash:Buffer.alloc(32),consentVersion:"consent-v1"});
 assert.equal(result.status,"accepted");
 assert.ok(calls.some(call=>call.sql.includes("UPDATE identity_permission_grants SET revoked_at=clock_timestamp()")));
 assert.ok(calls.some(call=>call.sql.includes("'permission_revoked'")));
});
test("manager cancellation revokes the temporary Identity Core grant and records audit",async()=>{
 const {calls,db}=executor();const repository=new PostgresCommunityTontineMfProvisioningRepository(db);
 await repository.revokePending({tenantId:scope.tenantId,organizationId:scope.organizationId,microfinanceId:scope.microfinanceId,invitationId,managerActorId:scope.invitedBy});
 assert.ok(calls.some(call=>call.sql.includes("UPDATE identity_permission_grants SET revoked_at=clock_timestamp()")));
 assert.ok(calls.some(call=>call.sql.includes("'permission_revoked'")));
});

test("agent access revocation sets tenant scope and revokes the mapped Identity permission",async()=>{
 const {calls,db}=executor();const repository=new PostgresCommunityTontineMfProvisioningRepository(db);
 await repository.revokeAccess({tenantId:scope.tenantId,organizationId:scope.organizationId,groupId:scope.tontineGroupId,microfinanceId:scope.microfinanceId,accessId:uid(),managerActorId:scope.invitedBy});
 assert.ok(calls.some(call=>call.sql.includes("set_config('tpay.tenant_id'")&&call.values?.[0]===scope.tenantId));
 assert.ok(calls.some(call=>call.sql.includes("UPDATE community_tontine_mf_access_identity_grants")));
 assert.ok(calls.some(call=>call.sql.includes("UPDATE identity_permission_grants SET revoked_at=clock_timestamp()")));
 assert.ok(calls.some(call=>call.sql.includes("'permission_revoked'")));
});
