import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { UUID } from "../../domain/src/types.js";
import type { CommunityTontineMfAccess, CommunityTontineMfRole } from "./community-tontine-management.js";
import type { CommunityTontineMfAccessRepository } from "./community-tontine-mf-repositories.js";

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
  organizationId: UUID; tontineGroupId: UUID; microfinanceId: UUID;
  invitedActorId: UUID; role: CommunityTontineMfRole; expiresAt: string;
}
export interface MfStaffProvisioningRepository {
  createPending(input: MfStaffInvitation & {tokenHash:Buffer}): Promise<void>;
  accept(input:{organizationId:UUID;microfinanceId:UUID;invitationId:UUID;actorId:UUID;tokenHash:Buffer;consentVersion:string}):Promise<MfStaffInvitation>;
  revokePending(input:{organizationId:UUID;microfinanceId:UUID;invitationId:UUID;managerActorId:UUID}):Promise<void>;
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
    const invitation:MfStaffInvitation={id:crypto.randomUUID() as UUID,...input,invitedBy:actorId,status:"pending"};
    await this.invitations.createPending({...invitation,tokenHash:sha256(token)});
    return {invitation,token};
  }
  async accept(input:{organizationId:UUID;microfinanceId:UUID;invitationId:UUID;actorId:UUID;token:string;consentVersion:string}):Promise<MfStaffInvitation> {
    if(!TOKEN_PATTERN.test(input.token)) throw new Error("COMMUNITY_TONTINE_MF_INVITATION_TOKEN_INVALID");
    if(!input.actorId?.trim()) throw new Error("COMMUNITY_TONTINE_MF_ACTOR_REQUIRED");
    if(!/^[A-Za-z0-9._-]{1,64}$/.test(input.consentVersion)) throw new Error("COMMUNITY_TONTINE_MF_CONSENT_VERSION_REQUIRED");
    return this.invitations.accept({...input,tokenHash:sha256(input.token)});
  }
  async revoke(manager:CommunityTontineMfAccess,input:{organizationId:UUID;microfinanceId:UUID;invitationId:UUID},actorId:UUID):Promise<void> {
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
