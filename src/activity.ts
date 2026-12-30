import type { Session } from "./session.ts";

export type Stage = "started" | "progress" | "waiting" | "resumed" | "finished" | "failed" | "stopped";
export type Activity = {
  seq: number;
  room: string;
  kind: Stage;
  at: number;
  start: number;
  steps: number;
  // Background work that goes on after this task. Set only at its end.
  leftover?: number;
  backgroundWork?: string[];
  // A finished run whose reply waits for the owner, or only adds to a result reported before.
  asks?: true;
  adds?: true;
  // A stopped run that nobody stopped: its OMP is gone.
  cut?: true;
  // A started run that nobody asked for: OMP went on by itself.
  own?: true;
  // Progress with nothing new, and for how many minutes. How long, in ms, it is worth showing.
  still?: number;
  hold?: number;
};
type Running = {
  start: number;
  // Not reported as started yet.
  held: boolean;
  waiting: boolean;
  steps: number;
  ending?: number;
  result?: Stage;
  // As it was when this run ended. The next one may have begun since.
  adds?: boolean;
  // The latest alert: when, what it said, and which pause follows it.
  last: number;
  told?: string;
  level: number;
  next: number;
  quiet: number;
  // What it said before that one, in case nobody got it.
  before?: { told?: string; level: number };
  // What the task says now, and since when.
  mark?: string;
  since: number;
};
type State = Session["taskState"];

const minute = 60000;
// Between two frames OMP may look idle for a moment. A run is over when it stays so.
const settle = 850;
// A long task speaks once early, then only when it has something new to say.
// With nothing new the signs of life get rarer.
export const pace = {
  first: 3 * minute,
  gap: 10 * minute,
  quiet: [30 * minute, 60 * minute, 120 * minute],
};

// Only lifecycle metadata. No labels, prompts, filenames or tool arguments enter the feed.
// The words of an alert are read from the session when it is sent, for devices that asked for them.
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
  private record(s: State, job: Running, kind: Stage, more: Partial<Activity> = {}) {
    // Every run is reported as started first, even one that ended without a word.
    if (job.held) this.begin(s, job);
    const ended = kind === "finished" || kind === "failed" || kind === "stopped";
    const v: Activity = {
      room: s.id,
      kind,
      at: this.clock(),
      start: job.start,
      steps: job.steps,
      seq: ++this.counter,
      ...(ended && !s.working && s.leftover
        ? { leftover: s.leftover, backgroundWork: s.backgroundWork }
        : {}),
      ...(kind === "finished" && s.asks ? { asks: true } : {}),
      ...(kind === "finished" && job.adds ? { adds: true } : {}),
      ...more,
    };
    job.last = v.at;
    this.events = [v, ...this.events].slice(0, 48);
    this.notify(v);
  }
  private begin(s: State, job: Running) {
    job.held = false;
    this.record(s, job, "started", s.after && !s.unclear ? { own: true } : {});
  }
  private progress(s: State, job: Running, now: number) {
    const { told, level } = job,
      news = s.mark !== told,
      still = Math.floor((now - job.since) / minute);
    this.pause(job, now, news ? 0 : Math.min(level + 1, pace.quiet.length - 1));
    job.before = { told, level };
    this.record(s, job, "progress", { hold: pace.quiet[job.level], ...(news || !still ? {} : { still }) });
  }
  private pause(job: Running, now: number, level: number) {
    job.told = job.mark;
    job.level = level;
    job.next = now + pace.gap;
    job.quiet = now + pace.quiet[level];
    job.before = undefined;
  }
  // No push service took this progress alert. Nobody has read it, so the next one need not
  // wait for news.
  missed(room: string, at: number) {
    const job = this.running.get(room);
    if (job?.last !== at || !job.before) return;
    Object.assign(job, job.before, { quiet: job.next, before: undefined });
  }
  // Explicit exit can precede the settle window. Never turn a
  // disconnected, still-running host into a successful task.
  flush(state: State) {
    const job = this.running.get(state.id);
    if (!job) return;
    this.running.delete(state.id);
    const idle = !state.working && !state.waiting && !state.stopping;
    if (idle && job.ending !== undefined) this.record(state, job, state.result ?? job.result ?? "finished");
  }
  // OMP was closed in the middle of this run. Its session has left the feed, so this is told, not kept.
  interrupted({ room, start, steps }: { room: string; start: number; steps: number }, at: number): Activity {
    return { room, kind: "stopped", cut: true, at, start: start || at, steps, seq: ++this.counter };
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
          job.adds = s.adds;
          if (now - job.ending >= settle) {
            this.record(s, job, job.result ?? "finished");
            this.running.delete(s.id);
          }
        }
        continue;
      }
      // Back-to-back queued turns may be closer than the ordinary settle
      // debounce. A new, later agent_start closes the preceding turn once.
      if (job && job.ending !== undefined && s.start > job.start && s.start >= job.ending) {
        // Whether a question before it still stands shows with who began it.
        if (s.unclear && now - job.ending < settle) continue;
        this.record(s, job, job.result ?? "finished");
        this.running.delete(s.id);
        job = undefined;
      }
      if (!job) {
        const seeded = s.start > 0 && s.start <= now ? s.start : now;
        job = {
          start: seeded,
          held: !s.waiting,
          waiting: s.waiting,
          steps: s.steps,
          last: now,
          level: 0,
          next: now + pace.first,
          quiet: now + pace.first,
          mark: s.mark,
          since: now,
        };
        this.running.set(s.id, job);
        if (s.waiting) this.record(s, job, "waiting");
      }
      // Who began this run shows in its next frame.
      if (job.held && !s.unclear) this.begin(s, job);
      if (s.start > 0 && s.start < job.start) job.start = s.start;
      job.ending = undefined;
      job.result = s.result ?? (s.stopping ? "stopped" : undefined);
      job.steps = s.steps;
      if (s.mark !== job.mark) {
        job.mark = s.mark;
        job.since = now;
      }
      if (s.waiting !== job.waiting) {
        job.waiting = s.waiting;
        this.record(s, job, s.waiting ? "waiting" : "resumed");
        this.pause(job, now, 0);
      } else if (!s.waiting && !s.stopping && now >= job.next && (s.mark !== job.told || now >= job.quiet))
        this.progress(s, job, now);
    }
  }
}
