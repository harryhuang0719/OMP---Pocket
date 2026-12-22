import { randomUUID } from "node:crypto";
import type { Activity } from "./activity.ts";
import { Fault, requireThat, type Session, type Journal } from "./session.ts";
import { Locker } from "./locker.ts";
import type { Held } from "./turns.ts";
import { roomRef } from "./shared.ts";
import { protectedInput } from "./knowledge.ts";
import type { Checkpoint, WorkState, RecoveryPage } from "./work-items.ts";

type Row = {
  id: string;
  device: string;
  room: string;
  scope: string;
  ref: string;
  label: string;
  text?: string;
  created: number;
  at: number;
  steps: number;
  state: WorkState;
  order?: number;
  start?: number;
  sentAt?: number;
  ticket?: string;
};
const limit = 256,
  life = 7 * 86400000;
const terminal = (x: Row) => x.state === "dismissed" || x.state === "finished";
const live = (x: Row) => ["sending", "observed", "running", "waiting"].includes(x.state);
const attachable = (s: Session) => s.live && !s.ended && s.access === "control" && !s.lab && !!s.info;
const safeLabel = (s: Session) => [...s.alias.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim()].slice(0, 60).join("");
const redact = (x: Row, state: WorkState): Row => ({ ...x, state, text: undefined, order: undefined });
export class Tasks {
  private disk: Locker<Row[]>;
  private rows: Row[] = [];
  private revision: string = randomUUID();
  private blocked = false;
  private lastSweep = 0;
  get unavailable() {
    return this.blocked;
  }
  constructor(
    root: string,
    private trusted: (stamp: string) => boolean,
    private now = Date.now,
  ) {
    this.disk = new Locker(root, "tasks");
    try {
      const incoming = this.disk.load() ?? [];
      if (
        !Array.isArray(incoming) ||
        incoming.length > limit ||
        new Set(incoming.map((x) => x.id)).size !== incoming.length
      )
        throw Error();
      this.rows = incoming;
      this.prune(true);
    } catch {
      this.blocked = true;
      this.rows = [];
    }
  }
  private change(rows: Row[]) {
    requireThat(!this.blocked, 503, "taskStorage");
    const fresh = rows.filter((x) => x.at > this.now() - life && this.trusted(x.device));
    while (fresh.length > limit) {
      const i = fresh.findIndex(terminal);
      requireThat(i >= 0, 409, "taskLimit");
      fresh.splice(i, 1);
    }
    try {
      this.disk.commit(fresh);
    } catch {
      this.blocked = true;
      throw new Fault(503, "taskStorage");
    }
    this.revision = randomUUID();
    this.rows = fresh;
  }
  prune(force = false) {
    if (this.blocked || (!force && this.now() - this.lastSweep < 30000)) return;
    this.lastSweep = this.now();
    if (this.rows.some((x) => !this.trusted(x.device) || x.at <= this.now() - life)) {
      try {
        this.change(this.rows);
      } catch {
        this.blocked = true;
      }
    }
  }
  private saveOutcome(next: Row[]) {
    if (this.blocked) return;
    try {
      this.change(next);
    } catch {
      this.blocked = true;
    }
  }
  private row(s: Session, stamp: string, id: string, state: WorkState, text?: string): Row {
    requireThat(!!stamp && this.trusted(stamp) && attachable(s), 409, "stale");
    return {
      id,
      device: stamp,
      room: s.id,
      scope: s.workScope,
      ref: roomRef(s),
      label: safeLabel(s),
      at: this.now(),
      created: this.now(),
      steps: 0,
      state,
      text: text && !protectedInput(text) ? text : undefined,
    };
  }
  bind(s: Session, owner: () => string): Journal {
    return {
      queue: (old, next) => {
        const stamp = owner(),
          remove = new Set(old.map((q) => q.id)),
          remaining = new Set(next.map((q) => q.id));
        const changed = this.rows.map((r) =>
          r.room === s.id && r.state === "held" && remove.has(r.id) && !remaining.has(r.id)
            ? redact(r, "dismissed")
            : r,
        );
        for (let order = 0; order < next.length; order++) {
          const q = next[order],
            i = changed.findIndex((row) => row.id === q.id);
          const before = changed[i];
          requireThat(
            !before ||
              (remove.has(q.id) &&
                before.room === s.id &&
                before.scope === s.workScope &&
                before.state === "held"),
            409,
            "conflict",
          );
          // Never retain a service-specific prompt to run under a future authorization.
          requireThat(!protectedInput(q.text), 409, "protectedQueue");
          const row = {
            ...this.row(s, stamp, q.id, "held", q.text),
            order,
            created: before?.created ?? q.at,
          };
          if (i >= 0) changed[i] = row;
          else changed.push(row);
        }
        this.change(changed);
      },
      dispatch: (p, queued, keepText) => {
        const stamp = owner();
        const i = this.rows.findIndex((r) => r.id === p.id),
          previous = this.rows[i];
        if (queued)
          requireThat(
            previous?.room === s.id &&
              previous?.state === "held" &&
              previous?.device === stamp &&
              previous.scope === s.workScope,
            409,
            "taskChanged",
          );
        else requireThat(!previous, 409, "taskChanged");
        const q = this.row(s, stamp, p.id, "sending", keepText ? p.text : undefined);
        if (previous) q.created = previous.created;
        q.sentAt = q.at;
        // Steering belongs to the turn already in progress. A new follow-up
        // may be dispatched while the previous turn's completion settles.
        const task = s.taskState;
        if (task.working && task.start) q.start = task.start;
        const next = this.rows.slice();
        if (i >= 0) next[i] = q;
        else next.push(q);
        this.change(next);
      },
      reply: (id, seen) => {
        const row = this.rows.find((x) => x.id === id && x.room === s.id);
        if (!row || !["sending", "uncertain"].includes(row.state)) return;
        this.saveOutcome(
          this.rows.map((x) =>
            x === row ? { ...x, state: seen ? "observed" : "uncertain", at: this.now() } : x,
          ),
        );
      },
    };
  }
  event(e: Activity, ticket?: string) {
    if (this.blocked || (e.kind === "progress" && !this.rows.some((x) => x.room === e.room && live(x))))
      return;
    let dirty = false;
    const next = this.rows.map((q): Row => {
      if (q.room !== e.room || !live(q)) return q;
      if (q.start && q.start !== e.start) return q;
      if (!q.start && ((e.kind !== "started" && e.kind !== "waiting") || e.start < (q.sentAt ?? q.created)))
        return q;
      const done = e.kind === "finished" || e.kind === "failed" || e.kind === "stopped";
      dirty = true;
      // Activity alone does not prove OMP received this particular prompt.
      // Keep the receipt unknown until the exact phone entry is echoed.
      if (q.state === "sending")
        return {
          ...q,
          state: done ? "uncertain" : "sending",
          at: this.now(),
          start: e.start,
          steps: e.steps,
        };
      const state: WorkState = done ? (e.kind as WorkState) : e.kind === "waiting" ? "waiting" : "running";
      return {
        ...(state === "finished" ? redact(q, state) : q),
        state,
        at: this.now(),
        start: e.start,
        steps: e.steps,
        ticket: ticket ?? q.ticket,
      };
    });
    if (dirty) this.saveOutcome(next);
  }
  receipt(device: string, room: string, tx: string) {
    const q = this.rows.find((x) => x.device === device && x.room === room && x.id === tx);
    if (!q || this.blocked || !this.trusted(device) || q.at <= this.now() - life) return "unknown";
    if (q.state === "held") return "queued";
    if (q.state === "dismissed") return "cancelled";
    if (q.state === "sending" || q.state === "uncertain") return "unknown";
    return "observed";
  }
  list(device: string, sessions: Iterable<Session>): RecoveryPage {
    const visible = [...sessions].filter(attachable);
    if (this.blocked || !this.trusted(device))
      return { revision: this.revision, unavailable: true, items: [] };
    const items: Checkpoint[] = [];
    for (const x of this.rows) {
      if (x.device !== device || x.at <= this.now() - life || x.state === "dismissed") continue;
      const match = visible.find((s) => s.workScope === x.scope);
      const attached = !!match && match.id === x.room && (x.state !== "held" || match.holds(x.id));
      const state = live(x) && !attached ? "uncertain" : x.state;
      items.push({
        id: x.id,
        state,
        steps: x.steps,
        label: x.label,
        at: x.at,
        created: x.created,
        room: match?.id,
        ref: x.ref,
        attached,
        order: x.order,
        group: x.state === "held" ? x.room : undefined,
        ticket: x.ticket,
        text: state === "finished" ? undefined : x.text,
      });
    }
    return { revision: this.revision, unavailable: false, items: items.reverse() };
  }
  recoverable(device: string, sessions: Iterable<Session>) {
    return this.list(device, sessions).items.filter(
      (x) => (!x.attached && x.state === "held") || x.state === "uncertain",
    ).length;
  }
  discard(device: string, revision: string, id: string, sessions: Iterable<Session>) {
    const x = this.rows.find((x) => x.id === id && x.device === device);
    requireThat(this.trusted(device) && x && revision === this.revision, 409, "taskChanged");
    requireThat(
      (x.state !== "held" && !live(x)) ||
        ![...sessions].some((y) => y.id === x.room && attachable(y) && (x.state !== "held" || y.holds(x.id))),
      409,
      "busy",
    );
    this.change(this.rows.map((y) => (y === x ? redact(y, "dismissed") : y)));
  }
  restore(device: string, revision: string, group: string, s: Session) {
    requireThat(this.trusted(device) && attachable(s) && revision === this.revision, 409, "taskChanged");
    const batch = this.rows
      .filter(
        (x) => x.device === device && x.room === group && x.state === "held" && x.at > this.now() - life,
      )
      .sort((a, b) => a.order! - b.order!);
    requireThat(
      batch.length > 0 && batch.every((q) => q.scope === s.workScope && q.text && !protectedInput(q.text!)),
      409,
      "taskChanged",
    );
    const items: Held[] = batch.map((x) => ({
      id: x.id,
      text: x.text!,
      at: x.created,
      action: "followUp",
      status: "queued",
    }));
    s.adopt(items, () =>
      this.change(this.rows.map((x) => (batch.includes(x) ? { ...x, room: s.id, at: this.now() } : x))),
    );
  }
}
