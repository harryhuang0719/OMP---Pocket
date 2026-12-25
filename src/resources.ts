import { randomUUID } from "node:crypto";
import { Locker } from "./locker.ts";
import type { Session } from "./session.ts";
import { Fault, requireThat } from "./session.ts";
import { HOST } from "./platform.ts";
import { GRACE_MS, procRssKiB, procStamp, windowState, type WindowEntry } from "./mac-windows.ts";
import {
  idleChoices,
  type IdleMinutes,
  type ProcessRow,
  type ResourcePage,
  type HoldReason,
  type ReleaseResult,
} from "./resource-types.ts";

export function validMinutes(value: unknown): value is IdleMinutes {
  return idleChoices.some((minutes) => minutes === value);
}
export class IdlePolicy {
  private store: Locker<IdleMinutes>;
  private value: IdleMinutes | null = null;
  constructor(root: string) {
    this.store = new Locker(root, "idle-policy", 256);
    try {
      const stored = this.store.load();
      const value = stored === undefined ? GRACE_MS / 60_000 : stored;
      if (validMinutes(value)) this.value = value;
    } catch {
      /* Suspend the automatic collector on unreadable policy. */
    }
  }
  get minutes() {
    return this.value;
  }
  set(value: unknown) {
    requireThat(validMinutes(value) && this.value !== null, 409, "settings");
    if (this.value === value) return;
    try {
      this.store.commit(value);
      this.value = value;
    } catch {
      this.value = null;
      throw new Fault(409, "settings");
    }
  }
}

// Host-only handles. A process number is never accepted from, returned to,
// or persisted for a browser. Only processes already linked by Pocket count.
type Process = { pid: number; since?: number; birth?: string };
const linked = new WeakMap<Session, Process>();
export function trackProcess(s: Session, pid: number | undefined, startedAt?: number | string) {
  if (!pid || !Number.isSafeInteger(pid) || pid <= 1) return;
  linked.set(s, {
    pid,
    since: started(startedAt),
    birth: HOST === "linux" ? procStamp(pid)?.start : undefined,
  });
}
function started(input?: number | string) {
  if (!input) return;
  const at = typeof input === "string" ? Date.parse(input) : input;
  if (Number.isSafeInteger(at) && at > 1_000_000_000_000 && at <= Date.now()) return at;
}

export function elapsedSeconds(raw: string) {
  const m = /^(?:(\d+)-)?(?:(\d{1,2}):)?(\d{1,2}):(\d{2})$/.exec(raw);
  if (!m || +m[3] > 59 || +m[4] > 59 || +(m[2] ?? 0) > 23) return;
  const seconds = ((+(m[1] ?? 0) * 24 + +(m[2] ?? 0)) * 60 + +m[3]) * 60 + +m[4];
  if (Number.isSafeInteger(seconds * 1000)) return seconds;
}
// One bounded read on macOS for the entire sheet. On Linux keep the
// existing procfs-only path. Failure to measure never means zero RSS.
function measure(byPid: Map<number, ProcessRow>) {
  if (HOST !== "darwin") {
    for (const [pid, row] of byPid) {
      const kb = procRssKiB(pid);
      if (kb) row.memoryMB = Math.ceil(kb / 1024);
    }
    return;
  }
  if (!byPid.size) return;
  try {
    const r = Bun.spawnSync(["/bin/ps", "-p", [...byPid.keys()].join(","), "-o", "pid=,rss=,etime="], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      timeout: 1000,
    });
    if (r.exitCode !== 0) return;
    for (const line of r.stdout.toString().trim().split("\n")) {
      const [id, kb, raw] = line.trim().split(/\s+/);
      const row = byPid.get(Number(id));
      if (!row) continue;
      if (Number.isSafeInteger(+kb) && +kb > 0) row.memoryMB = Math.ceil(+kb / 1024);
      const secs = elapsedSeconds(raw);
      if (secs !== undefined) row.runtimeMs = secs * 1000;
    }
  } catch {}
}
export type Candidate = Pick<WindowEntry, "key" | "token" | "activity" | "fileStamp"> & { roomId?: string };
export type Scan = { page: ResourcePage; targets: Candidate[] };
export type WindowSample = { entry: WindowEntry; reason: HoldReason; idleMs: number };
export function scanResources(
  sessions: Iterable<Session>,
  managed: WindowSample[],
  minutes: IdleMinutes | null | undefined,
  keep: ReadonlySet<string>,
  at = Date.now(),
): Scan {
  const rows: ProcessRow[] = [],
    targets: Candidate[] = [];
  const byPid = new Map<number, ProcessRow>(),
    seen = new Set<Session>();
  const add = (row: ProcessRow, s?: Session, pid?: number, since?: number) => {
    rows.push(row);
    if (s) {
      seen.add(s);
      row.linkedMs = Math.max(0, at - s.started);
    }
    if (since && since <= at) row.runtimeMs = at - since;
    if (pid) byPid.set(pid, row);
  };
  for (const { entry: w, reason, idleMs } of managed) {
    const { room, key, token, activity, fileStamp } = w;
    if (byPid.has(w.host.pid)) continue;
    const state = reason === "idle" && room && keep.has(room.id) ? "protected" : reason;
    const row: ProcessRow = {
      kind: "managed",
      room: room?.id,
      key,
      reason: state,
      idleMs: state === "idle" ? idleMs : 0,
    };
    // Only the exact displayed batch is eligible, never a fresh match by
    // session name. The native park path rechecks the proof twice.
    if (state === "idle" && minutes && windowState(w) === "idle" && targets.length < 4) {
      row.eligible = true;
      targets.push({ key, token, activity, fileStamp, roomId: room?.id });
    }
    add(row, room, w.host.pid, started(w.host.startedAt));
  }
  for (const s of sessions) {
    if (!s.live || s.ended || seen.has(s)) continue;
    const handle = linked.get(s);
    if (handle && byPid.has(handle.pid)) continue;
    const kind = s.lab
      ? "lab"
      : s.info?.kind === "workspace"
        ? "workspace"
        : s.info?.windowId
          ? "managed"
          : "shared";
    const reason =
      kind === "managed" ? "unverified" : (s.resourceState ?? (keep.has(s.id) ? "protected" : "idle"));
    const valid =
      handle && (HOST !== "linux" || (handle.birth && handle.birth === procStamp(handle.pid)?.start));
    add({ kind, room: s.id, reason }, s, valid ? handle.pid : undefined, valid ? handle.since : undefined);
  }
  measure(byPid);
  return { page: { at, check: randomUUID(), minutes, rows }, targets };
}
export function matchesCandidate(target: Candidate, entry: WindowEntry) {
  return (
    entry.token === target.token &&
    entry.key === target.key &&
    entry.activity === target.activity &&
    entry.fileStamp === target.fileStamp &&
    entry.room?.id === target.roomId
  );
}
export async function releaseChecked(
  targets: Candidate[],
  keep: ReadonlySet<string>,
  live: () => boolean,
  park: (target: Candidate) => Promise<unknown>,
): Promise<ReleaseResult> {
  const result = { closed: 0, kept: 0, unknown: 0 };
  for (const target of targets) {
    if (!live() || (target.roomId && keep.has(target.roomId))) {
      result.kept++;
      continue;
    }
    try {
      await park(target);
      result.closed++;
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (
        code &&
        ["kept", "waiting", "busy", "macAttached", "stale", "notManaged", "starting", "closed"].includes(code)
      )
        result.kept++;
      else result.unknown++;
    }
  }
  return result;
}
