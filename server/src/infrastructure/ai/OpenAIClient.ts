/**
 * OpenAI GPT (Chat Completions) за нейтральним інтерфейсом LlmClient — без SDK, звичайним fetch.
 *
 *  - інструменти → `tools: [{ type: "function", function: { name, description, parameters, strict: true } }]`,
 *    `tool_choice: "auto"`; ті самі JSON-схеми, що й для Claude (TOOL_SPECS — одне джерело правди);
 *  - відповідь з `tool_calls` повертається як toolCalls; у наступному запиті — повідомлення асистента
 *    з tool_calls і по одному `role: "tool"` на кожен виклик (tool_call_id);
 *  - 429 і 5xx / мережеві збої / тайм-аут → повтор із паузою (Retry-After, інакше 0.5 с · 2ⁿ);
 *  - ключ ніколи не потрапляє в текст помилки.
 */
import type { LlmClient, LlmMessage, LlmRequest, LlmTurn, ToolCall, ToolSpec } from "../../application/ports/llm.js";

export type OpenAIOptions = {
  apiKey: string;
  baseUrl?: string;
  /** Тайм-аут одного HTTP-запиту, мс. */
  timeoutMs?: number;
  /** Скільки разів повторити після 429 / 5xx / збою мережі. */
  maxRetries?: number;
  retryBaseMs?: number;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
};

export class OpenAIError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = "OpenAIError";
  }
}

type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[] }
  | { role: "tool"; tool_call_id: string; content: string };

export function toOpenAITool(t: ToolSpec) {
  return { type: "function" as const, function: { name: t.name, description: t.description, parameters: t.parameters, strict: true } };
}

/** Моделі з міркуваннями (gpt-5*, o*) приймають reasoning_effort. */
const REASONING = /^(gpt-5|o\d)/i;
/** Моделі, які відмовили на tools + reasoning_effort (запам'ятовуємо, щоб не робити зайвий запит). */
const toolsNeedNoEffort = new Set<string>();
const EFFORT: Record<string, string> = { low: "low", medium: "medium", high: "high", xhigh: "high", max: "high" };

export function toOpenAIMessages(system: LlmRequest["system"], messages: readonly LlmMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  const sys = system.map((s) => s.text).join("\n\n").trim();
  if (sys) out.push({ role: "system", content: sys });
  for (const m of messages) {
    switch (m.role) {
      case "user":
        out.push({ role: "user", content: m.content });
        break;
      case "context":
        out.push({ role: "system", content: m.content });
        break;
      case "assistant":
        out.push({
          role: "assistant",
          content: m.text || null,
          ...(m.toolCalls.length
            ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: "function" as const, function: { name: c.name, arguments: JSON.stringify(c.input) } })) }
            : {}),
        });
        break;
      case "tool":
        for (const r of m.results) out.push({ role: "tool", tool_call_id: r.id, content: r.content });
        break;
    }
  }
  return out;
}

export class OpenAIClient implements LlmClient {
  readonly provider = "openai" as const;
  private readonly base: string;
  private readonly f: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly o: OpenAIOptions) {
    this.base = (o.baseUrl ?? "https://api.openai.com/v1").replace(/\/+$/, "");
    this.f = o.fetch ?? fetch;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async chat(req: LlmRequest): Promise<LlmTurn> {
    const body: Record<string, unknown> = {
      model: req.model,
      messages: toOpenAIMessages(req.system, req.messages),
      max_completion_tokens: req.maxTokens,
    };
    if (req.tools?.length) {
      body.tools = req.tools.map(toOpenAITool);
      body.tool_choice = "auto";
    }
    if (req.effort && REASONING.test(req.model)) body.reasoning_effort = EFFORT[req.effort] ?? "medium";
    // Новіші моделі (напр. gpt-5.5) у /chat/completions не приймають tools разом з reasoning_effort —
    // для них з інструментами шлемо reasoning_effort: "none" (так радить сама помилка OpenAI).
    if (body.tools && body.reasoning_effort && toolsNeedNoEffort.has(req.model)) body.reasoning_effort = "none";
    if (req.json) body.response_format = { type: "json_schema", json_schema: { name: req.json.name, schema: req.json.schema, strict: true } };

    let raw: unknown;
    try {
      raw = await this.request("POST", "/chat/completions", body);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!(body.tools && body.reasoning_effort && body.reasoning_effort !== "none" && /reasoning_effort/i.test(msg) && /tools/i.test(msg))) throw e;
      toolsNeedNoEffort.add(req.model);
      raw = await this.request("POST", "/chat/completions", { ...body, reasoning_effort: "none" });
    }
    const data = raw as {
      choices?: { finish_reason?: string; message?: { content?: string | null; refusal?: string | null; tool_calls?: { id: string; type?: string; function?: { name?: string; arguments?: string } }[] } }[];
      usage?: unknown;
    };
    const choice = data.choices?.[0];
    if (!choice?.message) throw new OpenAIError("OpenAI: порожня відповідь", 502);
    const msg = choice.message;
    const toolCalls: ToolCall[] = (msg.tool_calls ?? [])
      .filter((c) => c.function?.name)
      .map((c) => ({ id: c.id, name: c.function!.name!, input: parseArgs(c.function!.arguments) }));
    const text = (msg.content ?? "").trim();
    const stop =
      msg.refusal || choice.finish_reason === "content_filter"
        ? "refusal"
        : toolCalls.length
          ? "tool_use"
          : choice.finish_reason === "length"
            ? "max_tokens"
            : "end";
    return { stop, text, toolCalls, usage: data.usage };
  }

  /** Моделі, доступні ключу (лише gpt-*), — для списку в CRM і перевірки ключа. */
  async listModels(): Promise<string[]> {
    const data = (await this.request("GET", "/models")) as { data?: { id: string }[] };
    return (data.data ?? [])
      .map((m) => m.id)
      .filter((id) => /^gpt-/i.test(id))
      .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  }

  private async request(method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
    const retries = this.o.maxRetries ?? 3;
    const baseMs = this.o.retryBaseMs ?? 500;
    let last: unknown = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), this.o.timeoutMs ?? 60_000);
      let res: Response;
      try {
        res = await this.f(`${this.base}${path}`, {
          method,
          headers: { authorization: `Bearer ${this.o.apiKey}`, ...(body ? { "content-type": "application/json" } : {}) },
          body: body ? JSON.stringify(body) : undefined,
          signal: ctrl.signal,
        });
      } catch (e) {
        clearTimeout(timer);
        last = new OpenAIError(ctrl.signal.aborted ? "OpenAI: тайм-аут запиту" : `OpenAI: мережа недоступна (${errName(e)})`, 0);
        if (attempt < retries) {
          await this.sleep(baseMs * 2 ** attempt);
          continue;
        }
        throw last;
      }
      clearTimeout(timer);
      if (res.ok) return res.json();
      const err = await readError(res);
      last = err;
      if ((res.status === 429 || res.status >= 500) && attempt < retries && err.code !== "insufficient_quota") {
        const ra = Number(res.headers.get("retry-after"));
        await this.sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 20_000) : baseMs * 2 ** attempt);
        continue;
      }
      throw err;
    }
    throw last instanceof Error ? last : new OpenAIError("OpenAI: запит не вдався", 0);
  }
}

function parseArgs(s: string | undefined): Record<string, unknown> {
  if (!s) return {};
  try {
    const v = JSON.parse(s) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function readError(res: Response): Promise<OpenAIError> {
  let msg = res.statusText || "помилка";
  let code: string | null = null;
  try {
    const j = (await res.json()) as { error?: { message?: string; code?: string | null; type?: string } };
    if (j.error?.message) msg = j.error.message;
    code = j.error?.code ?? j.error?.type ?? null;
  } catch {
    /* не JSON */
  }
  // Відповідь OpenAI іноді містить частину ключа («Incorrect API key provided: sk-…») — маскуємо.
  msg = msg.replace(/sk-[A-Za-z0-9_\-*]{4,}/g, "sk-…");
  return new OpenAIError(`OpenAI ${res.status}: ${msg.slice(0, 300)}`, res.status, code);
}

function errName(e: unknown): string {
  return e instanceof Error ? e.name : "error";
}
