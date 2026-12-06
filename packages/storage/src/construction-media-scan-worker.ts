import {
  inspectPrivateConstructionObject,
  type ConstructionMalwareScanner,
  type PrivateConstructionObjectInspection
} from "./construction-private-object-inspector.js";
import type { S3CompatibleStorageConfig } from "./s3-compatible-presigner.js";
import type { ConstructionMediaLease, ConstructionMediaScanEvidence } from "./construction-media-scan-lease-store.js";

export interface ConstructionMediaLeaseStore {
  claimNext(input:{tenantId:string;organizationId:string;leaseMs?:number}):Promise<ConstructionMediaLease|null>;
  renewLease(input:{tenantId:string;organizationId:string;uploadIntentId:string;leaseToken:string;leaseMs?:number}):Promise<boolean>;
  completeClean(input:{tenantId:string;organizationId:string;uploadIntentId:string;leaseToken:string;evidence:ConstructionMediaScanEvidence}):Promise<void>;
  completeInfected(input:{tenantId:string;organizationId:string;uploadIntentId:string;leaseToken:string;evidence:ConstructionMediaScanEvidence}):Promise<void>;
  completeInvalid(input:{tenantId:string;organizationId:string;uploadIntentId:string;leaseToken:string;errorCode:string}):Promise<void>;
  releaseFailed(input:{tenantId:string;organizationId:string;uploadIntentId:string;leaseToken:string;errorCode:string}):Promise<void>;
}
export type ConstructionMediaScanOutcome =
  | {status:"idle"}
  | {status:"verified";uploadIntentId:string;attemptNumber:number}
  | {status:"rejected";uploadIntentId:string;attemptNumber:number}
  | {status:"rejected_invalid";uploadIntentId:string;attemptNumber:number;errorCode:string}
  | {status:"retryable_failure";uploadIntentId:string;attemptNumber:number;errorCode:string};

function safeErrorCode(error:unknown):string {
  const raw=error instanceof Error?error.message:"BTP_MEDIA_SCAN_INTERNAL_ERROR";
  return /^BTP_[A-Z0-9_]{1,96}$/.test(raw)?raw:"BTP_MEDIA_SCAN_INTERNAL_ERROR";
}

const PERMANENT_MEDIA_ERRORS=new Set([
  "BTP_MEDIA_EMPTY",
  "BTP_MEDIA_SIGNATURE_UNRECOGNIZED",
  "BTP_MEDIA_TYPE_MISMATCH",
  "BTP_MEDIA_DECLARED_MIME_MISMATCH",
  "BTP_MEDIA_DECLARED_MIME_UNSUPPORTED",
  "BTP_MEDIA_DECLARED_SIZE_INVALID",
  "BTP_MEDIA_SIZE_MISMATCH",
  "BTP_MEDIA_SIZE_LIMIT_EXCEEDED",
  "BTP_GLTF_BINARY_HEADER_INVALID"
]);

export class ConstructionMediaScanWorker {
  constructor(private readonly deps:{
    store:ConstructionMediaLeaseStore;
    storage:S3CompatibleStorageConfig;
    scanner:ConstructionMalwareScanner;
    fetcher?:typeof fetch;
    leaseMs?:number;
  }){}

  async processOne(scope:{tenantId:string;organizationId:string}):Promise<ConstructionMediaScanOutcome>{
    const lease=await this.deps.store.claimNext({...scope,...(this.deps.leaseMs!==undefined?{leaseMs:this.deps.leaseMs}:{})});
    if(!lease)return {status:"idle"};
    let result:PrivateConstructionObjectInspection|undefined;
    let inspectionError:unknown;
    let leaseLost=false;
    let heartbeat=Promise.resolve();
    const leaseMs=this.deps.leaseMs??120_000;
    const heartbeatTimer=setInterval(()=>{
      heartbeat=heartbeat.then(async()=>{
        if(leaseLost)return;
        const renewed=await this.deps.store.renewLease({
          tenantId:lease.tenantId,
          organizationId:lease.organizationId,
          uploadIntentId:lease.uploadIntentId,
          leaseToken:lease.leaseToken,
          leaseMs
        });
        if(!renewed)leaseLost=true;
      }).catch(()=>undefined);
    },Math.max(5_000,Math.floor(leaseMs/3)));
    try{
      result=await inspectPrivateConstructionObject({
        storage:this.deps.storage,
        objectKey:lease.objectKey,
        mediaType:lease.mediaType,
        declaredMimeType:lease.declaredMimeType,
        declaredByteSize:lease.declaredByteSize,
        scanner:this.deps.scanner,
        ...(this.deps.fetcher?{fetcher:this.deps.fetcher}:{})
      });
    }catch(error){
      inspectionError=error;
    }finally{
      clearInterval(heartbeatTimer);
      await heartbeat;
    }
    if(leaseLost){
      return {
        status:"retryable_failure",
        uploadIntentId:lease.uploadIntentId,
        attemptNumber:lease.attemptNumber,
        errorCode:"BTP_MEDIA_SCAN_LEASE_LOST"
      };
    }
    if(inspectionError!==undefined){
      const errorCode=safeErrorCode(inspectionError);
      if(PERMANENT_MEDIA_ERRORS.has(errorCode)){
        await this.deps.store.completeInvalid({
          tenantId:lease.tenantId,
          organizationId:lease.organizationId,
          uploadIntentId:lease.uploadIntentId,
          leaseToken:lease.leaseToken,
          errorCode
        });
        return {
          status:"rejected_invalid",
          uploadIntentId:lease.uploadIntentId,
          attemptNumber:lease.attemptNumber,
          errorCode
        };
      }
      await this.deps.store.releaseFailed({
        tenantId:lease.tenantId,
        organizationId:lease.organizationId,
        uploadIntentId:lease.uploadIntentId,
        leaseToken:lease.leaseToken,
        errorCode
      });
      return {
        status:"retryable_failure",
        uploadIntentId:lease.uploadIntentId,
        attemptNumber:lease.attemptNumber,
        errorCode
      };
    }
    if(!result)throw new Error("BTP_MEDIA_SCAN_RESULT_MISSING");
    const evidence:ConstructionMediaScanEvidence={
      sha256:result.inspection.sha256,
      byteSize:result.inspection.byteSize,
      detectedMimeType:result.inspection.detectedMimeType,
      scannerEngine:result.malware.engine,
      ...(result.malware.signature?{scannerSignature:result.malware.signature}:{})
    };
    const finalization={
      tenantId:lease.tenantId,
      organizationId:lease.organizationId,
      uploadIntentId:lease.uploadIntentId,
      leaseToken:lease.leaseToken,
      evidence
    };
    if(result.malware.verdict==="infected"){
      await this.deps.store.completeInfected(finalization);
      return {status:"rejected",uploadIntentId:lease.uploadIntentId,attemptNumber:lease.attemptNumber};
    }
    await this.deps.store.completeClean(finalization);
    return {status:"verified",uploadIntentId:lease.uploadIntentId,attemptNumber:lease.attemptNumber};
  }
}

export function startConstructionMediaScanWorker(input:{
  worker:ConstructionMediaScanWorker;
  scopes:readonly {tenantId:string;organizationId:string}[];
  pollIntervalMs?:number;
  onError?:(error:unknown)=>void;
}):{stop:()=>Promise<void>} {
  if(input.scopes.length===0)throw new Error("BTP_MEDIA_SCAN_WORKER_SCOPES_REQUIRED");
  const pollIntervalMs=input.pollIntervalMs??1000;
  if(!Number.isInteger(pollIntervalMs)||pollIntervalMs<100||pollIntervalMs>30_000) {
    throw new Error("BTP_MEDIA_SCAN_WORKER_POLL_INTERVAL_INVALID");
  }
  let stopped=false;
  let timer:ReturnType<typeof setTimeout>|undefined;
  let wakeSleep:(()=>void)|undefined;
  let active:Promise<void>|undefined;
  const sleep=()=>new Promise<void>(resolve=>{
    const finish=()=>{
      if(timer)clearTimeout(timer);
      timer=undefined;
      wakeSleep=undefined;
      resolve();
    };
    wakeSleep=finish;
    timer=setTimeout(finish,pollIntervalMs);
  });
  const loop=async()=>{
    while(!stopped){
      let didWork=false;
      let backoff=false;
      for(const scope of input.scopes){
        if(stopped)break;
        try{
          const result=await input.worker.processOne(scope);
          if(result.status!=="idle")didWork=true;
          if(result.status==="retryable_failure"){backoff=true;break;}
        }catch(error){
          input.onError?.(error);
          backoff=true;
          break;
        }
      }
      if((!didWork||backoff)&&!stopped)await sleep();
    }
  };
  active=loop().catch(error=>input.onError?.(error));
  return {
    async stop(){
      stopped=true;
      if(timer)clearTimeout(timer);
      wakeSleep?.();
      await active;
    }
  };
}
