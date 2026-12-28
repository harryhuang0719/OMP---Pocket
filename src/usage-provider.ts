import type { Client } from "./collab.ts";
import type { QuotaAccount, QuotaReport, QuotaWindow } from "./usage-types.ts";

const CACHE_MS = 60_000;
// OMP independently caches each provider for several minutes. Keep the
// provider's original timestamp; a normal broker hit is not a failed read.
const OLD_PROVIDER_MS = 15 * 60_000;
const RETRY_MS = 10_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// --redact still leaves identifying fragments. Nothing from the CLI is safe
// to display verbatim, including provider names, labels and error messages.
const providers: Record<string, true> = {
  "openai-codex": true,
  anthropic: true,
  openai: true,
  "github-copilot": true,
  google: true,
  "google-gemini-cli": true,
  "google-antigravity": true,
  openrouter: true,
  mistral: true,
  xai: true,
  deepseek: true,
  zai: true,
  "kimi-coding": true,
  minimax: true,
};
const plans: Record<string, string> = {
  free: "Free",
  go: "Go",
  plus: "Plus",
  pro: "Pro",
  prolite: "Pro Lite",
  promax: "Pro Max",
  team: "Team",
  team5x: "Team 5x",
  business: "Business",
  enterprise: "Enterprise",
  edu: "Edu",
  max: "Max",
  max5x: "Max 5x",
  max20x: "Max 20x",
  individual: "Individual",
  premium: "Premium",
  ultra: "Ultra",
};
function plan(value: unknown) {
  if (typeof value !== "string" || value.length > 32) return;
  const key = value.toLowerCase().replace(/[ _-]/g, "");
  if (Object.hasOwn(plans, key)) return plans[key];
}

type Row = Record<string, unknown>;
function row(value: unknown): value is Row {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function amount(value: unknown, maximum = Number.MAX_SAFE_INTEGER) {
  if (typeof value === "number" && value >= 0 && value <= maximum) return value;
}
function timestamp(value: unknown, now: number) {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 1e12 && value <= now + 366 * DAY)
    return value;
}
function duration(id: unknown) {
  switch (id) {
    case "1h":
      return HOUR;
    case "5h":
    case "anthropic:5h":
      return 5 * HOUR;
    case "24h":
    case "1d":
      return DAY;
    case "7d":
    case "anthropic:7d":
    case "anthropic:7d:opus":
    case "anthropic:7d:sonnet":
      return 7 * DAY;
  }
}
function meter(id: unknown, scope: Row, windowId: unknown): QuotaWindow["meter"] {
  switch (id) {
    case "openai-codex:primary":
    case "openai-codex:secondary":
    case "anthropic:5h":
    case "anthropic:7d":
      return "standard";
    case "openai-codex:spark:primary":
    case "openai-codex:spark:secondary":
      return "spark";
    case "openai-codex:spend-cap":
      return "credits";
    case "anthropic:7d:opus":
      return "opus";
    case "anthropic:7d:sonnet":
      return "sonnet";
    case "anthropic:extra":
      return "extra";
    case "copilot:premium":
      return "premium";
  }
  const tier = scope.tier;
  if (tier === "spark" || tier === "opus" || tier === "sonnet" || tier === "premium" || tier === "credits")
    return tier;
  if (windowId === "monthly" || windowId === "daily") return windowId;
}

function projectWindow(limit: Row, now: number): QuotaWindow | undefined {
  const a = limit.amount;
  if (!row(a)) return;
  const unit = a.unit;
  if (unit !== "percent" && unit !== "tokens" && unit !== "requests" && unit !== "credits" && unit !== "usd")
    return;
  const total = unit === "percent" ? 100 : amount(a.limit);
  const used = amount(a.used, unit === "percent" ? 100 : undefined);
  let left = amount(a.remaining, total);
  if (left === undefined && total && used !== undefined) left = Math.max(0, total - used);
  let fraction = amount(a.remainingFraction, 1);
  const spent = amount(a.usedFraction, 1);
  if (fraction === undefined && spent !== undefined) fraction = 1 - spent;
  if (fraction === undefined && total && left !== undefined) fraction = left / total;
  if (fraction === undefined && left === undefined) return;

  const w = row(limit.window) ? limit.window : {};
  const scope = row(limit.scope) ? limit.scope : {};
  const windowId = w.id ?? scope.windowId;
  const result: QuotaWindow = { unit };
  const kind = meter(limit.id, scope, windowId);
  if (kind) result.meter = kind;
  // Codex primary/secondary are slots, not durations. A weekly-only plan
  // can put 7d in primary. Never synthesize a reset from the duration.
  const ms = w.durationMs ?? duration(windowId) ?? duration(limit.id);
  if (typeof ms === "number" && Number.isSafeInteger(ms) && ms > 0 && ms <= 366 * DAY) result.durationMs = ms;
  const reset = timestamp(w.resetsAt, now);
  if (w.resetsAt != null && reset === undefined) return;
  if (reset !== undefined) result.resetsAt = reset;
  if (fraction !== undefined) result.remainingFraction = fraction;
  if (unit !== "percent") {
    if (left !== undefined) result.remaining = left;
    if (total !== undefined) result.limit = total;
  }
  // A provider can explicitly warn rather than block at 100% (overage).
  if (limit.status === "ok" || limit.status === "warning") result.status = limit.status;
  else if (limit.status === "exhausted" || limit.status === "limited" || fraction === 0)
    result.status = "limited";
  return result;
}

function limited(account: QuotaAccount, meta: Row) {
  if (meta.limitReached === true || meta.allowed === false) return true;
  if (meta.allowed === true) return false;
  // A model-specific meter does not gate normal chat. A Codex spend cap
  // gates the account only on credit-billed seats without plan windows.
  const capOnly = account.provider === "openai-codex" && !account.windows.some((w) => w.meter === "standard");
  return account.windows.some(
    (w) => w.status === "limited" && (w.meter === "standard" || (capOnly && w.meter === "credits")),
  );
}

function project(data: unknown, now: number): QuotaReport | undefined {
  if (!row(data) || data.error || !Array.isArray(data.reports)) return;
  const checkedAt = data.generatedAt === undefined ? now : timestamp(data.generatedAt, now);
  if (checkedAt === undefined || checkedAt > now) return;
  const result: QuotaReport = { state: "ok", checkedAt, accounts: [] };
  const numbers = new Map<string, number>();
  function append(list: unknown, state: QuotaAccount["state"]) {
    if (list === undefined) return;
    if (!Array.isArray(list)) {
      result.partial = true;
      return;
    }
    for (const entry of list) {
      if (result.accounts.length >= 32) {
        result.partial = true;
        break;
      }
      if (
        !row(entry) ||
        typeof entry.provider !== "string" ||
        !entry.provider ||
        (state === "ok" && !Array.isArray(entry.limits))
      ) {
        result.partial = true;
        continue;
      }
      const provider = Object.hasOwn(providers, entry.provider) ? entry.provider : "other";
      const number = (numbers.get(provider) ?? 0) + 1;
      numbers.set(provider, number);
      const account: QuotaAccount = { provider, number, state, windows: [] };
      result.accounts.push(account);
      if (state !== "ok") continue;
      const meta = row(entry.metadata) ? entry.metadata : {};
      const tier = plan(meta.subscriptionPlan) ?? plan(meta.planType) ?? plan(meta.plan);
      if (tier) account.plan = tier;
      const fetchedAt = timestamp(entry.fetchedAt, now);
      if (entry.fetchedAt !== undefined && (fetchedAt === undefined || fetchedAt > now)) {
        account.state = "unreported";
        result.partial = true;
        continue;
      }
      if (fetchedAt !== undefined) account.fetchedAt = fetchedAt;
      for (const limit of entry.limits as unknown[]) {
        if (account.windows.length >= 12) {
          result.partial = true;
          break;
        }
        // A zero-length placeholder can carry a misleading "1h" id and
        // exhausted counters. It isn't a window or a reason to warn.
        if (row(limit) && row(limit.window) && limit.window.durationMs === 0 && !limit.window.resetsAt)
          continue;
        const window = row(limit) && projectWindow(limit, now);
        if (window) account.windows.push(window);
        else result.partial = true;
      }
      if (limited(account, meta)) account.state = "limited";
      else if (!account.windows.length) account.state = "unreported";
    }
  }
  append(data.reports, "ok");
  append(data.accountsWithoutUsage, "unreported");
  append(data.disabledCredentials, "disabled");
  if (!result.accounts.length) {
    if (result.partial) return;
    result.state = "empty";
  }
  return result;
}

async function query(client: Client, controller: AbortController) {
  const { signal } = controller;
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    // Never run inside a workspace: even a read must not discover project
    // extensions or environment files. Only the host chooses the binary.
    const child = Bun.spawn([client.binary, "usage", "--json", "--redact", "--no-extensions"], {
      cwd: "/",
      env: client.env,
      stdin: "ignore",
      stderr: "ignore",
      stdout: "pipe",
      signal,
      killSignal: "SIGKILL",
    });
    const reader = child.stdout.getReader();
    signal.addEventListener("abort", () => void reader.cancel().catch(() => {}), { once: true });
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let bytes = 0;
    let body = "";
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 1024 * 1024) {
        controller.abort();
        return;
      }
      body += decoder.decode(chunk.value, { stream: true });
    }
    if ((await child.exited) !== 0 || signal.aborted) return;
    return project(JSON.parse(body + decoder.decode()), Date.now());
  } catch {
    // Spawn, stream and JSON errors may all contain private input.
    controller.abort();
    return;
  } finally {
    clearTimeout(timer);
  }
}

function current(report: QuotaReport, now: number): QuotaReport {
  if (report.state !== "ok") return report;
  if (
    now - report.checkedAt >= CACHE_MS ||
    report.accounts.some(
      (a) =>
        (a.fetchedAt !== undefined && now - a.fetchedAt >= OLD_PROVIDER_MS) ||
        a.windows.some((w) => w.resetsAt !== undefined && w.resetsAt <= now),
    )
  )
    return { ...report, state: "stale" };
  return report;
}

export class UsageProvider {
  private cache?: { at: number; report: QuotaReport };
  private pending?: { controller: AbortController; promise: Promise<QuotaReport> };

  constructor(private client: Client) {}

  read(refresh: boolean): Promise<QuotaReport> {
    if (this.pending) return this.pending.promise;
    const now = Date.now();
    if (this.cache && now >= this.cache.at) {
      const cached = current(this.cache.report, now);
      const ttl = refresh || cached.state === "stale" || cached.state === "unavailable" ? RETRY_MS : CACHE_MS;
      if (now - this.cache.at < ttl) return Promise.resolve(cached);
    }
    const controller = new AbortController();
    const promise = query(this.client, controller).then((report): QuotaReport => {
      const at = Date.now();
      const unavailable: QuotaReport = { state: "unavailable", accounts: [], checkedAt: at };
      // Revocation may already have started a different read. Neither the
      // old caller nor the new cache should receive the revoked result.
      if (this.pending?.controller !== controller) return unavailable;
      this.pending = undefined;
      const previous = this.cache?.report;
      if (
        !report &&
        previous?.accounts.length &&
        at >= previous.checkedAt &&
        at - previous.checkedAt < 5 * CACHE_MS
      )
        report = { ...previous, state: "stale" };
      const value = current(report ?? unavailable, at);
      this.cache = { at, report: value };
      return value;
    });
    this.pending = { controller, promise };
    return promise;
  }

  clear(): void {
    this.pending?.controller.abort();
    this.pending = undefined;
    this.cache = undefined;
  }
}
