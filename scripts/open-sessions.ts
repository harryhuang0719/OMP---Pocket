import {
  constants,
  closeSync,
  fstatSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { uptime } from "node:os";
import { runs } from "../src/resources.ts";
import type { Guest } from "../src/window-end.ts";

// Which OMP sessions Pocket is attached to, so that they are back after Pocket, their OMP or the Mac
// has started again. It holds process numbers and session ids: no title, folder or text. Pocket only
// joins an OMP that shares the same session with it once more, with the same access. It starts no
// OMP, opens no saved history, and leaves alone what the owner let go.
// `lost`: since when its OMP is gone. With a `run` as well, nobody has been told of that task yet.
export type Kept = Guest & { lost?: number };
type Window = { pid: number; sessionId: string; access: string };
type Desk<W extends Window> = {
  attached(): Guest[]; // The one shown on the phone comes first.
  onGone?: (guest: Guest, at: number) => void;
  onChange?: () => void;
  waiting(): boolean; // Some OMP is connected and not linked.
  watch(listener: () => void): () => void; // An OMP connects or goes.
  offered(): Promise<W[]>;
  rejoin(window: W): Promise<unknown>;
};
const minute = 60_000,
  afterStop = 10 * minute,
  aDay = 24 * 3600_000;

function valid(g: any): g is Kept {
  return (
    typeof g?.id === "string" &&
    /^[0-9a-f]{8}-[0-9a-f-]{20,40}$/i.test(g.id) &&
    g.key === g.id.slice(0, 13).toLowerCase() &&
    Number.isSafeInteger(g.pid) &&
    g.pid > 1 &&
    (g.access === "control" || g.access === "view") &&
    (g.lost === undefined || Number.isSafeInteger(g.lost)) &&
    (g.run === undefined ||
      (/^[0-9a-f-]{36}$/.test(g.run?.room) && [g.run.start, g.run.steps].every(Number.isSafeInteger)))
  );
}
type Record = { guests: Kept[]; stopped?: number; seen?: number };
function load(file: string): Record {
  let fd: number | undefined;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    const st = fstatSync(fd);
    if (!st.isFile() || st.uid !== process.getuid?.() || st.nlink !== 1 || st.mode & 0o077 || st.size > 8192)
      return { guests: [] };
    const { guests, stopped, seen } = JSON.parse(readFileSync(fd, "utf8"));
    if (!Array.isArray(guests) || guests.length > 12 || !guests.every(valid)) return { guests: [] };
    const time = (v: unknown) => (Number.isSafeInteger(v) ? (v as number) : undefined);
    return { guests, stopped: time(stopped), seen: time(seen) };
  } catch {
    return { guests: [] };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function openSessions<W extends Window>(
  root: string,
  desk: Desk<W>,
  {
    now = Date.now,
    boot = () => Date.now() - uptime() * 1000,
    every = 2000,
    // OMP is in its list a moment after it has connected. Asking for the list costs two processes.
    pauses = [300, 1000, 2000, 4000, 8000, 15_000, 30_000],
    interrupted = async (_guest: Guest, _at: number) => {},
  } = {},
) {
  const file = join(root, "open-sessions.json");
  const before = load(file),
    began = now(),
    last = before.stopped ?? before.seen ?? now(),
    // What stopped Pocket was the Mac going down.
    rebooted = boot() > last;
  // Those to look for. Without `lost` it is Pocket that was away, and their OMP goes on.
  let missing =
      before.stopped === undefined || rebooted || Math.abs(now() - before.stopped) <= afterStop
        ? before.guests
        : [],
    saved = "",
    savedAt = 0,
    held = "",
    over = false,
    looking = false,
    step = 0,
    next: ReturnType<typeof setTimeout> | undefined;
  const recent = (g: Kept, time: number) => Math.abs(time - (g.lost ?? time)) <= aDay;
  function gone(g: Kept, at: number): Kept {
    const lost = { ...g, lost: at };
    if (g.run) void tell(lost);
    return lost;
  }
  // The record keeps the task until that is done. If Pocket ends in between, the next start tells it.
  async function tell(g: Kept) {
    try {
      await interrupted(g, g.lost!);
    } catch {
      return;
    }
    missing = missing.map((m) => (m.id === g.id && m.lost === g.lost ? { ...m, run: undefined } : m));
    if (!over) save();
  }
  missing = missing
    .map((g) => (g.lost ? (g.run ? gone(g, g.lost) : g) : rebooted || !runs(g.pid) ? gone(g, last) : g))
    .filter((g) => recent(g, began));
  function save(stopped?: number) {
    const open = desk.attached(),
      time = now();
    // One that is back is not looked for any more. If the owner lets it go now, it stays away.
    missing = missing
      .filter((m) => !open.some((g) => g.id === m.id) && recent(m, time))
      .map((m) => {
        if (m.lost) return m;
        // An OMP that does not come back may have finished its task long before it ends.
        if (m.run && time - began > 3 * minute) m = { ...m, run: undefined };
        return runs(m.pid) ? m : gone(m, time);
      });
    const guests = [...open, ...missing].slice(0, 12),
      text = JSON.stringify({ guests, stopped });
    // `seen` says until when all of this surely was so, in case the computer goes down.
    const pause = guests.some((g) => g.run) ? minute : 10 * minute;
    if (text === saved && !(guests.length && time - savedAt >= pause)) return;
    try {
      const part = file + ".part";
      rmSync(part, { force: true });
      writeFileSync(part, JSON.stringify({ guests, stopped, seen: time }), { mode: 0o600, flag: "wx" });
      renameSync(part, file);
      saved = text;
      savedAt = time;
    } catch {
      /* Without the record a restart shows the session list. */
    }
  }
  // What the owner lets go, and a task that begins or ends, does not wait for the next look.
  desk.onChange = () => {
    const now = desk.attached().map((g) => g.id + g.access + (g.run ? g.run.start : "")) + "";
    if (over || now === held) return;
    held = now;
    save();
  };
  desk.onGone = (guest, at) => {
    if (over) return;
    const { run, ...rest } = guest; // Whoever noticed the end has told of the task.
    missing = [...missing.filter((m) => m.id !== guest.id), { ...rest, lost: at }];
    save();
    search();
  };
  // Every change at the relay starts the pauses over. After the last one it is quiet until the next.
  function search() {
    step = 0;
    if (!looking) plan();
  }
  function plan() {
    clearTimeout(next);
    if (over || !missing.length || step >= pauses.length) return;
    next = setTimeout(() => void look(), pauses[step++]);
    next.unref?.();
  }
  async function look() {
    looking = true;
    try {
      const windows = desk.waiting() ? await desk.offered() : [];
      for (const g of missing.filter((m) => recent(m, now()))) {
        const found = windows.filter((w) => w.sessionId === g.id);
        if (over || found.length !== 1 || found[0]!.access !== g.access) continue;
        if (!g.lost && found[0]!.pid !== g.pid) continue;
        try {
          await desk.rejoin(found[0]!);
          missing = missing.filter((m) => m.id !== g.id);
        } catch {
          /* Not ready yet, or its sharing has changed. */
        }
      }
    } catch {
      /* The list of OMP was not available. */
    } finally {
      looking = false;
      plan();
    }
  }
  const timer = setInterval(save, every, undefined);
  timer.unref?.();
  const unwatch = desk.watch(search);
  search();
  function abandon() {
    over = true;
    clearInterval(timer);
    clearTimeout(next);
    unwatch();
    desk.onGone = desk.onChange = undefined;
  }
  return {
    awaited: () => missing.flatMap((m) => (m.lost ? [{ ref: "m:" + m.key, at: m.lost, session: m.id }] : [])),
    abandon,
    stop() {
      if (over) return;
      save(now());
      abandon();
    },
  };
}
