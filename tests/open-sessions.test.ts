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
import { openSessions, type Guest } from "../scripts/open-sessions.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});
const guest = (n: number, pid = process.pid): Guest => {
  const id = `${String(n).repeat(8)}-1234-7000-8000-000000000000`;
  return { key: id.slice(0, 13), pid, id, access: "control" };
};
// A desk whose OMP sessions come back to the relay when the test says so.
function host() {
  const root = mkdtempSync(join(tmpdir(), "pocket-open-"));
  roots.push(root);
  const file = join(root, "open-sessions.json");
  let now = 1_800_000_000_000;
  const start = (back: Guest[] = []) => {
    const open: Guest[] = [],
      asked: string[] = [],
      desk = {
        attached: () => open,
        waiting: () => back.length > 0,
        async restoreGuest(key: string, g: Omit<Guest, "key">, keep: boolean) {
          asked.push(key + (keep ? "" : "!"));
          const found = back.find((b) => b.id === g.id && b.pid === g.pid);
          if (!found) throw Error("stale");
          open.push(found);
        },
      };
    const run = openSessions(root, desk, { now: () => now, every: 5, limit: 300 });
    return { ...run, open, asked, desk };
  };
  return {
    root,
    file,
    start,
    later: (ms: number) => (now += ms),
    saved: () => JSON.parse(readFileSync(file, "utf8")),
  };
}
const settle = () => Bun.sleep(40);

test("sessions that were open come back after an unexpected exit, whenever that was", async () => {
  const h = host(),
    first = h.start();
  first.open.push(guest(1), guest(2));
  await settle();
  expect(h.saved()).toEqual({ guests: [guest(1), guest(2)] });
  expect(statSync(h.file).mode & 0o777).toBe(0o600);
  first.abandon();
  h.later(3 * 3600_000);
  const again = h.start([guest(2), guest(1)]);
  await again.done;
  // The one the phone showed is first and is shown again. The others do not take its place.
  expect(again.asked).toEqual([guest(1).key, guest(2).key]);
  expect(again.open).toEqual([guest(1), guest(2)]);
  again.stop();
});

test("after a clean stop they come back for ten minutes", async () => {
  const h = host(),
    first = h.start();
  first.open.push(guest(1));
  await settle();
  first.stop();
  h.later(9 * 60_000);
  const soon = h.start([guest(1)]);
  await soon.done;
  expect(soon.open).toEqual([guest(1)]);
  soon.stop();
  h.later(11 * 60_000);
  const late = h.start([guest(1)]);
  await late.done;
  expect(late.asked).toEqual([]);
  late.stop();
});

test("a session that was closed, or whose OMP has ended, is not opened again", async () => {
  const h = host(),
    ended = Bun.spawnSync(["/usr/bin/true"]).pid,
    first = h.start();
  first.open.push(guest(1), guest(2, ended));
  await settle();
  first.open.shift();
  await settle();
  expect(h.saved().guests).toEqual([guest(2, ended)]);
  first.abandon();
  const again = h.start([guest(1)]);
  await again.done;
  expect(again.asked).toEqual([]);
  again.stop();
});

test("a second crash before they are back loses nothing, and the search ends", async () => {
  const h = host(),
    first = h.start();
  first.open.push(guest(1));
  await settle();
  first.abandon();
  const second = h.start();
  await settle();
  expect(h.saved().guests).toEqual([guest(1)]);
  expect(second.asked).toEqual([]); // No OMP waits at the relay, so nothing is looked up.
  second.abandon();
  const third = h.start([guest(2)]);
  await third.done;
  expect(third.asked.length).toBeGreaterThan(0);
  expect(third.open).toEqual([]);
  await settle();
  expect(h.saved().guests).toEqual([]);
  third.stop();
});

test("a session that the owner linked and let go again while the search ran stays away", async () => {
  const h = host(),
    first = h.start();
  first.open.push(guest(1), guest(2));
  await settle();
  first.abandon();
  const back: Guest[] = [],
    second = h.start(back);
  second.open.push(guest(1));
  await settle();
  second.open.length = 0;
  back.push(guest(1), guest(2));
  await settle();
  expect(second.open.map((g) => g.key)).toEqual([guest(2).key]);
  second.stop();
});

test("only a private, well-formed record is used", async () => {
  const good = JSON.stringify({ guests: [guest(1)] });
  for (const [text, spoil] of [
    ["{", undefined],
    ["[]", undefined],
    [JSON.stringify({ guests: [{ ...guest(1), pid: 1 }] }), undefined],
    [JSON.stringify({ guests: [{ ...guest(1), key: "../../etc" }] }), undefined],
    [JSON.stringify({ guests: Array.from({ length: 13 }, () => guest(1)) }), undefined],
    [good, (f: string) => chmodSync(f, 0o644)],
  ] as const) {
    const h = host();
    writeFileSync(h.file, text, { mode: 0o600 });
    spoil?.(h.file);
    const run = h.start([guest(1)]);
    await run.done;
    expect(run.asked).toEqual([]);
    run.stop();
  }
  const h = host(),
    other = join(h.root, "other");
  writeFileSync(other, good, { mode: 0o600 });
  symlinkSync(other, h.file);
  const run = h.start([guest(1)]);
  await run.done;
  expect(run.asked).toEqual([]);
  run.stop();
  expect(readFileSync(other, "utf8")).toBe(good);
  expect(existsSync(h.file)).toBe(true);
});
