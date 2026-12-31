import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import type { Client, Host } from "./collab.ts";
import { HOST, type HostOS } from "./platform.ts";
import type { Session } from "./session.ts";

export const GRACE_MS = 5 * 60_000;
type Pane = { pid: number; attached: boolean; changed: string };
export type WindowEntry = {
  key: string;
  host: Host;
  token: string;
  activity: string;
  fileStamp?: number;
  attached: boolean;
  room?: Session;
  // Background work OMP still runs, or waits for, after it stopped talking.
  leftover?: number;
  // The last reply waits for the owner. A window with a phone link says so itself.
  asks?: boolean;
};
export type WindowUsage = {
  token: string;
  state: WindowHint | "protected";
  idleMs: number;
  memoryMB?: number;
};
// Linux reads procfs directly: no ps, no locale. The root is injectable for tests.
export const PROC_ROOT = "/proc";
export type ProcProbe = { os?: HostOS; procRoot?: string };
const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
// Each argument in /proc/<pid>/cmdline ends in a NUL; no final NUL or invalid UTF-8 reads as undefined.
export function procArgv(pid: number, procRoot: string = PROC_ROOT): string[] | undefined {
  try {
    const raw = readFileSync(procRoot + "/" + pid + "/cmdline");
    if (raw.length === 0 || raw[raw.length - 1] !== 0) return;
    return strictUtf8.decode(raw.subarray(0, raw.length - 1)).split("\0");
  } catch {}
}
// A Linux child may be dead but still waiting for its parent to reap it.
// Field 22 is stable for the life of this process. The command name in
// field 2 can contain spaces, newlines and closing parentheses.
type ProcStamp = { state: string; start: string };
export function procStamp(pid: number, root: string = PROC_ROOT): ProcStamp | undefined {
  if (!Number.isSafeInteger(pid) || pid < 2) return;
  try {
    const line = readFileSync(root + "/" + pid + "/stat", "utf8");
    const end = line.lastIndexOf(") ");
    if (!line.startsWith(pid + " (") || end < String(pid).length + 2) return;
    const fields = line
      .slice(end + 2)
      .trimEnd()
      .split(" ");
    const state = fields[0],
      start = fields[19];
    if (
      fields.length >= 20 &&
      /^[A-Za-z]$/.test(state) &&
      fields.slice(1, 19).every((v) => /^-?\d+$/.test(v)) &&
      /^\d+$/.test(start)
    )
      return { state, start };
  } catch {}
}
export function exitedChild(before?: ProcStamp, after?: ProcStamp) {
  return !!before && before.state !== "Z" && after?.state === "Z" && before.start === after.start;
}
export function procRssKiB(pid: number, procRoot: string = PROC_ROOT): number | undefined {
  try {
    const m = /^VmRSS:\s+(\d+) kB$/m.exec(readFileSync(procRoot + "/" + pid + "/status", "utf8"));
    const kb = Number(m?.[1]);
    if (Number.isSafeInteger(kb) && kb > 0) return kb;
  } catch {}
}
export function resourceUsage(
  w: WindowEntry,
  { os = HOST, procRoot = PROC_ROOT }: ProcProbe = {},
): number | undefined {
  if (os !== "darwin") {
    const kb = procRssKiB(w.host.pid, procRoot);
    return kb === undefined ? undefined : Math.ceil(kb / 1024);
  }
  const result = Bun.spawnSync(["/bin/ps", "-p", String(w.host.pid), "-o", "rss="], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    timeout: 1000,
  });
  const kb = Number(result.stdout.toString().trim());
  if (result.exitCode === 0 && Number.isSafeInteger(kb) && kb > 0) return Math.ceil(kb / 1024);
}
export type WindowHint = "active" | "busy" | "waiting" | "attached" | "idle";

export function privatePanes(socket: string, client: Client) {
  const result = new Map<string, Pane>();
  const binary = Bun.which("tmux");
  if (!binary) return result;
  try {
    const f = lstatSync(socket);
    if (!f.isSocket() || f.uid !== process.getuid?.() || (f.mode & 0o077) !== 0) return result;
    const response = Bun.spawnSync(
      [
        binary,
        "-S",
        socket,
        "-f",
        "/dev/null",
        "list-panes",
        "-a",
        "-F",
        "#{session_name}\t#{pane_pid}\t#{session_attached}\t#{session_windows}\t#{window_panes}\t#{pane_dead}\t#{pane_in_mode}\t#{session_activity}\t#{session_created}\t#{pane_id}",
      ],
      { cwd: client.cwd, env: client.env, stdin: "ignore", stderr: "ignore", stdout: "pipe", timeout: 1800 },
    );
    if (response.exitCode !== 0) return result;
    for (const line of response.stdout.toString().split("\n")) {
      const fields = line.split("\t");
      const [name, pid, attached, windows, panes, dead, mode, activity, created, pane] = fields;
      if (
        fields.length !== 10 ||
        !/^mac-[a-f0-9-]{36}$/i.test(name) ||
        windows !== "1" ||
        panes !== "1" ||
        dead !== "0" ||
        !/^\d+$/.test(pid) ||
        !/^\d+$/.test(activity) ||
        !/^%\d+$/.test(pane) ||
        !/^\d+$/.test(created)
      )
        continue;
      result.set(name.slice(4), {
        pid: Number(pid),
        attached: attached !== "0" || mode !== "0",
        changed: [created, pane, activity].join("."),
      });
    }
  } catch {}
  return result;
}
// Validate the native OMP process and the exact resume arguments independently
// of the tmux name. There is never a phone-supplied PID, shell string or path.
export function ownedWindow(
  host: Host,
  pane: Pane | undefined,
  saved: { file: string; last: number } | undefined,
  client: Client,
  overlay: string,
  args: string[],
  room?: Session,
  { os = HOST, procRoot = PROC_ROOT }: ProcProbe = {},
): WindowEntry | undefined {
  if (
    !saved ||
    !pane ||
    pane.pid !== host.pid ||
    !Number.isSafeInteger(pane.pid) ||
    pane.pid < 2 ||
    !host.relayConnected
  )
    return;
  const argv = [
    client.binary,
    "--config",
    overlay.replace(".yml", "-" + host.access + ".yml"),
    "--offline",
    "--no-title",
    ...args,
    "--resume",
    saved.file,
  ];
  if (os !== "darwin") {
    const actual = procArgv(pane.pid, procRoot);
    if (!actual || actual.length !== argv.length || actual.some((v, i) => v !== argv[i])) return;
  } else {
    const proc = Bun.spawnSync(["/bin/ps", "-ww", "-p", String(pane.pid), "-o", "command="], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      timeout: 1500,
    });
    const expected = argv.join(" ");
    if (proc.exitCode !== 0 || proc.stdout.toString().trimEnd().trimStart() !== expected) return;
  }
  const token = createHash("sha256")
    .update(
      JSON.stringify([
        host.instanceId,
        host.generation,
        host.sessionId,
        host.pid,
        host.startedAt,
        pane.changed.split(".").slice(0, 2),
      ]),
    )
    .digest("hex")
    .slice(0, 32);
  if (room && (!room.live || room.info?.windowId !== token)) return;
  return {
    key: host.sessionId.slice(0, 13).toLowerCase(),
    host,
    room,
    token,
    attached: pane.attached,
    // OMP can touch its journal without a user turn. A changed mtime guards the
    // final close check, but must not reset the observed idle period.
    activity: pane.changed + "." + (room?.activityMark ?? "detached"),
    fileStamp: saved.last,
  };
}
// The one rule for closing a window. The owner may close it once its run is over, after
// being told about background work. Nothing automatic may while that goes on, while the
// reply waits for the owner, or while OMP has not said that it is done.
// The closing for idleness waits for one thing more, which is not asked here: a reply that nobody
// has seen. See MacCatalog.background().
export function windowState(w: WindowEntry, byHand = false): WindowHint {
  const r = w.room,
    h = w.host;
  if (h.access !== "control" || w.attached || h.participants !== (r ? 2 : 1)) return "attached";
  if (h.inputRequired !== false || h.inputKind != null || r?.needsInput) return "waiting";
  if (h.busy !== false || (r && !r.releasable)) return "busy";
  if (byHand) return "idle";
  if (r ? r.asks : w.asks) return "waiting";
  return w.leftover || (r && !r.closable) ? "busy" : "idle";
}
export class IdleWindows {
  private since = new Map<string, { at: number; seen: number; activity: string }>();
  forget(token: string) {
    this.since.delete(token);
  }
  reset() {
    this.since.clear();
  }
  elapsed(w: WindowEntry, now: number) {
    const mark = this.since.get(w.token);
    if (!mark || mark.activity !== w.activity || now < mark.seen || now - mark.seen > 45000) return 0;
    return Math.max(0, now - mark.at);
  }
  eligible(entries: WindowEntry[], active: (w: WindowEntry) => boolean, now: number, grace = GRACE_MS) {
    const tokens = new Set(entries.map((e) => e.token));
    for (const token of this.since.keys()) if (!tokens.has(token)) this.forget(token);
    const ready: WindowEntry[] = [];
    for (const w of entries) {
      if (active(w) || windowState(w) !== "idle") {
        this.forget(w.token);
        continue;
      }
      const sample = this.since.get(w.token);
      // Never count a sleeping Mac, a failed check, or unobserved activity as idle time.
      if (!sample || sample.activity !== w.activity || now - sample.seen > 45000 || now < sample.seen) {
        this.since.set(w.token, { at: now, seen: now, activity: w.activity });
      } else {
        sample.seen = now;
        if (now - sample.at >= grace) ready.push(w);
      }
    }
    return ready;
  }
}
