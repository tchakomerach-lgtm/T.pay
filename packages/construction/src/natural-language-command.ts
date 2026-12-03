import type { ConstructionCommandGovernance, ConstructionCommandPrincipal } from "./command-governance.js";
import type { ConstructionPlanningContext, PlannedConstructionIntent } from "../../ai/src/construction-command-planner.js";

export interface ConstructionIntentPlanner {
  plan(instruction: string, context: ConstructionPlanningContext): Promise<PlannedConstructionIntent>;
}

/**
 * Server entry point for natural-language BTP commands.
 * The principal and authorized facts must be resolved server-side, never copied from the prompt.
 */
export class ConstructionNaturalLanguageCommandService {
  constructor(private readonly planner: ConstructionIntentPlanner, private readonly governance: ConstructionCommandGovernance) {}

  async handle(
    instruction: string,
    principal: ConstructionCommandPrincipal,
    requestId: string,
    authorizedFacts: readonly string[] = []
  ) {
    if (!requestId.trim()) throw new Error("BTP_AI_REQUEST_ID_REQUIRED");
    const plan = await this.planner.plan(instruction, {
      organizationId: principal.organizationId,
      actorId: principal.actorId,
      requestId,
      authorizedFacts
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
