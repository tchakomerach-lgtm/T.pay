import {useCallback,useEffect,useState} from "react";
import type {TPayApi} from "./api.js";

type Portfolio={
 tontineGroupId:string;microfinanceId:string;currency:string;activeMembers:number;
 dueContributionMinor:string;confirmedContributionMinor:string;pendingContributionMinor:string;
 missedContributionCount:number;scheduledPayoutMinor:string;eligiblePayoutMinor:string;unsettledExceptionCount:number;
};
type Reconciliation=Record<string,unknown>;
type Onboarding={id:string;legal_name:string;registration_number:string;country_code:string;status:string;submitted_at?:string;created_at:string;version:number;contract_attached?:boolean;contractAttached?:boolean};
type OnboardingDocument={id:string;document_type:string;review_status:string;uploaded_at:string;reviewed_at?:string;review_reason?:string|null};
type Envelope<T>={data?:{portfolio?:T;items?:T[];onboarding?:T;documents?:OnboardingDocument[];document?:{id:string};invitation?:{id:string};oneTimeToken?:string;accepted?:boolean};error?:{code?:string;message?:string}};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DOCUMENT_TYPES=[["LICENSE","Licence / agrément"],["REGISTRATION_CERTIFICATE","Certificat d’enregistrement"],["SIGNATORY_MANDATE","Mandat du signataire"],["CONTRACT_SIGNED","Contrat signé"],["TAX_DOCUMENT","Document fiscal"],["OTHER","Autre"]] as const;
const errorCode=(body:unknown,fallback:string):string=>{
 if(!body||typeof body!=="object")return fallback;
 const error=(body as {error?:unknown}).error;
 if(!error||typeof error!=="object")return fallback;
 const code=(error as {code?:unknown}).code;
 return typeof code==="string"?code:fallback;
};
async function readEnvelope<T>(response:Response,fallback:string):Promise<Envelope<T>>{
 const body=await response.json() as Envelope<T>;
 if(!response.ok)throw new Error(errorCode(body,fallback));
 return body;
}

export function CommunityTontineMfWorkspace({api}:{api:TPayApi|null}){
 const [groupId,setGroupId]=useState("");
 const [microfinanceId,setMicrofinanceId]=useState("");
 const [portfolio,setPortfolio]=useState<Portfolio|null>(null);
 const [exceptions,setExceptions]=useState<Reconciliation[]>([]);
 const [onboardingError,setOnboardingError]=useState<string|null>(null);
 const [portfolioError,setPortfolioError]=useState<string|null>(null);
 const [reconciliationError,setReconciliationError]=useState<string|null>(null);
 const [onboarding,setOnboarding]=useState<Onboarding[]>([]);
 const [selectedOnboarding,setSelectedOnboarding]=useState<Onboarding|null>(null);
 const [documents,setDocuments]=useState<OnboardingDocument[]>([]);
 const [previewUrl,setPreviewUrl]=useState<string|null>(null);
 const [previewType,setPreviewType]=useState<string|null>(null);
 const [viewedDocumentIds,setViewedDocumentIds]=useState<Set<string>>(()=>new Set());
 const [loading,setLoading]=useState(false);
 const [detailLoading,setDetailLoading]=useState(false);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState<string|null>(null);
 const [legalName,setLegalName]=useState("");
 const [registrationNumber,setRegistrationNumber]=useState("");
 const [countryCode,setCountryCode]=useState("TG");
 const [contactEmail,setContactEmail]=useState("");
 const [contactPhone,setContactPhone]=useState("");
 const [documentType,setDocumentType]=useState<string>("LICENSE");
 const [inviteActorId,setInviteActorId]=useState("");
 const [revokeInvitationId,setRevokeInvitationId]=useState("");
 const [revokeAccessId,setRevokeAccessId]=useState("");
 const [inviteRole,setInviteRole]=useState("kyc_officer");
 const [inviteExpiry,setInviteExpiry]=useState(()=>new Date(Date.now()+24*60*60*1000).toISOString().slice(0,16));
 const [oneTimeToken,setOneTimeToken]=useState<string|null>(null);
 const [oneTimeInvitationId,setOneTimeInvitationId]=useState<string|null>(null);
 const [acceptInvitationId,setAcceptInvitationId]=useState("");
 const [acceptToken,setAcceptToken]=useState("");
 const [consentVersion,setConsentVersion]=useState("community-tontine-mf-v1");
 const [consentAccepted,setConsentAccepted]=useState(false);

 const partnerRoot="/v1/community-tontine-mf/groups/"+encodeURIComponent(groupId)+"/partners/"+encodeURIComponent(microfinanceId);
 const onboardingRoot=partnerRoot+"/onboarding";
 const command=useCallback(async(path:string,payload:Record<string,unknown>)=>{
  if(!api)throw new Error("SESSION_AUTHENTIFIEE_REQUISE");
  const response=await api.command(path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});
  return readEnvelope<unknown>(response,"COMMUNITY_TONTINE_MF_COMMAND_FAILED");
 },[api]);
 useEffect(()=>()=>{if(previewUrl)URL.revokeObjectURL(previewUrl);},[previewUrl]);
 const previewDocument=async(documentId:string)=>{
  if(!api||!selectedOnboarding)return;
  setBusy(true);setError(null);
  try{
   const path=onboardingRoot+"/"+encodeURIComponent(selectedOnboarding.id)+"/documents/"+encodeURIComponent(documentId)+"/content";
   const response=await api.request(path);
   if(!response.ok){const body=await response.json().catch(()=>null);throw new Error(errorCode(body,"COMMUNITY_TONTINE_MF_DOCUMENT_CONTENT_FAILED"));}
   const type=(response.headers.get("content-type")??"").split(";")[0]!;
   if(!["application/pdf","image/jpeg","image/png"].includes(type))throw new Error("COMMUNITY_TONTINE_MF_DOCUMENT_CONTENT_TYPE_INVALID");
   const blob=await response.blob();
   const url=URL.createObjectURL(blob);
   setPreviewUrl(url);setPreviewType(type);
   setViewedDocumentIds(previous=>new Set(previous).add(documentId));
  }catch(cause){setError(cause instanceof Error?cause.message:"COMMUNITY_TONTINE_MF_DOCUMENT_CONTENT_FAILED");}
  finally{setBusy(false);}
 };
 const loadOnboardingDetail=useCallback(async(id:string)=>{
  if(!api)return;
  setDetailLoading(true);setError(null);setSelectedOnboarding(null);setDocuments([]);setPreviewUrl(null);setPreviewType(null);setViewedDocumentIds(new Set());
  try{
   const path=onboardingRoot+"/"+encodeURIComponent(id);
   const body=await readEnvelope<Onboarding>(await api.request(path),"COMMUNITY_TONTINE_MF_ONBOARDING_DETAIL_UNAVAILABLE");
   if(!body.data?.onboarding)throw new Error("COMMUNITY_TONTINE_MF_ONBOARDING_DETAIL_INVALID");
   setSelectedOnboarding(body.data.onboarding);
   setDocuments(Array.isArray(body.data.documents)?body.data.documents:[]);
  }catch(cause){setError(cause instanceof Error?cause.message:"COMMUNITY_TONTINE_MF_ONBOARDING_DETAIL_FAILED");}
  finally{setDetailLoading(false);}
 },[api,onboardingRoot]);
 const load=useCallback(async()=>{
  if(!api){setError("SESSION_AUTHENTIFIEE_REQUISE");return;}
  if(!UUID.test(groupId)||!UUID.test(microfinanceId)){setError("Identifiants de groupe et de microfinance au format UUID requis.");return;}
  setLoading(true);setError(null);setPortfolio(null);setExceptions([]);setOnboarding([]);setOnboardingError(null);setPortfolioError(null);setReconciliationError(null);setSelectedOnboarding(null);setDocuments([]);setPreviewUrl(null);setPreviewType(null);setViewedDocumentIds(new Set());
  const failures:string[]=[];
  const query="?microfinanceId="+encodeURIComponent(microfinanceId);
  try{
   const onboardingBody=await readEnvelope<Onboarding>(await api.request(onboardingRoot),"COMMUNITY_TONTINE_MF_ONBOARDING_UNAVAILABLE");
   setOnboarding(Array.isArray(onboardingBody.data?.items)?onboardingBody.data.items:[]);
  }catch(cause){const message=cause instanceof Error?cause.message:"COMMUNITY_TONTINE_MF_ONBOARDING_UNAVAILABLE";setOnboardingError(message);failures.push(message);}
  try{
   const portfolioBody=await readEnvelope<Portfolio>(await api.request("/v1/community-tontine-mf/groups/"+encodeURIComponent(groupId)+"/portfolio"+query),"COMMUNITY_TONTINE_MF_PORTFOLIO_UNAVAILABLE");
   setPortfolio(portfolioBody.data?.portfolio??null);
  }catch(cause){setPortfolio(null);const message=cause instanceof Error?cause.message:"COMMUNITY_TONTINE_MF_PORTFOLIO_UNAVAILABLE";setPortfolioError(message);failures.push(message);}
  try{
   const reconciliationBody=await readEnvelope<Reconciliation>(await api.request("/v1/community-tontine-mf/groups/"+encodeURIComponent(groupId)+"/reconciliation"+query),"COMMUNITY_TONTINE_MF_RECONCILIATION_UNAVAILABLE");
   setExceptions(Array.isArray(reconciliationBody.data?.items)?reconciliationBody.data.items:[]);
  }catch(cause){setExceptions([]);const message=cause instanceof Error?cause.message:"COMMUNITY_TONTINE_MF_RECONCILIATION_UNAVAILABLE";setReconciliationError(message);failures.push(message);}
  if(failures.length===3)setError(failures[0]);
  setLoading(false);
 },[api,groupId,microfinanceId,onboardingRoot]);
 const createDraft=async()=>{
  setBusy(true);setError(null);
  try{
   const body=await command(onboardingRoot+"/drafts",{legalName,registrationNumber,countryCode:countryCode.trim().toUpperCase(),contactEmail,contactPhone});
   const item=body.data?.onboarding as Onboarding|undefined;
   if(!item?.id)throw new Error("COMMUNITY_TONTINE_MF_ONBOARDING_CREATE_INVALID");
   setLegalName("");setRegistrationNumber("");setContactEmail("");setContactPhone("");
   await load();await loadOnboardingDetail(item.id);
  }catch(cause){setError(cause instanceof Error?cause.message:"COMMUNITY_TONTINE_MF_ONBOARDING_CREATE_FAILED");}
  finally{setBusy(false);}
 };
 const inviteStaff=async()=>{
  if(!UUID.test(inviteActorId.trim())||!inviteExpiry) {setError("COMMUNITY_TONTINE_MF_INVITED_ACTOR_INVALID");return;}
  setBusy(true);setError(null);setOneTimeToken(null);
  try{
   const body=await command(partnerRoot+"/invitations",{actorId:inviteActorId.trim(),role:inviteRole,expiresAt:new Date(inviteExpiry).toISOString()});
   const token=body.data?.oneTimeToken;
   const invitationId=body.data?.invitation?.id;
   if(typeof token!=="string"||!token||typeof invitationId!=="string")throw new Error("COMMUNITY_TONTINE_MF_INVITATION_TOKEN_MISSING");
   setOneTimeToken(token);setOneTimeInvitationId(invitationId);setRevokeInvitationId(invitationId);
   setInviteActorId("");
  }catch(cause){setError(cause instanceof Error?cause.message:"COMMUNITY_TONTINE_MF_INVITATION_CREATE_FAILED");}
  finally{setBusy(false);}
 };
 const revokeInvitation=async()=>{
  if(!UUID.test(revokeInvitationId.trim())){setError("COMMUNITY_TONTINE_MF_INVITATION_ID_INVALID");return;}
  setBusy(true);setError(null);
  try{
   await command(partnerRoot+"/invitations/"+encodeURIComponent(revokeInvitationId.trim())+"/revoke",{});
   setRevokeInvitationId("");
  }catch(cause){setError(cause instanceof Error?cause.message:"COMMUNITY_TONTINE_MF_INVITATION_REVOKE_FAILED");}
  finally{setBusy(false);}
 };
 const revokeAccess=async()=>{
  if(!UUID.test(revokeAccessId.trim())){setError("COMMUNITY_TONTINE_MF_ACCESS_ID_INVALID");return;}
  setBusy(true);setError(null);
  try{
   await command(partnerRoot+"/access/"+encodeURIComponent(revokeAccessId.trim())+"/revoke",{});
   setRevokeAccessId("");
  }catch(cause){setError(cause instanceof Error?cause.message:"COMMUNITY_TONTINE_MF_ACCESS_REVOKE_FAILED");}
  finally{setBusy(false);}
 };
 const acceptInvitation=async()=>{
  if(!UUID.test(acceptInvitationId.trim())||!UUID.test(microfinanceId)||!acceptToken.trim()||!consentVersion.trim()||!consentAccepted){setError("COMMUNITY_TONTINE_MF_INVITATION_ACCEPT_INPUT_INVALID");return;}
  setBusy(true);setError(null);
  try{
   await command("/v1/community-tontine-mf/invitations/"+encodeURIComponent(acceptInvitationId.trim())+"/accept",{microfinanceId,token:acceptToken.trim(),consentVersion:consentVersion.trim()});
   setAcceptToken("");setAcceptInvitationId("");setConsentAccepted(false);
   setError(null);
  }catch(cause){setError(cause instanceof Error?cause.message:"COMMUNITY_TONTINE_MF_INVITATION_ACCEPT_FAILED");}
  finally{setBusy(false);}
 };
 const uploadDocument=async(file:File|null)=>{
  if(!api||!selectedOnboarding||!file)return;
  if(file.size<1||file.size>15*1024*1024){setError("FICHIER_SUPERIEUR_A_15_MIO_OU_VIDE");return;}
  const ext=file.name.split(".").pop()?.toLowerCase()??"";
  const mediaType=ext==="pdf"?"application/pdf":(ext==="png"?"image/png":(ext==="jpg"||ext==="jpeg"?"image/jpeg":""));
  if(!mediaType){setError("TYPE_DOCUMENT_NON_AUTORISE");return;}
  setBusy(true);setError(null);
  try{
   const bytes=new Uint8Array(await file.arrayBuffer());
   const prefix=new TextEncoder().encode(documentType+"|");
   const fingerprintBytes=new Uint8Array(prefix.length+bytes.length);
   fingerprintBytes.set(prefix);fingerprintBytes.set(bytes,prefix.length);
   const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",fingerprintBytes.buffer as ArrayBuffer));
   const digestHex=Array.from(digest).map(value=>value.toString(16).padStart(2,"0")).join("");
   const key="tpay-"+selectedOnboarding.id+"-"+documentType.slice(0,8)+"-"+digestHex;
   const path=onboardingRoot+"/"+encodeURIComponent(selectedOnboarding.id)+"/documents";
   const response=await api.uploadBinary(path,bytes,mediaType,documentType,key);
   const body=await readEnvelope<unknown>(response,"COMMUNITY_TONTINE_MF_DOCUMENT_UPLOAD_FAILED");
   const documentId=body.data?.document?.id;
   if(!documentId)throw new Error("COMMUNITY_TONTINE_MF_DOCUMENT_UPLOAD_RESPONSE_INVALID");
   await loadOnboardingDetail(selectedOnboarding.id);
   if(documentType==="CONTRACT_SIGNED")await attachContract(documentId);
  }catch(cause){setError(cause instanceof Error?cause.message:"COMMUNITY_TONTINE_MF_DOCUMENT_UPLOAD_FAILED");}
  finally{setBusy(false);}
 };
 const attachContract=async(documentId:string)=>{
  if(!selectedOnboarding)return;
  const version=window.prompt("Version du contrat signé","v1");
  if(version===null)return;
  const signatory=window.prompt("UUID du signataire partenaire","");
  if(signatory===null)return;
  const signedAt=window.prompt("Date de signature ISO 8601 UTC",new Date().toISOString());
  if(signedAt===null)return;
  if(!UUID.test(signatory.trim())||!Number.isFinite(Date.parse(signedAt))){setError("COMMUNITY_TONTINE_MF_CONTRACT_EVIDENCE_INVALID");return;}
  setBusy(true);setError(null);
  try{
   await command(onboardingRoot+"/"+encodeURIComponent(selectedOnboarding.id)+"/contract",{documentId,contractVersion:version.trim(),partnerSignatoryActorId:signatory.trim(),partnerSignedAt:new Date(signedAt).toISOString()});
   await loadOnboardingDetail(selectedOnboarding.id);
  }catch(cause){setError(cause instanceof Error?cause.message:"COMMUNITY_TONTINE_MF_CONTRACT_ATTACH_FAILED");}
  finally{setBusy(false);}
 };
 const transition=async(action:string,reason?:string)=>{
  if(!selectedOnboarding)return;
  setBusy(true);setError(null);
  try{
   await command(onboardingRoot+"/"+encodeURIComponent(selectedOnboarding.id)+"/"+action,reason===undefined?{}:{reason});
   await loadOnboardingDetail(selectedOnboarding.id);await load();
  }catch(cause){setError(cause instanceof Error?cause.message:"COMMUNITY_TONTINE_MF_TRANSITION_FAILED");}
  finally{setBusy(false);}
 };
 const decision=async(action:string)=>{
  const reason=window.prompt("Motif obligatoire pour "+action,"");
  if(reason===null)return;
  if(!reason.trim()){setError("MOTIF_OBLIGATOIRE");return;}
  await transition(action,reason.trim());
 };
 const reviewDocument=async(documentId:string,decisionValue:"VERIFIED"|"REJECTED")=>{
  if(!selectedOnboarding)return;
  const reason=window.prompt(decisionValue==="VERIFIED"?"Motif de validation":"Motif du rejet",decisionValue==="VERIFIED"?"Pièce contrôlée et conforme":"Pièce non conforme");
  if(reason===null)return;
  if(!reason.trim()){setError("MOTIF_OBLIGATOIRE");return;}
  setBusy(true);setError(null);
  try{
   await command(onboardingRoot+"/"+encodeURIComponent(selectedOnboarding.id)+"/documents/"+encodeURIComponent(documentId)+"/review",{decision:decisionValue,reason:reason.trim()});
   await loadOnboardingDetail(selectedOnboarding.id);
  }catch(cause){setError(cause instanceof Error?cause.message:"COMMUNITY_TONTINE_MF_DOCUMENT_REVIEW_FAILED");}
  finally{setBusy(false);}
 };
 const metric=(label:string,value:string|number)=><article className="notice"><small>{label}</small><h2>{value}</h2></article>;
 return <div className="content">
  <div className="heading"><div><small>MICROFINANCE · PARTENARIATS COMMUNAUTAIRES</small><h1>Tontines communautaires indépendantes liées</h1><p>Suivi du portefeuille choisi par les membres, sans transfert de gouvernance à la microfinance.</p></div></div>
  <article className="notice"><b>Périmètre de sécurité</b><p>Le serveur vérifie l'organisation, le groupe, le partenaire et l'acteur authentifié. Une microfinance ne consulte que les membres qui ont sélectionné ses services. Les votes, l'admission et la rotation restent sous l'autorité de la communauté.</p></article>
  <form className="module-grid" onSubmit={event=>{event.preventDefault();void load();}}>
   <label>Identifiant du groupe communautaire<input value={groupId} onChange={event=>setGroupId(event.target.value)} placeholder="UUID du groupe" autoComplete="off"/></label>
   <label>Identifiant de la microfinance<input value={microfinanceId} onChange={event=>setMicrofinanceId(event.target.value)} placeholder="UUID du partenaire" autoComplete="off"/></label>
   <button type="submit" disabled={!api||loading}>{loading?"Chargement sécurisé…":"Charger le portefeuille et les dossiers"}</button>
  </form>
  <div className="module-grid">
   <article className="notice">
    <b>Accepter une invitation d’agent</b>
    <label>Identifiant de l’invitation<input value={acceptInvitationId} onChange={event=>setAcceptInvitationId(event.target.value)} autoComplete="off"/></label>
    <label>Jeton à usage unique<input value={acceptToken} onChange={event=>setAcceptToken(event.target.value)} autoComplete="off"/></label>
    <label>Version du consentement<input value={consentVersion} onChange={event=>setConsentVersion(event.target.value)}/></label>
    <label><input type="checkbox" checked={consentAccepted} onChange={event=>setConsentAccepted(event.target.checked)}/> Je consens à rejoindre ce partenariat, à l’accès limité aux données nécessaires à mon rôle et à l’audit de mes actions. Les votes communautaires et les écritures Ledger restent hors de mon périmètre.</label>
    <button type="button" disabled={!api||busy||!consentAccepted} onClick={()=>void acceptInvitation()}>Accepter et enregistrer mon consentement</button>
   </article>
   {UUID.test(groupId)&&UUID.test(microfinanceId)&&<article className="notice">
    <b>Inviter un agent partenaire</b>
    <label>UUID du sujet invité<input value={inviteActorId} onChange={event=>setInviteActorId(event.target.value)} autoComplete="off"/></label>
    <label>Rôle<select value={inviteRole} onChange={event=>setInviteRole(event.target.value)}>
     <option value="portfolio_manager">Gestionnaire de portefeuille</option>
     <option value="kyc_officer">Agent KYC</option>
     <option value="collection_supervisor">Superviseur de collecte</option>
     <option value="settlement_officer">Agent de règlement</option>
     <option value="settlement_supervisor">Superviseur de règlement</option>
     <option value="reconciliation_officer">Agent de rapprochement</option>
     <option value="risk_officer">Agent risque</option>
    </select></label>
    <label>Expiration de l’invitation<input type="datetime-local" value={inviteExpiry} onChange={event=>setInviteExpiry(event.target.value)}/></label>
    <button type="button" disabled={!api||busy||!UUID.test(inviteActorId.trim())} onClick={()=>void inviteStaff()}>Créer l’invitation</button>
    {oneTimeToken&&<div><p>Invitation : <code>{oneTimeInvitationId}</code></p><p>Jeton affiché une seule fois. Transmets-le uniquement par un canal sécurisé.</p><code>{oneTimeToken}</code><button type="button" onClick={async()=>{try{await navigator.clipboard.writeText(oneTimeToken!);setOneTimeToken(null);}catch{setError("COPIE_PRESSE_PAPIER_REFUSEE");}}}>Copier puis masquer le jeton</button></div>}
    <label>UUID de l’invitation à révoquer<input value={revokeInvitationId} onChange={event=>setRevokeInvitationId(event.target.value)}/></label>
    <button type="button" disabled={!api||busy||!UUID.test(revokeInvitationId.trim())} onClick={()=>void revokeInvitation()}>Révoquer l’invitation</button>
    <label>UUID de l’accès agent à révoquer<input value={revokeAccessId} onChange={event=>setRevokeAccessId(event.target.value)}/></label>
    <button type="button" disabled={!api||busy||!UUID.test(revokeAccessId.trim())} onClick={()=>void revokeAccess()}>Révoquer l’accès agent</button>
   </article>}
  </div>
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
   <div className="section-title"><div><small>CONTRÔLE</small><h2>Rapprochements ouverts</h2></div></div>
   {exceptions.length===0?<article className="notice">Aucun rapprochement ouvert pour ce périmètre.</article>:<div className="module-grid">{exceptions.map((item,index)=><article className="notice" key={String(item.id??index)}><b>{String(item.external_reference??item.id??"Écart")}</b><p>{String(item.state)} · attendu {String(item.expected_minor)} {String(item.currency)} · observé {String(item.observed_minor)} {String(item.currency)}</p></article>)}</div>}
  </>}
  <div className="section-title"><div><small>PARTENARIAT</small><h2>Candidatures et contractualisation</h2><p>{onboarding.length} dossier(s) pour ce partenaire</p></div></div>
  <article className="notice">
   <b>Créer un dossier partenaire</b>
   <div className="module-grid">
    <label>Raison sociale<input value={legalName} onChange={event=>setLegalName(event.target.value)} maxLength={240}/></label>
    <label>Numéro d’enregistrement<input value={registrationNumber} onChange={event=>setRegistrationNumber(event.target.value)} maxLength={120}/></label>
    <label>Pays ISO-3166<input value={countryCode} onChange={event=>setCountryCode(event.target.value.toUpperCase())} maxLength={2}/></label>
    <label>Email (facultatif)<input value={contactEmail} onChange={event=>setContactEmail(event.target.value)}/></label>
    <label>Téléphone (facultatif)<input value={contactPhone} onChange={event=>setContactPhone(event.target.value)}/></label>
   </div>
   <button type="button" disabled={!api||busy||!UUID.test(groupId)||!UUID.test(microfinanceId)||!legalName.trim()||!registrationNumber.trim()||!/^[A-Z]{2}$/.test(countryCode.trim())} onClick={()=>void createDraft()}>{busy?"Traitement…":"Créer le brouillon"}</button>
  </article>
  {onboarding.length===0?<article className="notice">Aucune candidature enregistrée pour ce partenaire.</article>:<div className="module-grid">{onboarding.map(item=><article className="notice" key={item.id}><b>{item.legal_name}</b><p>{item.registration_number} · {item.country_code}</p><span className="state">{item.status}</span><p>Version du dossier : {item.version}</p><button type="button" onClick={()=>void loadOnboardingDetail(item.id)} disabled={detailLoading}>Consulter le dossier</button></article>)}</div>}
  {detailLoading&&<article className="notice">Chargement du dossier…</article>}
  {previewUrl&&<article className="notice">
   <div className="section-title"><b>Aperçu sécurisé du justificatif</b><button type="button" onClick={()=>{URL.revokeObjectURL(previewUrl);setPreviewUrl(null);setPreviewType(null);}}>Fermer l’aperçu</button></div>
   {previewType==="application/pdf"?<iframe title="Justificatif partenaire" src={previewUrl} style={{width:"100%",height:"70vh",border:0}}/>:<img alt="Justificatif partenaire" src={previewUrl} style={{maxWidth:"100%",maxHeight:"70vh",objectFit:"contain"}}/>}
  </article>}
  {selectedOnboarding&&<article className="notice">
   <b>{selectedOnboarding.legal_name} · {selectedOnboarding.status}</b>
   <p>Référence : {selectedOnboarding.registration_number} · Version {selectedOnboarding.version}</p>
   <h3>Justificatifs privés</h3>
   {documents.length===0?<p>Aucun justificatif enregistré.</p>:documents.map(doc=><div key={doc.id} className="module-grid">
    <p>{doc.document_type} · <span className="state">{doc.review_status}</span>{doc.review_reason?" · "+doc.review_reason:""}</p>
    <button type="button" disabled={busy} onClick={()=>void previewDocument(doc.id)}>Visualiser la pièce</button>
    {selectedOnboarding.status==="UNDER_REVIEW"&&doc.review_status==="PENDING"&&!viewedDocumentIds.has(doc.id)&&<small>Ouvrir la pièce avant toute décision.</small>}
    {selectedOnboarding.status==="DRAFT"&&doc.document_type==="CONTRACT_SIGNED"&&!selectedOnboarding.contract_attached&&<button type="button" disabled={busy} onClick={()=>void attachContract(doc.id)}>Lier le contrat signé</button>}
    {selectedOnboarding.status==="UNDER_REVIEW"&&doc.review_status==="PENDING"&&viewedDocumentIds.has(doc.id)&&<div className="module-grid"><button type="button" disabled={busy} onClick={()=>void reviewDocument(doc.id,"VERIFIED")}>Valider</button><button type="button" disabled={busy} onClick={()=>void reviewDocument(doc.id,"REJECTED")}>Rejeter</button></div>}
   </div>)}
   {selectedOnboarding.status==="DRAFT"&&<>
    <label>Type de justificatif<select value={documentType} onChange={event=>setDocumentType(event.target.value)}>{DOCUMENT_TYPES.map(([value,label])=><option value={value} key={value}>{label}</option>)}</select></label>
    <label>Choisir un PDF, JPEG ou PNG (15 Mio maximum)<input type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" disabled={busy} onChange={event=>{const file=event.currentTarget.files?.[0]??null;void uploadDocument(file);event.currentTarget.value="";}}/></label>
    <button type="button" disabled={busy} onClick={()=>void transition("submit")}>Soumettre le dossier</button>
   </>}
   {selectedOnboarding.status==="SUBMITTED"&&<button type="button" disabled={busy} onClick={()=>void transition("start-review")}>Démarrer l’examen communautaire</button>}
   {selectedOnboarding.status==="UNDER_REVIEW"&&<div className="module-grid"><button type="button" disabled={busy} onClick={()=>void decision("approve")}>Approuver</button><button type="button" disabled={busy} onClick={()=>void decision("reject")}>Rejeter</button></div>}
   {selectedOnboarding.status==="APPROVED"&&<button type="button" disabled={busy} onClick={()=>void decision("suspend")}>Suspendre</button>}
   {(selectedOnboarding.status==="APPROVED"||selectedOnboarding.status==="SUSPENDED")&&<button type="button" disabled={busy} onClick={()=>void decision("revoke")}>Révoquer</button>}
   {busy&&<p aria-live="polite">Commande sécurisée en cours…</p>}
  </article>}
  <article className="notice"><b>Opérations financières</b><p>Cette version expose le dossier partenaire, le dépôt privé de justificatifs, le contrat signé et les décisions de revue. KYC opérationnel, collecte, paiement, décaissement et activation TMoney/Flooz restent désactivés jusqu'aux contrats opérateur et aux preuves Financial Core correspondantes.</p></article>
 </div>;
}
