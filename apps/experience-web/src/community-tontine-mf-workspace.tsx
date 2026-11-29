import {useCallback,useState} from "react";
import type {TPayApi} from "./api.js";

type Portfolio={
 tontineGroupId:string;microfinanceId:string;currency:string;activeMembers:number;
 dueContributionMinor:string;confirmedContributionMinor:string;pendingContributionMinor:string;
 missedContributionCount:number;scheduledPayoutMinor:string;eligiblePayoutMinor:string;unsettledExceptionCount:number;
};
type Reconciliation=Record<string,unknown>;
type Envelope<T>={data?:{portfolio?:T;items?:T[]};error?:{code?:string;message?:string}};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function CommunityTontineMfWorkspace({api}:{api:TPayApi|null}){
 const [groupId,setGroupId]=useState("");
 const [microfinanceId,setMicrofinanceId]=useState("");
 const [portfolio,setPortfolio]=useState<Portfolio|null>(null);
 const [exceptions,setExceptions]=useState<Reconciliation[]>([]);
 const [loading,setLoading]=useState(false);
 const [error,setError]=useState<string|null>(null);
 const load=useCallback(async()=>{
  if(!api){setError("SESSION_AUTHENTIFIEE_REQUISE");return;}
  if(!UUID.test(groupId)||!UUID.test(microfinanceId)){setError("Identifiants de groupe et de microfinance au format UUID requis.");return;}
  setLoading(true);setError(null);setPortfolio(null);setExceptions([]);
  try{
   const query="?microfinanceId="+encodeURIComponent(microfinanceId);
   const [portfolioResponse,reconciliationResponse]=await Promise.all([
    api.request("/v1/community-tontine-mf/groups/"+encodeURIComponent(groupId)+"/portfolio"+query),
    api.request("/v1/community-tontine-mf/groups/"+encodeURIComponent(groupId)+"/reconciliation"+query)
   ]);
   const portfolioBody=await portfolioResponse.json() as Envelope<Portfolio>;
   if(!portfolioResponse.ok||!portfolioBody.data?.portfolio)throw new Error(portfolioBody.error?.code??"COMMUNITY_TONTINE_MF_PORTFOLIO_UNAVAILABLE");
   const reconciliationBody=await reconciliationResponse.json() as Envelope<Reconciliation>;
   if(!reconciliationResponse.ok)throw new Error(reconciliationBody.error?.code??"COMMUNITY_TONTINE_MF_RECONCILIATION_UNAVAILABLE");
   setPortfolio(portfolioBody.data.portfolio);
   setExceptions(Array.isArray(reconciliationBody.data?.items)?reconciliationBody.data.items:[]);
  }catch(cause){setError(cause instanceof Error?cause.message:"COMMUNITY_TONTINE_MF_LOAD_FAILED");}
  finally{setLoading(false);}
 },[api,groupId,microfinanceId]);
 const metric=(label:string,value:string|number)=><article className="notice"><small>{label}</small><h2>{value}</h2></article>;
 return <div className="content">
  <div className="heading"><div><small>MICROFINANCE · PARTENARIATS COMMUNAUTAIRES</small><h1>Tontines communautaires indépendantes liées</h1><p>Suivi du portefeuille choisi par les membres, sans transfert de gouvernance à la microfinance.</p></div></div>
  <article className="notice"><b>Périmètre de sécurité</b><p>Le serveur vérifie l'organisation, le groupe, le partenaire et l'acteur authentifié. Une microfinance ne consulte que les membres qui ont sélectionné ses services. Les votes, l'admission et la rotation restent sous l'autorité de la communauté.</p></article>
  <form className="module-grid" onSubmit={event=>{event.preventDefault();void load();}}>
   <label>Identifiant du groupe communautaire<input value={groupId} onChange={event=>setGroupId(event.target.value)} placeholder="UUID du groupe" autoComplete="off"/></label>
   <label>Identifiant de la microfinance<input value={microfinanceId} onChange={event=>setMicrofinanceId(event.target.value)} placeholder="UUID du partenaire" autoComplete="off"/></label>
   <button type="submit" disabled={!api||loading}>{loading?"Chargement sécurisé…":"Charger le portefeuille partenaire"}</button>
  </form>
  {error&&<article className="notice" role="alert"><b>Accès ou chargement refusé</b><p>{error}</p></article>}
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
   <div className="section-title"><div><small>CONTRÔLE</small><h2>Rapprochements ouverts</h2></div></div>
   {exceptions.length===0?<article className="notice">Aucun rapprochement ouvert pour ce périmètre.</article>:<div className="module-grid">{exceptions.map((item,index)=><article className="notice" key={String(item.id??index)}><b>{String(item.external_reference??item.id??"Écart")}</b><p>{String(item.state)} · attendu {String(item.expected_minor)} {String(item.currency)} · observé {String(item.observed_minor)} {String(item.currency)}</p></article>)}</div>}
  </>}
  <article className="notice"><b>Opérations financières</b><p>Cette première livraison expose les lectures autorisées du portefeuille et des rapprochements. Les commandes de collecte, KYC, préparation/approbation de décaissement et callbacks signés restent verrouillées tant que leurs routes dédiées, contrôles Financial Core et tests PostgreSQL ne sont pas livrés.</p></article>
 </div>;
}
