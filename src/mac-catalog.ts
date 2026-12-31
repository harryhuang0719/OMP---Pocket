// A phone can select a local, indexed conversation. It cannot supply a file
// name, relay, command, process number, tool permission or model to this code.
import { basename, join, resolve, isAbsolute } from "node:path";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import {
  IdlePolicy,
  matchesCandidate,
  releaseChecked,
  started,
  type Candidate as ParkTarget,
  type WindowSample,
} from "./resources.ts";
import { randomUUID } from "node:crypto";
import { hosts, sharedHosts, type Bridge, type Client, type Host } from "./collab.ts";
import { clients, peerPids } from "./desktop.ts";
import { HOST, hostLabel } from "./platform.ts";
import {
  procStamp,
  exitedChild,
  resourceUsage,
  type WindowUsage,
  IdleWindows,
  ownedWindow,
  privatePanes,
  windowState,
  type WindowEntry,
} from "./mac-windows.ts";
import { Fault, requireThat, Session, textOnly } from "./session.ts";
import { HostJobs } from "./host-jobs.ts";
import { Brief } from "./brief.ts";
import type { Guest } from "./window-end.ts";
import { commandProcesses } from "./memory.ts";
import { privateFolder } from "./workspace.ts";
import { launchArgs, type Project } from "./projects.ts";
import { checkLease, createMacJournal, createProjectJournal, type MacPicker } from "./native-picker.ts";
import type { MacRecord } from "./commands.ts";
import type { OmpWindows } from "./waiting-omp.ts";

type Saved = {
  id: string;
  file: string;
  cwd: string;
  alias: string;
  title?: string; // As it was given, not yet fit for a list.
  project: string;
  last: number;
  missing: boolean;
};
type Candidate = { row: MacRecord; id: string; host?: Host; saved?: Saved };
type Config = {
  client: Client;
  data: string;
  agent: string;
  ignore: () => number | undefined;
  testArgs?: string[];
  protect?: (room: string) => boolean;
  // Nobody has seen the reply of this OMP session, and it is a few hours old at most.
  unseen?: (session: string) => boolean;
};
const validId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const clean = (text: unknown, limit = 33) =>
  typeof text === "string"
    ? text
        .replace(/[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/gu, " ")
        .replace(/[^\p{L}\p{N} _·().-]+/gu, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, limit)
        .trim()
    : "";
const goodDir = (dir: string) => {
  const s = lstatSync(dir);
  return (
    s.isDirectory() && s.uid === process.getuid?.() && (s.mode & 0o022) === 0 && realpathSync(dir) === dir
  );
};
function readSaved(file: string): Saved | undefined {
  const st = lstatSync(file);
  if (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid?.() || (st.mode & 0o022) !== 0 || !st.size)
    return;
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    // Inspect header metadata only. No prompts, tokens or absolute paths in the list.
    const buf = Buffer.alloc(16384);
    const raw = buf.subarray(0, readSync(fd, buf, 0, buf.length, 0)).toString("utf8");
    const [first, second] = raw.split("\n", 2);
    const meta = JSON.parse(first),
      header = meta.type === "title" ? JSON.parse(second) : meta;
    if (
      header.type !== "session" ||
      !validId.test(header.id) ||
      header.origin !== undefined ||
      !file.endsWith("_" + header.id + ".jsonl") ||
      typeof header.cwd !== "string" ||
      !isAbsolute(header.cwd) ||
      /[\u0000-\u001f]/.test(header.cwd)
    )
      return;
    const requested = resolve(header.cwd);
    let missing = true;
    try {
      missing = !statSync(requested).isDirectory();
    } catch {}
    const project = clean(basename(requested), 32) || hostLabel();
    const title = [meta.title, header.title].find((t) => clean(t)),
      label = clean(title);
    const stamp = new Date(st.mtimeMs);
    const fmt = (n: number) => String(n).padStart(2, "0");
    return {
      id: header.id,
      file,
      cwd: requested,
      missing,
      project,
      title,
      alias:
        label ||
        project +
          " · " +
          fmt(stamp.getMonth() + 1) +
          "-" +
          fmt(stamp.getDate()) +
          " " +
          fmt(stamp.getHours()) +
          ":" +
          fmt(stamp.getMinutes()),
      last: st.mtimeMs,
    };
  } finally {
    closeSync(fd);
  }
}
// The last part of a conversation file, one JSON text per line.
export const tailBytes = 384 * 1024;
export function journalTail(file: string, expected: number, most = tailBytes) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    requireThat(
      st.isFile() && st.uid === process.getuid?.() && st.nlink === 1 && st.mtimeMs === expected,
      409,
      "stale",
    );
    const start = Math.max(0, st.size - most);
    const bytes = Buffer.alloc(st.size - start);
    const lines = bytes
      .subarray(0, readSync(fd, bytes, 0, bytes.length, start))
      .toString("utf8")
      .split("\n");
    if (start) lines.shift();
    return lines;
  } finally {
    closeSync(fd);
  }
}
// The folder is there, and what is in it may not be read. `missing`: nor may the conversation of one
// of these sessions, which is there by its name. A folder that cannot be looked into may hold it.
function refused(agent: string, missing?: ReadonlySet<string>) {
  const dir = join(agent, "sessions");
  if (!existsSync(dir)) return false;
  if (!(goodDir(agent) && goodDir(dir))) return true;
  if (!missing) return false;
  return readdirSync(dir, { withFileTypes: true }).some((bucket) => {
    try {
      return bucket.isDirectory() && readdirSync(join(dir, bucket.name)).some((n) => missing.has(idIn(n)));
    } catch {
      return true;
    }
  });
}
// The name of a conversation file ends with the id of its session.
const idIn = (name: string) => (name.endsWith(".jsonl") ? name.slice(-42, -6) : "");
// `wanted`: only the files of these sessions are opened.
export function savedSessions(agent: string, wanted?: ReadonlySet<string>) {
  const dir = join(agent, "sessions");
  const entries = new Map<string, Saved>(),
    duplicate = new Set<string>();
  if (!existsSync(dir) || refused(agent)) return entries;
  for (const bucket of readdirSync(dir, { withFileTypes: true })) {
    if (!bucket.isDirectory() || bucket.name.startsWith(".")) continue;
    const project = join(dir, bucket.name);
    try {
      if (!goodDir(project)) continue;
      for (const f of readdirSync(project, { withFileTypes: true })) {
        if (!f.isFile() || f.name.startsWith(".") || !f.name.endsWith(".jsonl")) continue;
        if (wanted && !wanted.has(idIn(f.name))) continue;
        try {
          const record = readSaved(join(project, f.name));
          if (!record || duplicate.has(record.id)) continue;
          if (entries.has(record.id)) {
            duplicate.add(record.id);
            entries.delete(record.id);
            continue;
          }
          entries.set(record.id, record);
        } catch {
          /* Never open broken records or directory aliases. */
        }
      }
    } catch {}
  }
  return entries;
}
const time = () => Date.now();
const pause = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));
export class MacCatalog {
  private index = new Map<string, Candidate>();
  private connected = new Map<string, Session>();
  private refreshed = 0;
  private revision = 0;
  private flight?: Promise<void>;
  private opening = false;
  private closed = false;
  private readonly mux: string;
  private readonly overlay: string;
  constructor(
    private b: Bridge,
    private cfg: Config,
  ) {
    privateFolder(cfg.data);
    this.policy = new IdlePolicy(cfg.data);
    this.mux = join(cfg.data, "mac.tmux.sock");
    this.overlay = join(cfg.data, "mac-collab.yml");
  }
  private idle = new IdleWindows();
  private readonly policy: IdlePolicy;
  get minutes() {
    return this.policy.minutes;
  }
  setMinutes(value: unknown) {
    requireThat(!this.closed && !this.ending, 409, "starting");
    if (value !== this.minutes) {
      this.policy.set(value);
      this.idle.reset();
    }
  }
  release(targets: ParkTarget[], keep: ReadonlySet<string>, current: () => boolean) {
    return releaseChecked(targets, keep, current, (t) => this.park(t.key, t.token, current, true, t));
  }
  private inspecting = false;
  private ending = false;
  private parked = ""; // The session whose window Pocket is closing itself.
  private lastSample = 0;
  private protectedRooms = new Set<string>();
  private foreground = new Set<string>();
  private presenceAt = 0;

  private hostRoots = new Map<string, string>();
  private pids = new Map<string, number>();
  // Enough to find these sessions again after a restart of Pocket or of their OMP.
  attached() {
    return [...this.connected.values()].flatMap((s) => this.guest(s) ?? []);
  }
  guest(s: Session): Guest | undefined {
    const key = s.info?.macKey,
      id = [...this.connected].find(([, linked]) => linked === s)?.[0],
      pid = id && this.pids.get(id);
    if (!id || !pid || id === this.parked || !s.live || s.ended || key !== id.slice(0, 13).toLowerCase())
      return;
    const { working, waiting, start, steps } = s.taskState;
    return {
      key,
      pid,
      id,
      access: s.access,
      ...(s.access === "control" && (working || waiting) ? { run: { room: s.id, start, steps } } : {}),
    };
  }
  matchesRoot(room: string, root: string) {
    return [...this.connected].some(([id, s]) => s.live && s.id === room && this.hostRoots.get(id) === root);
  }
  // Build all project memberships in a single pass over the same
  // authorized registry as the session picker. Refuse ambiguous keys
  // or disagreements between the active host and saved journal.
  projectKeys(roots: ReadonlySet<string>) {
    const byKey = new Map<string, string | null>();
    const claim = (key: string, root: string | undefined) => {
      if (!root || !roots.has(root) || byKey.has(key)) byKey.set(key, null);
      else byKey.set(key, root);
    };
    // hostRoots uses the durable host session ID, not the ephemeral
    // Pocket room ID exposed to the controller.
    for (const [id, s] of this.connected) {
      if (s.live && !s.ended && s.info?.macKey) claim(s.info.macKey, this.hostRoots.get(id));
    }
    for (const { row, saved, host, id } of this.index.values()) {
      if (this.connected.get(id)?.live) continue;
      const conflict = host?.cwd && saved?.cwd && host.cwd !== saved.cwd;
      claim(row.key, conflict ? undefined : (host?.cwd ?? saved?.cwd));
    }
    const result = new Map<string, string[]>();
    for (const [key, root] of byKey) {
      if (root === null) continue;
      const keys = result.get(root) ?? [];
      keys.push(key);
      result.set(root, keys);
    }
    return result;
  }
  keysFor(root: string) {
    const linked = [...this.connected].flatMap(([id, s]) =>
      s.live && s.info?.macKey && this.hostRoots.get(id) === root ? [s.info.macKey] : [],
    );
    const saved = [...this.index.values()]
      .filter((i) => (i.saved?.cwd ?? i.host?.cwd) === root)
      .sort((a, b) => b.row.last - a.row.last);
    return [...new Set([...linked, ...saved.map((v) => v.row.key)])].slice(0, 40);
  }
  private launchRecord(id: string) {
    return join(this.cfg.data, "mac-start-" + id + ".json");
  }
  private flagsFor(host: Host) {
    const args = this.cfg.testArgs ?? [];
    if (!validId.test(host.sessionId)) return args;
    const path = this.launchRecord(host.sessionId);
    try {
      const st = lstatSync(path, { throwIfNoEntry: false });
      if (
        !st ||
        !st.isFile() ||
        st.nlink !== 1 ||
        st.uid !== process.getuid?.() ||
        st.mode & 0o077 ||
        st.size > 512
      )
        return args;
      const row = JSON.parse(readFileSync(path, "utf8"));
      if (
        row.pid === host.pid &&
        Array.isArray(row.flags) &&
        row.flags.every(
          (flag: unknown) =>
            typeof flag === "string" &&
            /^--(model|thinking)=[a-zA-Z0-9][a-zA-Z0-9_./:+~-]{0,118}$/.test(flag),
        )
      )
        return [...args, ...row.flags];
    } catch {}
    return args;
  }
  private own(host: Host, file: Saved | undefined, panes: ReturnType<typeof privatePanes>) {
    return ownedWindow(
      host,
      panes.get(host.sessionId),
      file,
      this.cfg.client,
      this.overlay,
      this.flagsFor(host),
      this.connected.get(host.sessionId)?.live ? this.connected.get(host.sessionId) : undefined,
    );
  }
  private windows() {
    const panes = privatePanes(this.mux, this.cfg.client);
    if (!panes.size) return [];
    const files = savedSessions(this.cfg.agent),
      hosts = this.active();
    for (const id of this.journals.keys())
      if (!hosts.some((h) => h.sessionId === id)) this.journals.delete(id);
    return hosts.flatMap((h) => {
      const saved = files.get(h.sessionId);
      const w = this.own(h, saved, panes);
      if (!w) return [];
      const { leftover, asks } = w.room ?? this.unattended(h, saved!);
      return [{ ...w, ...(leftover ? { leftover } : {}), ...(asks ? { asks } : {}) }];
    });
  }
  // A window without a phone link reports nothing. Its conversation file still tells
  // which jobs and child agents OMP started and has not heard back from, and whether
  // the last reply asks the owner something.
  private journals = new Map<string, { pid: number; stamp: number; jobs: HostJobs; brief: Brief }>();
  private unattended(h: Host, saved: Saved): Pick<WindowEntry, "leftover" | "asks"> {
    let known = this.journals.get(h.sessionId);
    if (known?.pid !== h.pid || known.stamp !== saved.last) {
      const jobs = new HostJobs(time),
        brief = new Brief();
      jobs.processes = () => commandProcesses(h.pid, undefined, started(h.startedAt));
      try {
        const lines = journalTail(saved.file, saved.last);
        jobs.replay(lines);
        brief.replay(lines);
      } catch {
        return { leftover: 1 }; // OMP is writing. Ask again next time.
      }
      known = { pid: h.pid, stamp: saved.last, jobs, brief };
      this.journals.set(h.sessionId, known);
    }
    return { leftover: known.jobs.left(), asks: known.brief.asks() };
  }
  presence(id: string | string[], held: string[]) {
    this.foreground = new Set(Array.isArray(id) ? id : id ? [id] : []);
    this.presenceAt = time();
    this.protectedRooms = new Set(held);
    for (const s of this.connected.values()) {
      if (s.info?.windowId && (this.foreground.has(s.id) || this.protectedRooms.has(s.id)))
        this.idle.forget(s.info.windowId);
    }
  }
  samples(): WindowSample[] {
    return this.windows().map((w) => {
      const status = windowState(w);
      const state =
        status !== "idle"
          ? status
          : this.protected(w)
            ? w.room && this.foreground.has(w.room.id)
              ? "active"
              : "protected"
            : this.unseen(w)
              ? "unseen"
              : "idle";
      return {
        entry: w,
        reason: state === "busy" && w.room?.resourceState === "queued" ? "queued" : state,
        idleMs: state === "idle" ? this.idle.elapsed(w, time()) : 0,
        ...(state === "busy" && windowState(w, true) === "idle" ? { leftover: w.leftover } : {}),
      };
    });
  }
  usage(): WindowUsage[] {
    return this.samples().map(({ entry, reason, idleMs }) => ({
      token: entry.token,
      // The list of Pocket's windows shows it like a window with a draft, as "Retained". A word of its own would
      // be unknown to a page from before this version, and to the page of another computer.
      state:
        reason === "queued" || reason === "unverified" ? "busy" : reason === "unseen" ? "protected" : reason,
      idleMs,
      memoryMB: resourceUsage(entry),
    }));
  }
  resetPresence() {
    this.protectedRooms.clear();
    this.foreground.clear();
    this.presenceAt = 0;
    this.idle.reset();
  }
  get changingWindows() {
    return this.opening || this.ending;
  }
  protectedRoom(id: string) {
    return (
      this.protectedRooms.has(id) ||
      (this.foreground.has(id) && time() - this.presenceAt < 90000) ||
      !!this.cfg.protect?.(id)
    );
  }
  private protected(w: WindowEntry) {
    return !!w.room && this.protectedRoom(w.room.id);
  }
  // Closing it now would take its row out of the list of who waits, unseen. Only the closing for idleness
  // waits for this. What the owner asks for does not: one window by hand, all that are idle, or a close
  // on success. So park() and windowState() know nothing of it.
  private unseen(w: WindowEntry) {
    return !!this.cfg.unseen?.(w.host.sessionId);
  }
  background(at = time()) {
    if (this.closed || this.inspecting || this.ending || !this.minutes || at - this.lastSample < 15000)
      return;
    this.lastSample = at;
    this.inspecting = true;
    try {
      // A window that is passed over has its idle time forgotten: the minutes begin when the hold ends.
      const list = this.idle.eligible(
        this.windows(),
        (w) => this.protected(w) || this.unseen(w),
        at,
        this.minutes * 60000,
      );
      if (!this.opening && list.length) {
        const target = list[0];
        this.idle.forget(target.token);
        void this.park(target.key, target.token, () => !this.closed, true).catch(() => {});
      }
    } catch {
      this.idle.reset();
    } finally {
      this.inspecting = false;
    }
  }
  async park(
    key: string,
    token: string,
    current: () => boolean,
    automatic = false,
    target?: ParkTarget,
    endWork = false,
  ) {
    requireThat(!this.closed && !this.opening && !this.ending && current(), 409, "starting");
    requireThat(/^[a-f0-9]{8}-[a-f0-9]{4}$/.test(key) && /^[a-f0-9]{32}$/.test(token), 400, "format");
    const check = () => {
      const matches = this.windows().filter((w) => w.key === key && w.token === token);
      requireThat(matches.length === 1, 409, "notManaged");
      const found = matches[0],
        status = windowState(found, true);
      requireThat(
        status === "idle",
        409,
        status === "attached" ? "macAttached" : status === "waiting" ? "waiting" : "busy",
      );
      requireThat(!found.leftover || (endWork && !automatic), 409, "background");
      requireThat(!automatic || windowState(found) === "idle", 409, "waiting");
      requireThat(
        !found.room || (!this.protectedRooms.has(found.room.id) && !this.cfg.protect?.(found.room.id)),
        409,
        "kept",
      );
      requireThat(!automatic || !this.protected(found), 409, "kept");
      if (target) requireThat(matchesCandidate(target, found), 409, "stale");
      requireThat(!this.closed && current(), 410, "closed");
      return found;
    };
    this.ending = true;
    try {
      const a = check();
      await pause(250);
      const b = check();
      requireThat(
        a.activity === b.activity && a.fileStamp === b.fileStamp && a.room === b.room,
        409,
        "stale",
      );
      // Terminate only the verified OMP child of our detached one-pane session.
      // Do not send terminal input, kill a tmux server or escalate the signal.
      const stamp = HOST === "linux" ? procStamp(b.host.pid) : undefined;
      this.parked = b.host.sessionId;
      try {
        process.kill(b.host.pid, "SIGTERM");
      } catch {
        throw new Fault(409, "macExit");
      }
      for (let i = 0; i < 36; i++) {
        await pause(150);
        // A missing tmux row alone isn't an exit receipt. Independently
        // require the original child to have exited and its OMP lease to be free.
        try {
          process.kill(b.host.pid, 0);
          // kill(pid, 0) also succeeds for Linux zombies. Only accept a
          // confirmed exit of the same process, then check pane and lease.
          if (!stamp || !exitedChild(stamp, procStamp(b.host.pid))) continue;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") continue;
        }
        if (!privatePanes(this.mux, this.cfg.client).has(b.host.sessionId)) {
          try {
            await checkLease(b.host.sessionId, this.cfg.client);
          } catch {
            continue;
          }
          if (this.flagsFor(b.host).length > (this.cfg.testArgs?.length ?? 0)) {
            try {
              unlinkSync(this.launchRecord(b.host.sessionId));
            } catch {
              /* Host already exited. */
            }
          }
          b.room?.close();
          this.connected.delete(b.host.sessionId);
          this.hostRoots.delete(b.host.sessionId);
          this.idle.forget(token);
          this.invalidate();
          this.b.change();
          return { status: "parked" };
        }
      }
      throw new Fault(409, "macExit");
    } finally {
      this.parked = "";
      this.ending = false;
    }
  }
  async preview(key: string, active: () => boolean) {
    requireThat(/^[a-f0-9]{8}(-[a-f0-9]{4})?$/.test(key) && !this.closed && active(), 400, "macNotFound");
    await this.list(true);
    const choices = [...this.index.values()].filter(
      (x) => x.row.key === key || x.row.key.startsWith(key + "-"),
    );
    requireThat(choices.length === 1 && choices[0].row.state === "saved" && choices[0].saved, 409, "stale");
    const { saved, row } = choices[0];
    requireThat(active() && !this.closed && saved, 410, "closed");
    const preview: { role: "mac" | "assistant"; text: string }[] = [];
    const lines = journalTail(saved.file, saved.last);
    for (let i = lines.length - 1; i >= 0 && preview.length < 4; i--) {
      try {
        const e = JSON.parse(lines[i]),
          m = e.message;
        if (e.type !== "message" || !m || m.synthetic) continue;
        if (m.role !== "user" && (m.role !== "assistant" || !["stop", "length"].includes(m.stopReason)))
          continue;
        const body = textOnly(m.content).trim();
        if (body)
          preview.unshift({
            role: m.role === "user" ? "mac" : "assistant",
            text: body.slice(0, 440) + (body.length > 440 ? "…" : ""),
          });
      } catch {}
    }
    return { entry: row, preview, sessionId: saved.id };
  }

  // Any window that is connected to Pocket, linked to a phone or not.
  get asking() {
    return this.active().some((h) => h.inputRequired === true);
  }
  private active() {
    if (!this.b.pending() && !this.connected.size) return [];
    const owners = clients(Number(new URL(this.b.relay).port));
    if (!owners.size) return [];
    return hosts(this.cfg.client).filter((h) => this.shares(h, owners));
  }
  // It is connected to this Pocket and lets it read along.
  private shares(h: Host, owners: ReadonlySet<number>) {
    return (
      owners.has(h.pid) &&
      h.pid !== this.cfg.ignore() &&
      validId.test(h.sessionId) &&
      (h.access === "view" || h.access === "control")
    );
  }
  private async held(ids: string[]) {
    const held = new Map<string, "held" | "unverified">();
    for (let offset = 0; offset < ids.length; offset += 150) {
      const chunk = ids.slice(offset, offset + 150);
      try {
        const c = this.cfg.client;
        const pr = Bun.spawn([c.binary, "session", "lease", "--json", "--", ...chunk], {
          stdin: "ignore",
          stdout: "pipe",
          stderr: "ignore",
          cwd: c.cwd,
          env: c.env,
          timeout: 4800,
        });
        const [code, out] = await Promise.all([pr.exited, new Response(pr.stdout).text()]);
        if (code !== 0) throw Error("lease");
        const result = JSON.parse(out);
        if (
          !Array.isArray(result?.held) ||
          !Array.isArray(result?.unknown) ||
          ![...result.held, ...result.unknown].every((id) => typeof id === "string" && chunk.includes(id))
        )
          throw Error("lease");
        for (const id of result.unknown) held.set(id, "unverified");
        for (const id of result.held) held.set(id, "held");
      } catch {
        for (const id of chunk) held.set(id, "unverified");
      }
    }
    return held;
  }
  private async scan() {
    const revision = this.revision;
    const files = savedSessions(this.cfg.agent);
    const panes = privatePanes(this.mux, this.cfg.client);
    const active = new Map(this.active().map((h) => [h.sessionId, h]));
    const ids = new Set([...active.keys(), ...files.keys()]);
    const reached = await this.held(
      [...files.keys()].filter((id) => !active.has(id) && !this.connected.get(id)?.live),
    );
    // Writing a journal or closing a window may have invalidated the file and
    // host snapshot while the lease probe ran. Never publish that stale scan.
    if (this.closed || this.revision !== revision) return;
    const next = new Map<string, Candidate>();
    // UUIDv7 sessions created in one minute can share eight leading digits.
    // Do not change an existing selection's key when another window appears.
    const ambiguous = new Set<string>();
    for (const id of ids) {
      if (this.connected.get(id)?.live) continue;
      const host = active.get(id),
        saved = files.get(id);
      const key = id.slice(0, 13).toLowerCase();
      if (next.has(key) || ambiguous.has(key)) {
        ambiguous.add(key);
        next.delete(key);
        continue;
      }
      const project = saved?.project || clean(host?.cwd && basename(host.cwd), 32) || hostLabel();
      const alias = clean(host?.sessionName) || saved?.alias || project + " · " + key.slice(0, 6);
      const state = host
        ? host.access === "view"
          ? "view"
          : "live"
        : (reached.get(id) ?? (saved?.missing ? "missing" : "saved"));
      const row: MacRecord = { key, alias, project, state, last: saved?.last ?? 0 };
      if (host) row.windowId = this.own(host, saved, panes)?.token;
      next.set(key, { row, host, saved, id });
    }
    for (const [id, s] of this.connected)
      if (s.ended) {
        this.connected.delete(id);
        this.hostRoots.delete(id);
      }
    this.index = next;
    this.refreshed = time();
  }
  async list(force = false): Promise<MacRecord[]> {
    if (this.closed) return [];
    if (force || !this.refreshed || time() - this.refreshed >= 7000) {
      // All waiting readers share the replacement scan. Only discovery is
      // repeated, never creation, process launch or a message.
      do {
        if (!this.flight) this.flight = this.scan().finally(() => (this.flight = undefined));
        await this.flight;
      } while (!this.closed && !this.refreshed);
    }
    return [...this.index.values()]
      .filter((x) => !this.connected.get(x.id)?.live)
      .map((x) => x.row)
      .sort(
        (a, b) =>
          Number(["live", "view"].includes(b.state)) - Number(["live", "view"].includes(a.state)) ||
          b.last - a.last,
      );
  }
  // A short key is a selector only. Persisted records are bound to the original
  // full journal ID. An active view-only grant cannot be widened by the library.
  identity(key: string) {
    for (const [id, s] of this.connected)
      if (s.live && s.info?.macKey === key) return s.access === "control" ? id : undefined;
    const hit = this.index.get(key);
    return hit && (hit.row.state === "saved" || (hit.row.state === "live" && hit.host?.access === "control"))
      ? hit.id
      : undefined;
  }
  // What the list of sessions calls one that is not open here.
  nameOf(key: string) {
    return this.index.get(key)?.row.alias;
  }
  isStored(key: string) {
    return this.index.get(key)?.row.state === "saved";
  }
  async permitRecord(key: string) {
    const id = this.identity(key);
    if (!id || this.closed) return false;
    if (!this.isStored(key)) return true; // live must already be an explicit control grant
    const item = this.index.get(key)?.saved;
    if (!item || item.id !== id || item.missing) return false;
    try {
      const c = this.cfg.client;
      const check = Bun.spawn([c.binary, "config", "get", "collab.autoStart", "--json"], {
        cwd: item.cwd,
        env: c.env,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "ignore",
        timeout: 4500,
      });
      const [code, raw] = await Promise.all([check.exited, new Response(check.stdout).text()]);
      return (
        code === 0 &&
        ["control", "off"].includes(JSON.parse(raw).value) &&
        !this.closed &&
        this.identity(key) === id
      );
    } catch {
      return false;
    }
  }
  readable() {
    const available = savedSessions(this.cfg.agent);
    return [...available.values()].flatMap((s) => {
      const key = s.id.slice(0, 13).toLowerCase();
      return this.identity(key) === s.id ? [{ ...s, ref: "m:" + key }] : [];
    });
  }
  invalidate() {
    this.revision++;
    this.refreshed = 0;
  }
  private tmux(args: string[], cwd = this.cfg.client.cwd) {
    const binary = Bun.which("tmux");
    requireThat(binary, 503, "tmux");
    return Bun.spawnSync([binary, "-S", this.mux, "-f", "/dev/null", ...args], {
      env: this.cfg.client.env,
      cwd,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      timeout: 5000,
    });
  }
  private async openStored(item: Saved, isCurrent: () => boolean, preset?: Project) {
    const { client } = this.cfg;
    const check = savedSessions(this.cfg.agent).get(item.id);
    requireThat(
      check && !check.missing && check.file === item.file && check.cwd === item.cwd,
      409,
      "macMissing",
    );
    await checkLease(item.id, client);
    requireThat(!this.closed && isCurrent(), 410, "closed");
    const target = "mac-" + item.id;
    requireThat(this.tmux(["has-session", "-t", "=" + target]).exitCode !== 0, 409, "macStarting");
    // OMP remains the owner, loads the saved model and resolves project/tool policy
    // exactly as an ordinary terminal would. The overlay only pins local Collab.
    const policy = Bun.spawnSync([client.binary, "config", "get", "collab.autoStart", "--json"], {
      cwd: item.cwd,
      env: client.env,
      stdout: "pipe",
      stderr: "ignore",
      timeout: 4500,
    });
    requireThat(policy.exitCode === 0, 409, "macPolicy");
    const baseline = JSON.parse(policy.stdout.toString()).value;
    requireThat(["view", "control", "off"].includes(baseline), 409, "macPolicy");
    const mode = baseline === "view" ? "view" : "control";
    const overlay = this.overlay.replace(".yml", "-" + mode + ".yml");
    const tmp = overlay + "." + randomUUID();
    writeFileSync(tmp, JSON.stringify({ collab: { autoStart: mode, relayUrl: this.b.relay } }) + "\n", {
      mode: 0o600,
      flag: "wx",
    });
    renameSync(tmp, overlay);
    const flags = launchArgs(preset);
    requireThat(!this.closed && isCurrent(), 410, "closed");
    const pr = this.tmux(
      [
        "new-session",
        "-d",
        "-s",
        target,
        "-P",
        "-F",
        "#{pane_pid}",
        "-x",
        "120",
        "-y",
        "36",
        "-c",
        item.cwd,
        // Existing tmux servers retain the environment from their own first start.
        // Pin the same PATH for every new pane without changing other sessions.
        ...(client.env.PATH ? ["-e", "PATH=" + client.env.PATH] : []),
        "--",
        client.binary,
        "--config",
        overlay,
        "--offline",
        "--no-title",
        ...(this.cfg.testArgs ?? []),
        ...flags,
        "--resume",
        item.file,
      ],
      item.cwd,
    );
    requireThat(pr.exitCode === 0, 409, "macStart");
    const pid = Number(pr.stdout.toString().trim());
    requireThat(Number.isSafeInteger(pid) && pid > 1, 409, "macStart");
    if (flags.length) {
      // Keep exact process-identity checks when a project has a launch profile.
      const path = this.launchRecord(item.id),
        temp = path + "." + randomUUID();
      writeFileSync(temp, JSON.stringify({ pid, flags }), { flag: "wx", mode: 0o600 });
      renameSync(temp, path);
    }
    for (let n = 0; n < 62; n++) {
      await pause(200);
      requireThat(!this.closed && isCurrent(), 410, "closed");
      const current = this.active().find((x) => x.sessionId === item.id && x.pid === pid);
      if (current) {
        requireThat(current.access === mode, 409, "macPolicy");
        return current;
      }
      if (n % 8 === 7 && this.tmux(["has-session", "-t", "=" + target]).exitCode !== 0)
        throw new Fault(409, "macStart");
    }
    throw new Fault(409, "macStarting");
  }
  async create(picker: MacPicker, work: string, title: string, current: () => boolean, project?: Project) {
    requireThat(current() && !this.closed && !this.opening && !this.ending, 409, "starting");
    requireThat(this.b.sessions.size < 12 && privatePanes(this.mux, this.cfg.client).size < 6, 409, "max");
    requireThat(picker.agent === this.cfg.agent, 409, "picker");
    const journal = project
      ? createProjectJournal(picker, project.root, title || project.name)
      : createMacJournal(picker, work, title);
    this.invalidate();
    // Only this freshly-created, empty ID may skip the history-preview round trip.
    return this.connect(journal.item.id.slice(0, 13), current, journal.item.id, undefined, project);
  }
  // OMP windows that share themselves with this Pocket and are not linked. Unlike active() this
  // holds nothing up while it waits for the list.
  async offered() {
    const signal = AbortSignal.timeout(6000),
      port = Number(new URL(this.b.relay).port),
      [owners, all] = await Promise.all([peerPids(port, signal), sharedHosts(this.cfg.client, signal)]);
    return all.filter(
      (h) =>
        owners.has(h.pid) &&
        h.pid !== this.cfg.ignore() &&
        validId.test(h.sessionId) &&
        !this.connected.get(h.sessionId)?.live,
    );
  }
  // The relay knows by its connections whether any OMP is there. A session that has ended has none.
  private anyone() {
    return !this.closed && (this.b.pending() > 0 || [...this.connected.values()].some((s) => !s.ended));
  }
  // Every window that shares itself with this Pocket, linked or not, with the file of its conversation.
  // An error is an empty list that says why.
  async shared(): Promise<OmpWindows> {
    if (!this.anyone()) return [];
    try {
      const { at, hosts: windows } = await this.present(),
        files = this.filesOf(windows),
        ids = new Set(windows.map((w) => w.sessionId));
      requireThat(files.size || !ids.size || !refused(this.cfg.agent, ids), 403, "folder");
      return windows.flatMap(({ sessionId: id, sessionName, cwd, access, inputRequired }) => {
        const saved = files.get(id);
        if (!saved) return [];
        const { file } = saved,
          title = sessionName || saved.title,
          folder = basename(cwd ?? saved.cwd),
          // What OMP has written since then may be the answer. Its next list says whether a form is open.
          asks = inputRequired === true && Math.floor(saved.last) <= at;
        return [{ id, file, title, folder, access, ...(asks ? { asks } : {}) }];
      });
    } catch (e) {
      // The last window may have been closed while it was looked for.
      if (!this.anyone()) return [];
      return Object.assign([], { unreadable: e instanceof Fault ? e.code : "failed" });
    }
  }
  // Only a file that is new or has changed is opened.
  private files = new Map<string, Saved>();
  private filesOf(windows: Host[]) {
    const found = new Map<string, Saved>(),
      rest = new Set<string>();
    for (const { sessionId: id } of windows) {
      const saved = this.files.get(id);
      if (saved && lstatSync(saved.file, { throwIfNoEntry: false })?.mtimeMs === saved.last)
        found.set(id, saved);
      else rest.add(id);
    }
    if (rest.size) for (const [id, saved] of savedSessions(this.cfg.agent, rest)) found.set(id, saved);
    return (this.files = found);
  }
  // Asking costs two processes, and one of them is OMP. So an answer serves for half a minute, and for
  // two when the next one fails, as long as no window came or went. OMP is in its own list only a
  // moment after it has connected. `at`: when OMP was asked.
  private listed?: { at: number; hosts: Host[] };
  private moved = 0;
  private unwatch?: () => void;
  private async present() {
    const at = time();
    if (!this.unwatch) {
      this.moved = at;
      this.unwatch = this.b.watchHosts(() => (this.moved = time()));
    }
    this.moved = Math.min(this.moved, at); // The clock may have been set back.
    const last = this.listed,
      holds = (ms: number) => !!last && last.at - this.moved >= 10_000 && Math.abs(at - last.at) < ms;
    if (holds(30_000)) return last!;
    try {
      const signal = AbortSignal.timeout(6000),
        port = Number(new URL(this.b.relay).port),
        [owners, all] = await Promise.all([peerPids(port, signal), sharedHosts(this.cfg.client, signal)]);
      return (this.listed = { at, hosts: all.filter((h) => this.shares(h, owners)) });
    } catch (e) {
      if (holds(120_000)) return last!;
      throw e;
    }
  }
  // Join one of them. connect() checks again that it is the same window with the same access.
  rejoin(host: Host) {
    return this.connect(host.sessionId.slice(0, 13).toLowerCase(), () => !this.closed, false, host);
  }
  async restoreGuest(key: string, expected: { pid: number; id: string; access: string }) {
    // A one-use local upgrade can reattach a previously selected *live*
    // endpoint. It must never start a new background process.
    requireThat(
      key === expected.id.slice(0, 13).toLowerCase() &&
        validId.test(expected.id) &&
        Number.isSafeInteger(expected.pid) &&
        expected.pid > 1,
      409,
      "stale",
    );
    for (let pass = 0; pass < 30; pass++) {
      const host = this.active().find((h) => h.pid === expected.pid && h.sessionId === expected.id);
      if (host) {
        requireThat(host.access === expected.access, 409, "stale");
        return this.connect(key, () => !this.closed, false, host);
      }
      await pause(200);
    }
    throw new Fault(409, "stale");
  }
  async connect(
    key: string,
    isCurrent: () => boolean,
    confirmed?: false | string,
    restoring?: Host,
    preset?: Project,
  ) {
    requireThat(!this.opening && !this.ending && !this.closed && isCurrent(), 409, "starting");
    requireThat(/^[0-9a-f]{8}(?:-[0-9a-f]{4})?$/.test(key), 400, "macNotFound");
    if (key.length === 8) {
      await this.list(true);
      const options = [
        ...this.index.keys(),
        ...[...this.connected.values()].flatMap((s) => (s.live && s.info?.macKey ? [s.info.macKey] : [])),
      ].filter((k) => k.startsWith(key + "-"));
      requireThat(new Set(options).size === 1, 409, "macNotFound");
      key = options[0];
    }
    for (const s of this.connected.values()) if (s.live && s.info?.macKey === key) return s;
    const before = this.index.get(key);
    requireThat(!this.opening && !this.ending, 409, "starting");
    this.opening = true;
    try {
      await this.list(true);
      let match = this.index.get(key);
      // A slow, cold OMP CLI can time out while checking a new session.
      // Only repeat discovery for the same approved ID. Never replay creation,
      // a launch, a positive lock, or a prompt.
      if (
        match?.row.state === "unverified" &&
        typeof confirmed === "string" &&
        confirmed === match.id &&
        !this.closed &&
        isCurrent()
      ) {
        await this.list(true);
        match = this.index.get(key);
        requireThat(match && confirmed === match.id && !match.host, 409, "stale");
      }
      requireThat(match && (!before || before.id === match.id), 404, "macNotFound");
      requireThat(isCurrent() && !this.closed, 410, "closed");
      requireThat(match.row.state !== "held", 409, "macHeld");
      requireThat(match.row.state !== "unverified", 409, "lease");
      requireThat(match.row.state !== "missing", 409, "macMissing");
      if (restoring)
        requireThat(
          match.host &&
            restoring.pid === match.host.pid &&
            restoring.instanceId === match.host.instanceId &&
            restoring.access === match.host.access &&
            restoring.generation === match.host.generation,
          409,
          "stale",
        );
      if (before?.host)
        requireThat(
          before.host.instanceId === match.host?.instanceId &&
            before.host.generation === match.host?.generation &&
            before.host.access === match.host?.access,
          409,
          "stale",
        );
      requireThat(this.b.sessions.size < 12, 409, "max");
      // A stale online row must never silently turn into a new process.
      // Network callers supply false or the exact session approved in a prior preview.
      if (!match.host) requireThat(confirmed !== false, 409, "previewRequired");
      if (typeof confirmed === "string") requireThat(confirmed === match.id, 409, "stale");
      if (preset)
        requireThat(!match.host && match.saved?.cwd === preset.root && confirmed === match.id, 409, "stale");
      const host = match.host ?? (await this.openStored(match.saved!, isCurrent, preset));
      requireThat(host.sessionId === match.id && !this.closed && isCurrent(), 409, "stale");
      let alias = clean(match.row.alias, 31) || hostLabel();
      if ([...this.b.sessions.values()].some((s) => s.alias === alias))
        alias = alias.slice(0, 24) + " · " + match.row.key.slice(0, 8);
      const s = this.b.grant(this.cfg.client, host, host.access, alias, false, {
        macKey: key,
        project: match.row.project,
        windowId: this.own(host, match.saved, privatePanes(this.mux, this.cfg.client))?.token,
      });
      s.expires = time() + Session.linkMs;
      this.connected.set(host.sessionId, s);
      this.pids.set(host.sessionId, host.pid);
      if (host.cwd || match.saved?.cwd) this.hostRoots.set(host.sessionId, host.cwd ?? match.saved!.cwd);
      if (s.info?.windowId) this.idle.forget(s.info.windowId);
      for (let i = 0; !s.live && !s.ended && i < 180 && isCurrent(); i++) await pause(50);
      if (!isCurrent() || this.closed || !s.live) {
        s.close();
        throw new Fault(409, "macStart");
      }
      if (s.info?.windowId) this.idle.forget(s.info.windowId);
      this.invalidate();
      return s;
    } finally {
      this.opening = false;
    }
  }
  shutdown() {
    this.closed = true;
    this.unwatch?.();
    this.connected.clear();
    this.pids.clear();
    this.hostRoots.clear();
    this.index.clear();
  }
}
