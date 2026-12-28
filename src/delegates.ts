import type { AgentCounts, AgentReport, AgentRow, AgentPhase } from "./assignment.ts";

// Optional metadata on a room's own task tool. OMP's agent registry is
// process-wide. Never import that list or ask the host for a raw transcript.
const knownRoles = new Set([
  "task",
  "plan",
  "explore",
  "review",
  "reviewer",
  "research",
  "researcher",
  "worker",
  "architect",
  "planner",
  "scout",
  "executor",
  "code",
  "test",
  "debugger",
]);
const tools = new Set([
  "read",
  "ls",
  "grep",
  "find",
  "glob",
  "search",
  "write",
  "edit",
  "patch",
  "bash",
  "python",
  "task",
  "web_search",
  "fetch",
  "browser",
  "todo_write",
  "ask",
  "yield",
]);
const record = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === "object" && !Array.isArray(x);
const token = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 512;
const natural = (v: unknown, ceiling = 1e9) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= ceiling ? Math.floor(v) : 0;
const active = (s: AgentPhase) => s === "running" || s === "pending";
function phase(value: unknown): AgentPhase | undefined {
  switch (value) {
    case "pending":
    case "running":
    case "completed":
    case "failed":
    case "aborted":
      return value;
    case "started":
      return "running";
    case "error":
    case "timed_out":
    case "timeout":
      return "failed";
    case "cancelled":
    case "canceled":
      return "aborted";
  }
}

type Child = { row: AgentRow; detached: boolean };
type Call = { children: Map<string, Child>; ended: boolean; jobs: Set<string> };
const maxChildren = 32,
  maxCalls = 48;

export class Delegates {
  private calls = new Map<string, Call>();
  private total = 0;
  private overflow = false;
  private serial = 0;
  private revision = 0;
  constructor(private now = Date.now) {}
  get tick() {
    return this.revision;
  }
  get awaitingResult() {
    for (const c of this.calls.values()) if (c.ended && c.jobs.size) return true;
    return false;
  }
  get background() {
    let count = 0;
    for (const c of this.calls.values())
      for (const child of c.children.values()) if (child.detached && active(child.row.phase)) count++;
    return count;
  }
  // A wake from a detached child creates a new parent turn. Carry the
  // live children, discard stale receipts before a new independent task.
  begin() {
    if (this.background > 0) return;
    if (this.calls.size || this.overflow) this.revision++;
    this.calls.clear();
    this.total = 0;
    this.serial = 0;
    this.overflow = false;
  }
  open(call: string) {
    if (!token(call) || this.calls.has(call)) return;
    if (this.calls.size >= maxCalls) {
      this.overflow = true;
      return;
    }
    this.calls.set(call, { children: new Map(), ended: false, jobs: new Set() });
  }
  private update(c: Call, p: unknown, detached = false, end?: AgentPhase) {
    if (!record(p) || !token(p.id)) return;
    const status = end ?? phase(p.status);
    if (!status) return;
    const at = this.now(),
      running = active(status);
    let child = c.children.get(p.id);
    if (!child) {
      if (c.ended || this.total >= maxChildren) {
        if (!c.ended && !this.overflow) {
          this.overflow = true;
          this.revision++;
        }
        return;
      }
      this.total++;
      child = {
        row: {
          number: ++this.serial,
          role: typeof p.agent === "string" && knownRoles.has(p.agent) ? p.agent : "task",
          phase: status,
          started: at,
          elapsed: 0,
          calls: 0,
          tokens: 0,
        },
        detached: false,
      };
      c.children.set(p.id, child);
      this.revision++;
    }
    const r = child.row,
      wasActive = active(r.phase);
    if ((!wasActive && running) || (r.phase === "running" && status === "pending")) return;
    const next = !wasActive && r.phase !== "unknown" ? r.phase : status;
    const n = natural(p.durationMs, 7 * 86400000);
    const elapsed = Math.max(
      r.elapsed,
      n,
      !running && wasActive ? Math.min(7 * 86400000, Math.max(0, at - r.started)) : 0,
    );
    const count = Math.max(r.calls, natural(p.toolCount)),
      tokens = Math.max(r.tokens, natural(p.tokens, 1e11));
    const tool = active(next)
      ? p.currentTool === undefined
        ? r.tool
        : typeof p.currentTool === "string" && tools.has(p.currentTool)
          ? p.currentTool
          : undefined
      : undefined;
    const bg = child.detached || detached;
    if (
      r.phase === next &&
      r.tool === tool &&
      count === r.calls &&
      r.tokens === tokens &&
      bg === child.detached &&
      Math.floor(elapsed / 1000) === Math.floor(r.elapsed / 1000) &&
      running
    )
      return;
    r.phase = next;
    r.elapsed = elapsed;
    r.calls = count;
    r.tokens = tokens;
    r.tool = tool;
    if (n > 0) r.started = Math.min(r.started, at - n);
    child.detached = bg;
    this.revision++;
  }
  bus(channel: string, value: unknown) {
    if (!record(value) || !token(value.parentToolCallId)) return;
    const c = this.calls.get(value.parentToolCallId);
    if (!c) return;
    if (channel === "task:subagent:lifecycle") this.update(c, value, value.detached === true);
    if (channel === "task:subagent:progress") this.update(c, value.progress, value.detached === true);
  }
  tool(call: string, result: unknown, end = false, failed = false) {
    const c = this.calls.get(call);
    if (!c || (c.ended && (end || ![...c.children.values()].some((x) => x.detached && active(x.row.phase)))))
      return;
    // Some hosts report the last detached job in a later tool update.
    // An ended call accepts only its existing child IDs (checked by update).
    const data = record(result) && record(result.details) ? result.details : {};
    const job = record(data.async) && data.async.type === "task" ? data.async : undefined;
    const detached = job?.state === "running";
    if (!c.ended && detached && job) {
      for (const id of [job.jobId, ...(Array.isArray(job.jobIds) ? job.jobIds.slice(0, maxChildren) : [])])
        if (token(id) && c.jobs.size < maxChildren) c.jobs.add(id);
    }
    if (Array.isArray(data.progress))
      for (const p of data.progress.slice(0, maxChildren + 1)) this.update(c, p, detached);
    if (Array.isArray(data.results))
      for (const p of data.results.slice(0, maxChildren + 1)) {
        if (!record(p)) continue;
        const outcome =
          p.aborted === true || p.isAborted === true
            ? "aborted"
            : p.exitCode === 0 && !p.error
              ? "completed"
              : typeof p.exitCode === "number" || p.error
                ? "failed"
                : undefined;
        if (outcome) this.update(c, p, false, outcome);
      }
    if (end) {
      c.ended = true;
      for (const child of c.children.values()) {
        if (!active(child.row.phase)) continue;
        if (
          !failed &&
          (detached || (child.detached && job?.state !== "completed" && job?.state !== "failed"))
        ) {
          child.detached = true;
          continue;
        }
        this.finish(
          child,
          failed
            ? "failed"
            : job?.state === "completed"
              ? "completed"
              : job?.state === "failed" && c.children.size === 1
                ? "failed"
                : "unknown",
        );
      }
    }
  }
  private finish(child: Child, state: AgentPhase) {
    if (!active(child.row.phase)) return;
    child.row.phase = state;
    child.row.elapsed = Math.max(child.row.elapsed, this.now() - child.row.started);
    child.row.tool = undefined;
    this.revision++;
  }
  // Returns the jobs that belong to a child agent.
  jobs(value: unknown) {
    const own = new Set<string>();
    if (!record(value) || !Array.isArray(value.jobs)) return own;
    for (const job of value.jobs.slice(0, 128)) {
      if (!record(job) || !token(job.jobId)) continue;
      const result = phase(job.status);
      if (!result || active(result)) continue;
      for (const c of this.calls.values()) {
        if (!c.jobs.delete(job.jobId)) continue;
        own.add(job.jobId);
        const exact = c.children.get(job.jobId);
        if (exact?.detached) this.finish(exact, result);
        if (!c.jobs.size)
          for (const child of c.children.values())
            if (child.detached) this.finish(child, c.children.size === 1 ? result : "unknown");
      }
    }
    return own;
  }
  settle() {
    for (const c of this.calls.values()) {
      c.ended = true;
      for (const child of c.children.values()) if (!child.detached) this.finish(child, "unknown");
    }
  }
  view(): AgentReport | undefined {
    if (!this.total && !this.overflow) return;
    const children: AgentRow[] = [];
    for (const c of this.calls.values())
      for (const child of c.children.values()) children.push({ ...child.row });
    return { children, hidden: this.overflow ? 1 : 0 };
  }
  counts(): AgentCounts | undefined {
    const v = this.view();
    if (!v) return;
    return {
      total: v.children.length,
      active: v.children.filter((c) => active(c.phase)).length,
      failed: v.children.filter((c) => c.phase === "failed" || c.phase === "aborted").length,
    };
  }
}
