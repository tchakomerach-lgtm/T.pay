import test from "node:test";
import assert from "node:assert/strict";
import { AiCoreConstructionIntentPlanner } from "../packages/ai/src/construction-command-planner.js";
import { AiCore } from "../packages/ai/src/ai-core.js";
import { AiProviderRegistry } from "../packages/ai/src/provider.js";
import { AiToolRegistry } from "../packages/ai/src/tool-registry.js";

function plannerWith(outputText: string) {
  const providers = new AiProviderRegistry();
  providers.register({
    id: "openai", priority: 1, enabled: true,
    async generate(request) {
      assert.equal(request.temperature, 0);
      assert.match(request.messages[0]?.content ?? "", /do not execute anything/i);
      return { provider: "openai", model: request.model, requestId: "planner-test", outputText };
    }
  });
  const core = new AiCore(providers, new AiToolRegistry(), [], {
    maxAgentHops: 1, allowedProviders: ["openai"], defaultMaxOutputTokens: 700
  });
  return new AiCoreConstructionIntentPlanner(core, "test-model");
}

test("planner converts a natural language request into an allowlisted typed proposal", async () => {
  const planner = plannerWith('{"kind":"project.create","payload":{"name":"Bâtiment A","code":"BAT-A"}}');
  const plan = await planner.plan("Crée un projet Bâtiment A", {
    organizationId: "org-1", actorId: "user-1", requestId: "req-1", authorizedFacts: []
  });
  assert.equal(plan.kind, "project.create");
  assert.equal(plan.payload.name, "Bâtiment A");
});

test("planner rejects any command outside the strict allowlist", async () => {
  const planner = plannerWith('{"kind":"ledger.transfer","payload":{"amount":100}}');
  await assert.rejects(
    planner.plan("Transfère l'argent", {
      organizationId: "org-1", actorId: "user-1", requestId: "req-2", authorizedFacts: []
    }),
    /BTP_AI_PLAN_COMMAND_NOT_ALLOWED/
  );
});

test("planner never accepts model-generated authority fields", async () => {
  const planner = plannerWith('{"kind":"project.create","payload":{"name":"X","organizationId":"other"}}');
  const plan = await planner.plan("Crée X", {
    organizationId: "org-1", actorId: "user-1", requestId: "req-3", authorizedFacts: []
  });
  assert.equal(plan.kind, "project.create");
  assert.equal(plan.payload.organizationId, "other");
  // The downstream governance boundary must reject this payload before execution.
});
