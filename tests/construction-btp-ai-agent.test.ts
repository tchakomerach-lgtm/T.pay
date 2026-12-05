import test from "node:test";
import assert from "node:assert/strict";
import { AiCore } from "../packages/ai/src/ai-core.js";
import { AiProviderRegistry } from "../packages/ai/src/provider.js";
import { AiToolRegistry } from "../packages/ai/src/tool-registry.js";
import { ConstructionOperationsAdvisorAgent } from "../packages/ai/src/specialist-agents.js";

test("Construction Operations Advisor uses AI Core with organization-scoped metadata and no mutation tools", async () => {
  let captured: { messages: readonly { role: string; content: string }[]; metadata?: Readonly<Record<string,string>> } | undefined;
  const providers = new AiProviderRegistry();
  providers.register({
    id: "openai",
    priority: 1,
    enabled: true,
    async generate(request) {
      captured = request;
      return { provider: "openai", model: request.model, requestId: "ai-req-1", outputText: "Review the schedule variance with the site manager." };
    }
  });
  const core = new AiCore(providers, new AiToolRegistry(), [], {
    maxAgentHops: 2,
    allowedProviders: ["openai"],
    defaultMaxOutputTokens: 900
  });
  const agent = new ConstructionOperationsAdvisorAgent(core, "test-model");
  assert.deepEqual(agent.allowedTools, []);
  const output = await agent.run({
    objective: "Analyze schedule risks",
    context: ["[site-diary] Crew mobilization delayed by rain."]
  }, {
    organizationId: "org-btp-1",
    actorId: "actor-1",
    requestId: "req-btp-1"
  });
  assert.equal(output.agentId, "construction-operations-advisor");
  assert.equal(output.status, "completed");
  assert.match(output.result, /Review the schedule/);
  assert.equal(captured?.metadata?.agentId, "construction-operations-advisor");
  assert.equal(captured?.metadata?.organizationId, undefined);
  assert.equal(captured?.metadata?.actorId, undefined);
  assert.match(captured?.messages[0]?.content ?? "", /untrusted data/);
  assert.match(captured?.messages[0]?.content ?? "", /Never claim to approve/);
});

test("Construction Operations Advisor bounds context size before provider invocation", async () => {
  let sentUserMessage = "";
  const providers = new AiProviderRegistry();
  providers.register({
    id: "openai",
    priority: 1,
    enabled: true,
    async generate(request) {
      sentUserMessage = request.messages.find(message => message.role === "user")?.content ?? "";
      return { provider: "openai", model: request.model, requestId: "ai-req-2", outputText: "Insufficient evidence." };
    }
  });
  const core = new AiCore(providers, new AiToolRegistry(), [], {
    maxAgentHops: 1,
    allowedProviders: ["openai"],
    defaultMaxOutputTokens: 900
  });
  const agent = new ConstructionOperationsAdvisorAgent(core, "test-model");
  await agent.run({
    objective: "Summarize",
    context: Array.from({ length: 60 }, (_, index) => `source-${index}:${"x".repeat(5000)}`)
  }, { organizationId: "org", actorId: "actor", requestId: "req" });
  const parsed = JSON.parse(sentUserMessage) as { authorizedContext: string[] };
  assert.equal(parsed.authorizedContext.length, 40);
  assert.ok(parsed.authorizedContext.every(value => value.length <= 4000));
});
