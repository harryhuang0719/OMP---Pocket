import type { Diagnostics } from "../src/shared.ts";
import type { ShareStatus } from "../src/desktop.ts";

const causes = ["offline", "timeout", "expired", "network", "rate", "sync", "probe", "delivery"] as const;
export type Cause = (typeof causes)[number];
export type RoundTrip = { ms: number; at: number };
export type NetworkStats = {
  drops: number;
  lostAt?: number;
  restoredAt?: number;
  failure?: { at: number; code: Cause };
  last?: RoundTrip;
};

// Per document and selected host. No logs on disk, no periodic probes, and
// no other tab's data. A retry loop counts as one interrupted connection.
export class ConnectionLog {
  private value: NetworkStats = { drops: 0 };
  private seen = false;
  reset() {
    this.value = { drops: 0 };
    this.seen = false;
  }
  fault(code: Cause, at = Date.now()) {
    this.value.failure = { code, at };
  }
  lost(code: Cause, at = Date.now()) {
    if (this.seen && this.value.lostAt === undefined) {
      this.value.drops++;
      this.value.lostAt = at;
    }
    this.fault(code, at);
  }
  connected(at = Date.now()) {
    if (this.value.lostAt !== undefined) this.value.restoredAt = at;
    this.value.lostAt = undefined;
    this.seen = true;
  }
  measure(ms: number, at = Date.now()) {
    if (Number.isFinite(ms) && ms >= 0) this.value.last = { ms: Math.round(ms), at };
  }
  snapshot(): NetworkStats {
    const { failure, last, ...stats } = this.value;
    return { ...stats, failure: failure && { ...failure }, last: last && { ...last } };
  }
}
export const linkStats = new ConnectionLog();
const stages = [
  "idle",
  "checking",
  "ready",
  "welcoming",
  "lsof",
  "owner",
  "registry",
  "missing",
  "changed",
  "relay",
  "link",
  "timeout",
];
const num = (x: unknown) => (typeof x === "number" && Number.isSafeInteger(x) && x >= 0 ? String(x) : "-");
const version = (v: unknown) => (typeof v === "string" && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(v) ? v : "-");
const age = (time: number | undefined, now: number) =>
  time === undefined ? "-" : num(Math.max(0, Math.floor((now - time) / 1000)));
// Build a new, allowlisted report. Never dump the view model or serialize
// errors, service names, routes, origins, device identity or timestamps.
export function diagnosticText(
  web: string,
  platform: string,
  stats: NetworkStats,
  online: boolean,
  d?: Diagnostics,
  share?: ShareStatus,
  now = Date.now(),
) {
  const issue = stats.failure;
  return [
    "OMP Pocket / connection",
    "web=" + version(web) + " host=" + version(d?.version) + " omp=" + version(d?.omp),
    "platform=" +
      (["Mac", "Linux", "WSL2"].includes(platform) ? platform : "-") +
      " sync=" +
      (online ? "online" : "offline"),
    "rtt_ms=" + num(stats.last?.ms) + " sample_age_s=" + age(stats.last?.at, now),
    "interruptions=" + num(stats.drops) + " last_recovery_s_ago=" + age(stats.restoredAt, now),
    "last_issue=" +
      (issue && causes.includes(issue.code) ? issue.code : "-") +
      " issue_age_s=" +
      age(issue?.at, now),
    "sessions=" +
      num(d?.linked) +
      " relay_pending=" +
      num(d?.pending) +
      " share=" +
      (share && stages.includes(share.stage) ? share.stage : "-"),
    "skills=" +
      num(d?.skills) +
      " services=" +
      num(d?.skills === undefined ? undefined : d.services.length) +
      " tools=" +
      num(d?.skills === undefined ? undefined : d.services.reduce((v, p) => v + p[1], 0)),
    "power=" +
      (!d ? "-" : d.error === "power" ? "unavailable" : d.awake ? "active" : d.keepAwake ? "standby" : "off"),
  ].join("\n");
}
