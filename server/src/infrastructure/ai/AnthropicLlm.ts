/**
 * Виклик Claude API для ІІ-асистента. Повертає функцію `LlmCreate`, яку SalesAgent
 * викликає на кожному кроці циклу інструментів (у тестах її підміняє заглушка).
 */
import Anthropic from "@anthropic-ai/sdk";
import type { LlmCreate } from "../../application/use-cases/conversations/SalesAgent.js";

export function anthropicLlm(apiKey: string): LlmCreate {
  const client = new Anthropic({ apiKey, maxRetries: 2, timeout: 120_000 });
  return (params) => client.beta.messages.create(params);
}
