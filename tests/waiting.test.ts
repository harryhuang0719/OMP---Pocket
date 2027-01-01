// "Who is waiting for me": what waits, what counts as seen, and that old replies never come as a burst.
import { afterEach, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  linkSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import * as fs from "node:fs";
import { join } from "node:path";
import { scratchRoot } from "./scratch.mjs";
import { Waiting, waitingStore, type MarksStore } from "../src/waiting.ts";
import {
  isWaitingKey,
  sessionCode,
  waitingKey,
  type Candidate,
  type FreshReply,
  type WaitingSource,
} from "../src/waiting-types.ts";

const MINUTE = 60_000,
  HOUR = 60 * MINUTE,
  DAY = 24 * HOUR;
const start = Date.UTC(2026, 11, 31, 9);

const folders: string[] = [];
function folder() {
  const path = mkdtempSync(join(scratchRoot(), "opk-waiting-"));
  folders.push(path);
  return path;
}
afterEach(() => {
  for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true });
});

// One reply of one session. The time is said in minutes before `start`, or after it when negative.
function reply(session: string, ago = 0, more: Partial<Candidate> = {}, source: WaitingSource = "omp") {
  const at = start - ago * MINUTE;
  return {
    key: waitingKey(source, session, String(at)),
    source,
    name: session,
    state: "finished",
    at,
    ...more,
  } as Candidate;
}
// A list with a clock that the test moves. Both sources were first read 8 days ago, unless it is
// fresh: started at `start`, or at the time given.
function bench(o: { store?: MarksStore; fresh?: boolean | number } = {}) {
  const clock = { now: o.fresh === true ? start : o.fresh || start - 8 * DAY };
  let told = 0;
  const fresh: FreshReply[] = [];
  const w = new Waiting({
    now: () => clock.now,
    store: o.store,
    changed: () => told++,
    fresh: (reply) => fresh.push(reply),
  });
  if (!o.fresh) {
    w.offer("omp", { candidates: [] });
    w.offer("codex", { candidates: [] });
    clock.now = start;
  }
  const names = () => w.list().map((x) => x.name);
  const unseen = () =>
    w
      .list()
      .filter((x) => !x.seen)
      .map((x) => x.name);
  return { w, clock, names, unseen, fresh, told: () => told };
}
// Pocket looks at a source every four minutes, and there is nothing new.
function watches(b: ReturnType<typeof bench>, source: WaitingSource, from: number, to: number) {
  for (let at = from; at < to; at += 4 * MINUTE) {
    b.clock.now = at;
    b.w.offer(source, { candidates: [] });
  }
  b.clock.now = to;
  b.w.offer(source, { candidates: [] });
}

test("the list holds what each source offers, the newest first, and an equal time keeps one order", () => {
  const { w, names } = bench();
  w.offer("omp", { candidates: [reply("old", 30), reply("new", 1)] });
  w.offer("codex", { candidates: [reply("codex", 10, {}, "codex")] });
  expect(names()).toEqual(["new", "codex", "old"]);
  // The next look of a source replaces what it offered before, and nothing of the other.
  w.offer("omp", { candidates: [reply("next", 5)] });
  expect(names()).toEqual(["next", "codex"]);
  const twins = ["a", "b", "c", "d", "e"].map((name) => reply(name, 2));
  const byKey = twins.toSorted((x, y) => (x.key < y.key ? -1 : 1)).map((x) => x.name);
  w.offer("omp", { candidates: twins });
  expect(names()).toEqual([...byKey, "codex"]);
  w.offer("omp", { candidates: twins.toReversed() });
  expect(names()).toEqual([...byKey, "codex"]);
});

test("a row carries what a list may show, and never the session behind it", () => {
  const { w } = bench();
  const full = reply("full", 3, {
    line: "Three differences.",
    ask: "Which one?",
    state: "question",
    canReply: true,
  });
  const bare = reply("bare", 4);
  w.offer("omp", { candidates: [{ ...full, session: "session-1" }, bare] });
  const { key, at } = full;
  expect(w.list()).toEqual([
    {
      key,
      source: "omp",
      name: "full",
      state: "question",
      at,
      line: "Three differences.",
      ask: "Which one?",
      seen: false,
      canReply: true,
    },
    {
      key: bare.key,
      source: "omp",
      name: "bare",
      state: "finished",
      at: bare.at,
      seen: false,
      canReply: false,
    },
  ]);
  // A session of Codex is the id of its thread.
  w.offer("codex", { candidates: [reply("codex", 5, { session: "thread-1" }, "codex")] });
  expect(w.list("codex")).toHaveLength(1);
  expect(JSON.stringify(w.list())).not.toMatch(/session-1|thread-1/);
  // What a caller does with its copy stays with the caller.
  w.list()[0].name = "changed";
  expect(w.list()[0].name).toBe("full");
});

test("at most 12 rows, those not seen first; the count goes on above that", () => {
  const { w, names, unseen } = bench();
  const many = Array.from({ length: 15 }, (_, n) => reply("s" + n, n + 1));
  w.offer("omp", { candidates: [...many, reply("newest", 0, { seen: true })] });
  expect(names()).toEqual(many.slice(0, 12).map((x) => x.name));
  expect(w.count()).toBe(15);
  // How many there are, with or without a place among the twelve.
  expect([w.size(), w.size("omp"), w.size("codex")]).toEqual([16, 16, 0]);
  w.offer("omp", { candidates: [...many.slice(0, 3), reply("newest", 0, { seen: true })] });
  expect(names()).toEqual(["s0", "s1", "s2", "newest"]);
  expect(unseen()).toEqual(["s0", "s1", "s2"]);
  expect([w.count(), w.size()]).toEqual([3, 4]);
});

test("fourteen that the owner has all seen are fourteen, for a day", () => {
  const { w, clock } = bench();
  const many = Array.from({ length: 14 }, (_, n) => reply("s" + n, n + 1, {}, "codex"));
  w.offer("codex", { candidates: many });
  w.look(many.map((x) => x.key));
  expect([w.list("codex").length, w.count("codex"), w.size("codex")]).toEqual([12, 0, 14]);
  clock.now = start + DAY - 10 * MINUTE;
  expect(w.size("codex")).toBe(10);
  clock.now = start + DAY;
  expect(w.size("codex")).toBe(0);
});

test("a seen reply leaves the list after 24 hours, one that nobody saw after 7 days", () => {
  const { w, clock, names } = bench();
  const seen = reply("seen", 0, { seen: true }),
    unseen = reply("unseen");
  w.offer("omp", { candidates: [seen, unseen] });
  clock.now = start + DAY;
  expect(names()).toEqual(["unseen", "seen"]);
  clock.now++;
  expect(names()).toEqual(["unseen"]);
  expect(w.count()).toBe(1);
  clock.now = start + 7 * DAY;
  expect(names()).toEqual(["unseen"]);
  clock.now++;
  expect(names()).toEqual([]);
  expect(w.count()).toBe(0);
});

test("a reply is on offer also when it has no place in the list", () => {
  const { w, names } = bench();
  const old = reply("old", 30 * 60, {}, "codex"),
    many = Array.from({ length: 13 }, (_, n) => reply("codex" + n, n, {}, "codex")),
    window = reply("window", 5);
  const offered = (...all: Candidate[]) => all.map((c) => w.offers("codex", c.key));
  w.offer("omp", { candidates: [window] });
  w.offer("codex", { candidates: [...many, old] });
  w.look([old.key, many[12]!.key]);
  expect(names()).not.toContain("old");
  expect(names()).not.toContain("codex12");
  // Of the source that is asked for, and of what it offers now.
  expect(offered(many[0]!, many[12]!, old, window)).toEqual([true, true, true, false]);
  expect(w.offers("omp", window.key)).toBeTrue();
  expect(offered(reply("other", 1, {}, "codex"))).toEqual([false]);
  w.offer("codex", { candidates: [old] });
  expect(offered(many[0]!, old)).toEqual([false, true]);
  w.offer("codex", { unreadable: "mode:folder" });
  expect(offered(old)).toEqual([false]);
});

// Pocket closes the windows that it started once they are idle. A reply that nobody has seen holds its
// window for four hours. What is asked is the session, as OMP names it.
test("a reply that nobody has seen holds its session for four hours, listed or not", () => {
  const { store } = memory();
  const { w, clock, names } = bench({ store });
  const of = (session: string, ago: number) => reply(session, ago, { session });
  const young = of("young", 1),
    old = of("old", 4 * 60),
    seen = of("seen", 1),
    all = { candidates: [young, old, seen] };
  const holds = (list = w) => ["young", "old", "seen", "other", "codex0"].map((s) => list.holds(s));
  w.offer("omp", all);
  // Twelve newer ones take the list. A reply of Codex has no window of Pocket.
  w.offer("codex", {
    candidates: Array.from({ length: 12 }, (_, n) =>
      reply("codex" + n, 0, { session: "codex" + n }, "codex"),
    ),
  });
  w.look([seen.key]);
  expect(names()).not.toContain("young");
  expect(holds()).toEqual([true, false, false, false, false]);
  // A look that is taken back counts again.
  w.look([seen.key], false);
  expect(holds()).toEqual([true, false, true, false, false]);
  // The four hours begin when the reply was finished. A start of Pocket does not begin them anew.
  clock.now = young.at + 4 * HOUR - 1;
  const again = bench({ store, fresh: clock.now });
  again.w.offer("omp", all);
  expect(holds(again.w)).toEqual([true, false, true, false, false]);
  expect(holds()).toEqual([true, false, true, false, false]);
  clock.now++;
  expect(holds()).toEqual([false, false, false, false, false]);
  // A clock that was set back far does not hold it for as long as that.
  clock.now = young.at - 4 * HOUR;
  expect(holds()[0]).toBeFalse();
  clock.now++;
  expect(holds()[0]).toBeTrue();
  // While OMP cannot be read nothing is known of its windows.
  w.offer("omp", { unreadable: "failed" });
  expect(holds()).toEqual([false, false, false, false, false]);
});

test("what was there at the first look holds nothing, what comes after it does, however it ended", () => {
  const { w, clock } = bench({ fresh: true }),
    old = reply("old", 1, { session: "old" }),
    ends = ["finished", "question", "failed"] as const;
  w.offer("omp", { candidates: [old] });
  expect([w.list()[0].seen, w.holds("old")]).toEqual([true, false]);
  clock.now += MINUTE;
  w.offer("omp", { candidates: [old, ...ends.map((state) => reply(state, -1, { session: state, state }))] });
  expect(["old", ...ends].map((s) => w.holds(s))).toEqual([false, true, true, true]);
});

test("a row that was in front of the owner is seen, stays in the list, and is seen for good", () => {
  const { w, unseen, names } = bench();
  const a = reply("a", 1),
    b = reply("b", 2);
  w.offer("omp", { candidates: [a, b] });
  w.look([a.key, waitingKey("omp", "unknown")]);
  expect(names()).toEqual(["b", "a"]);
  expect(unseen()).toEqual(["b"]);
  expect(w.count()).toBe(1);
  // The source knows nothing of it and offers the same again.
  w.offer("omp", { candidates: [a, b] });
  expect(unseen()).toEqual(["b"]);
  // The next reply of the same session is another one.
  w.offer("omp", { candidates: [reply("a", 0), b] });
  expect(unseen()).toEqual(["a", "b"]);
});

// The undo of "mark all as seen". What is taken back by hand is a bookmark, not a reason to remind.
test("a look can be taken back: the reply counts again, and nobody is reminded of it", () => {
  const { box, store } = memory();
  const { w, clock, unseen, told } = bench({ store });
  const mark = (c: Candidate) => JSON.parse(box.text!).marks[c.key];
  const before = reply("before", 9 * 24 * 60),
    a = reply("a", 1),
    late = reply("late", 20),
    open = reply("open", 2),
    gone = reply("gone", 3),
    all = [before, a, late, open];
  w.offer("omp", { candidates: [...all, gone] });
  w.confirm([late.key]);
  w.look([a.key, late.key, gone.key]);
  w.offer("omp", { candidates: all });
  expect(unseen()).toEqual(["open"]);
  clock.now += MINUTE;
  let calls = told(),
    writes = box.saves;
  w.look([a.key, late.key, gone.key, before.key, waitingKey("omp", "unknown")], false);
  expect(unseen()).toEqual(["a", "open", "late"]);
  expect(w.count()).toBe(3);
  expect([told() - calls, box.saves - writes]).toEqual([1, 1]);
  expect(mark(a)).toEqual({ source: "omp", at: a.at, first: start, reminded: clock.now, pushed: clock.now });
  // The time of a reminder that was displayed stays as it is.
  expect(mark(late)).toMatchObject({ at: late.at, first: start, reminded: start });
  expect(mark(late).seen).toBeUndefined();
  expect(mark(gone)).toMatchObject({ gone: start, reminded: clock.now, pushed: clock.now });
  expect(mark(gone).seen).toBeUndefined();
  // From before the first look, or never heard of: there is nothing to take back.
  expect(mark(before)).toBeUndefined();
  expect(Object.keys(JSON.parse(box.text!).marks)).toHaveLength(4);
  // Again, and later: nothing is new.
  [calls, writes] = [told(), box.saves];
  clock.now += HOUR;
  w.look([a.key, late.key], false);
  w.offer("omp", { candidates: all });
  expect([told() - calls, box.saves - writes]).toEqual([0, 0]);
  w.settle();
  expect(mark(a).reminded).toBe(start + MINUTE);
  expect(w.due()).toEqual([open.key]);
  const two = bench({ store, fresh: clock.now });
  two.w.offer("omp", { candidates: [...all, gone] });
  expect(two.unseen()).toEqual(["a", "open", "gone", "late"]);
  // And it can be seen again.
  w.look([a.key]);
  expect(unseen()).toEqual(["open", "late"]);
});

test("a look that is taken back is forgotten for its session, and for no other", () => {
  const { w, unseen } = bench();
  const a = reply("a", 1, { session: "a" }),
    b = reply("b", 2, { session: "b" }),
    c = reply("c", 3, { seen: true }),
    d = reply("d", 9 * 24 * 60, { session: "d" });
  w.offer("omp", { candidates: [a, b, c, d] });
  for (const session of ["a", "b", "d"]) w.sawSession(session);
  w.look([a.key, c.key, d.key], false);
  expect(unseen()).toEqual(["a", "c"]);
  // A source that knows of itself that it was seen says so again.
  w.offer("omp", { candidates: [a, b, c, d] });
  expect(unseen()).toEqual(["a"]);
  // The looks at the other sessions still count for what was finished before them.
  w.offer("omp", { candidates: [a, reply("b", 0, { session: "b" }), c, reply("d", 0, { session: "d" })] });
  expect(unseen()).toEqual(["a"]);
  w.sawSession("a");
  expect(unseen()).toEqual([]);
});

test("a session that a paired device looked at is seen, also when its reply is on offer only later", () => {
  const { w, clock, unseen } = bench();
  const a = reply("a", 5, { session: "session-a" }),
    b = reply("b", 5, { session: "session-b" });
  w.offer("omp", { candidates: [a, b] });
  w.sawSession("session-a");
  w.sawSession("no-such-session");
  expect(unseen()).toEqual(["b"]);
  // Up to half a minute passes between the end of a reply and the next look of its source. The
  // owner may have opened it on the phone by then.
  const late = reply("a", 1, { session: "session-a" });
  w.offer("omp", { candidates: [late, b] });
  expect(unseen()).toEqual(["b"]);
  // What a device has in front is a session of OMP, never one of Codex.
  const codex = { candidates: [reply("codex", 6, { session: "thread-c" }, "codex")] };
  w.offer("codex", codex);
  w.sawSession("thread-c");
  w.offer("codex", codex);
  expect(unseen()).toEqual(["b", "codex"]);
  w.offer("codex", { candidates: [] });
  // What is finished after that look is new.
  clock.now += MINUTE;
  const next = reply("a", -0.5, { session: "session-a" });
  w.offer("omp", { candidates: [next, b] });
  expect(unseen()).toEqual(["a", "b"]);
});

// Each source on its own: OMP was there long before Codex is switched on.
test("what is finished when a source is first read counts as seen, however much it is", () => {
  const { w, clock, unseen } = bench({ fresh: true });
  const old = Array.from({ length: 300 }, (_, n) => reply("old" + n, n));
  w.offer("omp", { candidates: old });
  expect(w.count()).toBe(0);
  expect(w.list()).toHaveLength(12);
  clock.now += 5000;
  w.offer("omp", { candidates: [...old, reply("new", -0.05)] });
  expect(unseen()).toEqual(["new"]);
  clock.now += HOUR;
  const codex = Array.from({ length: 300 }, (_, n) => reply("codex" + n, n - 30, {}, "codex"));
  w.offer("codex", { candidates: codex });
  expect(unseen()).toEqual(["new"]);
  clock.now += 5000;
  w.offer("codex", { candidates: [...codex, reply("codex-new", -60.1, {}, "codex")] });
  expect(unseen()).toEqual(["codex-new", "new"]);
});

// The first look may come too early: a catalog that is still empty, a Codex reply that has not
// settled yet. Going by the time of the reply, that is no burst and no reminder either.
test("a reply from before the first look counts as seen when it turns up later", () => {
  const { w, clock, unseen, names } = bench({ fresh: true });
  w.offer("omp", { candidates: [] });
  clock.now += 5000;
  w.offer("omp", { candidates: [reply("a", 1), reply("b", 90), reply("c", 0), reply("new", -0.05)] });
  expect(names()).toEqual(["new", "c", "a", "b"]);
  expect(unseen()).toEqual(["new"]);
  // Each source goes by its own first look.
  clock.now += HOUR;
  w.offer("codex", { candidates: [] });
  clock.now += 5000;
  w.offer("codex", { candidates: [reply("codex", -30, {}, "codex")] });
  expect(names()).toContain("codex");
  expect(unseen()).toEqual(["new"]);
});

test("a reply with a time in the future is finished now, and stays at that time", () => {
  const { w, clock, unseen, names } = bench({ fresh: true });
  // Read for the first time while the clock of the computer is behind.
  const early = reply("early", -40);
  w.offer("omp", { candidates: [early] });
  expect(w.list()[0].at).toBe(start);
  clock.now += MINUTE;
  w.offer("omp", { candidates: [early, reply("ahead", -30)] });
  expect(names()).toEqual(["ahead", "early"]);
  expect(unseen()).toEqual(["ahead"]);
  expect(w.list().map((x) => x.at)).toEqual([start + MINUTE, start]);
  clock.now += 5 * MINUTE;
  w.offer("omp", { candidates: [early, reply("ahead", -30)] });
  expect(w.list().map((x) => x.at)).toEqual([start + MINUTE, start]);
  expect(unseen()).toEqual(["ahead"]);
});

test("a clock that was ahead at the first look hides nothing once it is put right", () => {
  const { w, clock, unseen } = bench({ fresh: start + 3 * HOUR });
  w.offer("omp", { candidates: [] });
  clock.now = start;
  const old = reply("old", 1);
  w.offer("omp", { candidates: [old] });
  // The first look with the right clock is the first look.
  expect(unseen()).toEqual([]);
  for (let n = 1; n <= 17; n++) {
    clock.now += 10 * MINUTE;
    w.offer("omp", { candidates: [old, reply("r" + n, 0.5 - 10 * n)] });
    expect(unseen()).toEqual(["r" + n]);
  }
  // What was seen meanwhile stays quiet, however much it is.
  const many = Array.from({ length: 100 }, (_, n) => reply("m" + n, n - 169));
  w.offer("omp", { candidates: many });
  w.look(many.map((x) => x.key));
  w.offer("omp", { candidates: [] });
  w.offer("omp", { candidates: many });
  expect(w.count()).toBe(0);
});

// The other way round the baseline is right and the clock is not. Old replies must not come back.
test("a clock that is behind for a moment brings nothing back, also after a restart", () => {
  for (const behind of [HOUR, 365 * DAY]) {
    const { store } = memory();
    const { w, clock, unseen } = bench({ store, fresh: true });
    const all = Array.from({ length: 300 }, (_, n) => reply("c" + n, n * 30, {}, "codex")),
      closed = Array.from({ length: 10 }, (_, n) => reply("w" + n, n * 5 + 1));
    w.offer("omp", { candidates: [] });
    w.offer("codex", { candidates: all });
    for (clock.now of [start - behind, start - 2 * behind]) {
      w.offer("omp", { candidates: [] });
      w.offer("codex", { candidates: all });
    }
    clock.now = start + MINUTE;
    w.offer("omp", { candidates: [] });
    w.offer("codex", { candidates: all });
    // Behind once more, and by less.
    clock.now = start - behind / 2;
    w.offer("omp", { candidates: [reply("again", 31)] });
    expect(unseen()).toEqual([]);
    clock.now = start + MINUTE;
    // Windows that were closed before the first look are opened again.
    w.offer("omp", { candidates: [...closed, reply("new", -0.5)] });
    expect(unseen()).toEqual(["new"]);
    const two = bench({ store, fresh: clock.now + MINUTE });
    two.w.offer("codex", { candidates: all });
    two.w.offer("omp", { candidates: [...closed, reply("new", -0.5)] });
    expect(two.unseen()).toEqual(["new"]);
    expect(two.w.count()).toBe(1);
  }
});

test("a look at a session does not count for what is finished after the clock went back", () => {
  const { w, clock, unseen } = bench();
  w.sawSession("s");
  clock.now = start - 50 * MINUTE;
  const next = reply("next", 51, { session: "s" });
  w.offer("omp", { candidates: [next] });
  expect(unseen()).toEqual(["next"]);
  // Nor when the clock has come to the time of that look.
  clock.now = start + MINUTE;
  w.offer("omp", { candidates: [next] });
  expect(unseen()).toEqual(["next"]);
  w.sawSession("s");
  expect(unseen()).toEqual([]);
});

test("a reply whose time is none is left out, and does not disturb the others", () => {
  const { box, store } = memory();
  const { w, clock, unseen, names } = bench({ store });
  const good = ["a", "b", "c", "d"].map((name, n) => reply(name, n + 1));
  const bad = [NaN, Infinity, -Infinity, 0, -1, undefined, null, "5", String(start)].map((at, n) => ({
    ...reply("bad" + n, 0),
    key: waitingKey("omp", "bad" + n),
    at: at as number,
  }));
  // Between the others, where it would decide how they are sorted.
  const mixed = [good[3], ...bad.slice(0, 3), good[1], ...bad.slice(3, 6), good[0], ...bad.slice(6), good[2]];
  w.offer("omp", { candidates: mixed });
  expect(names()).toEqual(["a", "b", "c", "d"]);
  expect(w.count()).toBe(4);
  w.offer("omp", { candidates: mixed.toReversed() });
  expect(names()).toEqual(["a", "b", "c", "d"]);
  expect(Object.keys(JSON.parse(box.text!).marks)).toHaveLength(4);
  // What is known of a reply stays when its time is unreadable once.
  w.look([good[0].key]);
  w.offer("omp", { candidates: [{ ...good[0], at: NaN }, good[1]] });
  expect(names()).toEqual(["b"]);
  clock.now += MINUTE;
  w.offer("omp", { candidates: good });
  expect(unseen()).toEqual(["b", "c", "d"]);
});

test("of two candidates for one reply in the same offer the first is kept", () => {
  const { w, unseen, names } = bench();
  const a = reply("a", 1),
    b = reply("b", 2);
  w.offer("omp", { candidates: [a, b, { ...a, name: "twin", at: start, seen: true }] });
  expect(names()).toEqual(["a", "b"]);
  expect(w.count()).toBe(2);
  expect(w.list()[0].at).toBe(a.at);
  // One without a time is not the first.
  const none = [NaN, 0].map((at) => ({ ...a, name: "none", at }));
  w.offer("omp", { candidates: [...none, b, a] });
  expect(unseen()).toEqual(["a", "b"]);
});

test("a source that is switched off is forgotten, and its next first look is quiet again", () => {
  const { w, clock, unseen, names } = bench();
  const a = reply("a", 2),
    looked = reply("looked", 90),
    codex = reply("codex", 1, {}, "codex");
  w.offer("omp", { candidates: [a, looked] });
  w.offer("codex", { candidates: [codex] });
  w.look([looked.key]);
  expect(unseen()).toEqual(["codex", "a"]);
  w.resetSource("codex");
  expect(names()).toEqual(["a", "looked"]);
  // Nothing of the other source is forgotten.
  w.offer("omp", { candidates: [a, looked] });
  expect(unseen()).toEqual(["a"]);
  clock.now += HOUR;
  w.offer("codex", { candidates: [codex, reply("meanwhile", -30, {}, "codex")] });
  expect(names()).toEqual(["a", "meanwhile", "codex", "looked"]);
  expect(unseen()).toEqual(["a"]);
  clock.now += 5000;
  w.offer("codex", { candidates: [codex, reply("after", -60.05, {}, "codex")] });
  expect(unseen()).toEqual(["after", "a"]);
});

test("what ended before a source was switched on again is old, and what was unseen before stays unseen", () => {
  const { w, clock, unseen } = bench(),
    before = reply("before", 5, {}, "codex"),
    meanwhile = reply("meanwhile", -20, {}, "codex"),
    after = reply("after", -40, {}, "codex");
  w.offer("codex", { candidates: [before] });
  clock.now = start + 60 * MINUTE;
  w.offer("codex", { candidates: [before, meanwhile, after] }, start + 30 * MINUTE);
  expect(unseen()).toEqual(["after", "before"]);
  // A time ahead of the clock is no such time.
  const late = reply("late", -55, {}, "codex");
  w.offer("codex", { candidates: [before, meanwhile, after, late] }, start + DAY);
  expect(unseen()).toEqual(["late", "after", "before"]);
});

test("a source that cannot be read says so, lists nothing, and keeps what is known of it", () => {
  const { box, store } = memory();
  const { w, clock, unseen, names } = bench({ store });
  const a = reply("a", 2),
    looked = reply("looked", 3, {}, "codex"),
    codex = reply("codex", 1, {}, "codex");
  w.offer("omp", { candidates: [a] });
  w.offer("codex", { candidates: [looked, codex] });
  w.look([looked.key]);
  expect(w.notes()).toEqual([]);
  w.offer("codex", { unreadable: "a column is missing" });
  expect(w.notes()).toEqual([{ source: "codex", reason: "a column is missing" }]);
  expect(names()).toEqual(["a"]);
  // However long that lasts, and however often the other source is read meanwhile.
  for (let n = 0; n < 3; n++) {
    clock.now += DAY;
    w.offer("omp", { candidates: [a] });
  }
  // Not one of its replies is taken for gone.
  expect(Object.keys(JSON.parse(box.text!).marks)).toHaveLength(3);
  expect(box.text).not.toContain("gone");
  w.offer("omp", { unreadable: "no folder" });
  expect(w.notes()).toEqual([
    { source: "omp", reason: "no folder" },
    { source: "codex", reason: "a column is missing" },
  ]);
  const during = reply("during", -DAY / MINUTE, {}, "codex");
  w.offer("codex", { candidates: [looked, codex, during] });
  expect(w.notes()).toEqual([{ source: "omp", reason: "no folder" }]);
  expect(names()).toEqual(["during", "codex"]);
  expect(unseen()).toEqual(["during", "codex"]);
  w.resetSource("omp");
  expect(w.notes()).toEqual([]);
});

test("a source that cannot be read at first gets its baseline at the first look that works", () => {
  const { w, clock, unseen } = bench({ fresh: true });
  w.offer("codex", { unreadable: "busy" });
  clock.now += HOUR;
  w.offer("codex", { candidates: [reply("before", -30, {}, "codex")] });
  expect(w.list()).toHaveLength(1);
  expect(unseen()).toEqual([]);
});

test("what is known of a reply outlives its row until the reply is too old to be listed", () => {
  const { box, store } = memory();
  const { w, clock, names, unseen } = bench({ store });
  const known = () => Object.keys(JSON.parse(box.text!).marks).toSorted();
  const a = reply("a"),
    b = reply("b"),
    c = reply("c");
  w.offer("omp", { candidates: [a, b, c] });
  w.look([a.key]);
  // Their windows are closed, on a Friday, and are there again on Tuesday.
  clock.now += HOUR;
  w.offer("omp", { candidates: [c] });
  clock.now += 4 * DAY;
  w.offer("omp", { candidates: [a, b, c] });
  expect(unseen().toSorted()).toEqual(["b", "c"]);
  expect(w.count()).toBe(2);
  // Also when the other source is read meanwhile, and up to the last moment.
  w.offer("omp", { candidates: [c] });
  clock.now = start + 7 * DAY;
  w.offer("codex", { candidates: [] });
  expect(known()).toEqual([a, b, c].map((x) => x.key).toSorted());
  w.offer("omp", { candidates: [a, b, c] });
  expect(unseen().toSorted()).toEqual(["b", "c"]);
  w.offer("omp", { candidates: [c] });
  // Then it is forgotten. What is still on offer is not: the source may say something new of it.
  clock.now++;
  w.offer("codex", { candidates: [] });
  expect(known()).toEqual([c.key]);
  w.offer("omp", { candidates: [a, b, c] });
  expect(names()).toEqual([]);
  expect(w.count()).toBe(0);
});

test("a seen reply is no news when its window is opened again after a weekend", () => {
  const { w, clock, unseen } = bench();
  const a = reply("a", 1);
  w.offer("omp", { candidates: [a] });
  w.look([a.key]);
  clock.now += HOUR;
  w.offer("omp", { candidates: [] });
  clock.now += 2 * DAY + 14 * HOUR;
  w.offer("omp", { candidates: [] });
  w.offer("omp", { candidates: [a] });
  expect(unseen()).toEqual([]);
  expect(w.count()).toBe(0);
});

test("a seen reply is no news when its window is opened again after many other replies", () => {
  const { w, clock, unseen } = bench();
  const a = reply("a", 1);
  w.offer("omp", { candidates: [a] });
  w.look([a.key]);
  w.offer("omp", { candidates: [] });
  for (let n = 1; n <= 66; n++) {
    clock.now += 10 * MINUTE;
    w.offer("omp", { candidates: [reply("b", 1 - 10 * n)] });
    w.look(w.list().map((x) => x.key));
  }
  clock.now += 10 * MINUTE;
  w.offer("omp", { candidates: [a, reply("b", -669)] });
  expect(unseen()).toEqual(["b"]);
  expect(w.count()).toBe(1);
});

test("a look that is reported after its row is gone still counts when the row comes back", () => {
  const { w, clock, unseen } = bench();
  const a = reply("a");
  w.offer("omp", { candidates: [a] });
  w.offer("omp", { candidates: [] });
  w.look([a.key]);
  clock.now += HOUR;
  w.offer("omp", { candidates: [a] });
  expect(unseen()).toEqual([]);
  expect(w.list()).toHaveLength(1);
});

test("of the replies that are gone 64 are remembered, and a seen one that is forgotten stays quiet", () => {
  const { w, clock, unseen } = bench();
  const many = Array.from({ length: 100 }, (_, n) => reply("s" + n, 1));
  w.offer("omp", { candidates: many });
  w.look(many.map((x) => x.key));
  // One window after the other is closed. What is still on offer takes no place away.
  for (let n = 0; n < 80; n++) {
    clock.now += 1000;
    w.offer("omp", { candidates: many.slice(n + 1) });
  }
  clock.now += 1000;
  w.offer("omp", { candidates: many });
  expect(w.count()).toBe(0);
  // All at once: one look that finds nothing, and the next finds them all.
  const codex = Array.from({ length: 100 }, (_, n) => reply("c" + n, n, {}, "codex"));
  w.offer("codex", { candidates: codex });
  w.look(codex.map((x) => x.key));
  w.offer("codex", { candidates: [] });
  clock.now += 5000;
  w.offer("codex", { candidates: codex });
  expect(w.count()).toBe(0);
  expect(w.list()).toHaveLength(12);
  // What is finished after those is new.
  clock.now += MINUTE;
  w.offer("codex", { candidates: [...codex, reply("next", -1.5, {}, "codex")] });
  expect(unseen()).toEqual(["next"]);
});

test("one that nobody saw is new again when it comes back after it was forgotten", () => {
  for (const others of [63, 64]) {
    const { box, store } = memory();
    const { w, clock, unseen } = bench({ store });
    // The newest reply of all, and gone the longest: the latter counts.
    const lost = reply("lost", 0);
    const many = Array.from({ length: others }, (_, n) => reply("s" + n, 5));
    w.offer("omp", { candidates: [lost] });
    clock.now += 5000;
    w.offer("omp", { candidates: many });
    w.look(many.map((x) => x.key));
    clock.now += 5000;
    w.offer("omp", { candidates: [] });
    clock.now += 5000;
    w.offer("omp", { candidates: [lost, ...many] });
    expect(unseen()).toEqual(["lost"]);
    expect(w.count()).toBe(1);
    // The first time on offer is the only thing that tells the two cases apart.
    expect(JSON.parse(box.text!).marks[lost.key].first).toBe(others === 63 ? start : clock.now);
  }
});

// A store that keeps the last data as text, the way a file would.
function memory(text?: string) {
  const box = { text, saves: 0 };
  const store: MarksStore = {
    load: () => (box.text === undefined ? undefined : JSON.parse(box.text)),
    save: (data) => {
      box.text = JSON.stringify(data);
      box.saves++;
    },
  };
  return { box, store };
}

test("marks and baselines survive a restart", () => {
  const { box, store } = memory();
  const one = bench({ store });
  const seen = reply("seen", 1),
    unseen = reply("unseen", 2);
  one.w.offer("omp", { candidates: [seen, unseen] });
  one.w.look([seen.key]);
  const two = bench({ store, fresh: true });
  expect(two.w.list()).toEqual([]);
  two.w.offer("omp", { candidates: [seen, unseen, reply("meanwhile", 0)] });
  expect(two.unseen()).toEqual(["meanwhile", "unseen"]);
  expect(two.names()).toEqual(["meanwhile", "unseen", "seen"]);
  // What is stored names nobody and says nothing.
  two.w.offer("omp", {
    candidates: [reply("NAME", 0, { line: "LINE", ask: "ASK", session: "SESSION" })],
  });
  two.w.sawSession("SESSION");
  two.w.offer("codex", { unreadable: "REASON" });
  expect(box.text).toContain(reply("NAME", 0).key);
  expect(box.text).not.toMatch(/NAME|LINE|ASK|SESSION|REASON/);
});

test("the store is written when something is new to it, and only then", () => {
  const { box, store } = memory();
  const { w, clock } = bench({ store });
  const a = reply("a", 1, { session: "a" }),
    b = reply("b", 2);
  const writes = (f: () => void) => {
    const before = box.saves;
    f();
    return box.saves - before;
  };
  expect(writes(() => w.offer("omp", { candidates: [a, b] }))).toBe(1);
  clock.now += 5000;
  expect(writes(() => w.offer("omp", { candidates: [a, b] }))).toBe(0);
  expect(writes(() => w.look([b.key]))).toBe(1);
  expect(writes(() => w.look([b.key, reply("unknown").key]))).toBe(0);
  expect(writes(() => w.offer("omp", { candidates: [a, { ...b, seen: true, line: "Other." }] }))).toBe(0);
  expect(writes(() => w.sawSession("a"))).toBe(1);
  expect(writes(() => w.sawSession("a"))).toBe(0);
  expect(writes(() => w.offer("omp", { candidates: [b] }))).toBe(1);
  clock.now += 5000;
  expect(writes(() => w.offer("omp", { candidates: [b] }))).toBe(0);
  expect(writes(() => w.offer("omp", { candidates: [a, b] }))).toBe(1);
  expect(writes(() => w.offer("codex", { unreadable: "busy" }))).toBe(0);
  expect(writes(() => w.offer("omp", { candidates: [] }))).toBe(1);
  clock.now += DAY + 1;
  expect(writes(() => w.offer("codex", { candidates: [] }))).toBe(0);
  clock.now += 6 * DAY;
  expect(writes(() => w.offer("codex", { candidates: [] }))).toBe(1);
  expect(writes(() => w.resetSource("codex"))).toBe(1);
  expect(writes(() => w.resetSource("codex"))).toBe(0);
  expect(writes(() => (w.list(), w.count(), w.notes(), w.settle()))).toBe(0);
});

test("a store that is lost, broken, of another version or of another shape gives a new, quiet baseline", () => {
  const { box, store } = memory();
  const one = bench({ store });
  const old = [reply("a", 1), reply("b", 2)],
    codex = reply("codex", 3, {}, "codex");
  one.w.offer("omp", { candidates: old });
  one.w.offer("codex", { candidates: [codex] });
  const good = JSON.parse(box.text!);
  const key = old[0].key,
    mark = good.marks[key];
  // The good one is believed: these replies are still unseen.
  const kept = bench({ store: memory(box.text).store, fresh: true });
  kept.w.offer("omp", { candidates: old });
  expect(kept.w.count()).toBe(2);
  const broken: MarksStore = {
    load: () => {
      throw Error("damaged");
    },
    save: () => {
      throw Error("damaged");
    },
  };
  const bad = [
    { ...good, version: 2 },
    { ...good, version: undefined },
    { ...good, since: undefined },
    { ...good, since: { codex: good.since.codex } },
    { ...good, since: { ...good.since, other: 1 } },
    { ...good, since: { ...good.since, codex: "1" } },
    { ...good, marks: undefined },
    { ...good, marks: [] },
    { ...good, marks: { ...good.marks, "not-a-key": mark } },
    { ...good, marks: { ...good.marks, [key]: null } },
    { ...good, marks: { ...good.marks, [key]: { ...mark, source: "other" } } },
    { ...good, marks: { ...good.marks, [key]: { ...mark, source: undefined } } },
    { ...good, marks: { ...good.marks, [key]: { ...mark, at: undefined } } },
    { ...good, marks: { ...good.marks, [key]: { ...mark, seen: true } } },
    { ...good, marks: { ...good.marks, [key]: { ...mark, name: "a" } } },
    [],
    "text",
    7,
    null,
  ].map((data) => memory(JSON.stringify(data)).store);
  for (const [n, store] of [undefined, broken, ...bad].entries()) {
    const two = bench({ store, fresh: true });
    two.w.offer("omp", { candidates: old });
    two.w.offer("codex", { candidates: [codex] });
    expect([n, two.w.count(), two.w.list().length]).toEqual([n, 0, 3]);
    two.w.look([key]);
    two.w.settle();
    two.clock.now += 5000;
    const next = reply("new", -0.05);
    two.w.offer("omp", { candidates: [...old, next] });
    expect([n, ...two.unseen()]).toEqual([n, "new"]);
    // Nobody is reminded of what was there before, and nobody was told of it.
    two.clock.now += HOUR;
    expect([n, two.fresh.length, ...two.w.due()]).toEqual([n, 0, next.key]);
  }
});

test("the store holds 64 keys at most, and what does not fit is quiet after a restart", () => {
  const { box, store } = memory();
  const { w, clock } = bench({ store });
  const keys = () => Object.keys(JSON.parse(box.text!).marks);
  // A week of Codex sessions that were all seen, and an OMP window that was seen and is closed.
  const closed = reply("closed", 60),
    codex = Array.from({ length: 200 }, (_, n) => reply("codex" + n, 10 + n, {}, "codex"));
  w.offer("omp", { candidates: [closed] });
  w.offer("codex", { candidates: codex });
  w.look([closed.key, ...codex.map((x) => x.key)]);
  w.offer("omp", { candidates: [] });
  // Three that nobody saw, one of them older than most of the others.
  const open = [reply("x", 1), reply("y", 2), reply("z", 190)];
  w.offer("omp", { candidates: open });
  expect(w.count()).toBe(3);
  expect(keys()).toHaveLength(64);
  expect(keys()).toEqual(expect.arrayContaining([closed, ...open].map((x) => x.key)));
  const two = bench({ store, fresh: true });
  two.w.offer("codex", { candidates: codex });
  two.w.offer("omp", { candidates: [...open, closed] });
  expect(two.unseen()).toEqual(["x", "y", "z"]);
  // More than 64 that nobody saw: all of them count while Pocket runs, the newest 64 after a restart.
  const many = Array.from({ length: 100 }, (_, n) => reply("s" + n, -1 - n));
  clock.now += 2 * HOUR;
  w.offer("omp", { candidates: many });
  expect(w.count()).toBe(100);
  expect(keys().toSorted()).toEqual(
    many
      .slice(36)
      .map((x) => x.key)
      .toSorted(),
  );
  const three = bench({ store, fresh: true });
  three.clock.now = clock.now;
  three.w.offer("codex", { candidates: codex });
  three.w.offer("omp", { candidates: many });
  expect(three.w.count()).toBe(64);
  // 64 of them seen and gone, 36 on offer: some of those that are gone find no place.
  w.look(many.slice(0, 64).map((x) => x.key));
  w.offer("omp", { candidates: many.slice(64) });
  expect(keys()).toHaveLength(64);
  const four = bench({ store, fresh: true });
  four.clock.now = clock.now;
  four.w.offer("omp", { candidates: many });
  expect(four.w.count()).toBe(36);
});

test("a restart changes nothing of what was seen and what was not, on offer or gone", () => {
  const { store } = memory();
  const { w, clock } = bench({ store });
  const [open, looked, gone, goneLooked] = ["open", "looked", "gone", "gone-looked"].map((x) => reply(x, 1));
  const all = [open, looked, gone, goneLooked];
  w.offer("omp", { candidates: all });
  w.look([looked.key, goneLooked.key]);
  w.offer("omp", { candidates: [open, looked] });
  clock.now += 3 * DAY;
  const two = bench({ store, fresh: clock.now });
  two.w.offer("omp", { candidates: [open, looked] });
  expect(two.unseen()).toEqual(["open"]);
  two.w.offer("omp", { candidates: all });
  expect(two.unseen().toSorted()).toEqual(["gone", "open"]);
});

test("one that is gone, that nobody saw and that finds no place in the store is new again", () => {
  const { box, store } = memory();
  const { w, clock } = bench({ store });
  const gone = reply("gone", 5),
    open = Array.from({ length: 64 }, (_, n) => reply("s" + n, -1));
  w.offer("omp", { candidates: [gone] });
  clock.now += MINUTE;
  w.offer("omp", { candidates: open });
  expect(Object.keys(JSON.parse(box.text!).marks)).not.toContain(gone.key);
  const two = bench({ store, fresh: clock.now });
  two.w.offer("omp", { candidates: [...open, gone] });
  expect(two.w.count()).toBe(65);
});

test("the minutes are 15 until the owner says otherwise, 5 to 120 or off, and survive a restart", () => {
  const { box, store } = memory();
  const { w } = bench({ store });
  expect(w.minutes).toBe(15);
  for (const n of [5, 120, 30, null]) {
    w.setMinutes(n);
    expect(w.minutes).toBe(n);
    expect(bench({ store, fresh: true }).w.minutes).toBe(n);
  }
  const before = box.saves;
  for (const bad of [4, 121, 0, -15, 7.5, NaN, Infinity, "15", undefined, {}, [15], true])
    expect(() => w.setMinutes(bad as number)).toThrow();
  w.setMinutes(null);
  expect(w.minutes).toBeNull();
  expect(box.saves).toBe(before);
  // Minutes that nobody could have set make the store one of another shape.
  for (const minutes of [4, 121, 7.5, "15", undefined]) {
    const data = { ...JSON.parse(box.text!), minutes };
    expect(bench({ store: memory(JSON.stringify(data)).store, fresh: true }).w.minutes).toBe(15);
  }
});

// The menu bar app asks every 20 seconds what to remind of, and says what it has displayed.
test("a reply is due after the minutes, until the app has displayed it, and never after that", () => {
  const { store } = memory();
  const { w, clock } = bench({ store });
  const [a, seen, gone] = ["a", "seen", "gone"].map((name) => reply(name)),
    b = reply("b", -5),
    codex = reply("codex", -6, {}, "codex");
  w.offer("omp", { candidates: [a!, seen!, gone!] });
  w.look([seen!.key]);
  clock.now = start + 6 * MINUTE;
  w.offer("omp", { candidates: [a!, b, seen!] });
  w.offer("codex", { candidates: [codex] });
  clock.now = start + 15 * MINUTE - 1;
  expect(w.due()).toEqual([]);
  clock.now++;
  expect(w.due()).toEqual([a!.key]);
  // Asked again, it is the same: nobody has said that it was shown.
  clock.now = start + 21 * MINUTE;
  expect(w.due()).toEqual([codex.key, b.key, a!.key]);
  w.confirm([a!.key, waitingKey("omp", "unknown")]);
  expect(w.due()).toEqual([codex.key, b.key]);
  // What was shown is known after a start, and what was not shown is still due.
  const two = bench({ store, fresh: clock.now });
  two.w.offer("omp", { candidates: [a!, b, seen!] });
  two.w.offer("codex", { candidates: [codex] });
  expect(two.w.due()).toEqual([codex.key, b.key]);
  w.confirm(w.due());
  for (const later of [0, HOUR, 2 * DAY]) {
    clock.now += later;
    expect(w.due()).toEqual([]);
  }
  // Nobody has looked at them for that.
  expect(w.count()).toBe(3);
});

test("what was displayed keeps the time of the first time", () => {
  const { box, store } = memory();
  const { w, clock } = bench({ store });
  const a = reply("a");
  w.offer("omp", { candidates: [a] });
  clock.now += 15 * MINUTE;
  w.confirm([a.key]);
  const before = box.saves;
  clock.now += MINUTE;
  w.confirm([a.key]);
  const reminded = () => JSON.parse(box.text!).marks[a.key].reminded;
  expect(reminded()).toBe(start + 15 * MINUTE);
  expect(box.saves).toBe(before);
  // So does a change of the minutes, and a window that is opened again two hours later.
  w.setMinutes(5);
  expect(reminded()).toBe(start + 15 * MINUTE);
  w.offer("omp", { candidates: [] });
  clock.now += 2 * HOUR;
  w.offer("omp", { candidates: [a] });
  expect(reminded()).toBe(start + 15 * MINUTE);
});

test("what was displayed is known also when the reply is not on offer at that moment", () => {
  const { w, clock } = bench();
  const a = reply("a"),
    codex = reply("codex", 0, {}, "codex");
  w.offer("omp", { candidates: [a] });
  w.offer("codex", { candidates: [codex] });
  clock.now += 15 * MINUTE;
  const shown = w.due();
  expect(shown).toHaveLength(2);
  // The app says so a moment later: OMP is at work again, and Codex cannot be read.
  w.offer("omp", { candidates: [] });
  w.offer("codex", { unreadable: "busy" });
  w.confirm(shown);
  w.offer("omp", { candidates: [a] });
  w.offer("codex", { candidates: [codex] });
  expect(w.due()).toEqual([]);
});

test("seen, answered or gone before it is due: nobody is reminded; on offer again soon, it is due", () => {
  const { w, clock } = bench();
  const all = ["menu", "phone", "source", "gone"].map((name) => reply(name, 0, { session: name }));
  w.offer("omp", { candidates: all });
  w.look([all[0]!.key]);
  w.sawSession("phone");
  clock.now += 10 * MINUTE;
  const still = [all[0]!, all[1]!, { ...all[2]!, seen: true }];
  w.offer("omp", { candidates: still });
  clock.now += 5 * MINUTE;
  expect(w.due()).toEqual([]);
  // OMP went on by itself for a while and came back to the same reply.
  w.offer("omp", { candidates: [...still, all[3]!] });
  expect(w.due()).toEqual([all[3]!.key]);
  // Seen at last: no longer.
  w.look([all[3]!.key]);
  expect(w.due()).toEqual([]);
  // Taken back by hand it is a bookmark.
  w.look([all[0]!.key, all[3]!.key], false);
  expect([w.count(), ...w.due()]).toEqual([2]);
});

// The oldest are due first, and the list ends with the twelfth.
test("a reply beyond the twelfth row is due all the same, and 32 at most are named at once", () => {
  const { w, clock, names } = bench();
  const old = reply("old"),
    young = Array.from({ length: 12 }, (_, n) => reply("s" + n, -10 - n / 10));
  w.offer("omp", { candidates: [old] });
  clock.now = start + 12 * MINUTE;
  w.offer("omp", { candidates: [old, ...young] });
  clock.now = start + 15 * MINUTE;
  expect(names()).not.toContain("old");
  expect(w.due()).toEqual([old.key]);
  const many = Array.from({ length: 40 }, (_, n) => reply("m" + n, -16 - n / 100)).toReversed();
  clock.now = start + 17 * MINUTE;
  w.offer("omp", { candidates: many });
  clock.now = start + 40 * MINUTE;
  expect(w.due()).toEqual(many.slice(0, 32).map((x) => x.key));
  w.confirm(w.due());
  expect(w.due()).toEqual(many.slice(32).map((x) => x.key));
});

test("what the list shows no longer is not due either", () => {
  const { w, clock } = bench();
  const a = reply("a");
  w.offer("omp", { candidates: [a] });
  clock.now = start + 7 * DAY;
  expect([w.count(), ...w.due()]).toEqual([1, a.key]);
  clock.now++;
  expect([w.count(), ...w.due()]).toEqual([0]);
});

test("that time passes writes nothing down: a reply that is due is so until somebody was told", () => {
  const { box, store } = memory();
  const { w, clock } = bench({ store });
  const a = reply("a");
  w.offer("omp", { candidates: [a] });
  const before = box.text;
  for (let n = 0; n < 40; n++) {
    clock.now += MINUTE;
    w.settle();
  }
  expect(box.text).toBe(before);
  expect(JSON.parse(box.text!).marks[a.key]).toEqual({ source: "omp", at: a.at, first: start });
  expect(w.due()).toEqual([a.key]);
});

test("whether a reply was seen is what its mark says, and without a mark nobody knows", () => {
  const { w, clock } = bench({ fresh: true });
  const before = reply("before", 5),
    a = reply("a", -1);
  w.offer("omp", { candidates: [before] });
  clock.now += 2 * MINUTE;
  w.offer("omp", { candidates: [before, a] });
  // The list shows a row of the first look as seen. That is no look of anybody.
  expect(w.list().map((x) => [x.name, x.seen])).toEqual([
    ["a", false],
    ["before", true],
  ]);
  const seen = () => [before, a, reply("never")].map((c) => w.seen(c.key));
  expect(seen()).toEqual([undefined, false, undefined]);
  w.look([before.key, a.key]);
  expect(seen()).toEqual([undefined, true, undefined]);
  // Of a row that is gone, or that cannot be read, it is known as well.
  w.offer("omp", { candidates: [] });
  expect(seen()).toEqual([undefined, true, undefined]);
  w.look([a.key], false);
  w.offer("omp", { unreadable: "busy" });
  expect(seen()).toEqual([undefined, false, undefined]);
});

test("a source that cannot be read changes no mark: nothing of it is due meanwhile, and all of it after that", () => {
  const { box, store } = memory();
  const { w, clock } = bench({ store });
  const a = reply("a", 0, {}, "codex"),
    b = reply("b", 1);
  w.offer("codex", { candidates: [a] });
  w.offer("omp", { candidates: [b] });
  const before = box.text;
  w.offer("codex", { unreadable: "schema" });
  clock.now += 2 * HOUR;
  w.offer("codex", { unreadable: "schema" });
  expect(w.due()).toEqual([b.key]);
  expect(box.text).toBe(before);
  w.offer("codex", { candidates: [a] });
  expect(w.due()).toEqual([a.key, b.key]);
});

test("a reply that is found a while after its end is due by its own time, and `first` says when it was found", () => {
  const { box, store } = memory();
  const b = bench({ store }),
    { w, clock } = b;
  // Pocket watched until a moment ago, and OMP ended its run only now, long after its first reply.
  watches(b, "omp", start - 20 * MINUTE, start - MINUTE);
  clock.now = start;
  const a = reply("a", 14);
  w.offer("omp", { candidates: [a] });
  expect(JSON.parse(box.text!).marks[a.key]).toEqual({ source: "omp", at: a.at, first: start });
  clock.now += MINUTE - 1;
  expect(w.due()).toEqual([]);
  clock.now++;
  expect(w.due()).toEqual([a.key]);
});

// What nobody was told of by the time Pocket could look again only counts.
test("a reply that ended while Pocket did not watch counts, and nobody is told of it", () => {
  const { box, store } = memory();
  // Both sources were last read 8 days ago.
  const { w, clock } = bench({ store });
  const young = reply("young", 5),
    old = { ...reply("old", 6), at: start - 5 * MINUTE - 1 };
  w.offer("omp", { candidates: [young, old] });
  const mark = (c: Candidate) => JSON.parse(box.text!).marks[c.key];
  expect(mark(young)).toEqual({ source: "omp", at: young.at, first: start });
  expect(mark(old)).toEqual({ source: "omp", at: old.at, first: start, reminded: start, pushed: start });
  expect(w.count()).toBe(2);
  clock.now += HOUR;
  expect(w.due()).toEqual([young.key]);
});

test("a reply that ended while Pocket was started again is news at the first look", () => {
  for (const [ago, news] of [
    [2, 1],
    [5, 1],
    [5.1, 0],
  ] as const) {
    const { store } = memory();
    bench({ store });
    const { w, clock, fresh } = bench({ store, fresh: true });
    w.offer("codex", { candidates: [reply("a", ago, { session: "a" }, "codex")] });
    clock.now += 15 * MINUTE;
    expect([ago, w.count(), fresh.length, w.due().length]).toEqual([ago, 1, news, news]);
  }
});

// OMP may go on for long after its first reply, and only then is that on offer.
test("a reply that is found long after its end is worth a reminder when Pocket watched all the while", () => {
  const found = (o: {
    looked: number;
    ago: number;
    since?: number;
    unreadable?: number;
    other?: boolean;
    restart?: boolean;
  }) => {
    const { store } = memory();
    const one = bench({ store });
    watches(one, o.other ? "codex" : "omp", start - (o.since ?? 4 * HOUR), start - o.looked);
    if (o.unreadable !== undefined) {
      one.clock.now = start - o.unreadable;
      one.w.offer("omp", { unreadable: "busy" });
    }
    one.clock.now = start;
    const { w } = o.restart ? bench({ store, fresh: start }) : one;
    const a = { ...reply("a"), at: start - o.ago };
    w.offer("omp", { candidates: [a] });
    expect(w.count()).toBe(1);
    return w.due().length === 1;
  };
  expect(found({ looked: 4 * MINUTE, ago: 40 * MINUTE })).toBeTrue();
  expect(found({ looked: 5 * MINUTE, ago: 2 * HOUR })).toBeTrue();
  expect(found({ looked: 5 * MINUTE + 1, ago: 40 * MINUTE })).toBeFalse();
  expect(found({ looked: 6 * MINUTE, ago: 40 * MINUTE })).toBeFalse();
  expect(found({ looked: 4 * MINUTE, ago: 2 * HOUR + 1 })).toBeFalse();
  expect(found({ looked: 4 * MINUTE, ago: 3 * HOUR })).toBeFalse();
  // It ended before Pocket watched without a gap.
  expect(found({ looked: 4 * MINUTE, ago: 40 * MINUTE, since: 40 * MINUTE })).toBeTrue();
  expect(found({ looked: 4 * MINUTE, ago: 40 * MINUTE, since: 40 * MINUTE - 1 })).toBeFalse();
  // A look that could not read is none, and does not make the one before it older.
  expect(found({ looked: 4 * MINUTE, ago: 40 * MINUTE, unreadable: MINUTE })).toBeTrue();
  expect(found({ looked: 6 * MINUTE, ago: 40 * MINUTE, unreadable: MINUTE })).toBeFalse();
  // Nor is one at the other source, or one before Pocket started again.
  expect(found({ looked: 4 * MINUTE, ago: 40 * MINUTE, other: true })).toBeFalse();
  expect(found({ looked: 4 * MINUTE, ago: 40 * MINUTE, restart: true })).toBeFalse();
});

// A link to OMP may come half a minute after a start or a sleep, and calls an approval by another name than
// before. The owner has seen it: nobody is reminded of it again. Nor of what ended while nobody could look.
test("an old reply that turns up after a start, a sleep or a failure is no news, however late it comes", () => {
  for (const gap of ["start", "sleep", "unreadable"] as const)
    for (const after of [5000, 4 * MINUTE, 5 * MINUTE, HOUR]) {
      const { store } = memory();
      let b = bench({ store });
      watches(b, "omp", start - 3 * HOUR, start - 2 * HOUR);
      if (gap === "start") b = bench({ store, fresh: start });
      if (gap === "unreadable")
        for (let ago = 119; ago > 0; ago--) {
          b.clock.now = start - ago * MINUTE;
          b.w.offer("omp", { unreadable: "busy" });
        }
      watches(b, "omp", start, start + after);
      const { w, clock } = b,
        a = reply("a", 30);
      w.offer("omp", { candidates: [a] });
      expect([gap, after, w.count(), ...w.due()]).toEqual([gap, after, 1]);
      // What ended just now is news at any time.
      const next = { ...reply("b"), at: clock.now - 1000 };
      w.offer("omp", { candidates: [a, next] });
      clock.now += 15 * MINUTE;
      expect([gap, after, ...w.due()]).toEqual([gap, after, next.key]);
    }
});

// What the clock said before and what it says now cannot be compared.
test("a clock that is set back by more than five minutes ends the watching, as a sleep does", () => {
  for (const [back, due] of [
    [5 * MINUTE, 1],
    [5 * MINUTE + 1, 0],
    [HOUR, 0],
  ] as const) {
    const b = bench();
    watches(b, "omp", start - 4 * HOUR, start);
    b.clock.now = start - back;
    b.w.offer("omp", { candidates: [{ ...reply("a"), at: b.clock.now - 40 * MINUTE }] });
    expect([back, b.w.count(), b.w.due().length]).toEqual([back, 1, due]);
  }
});

// Paired devices hear of a Codex reply through this alone: Codex has no events.
test("a fresh reply of Codex is told once, when the list has it and the change was told", () => {
  const { box, store } = memory();
  const log: string[] = [],
    replies: FreshReply[] = [];
  let now = start;
  const open = () => {
    const w: Waiting = new Waiting({
      now: () => now,
      store,
      changed: () => log.push("changed " + w.count()),
      fresh: (reply) => {
        replies.push(reply);
        // Whoever is told may ask at once, and a crash from here on tells nobody twice.
        const known = [
          w.offers("codex", reply.key),
          w.seen(reply.key),
          reply.key in JSON.parse(box.text!).marks,
        ];
        log.push(["fresh", w.count(), ...known].join(" "));
      },
    });
    return w;
  };
  let w = open();
  w.offer("codex", { candidates: [] });
  now += MINUTE;
  const one = reply(
      "账本对账",
      -0.5,
      { session: "thread-1", state: "question", ask: "先改哪一处？" },
      "codex",
    ),
    bare = reply("月度汇总", -0.6, { session: "thread-2", state: "failed", line: "三处差异。" }, "codex");
  w.offer("codex", { candidates: [one, bare] });
  expect(log).toEqual(["changed 2", "fresh 2 true false true", "fresh 2 true false true"]);
  const code = (thread: string) => sessionCode("codex", thread);
  expect(replies).toEqual([
    {
      code: code("thread-1"),
      key: one.key,
      state: "question",
      at: one.at,
      name: "账本对账",
      ask: "先改哪一处？",
    },
    {
      code: code("thread-2"),
      key: bare.key,
      state: "failed",
      at: bare.at,
      name: "月度汇总",
      line: "三处差异。",
    },
  ]);
  expect(JSON.stringify(replies)).not.toContain("thread-");
  // The same again, also when it says more, when it was gone for a moment, and after a start.
  w.offer("codex", { candidates: [{ ...one, line: "Other." }, bare] });
  w.offer("codex", { candidates: [] });
  w.offer("codex", { unreadable: "busy" });
  w.offer("codex", { candidates: [one, bare] });
  w = open();
  w.offer("codex", { candidates: [one, bare] });
  expect(replies).toHaveLength(2);
  // The next reply of a session is another one, of the same session. One from ahead of the clock ended now.
  now += MINUTE;
  const next = reply("账本对账", -30, { session: "thread-1" }, "codex");
  w.offer("codex", { candidates: [next, bare] });
  expect(replies.slice(2)).toEqual([
    { code: code("thread-1"), key: next.key, state: "finished", at: now, name: "账本对账" },
  ]);
});

test("no other reply is told: old, seen, of a first look, of OMP, or of a session without an id", () => {
  const { w, clock, fresh } = bench({ fresh: true });
  const of = (name: string, ago: number, more: Partial<Candidate> = {}, source: WaitingSource = "codex") =>
    reply(name, ago, { session: name, ...more }, source);
  w.offer("omp", { candidates: [] });
  // One of them lies ahead of the clock, and has a mark for that.
  w.offer("codex", { candidates: [of("first", 1), of("ahead", -30)] });
  clock.now += 10 * MINUTE;
  w.offer("omp", { candidates: [of("omp", -9, {}, "omp")] });
  w.offer("codex", {
    candidates: [
      of("first", 1),
      of("ahead", -30),
      of("old", -4),
      of("read", -9, { seen: true }),
      of("queued", -9, { seen: true, state: "queued" }),
      of("nameless", -9, { session: undefined }),
      of("before", 0.5),
    ],
  });
  expect(w.count()).toBe(3);
  expect(fresh).toEqual([]);
  // Switched on again there is a first look again.
  w.resetSource("codex");
  clock.now += MINUTE;
  w.offer("codex", { candidates: [of("meanwhile", -10.5)] });
  expect(fresh).toEqual([]);
  clock.now += MINUTE;
  w.offer("codex", { candidates: [of("meanwhile", -10.5), of("now", -11.5)] });
  expect(fresh.map((x) => x.name)).toEqual(["now"]);
});

test("a reply of Codex that is found long after its end is told too when Pocket watched all the while", () => {
  const { w, clock, fresh } = bench();
  for (let ago = 60; ago > 0; ago -= 4) {
    clock.now = start - ago * MINUTE;
    w.offer("codex", { candidates: [] });
  }
  clock.now = start;
  w.offer("codex", { candidates: [reply("a", 40, { session: "a" }, "codex")] });
  expect([fresh.length, w.due().length]).toEqual([1, 1]);
});

// The owner has written that himself. It is offered as seen, and would be no news without that either.
test("a message of the owner's own that waits in the queue of Codex counts as before, and nobody is told of it", () => {
  const { w, clock, unseen, fresh } = bench();
  const queued = reply("queued", 1, { session: "a", state: "queued" }, "codex"),
    other = reply("other", 1, { session: "b" }, "codex");
  w.offer("codex", { candidates: [queued, other] });
  expect([w.count(), w.seen(queued.key)]).toEqual([2, false]);
  expect(unseen().toSorted()).toEqual(["other", "queued"]);
  expect(fresh.map((x) => x.name)).toEqual(["other"]);
  // He takes it back: the reply is the same one, and he knows it.
  clock.now += MINUTE;
  w.offer("codex", { candidates: [{ ...queued, state: "finished" }, other] });
  expect(fresh).toHaveLength(1);
});

test("a reply that is seen when the change is told is no news, and who fails to be told keeps no other back", () => {
  let now = start;
  const told: string[] = [];
  const [a, b, c] = ["a", "b", "c"].map((name, n) => reply(name, -1 - n / 10, { session: name }, "codex"));
  const w: Waiting = new Waiting({
    now: () => now,
    // A page that has this row in front.
    changed: () => w.seen(b!.key) === false && w.look([b!.key]),
    fresh({ name }) {
      told.push(name);
      throw Error("made up");
    },
  });
  w.offer("codex", { candidates: [] });
  now += 2 * MINUTE;
  expect(() => w.offer("codex", { candidates: [a!, b!, c!] })).not.toThrow();
  expect(told).toEqual(["a", "c"]);
  expect([w.size(), w.count()]).toEqual([3, 2]);
});

// A window that was closed is opened again. Its last reply still waits, and is no news.
test("a reply that is on offer again after more than an hour counts, and nobody is reminded of it", () => {
  for (const source of ["omp", "codex"] as const)
    for (const [away, due] of [
      [10 * MINUTE, 1],
      [HOUR, 1],
      [HOUR + 1, 0],
      [DAY, 0],
    ] as const) {
      const { box, store } = memory();
      const { w, clock } = bench({ store });
      const a = reply("a", 0, {}, source);
      w.offer(source, { candidates: [a] });
      clock.now += MINUTE;
      w.offer(source, { candidates: [] });
      clock.now += away;
      w.offer(source, { candidates: [a] });
      // At its time at the latest.
      clock.now += 15 * MINUTE;
      expect([source, away, w.count(), w.due().length]).toEqual([source, away, 1, due]);
      expect(JSON.parse(box.text!).marks[a.key].reminded).toBe(due ? undefined : start + MINUTE + away);
    }
});

test("a reply of the first look that needs a mark of its own is marked as told, too", () => {
  const { box, store } = memory();
  const { w } = bench({ store, fresh: true });
  const ahead = reply("ahead", -30);
  w.offer("omp", { candidates: [ahead, reply("old", 5)] });
  const marks = JSON.parse(box.text!).marks;
  expect(Object.keys(marks)).toEqual([ahead.key]);
  expect(marks[ahead.key]).toMatchObject({ first: start, seen: start, reminded: start, pushed: start });
});

// A setting is no event. Whoever changes it has the menu in front of him, or the command line.
test("a change of the minutes reminds of nothing: what is older than the new ones counts as told", () => {
  for (const [from, to] of [
    [null, 15],
    [60, 15],
    [30, 20],
  ] as const) {
    const { box, store } = memory();
    const { w, clock } = bench({ store });
    const [old, just, young] = [reply("old", 0), reply("just", -5), reply("young", -6)];
    w.offer("omp", { candidates: [old] });
    w.setMinutes(from);
    clock.now = start + 6 * MINUTE;
    w.offer("omp", { candidates: [old, just, young] });
    // To the millisecond as old as the new minutes: that would be due now.
    clock.now = start + (5 + to) * MINUTE;
    expect(w.due()).toEqual([]);
    expect(w.setMinutes(to)).toBe(to);
    expect([from, ...w.due()]).toEqual([from]);
    const marks = JSON.parse(box.text!).marks;
    expect([old, just, young].map((c) => marks[c.key].reminded)).toEqual([clock.now, clock.now, undefined]);
    // The number has not changed, and what is younger has its time still.
    expect(w.count()).toBe(3);
    clock.now += MINUTE;
    expect([from, ...w.due()]).toEqual([from, young.key]);
  }
});

test("while reminders are off nothing is due, however long it waits", () => {
  const { w, clock } = bench();
  const a = reply("a");
  w.offer("omp", { candidates: [a] });
  clock.now += 15 * MINUTE;
  expect(w.due()).toEqual([a.key]);
  w.setMinutes(null);
  for (const later of [0, HOUR, DAY]) {
    clock.now += later;
    expect(w.due()).toEqual([]);
  }
  w.setMinutes(120);
  expect(w.due()).toEqual([]);
  expect(w.count()).toBe(1);
});

test("with more minutes than before a reply that was due has its time again; the same minutes change nothing", () => {
  const { box, store } = memory();
  const { w, clock } = bench({ store });
  const a = reply("a");
  w.offer("omp", { candidates: [a] });
  clock.now += 20 * MINUTE;
  const before = box.text;
  w.setMinutes(15);
  expect(w.due()).toEqual([a.key]);
  expect(box.text).toBe(before);
  w.setMinutes(30);
  expect(w.due()).toEqual([]);
  clock.now += 10 * MINUTE;
  expect(w.due()).toEqual([a.key]);
  // What the owner has seen needs no mark of a reminder.
  w.look([a.key]);
  w.setMinutes(5);
  expect(JSON.parse(box.text!).marks[a.key]).not.toHaveProperty("reminded");
});

test("a change of the minutes counts also for what cannot be read at that moment, or was not looked at yet", () => {
  const { store } = memory();
  const { w, clock } = bench({ store });
  const a = reply("a"),
    codex = reply("codex", 0, {}, "codex");
  w.setMinutes(60);
  w.offer("omp", { candidates: [a] });
  w.offer("codex", { candidates: [codex] });
  clock.now += 20 * MINUTE;
  w.offer("codex", { unreadable: "busy" });
  // Codex is read at once after a start, OMP only 20 seconds later.
  const two = bench({ store, fresh: clock.now });
  for (const list of [w, two.w]) {
    list.setMinutes(15);
    list.offer("omp", { candidates: [a] });
    list.offer("codex", { candidates: [codex] });
    expect([list.count(), ...list.due()]).toEqual([2]);
  }
});

// Its row is missing for that moment only, and a reply of this morning is no news a minute later.
test("a change of the minutes counts also for a reply whose session is at work at that moment", () => {
  for (const atWork of [0, 45 * MINUTE]) {
    const { w, clock } = bench();
    const a = reply("a");
    w.setMinutes(null);
    w.offer("omp", { candidates: [a] });
    clock.now += 10 * HOUR;
    w.offer("omp", { candidates: [] });
    clock.now += atWork;
    w.setMinutes(15);
    clock.now += MINUTE;
    w.offer("omp", { candidates: [a] });
    expect([atWork, w.count(), ...w.due()]).toEqual([atWork, 1]);
  }
});

// How 2.14.1 judges a store, word for word. Whoever goes back to it keeps his marks only if this takes the
// file of this version: it refuses the whole of it for one field too many inside a mark.
function accepted2141(data: unknown) {
  const sources: WaitingSource[] = ["omp", "codex"];
  const validMinutes = (value: unknown): value is number | null =>
    value === null || (typeof value === "number" && Number.isInteger(value) && value >= 5 && value <= 120);
  const record = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === "object" && !Array.isArray(value);
  const times = ["at", "first", "seen", "reminded", "pushed", "gone"];
  const time = (value: unknown) => typeof value === "number" && value >= 0;
  return (
    record(data) &&
    data.version === 1 &&
    validMinutes(data.minutes) &&
    record(data.since) &&
    Object.entries(data.since).every(([name, value]) => sources.some((x) => x === name) && time(value)) &&
    record(data.marks) &&
    Object.entries(data.marks).every(
      ([key, mark]) =>
        isWaitingKey(key) &&
        record(mark) &&
        ["source", "at", "first"].every((name) => name in mark) &&
        Object.entries(mark).every(([name, value]) =>
          name === "source"
            ? Object.hasOwn(data.since as object, String(value))
            : times.includes(name) && time(value),
        ),
    )
  );
}
// What 2.14.1 leaves behind: it knows neither the step nor the app, and marks as told what is due.
function rewritten2141(data: any, now: number) {
  const { version, minutes, since, marks } = structuredClone(data);
  for (const mark of Object.values(marks) as any[])
    if (!("gone" in mark) && !("seen" in mark) && now - mark.at >= minutes * MINUTE)
      ((mark.reminded ??= now), (mark.pushed ??= now));
  return { version, minutes, since, marks };
}

test("the first start of this version on a store of 2.14.1 leaves nothing due and keeps the number", () => {
  const told = reply("told", 30),
    young = reply("young", 3, {}, "codex"),
    seen = reply("seen", 2),
    gone = reply("gone", 10);
  const since = { omp: start - 8 * DAY, codex: start - 8 * DAY };
  const marks = {
    [told.key]: {
      source: "omp",
      at: told.at,
      first: told.at,
      reminded: start - 15 * MINUTE,
      pushed: start - 1,
    },
    [young.key]: { source: "codex", at: young.at, first: young.at },
    [seen.key]: { source: "omp", at: seen.at, first: seen.at, seen: start - MINUTE },
    [gone.key]: { source: "omp", at: gone.at, first: gone.at, gone: start - MINUTE },
  };
  const file = { version: 1, minutes: 15, since, marks };
  expect(accepted2141(file)).toBeTrue();
  const { box, store } = memory(JSON.stringify(file));
  const { w, clock, unseen, fresh } = bench({ store, fresh: true });
  const offer = () => {
    w.offer("omp", { candidates: [told, seen, gone] });
    w.offer("codex", { candidates: [{ ...young, session: "thread" }] });
  };
  offer();
  expect(unseen()).toEqual(["young", "gone", "told"]);
  for (let n = 0; n < 8; n++) {
    clock.now += 5 * MINUTE;
    offer();
    expect([w.count(), ...w.due()]).toEqual([3]);
  }
  expect(fresh).toEqual([]);
  // The times that stood there stand, and being told is no look.
  expect(JSON.parse(box.text!)).toEqual({
    version: 1,
    step: 2,
    app: false,
    minutes: 15,
    since,
    marks: {
      [told.key]: marks[told.key],
      [young.key]: { ...marks[young.key], reminded: start, pushed: start },
      [seen.key]: { ...marks[seen.key], reminded: start, pushed: start },
      [gone.key]: { source: "omp", at: gone.at, first: gone.at, reminded: start, pushed: start },
    },
  });
  // That is written with the first call, whatever it is, so that it happens once.
  const again = memory(JSON.stringify({ ...file, marks: { [told.key]: marks[told.key] } }));
  bench({ store: again.store, fresh: true }).w.settle();
  expect(JSON.parse(again.box.text!).step).toBe(2);
  // What comes from now on is due in its time, and the next start is no first one.
  const next = reply("next", -40);
  w.offer("omp", { candidates: [told, seen, gone, next] });
  const two = bench({ store, fresh: start + 55 * MINUTE });
  two.w.offer("omp", { candidates: [told, seen, gone, next] });
  expect(two.w.due()).toEqual([next.key]);
});

// Another version has judged by other rules what is worth a reminder.
test("a store of any other step is one of a first start, and the owner's minutes stay as they were", () => {
  const { box, store } = memory();
  const { w } = bench({ store });
  const a = reply("a");
  w.offer("omp", { candidates: [a] });
  w.setMinutes(30);
  for (const [step, due] of [
    [2, 1],
    [1, 0],
    [3, 0],
    ["2", 0],
    [null, 0],
  ] as const) {
    const other = memory(JSON.stringify({ ...JSON.parse(box.text!), step }));
    const two = bench({ store: other.store, fresh: start + 30 * MINUTE });
    two.w.offer("omp", { candidates: [a] });
    expect([step, two.w.minutes, two.w.count(), two.w.due().length]).toEqual([step, 30, 1, due]);
    expect(JSON.parse(other.box.text!).step).toBe(2);
  }
});

test("2.14.1 takes the store of this version, and the way forward again is a first start again", () => {
  const { box, store } = memory();
  const { w, clock } = bench({ store });
  const names = ["open", "seen", "shown", "gone"],
    [open, seen, shown, gone] = names.map((name) => reply(name)),
    old = reply("old", 30, {}, "codex");
  w.app = true;
  w.offer("omp", { candidates: [open!, seen!, shown!, gone!] });
  w.offer("codex", { candidates: [old] });
  w.look([seen!.key]);
  clock.now += 10 * MINUTE;
  w.offer("omp", { candidates: [open!, seen!, shown!] });
  w.confirm([shown!.key]);
  const file = JSON.parse(box.text!);
  expect([file.step, file.app, Object.keys(file.marks).length]).toEqual([2, true, 5]);
  expect(accepted2141(file)).toBeTrue();
  w.setMinutes(null);
  expect(accepted2141(JSON.parse(box.text!))).toBeTrue();
  // That it can say no: a field inside a mark is what it does not take.
  const odd = structuredClone(file);
  odd.marks[open!.key].told = 1;
  expect(accepted2141(odd)).toBeFalse();
  // Two hours with 2.14.1.
  const back = memory(JSON.stringify(rewritten2141(file, clock.now + HOUR)));
  const two = bench({ store: back.store, fresh: clock.now + 2 * HOUR });
  two.w.offer("omp", { candidates: [open!, seen!, shown!, gone!] });
  two.w.offer("codex", { candidates: [old] });
  expect([two.w.app, two.w.count(), ...two.w.due()]).toEqual([false, 4]);
});

// After a start this says whether to wait for a report of the menu bar app.
test("whether an app reports on the owner survives a start, and is written when it changes", () => {
  const { box, store } = memory();
  const { w, clock } = bench({ store });
  const a = reply("a");
  w.offer("omp", { candidates: [a] });
  expect(w.app).toBeFalse();
  for (const value of [true, false, true]) {
    const before = box.saves;
    w.app = value;
    w.app = value;
    expect([w.app, box.saves - before]).toEqual([value, 1]);
    expect(bench({ store, fresh: true }).w.app).toBe(value);
  }
  // No change of the list, so nobody is told of it.
  const two = bench({ store, fresh: clock.now });
  two.w.app = false;
  expect(two.told()).toBe(0);
  // Without a store nobody knows, and what else may stand there costs none of the marks.
  expect(bench().w.app).toBeFalse();
  for (const app of ["yes", 1, null, undefined]) {
    const odd = bench({
      store: memory(JSON.stringify({ ...JSON.parse(box.text!), app })).store,
      fresh: true,
    });
    odd.w.offer("omp", { candidates: [a] });
    expect([odd.w.app, odd.w.count()]).toEqual([false, 1]);
  }
});

test("a change of the list, the count or the notes is told once, and nothing else is", () => {
  const { w, clock, told } = bench();
  const tells = (f: () => void) => {
    const before = told();
    f();
    return told() - before;
  };
  const a = reply("a", 1, { session: "a" }),
    b = reply("b", 2),
    c = reply("c", 3);
  const offer = (...candidates: Candidate[]) => w.offer("omp", { candidates });
  expect(told()).toBe(0);
  expect(tells(() => offer(a, b, c))).toBe(1);
  clock.now += 5000;
  expect(tells(() => offer(c, a, b))).toBe(0);
  expect(tells(() => offer(a, { ...b, line: "A line." }, c))).toBe(1);
  expect(tells(() => offer(a, { ...b, state: "queued" }, c))).toBe(1);
  expect(tells(() => w.look([b.key, c.key]))).toBe(1);
  expect(tells(() => w.look([b.key]))).toBe(0);
  expect(tells(() => w.sawSession("a"))).toBe(1);
  expect(tells(() => w.sawSession("a"))).toBe(0);
  expect(tells(() => w.offer("codex", { unreadable: "busy" }))).toBe(1);
  expect(tells(() => w.offer("codex", { unreadable: "busy" }))).toBe(0);
  expect(tells(() => w.offer("codex", { unreadable: "no folder" }))).toBe(1);
  expect(tells(() => w.resetSource("codex"))).toBe(1);
  expect(tells(() => w.resetSource("codex"))).toBe(0);
  expect(tells(() => w.setMinutes(30))).toBe(0);
  expect(tells(() => w.settle())).toBe(0);
  // Due, and then marked as reminded: the list looks the same.
  expect(tells(() => offer(reply("d", 0)))).toBe(1);
  clock.now += HOUR;
  expect(tells(() => w.settle())).toBe(0);
  expect(tells(() => w.confirm(w.due()))).toBe(0);
  // Time alone takes a row away.
  w.look([reply("d", 0).key]);
  clock.now += DAY;
  expect(tells(() => w.settle())).toBe(1);
  expect(w.list()).toEqual([]);
  expect(tells(() => w.settle())).toBe(0);
  // A thirteenth row changes only the count.
  const many = Array.from({ length: 13 }, (_, n) => reply("s" + n, -1500));
  clock.now = start + 1500 * MINUTE;
  many.sort((x, y) => (x.key < y.key ? -1 : 1));
  expect(tells(() => offer(...many.slice(0, 12)))).toBe(1);
  const before = w.list();
  expect(tells(() => offer(...many))).toBe(1);
  expect(w.list()).toEqual(before);
});

test("who is told can ask at once, and sees the new state", () => {
  const seen: [number, number][] = [];
  let now = start;
  const w: Waiting = new Waiting({
    now: () => now,
    changed: () => {
      seen.push([w.count(), w.notes().length]);
      // A call from in here changes nothing and is no reason to tell again.
      if (seen.length < 9) w.settle();
    },
  });
  w.offer("omp", { candidates: [] });
  w.offer("omp", { unreadable: "busy" });
  now += MINUTE;
  w.offer("omp", { candidates: [reply("a", -0.5)] });
  w.look([reply("a", -0.5).key]);
  expect(seen).toEqual([
    [0, 1],
    [1, 0],
    [0, 0],
  ]);
});

test("the marks are kept in the data folder, for this user only and unreadable without the key", () => {
  const dir = folder();
  const { w, clock } = bench({ store: waitingStore(dir) });
  // As much as there can be: 64 replies with every time that is kept, some of them not whole numbers.
  const many = Array.from({ length: 80 }, (_, n) => reply("s" + n, 0.12345 * n));
  w.offer("omp", { candidates: many });
  clock.now += HOUR + 0.123;
  w.settle();
  w.look(many.slice(0, 79).map((x) => x.key));
  w.offer("omp", { candidates: [] });
  expect(readdirSync(dir).toSorted()).toEqual(["waiting-v2.key", "waiting-v2.sealed"]);
  for (const name of readdirSync(dir)) expect(statSync(join(dir, name)).mode & 0o777).toBe(0o600);
  expect(readFileSync(join(dir, "waiting-v2.sealed"), "latin1")).not.toContain(many[0].key);
  const two = bench({ store: waitingStore(dir), fresh: true });
  two.clock.now = clock.now;
  two.w.offer("omp", { candidates: many.slice(0, 64) });
  expect(two.w.list()).toHaveLength(12);
  expect(two.w.count()).toBe(0);
});

test("a store that cannot be opened is quiet once, and the next start knows its marks again", () => {
  const a = reply("a", 1),
    b = reply("b", -1);
  const damage: Record<string, (dir: string) => void> = {
    "another content": (dir) => writeFileSync(join(dir, "waiting-v2.sealed"), "damaged"),
    "too large": (dir) => writeFileSync(join(dir, "waiting-v2.sealed"), "x".repeat(1024 * 1024)),
    "readable for others": (dir) => chmodSync(join(dir, "waiting-v2.sealed"), 0o644),
    "a link": (dir) => {
      rmSync(join(dir, "waiting-v2.sealed"));
      writeFileSync(join(dir, "elsewhere"), "of somebody", { mode: 0o600 });
      symlinkSync(join(dir, "elsewhere"), join(dir, "waiting-v2.sealed"));
    },
    "the key is lost": (dir) => rmSync(join(dir, "waiting-v2.key")),
    "the key is cut": (dir) => writeFileSync(join(dir, "waiting-v2.key"), "short"),
  };
  for (const [name, break_] of Object.entries(damage)) {
    const dir = folder();
    bench({ store: waitingStore(dir) }).w.offer("omp", { candidates: [a] });
    break_(dir);
    const two = bench({ store: waitingStore(dir), fresh: true });
    two.w.offer("omp", { candidates: [a] });
    expect([name, two.w.count(), two.w.list().length]).toEqual([name, 0, 1]);
    two.clock.now += 2 * MINUTE;
    two.w.offer("omp", { candidates: [a, b] });
    const three = bench({ store: waitingStore(dir), fresh: true });
    three.clock.now += 3 * MINUTE;
    three.w.offer("omp", { candidates: [a, b] });
    expect([name, ...three.unseen()]).toEqual([name, "b"]);
    // Only the two files of this store are ever replaced.
    if (name === "a link") expect(readFileSync(join(dir, "elsewhere"), "utf8")).toBe("of somebody");
  }
});

// Old marks on the disk are worse than none: they are believed, and everything since then is a burst.
test("a store that was touched while Pocket runs is written all the same", () => {
  const file = (dir: string) => join(dir, "waiting-v2.sealed");
  const touch: Record<string, (dir: string) => void> = {
    "the same mode again": (dir) => chmodSync(file(dir), 0o600),
    "read by a tool that puts the times back": (dir) => {
      const { atime, mtime } = statSync(file(dir));
      utimesSync(file(dir), atime, mtime);
    },
    "a hard link made and removed": (dir) => {
      linkSync(file(dir), join(dir, "link"));
      rmSync(join(dir, "link"));
    },
    "the same bytes again": (dir) => writeFileSync(file(dir), readFileSync(file(dir))),
    "the file is gone": (dir) => rmSync(file(dir)),
    "another key": (dir) => writeFileSync(join(dir, "waiting-v2.key"), "x".repeat(32)),
  };
  for (const [name, act] of Object.entries(touch)) {
    const dir = folder();
    const { w, clock } = bench({ store: waitingStore(dir) });
    act(dir);
    const all: Candidate[] = [];
    for (let n = 0; n < 40; n++) {
      clock.now += 3 * HOUR;
      all.push(reply("c" + n, -180 * (n + 1), {}, "codex"));
      w.offer("codex", { candidates: all });
      w.look(all.map((x) => x.key));
      w.settle();
    }
    const open = reply("open", -7200.5, {}, "codex");
    clock.now += MINUTE;
    w.offer("codex", { candidates: [...all, open] });
    const two = bench({ store: waitingStore(dir), fresh: clock.now + MINUTE });
    two.w.offer("codex", { candidates: [...all, open] });
    expect([name, ...two.unseen()]).toEqual([name, "open"]);
    expect(two.w.count()).toBe(1);
    expect(readdirSync(dir).toSorted()).toEqual(["waiting-v2.key", "waiting-v2.sealed"]);
  }
});

test("a second writer, the last call of an older service, does not freeze the marks", () => {
  const dir = folder();
  const old = bench({ store: waitingStore(dir) });
  const { w, clock } = bench({ store: waitingStore(dir), fresh: true });
  old.w.setMinutes(30);
  const all = Array.from({ length: 20 }, (_, n) => reply("c" + n, 60 * n + 1, {}, "codex"));
  w.offer("codex", { candidates: all });
  w.look(all.map((x) => x.key));
  expect(w.count()).toBe(0);
  const two = bench({ store: waitingStore(dir), fresh: clock.now + MINUTE });
  two.w.offer("codex", { candidates: all });
  expect(two.w.count()).toBe(0);
});

// What a full disk leaves behind at the first write. Every write failed from then on, and every
// start was a first one.
test("an empty key without a store does not make every start a first one", () => {
  const dir = folder();
  writeFileSync(join(dir, "waiting-v2.key"), "", { mode: 0o600 });
  const { w, clock, unseen } = bench({ store: waitingStore(dir) });
  const a = reply("a", 1);
  w.offer("omp", { candidates: [a] });
  expect(unseen()).toEqual(["a"]);
  const two = bench({ store: waitingStore(dir), fresh: clock.now + 1000 });
  two.w.offer("omp", { candidates: [a] });
  expect(two.unseen()).toEqual(["a"]);
});

// What the system refuses, it refuses for a while. What stands in the store is still the best there is.
const refusals: Record<string, (dir: string) => () => void> = {
  "no room": () => {
    const real = fs.writeFileSync,
      spy = spyOn(fs, "writeFileSync").mockImplementation(((to: unknown, ...more: [string]) => {
        // The file is there by then, with nothing in it.
        if (typeof to === "number") throw Object.assign(Error("ENOSPC: no space left"), { code: "ENOSPC" });
        return real(to as string, ...more);
      }) as typeof fs.writeFileSync);
    return () => spy.mockRestore();
  },
  "no right": (dir) => {
    chmodSync(dir, 0o500);
    return () => chmodSync(dir, 0o700);
  },
};
const bytes = (dir: string) =>
  readdirSync(dir)
    .sort()
    .map((name) => [name, readFileSync(join(dir, name), "hex")]);

test("after a write that the system refused and a start what waited still waits; a reply that was seen after the last good write may count again", () => {
  for (const [what, refuse] of Object.entries(refusals)) {
    // The one who may do anything is refused nothing.
    if (what === "no right" && !process.getuid?.()) continue;
    const dir = folder(),
      { w, clock, unseen } = bench({ store: waitingStore(dir) }),
      three = ["a", "b", "c"].map((name, n) => reply(name, n + 1)),
      before = reply("before", 9),
      fourth = reply("fourth", -1);
    w.offer("omp", { candidates: [...three, before] });
    w.look([before.key]);
    expect(unseen()).toEqual(["a", "b", "c"]);
    const good = bytes(dir);
    expect(good.map(([name]) => name)).toEqual(["waiting-v2.key", "waiting-v2.sealed"]);
    const over = refuse(dir);
    try {
      clock.now += 2 * MINUTE;
      w.offer("omp", { candidates: [fourth, ...three, before] });
      w.look([three[2]!.key]);
      for (let n = 0; n < 3; n++) w.settle();
      // The list goes on, and nothing in the folder is touched.
      expect([what, ...unseen()]).toEqual([what, "fourth", "a", "b"]);
      expect(bytes(dir)).toEqual(good);
    } finally {
      over();
    }
    // Pocket starts again before anything was written.
    const next = bench({ store: waitingStore(dir), fresh: clock.now + MINUTE });
    next.w.offer("omp", { candidates: [fourth, ...three, before] });
    expect([what, next.w.count(), ...next.unseen()]).toEqual([what, 4, "fourth", "a", "b", "c"]);
  }
});

test("a write that was refused is made up for as soon as there is room, also when it was the first", () => {
  for (const [what, refuse] of Object.entries(refusals)) {
    if (what === "no right" && !process.getuid?.()) continue;
    const dir = folder(),
      a = reply("a", 1),
      over = refuse(dir);
    let first: ReturnType<typeof bench>;
    try {
      first = bench({ store: waitingStore(dir) });
      first.w.offer("omp", { candidates: [a] });
      for (let n = 0; n < 3; n++) first.w.settle();
    } finally {
      over();
    }
    first.w.settle();
    const next = bench({ store: waitingStore(dir), fresh: first.clock.now + MINUTE });
    next.w.offer("omp", { candidates: [a] });
    expect([what, ...next.unseen()]).toEqual([what, "a"]);
  }
});

test("a write that is refused twice says so, and leaves no old marks behind", () => {
  const dir = folder();
  const store = waitingStore(dir);
  store.load();
  store.save({ n: 1 });
  expect(waitingStore(dir).load()).toEqual({ n: 1 });
  // Nothing of that size is written. That is no refusal of the system, which would pass.
  expect(() => store.save("x".repeat(33 * 1024))).toThrow();
  expect(readdirSync(dir)).toEqual([]);
  store.save({ n: 2 });
  expect(waitingStore(dir).load()).toEqual({ n: 2 });
  // In a folder that is no longer private nothing is removed.
  const before = readdirSync(dir).map((name) => [name, readFileSync(join(dir, name), "hex")]);
  chmodSync(dir, 0o755);
  expect(() => store.save({ n: 3 })).toThrow();
  expect(readdirSync(dir).map((name) => [name, readFileSync(join(dir, name), "hex")])).toEqual(before);
  chmodSync(dir, 0o700);
  store.save({ n: 4 });
  expect(waitingStore(dir).load()).toEqual({ n: 4 });
});

test("without a place to keep the marks the list works, and a write that failed is made up for", () => {
  // A data folder that others can read is not used, and nothing in it is touched.
  const dir = folder();
  writeFileSync(join(dir, "waiting-v2.sealed"), "not ours to judge");
  chmodSync(dir, 0o755);
  const { w, unseen } = bench({ store: waitingStore(dir) });
  w.offer("omp", { candidates: [reply("a", 1)] });
  w.setMinutes(30);
  w.settle();
  expect(unseen()).toEqual(["a"]);
  expect(w.minutes).toBe(30);
  expect(readdirSync(dir)).toEqual(["waiting-v2.sealed"]);
  expect(readFileSync(join(dir, "waiting-v2.sealed"), "utf8")).toBe("not ours to judge");
  // A full disk, for a while.
  const { box, store } = memory();
  let full = true;
  const two = bench({
    store: {
      load: store.load,
      save(data) {
        if (full) throw Error("no space");
        store.save(data);
      },
    },
  });
  two.w.offer("omp", { candidates: [reply("b", 1)] });
  two.w.look([reply("b", 1).key]);
  expect(box.text).toBeUndefined();
  full = false;
  two.w.settle();
  expect(JSON.parse(box.text!).marks[reply("b", 1).key].seen).toBe(start);
  two.w.settle();
  expect(box.saves).toBe(1);
});

test("what was given to the store does not change afterwards", () => {
  const given: { data: unknown; text: string }[] = [];
  const { w } = bench({
    store: { load() {}, save: (data) => given.push({ data, text: JSON.stringify(data) }) },
  });
  w.offer("omp", { candidates: [reply("a", 1)] });
  w.look([reply("a", 1).key]);
  w.offer("omp", { candidates: [] });
  expect(given.length).toBeGreaterThan(3);
  for (const { data, text } of given) expect(JSON.stringify(data)).toBe(text);
});

test("the last 64 sessions that a device looked at are remembered", () => {
  const { w, unseen } = bench();
  for (let n = 0; n < 65; n++) w.sawSession("s" + n);
  // Looked at again, it is one of the latest.
  w.sawSession("s1");
  w.sawSession("s65");
  w.offer("omp", { candidates: [0, 1, 2, 3, 65].map((n) => reply("s" + n, n + 1, { session: "s" + n })) });
  expect(unseen()).toEqual(["s0", "s2"]);
});

test("a reply that nobody saw can be made a bookmark, too", () => {
  const { box, store } = memory();
  const { w, clock, unseen } = bench({ store });
  const mark = (c: Candidate) => JSON.parse(box.text!).marks[c.key];
  const a = reply("a", 1);
  w.offer("omp", { candidates: [a] });
  w.look([a.key], false);
  expect(unseen()).toEqual(["a"]);
  expect(mark(a)).toEqual({ source: "omp", at: a.at, first: start, reminded: start, pushed: start });
  // The time at which it would have been due passes: nothing is new.
  clock.now += HOUR;
  w.settle();
  expect(mark(a)).toMatchObject({ reminded: start, pushed: start });
});

test("a clock that is far ahead for a moment brings nothing back that was seen", () => {
  const { w, clock, unseen } = bench();
  const a = reply("a", 1),
    b = reply("b", 2);
  w.offer("omp", { candidates: [a, b] });
  w.look([a.key, b.key]);
  w.offer("omp", { candidates: [b] });
  // a is too old by this clock, and is forgotten.
  clock.now = start + 8 * DAY;
  w.offer("omp", { candidates: [b] });
  clock.now = start + MINUTE;
  w.offer("omp", { candidates: [a, b] });
  expect(unseen()).toEqual([]);
});

// A drained battery: the Mac starts with a clock that is days behind, and Pocket before the time is set.
test("a start with a clock that is behind brings nothing back that was seen", () => {
  const { store } = memory();
  const { w, clock } = bench({ store });
  const all = Array.from({ length: 300 }, (_, n) => reply("c" + n, n * 30, {}, "codex")),
    closed = Array.from({ length: 10 }, (_, n) => reply("w" + n, n * 60 + 1));
  w.setMinutes(30);
  w.offer("codex", { candidates: all });
  w.offer("omp", { candidates: closed });
  w.look([...all, ...closed].map((x) => x.key));
  w.offer("omp", { candidates: [] });
  const two = bench({ store, fresh: clock.now - 365 * DAY });
  for (const now of [two.clock.now, start + HOUR]) {
    two.clock.now = now;
    two.w.offer("omp", { candidates: [] });
    two.w.offer("codex", { candidates: all });
  }
  two.w.offer("omp", { candidates: closed });
  expect(two.w.count()).toBe(0);
  const three = bench({ store, fresh: start + 2 * HOUR });
  three.w.offer("codex", { candidates: all });
  three.w.offer("omp", { candidates: closed });
  expect(three.w.count()).toBe(0);
  expect(three.w.minutes).toBe(30);
});

// A phone shows the rows of one source. They must not be lost behind twelve rows of the other.
test("the rows of one source can be asked for alone, and a change among them is told", () => {
  const { w, told } = bench();
  const omp = Array.from({ length: 14 }, (_, n) => reply("o" + n, n + 1)),
    codex = [
      reply("c-new", 20, {}, "codex"),
      reply("c-seen", 25, {}, "codex"),
      reply("c-old", 30, {}, "codex"),
    ];
  w.offer("omp", { candidates: omp });
  w.offer("codex", { candidates: codex });
  w.look([codex[1]!.key]);
  // Twelve rows, all of OMP: they are newer.
  expect(w.list().every((x) => x.source === "omp")).toBe(true);
  expect(w.list("codex").map((x) => [x.name, x.seen])).toEqual([
    ["c-new", false],
    ["c-old", false],
    ["c-seen", true],
  ]);
  expect(w.list("omp")).toEqual(w.list());
  expect([w.count(), w.count("codex"), w.count("omp")]).toEqual([16, 2, 14]);
  // Nothing of this shows in the twelve rows or in the number of the other source.
  const before = told();
  w.look([codex[2]!.key]);
  expect(told()).toBe(before + 1);
  expect(w.list("codex").map((x) => [x.name, x.seen])).toEqual([
    ["c-new", false],
    ["c-seen", true],
    ["c-old", true],
  ]);
  // Nor does this: the same replies, and one of them has a line now.
  const again = told();
  w.offer("codex", { candidates: codex.map((c) => (c === codex[1] ? { ...c, line: "三处差异" } : c)) });
  expect([told(), w.count()]).toEqual([again + 1, 15]);
  // Of one source, too, no more than twelve.
  w.offer("codex", {
    candidates: Array.from({ length: 15 }, (_, n) => reply("many" + n, n + 1, {}, "codex")),
  });
  expect(w.list("codex")).toHaveLength(12);
  expect(w.count("codex")).toBe(15);
});
