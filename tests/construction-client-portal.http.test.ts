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


test("media upload completion inspects private object bytes and moves intent only to quarantine",async()=>{
 const statements:Array<{sql:string;values?:unknown[]}>=[];
 let clientNumber=0;
 const intentId="77777777-7777-4777-8777-777777777777";
 const now=new Date("2026-12-06T12:10:00.000Z");
 const objectBytes=new Uint8Array([0xff,0xd8,0xff,0xe0,0x00,0x10,0x4a,0x46,0x49,0x46,0x00]);
 const server=createSchoolApiServer({
  db:{async query(){return {rows:[],rowCount:1};}} as never,
  authenticate:auth(["btp.media.upload.create"]),
  now:()=>now,
  objectStorage:{
   endpoint:"https://account.r2.cloudflarestorage.com",bucket:"tpay-private-media",region:"auto",
   accessKeyId:"test-access-key",secretAccessKey:"test-secret-key"
  },
  objectStorageFetcher:async()=>new Response(objectBytes,{status:200,headers:{"content-length":String(objectBytes.length)}}),
  async syncClient(){
   clientNumber++;
   return {
    async query(sql:string,values?:unknown[]){
     statements.push(values===undefined?{sql}:{sql,values});
     if(sql.includes("SELECT id,project_id,media_type,title,declared_mime_type")){
      return {rows:[{
       id:intentId,project_id:projectId,media_type:"photo",title:"Façade principale",
       declared_mime_type:"image/jpeg",declared_byte_size:objectBytes.length,
       private_object_key:"private/"+tenantId+"/"+organizationId+"/"+projectId+"/"+intentId,
       status:"created",expires_at:"2026-12-06T12:20:00.000Z",
       upload_url_expires_at:"2026-12-06T12:02:00.000Z"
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
  assert.equal(response.status,200);
  const textBody=await response.text();
  assert.match(textBody,/"status":"quarantined"/);
  assert.equal(textBody.includes("private/"),false);
  const updates=statements.filter(item=>item.sql.includes("UPDATE construction_client_media_upload_intents"));
  assert.equal(updates.length,2);
  assert.match(updates[0]!.sql,/status='uploaded'/);
  assert.match(updates[1]!.sql,/status='quarantined'/);
  assert.ok(updates[1]!.values?.includes("image/jpeg"));
  assert.ok(updates[1]!.values?.some(value=>typeof value==="string"&&/^[a-f0-9]{64}$/.test(value)));
 }finally{
  await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
 }
});
