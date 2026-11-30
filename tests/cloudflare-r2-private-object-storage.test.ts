import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { UUID } from "../packages/domain/src/types.js";
import { CloudflareR2PrivateObjectStorage } from "../packages/microfinance/src/cloudflare-r2-private-object-storage.js";

const scope={organizationId:randomUUID() as UUID,groupId:randomUUID() as UUID,microfinanceId:randomUUID() as UUID,onboardingId:randomUUID() as UUID};
const config={accountId:"0123456789abcdef0123456789abcdef",accessKeyId:"test-access-key",secretAccessKey:"test-secret-key",bucket:"tpay-private-test"};
function mockFetch(){
  const objects=new Map<string,{bytes:Uint8Array;mediaType:string}>();
  const calls:Array<{url:string;method:string;authorization:string|null;noneMatch:string|null}>=[];
  const fetchImpl=(async(input:RequestInfo|URL,init?:RequestInit)=>{
    const url=String(input),method=String(init?.method??"GET"),headers=new Headers(init?.headers);
    calls.push({url,method,authorization:headers.get("authorization"),noneMatch:headers.get("if-none-match")});
    const key=new URL(url).pathname.split("/").slice(2).join("/");
    if(method==="PUT"){
      if(objects.has(key))return new Response(null,{status:412});
      objects.set(key,{bytes:new Uint8Array(init?.body as Uint8Array),mediaType:headers.get("content-type")??""});
      return new Response(null,{status:200});
    }
    const object=objects.get(key);
    if(!object)return new Response(null,{status:404});
    return new Response(object.bytes.slice().buffer as ArrayBuffer,{status:200,headers:{"content-type":object.mediaType}});
  }) as typeof fetch;
  return {fetchImpl,objects,calls};
}

test("Cloudflare R2 uploads with SigV4, server-generated scoped keys and verifies stored bytes",async()=>{
  const mock=mockFetch();
  const storage=new CloudflareR2PrivateObjectStorage({...config,fetchImpl:mock.fetchImpl});
  const bytes=new TextEncoder().encode("%PDF-1.7 private evidence");
  let allocatedReference:string|undefined;
  const uploaded=await storage.upload({...scope,bytes,mediaType:"application/pdf",onObjectAllocated:async(reference)=>{
    assert.equal(mock.calls.length,0,"the private candidate must be persisted before the first R2 request");
    allocatedReference=reference;
  }});
  assert.match(uploaded.privateObjectRef,/^r2:\/\/tpay-private-test\/community-tontine-mf\//);
  assert.equal(uploaded.sha256,createHash("sha256").update(bytes).digest("hex"));
  assert.equal(allocatedReference,uploaded.privateObjectRef,"the persisted candidate and verified object must use the same private reference");
  assert.equal(mock.calls.length,2);
  assert.match(mock.calls[0]!.authorization??"",/^AWS4-HMAC-SHA256 /);
  assert.equal(mock.calls[0]!.noneMatch,"*");
});

test("Cloudflare R2 rejects cross-partner references before contacting storage",async()=>{
  const mock=mockFetch();
  const storage=new CloudflareR2PrivateObjectStorage({...config,fetchImpl:mock.fetchImpl});
  await assert.rejects(()=>storage.verify({...scope,privateObjectRef:"r2://tpay-private-test/community-tontine-mf/"+randomUUID()+"/"+scope.groupId+"/"+scope.microfinanceId+"/"+scope.onboardingId+"/"+randomUUID(),expectedSha256:"a".repeat(64),expectedMediaType:"application/pdf"}),/PRIVATE_OBJECT_SCOPE_MISMATCH/);
  await assert.rejects(()=>storage.verify({...scope,onboardingId:randomUUID() as UUID,privateObjectRef:"r2://tpay-private-test/community-tontine-mf/"+scope.organizationId+"/"+scope.groupId+"/"+scope.microfinanceId+"/"+scope.onboardingId+"/"+randomUUID(),expectedSha256:"a".repeat(64),expectedMediaType:"application/pdf"}),/PRIVATE_OBJECT_SCOPE_MISMATCH/);
  assert.equal(mock.calls.length,0);
});

test("Cloudflare R2 rejects oversized and unsupported document uploads",async()=>{
  const mock=mockFetch();
  const storage=new CloudflareR2PrivateObjectStorage({...config,maxObjectBytes:8,fetchImpl:mock.fetchImpl});
  await assert.rejects(()=>storage.upload({...scope,bytes:new Uint8Array(9),mediaType:"application/pdf"}),/PRIVATE_OBJECT_SIZE_INVALID/);
  await assert.rejects(()=>storage.upload({...scope,bytes:new Uint8Array([1]),mediaType:"text/html"}),/PRIVATE_OBJECT_MEDIA_TYPE_DENIED/);
  assert.equal(mock.calls.length,0);
});

test("Cloudflare R2 rejects content whose file signature does not match its declared media type",async()=>{
  const mock=mockFetch();
  const storage=new CloudflareR2PrivateObjectStorage({...config,fetchImpl:mock.fetchImpl});
  await assert.rejects(()=>storage.upload({...scope,bytes:new TextEncoder().encode("%PDF but truncated signature"),mediaType:"image/png"}),/PRIVATE_OBJECT_SIGNATURE_INVALID/);
  await assert.rejects(()=>storage.upload({...scope,bytes:new TextEncoder().encode("not a PDF"),mediaType:"application/pdf"}),/PRIVATE_OBJECT_SIGNATURE_INVALID/);
  await assert.rejects(()=>storage.upload({...scope,bytes:new Uint8Array([0xff,0xd8,0x00]),mediaType:"image/jpeg"}),/PRIVATE_OBJECT_SIGNATURE_INVALID/);
  assert.equal(mock.calls.length,0);
});

test("Cloudflare R2 fails verification when stored bytes do not match the expected SHA-256",async()=>{
  const mock=mockFetch();
  const storage=new CloudflareR2PrivateObjectStorage({...config,fetchImpl:mock.fetchImpl});
  const bytes=new TextEncoder().encode("%PDF-1.7 private evidence bytes");
  const uploaded=await storage.upload({...scope,bytes,mediaType:"application/pdf"});
  await assert.rejects(()=>storage.verify({...scope,privateObjectRef:uploaded.privateObjectRef,expectedSha256:"0".repeat(64),expectedMediaType:"application/pdf"}),/PRIVATE_OBJECT_DIGEST_MISMATCH/);
});


test("Cloudflare R2 rejects stored bytes with an invalid signature even when their digest matches",async()=>{
  const mock=mockFetch();
  const storage=new CloudflareR2PrivateObjectStorage({...config,fetchImpl:mock.fetchImpl});
  const uploaded=await storage.upload({...scope,bytes:new TextEncoder().encode("%PDF-1.7 valid source"),mediaType:"application/pdf"});
  const key=uploaded.privateObjectRef.split("/").slice(3).join("/");
  const corrupted=new TextEncoder().encode("not a PDF");
  mock.objects.set(key,{bytes:corrupted,mediaType:"application/pdf"});
  await assert.rejects(()=>storage.verify({...scope,privateObjectRef:uploaded.privateObjectRef,
    expectedSha256:createHash("sha256").update(corrupted).digest("hex"),expectedMediaType:"application/pdf"}),
    /PRIVATE_OBJECT_SIGNATURE_INVALID/);
});


test("Cloudflare R2 returns verified bytes only after readback signature and digest checks",async()=>{
  const mock=mockFetch();
  const storage=new CloudflareR2PrivateObjectStorage({...config,fetchImpl:mock.fetchImpl});
  const bytes=new TextEncoder().encode("%PDF-1.7 reviewer evidence");
  const uploaded=await storage.upload({...scope,bytes,mediaType:"application/pdf"});
  const read=await storage.read({...scope,privateObjectRef:uploaded.privateObjectRef,expectedSha256:uploaded.sha256,expectedMediaType:"application/pdf"});
  assert.deepEqual(read.bytes,bytes);
  assert.equal(read.sha256,uploaded.sha256);
  assert.equal(read.mediaType,"application/pdf");
  assert.equal(mock.calls.length,3);
});
