// Wire values are intentionally narrower than OMP's local reports. Never put
// an account identifier, email, arbitrary CLI label, raw error or credential here.
export const usageVersion = 27;
export type QuotaWindow = {
  durationMs?: number;
  meter?: "standard" | "spark" | "opus" | "sonnet" | "premium" | "extra" | "credits" | "monthly" | "daily";
  remainingFraction?: number;
  remaining?: number;
  limit?: number;
  unit?: "requests" | "tokens" | "credits" | "usd" | "percent";
  resetsAt?: number;
  status?: "ok" | "warning" | "limited";
};
export type QuotaAccount = {
  provider: string;
  number: number;
  plan?: string;
  active?: true;
  state: "ok" | "limited" | "unreported" | "disabled";
  fetchedAt?: number;
  windows: QuotaWindow[];
};
export type QuotaReport = {
  state: "ok" | "empty" | "unavailable" | "stale";
  checkedAt: number;
  accounts: QuotaAccount[];
  partial?: true;
};
export type SessionUsage = {
  source: "workspace" | "snapshot" | "attached" | "unavailable";
  partial?: true;
  since?: number;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  requests?: number;
  tools?: number;
  prompts?: number;
  cost?: number;
  context?: number;
  window?: number;
};
export type UsageRequest = {
  op: "usage";
  kind: "accounts" | "session";
  room: string;
  epoch: number;
  scope: string;
  refresh: boolean;
};
