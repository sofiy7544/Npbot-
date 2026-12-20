/**
 * Етап 5: шина подій для вкладки «Схема» — що відбувається в системі прямо зараз.
 *
 * Кожна подія належить вузлу схеми (Сайт, Instagram, Telegram-бот, ШІ, Нова Пошта …) і може мати
 * шлях (path), по якому в CRM «пробігає» анімація: напр. замовлення з сайту — site → api → postgres → tggroups.
 * У памʼяті: останні 20 подій на вузол і лічильники за сьогодні (Київ). Персональних даних у текстах
 * подій немає — лише тип і номер замовлення / канал.
 */
import { EventEmitter } from "node:events";
import { kyivDate } from "../../shared/kyiv-time.js";

export const NODES = [
  "site",
  "instagram",
  "facebook",
  "tgbot",
  "tggroups",
  "ai",
  "api",
  "postgres",
  "redis",
  "np",
  "ads",
  "autopilot",
  "crm",
  "threads",
] as const;
export type NodeId = (typeof NODES)[number];
export const isNode = (s: string): s is NodeId => (NODES as readonly string[]).includes(s);

export type LiveEvent = {
  id: number;
  at: string;
  node: NodeId;
  kind: string;
  text: string;
  ok: boolean;
  path: NodeId[];
};

export type LiveEventInput = { node: NodeId; kind: string; text: string; ok?: boolean; path?: NodeId[] };

const RECENT = 20;
const ONLINE_MS = 2 * 60_000;

export class LiveBus extends EventEmitter {
  private seq = 0;
  private day: string;
  private readonly recentBy = new Map<NodeId, LiveEvent[]>();
  private readonly counts = new Map<NodeId, number>();
  private readonly lastAt = new Map<NodeId, string>();
  private readonly presence = new Map<string, { name: string; role: string; at: number }>();

  constructor(private readonly now: () => Date = () => new Date()) {
    super();
    this.setMaxListeners(200); // кожна відкрита «Схема» — слухач
    this.day = kyivDate(now());
  }

  emitEvent(input: LiveEventInput): LiveEvent {
    this.rollDay();
    const at = this.now().toISOString();
    const ev: LiveEvent = {
      id: ++this.seq,
      at,
      node: input.node,
      kind: input.kind,
      text: input.text.slice(0, 200),
      ok: input.ok !== false,
      path: (input.path ?? [input.node]).filter(isNode),
    };
    const list = this.recentBy.get(ev.node) ?? [];
    list.unshift(ev);
    if (list.length > RECENT) list.length = RECENT;
    this.recentBy.set(ev.node, list);
    this.counts.set(ev.node, (this.counts.get(ev.node) ?? 0) + 1);
    this.lastAt.set(ev.node, at);
    this.emit("event", ev);
    return ev;
  }

  /** Початкові лічильники (напр. замовлення за сьогодні з бази після перезапуску). */
  seed(node: NodeId, count: number, lastAt?: Date | null): void {
    this.rollDay();
    this.counts.set(node, Math.max(this.counts.get(node) ?? 0, count));
    if (lastAt && !this.lastAt.has(node)) this.lastAt.set(node, lastAt.toISOString());
  }

  recent(node: NodeId): LiveEvent[] {
    return [...(this.recentBy.get(node) ?? [])];
  }

  /** Хто з CRM зараз онлайн (будь-який запит за останні 2 хв). */
  touch(login: string, name: string, role: string): void {
    const fresh = !this.presence.has(login) || this.now().getTime() - this.presence.get(login)!.at > ONLINE_MS;
    this.presence.set(login, { name, role, at: this.now().getTime() });
    if (fresh) this.emit("presence", this.online());
  }

  online(): { name: string; role: string }[] {
    const cutoff = this.now().getTime() - ONLINE_MS;
    return [...this.presence.values()].filter((p) => p.at >= cutoff).map(({ name, role }) => ({ name, role }));
  }

  snapshot(): { day: string; nodes: Record<NodeId, { count: number; lastAt: string | null; last: LiveEvent | null }> } {
    this.rollDay();
    const nodes = {} as Record<NodeId, { count: number; lastAt: string | null; last: LiveEvent | null }>;
    for (const n of NODES) {
      nodes[n] = { count: this.counts.get(n) ?? 0, lastAt: this.lastAt.get(n) ?? null, last: this.recentBy.get(n)?.[0] ?? null };
    }
    return { day: this.day, nodes };
  }

  private rollDay(): void {
    const d = kyivDate(this.now());
    if (d !== this.day) {
      this.day = d;
      this.counts.clear();
    }
  }
}

/**
 * Обгортка: після кожного виклику вказаних методів — подія в шину.
 * Помилки обгортки ніколи не ламають сам виклик.
 */
export function tap<T extends object>(target: T, methods: (keyof T)[], onCall: (method: string, ok: boolean, result: unknown) => void): T {
  const set = new Set(methods as (string | symbol)[]);
  return new Proxy(target, {
    get(obj, key, recv) {
      const v = Reflect.get(obj, key, recv);
      if (typeof v !== "function" || !set.has(key)) return v;
      return async (...args: unknown[]) => {
        try {
          const r = await (v as (...a: unknown[]) => Promise<unknown>).apply(obj, args);
          const ok = !(r && typeof r === "object" && "ok" in r && (r as { ok: unknown }).ok === false);
          safe(() => onCall(String(key), ok, r));
          return r;
        } catch (e) {
          safe(() => onCall(String(key), false, e));
          throw e;
        }
      };
    },
  });
}

function safe(fn: () => void): void {
  try {
    fn();
  } catch {
    /* ignore */
  }
}
