import type { Processes } from "./memory.ts";

// Commands OMP still has running after it stops talking. OMP names them by an
// opaque id and reports most of their ends, but not a quick one, nor those it
// drops with /clear. Process numbers show what is alive, but not work inside
// OMP itself, and they include permanent helpers. So an id opens an entry, and
// OMP's report, a missing process or OMP's own deadline closes it. Only the
// count and the agent's one-line description go to the phone.
type Entry = {
  at: number;
  what?: string;
  pid?: number;
  limit?: number; // OMP ends the command this many ms after `at`.
  apart?: boolean; // Not a child of this OMP.
  reported: boolean;
  waits: boolean;
};
type Outcome = "completed" | "failed" | "cancelled";
export type Settled = { jobId: string; status: Outcome };
// `at`: when the details were written, for history. `call`: the tool call they
// belong to. `delivered`: OMP reports the end of the jobs listed.
export type Source = { at?: number; call?: string; delivered?: boolean };

const outcomes = new Map<unknown, Outcome>([
  ["completed", "completed"],
  ["already_completed", "completed"],
  ["failed", "failed"],
  ["error", "failed"],
  ["timeout", "failed"],
  ["timed_out", "failed"],
  ["cancelled", "cancelled"],
  ["canceled", "cancelled"],
  ["aborted", "cancelled"],
  ["not_found", "cancelled"],
]);
// How long OMP may take to report a command it ended at the deadline.
export const LATE_MS = 2 * 60_000;
// Without a deadline and a process, a command that OMP lost cannot be told
// from one that still runs inside OMP. Then only time can close the entry.
export const UNSEEN_MS = 2 * 3600_000;
const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" ? (v as Record<string, unknown>) : {};
const list = (v: unknown) => (Array.isArray(v) ? v.slice(0, 128).map(record) : []);
const token = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 512;
const positive = (v: unknown) => (typeof v === "number" && v > 0 ? v : undefined);

export class HostJobs {
  private open = new Map<string, Entry>();
  private seen = 0;
  private read?: { at: number; value?: Processes };
  private names = new Map<string, string>();
  processes?: () => Processes | undefined;
  constructor(private clock = Date.now) {}
  private count(test: (e: Entry) => boolean) {
    let n = 0;
    for (const e of this.open.values()) if (test(e)) n++;
    return n;
  }
  // Jobs that hold the turn of an OMP too old to say so itself.
  get waiting() {
    return this.count((e) => e.waits);
  }
  // Jobs whose outcome OMP will report.
  get expected() {
    return this.count((e) => e.reported);
  }
  // How long OMP can go on waiting for them. Infinity when it did not say.
  get patience() {
    let ms = 0;
    for (const e of this.open.values()) if (e.reported) ms = Math.max(ms, e.limit ?? Infinity);
    return ms + LATE_MS;
  }
  // What the agent says each open job does, in its own words.
  work(expected = false) {
    const names = [...this.open.values()].map((e) => (!expected || e.reported ? e.what : ""));
    return [...new Set(names.filter((v): v is string => !!v))].slice(0, 3);
  }
  // The tool calls of an assistant message, which come before their results.
  calls(content: unknown) {
    for (const c of list(content)) {
      const what = c.intent ?? record(c.arguments).i;
      if (c.type !== "toolCall" || !token(c.id) || typeof what !== "string") continue;
      // It stands inside a sentence, so without the full stop of its own.
      const name = what.replace(/\s+/g, " ").trim().slice(0, 160);
      this.names.set(c.id, name.replace(/[.。]+$/, ""));
      if (this.names.size > 64) this.names.delete(this.names.keys().next().value!);
    }
  }
  // Tool details and async-result entries. OMP reads them the same way, see its
  // session/exit-diagnostics.ts.
  note(details: unknown, { at, call, delivered }: Source = {}) {
    const d = record(details),
      job = record(d.async),
      proc = record(d.proc),
      now = at ?? this.clock();
    let started = false;
    const add = (id: unknown, e: Omit<Entry, "at" | "what">) => {
      if (!token(id) || this.open.size >= 256) return;
      started = true;
      const what = call && this.names.get(call);
      this.open.set(id, { ...e, at: now, waits: e.waits && at === undefined, ...(what ? { what } : {}) });
    };
    const pid = (v: unknown) => (Number.isSafeInteger(v) && Number(v) > 1 ? Number(v) : undefined);
    const seconds = d.timeoutDisabled === true ? undefined : positive(d.timeoutSeconds);
    // A child agent started during this link has its own list, see delegates.ts.
    if (job.state === "running" && (job.type !== "task" || at !== undefined))
      for (const id of Array.isArray(job.jobIds) ? job.jobIds.slice(0, 128) : [job.jobId])
        add(id, { reported: true, waits: true, limit: seconds && seconds * 1000 });
    for (const j of list(d.backgroundJobs))
      add(j.id, {
        reported: j.observeOnly !== true,
        waits: false,
        pid: pid(j.pid),
        limit: positive(Number(j.deadlineAt) - now),
      });
    // A named service runs under OMP's daemon, which ends it 15 s after the
    // window is gone.
    const { name, state, pid: main } = record(d.service);
    if (token(name) && /^(starting|running|ready|restarting)$/.test(String(state)))
      add("service " + name, { reported: false, waits: false, pid: pid(main), apart: true });
    const settled: Settled[] = [];
    const known = [
      ...list(d.jobs),
      ...list(proc.jobs),
      ...list(proc.cancelled),
      record(proc.job),
      { id: job.jobId, status: job.state },
    ];
    for (const j of known) {
      const id = j.jobId ?? j.id,
        status = outcomes.get(j.status) ?? (delivered ? "completed" : undefined);
      if (token(id) && status) settled.push({ jobId: id, status });
    }
    return { started, settled };
  }
  // The conversation file, one JSON text per line. For a window that has no
  // phone link to report through.
  replay(lines: string[]) {
    for (const line of lines)
      try {
        if (!/"(?:async|backgroundJobs|jobs|proc|service|reset_boundary)"/.test(line)) continue;
        const e = JSON.parse(line);
        if (e.type === "reset_boundary") this.clear(); // `/clear` ends them all.
        const m = e.type === "message" ? e.message : e;
        const source = { at: Date.parse(e.timestamp) || 0, delivered: m.customType === "async-result" };
        for (const { jobId } of this.note(m.details, source).settled) this.settle(jobId);
      } catch {}
  }
  settle(id: string) {
    return this.open.delete(id);
  }
  // The run is over. OMP holds it open for every command it will report on. So
  // unless the owner interrupted it, those are gone, say with `/clear`, and only
  // a command it left alone, started with `&`, may go on.
  release(interrupted: boolean) {
    for (const [id, e] of this.open)
      if (e.reported && !interrupted) this.open.delete(id);
      else e.waits = false;
    this.seen = this.clock();
    this.read = undefined;
  }
  left() {
    const now = this.clock();
    // Shorter than the settle time before a finish notice, so the notice is right.
    if (!this.read || now - this.read.at >= 500 || now < this.read.at)
      this.read = { at: now, value: this.processes?.() };
    const live = this.read.value;
    if (live?.commands) this.seen = now;
    for (const [id, e] of this.open) {
      const over =
        live && e.pid !== undefined
          ? !(e.apart ? live.alive(e.pid) : live.children.has(e.pid))
          : now - e.at >= (e.limit ?? Infinity) + LATE_MS || now - Math.max(e.at, this.seen) >= UNSEEN_MS;
      // An earlier OMP on the same conversation started it.
      const older = live && e.at < live.since;
      if (over || older) this.open.delete(id);
    }
    return this.open.size || live?.commands || 0;
  }
  clear() {
    this.open.clear();
    this.names.clear();
  }
}
