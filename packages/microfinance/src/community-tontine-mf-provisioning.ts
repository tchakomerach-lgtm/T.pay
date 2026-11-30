import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { UUID } from "../../domain/src/types.js";
import type { CommunityTontineMfAccess, CommunityTontineMfRole } from "./community-tontine-management.js";
import type { CommunityTontineMfAccessRepository } from "./community-tontine-mf-repositories.js";
import type { TontineSqlExecutor } from "./tontine-repositories.js";

const INVITABLE_ROLES: readonly CommunityTontineMfRole[] = [
  "portfolio_manager","kyc_officer","collection_supervisor","settlement_officer",
  "settlement_supervisor","reconciliation_officer","risk_officer"
];
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{40,128}$/;
const sha256 = (value:string) => createHash("sha256").update(value,"utf8").digest();

export interface MfStaffInvitation {
  id: UUID; organizationId: UUID; tontineGroupId: UUID; microfinanceId: UUID;
  invitedActorId: UUID; role: CommunityTontineMfRole; invitedBy: UUID;
  status: "pending"|"accepted"|"revoked"|"expired"; expiresAt: string;
}
export interface CreateMfStaffInvitation {
  tenantId: string;
  organizationId: UUID; tontineGroupId: UUID; microfinanceId: UUID;
  invitedActorId: UUID; role: CommunityTontineMfRole; expiresAt: string;
}
export interface MfStaffProvisioningRepository {
  createPending(input: MfStaffInvitation & {tokenHash:Buffer;tenantId:string}): Promise<void>;
  accept(input:{tenantId:string;organizationId:UUID;microfinanceId:UUID;invitationId:UUID;actorId:UUID;tokenHash:Buffer;consentVersion:string}):Promise<MfStaffInvitation>;
  revokePending(input:{tenantId:string;organizationId:UUID;microfinanceId:UUID;invitationId:UUID;managerActorId:UUID}):Promise<void>;
  revokeAccess(input:{tenantId:string;organizationId:UUID;groupId:UUID;microfinanceId:UUID;accessId:UUID;managerActorId:UUID}):Promise<void>;
}
export class CommunityTontineMfStaffProvisioningService {
  constructor(
    private readonly access: CommunityTontineMfAccessRepository,
    private readonly invitations: MfStaffProvisioningRepository,
    private readonly now:()=>Date = ()=>new Date()
  ) {}
  async invite(manager:CommunityTontineMfAccess,input:CreateMfStaffInvitation,actorId:UUID):Promise<{invitation:MfStaffInvitation;token:string}> {
    if(!actorId?.trim() || manager.actorId!==actorId) throw new Error("COMMUNITY_TONTINE_MF_ACTOR_MISMATCH");
    if(manager.role!=="branch_manager" || manager.status!=="active") throw new Error("COMMUNITY_TONTINE_MF_BRANCH_MANAGER_REQUIRED");
    if(manager.organizationId!==input.organizationId || manager.tontineGroupId!==input.tontineGroupId || manager.microfinanceId!==input.microfinanceId) throw new Error("COMMUNITY_TONTINE_MF_SCOPE_DENIED");
    const persisted=await this.access.getActive(input.organizationId,input.tontineGroupId,input.microfinanceId,"branch_manager",actorId);
    if(!persisted || persisted.id!==manager.id || persisted.actorId!==actorId) throw new Error("COMMUNITY_TONTINE_MF_BRANCH_MANAGER_REQUIRED");
    if(input.invitedActorId===actorId) throw new Error("COMMUNITY_TONTINE_MF_SELF_INVITE_FORBIDDEN");
    if(!INVITABLE_ROLES.includes(input.role)) throw new Error("COMMUNITY_TONTINE_MF_ROLE_NOT_INVITABLE");
    const expiry=Date.parse(input.expiresAt), now=this.now().getTime();
    if(!Number.isFinite(expiry)||expiry<=now||expiry>now+7*24*60*60*1000) throw new Error("COMMUNITY_TONTINE_MF_INVITATION_EXPIRY_INVALID");
    const token=randomBytes(32).toString("base64url");
    const invitation:MfStaffInvitation={id:randomUUID() as UUID,organizationId:input.organizationId,tontineGroupId:input.tontineGroupId,microfinanceId:input.microfinanceId,invitedActorId:input.invitedActorId,role:input.role,expiresAt:input.expiresAt,invitedBy:actorId,status:"pending"};
    await this.invitations.createPending({...invitation,tokenHash:sha256(token),tenantId:input.tenantId});
    return {invitation,token};
  }
  async accept(input:{tenantId:string;organizationId:UUID;microfinanceId:UUID;invitationId:UUID;actorId:UUID;token:string;consentVersion:string}):Promise<MfStaffInvitation> {
    if(!TOKEN_PATTERN.test(input.token)) throw new Error("COMMUNITY_TONTINE_MF_INVITATION_TOKEN_INVALID");
    if(!input.actorId?.trim()) throw new Error("COMMUNITY_TONTINE_MF_ACTOR_REQUIRED");
    if(!/^[A-Za-z0-9._-]{1,64}$/.test(input.consentVersion)) throw new Error("COMMUNITY_TONTINE_MF_CONSENT_VERSION_REQUIRED");
    return this.invitations.accept({...input,tokenHash:sha256(input.token)});
  }
  async revokeAgentAccess(manager:CommunityTontineMfAccess,input:{tenantId:string;organizationId:UUID;groupId:UUID;microfinanceId:UUID;accessId:UUID},actorId:UUID):Promise<void> {
    if(manager.role!=="branch_manager" || manager.status!=="active" || manager.actorId!==actorId ||
      manager.organizationId!==input.organizationId || manager.tontineGroupId!==input.groupId || manager.microfinanceId!==input.microfinanceId) throw new Error("COMMUNITY_TONTINE_MF_BRANCH_MANAGER_REQUIRED");
    const persisted=await this.access.getActive(input.organizationId,input.groupId,input.microfinanceId,"branch_manager",actorId);
    if(!persisted || persisted.id!==manager.id) throw new Error("COMMUNITY_TONTINE_MF_BRANCH_MANAGER_REQUIRED");
    await this.invitations.revokeAccess({...input,managerActorId:actorId});
  }
  async revoke(manager:CommunityTontineMfAccess,input:{tenantId:string;organizationId:UUID;microfinanceId:UUID;invitationId:UUID},actorId:UUID):Promise<void> {
    if(manager.role!=="branch_manager" || manager.status!=="active" || manager.actorId!==actorId ||
      manager.organizationId!==input.organizationId || manager.microfinanceId!==input.microfinanceId) throw new Error("COMMUNITY_TONTINE_MF_BRANCH_MANAGER_REQUIRED");
    const persisted=await this.access.getActive(input.organizationId,manager.tontineGroupId,input.microfinanceId,"branch_manager",actorId);
    if(!persisted || persisted.id!==manager.id) throw new Error("COMMUNITY_TONTINE_MF_BRANCH_MANAGER_REQUIRED");
    await this.invitations.revokePending({...input,managerActorId:actorId});
  }
}
export function constantTimeTokenDigestMatches(candidate:string,stored:Buffer):boolean {
  if(!TOKEN_PATTERN.test(candidate)) return false;
  const digest=sha256(candidate);
  return digest.length===stored.length && timingSafeEqual(digest,stored);
}

export class PostgresCommunityTontineMfProvisioningRepository implements MfStaffProvisioningRepository {
  constructor(private readonly db:TontineSqlExecutor) {}
  private async revokeInvitationPermission(tx:TontineSqlExecutor,tenantId:string,organizationId:UUID,invitationId:UUID,actorId:UUID,reason:string):Promise<void>{
    const revoked=await tx.query("UPDATE community_tontine_mf_invitation_permission_grants SET revoked_at=clock_timestamp() WHERE invitation_id=$1 AND tenant_id=$2 AND organization_id=$3 AND revoked_at IS NULL RETURNING permission_grant_id,subject_id",[invitationId,tenantId,organizationId]);
    const grant=revoked.rows[0];
    if(!grant)return;
    await tx.query("UPDATE identity_permission_grants SET revoked_at=clock_timestamp() WHERE id=$1 AND tenant_id=$2 AND organization_id=$3 AND revoked_at IS NULL",[grant.permission_grant_id,tenantId,organizationId]);
    const actor=await tx.query("SELECT actor_id FROM identity_actor_links WHERE subject_id=$1 AND tenant_id=$2 AND organization_id=$3 AND domain_code='community_tontine' AND status='active' LIMIT 1",[actorId,tenantId,organizationId]);
    const auditActorId=actor.rows[0]?.actor_id;
    if(!auditActorId)throw new Error("COMMUNITY_TONTINE_MF_IDENTITY_AUDIT_ACTOR_REQUIRED");
    await tx.query("INSERT INTO identity_audit(tenant_id,organization_id,subject_id,actor_id,action,reason_code,correlation_id,occurred_at) VALUES($1,$2,$3,$4,'permission_revoked',$5,$6,clock_timestamp())",[tenantId,organizationId,grant.subject_id,auditActorId,reason,invitationId]);
  }
  async createPending(input:MfStaffInvitation & {tokenHash:Buffer;tenantId:string}):Promise<void> {
    await this.db.transaction(async tx=>{
      await tx.query("SELECT set_config('tpay.tenant_id',$1,true)",[input.tenantId]);
      await tx.query("SELECT set_config('tpay.tenant_id',$1,true)",[input.tenantId]);
      await tx.query("SELECT set_config('tpay.organization_id',$1,true)",[input.organizationId]);
      await tx.query("SELECT set_config('tpay.microfinance_id',$1,true)",[input.microfinanceId]);
      await tx.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[input.invitedBy]);
      const manager=await tx.query(
        "SELECT id FROM community_tontine_mf_access WHERE organization_id=$1 AND tontine_group_id=$2 AND microfinance_id=$3 AND actor_id=$4 AND role='branch_manager' AND status='active' AND (expires_at IS NULL OR expires_at>now()) FOR SHARE",
        [input.organizationId,input.tontineGroupId,input.microfinanceId,input.invitedBy]
      );
      if(!manager.rows[0]) throw new Error("COMMUNITY_TONTINE_MF_BRANCH_MANAGER_REQUIRED");
      await tx.query(
        `INSERT INTO community_tontine_mf_invitations
         (id,organization_id,tontine_group_id,microfinance_id,invited_actor_id,invited_role,token_hash,status,invited_by,created_at,expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',$8,now(),$9::timestamptz)`,
        [input.id,input.organizationId,input.tontineGroupId,input.microfinanceId,input.invitedActorId,input.role,input.tokenHash,input.invitedBy,input.expiresAt]
      );
      const identity=await tx.query("SELECT invited_membership.id AS membership_id,invited_link.subject_id AS invited_subject_id,invited_link.actor_id AS invited_actor_id,inviter_link.subject_id AS inviter_subject_id,inviter_link.actor_id AS inviter_actor_id,GREATEST(invited_membership.valid_from,invited_tenant_membership.valid_from) AS valid_from,LEAST(COALESCE(invited_membership.valid_until,'infinity'::timestamptz),COALESCE(invited_tenant_membership.valid_until,'infinity'::timestamptz),$5::timestamptz) AS valid_until FROM identity_actor_links invited_link JOIN identity_organization_memberships invited_membership ON invited_membership.subject_id=invited_link.subject_id AND invited_membership.tenant_id=invited_link.tenant_id AND invited_membership.organization_id=invited_link.organization_id JOIN identity_tenant_memberships invited_tenant_membership ON invited_tenant_membership.id=invited_membership.tenant_membership_id AND invited_tenant_membership.subject_id=invited_membership.subject_id AND invited_tenant_membership.tenant_id=invited_membership.tenant_id JOIN identity_actor_links inviter_link ON inviter_link.subject_id=$4 AND inviter_link.tenant_id=invited_link.tenant_id AND inviter_link.organization_id=invited_link.organization_id AND inviter_link.domain_code='community_tontine' AND inviter_link.status='active' WHERE invited_link.subject_id=$3 AND invited_link.tenant_id=$1 AND invited_link.organization_id=$2 AND invited_link.domain_code='community_tontine' AND invited_link.status='active' AND invited_membership.status='active' AND invited_membership.revoked_at IS NULL AND invited_membership.valid_from<=clock_timestamp() AND (invited_membership.valid_until IS NULL OR invited_membership.valid_until>clock_timestamp()) AND invited_tenant_membership.status='active' AND invited_tenant_membership.revoked_at IS NULL AND invited_tenant_membership.valid_from<=clock_timestamp() AND (invited_tenant_membership.valid_until IS NULL OR invited_tenant_membership.valid_until>clock_timestamp()) FOR SHARE OF invited_link,invited_membership,invited_tenant_membership,inviter_link",
        [input.tenantId,input.organizationId,input.invitedActorId,input.invitedBy,input.expiresAt]
      );
      const identityRow=identity.rows[0];
      if(!identityRow)throw new Error("COMMUNITY_TONTINE_MF_INVITEE_IDENTITY_MEMBERSHIP_REQUIRED");
      const validFrom=new Date(String(identityRow.valid_from));
      const validUntil=new Date(String(identityRow.valid_until));
      if(!Number.isFinite(validFrom.getTime())||!Number.isFinite(validUntil.getTime())||validUntil<=validFrom||validUntil<=new Date())throw new Error("COMMUNITY_TONTINE_MF_INVITATION_GRANT_WINDOW_INVALID");
      const permissionGrantId=randomUUID();
      await tx.query("INSERT INTO identity_permission_grants(id,membership_id,tenant_id,organization_id,domain_code,permission,valid_from,valid_until,granted_by_subject_id) VALUES($1,$2,$3,$4,'community_tontine','community.tontine.invitation.accept',$5::timestamptz,$6::timestamptz,$7)",[permissionGrantId,identityRow.membership_id,input.tenantId,input.organizationId,validFrom.toISOString(),validUntil.toISOString(),identityRow.inviter_subject_id]);
      await tx.query("INSERT INTO community_tontine_mf_invitation_permission_grants(invitation_id,permission_grant_id,tenant_id,organization_id,membership_id,subject_id,actor_id,valid_until) VALUES($1,$2,$3,$4,$5,$6,$7,$8::timestamptz)",[input.id,permissionGrantId,input.tenantId,input.organizationId,identityRow.membership_id,identityRow.invited_subject_id,identityRow.invited_actor_id,validUntil.toISOString()]);
      await tx.query("INSERT INTO identity_audit(tenant_id,organization_id,subject_id,actor_id,action,reason_code,correlation_id,occurred_at) VALUES($1,$2,$3,$4,'permission_granted','community_tontine_mf_invitation_acceptance_grant',$5,clock_timestamp())",[input.tenantId,input.organizationId,identityRow.invited_subject_id,identityRow.inviter_actor_id,input.id]);
    });
  }
  async accept(input:{tenantId:string;organizationId:UUID;microfinanceId:UUID;invitationId:UUID;actorId:UUID;tokenHash:Buffer;consentVersion:string}):Promise<MfStaffInvitation> {
    return this.db.transaction(async tx=>{
      await tx.query("SELECT set_config('tpay.tenant_id',$1,true)",[input.tenantId]);
      await tx.query("SELECT set_config('tpay.organization_id',$1,true)",[input.organizationId]);
      await tx.query("SELECT set_config('tpay.microfinance_id',$1,true)",[input.microfinanceId]);
      await tx.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[input.actorId]);
      const result=await tx.query(
        "SELECT * FROM tpay_accept_community_tontine_mf_invitation($1,$2,$3,$4,$5,$6)",
        [input.organizationId,input.microfinanceId,input.invitationId,input.actorId,input.tokenHash,input.consentVersion]
      );
      const row=result.rows[0];
      if(!row) throw new Error("COMMUNITY_TONTINE_MF_INVITATION_ACCEPTANCE_FAILED");
      await this.revokeInvitationPermission(tx,input.tenantId,input.organizationId,input.invitationId,input.actorId,"community_tontine_mf_invitation_accepted");
      const invitation=await tx.query(
        "SELECT id,organization_id,tontine_group_id,microfinance_id,invited_actor_id,invited_role,invited_by,status,expires_at FROM community_tontine_mf_invitations WHERE id=$1",
        [input.invitationId]
      );
      const saved=invitation.rows[0];
      if(!saved) throw new Error("COMMUNITY_TONTINE_MF_INVITATION_ACCEPTANCE_FAILED");
      return {id:saved.id as UUID,organizationId:saved.organization_id as UUID,tontineGroupId:saved.tontine_group_id as UUID,
        microfinanceId:saved.microfinance_id as UUID,invitedActorId:saved.invited_actor_id as UUID,
        role:saved.invited_role as CommunityTontineMfRole,invitedBy:saved.invited_by as UUID,
        status:saved.status as MfStaffInvitation["status"],expiresAt:new Date(String(saved.expires_at)).toISOString()};
    });
  }
  async revokePending(input:{tenantId:string;organizationId:UUID;microfinanceId:UUID;invitationId:UUID;managerActorId:UUID}):Promise<void> {
    await this.db.transaction(async tx=>{
      await tx.query("SELECT set_config('tpay.tenant_id',$1,true)",[input.tenantId]);
      await tx.query("SELECT set_config('tpay.organization_id',$1,true)",[input.organizationId]);
      await tx.query("SELECT set_config('tpay.microfinance_id',$1,true)",[input.microfinanceId]);
      await tx.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[input.managerActorId]);
      const result=await tx.query(
        "UPDATE community_tontine_mf_invitations SET status='revoked',revoked_at=now() WHERE id=$1 AND organization_id=$2 AND microfinance_id=$3 AND status='pending' RETURNING id",
        [input.invitationId,input.organizationId,input.microfinanceId]
      );
      if(!result.rows[0]) throw new Error("COMMUNITY_TONTINE_MF_INVITATION_NOT_REVOCABLE");
      await this.revokeInvitationPermission(tx,input.tenantId,input.organizationId,input.invitationId,input.managerActorId,"community_tontine_mf_invitation_revoked");
    });
  }
  async revokeAccess(input:{tenantId:string;organizationId:UUID;groupId:UUID;microfinanceId:UUID;accessId:UUID;managerActorId:UUID}):Promise<void> {
    await this.db.transaction(async tx=>{
      await tx.query("SELECT set_config('tpay.tenant_id',$1,true)",[input.tenantId]);
      await tx.query("SELECT set_config('tpay.organization_id',$1,true)",[input.organizationId]);
      await tx.query("SELECT set_config('tpay.microfinance_id',$1,true)",[input.microfinanceId]);
      await tx.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[input.managerActorId]);
      const result=await tx.query(
        "SELECT tpay_revoke_community_tontine_mf_staff_access($1,$2,$3,$4,$5) AS revoked",
        [input.organizationId,input.groupId,input.microfinanceId,input.accessId,input.managerActorId]
      );
      if(result.rows[0]?.revoked!==true) throw new Error("COMMUNITY_TONTINE_MF_ACCESS_NOT_REVOCABLE");
      const grants=await tx.query(
        "UPDATE community_tontine_mf_access_identity_grants SET revoked_at=clock_timestamp() WHERE access_id=$1 AND organization_id=$2 AND revoked_at IS NULL RETURNING permission_grant_id,subject_id,tenant_id",
        [input.accessId,input.organizationId]
      );
      if(grants.rows.length){
        const firstGrant=grants.rows[0];
        if(!firstGrant)throw new Error("COMMUNITY_TONTINE_MF_IDENTITY_GRANT_MISSING");
        const tenantId=String(firstGrant.tenant_id);
        await tx.query("SELECT set_config('tpay.tenant_id',$1,true)",[tenantId]);
        const actor=await tx.query("SELECT actor_id FROM identity_actor_links WHERE actor_id=$1 AND tenant_id=$2 AND organization_id=$3 AND domain_code='community_tontine' AND status='active' LIMIT 1",[input.managerActorId,tenantId,input.organizationId]);
        const auditActorId=actor.rows[0]?.actor_id;
        if(!auditActorId)throw new Error("COMMUNITY_TONTINE_MF_IDENTITY_AUDIT_ACTOR_REQUIRED");
        const grantIds=grants.rows.map((row:any)=>row.permission_grant_id);
        await tx.query("UPDATE identity_permission_grants SET revoked_at=clock_timestamp() WHERE id=ANY($1::uuid[]) AND tenant_id=$2 AND organization_id=$3 AND revoked_at IS NULL",[grantIds,tenantId,input.organizationId]);
        for(const grant of grants.rows){
          await tx.query("INSERT INTO identity_audit(tenant_id,organization_id,subject_id,actor_id,action,reason_code,correlation_id,occurred_at) VALUES($1,$2,$3,$4,'permission_revoked','community_tontine_mf_agent_access_revoked',$5,clock_timestamp())",[tenantId,input.organizationId,grant.subject_id,auditActorId,input.accessId]);
        }
      }
    });
  }
}
