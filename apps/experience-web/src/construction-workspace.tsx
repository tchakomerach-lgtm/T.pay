import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { TPayApi } from "./api.js";
import { ConstructionClientPortal } from "./construction-client-portal.js";

type Project = {
  id: string; code: string; name: string; status: string; currency: string;
  planned_start_date?: string | null; planned_end_date?: string | null; version: number;
};
type Site = { id: string; project_id: string; code: string; name: string; status: string; };
type Task = { id: string; project_id: string; site_id?: string | null; title: string; status: string; priority: string; due_date?: string | null; };
type Metrics = {
  project_count: number; active_project_count: number; site_count: number; active_site_count: number;
  task_count: number; todo_task_count: number; in_progress_task_count: number; blocked_task_count: number;
  done_task_count: number; diary_last_7_days: number;
};
type RealtimeEvent = { id: string; type: string; occurredAt: string; entityId: string; version: number; data: Record<string, unknown>; };
type ApiEnvelope<T> = { ok?: boolean; data?: T; error?: { code?: string }; message?: string; };

async function readData<T>(response: Response): Promise<T> {
  if (!response.ok) throw new Error("CONSTRUCTION_API_HTTP_" + response.status);
  const body = await response.json() as ApiEnvelope<T>;
  if (!body.data) throw new Error("CONSTRUCTION_API_RESPONSE_INVALID");
  return body.data;
}

function count(value: unknown): string {
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString("fr-FR") : "0";
}
function statusLabel(status: string): string {
  const labels: Record<string,string> = {
    draft: "Brouillon", active: "Actif", paused: "En pause", completed: "Terminé", archived: "Archivé",
    todo: "À faire", in_progress: "En cours", blocked: "Bloqué", done: "Terminé", cancelled: "Annulé",
    planned: "Planifié", mobilizing: "Mobilisation", suspended: "Suspendu", closed: "Clôturé"
  };
  return labels[status] ?? status;
}
function eventLabel(type: string): string {
  return type.replace(/^construction\\./, "").replace(/\\./g, " · ").replace(/_/g, " ");
}

export function ConstructionWorkspace({ api }: { api: TPayApi | null }) {
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [sites, setSites] = useState<Site[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [streamState, setStreamState] = useState<"off"|"connecting"|"live"|"reconnecting"|"denied">("off");
  const [events, setEvents] = useState<RealtimeEvent[]>([]);
  const [instruction, setInstruction] = useState("");
  const [commandBusy, setCommandBusy] = useState(false);
  const [commandResult, setCommandResult] = useState<string | null>(null);
  const [clientPortalOpen, setClientPortalOpen] = useState(false);
  const [publishTitle, setPublishTitle] = useState("");
  const [publishSummary, setPublishSummary] = useState("");
  const [publishPercent, setPublishPercent] = useState("0");
  const [publishProjectId, setPublishProjectId] = useState("");
  const [publishing, setPublishing] = useState(false);
  const [publishNotice, setPublishNotice] = useState<string | null>(null);
  const [clientAccessSubjectId, setClientAccessSubjectId] = useState("");
  const [clientAccessReason, setClientAccessReason] = useState("");
  const [clientAccessBusy, setClientAccessBusy] = useState(false);
  const [clientAccessNotice, setClientAccessNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!api) return;
    setLoading(true);
    setError(null);
    try {
      const results = await Promise.allSettled([
        api.request("/v1/construction/dashboard").then(readData<{metrics: Metrics}>),
        api.request("/v1/construction/projects").then(readData<{items: Project[]}>),
        api.request("/v1/construction/sites").then(readData<{items: Site[]}>),
        api.request("/v1/construction/tasks").then(readData<{items: Task[]}>)
      ]);
      const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected")
        .map(result => result.reason instanceof Error ? result.reason.message : "CONSTRUCTION_PERMISSION_OR_DATA_UNAVAILABLE");
      const dashboard = results[0] as PromiseSettledResult<{metrics: Metrics}>;
      const projectData = results[1] as PromiseSettledResult<{items: Project[]}>;
      const siteData = results[2] as PromiseSettledResult<{items: Site[]}>;
      const taskData = results[3] as PromiseSettledResult<{items: Task[]}>;
      setMetrics(dashboard.status === "fulfilled" ? dashboard.value.metrics : null);
      setProjects(projectData.status === "fulfilled" ? projectData.value.items ?? [] : []);
      setSites(siteData.status === "fulfilled" ? siteData.value.items ?? [] : []);
      setTasks(taskData.status === "fulfilled" ? taskData.value.items ?? [] : []);
      setError(failures.length ? "Certaines vues sont indisponibles selon les permissions du rôle : " + failures.join(" · ") : null);
      setUpdatedAt(new Date().toISOString());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "CONSTRUCTION_DATA_UNAVAILABLE");
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!api) { setStreamState("off"); return; }
    const controller = new AbortController();
    setStreamState("connecting");
    void api.stream("/v1/construction/events/stream", message => {
      if (message?.kind === "connected") {
        setStreamState("live");
      } else if (message?.kind === "reconnecting") {
        setStreamState("reconnecting");
      } else if (message?.kind === "event" && message.event) {
        setStreamState("live");
        setEvents(previous => [message.event as RealtimeEvent, ...previous].slice(0, 8));
        void load();
      } else if (message?.kind === "resync_required") {
        setStreamState("reconnecting");
        void load();
      }
    }, controller.signal).catch(cause => {
      if (!controller.signal.aborted) {
        setStreamState("denied");
        setError(cause instanceof Error ? cause.message : "CONSTRUCTION_STREAM_UNAVAILABLE");
      }
    });
    return () => controller.abort();
  }, [api, load]);

  const changeClientAccess = async (action: "grant" | "revoke") => {
    if (!api || clientAccessBusy) return;
    const projectId = publishProjectId || projects[0]?.id;
    const subjectId = clientAccessSubjectId.trim();
    const reason = clientAccessReason.trim();
    if (!projectId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(subjectId) || reason.length < 3) {
      setError("BTP_CLIENT_ACCESS_FORM_INVALID"); return;
    }
    const path = action === "grant"
      ? "/v1/construction/projects/" + encodeURIComponent(projectId) + "/client-access"
      : "/v1/construction/projects/" + encodeURIComponent(projectId) + "/client-access/" + encodeURIComponent(subjectId) + "/revoke";
    setClientAccessBusy(true); setError(null); setClientAccessNotice(null);
    try {
      const response = await api.command(path, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(action === "grant" ? { clientSubjectId: subjectId, reason } : { reason })
      });
      if (!response.ok) {
        let code = "BTP_CLIENT_ACCESS_HTTP_" + response.status;
        try { const body = await response.json() as ApiEnvelope<unknown>; code = body.error?.code ?? body.message ?? code; } catch {}
        throw new Error(code);
      }
      setClientAccessNotice(action === "grant" ? "Accès client accordé." : "Accès client révoqué.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "BTP_CLIENT_ACCESS_CHANGE_FAILED");
    } finally { setClientAccessBusy(false); }
  };

  const publishProgress = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!api || publishing) return;
    const projectId = publishProjectId || projects[0]?.id;
    const percent = Number(publishPercent);
    if (!projectId || !publishTitle.trim() || !publishSummary.trim() || !Number.isFinite(percent) || percent < 0 || percent > 100) {
      setError("BTP_CLIENT_PROGRESS_FORM_INVALID"); return;
    }
    setPublishing(true); setError(null); setPublishNotice(null);
    try {
      const response = await api.command("/v1/construction/projects/" + encodeURIComponent(projectId) + "/client-progress", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: publishTitle.trim(), summary: publishSummary.trim(), progressPercent: percent })
      });
      if (!response.ok) {
        let code = "BTP_CLIENT_PROGRESS_HTTP_" + response.status;
        try { const body = await response.json() as ApiEnvelope<unknown>; code = body.error?.code ?? body.message ?? code; } catch {}
        throw new Error(code);
      }
      setPublishTitle(""); setPublishSummary("");
      setPublishNotice("L'étape a été publiée dans le portail client.");
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "BTP_CLIENT_PROGRESS_PUBLISH_FAILED");
    } finally { setPublishing(false); }
  };

  const submitCommand = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!api || !instruction.trim() || commandBusy) return;
    setCommandBusy(true);
    setError(null);
    setCommandResult(null);
    try {
      const response = await api.command("/v1/construction/commands", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ instruction: instruction.trim() })
      });
      if (!response.ok) {
        let code = "CONSTRUCTION_COMMAND_HTTP_" + response.status;
        try {
          const body = await response.json() as ApiEnvelope<unknown>;
          code = body.error?.code ?? body.message ?? code;
        } catch {}
        throw new Error(code);
      }
      const body = await response.json() as ApiEnvelope<Record<string, unknown>>;
      setCommandResult(String(body.data?.status ?? "Commande reçue; consulter le journal de gouvernance."));
      setInstruction("");
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "CONSTRUCTION_COMMAND_FAILED");
    } finally {
      setCommandBusy(false);
    }
  };


  if (clientPortalOpen) return <ConstructionClientPortal api={api} onBack={() => setClientPortalOpen(false)} />;

  return <div className="content construction-workspace">
    <section className="construction-hero">
      <div>
        <small>CONSTRUCTION OS · PILOTAGE BTP</small>
        <h1>Vos chantiers.<br/><em>Maîtrisés en temps réel.</em></h1>
        <p>Portefeuille projets, exécution terrain et commandes IA gouvernées dans l'espace de votre organisation.</p>
      </div>
      <div className="construction-hero-mark" aria-hidden="true"><span>BTP</span><i>OS</i></div>
    </section>

    {!api && <div className="construction-alert" role="status"><b>Session sécurisée requise</b><p>Connectez-vous à une organisation Construction disposant des permissions BTP. Aucune donnée fictive n'est affichée.</p></div>}
    {error && <div className="construction-alert error" role="alert"><b>Opération interrompue</b><p>{error}</p><button type="button" onClick={() => void load()}>Réessayer</button></div>}

    <div className="construction-toolbar">
      <div><small>TABLEAU DE BORD ORGANISATIONNEL</small><h2>Vue d'ensemble</h2></div>
      <div className="construction-toolbar-actions"><button type="button" onClick={() => setClientPortalOpen(true)}>Espace client ↗</button>
        <span className={"construction-live "+(streamState==="live"?"online":"")}>{streamState==="live"?"Flux en direct":streamState==="connecting"?"Connexion au flux…":streamState==="denied"?"Flux indisponible":streamState==="reconnecting"?"Reprise du flux":"Flux désactivé"}</span>
        {updatedAt && <span className="construction-updated">Mis à jour {new Date(updatedAt).toLocaleTimeString("fr-FR")}</span>}
        <button type="button" disabled={!api||loading} onClick={() => void load()}>↻ Actualiser</button>
      </div>
    </div>

    <section className="construction-metrics" aria-busy={loading}>
      <article><span>Projets</span><strong>{loading?"…":metrics?count(metrics.project_count):"—"}</strong><small>{metrics?count(metrics.active_project_count)+" actifs":"Données non chargées"}</small></article>
      <article><span>Chantiers</span><strong>{loading?"…":metrics?count(metrics.site_count):"—"}</strong><small>{metrics?count(metrics.active_site_count)+" actifs":"Données non chargées"}</small></article>
      <article><span>Tâches en cours</span><strong>{loading?"…":metrics?count(metrics.in_progress_task_count):"—"}</strong><small>{metrics?count(metrics.blocked_task_count)+" bloquées":"Données non chargées"}</small></article>
      <article><span>Journaux · 7 jours</span><strong>{loading?"…":metrics?count(metrics.diary_last_7_days):"—"}</strong><small>Écritures confirmées</small></article>
    </section>

    <section className="construction-main-grid">
      <article className="construction-panel construction-ai-panel">
        <div className="construction-panel-heading"><div><small>ASSISTANT MÉTIER</small><h2>Décrire une action en français</h2></div><span>IA gouvernée</span></div>
        <p>L'IA prépare une commande structurée. Les permissions, les champs autorisés, les versions et les approbations restent contrôlés côté serveur.</p>
        <form onSubmit={submitCommand}>
          <label htmlFor="construction-instruction">Instruction</label>
          <textarea id="construction-instruction" rows={3} maxLength={4000} value={instruction} onChange={e=>setInstruction(e.target.value)} placeholder="Ex. Crée le projet BTP-2026 « Réhabilitation du bâtiment A » avec une date de démarrage au 15 janvier 2027." disabled={!api||commandBusy}/>
          <div className="construction-ai-actions"><small>Ne saisissez aucune donnée sensible non nécessaire.</small><button type="submit" disabled={!api||commandBusy||!instruction.trim()}>{commandBusy?"Traitement…":"Préparer la commande →"}</button></div>
        </form>
        {commandResult&&<div className="construction-result" role="status">{commandResult}</div>}
      </article>
      <article className="construction-panel">
        <div className="construction-panel-heading"><div><small>RISQUES OPÉRATIONNELS</small><h2>À surveiller</h2></div></div>
        <div className="construction-risk-row"><span className="risk-dot warning"/><div><b>{metrics ? count(metrics.blocked_task_count)+" tâche(s) bloquée(s)" : "Indicateur non autorisé"}</b><small>Suivi et résolution par le responsable</small></div></div>
        <div className="construction-risk-row"><span className="risk-dot neutral"/><div><b>{metrics ? count(metrics.in_progress_task_count)+" tâche(s) en cours" : "Indicateur non autorisé"}</b><small>Avancement confirmé par les services métier</small></div></div>
        <div className="construction-risk-row"><span className="risk-dot good"/><div><b>{metrics ? count(metrics.project_count)+" projet(s) enregistré(s)" : "Indicateur non autorisé"}</b><small>Portefeuille de l'organisation active</small></div></div>
      </article>
    </section>

    <section className="construction-panel construction-client-access-panel">
      <div className="construction-panel-heading"><div><small>IDENTITÉ · AUTORISATIONS</small><h2>Gérer l'accès client</h2></div><span>Accès nominatif</span></div>
      <p>Le client doit déjà disposer d'une identité T.Pay active dans cette organisation et des permissions client minimales. L'accès est limité au projet sélectionné et toute révocation est auditée.</p>
      {clientAccessNotice && <div className="construction-result" role="status">{clientAccessNotice}</div>}
      <label htmlFor="btp-client-subject">Identifiant du sujet client (UUID Identity Core)</label>
      <input id="btp-client-subject" value={clientAccessSubjectId} onChange={e=>setClientAccessSubjectId(e.target.value)} maxLength={36} placeholder="xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx"/>
      <label htmlFor="btp-client-access-reason">Motif de l'opération</label>
      <input id="btp-client-access-reason" value={clientAccessReason} onChange={e=>setClientAccessReason(e.target.value)} maxLength={1000} placeholder="Ex. Attribution du contrat client signé"/>
      <div className="construction-client-access-actions">
        <button type="button" disabled={!api||clientAccessBusy||!projects.length} onClick={()=>void changeClientAccess("grant")}>Accorder l'accès</button>
        <button type="button" className="secondary" disabled={!api||clientAccessBusy||!projects.length} onClick={()=>void changeClientAccess("revoke")}>Révoquer l'accès</button>
      </div>
    </section>

    <section className="construction-panel construction-publish-panel">
      <div className="construction-panel-heading"><div><small>ESPACE CLIENT · PUBLICATION VALIDÉE</small><h2>Publier un avancement</h2></div><span>Visible par les clients attribués</span></div>
      <p>Seules les étapes publiées ici apparaissent dans le portail client. Les pourcentages publiés sont des informations validées par l'organisation, pas une estimation automatique.</p>
      {publishNotice && <div className="construction-result" role="status">{publishNotice}</div>}
      <form onSubmit={publishProgress}>
        <label htmlFor="btp-client-project">Projet</label>
        <select id="btp-client-project" value={publishProjectId || projects[0]?.id || ""} onChange={e=>setPublishProjectId(e.target.value)} required>
          {projects.map(project=><option key={project.id} value={project.id}>{project.code} · {project.name}</option>)}
        </select>
        <label htmlFor="btp-client-progress-title">Étape / jalon</label>
        <input id="btp-client-progress-title" maxLength={180} value={publishTitle} onChange={e=>setPublishTitle(e.target.value)} required placeholder="Ex. Fondations terminées"/>
        <label htmlFor="btp-client-progress-percent">Avancement global publié (%)</label>
        <input id="btp-client-progress-percent" type="number" min="0" max="100" step="0.01" value={publishPercent} onChange={e=>setPublishPercent(e.target.value)} required/>
        <label htmlFor="btp-client-progress-summary">Compte rendu visible par le client</label>
        <textarea id="btp-client-progress-summary" rows={3} maxLength={4000} value={publishSummary} onChange={e=>setPublishSummary(e.target.value)} required placeholder="Décrire les travaux contrôlés et les prochaines étapes."/>
        <button type="submit" disabled={!api||publishing||projects.length===0||!publishTitle.trim()||!publishSummary.trim()}>{publishing?"Publication…":"Publier au client"}</button>
      </form>
    </section>

    <section className="construction-panel">
      <div className="construction-panel-heading"><div><small>PORTEFEUILLE</small><h2>Projets récents</h2></div><span>{projects.length} projet(s)</span></div>
      <div className="construction-table-wrap"><table className="construction-table"><thead><tr><th>Code</th><th>Projet</th><th>État</th><th>Devise</th><th>Version</th></tr></thead><tbody>
        {projects.map(project=><tr key={project.id}><td><b>{project.code}</b></td><td>{project.name}</td><td><span className={"construction-status "+project.status}>{statusLabel(project.status)}</span></td><td>{project.currency}</td><td>v{project.version}</td></tr>)}
        {!loading&&projects.length===0&&<tr><td colSpan={5} className="construction-empty">Aucun projet visible avec les permissions actuelles.</td></tr>}
      </tbody></table></div>
    </section>

    <section className="construction-panel">
      <div className="construction-panel-heading"><div><small>TERRAIN</small><h2>Chantiers</h2></div><span>{sites.length} visible(s)</span></div>
      {sites.slice(0,8).map(site=><div className="construction-list-row" key={site.id}><div><b>{site.name}</b><small>{site.code} · {site.project_id}</small></div><span className={"construction-status "+site.status}>{statusLabel(site.status)}</span></div>)}
      {!loading&&sites.length===0&&<p className="construction-empty">Aucun chantier visible avec les permissions actuelles.</p>}
    </section>
    <section className="construction-secondary-grid">
      <article className="construction-panel"><div className="construction-panel-heading"><div><small>EXÉCUTION</small><h2>Tâches récentes</h2></div><span>{tasks.length}</span></div>
        {tasks.slice(0,6).map(task=><div className="construction-list-row" key={task.id}><div><b>{task.title}</b><small>{task.priority} · {task.due_date??"Sans échéance"}</small></div><span className={"construction-status "+task.status}>{statusLabel(task.status)}</span></div>)}
        {!loading&&tasks.length===0&&<p className="construction-empty">Aucune tâche visible avec les permissions actuelles.</p>}
      </article>
      <article className="construction-panel"><div className="construction-panel-heading"><div><small>ÉVÉNEMENTS MÉTIER</small><h2>Activité en direct</h2></div><span>{events.length} récent(s)</span></div>
        {events.map(item=><div className="construction-list-row" key={item.id}><div><b>{eventLabel(item.type)}</b><small>{new Date(item.occurredAt).toLocaleString("fr-FR")} · v{item.version}</small></div><span className="construction-event-dot"/></div>)}
        {events.length===0&&<p className="construction-empty">Les événements confirmés apparaîtront ici lorsque le flux sera actif.</p>}
      </article>
    </section>
    <p className="construction-footnote">Les listes sont limitées à l'organisation authentifiée. Les événements SSE sont des notifications; les données détaillées sont toujours relues par les API autorisées.</p>
  </div>;
}
