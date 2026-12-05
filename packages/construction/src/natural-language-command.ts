import type { ConstructionCommandGovernance, ConstructionCommandPrincipal, ConstructionCommandStore } from "./command-governance.js";
import type { ConstructionPlanningContext, PlannedConstructionIntent } from "../../ai/src/construction-command-planner.js";

export interface ConstructionIntentPlanner {
  plan(instruction: string, context: ConstructionPlanningContext): Promise<PlannedConstructionIntent>;
}

/**
 * Server entry point for natural-language BTP commands.
 * The principal and authorized facts must be resolved server-side, never copied from the prompt.
 */
export class ConstructionNaturalLanguageCommandService {
  constructor(private readonly planner: ConstructionIntentPlanner, private readonly governance: ConstructionCommandGovernance, private readonly limiter: Pick<ConstructionCommandStore, "reserveAiRequest">) {}

  async handle(
    instruction: string,
    principal: ConstructionCommandPrincipal,
    requestId: string,
    authorizedFacts: readonly string[] | (() => Promise<readonly string[]>) = []
  ) {
    if (!requestId.trim()) throw new Error("BTP_AI_REQUEST_ID_REQUIRED");
    await this.limiter.reserveAiRequest(principal.tenantId, principal.organizationId, principal.actorId, requestId);
    const facts = typeof authorizedFacts === "function" ? await authorizedFacts() : authorizedFacts;
    const plan = await this.planner.plan(instruction, {
      organizationId: principal.organizationId,
      actorId: principal.actorId,
      requestId,
      authorizedFacts: facts
    });
    return this.governance.submit({
      kind: plan.kind,
      ...(plan.targetId ? { targetId: plan.targetId } : {}),
      payload: plan.payload,
      userInstruction: instruction,
      requestId
    }, principal);
  }
}
