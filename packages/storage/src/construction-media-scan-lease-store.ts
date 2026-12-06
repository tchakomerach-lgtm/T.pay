import { createHash, randomBytes, randomUUID } from "node:crypto";

export interface ConstructionMediaLeaseClient {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    values?: unknown[]
  ): Promise<{ rows: T[]; rowCount: number | null }>;
  release(): void;
}
export interface ConstructionMediaLeasePool {
  connect(): Promise<ConstructionMediaLeaseClient>;
}
export interface ConstructionMediaLease {
  uploadIntentId: string;
  tenantId: string;
  organizationId: string;
  projectId: string;
  objectKey: string;
  mediaType: "photo" | "video" | "model_3d" | "plan";
  declaredMimeType: string;
  declaredByteSize: number;
  attemptNumber: number;
  leaseToken: string;
  leaseExpiresAt: string;
}
export interface ConstructionMediaScanEvidence {
  sha256: string;
  byteSize: number;
  detectedMimeType: string;
  scannerEngine: string;
  scannerSignature?: string;
}
const MAX_ATTEMPTS = 10;
const MIN_LEASE_MS = 15_000;
const MAX_LEASE_MS = 10 * 60_000;
const hashToken = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

function validateScope(tenantId: string, organizationId: string): void {
  if (!tenantId.trim() || !organizationId.trim()) throw new Error("BTP_MEDIA_SCAN_SCOPE_REQUIRED");
}
function validateEvidence(e: ConstructionMediaScanEvidence): void {
  if (!/^[a-f0-9]{64}$/.test(e.sha256) ||
      !Number.isSafeInteger(e.byteSize) || e.byteSize <= 0 ||
      !e.detectedMimeType.trim() || e.detectedMimeType.length > 128 ||
      !e.scannerEngine.trim() || e.scannerEngine.length > 120 ||
      (e.scannerSignature !== undefined && e.scannerSignature.length > 4096)) {
    throw new Error("BTP_MEDIA_SCAN_EVIDENCE_INVALID");
  }
}

export class PostgresConstructionMediaLeaseStore {
  constructor(private readonly pool: ConstructionMediaLeasePool) {}

  private async transaction<T>(
    tenantId: string,
    organizationId: string,
    work: (client: ConstructionMediaLeaseClient) => Promise<T>
  ): Promise<T> {
    validateScope(tenantId, organizationId);
    const client = await this.pool.connect();
    let active = false;
    try {
      await client.query("BEGIN");
      active = true;
      await client.query(
        "SELECT set_config('tpay.tenant_id',$1,true), set_config('tpay.organization_id',$2,true)",
        [tenantId, organizationId]
      );
      const result = await work(client);
      await client.query("COMMIT");
      active = false;
      return result;
    } catch (error) {
      if (active) await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Claims exactly one quarantined intent. The transaction ends before any
   * object-storage or antivirus network I/O begins.
   */
  async claimNext(input: {
    tenantId: string;
    organizationId: string;
    leaseMs?: number;
  }): Promise<ConstructionMediaLease | null> {
    const leaseMs = input.leaseMs ?? 120_000;
    if (!Number.isInteger(leaseMs) || leaseMs < MIN_LEASE_MS || leaseMs > MAX_LEASE_MS) {
      throw new Error("BTP_MEDIA_SCAN_LEASE_DURATION_INVALID");
    }
    const rawToken = randomBytes(32).toString("base64url");
    const tokenHash = hashToken(rawToken);
    const expiredAuditId = randomUUID();
    const claimedAuditId = randomUUID();

    return this.transaction(input.tenantId, input.organizationId, async client => {
      const result = await client.query<{
        id: string;
        tenant_id: string;
        organization_id: string;
        project_id: string;
        private_object_key: string;
        media_type: ConstructionMediaLease["mediaType"];
        declared_mime_type: string;
        declared_byte_size: number | string;
        scan_attempts: number;
        scan_lease_expires_at: Date | string;
      }>(
        `WITH candidate AS MATERIALIZED (
          SELECT id, tenant_id, organization_id, project_id, private_object_key,
                 media_type, declared_mime_type, declared_byte_size,
                 scan_attempts, scan_lease_token_hash
            FROM construction_client_media_upload_intents
           WHERE tenant_id=$1 AND organization_id=$2
             AND status IN ('uploaded','quarantined')
             AND scan_attempts < $3
             AND (scan_lease_token_hash IS NULL OR scan_lease_expires_at <= clock_timestamp())
           ORDER BY COALESCE(scan_lease_expires_at, updated_at), created_at, id
           LIMIT 1
           FOR UPDATE SKIP LOCKED
        ),
        expired_audit AS (
          INSERT INTO construction_client_media_scan_audit
            (id,tenant_id,organization_id,upload_intent_id,attempt_number,event_type,error_code)
          SELECT $4,tenant_id,organization_id,id,scan_attempts,'lease_expired','LEASE_EXPIRED'
            FROM candidate
           WHERE scan_lease_token_hash IS NOT NULL
          RETURNING id
        ),
        claimed AS (
          UPDATE construction_client_media_upload_intents AS target
             SET scan_attempts=candidate.scan_attempts+1,
                 scan_lease_token_hash=$5,
                 scan_lease_expires_at=clock_timestamp()+($6::bigint * interval '1 millisecond'),
                 scan_started_at=clock_timestamp(),
                 scanner_verdict=NULL,
                 scanner_engine=NULL,
                 scanner_completed_at=NULL,
                 scanner_signature=NULL,
                 updated_at=clock_timestamp()
            FROM candidate
           WHERE target.id=candidate.id
          RETURNING target.id,target.tenant_id,target.organization_id,target.project_id,
                    target.private_object_key,target.media_type,target.declared_mime_type,
                    target.declared_byte_size,target.scan_attempts,target.scan_lease_expires_at
        ),
        claimed_audit AS (
          INSERT INTO construction_client_media_scan_audit
            (id,tenant_id,organization_id,upload_intent_id,attempt_number,event_type,lease_token_hash)
          SELECT $7,tenant_id,organization_id,id,scan_attempts,'claimed',$5
            FROM claimed
          RETURNING id
        )
        SELECT claimed.*
          FROM claimed
          JOIN claimed_audit ON TRUE
          LEFT JOIN (SELECT count(*) AS expired_count FROM expired_audit) AS expiry ON TRUE`,
        [input.tenantId, input.organizationId, MAX_ATTEMPTS, expiredAuditId, tokenHash, leaseMs, claimedAuditId]
      );
      const row = result.rows[0];
      if (!row) return null;
      return {
        uploadIntentId: String(row.id),
        tenantId: String(row.tenant_id),
        organizationId: String(row.organization_id),
        projectId: String(row.project_id),
        objectKey: String(row.private_object_key),
        mediaType: row.media_type,
        declaredMimeType: String(row.declared_mime_type),
        declaredByteSize: Number(row.declared_byte_size),
        attemptNumber: Number(row.scan_attempts),
        leaseToken: rawToken,
        leaseExpiresAt: new Date(row.scan_lease_expires_at).toISOString()
      };
    });
  }

  async renewLease(input:{
    tenantId:string;
    organizationId:string;
    uploadIntentId:string;
    leaseToken:string;
    leaseMs?:number;
  }):Promise<boolean>{
    const leaseMs=input.leaseMs??120_000;
    if(!Number.isInteger(leaseMs)||leaseMs<MIN_LEASE_MS||leaseMs>MAX_LEASE_MS){
      throw new Error("BTP_MEDIA_SCAN_LEASE_DURATION_INVALID");
    }
    if(!input.leaseToken)throw new Error("BTP_MEDIA_SCAN_LEASE_TOKEN_REQUIRED");
    const tokenHash=hashToken(input.leaseToken);
    return this.transaction(input.tenantId,input.organizationId,async client=>{
      const result=await client.query(
        `UPDATE construction_client_media_upload_intents
            SET scan_lease_expires_at=clock_timestamp()+($5::bigint * interval '1 millisecond'),
                updated_at=clock_timestamp()
          WHERE tenant_id=$1 AND organization_id=$2 AND id=$3
            AND status IN ('uploaded','quarantined')
            AND scan_lease_token_hash=$4
            AND scan_lease_expires_at>clock_timestamp()
          RETURNING id`,
        [input.tenantId,input.organizationId,input.uploadIntentId,tokenHash,leaseMs]
      );
      return result.rowCount===1;
    });
  }

  async completeClean(input: {
    tenantId: string;
    organizationId: string;
    uploadIntentId: string;
    leaseToken: string;
    evidence: ConstructionMediaScanEvidence;
  }): Promise<void> {
    validateEvidence(input.evidence);
    if (!input.leaseToken) throw new Error("BTP_MEDIA_SCAN_LEASE_TOKEN_REQUIRED");
    const tokenHash = hashToken(input.leaseToken);
    await this.transaction(input.tenantId, input.organizationId, async client => {
      const evidenceValues=[input.tenantId,input.organizationId,input.uploadIntentId,
        input.evidence.detectedMimeType,input.evidence.byteSize,input.evidence.sha256,tokenHash];
      const quarantined=await client.query(
        `UPDATE construction_client_media_upload_intents
            SET status='quarantined',actual_mime_type=$4,actual_byte_size=$5,sha256=$6
          WHERE tenant_id=$1 AND organization_id=$2 AND id=$3
            AND status IN ('uploaded','quarantined')
            AND scan_lease_token_hash=$7
            AND scan_lease_expires_at>clock_timestamp()
          RETURNING id`,
        evidenceValues
      );
      if(quarantined.rowCount!==1)throw new Error("BTP_MEDIA_SCAN_LEASE_LOST");
      await client.query("SELECT set_config('tpay.media_verification_context','server_verified',true)");
      const updated=await client.query<{scan_attempts:number}>(
        `UPDATE construction_client_media_upload_intents
            SET status='verified',verified_at=clock_timestamp(),
                scanner_engine=$4,scanner_verdict='clean',scanner_completed_at=clock_timestamp(),
                scanner_signature=$5,scan_lease_token_hash=NULL,scan_lease_expires_at=NULL
          WHERE tenant_id=$1 AND organization_id=$2 AND id=$3
            AND status='quarantined'
            AND scan_lease_token_hash=$6
            AND scan_lease_expires_at>clock_timestamp()
          RETURNING scan_attempts`,
        [input.tenantId,input.organizationId,input.uploadIntentId,input.evidence.scannerEngine,
         input.evidence.scannerSignature??null,tokenHash]
      );
      const attempt=updated.rows[0]?.scan_attempts;
      if(attempt===undefined)throw new Error("BTP_MEDIA_SCAN_LEASE_LOST");
      await client.query(
        `INSERT INTO construction_client_media_scan_audit
          (id,tenant_id,organization_id,upload_intent_id,attempt_number,event_type,
           lease_token_hash,object_sha256,object_byte_size,detected_mime_type,scanner_engine,scanner_signature)
         VALUES ($1,$2,$3,$4,$5,'clean',$6,$7,$8,$9,$10,$11)`,
        [randomUUID(),input.tenantId,input.organizationId,input.uploadIntentId,attempt,tokenHash,
         input.evidence.sha256,input.evidence.byteSize,input.evidence.detectedMimeType,
         input.evidence.scannerEngine,input.evidence.scannerSignature ?? null]
      );
    });
  }

  async completeInfected(input: {
    tenantId: string;
    organizationId: string;
    uploadIntentId: string;
    leaseToken: string;
    evidence: ConstructionMediaScanEvidence;
  }): Promise<void> {
    validateEvidence(input.evidence);
    if (!input.leaseToken) throw new Error("BTP_MEDIA_SCAN_LEASE_TOKEN_REQUIRED");
    const tokenHash = hashToken(input.leaseToken);
    await this.transaction(input.tenantId,input.organizationId,async client => {
      const quarantined=await client.query(
        `UPDATE construction_client_media_upload_intents
            SET status='quarantined',actual_mime_type=$4,actual_byte_size=$5,sha256=$6
          WHERE tenant_id=$1 AND organization_id=$2 AND id=$3
            AND status IN ('uploaded','quarantined')
            AND scan_lease_token_hash=$7
            AND scan_lease_expires_at>clock_timestamp()
          RETURNING id`,
        [input.tenantId,input.organizationId,input.uploadIntentId,input.evidence.detectedMimeType,
         input.evidence.byteSize,input.evidence.sha256,tokenHash]
      );
      if(quarantined.rowCount!==1)throw new Error("BTP_MEDIA_SCAN_LEASE_LOST");
      const updated=await client.query<{scan_attempts:number}>(
        `UPDATE construction_client_media_upload_intents
            SET status='rejected',rejection_code='BTP_MEDIA_MALWARE_DETECTED',
                scanner_engine=$4,scanner_verdict='infected',scanner_completed_at=clock_timestamp(),
                scanner_signature=$5,scan_lease_token_hash=NULL,scan_lease_expires_at=NULL
          WHERE tenant_id=$1 AND organization_id=$2 AND id=$3
            AND status='quarantined'
            AND scan_lease_token_hash=$6
            AND scan_lease_expires_at>clock_timestamp()
          RETURNING scan_attempts`,
        [input.tenantId,input.organizationId,input.uploadIntentId,input.evidence.scannerEngine,
         input.evidence.scannerSignature??null,tokenHash]
      );
      const attempt=updated.rows[0]?.scan_attempts;
      if(attempt===undefined)throw new Error("BTP_MEDIA_SCAN_LEASE_LOST");
      await client.query(
        `INSERT INTO construction_client_media_scan_audit
          (id,tenant_id,organization_id,upload_intent_id,attempt_number,event_type,
           lease_token_hash,object_sha256,object_byte_size,detected_mime_type,scanner_engine,scanner_signature)
         VALUES ($1,$2,$3,$4,$5,'infected',$6,$7,$8,$9,$10,$11)`,
        [randomUUID(),input.tenantId,input.organizationId,input.uploadIntentId,attempt,tokenHash,
         input.evidence.sha256,input.evidence.byteSize,input.evidence.detectedMimeType,
         input.evidence.scannerEngine,input.evidence.scannerSignature ?? null]
      );
    });
  }

  async completeInvalid(input: {
    tenantId: string;
    organizationId: string;
    uploadIntentId: string;
    leaseToken: string;
    errorCode: string;
  }): Promise<void> {
    if (!input.leaseToken) throw new Error("BTP_MEDIA_SCAN_LEASE_TOKEN_REQUIRED");
    const errorCode=input.errorCode.trim().toUpperCase().replace(/[^A-Z0-9_]/g,"_").slice(0,100);
    if (!errorCode) throw new Error("BTP_MEDIA_SCAN_ERROR_CODE_REQUIRED");
    const tokenHash=hashToken(input.leaseToken);
    await this.transaction(input.tenantId,input.organizationId,async client=>{
      const updated=await client.query<{scan_attempts:number}>(
        `UPDATE construction_client_media_upload_intents
            SET status='rejected',rejection_code=$5,
                scan_lease_token_hash=NULL,scan_lease_expires_at=NULL,
                scanner_verdict=NULL,scanner_engine=NULL,scanner_completed_at=NULL,scanner_signature=NULL
          WHERE tenant_id=$1 AND organization_id=$2 AND id=$3
            AND status IN ('uploaded','quarantined')
            AND scan_lease_token_hash=$4
            AND scan_lease_expires_at>clock_timestamp()
          RETURNING scan_attempts`,
        [input.tenantId,input.organizationId,input.uploadIntentId,tokenHash,errorCode]
      );
      const attempt=updated.rows[0]?.scan_attempts;
      if(attempt===undefined)throw new Error("BTP_MEDIA_SCAN_LEASE_LOST");
      await client.query(
        `INSERT INTO construction_client_media_scan_audit
          (id,tenant_id,organization_id,upload_intent_id,attempt_number,event_type,
           lease_token_hash,error_code)
         VALUES ($1,$2,$3,$4,$5,'invalid',$6,$7)`,
        [randomUUID(),input.tenantId,input.organizationId,input.uploadIntentId,attempt,tokenHash,errorCode]
      );
    });
  }

  async releaseFailed(input: {
    tenantId: string;
    organizationId: string;
    uploadIntentId: string;
    leaseToken: string;
    errorCode: string;
  }): Promise<void> {
    if (!input.leaseToken) throw new Error("BTP_MEDIA_SCAN_LEASE_TOKEN_REQUIRED");
    const errorCode = input.errorCode.trim().toUpperCase().replace(/[^A-Z0-9_]/g,"_").slice(0,100);
    if (!errorCode) throw new Error("BTP_MEDIA_SCAN_ERROR_CODE_REQUIRED");
    const tokenHash = hashToken(input.leaseToken);
    await this.transaction(input.tenantId,input.organizationId,async client => {
      const updated = await client.query<{ scan_attempts: number }>(
        `UPDATE construction_client_media_upload_intents
            SET scan_lease_token_hash=NULL,scan_lease_expires_at=NULL
          WHERE tenant_id=$1 AND organization_id=$2 AND id=$3
            AND status IN ('uploaded','quarantined')
            AND scan_lease_token_hash=$4
            AND scan_lease_expires_at > clock_timestamp()
          RETURNING scan_attempts`,
        [input.tenantId,input.organizationId,input.uploadIntentId,tokenHash]
      );
      const attempt = updated.rows[0]?.scan_attempts;
      if (attempt === undefined) throw new Error("BTP_MEDIA_SCAN_LEASE_LOST");
      await client.query(
        `INSERT INTO construction_client_media_scan_audit
          (id,tenant_id,organization_id,upload_intent_id,attempt_number,event_type,lease_token_hash,error_code)
         VALUES ($1,$2,$3,$4,$5,'failed',$6,$7)`,
        [randomUUID(),input.tenantId,input.organizationId,input.uploadIntentId,attempt,tokenHash,errorCode]
      );
    });
  }
}
