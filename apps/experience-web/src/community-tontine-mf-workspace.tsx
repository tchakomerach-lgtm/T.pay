import {useCallback,useState} from "react";
import type {TPayApi} from "./api.js";

type Portfolio={
 tontineGroupId:string;microfinanceId:string;currency:string;activeMembers:number;
 dueContributionMinor:string;confirmedContributionMinor:string;pendingContributionMinor:string;
 missedContributionCount:number;scheduledPayoutMinor:string;eligiblePayoutMinor:string;unsettledExceptionCount:number;
};
type Reconciliation=Record<string,unknown>;
type Onboarding={id:string;legal_name:string;registration_number:string;country_code:string;status:string;submitted_at?:string;created_at:string;version:number};
type OnboardingDocument={id:string;document_type:string;review_status:string;uploaded_at:string;reviewed_at?:string;review_reason?:string|null};
type Envelope<T>={data?:{portfolio?:T;items?:T[];onboarding?:T;documents?:OnboardingDocument[]};error?:{code?:string;message?:string}};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function CommunityTontineMfWorkspace({api}:{api:TPayApi|null}){
 const [groupId,setGroupId]=useState("");
 const [microfinanceId,setMicrofinanceId]=useState("");
 const [portfolio,setPortfolio]=useState<Portfolio|null>(null);
 const [exceptions,setExceptions]=useState<Reconciliation[]>([]);
 const [onboarding,setOnboarding]=useState<Onboarding[]>([]);
 const [selectedOnboarding,setSelectedOnboarding]=useState<Onboarding|null>(null);
 const [documents,setDocuments]=useState<OnboardingDocument[]>([]);
 const [loading,setLoading]=useState(false);
 const [detailLoading,setDetailLoading]=useState(false);
 const [error,setError]=useState<string|null>(null);
 const load=useCallback(async()=>{
  if(!api){setError("SESSION_AUTHENTIFIEE_REQUISE");return;}
  if(!UUID.test(groupId)||!UUID.test(microfinanceId)){setError("Identifiants de groupe et de microfinance au format UUID requis.");return;}
  setLoading(true);setError(null);setPortfolio(null);setExceptions([]);setOnboarding([]);setSelectedOnboarding(null);setDocuments([]);
  try{
   const root="/v1/community-tontine-mf/groups/"+encodeURIComponent(groupId)+"/partners/"+encodeURIComponent(microfinanceId);
   const query="?microfinanceId="+encodeURIComponent(microfinanceId);
   const [portfolioResponse,reconciliationResponse,onboardingResponse]=await Promise.all([
    api.request("/v1/community-tontine-mf/groups/"+encodeURIComponent(groupId)+"/portfolio"+query),
    api.request("/v1/community-tontine-mf/groups/"+encodeURIComponent(groupId)+"/reconciliation"+query),
    api.request(root+"/onboarding")
   ]);
   const portfolioBody=await portfolioResponse.json() as Envelope<Portfolio>;
   if(!portfolioResponse.ok||!portfolioBody.data?.portfolio)throw new Error(portfolioBody.error?.code??"COMMUNITY_TONTINE_MF_PORTFOLIO_UNAVAILABLE");
   const reconciliationBody=await reconciliationResponse.json() as Envelope<Reconciliation>;
   if(!reconciliationResponse.ok)throw new Error(reconciliationBody.error?.code??"COMMUNITY_TONTINE_MF_RECONCILIATION_UNAVAILABLE");
   const onboardingBody=await onboardingResponse.json() as Envelope<Onboarding>;
   if(!onboardingResponse.ok)throw new Error(onboardingBody.error?.code??"COMMUNITY_TONTINE_MF_ONBOARDING_UNAVAILABLE");
   setPortfolio(portfolioBody.data.portfolio);
   setExceptions(Array.isArray(reconciliationBody.data?.items)?reconciliationBody.data.items:[]);
   setOnboarding(Array.isArray(onboardingBody.data?.items)?onboardingBody.data.items:[]);
  }catch(cause){setError(cause instanceof Error?cause.message:"COMMUNITY_TONTINE_MF_LOAD_FAILED");}
  finally{setLoading(false);}
 },[api,groupId,microfinanceId]);
 const loadOnboardingDetail=useCallback(async(id:string)=>{
  if(!api)return;
  setDetailLoading(true);setError(null);setSelectedOnboarding(null);setDocuments([]);
  try{
   const path="/v1/community-tontine-mf/groups/"+encodeURIComponent(groupId)+"/partners/"+encodeURIComponent(microfinanceId)+"/onboarding/"+encodeURIComponent(id);
   const response=await api.request(path);
   const body=await response.json() as Envelope<Onboarding>;
   if(!response.ok||!body.data?.onboarding)throw new Error(body.error?.code??"COMMUNITY_TONTINE_MF_ONBOARDING_DETAIL_UNAVAILABLE");
   setSelectedOnboarding(body.data.onboarding);
   setDocuments(Array.isArray(body.data.documents)?body.data.documents:[]);
  }catch(cause){setError(cause instanceof Error?cause.message:"COMMUNITY_TONTINE_MF_ONBOARDING_DETAIL_FAILED");}
  finally{setDetailLoading(false);}
 },[api,groupId,microfinanceId]);
 const metric=(label:string,value:string|number)=><article className="notice"><small>{label}</small><h2>{value}</h2></article>;
 return <div className="content">
  <div className="heading"><div><small>MICROFINANCE · PARTENARIATS COMMUNAUTAIRES</small><h1>Tontines communautaires indépendantes liées</h1><p>Suivi du portefeuille choisi par les membres, sans transfert de gouvernance à la microfinance.</p></div></div>
  <article className="notice"><b>Périmètre de sécurité</b><p>Le serveur vérifie l'organisation, le groupe, le partenaire et l'acteur authentifié. Une microfinance ne consulte que les membres qui ont sélectionné ses services. Les votes, l'admission et la rotation restent sous l'autorité de la communauté.</p></article>
  <form className="module-grid" onSubmit={event=>{event.preventDefault();void load();}}>
   <label>Identifiant du groupe communautaire<input value={groupId} onChange={event=>setGroupId(event.target.value)} placeholder="UUID du groupe" autoComplete="off"/></label>
   <label>Identifiant de la microfinance<input value={microfinanceId} onChange={event=>setMicrofinanceId(event.target.value)} placeholder="UUID du partenaire" autoComplete="off"/></label>
   <button type="submit" disabled={!api||loading}>{loading?"Chargement sécurisé…":"Charger le portefeuille et les dossiers"}</button>
  </form>
  {error&&<article className="notice" role="alert"><b>Accès ou chargement refusé</b><p>{error}</p></article>}
  {loading&&<article className="notice" aria-live="polite">Chargement des données autorisées…</article>}
  {portfolio&&<>
   <div className="section-title"><div><small>PORTFOLIO AUTORISÉ</small><h2>Vue financière · {portfolio.currency}</h2></div></div>
   <div className="module-grid">
    {metric("Membres actifs",portfolio.activeMembers)}
    {metric("Cotisations dues",portfolio.dueContributionMinor+" "+portfolio.currency)}
    {metric("Cotisations confirmées",portfolio.confirmedContributionMinor+" "+portfolio.currency)}
    {metric("Cotisations en attente",portfolio.pendingContributionMinor+" "+portfolio.currency)}
    {metric("Échéances manquées",portfolio.missedContributionCount)}
    {metric("Décaissements planifiés",portfolio.scheduledPayoutMinor+" "+portfolio.currency)}
    {metric("Décaissements éligibles",portfolio.eligiblePayoutMinor+" "+portfolio.currency)}
    {metric("Exceptions non réglées",portfolio.unsettledExceptionCount)}
   </div>
   <div className="section-title"><div><small>PARTENARIAT</small><h2>Candidatures et contractualisation</h2><p>{onboarding.length} dossier(s) pour ce partenaire</p></div></div>
   {onboarding.length===0?<article className="notice">Aucune candidature enregistrée pour ce partenaire.</article>:<div className="module-grid">{onboarding.map(item=><article className="notice" key={item.id}><b>{item.legal_name}</b><p>{item.registration_number} · {item.country_code}</p><span className="state">{item.status}</span><p>Version du dossier : {item.version}</p><button type="button" onClick={()=>void loadOnboardingDetail(item.id)} disabled={detailLoading}>Consulter le dossier</button></article>)}</div>}
   {detailLoading&&<article className="notice">Chargement du dossier…</article>}
   {selectedOnboarding&&<article className="notice"><b>{selectedOnboarding.legal_name} · {selectedOnboarding.status}</b><p>Référence : {selectedOnboarding.registration_number} · Version {selectedOnboarding.version}</p><h3>Justificatifs et revue</h3>{documents.length===0?<p>Aucun justificatif enregistré.</p>:documents.map(doc=><p key={doc.id}>{doc.document_type} · <span className="state">{doc.review_status}</span>{doc.review_reason?" · "+doc.review_reason:""}</p>)}</article>}
   <div className="section-title"><div><small>CONTRÔLE</small><h2>Rapprochements ouverts</h2></div></div>
   {exceptions.length===0?<article className="notice">Aucun rapprochement ouvert pour ce périmètre.</article>:<div className="module-grid">{exceptions.map((item,index)=><article className="notice" key={String(item.id??index)}><b>{String(item.external_reference??item.id??"Écart")}</b><p>{String(item.state)} · attendu {String(item.expected_minor)} {String(item.currency)} · observé {String(item.observed_minor)} {String(item.currency)}</p></article>)}</div>}
  </>}
  <article className="notice"><b>Opérations financières</b><p>Cette vue est en lecture seule. La création de candidature, le dépôt des pièces, les décisions communautaires, KYC, collecte et décaissement restent verrouillés jusqu'à l'intégration du stockage privé et des commandes métier sécurisées.</p></article>
 </div>;
}
