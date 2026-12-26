import { expect, test } from "bun:test";
import { Transcript, type Row } from "../src/transcript.ts";
import { validLocation, validPoint } from "../src/reading.ts";
import { RunLog } from "../src/run-log.ts";
import { pointer, validPlace } from "../web/reader-store.ts";
import { elapsed } from "../web/timeline.ts";
import { CoverKeyboard, HingeKeyboard } from "../web/frame.ts";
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
  expect(validLocation({ ...q, mode: "count" })).toBe(true);
  expect(validLocation({ ...q, mode: "place", seen: point })).toBe(true);
  expect(validLocation({ ...q, seen: point })).toBe(true);
  expect(validLocation({ ...q, point: { after: point.id } })).toBe(true);
  for (const patch of [
    { point: null },
    { mode: "text" },
    { mode: "place" },
    { mode: "count", seen: point },
    { mode: "count", point: { after: point.id } },
    { mode: "place", seen: point, point: { after: point.id } },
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
  const place = t.locate(room, point, point, true);
  expect(place?.anchor).toBe(last.id);
  expect(place?.unread).toEqual({ first: answer.id, count: 1 });
  expect(t.changes(room, point)).toEqual({ through: answer.id, unread: { first: answer.id, count: 1 } });
  expect(t.changes(room, { ...point, stamp: "c".repeat(64) })).toBeUndefined();
  expect(t.changes(room, { ...point, id: crypto.randomUUID() })).toBeUndefined();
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

test("deep scroll anchors avoid querying layout for every preceding line", async () => {
  const { readAnchor } = await import("../web/viewport.ts");
  let measures = 0;
  const children = Array.from({ length: 4096 }, (_, i) => ({
    dataset: { row: "r" + i },
    classList: { contains: (s: string) => s === "line" },
    getBoundingClientRect() {
      measures++;
      const top = 52 + (i - 3760) * 30 - 5;
      return { top, bottom: top + 24, height: 24 };
    },
  }));
  const sample = {
    getBoundingClientRect: () => ({ top: 52 }),
    scrollTop: 91823,
    querySelector: (query: string) => (query === "#entries" ? { children } : null),
  } as unknown as HTMLElement;
  expect(readAnchor(sample)).toEqual({ id: "r3760", offset: 0, portion: 5 / 24, fallback: 91823 });
  expect(measures).toBeLessThan(20);
});

test("active counts are local on an overlapping tail, and stale count responses cannot cross a room change", async () => {
  const { arrivals } = await import("../web/arrivals.ts");
  const first = line("before", "phone");
  let visible = [first],
    calls = 0;
  const started = Promise.withResolvers<void>(),
    pending = Promise.withResolvers<import("../src/reading.ts").Changes>();
  const counts = arrivals({
    rows: () => visible,
    count: () => {
      calls++;
      started.resolve();
      return pending.promise;
    },
    changed: () => {},
  });
  counts.clear(visible);
  visible.push(line("read  1 ms", "tool"));
  counts.observe(room, false);
  expect(counts.mark()).toBeUndefined();
  const answer = line("new");
  visible.push(answer, line("info", "output"));
  counts.observe(room, false);
  counts.observe(room, false);
  expect(counts.mark()).toEqual({ first: answer.id, count: 1 });
  expect(calls).toBe(0);
  visible = [line("after 60")];
  counts.observe(room, false);
  await started.promise;
  expect(calls).toBe(1);
  const tail = visible[0];
  counts.clear([]);
  pending.resolve({ through: tail.id, unread: { first: answer.id, count: 92 } });
  await pending.promise;
  await Promise.resolve();
  expect(counts.mark()).toBeUndefined();
  expect(counts.base()).toBeUndefined();
  visible = [line("different session")];
  counts.observe(crypto.randomUUID(), false);
  expect(counts.mark()).toBeUndefined();
});

test("a reset invalidates earlier locations and changes the page generation", async () => {
  const t = new Transcript(),
    old = line("same words");
  t.push(old);
  const seen = await pointer(room, old),
    rev = t.generation;
  t.clearTail();
  t.push(line(old.text));
  expect(t.generation).toBeGreaterThan(rev);
  expect(t.changes(room, seen)).toBeUndefined();
  const change = t.generation;
  t.clear();
  expect(t.generation).toBeGreaterThan(change);
});

test("a second full window during a count refreshes the same reading boundary without polling", async () => {
  const { arrivals } = await import("../web/arrivals.ts");
  const before = line("before"),
    first = line("first unseen"),
    second = line("next tail");
  let visible = [before];
  const started = Promise.withResolvers<void>(),
    inFlight = Promise.withResolvers<import("../src/reading.ts").Changes>(),
    done = Promise.withResolvers<void>();
  const points: string[] = [];
  const counts = arrivals({
    rows: () => visible,
    count: async (point) => {
      if ("start" in point) throw Error("expected an existing row");
      points.push(point.id);
      if (points.length === 1) {
        started.resolve();
        return inFlight.promise;
      }
      return { through: second.id, unread: { first: first.id, count: 170 } };
    },
    changed: () => done.resolve(),
  });
  counts.clear(visible);
  visible = [first];
  counts.observe(room, false);
  await started.promise;
  visible = [second];
  counts.observe(room, false);
  inFlight.resolve({ through: first.id, unread: { first: first.id, count: 84 } });
  await done.promise;
  expect(counts.mark()).toEqual({ first: first.id, count: 170 });
  counts.observe(room, false);
  expect(points).toEqual([before.id, before.id]);
});
test("an empty reading cursor is bounded to this session and history generation", async () => {
  const { validPosition } = await import("../web/reader-store.ts");
  const query = { op: "locate", room, epoch: 4, scope: "e".repeat(64), point: { start: 0 }, mode: "count" };
  expect(validLocation(query)).toBe(true);
  for (const patch of [
    { point: { start: -1 } },
    { point: { start: "0" } },
    { point: { start: 0.1 } },
    { point: { start: 0, path: "x" } },
    { mode: "place" },
    { mode: undefined },
    { seen: await pointer(room, line("A")) },
  ])
    expect(validLocation({ ...query, ...patch })).toBe(false);
  const value = { empty: room, revision: 0, time: Date.now() };
  expect(validPosition(value)).toBe(true);
  for (const patch of [
    { empty: "unknown" },
    { revision: -1 },
    { revision: 1.2 },
    { text: "do not store this" },
    { time: Date.now() - 8 * 86400000 },
  ])
    expect(validPosition({ ...value, ...patch })).toBe(false);
  const t = new Transcript();
  expect(t.changes(room, { start: 0 })).toBeUndefined();
  const tool = line("discard receipt", "tool");
  t.push(tool);
  expect(t.changes(room, { start: 0 })).toEqual({ through: tool.id });
  const first = line("do not include body", "mac");
  t.push(first);
  for (let i = 0; i < 83; i++) t.push(line("a" + i));
  const result = t.changes(room, { start: 0 })!;
  expect(result.unread).toEqual({ first: first.id, count: 84 });
  expect(result.initial).toEqual(await pointer(room, first));
  expect(JSON.stringify(result)).not.toContain(first.text);
  expect(JSON.stringify(result)).not.toContain("rows");
  expect(result.through).toEqual(t.tail().at(-1)!.id);
  t.clear();
  t.push(line("new data"));
  expect(t.changes(room, { start: 0 })).toBeUndefined();
  const generation = t.generation;
  for (let i = 0; i < Transcript.maxRows; i++) t.push(line(String(i)));
  expect(t.changes(room, { start: generation })).toBeUndefined();
});
test("switching rooms preserves unread boundaries and ignores tool-only updates", async () => {
  const { roomReadings } = await import("../web/room-readings.ts");
  type Window = import("../web/ui.ts").Room;
  const a = crypto.randomUUID(),
    b = crypto.randomUUID();
  const one = { id: a, rows: [line("original")] } as Window;
  const two = { id: b, rows: [] } as unknown as Window;
  let selected = a,
    active = true,
    network = 0;
  const manager = roomReadings({
    scope: (s) => (active ? s.id : ""),
    selected: () => selected,
    load: async () => undefined,
    count: async () => {
      network++;
      return undefined;
    },
    changed: () => {},
  });
  const windows = [one, two];
  manager.sync(windows, true);
  expect(manager.badges().size).toBe(0);
  const first = line("first");
  two.rows.push(
    first,
    line("tool", "tool"),
    line("result", "output"),
    line("/status", "command"),
    line("next", "mac"),
  );
  manager.sync(windows, true);
  expect([...manager.badges()]).toEqual([[b, 2]]);
  expect(manager.first(b)).toBe(first.id);
  selected = b;
  const tracker = manager.sync(windows, true)!;
  expect(tracker.inclusive()).toBeTrue();
  expect(tracker.mark()).toEqual({ first: first.id, count: 2 });
  one.rows.push(line("file", "tool"), line("info", "output"));
  manager.sync(windows, true);
  expect(manager.badges().has(a)).toBeFalse();
  one.rows.push(line("new back", "phone"));
  manager.sync(windows, true);
  expect([...manager.badges()]).toEqual([
    [a, 1],
    [b, 2],
  ]);
  selected = a;
  manager.sync(windows, true);
  expect(manager.badges().get(b)).toBe(2);
  tracker.clear(two.rows);
  expect(manager.first(b)).toBeUndefined();
  active = false;
  manager.sync(windows, true);
  expect(manager.badges().size).toBe(0);
  expect(manager.first(a)).toBeUndefined();
  expect(network).toBe(0);
});
test("reopening uses local positions first and cancels pending background counts on transfer", async () => {
  const { roomReadings } = await import("../web/room-readings.ts");
  type Window = import("../web/ui.ts").Room;
  const rows = Array.from({ length: 4 }, () => line("tail"));
  const windows = rows.map((r) => ({ id: crypto.randomUUID(), rows: [r], earlier: true }) as Window);
  const source = line("read");
  const positions = await Promise.all(
    windows.map(async (w, i) => {
      const seen = await pointer(w.id, i === 1 ? w.rows[0] : source);
      return { point: seen, seen, time: Date.now(), following: true, portion: 0, offset: 0 };
    }),
  );
  const started = Promise.withResolvers<void>();
  const task = Promise.withResolvers<import("../src/reading.ts").Changes>();
  let active = true;
  const requests: string[] = [];
  let signal: AbortSignal | undefined;
  const manager = roomReadings({
    selected: () => windows[0].id,
    scope: (r) => (active ? r.id : ""),
    changed: () => {},
    load: async (id) => positions[windows.findIndex((w) => w.id === id)],
    count: async (id, _scope, _point, s) => {
      requests.push(id);
      signal = s;
      started.resolve();
      return task.promise;
    },
  });
  manager.sync(windows, false);
  expect(requests).toHaveLength(0);
  manager.sync(windows, true);
  await started.promise;
  await Bun.sleep(5);
  expect(requests).toEqual([windows[2].id]);
  expect(signal?.aborted).toBe(false);
  active = false;
  manager.sync(windows, true);
  expect(signal?.aborted).toBe(true);
  task.resolve({ through: rows[2].id, unread: { first: source.id, count: 74 } });
  await Bun.sleep(5);
  expect(manager.badges().size).toBe(0);
  expect(requests).toHaveLength(1);
  expect(manager.first(windows[2].id)).toBeUndefined();
});
test("a delayed saved position cannot repopulate a removed or replaced session", async () => {
  const { roomReadings } = await import("../web/room-readings.ts");
  type Window = import("../web/ui.ts").Room;
  const prior = line("old");
  const a = { id: crypto.randomUUID(), rows: [prior, line("new")] } as Window;
  const slot = Promise.withResolvers<import("../web/reader-store.ts").Position>();
  const manager = roomReadings({
    scope: (w) => w.id,
    selected: () => "",
    load: () => slot.promise,
    count: async () => {
      throw Error("removed");
    },
    changed: () => {},
  });
  manager.sync([a], true);
  manager.sync([], true);
  const point = await pointer(a.id, prior);
  slot.resolve({ point, seen: point, time: Date.now(), following: true, offset: 0, portion: 0 });
  await Bun.sleep(2);
  expect(manager.badges().size).toBe(0);
  const replacement = { ...a, historyRevision: 2, rows: [line("replacement")] };
  manager.sync([replacement], true);
  await Bun.sleep(2);
  expect(manager.first(a.id)).toBeUndefined();
});
test("Safari can return a negative viewport through an actual display transition", () => {
  const k = new HingeKeyboard();
  expect(k.measure(382, 580, 311)).toBeUndefined();
  expect(k.measure(951, 537, -132)).toBe(187);
  expect(k.measure(951, 561, 493)).toBe(261);
  expect(k.measure(951, 561, 494)).toBe(261);
  expect(k.measure(669, 819, 406)).toBeUndefined();
  expect(k.measure(951, 537, 207)).toBeUndefined();
  expect(k.measure(382, 580, 144)).toBe(311);
  expect(k.measure(382, 580, 295)).toBeUndefined();
  expect(k.measure(951, 537, -132)).toBe(207);
  expect(k.measure(382, 580, 144)).toBe(295);
  k.reset();
  expect(k.measure(951, 537, -132)).toBeUndefined();
});
test("Duo Home Screen preserves the keyboard through closed, open, portrait and back", () => {
  const k = new HingeKeyboard();
  expect(k.measure(466, 678, 345)).toBeUndefined();
  expect(k.measure(951, 669, 0)).toBe(319);
  expect(k.measure(951, 669, 374)).toBeUndefined();
  expect(k.measure(466, 678, 212)).toBe(345);
  expect(k.measure(951, 669, 0)).toBe(374);
  expect(k.measure(669, 951, 883)).toBe(525);
  expect(k.measure(669, 951, 572)).toBeUndefined();
  expect(k.measure(669, 951, 883)).toBe(572);
  expect(k.measure(951, 669, 601)).toBe(374);
  expect(k.measure(466, 678, 610)).toBe(345);
  k.reset();
  expect(k.measure(466, 678, 610)).toBeUndefined();
  expect(k.measure(951, 669, 601)).toBeUndefined();
  expect(k.measure(669, 951, 883)).toBeUndefined();
  expect(k.measure(669, 951, NaN)).toBeUndefined();
});
test("ordinary rotations, blurred fields, pinched or unrelated windows cannot borrow a keyboard", () => {
  const k = new HingeKeyboard();
  k.measure(466, 678, 345);
  expect(k.measure(678, 466, 65)).toBeUndefined();
  expect(k.measure(382, 580, 144)).toBeUndefined();
  expect(k.measure(951, 420, 0)).toBeUndefined();
  expect(k.measure(390, 844, -10)).toBeUndefined();
  expect(k.measure(1024, 768, 0)).toBeUndefined();
  k.reset();
  k.measure(951, 669, 374);
  expect(k.measure(669, 951, 883)).toBeUndefined();
  expect(k.measure(466, 678, 212)).toBeUndefined();
  expect(k.measure(951, 669, 0)).toBe(374);
  k.reset();
  expect(k.measure(951, 669, 0)).toBeUndefined();
});

test("a cover edit followed by a zero-height unfold and short portrait keeps the keyboard boundary", () => {
  const k = new HingeKeyboard();
  expect(k.measure(669, 951, 175)).toBeUndefined();
  expect(k.measure(466, 678, 306)).toBeUndefined();
  expect(k.measure(951, 669, 0)).toBe(319);
  expect(k.measure(669, 951, 175)).toBe(525);
  expect(k.measure(669, 951, 176)).toBe(525);
  expect(k.measure(669, 951, 538)).toBeUndefined();
  expect(k.measure(951, 669, 337)).toBeUndefined();
  expect(k.measure(669, 951, 176)).toBe(538);
  expect(k.measure(669, 951, 951)).toBeUndefined();
  expect(k.measure(466, 678, 472)).toBe(306);
  expect(k.measure(466, 678, 212)).toBe(306);
  expect(k.measure(466, 678, 345)).toBeUndefined();
  expect(k.measure(669, 820, 176)).toBeUndefined();
  expect(k.measure(668, 951, 176)).toBeUndefined();
  k.reset();
  expect(k.measure(669, 951, 176)).toBeUndefined();
  k.measure(382, 580, 311);
  k.measure(951, 537, -132);
  expect(k.measure(669, 951, 176)).toBeUndefined();
});

test("a new field on the open display can return to a stale cover height", () => {
  const k = new HingeKeyboard();
  k.measure(669, 951, 533);
  k.measure(951, 669, 337);
  k.measure(951, 669, 464);
  expect(k.measure(466, 678, 473)).toBe(305);
  expect(k.measure(466, 678, 610)).toBe(305);
  expect(k.measure(466, 678, 212)).toBe(305);
  expect(k.measure(466, 678, 345)).toBeUndefined();
  expect(k.measure(466, 678, 212)).toBe(345);
  k.reset();
  expect(k.measure(466, 678, 212)).toBeUndefined();
});

test("Duo Safari with a tab strip sometimes reports part of the keyboard as visible after unfolding", () => {
  const k = new HingeKeyboard();
  // Positions observed during one uninterrupted edit with two Safari tabs.
  // The surface that is actually touchable ends before the accessory bar.
  expect(k.measure(382, 580, 271)).toBeUndefined();
  expect(k.measure(951, 537, -132)).toBe(187);
  expect(k.measure(382, 580, 144)).toBe(271);
  expect(k.measure(951, 537, 381)).toBe(187);
  expect(k.measure(951, 537, 434)).toBe(187);
  expect(k.measure(951, 537, 207)).toBeUndefined();
  expect(k.measure(951, 537, 381)).toBe(207);
  expect(k.measure(951, 537, 537)).toBeUndefined();
  k.reset();
  expect(k.measure(951, 537, 381)).toBeUndefined();
  expect(k.measure(382, 580, 580)).toBeUndefined();
  expect(k.measure(951, 537, 381)).toBeUndefined();
  k.reset();
  expect(k.measure(466, 678, 345)).toBeUndefined();
  expect(k.measure(951, 669, 513)).toBeUndefined();
  expect(k.measure(951, 537, 381)).toBeUndefined();
  k.reset();
  k.measure(382, 580, 271);
  expect(k.measure(951, 585, 429)).toBeUndefined();
  expect(k.measure(1024, 768, 612)).toBeUndefined();
});

test("Safari can report only the top toolbar during the first Duo unfold", () => {
  const k = new HingeKeyboard();
  // Safari on the folded cover, then an intermediate content box, followed
  // by the full-width inner display. The keyboard remains docked.
  expect(k.measure(382, 580, 271)).toBeUndefined();
  expect(k.measure(867, 513, 271)).toBeUndefined();
  expect(k.measure(951, 513, 494, 596)).toBe(246);
  expect(k.measure(951, 513, 494, 596)).toBe(246);
  expect(k.measure(951, 513, 493, 596)).toBe(246);
  expect(k.measure(951, 513, 183)).toBeUndefined();
  expect(k.measure(951, 513, 494, 596)).toBe(183);
  expect(k.measure(951, 513, 513, 596)).toBeUndefined();

  k.reset();
  // Do not infer a keyboard on first focus or after a change of field.
  expect(k.measure(951, 513, 494, 596)).toBeUndefined();
  k.measure(382, 580, 580);
  expect(k.measure(951, 513, 494, 596)).toBeUndefined();
  k.reset();
  k.measure(382, 580, 271);
  expect(k.measure(951, 513, 494, 513)).toBeUndefined();
  expect(k.measure(951, 513, 494)).toBeUndefined();
  expect(k.measure(951, 585, 566, 668)).toBeUndefined();
  expect(k.measure(951, 669, 650, 669)).toBeUndefined();
  expect(k.measure(1024, 513, 494, 596)).toBeUndefined();
  // A 356px transition can replace the old cover clearance. With two
  // tabs, that short clearance would put Submit under the accessory bar.
  k.reset();
  k.measure(382, 580, 356);
  expect(k.measure(951, 537, 469, 620)).toBe(187);
});
