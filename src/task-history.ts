import type { WorkState } from "./work-items.ts";
import type { Activity } from "./activity.ts";

// Apart from submission, times come from the host clock. A signed request reaching the
// journal and OMP echoing the matching prompt are different milestones.
type Pause = { kind: "waiting" | "resumed"; at: number; steps: number };
export type HistoryFields = {
  submittedAt?: number;
  queuedAt?: number;
  acknowledgedAt?: number;
  steering?: true;
  pauses?: Pause[];
  clipped?: true;
};
export type Milestone = {
  at: number;
  kind:
    | "submitted"
    | "queued"
    | "received"
    | "echo"
    | "started"
    | "steering"
    | "waiting"
    | "resumed"
    | "finished"
    | "stopped"
    | "failed";
  steps?: number;
};
export type TaskHistory = { events: Milestone[]; clipped?: true };
type Source = HistoryFields & {
  created: number;
  sentAt?: number;
  start?: number;
  state: WorkState;
  at: number;
  steps: number;
};
const pauseLimit = 12;
export function pauseMarks(q: HistoryFields, e: Activity): HistoryFields {
  if (e.kind !== "waiting" && e.kind !== "resumed") return {};
  const marks = q.pauses ?? [];
  if (marks.at(-1)?.kind === e.kind) return {};
  // Store only changes of state. Tool details, prompts, names and replies
  // never enter this list. Nothing extra is written on the poll path.
  const pauses: Pause[] = [...marks, { kind: e.kind, at: e.at, steps: e.steps }];
  if (pauses.length <= pauseLimit) return { pauses };
  return { pauses: pauses.slice(-pauseLimit), clipped: true };
}

export function taskHistory(q: Source): TaskHistory | undefined {
  const events: Milestone[] = [];
  // Use the authenticated client clock only for display and only when
  // it doesn't invert the order of receipt. Never use it for authority.
  if (q.submittedAt && q.submittedAt <= (q.queuedAt ?? q.sentAt ?? q.created))
    events.push({ kind: "submitted", at: q.submittedAt });
  if (q.queuedAt || q.state === "held") events.push({ kind: "queued", at: q.queuedAt ?? q.created });
  if (q.sentAt) events.push({ kind: "received", at: q.sentAt });
  // A start or completion for this room is not proof of receipt. Never
  // attribute it to an unacknowledged phone command. Pre-2.3 records may
  // have a proven final state without an echo timestamp.
  const proven =
    q.acknowledgedAt || ["observed", "running", "waiting", "finished", "failed", "stopped"].includes(q.state);
  if (proven) {
    if (q.acknowledgedAt) events.push({ kind: "echo", at: q.acknowledgedAt });
    if (q.start && q.start >= (q.sentAt ?? q.created) && !q.steering)
      events.push({ kind: "started", at: q.start });
    else if (q.steering && q.sentAt) events.push({ kind: "steering", at: q.sentAt });
    for (const { kind, at, steps } of q.pauses ?? [])
      if (kind === "waiting" || kind === "resumed") events.push({ kind, at, steps });
    if (q.state === "finished" || q.state === "failed" || q.state === "stopped")
      events.push({ kind: q.state, at: q.at, steps: q.steps });
  }
  if (!events.length) return;
  events.sort((a, b) => a.at - b.at);
  return { events, clipped: proven ? q.clipped : undefined };
}
