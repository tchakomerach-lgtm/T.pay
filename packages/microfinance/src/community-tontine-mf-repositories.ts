import type { UUID } from "../../domain/src/types.js";
import type { CommunityTontineMfAccess, CommunityTontineMfReconciliationItem } from "./community-tontine-management.js";
import type { TontineSqlExecutor } from "./tontine-repositories.js";

export interface CommunityTontineMfAccessRepository {
  getActive(organizationId: UUID, tontineGroupId: UUID, microfinanceId: UUID, role: CommunityTontineMfAccess["role"], actorId: UUID): Promise<CommunityTontineMfAccess | null>;
  isKycValid?(organizationId: UUID, tontineGroupId: UUID, microfinanceId: UUID, actorId: UUID): Promise<boolean>;
  save(access: CommunityTontineMfAccess): Promise<void>;
  revoke(organizationId: UUID, accessId: UUID, microfinanceId: UUID, actorId: UUID): Promise<void>;
}
export interface CommunityTontineMfReconciliationRepository {
  listOpen(organizationId: UUID, tontineGroupId: UUID, microfinanceId: UUID): Promise<CommunityTontineMfReconciliationItem[]>;
  save(organizationId: UUID, item: CommunityTontineMfReconciliationItem): Promise<void>;
}
function accessFromRow(row: Record<string, unknown>): CommunityTontineMfAccess {
  const access: CommunityTontineMfAccess = {
    id: row.id as UUID, organizationId: row.organization_id as UUID, tontineGroupId: row.tontine_group_id as UUID,
    microfinanceId: row.microfinance_id as UUID, ...(row.actor_id != null ? { actorId: row.actor_id as UUID } : {}), role: row.role as CommunityTontineMfAccess["role"],
    status: row.status as CommunityTontineMfAccess["status"], grantedBy: row.granted_by as UUID,
    createdAt: new Date(String(row.created_at)).toISOString()
  };
  if (row.expires_at != null) access.expiresAt = new Date(String(row.expires_at)).toISOString();
  return access;
}
function reconciliationFromRow(row: Record<string, unknown>): CommunityTontineMfReconciliationItem {
  return {
    id: row.id as UUID, tontineGroupId: row.tontine_group_id as UUID, microfinanceId: row.microfinance_id as UUID,
    externalReference: String(row.external_reference), expectedMinor: BigInt(String(row.expected_minor)),
    observedMinor: BigInt(String(row.observed_minor)), currency: String(row.currency),
    state: row.state as CommunityTontineMfReconciliationItem["state"],
    openedAt: new Date(String(row.opened_at)).toISOString(),
    ...(row.idempotency_key != null ? { idempotencyKey: String(row.idempotency_key) } : {})
  };
}
export class PostgresCommunityTontineMfAccessRepository implements CommunityTontineMfAccessRepository {
  constructor(private readonly db: TontineSqlExecutor) {}
  async getActive(organizationId: UUID, tontineGroupId: UUID, microfinanceId: UUID, role: CommunityTontineMfAccess["role"], actorId: UUID): Promise<CommunityTontineMfAccess | null> {
    return this.db.transaction(async tx => {
      await tx.query("SELECT set_config('tpay.organization_id',$1,true)", [organizationId]);
      await tx.query("SELECT set_config('tpay.microfinance_id',$1,true)", [microfinanceId]);
      await tx.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)", [actorId]);
      const result = await tx.query(
        `SELECT * FROM community_tontine_mf_access WHERE organization_id=$1 AND tontine_group_id=$2 AND microfinance_id=$3
         AND role=$4 AND actor_id=$5 AND status='active' AND (expires_at IS NULL OR expires_at > clock_timestamp())
         ORDER BY created_at DESC LIMIT 1`,
        [organizationId, tontineGroupId, microfinanceId, role, actorId]
      );
      return result.rows[0] ? accessFromRow(result.rows[0]) : null;
    });
  }
  async isKycValid(organizationId: UUID, tontineGroupId: UUID, microfinanceId: UUID, actorId: UUID): Promise<boolean> {
    return this.db.transaction(async tx => {
      await tx.query("SELECT set_config('tpay.organization_id',$1,true)", [organizationId]);
      await tx.query("SELECT set_config('tpay.microfinance_id',$1,true)", [microfinanceId]);
      await tx.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)", [actorId]);
      const result = await tx.query<{ valid: boolean }>(
        "SELECT EXISTS (SELECT 1 FROM community_tontine_mf_partner_onboarding o WHERE o.organization_id=$1 AND o.tontine_group_id=$2 AND o.microfinance_id=$3 AND o.status='APPROVED') AND public.community_tontine_mf_partner_kyc_valid($1,$2,$3) AS valid",
        [organizationId,tontineGroupId,microfinanceId]
      );
      return result.rows[0]?.valid === true;
    });
  }
  async save(access: CommunityTontineMfAccess): Promise<void> {
    if (!access.actorId) throw new Error("COMMUNITY_TONTINE_MF_ACTOR_BINDING_REQUIRED");
    await this.db.transaction(async tx => {
      await tx.query("SELECT set_config('tpay.organization_id',$1,true)", [access.organizationId]);
      await tx.query("SELECT set_config('tpay.microfinance_id',$1,true)", [access.microfinanceId]);
      await tx.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)", [access.grantedBy]);
      const result = await tx.query(
        `INSERT INTO community_tontine_mf_access
         (id,organization_id,tontine_group_id,microfinance_id,role,status,granted_by,created_at,expires_at,actor_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (id) DO UPDATE SET status=EXCLUDED.status,expires_at=EXCLUDED.expires_at,actor_id=EXCLUDED.actor_id,last_modified_at=now(),access_version=community_tontine_mf_access.access_version+1
         WHERE community_tontine_mf_access.organization_id=EXCLUDED.organization_id
           AND community_tontine_mf_access.tontine_group_id=EXCLUDED.tontine_group_id
           AND community_tontine_mf_access.microfinance_id=EXCLUDED.microfinance_id
           AND community_tontine_mf_access.role=EXCLUDED.role
           AND community_tontine_mf_access.granted_by=EXCLUDED.granted_by
           AND community_tontine_mf_access.actor_id=EXCLUDED.actor_id
         RETURNING id`,
        [access.id, access.organizationId, access.tontineGroupId, access.microfinanceId, access.role, access.status, access.grantedBy, access.createdAt, access.expiresAt ?? null, access.actorId]
      );
      if ((result.rowCount ?? 0) !== 1 && !result.rows?.length) throw new Error("COMMUNITY_TONTINE_MF_ACCESS_SCOPE_CONFLICT");
    });
  }
  async revoke(organizationId: UUID, accessId: UUID, microfinanceId: UUID, actorId: UUID): Promise<void> {
    await this.db.transaction(async tx => {
      await tx.query("SELECT set_config('tpay.organization_id',$1,true)", [organizationId]);
      await tx.query("SELECT set_config('tpay.microfinance_id',$1,true)", [microfinanceId]);
      await tx.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)", [actorId]);
      const result = await tx.query(
        `UPDATE community_tontine_mf_access SET status='revoked',access_version=access_version+1,last_modified_at=now()
         WHERE organization_id=$1 AND id=$2 AND microfinance_id=$3 AND actor_id=$4 AND status <> 'revoked'`,
        [organizationId, accessId, microfinanceId, actorId]
      );
      if ((result.rowCount ?? 0) !== 1) throw new Error("COMMUNITY_TONTINE_MF_ACCESS_NOT_FOUND");
    });
  }
}
export class PostgresCommunityTontineMfReconciliationRepository implements CommunityTontineMfReconciliationRepository {
  constructor(private readonly db: TontineSqlExecutor) {}
  async listOpen(organizationId: UUID, tontineGroupId: UUID, microfinanceId: UUID): Promise<CommunityTontineMfReconciliationItem[]> {
    return this.db.transaction(async tx => {
      await tx.query("SELECT set_config('tpay.organization_id',$1,true)", [organizationId]);
      await tx.query("SELECT set_config('tpay.microfinance_id',$1,true)", [microfinanceId]);
      const result = await tx.query(
        `SELECT * FROM community_tontine_mf_reconciliation
         WHERE organization_id=$1 AND tontine_group_id=$2 AND microfinance_id=$3 AND state IN ('open','investigating','escalated')

         ORDER BY opened_at ASC,id ASC`,
        [organizationId, tontineGroupId, microfinanceId]
      );
      return result.rows.map(reconciliationFromRow);
    });
  }
  async save(organizationId: UUID, item: CommunityTontineMfReconciliationItem): Promise<void> {
    await this.db.transaction(async tx => {
      await tx.query("SELECT set_config('tpay.organization_id',$1,true)", [organizationId]);
      await tx.query("SELECT set_config('tpay.microfinance_id',$1,true)", [item.microfinanceId]);
      const result = await tx.query(
        `INSERT INTO community_tontine_mf_reconciliation
         (id,organization_id,tontine_group_id,microfinance_id,external_reference,expected_minor,observed_minor,currency,state,opened_at,idempotency_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (id) DO UPDATE SET expected_minor=EXCLUDED.expected_minor,observed_minor=EXCLUDED.observed_minor,
         state=EXCLUDED.state,resolved_at=CASE WHEN EXCLUDED.state='resolved' THEN now() ELSE NULL END,last_modified_at=now()
         WHERE community_tontine_mf_reconciliation.organization_id=EXCLUDED.organization_id
           AND community_tontine_mf_reconciliation.tontine_group_id=EXCLUDED.tontine_group_id
           AND community_tontine_mf_reconciliation.microfinance_id=EXCLUDED.microfinance_id
           AND community_tontine_mf_reconciliation.external_reference=EXCLUDED.external_reference
           AND community_tontine_mf_reconciliation.currency=EXCLUDED.currency
           AND community_tontine_mf_reconciliation.idempotency_key IS NOT DISTINCT FROM EXCLUDED.idempotency_key
         RETURNING id`,
        [item.id, organizationId, item.tontineGroupId, item.microfinanceId, item.externalReference,
         item.expectedMinor.toString(), item.observedMinor.toString(), item.currency, item.state, item.openedAt, item.idempotencyKey ?? null]
      );
      if ((result.rowCount ?? 0) !== 1 && !result.rows?.length) throw new Error("COMMUNITY_TONTINE_RECONCILIATION_SCOPE_CONFLICT");
    });
  }
}
