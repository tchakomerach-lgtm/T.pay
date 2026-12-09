import type { OrganizationType } from "../../domain/src/types.js";

export type CapabilityImplementationState = "implemented" | "contract_only" | "planned" | "restricted" | "disabled";
export type CapabilityProvisioning = "auto_when_implemented" | "opt_in" | "approval_required" | "never_by_default";
export type CapabilityDataClass = "organization_internal" | "commercial" | "personal" | "health_sensitive" | "financial";

export interface OrganizationCapabilityDefinition {
  readonly id: string;
  readonly label: string;
  readonly scope: "shared" | "pharmacy" | "hospital";
  readonly eligibleOrganizationTypes: readonly OrganizationType[] | "all";
  readonly implementationState: CapabilityImplementationState;
  readonly provisioning: CapabilityProvisioning;
  readonly dataClass: CapabilityDataClass;
  readonly requiredPermissions: readonly string[];
  readonly requiresRegulatoryApproval: boolean;
  readonly description: string;
}

/**
 * Declarative capability registry. It describes what an organization may be
 * provisioned with; it is NOT an authorization engine and never grants access.
 *
 * Keep implementationState honest: the repository currently has shared
 * foundations, but CRM and internal social runtime packages are not yet present.
 */
export const ORGANIZATION_CAPABILITY_CATALOG = [
  { id: "org.crm", label: "CRM", scope: "shared", eligibleOrganizationTypes: "all", implementationState: "contract_only", provisioning: "auto_when_implemented", dataClass: "commercial", requiredPermissions: ["crm.read", "crm.manage"], requiresRegulatoryApproval: false, description: "Contacts, relationships, leads, service requests and complaints; never a clinical record." },
  { id: "org.internal_social", label: "Réseau social interne", scope: "shared", eligibleOrganizationTypes: "all", implementationState: "contract_only", provisioning: "auto_when_implemented", dataClass: "organization_internal", requiredPermissions: ["social.read", "social.publish", "social.moderate"], requiresRegulatoryApproval: false, description: "Private organization feed, groups, announcements and moderated collaboration." },
  { id: "org.messaging", label: "Messagerie professionnelle", scope: "shared", eligibleOrganizationTypes: "all", implementationState: "contract_only", provisioning: "auto_when_implemented", dataClass: "organization_internal", requiredPermissions: ["messaging.read", "messaging.send"], requiresRegulatoryApproval: false, description: "Direct messages, teams and controlled external communications." },
  { id: "org.people", label: "Personnel et équipes", scope: "shared", eligibleOrganizationTypes: "all", implementationState: "contract_only", provisioning: "auto_when_implemented", dataClass: "personal", requiredPermissions: ["people.read", "people.manage"], requiresRegulatoryApproval: false, description: "Membership, teams, skills, onboarding and offboarding." },
  { id: "org.hr_internal", label: "RH interne", scope: "shared", eligibleOrganizationTypes: "all", implementationState: "contract_only", provisioning: "opt_in", dataClass: "personal", requiredPermissions: ["hr.read", "hr.manage"], requiresRegulatoryApproval: false, description: "Dossiers du personnel, postes, compétences, formation et workflows RH avec compartiments privés." },
  { id: "org.social_bridge", label: "Passerelle social organisationnel ↔ social général", scope: "shared", eligibleOrganizationTypes: "all", implementationState: "contract_only", provisioning: "opt_in", dataClass: "organization_internal", requiredPermissions: ["social.publish.organization", "social.publish.global"], requiresRegulatoryApproval: false, description: "Syndication explicite de contenus autorisés entre le fil interne et le réseau général." },
  { id: "org.opportunities", label: "Opportunités professionnelles", scope: "shared", eligibleOrganizationTypes: "all", implementationState: "contract_only", provisioning: "opt_in", dataClass: "commercial", requiredPermissions: ["opportunity.read", "opportunity.publish", "opportunity.apply"], requiresRegulatoryApproval: false, description: "Emplois, stages, missions et services publiés par l'organisation vers Opportunité T.Pay." },
  { id: "org.professional_profile", label: "Profil professionnel et compétences", scope: "shared", eligibleOrganizationTypes: "all", implementationState: "contract_only", provisioning: "opt_in", dataClass: "personal", requiredPermissions: ["professional_profile.read", "professional_profile.manage"], requiresRegulatoryApproval: false, description: "Projection volontaire des compétences et réalisations vers le profil professionnel global." },
  { id: "org.documents", label: "Documents", scope: "shared", eligibleOrganizationTypes: "all", implementationState: "contract_only", provisioning: "auto_when_implemented", dataClass: "organization_internal", requiredPermissions: ["documents.read", "documents.manage"], requiresRegulatoryApproval: false, description: "Versioned documents, templates, retention and controlled sharing." },
  { id: "org.calendar", label: "Calendrier et réunions", scope: "shared", eligibleOrganizationTypes: "all", implementationState: "contract_only", provisioning: "auto_when_implemented", dataClass: "organization_internal", requiredPermissions: ["calendar.read", "calendar.manage"], requiresRegulatoryApproval: false, description: "Personal, team, organization, resource and on-call calendars." },
  { id: "org.workflows", label: "Projets, tâches et workflows", scope: "shared", eligibleOrganizationTypes: "all", implementationState: "contract_only", provisioning: "auto_when_implemented", dataClass: "organization_internal", requiredPermissions: ["workflow.read", "workflow.manage"], requiresRegulatoryApproval: false, description: "Auditable tasks, approvals, projects and operational workflows." },
  { id: "org.notifications", label: "Notifications", scope: "shared", eligibleOrganizationTypes: "all", implementationState: "contract_only", provisioning: "auto_when_implemented", dataClass: "personal", requiredPermissions: ["notifications.read", "notifications.manage"], requiresRegulatoryApproval: false, description: "In-app, push, email and contracted SMS delivery with privacy filtering." },
  { id: "org.analytics", label: "Tableaux de bord et analytics", scope: "shared", eligibleOrganizationTypes: "all", implementationState: "contract_only", provisioning: "opt_in", dataClass: "organization_internal", requiredPermissions: ["analytics.read"], requiresRegulatoryApproval: false, description: "Operational reporting with data minimization and authorized aggregates." },
  { id: "org.ai_assistant", label: "Assistant IA spécialisé", scope: "shared", eligibleOrganizationTypes: "all", implementationState: "contract_only", provisioning: "opt_in", dataClass: "organization_internal", requiredPermissions: ["ai.use"], requiresRegulatoryApproval: false, description: "Scoped assistance; tools and data access remain server-authorized." },
  { id: "org.partners", label: "Fournisseurs et partenaires", scope: "shared", eligibleOrganizationTypes: "all", implementationState: "contract_only", provisioning: "auto_when_implemented", dataClass: "commercial", requiredPermissions: ["partners.read", "partners.manage"], requiresRegulatoryApproval: false, description: "Supplier, insurer, institutional and service-provider relationships." },
  { id: "org.billing", label: "Abonnements et facturation", scope: "shared", eligibleOrganizationTypes: "all", implementationState: "contract_only", provisioning: "auto_when_implemented", dataClass: "financial", requiredPermissions: ["billing.read", "billing.manage"], requiresRegulatoryApproval: false, description: "SaaS subscriptions and invoices, with postings delegated to Financial Core." },
  { id: "org.integrations", label: "API et intégrations", scope: "shared", eligibleOrganizationTypes: "all", implementationState: "contract_only", provisioning: "opt_in", dataClass: "organization_internal", requiredPermissions: ["integrations.read", "integrations.manage"], requiresRegulatoryApproval: false, description: "Versioned APIs, webhooks and provider adapters." },
  { id: "org.support", label: "Support, réclamations et qualité", scope: "shared", eligibleOrganizationTypes: "all", implementationState: "contract_only", provisioning: "auto_when_implemented", dataClass: "personal", requiredPermissions: ["support.read", "support.manage"], requiresRegulatoryApproval: false, description: "Service requests, complaints, incident and satisfaction workflows." },
  { id: "org.branding", label: "Identité et marque", scope: "shared", eligibleOrganizationTypes: "all", implementationState: "contract_only", provisioning: "auto_when_implemented", dataClass: "organization_internal", requiredPermissions: ["org.branding.read", "org.branding.manage"], requiresRegulatoryApproval: false, description: "Organization-owned identity resolved through the shared branding registry." },

  { id: "btp.dashboard", label: "Tableau de bord Construction", scope: "shared", eligibleOrganizationTypes: ["construction_company"], implementationState: "contract_only", provisioning: "approval_required", dataClass: "organization_internal", requiredPermissions: ["btp.dashboard.read"], requiresRegulatoryApproval: false, description: "Indicateurs agrégés des projets, chantiers, tâches et journaux; autorisation dédiée distincte des lectures détaillées." },
  { id: "btp.realtime", label: "Flux temps réel et événements métier", scope: "shared", eligibleOrganizationTypes: ["construction_company"], implementationState: "contract_only", provisioning: "approval_required", dataClass: "organization_internal", requiredPermissions: ["btp.realtime.read"], requiresRegulatoryApproval: false, description: "Outbox transactionnelle, diffusion SSE authentifiée, reprise par curseur et isolation par organisation; clients terrain à intégrer." },
  { id: "btp.projects", label: "Projets et portefeuille", scope: "shared", eligibleOrganizationTypes: ["construction_company"], implementationState: "planned", provisioning: "approval_required", dataClass: "commercial", requiredPermissions: ["btp.project.read", "btp.project.manage"], requiresRegulatoryApproval: false, description: "Portefeuille de marchés, projets, lots et jalons." },
  { id: "btp.sites", label: "Chantiers et journaux terrain", scope: "shared", eligibleOrganizationTypes: ["construction_company"], implementationState: "planned", provisioning: "approval_required", dataClass: "organization_internal", requiredPermissions: ["btp.site.read", "btp.site.manage"], requiresRegulatoryApproval: false, description: "Sites, journaux, photos, observations et avancement terrain." },
  { id: "btp.tenders", label: "Appels d'offres et marchés", scope: "shared", eligibleOrganizationTypes: ["construction_company"], implementationState: "planned", provisioning: "approval_required", dataClass: "commercial", requiredPermissions: ["btp.tender.read", "btp.tender.manage"], requiresRegulatoryApproval: false, description: "Veille, dossiers, soumissions, attribution et contractualisation." },
  { id: "btp.estimates", label: "Études, métrés et devis", scope: "shared", eligibleOrganizationTypes: ["construction_company"], implementationState: "planned", provisioning: "approval_required", dataClass: "commercial", requiredPermissions: ["btp.estimate.read", "btp.estimate.manage"], requiresRegulatoryApproval: false, description: "DQE, BPU, métrés, sous-détails de prix et variantes." },
  { id: "btp.contracts", label: "Contrats et avenants", scope: "shared", eligibleOrganizationTypes: ["construction_company"], implementationState: "planned", provisioning: "approval_required", dataClass: "commercial", requiredPermissions: ["btp.contract.read", "btp.contract.manage"], requiresRegulatoryApproval: false, description: "Contrats versionnés, avenants, ordres de service et obligations." },
  { id: "btp.schedule", label: "Planning et avancement", scope: "shared", eligibleOrganizationTypes: ["construction_company"], implementationState: "planned", provisioning: "approval_required", dataClass: "organization_internal", requiredPermissions: ["btp.schedule.read", "btp.schedule.manage"], requiresRegulatoryApproval: false, description: "WBS, dépendances, chemin critique, baseline et suivi d'avancement." },
  { id: "btp.cost_control", label: "Budgets et contrôle des coûts", scope: "shared", eligibleOrganizationTypes: ["construction_company"], implementationState: "planned", provisioning: "approval_required", dataClass: "financial", requiredPermissions: ["btp.cost.read", "btp.cost.manage"], requiresRegulatoryApproval: false, description: "Budgets, engagements, coûts réels, EAC/ETC et écarts; Ledger hors domaine." },
  { id: "btp.procurement", label: "Achats et fournisseurs", scope: "shared", eligibleOrganizationTypes: ["construction_company"], implementationState: "planned", provisioning: "approval_required", dataClass: "commercial", requiredPermissions: ["btp.purchase.read", "btp.purchase.manage", "btp.purchase.approve"], requiresRegulatoryApproval: false, description: "Demandes, consultations, commandes et réception fournisseur." },
  { id: "btp.inventory", label: "Stocks et dépôts chantier", scope: "shared", eligibleOrganizationTypes: ["construction_company"], implementationState: "planned", provisioning: "approval_required", dataClass: "commercial", requiredPermissions: ["btp.inventory.read", "btp.inventory.move"], requiresRegulatoryApproval: false, description: "Stocks multi-dépôts, mouvements, transferts, inventaires et traçabilité." },
  { id: "btp.equipment", label: "Engins, véhicules et maintenance", scope: "shared", eligibleOrganizationTypes: ["construction_company"], implementationState: "planned", provisioning: "approval_required", dataClass: "organization_internal", requiredPermissions: ["btp.equipment.read", "btp.equipment.assign", "btp.equipment.maintain"], requiresRegulatoryApproval: false, description: "Parc matériel, affectations, disponibilité, carburant et maintenance." },
  { id: "btp.workforce", label: "Équipes, pointage et sous-traitants", scope: "shared", eligibleOrganizationTypes: ["construction_company"], implementationState: "planned", provisioning: "approval_required", dataClass: "personal", requiredPermissions: ["btp.workforce.read", "btp.workforce.manage"], requiresRegulatoryApproval: false, description: "Affectations chantier, habilitations, pointage et sous-traitance." },
  { id: "btp.quality", label: "Qualité, essais et non-conformités", scope: "shared", eligibleOrganizationTypes: ["construction_company"], implementationState: "planned", provisioning: "approval_required", dataClass: "organization_internal", requiredPermissions: ["btp.quality.inspect", "btp.quality.manage"], requiresRegulatoryApproval: false, description: "Inspections, essais, réserves et actions correctives." },
  { id: "btp.safety", label: "HSE et sécurité chantier", scope: "shared", eligibleOrganizationTypes: ["construction_company"], implementationState: "planned", provisioning: "approval_required", dataClass: "personal", requiredPermissions: ["btp.safety.report", "btp.safety.manage"], requiresRegulatoryApproval: false, description: "Accueil sécurité, EPI, permis, incidents et presque-accidents." },
  { id: "btp.measurements", label: "Attachements et situations de travaux", scope: "shared", eligibleOrganizationTypes: ["construction_company"], implementationState: "planned", provisioning: "approval_required", dataClass: "financial", requiredPermissions: ["btp.measurement.prepare", "btp.measurement.approve"], requiresRegulatoryApproval: false, description: "Métrés contradictoires, attachements, décomptes et situations." },
  { id: "btp.billing", label: "Facturation et recouvrement", scope: "shared", eligibleOrganizationTypes: ["construction_company"], implementationState: "contract_only", provisioning: "approval_required", dataClass: "financial", requiredPermissions: ["btp.invoice.read", "btp.invoice.prepare", "btp.invoice.approve"], requiresRegulatoryApproval: false, description: "API de brouillons, lignes, émission et consultation client en cours; le paiement T.Pay Profile, le settlement et les avoirs restent bloqués jusqu’à intégration Financial Core vérifiée." },
  { id: "btp.documents", label: "GED et plans techniques", scope: "shared", eligibleOrganizationTypes: ["construction_company"], implementationState: "planned", provisioning: "approval_required", dataClass: "organization_internal", requiredPermissions: ["btp.documents.read", "btp.documents.manage", "btp.documents.share"], requiresRegulatoryApproval: false, description: "Plans, pièces contractuelles, PV, photos, versions et partage scoped." },
  { id: "btp.private_media", label: "Médias privés et publication client", scope: "shared", eligibleOrganizationTypes: ["construction_company"], implementationState: "contract_only", provisioning: "approval_required", dataClass: "personal", requiredPermissions: ["btp.media.upload.create", "btp.client.media.publish", "btp.client.portal.read"], requiresRegulatoryApproval: false, description: "Transfert privé, vérification des octets, antivirus, quarantaine, publication contrôlée et lecture client réautorisée à chaque requête." },
  { id: "btp.client_portal", label: "Portail client et partenaires", scope: "shared", eligibleOrganizationTypes: ["construction_company"], implementationState: "planned", provisioning: "approval_required", dataClass: "personal", requiredPermissions: ["btp.client.portal.read", "btp.client.request.create", "btp.client.access.manage", "btp.client.progress.publish"], requiresRegulatoryApproval: false, description: "Portail client, maître d'œuvre, bureau de contrôle et partenaires limités." },
  { id: "btp.analytics", label: "Pilotage et tableaux de bord", scope: "shared", eligibleOrganizationTypes: ["construction_company"], implementationState: "planned", provisioning: "approval_required", dataClass: "organization_internal", requiredPermissions: ["btp.analytics.read"], requiresRegulatoryApproval: false, description: "Indicateurs consolidés, alertes et analyses traçables." },
  { id: "btp.ai_assistant", label: "Agents IA BTP spécialisés", scope: "shared", eligibleOrganizationTypes: ["construction_company"], implementationState: "planned", provisioning: "approval_required", dataClass: "organization_internal", requiredPermissions: ["btp.ai.use", "btp.ai.command.approve"], requiresRegulatoryApproval: false, description: "Assistance études, planning, coûts, achats, HSE, qualité et reporting via AI Core." },
  { id: "btp.offline_field", label: "Mode terrain et synchronisation", scope: "shared", eligibleOrganizationTypes: ["construction_company"], implementationState: "planned", provisioning: "approval_required", dataClass: "personal", requiredPermissions: ["btp.field.sync", "btp.field.manage"], requiresRegulatoryApproval: false, description: "Brouillons offline signés, séquencés, réconciliés côté serveur." },

  { id: "pharmacy.catalog", label: "Catalogue pharmaceutique", scope: "pharmacy", eligibleOrganizationTypes: ["pharmacy"], implementationState: "planned", provisioning: "approval_required", dataClass: "commercial", requiredPermissions: ["pharmacy.catalog.read", "pharmacy.catalog.manage"], requiresRegulatoryApproval: true, description: "Catalog, product classification, pack sizes and jurisdictional sale restrictions." },
  { id: "pharmacy.inventory", label: "Stocks, lots et péremptions", scope: "pharmacy", eligibleOrganizationTypes: ["pharmacy"], implementationState: "planned", provisioning: "approval_required", dataClass: "commercial", requiredPermissions: ["pharmacy.inventory.read", "pharmacy.inventory.manage"], requiresRegulatoryApproval: true, description: "Lot-level inventory, FEFO, quarantine, recall and branch transfers." },
  { id: "pharmacy.prescription_review", label: "Vérification d'ordonnances et dispensation", scope: "pharmacy", eligibleOrganizationTypes: ["pharmacy"], implementationState: "planned", provisioning: "approval_required", dataClass: "health_sensitive", requiredPermissions: ["pharmacy.prescription.review", "pharmacy.dispense"], requiresRegulatoryApproval: true, description: "Professional review and controlled dispensing; AI cannot approve." },
  { id: "pharmacy.orders", label: "Commandes et réservations", scope: "pharmacy", eligibleOrganizationTypes: ["pharmacy"], implementationState: "planned", provisioning: "approval_required", dataClass: "commercial", requiredPermissions: ["pharmacy.orders.read", "pharmacy.orders.manage"], requiresRegulatoryApproval: true, description: "Customer orders, reservations, sub-orders and server-owned state transitions." },
  { id: "pharmacy.delivery", label: "Livraison pharmaceutique", scope: "pharmacy", eligibleOrganizationTypes: ["pharmacy"], implementationState: "planned", provisioning: "approval_required", dataClass: "personal", requiredPermissions: ["pharmacy.delivery.manage"], requiresRegulatoryApproval: true, description: "Mission-scoped courier access, proof of handoff and controlled transport." },
  { id: "pharmacy.duty", label: "Pharmacies de garde", scope: "pharmacy", eligibleOrganizationTypes: ["pharmacy"], implementationState: "planned", provisioning: "approval_required", dataClass: "organization_internal", requiredPermissions: ["pharmacy.duty.manage", "pharmacy.duty.publish"], requiresRegulatoryApproval: true, description: "Duty schedule with provenance, verification and validity window." },
  { id: "pharmacy.recall", label: "Rappels et incidents qualité", scope: "pharmacy", eligibleOrganizationTypes: ["pharmacy"], implementationState: "planned", provisioning: "approval_required", dataClass: "health_sensitive", requiredPermissions: ["pharmacy.recall.manage"], requiresRegulatoryApproval: true, description: "Lot recall, quarantine, incident evidence and regulator reporting workflow." },

  { id: "hospital.patient_portal", label: "Portail patient", scope: "hospital", eligibleOrganizationTypes: ["hospital", "clinic"], implementationState: "planned", provisioning: "approval_required", dataClass: "health_sensitive", requiredPermissions: ["patient.portal.manage"], requiresRegulatoryApproval: true, description: "Patient access to published records, appointments and consent controls." },
  { id: "hospital.appointments", label: "Rendez-vous et agenda médical", scope: "hospital", eligibleOrganizationTypes: ["hospital", "clinic"], implementationState: "planned", provisioning: "approval_required", dataClass: "health_sensitive", requiredPermissions: ["hospital.appointments.read", "hospital.appointments.manage"], requiresRegulatoryApproval: true, description: "Professional calendars, slot reservations and appointment lifecycle." },
  { id: "hospital.telehealth", label: "Téléconsultation", scope: "hospital", eligibleOrganizationTypes: ["hospital", "clinic"], implementationState: "planned", provisioning: "approval_required", dataClass: "health_sensitive", requiredPermissions: ["hospital.telehealth.manage"], requiresRegulatoryApproval: true, description: "Secure remote consultation with professional identity and consent." },
  { id: "hospital.admissions", label: "Admissions et hospitalisations", scope: "hospital", eligibleOrganizationTypes: ["hospital", "clinic"], implementationState: "planned", provisioning: "approval_required", dataClass: "health_sensitive", requiredPermissions: ["hospital.admissions.read", "hospital.admissions.manage"], requiresRegulatoryApproval: true, description: "Patient admission, transfers, stays and discharge." },
  { id: "hospital.beds", label: "Lits et capacités", scope: "hospital", eligibleOrganizationTypes: ["hospital", "clinic"], implementationState: "planned", provisioning: "approval_required", dataClass: "health_sensitive", requiredPermissions: ["hospital.beds.read", "hospital.beds.manage"], requiresRegulatoryApproval: true, description: "Transactional bed assignment and service capacity snapshots." },
  { id: "hospital.laboratory", label: "Laboratoire", scope: "hospital", eligibleOrganizationTypes: ["hospital", "clinic"], implementationState: "planned", provisioning: "approval_required", dataClass: "health_sensitive", requiredPermissions: ["hospital.lab.read", "hospital.lab.validate"], requiresRegulatoryApproval: true, description: "Sample chain, result validation and controlled publication." },
  { id: "hospital.imaging", label: "Imagerie médicale", scope: "hospital", eligibleOrganizationTypes: ["hospital", "clinic"], implementationState: "planned", provisioning: "approval_required", dataClass: "health_sensitive", requiredPermissions: ["hospital.imaging.read", "hospital.imaging.validate"], requiresRegulatoryApproval: true, description: "Imaging workflow and authorized DICOM interoperability." },
  { id: "hospital.inpatient_pharmacy", label: "Pharmacie hospitalière", scope: "hospital", eligibleOrganizationTypes: ["hospital", "clinic"], implementationState: "planned", provisioning: "approval_required", dataClass: "health_sensitive", requiredPermissions: ["hospital.pharmacy.read", "hospital.pharmacy.dispense"], requiresRegulatoryApproval: true, description: "Internal hospital stock and dispensing; not an independent commercial pharmacy." },
  { id: "hospital.duty", label: "Services hospitaliers de garde", scope: "hospital", eligibleOrganizationTypes: ["hospital", "clinic"], implementationState: "planned", provisioning: "approval_required", dataClass: "organization_internal", requiredPermissions: ["hospital.duty.manage", "hospital.duty.publish"], requiresRegulatoryApproval: true, description: "Service-specific duty and availability, independently verified." }
] as const satisfies readonly OrganizationCapabilityDefinition[];

export type OrganizationCapabilityId = typeof ORGANIZATION_CAPABILITY_CATALOG[number]["id"];

function isEligibleForOrganizationType(
  eligibleTypes: readonly OrganizationType[] | "all",
  organizationType: OrganizationType
): boolean {
  return eligibleTypes === "all" || (eligibleTypes as readonly OrganizationType[]).includes(organizationType);
}

function isCapabilityImplemented(state: CapabilityImplementationState): boolean {
  return state === "implemented";
}

function requiresCapabilityApproval(
  regulatoryApproval: boolean,
  provisioning: CapabilityProvisioning
): boolean {
  return regulatoryApproval || provisioning === "approval_required";
}

export interface OrganizationCapabilityManifestEntry extends OrganizationCapabilityDefinition {
  readonly eligible: boolean;
  readonly activation: "not_eligible" | "pending_implementation" | "requires_approval" | "available_for_configuration";
}

/**
 * Returns a declarative manifest only. It must never be used as proof of
 * authorization, regulatory approval, or runtime implementation.
 */
export function getOrganizationCapabilityManifest(
  organizationType: OrganizationType
): readonly OrganizationCapabilityManifestEntry[] {
  return ORGANIZATION_CAPABILITY_CATALOG.map(capability => {
    const eligible = isEligibleForOrganizationType(capability.eligibleOrganizationTypes, organizationType);
    const activation = !eligible
      ? "not_eligible"
      : !isCapabilityImplemented(capability.implementationState)
        ? "pending_implementation"
        : requiresCapabilityApproval(capability.requiresRegulatoryApproval, capability.provisioning)
          ? "requires_approval"
          : "available_for_configuration";
    return { ...capability, eligible, activation };
  });
}

export function assertOrganizationCapabilityEligible(
  organizationType: OrganizationType,
  capabilityId: OrganizationCapabilityId
): OrganizationCapabilityDefinition {
  const capability = ORGANIZATION_CAPABILITY_CATALOG.find(item => item.id === capabilityId);
  if (!capability) throw new Error("ORGANIZATION_CAPABILITY_UNKNOWN");
  const eligible = isEligibleForOrganizationType(capability.eligibleOrganizationTypes, organizationType);
  if (!eligible) throw new Error("ORGANIZATION_CAPABILITY_NOT_ELIGIBLE");
  return capability;
}

export function getSharedOrganizationCapabilities(): readonly OrganizationCapabilityDefinition[] {
  return ORGANIZATION_CAPABILITY_CATALOG.filter(capability => capability.scope === "shared");
}
