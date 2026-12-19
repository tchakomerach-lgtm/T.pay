import { createHash, randomUUID } from "node:crypto";

export interface MicrofinanceRealtimeQueryResult<T=Record<string,unknown>> {
  rows: T[];
  rowCount: number | null;
}
export interface MicrofinanceRealtimeTx {
  query<T=Record<string,unknown>>(sql:string,values?:unknown[]):Promise<MicrofinanceRealtimeQueryResult<T>>;
}
export interface MicrofinanceRealtimeDatabase extends MicrofinanceRealtimeTx {
  transaction<T>(work:(tx:MicrofinanceRealtimeTx)=>Promise<T>,organizationId?:string):Promise<T>;
}
export type MicrofinanceFieldEventType =
  | "field.visit.recorded" | "field.device.revoked" | "field.handover.applied"
  | "field.route.updated" | "field.collection.recorded" | "field.incident.created";
export interface AppendMicrofinanceFieldEvent {
  organizationId:string; eventType:MicrofinanceFieldEventType; aggregateId:string;
  idempotencyKey:string; correlationId:string; occurredAt:string;
  payload:Record<string,unknown>;
}
export interface MicrofinanceFieldEvent {
  id:string; organizationId:string; streamSequence:string; eventType:MicrofinanceFieldEventType;
  aggregateId:string; correlationId:string; occurredAt:string;
  payload:Record<string,unknown>; payloadHash:string;
}
export type MicrofinanceReplay =
  | {state:"OK";events:MicrofinanceFieldEvent[];oldestSequence:string|null;latestSequence:string|null}
  | {state:"CURSOR_EXPIRED";events:[];oldestSequence:string|null;latestSequence:string|null};

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEY=/^[A-Za-z0-9._:-]{12,128}$/;
const TYPES=new Set<MicrofinanceFieldEventType>([
 "field.visit.recorded","field.device.revoked","field.handover.applied",
 "field.route.updated","field.collection.recorded","field.incident.created"
]);
const FORBIDDEN=/(^|_)(name|phone|email|address|birth|identity|document|password|secret|token|balance|amount|account_number)(_|$)/i;
const uuid=(v:string,n:string)=>{if(!UUID.test(v))throw new Error("MF_REALTIME_INVALID_"+n.toUpperCase());};
const stable=(value:unknown):unknown=>{
 if(Array.isArray(value))return value.map(stable);
 if(value&&typeof value==="object")return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,stable(v)]));
 return value;
};
const hash=(v:string)=>createHash("sha256").update(v,"utf8").digest("hex");

function validate(input:AppendMicrofinanceFieldEvent):void {
 uuid(input.organizationId,"organization_id");uuid(input.aggregateId,"aggregate_id");uuid(input.correlationId,"correlation_id");
 if(!TYPES.has(input.eventType))throw new Error("MF_REALTIME_EVENT_TYPE_INVALID");
 if(!KEY.test(input.idempotencyKey))throw new Error("MF_REALTIME_IDEMPOTENCY_KEY_INVALID");
 if(!Number.isFinite(Date.parse(input.occurredAt)))throw new Error("MF_REALTIME_TIMESTAMP_INVALID");
 const json=JSON.stringify(input.payload);
 if(json.length>8192)throw new Error("MF_REALTIME_PAYLOAD_TOO_LARGE");
 const inspect=(v:unknown):void=>{
   if(v&&typeof v==="object"&&!Array.isArray(v))for(const [k,x] of Object.entries(v)){
     const normalizedKey=k.replace(/([a-z0-9])([A-Z])/g,"$1_$2").toLowerCase();
     if(FORBIDDEN.test(normalizedKey))throw new Error("MF_REALTIME_SENSITIVE_PAYLOAD_FIELD");
     inspect(x);
   } else if(Array.isArray(v))v.forEach(inspect);
   else if(typeof v==="string"&&v.length>512)throw new Error("MF_REALTIME_PAYLOAD_VALUE_TOO_LONG");
 };
 inspect(input.payload);
}

export class PostgresMicrofinanceRealtimeStore {
 constructor(private readonly db:MicrofinanceRealtimeDatabase){}

 // Call inside the transaction that writes the corresponding field operation.
 // This method deliberately does not begin/commit a nested transaction.
 async appendInTransaction(tx:MicrofinanceRealtimeTx,input:AppendMicrofinanceFieldEvent):Promise<MicrofinanceFieldEvent>{
   validate(input);
   await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [input.organizationId+":"+input.idempotencyKey]);
   const existing=await tx.query<MicrofinanceFieldEvent>(
    `SELECT id,organization_id AS "organizationId",stream_sequence::text AS "streamSequence",
      event_type AS "eventType",aggregate_id AS "aggregateId",correlation_id AS "correlationId",
      occurred_at AS "occurredAt",payload,payload_hash AS "payloadHash"
      FROM microfinance_field_events WHERE organization_id=$1 AND idempotency_key=$2 FOR UPDATE`,
    [input.organizationId,input.idempotencyKey]);
   const payload=JSON.stringify(stable(input.payload)),payloadHash=hash(payload);
   if(existing.rows[0]){
     if(existing.rows[0].payloadHash!==payloadHash||existing.rows[0].eventType!==input.eventType||
        existing.rows[0].aggregateId!==input.aggregateId)throw new Error("MF_REALTIME_IDEMPOTENCY_CONFLICT");
     return existing.rows[0];
   }
   await tx.query(`INSERT INTO microfinance_field_stream_cursors(organization_id,last_sequence)
     VALUES($1,0) ON CONFLICT(organization_id) DO NOTHING`,[input.organizationId]);
   const cursor=await tx.query<{lastSequence:string}>(
     `SELECT last_sequence::text AS "lastSequence" FROM microfinance_field_stream_cursors
       WHERE organization_id=$1 FOR UPDATE`,[input.organizationId]);
   const next=BigInt(cursor.rows[0]!.lastSequence)+1n,id=randomUUID();
   const inserted=await tx.query<MicrofinanceFieldEvent>(
    `INSERT INTO microfinance_field_events
      (id,organization_id,stream_sequence,event_type,aggregate_id,idempotency_key,correlation_id,
       occurred_at,payload,payload_hash)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8::timestamptz,$9::jsonb,$10)
     RETURNING id,organization_id AS "organizationId",stream_sequence::text AS "streamSequence",
       event_type AS "eventType",aggregate_id AS "aggregateId",correlation_id AS "correlationId",
       occurred_at AS "occurredAt",payload,payload_hash AS "payloadHash"`,
    [id,input.organizationId,next.toString(),input.eventType,input.aggregateId,input.idempotencyKey,
     input.correlationId,new Date(input.occurredAt).toISOString(),payload,payloadHash]);
   await tx.query(`UPDATE microfinance_field_stream_cursors SET last_sequence=$2,updated_at=now()
     WHERE organization_id=$1`,[input.organizationId,next.toString()]);
   // PostgreSQL delivers NOTIFY only after this business transaction commits.
   // The payload contains routing metadata only; consumers reload the event under tenant RLS.
   await tx.query("SELECT pg_notify($1,$2)",[
     "tpay_microfinance_field_events",
     JSON.stringify({organizationId:input.organizationId,streamSequence:next.toString()})
   ]);
   if(!inserted.rows[0])throw new Error("MF_REALTIME_APPEND_FAILED");
   return inserted.rows[0];
 }

 async replay(organizationId:string,afterSequence:bigint,limit=100):Promise<MicrofinanceReplay>{
   uuid(organizationId,"organization_id");
   if(afterSequence<0n)throw new Error("MF_REALTIME_CURSOR_INVALID");
   if(!Number.isInteger(limit)||limit<1||limit>500)throw new Error("MF_REALTIME_LIMIT_INVALID");
   return this.db.transaction(async tx=>{
     // Events are append-only in MF-REALTIME-001; inserts can advance latest but cannot
     // invalidate the oldest cursor bound between these reads. Avoid SET TRANSACTION here:
     // tenant-aware transaction factories may already have executed SET LOCAL before callback.
     const bounds=await tx.query<{oldest:string|null;latest:string|null}>(
      `SELECT min(stream_sequence)::text AS oldest,max(stream_sequence)::text AS latest
       FROM microfinance_field_events WHERE organization_id=$1`,[organizationId]);
     const oldest=bounds.rows[0]?.oldest??null,latest=bounds.rows[0]?.latest??null;
     const latestSequence=latest===null?null:BigInt(latest);
     if((oldest!==null&&afterSequence<BigInt(oldest)-1n)||
        (latestSequence===null?afterSequence>0n:afterSequence>latestSequence))
       return {state:"CURSOR_EXPIRED",events:[],oldestSequence:oldest,latestSequence:latest};
     const rows=await tx.query<MicrofinanceFieldEvent>(
      `SELECT id,organization_id AS "organizationId",stream_sequence::text AS "streamSequence",
       event_type AS "eventType",aggregate_id AS "aggregateId",correlation_id AS "correlationId",
       occurred_at AS "occurredAt",payload,payload_hash AS "payloadHash"
       FROM microfinance_field_events WHERE organization_id=$1 AND stream_sequence>$2
       ORDER BY stream_sequence LIMIT $3`,[organizationId,afterSequence.toString(),limit]);
     return {state:"OK",events:rows.rows,oldestSequence:oldest,latestSequence:latest};
   },organizationId);
 }

 async claimNext(organizationId:string,workerId:string,now:string,leaseSeconds=30,maxAttempts=12):Promise<MicrofinanceFieldEvent|undefined>{
   uuid(organizationId,"organization_id");
   if(!workerId||workerId.length>128||!Number.isFinite(Date.parse(now))||!Number.isInteger(leaseSeconds)||leaseSeconds<1||
      !Number.isInteger(maxAttempts)||maxAttempts<1)throw new Error("MF_REALTIME_CLAIM_INVALID");
   return this.db.transaction(async tx=>{
     await tx.query(
       `UPDATE microfinance_field_events SET dispatch_state='DEAD',claimed_by=NULL,claimed_at=NULL,
          last_error_code='MAX_ATTEMPTS_EXCEEDED'
        WHERE organization_id=$1 AND dispatch_state='CLAIMED' AND attempts >= $2
          AND claimed_at < $3::timestamptz-($4::int * interval '1 second')`,
       [organizationId,maxAttempts,now,leaseSeconds]);
     const r=await tx.query<MicrofinanceFieldEvent>(
      `WITH candidate AS (
        SELECT id FROM microfinance_field_events
         WHERE organization_id=$1 AND dispatch_state IN ('PENDING','CLAIMED')
           AND available_at<=$2::timestamptz AND attempts<$5
           AND (dispatch_state='PENDING' OR claimed_at<$2::timestamptz-($4::int * interval '1 second'))
         ORDER BY stream_sequence FOR UPDATE SKIP LOCKED LIMIT 1
       )
       UPDATE microfinance_field_events e SET dispatch_state='CLAIMED',claimed_by=$3,
         claimed_at=$2::timestamptz,attempts=e.attempts+1
       WHERE e.id IN (SELECT id FROM candidate)
       RETURNING e.id,e.organization_id AS "organizationId",e.stream_sequence::text AS "streamSequence",
         e.event_type AS "eventType",e.aggregate_id AS "aggregateId",e.correlation_id AS "correlationId",
         e.occurred_at AS "occurredAt",e.payload,e.payload_hash AS "payloadHash"`,
      [organizationId,now,workerId,leaseSeconds,maxAttempts]);
     return r.rows[0];
   },organizationId);
 }

 async settleClaim(input:{eventId:string;organizationId:string;workerId:string;outcome:"SENT"|"RETRY"|"DEAD";now:string;errorCode?:string;maxAttempts?:number}):Promise<boolean>{
   uuid(input.eventId,"event_id");uuid(input.organizationId,"organization_id");
   if(!input.workerId||!Number.isFinite(Date.parse(input.now)))throw new Error("MF_REALTIME_SETTLE_INVALID");
   return this.db.transaction(async tx=>{
     const r=await tx.query(
      `UPDATE microfinance_field_events SET
        dispatch_state=CASE WHEN $4='SENT' THEN 'SENT' WHEN $4='DEAD' OR attempts >= $7 THEN 'DEAD' ELSE 'PENDING' END,
        sent_at=CASE WHEN $4='SENT' THEN $5::timestamptz ELSE sent_at END,
        available_at=CASE WHEN $4='RETRY' AND attempts < $7
          THEN $5::timestamptz + (LEAST(300, power(2,LEAST(attempts,8))) * interval '1 second')
          ELSE available_at END,
        last_error_code=CASE WHEN $4='SENT' THEN NULL ELSE $6 END,
        claimed_by=NULL,claimed_at=NULL
       WHERE id=$1 AND organization_id=$2 AND claimed_by=$3 AND dispatch_state='CLAIMED'`,
      [input.eventId,input.organizationId,input.workerId,input.outcome,input.now,input.errorCode??null,input.maxAttempts??12]);
     return (r.rowCount??0)===1;
   },input.organizationId);
 }
}
