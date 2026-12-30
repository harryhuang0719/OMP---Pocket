import {
  existsSync,
  openSync,
  closeSync,
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  lstatSync,
  constants,
  fstatSync,
  realpathSync,
} from "node:fs";
import { join } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { definitions, skillName, skillEcho, legacyShortcut } from "./commands.ts";
import { Fault, requireThat } from "./session.ts";
import type { Activity } from "./activity.ts";
import {
  blankLibrary,
  moveFavorite,
  type Organize,
  type Ticket,
  type LibraryView,
  type SessionMark,
} from "./shared.ts";

export const digest = (text: string) => createHash("sha256").update(text).digest("hex");
// `settled`: its reply ends with a question, and the owner left it at that.
// `cleared`: it was new until the owner cleared the whole list. Taking that back makes it new again.
export type SavedTask = Ticket & {
  identity: string;
  replyDigest?: string;
  outputs: string[];
  settled?: true;
  cleared?: true;
};
// A question the owner left at that before it had a result, or that never got one.
type Left = { ref: string; identity: string; at: number };
type RecordData = {
  version: 1;
  marks: Record<string, SessionMark & { identity: string }>;
  tasks: SavedTask[];
  favorites: string[];
  shortcuts: LibraryView["shortcuts"];
  keepAwake: boolean;
  left?: Left[];
};
const retention = 7 * 86400000;
const read = (t: SavedTask) => {
  delete t.unread;
  delete t.cleared;
};
// A link that is opened later gives the time that OMP has written down, a moment before the one seen live.
const same = (a: Left, b: Left) =>
  a.ref === b.ref && a.identity === b.identity && Math.abs(a.at - b.at) < 3000;
// The reply of this task is the one from that time.
const covers = (t: SavedTask, q: Left) =>
  t.ref === q.ref && t.identity === q.identity && q.at >= t.start - 150 && q.at <= t.at;
const refPattern = /^(?:w:[a-f0-9]{8}|m:[a-f0-9]{8}-[a-f0-9]{4})$/;
import { protectedAlias } from "./knowledge.ts";
const reserved = new Set(definitions.flatMap((d) => [d.name, ...d.aliases]));
const clean = (s: unknown, limit: number): s is string =>
  typeof s === "string" && s.length <= limit && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(s);
function safeFile(st: ReturnType<typeof lstatSync>) {
  return (
    st &&
    st.isFile() &&
    st.uid === process.getuid?.() &&
    st.nlink === 1 &&
    !(Number(st.mode) & 0o077) &&
    Number(st.size) < 2_000_000
  );
}
// Pull a short local label only from an observed first phone prompt in a
// generated session. Avoid likely secrets, paths, attachment lines and IDs.
export function titleFrom(text: string) {
  const echo = skillEcho(text);
  const first = (echo?.task ?? text)
    .trim()
    .split(/\n|[。！？!?]/, 1)[0]
    .trim();
  if (
    !first ||
    /^[!\/$^／]/.test(first) ||
    /(?:[\\/@]|附件|https?:|[a-z0-9_-]{20,}|\d{6}|token|secret|password|验证码|密钥|口令|密码|api[ _-]?key|bearer)/i.test(
      first,
    )
  )
    return;
  const subject = first.replace(/^(?:请帮我|帮我|麻烦你|请你|请)\s*/, "").replace(/\s+/g, " ");
  const result = [...subject].slice(0, 22).join("");
  if (result.length >= 2 && clean(result, 50)) return result;
}
function empty(): RecordData {
  return { version: 1, marks: {}, tasks: [], favorites: [], shortcuts: [], keepAwake: true };
}
export class Library {
  private data = empty();
  private file: string;
  private broken = false;
  private writeProblem = false;
  constructor(
    folder: string,
    private now = Date.now,
  ) {
    this.file = join(folder, "library-v1.json");
    try {
      const st = lstatSync(this.file, { throwIfNoEntry: false });
      if (!st) return;
      if (!safeFile(st) || realpathSync(this.file) !== this.file) throw Error();
      const fd = openSync(this.file, constants.O_NOFOLLOW | constants.O_RDONLY | constants.O_NONBLOCK);
      try {
        if (!safeFile(fstatSync(fd))) throw Error();
        const value = JSON.parse(readFileSync(fd, "utf8"));
        if (
          value.version !== 1 ||
          !value.marks ||
          typeof value.marks !== "object" ||
          !Array.isArray(value.tasks) ||
          !Array.isArray(value.favorites) ||
          !Array.isArray(value.shortcuts) ||
          typeof value.keepAwake !== "boolean"
        )
          throw Error();
        this.data = value;
        this.prune();
      } finally {
        closeSync(fd);
      }
    } catch {
      this.broken = true;
      this.data = empty();
      this.data.keepAwake = false;
    }
  }
  private persist(next: RecordData) {
    const temp = this.file + "." + randomUUID();
    try {
      if (this.broken) throw Error();
      const st = lstatSync(this.file, { throwIfNoEntry: false });
      if (st && (!safeFile(st) || realpathSync(this.file) !== this.file)) throw Error();
      const content = JSON.stringify(next);
      if (Buffer.byteLength(content) > 1_800_000) throw Error();
      writeFileSync(temp, content, { flag: "wx", mode: 0o600 });
      renameSync(temp, this.file);
      this.data = next;
      this.writeProblem = false;
    } catch {
      try {
        unlinkSync(temp);
      } catch {}
      this.writeProblem = true;
      throw new Fault(503, "library");
    }
  }
  get awake() {
    return this.data.keepAwake;
  }
  get storageIssue() {
    return this.broken || this.writeProblem;
  }
  private prune() {
    const now = this.now();
    this.data.tasks = this.data.tasks
      .filter((t) => t && t.at > now - retention && t.at <= now + 60000)
      .slice(0, 96);
    if (this.data.left) this.data.left = this.data.left.filter((q) => q.at > now - 86400000).slice(-48);
  }
  view(resolve: (ref: string) => string | undefined, awake = false, controller = true): LibraryView {
    const plain = blankLibrary();
    plain.keepAwake = this.awake;
    plain.awake = awake;
    if (this.storageIssue) plain.storageIssue = true;
    if (!controller) return plain;
    this.prune();
    for (const [ref, { identity, ...m }] of Object.entries(this.data.marks)) {
      if (refPattern.test(ref) && identity && resolve(ref) === identity) plain.marks[ref] = m;
    }
    plain.shortcuts = this.data.shortcuts;
    plain.favorites = this.data.favorites;
    plain.completed = this.data.tasks.flatMap(({ identity, replyDigest, outputs, settled, cleared, ...t }) =>
      identity && resolve(t.ref) === identity ? [t] : [],
    );
    return plain;
  }
  private setMark(next: RecordData, ref: string, id: string, update: Partial<SessionMark>) {
    requireThat(refPattern.test(ref) && !!id, 409, "stale");
    const previous = next.marks[ref];
    const mark = { ...(previous?.identity === id ? previous : {}), identity: id, ...update };
    if (!mark.title && !mark.pinned && !mark.archived && !mark.auto) delete next.marks[ref];
    else next.marks[ref] = mark;
    requireThat(Object.keys(next.marks).length <= 2048, 409, "limit");
  }
  automatic(ref: string, identity: string, text: string) {
    if (this.broken || this.writeProblem || !refPattern.test(ref) || !identity) return;
    const mark = this.data.marks[ref];
    if (mark?.identity === identity && (mark.auto || mark.title)) return;
    const auto = titleFrom(text);
    if (!auto) return;
    try {
      const next = structuredClone(this.data);
      this.setMark(next, ref, identity, { auto });
      this.persist(next);
    } catch {}
  }
  // `place`: the conversation in this room, if that question still is its last one.
  edit(
    change: Organize,
    resolve: (ref: string) => string | undefined,
    installed?: Set<string>,
    place: (room: string, at: number) => string | undefined = () => undefined,
  ) {
    requireThat(!!change && typeof change === "object", 400, "format");
    const next = structuredClone(this.data);
    switch (change.kind) {
      case "archive":
      case "pin":
      case "title": {
        requireThat(typeof change.ref === "string" && refPattern.test(change.ref), 400, "format");
        const identity = resolve(change.ref);
        requireThat(identity, 409, "stale");
        if (change.kind === "title") {
          requireThat(clean(change.title, 48), 400, "name");
          this.setMark(next, change.ref, identity, { title: change.title.trim() || undefined });
        } else {
          requireThat(typeof change.value === "boolean", 400, "format");
          this.setMark(
            next,
            change.ref,
            identity,
            change.kind === "pin"
              ? { pinned: change.value || undefined, ...(change.value ? { archived: undefined } : {}) }
              : { archived: change.value || undefined, ...(change.value ? { pinned: undefined } : {}) },
          );
        }
        break;
      }
      case "moveFavorite": {
        const order = moveFavorite(next.favorites, change.first, change.second);
        requireThat(order, 409, "stale");
        next.favorites = order;
        break;
      }
      case "favorite": {
        requireThat(
          typeof change.skill === "string" && skillName(change.skill) && typeof change.value === "boolean",
          400,
          "format",
        );
        const names = next.favorites.filter((n) => n !== change.skill);
        if (change.value) {
          requireThat(installed?.has(change.skill), 400, "unknownSkill");
          names.unshift(change.skill);
        }
        requireThat(names.length <= 32, 409, "limit");
        next.favorites = names;
        break;
      }
      case "shortcut": {
        const { alias, skill, instruction } = change;
        requireThat(
          clean(alias, 24) &&
            /^[a-z][a-z0-9-]{0,23}$/.test(alias) &&
            !protectedAlias(alias) &&
            (!reserved.has(alias) ||
              (legacyShortcut(alias) && this.data.shortcuts.some((x) => x.alias === alias))) &&
            clean(instruction, 240) &&
            typeof skill === "string",
          400,
          "shortcut",
        );
        next.shortcuts = next.shortcuts.filter((a) => a.alias !== alias);
        if (skill) {
          requireThat(skillName(skill) && installed?.has(skill), 400, "unknownSkill");
          next.shortcuts.push({ alias, skill, instruction: instruction.trim() });
        }
        requireThat(next.shortcuts.length <= 24, 409, "limit");
        break;
      }
      case "keepAwake":
        requireThat(typeof change.value === "boolean", 400, "format");
        next.keepAwake = change.value;
        break;
      case "reviewTask": {
        requireThat(typeof change.id === "string" && typeof change.read === "boolean", 400, "format");
        const ticket = this.task(change.id, resolve);
        const record = next.tasks.find((t) => t.id === ticket.id && t.identity === ticket.identity);
        requireThat(record, 410, "recordGone");
        read(record);
        if (!change.read) record.unread = true;
        break;
      }
      case "caughtUp": {
        const { tasks, asked, value } = change,
          text = (v: unknown) => typeof v === "string";
        requireThat(
          Array.isArray(tasks) &&
            tasks.length <= 96 &&
            tasks.every(text) &&
            Array.isArray(asked) &&
            asked.length <= 12 &&
            asked.every((q) => text(q?.room) && Number.isSafeInteger(q.at)) &&
            typeof value === "boolean",
          400,
          "format",
        );
        const left = asked.flatMap(({ room, at }): Left[] => {
          const ref = place(room, at),
            identity = ref && resolve(ref);
          return identity ? [{ ref, identity, at }] : [];
        });
        for (const t of next.tasks) {
          if (!t.identity || resolve(t.ref) !== t.identity) continue;
          const asks = left.some((q) => covers(t, q));
          if (value && asks) t.settled = true;
          else if (asks) delete t.settled;
          if (!asks && !tasks.includes(t.id)) continue;
          // Another device may have read it before or since.
          if (value && t.unread && (asks || tasks.includes(t.id))) {
            delete t.unread;
            t.cleared = true;
          } else if (!value && t.cleared) {
            delete t.cleared;
            t.unread = true;
          }
        }
        const others = (next.left ?? []).filter((q) => !left.some((x) => same(x, q)));
        next.left = [...others, ...(value ? left.filter((q) => !next.tasks.some((t) => covers(t, q))) : [])];
        break;
      }
      case "forgetTask":
        requireThat(typeof change.id === "string", 400, "format");
        next.tasks = next.tasks.filter((t) => t.id !== change.id);
        break;
      default:
        throw new Fault(400, "format");
    }
    this.persist(next);
  }
  record(
    e: Activity,
    ref: string,
    identity: string,
    outputs: string[],
    replyDigest?: string,
    format?: Ticket["format"],
  ) {
    if (
      !refPattern.test(ref) ||
      !identity ||
      this.broken ||
      !(e.kind === "finished" || e.kind === "failed" || e.kind === "stopped")
    )
      return;
    this.prune();
    const fresh = replyDigest || outputs.length || e.kind !== "finished",
      span = { ref, identity, start: e.start, at: e.at } as SavedTask,
      left = (this.data.left ?? []).filter((q) => covers(span, q));
    const task: SavedTask = {
      id: randomUUID(),
      ref,
      identity,
      room: e.room,
      kind: e.kind,
      start: e.start,
      at: e.at,
      steps: e.steps,
      reply: !!replyDigest,
      replyDigest,
      ...(format ? { format } : {}),
      ...(e.cut ? { cut: true as const } : {}),
      ...(left.length ? { settled: true as const } : {}),
      ...(fresh ? (left.length ? { cleared: true as const } : { unread: true as const }) : {}),
      outputs: outputs.slice(0, 100),
      count: Math.min(100, outputs.length),
    };
    const next = { ...this.data, tasks: [task, ...this.data.tasks].slice(0, 96) };
    if (left.length) next.left = this.data.left!.filter((q) => !left.includes(q));
    try {
      this.persist(next);
    } catch {
      this.data = next;
    }
    return task.id;
  }
  ended(room: string, start: number) {
    return this.data.tasks.some((t) => t.room === room && t.start === start);
  }
  // The owner left the question of this time at that, maybe before Pocket started again.
  settled(ref: string, identity: string, at: number) {
    const q = { ref, identity, at };
    return (
      this.data.tasks.some((t) => t.settled && covers(t, q)) || !!this.data.left?.some((x) => same(x, q))
    );
  }
  // The owner has read these, wherever that was.
  seen(ids: string[]) {
    const fresh = (t: SavedTask) => (t.unread || t.cleared) && ids.includes(t.id);
    if (!this.data.tasks.some(fresh)) return;
    const next = structuredClone(this.data);
    for (const t of next.tasks) if (fresh(t)) read(t);
    try {
      this.persist(next);
    } catch {
      this.data = next;
    }
  }
  task(id: string, resolve: (key: string) => string | undefined) {
    this.prune();
    const task = this.data.tasks.find((t) => t.id === id);
    requireThat(task && task.identity && resolve(task.ref) === task.identity, 410, "recordGone");
    return task;
  }
}
