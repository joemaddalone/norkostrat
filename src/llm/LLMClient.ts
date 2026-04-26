// ─────────────────────────────────────────────────────────────────────────────
// LLM CLIENT INTERFACE
// Agents receive this via AgentContext to make LLM calls.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Options for LLM chat requests.
 */
export interface ChatOptions {
  /** Maximum tokens in the response */
  maxTokens?: number;
  /** Request JSON response format */
  json?: boolean;
  /** Request timeout in milliseconds */
  timeoutMs?: number;
}

/**
 * LLM client interface.
 * Agents use this to call the LLM without knowing the implementation details.
 */
export interface LLMClient {
  /**
   * Send a chat request, return raw text response.
   */
  chat(systemPrompt: string, userPrompt: string, opts?: ChatOptions): Promise<string>;
  /**
   * Send a chat request, return parsed JSON response.
   * Adds strict JSON-only instruction to the system prompt.
   */
  chatJSON(systemPrompt: string, userPrompt: string, opts?: ChatOptions): Promise<unknown>;
}
