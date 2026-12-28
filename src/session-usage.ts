import type { AssistantMessage } from "@oh-my-pi/pi-wire";
import type { SessionUsage } from "./usage-types.ts";

const count = (n: unknown) => (typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : undefined);
const dollars = (n: unknown) =>
  typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1e9 ? n : undefined;

// RPC owns the complete workspace history. Missing values are not zero, and
// cached reads are not a second measure of occupied context.
export function workspaceUsage(stats: {
  tokens?: Partial<Record<"input" | "output" | "cacheRead" | "cacheWrite", number>>;
  userMessages?: number;
  assistantMessages?: number;
  toolCalls?: number;
  cost?: number | { total?: number };
  contextUsage?: { tokens?: number; contextWindow?: number };
}): SessionUsage {
  return {
    source: "workspace",
    input: count(stats.tokens?.input),
    output: count(stats.tokens?.output),
    cacheRead: count(stats.tokens?.cacheRead),
    cacheWrite: count(stats.tokens?.cacheWrite),
    requests: count(stats.assistantMessages),
    tools: count(stats.toolCalls),
    prompts: count(stats.userMessages),
    cost: dollars(typeof stats.cost === "object" ? stats.cost?.total : stats.cost),
    context: count(stats.contextUsage?.tokens),
    window: count(stats.contextUsage?.contextWindow),
  };
}

const counters = ["input", "output", "cacheRead", "cacheWrite", "cost"] as const;
type Field = (typeof counters)[number];
// Count authoritative session entries once, not streaming updates, tool
// receipts, local commands or progress reports from overlapping subagents.
export class NativeUsage {
  private totals: Partial<Record<Field, number>> = {};
  private missing = new Set<Field>();
  private requests = 0;
  private tools = 0;
  private prompts = 0;
  private completeTools = true;
  prompt() {
    this.prompts++;
  }
  record(message: AssistantMessage) {
    this.requests++;
    if (Array.isArray(message.content)) {
      for (const item of message.content) if (item?.type === "toolCall") this.tools++;
    } else this.completeTools = false;
    const usage = message.usage;
    for (const field of counters) {
      if (this.missing.has(field)) continue;
      const value = field === "cost" ? dollars(usage?.cost?.total) : count(usage?.[field]);
      const sum = (this.totals[field] ?? 0) + (value ?? 0);
      if (value === undefined || (field !== "cost" && !Number.isSafeInteger(sum))) {
        // Do not present a sum with an unknown term as a session total.
        this.missing.add(field);
        delete this.totals[field];
      } else this.totals[field] = sum;
    }
  }
  summary(attachedAt?: number): SessionUsage {
    return {
      source: attachedAt === undefined ? "snapshot" : "attached",
      ...(attachedAt === undefined ? {} : { since: attachedAt }),
      ...(this.missing.size || !this.completeTools ? { partial: true } : {}),
      requests: this.requests,
      prompts: this.prompts,
      tools: this.completeTools ? this.tools : undefined,
      ...this.totals,
    };
  }
}
