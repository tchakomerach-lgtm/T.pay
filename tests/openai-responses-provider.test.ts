import test from "node:test";
import assert from "node:assert/strict";
import { OpenAiResponsesProvider } from "../packages/ai/src/openai-responses-provider.js";

test("OpenAI Responses provider sends only HTTPS Responses API requests and maps output", async () => {
  let capturedUrl = "";
  let capturedBody: Record<string, unknown> = {};
  let capturedAuthorization = "";
  const provider = new OpenAiResponsesProvider({
    apiKey: "sk-test-abcdefghijklmnopqrstuvwxyz",
    fetchImpl: async (input, init) => {
      capturedUrl = String(input);
      capturedAuthorization = String((init?.headers as Record<string,string>).authorization);
      capturedBody = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({
        id: "resp-123", model: "test-model", output_text: "{\"kind\":\"project.create\"}",
        usage: { input_tokens: 15, output_tokens: 9 }
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
  });
  const result = await provider.generate({
    model: "test-model",
    messages: [{ role: "system", content: "JSON only" }, { role: "user", content: "Create project" }],
    maxOutputTokens: 500,
    temperature: 0
  });
  assert.equal(capturedUrl, "https://api.openai.com/v1/responses");
  assert.equal(capturedAuthorization, "Bearer sk-test-abcdefghijklmnopqrstuvwxyz");
  assert.equal(capturedBody.max_output_tokens, 500);
  assert.equal(result.requestId, "resp-123");
  assert.equal(result.usage?.inputTokens, 15);
  assert.match(result.outputText, /project.create/);
});

test("OpenAI Responses provider extracts output_text from raw output message items", async () => {
  const provider = new OpenAiResponsesProvider({
    apiKey: "sk-test-abcdefghijklmnopqrstuvwxyz",
    fetchImpl: async () => new Response(JSON.stringify({
      id: "resp-raw",
      model: "test-model",
      output: [{ type: "message", content: [{ type: "output_text", text: "{\"kind\":\"task.create\"}" }] }]
    }), { status: 200 })
  });
  const result = await provider.generate({
    model: "test-model", messages: [{ role: "user", content: "Create task" }], maxOutputTokens: 100
  });
  assert.match(result.outputText, /task.create/);
});

test("OpenAI Responses provider rejects insecure endpoints and oversized input", async () => {
  assert.throws(
    () => new OpenAiResponsesProvider({ apiKey: "sk-test-abcdefghijklmnopqrstuvwxyz", baseUrl: "http://localhost:3000/v1" }),
    /AI_PROVIDER_HTTPS_ENDPOINT_REQUIRED/
  );
  const provider = new OpenAiResponsesProvider({
    apiKey: "sk-test-abcdefghijklmnopqrstuvwxyz",
    fetchImpl: async () => { throw new Error("should not be called"); }
  });
  await assert.rejects(
    provider.generate({
      model: "test-model",
      messages: [{ role: "user", content: "x".repeat(100_001) }],
      maxOutputTokens: 100
    }),
    /AI_PROVIDER_INPUT_TOO_LARGE/
  );
});

test("OpenAI Responses provider sanitizes provider HTTP errors and enforces response size", async () => {
  const denied = new OpenAiResponsesProvider({
    apiKey: "sk-test-abcdefghijklmnopqrstuvwxyz",
    fetchImpl: async () => new Response("private error details", { status: 429 })
  });
  await assert.rejects(
    denied.generate({ model: "test-model", messages: [{ role: "user", content: "hi" }], maxOutputTokens: 20 }),
    /AI_PROVIDER_HTTP_429/
  );
  const oversized = new OpenAiResponsesProvider({
    apiKey: "sk-test-abcdefghijklmnopqrstuvwxyz",
    maxResponseBytes: 20,
    fetchImpl: async () => new Response(JSON.stringify({ output_text: "this response is too large" }), { status: 200 })
  });
  await assert.rejects(
    oversized.generate({ model: "test-model", messages: [{ role: "user", content: "hi" }], maxOutputTokens: 20 }),
    /AI_PROVIDER_RESPONSE_TOO_LARGE/
  );
});
