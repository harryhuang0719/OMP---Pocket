import type { Activity } from "./activity.ts";
import type { FinishRequest, FinishView } from "./lifecycle.ts";
import { Fault, requireThat, type Session } from "./session.ts";

type Plan = {
  room: Session;
  owner: string;
  token: string;
  start: number;
  // OMP reported on a leftover command in a run of its own after this one.
  after?: number;
  completed?: { ticket: string; mark: string; after: number };
};

type Guard = {
  now: () => number;
  changed: () => void;
  authorized: (owner: string) => boolean;
  current: (room: Session) => boolean;
  retained: (room: Session, ticket: string, start: number) => boolean;
  protected: (room: Session) => boolean;
  release: (room: Session, token: string, valid: () => boolean) => Promise<unknown>;
};

const settleMs = 2000;
// One explicit choice, for one *already running* turn of a verified live
// managed window. Never match by a title, restore an old plan or follow a
// replacement window. An ordinary connection drop need not end the task.
// Background work the task left running keeps the window; when it ends, OMP
// reports on it by itself and the choice still holds for that report.
export class FinishClose {
  private plans = new Map<string, Plan>();
  private releasing?: Plan;
  constructor(private guard: Guard) {}
  get busy() {
    return !!this.releasing;
  }
  private valid(p: Plan) {
    const r = p.room,
      task = r.taskState;
    return (
      this.plans.get(r.id) === p &&
      this.guard.current(r) &&
      task.live &&
      !r.lab &&
      r.access === "control" &&
      r.info?.kind === "share" &&
      r.info.windowId === p.token &&
      (task.start === p.start ? !p.after || task.after === p.after : task.after === p.start) &&
      !task.result &&
      !task.stopping &&
      !r.hasUnsettledInput &&
      this.guard.authorized(p.owner)
    );
  }
  private remove(p: Plan) {
    if (this.plans.get(p.room.id) === p) {
      this.plans.delete(p.room.id);
      this.guard.changed();
    }
  }
  clear() {
    if (!this.plans.size) return;
    this.plans.clear();
    this.guard.changed();
  }
  request(q: FinishRequest, r: Session, owner: string) {
    requireThat(
      r.id === q.room &&
        r.info?.kind === "share" &&
        r.info.macKey &&
        r.info.windowId === q.token &&
        r.access === "control" &&
        !r.lab,
      409,
      "notManaged",
    );
    const prior = this.plans.get(r.id);
    if (!q.enabled) {
      requireThat(
        prior && prior.owner === owner && prior.start === q.start && prior.token === q.token,
        409,
        "stale",
      );
      requireThat(this.releasing !== prior, 409, "busy");
      this.remove(prior);
      return;
    }
    const task = r.taskState;
    requireThat(
      task.live &&
        task.working &&
        task.start === q.start &&
        q.start > 0 &&
        this.guard.current(r) &&
        this.guard.authorized(owner),
      409,
      "stale",
    );
    requireThat(
      !task.waiting && !task.stopping && !task.result && !r.hasUnsettledInput && !prior,
      409,
      "busy",
    );
    this.plans.set(r.id, { room: r, owner, token: q.token, start: q.start });
    this.guard.changed();
  }
  // Called after the normal task ledger, result ticket and notification path.
  observe(event: Activity, ticket?: string) {
    const p = this.plans.get(event.room);
    if (!p) return;
    if (p.completed && event.kind === "started" && p.room.taskState.after === p.start && this.valid(p)) {
      p.after = p.start;
      p.start = event.start;
      p.completed = undefined;
      this.guard.changed();
      return;
    }
    if (event.start !== p.start || event.kind === "failed" || event.kind === "stopped" || !this.valid(p))
      return this.remove(p);
    if (event.kind !== "finished") return;
    // Closing would take away the place to answer, or cut off an OMP that is not done.
    if (p.room.asks || p.room.unended) return this.remove(p);
    if (!ticket || !this.guard.retained(p.room, ticket, p.start)) return this.remove(p);
    p.completed = { ticket, mark: p.room.activityMark, after: this.guard.now() + settleMs };
    this.guard.changed();
  }
  view(): FinishView | undefined {
    if (!this.plans.size) return;
    const out: FinishView = {};
    for (const [id, p] of this.plans) {
      const leftover = p.completed ? p.room.leftover : 0;
      out[id] = {
        start: p.start,
        state: p.completed && !leftover ? "settling" : "running",
        ...(leftover ? { leftover } : {}),
      };
    }
    return out;
  }
  resume(owner: string) {
    for (const p of this.plans.values()) if (p.owner !== owner) this.remove(p);
  }
  state(id: string) {
    const p = this.plans.get(id);
    return p ? (p.completed ? "settling" : "running") : undefined;
  }
  tick() {
    for (const p of this.plans.values()) {
      if (p === this.releasing) continue;
      const done = p.completed,
        room = p.room,
        task = room.taskState;
      // OMP went on by itself. The event about that is on its way and moves the choice along.
      if (done && task.working && task.after === p.start && this.valid(p)) continue;
      if (!this.valid(p) || (done && (done.mark !== room.activityMark || task.working))) {
        this.remove(p);
        continue;
      }
      // OMP reports on background work a moment after it ends.
      if (done && room.leftover) done.after = this.guard.now() + settleMs;
      if (
        !done ||
        this.releasing ||
        this.guard.now() < done.after ||
        !room.closable ||
        this.guard.protected(room)
      )
        continue;
      if (!this.guard.retained(room, done.ticket, p.start)) {
        this.remove(p);
        continue;
      }
      this.releasing = p;
      // park() checks the same live owner, pane, file and activity twice;
      // this predicate also fences a concurrent takeover, stop or new turn.
      const valid = () =>
        this.valid(p) &&
        room.closable &&
        done.mark === room.activityMark &&
        !this.guard.protected(room) &&
        this.guard.retained(room, done.ticket, p.start);
      void this.release(p, valid);
    }
  }
  private async release(p: Plan, valid: () => boolean) {
    try {
      await this.guard.release(p.room, p.token, valid);
    } catch (error) {
      // Never send a second signal after a refusal or uncertain exit.
      if (!(error instanceof Fault)) console.warn("Pocket: could not verify automatic window release");
      if (this.valid(p) && p.room.releasable)
        p.room.warning("没有确认自动关闭。请在 /resources 核对后台状态。");
    } finally {
      this.releasing = undefined;
      this.remove(p);
    }
  }
}
