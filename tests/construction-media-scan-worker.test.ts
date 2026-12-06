import test from "node:test";
import assert from "node:assert/strict";
import { ConstructionMediaScanWorker, type ConstructionMediaLeaseStore } from "../packages/storage/src/construction-media-scan-worker.js";
import type { ConstructionMediaLease } from "../packages/storage/src/construction-media-scan-lease-store.js";

const lease:ConstructionMediaLease={
  uploadIntentId:"22222222-2222-4222-8222-222222222222",
  tenantId:"tenant-test",
  organizationId:"11111111-1111-4111-8111-111111111111",
  projectId:"33333333-3333-4333-8333-333333333333",
  objectKey:"private/tenant/project/object",
  mediaType:"photo",
  declaredMimeType:"image/jpeg",
  declaredByteSize:4,
  attemptNumber:1,
  leaseToken:"one-time-secret-token",
  leaseExpiresAt:"2026-12-06T12:02:00.000Z"
};
const storage={endpoint:"https://objects.example.test",bucket:"tpay-private-media",region:"auto",accessKeyId:"test-access-key",secretAccessKey:"test-secret-key"};
class StoreMock implements ConstructionMediaLeaseStore {
  claimed=0; clean:unknown; infected:unknown; invalid:unknown; failed:unknown;
  async claimNext(){this.claimed++;return this.claimed===1?lease:null;}
  async renewLease(){return true;}
  async completeClean(input:unknown){this.clean=input;}
  async completeInfected(input:unknown){this.infected=input;}
  async completeInvalid(input:unknown){this.invalid=input;}
  async releaseFailed(input:unknown){this.failed=input;}
}
const fetcher:typeof fetch=async()=>new Response(new Uint8Array([0xff,0xd8,0xff,0xd9]),{status:200,headers:{"content-length":"4"}});

test("BTP-015 worker verifies only fully inspected media with a clean verdict",async()=>{
  const store=new StoreMock();
  const worker=new ConstructionMediaScanWorker({store,storage,fetcher,
    scanner:{async scan({chunks}){let bytes=0;for await(const chunk of chunks)bytes+=chunk.byteLength;assert.equal(bytes,4);return {verdict:"clean",engine:"clamav-test"};}}
  });
  const result=await worker.processOne({tenantId:lease.tenantId,organizationId:lease.organizationId});
  assert.deepEqual(result,{status:"verified",uploadIntentId:lease.uploadIntentId,attemptNumber:1});
  assert.ok(store.clean);assert.equal(store.infected,undefined);assert.equal(store.failed,undefined);
  assert.equal((store.clean as {evidence:{sha256:string}}).evidence.sha256.length,64);
});

test("BTP-015 worker rejects infected media and retains scanner signature",async()=>{
  const store=new StoreMock();
  const worker=new ConstructionMediaScanWorker({store,storage,fetcher,
    scanner:{async scan({chunks}){for await(const chunk of chunks)void chunk;return {verdict:"infected",engine:"clamav-test",signature:"Test.Signature"};}}
  });
  const result=await worker.processOne({tenantId:lease.tenantId,organizationId:lease.organizationId});
  assert.deepEqual(result,{status:"rejected",uploadIntentId:lease.uploadIntentId,attemptNumber:1});
  assert.equal((store.infected as {evidence:{scannerSignature:string}}).evidence.scannerSignature,"Test.Signature");
  assert.equal(store.clean,undefined);
});

test("BTP-015 worker keeps media quarantined when scanner is unavailable",async()=>{
  const store=new StoreMock();
  const worker=new ConstructionMediaScanWorker({store,storage,fetcher,scanner:{async scan(){throw new Error("scanner offline");}}});
  const result=await worker.processOne({tenantId:lease.tenantId,organizationId:lease.organizationId});
  assert.equal(result.status,"retryable_failure");
  assert.ok(store.failed);assert.equal(store.clean,undefined);assert.equal(store.infected,undefined);
});


test("BTP-015 worker permanently rejects deterministic invalid media without retrying",async()=>{
  const store=new StoreMock();
  const invalidFetcher:typeof fetch=async()=>new Response(new Uint8Array([0x00,0x01,0x02,0x03]),{status:200,headers:{"content-length":"4"}});
  const worker=new ConstructionMediaScanWorker({store,storage,fetcher:invalidFetcher,
    scanner:{async scan({chunks}){for await(const chunk of chunks)void chunk;return {verdict:"clean",engine:"clamav-test"};}}
  });
  const result=await worker.processOne({tenantId:lease.tenantId,organizationId:lease.organizationId});
  assert.deepEqual(result,{
    status:"rejected_invalid",
    uploadIntentId:lease.uploadIntentId,
    attemptNumber:1,
    errorCode:"BTP_MEDIA_SIGNATURE_UNRECOGNIZED"
  });
  assert.ok(store.invalid);
  assert.equal((store.invalid as {errorCode:string}).errorCode,"BTP_MEDIA_SIGNATURE_UNRECOGNIZED");
  assert.equal(store.failed,undefined);
  assert.equal(store.clean,undefined);
});
