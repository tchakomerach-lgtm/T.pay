import type { Pool, PoolClient } from "pg";

export type NotificationCategory =
  | "payment" | "security" | "organization" | "education" | "microfinance"
  | "tontine" | "marketplace" | "project" | "system";
export type NotificationPriority = "low" | "normal" | "high" | "critical";
export interface NotificationInboxItem {
  id:string; category:NotificationCategory; priority:NotificationPriority;
  title:string; body:string; createdAt:string; readAt:string|null;
  expiresAt:string|null; resourceType:string|null; resourceId:string|null;
}
export interface NotificationInboxPage {
  items:NotificationInboxItem[]; unreadCount:number; nextCursor:string|null;
}
export interface NotificationReplayEvent {
  sequenceId:string; eventId:string; type:"notification.created"|"notification.read";
  occurredAt:string; notificationId:string; payload:Record<string,unknown>;
}
export interface NotificationPrincipal { organizationId:string; actorId:string; }
export interface NotificationInboxOptions { pageSize?:number; now?:()=>Date; }

type DbRow=Record<string,unknown>;
function requiredId(value:string,name:string):string{
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value))throw new Error("NOTIFICATION_"+name+"_INVALID");
  return value;
}
function pageSize(value:number|undefined):number{
  const n=value??30;if(!Number.isInteger(n)||n<1||n>100)throw new Error("NOTIFICATION_PAGE_SIZE_INVALID");return n;
}
function cursorEncode(createdAt:string,id:string):string{
  return Buffer.from(JSON.stringify({createdAt,id}),"utf8").toString("base64url");
}
function cursorDecode(cursor:string|undefined):{createdAt:string;id:string}|undefined{
  if(!cursor)return undefined;
  if(cursor.length>512)throw new Error("NOTIFICATION_CURSOR_INVALID");
  try{
    const parsed=JSON.parse(Buffer.from(cursor,"base64url").toString("utf8")) as Record<string,unknown>;
    if(typeof parsed.createdAt!=="string"||!Number.isFinite(Date.parse(parsed.createdAt))||typeof parsed.id!=="string")throw new Error();
    requiredId(parsed.id,"CURSOR_ID");
    return {createdAt:new Date(parsed.createdAt).toISOString(),id:parsed.id};
  }catch{throw new Error("NOTIFICATION_CURSOR_INVALID");}
}
function mapItem(row:DbRow):NotificationInboxItem{
  return {
    id:String(row.id),category:row.category as NotificationCategory,priority:row.priority as NotificationPriority,
    title:String(row.title),body:String(row.body??""),createdAt:new Date(String(row.created_at)).toISOString(),
    readAt:row.read_at?new Date(String(row.read_at)).toISOString():null,
    expiresAt:row.expires_at?new Date(String(row.expires_at)).toISOString():null,
    resourceType:row.resource_type?String(row.resource_type):null,
    resourceId:row.resource_id?String(row.resource_id):null
  };
}
async function withPrincipal<T>(pool:Pool,principal:NotificationPrincipal,operation:(client:PoolClient)=>Promise<T>):Promise<T>{
  const organizationId=requiredId(principal.organizationId,"ORGANIZATION_ID");
  const actorId=requiredId(principal.actorId,"ACTOR_ID");
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    await client.query("SELECT set_config('tpay.organization_id',$1,true),set_config('tpay.actor_id',$2,true)",[organizationId,actorId]);
    const result=await operation(client);
    await client.query("COMMIT");
    return result;
  }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
  finally{client.release();}
}

/**
 * Recipient-scoped notification inbox. Identity and organization are supplied only
 * by the authenticated API principal, never by request payloads.
 */
export class PostgresNotificationInbox {
  constructor(private readonly pool:Pool,private readonly options:NotificationInboxOptions={}){}

  async list(principal:NotificationPrincipal,input:{limit?:number;cursor?:string}={}):Promise<NotificationInboxPage>{
    const limit=pageSize(input.limit),cursor=cursorDecode(input.cursor);
    return withPrincipal(this.pool,principal,async client=>{
      const values:unknown[]=[limit+1];
      let where="organization_id=public.tpay_current_organization_id() AND recipient_user_id=public.tpay_current_notification_actor_id() AND channel='in_app' AND sent_at IS NOT NULL AND title IS NOT NULL AND (expires_at IS NULL OR expires_at > now())";
      if(cursor){values.push(cursor.createdAt,cursor.id);where+=" AND (created_at,id) < ($2::timestamptz,$3::uuid)";}
      const result=await client.query(
        "SELECT id,category,priority,title,body,created_at,read_at,expires_at,resource_type,resource_id FROM notification_intents WHERE "+where+" ORDER BY created_at DESC,id DESC LIMIT $1",
        values
      );
      const rows=result.rows as DbRow[],hasMore=rows.length>limit,selected=rows.slice(0,limit);
      const unread=await client.query(
        "SELECT count(*)::int AS count FROM notification_intents WHERE organization_id=public.tpay_current_organization_id() AND recipient_user_id=public.tpay_current_notification_actor_id() AND channel='in_app' AND sent_at IS NOT NULL AND title IS NOT NULL AND read_at IS NULL AND (expires_at IS NULL OR expires_at > now())"
      );
      const items=selected.map(mapItem),last=selected.at(-1);
      return {items,unreadCount:Number((unread.rows[0] as DbRow|undefined)?.count??0),nextCursor:hasMore&&last?cursorEncode(new Date(String(last.created_at)).toISOString(),String(last.id)):null};
    });
  }

  async markRead(principal:NotificationPrincipal,notificationId:string):Promise<{updated:boolean;readAt:string|null}>{
    const id=requiredId(notificationId,"ID");
    return withPrincipal(this.pool,principal,async client=>{
      const result=await client.query(
        "UPDATE notification_intents SET read_at=COALESCE(read_at,$4::timestamptz) WHERE id=$1 AND organization_id=public.tpay_current_organization_id() AND recipient_user_id=public.tpay_current_notification_actor_id() AND channel='in_app' AND sent_at IS NOT NULL RETURNING read_at",
        [id,principal.organizationId,principal.actorId,(this.options.now?.()??new Date()).toISOString()]
      );
      const row=result.rows[0] as DbRow|undefined;
      return {updated:Boolean(row),readAt:row?.read_at?new Date(String(row.read_at)).toISOString():null};
    });
  }

  async markAllRead(principal:NotificationPrincipal):Promise<{updatedCount:number;readAt:string}>{
    const readAt=(this.options.now?.()??new Date()).toISOString();
    return withPrincipal(this.pool,principal,async client=>{
      const result=await client.query(
        "UPDATE notification_intents SET read_at=$1::timestamptz WHERE organization_id=public.tpay_current_organization_id() AND recipient_user_id=public.tpay_current_notification_actor_id() AND channel='in_app' AND sent_at IS NOT NULL AND title IS NOT NULL AND read_at IS NULL AND (expires_at IS NULL OR expires_at > $1::timestamptz)",
        [readAt]
      );
      return {updatedCount:result.rowCount??0,readAt};
    });
  }

  async replay(principal:NotificationPrincipal,input:{afterSequence?:string;limit?:number}={}):Promise<{events:NotificationReplayEvent[];nextSequence:string;hasMore:boolean}>{
    const limit=pageSize(input.limit),cursor=input.afterSequence??"0";
    if(!/^(0|[1-9][0-9]{0,19})$/.test(cursor))throw new Error("NOTIFICATION_REPLAY_CURSOR_INVALID");
    return withPrincipal(this.pool,principal,async client=>{
      const result=await client.query(
        "SELECT sequence_id,event_id,event_type,occurred_at,notification_id,payload FROM notification_inbox_events WHERE organization_id=public.tpay_current_organization_id() AND recipient_user_id=public.tpay_current_notification_actor_id() AND sequence_id>$1::bigint ORDER BY sequence_id ASC LIMIT $2",
        [cursor,limit+1]
      );
      const rows=result.rows as DbRow[],hasMore=rows.length>limit,selected=rows.slice(0,limit);
      const events=selected.map(row=>({
        sequenceId:String(row.sequence_id),eventId:String(row.event_id),
        type:row.event_type as NotificationReplayEvent["type"],
        occurredAt:new Date(String(row.occurred_at)).toISOString(),
        notificationId:String(row.notification_id),
        payload:(row.payload&&typeof row.payload==="object"?row.payload:{}) as Record<string,unknown>
      }));
      return {events,nextSequence:events.at(-1)?.sequenceId??cursor,hasMore};
    });
  }
}
