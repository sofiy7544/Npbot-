/**
 * Етап 6: який провайдер ІІ зараз активний (для ІІ-продавця, автопілота, статусів).
 *   AI_PROVIDER (CRM → змінна сервера): openai | anthropic; порожньо — той, чий ключ задано (спершу Claude).
 *   Модель: OPENAI_MODEL для GPT, AI_MODEL для Claude. Без ключа обраного провайдера ІІ вимкнений.
 */
import type { LlmProvider } from "../../application/ports/llm.js";

type AiCfg = {
  AI_PROVIDER: string;
  ANTHROPIC_API_KEY: string;
  AI_MODEL: string;
  OPENAI_API_KEY: string;
  OPENAI_MODEL: string;
};

export type AiState = { provider: LlmProvider | null; chosen: LlmProvider; model: string; key: string; label: string };

export const PROVIDER_NAME: Record<LlmProvider, string> = { openai: "GPT (OpenAI)", anthropic: "Claude (Anthropic)" };

export function chosenProvider(c: AiCfg): LlmProvider {
  const p = String(c.AI_PROVIDER || "").toLowerCase();
  if (p === "openai" || p === "anthropic") return p;
  return c.ANTHROPIC_API_KEY ? "anthropic" : c.OPENAI_API_KEY ? "openai" : "anthropic";
}

export function aiState(c: AiCfg): AiState {
  const chosen = chosenProvider(c);
  const key = chosen === "openai" ? c.OPENAI_API_KEY : c.ANTHROPIC_API_KEY;
  const model = chosen === "openai" ? c.OPENAI_MODEL || "gpt-5.5" : c.AI_MODEL;
  const provider = key ? chosen : null;
  return {
    provider,
    chosen,
    model,
    key,
    label: provider ? `ai=${provider} ${model}` : `ai=disabled (no ${chosen === "openai" ? "OPENAI_API_KEY" : "ANTHROPIC_API_KEY"})`,
  };
}
