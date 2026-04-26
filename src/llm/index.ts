export { type LLMClient, type ChatOptions } from "./LLMClient.js";
export { OpenAICompatibleClient } from "./OpenAICompatibleClient.js";
import { OpenAICompatibleClient } from "./OpenAICompatibleClient.js";
import { config } from "../config.js";

/**
 * Create an LLM client configured from env vars (or defaults).
 */
export function createLLMClient(): OpenAICompatibleClient {
  return new OpenAICompatibleClient();
}
