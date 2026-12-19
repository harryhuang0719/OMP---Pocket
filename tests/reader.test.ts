import { expect, test } from "bun:test";
import { Transcript, type Row } from "../src/transcript.ts";
import { validLocation, validPoint } from "../src/reading.ts";
import { RunLog } from "../src/run-log.ts";
import { pointer, validPlace } from "../web/reader-store.ts";
import { elapsed } from "../web/timeline.ts";
import { CoverKeyboard } from "../web/frame.ts";
const room = crypto.randomUUID();
const line = (text: string, role: Row["role"] = "assistant", at = Date.now()): Row => ({
  id: crypto.randomUUID(),
  text,
  role,
  at,
});
test("locations accept only typed content pointers, never a query, note or file name", async () => {
  const point = await pointer(room, line("A"));
  const q = { op: "locate", epoch: 4, room, point, scope: "e".repeat(64) };
  expect(validLocation(q)).toBe(true);
  expect(validLocation({ ...q, seen: point })).toBe(true);
  expect(validLocation({ ...q, point: { after: point.id } })).toBe(true);
  for (const patch of [
    { point: null },
    { point: [] },
    { point: { after: point.id }, seen: point },
    { scope: "x" },
    { epoch: 0.33 },
    { room: 0 },
    { note: "text" },
    { point: { ...point, text: "x" } },
  ])
    expect(validLocation({ ...q, ...patch })).toBe(false);
  for (const patch of [
    { room: "" },
    { id: "wrong" },
    { stamp: "a".repeat(63) },
    { at: NaN },
    { role: "other" },
    { stamp: [point.stamp] },
  ])
    expect(validPoint({ ...point, ...patch })).toBe(false);
  const place = { point, following: false, seen: point, portion: 0.6, offset: 1, time: Date.now() };
  expect(validPlace(place)).toBe(true);
  for (const patch of [
    { portion: NaN },
    { portion: 1.01 },
    { offset: -1 },
    { time: Date.now() - 7 * 86400000 - 1 },
    { time: Date.now() + 120000 },
  ])
    expect(!!validPlace({ ...place, ...patch })).toBe(false);
});
test("position paging is continuous and never counts receipts, commands or tool calls as new replies", async () => {
  const t = new Transcript(),
    rows = Array.from({ length: 180 }, (_, i) => line(String(i), i % 2 ? "mac" : "assistant"));
  for (const r of rows) t.push(r);
  t.push(line("cmd", "command"));
  t.push(line("tool", "tool"));
  t.push(line("out", "output"));
  const first = await pointer(room, rows[8]),
    last = await pointer(room, rows[167]);
  const a = t.locate(room, first, last)!;
  expect(a.rows).toEqual(rows.slice(8, 48));
  expect(a.unread).toEqual({ count: 12, first: rows[168].id });
  expect(a.more && a.newer).toBe(true);
  expect(t.locate(room, { after: a.rows.at(-1)!.id })?.rows).toEqual(rows.slice(48, 88));
  expect(t.before(a.anchor)?.rows).toEqual(rows.slice(0, 8));
  expect(t.locate(room, { after: crypto.randomUUID() })).toBeUndefined();
  expect(t.locate(room, { ...first, stamp: last.stamp })).toBeUndefined();
  expect(t.locate(room, { ...first, role: "mac" })).toBeUndefined();
  expect(t.locate(room, { ...first, at: 0 })).toBeUndefined();
  expect(t.locate(room, { ...first, id: crypto.randomUUID() })).toBeUndefined();
  a.rows[0].text = "changed";
  expect(t.locate(room, first)!.rows[0].text).toBe("8");
  t.clear();
  expect(t.locate(room, first)).toBeUndefined();
});
test("a long tool-only gap cannot swallow the first unread reply", async () => {
  const t = new Transcript(),
    last = line("before"),
    answer = line("next");
  t.push(last);
  for (let i = 0; i < 90; i++) t.push(line("grep", "tool"));
  t.push(answer);
  const point = await pointer(room, last);
  const page = t.locate(room, point, point);
  expect(page?.anchor).toBe(answer.id);
  expect(page?.unread).toEqual({ first: answer.id, count: 1 });
  expect(page?.more).toBe(true);
  expect(t.locate(room, point)?.anchor).toBe(last.id);
});
test("reattach can resolve only a unique message in the authorized session, never an ambiguous or truncated page", async () => {
  const old = line("one original"),
    point = await pointer(room, old),
    t = new Transcript(),
    next = crypto.randomUUID();
  const match = line(old.text);
  t.push(match);
  expect(t.locate(next, point)?.anchor).toBe(match.id);
  t.push(line(old.text));
  expect(t.locate(next, point)).toBeUndefined();
  t.clear();
  for (let i = 0; i <= Transcript.maxRows; i++) t.push(line(i + ""));
  t.push(match);
  expect(t.truncated).toBe(true);
  expect(t.locate(next, point)).toBeUndefined();
  expect(t.locate(next, await pointer(next, match))?.anchor).toBe(match.id);
  t.clear();
  for (let i = 0; i < 10; i++) t.push(line("界".repeat(10000)));
  expect(t.locate(room, await pointer(room, t.tail()[0]))?.rows).toHaveLength(3);
});
test("parallel calls, clock skew, incomplete tools and per-turn bounds are visible without private details", () => {
  const t = new RunLog();
  t.begin();
  t.start("secret-id", "read", 50);
  t.start("secret-id", "extra", 55);
  t.start("secret-b", "raw/path argument", 60);
  expect(t.executing).toBe("tool");
  t.finish("secret-b", "failed", 40);
  expect(t.executing).toBe("read");
  t.stop(90);
  t.stop(100);
  const a = t.snapshot();
  expect(a.end).toBe(90);
  expect(a.calls).toEqual([
    { name: "read", at: 50, end: 90, state: "interrupted" },
    { name: "tool", at: 60, end: 60, state: "failed" },
  ]);
  expect(JSON.stringify(a)).not.toMatch(/secret|argument/);
  a.calls[0].name = "overwrite";
  expect(t.snapshot().calls[0].name).toBe("read");
  t.begin();
  expect(t.snapshot()).toEqual({ calls: [], skipped: 0 });
  for (let i = 0; i < 93; i++) {
    t.start("key" + i, "tool." + i, i);
    t.finish("key" + i, "done", i + 1);
  }
  expect(t.snapshot().skipped).toBe(13);
  expect(t.snapshot().calls.length).toBe(80);
  expect(t.snapshot().calls[0].name).toBe("tool.13");
  expect(elapsed(6122000)).toBe("102:02");
  expect(elapsed(-500)).toBe("00:00");
});
test("Duo cover rejects unrelated windows and accessory-only keyboard navigation across both orientations", () => {
  const folded = new CoverKeyboard();
  const p = {
    width: 466,
    screenWidth: 466,
    height: 678,
    screenHeight: 678,
    view: 345,
    left: 0,
    right: 84,
    installed: true,
    editing: true,
  };
  const wide = { ...p, width: 678, screenWidth: 678, height: 466, screenHeight: 466, view: 398 };
  // A hardware keyboard and the accessory strip alone need no estimate.
  expect(folded.measure(wide)).toBeUndefined();
  expect(folded.measure({ ...p, view: 610 })).toBeUndefined();
  expect(folded.measure(p)).toBeUndefined();
  expect(folded.measure({ ...wide, view: 133 })).toEqual({ edge: 165, known: false });
  expect(folded.measure(wide)).toEqual({ edge: 165, known: false });
  expect(folded.measure({ ...p, view: 49 })).toEqual({ edge: 305, known: false });
  expect(folded.measure({ ...p, view: 305 })).toBeUndefined();
  expect(folded.measure({ ...wide, view: 93, left: 84, right: 0 })?.edge).toBe(165);
  expect(folded.measure({ ...wide, left: 84, right: 0 })?.edge).toBe(165);
  expect(folded.measure({ ...p, view: 32 })?.edge).toBe(305);
  expect(folded.measure({ ...p, view: 610, editing: false })).toBeUndefined();
  expect(folded.measure({ ...p, view: 610 })).toBeUndefined();
  expect(folded.measure({ ...p, view: 610, touched: true })?.edge).toBe(305);
  // As soon as a real edge arrives, use it rather than the estimate.
  expect(folded.measure({ ...wide, view: 200 })).toBeUndefined();
  expect(folded.measure({ ...wide, view: 466 })).toBeUndefined();
  folded.physicalKey();
  expect(folded.measure(wide)).toBeUndefined();
  expect(folded.measure({ ...wide, touched: true })).toBeUndefined();
  const cold = new CoverKeyboard();
  expect(cold.measure({ ...wide, touched: true })?.edge).toBe(165);
  expect(cold.measure(wide)?.edge).toBe(165);
  expect(cold.measure({ ...p, view: 34 })?.edge).toBe(305);
  expect(cold.measure({ ...wide, view: 94 })?.edge).toBe(165);
  expect(cold.measure({ ...wide, view: 133 })?.edge).toBe(165);
  expect(cold.measure({ ...wide, view: 196 })).toBeUndefined();
  expect(cold.measure({ ...wide, editing: false })).toBeUndefined();
  expect(cold.measure(wide)).toBeUndefined();
  for (const other of [
    { height: 266 },
    { screenWidth: 720 },
    { editing: false },
    { installed: false },
    { right: 50, left: 50 },
    { right: 0 },
    { left: 84 },
    { width: 669, screenWidth: 669, screenHeight: 951, height: 951 },
  ]) {
    const keys = new CoverKeyboard();
    expect(keys.measure(p)).toBeUndefined();
    expect(keys.measure({ ...p, view: 32, ...other })).toBeUndefined();
  }
});
