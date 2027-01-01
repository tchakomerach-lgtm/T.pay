import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";

type DomainCategory="payment"|"security"|"education"|"microfinance"|"tontine"|"marketplace"|"system";
type DomainPriority="normal"|"high"|"critical";
type DomainEventRule={category:DomainCategory;priority:DomainPriority;template:string};
export const NOTIFICATION_DOMAIN_EVENT_RULES:Readonly<Record<string,DomainEventRule>>={
 "payment.settled":{category:"payment",priority:"high",template:"payment.settled"},
 "payment.failed":{category:"payment",priority:"high",template:"payment.failed"},
 "payment.reversed":{category:"payment",priority:"critical",template:"payment.reversed"},
 "microfinance.installment.due":{category:"microfinance",priority:"high",template:"microfinance.installment.due"},
 "microfinance.installment.overdue":{category:"microfinance",priority:"critical",template:"microfinance.installment.overdue"},
 "microfinance.visit.completed":{category:"microfinance",priority:"normal",template:"microfinance.visit.completed"},
 "tontine.contribution.confirmed":{category:"tontine",priority:"high",template:"tontine.contribution.confirmed"},
 "tontine.contribution.due":{category:"tontine",priority:"high",template:"tontine.contribution.due"},
 "tontine.distribution.completed":{category:"tontine",priority:"high",template:"tontine.distribution.completed"},
 "education.enrollment.created":{category:"education",priority:"normal",template:"education.enrollment.created"},
 "education.attendance.absent":{category:"education",priority:"high",template:"education.attendance.absent"},
 "education.result.published":{category:"education",priority:"normal",template:"education.result.published"},
 "marketplace.order.created":{category:"marketplace",priority:"normal",template:"marketplace.order.created"},
 "marketplace.order.shipped":{category:"marketplace",priority:"high",template:"marketplace.order.shipped"},
 "marketplace.order.delivered":{category:"marketplace",priority:"normal",template:"marketplace.order.delivered"},
 "security.device.enrolled":{category:"security",priority:"high",template:"security.device.enrolled"},
 "security.permission.changed":{category:"security",priority:"critical",template:"security.permission.changed"}
};

export interface NotificationOutboxProjectorOptions{
 workerId?:string;batchSize?:number;leaseMs?:number;now?:()=>Date;
}
export interface NotificationOutboxProjectorResult{
 claimed:number;projected:number;deduplicated:number;deadLettered:number;
}
type OutboxRow={id:string;organization_id:string;event_type:string;aggregate_id:string;occurred_at:string|Date;payload:unknown;attempts:number};
type NotificationProjection={recipientUserIds:string[];title:string;body?:string;sensitivity?:"generic"|"sensitive";resourceType?:string;resourceId?:string};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function parseProjection(payload:unknown):NotificationProjection{
 if(!payload||typeof payload!=="object"||Array.isArray(payload))throw new Error("NOTIFICATION_OUTBOX_PAYLOAD_INVALID");
 const envelope=(payload as Record<string,unknown>).notification;
 if(!envelope||typeof envelope!=="object"||Array.isArray(envelope))throw new Error("NOTIFICATION_PROJECTION_MISSING");
 const value=envelope as Record<string,unknown>;
 if(!Array.isArray(value.recipientUserIds)||value.recipientUserIds.length<1||value.recipientUserIds.length>100||
    value.recipientUserIds.some(id=>typeof id!=="string"||!UUID.test(id)))throw new Error("NOTIFICATION_RECIPIENTS_INVALID");
 const recipients=[...new Set(value.recipientUserIds as string[])];
 if(typeof value.title!=="string"||value.title.trim().length<1||value.title.length>180)throw new Error("NOTIFICATION_TITLE_INVALID");
 if(value.body!==undefined&&(typeof value.body!=="string"||value.body.length>2000))throw new Error("NOTIFICATION_BODY_INVALID");
 if(value.sensitivity!==undefined&&value.sensitivity!=="generic"&&value.sensitivity!=="sensitive")throw new Error("NOTIFICATION_SENSITIVITY_INVALID");
 for(const key of ["resourceType","resourceId"] as const)if(value[key]!==undefined&&(typeof value[key]!=="string"||value[key].length>120))throw new Error("NOTIFICATION_RESOURCE_INVALID");
 return {recipientUserIds:recipients,title:value.title.trim(),body:typeof value.body==="string"?value.body:undefined,
  sensitivity:value.sensitivity==="sensitive"?"sensitive":"generic",
  resourceType:typeof value.resourceType==="string"?value.resourceType:undefined,
  resourceId:typeof value.resourceId==="string"?value.resourceId:undefined};
}
function asDate(value:string|Date):string{const date=value instanceof Date?value:new Date(value);if(!Number.isFinite(date.getTime()))throw new Error("NOTIFICATION_OUTBOX_TIMESTAMP_INVALID");return date.toISOString();}

/**
 * Projects allowlisted committed domain events from the existing outbox into in-app
 * notification intents. It never creates payment events, changes domain state or posts
 * to the Ledger. Run multiple replicas safely: row leases use FOR UPDATE SKIP LOCKED.
 */
export class PostgresNotificationOutboxProjector{
 private readonly workerId:string;
 private readonly batchSize:number;
 private readonly leaseMs:number;
 constructor(private readonly pool:Pool,private readonly options:NotificationOutboxProjectorOptions={}){
  this.workerId=options.workerId??"notification-projector-"+randomUUID();
  this.batchSize=options.batchSize??50;this.leaseMs=options.leaseMs??120000;
  if(this.workerId.length<1||this.workerId.length>120)throw new Error("NOTIFICATION_WORKER_ID_INVALID");
  if(!Number.isInteger(this.batchSize)||this.batchSize<1||this.batchSize>200)throw new Error("NOTIFICATION_BATCH_SIZE_INVALID");
  if(!Number.isInteger(this.leaseMs)||this.leaseMs<1000||this.leaseMs>3600000)throw new Error("NOTIFICATION_LEASE_INVALID");
 }
 async processBatch():Promise<NotificationOutboxProjectorResult>{
  const client:PoolClient=await this.pool.connect();
  const result:NotificationOutboxProjectorResult={claimed:0,projected:0,deduplicated:0,deadLettered:0};
  try{
   await client.query("BEGIN");
   const claimed=await client.query<OutboxRow>(
    `WITH picked AS (
       SELECT id FROM outbox_events
       WHERE published_at IS NULL
         AND event_type=ANY($1::text[])
         AND (next_attempt_at IS NULL OR next_attempt_at<=now())
         AND (claimed_at IS NULL OR claimed_at < now()-($2::bigint * interval '1 millisecond'))
       ORDER BY occurred_at,id
       FOR UPDATE SKIP LOCKED LIMIT $3
     )
     UPDATE outbox_events o SET claimed_by=$4,claimed_at=now(),attempts=o.attempts+1
     FROM picked WHERE o.id=picked.id
     RETURNING o.id,o.organization_id,o.event_type,o.aggregate_id,o.occurred_at,o.payload,o.attempts`,
    [Object.keys(NOTIFICATION_DOMAIN_EVENT_RULES),this.leaseMs,this.batchSize,this.workerId]
   );
   result.claimed=claimed.rowCount??claimed.rows.length;
   for(const event of claimed.rows){
    const rule=NOTIFICATION_DOMAIN_EVENT_RULES[event.event_type];
    if(!rule)continue;
    try{
     const projection=parseProjection(event.payload),createdAt=asDate(event.occurred_at);
     for(const recipientUserId of projection.recipientUserIds){
      const inserted=await client.query(
       `INSERT INTO notification_intents
        (id,organization_id,recipient_user_id,channel,template,event_id,event_type,sensitivity,created_at,
         category,priority,title,body,resource_type,resource_id,metadata,sent_at)
        VALUES($1,$2,$3,'in_app',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'{}'::jsonb,now())
        ON CONFLICT(event_id,recipient_user_id,channel,template) DO NOTHING
        RETURNING id`,
       [randomUUID(),event.organization_id,recipientUserId,rule.template,event.id,event.event_type,
        projection.sensitivity??"generic",createdAt,rule.category,rule.priority,projection.title,
        projection.body??null,projection.resourceType??null,projection.resourceId??null]
      );
      if((inserted.rowCount??inserted.rows.length)>0)result.projected++;else result.deduplicated++;
     }
     await client.query("UPDATE outbox_events SET published_at=now(),claimed_by=NULL,claimed_at=NULL,next_attempt_at=NULL WHERE id=$1 AND claimed_by=$2",[event.id,this.workerId]);
    }catch(error){
     const failureCode=error instanceof Error&&/^[A-Z0-9_]{1,100}$/.test(error.message)?error.message:"NOTIFICATION_PROJECTION_INVALID";
     await client.query(
      `INSERT INTO notification_outbox_failures(event_id,organization_id,event_type,failure_code,attempts,first_failed_at,last_failed_at)
       VALUES($1,$2,$3,$4,$5,now(),now())
       ON CONFLICT(event_id) DO UPDATE SET failure_code=EXCLUDED.failure_code,attempts=EXCLUDED.attempts,last_failed_at=now()`,
      [event.id,event.organization_id,event.event_type,failureCode,event.attempts]
     );
     await client.query("UPDATE outbox_events SET published_at=now(),claimed_by=NULL,claimed_at=NULL WHERE id=$1 AND claimed_by=$2",[event.id,this.workerId]);
     result.deadLettered++;
    }
   }
   await client.query("COMMIT");return result;
  }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
  finally{client.release();}
 }
}
