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
  revokeAccess(input:{organizationId:UUID;groupId:UUID;microfinanceId:UUID;accessId:UUID;managerActorId:UUID}):Promise<void>;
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
  async revokeAgentAccess(manager:CommunityTontineMfAccess,input:{organizationId:UUID;groupId:UUID;microfinanceId:UUID;accessId:UUID},actorId:UUID):Promise<void> {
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
  async createPending(input:MfStaffInvitation & {tokenHash:Buffer}):Promise<void> {
    await this.db.transaction(async tx=>{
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
    });
  }
  async accept(input:{organizationId:UUID;microfinanceId:UUID;invitationId:UUID;actorId:UUID;tokenHash:Buffer;consentVersion:string}):Promise<MfStaffInvitation> {
    return this.db.transaction(async tx=>{
      await tx.query("SELECT set_config('tpay.organization_id',$1,true)",[input.organizationId]);
      await tx.query("SELECT set_config('tpay.microfinance_id',$1,true)",[input.microfinanceId]);
      await tx.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[input.actorId]);
      const result=await tx.query(
        "SELECT * FROM tpay_accept_community_tontine_mf_invitation($1,$2,$3,$4,$5,$6)",
        [input.organizationId,input.microfinanceId,input.invitationId,input.actorId,input.tokenHash,input.consentVersion]
      );
      const row=result.rows[0];
      if(!row) throw new Error("COMMUNITY_TONTINE_MF_INVITATION_ACCEPTANCE_FAILED");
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
  async revokePending(input:{organizationId:UUID;microfinanceId:UUID;invitationId:UUID;managerActorId:UUID}):Promise<void> {
    await this.db.transaction(async tx=>{
      await tx.query("SELECT set_config('tpay.organization_id',$1,true)",[input.organizationId]);
      await tx.query("SELECT set_config('tpay.microfinance_id',$1,true)",[input.microfinanceId]);
      await tx.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[input.managerActorId]);
      const result=await tx.query(
        "UPDATE community_tontine_mf_invitations SET status='revoked',revoked_at=now() WHERE id=$1 AND organization_id=$2 AND microfinance_id=$3 AND status='pending' RETURNING id",
        [input.invitationId,input.organizationId,input.microfinanceId]
      );
      if(!result.rows[0]) throw new Error("COMMUNITY_TONTINE_MF_INVITATION_NOT_REVOCABLE");
    });
  }
  async revokeAccess(input:{organizationId:UUID;groupId:UUID;microfinanceId:UUID;accessId:UUID;managerActorId:UUID}):Promise<void> {
    await this.db.transaction(async tx=>{
      await tx.query("SELECT set_config('tpay.organization_id',$1,true)",[input.organizationId]);
      await tx.query("SELECT set_config('tpay.microfinance_id',$1,true)",[input.microfinanceId]);
      await tx.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[input.managerActorId]);
      const result=await tx.query(
        "SELECT tpay_revoke_community_tontine_mf_staff_access($1,$2,$3,$4,$5) AS revoked",
        [input.organizationId,input.groupId,input.microfinanceId,input.accessId,input.managerActorId]
      );
      if(result.rows[0]?.revoked!==true) throw new Error("COMMUNITY_TONTINE_MF_ACCESS_NOT_REVOCABLE");
    });
  }
}
