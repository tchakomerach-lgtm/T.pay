import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { createSchoolApiServer } from "../packages/education/src/education-http.js";

function auth(){
 return {principal:{userId:"teacher-1",organizationId:"org-1",permissions:["member.manage","org.read"] as const,sessionId:"s1"},tenantId:"tenant-1",session:{sessionId:"s1",userId:"teacher-1",organizationId:"org-1",createdAt:0,expiresAt:Date.now()+60000,assurance:"standard" as const}};
}
function db(){
 const rows:any[]=[];
 return {rows,async query(sql:string,values?:unknown[]){ if(sql.includes("SELECT actor_id"))return {rows:[{actor_id:"teacher-1",organization_id:"org-1",kind:"TEACHER",active:true,data:{display_name:"Teacher"},version:1,updated_at:new Date().toISOString()}],rowCount:1}; return {rows:[],rowCount:0}; }};
}
test("School HTTP actor route enforces auth context and returns versioned contract",async()=>{
 const server=createSchoolApiServer({db:db() as any,authenticate:async()=>auth(),syncClient:()=>({query:async()=>({rows:[],rowCount:0})}) as any});
 await new Promise<void>(resolve=>server.listen(0,resolve));
 const port=(server.address() as any).port;
 const res=await fetch(`http://127.0.0.1:${port}/v1/education/actors/teacher-1`);
 const body=await res.json() as any;
 assert.equal(res.status,200,JSON.stringify(body)); assert.equal(body.ok,true); assert.equal(body.version,"v1"); assert.equal(body.data.actor_id,"teacher-1");
 server.closeAllConnections(); await new Promise<void>(resolve=>server.close(()=>resolve()));
});
test("School HTTP rejects mutation without idempotency key",async()=>{
 const server=createSchoolApiServer({db:db() as any,authenticate:async()=>auth(),syncClient:()=>({query:async()=>({rows:[],rowCount:0})}) as any});
 await new Promise<void>(resolve=>server.listen(0,resolve)); const port=(server.address() as any).port;
 const res=await fetch(`http://127.0.0.1:${port}/v1/education/attendance`,{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
 assert.equal(res.status,400); const body=await res.json() as any; assert.equal(body.code,"API_IDEMPOTENCY_KEY_INVALID"); await new Promise<void>(resolve=>server.close(()=>resolve()));
});


test("P047 HTTP rejects oversized payloads and malformed realtime cursors",async()=>{
 const server=createSchoolApiServer({db:db() as any,authenticate:async()=>auth(),syncClient:()=>({query:async()=>({rows:[],rowCount:0})}) as any,realtime:{subscribe(){throw new Error("unexpected-subscribe");}} as any,realtimeStore:{replay:async()=>{throw new Error("unexpected-replay");}} as any});
 await new Promise<void>(resolve=>server.listen(0,resolve)); const port=(server.address() as any).port;
 try{
  const oversized=await fetch(`http://127.0.0.1:${port}/v1/education/attendance`,{method:"POST",headers:{"content-type":"application/json","x-idempotency-key":"047-large"},body:JSON.stringify({blob:"x".repeat(1024*1024+1)})});
  assert.equal(oversized.status,413); const oversizedBody=await oversized.json() as any; assert.equal(oversizedBody.code,"PAYLOAD_TOO_LARGE");
  const malformed=await fetch(`http://127.0.0.1:${port}/v1/education/events/stream`,{headers:{"last-event-id":"not-a-sequence"}});
  assert.equal(malformed.status,400);
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

test("P048 fortress HTTP boundaries emit security headers and reject malformed control metadata",async()=>{
 const server=createSchoolApiServer({db:db() as any,authenticate:async()=>auth(),syncClient:()=>({query:async()=>({rows:[],rowCount:0})}) as any});
 await new Promise<void>(resolve=>server.listen(0,resolve)); const port=(server.address() as any).port;
 try{
  const ok=await fetch(`http://127.0.0.1:${port}/v1/education/actors/teacher-1`);
  assert.equal(ok.status,200);
  assert.equal(ok.headers.get("x-content-type-options"),"nosniff");
  assert.equal(ok.headers.get("cache-control"),"no-store");
  assert.equal(ok.headers.get("referrer-policy"),"no-referrer");
  assert.equal(ok.headers.get("strict-transport-security"),"max-age=31536000; includeSubDomains");

  const badContentType=await fetch(`http://127.0.0.1:${port}/v1/education/attendance`,{method:"POST",headers:{"content-type":"text/plain","x-idempotency-key":"p048-content-type"},body:"{}"});
  assert.equal(badContentType.status,400);

  const badKey=await fetch(`http://127.0.0.1:${port}/v1/education/attendance`,{method:"POST",headers:{"content-type":"application/json","x-idempotency-key":"bad key"},body:"{}"});
  assert.equal(badKey.status,400);

  const badCorrelation=await fetch(`http://127.0.0.1:${port}/v1/education/actors/teacher-1`,{headers:{"x-correlation-id":"bad correlation id"}});
  assert.equal(badCorrelation.status,400);
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});


test("P049 fortress request envelope rejects oversized URL/header and emits hardened SSE headers",async()=>{
 const server=createSchoolApiServer({db:db() as any,authenticate:async()=>auth(),syncClient:()=>({query:async()=>({rows:[],rowCount:0})}) as any,realtime:{subscribe(){return ()=>{};},ack(){}} as any});
 await new Promise<void>(resolve=>server.listen(0,resolve)); const port=(server.address() as any).port;
 try{
  const longUrl=await fetch(`http://127.0.0.1:${port}/v1/education/actors/teacher-1?${"x".repeat(2048)}`);
  assert.equal(longUrl.status,400);

  const longHeader=await fetch(`http://127.0.0.1:${port}/v1/education/actors/teacher-1`,{headers:{"x-correlation-id":"a".repeat(4097)}});
  assert.equal(longHeader.status,400);

  const oversizedLength=await fetch(`http://127.0.0.1:${port}/v1/education/attendance`,{method:"POST",headers:{"content-type":"application/json","x-idempotency-key":"p049-length"},body:JSON.stringify({blob:"x".repeat(1024*1024+1)})});
  assert.equal(oversizedLength.status,413); const oversizedLengthBody=await oversizedLength.json() as any; assert.equal(oversizedLengthBody.code,"PAYLOAD_TOO_LARGE");

  const sse=await fetch(`http://127.0.0.1:${port}/v1/education/events/stream`,{headers:{accept:"text/event-stream"}});
  assert.equal(sse.status,200);
  assert.equal(sse.headers.get("x-content-type-options"),"nosniff");
  assert.equal(sse.headers.get("x-frame-options"),"DENY");
  assert.equal(sse.headers.get("cross-origin-resource-policy"),"same-origin");
  sse.body?.cancel();
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});


test("Community MF portfolio API binds the authenticated actor and tenant scope",async()=>{
 const calls:any[]=[];
 const scopedClient={
  async query(sql:string,values:any[]=[]){
   calls.push({sql,values});
   if(sql.includes("SELECT id,role,actor_id FROM community_tontine_mf_access"))return {rows:[{id:"grant-1",role:"portfolio_manager",actor_id:"teacher-1"}],rowCount:1};
   if(sql.includes("WITH scoped_group AS"))return {rows:[{tontine_group_id:"11111111-1111-4111-8111-111111111111",microfinance_id:"22222222-2222-4222-8222-222222222222",currency:"XOF",active_members:3,due_minor:"1500",confirmed_minor:"500",pending_minor:"1000",missed_count:0,scheduled_minor:"5000",eligible_minor:"0",exception_count:0}],rowCount:1};
   return {rows:[],rowCount:0};
  },
  release(){}
 };
 const server=createSchoolApiServer({
  db:{query:async()=>({rows:[],rowCount:0})} as any,
  authenticate:async()=>({...auth(),principal:{...auth().principal,permissions:["community.tontine.read"] as any}}),
  syncClient:()=>scopedClient as any
 });
 await new Promise<void>(resolve=>server.listen(0,resolve)); const port=(server.address() as any).port;
 try{
  const response=await fetch(`http://127.0.0.1:${port}/v1/community-tontine-mf/groups/11111111-1111-4111-8111-111111111111/portfolio?microfinanceId=22222222-2222-4222-8222-222222222222`);
  const body=await response.json() as any;
  assert.equal(response.status,200,JSON.stringify(body));
  assert.equal(body.data.portfolio.activeMembers,3);
  assert.equal(body.data.portfolio.confirmedContributionMinor,"500");
  assert.deepEqual(calls[1].values,["org-1"]);
  assert.deepEqual(calls[2].values,["22222222-2222-4222-8222-222222222222"]);
  assert.deepEqual(calls[3].values,["teacher-1"]);
  assert.deepEqual(calls[4].values,["org-1","11111111-1111-4111-8111-111111111111","22222222-2222-4222-8222-222222222222","teacher-1",false,false,true]);
  assert.match(calls[4].sql,/actor_id=\$4/);
  assert.match(calls[4].sql,/reconciliation_officer/);
  assert.match(calls[5].sql,/selected_microfinance_id=\$3/);
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

test("Community MF reconciliation endpoint denies portfolio-only roles",async()=>{
 const scopedClient={
  async query(sql:string){if(sql.includes("SELECT id,role,actor_id FROM community_tontine_mf_access"))return {rows:[{id:"grant-1",role:"portfolio_manager",actor_id:"teacher-1"}],rowCount:1};return {rows:[],rowCount:0};},
  release(){}
 };
 const server=createSchoolApiServer({
  db:{query:async()=>({rows:[],rowCount:0})} as any,
  authenticate:async()=>({...auth(),principal:{...auth().principal,permissions:["community.tontine.read"] as any}}),
  syncClient:()=>scopedClient as any
 });
 await new Promise<void>(resolve=>server.listen(0,resolve)); const port=(server.address() as any).port;
 try{
  const response=await fetch(`http://127.0.0.1:${port}/v1/community-tontine-mf/groups/11111111-1111-4111-8111-111111111111/reconciliation?microfinanceId=22222222-2222-4222-8222-222222222222`);
  assert.equal(response.status,403);
  const body=await response.json() as any;
  assert.equal(body.code,"API_AUTH_INSUFFICIENT");
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});


test("Community MF staff invitation API requires a persisted branch_manager grant and returns a one-time token",async()=>{
 const manager="11111111-1111-4111-8111-111111111111",org="22222222-2222-4222-8222-222222222222";
 const group="33333333-3333-4333-8333-333333333333",partner="44444444-4444-4444-8444-444444444444";
 const invited="55555555-5555-4555-8555-555555555555";
 const calls:string[]=[];
 const client:any={async query(sql:string){calls.push(sql);
   if(sql.includes("SELECT * FROM community_tontine_mf_access"))return {rows:[{id:"66666666-6666-4666-8666-666666666666",organization_id:org,tontine_group_id:group,microfinance_id:partner,actor_id:manager,role:"branch_manager",status:"active",granted_by:manager,created_at:new Date().toISOString()}],rowCount:1};
   if(sql.includes("SELECT id FROM community_tontine_mf_access"))return {rows:[{id:"66666666-6666-4666-8666-666666666666"}],rowCount:1};
   if(sql.includes("SELECT invited_membership.id AS membership_id"))return {rows:[{
     membership_id:"77777777-7777-4777-8777-777777777777",
     invited_subject_id:"88888888-8888-4888-8888-888888888888",
     invited_actor_id:invited,
     inviter_subject_id:"99999999-9999-4999-8999-999999999999",
     inviter_actor_id:manager,
     valid_from:new Date(Date.now()-60000).toISOString(),
     valid_until:new Date(Date.now()+3600000).toISOString()
   }],rowCount:1};
   return {rows:[],rowCount:0};
 },release(){}};
 const server=createSchoolApiServer({
  db:{async query(sql:string){return sql.startsWith("INSERT INTO api_request_deduplication")?{rows:[{id:"77777777-7777-4777-8777-777777777777"}],rowCount:1}:{rows:[],rowCount:1};}} as any,
  authenticate:async()=>({principal:{userId:manager,organizationId:org,permissions:["community.members.manage"] as any,sessionId:"s1"},tenantId:"tenant-1",session:{sessionId:"s1",userId:manager,organizationId:org,createdAt:0,expiresAt:Date.now()+60000,assurance:"standard"}}),
  syncClient:()=>client
 });
 await new Promise<void>(resolve=>server.listen(0,resolve));const port=(server.address() as any).port;
 try{
  const response=await fetch(`http://127.0.0.1:${port}/v1/community-tontine-mf/groups/${group}/partners/${partner}/invitations`,{
   method:"POST",headers:{"content-type":"application/json","x-idempotency-key":"mf-invite-0001"},
   body:JSON.stringify({actorId:invited,role:"kyc_officer",expiresAt:new Date(Date.now()+3600000).toISOString()})
  });
  const body=await response.json() as any;
  assert.equal(response.status,200,JSON.stringify(body));
  assert.equal(body.data.invitation.invitedActorId,invited);
  assert.equal(body.data.invitation.status,"pending");
  assert.equal(body.data.oneTimeToken.length,43);
  assert.ok(calls.some(sql=>sql.includes("INSERT INTO community_tontine_mf_invitations")));
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

test("Community MF staff invitation API rejects callers without a persisted branch_manager grant",async()=>{
 const manager="11111111-1111-4111-8111-111111111111",org="22222222-2222-4222-8222-222222222222";
 const group="33333333-3333-4333-8333-333333333333",partner="44444444-4444-4444-8444-444444444444";
 const client:any={async query(sql:string){if(sql.includes("SELECT * FROM community_tontine_mf_access"))return {rows:[],rowCount:0};return {rows:[],rowCount:0};},release(){}};
 const server=createSchoolApiServer({
  db:{async query(sql:string){return sql.startsWith("INSERT INTO api_request_deduplication")?{rows:[{id:"77777777-7777-4777-8777-777777777777"}],rowCount:1}:{rows:[],rowCount:1};}} as any,
  authenticate:async()=>({principal:{userId:manager,organizationId:org,permissions:["community.members.manage"] as any,sessionId:"s1"},tenantId:"tenant-1",session:{sessionId:"s1",userId:manager,organizationId:org,createdAt:0,expiresAt:Date.now()+60000,assurance:"standard"}}),
  syncClient:()=>client
 });
 await new Promise<void>(resolve=>server.listen(0,resolve));const port=(server.address() as any).port;
 try{
  const response=await fetch(`http://127.0.0.1:${port}/v1/community-tontine-mf/groups/${group}/partners/${partner}/invitations`,{
   method:"POST",headers:{"content-type":"application/json","x-idempotency-key":"mf-invite-0002"},
   body:JSON.stringify({actorId:"55555555-5555-4555-8555-555555555555",role:"kyc_officer",expiresAt:new Date(Date.now()+3600000).toISOString()})
  });
  const body=await response.json() as any;
  assert.equal(response.status,403);
  assert.equal(body.code,"COMMUNITY_TONTINE_MF_BRANCH_MANAGER_REQUIRED");
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});


test("Community MF invitation mutation is denied at HTTP boundary without member-management permission",async()=>{
 const org="22222222-2222-4222-8222-222222222222",group="33333333-3333-4333-8333-333333333333",partner="44444444-4444-4444-8444-444444444444";
 let clientOpened=false;
 const server=createSchoolApiServer({
  db:{async query(){return {rows:[],rowCount:0};}} as any,
  authenticate:async()=>({principal:{userId:"11111111-1111-4111-8111-111111111111",organizationId:org,permissions:["community.tontine.read"] as any,sessionId:"s1"},tenantId:"tenant-1",session:{sessionId:"s1",userId:"11111111-1111-4111-8111-111111111111",organizationId:org,createdAt:0,expiresAt:Date.now()+60000,assurance:"standard"}}),
  syncClient:()=>{clientOpened=true;return {query:async()=>({rows:[],rowCount:0}),release(){}} as any;}
 });
 await new Promise<void>(resolve=>server.listen(0,resolve));const port=(server.address() as any).port;
 try{
  const response=await fetch(`http://127.0.0.1:${port}/v1/community-tontine-mf/groups/${group}/partners/${partner}/invitations`,{
   method:"POST",headers:{"content-type":"application/json","x-idempotency-key":"mf-invite-denied-01"},
   body:JSON.stringify({actorId:"55555555-5555-4555-8555-555555555555",role:"kyc_officer",expiresAt:new Date(Date.now()+3600000).toISOString()})
  });
  const body=await response.json() as any;
  assert.equal(response.status,403);
  assert.equal(body.code,"API_AUTH_INSUFFICIENT");
  assert.equal(clientOpened,false,"HTTP permission denial occurs before opening a database workflow");
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});


test("Community MF invitation acceptance requires its dedicated permission",async()=>{
 const org="22222222-2222-4222-8222-222222222222";
 const invitation="33333333-3333-4333-8333-333333333333";
 let clientOpened=false;
 const server=createSchoolApiServer({
  db:{async query(){return {rows:[],rowCount:0};}} as any,
  authenticate:async()=>({principal:{userId:"11111111-1111-4111-8111-111111111111",organizationId:org,permissions:["community.tontine.read"] as any,sessionId:"s1"},tenantId:"tenant-1",session:{sessionId:"s1",userId:"11111111-1111-4111-8111-111111111111",organizationId:org,createdAt:0,expiresAt:Date.now()+60000,assurance:"standard"}}),
  syncClient:()=>{clientOpened=true;return {query:async()=>({rows:[],rowCount:0}),release(){}} as any;}
 });
 await new Promise<void>(resolve=>server.listen(0,resolve));const port=(server.address() as any).port;
 try{
  const response=await fetch(`http://127.0.0.1:${port}/v1/community-tontine-mf/invitations/${invitation}/accept`,{
   method:"POST",headers:{"content-type":"application/json","x-idempotency-key":"mf-accept-denied-01"},
   body:JSON.stringify({microfinanceId:"44444444-4444-4444-8444-444444444444",token:"opaque-token",consentVersion:"v1"})
  });
  const body=await response.json() as any;
  assert.equal(response.status,403);
  assert.equal(body.code,"API_AUTH_INSUFFICIENT");
  assert.equal(clientOpened,false);
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});


test("Community MF document upload fails closed when private R2 storage is not configured",async()=>{
 const managerAuth={...auth(),principal:{...auth().principal,permissions:["community.members.manage"] as any}};
 const server=createSchoolApiServer({db:db() as any,authenticate:async()=>managerAuth,syncClient:()=>({query:async()=>({rows:[],rowCount:0}),release(){}}) as any});
 await new Promise<void>(resolve=>server.listen(0,resolve));const port=(server.address() as any).port;
 try{
  const response=await fetch(`http://127.0.0.1:${port}/v1/community-tontine-mf/groups/22222222-2222-4222-8222-222222222222/partners/33333333-3333-4333-8333-333333333333/onboarding/44444444-4444-4444-8444-444444444444/documents`,{
   method:"POST",headers:{"content-type":"application/pdf","x-idempotency-key":"private-upload-key-01","x-tpay-document-type":"LICENSE"},body:"%PDF-1.7"
  });
  const body=await response.json() as any;
  assert.equal(response.status,503);
  assert.equal(body.code,"COMMUNITY_TONTINE_MF_PRIVATE_STORAGE_NOT_CONFIGURED");
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});


test("Community MF binary upload enforces the 15 MiB streaming ceiling before opening PostgreSQL",async()=>{
 const managerAuth={...auth(),principal:{...auth().principal,permissions:["community.members.manage"] as any}};
 let databaseOpened=false;
 const server=createSchoolApiServer({db:db() as any,authenticate:async()=>managerAuth,syncClient:()=>{databaseOpened=true;throw new Error("DATABASE_SHOULD_NOT_OPEN_FOR_OVERSIZE_BODY");},privateObjectStorage:{} as any});
 await new Promise<void>(resolve=>server.listen(0,resolve));const port=(server.address() as any).port;
 try{
  const oversized=new Uint8Array(15*1024*1024+1);
  const response=await fetch(`http://127.0.0.1:${port}/v1/community-tontine-mf/groups/22222222-2222-4222-8222-222222222222/partners/33333333-3333-4333-8333-333333333333/onboarding/44444444-4444-4444-8444-444444444444/documents`,{
   method:"POST",headers:{"content-type":"application/pdf","x-idempotency-key":"private-upload-key-02","x-tpay-document-type":"LICENSE"},body:oversized
  });
  const body=await response.json() as any;
  assert.equal(response.status,413);
  assert.equal(body.code,"PAYLOAD_TOO_LARGE");
  assert.equal(databaseOpened,false);
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});


test("branch-manager member permission cannot review or approve partner evidence",async()=>{
 const managerAuth={...auth(),principal:{...auth().principal,permissions:["community.members.manage"] as any}};
 let databaseOpened=false;
 const server=createSchoolApiServer({db:db() as any,authenticate:async()=>managerAuth,syncClient:()=>{databaseOpened=true;throw new Error("DATABASE_SHOULD_NOT_OPEN");}});
 await new Promise<void>(resolve=>server.listen(0,resolve));const port=(server.address() as any).port;
 try{
  const response=await fetch(`http://127.0.0.1:${port}/v1/community-tontine-mf/groups/22222222-2222-4222-8222-222222222222/partners/33333333-3333-4333-8333-333333333333/onboarding/44444444-4444-4444-8444-444444444444/approve`,{
   method:"POST",headers:{"content-type":"application/json","x-idempotency-key":"approval-denied-001"},body:JSON.stringify({reason:"Approval test"})
  });
  const body=await response.json() as any;
  assert.equal(response.status,403);
  assert.equal(body.code,"API_AUTH_INSUFFICIENT");
  assert.equal(databaseOpened,false);
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});


test("community admission decision makers can read onboarding evidence without branch-manager access",async()=>{
 const reviewerAuth={...auth(),principal:{...auth().principal,permissions:["community.admission.decide"] as any}};
 const client:any={async query(sql:string){
  if(sql.includes("FROM community_tontine_role_grants"))return {rows:[{id:"community-admin-grant"}],rowCount:1};
  if(sql.includes("FROM community_tontine_mf_partner_onboarding"))return {rows:[],rowCount:0};
  return {rows:[],rowCount:0};
 },release(){}};
 const server=createSchoolApiServer({db:db() as any,authenticate:async()=>reviewerAuth,syncClient:()=>client});
 await new Promise<void>(resolve=>server.listen(0,resolve));const port=(server.address() as any).port;
 try{
  const response=await fetch(`http://127.0.0.1:${port}/v1/community-tontine-mf/groups/22222222-2222-4222-8222-222222222222/partners/33333333-3333-4333-8333-333333333333/onboarding`);
  const body=await response.json() as any;
  assert.equal(response.status,200,JSON.stringify(body));
  assert.deepEqual(body.data.items,[]);
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});


test("community reviewer receives verified evidence bytes through a no-store HTTPS proxy, never an R2 reference",async()=>{
 const group="22222222-2222-4222-8222-222222222222",partner="33333333-3333-4333-8333-333333333333";
 const onboarding="44444444-4444-4444-8444-444444444444",document="55555555-5555-4555-8555-555555555555";
 const bytes=new TextEncoder().encode("%PDF-1.7 private evidence");
 const {createHash}=await import("node:crypto");
 const digest=createHash("sha256").update(bytes).digest("hex");
 const client:any={async query(sql:string){
  if(sql.includes("FROM community_tontine_role_grants"))return {rows:[{role:"COMMUNITY_ADMIN"}],rowCount:1};
  if(sql.includes("FROM community_tontine_mf_partner_onboarding"))return {rows:[{microfinance_id:partner,status:"UNDER_REVIEW"}],rowCount:1};
  if(sql.includes("FROM community_tontine_mf_partner_documents"))return {rows:[{private_object_ref:"r2://private-bucket/secret",sha256:digest,media_type:"application/pdf",document_type:"LICENSE"}],rowCount:1};
  return {rows:[],rowCount:0};
 },release(){}};
 const reviewer={...auth(),principal:{...auth().principal,permissions:["community.admission.decide"] as any}};
 const server=createSchoolApiServer({
  db:db() as any,authenticate:async()=>reviewer,syncClient:()=>client,
  privateObjectStorage:{async verify(){return {privateObjectRef:"r2://private-bucket/secret",sha256:digest,mediaType:"application/pdf"};},async read(){return {privateObjectRef:"r2://private-bucket/secret",sha256:digest,mediaType:"application/pdf",bytes};}} as any
 });
 await new Promise<void>(resolve=>server.listen(0,resolve));const port=(server.address() as any).port;
 try{
  const response=await fetch(`http://127.0.0.1:${port}/v1/community-tontine-mf/groups/${group}/partners/${partner}/onboarding/${onboarding}/documents/${document}/content`);
  assert.equal(response.status,200);
  assert.equal(response.headers.get("content-type"),"application/pdf");
  assert.match(response.headers.get("cache-control")??"",/no-store/);
  assert.doesNotMatch(response.headers.get("content-disposition")??"",/r2:|private-bucket/);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()),bytes);
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});


test("partner invitation acceptance requires its dedicated temporary Identity permission",async()=>{
 const ordinaryManager={...auth(),principal:{...auth().principal,permissions:["community.members.manage","community.tontine.read"] as any}};
 let databaseOpened=false;
 const server=createSchoolApiServer({db:db() as any,authenticate:async()=>ordinaryManager,syncClient:()=>{databaseOpened=true;throw new Error("DATABASE_SHOULD_NOT_OPEN_WITHOUT_ACCEPT_PERMISSION");}});
 await new Promise<void>(resolve=>server.listen(0,resolve));const port=(server.address() as any).port;
 try{
  const response=await fetch(`http://127.0.0.1:${port}/v1/community-tontine-mf/invitations/44444444-4444-4444-8444-444444444444/accept`,{
   method:"POST",headers:{"content-type":"application/json","x-idempotency-key":"invite-accept-deny-01"},
   body:JSON.stringify({microfinanceId:"33333333-3333-4333-8333-333333333333",token:"one-time-token",consentVersion:"consent-v1"})
  });
  const body=await response.json() as any;
  assert.equal(response.status,403);
  assert.equal(body.code,"API_AUTH_INSUFFICIENT");
  assert.equal(databaseOpened,false,"ordinary member-management permission must not grant invitation acceptance");
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

test("Community MF document upload rejects unauthorized actors before opening PostgreSQL or private storage",async()=>{
 const unauthorized=auth();
 let databaseOpened=false;
 let storageTouched=false;
 const server=createSchoolApiServer({
  db:db() as any,
  authenticate:async()=>unauthorized,
  syncClient:()=>{databaseOpened=true;throw new Error("DATABASE_MUST_NOT_OPEN_FOR_UNAUTHORIZED_UPLOAD");},
  privateObjectStorage:{async upload(){storageTouched=true;throw new Error("PRIVATE_STORAGE_MUST_NOT_BE_TOUCHED");}} as any
 });
 await new Promise<void>(resolve=>server.listen(0,resolve));
 const port=(server.address() as any).port;
 try{
  const response=await fetch(`http://127.0.0.1:${port}/v1/community-tontine-mf/groups/22222222-2222-4222-8222-222222222222/partners/33333333-3333-4333-8333-333333333333/onboarding/44444444-4444-4444-8444-444444444444/documents`,{
   method:"POST",
   headers:{"content-type":"application/pdf","x-idempotency-key":"unauthorized-upload-01","x-tpay-document-type":"LICENSE"},
   body:"%PDF-1.7"
  });
  const body=await response.json() as any;
  assert.equal(response.status,403);
  assert.equal(body.code,"API_AUTH_INSUFFICIENT");
  assert.equal(databaseOpened,false,"authorization must run before opening the PostgreSQL workflow");
  assert.equal(storageTouched,false,"unauthorized uploads must never reach private object storage");
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

test("Community MF document upload completes through HTTP, private storage and fenced PostgreSQL finalization",async()=>{
 const group="22222222-2222-4222-8222-222222222222";
 const partner="33333333-3333-4333-8333-333333333333";
 const onboarding="44444444-4444-4444-8444-444444444444";
 const organization="11111111-1111-4111-8111-111111111111",actor="99999999-9999-4999-8999-999999999999",tenant="tenant-1";
 const intentId="55555555-5555-4555-8555-555555555555";
 const attemptId="66666666-6666-4666-8666-666666666666";
 let finalizedDocumentId:string|undefined;
 const privateRef="r2://private-test/community-tontine-mf/private-scope/object";
 const bytes=new TextEncoder().encode("%PDF-1.7 private evidence fixture");
 const sha256=createHash("sha256").update(bytes).digest("hex");
 const intent:any={id:intentId,status:"RESERVED",request_fingerprint:"",upload_attempt_id:null,lease_expires_at:null,private_object_ref:null,content_sha256:null,actual_size_bytes:null,media_type:"application/pdf"};
 const reconciliation:any={state:"ALLOCATED"};
 const calls:string[]=[];
 let storageUploads=0,releases=0;
 const client:any={
  async query(sql:string,values:any[]=[]){
   calls.push(sql);
   if(sql==="BEGIN"||sql==="COMMIT"||sql==="ROLLBACK"||sql.startsWith("SELECT set_config("))return {rows:[],rowCount:0};
   if(sql.includes("INSERT INTO community_tontine_mf_partner_upload_intents")){
    intent.request_fingerprint=values[7];intent.media_type=values[9];intent.actual_size_bytes=values[10];return {rows:[],rowCount:1};
   }
   if(sql.includes("SELECT id,status,request_fingerprint")&&sql.includes("idempotency_key=$3")){
    return {rows:[{...intent}],rowCount:1};
   }
   if(sql.includes("SET status='EXPIRED'"))return {rows:[],rowCount:0};
   if(sql.includes("SET status='UPLOADING'")){
    intent.status="UPLOADING";intent.upload_attempt_id=values[5];intent.lease_expires_at=new Date(Date.now()+300000);
    return {rows:[{...intent}],rowCount:1};
   }
   if(sql.includes("INSERT INTO community_tontine_mf_upload_reconciliation")){
    reconciliation.state="ALLOCATED";return {rows:[{id:"88888888-8888-4888-8888-888888888888"}],rowCount:1};
   }
   if(sql.includes("SET status='UPLOADED'")){
    intent.status="UPLOADED";intent.private_object_ref=values[6];intent.content_sha256=values[7];intent.actual_size_bytes=values[8];
    return {rows:[{id:intentId}],rowCount:1};
   }
   if(sql.includes("SET state='VERIFIED'")){
    reconciliation.state="VERIFIED";return {rows:[{id:"88888888-8888-4888-8888-888888888888"}],rowCount:1};
   }
   if(sql.includes("SELECT id,status,request_fingerprint")&&sql.includes("FOR UPDATE")){
    return {rows:[{...intent}],rowCount:1};
   }
   if(sql.includes("INSERT INTO community_tontine_mf_partner_documents")){
    finalizedDocumentId=String(values[0]);return {rows:[{id:finalizedDocumentId}],rowCount:1};
   }
   if(sql.includes("SET status='FINALIZED'")){
    intent.status="FINALIZED";return {rows:[{id:intentId}],rowCount:1};
   }
   if(sql.includes("SET state='FINALIZED'")){
    reconciliation.state="FINALIZED";return {rows:[{id:"88888888-8888-4888-8888-888888888888"}],rowCount:1};
   }
   throw new Error("UNEXPECTED_UPLOAD_SQL: "+sql);
  },
  release(){releases++;}
 };
 const server=createSchoolApiServer({
  db:db() as any,
  authenticate:async()=>{const base=auth();return {...base,tenantId:tenant,principal:{...base.principal,organizationId:organization,userId:actor,permissions:["community.members.manage"] as any},session:{...base.session,organizationId:organization,userId:actor}};},
  syncClient:()=>client,
  privateObjectStorage:{async upload(input:any){
   storageUploads++;
   await input.onObjectAllocated?.(privateRef);
   return {privateObjectRef:privateRef,sha256,mediaType:"application/pdf"};
  }} as any
 });
 await new Promise<void>(resolve=>server.listen(0,resolve));
 const port=(server.address() as any).port;
 try{
  const response=await fetch(`http://127.0.0.1:${port}/v1/community-tontine-mf/groups/${group}/partners/${partner}/onboarding/${onboarding}/documents`,{
   method:"POST",
   headers:{"content-type":"application/pdf","x-idempotency-key":"http-upload-happy-path-01","x-tpay-document-type":"LICENSE"},
   body:bytes
  });
  const textBody=await response.text();
  const body=JSON.parse(textBody) as any;
  assert.equal(response.status,201,textBody);
  assert.equal(body.ok,true);
  assert.equal(body.data.document.id,finalizedDocumentId);
  assert.equal(body.data.document.status,"FINALIZED");
  assert.equal(body.data.document.replayed,false);
  assert.doesNotMatch(textBody,/r2:\/\/|private-test|private_object_ref|upload_attempt_id/i);
  assert.equal(storageUploads,1);
  assert.equal(releases,1);
  assert.equal(intent.status,"FINALIZED");
  assert.equal(reconciliation.state,"FINALIZED");
  assert.ok(calls.some(sql=>sql.includes("INSERT INTO community_tontine_mf_upload_reconciliation")));
  assert.ok(calls.some(sql=>sql.includes("INSERT INTO community_tontine_mf_partner_documents")));
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

