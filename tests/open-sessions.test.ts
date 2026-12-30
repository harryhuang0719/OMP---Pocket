import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSessions, type Kept } from "../scripts/open-sessions.ts";
import type { Guest } from "../src/window-end.ts";

const minute = 60_000,
  hour = 60 * minute;
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});
const ended = Bun.spawnSync(["/usr/bin/true"]).pid;
const guest = (n: number, pid = process.pid): Guest => {
  const id = `${String(n).repeat(8)}-1234-7000-8000-000000000000`;
  return { key: id.slice(0, 13), pid, id, access: "control" };
};
const run = (steps = 3) => ({
  room: "11111111-2222-4333-8444-555555555555",
  start: 1_799_999_000_000,
  steps,
});
type Window = { pid: number; sessionId: string; access: string };
const window = (g: Guest, pid = g.pid, access = g.access): Window => ({ pid, sessionId: g.id, access });

// A computer on which OMP windows come and go, and Pocket is started again and again.
function host() {
  const root = mkdtempSync(join(tmpdir(), "pocket-open-"));
  roots.push(root);
  const file = join(root, "open-sessions.json");
  let now = 1_800_000_000_000,
    boot = now - 40 * hour;
  const told: string[] = [];
  const pace = { every: 5 };
  let telling: Promise<void> | undefined;
  const start = (...back: Window[]) => {
    const open: Guest[] = [],
      asked: string[] = [];
    let lookups = 0,
      wake = () => {};
    const desk = {
      attached: () => open,
      onGone: undefined as undefined | ((g: Guest, at: number) => void),
      onChange: undefined as undefined | (() => void),
      waiting: () => back.length > 0,
      watch: (listener: () => void) => ((wake = listener), () => (wake = () => {})),
      async offered() {
        lookups++;
        return back.slice();
      },
      async rejoin(w: Window) {
        asked.push(w.sessionId.slice(0, 13));
        back.splice(back.indexOf(w), 1);
        open.push({ key: w.sessionId.slice(0, 13), pid: w.pid, id: w.sessionId, access: w.access });
      },
    };
    const kept = openSessions(root, desk, {
      now: () => now,
      boot: () => boot,
      every: pace.every,
      pauses: [1, 5, 10],
      async interrupted(g, at) {
        told.push(g.key + "@" + (at - 1_800_000_000_000));
        await telling;
      },
    });
    return {
      ...kept,
      open,
      asked,
      get lookups() {
        return lookups;
      },
      // A window connects to Pocket.
      comes(...windows: Window[]) {
        back.push(...windows);
        wake();
      },
      // The OMP of an open session has ended.
      ends(n: number, at = now) {
        const [gone] = open.splice(
          open.findIndex((g) => g.key === guest(n).key),
          1,
        );
        desk.onGone!(gone!, at);
      },
      letsGo: () => (open.length = 0),
      changes: () => desk.onChange?.(),
    };
  };
  return {
    root,
    file,
    start,
    told,
    pace,
    // The next interruption is not told before this is over.
    tells: (until?: Promise<void>) => (telling = until),
    later: (ms: number) => (now += ms),
    reboots: () => (boot = now),
    saved: (): { guests: Kept[]; stopped?: number } => JSON.parse(readFileSync(file, "utf8")),
  };
}
const settle = () => Bun.sleep(50);

test("sessions that were open come back after an unexpected exit, whenever that was", async () => {
  const h = host(),
    first = h.start();
  first.open.push(guest(1), guest(2));
  await settle();
  expect(h.saved().guests).toEqual([guest(1), guest(2)]);
  expect(statSync(h.file).mode & 0o777).toBe(0o600);
  first.abandon();
  h.later(3 * hour);
  const again = h.start(window(guest(2)), window(guest(1)));
  await settle();
  // The one the phone showed is first and is shown again. The others do not take its place.
  expect(again.asked).toEqual([guest(1).key, guest(2).key]);
  expect(h.told).toEqual([]);
  again.stop();
});

test("after a clean stop they come back for ten minutes", async () => {
  const h = host(),
    first = h.start();
  first.open.push(guest(1));
  await settle();
  first.stop();
  h.later(9 * minute);
  const soon = h.start(window(guest(1)));
  await settle();
  expect(soon.asked).toEqual([guest(1).key]);
  soon.stop();
  h.later(11 * minute);
  const late = h.start(window(guest(1)));
  await settle();
  expect(late.asked).toEqual([]);
  late.stop();
});

test("a session whose OMP has ended comes back with the next OMP that opens it", async () => {
  const h = host(),
    pocket = h.start();
  pocket.open.push(guest(1), guest(2));
  await settle();
  pocket.ends(1);
  await settle();
  expect(h.saved().guests).toMatchObject([guest(2), { ...guest(1), lost: 1_800_000_000_000 }]);
  expect(pocket.awaited()).toEqual([
    { ref: "m:" + guest(1).key, at: 1_800_000_000_000, session: guest(1).id },
  ]);
  h.later(20 * minute);
  pocket.comes(window(guest(3)), window(guest(1), 4711));
  await settle();
  expect(pocket.asked).toEqual([guest(1).key]);
  expect(pocket.awaited()).toEqual([]);
  expect(h.saved().guests).toEqual([guest(2), guest(1, 4711)]);
  pocket.stop();
});

test("the Mac starts again: what was open or had just ended comes back during the next day", async () => {
  const h = host(),
    before = h.start();
  before.open.push(guest(1), { ...guest(2), run: run() });
  await settle();
  before.ends(1);
  h.later(14 * minute);
  before.stop();
  h.later(3 * minute);
  h.reboots();
  h.later(11 * minute);
  // The number of the old process may belong to any other by now.
  const after = h.start();
  await settle();
  expect(h.told).toEqual([guest(2).key + "@" + 14 * minute]);
  expect(after.asked).toEqual([]);
  h.later(20 * hour);
  after.comes(window(guest(2), 4711), window(guest(1), 4712));
  await settle();
  expect(after.asked.sort()).toEqual([guest(1).key, guest(2).key]);
  after.stop();
});

test("after a day nobody waits for a session any more", async () => {
  const h = host(),
    pocket = h.start();
  pocket.open.push(guest(1));
  await settle();
  pocket.ends(1);
  h.later(24 * hour + minute);
  await settle();
  expect(h.saved().guests).toEqual([]);
  pocket.comes(window(guest(1), 4711));
  await settle();
  expect(pocket.asked).toEqual([]);
  pocket.stop();
});

test("a session that was let go stays away, also when it is opened again", async () => {
  const h = host(),
    pocket = h.start();
  pocket.open.push(guest(1));
  await settle();
  pocket.letsGo();
  await settle();
  expect(h.saved().guests).toEqual([]);
  pocket.comes(window(guest(1), 4711));
  await settle();
  expect(pocket.asked).toEqual([]);
  // The same for one that came back by the owner's own hand while it was looked for.
  pocket.open.push(guest(2));
  await settle();
  pocket.ends(2);
  await settle();
  pocket.open.push(guest(2, 4712));
  await settle();
  pocket.letsGo();
  await settle();
  pocket.comes(window(guest(2), 4713));
  await settle();
  expect(pocket.asked).toEqual([]);
  pocket.stop();
});

test("only with the access it had, and only when it is clear which window it is", async () => {
  const h = host(),
    pocket = h.start();
  pocket.open.push({ ...guest(1), access: "view" }, guest(2), guest(3));
  await settle();
  for (const n of [1, 2, 3]) pocket.ends(n);
  pocket.comes(
    window(guest(1), 4711, "control"),
    window(guest(2), 4712, "view"),
    window(guest(3), 4713),
    window(guest(3), 4714),
  );
  await settle();
  expect(pocket.asked).toEqual([]);
  expect(pocket.awaited()).toHaveLength(3);
  pocket.stop();
});

test("a task that ended with its OMP while Pocket was away is told once", async () => {
  const h = host(),
    first = h.start();
  first.open.push({ ...guest(1), run: run() }, { ...guest(2, ended), run: run(5) }, guest(3, ended));
  await settle();
  first.abandon();
  h.later(minute);
  // The OMP of the first goes on. That is no interruption.
  const second = h.start(window(guest(1)));
  await settle();
  expect(second.asked).toEqual([guest(1).key]);
  expect(h.told).toEqual([guest(2).key + "@0"]);
  expect(
    h
      .saved()
      .guests.filter((g) => g.lost)
      .map((g) => [g.key, g.run]),
  ).toEqual([
    [guest(2).key, undefined],
    [guest(3).key, undefined],
  ]);
  second.abandon();
  const third = h.start();
  await settle();
  expect(h.told).toHaveLength(1);
  third.stop();
});

test("an OMP that ends while Pocket still looks for it is noticed", async () => {
  const h = host(),
    child = Bun.spawn(["/bin/sleep", "60"], { stdio: ["ignore", "ignore", "ignore"] }),
    first = h.start();
  first.open.push({ ...guest(1, child.pid), run: run() });
  await settle();
  first.abandon();
  h.later(minute);
  const second = h.start();
  await settle();
  expect(h.told).toEqual([]);
  child.kill();
  await child.exited;
  await settle();
  expect(h.told).toEqual([guest(1).key + "@" + minute]);
  second.comes(window(guest(1), 4711));
  await settle();
  expect(second.asked).toEqual([guest(1).key]);
  second.stop();
});

test("an OMP that never came back is not said to have been interrupted much later", async () => {
  const h = host(),
    child = Bun.spawn(["/bin/sleep", "60"], { stdio: ["ignore", "ignore", "ignore"] }),
    first = h.start();
  first.open.push({ ...guest(1, child.pid), run: run() });
  await settle();
  first.abandon();
  const second = h.start();
  h.later(4 * minute); // Long enough for it to finish and to be closed by its owner.
  await settle();
  child.kill();
  await child.exited;
  await settle();
  expect(h.told).toEqual([]);
  expect(second.awaited()).toHaveLength(1);
  second.stop();
});

test("other windows that wait do not make Pocket look again and again", async () => {
  const h = host(),
    pocket = h.start(window(guest(5)));
  await settle();
  expect(pocket.lookups).toBe(0); // Nothing is missing.
  pocket.open.push(guest(1));
  await settle();
  pocket.ends(1);
  await Bun.sleep(150);
  expect(pocket.lookups).toBeLessThanOrEqual(3);
  const before = pocket.lookups;
  await Bun.sleep(100);
  expect(pocket.lookups).toBe(before);
  // OMP is in the list a moment after it has connected.
  pocket.comes(window(guest(6)));
  await Bun.sleep(3);
  pocket.comes(window(guest(1), 4711));
  await settle();
  expect(pocket.asked).toEqual([guest(1).key]);
  pocket.stop();
});

test("only a private, well-formed record is used", async () => {
  const good = JSON.stringify({ guests: [guest(1)] });
  for (const [text, spoil] of [
    ["{", undefined],
    ["[]", undefined],
    [JSON.stringify({ guests: [{ ...guest(1), pid: 1 }] }), undefined],
    [JSON.stringify({ guests: [{ ...guest(1), key: "../../etc" }] }), undefined],
    [JSON.stringify({ guests: [{ ...guest(1), lost: "now" }] }), undefined],
    [JSON.stringify({ guests: [{ ...guest(1), run: { ...run(), room: "../x" } }] }), undefined],
    [JSON.stringify({ guests: Array.from({ length: 13 }, () => guest(1)) }), undefined],
    [good, (f: string) => chmodSync(f, 0o644)],
  ] as const) {
    const h = host();
    writeFileSync(h.file, text, { mode: 0o600 });
    spoil?.(h.file);
    const pocket = h.start(window(guest(1)));
    await settle();
    expect(pocket.asked).toEqual([]);
    pocket.stop();
  }
  const h = host(),
    other = join(h.root, "other");
  writeFileSync(other, good, { mode: 0o600 });
  symlinkSync(other, h.file);
  const pocket = h.start(window(guest(1)));
  await settle();
  expect(pocket.asked).toEqual([]);
  pocket.stop();
  expect(readFileSync(other, "utf8")).toBe(good);
  expect(existsSync(h.file)).toBe(true);
});

test("what is let go, begins or ends is written down at once", async () => {
  const h = host();
  h.pace.every = hour;
  const pocket = h.start(),
    now = () => h.saved().guests.map((g) => [g.key, g.run?.steps]);
  pocket.open.push(guest(1), guest(2));
  pocket.changes();
  expect(now()).toEqual([
    [guest(1).key, undefined],
    [guest(2).key, undefined],
  ]);
  pocket.open[1] = { ...guest(2), run: run() };
  pocket.changes();
  expect(now()[1]).toEqual([guest(2).key, 3]);
  // A step more is no reason to write.
  pocket.open[1] = { ...guest(2), run: run(4) };
  pocket.changes();
  expect(now()[1]).toEqual([guest(2).key, 3]);
  pocket.open[1] = guest(2);
  pocket.changes();
  expect(now()[1]).toEqual([guest(2).key, undefined]);
  pocket.letsGo();
  pocket.changes();
  expect(now()).toEqual([]);
  pocket.abandon();
  // Pocket ends right after that. The OMP still runs and is not joined again.
  const again = h.start(window(guest(1)));
  await settle();
  expect(again.asked).toEqual([]);
  again.stop();
});

test("an interruption counts as told only when it was", async () => {
  const h = host(),
    first = h.start();
  first.open.push({ ...guest(1), run: run() });
  await settle();
  first.abandon();
  h.later(minute);
  h.reboots();
  let done = () => {};
  h.tells(new Promise((resolve) => (done = resolve)));
  const second = h.start();
  await settle();
  expect(h.told).toHaveLength(1);
  second.abandon(); // In the middle of it.
  const third = h.start();
  await settle();
  expect(h.told).toEqual([guest(1).key + "@0", guest(1).key + "@0"]);
  done();
  await settle();
  expect(h.saved().guests).toEqual([{ ...guest(1), lost: 1_800_000_000_000 }]);
  third.abandon();
  h.start().stop();
  expect(h.told).toHaveLength(2);
});

test("the day also counts while Pocket is off, and the interruption is told all the same", async () => {
  const h = host(),
    first = h.start();
  first.open.push({ ...guest(1), run: run() }, guest(2));
  await settle();
  first.ends(2);
  await settle();
  first.abandon();
  h.later(24 * hour + minute);
  h.reboots();
  const again = h.start(window(guest(1), 4711), window(guest(2), 4712));
  await settle();
  expect(again.asked).toEqual([]);
  expect(again.awaited()).toEqual([]);
  expect(h.told).toEqual([guest(1).key + "@0"]);
  again.stop();
});

test("the day begins when the computer went off, however long nothing had changed before", async () => {
  const h = host(),
    first = h.start();
  first.open.push(guest(1));
  await settle();
  h.later(8 * hour);
  await settle();
  first.abandon();
  h.later(18 * hour);
  h.reboots();
  const again = h.start(window(guest(1), 4711));
  expect(again.awaited()[0]?.at).toBe(1_800_000_000_000 + 8 * hour);
  await settle();
  expect(again.asked).toEqual([guest(1).key]);
  again.stop();
});
