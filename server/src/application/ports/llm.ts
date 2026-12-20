/**
 * Нейтральний інтерфейс мовної моделі для ШІ-продавця й автопілота контенту.
 * Цикл інструментів (SalesAgent) працює з цими типами; перетворення у формат конкретного
 * API — у клієнтах: AnthropicClient (Claude, Messages API) і OpenAIClient (GPT, Chat Completions).
 */

export type LlmProvider = "anthropic" | "openai";

/** Опис інструмента — одне джерело правди для обох провайдерів (JSON Schema, strict). */
export type ToolSpec = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
};

export type ToolCall = { id: string; name: string; input: Record<string, unknown> };
export type ToolResult = { id: string; content: string; isError?: boolean };

export type LlmMessage =
  | { role: "user"; content: string }
  /** Службовий контекст (канал, час) — системним повідомленням у кінці, щоб не ламати кеш промпту. */
  | { role: "context"; content: string }
  /** native — відповідь у форматі провайдера (Claude: блоки thinking/tool_use), щоб повернути її без втрат. */
  | { role: "assistant"; text: string; toolCalls: ToolCall[]; native?: unknown }
  | { role: "tool"; results: ToolResult[] };

export type LlmEffort = "low" | "medium" | "high" | "xhigh" | "max";

export type LlmRequest = {
  model: string;
  /** Частини системного промпту; cache — стабільна частина (каталог), Claude кешує її. */
  system: { text: string; cache?: boolean }[];
  messages: LlmMessage[];
  tools?: readonly ToolSpec[];
  maxTokens: number;
  effort?: LlmEffort;
  /** Відповідь — JSON за схемою (structured outputs). */
  json?: { name: string; schema: Record<string, unknown> };
};

export type LlmStop = "end" | "tool_use" | "refusal" | "pause" | "max_tokens";

export type LlmTurn = {
  stop: LlmStop;
  text: string;
  toolCalls: ToolCall[];
  native?: unknown;
  usage?: unknown;
};

export interface LlmClient {
  readonly provider: LlmProvider;
  chat(req: LlmRequest): Promise<LlmTurn>;
}
