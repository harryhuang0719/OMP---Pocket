import type { DashboardItem } from "../src/work-items.ts";
import type { HubIndex } from "../src/project-hub.ts";
import type { Room } from "./ui.ts";
import { roomRef } from "../src/shared.ts";

// A visit is a snapshot of the actionable rows already on screen. No titles,
// question text, file names, answers or host URLs belong to its work list.
export type Visit = Pick<DashboardItem, "id" | "state" | "ref" | "room" | "waitingKey"> & {
  revision?: number;
  start?: number;
};
export const resultRow = (x: Pick<Visit, "state">) =>
  x.state === "finished" || x.state === "failed" || x.state === "stopped";
export function visitKey(x: Pick<Visit, "id" | "state">) {
  return (resultRow(x) ? "t:" : "r:") + x.id;
}
export function snapshotRow(x: DashboardItem, rooms: Room[]): Visit | undefined {
  const { id, state, ref, room, waitingKey } = x;
  if (!id) return;
  if (resultRow(x)) return (x.unread || x.asks) && ref ? { id, state, ref, room } : undefined;
  if (!["approval", "paused", "question"].includes(state) && !x.asks) return;
  const r = rooms.find((s) => s.id === room);
  if (!r || r.access !== "control" || r.lab || r.stopping || roomRef(r) !== ref || id !== r.id) return;
  // A sent reply can briefly look like a pending approval between polls.
  if (r.question?.sent) return;
  if (state === "question" && (!waitingKey || waitingKey !== r.question?.id)) return;
  if (state === "paused" && !r.queue?.paused) return;
  if (state === "approval" && (!r.waiting || r.question)) return;
  return {
    id,
    state,
    room,
    ref,
    waitingKey,
    revision: state === "paused" ? r.queue?.revision : r.historyRevision,
    start: state === "approval" ? r.progress?.start : undefined,
  };
}

export function beginRound(items: DashboardItem[], current: DashboardItem, rooms: Room[]) {
  const index = items.findIndex((i) => visitKey(i) === visitKey(current));
  if (index < 0 || !snapshotRow(current, rooms)) return [];
  const taken = new Set([visitKey(current)]);
  const next: Visit[] = [];
  // Starting in the middle should still offer the earlier pending rows once.
  for (let n = 1; n < items.length; n++) {
    const entry = items[(index + n) % items.length];
    const key = visitKey(entry);
    if (taken.has(key)) continue;
    taken.add(key);
    const point = snapshotRow(entry, rooms);
    if (point) next.push(point);
  }
  return next;
}

export function matchesPoint(point: Visit, entry: DashboardItem, rooms: Room[]) {
  const fresh = snapshotRow(entry, rooms);
  if (!fresh || fresh.state !== point.state || fresh.id !== point.id || point.ref !== fresh.ref) return false;
  // Ticket IDs refer to results even when an earlier live attachment is gone.
  if (resultRow(point)) return true;
  return (
    fresh.room === point.room &&
    point.waitingKey === fresh.waitingKey &&
    fresh.revision === point.revision &&
    fresh.start === point.start
  );
}

export function remaining(list: Visit[], items: DashboardItem[], rooms: Room[]) {
  const current = new Map(items.map((i) => [visitKey(i), i]));
  return list.flatMap((point) => {
    const i = current.get(visitKey(point));
    return i && matchesPoint(point, i, rooms) ? [{ point, item: i }] : [];
  });
}

// Never use a matching display name to retarget a project. The demo has
// a few synthetic room references that do not exist on a live machine.
export function inProject(id: string, index: HubIndex, ref: string, demo: boolean) {
  if (!id || !ref || !Array.isArray(index?.projects)) return false;
  const owners = index.projects.filter(
    (p) =>
      p.available &&
      ((ref.startsWith("m:") && p.keys.includes(ref.slice(2))) ||
        (demo && (p as { sampleRefs?: string[] }).sampleRefs?.includes(ref))),
  );
  return owners.length === 1 && owners[0].id === id;
}
