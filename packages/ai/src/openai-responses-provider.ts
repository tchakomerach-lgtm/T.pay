import type { AiGenerateRequest, AiGenerateResponse, AiProvider } from "./provider.js";

export interface OpenAiResponsesProviderOptions {
  readonly apiKey: string;
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly fetchImpl?: typeof fetch;
}

async function readBoundedBody(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error("AI_PROVIDER_RESPONSE_TOO_LARGE");
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let output = "";
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error("AI_PROVIDER_RESPONSE_TOO_LARGE");
      }
      output += decoder.decode(part.value, { stream: true });
    }
    output += decoder.decode();
    return output;
  } finally {
    reader.releaseLock();
  }
}

function extractOutputText(result: Record<string, unknown>): string {
  if (typeof result.output_text === "string") return result.output_text;
  if (!Array.isArray(result.output)) return "";
  const parts: string[] = [];
  for (const item of result.output) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const message = item as Record<string, unknown>;
    if (message.type !== "message" || !Array.isArray(message.content)) continue;
    for (const content of message.content) {
      if (!content || typeof content !== "object" || Array.isArray(content)) continue;
      const segment = content as Record<string, unknown>;
      if (segment.type === "output_text" && typeof segment.text === "string") parts.push(segment.text);
    }
  }
  return parts.join("");
}

export class OpenAiResponsesProvider implements AiProvider {
  readonly id = "openai";
  readonly priority = 1;
  readonly enabled = true;
  private readonly endpoint: string;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: OpenAiResponsesProviderOptions) {
    if (!options.apiKey || options.apiKey.length < 20 || options.apiKey.length > 512) {
      throw new Error("AI_PROVIDER_API_KEY_INVALID");
    }
    const base = new URL(options.baseUrl ?? "https://api.openai.com/v1");
    if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash) {
      throw new Error("AI_PROVIDER_HTTPS_ENDPOINT_REQUIRED");
    }
    this.endpoint = new URL("/v1/responses", base.origin).toString();
    this.timeoutMs = options.timeoutMs ?? 20000;
    this.maxResponseBytes = options.maxResponseBytes ?? 1_000_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
    if (!Number.isInteger(this.timeoutMs) || this.timeoutMs < 1000 || this.timeoutMs > 120000) {
      throw new Error("AI_PROVIDER_TIMEOUT_INVALID");
    }
  }

  async generate(request: AiGenerateRequest, signal?: AbortSignal): Promise<AiGenerateResponse> {
    if (!request.model.trim() || request.model.length > 128) throw new Error("AI_PROVIDER_MODEL_INVALID");
    if (!Number.isInteger(request.maxOutputTokens) || request.maxOutputTokens < 1 || request.maxOutputTokens > 8192) {
      throw new Error("AI_PROVIDER_TOKEN_LIMIT_INVALID");
    }
    const inputBytes = Buffer.byteLength(JSON.stringify(request.messages), "utf8");
    if (inputBytes > 100_000 || request.messages.length > 40) throw new Error("AI_PROVIDER_INPUT_TOO_LARGE");

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error("AI_PROVIDER_TIMEOUT")), this.timeoutMs);
    const abortFromCaller = () => controller.abort(signal?.reason);
    signal?.addEventListener("abort", abortFromCaller, { once: true });
    try {
      const response = await this.fetchImpl(this.endpoint, {
        method: "POST",
        redirect: "error",
        signal: controller.signal,
        headers: {
          "authorization": "Bearer " + this.options.apiKey,
          "content-type": "application/json",
          "accept": "application/json"
        },
        body: JSON.stringify({
          model: request.model,
          input: request.messages.map(message => ({ role: message.role, content: message.content })),
          max_output_tokens: request.maxOutputTokens,
          metadata: request.metadata
        })
      });
      const raw = await readBoundedBody(response, this.maxResponseBytes);
      if (!response.ok) throw new Error("AI_PROVIDER_HTTP_" + response.status);
      let body: unknown;
      try { body = JSON.parse(raw); } catch { throw new Error("AI_PROVIDER_RESPONSE_INVALID_JSON"); }
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("AI_PROVIDER_RESPONSE_INVALID_SHAPE");
      const result = body as Record<string, unknown>;
      const outputText = extractOutputText(result);
      if (!outputText.trim()) throw new Error("AI_PROVIDER_OUTPUT_MISSING");
      const usage = result.usage && typeof result.usage === "object" ? result.usage as Record<string, unknown> : {};
      return {
        provider: this.id,
        model: typeof result.model === "string" ? result.model : request.model,
        requestId: typeof result.id === "string" ? result.id : "openai-response",
        outputText,
        usage: {
          ...(Number.isInteger(usage.input_tokens) ? { inputTokens: Number(usage.input_tokens) } : {}),
          ...(Number.isInteger(usage.output_tokens) ? { outputTokens: Number(usage.output_tokens) } : {})
        }
      };
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("AI_PROVIDER_")) throw error;
      if (controller.signal.aborted) throw new Error("AI_PROVIDER_ABORTED_OR_TIMEOUT");
      throw new Error("AI_PROVIDER_NETWORK_FAILURE");
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abortFromCaller);
    }
  }
}
