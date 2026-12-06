import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  PostgresConstructionMediaLeaseStore,
  type ConstructionMediaLeaseClient,
  type ConstructionMediaLeasePool
} from "../packages/storage/src/construction-media-scan-lease-store.js";

class MockClient implements ConstructionMediaLeaseClient {
  calls: Array<{sql:string;values?:unknown[]}> = [];
  released = false;
  claimRow: Record<string,unknown> | undefined;
  updateRow: Record<string,unknown> | undefined;
  async query<T extends Record<string,unknown> = Record<string,unknown>>(
    sql:string, values?:unknown[]
  ):Promise<{rows:T[];rowCount:number|null}> {
    this.calls.push(values===undefined?{sql}:{sql,values});
    if(sql.includes("SELECT claimed.*")) return {rows:(this.claimRow?[this.claimRow]:[]) as T[],rowCount:this.claimRow?1:0};
    if(sql.includes("RETURNING scan_attempts")) return {rows:(this.updateRow?[this.updateRow]:[]) as T[],rowCount:this.updateRow?1:0};
    if(sql.includes("RETURNING id")) return {rows:[{id:"lease-row"}] as unknown as T[],rowCount:1};
    return {rows:[],rowCount:0};
  }
  release(){this.released=true;}
}
class MockPool implements ConstructionMediaLeasePool {
  constructor(readonly client:MockClient){}
  async connect(){return this.client;}
}
const scope={tenantId:"tenant-test",organizationId:"11111111-1111-4111-8111-111111111111"};

test("BTP-015 claims a single quarantined intent with a hashed one-time lease token",async()=>{
  const client=new MockClient();
  client.claimRow={
    id:"22222222-2222-4222-8222-222222222222",
    tenant_id:scope.tenantId,
    organization_id:scope.organizationId,
    project_id:"33333333-3333-4333-8333-333333333333",
    private_object_key:"private/tenant/project/object",
    media_type:"photo",
    declared_mime_type:"image/jpeg",
    declared_byte_size:4096,
    scan_attempts:1,
    scan_lease_expires_at:"2026-12-06T12:02:00.000Z"
  };
  const store=new PostgresConstructionMediaLeaseStore(new MockPool(client));
  const lease=await store.claimNext(scope);
  assert.ok(lease);
  assert.equal(lease.attemptNumber,1);
  assert.equal(lease.objectKey,"private/tenant/project/object");
  assert.match(lease.leaseToken,/^[A-Za-z0-9_-]{40,}$/);
  const claim=client.calls.find(call=>call.sql.includes("SELECT claimed.*"));
  assert.ok(claim);
  assert.match(claim.sql,/FOR UPDATE SKIP LOCKED/);
  assert.match(claim.sql,/scan_attempts < \$3/);
  const tokenHash=String(claim.values?.[4]);
  assert.match(tokenHash,/^[a-f0-9]{64}$/);
  assert.equal(tokenHash,createHash("sha256").update(lease.leaseToken).digest("hex"));
  assert.notEqual(tokenHash,lease.leaseToken);
  assert.ok(client.calls.some(call=>call.sql==="COMMIT"));
  assert.ok(client.released);
});

test("BTP-015 returns no lease when no quarantined row is claimable",async()=>{
  const client=new MockClient();
  const store=new PostgresConstructionMediaLeaseStore(new MockPool(client));
  assert.equal(await store.claimNext(scope),null);
  assert.ok(client.calls.some(call=>call.sql==="COMMIT"));
  assert.ok(client.released);
});

test("BTP-015 clean verdict is accepted only while the exact lease is live",async()=>{
  const client=new MockClient();
  client.updateRow={scan_attempts:2};
  const store=new PostgresConstructionMediaLeaseStore(new MockPool(client));
  await store.completeClean({
    ...scope,
    uploadIntentId:"22222222-2222-4222-8222-222222222222",
    leaseToken:"lease-token-secret",
    evidence:{
      sha256:"a".repeat(64),
      byteSize:4096,
      detectedMimeType:"image/jpeg",
      scannerEngine:"clamav-clamd-instream"
    }
  });
  assert.ok(client.calls.some(call=>call.sql.includes("set_config('tpay.media_verification_context','server_verified',true)")));
  const quarantine=client.calls.find(call=>call.sql.includes("SET status='quarantined'"));
  assert.ok(quarantine);
  assert.match(quarantine.sql,/status IN \('uploaded','quarantined'\)/);
  const update=client.calls.find(call=>call.sql.includes("SET status='verified'"));
  assert.ok(update);
  assert.match(update.sql,/scan_lease_expires_at>clock_timestamp\(\)/);
  assert.match(update.sql,/scan_lease_token_hash=\$6/);
  assert.ok(client.calls.some(call=>call.sql.includes("INSERT INTO construction_client_media_scan_audit") && call.sql.includes("'clean'")));
  assert.ok(client.calls.some(call=>call.sql==="COMMIT"));
});

test("BTP-015 rejects stale worker completion and rolls back",async()=>{
  const client=new MockClient();
  client.updateRow=undefined;
  const store=new PostgresConstructionMediaLeaseStore(new MockPool(client));
  await assert.rejects(()=>store.completeClean({
    ...scope,
    uploadIntentId:"22222222-2222-4222-8222-222222222222",
    leaseToken:"expired-worker-token",
    evidence:{
      sha256:"b".repeat(64),
      byteSize:4096,
      detectedMimeType:"image/jpeg",
      scannerEngine:"clamav-clamd-instream"
    }
  }),/BTP_MEDIA_SCAN_LEASE_LOST/);
  assert.ok(client.calls.some(call=>call.sql==="ROLLBACK"));
  assert.ok(!client.calls.some(call=>call.sql.includes("INSERT INTO construction_client_media_scan_audit")));
});


test("BTP-015 heartbeat extends only the exact unexpired lease",async()=>{
 const client=new MockClient();
 const store=new PostgresConstructionMediaLeaseStore(new MockPool(client));
 const renewed=await store.renewLease({
  ...scope,
  uploadIntentId:"22222222-2222-4222-8222-222222222222",
  leaseToken:"active-worker-token",
  leaseMs:120_000
 });
 assert.equal(renewed,true);
 const update=client.calls.find(call=>call.sql.includes("scan_lease_expires_at=clock_timestamp()"));
 assert.ok(update);
 assert.match(update.sql,/scan_lease_token_hash=\$4/);
 assert.match(update.sql,/scan_lease_expires_at>clock_timestamp\(\)/);
 assert.equal(update.values?.[4],120_000);
});
