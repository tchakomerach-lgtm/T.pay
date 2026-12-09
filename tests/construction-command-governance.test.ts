import test from "node:test";
import assert from "node:assert/strict";
import { ConstructionCommandGovernance, type ConstructionCommandPlan, type ConstructionCommandStore, type ConstructionCommandPrincipal } from "../packages/construction/src/command-governance.js";

const creator: ConstructionCommandPrincipal = {
  tenantId: "tenant-1", organizationId: "org-1", actorId: "director-1", sessionId: "session-1",
  permissions: ["btp.project.manage", "btp.cost.manage", "btp.invoice.prepare"],
  authenticatedAt: "2026-12-03T10:00:00.000Z"
};
const approver: ConstructionCommandPrincipal = {
  tenantId: "tenant-1", organizationId: "org-1", actorId: "finance-director-2", sessionId: "session-2",
  permissions: ["btp.ai.command.approve", "btp.cost.manage", "btp.invoice.prepare"],
  authenticatedAt: "2026-12-03T10:00:00.000Z",
  mfaVerifiedAt: "2026-12-03T10:04:00.000Z"
};

class MemoryStore implements ConstructionCommandStore {
  plans = new Map<string, ConstructionCommandPlan>();
  approvals: unknown[] = [];
  audits: Readonly<Record<string,string>>[] = [];
  executed = new Set<string>();
  results = new Map<string, unknown>();
  async reserveAiRequest(_tenant: string, _org: string, _actor: string, _requestId: string) {}
  async createPending(plan: ConstructionCommandPlan) {
    const existing = [...this.plans.values()].find(item => item.idempotencyKey === plan.idempotencyKey);
    if (existing) {
      if (existing.payloadSha256 !== plan.payloadSha256 || existing.kind !== plan.kind || existing.createdBy !== plan.createdBy) throw new Error("BTP_AI_IDEMPOTENCY_COLLISION");
      return existing;
    }
    this.plans.set(plan.id, plan);
    return plan;
  }
  async findById(_tenant: string, _org: string, id: string) { return this.plans.get(id) ?? null; }
  async appendApproval(_tenant: string, _org: string, _id: string, approval: import("../packages/construction/src/command-governance.js").ConstructionCommandApproval) { this.approvals.push(approval); }
  async executeOnce<T>(_tenant: string, _org: string, id: string, hash: string, _actorId: string, operation: (transaction: unknown) => Promise<T>): Promise<T> {
    const key = id + ":" + hash;
    if (this.executed.has(key)) return this.results.get(key) as T;
    const result = await operation({});
    this.executed.add(key);
    this.results.set(key, result);
    const plan = this.plans.get(id);
    if (plan) this.plans.set(id, { ...plan, status: "executed" });
    return result;
  }
  async appendAudit(event: Readonly<Record<string,string>>) { this.audits.push(event); }
}

function setup() {
  const store = new MemoryStore();
  let executions = 0;
  const governance = new ConstructionCommandGovernance(store, {
    async execute(plan) { executions++; return { id: plan.id, kind: plan.kind }; }
  }, {
    now: () => new Date("2026-12-03T10:05:00.000Z"),
    newId: () => "command-1",
    newIdempotencyKey: () => "idem-key-12345678901234567890",
    maxPayloadBytes: 8192,
    planLifetimeMs: 15 * 60_000,
    maxMfaAgeMs: 5 * 60_000
  });
  return { store, governance, executions: () => executions };
}

test("low-risk natural-language request executes only after server permission and persists its command plan", async () => {
  const { governance, executions, store } = setup();
  const result = await governance.submit({
    kind: "project.create", userInstruction: "Crée le chantier du bâtiment A", payload: { name: "Bâtiment A", code: "BAT-A" }
  }, creator);
  assert.equal(result.status, "executed");
  assert.equal(executions(), 1);
  assert.equal(store.plans.size, 1);
});

test("high-risk budget revision is queued and cannot be self-approved", async () => {
  const { governance, executions, store } = setup();
  const result = await governance.submit({
    kind: "budget_revision.propose", userInstruction: "Révise le budget", payload: { projectId: "p1", reason: "Nouveau matériau", deltaAmountMinor: 500000, currency: "XOF", expectedBudgetVersion: 2 }
  }, creator);
  assert.equal(result.status, "pending_approval");
  if (result.status !== "pending_approval") return;
  await assert.rejects(
    governance.approve(result.plan.id, result.plan.payloadSha256, "Approved", creator),
    /BTP_AI_PERMISSION_DENIED|BTP_AI_SELF_APPROVAL_FORBIDDEN/
  );
  assert.equal(executions(), 0);
  const output = await governance.approve(result.plan.id, result.plan.payloadSha256, "Contrôle financier effectué", approver);
  assert.equal(output.kind, "budget_revision.propose");
  assert.equal(executions(), 1);
  assert.equal(store.approvals.length, 1);
  const replay = await governance.approve(result.plan.id, result.plan.payloadSha256, "Replay request", approver);
  assert.deepEqual(replay, output);
  assert.equal(executions(), 1);
});

test("server request id becomes a bounded idempotency key", async () => {
  const { governance, store } = setup();
  await governance.submit({
    kind: "project.create", userInstruction: "Create", requestId: "request-1234567890", payload: { name: "X" }
  }, creator);
  assert.equal(store.plans.get("command-1")?.idempotencyKey, "btp-ai:request-1234567890");
});

test("same server request ID replays the persisted result without a second execution", async () => {
  const { governance, executions } = setup();
  const intent = {
    kind: "project.create" as const, userInstruction: "Create project",
    requestId: "request-idempotency-001", payload: { name: "Project A", code: "PA" }
  };
  const first = await governance.submit(intent, creator);
  const replay = await governance.submit(intent, creator);
  assert.equal(first.status, "executed");
  assert.equal(replay.status, "executed");
  if (first.status === "executed" && replay.status === "executed") {
    assert.equal(first.commandId, replay.commandId);
    assert.deepEqual(first.result, replay.result);
  }
  assert.equal(executions(), 1);
});

test("model cannot smuggle authority, tenant or ledger fields into a payload", async () => {
  const { governance } = setup();
  await assert.rejects(
    governance.submit({
      kind: "project.create", userInstruction: "Create project",
      payload: { name: "X", organizationId: "other-org" }
    }, creator),
    /BTP_AI_FORBIDDEN_FIELD/
  );
});

test("unknown model-proposed fields are rejected by operation-specific allowlists", async () => {
  const { governance } = setup();
  await assert.rejects(
    governance.submit({ kind: "project.create", userInstruction: "Create", payload: { name: "X", isApproved: true } }, creator),
    /BTP_AI_FIELD_NOT_ALLOWED/
  );
});

test("permission is rechecked and unknown command is rejected", async () => {
  const { governance, executions } = setup();
  await assert.rejects(
    governance.submit({ kind: "project.create", userInstruction: "Create", payload: { name: "X" } }, {
      ...creator, permissions: []
    }),
    /BTP_AI_PERMISSION_DENIED/
  );
  await assert.rejects(
    governance.submit({ kind: "account.transfer" as never, userInstruction: "Transfer", payload: {} }, creator),
    /BTP_AI_COMMAND_NOT_ALLOWED/
  );
  assert.equal(executions(), 0);
});

test("approval requires a fresh MFA assertion and immutable payload hash", async () => {
  const { governance } = setup();
  const result = await governance.submit({
    kind: "invoice_draft.prepare", userInstruction: "Prépare la facture", payload: { projectId: "p1", situationId: "s1" }
  }, creator);
  if (result.status !== "pending_approval") throw new Error("expected pending approval");
  await assert.rejects(
    governance.approve(result.plan.id, "wrong-hash", "Verified", approver),
    /BTP_AI_PAYLOAD_CHANGED/
  );
  await assert.rejects(
    governance.approve(result.plan.id, result.plan.payloadSha256, "Verified", {
      ...approver, mfaVerifiedAt: "2026-12-03T09:00:00.000Z"
    }),
    /BTP_AI_FRESH_MFA_REQUIRED/
  );
});
