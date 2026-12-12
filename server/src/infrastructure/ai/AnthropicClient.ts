/**
 * Claude (Anthropic Messages API, beta) за нейтральним інтерфейсом LlmClient.
 * Параметри запиту — ті самі, що й до етапу 6 (strict-інструменти, кеш каталогу, effort, fallbacks).
 */
import Anthropic from "@anthropic-ai/sdk";
import type { LlmClient, LlmRequest, LlmTurn, ToolSpec } from "../../application/ports/llm.js";

type Beta = Anthropic.Beta.Messages.BetaMessage;
type BetaParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
type BetaMessageParam = Anthropic.Beta.Messages.BetaMessageParam;
type BetaTool = Anthropic.Beta.Messages.BetaTool;
type BetaToolUse = Anthropic.Beta.Messages.BetaToolUseBlock;

/** Сирий виклик Messages API (у тестах — заглушка). */
export type LlmCreate = (params: BetaParams) => Promise<Beta>;

export function toAnthropicTool(t: ToolSpec): BetaTool {
  return { name: t.name, description: t.description, strict: true, input_schema: t.parameters as BetaTool["input_schema"] };
}

export function anthropicCreate(apiKey: string): LlmCreate {
  const client = new Anthropic({ apiKey, maxRetries: 2, timeout: 120_000 });
  return (params) => client.beta.messages.create(params);
}

export class AnthropicClient implements LlmClient {
  readonly provider = "anthropic" as const;
  constructor(private readonly create: LlmCreate) {}

  async chat(req: LlmRequest): Promise<LlmTurn> {
    const system = req.system.map((s) =>
      s.cache ? { type: "text" as const, text: s.text, cache_control: { type: "ephemeral" as const } } : { type: "text" as const, text: s.text },
    );
    const messages: BetaMessageParam[] = req.messages.map((m): BetaMessageParam => {
      switch (m.role) {
        case "user":
          return { role: "user", content: m.content };
        case "context":
          return { role: "system", content: m.content } as unknown as BetaMessageParam;
        case "assistant":
          if (!m.native && !m.toolCalls.length) return { role: "assistant", content: m.text };
          return {
            role: "assistant",
            content: (m.native as BetaMessageParam["content"] | undefined) ?? [
              ...(m.text ? [{ type: "text" as const, text: m.text }] : []),
              ...m.toolCalls.map((c) => ({ type: "tool_use" as const, id: c.id, name: c.name, input: c.input })),
            ],
          };
        case "tool":
          return {
            role: "user",
            content: m.results.map((r) =>
              r.isError
                ? { type: "tool_result" as const, tool_use_id: r.id, content: r.content, is_error: true }
                : { type: "tool_result" as const, tool_use_id: r.id, content: r.content },
            ),
          };
      }
    });
    const output_config: Record<string, unknown> = {};
    if (req.effort) output_config.effort = req.effort;
    if (req.json) output_config.format = { type: "json_schema", schema: req.json.schema };
    const params = {
      model: req.model,
      max_tokens: req.maxTokens,
      ...(Object.keys(output_config).length ? { output_config } : {}),
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: req.system.length === 1 && !req.system[0]!.cache ? req.system[0]!.text : system,
      ...(req.tools?.length ? { tools: req.tools.map(toAnthropicTool) } : {}),
      messages,
    } as unknown as BetaParams;
    const res = await this.create(params);
    const toolCalls = res.content
      .filter((b): b is BetaToolUse => b.type === "tool_use")
      .map((b) => ({ id: b.id, name: b.name, input: (b.input ?? {}) as Record<string, unknown> }));
    const text = res.content
      .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("\n\n")
      .trim();
    const stop =
      res.stop_reason === "refusal"
        ? "refusal"
        : res.stop_reason === "pause_turn"
          ? "pause"
          : res.stop_reason === "tool_use" && toolCalls.length
            ? "tool_use"
            : res.stop_reason === "max_tokens"
              ? "max_tokens"
              : "end";
    return { stop, text, toolCalls, native: res.content, usage: res.usage };
  }
}
