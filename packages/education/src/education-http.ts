import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { createS3CompatiblePresigner, type S3CompatibleStorageConfig, type PresignedObjectUrl } from "../../storage/src/s3-compatible-presigner.js";
import { parseSingleByteRange } from "../../storage/src/http-byte-range.js";
import { assertAuthorized } from "../../security/src/authorization.js";
import type { Principal, Permission } from "../../security/src/policy.js";
import { assertSessionActive, assertSessionOrganization, type OrganizationSession } from "../../security/src/session.js";
import { authorizeRoute } from "../../api-gateway/src/policy.js";
import { buildApiError, buildApiSuccess } from "../../api-gateway/src/api-contract.js";
import { canonicalRequestHash, newCorrelationId, ApiGatewayRepository, type ApiDb } from "../../api-gateway/src/repository.js";
import { PostgresEducationSyncStore } from "./postgres-sync-fabric.js";
import { computeSyncPayloadHash } from "./sync-fabric.js";
import { CONSTRUCTION_REALTIME_EVENT_TYPES, EDUCATION_REALTIME_EVENT_TYPES, SchoolRealtimeHub, toSseMessage, type SchoolRealtimeEvent } from "./school-realtime.js";
import { PostgresSchoolRealtimeStore } from "./postgres-realtime-store.js";
import type { SchoolRealtimeMessage } from "./school-realtime.js";
import type { ConstructionCommandPrincipal } from "../../construction/src/command-governance.js";
import { reconcileAttendance, claimWorkItem, resolveWorkItem, type AttendanceRecord, type WorkItem } from "./school-operations.js";
import { assignService, transitionService, type ActorRef, type ServiceRequest } from "./actor-services.js";

export interface SchoolAuthContext { principal: Principal; session: OrganizationSession; tenantId: string; actorId?: string; mfaVerifiedAt?: string; }
export interface SchoolApiDependencies {
  db: ApiDb & { query(sql:string,values?:unknown[]):Promise<{rows:Record<string,unknown>[];rowCount:number|null}> };
  authenticate(request: IncomingMessage): Promise<SchoolAuthContext>;
  syncClient(): ConstructorParameters<typeof PostgresEducationSyncStore>[0] | Promise<ConstructorParameters<typeof PostgresEducationSyncStore>[0]>;
  now?: () => Date;
  realtime?: SchoolRealtimeHub;
  realtimeStore?: Pick<PostgresSchoolRealtimeStore,"replay"|"append">;
  corsOrigins?: readonly string[];
  objectStorage?: S3CompatibleStorageConfig;
  objectStorageFetcher?: typeof fetch;
  constructionCommands?: {
    handle(instruction: string, principal: ConstructionCommandPrincipal, requestId: string, authorizedFacts?: readonly string[] | (() => Promise<readonly string[]>)): Promise<unknown>;
    approve(commandId: string, payloadSha256: string, reason: string, principal: ConstructionCommandPrincipal): Promise<unknown>;
  };
}
const CORRELATION_ID=/^[A-Za-z0-9._:-]{1,128}$/;
const IDEMPOTENCY_KEY=/^[A-Za-z0-9._:-]{12,128}$/;
const MAX_URL_LENGTH=2048;
const MAX_HEADER_VALUE_LENGTH=4096;
const MAX_BODY_BYTES=1024*1024;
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
const parse=(s:string)=>s?JSON.parse(s):{};
function route(path:string){
 const parts=path.split("/").filter(Boolean);
 if(parts[0]!=="v1")return null;
 if(parts[1]==="tontine"&&parts[2]==="groups"){
   if(parts.length===3)return ["tontine-groups"] as const;
   if(parts.length===5&&parts[3]&&parts[4]==="commission-policies")return ["tontine-commission",parts[3]] as const;
   if(parts.length===5&&parts[3]&&parts[4]==="roles")return ["tontine-role",parts[3]] as const;
   if(parts.length===5&&parts[3]&&parts[4]==="promotions")return ["tontine-promotion",parts[3]] as const;
   if(parts.length===7&&parts[3]&&parts[4]==="protection-policies"&&parts[5]&&["verify-insurer","approve","activate"].includes(parts[6]??""))return ["tontine-protection-governance",parts[3],parts[5],parts[6]] as const;
   if(parts.length===5&&parts[3]&&parts[4]==="protection-policies")return ["tontine-protection",parts[3]] as const;
 }
 if(parts[1]==="construction"&&parts[2]==="projects"&&parts[3]&&parts[4]==="invoices"&&parts.length===5)return ["construction-invoice-list",parts[3]] as const;
 if(parts[1]==="construction"&&parts[2]==="projects"&&parts[3]&&parts[4]==="invoices"&&parts.length===6&&parts[5]==="create")return ["construction-invoice-create",parts[3]] as const;
 if(parts[1]==="construction"&&parts[2]==="invoices"&&parts[3]&&parts[4]==="items"&&parts.length===5)return ["construction-invoice-item-add",parts[3]] as const;
 if(parts[1]==="construction"&&parts[2]==="invoices"&&parts[3]&&parts[4]==="issue"&&parts.length===5)return ["construction-invoice-issue",parts[3]] as const;
 if(parts[1]==="construction"&&parts[2]==="client"&&parts[3]==="invoices"&&parts.length===4)return ["construction-client-invoice-list"] as const;
 if(parts[1]==="construction"&&parts[2]==="client"&&parts[3]==="invoices"&&parts[4]&&parts.length===5)return ["construction-client-invoice-detail",parts[4]] as const;
 if(parts[1]==="construction"&&parts[2]==="projects"&&parts[3]&&parts[4]==="client-access"&&parts.length===5)return ["construction-client-access-grant",parts[3]] as const;
 if(parts[1]==="construction"&&parts[2]==="projects"&&parts[3]&&parts[4]==="client-access"&&parts[5]&&parts[6]==="revoke"&&parts.length===7)return ["construction-client-access-revoke",parts[3],parts[5]] as const;
 if(parts[1]==="construction"&&parts[2]==="projects"&&parts[3]&&parts[4]==="client-progress"&&parts.length===5)return ["construction-client-progress-publish",parts[3]] as const;
 if(parts[1]==="construction"&&parts[2]==="projects"&&parts[3]&&parts[4]==="media-upload-intents"&&parts.length===5)return ["construction-media-upload-intent",parts[3]] as const;
 if(parts[1]==="construction"&&parts[2]==="media-upload-intents"&&parts[3]&&parts[4]==="complete"&&parts.length===5)return ["construction-media-upload-complete",parts[3]] as const;
 if(parts[1]==="construction"&&parts[2]==="projects"&&parts[3]&&parts[4]==="media"&&parts[5]&&parts[6]==="publish"&&parts.length===7)return ["construction-media-publish",parts[3],parts[5]] as const;
 if(parts[1]==="construction"&&parts[2]==="client"&&parts[3]==="media"&&parts[4]&&parts[5]==="content"&&parts.length===6)return ["construction-client-media-content",parts[4]] as const;
 if(parts[1]==="construction"&&parts[2]==="client"&&parts[3]==="portal"&&parts.length===4)return ["construction-client-portal"] as const;
 if(parts[1]==="construction"&&parts[2]==="client"&&parts[3]==="projects"&&parts.length===5&&parts[4])return ["construction-client-project",parts[4]] as const;
 if(parts[1]==="construction"&&parts[2]==="client"&&parts[3]==="projects"&&parts.length===6&&parts[4]&&parts[5]==="requests")return ["construction-client-request",parts[4]] as const;
 if(parts[1]==="construction"&&parts[2]==="dashboard"&&parts.length===3)return ["construction-read-dashboard"] as const;
 if(parts[1]==="construction"&&parts[2]==="projects"&&parts.length===3)return ["construction-read-projects"] as const;
 if(parts[1]==="construction"&&parts[2]==="projects"&&parts.length===4&&parts[3])return ["construction-read-project",parts[3]] as const;
 if(parts[1]==="construction"&&parts[2]==="sites"&&parts.length===3)return ["construction-read-sites"] as const;
 if(parts[1]==="construction"&&parts[2]==="tasks"&&parts.length===3)return ["construction-read-tasks"] as const;
 if(parts[1]==="construction"&&parts[2]==="site-diary"&&parts.length===3)return ["construction-read-site-diary"] as const;
 if(parts[1]==="construction"&&parts[2]==="suppliers"&&parts.length===3)return ["construction-read-suppliers"] as const;
 if(parts[1]==="construction"&&parts[2]==="materials"&&parts.length===3)return ["construction-read-materials"] as const;
 if(parts[1]==="construction"&&parts[2]==="purchase-requests"&&parts.length===3)return ["construction-read-purchase-requests"] as const;
 if(parts[1]==="construction"&&parts[2]==="purchase-orders"&&parts.length===3)return ["construction-read-purchase-orders"] as const;
 if(parts[1]==="construction"&&parts[2]==="goods-receipts"&&parts.length===3)return ["construction-read-goods-receipts"] as const;
 if(parts[1]==="construction"&&parts[2]==="inventory"&&parts.length===3)return ["construction-read-inventory"] as const;
 if(parts[1]==="construction"&&parts[2]==="equipment"&&parts.length===3)return ["construction-read-equipment"] as const;
 if(parts[1]==="construction"&&parts[2]==="equipment-maintenance"&&parts.length===3)return ["construction-read-equipment-maintenance"] as const;
 if(parts[1]==="construction"&&parts[2]==="events"&&parts[3]==="stream"&&parts.length===4)return ["construction-stream"] as const;
 if(parts[1]==="construction"&&parts[2]==="commands"&&parts.length===3)return ["construction-command"] as const;
 if(parts[1]==="construction"&&parts[2]==="commands"&&parts.length===5&&parts[3]&&parts[4]==="approve")return ["construction-command-approve",parts[3]] as const;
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
 if(kind==="construction-client-portal"||kind==="construction-client-project"||kind==="construction-client-invoice-list"||kind==="construction-client-invoice-detail")return "btp.client.portal.read";
 if(kind==="construction-invoice-list")return "btp.invoice.read";
 if(kind==="construction-invoice-issue")return "btp.invoice.approve";
 if(kind==="construction-invoice-create"||kind==="construction-invoice-item-add")return "btp.invoice.prepare";
 if(kind==="construction-client-request")return "btp.client.request.create";
 if(kind==="construction-client-access-grant"||kind==="construction-client-access-revoke")return "btp.client.access.manage";
 if(kind==="construction-client-progress-publish")return "btp.client.progress.publish";
 if(kind==="construction-media-upload-intent"||kind==="construction-media-upload-complete")return "btp.media.upload.create";
 if(kind==="construction-media-publish")return "btp.client.media.publish";
 if(kind==="construction-client-media-content")return "btp.client.portal.read";
 if(kind==="construction-read-dashboard")return "btp.dashboard.read";
 if(kind==="construction-read-projects"||kind==="construction-read-project")return "btp.project.read";
 if(kind==="construction-read-sites"||kind==="construction-read-site-diary")return "btp.site.read";
 if(kind==="construction-read-tasks")return "btp.schedule.read";
 if(["construction-read-suppliers","construction-read-materials","construction-read-purchase-requests","construction-read-purchase-orders","construction-read-goods-receipts"].includes(kind))return "btp.purchase.read";
 if(kind==="construction-read-inventory")return "btp.inventory.read";
 if(kind==="construction-read-equipment"||kind==="construction-read-equipment-maintenance")return "btp.equipment.read";
 if(kind==="construction-stream")return "btp.realtime.read";
 if(kind==="construction-command")return "btp.ai.use";
 if(kind==="construction-command-approve")return "btp.ai.command.approve";
 if(kind==="actor")return "org.read";
 if(kind.startsWith("tontine-")&&method==="GET")return "community.tontine.read";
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
     res.setHeader("access-control-allow-headers","Authorization,Content-Type,Last-Event-ID,Range,X-Correlation-ID,X-Idempotency-Key");
     res.setHeader("access-control-expose-headers","Accept-Ranges,Content-Length,Content-Range,X-Correlation-ID");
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
   assertAuthorized(auth.principal,{organizationId,requestedPermission:permissionFor(r[0],method,r[3]??"")});
   if(r[0]==="stream"||r[0]==="construction-stream"){
    if(method!=="GET")throw new Error("REALTIME_METHOD_NOT_ALLOWED");
    if(!deps.realtime)throw new Error("REALTIME_NOT_CONFIGURED");
    const constructionStream=r[0]==="construction-stream";
    if(constructionStream&&!deps.realtimeStore)throw new Error("REALTIME_DURABLE_REPLAY_NOT_CONFIGURED");
    const lastEventId=String(req.headers["last-event-id"]??"").trim();
    let replayCursor:bigint|undefined;
    if(lastEventId){
      if(!deps.realtimeStore)throw new Error("REALTIME_DURABLE_REPLAY_NOT_CONFIGURED");
      try{replayCursor=BigInt(lastEventId);}catch{throw new Error("REALTIME_INVALID_CURSOR");}
      if(replayCursor<0n)throw new Error("REALTIME_INVALID_CURSOR");
    }
    res.statusCode=200;res.setHeader("content-type","text/event-stream; charset=utf-8");res.setHeader("cache-control","no-cache, no-transform");res.setHeader("x-content-type-options","nosniff");res.setHeader("x-frame-options","DENY");res.setHeader("cross-origin-resource-policy","same-origin");res.setHeader("x-permitted-cross-domain-policies","none");res.setHeader("strict-transport-security","max-age=31536000; includeSubDomains");res.setHeader("connection","keep-alive");res.write(": connected\n\n");
    let replaying=true;
    let pollCursor=replayCursor??0n;
    let polling=false;
    let pollTimer:ReturnType<typeof setInterval>|undefined;
    let unsubscribe=()=>{};
    let cleaned=false;
    const buffered:SchoolRealtimeEvent[]=[];
    const seen=new Set<string>();
    const cleanup=()=>{
      if(cleaned)return;
      cleaned=true;
      if(pollTimer)clearInterval(pollTimer);
      unsubscribe();
    };
    const sendNow=(message:SchoolRealtimeMessage)=>{
      if(res.writableEnded)return;
      if(message.kind==="event"){
        if(seen.has(message.event.id))return;
        seen.add(message.event.id);
        if(seen.size>2000){const oldest=seen.values().next().value as string|undefined;if(oldest)seen.delete(oldest);}
      }
      const accepted=res.write(toSseMessage(message));
      if(accepted)deps.realtime?.ack(correlationId);else res.once("drain",()=>deps.realtime?.ack(correlationId));
    };
    unsubscribe=deps.realtime.subscribe({
      id:correlationId,tenantId:auth.tenantId,organizationId,
      eventTypes:constructionStream?CONSTRUCTION_REALTIME_EVENT_TYPES:EDUCATION_REALTIME_EVENT_TYPES,
      send:message=>{if(replaying){if(message.kind==="event")buffered.push(message.event);else sendNow(message);}else sendNow(message);},
      close:()=>{cleanup();res.end();}
    });
    res.on("close",cleanup);
    try{
      if(replayCursor!==undefined){
        const replay=await deps.realtimeStore!.replay(auth.tenantId,organizationId,replayCursor);
        if(replay.state==="CURSOR_EXPIRED"){
          sendNow({kind:"resync_required",reason:"CURSOR_EXPIRED",lastEventId:lastEventId});
          cleanup();res.end();return;
        }
        for(const event of replay.events){
          if(event.streamSequence)pollCursor=BigInt(event.streamSequence);
          sendNow({kind:"event",event});
        }
      }else if(constructionStream){
        // New construction subscribers start at the current durable head; old
        // events are replayed only when the client explicitly supplies a cursor.
        const snapshot=await deps.realtimeStore!.replay(auth.tenantId,organizationId,0n,1);
        pollCursor=snapshot.latestSequence??0n;
      }
      replaying=false;
      for(const event of buffered)sendNow({kind:"event",event});
      if(constructionStream){
        // Poll the durable stream as well as listening to the local hub. This
        // keeps SSE subscribers current when another API replica owns the lease.
        pollTimer=setInterval(()=>{
          if(polling||res.writableEnded||cleaned)return;
          polling=true;
          void deps.realtimeStore!.replay(auth.tenantId,organizationId,pollCursor,100)
            .then(replay=>{
              if(replay.state==="CURSOR_EXPIRED"){
                sendNow({kind:"resync_required",reason:"CURSOR_EXPIRED",lastEventId:pollCursor.toString()});
                cleanup();res.end();return;
              }
              for(const event of replay.events){
                if(event.streamSequence)pollCursor=BigInt(event.streamSequence);
                sendNow({kind:"event",event});
              }
            })
            .catch(()=>{cleanup();res.end();})
            .finally(()=>{polling=false;});
        },1000);
      }
    }catch(error){
      replaying=false;cleanup();res.end();return;
    }
    return;
   }
   if(r[0]==="construction-media-publish"){
     if(method!=="POST")throw new Error("BTP_MEDIA_PUBLISH_METHOD_NOT_ALLOWED");
     const projectId=String(r[1]??"");
     const uploadIntentId=String(r[2]??"");
     const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
     if(!uuid.test(projectId)||!uuid.test(uploadIntentId))throw new Error("BTP_MEDIA_ID_INVALID");
     const payload=parse(await readBody(req)) as Record<string,unknown>;
     const title=typeof payload.title==="string"?payload.title.trim():"";
     const caption=typeof payload.caption==="string"?payload.caption.trim():null;
     const progressPublicationId=payload.progressPublicationId===undefined||payload.progressPublicationId===null?null:String(payload.progressPublicationId);
     if(!title||title.length>180||(caption!==null&&caption.length>2000))throw new Error("BTP_MEDIA_PUBLICATION_METADATA_INVALID");
     if(progressPublicationId!==null&&!uuid.test(progressPublicationId))throw new Error("BTP_MEDIA_PROGRESS_ID_INVALID");
     const actorId=auth.actorId??auth.principal.userId;
     const client=await deps.syncClient();
     let publicationId="";
     let replayed=false;
     try{
       await client.query("BEGIN");
       await client.query("SELECT set_config('tpay.tenant_id',$1,true),set_config('tpay.organization_id',$2,true)",[auth.tenantId,organizationId]);
       const source=await client.query(
         `SELECT id,project_id,media_type,title,private_object_key,actual_mime_type,actual_byte_size,sha256
            FROM construction_client_media_upload_intents
           WHERE tenant_id=$1 AND organization_id=$2 AND project_id=$3 AND id=$4
             AND status='verified' AND scanner_verdict='clean' AND verified_at IS NOT NULL
           FOR KEY SHARE`,
         [auth.tenantId,organizationId,projectId,uploadIntentId]
       );
       if(!source.rows[0])throw new Error("BTP_MEDIA_NOT_VERIFIED_OR_NOT_FOUND");
       const existing=await client.query(
         "SELECT id,status FROM construction_client_media_publications WHERE tenant_id=$1 AND organization_id=$2 AND upload_intent_id=$3 FOR UPDATE",
         [auth.tenantId,organizationId,uploadIntentId]
       );
       if(existing.rows[0]){
         publicationId=String(existing.rows[0].id);
         if(existing.rows[0].status==="published"){
           replayed=true;
           await client.query("COMMIT");
           json(res,200,buildApiSuccess("v1",correlationId,{publicationId,status:"published",replayed:true}),correlationId);
           return;
         }
         if(existing.rows[0].status!=="pending_review")throw new Error("BTP_MEDIA_PUBLICATION_TERMINAL");
       }else{
         publicationId=randomUUID();
         const src=source.rows[0];
         await client.query(
           `INSERT INTO construction_client_media_publications
             (id,tenant_id,organization_id,project_id,progress_publication_id,upload_intent_id,
              media_type,title,caption,private_object_key,detected_mime_type,byte_size,sha256,
              uploaded_by,status)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'pending_review')`,
           [publicationId,auth.tenantId,organizationId,projectId,progressPublicationId,uploadIntentId,
            src.media_type,title,caption,src.private_object_key,src.actual_mime_type,src.actual_byte_size,
            src.sha256,actorId]
         );
       }
       await client.query("SELECT set_config('tpay.media_publication_context','server_publish',true)");
       const published=await client.query(
         "UPDATE construction_client_media_publications SET status='published',published_by=$2 WHERE tenant_id=$1 AND organization_id=$3 AND id=$4 AND status='pending_review' RETURNING id",
         [auth.tenantId,actorId,organizationId,publicationId]
       );
       if(published.rowCount!==1)throw new Error("BTP_MEDIA_PUBLICATION_CONFLICT");
       await client.query(
         "UPDATE construction_client_media_upload_intents SET media_publication_id=$5 WHERE tenant_id=$1 AND organization_id=$2 AND project_id=$3 AND id=$4",
         [auth.tenantId,organizationId,projectId,uploadIntentId,publicationId]
       );
       await client.query("COMMIT");
     }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
     finally{client.release?.();}
     json(res,201,buildApiSuccess("v1",correlationId,{publicationId,status:"published",replayed}),correlationId);
     return;
   }
   if(r[0]==="construction-client-media-content"){
     if(method!=="GET")throw new Error("BTP_MEDIA_CONTENT_METHOD_NOT_ALLOWED");
     const mediaId=String(r[1]??"");
     if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(mediaId))throw new Error("BTP_MEDIA_ID_INVALID");
     if(!deps.objectStorage)throw new Error("BTP_MEDIA_STORAGE_NOT_CONFIGURED");
     const client=await deps.syncClient();
     let source:{objectKey:string;mime:string;byteSize:number}|undefined;
     try{
       await client.query("BEGIN");
       await client.query("SELECT set_config('tpay.tenant_id',$1,true),set_config('tpay.organization_id',$2,true),set_config('tpay.subject_id',$3,true)",[auth.tenantId,organizationId,auth.principal.userId]);
       const result=await client.query(
         `SELECT m.private_object_key,m.detected_mime_type,m.byte_size
            FROM construction_client_media_publications m
            JOIN construction_client_media_upload_intents u
              ON u.tenant_id=m.tenant_id AND u.organization_id=m.organization_id
             AND u.project_id=m.project_id AND u.id=m.upload_intent_id
            JOIN construction_client_project_access a
              ON a.tenant_id=m.tenant_id AND a.organization_id=m.organization_id
             AND a.project_id=m.project_id AND a.client_subject_id=$3
           WHERE m.tenant_id=$1 AND m.organization_id=$2 AND m.id=$4
             AND m.status='published' AND u.status='verified'
             AND u.scanner_verdict='clean' AND u.verified_at IS NOT NULL
             AND a.status='active' AND a.revoked_at IS NULL
             AND a.valid_from<=clock_timestamp()
             AND (a.valid_until IS NULL OR a.valid_until>clock_timestamp())
           LIMIT 1`,
         [auth.tenantId,organizationId,auth.principal.userId,mediaId]
       );
       if(result.rows[0])source={
         objectKey:String(result.rows[0].private_object_key),
         mime:String(result.rows[0].detected_mime_type),
         byteSize:Number(result.rows[0].byte_size)
       };
       await client.query("COMMIT");
     }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
     finally{client.release?.();}
     if(!source){json(res,404,buildApiError(new Error("BTP_MEDIA_NOT_FOUND"),correlationId),correlationId);return;}
     const rangeHeader=req.headers.range;
     const parsedRange=rangeHeader===undefined?undefined:(typeof rangeHeader==="string"?parseSingleByteRange(rangeHeader,source.byteSize):null);
     if(rangeHeader!==undefined&&!parsedRange){
       res.statusCode=416;res.setHeader("content-range",`bytes */${source.byteSize}`);res.setHeader("cache-control","private, no-store, max-age=0");res.end();return;
     }
     const expectedBytes=parsedRange?parsedRange.end-parsedRange.start+1:source.byteSize;
     const normalizedRange=parsedRange?.header;
     const signed=createS3CompatiblePresigner(deps.objectStorage).presignDownload({objectKey:source.objectKey,expiresInSeconds:60});
     let upstream:Response;
     try{
       upstream=await (deps.objectStorageFetcher??fetch)(signed.url,{method:"GET",redirect:"error",cache:"no-store",...(normalizedRange?{headers:{range:normalizedRange}}:{})});
     }catch{json(res,502,buildApiError(new Error("BTP_MEDIA_STORAGE_READ_FAILED"),correlationId),correlationId);return;}
     if((rangeHeader&&upstream.status!==206)||(!rangeHeader&&upstream.status!==200)||!upstream.body){
       await upstream.body?.cancel().catch(()=>undefined);
       json(res,502,buildApiError(new Error("BTP_MEDIA_STORAGE_RESPONSE_INVALID"),correlationId),correlationId);return;
     }
     const length=upstream.headers.get("content-length");
     if(length!==null&&(!/^\d+$/.test(length)||!Number.isSafeInteger(Number(length)))){
       await upstream.body.cancel().catch(()=>undefined);
       json(res,502,buildApiError(new Error("BTP_MEDIA_STORAGE_LENGTH_INVALID"),correlationId),correlationId);return;
     }
     const encoding=upstream.headers.get("content-encoding");
     if(encoding&&encoding.toLowerCase()!=="identity"){
       await upstream.body.cancel().catch(()=>undefined);
       json(res,502,buildApiError(new Error("BTP_MEDIA_STORAGE_ENCODING_INVALID"),correlationId),correlationId);return;
     }
     if(parsedRange){
       const contentRange=upstream.headers.get("content-range");
       const parsed=contentRange?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
       if(!parsed||Number(parsed[1])!==parsedRange.start||Number(parsed[2])!==parsedRange.end||
          Number(parsed[3])!==source.byteSize||(length!==null&&Number(length)!==expectedBytes)){
         await upstream.body.cancel().catch(()=>undefined);
         json(res,502,buildApiError(new Error("BTP_MEDIA_STORAGE_RANGE_INVALID"),correlationId),correlationId);return;
       }
       res.statusCode=206;res.setHeader("content-range",contentRange!);
     }else res.statusCode=200;
     res.setHeader("content-type",source.mime);
     res.setHeader("content-length",String(expectedBytes));
     res.setHeader("accept-ranges","bytes");
     res.setHeader("cache-control","private, no-store, max-age=0");
     res.setHeader("content-disposition","inline");
     res.setHeader("x-content-type-options","nosniff");
     res.setHeader("content-security-policy","sandbox");
     res.setHeader("x-correlation-id",correlationId);
     const reader=upstream.body.getReader();
     let streamedBytes=0;
     try{
       while(true){
         const next=await reader.read();
         if(next.done)break;
         if(next.value){
           streamedBytes+=next.value.byteLength;
           if(streamedBytes>expectedBytes)throw new Error("BTP_MEDIA_STREAM_LENGTH_EXCEEDED");
           if(!res.write(Buffer.from(next.value)))await new Promise<void>(resolve=>res.once("drain",resolve));
         }
       }
       if(streamedBytes!==expectedBytes)throw new Error("BTP_MEDIA_STREAM_LENGTH_MISMATCH");
       res.end();
     }catch{
       await reader.cancel().catch(()=>undefined);
       if(!res.writableEnded)res.destroy();
     }finally{reader.releaseLock();}
     return;
   }
   if(r[0].startsWith("construction-read-")||r[0]==="construction-client-portal"||r[0]==="construction-client-project"){
    if(method!=="GET")throw new Error("CONSTRUCTION_READ_METHOD_NOT_ALLOWED");
    const client=await deps.syncClient();
    let responseStatus=200;
    let responseData:Record<string,unknown>={};
    try{
      await client.query("BEGIN");
      await client.query("SELECT set_config('tpay.tenant_id',$1,true), set_config('tpay.organization_id',$2,true)",[auth.tenantId,organizationId]);
      if(r[0].startsWith("construction-client-")) await client.query("SELECT set_config('tpay.subject_id',$1,true)",[auth.principal.userId]);
      if(r[0]==="construction-client-portal"){
        const result=await client.query(
          `SELECT p.id,p.code,p.name,p.status,p.currency,p.planned_start_date,p.planned_end_date,
                  p.site_address,a.valid_from AS access_valid_from,
                  latest.progress_percent,latest.progress_title,latest.progress_published_at,
                  (SELECT count(*)::int FROM construction_client_progress_publications cp
                    WHERE cp.tenant_id=p.tenant_id AND cp.organization_id=p.organization_id
                      AND cp.project_id=p.id AND cp.status='published') AS published_update_count,
                  (SELECT count(*)::int FROM construction_client_media_publications cm
                    WHERE cm.tenant_id=p.tenant_id AND cm.organization_id=p.organization_id
                      AND cm.project_id=p.id AND cm.status='published') AS published_media_count
             FROM construction_client_project_access a
             JOIN construction_projects p ON p.tenant_id=a.tenant_id AND p.organization_id=a.organization_id AND p.id=a.project_id
             LEFT JOIN LATERAL (
               SELECT progress_percent,title AS progress_title,published_at AS progress_published_at
                 FROM construction_client_progress_publications cp
                WHERE cp.tenant_id=p.tenant_id AND cp.organization_id=p.organization_id
                  AND cp.project_id=p.id AND cp.status='published'
                ORDER BY cp.published_at DESC,cp.revision DESC LIMIT 1
             ) latest ON true
            WHERE a.tenant_id=$1 AND a.organization_id=$2 AND a.client_subject_id=$3
              AND a.status='active' AND a.revoked_at IS NULL
              AND a.valid_from<=now() AND (a.valid_until IS NULL OR a.valid_until>now())
            ORDER BY p.updated_at DESC,p.id LIMIT 100`,
          [auth.tenantId,organizationId,auth.principal.userId]
        );
        responseData={items:result.rows};
      }else if(r[0]==="construction-client-project"){
        const projectId=String(r[1]??"");
        if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(projectId))throw new Error("CONSTRUCTION_PROJECT_ID_INVALID");
        const project=await client.query(
          `SELECT p.id,p.code,p.name,p.description,p.status,p.currency,p.planned_start_date,p.planned_end_date,p.site_address
             FROM construction_client_project_access a
             JOIN construction_projects p ON p.tenant_id=a.tenant_id AND p.organization_id=a.organization_id AND p.id=a.project_id
            WHERE a.tenant_id=$1 AND a.organization_id=$2 AND a.client_subject_id=$3 AND a.project_id=$4
              AND a.status='active' AND a.revoked_at IS NULL
              AND a.valid_from<=now() AND (a.valid_until IS NULL OR a.valid_until>now())
            LIMIT 1`,
          [auth.tenantId,organizationId,auth.principal.userId,projectId]
        );
        if(!project.rows[0])responseStatus=404;
        else{
          const [sites,progress,media]=await Promise.all([
            client.query("SELECT id,code,name,status FROM construction_sites WHERE tenant_id=$1 AND organization_id=$2 AND project_id=$3 ORDER BY name,id",[auth.tenantId,organizationId,projectId]),
            client.query("SELECT id,site_id,milestone_code,title,summary,progress_percent,published_at,revision FROM construction_client_progress_publications WHERE tenant_id=$1 AND organization_id=$2 AND project_id=$3 AND status='published' ORDER BY published_at DESC,revision DESC LIMIT 200",[auth.tenantId,organizationId,projectId]),
            client.query("SELECT id,progress_publication_id,media_type,title,caption,detected_mime_type,byte_size,captured_at,published_at FROM construction_client_media_publications WHERE tenant_id=$1 AND organization_id=$2 AND project_id=$3 AND status='published' ORDER BY captured_at DESC NULLS LAST,published_at DESC LIMIT 200",[auth.tenantId,organizationId,projectId])
          ]);
          responseData={project:project.rows[0],sites:sites.rows,progress:progress.rows,media:media.rows};
        }
      }else if(r[0]==="construction-read-dashboard"){
        const result=await client.query(
          `SELECT
             (SELECT count(*)::int FROM construction_projects WHERE tenant_id=$1 AND organization_id=$2) AS project_count,
             (SELECT count(*)::int FROM construction_projects WHERE tenant_id=$1 AND organization_id=$2 AND status='active') AS active_project_count,
             (SELECT count(*)::int FROM construction_sites WHERE tenant_id=$1 AND organization_id=$2) AS site_count,
             (SELECT count(*)::int FROM construction_sites WHERE tenant_id=$1 AND organization_id=$2 AND status='active') AS active_site_count,
             (SELECT count(*)::int FROM construction_tasks WHERE tenant_id=$1 AND organization_id=$2) AS task_count,
             (SELECT count(*)::int FROM construction_tasks WHERE tenant_id=$1 AND organization_id=$2 AND status='todo') AS todo_task_count,
             (SELECT count(*)::int FROM construction_tasks WHERE tenant_id=$1 AND organization_id=$2 AND status='in_progress') AS in_progress_task_count,
             (SELECT count(*)::int FROM construction_tasks WHERE tenant_id=$1 AND organization_id=$2 AND status='blocked') AS blocked_task_count,
             (SELECT count(*)::int FROM construction_tasks WHERE tenant_id=$1 AND organization_id=$2 AND status='done') AS done_task_count,
             (SELECT count(*)::int FROM construction_site_diary_entries WHERE tenant_id=$1 AND organization_id=$2 AND entry_date>=CURRENT_DATE-7) AS diary_last_7_days`,
          [auth.tenantId,organizationId]
        );
        responseData={metrics:result.rows[0]??{}};
      }else if(r[0]==="construction-read-projects"){
        const result=await client.query(
          `SELECT id,code,name,description,client_id,status,currency,planned_start_date,planned_end_date,site_address,version,created_at,updated_at
             FROM construction_projects WHERE tenant_id=$1 AND organization_id=$2
             ORDER BY updated_at DESC,id LIMIT 200`,
          [auth.tenantId,organizationId]
        );
        responseData={items:result.rows};
      }else if(r[0]==="construction-read-project"){
        const projectId=String(r[1]??"");
        if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(projectId)){
          throw new Error("CONSTRUCTION_PROJECT_ID_INVALID");
        }
        const result=await client.query(
          `SELECT id,code,name,description,client_id,status,currency,planned_start_date,planned_end_date,site_address,version,created_at,updated_at
             FROM construction_projects WHERE tenant_id=$1 AND organization_id=$2 AND id=$3`,
          [auth.tenantId,organizationId,projectId]
        );
        if(!result.rows[0])responseStatus=404;
        else responseData={project:result.rows[0]};
      }else if(r[0]==="construction-read-sites"){
        const result=await client.query(
          `SELECT id,project_id,code,name,address,status,version,created_at,updated_at
             FROM construction_sites WHERE tenant_id=$1 AND organization_id=$2
             ORDER BY updated_at DESC,id LIMIT 200`,
          [auth.tenantId,organizationId]
        );
        responseData={items:result.rows};
      }else if(r[0]==="construction-read-tasks"){
        const result=await client.query(
          `SELECT id,project_id,site_id,title,description,status,priority,assigned_to,due_date,version,created_at,updated_at
             FROM construction_tasks WHERE tenant_id=$1 AND organization_id=$2
             ORDER BY updated_at DESC,id LIMIT 300`,
          [auth.tenantId,organizationId]
        );
        responseData={items:result.rows};
      }else if(r[0]==="construction-read-site-diary"){
        const result=await client.query(
          `SELECT id,project_id,site_id,entry_date,weather_summary,work_summary,blockers,crew_count,status,version,created_at,updated_at
             FROM construction_site_diary_entries WHERE tenant_id=$1 AND organization_id=$2
             ORDER BY entry_date DESC,created_at DESC LIMIT 200`,
          [auth.tenantId,organizationId]
        );
        responseData={items:result.rows};
      }else if(r[0]==="construction-read-suppliers"){
        const result=await client.query(
          `SELECT id,supplier_code,legal_name,display_name,email,phone,address,status,created_at,updated_at
             FROM construction_suppliers WHERE tenant_id=$1 AND organization_id=$2
             ORDER BY updated_at DESC,id LIMIT 200`,
          [auth.tenantId,organizationId]
        );
        responseData={items:result.rows};
      }else if(r[0]==="construction-read-materials"){
        const result=await client.query(
          `SELECT id,sku,name,description,unit_code,reorder_threshold,is_active,created_at,updated_at
             FROM construction_materials WHERE tenant_id=$1 AND organization_id=$2
             ORDER BY name,id LIMIT 300`,
          [auth.tenantId,organizationId]
        );
        responseData={items:result.rows};
      }else if(r[0]==="construction-read-purchase-requests"){
        const result=await client.query(
          `SELECT pr.id,pr.project_id,p.code AS project_code,pr.site_id,s.code AS site_code,
                  pr.request_code,pr.status,pr.needed_by,pr.reason,pr.requested_by,
                  pr.submitted_at,pr.decided_at,pr.decision_actor_id,pr.version,pr.created_at,
                  count(pri.id)::int AS item_count
             FROM construction_purchase_requests pr
             JOIN construction_projects p ON p.tenant_id=pr.tenant_id AND p.organization_id=pr.organization_id AND p.id=pr.project_id
             LEFT JOIN construction_sites s ON s.tenant_id=pr.tenant_id AND s.organization_id=pr.organization_id AND s.id=pr.site_id
             LEFT JOIN construction_purchase_request_items pri ON pri.tenant_id=pr.tenant_id AND pri.organization_id=pr.organization_id AND pri.request_id=pr.id
            WHERE pr.tenant_id=$1 AND pr.organization_id=$2
            GROUP BY pr.id,p.code,s.code ORDER BY pr.created_at DESC,pr.id LIMIT 200`,
          [auth.tenantId,organizationId]
        );
        responseData={items:result.rows};
      }else if(r[0]==="construction-read-purchase-orders"){
        const result=await client.query(
          `SELECT po.id,po.project_id,po.site_id,po.request_id,po.supplier_id,s.legal_name AS supplier_name,
                  po.order_code,po.status,po.currency,po.expected_delivery_date,po.issued_at,po.version,po.created_at
             FROM construction_purchase_orders po
             JOIN construction_suppliers s ON s.tenant_id=po.tenant_id AND s.organization_id=po.organization_id AND s.id=po.supplier_id
            WHERE po.tenant_id=$1 AND po.organization_id=$2
            ORDER BY po.created_at DESC,po.id LIMIT 200`,
          [auth.tenantId,organizationId]
        );
        responseData={items:result.rows};
      }else if(r[0]==="construction-read-goods-receipts"){
        const result=await client.query(
          `SELECT gr.id,gr.purchase_order_id,po.order_code,gr.receipt_code,gr.status,
                  gr.received_by,gr.received_at,gr.notes,gr.created_at
             FROM construction_goods_receipts gr
             JOIN construction_purchase_orders po ON po.tenant_id=gr.tenant_id AND po.organization_id=gr.organization_id AND po.id=gr.purchase_order_id
            WHERE gr.tenant_id=$1 AND gr.organization_id=$2
            ORDER BY gr.created_at DESC,gr.id LIMIT 200`,
          [auth.tenantId,organizationId]
        );
        responseData={items:result.rows};
      }else if(r[0]==="construction-read-inventory"){
        const result=await client.query(
          `SELECT b.id,b.site_id,s.code AS site_code,s.name AS site_name,b.material_id,m.sku,m.name AS material_name,
                  m.unit_code,b.quantity,m.reorder_threshold,(b.quantity<=m.reorder_threshold) AS reorder_required,b.updated_at
             FROM construction_inventory_balances b
             JOIN construction_sites s ON s.tenant_id=b.tenant_id AND s.organization_id=b.organization_id AND s.id=b.site_id
             JOIN construction_materials m ON m.tenant_id=b.tenant_id AND m.organization_id=b.organization_id AND m.id=b.material_id
            WHERE b.tenant_id=$1 AND b.organization_id=$2
            ORDER BY reorder_required DESC,s.name,m.name LIMIT 500`,
          [auth.tenantId,organizationId]
        );
        responseData={items:result.rows};
      }else if(r[0]==="construction-read-equipment"){
        const result=await client.query(
          `SELECT a.id,a.asset_code,a.name,a.category,a.ownership,a.status,a.serial_number,a.meter_unit,a.meter_value,
                  ea.project_id,ea.site_id,ea.assigned_to,ea.starts_at AS assigned_at
             FROM construction_equipment_assets a
             LEFT JOIN construction_equipment_assignments ea
               ON ea.tenant_id=a.tenant_id AND ea.organization_id=a.organization_id AND ea.equipment_id=a.id AND ea.released_at IS NULL
            WHERE a.tenant_id=$1 AND a.organization_id=$2
            ORDER BY a.status,a.name LIMIT 300`,
          [auth.tenantId,organizationId]
        );
        responseData={items:result.rows};
      }else if(r[0]==="construction-read-equipment-maintenance"){
        const result=await client.query(
          `SELECT m.id,m.equipment_id,a.asset_code,a.name AS equipment_name,m.maintenance_type,m.status,
                  m.description,m.scheduled_at,m.completed_at,m.meter_value,m.created_at
             FROM construction_equipment_maintenance m
             JOIN construction_equipment_assets a ON a.tenant_id=m.tenant_id AND a.organization_id=m.organization_id AND a.id=m.equipment_id
            WHERE m.tenant_id=$1 AND m.organization_id=$2
            ORDER BY m.scheduled_at,m.id LIMIT 300`,
          [auth.tenantId,organizationId]
        );
        responseData={items:result.rows};
      }
      await client.query("COMMIT");
    }catch(error){
      await client.query("ROLLBACK").catch(()=>undefined);
      throw error;
    }finally{
      client.release?.();
    }
    if(responseStatus===404){
      json(res,404,buildApiError(new Error("CONSTRUCTION_PROJECT_NOT_FOUND"),correlationId),correlationId);
    }else{
      json(res,200,buildApiSuccess("v1",correlationId,responseData),correlationId);
    }
    return;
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
   const isConstructionCommand=r[0].startsWith("construction-command");
   const isMediaUploadIntent=r[0]==="construction-media-upload-intent"||r[0]==="construction-media-upload-complete";
   const dedupe=method==="GET"||isConstructionCommand||isMediaUploadIntent?null:await gateway.reserveOrReplay({organizationId,key:idem,requestHash,route:path,expiresAt:new Date(Date.now()+86400000).toISOString()});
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
   if(r[0]==="construction-media-upload-intent"){
     if(method!=="POST")throw new Error("BTP_MEDIA_UPLOAD_METHOD_NOT_ALLOWED");
     if(!deps.objectStorage)throw new Error("OBJECT_STORAGE_NOT_CONFIGURED");
     const projectId=String(r[1]??"");
     if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(projectId))throw new Error("CONSTRUCTION_PROJECT_ID_INVALID");
     const payload=body as Record<string,unknown>;
     const mediaType=String(payload.mediaType??"");
     const title=String(payload.title??"").trim();
     const declaredMimeType=String(payload.declaredMimeType??"").trim().toLowerCase();
     const declaredByteSize=Number(payload.declaredByteSize);
     const limits:Record<string,number>={"image/jpeg":20*1024*1024,"image/png":20*1024*1024,"image/webp":20*1024*1024,"video/mp4":512*1024*1024,"video/webm":512*1024*1024,"model/gltf-binary":100*1024*1024,"model/gltf+json":20*1024*1024,"application/pdf":100*1024*1024};
     const allowed:Record<string,string[]>={photo:["image/jpeg","image/png","image/webp"],video:["video/mp4","video/webm"],model_3d:["model/gltf-binary","model/gltf+json"],plan:["application/pdf"]};
     const maxByteSize=limits[declaredMimeType];
     if(!allowed[mediaType]?.includes(declaredMimeType)||maxByteSize===undefined||title.length<1||title.length>180||!Number.isSafeInteger(declaredByteSize)||declaredByteSize<1||declaredByteSize>maxByteSize)throw new Error("BTP_MEDIA_UPLOAD_INTENT_INPUT_INVALID");
     const now=(deps.now??(()=>new Date()))();
     const intentId=randomUUID();
     const objectKey="private/"+auth.tenantId+"/"+organizationId+"/"+projectId+"/"+intentId;
     const expiresAt=new Date(now.getTime()+10*60_000).toISOString();
     const client=await deps.syncClient();
     let intent:Record<string,unknown>|undefined;
     let upload:PresignedObjectUrl|undefined;
     try{
       await client.query("BEGIN");
       await client.query("SELECT set_config('tpay.tenant_id',$1,true),set_config('tpay.organization_id',$2,true)",[auth.tenantId,organizationId]);
       const inserted=await client.query(
         "INSERT INTO construction_client_media_upload_intents(id,tenant_id,organization_id,project_id,media_type,title,declared_mime_type,declared_byte_size,private_object_key,idempotency_key,requested_by,expires_at) "+
         "SELECT $1,$2,$3,p.id,$5,$6,$7,$8,$9,$10,$11,$12::timestamptz FROM construction_projects p WHERE p.tenant_id=$2 AND p.organization_id=$3 AND p.id=$4 "+
         "ON CONFLICT (tenant_id,organization_id,requested_by,idempotency_key) DO NOTHING "+
         "RETURNING id,project_id,media_type,title,declared_mime_type,declared_byte_size,status,expires_at,private_object_key",
         [intentId,auth.tenantId,organizationId,projectId,mediaType,title,declaredMimeType,declaredByteSize,objectKey,idem,auth.principal.userId,expiresAt]
       );
       if(inserted.rows[0])intent=inserted.rows[0];
       else{
         const existing=await client.query(
           "SELECT id,project_id,media_type,title,declared_mime_type,declared_byte_size,status,expires_at,private_object_key FROM construction_client_media_upload_intents WHERE tenant_id=$1 AND organization_id=$2 AND requested_by=$3 AND idempotency_key=$4 FOR UPDATE",
           [auth.tenantId,organizationId,auth.principal.userId,idem]
         );
         const row=existing.rows[0];
         if(!row){
           const project=await client.query("SELECT 1 FROM construction_projects WHERE tenant_id=$1 AND organization_id=$2 AND id=$3",[auth.tenantId,organizationId,projectId]);
           if(!project.rows[0])throw new Error("CONSTRUCTION_PROJECT_NOT_FOUND");
           throw new Error("BTP_MEDIA_UPLOAD_INTENT_CREATE_FAILED");
         }
         if(String(row.project_id)!==projectId||String(row.media_type)!==mediaType||String(row.title)!==title||String(row.declared_mime_type)!==declaredMimeType||Number(row.declared_byte_size)!==declaredByteSize)throw new Error("API_IDEMPOTENCY_CONFLICT");
         if(String(row.status)!=="created"||Date.parse(String(row.expires_at))<=now.getTime())throw new Error("BTP_MEDIA_UPLOAD_INTENT_NOT_ACTIVE");
         intent=row;
       }
       const remainingSeconds=Math.floor((Date.parse(String(intent?.expires_at))-now.getTime())/1000);
       const uploadTtl=Math.min(120,remainingSeconds);
       if(!Number.isInteger(uploadTtl)||uploadTtl<1)throw new Error("BTP_MEDIA_UPLOAD_INTENT_NOT_ACTIVE");
       const presigner=createS3CompatiblePresigner(deps.objectStorage,()=>now);
       upload=presigner.presignUpload({objectKey:String(intent?.private_object_key??objectKey),contentType:declaredMimeType,expiresInSeconds:uploadTtl});
       const expiryUpdate=await client.query(
         "UPDATE construction_client_media_upload_intents SET upload_url_expires_at=$4::timestamptz WHERE tenant_id=$1 AND organization_id=$2 AND id=$3 AND status='created'",
         [auth.tenantId,organizationId,String(intent?.id??intentId),upload!.expiresAt]
       );
       if(expiryUpdate.rowCount!==1)throw new Error("BTP_MEDIA_UPLOAD_INTENT_NOT_ACTIVE");
       await client.query("COMMIT");
     }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
     finally{client.release?.();}
     data={intent:{id:intent?.id,projectId:intent?.project_id,mediaType:intent?.media_type,title:intent?.title,declaredMimeType:intent?.declared_mime_type,declaredByteSize:intent?.declared_byte_size,status:intent?.status,expiresAt:intent?.expires_at},upload:{url:upload!.url,method:upload!.method,expiresAt:upload!.expiresAt,requiredHeaders:upload!.requiredHeaders}};
   }else if(r[0]==="construction-media-upload-complete"){
     if(method!=="POST")throw new Error("BTP_MEDIA_UPLOAD_METHOD_NOT_ALLOWED");
     if(!deps.objectStorage)throw new Error("OBJECT_STORAGE_NOT_CONFIGURED");
     const intentId=String(r[1]??"");
     if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(intentId))throw new Error("BTP_MEDIA_UPLOAD_INTENT_ID_INVALID");
     const client=await deps.syncClient();
     let intent:Record<string,unknown>|undefined;
     try{
       await client.query("BEGIN");
       await client.query("SELECT set_config('tpay.tenant_id',$1,true),set_config('tpay.organization_id',$2,true)",[auth.tenantId,organizationId]);
       const selected=await client.query(
         "SELECT id,project_id,media_type,title,declared_mime_type,declared_byte_size,private_object_key,status,expires_at,upload_url_expires_at FROM construction_client_media_upload_intents WHERE tenant_id=$1 AND organization_id=$2 AND id=$3 AND requested_by=$4 LIMIT 1",
         [auth.tenantId,organizationId,intentId,auth.principal.userId]
       );
       intent=selected.rows[0];
       await client.query("COMMIT");
     }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
     finally{client.release?.();}
     if(!intent)throw new Error("BTP_MEDIA_UPLOAD_INTENT_NOT_FOUND");
     const currentStatus=String(intent.status);
     if(["uploaded","quarantined","verified","rejected"].includes(currentStatus)){
       data={intent:{id:intent.id,status:currentStatus,replayed:true}};
     }else{
       const now=(deps.now??(()=>new Date()))();
       if(currentStatus!=="created"||Date.parse(String(intent.expires_at))<=now.getTime())throw new Error("BTP_MEDIA_UPLOAD_INTENT_NOT_ACTIVE");
       const uploadUrlExpiresAt=Date.parse(String(intent.upload_url_expires_at??""));
       if(!Number.isFinite(uploadUrlExpiresAt))throw new Error("BTP_MEDIA_UPLOAD_URL_EXPIRY_MISSING");
       if(uploadUrlExpiresAt>now.getTime())throw new Error("BTP_MEDIA_UPLOAD_URL_STILL_VALID");
       const finalize=await deps.syncClient();
       try{
         await finalize.query("BEGIN");
         await finalize.query("SELECT set_config('tpay.tenant_id',$1,true),set_config('tpay.organization_id',$2,true)",[auth.tenantId,organizationId]);
         const uploaded=await finalize.query(
           "UPDATE construction_client_media_upload_intents SET status='uploaded',uploaded_at=clock_timestamp() WHERE tenant_id=$1 AND organization_id=$2 AND id=$3 AND requested_by=$4 AND status='created' AND upload_url_expires_at<=clock_timestamp()",
           [auth.tenantId,organizationId,intentId,auth.principal.userId]
         );
         if(uploaded.rowCount!==1)throw new Error("BTP_MEDIA_UPLOAD_COMPLETION_CONFLICT");
         await finalize.query("COMMIT");
       }catch(error){await finalize.query("ROLLBACK").catch(()=>undefined);throw error;}
       finally{finalize.release?.();}
       data={intent:{id:intentId,projectId:intent.project_id,status:"uploaded",verification:"pending"}};
     }
   }else if(["construction-invoice-create","construction-invoice-item-add","construction-invoice-issue","construction-invoice-list","construction-client-invoice-list","construction-client-invoice-detail"].includes(r[0])){
     const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
     const projectId=r[0]==="construction-invoice-create"||r[0]==="construction-invoice-list"?String(r[1]??""):"";
     const invoiceId=r[0]==="construction-invoice-item-add"||r[0]==="construction-invoice-issue"||r[0]==="construction-client-invoice-detail"?String(r[1]??""):"";
     if(projectId&&!uuid.test(projectId))throw new Error("BTP_INVOICE_PROJECT_ID_INVALID");
     if(invoiceId&&!uuid.test(invoiceId))throw new Error("BTP_INVOICE_ID_INVALID");
     const client=await deps.syncClient();
     try{
       await client.query("BEGIN");
       await client.query("SELECT set_config('tpay.tenant_id',$1,true),set_config('tpay.organization_id',$2,true)",[auth.tenantId,organizationId]);
       if(r[0]==="construction-client-invoice-list"||r[0]==="construction-client-invoice-detail"){
         if(method!=="GET")throw new Error("BTP_CLIENT_INVOICE_METHOD_NOT_ALLOWED");
         await client.query("SELECT set_config('tpay.subject_id',$1,true)",[auth.principal.userId]);
         const rows=await client.query(
           `SELECT i.id,i.project_id,i.invoice_number,i.status,i.currency,i.subtotal_minor::text,i.tax_minor::text,i.total_minor::text,i.paid_minor::text,i.issue_date,i.due_date,i.issued_at,i.terms,p.code AS project_code,p.name AS project_name
              FROM construction_invoices i
              JOIN construction_client_project_access a ON a.tenant_id=i.tenant_id AND a.organization_id=i.organization_id AND a.project_id=i.project_id AND a.client_subject_id=$3
              JOIN construction_projects p ON p.tenant_id=i.tenant_id AND p.organization_id=i.organization_id AND p.id=i.project_id
             WHERE i.tenant_id=$1 AND i.organization_id=$2 AND a.status='active' AND a.revoked_at IS NULL
               AND a.valid_from<=clock_timestamp() AND (a.valid_until IS NULL OR a.valid_until>clock_timestamp())
               AND i.status<>'draft' AND ($4::uuid IS NULL OR i.id=$4)
             ORDER BY i.created_at DESC,i.id LIMIT 200`,
           [auth.tenantId,organizationId,auth.principal.userId,invoiceId||null]
         );
         if(r[0]==="construction-client-invoice-detail"&&!rows.rows[0])throw new Error("BTP_CLIENT_INVOICE_NOT_FOUND");
         if(r[0]==="construction-client-invoice-detail"){
           const items=await client.query("SELECT position,description,quantity_milli::text,unit_code,unit_price_minor::text,tax_rate_bps,line_subtotal_minor::text,line_tax_minor::text,line_total_minor::text FROM construction_invoice_items WHERE tenant_id=$1 AND organization_id=$2 AND invoice_id=$3 ORDER BY position",[auth.tenantId,organizationId,invoiceId]);
           const events=await client.query("SELECT event_type,payload,occurred_at FROM construction_invoice_events WHERE tenant_id=$1 AND organization_id=$2 AND invoice_id=$3 ORDER BY occurred_at DESC LIMIT 100",[auth.tenantId,organizationId,invoiceId]);
           const receipts=await client.query("SELECT receipt_number,amount_minor::text,currency,provider_code,provider_reference,ledger_transaction_id,receipt_sha256,issued_at FROM construction_payment_receipts WHERE tenant_id=$1 AND organization_id=$2 AND invoice_id=$3 ORDER BY issued_at DESC",[auth.tenantId,organizationId,invoiceId]);
           data={invoice:rows.rows[0],items:items.rows,events:events.rows,receipts:receipts.rows};
         }else data={items:rows.rows};
       }else if(r[0]==="construction-invoice-list"){
         if(method!=="GET")throw new Error("BTP_INVOICE_LIST_METHOD_NOT_ALLOWED");
         const listed=await client.query("SELECT id,project_id,invoice_number,status,currency,subtotal_minor::text,tax_minor::text,total_minor::text,paid_minor::text,issue_date,due_date,issued_at,created_at FROM construction_invoices WHERE tenant_id=$1 AND organization_id=$2 AND project_id=$3 ORDER BY created_at DESC,id LIMIT 200",[auth.tenantId,organizationId,projectId]);
         data={items:listed.rows};
       }else if(r[0]==="construction-invoice-create"){
         if(method!=="POST")throw new Error("BTP_INVOICE_CREATE_METHOD_NOT_ALLOWED");
         const payload=body as Record<string,unknown>;
         const clientSubjectId=String(payload.clientSubjectId??"");
         const dueDate=payload.dueDate==null?null:String(payload.dueDate);
         const terms=payload.terms==null?null:String(payload.terms).trim();
         if(!uuid.test(clientSubjectId)||(dueDate!==null&&!/^\d{4}-\d{2}-\d{2}$/.test(dueDate))||(terms!==null&&terms.length>4000))throw new Error("BTP_INVOICE_DRAFT_INPUT_INVALID");
         const project=await client.query("SELECT id,code,name,currency FROM construction_projects WHERE tenant_id=$1 AND organization_id=$2 AND id=$3 FOR KEY SHARE",[auth.tenantId,organizationId,projectId]);
         if(!project.rows[0])throw new Error("CONSTRUCTION_PROJECT_NOT_FOUND");
         if(String(project.rows[0].currency)!=="XOF")throw new Error("BTP_INVOICE_CURRENCY_UNSUPPORTED");
         const grant=await client.query("SELECT 1 FROM construction_client_project_access WHERE tenant_id=$1 AND organization_id=$2 AND project_id=$3 AND client_subject_id=$4 AND status='active' AND revoked_at IS NULL AND valid_from<=clock_timestamp() AND (valid_until IS NULL OR valid_until>clock_timestamp()) LIMIT 1",[auth.tenantId,organizationId,projectId,clientSubjectId]);
         if(!grant.rows[0])throw new Error("BTP_INVOICE_CLIENT_GRANT_REQUIRED");
         const year=(deps.now??(()=>new Date()))().getUTCFullYear();
         const sequence=await client.query("INSERT INTO construction_invoice_sequences(tenant_id,organization_id,invoice_year,next_value) VALUES($1,$2,$3,1) ON CONFLICT(tenant_id,organization_id,invoice_year) DO UPDATE SET next_value=construction_invoice_sequences.next_value+1 RETURNING next_value",[auth.tenantId,organizationId,year]);
         const serial=Number(sequence.rows[0]?.next_value);
         if(!Number.isSafeInteger(serial)||serial<1)throw new Error("BTP_INVOICE_SEQUENCE_INVALID");
         const invoiceNumber="BTP-"+year+"-"+String(serial).padStart(6,"0");
         const invoiceId=randomUUID();
         const snapshot={clientSubjectId,projectCode:String(project.rows[0].code),projectName:String(project.rows[0].name)};
         const inserted=await client.query("INSERT INTO construction_invoices(id,tenant_id,organization_id,project_id,invoice_number,client_subject_id,status,currency,due_date,client_snapshot,terms,created_by) VALUES($1,$2,$3,$4,$5,$6,'draft','XOF',$7::date,$8::jsonb,$9,$10) RETURNING id,invoice_number,status,currency,project_id,client_subject_id,due_date,created_at",[invoiceId,auth.tenantId,organizationId,projectId,invoiceNumber,clientSubjectId,dueDate,JSON.stringify(snapshot),terms,auth.principal.userId]);
         await client.query("INSERT INTO construction_invoice_events(id,tenant_id,organization_id,invoice_id,actor_id,event_type,payload) VALUES($1,$2,$3,$4,$5,'created',$6::jsonb)",[randomUUID(),auth.tenantId,organizationId,invoiceId,auth.principal.userId,JSON.stringify({invoiceNumber,projectId,clientSubjectId})]);
         data={invoice:inserted.rows[0],replayed:false};
       }else if(r[0]==="construction-invoice-item-add"){
         if(method!=="POST")throw new Error("BTP_INVOICE_ITEM_METHOD_NOT_ALLOWED");
         const payload=body as Record<string,unknown>;
         const description=String(payload.description??"").trim(),unitCode=String(payload.unitCode??"").toUpperCase();
         const quantity=String(payload.quantityMilli??""),unitPrice=String(payload.unitPriceMinor??""),taxRate=Number(payload.taxRateBps??0);
         if(description.length<1||description.length>1000||!/^[A-Z0-9]{1,12}$/.test(unitCode)||!/^\d+$/.test(quantity)||BigInt(quantity)<=0n||!/^[0-9]+$/.test(unitPrice)||!Number.isInteger(taxRate)||taxRate<0||taxRate>10000)throw new Error("BTP_INVOICE_ITEM_INPUT_INVALID");
         const invoice=await client.query("SELECT id,status FROM construction_invoices WHERE tenant_id=$1 AND organization_id=$2 AND id=$3 FOR UPDATE",[auth.tenantId,organizationId,invoiceId]);
         if(!invoice.rows[0])throw new Error("BTP_INVOICE_NOT_FOUND");
         if(String(invoice.rows[0].status)!=="draft")throw new Error("BTP_INVOICE_NOT_DRAFT");
         const subtotal=(BigInt(quantity)*BigInt(unitPrice)+500n)/1000n;
         const tax=(subtotal*BigInt(taxRate)+5000n)/10000n;
         const totals=await client.query("SELECT COALESCE(MAX(position),0)+1 AS next_position FROM construction_invoice_items WHERE tenant_id=$1 AND organization_id=$2 AND invoice_id=$3",[auth.tenantId,organizationId,invoiceId]);
         const position=Number(totals.rows[0]?.next_position??1);
         if(position>500)throw new Error("BTP_INVOICE_ITEM_LIMIT");
         const item=await client.query("INSERT INTO construction_invoice_items(id,tenant_id,organization_id,invoice_id,position,description,quantity_milli,unit_code,unit_price_minor,tax_rate_bps,line_subtotal_minor,line_tax_minor,line_total_minor) VALUES($1,$2,$3,$4,$5,$6,$7::bigint,$8,$9::bigint,$10,$11::bigint,$12::bigint,$13::bigint) RETURNING id,position,description,quantity_milli::text,unit_code,unit_price_minor::text,tax_rate_bps,line_subtotal_minor::text,line_tax_minor::text,line_total_minor::text",[randomUUID(),auth.tenantId,organizationId,invoiceId,position,description,quantity,unitCode,unitPrice,taxRate,subtotal.toString(),tax.toString(),(subtotal+tax).toString()]);
         const itemRow=item.rows[0];
         if(!itemRow)throw new Error("BTP_INVOICE_ITEM_INSERT_FAILED");
         const sums=await client.query("SELECT COALESCE(SUM(line_subtotal_minor),0)::text AS subtotal,COALESCE(SUM(line_tax_minor),0)::text AS tax,COALESCE(SUM(line_total_minor),0)::text AS total FROM construction_invoice_items WHERE tenant_id=$1 AND organization_id=$2 AND invoice_id=$3",[auth.tenantId,organizationId,invoiceId]);
         const sumRow=sums.rows[0];
         if(!sumRow)throw new Error("BTP_INVOICE_TOTALS_UNAVAILABLE");
         await client.query("UPDATE construction_invoices SET subtotal_minor=$4::bigint,tax_minor=$5::bigint,total_minor=$6::bigint,version=version+1,updated_at=now() WHERE tenant_id=$1 AND organization_id=$2 AND id=$3 AND status='draft'",[auth.tenantId,organizationId,invoiceId,sumRow.subtotal,sumRow.tax,sumRow.total]);
         await client.query("INSERT INTO construction_invoice_events(id,tenant_id,organization_id,invoice_id,actor_id,event_type,payload) VALUES($1,$2,$3,$4,$5,'item_added',$6::jsonb)",[randomUUID(),auth.tenantId,organizationId,invoiceId,auth.principal.userId,JSON.stringify({itemId:itemRow.id,position})]);
         data={item:itemRow,totals:sumRow};
       }else if(r[0]==="construction-invoice-issue"){
         if(method!=="POST")throw new Error("BTP_INVOICE_ISSUE_METHOD_NOT_ALLOWED");
         const payload=body as Record<string,unknown>;
         const issueDate=String(payload.issueDate??(deps.now??(()=>new Date()))().toISOString().slice(0,10));
         const dueDate=String(payload.dueDate??"");
         if(!/^\d{4}-\d{2}-\d{2}$/.test(issueDate)||!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)||dueDate<issueDate)throw new Error("BTP_INVOICE_DATES_INVALID");
         const recomputed=await client.query("SELECT COUNT(*)::int AS item_count,COALESCE(SUM(line_subtotal_minor),0)::text AS subtotal,COALESCE(SUM(line_tax_minor),0)::text AS tax,COALESCE(SUM(line_total_minor),0)::text AS total FROM construction_invoice_items WHERE tenant_id=$1 AND organization_id=$2 AND invoice_id=$3",[auth.tenantId,organizationId,invoiceId]);
         const totalRow=recomputed.rows[0];
         if(!totalRow||Number(totalRow.item_count)<1||BigInt(String(totalRow.total))<=0n)throw new Error("BTP_INVOICE_NOT_ISSUABLE");
         const issued=await client.query("UPDATE construction_invoices SET subtotal_minor=$4::bigint,tax_minor=$5::bigint,total_minor=$6::bigint,status='issued',issue_date=$7::date,due_date=$8::date,issued_at=clock_timestamp(),issued_by=$9,version=version+1,updated_at=now() WHERE tenant_id=$1 AND organization_id=$2 AND id=$3 AND status='draft' RETURNING id,invoice_number,status,subtotal_minor::text,tax_minor::text,total_minor::text,paid_minor::text,currency,issue_date,due_date,issued_at,issued_by",[auth.tenantId,organizationId,invoiceId,totalRow.subtotal,totalRow.tax,totalRow.total,issueDate,dueDate,auth.principal.userId]);
         if(!issued.rows[0])throw new Error("BTP_INVOICE_NOT_ISSUABLE");
         await client.query("INSERT INTO construction_invoice_events(id,tenant_id,organization_id,invoice_id,actor_id,event_type,payload) VALUES($1,$2,$3,$4,$5,'issued',$6::jsonb)",[randomUUID(),auth.tenantId,organizationId,invoiceId,auth.principal.userId,JSON.stringify({issueDate,dueDate,totalMinor:issued.rows[0].total_minor})]);
         data={invoice:issued.rows[0]};
       }
       await client.query("COMMIT");
     }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
     finally{client.release?.();}
   }else if(r[0]==="construction-client-access-grant"||r[0]==="construction-client-access-revoke"){
     if(method!=="POST")throw new Error("BTP_CLIENT_ACCESS_METHOD_NOT_ALLOWED");
     const projectId=String(r[1]??"");
     const subjectId=r[0]==="construction-client-access-revoke"?String(r[2]??""):String((body as Record<string,unknown>).clientSubjectId??"");
     if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(projectId)||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(subjectId))throw new Error("BTP_CLIENT_ACCESS_IDENTIFIER_INVALID");
     const reason=String((body as Record<string,unknown>).reason??"").trim();
     if(reason.length<3||reason.length>1000)throw new Error("BTP_CLIENT_ACCESS_REASON_REQUIRED");
     const client=await deps.syncClient();
     try{
       await client.query("BEGIN");
       await client.query("SELECT set_config('tpay.tenant_id',$1,true),set_config('tpay.organization_id',$2,true)",[auth.tenantId,organizationId]);
       if(r[0]==="construction-client-access-grant"){
         const membership=await client.query(
           "SELECT 1 FROM identity_organization_memberships om JOIN identity_subjects s ON s.id=om.subject_id WHERE om.subject_id=$1 AND om.tenant_id=$2 AND om.organization_id=$3 AND om.status='active' AND om.revoked_at IS NULL AND s.status='active' LIMIT 1",
           [subjectId,auth.tenantId,organizationId]
         );
         if(!membership.rows[0])throw new Error("BTP_CLIENT_IDENTITY_NOT_ACTIVE_IN_ORGANIZATION");
         const rawUntil=(body as Record<string,unknown>).validUntil;
         let validUntil:string|null=null;
         if(rawUntil!==undefined&&rawUntil!==null&&rawUntil!==""){
           if(typeof rawUntil!=="string"||!Number.isFinite(Date.parse(rawUntil))||Date.parse(rawUntil)<=Date.now())throw new Error("BTP_CLIENT_ACCESS_EXPIRY_INVALID");
           validUntil=new Date(rawUntil).toISOString();
         }
         const granted=await client.query(
           `INSERT INTO construction_client_project_access(id,tenant_id,organization_id,project_id,client_subject_id,status,valid_from,valid_until,granted_by,revoked_at)
            SELECT $1,$2,$3,p.id,$4,'active',now(),$5,$6,NULL
              FROM construction_projects p
             WHERE p.tenant_id=$2 AND p.organization_id=$3 AND p.id=$7
            ON CONFLICT (tenant_id,organization_id,project_id,client_subject_id)
            DO UPDATE SET status='active',valid_from=now(),valid_until=EXCLUDED.valid_until,granted_by=EXCLUDED.granted_by,revoked_at=NULL
            RETURNING id,project_id,client_subject_id,status,valid_from,valid_until`,
           [randomUUID(),auth.tenantId,organizationId,subjectId,validUntil,auth.principal.userId,projectId]
         );
         if(!granted.rows[0])throw new Error("CONSTRUCTION_PROJECT_NOT_FOUND");
         await client.query("INSERT INTO construction_client_access_audit(id,tenant_id,organization_id,project_id,client_subject_id,actor_id,action,reason) VALUES ($1,$2,$3,$4,$5,$6,'grant',$7)",[randomUUID(),auth.tenantId,organizationId,projectId,subjectId,auth.principal.userId,reason]);
         data={access:granted.rows[0]};
       }else{
         const revoked=await client.query(
           "UPDATE construction_client_project_access SET status='revoked',revoked_at=now() WHERE tenant_id=$1 AND organization_id=$2 AND project_id=$3 AND client_subject_id=$4 AND status='active' AND revoked_at IS NULL RETURNING id,project_id,client_subject_id,status,revoked_at",
           [auth.tenantId,organizationId,projectId,subjectId]
         );
         if(!revoked.rows[0])throw new Error("BTP_CLIENT_ACCESS_NOT_FOUND");
         await client.query("INSERT INTO construction_client_access_audit(id,tenant_id,organization_id,project_id,client_subject_id,actor_id,action,reason) VALUES ($1,$2,$3,$4,$5,$6,'revoke',$7)",[randomUUID(),auth.tenantId,organizationId,projectId,subjectId,auth.principal.userId,reason]);
         data={access:revoked.rows[0]};
       }
       await client.query("COMMIT");
     }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
     finally{client.release?.();}
   }else if(r[0]==="construction-client-progress-publish"){
     if(method!=="POST")throw new Error("BTP_CLIENT_PROGRESS_METHOD_NOT_ALLOWED");
     const projectId=String(r[1]??"");
     if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(projectId))throw new Error("CONSTRUCTION_PROJECT_ID_INVALID");
     const payload=body as Record<string,unknown>;
     const title=String(payload.title??"").trim(),summary=String(payload.summary??"").trim();
     const milestone=payload.milestoneCode==null?"":String(payload.milestoneCode).trim();
     const siteId=payload.siteId==null||payload.siteId===""?null:String(payload.siteId);
     const progressPercent=Number(payload.progressPercent);
     if(title.length<1||title.length>180||summary.length<1||summary.length>4000||!Number.isFinite(progressPercent)||progressPercent<0||progressPercent>100)throw new Error("BTP_CLIENT_PROGRESS_PAYLOAD_INVALID");
     if(milestone.length>64)throw new Error("BTP_CLIENT_PROGRESS_MILESTONE_INVALID");
     if(siteId&&!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(siteId))throw new Error("BTP_CLIENT_PROGRESS_SITE_INVALID");
     const client=await deps.syncClient();
     try{
       await client.query("BEGIN");
       await client.query("SELECT set_config('tpay.tenant_id',$1,true),set_config('tpay.organization_id',$2,true)",[auth.tenantId,organizationId]);
       const published=await client.query(
         `INSERT INTO construction_client_progress_publications(id,tenant_id,organization_id,project_id,site_id,milestone_code,title,summary,progress_percent,published_by)
          SELECT $1,$2,$3,p.id,$5,$6,$7,$8,$9,$10
            FROM construction_projects p
           WHERE p.tenant_id=$2 AND p.organization_id=$3 AND p.id=$4
             AND ($5::uuid IS NULL OR EXISTS (SELECT 1 FROM construction_sites s WHERE s.tenant_id=$2 AND s.organization_id=$3 AND s.project_id=p.id AND s.id=$5))
          RETURNING id,project_id,site_id,milestone_code,title,summary,progress_percent,published_at,revision`,
         [randomUUID(),auth.tenantId,organizationId,projectId,siteId,milestone||null,title,summary,progressPercent,auth.principal.userId]
       );
       if(!published.rows[0])throw new Error("CONSTRUCTION_PROJECT_OR_SITE_NOT_FOUND");
       data={publication:published.rows[0]};
       await client.query("COMMIT");
     }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
     finally{client.release?.();}
   }else if(r[0]==="construction-client-request"){
     if(method!=="POST")throw new Error("BTP_CLIENT_REQUEST_METHOD_NOT_ALLOWED");
     const projectId=String(r[1]??"");
     if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(projectId))throw new Error("CONSTRUCTION_PROJECT_ID_INVALID");
     const requestType=String((body as Record<string,unknown>).requestType??"observation");
     const subject=String((body as Record<string,unknown>).subject??"").trim();
     const message=String((body as Record<string,unknown>).message??"").trim();
     if(!["question","observation","change_request","reservation"].includes(requestType))throw new Error("BTP_CLIENT_REQUEST_TYPE_INVALID");
     if(subject.length<1||subject.length>180||message.length<1||message.length>4000)throw new Error("BTP_CLIENT_REQUEST_CONTENT_INVALID");
     const client=await deps.syncClient();
     try{
       await client.query("BEGIN");
       await client.query("SELECT set_config('tpay.tenant_id',$1,true),set_config('tpay.organization_id',$2,true),set_config('tpay.subject_id',$3,true)",[auth.tenantId,organizationId,auth.principal.userId]);
       const inserted=await client.query(
         `INSERT INTO construction_client_requests(id,tenant_id,organization_id,project_id,client_subject_id,request_type,subject,message,idempotency_key)
          SELECT $1,$2,$3,a.project_id,$4,$5,$6,$7,$8
            FROM construction_client_project_access a
           WHERE a.tenant_id=$2 AND a.organization_id=$3 AND a.project_id=$9
             AND a.client_subject_id=$4 AND a.status='active' AND a.revoked_at IS NULL
             AND a.valid_from<=now() AND (a.valid_until IS NULL OR a.valid_until>now())
          ON CONFLICT (tenant_id,organization_id,client_subject_id,idempotency_key) DO NOTHING
          RETURNING id,project_id,request_type,subject,message,status,created_at`,
         [randomUUID(),auth.tenantId,organizationId,auth.principal.userId,requestType,subject,message,idem,projectId]
       );
       if(inserted.rows[0]){
         data={request:inserted.rows[0]};
       }else{
         const existing=await client.query("SELECT id,project_id,request_type,subject,message,status,created_at FROM construction_client_requests WHERE tenant_id=$1 AND organization_id=$2 AND client_subject_id=$3 AND idempotency_key=$4",[auth.tenantId,organizationId,auth.principal.userId,idem]);
         if(!existing.rows[0])throw new Error("BTP_CLIENT_PROJECT_ACCESS_DENIED");
         data={request:existing.rows[0],replayed:true};
       }
       await client.query("COMMIT");
     }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
     finally{client.release?.();}
   }else if(r[0]==="construction-command"||r[0]==="construction-command-approve"){
     if(method!=="POST")throw new Error("BTP_COMMAND_METHOD_NOT_ALLOWED");
     if(!deps.constructionCommands)throw new Error("BTP_COMMAND_SERVICE_NOT_CONFIGURED");
     if(!/^[A-Za-z0-9._:-]{16,128}$/.test(idem))throw new Error("BTP_COMMAND_IDEMPOTENCY_KEY_INVALID");
     const principal:ConstructionCommandPrincipal={
       tenantId:auth.tenantId,
       organizationId,
       actorId:auth.actorId??auth.principal.userId,
       sessionId:auth.principal.sessionId,
       permissions:auth.principal.permissions,
       authenticatedAt:new Date(auth.session.createdAt).toISOString(),
       ...(auth.mfaVerifiedAt?{mfaVerifiedAt:auth.mfaVerifiedAt}:{})
     };
     if(r[0]==="construction-command"){
       const instruction=(body as Record<string,unknown>).instruction;
       if(typeof instruction!=="string"||!instruction.trim()||instruction.length>4000)throw new Error("BTP_COMMAND_INSTRUCTION_INVALID");
       data=await deps.constructionCommands.handle(instruction,principal,idem,[]);
     }else{
       if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(r[1]))throw new Error("BTP_COMMAND_ID_INVALID");
       const payloadSha256=(body as Record<string,unknown>).payloadSha256;
       const reason=(body as Record<string,unknown>).reason;
       if(typeof payloadSha256!=="string"||!/^[a-f0-9]{64}$/.test(payloadSha256))throw new Error("BTP_COMMAND_PAYLOAD_HASH_INVALID");
       if(typeof reason!=="string"||!reason.trim()||reason.length>1000)throw new Error("BTP_COMMAND_APPROVAL_REASON_INVALID");
       data=await deps.constructionCommands.approve(r[1],payloadSha256,reason,principal);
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
  }catch(error){const message=String(error);const status=message.includes("BTP_AI_PERMISSION_DENIED")||message.includes("BTP_AI_FRESH_MFA_REQUIRED")||message.startsWith("Error: FORBIDDEN")?403:message.includes("BTP_COMMAND_SERVICE_NOT_CONFIGURED")||message.includes("OBJECT_STORAGE_NOT_CONFIGURED")?503:message.includes("BTP_AI_RATE_LIMITED")||message.includes("BTP_AI_ORGANIZATION_RATE_LIMITED")?429:message.includes("IDEMPOTENCY_COLLISION")||message.includes("REQUEST_REPLAY")||message.includes("VERSION_CONFLICT")||message.includes("COMMAND_NOT_PENDING")?409:message.includes("METHOD_NOT_ALLOWED")?405:400;json(res,status,buildApiError(error,correlationId),correlationId);}
 });
}
