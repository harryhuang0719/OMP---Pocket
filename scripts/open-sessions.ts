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

// Which running OMP sessions Pocket was attached to, so that they are back after a crash or an
// update. It holds process numbers and session ids: no title, folder or text. Pocket only joins
// an OMP that still runs and calls in by itself. It starts none and opens no saved history.
export type Guest = { key: string; pid: number; id: string; access: string };
type Desk = {
  attached(): Guest[]; // The one shown on the phone comes first.
  waiting(): boolean; // An OMP waits at the relay.
  restoreGuest(key: string, expected: Omit<Guest, "key">, keepSelection: boolean): Promise<unknown>;
};
const afterStop = 10 * 60_000;

function valid(g: any): g is Guest {
  return (
    typeof g?.id === "string" &&
    /^[0-9a-f]{8}-[0-9a-f-]{20,40}$/i.test(g.id) &&
    g.key === g.id.slice(0, 13).toLowerCase() &&
    Number.isSafeInteger(g.pid) &&
    g.pid > 1 &&
    (g.access === "control" || g.access === "view")
  );
}
function load(file: string, now: number): Guest[] {
  let fd: number | undefined;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    const st = fstatSync(fd);
    if (!st.isFile() || st.uid !== process.getuid?.() || st.nlink !== 1 || st.mode & 0o077 || st.size > 8192)
      return [];
    const { guests, stopped } = JSON.parse(readFileSync(fd, "utf8"));
    if (!Array.isArray(guests) || guests.length > 12 || !guests.every(valid)) return [];
    return stopped === undefined || Math.abs(now - stopped) <= afterStop ? guests : [];
  } catch {
    return [];
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
function runs(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function openSessions(
  root: string,
  desk: Desk,
  { now = Date.now, every = 2000, limit = 180_000 } = {},
) {
  const file = join(root, "open-sessions.json");
  let missing = load(file, now()),
    saved = "",
    over = false;
  function save(stopped?: number) {
    const open = desk.attached();
    // One that is back is not looked for any more. If the owner lets it go now, it stays away.
    missing = missing.filter((m) => !open.some((g) => g.id === m.id));
    const guests = [...open, ...missing].slice(0, 12),
      text = JSON.stringify({ guests, stopped });
    if (text === saved) return;
    try {
      const part = file + ".part";
      rmSync(part, { force: true });
      writeFileSync(part, text, { mode: 0o600, flag: "wx" });
      renameSync(part, file);
      saved = text;
    } catch {
      /* Without the record a restart shows the session list. */
    }
  }
  const timer = setInterval(save, every, undefined);
  timer.unref?.();
  async function reattach() {
    // OMP waits longer between attempts the longer the relay was gone.
    for (const end = performance.now() + limit; !over && performance.now() < end; await Bun.sleep(every)) {
      missing = missing.filter((g) => runs(g.pid));
      if (!missing.length) return;
      if (!desk.waiting()) continue;
      for (const g of [...missing]) {
        if (over) return;
        const { key, ...expected } = g;
        try {
          await desk.restoreGuest(key, expected, true);
          missing = missing.filter((m) => m !== g);
        } catch {
          /* Not back yet, or its sharing has changed. */
        }
      }
    }
    if (!over) missing = [];
  }
  const done = reattach();
  function abandon() {
    over = true;
    clearInterval(timer);
  }
  return {
    done,
    abandon,
    stop() {
      if (over) return;
      save(now());
      abandon();
    },
  };
}
