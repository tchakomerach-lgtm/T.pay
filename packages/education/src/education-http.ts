import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { assertAuthorized } from "../../security/src/authorization.js";
import type { Principal, Permission } from "../../security/src/policy.js";
import { assertSessionActive, assertSessionOrganization, type OrganizationSession } from "../../security/src/session.js";
import { authorizeRoute } from "../../api-gateway/src/policy.js";
import { buildApiError, buildApiSuccess } from "../../api-gateway/src/api-contract.js";
import { canonicalRequestHash, newCorrelationId, ApiGatewayRepository, type ApiDb } from "../../api-gateway/src/repository.js";
import { PostgresEducationSyncStore } from "./postgres-sync-fabric.js";
import { computeSyncPayloadHash } from "./sync-fabric.js";
import { SchoolRealtimeHub, toSseMessage, type SchoolRealtimeEvent } from "./school-realtime.js";
import { PostgresSchoolRealtimeStore } from "./postgres-realtime-store.js";
import type { SchoolRealtimeMessage } from "./school-realtime.js";
import { reconcileAttendance, claimWorkItem, resolveWorkItem, type AttendanceRecord, type WorkItem } from "./school-operations.js";
import { assignService, transitionService, type ActorRef, type ServiceRequest } from "./actor-services.js";
import { PostgresCommunityTontineMfAccessRepository } from "../../microfinance/src/community-tontine-mf-repositories.js";
import { CommunityTontineMfStaffProvisioningService, PostgresCommunityTontineMfProvisioningRepository } from "../../microfinance/src/community-tontine-mf-provisioning.js";
import { CommunityTontineMfPartnerUploadService, PostgresCommunityTontineMfPartnerUploadRepository } from "../../microfinance/src/community-tontine-mf-partner-upload.js";
import type { CloudflareR2PrivateObjectStorage } from "../../microfinance/src/cloudflare-r2-private-object-storage.js";
import { CommunityTontineMfPartnerOnboardingService, PostgresCommunityTontineMfPartnerOnboardingRepository } from "../../microfinance/src/community-tontine-mf-partner-onboarding.js";

export interface SchoolAuthContext { principal: Principal; session: OrganizationSession; tenantId: string; }
export interface SchoolApiDependencies {
  db: ApiDb & { query(sql:string,values?:unknown[]):Promise<{rows:Record<string,unknown>[];rowCount:number|null}> };
  authenticate(request: IncomingMessage): Promise<SchoolAuthContext>;
  syncClient(): ConstructorParameters<typeof PostgresEducationSyncStore>[0] | Promise<ConstructorParameters<typeof PostgresEducationSyncStore>[0]>;
  now?: () => Date;
  realtime?: SchoolRealtimeHub;
  realtimeStore?: Pick<PostgresSchoolRealtimeStore,"replay"|"append">;
  corsOrigins?: readonly string[];
  privateObjectStorage?: CloudflareR2PrivateObjectStorage;
}
const CORRELATION_ID=/^[A-Za-z0-9._:-]{1,128}$/;
const IDEMPOTENCY_KEY=/^[A-Za-z0-9._:-]{12,128}$/;
const MAX_URL_LENGTH=2048;
const MAX_HEADER_VALUE_LENGTH=4096;
const MAX_BODY_BYTES=1024*1024;
const MAX_PRIVATE_UPLOAD_BYTES=15*1024*1024;
const setSecurityHeaders=(res:ServerResponse)=>{
  res.setHeader("x-content-type-options","nosniff");
  res.setHeader("referrer-policy","no-referrer");
  res.setHeader("permissions-policy","camera=(), microphone=(), geolocation=()");
  res.setHeader("x-frame-options","DENY");
  res.setHeader("cross-origin-resource-policy","same-origin");
  res.setHeader("cross-origin-opener-policy","same-origin");
  res.setHeader("x-permitted-cross-domain-policies","none");
  res.setHeader("strict-transport-security","max-age=31536000; includeSubDomains");
};
const json=(res:ServerResponse,status:number,body:unknown,correlationId:string)=>{
  if(res.headersSent||res.writableEnded)return false;
  const data=JSON.stringify(body);
  res.statusCode=status;
  res.setHeader("content-type","application/json; charset=utf-8");
  res.setHeader("x-correlation-id",correlationId);
  res.setHeader("cache-control","no-store");
  res.setHeader("pragma","no-cache");
  res.setHeader("x-content-type-options","nosniff");
  res.setHeader("referrer-policy","no-referrer");
  res.setHeader("permissions-policy","camera=(), microphone=(), geolocation=()");
  res.setHeader("x-frame-options","DENY");
  res.setHeader("cross-origin-resource-policy","same-origin");
  res.setHeader("cross-origin-opener-policy","same-origin");
  res.setHeader("x-permitted-cross-domain-policies","none");
  res.setHeader("strict-transport-security","max-age=31536000; includeSubDomains");
  res.setHeader("connection","close");
  res.end(data);
  return true;
};
async function readBody(req:IncomingMessage):Promise<string>{
  const declaredLength=String(req.headers["content-length"]??"").trim();
  if(declaredLength){
    if(!/^\d+$/.test(declaredLength))throw new Error("CONTENT_LENGTH_INVALID");
    if(Number(declaredLength)>MAX_BODY_BYTES)throw new Error("PAYLOAD_TOO_LARGE");
  }
  let out="",size=0;
  for await(const chunk of req){
    size+=Buffer.byteLength(chunk as string);
    if(size>MAX_BODY_BYTES)throw new Error("PAYLOAD_TOO_LARGE");
    out+=chunk;
  }
  return out;
}
async function readBinaryBody(req:IncomingMessage):Promise<Uint8Array>{
  const declaredLength=String(req.headers["content-length"]??"").trim();
  if(declaredLength){
    if(!/^\d+$/.test(declaredLength))throw new Error("CONTENT_LENGTH_INVALID");
    const length=Number(declaredLength);
    if(!Number.isSafeInteger(length))throw new Error("CONTENT_LENGTH_INVALID");
    if(length>MAX_PRIVATE_UPLOAD_BYTES)throw new Error("PAYLOAD_TOO_LARGE");
  }
  const chunks:Buffer[]=[];let total=0;
  for await(const chunk of req){
    const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
    total+=bytes.byteLength;
    if(total>MAX_PRIVATE_UPLOAD_BYTES)throw new Error("PAYLOAD_TOO_LARGE");
    chunks.push(bytes);
  }
  if(declaredLength&&Number(declaredLength)!==total)throw new Error("CONTENT_LENGTH_MISMATCH");
  if(total<1)throw new Error("COMMUNITY_TONTINE_MF_PRIVATE_OBJECT_SIZE_INVALID");
  return new Uint8Array(Buffer.concat(chunks,total));
}
const parse=(s:string)=>s?JSON.parse(s):{};
function route(path:string){
 const parts=path.split("/").filter(Boolean);
 if(parts[0]!=="v1")return null;
 if(parts[1]==="community-tontine-mf"){
   if(parts[2]==="groups"&&parts[3]&&parts[4]==="partners"&&parts[5]){
     if(parts.length===7&&parts[6]==="invitations")return ["community-mf-invite",parts[3],parts[5]] as const;
     if(parts.length===9&&parts[6]==="invitations"&&parts[8]==="revoke")return ["community-mf-invitation",parts[3],parts[5],parts[7]] as const;
     if(parts.length===7&&parts[6]==="onboarding")return ["community-mf-onboarding-list",parts[3],parts[5]] as const;
     if(parts.length===8&&parts[6]==="onboarding"&&parts[7]==="drafts")return ["community-mf-onboarding-create",parts[3],parts[5]] as const;
     if(parts.length===9&&parts[6]==="onboarding"&&parts[7]&&parts[8]==="contract")return ["community-mf-contract-attach",parts[3],parts[5],parts[7]] as const;
     if(parts.length===9&&parts[6]==="onboarding"&&parts[7]&&parts[8]==="submit")return ["community-mf-onboarding-submit",parts[3],parts[5],parts[7]] as const;
     if(parts.length===9&&parts[6]==="onboarding"&&parts[7]&&["start-review","approve","reject","suspend","revoke"].includes(parts[8]??""))return ["community-mf-onboarding-"+parts[8],parts[3],parts[5],parts[7]] as const;
     if(parts.length===11&&parts[6]==="onboarding"&&parts[7]&&parts[8]==="documents"&&parts[9]&&parts[10]==="content")return ["community-mf-document-content",parts[3],parts[5],parts[7],parts[9]] as const;
     if(parts.length===11&&parts[6]==="onboarding"&&parts[7]&&parts[8]==="documents"&&parts[9]&&parts[10]==="review")return ["community-mf-document-review",parts[3],parts[5],parts[7],parts[9]] as const;
     if(parts.length===8&&parts[6]==="onboarding"&&parts[7])return ["community-mf-onboarding-detail",parts[3],parts[5],parts[7]] as const;
     if(parts.length===9&&parts[6]==="onboarding"&&parts[7]&&parts[8]==="documents")return ["community-mf-document-upload",parts[3],parts[5],parts[7]] as const;
     if(parts.length===9&&parts[6]==="access"&&parts[8]==="revoke")return ["community-mf-access-revoke",parts[3],parts[5],parts[7]] as const;
   }
   if(parts[2]==="invitations"&&parts[3]&&parts[4]==="accept"&&parts.length===5)return ["community-mf-accept",parts[3]] as const;
   if(parts[2]==="groups"&&parts[3]&&parts.length===5&&["portfolio","reconciliation"].includes(parts[4]??""))return ["community-mf-"+parts[4],parts[3]] as const;
 }
 if(parts[1]==="tontine"&&parts[2]==="groups"){
   if(parts.length===3)return ["tontine-groups"] as const;
   if(parts.length===5&&parts[3]&&parts[4]==="commission-policies")return ["tontine-commission",parts[3]] as const;
   if(parts.length===5&&parts[3]&&parts[4]==="roles")return ["tontine-role",parts[3]] as const;
   if(parts.length===5&&parts[3]&&parts[4]==="promotions")return ["tontine-promotion",parts[3]] as const;
   if(parts.length===7&&parts[3]&&parts[4]==="protection-policies"&&parts[5]&&["verify-insurer","approve","activate"].includes(parts[6]??""))return ["tontine-protection-governance",parts[3],parts[5],parts[6]] as const;
   if(parts.length===5&&parts[3]&&parts[4]==="protection-policies")return ["tontine-protection",parts[3]] as const;
 }
 if(parts[1]!=="education")return null;
 if(parts[2]==="actors"&&parts.length===4&&parts[3])return ["actor",parts[3]] as const;
 if(parts[2]==="sync"&&parts[3]==="events"&&parts.length===4)return ["sync"] as const;
 if(parts[2]==="attendance"&&parts.length===3)return ["attendance"] as const;
 if(parts[2]==="work-items"&&parts.length===3)return ["work-create"] as const;
 if(parts[2]==="work-items"&&parts.length===5&&parts[3]&&(parts[4]==="claim"||parts[4]==="resolve"))return ["work",parts[3],parts[4]] as const;
 if(parts[2]==="service-requests"&&parts.length===3)return ["service-create"] as const;
 if(parts[2]==="service-requests"&&parts.length===5&&parts[3]&&parts[4]==="transition")return ["service-transition",parts[3]] as const;
 if(parts[2]==="events"&&parts[3]==="stream"&&parts.length===4)return ["stream"] as const;
 return null;
}
function permissionFor(kind:string,method="POST",action=""):Permission{
 if(kind==="actor")return "org.read";
 if(kind.startsWith("tontine-")&&method==="GET")return "community.tontine.read";
 if(kind==="community-mf-accept")return "community.tontine.invitation.accept";
 if(["community-mf-onboarding-list","community-mf-onboarding-detail","community-mf-portfolio","community-mf-reconciliation"].includes(kind)){
   if(method!=="GET")throw new Error("COMMUNITY_TONTINE_MF_READ_METHOD_REQUIRED");
   return "community.tontine.read";
 }
 if(kind==="community-mf-document-content"){if(method!=="GET")throw new Error("COMMUNITY_TONTINE_MF_DOCUMENT_CONTENT_METHOD_REQUIRED");return "community.admission.decide";}
 if(kind==="community-mf-document-review"){if(method!=="POST")throw new Error("COMMUNITY_TONTINE_MF_COMMAND_METHOD_REQUIRED");return "community.admission.decide";}
 if(["community-mf-onboarding-start-review","community-mf-onboarding-approve","community-mf-onboarding-reject","community-mf-onboarding-suspend","community-mf-onboarding-revoke"].includes(kind)){if(method!=="POST")throw new Error("COMMUNITY_TONTINE_MF_COMMAND_METHOD_REQUIRED");return "community.admission.decide";}
 if(["community-mf-invite","community-mf-invitation","community-mf-access-revoke","community-mf-document-upload","community-mf-onboarding-create","community-mf-contract-attach","community-mf-onboarding-submit"].includes(kind)){
   if(method!=="POST")throw new Error("COMMUNITY_TONTINE_MF_COMMAND_METHOD_REQUIRED");
   return "community.members.manage";
 }
 if(kind.startsWith("community-mf-"))throw new Error("COMMUNITY_TONTINE_MF_PERMISSION_UNMAPPED");
 if(kind==="tontine-groups")return "community.groups.manage";
 if(kind==="tontine-commission")return "community.commission.propose.admin";
 if(kind==="tontine-role")return "community.members.manage";
 if(kind==="tontine-protection-governance"){
   if(action==="verify-insurer")return "community.protection.verify";
   if(action==="approve")return "community.protection.approve";
   if(action==="activate")return "community.protection.activate";
   throw new Error("TONTINE_PROTECTION_ACTION_REQUIRED");
 }
 if(kind==="tontine-promotion"||kind==="tontine-protection")return "community.governance.propose";
 return "member.manage";
}
export interface SchoolApiServerOptions { serverFactory?: (handler:(req:IncomingMessage,res:ServerResponse)=>void) => Server; }

export function createSchoolApiServer(deps:SchoolApiDependencies, options:SchoolApiServerOptions={}){
 const serverFactory=options.serverFactory??((handler)=>(createServer(handler)));
 return serverFactory(async(req,res)=>{
  const correlationId=String(req.headers["x-correlation-id"]??newCorrelationId());
  try{
   if(!CORRELATION_ID.test(correlationId))throw new Error("API_CORRELATION_ID_INVALID");
   setSecurityHeaders(res);
   const rawUrl=String(req.url??"/");
   if(rawUrl.length>MAX_URL_LENGTH)throw new Error("API_URL_TOO_LONG");
   for(const [name,value] of Object.entries(req.headers)){
     const values=Array.isArray(value)?value:value===undefined?[]:[value];
     for(const item of values)if(String(item).length>MAX_HEADER_VALUE_LENGTH)throw new Error("API_HEADER_TOO_LARGE:"+name);
   }
   const method=(req.method??"GET").toUpperCase(), path=(rawUrl.split("?")[0]??"/"), r=route(path);
   const origin=String(req.headers.origin??"").trim();
   if(origin){
     if(!(deps.corsOrigins??[]).includes(origin)){
       json(res,403,buildApiError(new Error("CORS_ORIGIN_NOT_ALLOWED"),correlationId),correlationId);return;
     }
     res.setHeader("access-control-allow-origin",origin);
     res.setHeader("vary","Origin");
     res.setHeader("access-control-allow-methods","GET,POST,OPTIONS");
     res.setHeader("access-control-allow-headers","Authorization,Content-Type,Last-Event-ID,X-Correlation-ID,X-Idempotency-Key,X-Tpay-Document-Type");
     res.setHeader("access-control-expose-headers","X-Correlation-ID");
     res.setHeader("access-control-max-age","600");
     if(method==="OPTIONS"){res.statusCode=204;res.end();return;}
   }
   if(path==="/health/live" && method==="GET"){json(res,200,{ok:true,status:"live"},correlationId);return;}
   if(path==="/health/ready" && method==="GET"){await deps.db.query("SELECT 1");json(res,200,{ok:true,status:"ready"},correlationId);return;}
   if(!r){json(res,404,buildApiError(new Error("API_ROUTE_NOT_ALLOWLISTED"),correlationId),correlationId);return;}
   const auth=await deps.authenticate(req); assertSessionActive(auth.session); assertSessionOrganization(auth.session,auth.principal.organizationId??"");
   const routeAuth=authorizeRoute({method,route:path,authClass:"member"});
   if(!routeAuth.allowed)throw new Error(routeAuth.reason);
   const organizationId=auth.principal.organizationId; if(!auth.tenantId)throw new Error("TENANT_CONTEXT_REQUIRED");
   if(!organizationId)throw new Error("ORGANIZATION_CONTEXT_REQUIRED");
   const requiredPermission=permissionFor(r[0],method,r[3]??"");
   const onboardingRead=r[0].startsWith("community-mf-onboarding")&&method==="GET";
   if(onboardingRead&&!auth.principal.permissions.includes("community.tontine.read")&&auth.principal.permissions.includes("community.admission.decide")){
     assertAuthorized(auth.principal,{organizationId,requestedPermission:"community.admission.decide"});
   }else{
     assertAuthorized(auth.principal,{organizationId,requestedPermission:requiredPermission});
   }
   if(r[0]==="stream"){
    if(method!=="GET")throw new Error("REALTIME_METHOD_NOT_ALLOWED");
    if(!deps.realtime)throw new Error("REALTIME_NOT_CONFIGURED");
    const lastEventId=String(req.headers["last-event-id"]??"").trim();
    let replayCursor:bigint|undefined;
    if(lastEventId){
      if(!deps.realtimeStore)throw new Error("REALTIME_DURABLE_REPLAY_NOT_CONFIGURED");
      try{replayCursor=BigInt(lastEventId);}catch{throw new Error("REALTIME_INVALID_CURSOR");}
      if(replayCursor<0n)throw new Error("REALTIME_INVALID_CURSOR");
    }
    res.statusCode=200;res.setHeader("content-type","text/event-stream; charset=utf-8");res.setHeader("cache-control","no-cache, no-transform");res.setHeader("x-content-type-options","nosniff");res.setHeader("x-frame-options","DENY");res.setHeader("cross-origin-resource-policy","same-origin");res.setHeader("x-permitted-cross-domain-policies","none");res.setHeader("strict-transport-security","max-age=31536000; includeSubDomains");res.setHeader("connection","keep-alive");res.write(": connected\\n\\n");
    let replaying=true;
    const buffered: SchoolRealtimeEvent[]=[];
    const seen=new Set<string>();
    const sendNow=(message:SchoolRealtimeMessage)=>{
      if(message.kind==="event"){
        if(seen.has(message.event.id))return;
        seen.add(message.event.id);
      }
      const accepted=res.write(toSseMessage(message));
      if(accepted)deps.realtime?.ack(correlationId);else res.once("drain",()=>deps.realtime?.ack(correlationId));
    };
    const unsubscribe=deps.realtime.subscribe({
      id:correlationId,tenantId:auth.tenantId,organizationId,
      send:message=>{if(replaying){if(message.kind==="event")buffered.push(message.event);else sendNow(message);}else sendNow(message);},
      close:()=>res.end()
    });
    try{
      if(replayCursor!==undefined){
        const replay=await deps.realtimeStore!.replay(auth.tenantId,organizationId,replayCursor);
        if(replay.state==="CURSOR_EXPIRED"){
          sendNow({kind:"resync_required",reason:"CURSOR_EXPIRED",lastEventId:lastEventId});
          unsubscribe();res.end();return;
        }
        for(const event of replay.events)sendNow({kind:"event",event});
      }
      replaying=false;
      for(const event of buffered)sendNow({kind:"event",event});
    }catch(error){
      replaying=false;unsubscribe();res.end();return;
    }
    req.on("close",()=>unsubscribe());return;
   }
   if(r[0]==="community-mf-document-upload"){
     if(method!=="POST")throw new Error("COMMUNITY_TONTINE_MF_COMMAND_METHOD_REQUIRED");
     if(!deps.privateObjectStorage){json(res,503,buildApiError(new Error("COMMUNITY_TONTINE_MF_PRIVATE_STORAGE_NOT_CONFIGURED"),correlationId),correlationId);return;}
     const groupId=String(r[1]??""),microfinanceId=String(r[2]??""),onboardingId=String(r[3]??"");
     if(![groupId,microfinanceId,onboardingId].every(value=>/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)))throw new Error("COMMUNITY_TONTINE_MF_SCOPE_REQUIRED");
     const mediaType=String(req.headers["content-type"]??"").split(";")[0]?.trim().toLowerCase()??"";
     const documentType=String(req.headers["x-tpay-document-type"]??"").trim();
     const idempotencyKey=String(req.headers["x-idempotency-key"]??"").trim();
     if(!IDEMPOTENCY_KEY.test(idempotencyKey))throw new Error("API_IDEMPOTENCY_KEY_INVALID");
     if(!["application/pdf","image/jpeg","image/png"].includes(mediaType))throw new Error("COMMUNITY_TONTINE_MF_PRIVATE_OBJECT_MEDIA_TYPE_DENIED");
     if(!["LICENSE","REGISTRATION_CERTIFICATE","SIGNATORY_MANDATE","CONTRACT_SIGNED","TAX_DOCUMENT","OTHER"].includes(documentType))throw new Error("COMMUNITY_TONTINE_MF_DOCUMENT_TYPE_INVALID");
     if(req.headers["content-encoding"]&&req.headers["content-encoding"]!=="identity")throw new Error("COMMUNITY_TONTINE_MF_UPLOAD_CONTENT_ENCODING_DENIED");
     const bytes=await readBinaryBody(req);
     const client=await deps.syncClient();
     const executor:any={
       query:client.query.bind(client),
       transaction:async(work:(tx:any)=>Promise<unknown>)=>{
         await client.query("BEGIN");
         try{const result=await work(executor);await client.query("COMMIT");return result;}
         catch(error){try{await client.query("ROLLBACK");}catch{};throw error;}
       }
     };
     try{
       const repository=new PostgresCommunityTontineMfPartnerUploadRepository(executor);
       const service=new CommunityTontineMfPartnerUploadService(repository,deps.privateObjectStorage);
       const result=await service.upload({tenantId:auth.tenantId,organizationId:organizationId as any,groupId:groupId as any,microfinanceId:microfinanceId as any,onboardingId:onboardingId as any,actorId:auth.principal.userId as any,idempotencyKey,documentType,mediaType,bytes});
       const status=result.replayed?200:201;
       json(res,status,buildApiSuccess("v1",correlationId,{document:{id:result.documentId,status:result.status,replayed:result.replayed}}),correlationId);
       return;
     }finally{client.release?.();}
   }
   const bodyText=await readBody(req);
   if(method!=="GET"){
     const contentType=(String(req.headers["content-type"]??"").split(";")[0] ?? "").trim().toLowerCase();
     if(contentType!=="application/json")throw new Error("API_JSON_CONTENT_TYPE_REQUIRED");
   }
   const body=parse(bodyText);
   const requestHash=canonicalRequestHash(method,path,JSON.stringify(body));
   const idem=String(req.headers["x-idempotency-key"]??"");
   if(method!=="GET" && !IDEMPOTENCY_KEY.test(idem))throw new Error("API_IDEMPOTENCY_KEY_INVALID");
   const gateway=new ApiGatewayRepository(deps.db);
   const dedupe=method==="GET"?null:await gateway.reserveOrReplay({organizationId,key:idem,requestHash,route:path,expiresAt:new Date(Date.now()+86400000).toISOString()});
   if(dedupe?.status==="conflict")throw new Error("API_IDEMPOTENCY_CONFLICT");
   if(dedupe?.status==="replay"){
     if(r[0]==="tontine-groups"&&method==="POST"){
       const replayClient=await deps.syncClient();
       try{
         await replayClient.query("BEGIN");
         await replayClient.query("SELECT set_config('tpay.organization_id',$1,true)",[organizationId]);
         const existing=await replayClient.query("SELECT * FROM tontine_groups WHERE organization_id=$1 AND idempotency_key=$2",[organizationId,idem]);
         await replayClient.query("COMMIT");
         if(existing.rows[0]){const response=buildApiSuccess("v1",correlationId,{group:existing.rows[0],replayed:true});res.statusCode=200;json(res,200,response,correlationId);return;}
       }catch(error){try{await replayClient.query("ROLLBACK");}catch{};throw error;}
       finally{replayClient.release?.();}
     }
     res.statusCode=dedupe.statusCode??200;json(res,res.statusCode,{ok:true,replayed:true,requestId:dedupe.requestId},correlationId);return;
   }
   let data:unknown;
   if(r[0].startsWith("community-mf-")){
     if(r[0]==="community-mf-document-content"){
       if(method!=="GET")throw new Error("COMMUNITY_TONTINE_MF_DOCUMENT_CONTENT_METHOD_REQUIRED");
       const groupId=String(r[1]??""),microfinanceId=String(r[2]??""),onboardingId=String(r[3]??""),documentId=String(r[4]??"");
       if(![groupId,microfinanceId,onboardingId,documentId].every(value=>/^[0-9a-f-]{36}$/i.test(value)))throw new Error("COMMUNITY_TONTINE_MF_DOCUMENT_ID_INVALID");
       const client=await deps.syncClient();
       try{
         const executor:any={query:client.query.bind(client),transaction:async(work:(tx:any)=>Promise<unknown>)=>{
           await client.query("BEGIN");
           try{const result=await work(executor);await client.query("COMMIT");return result;}
           catch(error){try{await client.query("ROLLBACK");}catch{};throw error;}
         }};
         const onboardingService=new CommunityTontineMfPartnerOnboardingService(new PostgresCommunityTontineMfPartnerOnboardingRepository(executor),()=>deps.now?.()??new Date(),deps.privateObjectStorage);
         const verified=await onboardingService.readDocumentContent({organizationId:organizationId as any,groupId:groupId as any,microfinanceId:microfinanceId as any,onboardingId:onboardingId as any,documentId:documentId as any},auth.principal.userId as any);
         const extension=verified.mediaType==="application/pdf"?"pdf":verified.mediaType==="image/png"?"png":"jpg";
         res.writeHead(200,{"content-type":verified.mediaType,"content-length":String(verified.bytes.byteLength),"content-disposition":'inline; filename="community-evidence.'+extension+'"',"cache-control":"private, no-store, max-age=0","pragma":"no-cache","x-content-type-options":"nosniff","referrer-policy":"no-referrer","cross-origin-resource-policy":"same-origin"});
         res.end(Buffer.from(verified.bytes));
         return;
       }finally{client.release?.();}
     }
     if(["community-mf-invite","community-mf-accept","community-mf-invitation","community-mf-access-revoke","community-mf-document-review","community-mf-onboarding-start-review","community-mf-onboarding-approve","community-mf-onboarding-reject","community-mf-onboarding-suspend","community-mf-onboarding-revoke","community-mf-onboarding-create","community-mf-contract-attach","community-mf-onboarding-submit"].includes(r[0])){
       if(method!=="POST")throw new Error("COMMUNITY_TONTINE_MF_METHOD_NOT_ALLOWED");
       const client=await deps.syncClient();
       const executor:any={query:client.query.bind(client),transaction:async(work:(tx:any)=>Promise<unknown>)=>{
         await client.query("BEGIN");
         try{const result=await work(executor);await client.query("COMMIT");return result;}
         catch(error){try{await client.query("ROLLBACK");}catch{};throw error;}
       }};
       const accessRepository=new PostgresCommunityTontineMfAccessRepository(executor);
       const provisioningRepository=new PostgresCommunityTontineMfProvisioningRepository(executor);
       const provisioning=new CommunityTontineMfStaffProvisioningService(accessRepository,provisioningRepository,()=>deps.now?.()??new Date());
       try{
         if(r[0]==="community-mf-document-review"){
           const groupId=String(r[1]??""),microfinanceId=String(r[2]??""),onboardingId=String(r[3]??""),documentId=String(r[4]??"");
           if(![groupId,microfinanceId,onboardingId,documentId].every(value=>/^[0-9a-f-]{36}$/i.test(value)))throw new Error("COMMUNITY_TONTINE_MF_DOCUMENT_ID_INVALID");
           const onboardingService=new CommunityTontineMfPartnerOnboardingService(new PostgresCommunityTontineMfPartnerOnboardingRepository(executor),()=>deps.now?.()??new Date(),deps.privateObjectStorage);
           await onboardingService.reviewDocument({organizationId:organizationId as any,groupId:groupId as any,microfinanceId:microfinanceId as any,onboardingId:onboardingId as any,documentId:documentId as any,decision:String(body.decision??"") as any,reason:String(body.reason??"")},auth.principal.userId as any);
           data={onboardingId,documentId,reviewed:true,decision:String(body.decision??"")};
         }else if(["community-mf-onboarding-start-review","community-mf-onboarding-approve","community-mf-onboarding-reject","community-mf-onboarding-suspend","community-mf-onboarding-revoke"].includes(r[0])){
           const groupId=String(r[1]??""),microfinanceId=String(r[2]??""),onboardingId=String(r[3]??"");
           if(![groupId,microfinanceId,onboardingId].every(value=>/^[0-9a-f-]{36}$/i.test(value)))throw new Error("COMMUNITY_TONTINE_MF_ONBOARDING_ID_INVALID");
           const onboardingService=new CommunityTontineMfPartnerOnboardingService(new PostgresCommunityTontineMfPartnerOnboardingRepository(executor),()=>deps.now?.()??new Date(),deps.privateObjectStorage);
           const scope={organizationId:organizationId as any,groupId:groupId as any,microfinanceId:microfinanceId as any,onboardingId:onboardingId as any};
           let onboarding;
           if(r[0]==="community-mf-onboarding-start-review")onboarding=await onboardingService.startReview(scope,auth.principal.userId as any);
           else if(r[0]==="community-mf-onboarding-approve")onboarding=await onboardingService.approve({...scope,reason:String(body.reason??"")},auth.principal.userId as any);
           else if(r[0]==="community-mf-onboarding-reject")onboarding=await onboardingService.reject({...scope,reason:String(body.reason??"")},auth.principal.userId as any);
           else if(r[0]==="community-mf-onboarding-suspend")onboarding=await onboardingService.suspend({...scope,reason:String(body.reason??"")},auth.principal.userId as any);
           else onboarding=await onboardingService.revoke({...scope,reason:String(body.reason??"")},auth.principal.userId as any);
           data={onboarding};
         }else if(r[0]==="community-mf-accept"){
           const microfinanceId=String(body.microfinanceId??""),invitationId=String(r[1]??"");
           if(!/^[0-9a-f-]{36}$/i.test(microfinanceId)||!/^[0-9a-f-]{36}$/i.test(invitationId))throw new Error("COMMUNITY_TONTINE_MF_SCOPE_REQUIRED");
           const invitation=await provisioning.accept({tenantId:auth.tenantId,organizationId:organizationId as any,microfinanceId:microfinanceId as any,invitationId:invitationId as any,actorId:auth.principal.userId as any,token:String(body.token??""),consentVersion:String(body.consentVersion??"")});
           data={invitation};
         }else{
           const groupId=String(r[1]??""),microfinanceId=String(r[2]??"");
           if(!/^[0-9a-f-]{36}$/i.test(groupId)||!/^[0-9a-f-]{36}$/i.test(microfinanceId))throw new Error("COMMUNITY_TONTINE_MF_SCOPE_REQUIRED");
           const manager=await accessRepository.getActive(organizationId as any,groupId as any,microfinanceId as any,"branch_manager",auth.principal.userId as any);
           if(!manager)throw new Error("COMMUNITY_TONTINE_MF_BRANCH_MANAGER_REQUIRED");
           if(r[0]==="community-mf-invite"){
             const actorId=String(body.actorId??""),role=String(body.role??""),expiresAt=String(body.expiresAt??"");
             if(!/^[0-9a-f-]{36}$/i.test(actorId))throw new Error("COMMUNITY_TONTINE_MF_INVITED_ACTOR_INVALID");
             const created=await provisioning.invite(manager,{tenantId:auth.tenantId,organizationId:organizationId as any,tontineGroupId:groupId as any,microfinanceId:microfinanceId as any,invitedActorId:actorId as any,role:role as any,expiresAt},auth.principal.userId as any);
             data={invitation:created.invitation,oneTimeToken:created.token,delivery:"caller_must_deliver_over_an_approved_secure_channel"};
           }else if(r[0]==="community-mf-invitation"){
             const invitationId=String(r[3]??"");
             if(!/^[0-9a-f-]{36}$/i.test(invitationId))throw new Error("COMMUNITY_TONTINE_MF_INVITATION_ID_INVALID");
             await provisioning.revoke(manager,{tenantId:auth.tenantId,organizationId:organizationId as any,microfinanceId:microfinanceId as any,invitationId:invitationId as any},auth.principal.userId as any);
             data={revoked:true,invitationId};
           }else if(r[0]==="community-mf-onboarding-create"){
             const onboardingService=new CommunityTontineMfPartnerOnboardingService(new PostgresCommunityTontineMfPartnerOnboardingRepository(executor),()=>deps.now?.()??new Date(),deps.privateObjectStorage);
             const onboarding=await onboardingService.createDraftShell({
               organizationId:organizationId as any,groupId:groupId as any,microfinanceId:microfinanceId as any,
               legalName:String(body.legalName??""),registrationNumber:String(body.registrationNumber??""),
               countryCode:String(body.countryCode??"").toUpperCase(),
               ...(body.contactEmail?{contactEmail:String(body.contactEmail)}:{}),
               ...(body.contactPhone?{contactPhone:String(body.contactPhone)}:{})
             },auth.principal.userId as any);
             data={onboarding};
           }else if(r[0]==="community-mf-contract-attach"){
             const onboardingId=String(r[3]??""),documentId=String(body.documentId??"");
             const signatoryActorId=String(body.partnerSignatoryActorId??"");
             if(!/^[0-9a-f-]{36}$/i.test(onboardingId)||!/^[0-9a-f-]{36}$/i.test(documentId)||!/^[0-9a-f-]{36}$/i.test(signatoryActorId))throw new Error("COMMUNITY_TONTINE_MF_CONTRACT_EVIDENCE_INVALID");
             const onboardingService=new CommunityTontineMfPartnerOnboardingService(new PostgresCommunityTontineMfPartnerOnboardingRepository(executor),()=>deps.now?.()??new Date(),deps.privateObjectStorage);
             await onboardingService.attachSignedContract({
               organizationId:organizationId as any,groupId:groupId as any,microfinanceId:microfinanceId as any,
               onboardingId:onboardingId as any,documentId:documentId as any,
               contractVersion:String(body.contractVersion??""),partnerSignatoryActorId:signatoryActorId as any,
               partnerSignedAt:String(body.partnerSignedAt??"")
             },auth.principal.userId as any);
             data={onboardingId,contractAttached:true};
           }else if(r[0]==="community-mf-onboarding-submit"){
             const onboardingId=String(r[3]??"");
             if(!/^[0-9a-f-]{36}$/i.test(onboardingId))throw new Error("COMMUNITY_TONTINE_MF_ONBOARDING_ID_INVALID");
             const onboardingService=new CommunityTontineMfPartnerOnboardingService(new PostgresCommunityTontineMfPartnerOnboardingRepository(executor),()=>deps.now?.()??new Date(),deps.privateObjectStorage);
             const onboarding=await onboardingService.submit({organizationId:organizationId as any,groupId:groupId as any,microfinanceId:microfinanceId as any,onboardingId:onboardingId as any},auth.principal.userId as any);
             data={onboarding};
           }else{
             const accessId=String(r[3]??"");
             if(!/^[0-9a-f-]{36}$/i.test(accessId))throw new Error("COMMUNITY_TONTINE_MF_ACCESS_ID_INVALID");
             await provisioning.revokeAgentAccess(manager,{tenantId:auth.tenantId,organizationId:organizationId as any,groupId:groupId as any,microfinanceId:microfinanceId as any,accessId:accessId as any},auth.principal.userId as any);
             data={revoked:true,accessId};
           }
         }
       }finally{client.release?.();}
     }else{
     if(method!=="GET")throw new Error("COMMUNITY_TONTINE_MF_METHOD_NOT_ALLOWED");
     const groupId=String(r[1]??"");
     const url=new URL("https://tpay.invalid"+rawUrl);
     const microfinanceId=String(r[2]??url.searchParams.get("microfinanceId")??"");
     if(!/^[0-9a-f-]{36}$/i.test(groupId)||!/^[0-9a-f-]{36}$/i.test(microfinanceId))throw new Error("COMMUNITY_TONTINE_MF_SCOPE_REQUIRED");
     const client=await deps.syncClient();
     try{
       await client.query("BEGIN");
       await client.query("SELECT set_config('tpay.organization_id',$1,true)",[organizationId]);
       await client.query("SELECT set_config('tpay.microfinance_id',$1,true)",[microfinanceId]);
       await client.query("SELECT set_config('tpay.microfinance_actor_id',$1,true)",[auth.principal.userId]);
       const grant=await client.query(
         `SELECT id,role,actor_id FROM community_tontine_mf_access
          WHERE organization_id=$1 AND tontine_group_id=$2 AND microfinance_id=$3
            AND actor_id=$4 AND status='active' AND (expires_at IS NULL OR expires_at>now())
          ORDER BY CASE WHEN $5::boolean AND role='branch_manager' THEN 0
                             WHEN $6::boolean AND role='reconciliation_officer' THEN 0
                             WHEN $7::boolean AND role IN ('portfolio_manager','risk_officer') THEN 0 ELSE 1 END,
                   created_at DESC LIMIT 1 FOR SHARE`,
         [organizationId,groupId,microfinanceId,auth.principal.userId,r[0].startsWith("community-mf-onboarding"),r[0]==="community-mf-reconciliation",r[0]==="community-mf-portfolio"]
       );
       const grantedRole=String(grant.rows[0]?.role??"");
       if(r[0]==="community-mf-reconciliation"&&(!grant.rows[0]||!["reconciliation_officer","branch_manager"].includes(grantedRole)))throw new Error("API_AUTH_INSUFFICIENT");
       if(r[0]==="community-mf-portfolio"&&(!grant.rows[0]||!["portfolio_manager","risk_officer","branch_manager"].includes(grantedRole)))throw new Error("API_AUTH_INSUFFICIENT");
       if(r[0].startsWith("community-mf-onboarding")&&grantedRole!=="branch_manager"){
         const communityAdmin=await client.query(
           "SELECT id FROM community_tontine_role_grants WHERE organization_id=$1 AND group_id=$2 AND actor_id=$3 AND role IN ('FOUNDER','COMMUNITY_ADMIN') AND revoked_at IS NULL AND valid_from<=now() AND expires_at>now() LIMIT 1",
           [organizationId,groupId,auth.principal.userId]
         );
         if(!communityAdmin.rows[0])throw new Error("API_AUTH_INSUFFICIENT");
       }
       if(!grant.rows[0]&&!r[0].startsWith("community-mf-onboarding"))throw new Error("API_AUTH_INSUFFICIENT");
       if(r[0]==="community-mf-onboarding-list"){
         const result=await client.query(
           `SELECT id,legal_name,registration_number,country_code,status,submitted_at,created_at,last_modified_at,version,(contract_document_ref IS NOT NULL) AS contract_attached
            FROM community_tontine_mf_partner_onboarding
            WHERE organization_id=$1 AND tontine_group_id=$2 AND microfinance_id=$3
            ORDER BY created_at DESC,id DESC LIMIT 100`,
           [organizationId,groupId,microfinanceId]
         );
         data={items:result.rows};
       }else if(r[0]==="community-mf-onboarding-detail"){
         const onboardingId=String(r[3]??"");
         if(!/^[0-9a-f-]{36}$/i.test(onboardingId))throw new Error("COMMUNITY_TONTINE_MF_ONBOARDING_ID_INVALID");
         const result=await client.query(
           `SELECT id,legal_name,registration_number,country_code,status,submitted_at,created_at,last_modified_at,
             community_approved_at,decision_reason,version,(contract_document_ref IS NOT NULL) AS contract_attached
            FROM community_tontine_mf_partner_onboarding
            WHERE organization_id=$1 AND tontine_group_id=$2 AND microfinance_id=$3 AND id=$4`,
           [organizationId,groupId,microfinanceId,onboardingId]
         );
         const onboarding=result.rows[0];
         if(!onboarding)throw new Error("COMMUNITY_TONTINE_MF_ONBOARDING_NOT_FOUND");
         const documents=await client.query(
           `SELECT id,document_type,review_status,uploaded_at,reviewed_at,review_reason
            FROM community_tontine_mf_partner_documents
            WHERE organization_id=$1 AND tontine_group_id=$2 AND onboarding_id=$3
            ORDER BY uploaded_at,id`,
           [organizationId,groupId,onboardingId]
         );
         data={onboarding,documents:documents.rows};
       }else if(r[0]==="community-mf-portfolio"){
         const result=await client.query(
           `WITH scoped_group AS (
             SELECT id,organization_id,currency FROM tontine_groups WHERE organization_id=$1 AND id=$2
           ), scoped_members AS (
             SELECT m.id,m.organization_id,m.group_id,m.client_id,m.status FROM tontine_memberships m
             JOIN scoped_group g ON g.id=m.group_id AND g.organization_id=m.organization_id
             WHERE m.selected_microfinance_id=$3
           ), contribution_summary AS (
             SELECT COALESCE(SUM(s.expected_amount_minor) FILTER(WHERE s.due_status='due'),0) due_minor,
                    COALESCE(SUM(tc.amount_minor) FILTER(WHERE tc.status='confirmed' AND receipt.receipt_id IS NOT NULL),0) confirmed_minor,
                    COALESCE(SUM(tc.amount_minor) FILTER(WHERE tc.status='pending'),0) pending_minor,
                    COUNT(*) FILTER(WHERE s.due_status='missed')::int missed_count
             FROM tontine_member_schedules s JOIN scoped_members m ON m.id=s.membership_id AND m.organization_id=s.organization_id
             LEFT JOIN tontine_contributions tc ON tc.id=s.contribution_id AND tc.organization_id=s.organization_id AND tc.group_id=m.group_id AND tc.membership_id=m.id
             LEFT JOIN tontine_receipts receipt ON receipt.organization_id=tc.organization_id AND receipt.contribution_id=tc.id AND receipt.currency=tc.currency
           ), payout_summary AS (
             SELECT COALESCE(SUM(slot.amount_target_minor) FILTER(WHERE slot.status IN ('scheduled','eligible')),0) scheduled_minor,
                    COALESCE(SUM(slot.amount_target_minor) FILTER(WHERE slot.status='eligible'),0) eligible_minor,
                    COUNT(*) FILTER(WHERE slot.status='blocked')::int exception_count
             FROM tontine_beneficiary_slots slot JOIN scoped_group g ON g.id=slot.group_id AND g.organization_id=slot.organization_id
             JOIN tontine_memberships beneficiary ON beneficiary.id=slot.beneficiary_membership_id AND beneficiary.organization_id=slot.organization_id AND beneficiary.group_id=slot.group_id
             WHERE beneficiary.selected_microfinance_id=$3
           ) SELECT g.id tontine_group_id,$3::uuid microfinance_id,g.currency,
             (SELECT COUNT(*)::int FROM scoped_members WHERE status='active') active_members,
             cs.due_minor,cs.confirmed_minor,cs.pending_minor,cs.missed_count,ps.scheduled_minor,ps.eligible_minor,ps.exception_count
           FROM scoped_group g CROSS JOIN contribution_summary cs CROSS JOIN payout_summary ps`,
           [organizationId,groupId,microfinanceId]
         );
         const row=result.rows[0];
         if(!row)throw new Error("COMMUNITY_TONTINE_GROUP_NOT_FOUND");
         data={portfolio:{tontineGroupId:row.tontine_group_id,microfinanceId:row.microfinance_id,currency:row.currency,activeMembers:Number(row.active_members),dueContributionMinor:String(row.due_minor),confirmedContributionMinor:String(row.confirmed_minor),pendingContributionMinor:String(row.pending_minor),missedContributionCount:Number(row.missed_count),scheduledPayoutMinor:String(row.scheduled_minor),eligiblePayoutMinor:String(row.eligible_minor),unsettledExceptionCount:Number(row.exception_count)}};
       }else{
         const rows=await client.query(
           `SELECT id,tontine_group_id,microfinance_id,external_reference,expected_minor,observed_minor,currency,state,opened_at
            FROM community_tontine_mf_reconciliation WHERE organization_id=$1 AND tontine_group_id=$2 AND microfinance_id=$3
              AND state IN ('open','investigating','escalated') ORDER BY opened_at ASC,id ASC LIMIT 200`,
           [organizationId,groupId,microfinanceId]
         );
         data={items:rows.rows.map(row=>({...row,expected_minor:String(row.expected_minor),observed_minor:String(row.observed_minor)}))};
       }
       await client.query("COMMIT");
     }catch(error){try{await client.query("ROLLBACK");}catch{};throw error;}
     finally{client.release?.();}
     }
   } else if(r[0].startsWith("tontine-")){
     const client=await deps.syncClient();
     const now=(deps.now??(()=>new Date()))().toISOString();
     try{
       await client.query("BEGIN");
       await client.query("SELECT set_config('tpay.organization_id',$1,true)",[organizationId]);
       const groupId=r.length>1?r[1]:undefined;
       if(r[0]==="tontine-groups"&&method==="POST"){
         const name=String((body as any).name??"").trim();
         const countryCode=String((body as any).countryCode??"").toUpperCase();
         const currency=String((body as any).currency??"").toUpperCase();
         const frequency=String((body as any).frequency??"");
         const contributionMode=String((body as any).contributionMode??"");
         const minimum=String((body as any).minimumAmountMinor??"");
         const fixed=(body as any).fixedAmountMinor==null?null:String((body as any).fixedAmountMinor);
         const target=(body as any).targetMinor==null?null:String((body as any).targetMinor);
         const maxMembers=(body as any).maxMembers==null?null:Number((body as any).maxMembers);
         const governance=String((body as any).governance??"member_vote");
         if(!name||name.length>120||!/^[A-Z]{2}$/.test(countryCode)||!/^[A-Z]{3}$/.test(currency)||
           !["daily","weekly","biweekly","monthly"].includes(frequency)||
           !["fixed","flexible","target"].includes(contributionMode)||
           !/^[0-9]+$/.test(minimum)||BigInt(minimum)<=0n||
           (fixed!==null&&(!/^[0-9]+$/.test(fixed)||BigInt(fixed)<=0n))||
           (target!==null&&(!/^[0-9]+$/.test(target)||BigInt(target)<=0n))||
           (maxMembers!==null&&(!Number.isInteger(maxMembers)||maxMembers<2||maxMembers>10000))||
           !["member_vote","founder","committee"].includes(governance))throw new Error("TONTINE_GROUP_INPUT_INVALID");
         const groupIdNew=randomUUID();
         const created=await client.query(
           `INSERT INTO tontine_groups
            (id,organization_id,name,country_code,currency,frequency,contribution_mode,target_minor,
             fixed_amount_minor,minimum_amount_minor,max_members,governance,created_by,created_at,idempotency_key)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`.trim(),
           [groupIdNew,organizationId,name,countryCode,currency,frequency,contributionMode,target,fixed,minimum,maxMembers,governance,auth.principal.userId,now,idem]
         );
         if(!created.rows[0])throw new Error("TONTINE_GROUP_CREATE_FAILED");
         await client.query(
           `INSERT INTO tontine_memberships (id,organization_id,group_id,client_id,role,status,joined_at)
            VALUES ($1,$2,$3,$4,'founder','active',$5)`.trim(),
           [randomUUID(),organizationId,groupIdNew,auth.principal.userId,now]
         );
         data={group:created.rows[0],replayed:false};
       } else if(r[0]==="tontine-groups"&&method==="GET"){
         const limit=Math.max(1,Math.min(100,Number(new URL("https://tpay.invalid"+rawUrl).searchParams.get("limit")??"25")||25));
         const listed=await client.query(
           `SELECT g.*,COUNT(m.id)::integer AS active_member_count
            FROM tontine_groups g LEFT JOIN tontine_memberships m
              ON m.organization_id=g.organization_id AND m.group_id=g.id AND m.status='active'
            WHERE g.organization_id=$1 GROUP BY g.id ORDER BY g.created_at DESC,g.id LIMIT $2`,
           [organizationId,limit]
         );
         data={items:listed.rows};
       } else {
         const group=await client.query("SELECT id,currency FROM tontine_groups WHERE organization_id=$1 AND id=$2",[organizationId,groupId]);
         if(!group.rows[0])throw new Error("TONTINE_GROUP_NOT_FOUND");
         const payload=body as any;
         if(r[0]==="tontine-protection-governance"){
           const policyId=String(r[2]??"");
           const action=String(r[3]??"");
           if(!/^[0-9a-f-]{36}$/i.test(policyId))throw new Error("TONTINE_PROTECTION_POLICY_ID_INVALID");
           const found=await client.query(
             "SELECT * FROM community_tontine_protection_policies WHERE organization_id=$1 AND group_id=$2 AND id=$3 FOR UPDATE",
             [organizationId,groupId,policyId]
           );
           const policyRow=found.rows[0];
           if(!policyRow)throw new Error("TONTINE_PROTECTION_POLICY_NOT_FOUND");
           const {computeTontineProtectionPolicyHash,validateTontineProtectionPolicy}=await import("../../microfinance/src/community-tontine-protection.js");
           const rawPolicyTiers=typeof policyRow.tiers==="string"?JSON.parse(policyRow.tiers):policyRow.tiers;
           if(!Array.isArray(rawPolicyTiers)||rawPolicyTiers.length!==3)throw new Error("TONTINE_PROTECTION_TIERS_INCOMPLETE");
           const policySnapshot={
             id:String(policyRow.id),organizationId,groupId,version:String(policyRow.version),currency:String(policyRow.currency),
             state:String(policyRow.state) as "DRAFT"|"APPROVED"|"ACTIVE"|"RETIRED",
             proposalOrigin:String(policyRow.proposal_origin) as "TPAY"|"MICROFINANCE"|"COMMUNITY_ADMIN",
             riskBearer:"LICENSED_INSURER" as const,insurerPartnerId:String(policyRow.insurer_partner_id),
             insurerLicenseReference:String(policyRow.insurer_license_reference),insurerContractReference:String(policyRow.insurer_contract_reference),
             insurerLicenseVerified:policyRow.insurer_license_verified===true,insurerContractVerified:policyRow.insurer_contract_verified===true,
             effectiveFrom:new Date(String(policyRow.effective_from)).toISOString(),
             ...(policyRow.effective_until?{effectiveUntil:new Date(String(policyRow.effective_until)).toISOString()}:{}),
             tiers:rawPolicyTiers.map((tier:any)=>({tier:String(tier.tier),premiumRateBps:Number(tier.premiumRateBps),coveredInstallments:Number(tier.coveredInstallments),gracePeriodDays:Number(tier.gracePeriodDays),waitingPeriodDays:Number(tier.waitingPeriodDays),maxClaimMinor:BigInt(String(tier.maxClaimMinor))})),
             createdBy:String(policyRow.created_by),...(policyRow.approved_by?{approvedBy:String(policyRow.approved_by)}:{}),policyHash:String(policyRow.policy_hash)
           };
           validateTontineProtectionPolicy(policySnapshot as any);
           if(action==="verify-insurer"){
             if(String(policyRow.state)!=="DRAFT")throw new Error("TONTINE_PROTECTION_POLICY_NOT_DRAFT");
             if(String(policyRow.created_by)===auth.principal.userId)throw new Error("TONTINE_PROTECTION_VERIFIER_SEPARATION_REQUIRED");
             const licenseReference=String(payload.licenseEvidenceReference??"").trim();
             const licenseHash=String(payload.licenseEvidenceSha256??"").toLowerCase();
             const contractReference=String(payload.contractEvidenceReference??"").trim();
             const contractHash=String(payload.contractEvidenceSha256??"").toLowerCase();
             const validReference=(value:string)=>value.length>=1&&value.length<=512&&/^[A-Za-z0-9._:/-]+$/.test(value);
             if(!validReference(licenseReference)||!validReference(contractReference)||! /^[a-f0-9]{64}$/.test(licenseHash)||! /^[a-f0-9]{64}$/.test(contractHash))throw new Error("TONTINE_PROTECTION_VERIFICATION_EVIDENCE_INVALID");
             const verifiedPolicy={...policySnapshot,insurerLicenseVerified:true,insurerContractVerified:true};
             const verifiedPolicyHash=computeTontineProtectionPolicyHash(verifiedPolicy as any);
             const evidence=[
               {id:randomUUID(),type:"INSURER_LICENSE",reference:licenseReference,hash:licenseHash},
               {id:randomUUID(),type:"EXECUTED_CONTRACT",reference:contractReference,hash:contractHash}
             ];
             for(const item of evidence){
               await client.query(
                 "INSERT INTO community_tontine_insurer_verification_evidence (id,organization_id,group_id,policy_id,document_type,evidence_reference,evidence_sha256,verified_by,verified_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::timestamptz)",
                 [item.id,organizationId,groupId,policyId,item.type,item.reference,item.hash,auth.principal.userId,now]
               );
             }
             const updated=await client.query(
               "UPDATE community_tontine_protection_policies SET insurer_license_verified=true,insurer_contract_verified=true,policy_hash=$5 WHERE organization_id=$1 AND group_id=$2 AND id=$3 AND state='DRAFT' AND created_by<>$4",
               [organizationId,groupId,policyId,auth.principal.userId,verifiedPolicyHash]
             );
             if((updated.rowCount??0)!==1)throw new Error("TONTINE_PROTECTION_PARTNER_VERIFICATION_CONFLICT");
             await client.query(
               "INSERT INTO community_tontine_protection_events (id,organization_id,group_id,actor_id,event_type,payload,occurred_at) VALUES ($1,$2,$3,$4,'POLICY_INSURER_PARTNER_VERIFIED',$5::jsonb,$6::timestamptz)",
               [randomUUID(),organizationId,groupId,auth.principal.userId,JSON.stringify({policyId,evidenceIds:evidence.map(x=>x.id),licenseEvidenceSha256:licenseHash,contractEvidenceSha256:contractHash}),now]
             );
             data={policyId,state:"DRAFT",insurerLicenseVerified:true,insurerContractVerified:true,evidenceRecorded:true};
           } else if(action==="approve"){
             if(String(policyRow.state)!=="DRAFT")throw new Error("TONTINE_PROTECTION_POLICY_NOT_DRAFT");
             if(String(policyRow.created_by)===auth.principal.userId)throw new Error("TONTINE_PROTECTION_MAKER_CHECKER_REQUIRED");
             const evidence=await client.query(
               "SELECT COUNT(*)::integer AS total,BOOL_AND(verified_by<>$4) AS independent FROM (SELECT DISTINCT ON (document_type) document_type,verified_by FROM community_tontine_insurer_verification_evidence WHERE organization_id=$1 AND group_id=$2 AND policy_id=$3 ORDER BY document_type,verified_at DESC,id DESC) latest",
               [organizationId,groupId,policyId,auth.principal.userId]
             );
             if(Number(evidence.rows[0]?.total??0)!==2||evidence.rows[0]?.independent!==true||policyRow.insurer_license_verified!==true||policyRow.insurer_contract_verified!==true)throw new Error("TONTINE_PROTECTION_PARTNER_VERIFICATION_REQUIRED");
             const updated=await client.query(
               "UPDATE community_tontine_protection_policies SET state='APPROVED',approved_by=$4 WHERE organization_id=$1 AND group_id=$2 AND id=$3 AND state='DRAFT' AND created_by<>$4",
               [organizationId,groupId,policyId,auth.principal.userId]
             );
             if((updated.rowCount??0)!==1)throw new Error("TONTINE_PROTECTION_POLICY_APPROVAL_CONFLICT");
             await client.query(
               "INSERT INTO community_tontine_protection_events (id,organization_id,group_id,actor_id,event_type,payload,occurred_at) VALUES ($1,$2,$3,$4,'POLICY_APPROVED',$5::jsonb,$6::timestamptz)",
               [randomUUID(),organizationId,groupId,auth.principal.userId,JSON.stringify({policyId}),now]
             );
             data={policyId,state:"APPROVED",approvedBy:auth.principal.userId};
           } else if(action==="activate"){
             if(String(policyRow.state)!=="APPROVED"||!policyRow.approved_by)throw new Error("TONTINE_PROTECTION_APPROVAL_REQUIRED");
             if(String(policyRow.created_by)===auth.principal.userId||String(policyRow.approved_by)===auth.principal.userId)throw new Error("TONTINE_PROTECTION_ACTIVATION_SEPARATION_REQUIRED");
             if(Date.parse(String(policyRow.effective_from))>Date.parse(now))throw new Error("TONTINE_PROTECTION_EFFECTIVE_DATE_NOT_REACHED");
             const evidence=await client.query(
               "SELECT COUNT(*)::integer AS total,BOOL_AND(verified_by<>$4) AS independent FROM (SELECT DISTINCT ON (document_type) document_type,verified_by FROM community_tontine_insurer_verification_evidence WHERE organization_id=$1 AND group_id=$2 AND policy_id=$3 ORDER BY document_type,verified_at DESC,id DESC) latest",
               [organizationId,groupId,policyId,auth.principal.userId]
             );
             if(Number(evidence.rows[0]?.total??0)!==2||evidence.rows[0]?.independent!==true||policyRow.insurer_license_verified!==true||policyRow.insurer_contract_verified!==true)throw new Error("TONTINE_PROTECTION_PARTNER_VERIFICATION_REQUIRED");
             await client.query("UPDATE community_tontine_protection_policies SET state='RETIRED' WHERE organization_id=$1 AND group_id=$2 AND state='ACTIVE'",[organizationId,groupId]);
             const updated=await client.query(
               "UPDATE community_tontine_protection_policies SET state='ACTIVE',activated_at=$4::timestamptz WHERE organization_id=$1 AND group_id=$2 AND id=$3 AND state='APPROVED'",
               [organizationId,groupId,policyId,now]
             );
             if((updated.rowCount??0)!==1)throw new Error("TONTINE_PROTECTION_POLICY_ACTIVATION_CONFLICT");
             await client.query(
               "INSERT INTO community_tontine_protection_events (id,organization_id,group_id,actor_id,event_type,payload,occurred_at) VALUES ($1,$2,$3,$4,'POLICY_ACTIVATED',$5::jsonb,$6::timestamptz)",
               [randomUUID(),organizationId,groupId,auth.principal.userId,JSON.stringify({policyId}),now]
             );
             data={policyId,state:"ACTIVE",activatedAt:now};
           } else throw new Error("TONTINE_PROTECTION_ACTION_INVALID");
         } else if(r[0]==="tontine-commission"&&method==="GET"){
           const listed=await client.query("SELECT * FROM community_tontine_commission_policies WHERE organization_id=$1 AND group_id=$2 ORDER BY created_at DESC,id DESC LIMIT 100",[organizationId,groupId]);
           data={items:listed.rows};
         } else if(r[0]==="tontine-commission"){
           const version=String(payload.version??"").trim(),transactionLevel=String(payload.transactionLevel??"");
           const currency=String(payload.currency??"").toUpperCase(),payer=String(payload.payer??"");
           const memberShareBps=Number(payload.memberShareBps),effectiveFrom=String(payload.effectiveFrom??"");
           const components=Array.isArray(payload.components)?payload.components.map((x:any)=>({recipient:String(x.recipient),rateBps:Number(x.rateBps),enabled:x.enabled===true,...(x.minMinor!==undefined?{minMinor:BigInt(String(x.minMinor))}:{}),...(x.maxMinor!==undefined?{maxMinor:BigInt(String(x.maxMinor))}:{})})):[];
           if(!version||!["CONTRIBUTION","BENEFICIARY_PAYOUT","TRANSFER","OPTIONAL_SERVICE"].includes(transactionLevel)||
             currency!==String(group.rows[0].currency)||!["MEMBER","BENEFICIARY","SPLIT"].includes(payer)||
             !Number.isInteger(memberShareBps)||memberShareBps<0||memberShareBps>10000||
             !Number.isFinite(Date.parse(effectiveFrom))||components.length===0||
             components.some((x:any)=>!["TPAY","PARTNER","AGENT","RESERVE","TAX","OPTIONAL_SERVICE"].includes(x.recipient)||!Number.isInteger(x.rateBps)||x.rateBps<0||x.rateBps>10000))throw new Error("TONTINE_COMMISSION_INPUT_INVALID");
           const policyId=randomUUID();
           const policy:any={id:policyId,organizationId,groupId,version,transactionLevel,currency,state:"DRAFT",payer,memberShareBps,effectiveFrom,...(payload.effectiveUntil?{effectiveUntil:String(payload.effectiveUntil)}:{}),components,createdBy:auth.principal.userId,proposalOrigin:"COMMUNITY_ADMIN",policyHash:""};
           const canonical=JSON.stringify({id:policy.id,organizationId:policy.organizationId,groupId:policy.groupId,version:policy.version,transactionLevel:policy.transactionLevel,currency:policy.currency,payer:policy.payer,memberShareBps:policy.memberShareBps,effectiveFrom:new Date(policy.effectiveFrom).toISOString(),effectiveUntil:policy.effectiveUntil?new Date(policy.effectiveUntil).toISOString():null,proposalOrigin:policy.proposalOrigin,components:[...components].sort((a:any,b:any)=>a.recipient.localeCompare(b.recipient)).map((c:any)=>({recipient:c.recipient,rateBps:c.rateBps,enabled:c.enabled,minMinor:c.minMinor?.toString()??null,maxMinor:c.maxMinor?.toString()??null}))});
           const {createHash}=await import("node:crypto");policy.policyHash=createHash("sha256").update(canonical).digest("hex");
           if((payer==="MEMBER"&&memberShareBps!==10000)||(payer==="BENEFICIARY"&&memberShareBps!==0)||(payer==="SPLIT"&&(memberShareBps===0||memberShareBps===10000))||components.reduce((sum:number,x:any)=>sum+(x.enabled?x.rateBps:0),0)>10000)throw new Error("TONTINE_COMMISSION_POLICY_INVALID");
           await client.query(
             `INSERT INTO community_tontine_commission_policies
              (id,organization_id,group_id,version,transaction_level,currency,state,payer_mode,member_share_bps,effective_from,effective_until,components,policy_hash,created_by,approved_by,created_at,proposal_origin)
              VALUES ($1,$2,$3,$4,$5,$6,'DRAFT',$7,$8,$9::timestamptz,$10::timestamptz,$11::jsonb,$12,$13,NULL,$14::timestamptz,'COMMUNITY_ADMIN')`.trim(),
             [policyId,organizationId,groupId,version,transactionLevel,currency,payer,memberShareBps,effectiveFrom,payload.effectiveUntil??null,JSON.stringify(components.map((x:any)=>({...x,minMinor:x.minMinor?.toString(),maxMinor:x.maxMinor?.toString()}))),policy.policyHash,auth.principal.userId,now]
           );
           await client.query(
             `INSERT INTO community_tontine_commission_policy_audit (id,organization_id,group_id,policy_id,actor_id,action,reason,occurred_at)
              VALUES ($1,$2,$3,$4,$5,'CREATED','Commission policy created as draft',$6::timestamptz)`.trim(),
             [randomUUID(),organizationId,groupId,policyId,auth.principal.userId,now]
           );
           data={policy};
         } else if(r[0]==="tontine-role"&&method==="GET"){
           const listed=await client.query("SELECT id,actor_id,role,permissions,granted_by,valid_from,expires_at,revoked_at FROM community_tontine_role_grants WHERE organization_id=$1 AND group_id=$2 ORDER BY created_at DESC,id DESC LIMIT 100",[organizationId,groupId]);
           data={items:listed.rows};
         } else if(r[0]==="tontine-role"){
           const grantor=await client.query("SELECT role FROM community_tontine_role_grants WHERE organization_id=$1 AND group_id=$2 AND actor_id=$3 AND revoked_at IS NULL AND expires_at>$4::timestamptz ORDER BY created_at DESC LIMIT 1",[organizationId,groupId,auth.principal.userId,now]);
           const grantorRole=String(grantor.rows[0]?.role??"FOUNDER");
           const targetRole=String(payload.role??"");
           const permissions=Array.isArray(payload.permissions)?payload.permissions.map(String):[];
           const validFrom=String(payload.validFrom??""),expiresAt=String(payload.expiresAt??"");
           if(!/^[0-9a-f-]{36}$/i.test(String(payload.actorId??""))||!["COMMUNITY_ADMIN","PRESIDENT","TREASURER","SECRETARY","COLLECTOR","CONTROLLER","MEDIATOR","MEMBER"].includes(targetRole)||
             !permissions.every((p:string)=>["member.invite","member.remove","contribution.collect","contribution.verify","governance.propose","governance.vote","dispute.mediate","report.read"].includes(p))||
             !Number.isFinite(Date.parse(validFrom))||!Number.isFinite(Date.parse(expiresAt))||Date.parse(expiresAt)<=Date.parse(validFrom)||Date.parse(expiresAt)<=Date.parse(now))throw new Error("TONTINE_ROLE_GRANT_INPUT_INVALID");
           if(!["FOUNDER","COMMUNITY_ADMIN"].includes(grantorRole))throw new Error("TONTINE_ROLE_GRANT_FORBIDDEN");
           if(String(payload.actorId)===auth.principal.userId)throw new Error("TONTINE_ROLE_GRANT_SELF_FORBIDDEN");
           await client.query(
             `INSERT INTO community_tontine_role_grants (id,organization_id,group_id,actor_id,role,permissions,granted_by,valid_from,expires_at)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8::timestamptz,$9::timestamptz)`.trim(),
             [randomUUID(),organizationId,groupId,payload.actorId,targetRole,permissions,auth.principal.userId,validFrom,expiresAt]
           );
           await client.query(
             `INSERT INTO community_tontine_commercial_audit (id,organization_id,group_id,object_type,object_id,action,actor_id,reason,payload,occurred_at)
              VALUES ($1,$2,$3,'ROLE_GRANT',$4,'GRANTED',$5,'Temporary role grant created',$6::jsonb,$7::timestamptz)`.trim(),
             [randomUUID(),organizationId,groupId,randomUUID(),auth.principal.userId,JSON.stringify({actorId:payload.actorId,role:targetRole,permissions,validFrom,expiresAt}),now]
           );
           data={role:targetRole,actorId:payload.actorId,permissions,validFrom,expiresAt};
         } else if(r[0]==="tontine-promotion"&&method==="GET"){
           const listed=await client.query("SELECT * FROM community_tontine_promotion_campaigns WHERE organization_id=$1 AND group_id=$2 ORDER BY created_at DESC,id DESC LIMIT 100",[organizationId,groupId]);
           data={items:listed.rows};
         } else if(r[0]==="tontine-promotion"){
           const code=String(payload.code??"").trim().toUpperCase(),title=String(payload.title??"").trim();
           const startsAt=String(payload.startsAt??""),endsAt=String(payload.endsAt??"");
           const currency=String(payload.currency??"").toUpperCase(),reward=String(payload.rewardMinor??""),budget=String(payload.maxBudgetMinor??"");
           const maxRedemptions=Number(payload.maxRedemptions),channels=Array.isArray(payload.allowedChannels)?payload.allowedChannels.map(String):[];
           if(!code||!title||!Number.isFinite(Date.parse(startsAt))||!Number.isFinite(Date.parse(endsAt))||Date.parse(endsAt)<=Date.parse(startsAt)||
             currency!==String(group.rows[0].currency)||!/^[0-9]+$/.test(reward)||!/^[0-9]+$/.test(budget)||!Number.isInteger(maxRedemptions)||maxRedemptions<1||
             BigInt(reward)*BigInt(maxRedemptions)>BigInt(budget)||channels.length===0||!channels.every((x:string)=>["LINK","QR","USSD","AGENT","SOCIAL"].includes(x)))throw new Error("TONTINE_PROMOTION_INPUT_INVALID");
           const campaignId=randomUUID();
           await client.query(
             `INSERT INTO community_tontine_promotion_campaigns
              (id,organization_id,group_id,code,title,state,starts_at,ends_at,currency,reward_minor,max_redemptions,accepted_redemptions,max_budget_minor,committed_budget_minor,allowed_channels,created_by,approved_by)
              VALUES ($1,$2,$3,$4,$5,'DRAFT',$6::timestamptz,$7::timestamptz,$8,$9::numeric,$10,0,$11::numeric,0,$12,$13,NULL)`.trim(),
             [campaignId,organizationId,groupId,code,title,startsAt,endsAt,currency,reward,maxRedemptions,budget,channels,auth.principal.userId]
           );
           await client.query(
             `INSERT INTO community_tontine_commercial_audit (id,organization_id,group_id,object_type,object_id,action,actor_id,reason,payload,occurred_at)
              VALUES ($1,$2,$3,'PROMOTION_CAMPAIGN',$4,'CREATED',$5,'Promotion campaign created as draft',$6::jsonb,$7::timestamptz)`.trim(),
             [randomUUID(),organizationId,groupId,campaignId,auth.principal.userId,JSON.stringify({code,currency,rewardMinor:reward,maxRedemptions,maxBudgetMinor:budget,allowedChannels:channels}),now]
           );
           data={id:campaignId,state:"DRAFT",code,title};
         } else if(r[0]==="tontine-protection"&&method==="GET"){
           const listed=await client.query("SELECT id,version,state,currency,proposal_origin AS \"proposalOrigin\",insurer_partner_id AS \"insurerPartnerId\",insurer_license_reference AS \"insurerLicenseReference\",insurer_contract_reference AS \"insurerContractReference\",insurer_license_verified AS \"insurerLicenseVerified\",insurer_contract_verified AS \"insurerContractVerified\",effective_from AS \"effectiveFrom\",effective_until AS \"effectiveUntil\",tiers,policy_hash AS \"policyHash\",created_by AS \"createdBy\",approved_by AS \"approvedBy\" FROM community_tontine_protection_policies WHERE organization_id=$1 AND group_id=$2 ORDER BY created_at DESC,id DESC LIMIT 100",[organizationId,groupId]);
           data={items:listed.rows};
         } else if(r[0]==="tontine-protection"){
           const tiers=Array.isArray(payload.tiers)?payload.tiers:[];
           if(tiers.length!==3)throw new Error("TONTINE_PROTECTION_THREE_TIERS_REQUIRED");
           const policyId=randomUUID();
           const policy:any={id:policyId,organizationId,groupId,version:String(payload.version??""),currency:String(payload.currency??"").toUpperCase(),state:"DRAFT",proposalOrigin:"COMMUNITY_ADMIN",riskBearer:"LICENSED_INSURER",insurerPartnerId:String(payload.insurerPartnerId??""),insurerLicenseReference:String(payload.insurerLicenseReference??""),insurerContractReference:String(payload.insurerContractReference??""),insurerLicenseVerified:false,insurerContractVerified:false,effectiveFrom:String(payload.effectiveFrom??""),...(payload.effectiveUntil?{effectiveUntil:String(payload.effectiveUntil)}:{}),tiers:tiers.map((x:any)=>({tier:String(x.tier),premiumRateBps:Number(x.premiumRateBps),coveredInstallments:Number(x.coveredInstallments),gracePeriodDays:Number(x.gracePeriodDays),waitingPeriodDays:Number(x.waitingPeriodDays),maxClaimMinor:BigInt(String(x.maxClaimMinor))})),createdBy:auth.principal.userId,policyHash:""};
           const {computeTontineProtectionPolicyHash,validateTontineProtectionPolicy}=await import("../../microfinance/src/community-tontine-protection.js");
           policy.policyHash=computeTontineProtectionPolicyHash(policy);
           validateTontineProtectionPolicy(policy);
           await client.query(
             `INSERT INTO community_tontine_protection_policies
              (id,organization_id,group_id,version,currency,state,proposal_origin,risk_bearer,insurer_partner_id,insurer_license_reference,insurer_contract_reference,insurer_license_verified,insurer_contract_verified,effective_from,effective_until,tiers,policy_hash,created_by,created_at)
              VALUES ($1,$2,$3,$4,$5,'DRAFT','COMMUNITY_ADMIN','LICENSED_INSURER',$6,$7,$8,false,false,$9::timestamptz,$10::timestamptz,$11::jsonb,$12,$13,$14::timestamptz)`.trim(),
             [policyId,organizationId,groupId,policy.version,policy.currency,policy.insurerPartnerId,policy.insurerLicenseReference,policy.insurerContractReference,policy.effectiveFrom,policy.effectiveUntil??null,JSON.stringify(policy.tiers.map((x:any)=>({...x,maxClaimMinor:x.maxClaimMinor.toString()}))),policy.policyHash,auth.principal.userId,now]
           );
           await client.query(
             `INSERT INTO community_tontine_protection_events (id,organization_id,group_id,actor_id,event_type,payload,occurred_at)
              VALUES ($1,$2,$3,$4,'POLICY_PROPOSED',$5::jsonb,$6::timestamptz)`.trim(),
             [randomUUID(),organizationId,groupId,auth.principal.userId,JSON.stringify({policyId,version:policy.version,policyHash:policy.policyHash}),now]
           );
           data={...policy,tiers:policy.tiers.map((x:any)=>({...x,maxClaimMinor:x.maxClaimMinor.toString()})),insurerVerificationRequired:true};
         } else throw new Error("TONTINE_ROUTE_NOT_IMPLEMENTED");
       }
       if(method!=="GET"){
         const aggregateId=String((data as any)?.group?.id??(data as any)?.policy?.id??(data as any)?.id??groupId??"");
         if(!aggregateId)throw new Error("TONTINE_OUTBOX_AGGREGATE_REQUIRED");
         await client.query("INSERT INTO outbox_events (id,organization_id,event_type,aggregate_id,occurred_at,payload) VALUES ($1,$2,$3,$4,$5::timestamptz,$6::jsonb)",[randomUUID(),organizationId,"community_tontine."+r[0]+".created",aggregateId,now,JSON.stringify({actorId:auth.principal.userId,route:path,correlationId,idempotencyKey:idem})]);
       }
       await client.query("COMMIT");
     }catch(error){
       try{await client.query("ROLLBACK");}catch{}
       throw error;
     }finally{client.release?.();}
   } else if(r[0]==="actor"){
    const q=await deps.db.query("SELECT actor_id,organization_id,kind,active,data,version,updated_at FROM education_actors WHERE tenant_id=$1 AND organization_id=$2 AND actor_id=$3",[auth.tenantId,organizationId,r[1]]);
    if(!q.rows[0]){res.statusCode=404;json(res,404,buildApiError(new Error("ACTOR_NOT_FOUND"),correlationId),correlationId);return;}
    data=q.rows[0];
   } else if(r[0]==="sync"){
    const event={...body,tenantId:auth.tenantId,organizationId,actorId:auth.principal.userId,payloadHash:computeSyncPayloadHash((body as any).payload)};
    const syncClient=await deps.syncClient();
    try{ data=await new PostgresEducationSyncStore(syncClient).accept(event as any); }
    finally{ syncClient.release?.(); }
   } else if(r[0]==="attendance"){
    const incoming=body as AttendanceRecord; incoming.organizationId=organizationId;
    const q=await deps.db.query("SELECT * FROM education_attendance WHERE tenant_id=$1 AND organization_id=$2 AND student_id=$3 AND class_id=$4",[auth.tenantId,organizationId,incoming.studentId,incoming.classId]);
    const existing=(q.rows[0]??null) as AttendanceRecord|null;
    const accepted=reconcileAttendance(existing,incoming);
    await deps.db.query(`INSERT INTO education_attendance(student_id,class_id,tenant_id,organization_id,status,recorded_by,occurred_at,source,correction_reason,version,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now()) ON CONFLICT(tenant_id,organization_id,student_id,class_id) DO UPDATE SET status=EXCLUDED.status,recorded_by=EXCLUDED.recorded_by,occurred_at=EXCLUDED.occurred_at,source=EXCLUDED.source,correction_reason=EXCLUDED.correction_reason,version=EXCLUDED.version,updated_at=now() WHERE education_attendance.version < EXCLUDED.version`,[accepted.studentId,accepted.classId,auth.tenantId,organizationId,accepted.status,accepted.recordedBy,accepted.occurredAt,accepted.source,accepted.correctionReason??null,accepted.version]);
    data=accepted;
   } else if(r[0]==="work-create"){
    const item=body as WorkItem; if(item.organizationId!==organizationId)throw new Error("RESOURCE_ORGANIZATION_MISMATCH");
    await deps.db.query("INSERT INTO education_work_items(work_item_id,tenant_id,organization_id,status,priority,due_at,owner_actor_id,version) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",[item.id,auth.tenantId,organizationId,item.status,item.priority,item.dueAt,item.ownerActorId,item.version]);
    data=item;
   } else if(r[0]==="work"){
    const q=await deps.db.query("SELECT * FROM education_work_items WHERE tenant_id=$1 AND organization_id=$2 AND work_item_id=$3",[auth.tenantId,organizationId,r[1]]);
    if(!q.rows[0])throw new Error("WORK_ITEM_NOT_FOUND"); const item=q.rows[0] as unknown as WorkItem;
    const next=r[2]==="claim"?claimWorkItem(item,auth.principal.userId):resolveWorkItem(item,auth.principal.userId);
    const updated=await deps.db.query("UPDATE education_work_items SET status=$1,owner_actor_id=$2,version=$3,updated_at=now() WHERE tenant_id=$4 AND organization_id=$5 AND work_item_id=$6 AND version=$7 RETURNING *",[next.status,next.ownerActorId,next.version,auth.tenantId,organizationId,r[1],item.version]);
    if(!updated.rows[0])throw new Error("CONCURRENT_MODIFICATION"); data=updated.rows[0];
   } else if(r[0]==="service-create"){
    const item={...(body as ServiceRequest),organizationId,requesterId:auth.principal.userId};
    await deps.db.query("INSERT INTO education_service_requests(request_id,tenant_id,organization_id,requester_id,service_code,status,priority,assigned_to,created_at,due_at,version) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",[item.id,auth.tenantId,organizationId,item.requesterId,item.serviceCode,item.status,item.priority,item.assignedTo,item.createdAt,item.dueAt,item.version]); data=item;
   } else {
    const q=await deps.db.query("SELECT * FROM education_service_requests WHERE tenant_id=$1 AND organization_id=$2 AND request_id=$3",[auth.tenantId,organizationId,r[1]]);
    if(!q.rows[0])throw new Error("SERVICE_REQUEST_NOT_FOUND");
    const next=transitionService(q.rows[0] as unknown as ServiceRequest,body as any);
    const updated=await deps.db.query("UPDATE education_service_requests SET status=$1,version=$2,updated_at=now() WHERE tenant_id=$3 AND organization_id=$4 AND request_id=$5 AND version=$6 RETURNING *",[next.status,next.version,auth.tenantId,organizationId,r[1],Number((q.rows[0] as any).version)]);
    if(!updated.rows[0])throw new Error("CONCURRENT_MODIFICATION"); data=updated.rows[0];
   }
   if(deps.realtime && deps.realtimeStore && r[0]!=="actor"){
    const typeMap:Record<string,SchoolRealtimeEvent["type"]>={sync:"sync.accepted",attendance:"attendance.changed","work-create":"work_item.changed",work:"work_item.changed","service-create":"service_request.changed","service-transition":"service_request.changed"};
    const eventType=typeMap[r[0]];
    if(eventType){
      const event:SchoolRealtimeEvent={
        id:correlationId,
        tenantId:auth.tenantId,
        organizationId,
        type:eventType,
        occurredAt:(deps.now??(()=>new Date()))().toISOString(),
        entityId:String((data as any)?.id??(data as any)?.request_id??(data as any)?.work_item_id??(data as any)?.eventId??correlationId),
        version:Number((data as any)?.version??1),
        data:{operation:method,route:path}
      };
      const streamSequence=await deps.realtimeStore.append(event);
      event.streamSequence=streamSequence.toString();
      deps.realtime.publish(event);
    }
   }
   const response=buildApiSuccess("v1",correlationId,data);
   if(dedupe?.status==="reserved")await gateway.completeIdempotency({requestId:dedupe.requestId,state:"succeeded",responseHash:canonicalRequestHash("RESPONSE",path,JSON.stringify(response)),statusCode:200});
   await gateway.audit({organizationId,requestId:dedupe?.requestId??correlationId,route:path,actorId:auth.principal.userId,authClass:"member",outcome:"accepted",correlationId,metadata:JSON.stringify({method,path})});
   json(res,200,response,correlationId);
  }catch(error){const envelope=buildApiError(error,correlationId);const status=envelope.status===500?(String(error).startsWith("Error: FORBIDDEN")?403:400):envelope.status;json(res,status,{...envelope,status},correlationId);}
 });
}
