import type { Assignment, AssignmentMark, TeamReceipt, WorkGroup } from "./assignment.ts";
import { createHash, randomUUID } from "node:crypto";
import type { Activity } from "./activity.ts";
import { Fault, requireThat, thisHost, type Session, type Journal } from "./session.ts";
import { Locker } from "./locker.ts";
import type { Held } from "./turns.ts";
import { roomRef } from "./shared.ts";
import { protectedInput } from "./knowledge.ts";
import type { Checkpoint, WorkState, RecoveryPage } from "./work-items.ts";

import { taskHistory, pauseMarks, type HistoryFields } from "./task-history.ts";

type Row = HistoryFields & {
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
  replyId?: string;
  assignment?: AssignmentMark & { digest: string };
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
  private dispatching?: string;
  private inflight = new Map<string, { device: string; room: string; at: number }>();
  // Lifetime is exactly one authenticated request. The timestamp stays
  // linked to the original device, room and transaction across async uploads.
  submission(device: string, room: string, id: string, at: number) {
    if (this.inflight.has(id) || !Number.isSafeInteger(at)) return;
    this.inflight.set(id, { device, room, at });
    if (device === thisHost) {
      this.typed.add(id);
      if (this.typed.size > 256) this.typed.delete(this.typed.values().next().value!);
    }
    return () => this.inflight.delete(id);
  }
  // Sent from this computer itself. No device has these in its records.
  private typed = new Set<string>();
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
    const origin = this.inflight.get(id);
    return {
      submittedAt: origin?.room === s.id && origin.device === stamp ? origin.at : undefined,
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
  private by(id: string) {
    if (this.typed.has(id)) return thisHost;
    return this.inflight.get(id)?.device ?? this.rows.find((x) => x.id === id)?.device;
  }
  // The device that sent this, as long as it is paired.
  sender(id: string) {
    const device = this.by(id);
    return device && (device === thisHost || this.trusted(device)) ? device : undefined;
  }
  // Several devices share a session. `owner`: the one that acts, for what no request names.
  bind(s: Session, owner: () => string): Journal {
    const from = (id: string) => this.inflight.get(id)?.device ?? owner();
    return {
      by: (id) => this.by(id),
      queue: (old, next) => {
        const remove = new Set(old.map((q) => q.id)),
          remaining = new Set(next.map((q) => q.id));
        const changed = this.rows.map((r) =>
          r.room === s.id && r.state === "held" && remove.has(r.id) && !remaining.has(r.id)
            ? redact(r, "dismissed")
            : r,
        );
        for (let order = 0; order < next.length; order++) {
          const q = next[order],
            i = changed.findIndex((row) => row.id === q.id);
          if (this.typed.has(q.id)) continue;
          const before = changed[i];
          // Without its record it is of a device that is gone. It is nobody else's now.
          requireThat(before || !remove.has(q.id), 409, "taskChanged");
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
            ...this.row(s, before?.device ?? from(q.id), q.id, "held", q.text),
            order,
            created: before?.created ?? q.at,
            ...(before ? { submittedAt: before.submittedAt } : {}),
            queuedAt: before ? (before.queuedAt ?? before.created) : this.now(),
          };
          if (i >= 0) changed[i] = row;
          else changed.push(row);
        }
        this.change(changed);
      },
      dispatch: (p, queued, keepText) => {
        if (this.typed.has(p.id)) return requireThat(!this.blocked, 503, "taskStorage");
        const i = this.rows.findIndex((r) => r.id === p.id),
          previous = this.rows[i],
          stamp = previous?.device ?? from(p.id);
        if (queued)
          requireThat(
            previous?.room === s.id && previous?.state === "held" && previous.scope === s.workScope,
            409,
            "taskChanged",
          );
        else if (previous)
          requireThat(
            this.dispatching === p.id &&
              !!previous.assignment &&
              previous.room === s.id &&
              previous.scope === s.workScope &&
              previous.state === "unsent" &&
              previous.text === p.text,
            409,
            "taskChanged",
          );
        const q = this.row(s, stamp, p.id, "sending", keepText ? p.text : undefined);
        if (previous) {
          q.created = previous.created;
          q.submittedAt = previous.submittedAt;
          if (queued) q.queuedAt = previous.queuedAt ?? previous.at;
          q.assignment = previous.assignment;
        }
        q.sentAt = q.at;
        // Steering belongs to the turn already in progress. A new follow-up
        // may be dispatched while the previous turn's completion settles.
        const task = s.taskState;
        if (task.working && task.start) {
          q.start = task.start;
          q.steering = true;
        }
        const next = this.rows.slice();
        if (i >= 0) next[i] = q;
        else next.push(q);
        this.change(next);
      },
      reply: (id, seen) => {
        const row = this.rows.find((x) => x.id === id && x.room === s.id);
        if (!row || !["sending", "uncertain"].includes(row.state)) return;
        const at = this.now();
        this.saveOutcome(
          this.rows.map((x) =>
            x === row
              ? { ...x, state: seen ? "observed" : "uncertain", at, acknowledgedAt: seen ? at : undefined }
              : x,
          ),
        );
      },
    };
  }
  event(e: Activity, ticket?: string, session?: Session) {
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
          ...pauseMarks(q, e),
          state: done ? "uncertain" : "sending",
          at: this.now(),
          start: e.start,
          steps: e.steps,
        };
      const state: WorkState = done ? (e.kind as WorkState) : e.kind === "waiting" ? "waiting" : "running";
      return {
        ...(state === "finished" ? redact(q, state) : q),
        ...pauseMarks(q, e),
        state,
        at: this.now(),
        start: e.start,
        steps: e.steps,
        ticket: ticket ?? q.ticket,
        ...(state === "finished" && q.assignment && session?.id === q.room && session.workScope === q.scope
          ? { replyId: session.assignmentReply(q.id) }
          : {}),
      };
    });
    if (dirty) this.saveOutcome(next);
  }
  // Validate every part before entering this synchronous section. Persist
  // all "unsent" rows together. The normal journal advances exactly one
  // row before each send, even when the process goes away mid-batch.
  private groupReceipt(id: string, rows: Row[], size: number, reused: boolean): TeamReceipt {
    const unsent = rows.filter((r) => r.state === "unsent").length;
    const unknown =
      size - rows.length + rows.filter((r) => r.state === "uncertain" || r.state === "dismissed").length;
    return { id, reused, submitted: size - unknown - unsent, unknown, unsent };
  }
  previous(device: string, plan: Assignment): TeamReceipt | undefined {
    requireThat(!this.blocked, 503, "taskStorage");
    requireThat(this.trusted(device), 409, "stale");
    const rows = this.rows.filter((r) => r.assignment?.id === plan.id);
    if (!rows.length) return;
    const digest = createHash("sha256").update(JSON.stringify(plan)).digest("hex");
    requireThat(
      rows.every((r) => r.device === device && r.assignment?.digest === digest),
      409,
      "taskChanged",
    );
    return this.groupReceipt(plan.id, rows, plan.parts.length, true);
  }
  assign(
    device: string,
    plan: Assignment,
    sessions: Session[],
    post: (room: Session, id: string, text: string) => void,
    valid: () => boolean,
  ) {
    const prior = this.previous(device, plan);
    if (prior) return prior;
    requireThat(!this.dispatching && valid() && sessions.length === plan.parts.length, 409, "stale");
    const digest = createHash("sha256").update(JSON.stringify(plan)).digest("hex");
    const batch = plan.parts.map((part, index) => {
      const s = sessions[index];
      requireThat(s.id === part.room && s.assignmentMark === part.mark && !!s.journal, 409, "stale");
      const row = this.row(s, device, randomUUID(), "unsent", part.text);
      requireThat(row.text === part.text, 403, "singleOnly");
      row.assignment = {
        id: plan.id,
        title: plan.title,
        index,
        size: plan.parts.length,
        role: part.role,
        digest,
      };
      return row;
    });
    this.change([...this.rows, ...batch]);
    for (let i = 0; i < batch.length; i++) {
      if (this.blocked || !valid() || !this.trusted(device)) break;
      this.dispatching = batch[i].id;
      try {
        post(sessions[i], batch[i].id, plan.parts[i].text);
      } catch {
        // A refused dispatch or lost receipt stops the rest of the batch.
        // Do not roll back or retry any command that may have crossed the socket.
        break;
      } finally {
        this.dispatching = undefined;
      }
    }
    requireThat(!this.blocked, 503, "taskStorage");
    return this.groupReceipt(
      plan.id,
      this.rows.filter((r) => r.assignment?.id === plan.id),
      plan.parts.length,
      false,
    );
  }
  groups(device: string, rooms: Iterable<Session>): WorkGroup[] {
    if (this.blocked || !this.trusted(device)) return [];
    const visible = [...rooms].filter(attachable);
    const groups = new Map<string, WorkGroup>();
    for (const x of this.rows) {
      const a = x.assignment;
      if (!a || x.device !== device || x.state === "dismissed" || x.at <= this.now() - life) continue;
      const match =
        visible.find((s) => s.id === x.room && s.workScope === x.scope) ??
        visible.find((s) => s.workScope === x.scope);
      const group = groups.get(a.id) ?? {
        id: a.id,
        title: a.title,
        created: x.created,
        at: x.at,
        size: a.size,
        members: [],
      };
      const state = live(x) && match?.id !== x.room ? "uncertain" : x.state;
      group.members.push({
        id: x.id,
        room: match?.id,
        label: x.label,
        ref: x.ref,
        role: a.role,
        index: a.index,
        at: x.at,
        steps: x.state === "sending" || x.state === "uncertain" ? 0 : x.steps,
        ticket: x.ticket,
        replyId: match?.id === x.room ? x.replyId : undefined,
        state,
        available: !!x.text,
      });
      group.created = Math.min(x.created, group.created);
      group.at = Math.max(x.at, group.at);
      groups.set(a.id, group);
    }
    return [...groups.values()]
      .sort((a, b) => b.at - a.at)
      .map((g) => ({ ...g, members: g.members.sort((a, b) => a.index - b.index) }));
  }
  receipt(device: string, room: string, tx: string) {
    const q = this.rows.find((x) => x.device === device && x.room === room && x.id === tx);
    if (!q || this.blocked || !this.trusted(device) || q.at <= this.now() - life) return "unknown";
    if (q.state === "held") return "queued";
    if (q.state === "dismissed" || q.state === "unsent") return "cancelled";
    if (q.state === "sending" || q.state === "uncertain") return "unknown";
    return "observed";
  }
  // Only this device's primary prompt for this exact live turn can add
  // receipt times to /progress. Its steering messages keep separate records.
  history(device: string, s: Session, start: number) {
    if (this.blocked || !start || !this.trusted(device) || !attachable(s)) return;
    const row = this.rows.find(
      (x) =>
        x.device === device &&
        x.room === s.id &&
        x.scope === s.workScope &&
        x.start === start &&
        x.at > this.now() - life &&
        !x.steering &&
        !["uncertain", "sending", "dismissed"].includes(x.state),
    );
    return row && taskHistory(row);
  }
  list(device: string, sessions: Iterable<Session>): RecoveryPage {
    const visible = [...sessions].filter(attachable);
    if (this.blocked || !this.trusted(device))
      return { revision: this.revision, unavailable: true, items: [] };
    const items: Checkpoint[] = [];
    for (const x of this.rows) {
      if (x.device !== device || x.at <= this.now() - life || x.state === "dismissed") continue;
      const match =
        visible.find((s) => s.id === x.room && s.workScope === x.scope) ??
        visible.find((s) => s.workScope === x.scope);
      const attached = !!match && match.id === x.room && (x.state !== "held" || match.holds(x.id));
      const state = live(x) && !attached ? "uncertain" : x.state;
      items.push({
        id: x.id,
        state,
        steps: x.state === "sending" || x.state === "uncertain" ? 0 : x.steps,
        label: x.label,
        at: x.at,
        created: x.created,
        room: match?.id,
        ref: x.ref,
        attached,
        history: taskHistory(x),
        order: x.order,
        group: x.state === "held" ? x.room : undefined,
        ticket: x.ticket,
        text: state === "finished" ? undefined : x.text,
      });
    }
    return { revision: this.revision, unavailable: false, items: items.reverse() };
  }
  recoverable(device: string, sessions: Iterable<Session>) {
    if (this.blocked || !this.trusted(device)) return 0;
    // This count goes to every board refresh. No need to project up to
    // 256 private histories, or scan unrelated rooms for every row.
    const visible = new Map<string, Session>([...sessions].filter(attachable).map((s) => [s.id, s]));
    const cutoff = this.now() - life;
    let count = 0;
    for (const x of this.rows) {
      if (x.device !== device || x.at <= cutoff || terminal(x)) continue;
      const s = visible.get(x.room);
      if (
        x.state === "uncertain" ||
        x.state === "unsent" ||
        (x.state === "held" && (s?.workScope !== x.scope || !s.holds(x.id))) ||
        (live(x) && s?.workScope !== x.scope)
      )
        count++;
    }
    return count;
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
