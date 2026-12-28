import { expect, test } from "bun:test";
import { beginRound, remaining, snapshotRow, inProject } from "../web/round-model.ts";
import type { HubProject } from "../src/project-hub.ts";
import type { DashboardItem } from "../src/work-items.ts";
import type { Room } from "../web/ui.ts";

function row(id: string, state: DashboardItem["state"]): DashboardItem {
  return {
    id,
    room: id,
    ref: "m:aaaaaaaa-0000",
    title: "private heading",
    project: "private path",
    topic: "private content",
    files: 0,
    steps: 0,
    at: 1,
    state,
    ...(state === "question" ? { waitingKey: "q-" + id } : {}),
  };
}
const question = row("prompt", "question"),
  queue = row("p", "paused"),
  approval = row("b", "approval");
const done = { ...row("file", "finished"), unread: true };
const rooms = [question, queue, approval].map((r) => ({
  id: r.id,
  info: { kind: "share", macKey: r.ref.slice(2) },
  access: "control",
  lab: false,
  waiting: r !== queue,
  question: r === question ? { id: r.waitingKey, sent: false } : undefined,
  queue: r === queue ? { revision: 4, paused: "manual", items: [] } : undefined,
  progress: { start: 101, steps: 0 },
})) as unknown as Room[];
test("a round wraps once from the chosen row and contains no display labels", () => {
  const all = [question, queue, approval, done, question, done];
  const seq = beginRound(all, queue, rooms);
  expect(seq.map((x) => x.id)).toEqual(["b", "file", "prompt"]);
  expect(JSON.stringify(seq)).not.toContain("private");
  expect(remaining(seq, [...all].reverse(), rooms).map((x) => x.item.id)).toEqual(["b", "file", "prompt"]);
  expect(beginRound(all, row("other", "ready"), rooms)).toEqual([]);
});
test("new arrivals wait for the next visit, and read or resolved rows fall away", () => {
  const steps = beginRound([question, approval, done], question, rooms);
  const arrived = { ...done, id: "other" };
  const now = remaining(steps, [arrived, approval, { ...done, unread: false }], rooms);
  expect(now.map((x) => x.item.id)).toEqual(["b"]);
  expect(remaining(steps, [arrived, done], [rooms[0]]).map((x) => x.item.id)).toEqual(["file"]);
  expect(remaining(steps, [{ ...done, room: "reconnected" }], [])).toHaveLength(1);
  expect(remaining(steps, [{ ...done, ref: "m:11111111-0000" }], rooms)).toHaveLength(0);
});
test("a result that ends with a question stays in the round after it was opened", () => {
  const asks = { ...done, unread: undefined, asks: true as const };
  const steps = beginRound([question, asks], question, rooms);
  expect(steps.map((x) => x.id)).toEqual(["file"]);
  expect(remaining(steps, [asks], rooms)).toHaveLength(1);
  expect(remaining(steps, [{ ...asks, asks: undefined }], rooms)).toHaveLength(0);
});
test("a newer question or queue revision never inherits the old jump", () => {
  const list = [approval, question, queue],
    steps = beginRound(list, approval, rooms);
  const updated = rooms.map((r) => ({
    ...r,
    question: r.question ? { ...r.question, id: "updated" } : undefined,
    queue: r.queue ? { ...r.queue, revision: 5 } : undefined,
  }));
  expect(remaining(steps, list, updated)).toHaveLength(0);
  expect(remaining(steps, [{ ...question, waitingKey: "new" }, queue], rooms).map((q) => q.item.id)).toEqual([
    "p",
  ]);
  expect(
    remaining(
      steps,
      list,
      rooms.map((r) => ({ ...r, historyRevision: 8 })),
    ).map((q) => q.item.id),
  ).toEqual(["p"]);
});
test("only a live control grant can be a question, approval or paused queue destination", () => {
  for (const updates of [
    { lab: true },
    { access: "view" as const },
    { stopping: true },
    { info: undefined },
  ]) {
    const other = rooms.map((r) => ({ ...r, ...updates }));
    for (const item of [question, queue, approval]) expect(snapshotRow(item, other)).toBeUndefined();
  }
  expect(snapshotRow({ ...question, state: "approval" }, rooms)).toBeUndefined();
  expect(
    snapshotRow(
      question,
      rooms.map((r) => ({ ...r, question: r.question ? { ...r.question, sent: true } : undefined })),
    ),
  ).toBeUndefined();
  expect(
    remaining(
      beginRound([done, approval], done, rooms),
      [approval],
      rooms.map((r) => ({ ...r, progress: { start: 105, steps: 1 } })),
    ),
  ).toHaveLength(0);
});
test("no jump by name, missing identifier, ambiguous key, unregistered folder or an offline demo alias on a host", () => {
  const row = (id: string): HubProject => ({ id, available: true, name: "Same", keys: ["aaaa"] });
  const extra = { ...row("one"), sampleRefs: ["w:aaa"] };
  const index = { projects: [extra] };
  expect(inProject("one", index, "m:aaaa", false)).toBeTrue();
  expect(inProject("Same", index, "m:aaaa", false)).toBeFalse();
  expect(inProject("one", index, "", false)).toBeFalse();
  expect(inProject("one", index, "w:aaa", false)).toBeFalse();
  expect(inProject("one", index, "w:aaa", true)).toBeTrue();
  expect(inProject("one", { projects: [extra, row("two")] }, "m:aaaa", false)).toBeFalse();
  expect(inProject("one", { projects: [{ ...extra, available: false }] }, "m:aaaa", false)).toBeFalse();
});
