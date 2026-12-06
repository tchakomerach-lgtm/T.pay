import test from "node:test";
import assert from "node:assert/strict";
import { ConstructionNaturalLanguageCommandService } from "../packages/construction/src/natural-language-command.js";
import type { ConstructionCommandPrincipal } from "../packages/construction/src/command-governance.js";

test("durable request reservation happens before the AI planner and command executor", async () => {
  const sequence: string[] = [];
  const principal: ConstructionCommandPrincipal = {
    tenantId: "tenant-1", organizationId: "org-1", actorId: "actor-1", sessionId: "session-1",
    permissions: ["btp.project.manage"], authenticatedAt: "2026-12-03T10:00:00.000Z"
  };
  const service = new ConstructionNaturalLanguageCommandService(
    {
      async plan() {
        sequence.push("planner");
        return { kind: "project.create", payload: { name: "Bâtiment A" } };
      }
    },
    {
      async submit(intent: { kind: string; payload: Readonly<Record<string, unknown>>; userInstruction: string; requestId?: string }, received: ConstructionCommandPrincipal) {
        sequence.push("executor");
        assert.equal(received.organizationId, principal.organizationId);
        assert.equal(intent.requestId, "request-id-1234567890");
        return { status: "executed", commandId: "command-1", result: { id: "project-1" } };
      }
    } as never,
    {
      async reserveAiRequest(tenantId: string, organizationId: string, actorId: string, requestId: string) {
        sequence.push("rate-limit");
        assert.deepEqual([tenantId, organizationId, actorId, requestId], [
          principal.tenantId, principal.organizationId, principal.actorId, "request-id-1234567890"
        ]);
      }
    }
  );
  const result = await service.handle("Crée le bâtiment A", principal, "request-id-1234567890");
  assert.equal(result.status, "executed");
  assert.deepEqual(sequence, ["rate-limit", "planner", "executor"]);
});
