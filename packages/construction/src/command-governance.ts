import { createHash } from "node:crypto";

export type ConstructionCommandKind =
  | "project.create"
  | "project.update"
  | "task.create"
  | "task.update"
  | "site_diary.create"
  | "purchase_request.create"
  | "budget_revision.propose"
  | "invoice_draft.prepare";

export type ConstructionCommandRisk = "low" | "medium" | "high";

export interface ConstructionCommandPrincipal {
  readonly tenantId: string;
  readonly organizationId: string;
  readonly actorId: string;
  readonly sessionId: string;
  readonly permissions: readonly string[];
  readonly authenticatedAt: string;
  readonly mfaVerifiedAt?: string;
}

export interface ConstructionCommandIntent {
  readonly kind: ConstructionCommandKind;
  readonly targetId?: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly userInstruction: string;
  /** Server-generated request ID; never taken from the model output. */
  readonly requestId?: string;
}

export interface ConstructionCommandPlan {
  readonly id: string;
  readonly tenantId: string;
  readonly organizationId: string;
  readonly createdBy: string;
  readonly kind: ConstructionCommandKind;
  readonly risk: ConstructionCommandRisk;
  readonly requiredPermission: string;
  readonly targetId?: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly payloadSha256: string;
  readonly idempotencyKey: string;
  readonly status: "ready" | "pending_approval" | "executed" | "rejected" | "expired";
  readonly createdAt: string;
  readonly expiresAt: string;
}

export interface ConstructionCommandApproval {
  readonly approverId: string;
  readonly approvedAt: string;
  readonly payloadSha256: string;
  readonly reason: string;
  readonly mfaVerifiedAt: string;
}

export interface ConstructionCommandStore {
  reserveAiRequest(tenantId: string, organizationId: string, actorId: string, requestId: string): Promise<void>;
  createPending(plan: ConstructionCommandPlan): Promise<ConstructionCommandPlan>;
  findById(tenantId: string, organizationId: string, commandId: string): Promise<ConstructionCommandPlan | null>;
  appendApproval(tenantId: string, organizationId: string, commandId: string, approval: ConstructionCommandApproval): Promise<void>;
  /** Must lock the command row and atomically guarantee one execution per commandId/payload hash. */
  executeOnce<T>(tenantId: string, organizationId: string, commandId: string, payloadSha256: string, actorId: string, operation: (transaction: unknown) => Promise<T>): Promise<T>;
}

export interface ConstructionCommandExecutor {
  /** Dispatches only to domain services; it must never write the Financial Core ledger. */
  execute(plan: ConstructionCommandPlan, principal: ConstructionCommandPrincipal, transaction: unknown): Promise<Readonly<Record<string, unknown>>>;
}

export interface ConstructionCommandPolicy {
  readonly now: () => Date;
  readonly newId: () => string;
  readonly newIdempotencyKey: () => string;
  readonly maxPayloadBytes: number;
  readonly planLifetimeMs: number;
  readonly maxMfaAgeMs: number;
}

const COMMAND_POLICY: Readonly<Record<ConstructionCommandKind, {
  risk: ConstructionCommandRisk;
  permission: string;
  approval: "none" | "different_approver";
}>> = {
  "project.create": { risk: "low", permission: "btp.project.manage", approval: "none" },
  "project.update": { risk: "medium", permission: "btp.project.manage", approval: "none" },
  "task.create": { risk: "low", permission: "btp.schedule.manage", approval: "none" },
  "task.update": { risk: "medium", permission: "btp.schedule.manage", approval: "none" },
  "site_diary.create": { risk: "low", permission: "btp.site.manage", approval: "none" },
  "purchase_request.create": { risk: "medium", permission: "btp.purchase.request", approval: "none" },
  "budget_revision.propose": { risk: "high", permission: "btp.cost.manage", approval: "different_approver" },
  "invoice_draft.prepare": { risk: "high", permission: "btp.invoice.prepare", approval: "different_approver" }
};

const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor", "tenantId", "organizationId", "actorId", "permissions", "approved", "status", "ledger", "ledgerAccountId", "postedAt"]);

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  const record = value as Record<string, unknown>;
  return "{" + Object.keys(record).sort().map(key => JSON.stringify(key) + ":" + canonical(record[key])).join(",") + "}";
}

const ALLOWED_PAYLOAD_FIELDS: Readonly<Record<ConstructionCommandKind, readonly string[]>> = {
  "project.create": ["name", "code", "description", "clientId", "plannedStartDate", "plannedEndDate", "siteAddress", "currency"],
  "project.update": ["name", "description", "plannedStartDate", "plannedEndDate", "siteAddress", "expectedVersion"],
  "task.create": ["projectId", "siteId", "title", "description", "assigneeId", "dueDate", "priority"],
  "task.update": ["title", "description", "assigneeId", "dueDate", "priority", "expectedVersion"],
  "site_diary.create": ["projectId", "siteId", "entryDate", "weatherSummary", "workSummary", "blockers", "crewCount"],
  "purchase_request.create": ["projectId", "neededBy", "reason", "items"],
  "budget_revision.propose": ["projectId", "reason", "deltaAmountMinor", "currency", "expectedBudgetVersion"],
  "invoice_draft.prepare": ["projectId", "situationId", "billingPeriod"]
};

function assertAllowedFields(kind: ConstructionCommandKind, payload: Readonly<Record<string, unknown>>): void {
  const allowed = new Set(ALLOWED_PAYLOAD_FIELDS[kind]);
  for (const key of Object.keys(payload)) {
    if (!allowed.has(key)) throw new Error("BTP_AI_FIELD_NOT_ALLOWED:" + key);
  }
  for (const key of ["name", "code", "title", "description", "reason", "workSummary", "siteAddress"]) {
    const value = payload[key];
    if (value !== undefined && (typeof value !== "string" || !value.trim() || value.length > 4000)) {
      throw new Error("BTP_AI_TEXT_FIELD_INVALID:" + key);
    }
  }
  for (const key of ["deltaAmountMinor", "expectedBudgetVersion", "expectedVersion", "crewCount"]) {
    const value = payload[key];
    if (value !== undefined && (!Number.isSafeInteger(value) || Number(value) < 0)) {
      throw new Error("BTP_AI_INTEGER_FIELD_INVALID:" + key);
    }
  }
}

function validatePayload(value: unknown, maxBytes: number): asserts value is Readonly<Record<string, unknown>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("BTP_AI_PAYLOAD_OBJECT_REQUIRED");
  const encoded = canonical(value);
  if (Buffer.byteLength(encoded, "utf8") > maxBytes) throw new Error("BTP_AI_PAYLOAD_TOO_LARGE");
  const inspect = (entry: unknown): void => {
    if (!entry || typeof entry !== "object") return;
    for (const [key, child] of Object.entries(entry)) {
      if (FORBIDDEN_KEYS.has(key)) throw new Error("BTP_AI_FORBIDDEN_FIELD:" + key);
      if (key.length > 100) throw new Error("BTP_AI_FIELD_NAME_TOO_LONG");
      inspect(child);
    }
  };
  inspect(value);
}

function requirePrincipal(principal: ConstructionCommandPrincipal): void {
  for (const value of [principal.tenantId, principal.organizationId, principal.actorId, principal.sessionId]) {
    if (!value?.trim()) throw new Error("BTP_AI_AUTHENTICATED_SCOPE_REQUIRED");
  }
  if (!Number.isFinite(Date.parse(principal.authenticatedAt))) throw new Error("BTP_AI_AUTH_TIMESTAMP_INVALID");
}

function requirePermission(principal: ConstructionCommandPrincipal, permission: string): void {
  if (!principal.permissions.includes(permission)) throw new Error("BTP_AI_PERMISSION_DENIED:" + permission);
}

function digest(payload: Readonly<Record<string, unknown>>): string {
  return createHash("sha256").update(canonical(payload)).digest("hex");
}

export class ConstructionCommandGovernance {
  constructor(
    private readonly store: ConstructionCommandStore,
    private readonly executor: ConstructionCommandExecutor,
    private readonly policy: ConstructionCommandPolicy
  ) {}

  async submit(intent: ConstructionCommandIntent, principal: ConstructionCommandPrincipal): Promise<
    | { readonly status: "executed"; readonly result: Readonly<Record<string, unknown>>; readonly commandId: string }
    | { readonly status: "pending_approval"; readonly plan: ConstructionCommandPlan }
  > {
    requirePrincipal(principal);
    const rule = COMMAND_POLICY[intent.kind];
    if (!rule) throw new Error("BTP_AI_COMMAND_NOT_ALLOWED");
    requirePermission(principal, rule.permission);
    if (!intent.userInstruction.trim() || intent.userInstruction.length > 4000) throw new Error("BTP_AI_USER_INSTRUCTION_INVALID");
    if (intent.targetId !== undefined && (!intent.targetId.trim() || intent.targetId.length > 128)) throw new Error("BTP_AI_TARGET_ID_INVALID");
    validatePayload(intent.payload, this.policy.maxPayloadBytes);
    assertAllowedFields(intent.kind, intent.payload);

    if (intent.requestId !== undefined && !/^[A-Za-z0-9._:-]{16,193}$/.test(intent.requestId)) throw new Error("BTP_AI_REQUEST_ID_INVALID");
    const now = this.policy.now();
    const payloadSha256 = digest(intent.payload);
    const commandId = this.policy.newId();
    const plan: ConstructionCommandPlan = {
      id: commandId,
      tenantId: principal.tenantId,
      organizationId: principal.organizationId,
      createdBy: principal.actorId,
      kind: intent.kind,
      risk: rule.risk,
      requiredPermission: rule.permission,
      ...(intent.targetId ? { targetId: intent.targetId } : {}),
      payload: structuredClone(intent.payload),
      payloadSha256,
      idempotencyKey: intent.requestId ? "btp-ai:" + intent.requestId : this.policy.newIdempotencyKey(),
      status: rule.approval === "different_approver" ? "pending_approval" : "ready",
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + this.policy.planLifetimeMs).toISOString()
    };

    if (!/^[A-Za-z0-9._:-]{16,200}$/.test(plan.idempotencyKey)) throw new Error("BTP_AI_IDEMPOTENCY_KEY_INVALID");
    const persistedPlan = await this.store.createPending(plan);
    if (persistedPlan.status === "executed") {
      const result = await this.store.executeOnce(principal.tenantId, principal.organizationId, persistedPlan.id, persistedPlan.payloadSha256, principal.actorId,
        async () => { throw new Error("BTP_AI_EXECUTED_REPLAY_SHOULD_NOT_EXECUTE"); });
      return { status: "executed", result, commandId: persistedPlan.id };
    }
    if (rule.approval === "different_approver") {
      if (persistedPlan.status !== "pending_approval") throw new Error("BTP_AI_COMMAND_NOT_PENDING");
      return { status: "pending_approval", plan: persistedPlan };
    }

    const result = await this.store.executeOnce(principal.tenantId, principal.organizationId, persistedPlan.id, persistedPlan.payloadSha256, principal.actorId,
      transaction => this.executor.execute(persistedPlan, principal, transaction));
    return { status: "executed", result, commandId: persistedPlan.id };
  }

  async approve(commandId: string, expectedPayloadSha256: string, reason: string, approver: ConstructionCommandPrincipal): Promise<Readonly<Record<string, unknown>>> {
    requirePrincipal(approver);
    requirePermission(approver, "btp.ai.command.approve");
    if (!reason.trim() || reason.length > 1000) throw new Error("BTP_AI_APPROVAL_REASON_REQUIRED");
    const plan = await this.store.findById(approver.tenantId, approver.organizationId, commandId);
    if (!plan) throw new Error("BTP_AI_COMMAND_NOT_FOUND");
    if (plan.tenantId !== approver.tenantId || plan.organizationId !== approver.organizationId) throw new Error("BTP_AI_SCOPE_MISMATCH");
    if (plan.payloadSha256 !== expectedPayloadSha256) throw new Error("BTP_AI_PAYLOAD_CHANGED");
    if (plan.status === "executed") {
      return this.store.executeOnce(approver.tenantId, approver.organizationId, commandId, plan.payloadSha256, approver.actorId,
        async () => { throw new Error("BTP_AI_EXECUTED_REPLAY_SHOULD_NOT_EXECUTE"); });
    }
    if (plan.status !== "pending_approval") throw new Error("BTP_AI_COMMAND_NOT_PENDING");
    if (plan.createdBy === approver.actorId) throw new Error("BTP_AI_SELF_APPROVAL_FORBIDDEN");
    const now = this.policy.now();
    if (now.getTime() >= Date.parse(plan.expiresAt)) throw new Error("BTP_AI_APPROVAL_EXPIRED");
    const mfaAt = approver.mfaVerifiedAt ? Date.parse(approver.mfaVerifiedAt) : Number.NaN;
    if (!Number.isFinite(mfaAt) || now.getTime() - mfaAt > this.policy.maxMfaAgeMs || now.getTime() < mfaAt) {
      throw new Error("BTP_AI_FRESH_MFA_REQUIRED");
    }
    requirePermission(approver, plan.requiredPermission);
    const approval: ConstructionCommandApproval = {
      approverId: approver.actorId,
      approvedAt: now.toISOString(),
      payloadSha256: plan.payloadSha256,
      reason: reason.trim(),
      mfaVerifiedAt: approver.mfaVerifiedAt!
    };
    await this.store.appendApproval(approver.tenantId, approver.organizationId, commandId, approval);
    const result = await this.store.executeOnce(approver.tenantId, approver.organizationId, commandId, plan.payloadSha256, approver.actorId,
      transaction => this.executor.execute(plan, approver, transaction));
    return result;
  }
}
