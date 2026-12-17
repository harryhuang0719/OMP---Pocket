import type { Session } from "./session.ts";

export type Stage = "started" | "progress" | "waiting" | "resumed" | "finished" | "failed" | "stopped";
export type Activity = { seq: number; room: string; kind: Stage; at: number; start: number; steps: number };
type Running = {
  start: number;
  waiting: boolean;
  next: number;
  steps: number;
  ending?: number;
  result?: Stage;
};
type State = Session["taskState"];

// Only lifecycle metadata. No labels, prompts, filenames or tool arguments enter the feed.
export class ActivityLog {
  private running = new Map<string, Running>();
  private events: Activity[] = [];
  private counter = 0;
  constructor(
    private notify: (event: Activity) => void,
    private clock: () => number = Date.now,
  ) {}
  get latest() {
    return this.counter;
  }
  list() {
    return this.events;
  }
  private record(s: State, job: Running, kind: Stage) {
    const v = { room: s.id, kind, at: this.clock(), start: job.start, steps: job.steps, seq: ++this.counter };
    this.events = [v, ...this.events].slice(0, 48);
    this.notify(v);
  }
  // Explicit exit can precede the 850 ms settle window. Never turn a
  // disconnected, still-running host into a successful task.
  flush(state: State) {
    const job = this.running.get(state.id);
    if (!job) return;
    this.running.delete(state.id);
    const idle = !state.working && !state.waiting && !state.stopping;
    if (idle && job.ending !== undefined) this.record(state, job, state.result ?? job.result ?? "finished");
  }
  sample(states: State[]) {
    const now = this.clock();
    const ids = new Set<string>(states.filter((s) => s.live).map((s) => s.id));
    for (const id of this.running.keys()) if (!ids.has(id)) this.running.delete(id);
    this.events = this.events.filter((e) => ids.has(e.room) && now - e.at < 86400000);
    for (const s of states) {
      if (!s.live) continue;
      let job = this.running.get(s.id);
      if (!s.working && !s.waiting) {
        if (job) {
          job.ending ??= now;
          job.result = s.result ?? job.result;
          if (now - job.ending >= 850) {
            this.record(s, job, job.result ?? "finished");
            this.running.delete(s.id);
          }
        }
        continue;
      }
      // Back-to-back queued turns may be closer than the ordinary settle
      // debounce. A new, later agent_start closes the preceding turn once.
      if (job && job.ending !== undefined && s.start > job.start && s.start >= job.ending) {
        this.record(s, job, job.result ?? "finished");
        this.running.delete(s.id);
        job = undefined;
      }
      if (!job) {
        const seeded = s.start > 0 && s.start <= now ? s.start : now;
        job = { start: seeded, waiting: s.waiting, next: now + 90000, steps: s.steps };
        this.running.set(s.id, job);
        this.record(s, job, s.waiting ? "waiting" : "started");
        continue;
      }
      if (s.start > 0 && s.start < job.start) job.start = s.start;
      job.ending = undefined;
      job.result = s.result ?? (s.stopping ? "stopped" : undefined);
      job.steps = s.steps;
      if (s.waiting !== job.waiting) {
        job.waiting = s.waiting;
        this.record(s, job, s.waiting ? "waiting" : "resumed");
        job.next = now + 90000;
      } else if (!s.waiting && !s.stopping && now >= job.next) {
        this.record(s, job, "progress");
        job.next = now + 180000;
      }
    }
  }
}
