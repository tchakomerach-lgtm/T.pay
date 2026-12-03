import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { CommunityTontineMfStaffProvisioningService } from "../packages/microfinance/src/community-tontine-mf-provisioning.js";

const uid=()=>randomUUID() as any;
const org=uid(),group=uid(),partner=uid(),managerId=uid(),agentId=uid(),tenantId="tenant-community-mf-test";
const manager:any={id:uid(),organizationId:org,tontineGroupId:group,microfinanceId:partner,actorId:managerId,role:"branch_manager",status:"active",grantedBy:managerId,createdAt:new Date().toISOString()};
function fixture(kycValid=true){
 const persisted:any[]=[];
 const access:any={getActive:async(_o:string,_g:string,_p:string,role:string,actor:string)=>role==="branch_manager"&&actor===managerId?manager:null,isKycValid:async()=>kycValid};
 const invitations:any={
  createPending:async(row:any)=>{persisted.push(row);},
  accept:async(input:any)=>({id:input.invitationId,organizationId:input.organizationId,tontineGroupId:group,microfinanceId:input.microfinanceId,invitedActorId:input.actorId,role:"portfolio_manager",invitedBy:managerId,status:"accepted",expiresAt:new Date(Date.now()+60000).toISOString(),consentVersion:input.consentVersion}),
  revokePending:async(input:any)=>{persisted.push({revoked:input.invitationId,by:input.managerActorId});},
  revokeAccess:async(input:any)=>{persisted.push({accessRevoked:input.accessId,by:input.managerActorId});}
 };
 return {service:new CommunityTontineMfStaffProvisioningService(access,invitations),persisted};
}
test("branch manager creates a hashed, short-lived invitation for a distinct actor",async()=>{
 const {service,persisted}=fixture();
 const expiresAt=new Date(Date.now()+60*60*1000).toISOString();
 const result=await service.invite(manager,{tenantId,organizationId:org,tontineGroupId:group,microfinanceId:partner,invitedActorId:agentId,role:"kyc_officer",expiresAt},managerId);
 assert.equal(result.invitation.status,"pending");
 assert.equal(result.invitation.invitedBy,managerId);
 assert.notEqual(persisted[0].tokenHash.toString("hex"),result.token);
 assert.equal(result.token.length>=40,true);
});
test("expired partner KYC blocks creation of new staff invitations",async()=>{
 const {service,persisted}=fixture(false);
 const expiresAt=new Date(Date.now()+60*60*1000).toISOString();
 await assert.rejects(()=>service.invite(manager,{tenantId,organizationId:org,tontineGroupId:group,microfinanceId:partner,invitedActorId:agentId,role:"kyc_officer",expiresAt},managerId),/KYC_NOT_CURRENT/);
 assert.equal(persisted.length,0,"no invitation or permission grant is created when KYC is invalid");
});
test("provisioning rejects a non-manager, self-invitation, privileged manager delegation and excessive expiry",async()=>{
 const {service}=fixture();
 const input:any={tenantId,organizationId:org,tontineGroupId:group,microfinanceId:partner,invitedActorId:agentId,role:"portfolio_manager",expiresAt:new Date(Date.now()+3600000).toISOString()};
 await assert.rejects(()=>service.invite({...manager,role:"portfolio_manager"},input,managerId),/BRANCH_MANAGER_REQUIRED/);
 await assert.rejects(()=>service.invite(manager,{...input,invitedActorId:managerId},managerId),/SELF_INVITE_FORBIDDEN/);
 await assert.rejects(()=>service.invite(manager,{...input,role:"branch_manager"},managerId),/ROLE_NOT_INVITABLE/);
 await assert.rejects(()=>service.invite(manager,{...input,expiresAt:new Date(Date.now()+8*86400000).toISOString()},managerId),/EXPIRY_INVALID/);
});
test("acceptance requires a valid token shape and explicit consent version",async()=>{
 const {service}=fixture();
 await assert.rejects(()=>service.accept({tenantId,organizationId:org,microfinanceId:partner,invitationId:uid(),actorId:agentId,token:"bad",consentVersion:"v1"}),/TOKEN_INVALID/);
 await assert.rejects(()=>service.accept({tenantId,organizationId:org,microfinanceId:partner,invitationId:uid(),actorId:agentId,token:"A".repeat(43),consentVersion:""}),/CONSENT_VERSION_REQUIRED/);
});
test("invitation cancellation requires the persisted branch manager grant",async()=>{
 const {service,persisted}=fixture();
 await assert.rejects(()=>service.revoke({...manager,role:"portfolio_manager"},{tenantId,organizationId:org,microfinanceId:partner,invitationId:uid()},managerId),/BRANCH_MANAGER_REQUIRED/);
 await service.revoke(manager,{tenantId,organizationId:org,microfinanceId:partner,invitationId:uid()},managerId);
 assert.equal(persisted[0].by,managerId);
});

test("branch manager revokes an active agent grant only inside the same partner and group",async()=>{
 const {service,persisted}=fixture();
 const accessId=uid();
 await service.revokeAgentAccess(manager,{organizationId:org,groupId:group,microfinanceId:partner,accessId},managerId);
 assert.equal(persisted[0].accessRevoked,accessId);
 await assert.rejects(()=>service.revokeAgentAccess({...manager,role:"portfolio_manager"},{organizationId:org,groupId:group,microfinanceId:partner,accessId},managerId),/BRANCH_MANAGER_REQUIRED/);
 await assert.rejects(()=>service.revokeAgentAccess(manager,{organizationId:org,groupId:uid(),microfinanceId:partner,accessId},managerId),/BRANCH_MANAGER_REQUIRED/);
});
