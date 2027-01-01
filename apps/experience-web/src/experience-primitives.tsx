import type React from "react";
import {useEffect,useState} from "react";

export type ExperienceTone="neutral"|"success"|"warning"|"danger"|"info";
export type ExperienceState="loading"|"ready"|"pending"|"offline"|"syncing"|"stale"|"conflict"|"denied"|"failed";

const stateLabel:Record<ExperienceState,string>={loading:"Chargement",ready:"À jour",pending:"En attente",offline:"Hors connexion",syncing:"Synchronisation",stale:"Données anciennes",conflict:"Conflit à résoudre",denied:"Accès refusé",failed:"Échec"};
const toneByState:Record<ExperienceState,ExperienceTone>={loading:"neutral",ready:"success",pending:"warning",offline:"warning",syncing:"info",stale:"warning",conflict:"danger",denied:"danger",failed:"danger"};

export function ExperienceStatus({state,updatedAt}:{state:ExperienceState;updatedAt?:string}) {
 const date=updatedAt?new Date(updatedAt):null;
 const validDate=date&&!Number.isNaN(date.getTime());
 return <span className={`xp-status xp-${toneByState[state]}`} role="status"><i aria-hidden="true"/>{stateLabel[state]}{validDate&&<small> · {date.toLocaleString("fr-FR")}</small>}</span>;
}

export function StickyActionBar({label,description,disabled=false,busy=false,onAction}:{label:string;description?:string;disabled?:boolean;busy?:boolean;onAction:()=>void}) {
 return <div className="xp-sticky" role="region" aria-label="Action principale"><div>{description&&<small>{description}</small>}<b>{label}</b></div><button type="button" disabled={disabled||busy} onClick={onAction}>{busy?"Traitement…":label}</button></div>;
}

export function ActionDrawer({open,title,description,children,confirmLabel="Continuer",busy=false,disabled=false,onClose,onConfirm}:{open:boolean;title:string;description?:string;children:React.ReactNode;confirmLabel?:string;busy?:boolean;disabled?:boolean;onClose:()=>void;onConfirm:()=>void}) {
 useEffect(()=>{if(!open)return;const onKey=(event:KeyboardEvent)=>{if(event.key==="Escape")onClose()};window.addEventListener("keydown",onKey);return()=>window.removeEventListener("keydown",onKey)},[open,onClose]);
 if(!open)return null;
 return <div className="xp-overlay" onMouseDown={event=>{if(event.target===event.currentTarget)onClose()}}><section className="xp-drawer" role="dialog" aria-modal="true" aria-labelledby="xp-drawer-title"><header><div><h2 id="xp-drawer-title">{title}</h2>{description&&<p>{description}</p>}</div><button type="button" className="xp-icon-button" onClick={onClose} aria-label="Fermer">×</button></header><div className="xp-drawer-body">{children}</div><footer><button type="button" className="xp-secondary" onClick={onClose}>Retour</button><button type="button" className="xp-primary" disabled={disabled||busy} onClick={onConfirm}>{busy?"Traitement…":confirmLabel}</button></footer></section></div>;
}

export function WatchButton({watched,onChange,label="Suivre"}:{watched:boolean;onChange:(next:boolean)=>void;label?:string}) {
 return <button type="button" className={`xp-watch${watched?" is-watched":""}`} aria-pressed={watched} onClick={()=>onChange(!watched)}><span aria-hidden="true">{watched?"♥":"♡"}</span>{watched?"Suivi":label}</button>;
}

export function EvidenceGallery({items,emptyLabel="Aucune preuve disponible"}:{items:ReadonlyArray<{id:string;src:string;alt:string;caption?:string}>;emptyLabel?:string}) {
 const [selected,setSelected]=useState<string|null>(null);
 const active=items.find(item=>item.id===selected);
 return <section className="xp-evidence" aria-label="Galerie de preuves">{items.length?items.map(item=><button type="button" key={item.id} onClick={()=>setSelected(item.id)} aria-label={`Agrandir : ${item.alt}`}><img src={item.src} alt={item.alt}/>{item.caption&&<small>{item.caption}</small>}</button>):<p className="xp-empty">{emptyLabel}</p>}{active&&<div className="xp-lightbox" role="dialog" aria-modal="true" aria-label={active.alt} onClick={()=>setSelected(null)}><button type="button" aria-label="Fermer">×</button><img src={active.src} alt={active.alt}/><p>{active.caption??active.alt}</p></div>}</section>;
}

export function BeforeAfter({before,after,beforeLabel="Avant",afterLabel="Après"}:{before:{src:string;alt:string;date?:string};after:{src:string;alt:string;date?:string};beforeLabel?:string;afterLabel?:string}) {
 return <div className="xp-compare"><figure><img src={before.src} alt={before.alt}/><figcaption><b>{beforeLabel}</b>{before.date&&<small>{before.date}</small>}</figcaption></figure><figure><img src={after.src} alt={after.alt}/><figcaption><b>{afterLabel}</b>{after.date&&<small>{after.date}</small>}</figcaption></figure></div>;
}

export type NotificationChannel="in-app"|"push"|"email"|"sms";
export function NotificationPreferences({initial,onSave,busy=false}:{initial:ReadonlyArray<NotificationChannel>;onSave:(channels:NotificationChannel[])=>void;busy?:boolean}) {
 const [channels,setChannels]=useState<NotificationChannel[]>([...initial]);
 const toggle=(channel:NotificationChannel)=>setChannels(current=>current.includes(channel)?current.filter(value=>value!==channel):[...current,channel]);
 const options:Array<{id:NotificationChannel;label:string;hint:string}>=[{id:"in-app",label:"Dans T.Pay",hint:"Centre de notifications"},{id:"push",label:"Notification mobile",hint:"Sur appareil autorisé"},{id:"email",label:"E-mail",hint:"Messages non urgents"},{id:"sms",label:"SMS",hint:"Alertes prioritaires, selon consentement"}];
 return <section className="xp-preferences"><h3>Canaux de notification</h3><p>Choisis où recevoir les mises à jour. Les préférences ne remplacent jamais les consentements requis.</p>{options.map(option=><label key={option.id}><input type="checkbox" checked={channels.includes(option.id)} onChange={()=>toggle(option.id)}/><span><b>{option.label}</b><small>{option.hint}</small></span></label>)}<button type="button" className="xp-primary" disabled={busy} onClick={()=>onSave(channels)}>{busy?"Enregistrement…":"Enregistrer les préférences"}</button></section>;
}

export function BundleSummary({title,items,subtotal,discount,total,currency="XOF",terms}:{title:string;items:ReadonlyArray<{id:string;label:string;quantity:number;unitPrice:number}>;subtotal:number;discount:number;total:number;currency?:string;terms:string}) {
 const money=(amount:number)=>new Intl.NumberFormat("fr-FR",{style:"currency",currency,maximumFractionDigits:0}).format(amount);
 return <section className="xp-bundle"><h3>{title}</h3><ul>{items.map(item=><li key={item.id}><span>{item.label} <small>× {item.quantity}</small></span><b>{money(item.unitPrice*item.quantity)}</b></li>)}</ul><div><span>Sous-total</span><b>{money(subtotal)}</b></div><div><span>Réduction annoncée</span><b>− {money(discount)}</b></div><div className="xp-bundle-total"><span>Total indicatif</span><strong>{money(total)}</strong></div><p>{terms}</p><small>Montant indicatif : le tarif définitif doit être confirmé par le service de tarification avant paiement.</small></section>;
}

export function FreshnessNotice({state,lastUpdated,source}:{state:ExperienceState;lastUpdated?:string;source:string}) {
 return <div className="xp-freshness"><ExperienceStatus state={state} updatedAt={lastUpdated}/><span>Source : {source}</span></div>;
}
