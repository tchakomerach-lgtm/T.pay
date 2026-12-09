import test from "node:test";
import assert from "node:assert/strict";
import { createSchoolApiServer } from "../packages/education/src/education-http.js";
import type { Permission } from "../packages/security/src/policy.js";

const organizationId="11111111-1111-4111-8111-111111111111";
const subjectId="33333333-3333-4333-8333-333333333333";
const tenantId="tenant-btp-client";
const projectId="22222222-2222-4222-8222-222222222222";

function auth(permissions:Permission[]){
 return async()=>({
  principal:{userId:subjectId,organizationId,sessionId:"44444444-4444-4444-8444-444444444444",permissions},
  tenantId,
  session:{sessionId:"44444444-4444-4444-8444-444444444444",userId:subjectId,organizationId,createdAt:Date.now(),expiresAt:Date.now()+60_000,assurance:"standard" as const}
 });
}
function listen(server:ReturnType<typeof createSchoolApiServer>){
 return new Promise<number>(resolve=>server.listen(0,"127.0.0.1",()=>{const address=server.address();if(!address||typeof address==="string")throw new Error("TEST_SERVER_ADDRESS_UNAVAILABLE");resolve(address.port)}));
}

test("client portal lists only projects explicitly attributed to authenticated subject",async()=>{
 const queries:Array<{sql:string;values?:unknown[]}>=[];
 const server=createSchoolApiServer({
  db:{async query(){return {rows:[],rowCount:1}}} as never,
  authenticate:auth(["btp.client.portal.read"]),
  async syncClient(){return {
   async query(sql:string,values?:unknown[]){
    queries.push(values===undefined?{sql}:{sql,values});
    if(sql.includes("FROM construction_client_project_access a")&&sql.includes("LEFT JOIN LATERAL")){
     return {rows:[{id:projectId,code:"BTP-CLIENT-01",name:"Maison pilote",progress_percent:"35.00",published_update_count:2,published_media_count:1}],rowCount:1};
    }
    return {rows:[],rowCount:1};
   },release(){}
  } as never;}
 });
 const port=await listen(server);
 try{
  const response=await fetch("http://127.0.0.1:"+port+"/v1/construction/client/portal",{headers:{authorization:"Bearer test-session"}});
  assert.equal(response.status,200);
  const body=await response.json() as {data:{items:Array<{id:string;name:string}>}};
  assert.equal(body.data.items[0]?.id,projectId);
  assert.ok(queries.some(q=>q.sql.includes("set_config('tpay.subject_id'")&&q.values?.[0]===subjectId));
  const portalQuery=queries.find(q=>q.sql.includes("LEFT JOIN LATERAL"));
  assert.deepEqual(portalQuery?.values,[tenantId,organizationId,subjectId]);
  assert.match(portalQuery?.sql??"",/a\.client_subject_id=\$3/);
  assert.match(portalQuery?.sql??"",/a.status='active'/);
 }finally{
  await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));
 }
});

test("client project detail returns not found when authenticated subject has no active grant",async()=>{
 const queries:Array<{sql:string;values?:unknown[]}>=[];
 const server=createSchoolApiServer({
  db:{async query(){return {rows:[],rowCount:1}}} as never,
  authenticate:auth(["btp.client.portal.read"]),
  async syncClient(){return {
   async query(sql:string,values?:unknown[]){
    queries.push(values===undefined?{sql}:{sql,values});
    return {rows:[],rowCount:0};
   },release(){}
  } as never;}
 });
 const port=await listen(server);
 try{
  const response=await fetch("http://127.0.0.1:"+port+"/v1/construction/client/projects/"+projectId,{headers:{authorization:"Bearer test-session"}});
  assert.equal(response.status,404);
  const scoped=queries.find(q=>q.sql.includes("FROM construction_client_project_access a"));
  assert.deepEqual(scoped?.values,[tenantId,organizationId,subjectId,projectId]);
  assert.match(scoped?.sql??"",/a\.client_subject_id=\$3/);
  assert.match(scoped?.sql??"",/a\.project_id=\$4/);
 }finally{
  await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));
 }
});

test("client portal routes deny a professional-only principal",async()=>{
 let queried=false;
 const server=createSchoolApiServer({
  db:{async query(){return {rows:[],rowCount:1}}} as never,
  authenticate:auth(["btp.project.read"]),
  async syncClient(){queried=true;throw new Error("MUST_NOT_QUERY");}
 });
 const port=await listen(server);
 try{
  const response=await fetch("http://127.0.0.1:"+port+"/v1/construction/client/portal",{headers:{authorization:"Bearer test-session"}});
  assert.equal(response.status,403);
  assert.equal(queried,false);
 }finally{
  await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));
 }
});


test("authorized site manager can publish a verified progress snapshot for a project",async()=>{
 const statements:Array<{sql:string;values?:unknown[]}>=[];
 const publicationId="55555555-5555-4555-8555-555555555555";
 const server=createSchoolApiServer({
  db:{async query(sql:string,values?:unknown[]){return {rows:sql.includes("INSERT INTO api_request_deduplication")?[{id:"66666666-6666-4666-8666-666666666666"}]:[],rowCount:1};}} as never,
  authenticate:auth(["btp.client.progress.publish"]),
  async syncClient(){return {
   async query(sql:string,values?:unknown[]){
    statements.push(values===undefined?{sql}:{sql,values});
    if(sql.includes("INSERT INTO construction_client_progress_publications"))return {rows:[{id:publicationId,project_id:projectId,progress_percent:"42.50"}],rowCount:1};
    return {rows:[],rowCount:1};
   },release(){}
  } as never;}
 });
 const port=await listen(server);
 try{
  const response=await fetch("http://127.0.0.1:"+port+"/v1/construction/projects/"+projectId+"/client-progress",{
   method:"POST",headers:{authorization:"Bearer test-session","content-type":"application/json","x-idempotency-key":"btp-client-progress-0001"},
   body:JSON.stringify({title:"Murs du rez-de-chaussée",summary:"Maçonnerie contrôlée par le conducteur de travaux.",progressPercent:42.5})
  });
  assert.equal(response.status,200);
  const body=await response.json() as {data:{publication:{id:string;progress_percent:string}}};
  assert.equal(body.data.publication.id,publicationId);
  assert.ok(statements.some(q=>q.sql.includes("INSERT INTO construction_client_progress_publications")&&q.values?.[3]===projectId&&q.values?.[8]===42.5));
 }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});

test("client project access grant verifies an active organization identity and records audit",async()=>{
 const statements:Array<{sql:string;values?:unknown[]}>=[];
 const server=createSchoolApiServer({
  db:{async query(sql:string){return {rows:sql.includes("INSERT INTO api_request_deduplication")?[{id:"77777777-7777-4777-8777-777777777777"}]:[],rowCount:1};}} as never,
  authenticate:auth(["btp.client.access.manage"]),
  async syncClient(){return {
   async query(sql:string,values?:unknown[]){
    statements.push(values===undefined?{sql}:{sql,values});
    if(sql.includes("FROM identity_organization_memberships"))return {rows:[{ok:1}],rowCount:1};
    if(sql.includes("INSERT INTO construction_client_project_access"))return {rows:[{id:"88888888-8888-4888-8888-888888888888",project_id:projectId,client_subject_id:subjectId,status:"active"}],rowCount:1};
    return {rows:[],rowCount:1};
   },release(){}
  } as never;}
 });
 const port=await listen(server);
 try{
  const response=await fetch("http://127.0.0.1:"+port+"/v1/construction/projects/"+projectId+"/client-access",{
   method:"POST",headers:{authorization:"Bearer test-session","content-type":"application/json","x-idempotency-key":"btp-client-access-0001"},
   body:JSON.stringify({clientSubjectId:subjectId,reason:"Contrat client signé et attribution confirmée"})
  });
  assert.equal(response.status,200);
  assert.ok(statements.some(q=>q.sql.includes("FROM identity_organization_memberships")&&q.values?.[0]===subjectId));
  assert.ok(statements.some(q=>q.sql.includes("INSERT INTO construction_client_access_audit")&&q.values?.[4]===subjectId));
 }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});


test("media upload completion queues an intent only after the last PUT URL expires",async()=>{
 const statements:Array<{sql:string;values?:unknown[]}>=[];
 const intentId="77777777-7777-4777-8777-777777777777";
 const now=new Date("2026-12-06T12:10:00.000Z");
 const server=createSchoolApiServer({
  db:{async query(){return {rows:[],rowCount:1};}} as never,
  authenticate:auth(["btp.media.upload.create"]),
  now:()=>now,
  objectStorage:{
   endpoint:"https://account.r2.cloudflarestorage.com",bucket:"tpay-private-media",region:"auto",
   accessKeyId:"test-access-key",secretAccessKey:"test-secret-key"
  },
  async syncClient(){
   return {
    async query(sql:string,values?:unknown[]){
     statements.push(values===undefined?{sql}:{sql,values});
     if(sql.includes("SELECT id,project_id,media_type,title,declared_mime_type")){
      return {rows:[{
       id:intentId,project_id:projectId,media_type:"photo",title:"Façade principale",
       declared_mime_type:"image/jpeg",declared_byte_size:11,
       private_object_key:"private/"+tenantId+"/"+organizationId+"/"+projectId+"/"+intentId,
       status:"created",expires_at:"2026-12-06T12:20:00.000Z",
       upload_url_expires_at:"2020-01-01T00:00:00.000Z"
      }],rowCount:1};
     }
     if(sql.includes("UPDATE construction_client_media_upload_intents"))return {rows:[],rowCount:1};
     return {rows:[],rowCount:0};
    },
    release(){}
   } as never;
  }
 });
 const port=await listen(server);
 try{
  const response=await fetch("http://127.0.0.1:"+port+"/v1/construction/media-upload-intents/"+intentId+"/complete",{
   method:"POST",
   headers:{authorization:"Bearer test-session","content-type":"application/json","x-idempotency-key":"btp-media-complete-0001"},
   body:"{}"
  });
  const textBody=await response.text();
  assert.equal(response.status,200,textBody);
  assert.match(textBody,/"status":"uploaded"/);
  assert.match(textBody,/"verification":"pending"/);
  assert.equal(textBody.includes("private/"),false);
  const updates=statements.filter(item=>item.sql.includes("UPDATE construction_client_media_upload_intents"));
  assert.equal(updates.length,1);
  assert.match(updates[0]!.sql,/status='uploaded'/);
  assert.match(updates[0]!.sql,/upload_url_expires_at<=clock_timestamp\(\)/);
 }finally{
  await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
 }
});


test("verified media is published transactionally and the private object key is never returned",async()=>{
 const statements:Array<{sql:string;values?:unknown[]}>=[];
 const uploadIntentId="99999999-9999-4999-8999-999999999999";
 const publicationId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
 const objectKey="private/"+tenantId+"/"+organizationId+"/"+projectId+"/"+uploadIntentId;
 const server=createSchoolApiServer({
  db:{async query(){return {rows:[],rowCount:1}}} as never,
  authenticate:auth(["btp.client.media.publish"]),
  async syncClient(){return {
   async query(sql:string,values?:unknown[]){
    statements.push(values===undefined?{sql}:{sql,values});
    if(sql.includes("SELECT id,project_id,media_type,title,private_object_key,actual_mime_type")){
     return {rows:[{id:uploadIntentId,project_id:projectId,media_type:"photo",title:"Façade",private_object_key:objectKey,actual_mime_type:"image/jpeg",actual_byte_size:11,sha256:"a".repeat(64)}],rowCount:1};
    }
    if(sql.includes("SELECT id,status FROM construction_client_media_publications"))return {rows:[],rowCount:0};
    if(sql.includes("UPDATE construction_client_media_publications"))return {rows:[{id:publicationId}],rowCount:1};
    return {rows:[],rowCount:1};
   },release(){}
  } as never;}
 });
 const port=await listen(server);
 try{
  const response=await fetch("http://127.0.0.1:"+port+"/v1/construction/projects/"+projectId+"/media/"+uploadIntentId+"/publish",{
   method:"POST",headers:{authorization:"Bearer test-session","content-type":"application/json"},
   body:JSON.stringify({title:"Façade principale",caption:"Vue du côté nord"})
  });
  const body=await response.text();
  assert.equal(response.status,201,body);
  const envelope=JSON.parse(body) as {data:{publicationId:string}};
  assert.match(envelope.data.publicationId,/^[0-9a-f-]{36}$/i);
  const insert=statements.find(q=>q.sql.includes("INSERT INTO construction_client_media_publications"));
  assert.equal(insert?.values?.[0],envelope.data.publicationId);
  assert.equal(body.includes(objectKey),false);
  assert.ok(statements.some(q=>q.sql.includes("set_config('tpay.media_publication_context','server_publish',true)")));
  assert.ok(statements.some(q=>q.sql.includes("INSERT INTO construction_client_media_publications")&&q.values?.[5]===uploadIntentId));
  assert.ok(statements.some(q=>q.sql.includes("UPDATE construction_client_media_publications SET status='published'")));
 }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});

test("client media streaming rechecks the active project grant before reading private storage",async()=>{
 const mediaId="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
 const objectKey="private/"+tenantId+"/"+organizationId+"/"+projectId+"/verified-object";
 const bytes=new Uint8Array([0xff,0xd8,0xff,0xe0]);
 let storageReads=0;
 const server=createSchoolApiServer({
  db:{async query(){return {rows:[],rowCount:1}}} as never,
  authenticate:auth(["btp.client.portal.read"]),
  objectStorage:{endpoint:"https://account.r2.cloudflarestorage.com",bucket:"tpay-private-media",region:"auto",accessKeyId:"test-access-key",secretAccessKey:"test-secret-key"},
  objectStorageFetcher:async()=>{storageReads++;return new Response(bytes,{status:200});},
  async syncClient(){return {
   async query(sql:string){
    if(sql.includes("FROM construction_client_media_publications m")){
     assert.match(sql,/m.status='published'/);
     assert.match(sql,/u.scanner_verdict='clean'/);
     assert.match(sql,/a.status='active'/);
     assert.match(sql,/a.revoked_at IS NULL/);
     return {rows:[{private_object_key:objectKey,detected_mime_type:"image/jpeg",byte_size:4}],rowCount:1};
    }
    return {rows:[],rowCount:1};
   },release(){}
  } as never;}
 });
 const port=await listen(server);
 try{
  const response=await fetch("http://127.0.0.1:"+port+"/v1/construction/client/media/"+mediaId+"/content",{headers:{authorization:"Bearer test-session"}});
  assert.equal(response.status,200);
  assert.equal(response.headers.get("content-type"),"image/jpeg");
  assert.equal(response.headers.get("cache-control"),"private, no-store, max-age=0");
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()),bytes);
  assert.equal(storageReads,1);
 }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});

test("revoked client project grant blocks media bytes before storage is contacted",async()=>{
 let storageReads=0;
 const server=createSchoolApiServer({
  db:{async query(){return {rows:[],rowCount:1}}} as never,
  authenticate:auth(["btp.client.portal.read"]),
  objectStorage:{endpoint:"https://account.r2.cloudflarestorage.com",bucket:"tpay-private-media",region:"auto",accessKeyId:"test-access-key",secretAccessKey:"test-secret-key"},
  objectStorageFetcher:async()=>{storageReads++;return new Response(new Uint8Array([1]),{status:200});},
  async syncClient(){return {
   async query(sql:string){
    if(sql.includes("FROM construction_client_media_publications m"))return {rows:[],rowCount:0};
    return {rows:[],rowCount:1};
   },release(){}
  } as never;}
 });
 const port=await listen(server);
 try{
  const response=await fetch("http://127.0.0.1:"+port+"/v1/construction/client/media/cccccccc-cccc-4ccc-8ccc-cccccccccccc/content",{headers:{authorization:"Bearer test-session"}});
  assert.equal(response.status,404);
  assert.equal(storageReads,0);
 }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});


test("private client media honors bounded authenticated byte ranges",async()=>{
 const mediaId="dddddddd-dddd-4ddd-8ddd-dddddddddddd";
 const objectKey="private/"+tenantId+"/"+organizationId+"/"+projectId+"/verified-video";
 let storageReads=0;
 let forwardedRange:string|undefined;
 const server=createSchoolApiServer({
  db:{async query(){return {rows:[],rowCount:1}}} as never,
  authenticate:auth(["btp.client.portal.read"]),
  objectStorage:{endpoint:"https://account.r2.cloudflarestorage.com",bucket:"tpay-private-media",region:"auto",accessKeyId:"test-access-key",secretAccessKey:"test-secret-key"},
  objectStorageFetcher:async(_url,init)=>{
   storageReads++;
   forwardedRange=new Headers(init?.headers).get("range")??undefined;
   return new Response(new Uint8Array([0xd8,0xff,0xe0]),{
    status:206,headers:{"content-type":"video/mp4","content-length":"3","content-range":"bytes 1-3/4"}
   });
  },
  async syncClient(){return {
   async query(sql:string){
    if(sql.includes("FROM construction_client_media_publications m"))return {rows:[{private_object_key:objectKey,detected_mime_type:"video/mp4",byte_size:4}],rowCount:1};
    return {rows:[],rowCount:1};
   },release(){}
  } as never;}
 });
 const port=await listen(server);
 try{
  const response=await fetch("http://127.0.0.1:"+port+"/v1/construction/client/media/"+mediaId+"/content",{
   headers:{authorization:"Bearer test-session",range:"bytes=1-99"}
  });
  assert.equal(response.status,206);
  assert.equal(forwardedRange,"bytes=1-3");
  assert.equal(response.headers.get("content-range"),"bytes 1-3/4");
  assert.equal(response.headers.get("content-length"),"3");
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()),new Uint8Array([0xd8,0xff,0xe0]));
  assert.equal(storageReads,1);
 }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});

test("private client media rejects multiple ranges before private storage access",async()=>{
 let storageReads=0;
 const server=createSchoolApiServer({
  db:{async query(){return {rows:[],rowCount:1}}} as never,
  authenticate:auth(["btp.client.portal.read"]),
  objectStorage:{endpoint:"https://account.r2.cloudflarestorage.com",bucket:"tpay-private-media",region:"auto",accessKeyId:"test-access-key",secretAccessKey:"test-secret-key"},
  objectStorageFetcher:async()=>{storageReads++;return new Response(new Uint8Array([1]),{status:200});},
  async syncClient(){return {
   async query(sql:string){
    if(sql.includes("FROM construction_client_media_publications m"))return {rows:[{private_object_key:"private/video",detected_mime_type:"video/mp4",byte_size:4}],rowCount:1};
    return {rows:[],rowCount:1};
   },release(){}
  } as never;}
 });
 const port=await listen(server);
 try{
  const response=await fetch("http://127.0.0.1:"+port+"/v1/construction/client/media/dddddddd-dddd-4ddd-8ddd-dddddddddddd/content",{
   headers:{authorization:"Bearer test-session",range:"bytes=0-1,2-3"}
  });
  assert.equal(response.status,416);
  assert.equal(response.headers.get("content-range"),"bytes */4");
  assert.equal(storageReads,0);
 }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});
