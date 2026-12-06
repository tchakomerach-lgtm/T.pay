import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { inspectPrivateConstructionObject, inspectPrivateConstructionObjectBytes } from "../packages/storage/src/construction-private-object-inspector.js";

const bytes=Buffer.from([0xff,0xd8,0xff,0xe0,0x00,0x10,0x4a,0x46,0x49,0x46,0x00]);
const storage={endpoint:"https://account.r2.cloudflarestorage.com",bucket:"tpay-private-media",region:"auto",accessKeyId:"test-access-key",secretAccessKey:"test-secret-key"};

function fakeFetch(payload:Buffer):typeof fetch {
 return (async()=>new Response(new ReadableStream<Uint8Array>({
  start(controller){controller.enqueue(payload.subarray(0,4));controller.enqueue(payload.subarray(4));controller.close();}
 }),{status:200,headers:{"content-length":String(payload.length)}})) as typeof fetch;
}

test("private object inspection streams bytes to both signature/hash verifier and antivirus",async()=>{
 let scanned=0;
 const result=await inspectPrivateConstructionObject({
  storage,objectKey:"private/tenant/org/project/intent",mediaType:"photo",declaredMimeType:"image/jpeg",declaredByteSize:bytes.length,
  fetcher:fakeFetch(bytes),
  scanner:{async scan({chunks}){for await(const chunk of chunks)scanned+=chunk.byteLength;return {verdict:"clean",engine:"clamav-test"};}}
 });
 assert.equal(result.inspection.sha256,createHash("sha256").update(bytes).digest("hex"));
 assert.equal(scanned,bytes.length);
 assert.equal(result.malware.engine,"clamav-test");
});

test("private object inspection fails closed when antivirus is not configured or unavailable",async()=>{
 await assert.rejects(inspectPrivateConstructionObject({
  storage,objectKey:"private/tenant/org/project/intent",mediaType:"photo",declaredMimeType:"image/jpeg",declaredByteSize:bytes.length,fetcher:fakeFetch(bytes)
 }),/SCANNER_NOT_CONFIGURED/);
 await assert.rejects(inspectPrivateConstructionObject({
  storage,objectKey:"private/tenant/org/project/intent",mediaType:"photo",declaredMimeType:"image/jpeg",declaredByteSize:bytes.length,fetcher:fakeFetch(bytes),
  scanner:{async scan(){throw new Error("scanner down");}}
 }),/SCANNER_UNAVAILABLE/);
});

test("private object inspection rejects object length mismatch before scanning",async()=>{
 let scannerCalled=false;
 await assert.rejects(inspectPrivateConstructionObject({
  storage,objectKey:"private/tenant/org/project/intent",mediaType:"photo",declaredMimeType:"image/jpeg",declaredByteSize:bytes.length+1,fetcher:fakeFetch(bytes),
  scanner:{async scan(){scannerCalled=true;return {verdict:"clean",engine:"test"};}}
 }),/SIZE_MISMATCH/);
 assert.equal(scannerCalled,false);
});

test("private object inspection rejects scanner that returns clean without consuming all bytes",async()=>{
 await assert.rejects(inspectPrivateConstructionObject({
  storage,objectKey:"private/tenant/org/project/intent",mediaType:"photo",declaredMimeType:"image/jpeg",declaredByteSize:bytes.length,fetcher:fakeFetch(bytes),
  scanner:{async scan(){return {verdict:"clean",engine:"invalid-short-circuit"};}}
 }),/SCANNER_INCOMPLETE/);
});


test("private upload completion inspects actual object bytes without claiming antivirus verification",async()=>{
 const result=await inspectPrivateConstructionObjectBytes({
  storage,objectKey:"private/tenant/org/project/intent",mediaType:"photo",
  declaredMimeType:"image/jpeg",declaredByteSize:bytes.length,fetcher:fakeFetch(bytes)
 });
 assert.equal(result.byteSize,bytes.length);
 assert.equal(result.detectedMimeType,"image/jpeg");
 assert.equal(result.sha256,createHash("sha256").update(bytes).digest("hex"));
});

test("private upload completion rejects object size mismatch",async()=>{
 await assert.rejects(inspectPrivateConstructionObjectBytes({
  storage,objectKey:"private/tenant/org/project/intent",mediaType:"photo",
  declaredMimeType:"image/jpeg",declaredByteSize:bytes.length+1,fetcher:fakeFetch(bytes)
 }),/BTP_MEDIA_SIZE_MISMATCH/);
});


test("private object byte inspection rejects partial or transformed responses",async()=>{
 await assert.rejects(inspectPrivateConstructionObjectBytes({
  storage,objectKey:"private/tenant/org/project/intent",mediaType:"photo",
  declaredMimeType:"image/jpeg",declaredByteSize:bytes.length,
  fetcher:(async()=>new Response(bytes,{status:206,headers:{"content-range":"bytes 0-10/20"}})) as typeof fetch
 }),/BTP_MEDIA_OBJECT_NOT_READABLE/);
 await assert.rejects(inspectPrivateConstructionObjectBytes({
  storage,objectKey:"private/tenant/org/project/intent",mediaType:"photo",
  declaredMimeType:"image/jpeg",declaredByteSize:bytes.length,
  fetcher:(async()=>new Response(bytes,{status:200,headers:{"content-encoding":"gzip","content-length":String(bytes.length)}})) as typeof fetch
 }),/BTP_MEDIA_OBJECT_ENCODING_UNSUPPORTED/);
});


test("private media fan-out applies bounded backpressure when antivirus is slower",async()=>{
 const chunks=Array.from({length:11},(_,i)=>new Uint8Array([bytes[i]!]));
 let produced=0,scanned=0,maxLag=0;
 const body=new ReadableStream<Uint8Array>({
  pull(controller){
   if(produced>=chunks.length){controller.close();return;}
   controller.enqueue(chunks[produced++]!);
   maxLag=Math.max(maxLag,produced-scanned);
  }
 });
 const result=await inspectPrivateConstructionObject({
  storage,objectKey:"private/tenant/org/project/slow-scanner",mediaType:"photo",
  declaredMimeType:"image/jpeg",declaredByteSize:bytes.length,
  fetcher:(async()=>new Response(body,{status:200,headers:{"content-length":String(bytes.length)}})) as typeof fetch,
  scanner:{async scan({chunks:stream}){for await(const chunk of stream){await new Promise(resolve=>setTimeout(resolve,2));scanned+=chunk.byteLength;}return {verdict:"clean",engine:"clamav-slow-test"};}}
 });
 assert.equal(result.inspection.byteSize,bytes.length);
 assert.equal(scanned,bytes.length);
 assert.ok(maxLag<=7,`bounded queue exceeded expected in-flight window: ${maxLag}`);
});
