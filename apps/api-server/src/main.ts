import { createServer as createHttpsServer } from "node:https";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import pg, { type Pool, type PoolClient, type QueryResultRow } from "pg";
import type { IncomingMessage, Server, RequestListener } from "node:http";
import { DeviceTrustRepository } from "../../../packages/api-gateway/src/auth-device.js";
import { resolveCommunityTontineIdentity } from "../../../packages/identity/src/postgres-runtime.js";
import { createSchoolApiServer } from "../../../packages/education/src/education-http.js";
import type { PostgresTransactionClient } from "../../../packages/education/src/postgres-sync-fabric.js";
import { PostgresSchoolRealtimeStore } from "../../../packages/education/src/postgres-realtime-store.js";
import { SchoolRealtimeHub } from "../../../packages/education/src/school-realtime.js";
import { PostgresMicrofinanceRealtimeStore, type MicrofinanceRealtimeDatabase, type MicrofinanceRealtimeTx } from "../../../packages/microfinance/src/realtime-store.js";
import { MicrofinanceRealtimeHub } from "../../../packages/microfinance/src/realtime-hub.js";
import { MicrofinanceRealtimeDispatcher } from "../../../packages/microfinance/src/realtime-dispatcher.js";
import type { Permission } from "../../../packages/security/src/policy.js";

const REQUIRED_ENV=["TPAY_DATABASE_URL","TPAY_TLS_KEY_FILE","TPAY_TLS_CERT_FILE"] as const;
const permissionSet=new Set<Permission>([
  "org.read","org.manage","member.manage","finance.read","finance.initiate",
  "finance.approve","field.read","field.sync","field.device.enroll","field.device.approve","field.device.revoke","field.handover.propose","field.handover.approve","ledger.read","ledger.post","audit.read","security.manage",
  "community.tontine.read","community.groups.manage","community.members.manage","community.admission.decide",
  "community.contribution.initiate","community.governance.propose","community.governance.vote",
  "community.payout.approve","community.dispute.manage",
  "community.commission.propose.tpay","community.commission.propose.microfinance","community.commission.propose.admin"
]);

export interface RuntimeConfig{
  databaseUrl:string;
  tlsKeyFile:string;
  tlsCertFile:string;
  host:string;
  port:number;
  webOrigins:readonly string[];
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
  return {
    databaseUrl:source.TPAY_DATABASE_URL!.trim(),
    tlsKeyFile:source.TPAY_TLS_KEY_FILE!.trim(),
    tlsCertFile:source.TPAY_TLS_CERT_FILE!.trim(),
    host:source.TPAY_API_HOST?.trim()||"0.0.0.0",
    port,
    webOrigins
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


class PooledMicrofinanceRealtimeDatabase implements MicrofinanceRealtimeDatabase {
  constructor(private readonly pool:Pool){}
  async query<T=Record<string,unknown>>(_sql:string,_values?:unknown[]):Promise<{rows:T[];rowCount:number|null}>{
    throw new Error("MF_REALTIME_TRANSACTION_REQUIRED");
  }
  async transaction<T>(work:(tx:MicrofinanceRealtimeTx)=>Promise<T>,organizationId?:string):Promise<T>{
    if(!organizationId)throw new Error("MF_REALTIME_ORGANIZATION_SCOPE_REQUIRED");
    const client=await this.pool.connect();
    try{
      await client.query("BEGIN");
      await client.query("SELECT set_config('tpay.organization_id',$1,true)",[organizationId]);
      const tx:MicrofinanceRealtimeTx={
        query:async<R=Record<string,unknown>>(sql:string,values?:unknown[])=>{
          const result=await client.query(sql,values);
          return {rows:result.rows as R[],rowCount:result.rowCount};
        }
      };
      const result=await work(tx);
      await client.query("COMMIT");
      return result;
    }catch(error){
      try{await client.query("ROLLBACK");}catch{}
      throw error;
    }finally{client.release();}
  }
}


function startMicrofinanceNotificationListener(
  pool:Pool,
  store:PostgresMicrofinanceRealtimeStore,
  hub:MicrofinanceRealtimeHub,
  wake:(organizationId:string)=>void
):{stop:()=>Promise<void>}{
  let stopping=false;
  let resolveStop!:()=>void;
  const stopSignal=new Promise<void>(resolve=>{resolveStop=resolve;});
  const loop=(async()=>{
    while(!stopping){
      let client:PoolClient|undefined;
      try{
        client=await pool.connect();
        await client.query("LISTEN tpay_microfinance_field_events");
        const replayQueues=new Map<string,Promise<void>>();
        const onNotification=(message:{channel:string;payload?:string|undefined})=>{
          if(message.channel!=="tpay_microfinance_field_events"||!message.payload)return;
          try{
            const value=JSON.parse(message.payload) as {organizationId?:string;streamSequence?:string};
            if(!value.organizationId||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.organizationId)||
               !value.streamSequence||!/^[1-9][0-9]*$/.test(value.streamSequence))return;
            wake(value.organizationId);
            // Serialize per-organization replay: async database reads may otherwise
            // complete out of order and make the hub discard a lower sequence.
            const previous=replayQueues.get(value.organizationId)??Promise.resolve();
            const queued=previous.then(async()=>{
              const result=await store.replay(value.organizationId!,BigInt(value.streamSequence!)-1n,1);
              if(result.state==="OK")for(const event of result.events)hub.publish(event);
            });
            replayQueues.set(value.organizationId,queued);
            void queued.finally(()=>{
              if(replayQueues.get(value.organizationId!)===queued)replayQueues.delete(value.organizationId!);
            }).catch(()=>{});
          }catch{/* Invalid notifications are discarded; durable replay remains authoritative. */}
        };
        client.on("notification",onNotification);
        await Promise.race([
          new Promise<void>(resolve=>client!.once("error",()=>resolve())),
          stopSignal
        ]);
        client.off("notification",onNotification);
      }catch{/* Reconnect below; missed notifications are recovered by tenant replay. */}
      finally{
        if(client){
          try{await client.query("UNLISTEN tpay_microfinance_field_events");}catch{}
          client.release(true);
        }
      }
      if(!stopping)await new Promise<void>(resolve=>setTimeout(resolve,1000));
    }
  })();
  return {stop:async()=>{stopping=true;resolveStop();await loop;}};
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
      ...(validated.deviceId ? {deviceId:validated.deviceId} : {}),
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
export async function buildProductionApiServer(config:RuntimeConfig):Promise<{server:Server;pool:Pool;stopRealtimeWorker:()=>Promise<void>}>{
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
    const realtime=new SchoolRealtimeHub(Number(process.env.TPAY_REALTIME_QUEUE_LIMIT??"100"));
    const microfinanceRealtime=new MicrofinanceRealtimeHub(Number(process.env.TPAY_REALTIME_QUEUE_LIMIT??"100"));
    const microfinanceRealtimeStore=new PostgresMicrofinanceRealtimeStore(new PooledMicrofinanceRealtimeDatabase(pool));
    const dispatcher=new MicrofinanceRealtimeDispatcher(
      microfinanceRealtimeStore,
      {publish:async(event)=>{microfinanceRealtime.publish(event);return "SENT";}},
      {workerId:"api-realtime-"+process.pid,leaseSeconds:30,maxAttempts:12,batchSize:50}
    );
    const activeOrganizations=new Map<string,number>();
    let workerBusy=false;
    const wakeMicrofinanceRealtime=(organizationId:string)=>{
      if(organizationId)activeOrganizations.set(organizationId,Date.now()+6*60_000);
    };
    const server=createSchoolApiServer({
      db:pool,
      authenticate,
      syncClient:()=>new PooledTransactionClient(pool),
      realtime,
      microfinanceRealtime,
      microfinanceRealtimeStore,
      wakeMicrofinanceRealtime,
      corsOrigins:config.webOrigins,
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
    const notificationListener=startMicrofinanceNotificationListener(pool,microfinanceRealtimeStore,microfinanceRealtime,wakeMicrofinanceRealtime);
    const workerTimer=setInterval(async()=>{
      if(workerBusy)return;
      workerBusy=true;
      try{
        for(const [organizationId,keepUntil] of activeOrganizations){
          try{
            const result=await dispatcher.dispatchBatch(organizationId);
            if(result.processed>0)activeOrganizations.set(organizationId,Date.now()+6*60_000);
            else if(Date.now()>=keepUntil)activeOrganizations.delete(organizationId);
          }catch{
            if(Date.now()>=keepUntil)activeOrganizations.delete(organizationId);
          }
        }
      }finally{workerBusy=false;}
    },1_000);
    workerTimer.unref?.();
    const stopRealtimeWorker=async()=>{
      clearInterval(workerTimer);
      await notificationListener.stop();
      while(workerBusy)await new Promise<void>(resolve=>setTimeout(resolve,25));
    };
    return {server,pool,stopRealtimeWorker};
  }catch(error){
    await pool.end();
    throw error;
  }
}

export async function startProductionApi():Promise<void>{
  const config=readRuntimeConfig();
  const {server,pool,stopRealtimeWorker}=await buildProductionApiServer(config);
  const shutdown=async(signal:string)=>{
    await stopRealtimeWorker();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    await pool.end();
    process.exit(signal==="SIGINT"?130:143);
  };
  process.once("SIGINT",()=>void shutdown("SIGINT"));
  process.once("SIGTERM",()=>void shutdown("SIGTERM"));
  await new Promise<void>((resolve,reject)=>{
    server.once("error",reject);
    server.listen(config.port,config.host,()=>resolve());
  });
  console.log(`T.Pay API HTTPS listening on https://${config.host}:${config.port}`);
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  await startProductionApi();
}
