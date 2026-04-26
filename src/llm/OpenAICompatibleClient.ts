// ─────────────────────────────────────────────────────────────────────────────
// OPENAI-COMPATIBLE LLM CLIENT
// Works with llama-server (Ollama), vLLM, Text Generation Inference,
// and any OpenAI-compatible API.
// ─────────────────────────────────────────────────────────────────────────────

import { config } from "../config.js";
import { extractJSON } from "../utils/extractJSON.js";
import { sleep } from "../utils/sleep.js";
import { ChatOptions, LLMClient } from "./LLMClient.js";

/**
 * LLM client that talks to any OpenAI-compatible /v1/chat/completions endpoint.
 * Features:
 *   - Timeout via AbortSignal
 *   - Auto-retry on finish_reason: 'length' (doubles max_tokens up to 8000)
 *   - JSON mode via response_format
 */
export class OpenAICompatibleClient implements LLMClient {
  private baseUrl: string;
  private model: string;

  constructor(baseUrl?: string, model?: string) {
    this.baseUrl = baseUrl ?? config.LLM_BASE_URL;
    this.model = model ?? config.LLM_MODEL;
  }

  async chat(
    systemPrompt: string,
    userPrompt: string,
    opts: ChatOptions = {},
  ): Promise<string> {
    const messages = [
      { role: "system" as const, content: systemPrompt },
      { role: "user" as const, content: userPrompt },
    ];
    const body: Record<string, unknown> = { model: this.model, messages };
    if (opts.maxTokens) body.max_tokens = opts.maxTokens;
    if (opts.json) body.response_format = { type: "json_object" };

    const timeout = opts.timeoutMs ?? config.LLM_TIMEOUT_SHORT_MS;

    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeout),
      });
    } catch (err) {
      throw new Error(
        `llama-server unreachable at ${this.baseUrl} — is it running? (${(err as Error).message})`,
      );
    }

    if (!res.ok) {
      const bodyText = await res.text().catch(() => "(no body)");
      throw new Error(`llama-server returned HTTP ${res.status}: ${bodyText.slice(0, 200)}`);
    }

    const data = await res.json();

    // OpenAI/llama-server response shape: choices[0].message.content
    const content = data?.choices?.[0]?.message?.content;
    if (!content) {
      // Check if the model hit the token limit — retry with higher limit
      const finishReason = data?.choices?.[0]?.finish_reason;
      if (finishReason === "length" && opts.maxTokens) {
        const higherLimit = Math.min(opts.maxTokens * 2, 8000);
        const retryBody: Record<string, unknown> = {
          model: this.model,
          messages,
          max_tokens: higherLimit,
        };
        if (opts.json) retryBody.response_format = { type: "json_object" };
        const retryRes = await fetch(`${this.baseUrl}/v1/chat/completions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(retryBody),
          signal: AbortSignal.timeout(timeout),
        });
        if (retryRes.ok) {
          const retryData = await retryRes.json();
          const retryContent = retryData?.choices?.[0]?.message?.content;
          if (retryContent) {
            return retryContent.trim();
          }
        }
      }
      throw new Error(
        `llama-server response missing content: ${JSON.stringify(data)}`,
      );
    }

    return content.trim();
  }

  async chatJSON(
    systemPrompt: string,
    userPrompt: string,
    opts: ChatOptions = {},
  ): Promise<unknown> {
    const strictSystem =
      systemPrompt +
      "\n\n" +
      "CRITICAL INSTRUCTION: Respond with valid JSON ONLY. " +
      "No explanation, no markdown, no code fences, no prose before or after. " +
      "Your entire response must be a single JSON object starting with { or array starting with [.";
    const raw = await this.chat(strictSystem, userPrompt, {
      json: true,
      ...opts,
    });
    return extractJSON(raw);
  }
}
