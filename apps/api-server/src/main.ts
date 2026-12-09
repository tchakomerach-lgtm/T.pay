import { createServer as createHttpsServer } from "node:https";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import pg, { type Pool, type PoolClient, type QueryResultRow } from "pg";
import type { IncomingMessage, Server, RequestListener } from "node:http";
import { DeviceTrustRepository } from "../../../packages/api-gateway/src/auth-device.js";
import { resolveCommunityTontineIdentity, resolveOrganizationDomainIdentity } from "../../../packages/identity/src/postgres-runtime.js";
import { AiCore } from "../../../packages/ai/src/ai-core.js";
import { AiProviderRegistry } from "../../../packages/ai/src/provider.js";
import { AiToolRegistry } from "../../../packages/ai/src/tool-registry.js";
import { OpenAiResponsesProvider } from "../../../packages/ai/src/openai-responses-provider.js";
import { AiCoreConstructionIntentPlanner } from "../../../packages/ai/src/construction-command-planner.js";
import { ConstructionNaturalLanguageCommandService } from "../../../packages/construction/src/natural-language-command.js";
import { ConstructionCommandGovernance } from "../../../packages/construction/src/command-governance.js";
import { PostgresConstructionCommandStore } from "../../../packages/construction/src/postgres-command-store.js";
import { PostgresConstructionCommandExecutor } from "../../../packages/construction/src/postgres-command-executor.js";
import { PostgresConstructionContextRepository } from "../../../packages/construction/src/postgres-context-repository.js";
import { createSchoolApiServer } from "../../../packages/education/src/education-http.js";
import type { S3CompatibleStorageConfig } from "../../../packages/storage/src/s3-compatible-presigner.js";
import { createClamAvInstreamScanner } from "../../../packages/storage/src/clamav-instream-scanner.js";
import { PostgresConstructionMediaLeaseStore, type ConstructionMediaLeasePool } from "../../../packages/storage/src/construction-media-scan-lease-store.js";
import { ConstructionMediaScanWorker, startConstructionMediaScanWorker } from "../../../packages/storage/src/construction-media-scan-worker.js";
import type { PostgresTransactionClient } from "../../../packages/education/src/postgres-sync-fabric.js";
import { PostgresSchoolRealtimeStore } from "../../../packages/education/src/postgres-realtime-store.js";
import { SchoolRealtimeHub } from "../../../packages/education/src/school-realtime.js";
import { createConstructionOutboxDispatcherFromEnv } from "./construction-outbox-dispatcher.js";
import type { Permission } from "../../../packages/security/src/policy.js";

const REQUIRED_ENV=["TPAY_DATABASE_URL","TPAY_TLS_KEY_FILE","TPAY_TLS_CERT_FILE"] as const;
const permissionSet=new Set<Permission>([
  "org.read","org.manage","member.manage","finance.read","finance.initiate",
  "finance.approve","ledger.read","ledger.post","audit.read","security.manage",
  "community.tontine.read","community.groups.manage","community.members.manage","community.admission.decide",
  "community.contribution.initiate","community.governance.propose","community.governance.vote",
  "community.payout.approve","community.dispute.manage",
  "community.commission.propose.tpay","community.commission.propose.microfinance","community.commission.propose.admin",
  "btp.dashboard.read","btp.project.read","btp.site.read","btp.schedule.read","btp.realtime.read","btp.ai.use","btp.ai.command.approve","btp.project.manage","btp.schedule.manage","btp.site.manage",
  "btp.purchase.request","btp.purchase.approve","btp.purchase.read","btp.purchase.manage","btp.inventory.read","btp.inventory.move","btp.equipment.read","btp.equipment.maintain","btp.cost.manage","btp.invoice.read","btp.invoice.prepare","btp.invoice.approve","btp.client.portal.read","btp.client.request.create","btp.client.access.manage","btp.client.progress.publish","btp.media.upload.create","btp.client.media.publish"
]);

export const CONSTRUCTION_PERMISSIONS=new Set<Permission>([
  "btp.dashboard.read","btp.project.read","btp.site.read","btp.schedule.read","btp.realtime.read","btp.ai.use","btp.ai.command.approve","btp.project.manage","btp.schedule.manage","btp.site.manage",
  "btp.purchase.request","btp.purchase.approve","btp.purchase.read","btp.purchase.manage","btp.inventory.read","btp.inventory.move","btp.equipment.read","btp.equipment.maintain","btp.cost.manage","btp.invoice.prepare","btp.invoice.approve","btp.client.portal.read","btp.client.request.create","btp.client.access.manage","btp.client.progress.publish","btp.media.upload.create","btp.client.media.publish"
]);

export interface RuntimeConfig{
  databaseUrl:string;
  tlsKeyFile:string;
  tlsCertFile:string;
  host:string;
  port:number;
  webOrigins:readonly string[];
  objectStorage?:S3CompatibleStorageConfig;
  mediaScanWorker?:{
    clamavHost:string;
    clamavPort:number;
    scopes:readonly {tenantId:string;organizationId:string}[];
    pollIntervalMs:number;
  };
}

export function readRuntimeConfig(source=process.env):RuntimeConfig{
  for(const name of REQUIRED_ENV)if(!source[name]?.trim())throw new Error(`TPAY_ENV_REQUIRED:${name}`);
  const port=Number(source.TPAY_API_PORT??"8443");
  if(!Number.isInteger(port)||port<1||port>65535)throw new Error("TPAY_API_PORT_INVALID");
  const webOrigins=(source.TPAY_WEB_ORIGINS??"").split(",").map(value=>value.trim()).filter(Boolean);
  for(const origin of webOrigins){
    let parsed:URL;
    try{parsed=new URL(origin);}catch{throw new Error("TPAY_WEB_ORIGIN_INVALID");}
    if(parsed.protocol!=="https:"||parsed.origin!==origin||parsed.username||parsed.password||parsed.pathname!=="/"||parsed.search||parsed.hash){
      throw new Error("TPAY_WEB_ORIGIN_HTTPS_REQUIRED");
    }
  }
  const storageKeys=["TPAY_OBJECT_STORAGE_ENDPOINT","TPAY_OBJECT_STORAGE_BUCKET","TPAY_OBJECT_STORAGE_REGION","TPAY_OBJECT_STORAGE_ACCESS_KEY_ID","TPAY_OBJECT_STORAGE_SECRET_ACCESS_KEY"] as const;
  const storageConfigured=storageKeys.some(name=>Boolean(source[name]?.trim()));
  if(storageConfigured&&storageKeys.some(name=>!source[name]?.trim()))throw new Error("TPAY_OBJECT_STORAGE_CONFIGURATION_INCOMPLETE");
  const mediaScanEnabled=source.TPAY_MEDIA_SCAN_WORKER_ENABLED==="true";
  let mediaScanWorker:RuntimeConfig["mediaScanWorker"];
  if(mediaScanEnabled){
    if(!storageConfigured)throw new Error("TPAY_MEDIA_SCAN_REQUIRES_OBJECT_STORAGE");
    const clamavHost=source.TPAY_CLAMAV_HOST?.trim()??"";
    const clamavPort=Number(source.TPAY_CLAMAV_PORT??"3310");
    const pollIntervalMs=Number(source.TPAY_MEDIA_SCAN_POLL_INTERVAL_MS??"1000");
    if(!clamavHost||/[\\/\s]/.test(clamavHost)||!Number.isInteger(clamavPort)||clamavPort<1||clamavPort>65535){
      throw new Error("TPAY_CLAMAV_CONFIGURATION_INVALID");
    }
    if(!Number.isInteger(pollIntervalMs)||pollIntervalMs<100||pollIntervalMs>30_000){
      throw new Error("TPAY_MEDIA_SCAN_POLL_INTERVAL_INVALID");
    }
    let scopes:unknown;
    try{scopes=JSON.parse(source.TPAY_MEDIA_SCAN_SCOPES??"");}catch{throw new Error("TPAY_MEDIA_SCAN_SCOPES_INVALID");}
    if(!Array.isArray(scopes)||scopes.length<1||scopes.length>100){
      throw new Error("TPAY_MEDIA_SCAN_SCOPES_INVALID");
    }
    const normalized=scopes.map((scope:unknown)=>{
      if(!scope||typeof scope!=="object")throw new Error("TPAY_MEDIA_SCAN_SCOPES_INVALID");
      const value=scope as Record<string,unknown>;
      const tenantId=typeof value.tenantId==="string"?value.tenantId.trim():"";
      const organizationId=typeof value.organizationId==="string"?value.organizationId.trim():"";
      if(!tenantId||tenantId.length>128||! /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(organizationId)){
        throw new Error("TPAY_MEDIA_SCAN_SCOPES_INVALID");
      }
      return {tenantId,organizationId};
    });
    if(new Set(normalized.map(scope=>scope.tenantId+"|"+scope.organizationId)).size!==normalized.length){
      throw new Error("TPAY_MEDIA_SCAN_SCOPES_DUPLICATE");
    }
    mediaScanWorker={clamavHost,clamavPort,scopes:normalized,pollIntervalMs};
  }
  return {
    databaseUrl:source.TPAY_DATABASE_URL!.trim(),
    tlsKeyFile:source.TPAY_TLS_KEY_FILE!.trim(),
    tlsCertFile:source.TPAY_TLS_CERT_FILE!.trim(),
    host:source.TPAY_API_HOST?.trim()||"0.0.0.0",
    port,
    webOrigins,
    ...(mediaScanWorker?{mediaScanWorker}:{}),
    ...(source.TPAY_OBJECT_STORAGE_ENDPOINT?.trim()||source.TPAY_OBJECT_STORAGE_BUCKET?.trim()||source.TPAY_OBJECT_STORAGE_REGION?.trim()||source.TPAY_OBJECT_STORAGE_ACCESS_KEY_ID?.trim()||source.TPAY_OBJECT_STORAGE_SECRET_ACCESS_KEY?{
      objectStorage:{
        endpoint:source.TPAY_OBJECT_STORAGE_ENDPOINT?.trim()??"",
        bucket:source.TPAY_OBJECT_STORAGE_BUCKET?.trim()??"",
        region:source.TPAY_OBJECT_STORAGE_REGION?.trim()??"",
        accessKeyId:source.TPAY_OBJECT_STORAGE_ACCESS_KEY_ID?.trim()??"",
        secretAccessKey:source.TPAY_OBJECT_STORAGE_SECRET_ACCESS_KEY??"",
        ...(source.TPAY_OBJECT_STORAGE_SESSION_TOKEN?{sessionToken:source.TPAY_OBJECT_STORAGE_SESSION_TOKEN}:{})
      }
    }:{})
  };
}

export class PooledTransactionClient implements PostgresTransactionClient{
  private client:PoolClient|undefined;
  constructor(private readonly pool:Pool){}
  async query<T extends QueryResultRow=Record<string,unknown>>(sql:string,values?:unknown[]):Promise<{rows:T[];rowCount:number|null}>{
    if(!this.client)this.client=await this.pool.connect();
    try{
      const result=await this.client.query<T>(sql,values);
      const command=sql.trim().replace(/;+\s*$/, "").split(/\s+/)[0]?.toUpperCase();
      if(command==="COMMIT"||command==="ROLLBACK"){this.client.release();this.client=undefined;}
      return {rows:result.rows,rowCount:result.rowCount};
    }catch(error){
      this.client?.release();
      this.client=undefined;
      throw error;
    }
  }
  release():void{this.client?.release();this.client=undefined;}
}

async function authenticateFactory(pool:Pool){
  const devices=new DeviceTrustRepository(pool);
  return async(request:IncomingMessage)=>{
    const header=String(request.headers.authorization??"");
    if(!header.startsWith("Bearer "))throw new Error("AUTH_BEARER_REQUIRED");
    const credential=header.slice(7).trim();
    if(!credential)throw new Error("AUTH_BEARER_REQUIRED");
    const validated=await devices.validateSession({sessionCredential:credential,now:new Date().toISOString()});
    if(!validated.valid||!validated.sessionId||!validated.actorId||!validated.organizationId||!validated.issuedAt||!validated.expiresAt){
      throw new Error("AUTH_SESSION_INVALID");
    }
    const requestPath=String(request.url??"/").split("?")[0]??"/";
    if(requestPath==="/v1/tontine"||requestPath.startsWith("/v1/tontine/")){
      const identity=await resolveCommunityTontineIdentity(pool,{
        sessionId:validated.sessionId,
        actorId:validated.actorId,
        organizationId:validated.organizationId,
        issuedAt:validated.issuedAt,
        expiresAt:validated.expiresAt
      });
      return {
        actorId:validated.actorId,
        principal:{
          userId:identity.subjectId,
          organizationId:identity.organizationId,
          permissions:identity.permissions,
          sessionId:identity.sessionId
        },
        tenantId:identity.tenantId,
        session:{
          sessionId:identity.sessionId,
          userId:identity.subjectId,
          organizationId:identity.organizationId,
          createdAt:identity.issuedAt,
          expiresAt:identity.expiresAt,
          assurance:identity.assurance
        }
      };
    }
    if(requestPath==="/v1/construction"||requestPath.startsWith("/v1/construction/")){
      const identity=await resolveOrganizationDomainIdentity(pool,{
        sessionId:validated.sessionId,
        actorId:validated.actorId,
        organizationId:validated.organizationId,
        issuedAt:validated.issuedAt,
        expiresAt:validated.expiresAt
      },"construction",CONSTRUCTION_PERMISSIONS);
      return {
        actorId:validated.actorId,
        principal:{
          userId:identity.subjectId,
          organizationId:identity.organizationId,
          permissions:identity.permissions,
          sessionId:identity.sessionId
        },
        tenantId:identity.tenantId,
        session:{
          sessionId:identity.sessionId,
          userId:identity.subjectId,
          organizationId:identity.organizationId,
          createdAt:identity.issuedAt,
          expiresAt:identity.expiresAt,
          assurance:identity.assurance
        },
        ...(identity.assurance==="step_up"?{mfaVerifiedAt:new Date(identity.issuedAt).toISOString()}: {})
      };
    }
    const actor=await pool.query(
      "SELECT tenant_id,organization_id,active FROM education_actors WHERE actor_id=$1 AND organization_id=$2 LIMIT 1",
      [validated.actorId,validated.organizationId]
    );
    const actorRow=actor.rows[0] as {tenant_id?:string;organization_id?:string;active?:boolean}|undefined;
    if(!actorRow?.active||!actorRow.tenant_id||actorRow.organization_id!==validated.organizationId)throw new Error("AUTH_ACTOR_INVALID");
    const permissions=await pool.query(
      "SELECT permission FROM api_actor_permissions WHERE tenant_id=$1 AND organization_id=$2 AND actor_id=$3",
      [actorRow.tenant_id,validated.organizationId,validated.actorId]
    );
    const granted=permissions.rows.map(row=>String((row as {permission:string}).permission)).filter((value):value is Permission=>permissionSet.has(value as Permission));
    if(granted.length===0)throw new Error("AUTH_PERMISSIONS_EMPTY");
    return {
      principal:{
        userId:validated.actorId,
        organizationId:validated.organizationId,
        permissions:granted,
        sessionId:validated.sessionId
      },
      tenantId:actorRow.tenant_id,
      session:{
        sessionId:validated.sessionId,
        userId:validated.actorId,
        organizationId:validated.organizationId,
        createdAt:Date.parse(validated.issuedAt),
        expiresAt:Date.parse(validated.expiresAt),
        assurance:"standard" as const
      }
    };
  };
}

/**
 * The API runtime intentionally never applies schema migrations.
 * Provision TPAY_DATABASE_URL as a least-privilege runtime credential.
 * Apply schema changes separately with TPAY_MIGRATION_DATABASE_URL via npm run db:migrate.
 */
export async function buildProductionApiServer(config:RuntimeConfig):Promise<{server:Server;pool:Pool;startMediaScanWorker:()=>void;stopOutbox:()=>Promise<void>;stopMediaScanWorker:()=>Promise<void>}>{
  const tlsKey=await readFile(config.tlsKeyFile);
  const tlsCert=await readFile(config.tlsCertFile);
  const localInsecureDb=process.env.TPAY_ALLOW_INSECURE_LOCAL_DB==="true" && process.env.TPAY_ALLOW_LOCAL_TEST_SEED==="true";
  if(process.env.TPAY_DATABASE_SSL!=="require" && !localInsecureDb)throw new Error("TPAY_DATABASE_TLS_REQUIRED");
  const pool=new pg.Pool({
    connectionString:config.databaseUrl,
    max:20,
    ssl:process.env.TPAY_DATABASE_SSL==="require"?{rejectUnauthorized:true}:undefined
  });
  try{
    await pool.query("SELECT 1");
    const authenticate=await authenticateFactory(pool);
    let constructionCommands: {
      handle: ConstructionNaturalLanguageCommandService["handle"];
      approve: ConstructionCommandGovernance["approve"];
    } | undefined;
    if(process.env.TPAY_BTP_AI_ENABLED==="true"){
      const apiKey=process.env.OPENAI_API_KEY?.trim();
      const model=process.env.TPAY_BTP_AI_MODEL?.trim();
      if(!apiKey||!model)throw new Error("TPAY_BTP_AI_CONFIGURATION_REQUIRED");
      const providers=new AiProviderRegistry();
      providers.register(new OpenAiResponsesProvider({apiKey,timeoutMs:20000,maxResponseBytes:1_000_000}));
      const aiCore=new AiCore(providers,new AiToolRegistry(),[],{
        maxAgentHops:1,allowedProviders:["openai"],defaultMaxOutputTokens:700
      });
      const planner=new AiCoreConstructionIntentPlanner(aiCore,model);
      const store=new PostgresConstructionCommandStore(pool);
      const contextRepository=new PostgresConstructionContextRepository(pool);
      const governance=new ConstructionCommandGovernance(store,new PostgresConstructionCommandExecutor(),{
        now:()=>new Date(),
        newId:randomUUID,
        newIdempotencyKey:()=>"btp-ai-idem-"+randomUUID(),
        maxPayloadBytes:8192,
        planLifetimeMs:15*60_000,
        maxMfaAgeMs:5*60_000
      });
      const service=new ConstructionNaturalLanguageCommandService(planner,governance,store);
      constructionCommands={
        handle:(instruction,principal,requestId)=>service.handle(
          instruction,principal,requestId,()=>contextRepository.getAuthorizedFacts(principal)
        ),
        approve:governance.approve.bind(governance)
      };
    }
    const realtime=new SchoolRealtimeHub(Number(process.env.TPAY_REALTIME_QUEUE_LIMIT??"100"));
    const outboxDispatcher=createConstructionOutboxDispatcherFromEnv(pool,realtime);
    let stopMediaScanWorker=async()=>{};
    const startMediaScanWorker=()=>{
      if(!config.mediaScanWorker)return;
      if(!config.objectStorage)throw new Error("TPAY_MEDIA_SCAN_REQUIRES_OBJECT_STORAGE");
      const leaseStore=new PostgresConstructionMediaLeaseStore(pool as unknown as ConstructionMediaLeasePool);
      const scanner=createClamAvInstreamScanner({
        host:config.mediaScanWorker.clamavHost,
        port:config.mediaScanWorker.clamavPort
      });
      const worker=new ConstructionMediaScanWorker({
        store:leaseStore,
        storage:config.objectStorage,
        scanner
      });
      const running=startConstructionMediaScanWorker({
        worker,
        scopes:config.mediaScanWorker.scopes,
        pollIntervalMs:config.mediaScanWorker.pollIntervalMs,
        onError:()=>console.error("BTP_MEDIA_SCAN_WORKER_ERROR")
      });
      stopMediaScanWorker=running.stop;
    };
    const server=createSchoolApiServer({
      db:pool,
      authenticate,
      syncClient:()=>new PooledTransactionClient(pool),
      realtime,
      corsOrigins:config.webOrigins,
      ...(config.objectStorage?{objectStorage:config.objectStorage}:{}),
      ...(constructionCommands?{constructionCommands}:{}),
      realtimeStore:{
        append:async(event)=>{
          const client=new PooledTransactionClient(pool);
          try{return await new PostgresSchoolRealtimeStore(client).append(event);}
          finally{client.release();}
        },
        replay:async(tenantId:string,organizationId:string,afterSequence:bigint)=>{
          const client=new PooledTransactionClient(pool);
          try{return await new PostgresSchoolRealtimeStore(client).replay(tenantId,organizationId,afterSequence);}
          finally{client.release();}
        }
      }
    },{
      serverFactory:(handler:RequestListener)=>{
        const server=createHttpsServer({
          key:tlsKey,
          cert:tlsCert,
          minVersion:"TLSv1.3"
        },handler);
        server.requestTimeout=30000;
        server.headersTimeout=10000;
        server.keepAliveTimeout=5000;
        server.maxHeadersCount=100;
        server.maxRequestsPerSocket=100;
        return server;
      }
    });
    if(outboxDispatcher){
      outboxDispatcher.start();
    }
    return {server,pool,startMediaScanWorker,stopOutbox:()=>outboxDispatcher?.stop()??Promise.resolve(),stopMediaScanWorker};
  }catch(error){
    await pool.end();
    throw error;
  }
}

export async function startProductionApi():Promise<void>{
  const config=readRuntimeConfig();
  const {server,pool,startMediaScanWorker,stopOutbox,stopMediaScanWorker}=await buildProductionApiServer(config);
  const shutdown=async(signal:string)=>{
    await stopMediaScanWorker();
    await stopOutbox();
    server.close();
    await pool.end();
    process.exit(signal==="SIGINT"?130:143);
  };
  process.once("SIGINT",()=>void shutdown("SIGINT"));
  process.once("SIGTERM",()=>void shutdown("SIGTERM"));
  await new Promise<void>((resolve,reject)=>{
    server.once("error",reject);
    server.listen(config.port,config.host,()=>resolve());
  });
  startMediaScanWorker();
  console.log(`T.Pay API HTTPS listening on https://${config.host}:${config.port}`);
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  await startProductionApi();
}
