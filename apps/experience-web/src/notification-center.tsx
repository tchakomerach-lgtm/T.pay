import {useCallback,useEffect,useMemo,useRef,useState} from "react";
import type {TPayApi} from "./api.js";
import type {ExperienceState} from "./experience-primitives.js";

export type TPayNotificationPriority="low"|"normal"|"high"|"critical";
export type TPayNotificationCategory="payment"|"security"|"organization"|"education"|"microfinance"|"tontine"|"marketplace"|"project"|"system";
export type TPayNotification={id:string;tenantId:string;category:TPayNotificationCategory;priority:TPayNotificationPriority;title:string;body:string;createdAt:string;readAt?:string|null;expiresAt?:string|null;actionLabel?:string;actionPath?:string;resourceType?:string;resourceId?:string;};
export type NotificationFeedState=ExperienceState|"connecting";
export type TPayNotificationEvent={id:string;type:"notification.created"|"notification.updated"|"notification.read"|"notification.deleted"|"heartbeat";notification?:TPayNotification;notificationId?:string;occurredAt:string};
type StreamOptions={api:TPayApi;endpoint:string;signal:AbortSignal;cursor?:string;onEvent:(event:TPayNotificationEvent)=>void;onState:(state:NotificationFeedState)=>void;};

async function streamNotifications({api,endpoint,signal,cursor,onEvent,onState}:StreamOptions){
 let retry=1000,last=cursor;
 while(!signal.aborted){
  onState("connecting");
  try{
   const headers=new Headers({accept:"text/event-stream","cache-control":"no-cache"});
   if(last)headers.set("last-event-id",last);
   const response=await api.request(endpoint,{headers,signal});
   if(response.status===401||response.status===403){onState("denied");return}
   if(!response.ok||!response.body)throw new Error("NOTIFICATION_STREAM_UNAVAILABLE");
   const type=response.headers.get("content-type")??"";
   if(!type.includes("text/event-stream"))throw new Error("NOTIFICATION_STREAM_INVALID_CONTENT_TYPE");
   onState("ready");retry=1000;
   const reader=response.body.getReader(),decoder=new TextDecoder();let buffer="";
   while(!signal.aborted){
    const part=await reader.read();if(part.done)break;
    buffer+=decoder.decode(part.value,{stream:true}).replace(/\r\n/g,"\n");
    let boundary=buffer.indexOf("\n\n");
    while(boundary>=0){
     const raw=buffer.slice(0,boundary);buffer=buffer.slice(boundary+2);
     let id="",event="message";const data:string[]=[];
     for(const line of raw.split("\n")){
      if(line.startsWith(":"))continue;
      const colon=line.indexOf(":");const field=colon<0?line:line.slice(0,colon);const value=colon<0?"":line.slice(colon+1).replace(/^ /,"");
      if(field==="id")id=value;else if(field==="event")event=value;else if(field==="data")data.push(value);
     }
     if(id)last=id;
     if(data.length){try{const parsed=JSON.parse(data.join("\n")) as FeedEvent;if(event==="message"||event===parsed.type)onEvent({...parsed,id:parsed.id||id})}catch{/* malformed events are ignored; cursor still advances only on valid transport ids */}}
     boundary=buffer.indexOf("\n\n");
    }
   }
   if(!signal.aborted)throw new Error("NOTIFICATION_STREAM_CLOSED");
  }catch(error){
   if(signal.aborted)return;
   if(error instanceof DOMException&&error.name==="AbortError")return;
   onState("offline");await new Promise<void>(resolve=>{const timer=setTimeout(resolve,retry);signal.addEventListener("abort",()=>{clearTimeout(timer);resolve()},{once:true})});retry=Math.min(retry*2,30000);
  }
 }
}

export function useTPayNotificationStream({api,endpoint,enabled=true,initialCursor,onNotification}:{api:TPayApi|null;endpoint:string;enabled?:boolean;initialCursor?:string;onNotification:(event:TPayNotificationEvent)=>void}){
 const [state,setState]=useState<NotificationFeedState>("pending");
 const handler=useRef(onNotification);handler.current=onNotification;
 useEffect(()=>{if(!enabled||!api){setState("pending");return}const controller=new AbortController();void streamNotifications({api,endpoint,signal:controller.signal,cursor:initialCursor,onEvent:event=>handler.current(event),onState:setState});return()=>controller.abort()},[api,endpoint,enabled,initialCursor]);
 return state;
}

const categories:Array<{id:"all"|TPayNotificationCategory;label:string}>=[{id:"all",label:"Toutes"},{id:"payment",label:"Paiements"},{id:"security",label:"Sécurité"},{id:"organization",label:"Organisations"},{id:"education",label:"Éducation"},{id:"microfinance",label:"Microfinance"},{id:"tontine",label:"Tontine"},{id:"marketplace",label:"Marketplace"},{id:"project",label:"Projets"},{id:"system",label:"Système"}];
const priorityLabel:Record<TPayNotificationPriority,string>={low:"Faible",normal:"Normale",high:"Importante",critical:"Critique"};
const dateLabel=(value:string)=>{const date=new Date(value);return Number.isNaN(date.getTime())?"Date inconnue":new Intl.DateTimeFormat("fr-FR",{dateStyle:"medium",timeStyle:"short"}).format(date)};
export function NotificationCenter({items,state="pending",onRefresh,onMarkRead,onMarkAllRead,onOpen,onLoadMore,hasMore=false,busy=false,error}:{items:ReadonlyArray<TPayNotification>;state:NotificationFeedState;onRefresh:()=>void;onMarkRead:(id:string)=>void;onMarkAllRead:()=>void;onOpen:(notification:TPayNotification)=>void;onLoadMore?:()=>void;hasMore?:boolean;busy?:boolean;error?:string|null}){
 const [category,setCategory]=useState<(typeof categories)[number]["id"]>("all"),[showUnread,setShowUnread]=useState(false);
 const unread=items.filter(item=>!item.readAt).length;
 const visible=useMemo(()=>items.filter(item=>(category==="all"||item.category===category)&&(!showUnread||!item.readAt)),[items,category,showUnread]);
 const handleOpen=useCallback((item:TPayNotification)=>{if(!item.readAt)onMarkRead(item.id);onOpen(item)},[onMarkRead,onOpen]);
 return <section className="xp-notification-center" aria-label="Centre de notifications">
  <header className="xp-notification-header"><div><small>CENTRE DE CONTRÔLE</small><h2>Notifications <span>{unread}</span></h2><p>Événements liés à tes espaces et opérations autorisés.</p></div><div className="xp-notification-tools"><span className={`xp-feed-state xp-feed-${state}`} role="status">{state==="ready"?"En direct":state==="connecting"?"Connexion…":state==="offline"?"Hors connexion":state==="denied"?"Accès refusé":state==="stale"?"Données anciennes":state==="failed"?"Flux indisponible":"En attente"}</span><button type="button" onClick={onRefresh} disabled={busy}>Actualiser</button></div></header>
  <div className="xp-notification-toolbar"><div className="xp-notification-filters" role="group" aria-label="Filtrer par catégorie"><select value={category} onChange={event=>setCategory(event.target.value as typeof category)} aria-label="Catégorie">{categories.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}</select><label><input type="checkbox" checked={showUnread} onChange={event=>setShowUnread(event.target.checked)}/> Non lues uniquement</label></div><button type="button" onClick={onMarkAllRead} disabled={!unread||busy}>Tout marquer comme lu</button></div>
  {error&&<p className="xp-notification-error" role="alert">{error}</p>}
  <div className="xp-notification-list" aria-live="polite">{visible.length?visible.map(item=><article key={item.id} className={`xp-notification-item ${item.readAt?"is-read":"is-unread"} xp-priority-${item.priority}`}><button type="button" className="xp-notification-main" onClick={()=>handleOpen(item)}><span className="xp-notification-dot" aria-hidden="true"/><span className="xp-notification-copy"><span className="xp-notification-meta">{item.category} · {priorityLabel[item.priority]} · {dateLabel(item.createdAt)}</span><b>{item.title}</b><span>{item.body}</span>{item.actionLabel&&<strong>{item.actionLabel} →</strong>}</span></button>{!item.readAt&&<button type="button" className="xp-notification-read" onClick={()=>onMarkRead(item.id)} aria-label={`Marquer comme lue : ${item.title}`}>Marquer comme lue</button>}</article>):<div className="xp-notification-empty"><b>Aucune notification</b><p>{showUnread?"Toutes les notifications sont lues.":"Les nouveaux événements apparaîtront ici."}</p></div>}</div>
  {hasMore&&<button type="button" className="xp-notification-more" onClick={onLoadMore} disabled={busy||!onLoadMore}>Charger plus</button>}
  <p className="xp-notification-footnote">Les notifications informent d'un événement. Elles ne remplacent jamais la confirmation officielle d'un paiement, d'une validation ou d'une opération métier.</p>
 </section>;
}
