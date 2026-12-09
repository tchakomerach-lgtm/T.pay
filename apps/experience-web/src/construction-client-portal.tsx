import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { TPayApi } from "./api.js";

type ClientProject = {
  id:string; code:string; name:string; status:string; currency:string;
  planned_start_date?:string|null; planned_end_date?:string|null; site_address?:string|null;
  progress_percent?:number|null; progress_title?:string|null; progress_published_at?:string|null;
  published_update_count:number; published_media_count:number;
};
type Progress = {id:string;site_id?:string|null;milestone_code?:string|null;title:string;summary:string;progress_percent:number;published_at:string;revision:number};
type Media = {id:string;progress_publication_id?:string|null;media_type:string;title:string;caption?:string|null;detected_mime_type:string;byte_size:number;captured_at?:string|null;published_at:string};
type Detail = {project:ClientProject;sites:Array<{id:string;code:string;name:string;status:string}>;progress:Progress[];media:Media[]};
type Envelope<T> = {data?:T;error?:{code?:string};message?:string};
async function read<T>(response:Response):Promise<T>{
  const body=await response.json() as Envelope<T>;
  if(!response.ok||!body.data)throw new Error(body.error?.code??body.message??"BTP_CLIENT_PORTAL_UNAVAILABLE");
  return body.data;
}
async function readBoundedMedia(response:Response,mime:string,expectedBytes:number,maxBytes=12582912):Promise<Blob>{
 if(!response.body||!Number.isSafeInteger(expectedBytes)||expectedBytes<=0||expectedBytes>maxBytes)throw new Error("BTP_PRIVATE_MEDIA_SIZE_INVALID");
 const reader=response.body.getReader();const chunks:Uint8Array[]=[];let total=0;
 try{for(;;){const part=await reader.read();if(part.done)break;total+=part.value.byteLength;if(total>expectedBytes||total>maxBytes)throw new Error("BTP_PRIVATE_MEDIA_TOO_LARGE");chunks.push(part.value);}
  if(total!==expectedBytes)throw new Error("BTP_PRIVATE_MEDIA_LENGTH_INVALID");
  return new Blob(chunks,{type:mime});
 }catch(error){await reader.cancel().catch(()=>undefined);throw error;}finally{reader.releaseLock();}
}
const date=(value?:string|null)=>value?new Date(value).toLocaleDateString("fr-FR"):"Non défini";
const percent=(value?:number|null)=>Number.isFinite(Number(value))?Math.max(0,Math.min(100,Number(value))):0;

export function ConstructionClientPortal({api,onBack}:{api:TPayApi|null;onBack:()=>void}){
 const [projects,setProjects]=useState<ClientProject[]>([]);
 const [selected,setSelected]=useState<Detail|null>(null);
 const [loading,setLoading]=useState(false);
 const [error,setError]=useState<string|null>(null);
 const [subject,setSubject]=useState("");
 const [message,setMessage]=useState("");
 const [requestType,setRequestType]=useState("observation");
 const [sending,setSending]=useState(false);
 const [notice,setNotice]=useState<string|null>(null);
 const [mediaPreviews,setMediaPreviews]=useState<Record<string,string>>({});
 useEffect(()=>{
  let active=true;
  const created:string[]=[];
  const controller=new AbortController();
  const maxPreviewBytes=24*1024*1024;
  let loadedPreviewBytes=0;
  setMediaPreviews({});
  const images=(selected?.media??[]).filter(item=>["image/jpeg","image/png","image/webp"].includes(item.detected_mime_type)&&Number.isSafeInteger(Number(item.byte_size))&&Number(item.byte_size)>0&&Number(item.byte_size)<=12582912).slice(0,12);
  void (async()=>{for(const item of images){
   try{
    if(controller.signal.aborted||loadedPreviewBytes>=maxPreviewBytes)break;
    const response=await api?.request("/v1/construction/client/media/"+encodeURIComponent(item.id)+"/content",{cache:"no-store",signal:controller.signal});
    if(!response||!response.ok)continue;
    const mime=(response.headers.get("content-type")??"").split(";")[0].trim().toLowerCase();
    if(!["image/jpeg","image/png","image/webp"].includes(mime))continue;
    const remainingBytes=maxPreviewBytes-loadedPreviewBytes;
    const blob=await readBoundedMedia(response,mime,Number(item.byte_size),Math.min(12582912,remainingBytes));
    loadedPreviewBytes+=blob.size;
    const url=URL.createObjectURL(blob);created.push(url);
    if(active)setMediaPreviews(current=>({...current,[item.id]:url}));else URL.revokeObjectURL(url);
   }catch{/* Keep metadata visible when access is revoked or storage is unavailable. */}
  }})();
  return ()=>{active=false;controller.abort();created.forEach(url=>URL.revokeObjectURL(url));};
 },[api,selected]);
 const load=useCallback(async()=>{
  if(!api)return;
  setLoading(true);setError(null);
  try{const data=await read<{items:ClientProject[]}>(await api.request("/v1/construction/client/portal"));setProjects(data.items??[]);}
  catch(e){setError(e instanceof Error?e.message:"BTP_CLIENT_PORTAL_UNAVAILABLE");}
  finally{setLoading(false);}
 },[api]);
 useEffect(()=>{void load();},[load]);
 const openProject=async(id:string)=>{
  if(!api)return;setLoading(true);setError(null);setSelected(null);
  try{setSelected(await read<Detail>(await api.request("/v1/construction/client/projects/"+encodeURIComponent(id))));}
  catch(e){setError(e instanceof Error?e.message:"BTP_CLIENT_PROJECT_UNAVAILABLE");}
  finally{setLoading(false);}
 };
 const submit=async(e:FormEvent<HTMLFormElement>)=>{
  e.preventDefault();if(!api||!selected||sending||!subject.trim()||!message.trim())return;
  setSending(true);setError(null);setNotice(null);
  try{
   const response=await api.command("/v1/construction/client/projects/"+encodeURIComponent(selected.project.id)+"/requests",{
    method:"POST",headers:{"content-type":"application/json"},
    body:JSON.stringify({requestType,subject:subject.trim(),message:message.trim()})
   });
   const body=await response.json() as Envelope<{request:{id:string}}>;
   if(!response.ok)throw new Error(body.error?.code??"BTP_CLIENT_REQUEST_FAILED");
   setSubject("");setMessage("");setNotice("Votre demande a été transmise à l'équipe du chantier.");
  }catch(e){setError(e instanceof Error?e.message:"BTP_CLIENT_REQUEST_FAILED");}
  finally{setSending(false);}
 };
 return <div className="content construction-client-portal">
  <section className="construction-client-hero">
   <div><small>CONSTRUCTION OS · ESPACE CLIENT</small><h1>Votre chantier.<br/><em>En toute transparence.</em></h1><p>Consultez uniquement les informations publiées pour vos projets et transmettez vos observations à l'équipe.</p></div>
   <div className="construction-client-orb" aria-hidden="true">TP</div>
  </section>
  <div className="construction-client-toolbar"><div><small>ESPACE PRIVÉ</small><h2>{selected?selected.project.name:"Mes chantiers"}</h2></div><div><button type="button" onClick={()=>selected?setSelected(null):void load()}>{selected?"← Mes chantiers":"↻ Actualiser"}</button><button type="button" onClick={onBack}>Espace professionnel</button></div></div>
  {!api&&<div className="construction-alert error">Une session T.Pay authentifiée est nécessaire.</div>}
  {error&&<div className="construction-alert error" role="alert">{error}</div>}
  {loading&&<div className="construction-client-empty">Chargement des informations autorisées…</div>}
  {!selected&&!loading&&<section className="construction-client-project-grid">
   {projects.map(project=><button type="button" className="construction-client-project-card" key={project.id} onClick={()=>void openProject(project.id)}>
    <div className="construction-client-card-top"><span>{project.code}</span><span>{project.status}</span></div><h3>{project.name}</h3>
    <div className="construction-client-progress"><span style={{width:percent(project.progress_percent)+"%"}}/></div>
    <strong>{project.progress_percent==null?"Avancement non encore publié":percent(project.progress_percent).toLocaleString("fr-FR")+" % d'avancement publié"}</strong>
    <small>{project.progress_title??"Aucune mise à jour publiée"} · {project.published_update_count} mise(s) à jour · {project.published_media_count} média(s)</small>
    <small>Échéance prévue : {date(project.planned_end_date)}</small>
   </button>)}
   {projects.length===0&&<div className="construction-client-empty">Aucun chantier n'est actuellement attribué à cette identité. Contactez l'entreprise pour obtenir un accès nominatif.</div>}
  </section>}
  {selected&&!loading&&<div className="construction-client-detail">
   <section className="construction-client-summary">
    <div><small>PROJET {selected.project.code}</small><h3>{selected.project.name}</h3><p>{selected.project.site_address??"Adresse non communiquée"}</p></div>
    <div className="construction-client-progress-large"><strong>{selected.progress[0]?percent(selected.progress[0].progress_percent)+" %":"—"}</strong><span>Dernier avancement publié</span></div>
   </section>
   <section className="construction-client-section"><div className="construction-client-section-head"><div><small>JOURNAL DE PROGRESSION</small><h3>Étapes publiées</h3></div><span>{selected.progress.length} publication(s)</span></div>
    {selected.progress.map(item=><article className="construction-client-timeline" key={item.id}><i/><div><div className="construction-client-timeline-meta"><b>{item.title}</b><span>{date(item.published_at)}</span></div><p>{item.summary}</p><div className="construction-client-progress"><span style={{width:percent(item.progress_percent)+"%"}}/></div><small>{percent(item.progress_percent).toLocaleString("fr-FR")} % · révision {item.revision}</small></div></article>)}
    {selected.progress.length===0&&<p className="construction-client-empty">Aucune étape n'a encore été publiée pour ce chantier.</p>}
   </section>
   <section className="construction-client-section"><div className="construction-client-section-head"><div><small>PHOTOS · VIDÉOS · 3D · PLANS</small><h3>Médias publiés</h3></div><span>{selected.media.length} média(s)</span></div>
    {selected.media.map(item=><article className="construction-client-media-row" key={item.id}>
     {mediaPreviews[item.id]?<img className="construction-client-media-thumb" src={mediaPreviews[item.id]} alt={item.title} loading="lazy"/>:<span className="construction-client-media-placeholder">{item.media_type==="photo"?"▧":item.media_type==="video"?"▶":item.media_type==="model_3d"?"◇":"▤"}</span>}
     <div><b>{item.title}</b><small>{item.caption??item.detected_mime_type} · {date(item.captured_at??item.published_at)} · {(Number(item.byte_size)/1048576).toFixed(1)} Mo</small></div><StateTag>Publié</StateTag></article>)}
    {selected.media.length===0&&<p className="construction-client-empty">Aucun média publié. Les médias privés ne sont jamais exposés par une URL permanente.</p>}
    {selected.media.length>0&&<p className="construction-client-footnote">Les aperçus photo sont chargés via le service média privé après contrôle des droits. Les vidéos et modèles 3D restent en attente de leurs lecteurs sécurisés.</p>}
   </section>
   <section className="construction-client-section"><div className="construction-client-section-head"><div><small>CONTACT CHANTIER</small><h3>Envoyer une observation</h3></div></div>
    {notice&&<div className="construction-client-success" role="status">{notice}</div>}
    <form className="construction-client-request" onSubmit={submit}>
     <label>Type de demande<select value={requestType} onChange={e=>setRequestType(e.target.value)}><option value="observation">Observation</option><option value="question">Question</option><option value="change_request">Demande de modification</option><option value="reservation">Réserve de réception</option></select></label>
     <label>Objet<input maxLength={180} value={subject} onChange={e=>setSubject(e.target.value)} required/></label>
     <label>Message<textarea maxLength={4000} rows={4} value={message} onChange={e=>setMessage(e.target.value)} required/></label>
     <button type="submit" disabled={!api||sending||!subject.trim()||!message.trim()}>{sending?"Envoi…":"Transmettre la demande"}</button>
    </form>
   </section>
  </div>}
  <p className="construction-client-footnote">Les informations affichées sont limitées aux projets attribués et aux publications explicitement validées. Le portail ne présente pas les notes internes, les coûts privés ni les données d'autres clients.</p>
 </div>;
}
function StateTag({children}:{children:string}){return <span className="construction-client-state">{children}</span>}
