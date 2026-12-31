import { randomUUID } from "node:crypto";
import { Locker } from "./locker.ts";
import type { Session } from "./session.ts";
import { Fault, requireThat } from "./session.ts";
import { GRACE_MS, windowState, type WindowEntry } from "./mac-windows.ts";
import { commandProcesses, measureMemory, processBirth, type MemoryRoot } from "./memory.ts";
import {
  idleChoices,
  type IdleMinutes,
  type MemorySample,
  type ProcessRow,
  type ResourcePage,
  type HoldReason,
  type ReleaseResult,
} from "./resource-types.ts";
export { sampleSpeechPeak } from "./memory.ts";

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
type Process = { pid: number; since?: number; birth: MemoryRoot["birth"] };
const linked = new WeakMap<Session, Process>();
// A zombie has ended, too: its birth is no longer known.
export function runs(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
export function trackProcess(s: Session, pid: number | undefined, startedAt?: number | string) {
  if (!pid || !Number.isSafeInteger(pid) || pid <= 1) return;
  const birth = processBirth(pid) ?? null,
    since = started(startedAt);
  linked.set(s, { pid, since, birth });
  s.hostRuns = () => runs(pid) && (processBirth(pid) ?? null) === birth;
  s.watchProcesses(() => (processBirth(pid) === birth ? commandProcesses(pid, undefined, since) : undefined));
}
export function started(input?: number | string) {
  if (!input) return;
  const at = typeof input === "string" ? Date.parse(input) : input;
  if (Number.isSafeInteger(at) && at > 1_000_000_000_000 && at <= Date.now()) return at;
}

export type Candidate = Pick<WindowEntry, "key" | "token" | "activity" | "fileStamp"> & { roomId?: string };
export type Scan = { page: ResourcePage; targets: Candidate[] };
export type WindowSample = { entry: WindowEntry; reason: HoldReason; idleMs: number; leftover?: number };
export function scanResources(
  sessions: Iterable<Session>,
  managed: WindowSample[],
  minutes: IdleMinutes | null | undefined,
  keep: ReadonlySet<string>,
  at = Date.now(),
  speech?: Omit<NonNullable<ResourcePage["speech"]>, "current"> & { pid?: number },
): Scan {
  const rows: ProcessRow[] = [],
    targets: Candidate[] = [];
  const host: MemorySample = {};
  const page: ResourcePage = { at, check: randomUUID(), minutes, rows, host };
  const byPid = new Map<number, MemoryRoot>([[process.pid, { sample: host }]]),
    seen = new Set<Session>();
  if (speech) {
    page.speech = { state: speech.state };
    if (speech.peakMB && Number.isFinite(speech.peakMB) && speech.peakMB > 0 && speech.peakKind) {
      page.speech.peakMB = speech.peakMB;
      page.speech.peakKind = speech.peakKind;
    }
    if ((speech.state === "running" || speech.state === "stopping") && speech.pid && !byPid.has(speech.pid)) {
      page.speech.current = {};
      byPid.set(speech.pid, { sample: page.speech.current, parent: process.pid });
    }
  }
  const add = (row: ProcessRow, s?: Session, pid?: number, since?: number, birth?: MemoryRoot["birth"]) => {
    rows.push(row);
    if (s) {
      seen.add(s);
      row.linkedMs = Math.max(0, at - s.started);
    }
    if (pid) byPid.set(pid, { sample: row, since, birth });
  };
  // Four at a time: what is held because nobody has seen it goes last.
  const rank = (s: WindowSample) => Number(s.reason === "unseen");
  for (const { entry: w, reason, idleMs, leftover } of managed.toSorted((a, b) => rank(a) - rank(b))) {
    const { room, key, token, activity, fileStamp } = w;
    if (byPid.has(w.host.pid)) continue;
    // A window that stays because nobody has seen its reply is idle for all that the owner does here.
    const free = reason === "idle" || reason === "unseen",
      state = free && room && keep.has(room.id) ? "protected" : reason;
    const row: ProcessRow = {
      kind: "managed",
      room: room?.id,
      key,
      reason: state,
      idleMs: state === "idle" ? idleMs : 0,
      ...(leftover ? { leftover } : {}),
    };
    // Only the exact displayed batch is eligible, never a fresh match by
    // session name. The native park path rechecks the proof twice.
    if (free && state === reason && minutes && windowState(w) === "idle" && targets.length < 4) {
      row.eligible = true;
      targets.push({ key, token, activity, fileStamp, roomId: room?.id });
    }
    const handle = room && linked.get(room);
    const birth = handle?.pid === w.host.pid ? handle.birth : undefined;
    add(row, room, w.host.pid, started(w.host.startedAt), birth);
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
    add({ kind, room: s.id, reason }, s, handle?.pid, handle?.since, handle?.birth);
  }
  measureMemory(byPid, at);
  return { page, targets };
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
        [
          "kept",
          "waiting",
          "busy",
          "background",
          "macAttached",
          "stale",
          "notManaged",
          "starting",
          "closed",
        ].includes(code)
      )
        result.kept++;
      else result.unknown++;
    }
  }
  return result;
}
