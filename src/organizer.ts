import { readdirSync, lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { Bridge } from "./collab.ts";
import { type MacCatalog } from "./mac-catalog.ts";
import { Library, digest, type SavedTask } from "./library.ts";
import type { Artifact, InboxHints } from "./shared.ts";
import { isPhoto } from "./transfer.ts";
import { roomRef, displayTitle, spokenTitle, type ReadResult, type Organize, type Match } from "./shared.ts";
import { HistorySearch, type JournalSource, readAnswer, answerHash } from "./records.ts";
import { PowerGuard } from "./power.ts";
import type { Deliveries } from "./deliveries.ts";
import type { Activity } from "./activity.ts";
import { Fault, type Session, requireThat } from "./session.ts";
import { skillEcho } from "./commands.ts";

type Workspace = { id: string; alias: string; short: string; last: number };
type Opts = {
  data: string;
  work: string;
  bridge: Bridge;
  deliveries: Deliveries;
  mac: () => MacCatalog | undefined;
  shelf: () => Workspace[];
  test: boolean;
  profile: () => Promise<{ skills: string[] }>;
  power?: PowerGuard;
};
export function artifact(names: string[], answer?: string): Artifact | undefined {
  if (names.length > 1) return "file";
  const name = names[0];
  if (!name)
    return answer && /^\x60\x60\x60(?:diff|patch)\b[^\n]*\n[\s\S]+?^\x60\x60\x60\s*$/im.test(answer)
      ? "patch"
      : undefined;
  if (/\.(?:xlsx|csv|tsv)$/i.test(name)) return "sheet";
  if (/\.pdf$/i.test(name)) return "pdf";
  if (/\.pptx$/i.test(name)) return "slides";
  if (/\.docx$/i.test(name)) return "document";
  if (isPhoto(name)) return "image";
  return /\.(?:[jt]sx?|py|go|swift|rs|sql|json|css)$/i.test(name) ? "code" : "file";
}
export class Organizer {
  private store: Library;
  private search = new HistorySearch();
  readonly power: PowerGuard;
  // `at`: when the folder was looked at.
  private baseline = new WeakMap<Session, { at: number; keys: Set<string> }>();
  // Volatile, exact-version links. Never persist a filename, prompt or row
  // body, or join a new grant to an old room by short name or timestamp.
  private outputRows = new WeakMap<Session, Map<string, string>>();
  private pending = new WeakMap<Session, { start: number; keys: Set<string> }>();
  // Results with a question, until the owner writes in that session.
  private asked = new WeakMap<Session, { at: number; ids: string[] }>();
  private changes = new Map<string, { at: number; count: number; total: number; stamp: string }>();
  private nextScan = 0;
  // Where the answer of a task stands in its open conversation. Not saved: the ids are new
  // whenever a session is attached again.
  private answers = new Map<string, string>();
  private searched = new Map<string, string>();
  private autoNamed = new WeakSet<Session>();
  constructor(private o: Opts) {
    this.store = new Library(o.data);
    this.power = o.power ?? new PowerGuard();
  }
  private identity = (ref: string) => {
    const key = ref.slice(2);
    const id = ref.startsWith("w:")
      ? this.o.shelf().find((x) => x.short === key)?.id
      : ref.startsWith("m:")
        ? this.o.mac()?.identity(key)
        : undefined;
    return id ? digest(ref.slice(0, 2) + id) : undefined;
  };
  // Unknown shares stay scoped to their current live room.
  reviewScope(s: Session, device: string) {
    return this.scopeOf(this.identity(roomRef(s)) ?? s.id, device);
  }
  // The session that a page means by its id, by one of its results or by what it remembers of it.
  roomOf(key: string, device: string) {
    const ref = this.view(true).completed.find((t) => t.id === key)?.ref;
    for (const s of this.o.bridge.sessions.values())
      if (s.id === key || (ref && roomRef(s) === ref) || this.reviewScope(s, device) === key) return s.id;
  }
  // The same for a session whose OMP is gone.
  savedScope(session: string, device: string) {
    return this.scopeOf(digest("m:" + session), device);
  }
  private scopeOf(identity: string, device: string) {
    return digest(JSON.stringify(["review-v1", device, identity]));
  }
  onScan?: (s: Session, entries: ReturnType<Deliveries["observe"]>) => void;
  private room(ref: string) {
    return [...this.o.bridge.sessions.values()].find(
      (s) => s.live && !s.lab && s.access === "control" && roomRef(s) === ref,
    );
  }
  private sources() {
    const list: JournalSource[] = this.o.mac()?.readable() ?? [];
    for (const r of this.o.shelf())
      try {
        const folder = join(this.o.data, r.short);
        if (realpathSync(folder) !== folder) continue;
        const candidates = readdirSync(folder).filter((f) => f.endsWith("_" + r.id + ".jsonl"));
        if (candidates.length !== 1) continue;
        const file = join(folder, candidates[0]);
        list.push({
          ref: "w:" + r.short,
          alias: r.alias,
          file,
          id: r.id,
          cwd: join(this.o.work, r.short),
          last: lstatSync(file).mtimeMs,
        });
      } catch {}
    return list.sort((a, b) => b.last - a.last);
  }
  view(controller: boolean) {
    const book = this.store.view(this.identity, this.power.active, controller);
    if (!this.power.supported) book.keepAwake = false;
    if (controller) {
      book.outputs = Object.fromEntries(this.changes);
      const seen = new Set<string>();
      for (const t of [...book.completed].sort((a, b) => b.at - a.at)) {
        const row = this.answerRow(t, !seen.has(t.ref));
        seen.add(t.ref);
        if (row) t.row = row;
      }
    }
    return book;
  }
  // After a new link the ids are others, the words are not: look for the last result of a session once
  // more, whenever its conversation has moved on.
  private answerRow(t: { id: string; ref: string }, search: boolean) {
    const room = this.room(t.ref),
      row = this.answers.get(t.id);
    if (!room || (row && room.hasRow(row))) return room && row;
    const stamp = room.id + (room.lastRow ?? "");
    if (!search || this.searched.get(t.id) === stamp) return;
    this.searched.set(t.id, stamp);
    if (this.searched.size > 200) this.searched.delete(this.searched.keys().next().value!);
    const hash = this.task(t.id).replyDigest,
      found = hash && room.recentReply((text) => answerHash(text) === hash);
    if (found) this.answers.set(t.id, found);
    return found || undefined;
  }
  // What an alert calls a session: by a title that the owner or OMP gave it, else by the first
  // words from a phone. Its folder is not for a lock screen.
  spokenName(s: Session) {
    const mark = this.view(true).marks[roomRef(s)];
    return mark?.title || spokenTitle(s.called ?? s.alias) || mark?.auto || "";
  }
  // The same for one that is not open: only what the owner or its first words gave it.
  savedName(ref: string) {
    const mark = this.view(true).marks[ref];
    return mark?.title || mark?.auto || "";
  }
  // Only an explicit controller request may ask for current question
  // headings and names of matching files. No title or filename is copied
  // into the task ledger or the sync cursor.
  inbox(include?: (s: Session) => boolean): InboxHints {
    const questions: InboxHints["questions"] = [],
      filenames: Record<string, string> = {};
    const tickets = this.store.view(this.identity).completed;
    for (const s of this.o.bridge.sessions.values()) {
      if (!s.live || s.lab || s.access !== "control" || (include && !include(s))) continue;
      const q = s.snapshot().question;
      if (q && !q.sent) {
        try {
          const form = s.readQuestion(q.id);
          questions.push({
            room: s.id,
            key: q.id,
            title: [...form.title.replace(/\s+/g, " ").trim()].slice(0, 150).join(""),
            kind: form.kind === "select" && form.multiple ? "multi" : form.kind,
          });
        } catch {
          /* A superseded form stays out of the inbox. */
        }
      }
      const ref = roomRef(s);
      if (!ref) continue;
      const matching = tickets.filter((t) => t.ref === ref && t.count === 1);
      if (!matching.length) continue;
      const files = this.catalog(s);
      if (!files) continue;
      for (const t of matching) {
        try {
          const task = this.task(t.id);
          const file = files.find((f) => f.key === task.outputs[0]);
          if (file) filenames[t.id] = file.name;
        } catch {}
      }
    }
    return { questions, filenames, projects: [] };
  }
  get enabled() {
    return this.power.supported && this.store.awake;
  }
  async edit(change: Organize, valid: () => boolean) {
    requireThat(change?.kind !== "keepAwake" || this.power.supported, 409, "action");
    let installed: Set<string> | undefined;
    if ((change?.kind === "shortcut" && change.skill) || (change?.kind === "favorite" && change.value)) {
      requireThat(
        this.o.mac() ||
          [...this.o.bridge.sessions.values()].some(
            (s) => s.live && s.access === "control" && s.info?.kind === "share",
          ),
        403,
        "view",
      );
      installed = new Set((await this.o.profile()).skills);
    }
    requireThat(valid(), 409, "stale");
    this.store.edit(change, this.identity, installed, (id, at) => {
      const s = this.o.bridge.sessions.get(id);
      return s?.askedAt === at ? roomRef(s) : undefined;
    });
    if (change.kind === "caughtUp")
      for (const q of change.asked) this.o.bridge.sessions.get(q.room)?.settle(q.at, change.value);
    this.o.bridge.change();
  }
  private catalog(s: Session) {
    try {
      return this.o.deliveries.observe(s);
    } catch {
      return undefined;
    }
  }
  outputFiles(s: Session) {
    const files = this.o.deliveries.list(s);
    const rows = this.outputRows.get(s);
    if (!rows?.size) return { files };
    const origins: Record<string, string> = {};
    for (const file of files) {
      const row = rows.get(file.key);
      if (row) origins[file.key] = row;
    }
    return { files, origins };
  }
  runView(s: Session): import("./run-log.ts").RunView {
    requireThat(s.live && !s.ended && !s.lab && s.access === "control", 403, "view");
    const trace = s.runLog();
    const ref = roomRef(s);
    const ticket =
      ref &&
      this.store
        .view(this.identity)
        .completed.find((t) => t.room === s.id && t.start === trace.start && t.ref === ref);
    const keys = ticket ? new Set(this.task(ticket.id).outputs) : undefined;
    // The directory can change while the completion event is settling.
    // Publish only versions recorded on this turn's final receipt.
    const files = trace.start && keys?.size ? (this.catalog(s) ?? []).filter((f) => keys.has(f.key)) : [];
    return {
      ...trace,
      files: files.map(({ key, name }) => ({ key, name })),
      missing: !!ticket && ticket.count > files.length,
    };
  }
  private scan(s: Session, now: number) {
    if (!s.live || s.lab || s.access !== "control") return;
    const list = this.catalog(s);
    if (!list) return;
    this.onScan?.(s, list);
    const before = this.baseline.get(s);
    const keys = new Set(list.map((f) => f.key));
    const previous = this.changes.get(s.id);
    const links = this.outputRows.get(s);
    if (links) for (const key of links.keys()) if (!keys.has(key)) links.delete(key);
    const stamp = digest([...keys].sort().join("|")).slice(0, 16);
    if (!before || previous?.stamp !== stamp) {
      const count = before ? list.filter((f) => !before.keys.has(f.key)).length : 0;
      this.changes.set(s.id, { at: count ? now : 0, count, total: list.length, stamp });
      this.baseline.set(s, { at: now, keys });
      this.o.bridge.change();
    }
  }
  sample(now: number) {
    const rooms = [...this.o.bridge.sessions.values()];
    // The owner has written, on any device or on the Mac: what asked for it has been read. A
    // run that OMP begins by itself proves nothing.
    for (const s of rooms) {
      const asked = this.asked.get(s);
      if (!asked || s.wrote < asked.at) continue;
      this.asked.delete(s);
      this.store.seen(asked.ids);
      this.o.bridge.change();
    }
    for (const s of rooms) {
      const ref = s.asks && roomRef(s),
        identity = ref && this.identity(ref);
      if (identity && this.store.settled(ref, identity, s.askedAt)) s.settle(s.askedAt);
    }
    const was = this.power.active;
    this.power.sample(rooms, this.enabled && !this.o.test, now);
    if (was !== this.power.active) this.o.bridge.change();
    if (now < this.nextScan) return;
    this.nextScan = now + 13000;
    for (const k of this.changes.keys()) if (!this.o.bridge.sessions.get(k)?.live) this.changes.delete(k);
    for (const s of rooms) if (!s.busy) this.scan(s, now);
  }
  // The result of this turn is in the list.
  ended(run: { room: string; start: number }) {
    return this.store.ended(run.room, run.start);
  }
  // `session`: the id in OMP. Pocket has no link to it any more.
  interrupted(event: Activity, key: string, session: string) {
    const ref = "m:" + key;
    return this.store.record(event, ref, digest(ref.slice(0, 2) + session), []);
  }
  observe(event: Activity) {
    const s = this.o.bridge.sessions.get(event.room);
    if (!s?.live || s.lab || s.access !== "control") return;
    const ref = roomRef(s),
      identity = this.identity(ref);
    if (!ref || !identity) return;
    const last = this.pending.get(s);
    if (!last || last.start !== event.start) {
      // The folder watcher runs less often than tasks. Capture a fresh
      // boundary so an unrelated file replaced between two turns cannot
      // become the next turn's deliverable. A delayed start event may
      // already have a new output with a post-start timestamp. What the watcher
      // saw after the start says nothing about what was there before.
      const seen = this.baseline.get(s),
        prior = seen && seen.at <= event.start ? seen.keys : undefined;
      const current = this.catalog(s);
      const keys = current
        ? new Set(current.filter((f) => f.modified < event.start || prior?.has(f.key)).map((f) => f.key))
        : (prior ?? new Set<string>());
      this.pending.set(s, { start: event.start, keys });
      if (!seen) this.baseline.set(s, { at: event.start, keys });
    }
    const rows = s.snapshot().rows;
    if (!this.autoNamed.has(s) && !spokenTitle(s.called ?? s.alias)) {
      const prompt = rows.find((r) => r.role === "phone");
      if (prompt) {
        this.store.automatic(ref, identity, prompt.text);
        this.autoNamed.add(s);
      }
    }
    if (!["finished", "failed", "stopped"].includes(event.kind)) return;
    const original = this.pending.get(s)?.keys;
    const files =
      this.catalog(s)?.filter((f) => !original?.has(f.key) && f.modified >= event.start - 2000) ?? [];
    this.pending.delete(s);
    this.scan(s, event.at);
    const own = rows.filter((r) => r.role === "assistant" && r.at >= event.start - 150),
      reply = own.at(-1);
    // A few words added to the result in the same task do not take its place.
    const main = s.outcome?.noted ? s.outcome.at : Infinity;
    const said = own.findLast((r) => r.at <= main) ?? reply;
    const answer = said?.text;
    if (
      files.length &&
      reply &&
      event.kind === "finished" &&
      reply.at >= event.start &&
      reply.at <= event.at &&
      rows.findLast((r) => r.role === "assistant" || r.role === "phone" || r.role === "mac") === reply
    ) {
      const links = this.outputRows.get(s) ?? new Map<string, string>();
      for (const f of files) links.set(f.key, reply.id);
      this.outputRows.set(s, links);
    }
    const id = this.store.record(
      event,
      ref,
      identity,
      files.map((x) => x.key),
      answer ? answerHash(answer) : undefined,
      artifact(
        files.map((x) => x.name),
        answer,
      ),
    );
    if (id && said) {
      this.answers.set(id, said.id);
      if (this.answers.size > 200) this.answers.delete(this.answers.keys().next().value!);
    }
    if (id && event.asks) {
      const { at, ids } = this.asked.get(s) ?? { at: event.at, ids: [] };
      this.asked.set(s, { at, ids: [...ids, id] });
    }
    return id;
  }
  async find(query: string, cursor: string, valid: () => boolean, device = "") {
    requireThat(typeof query === "string" && query.trim().length > 0 && query.length <= 80, 400, "args");
    await this.o.mac()?.list(true);
    requireThat(valid(), 410, "closed");
    const matches: Match[] = [];
    const q = query.trim().toLowerCase();
    const live = new Set<string>(),
      matched = new Set<string>();
    for (const s of this.o.bridge.sessions.values()) {
      const ref = roomRef(s);
      if (!s.live || !ref || s.lab || !this.identity(ref) || s.access !== "control") continue;
      live.add(ref);
      if (cursor) continue;
      const lines = s.snapshot().rows.filter((r) => ["phone", "mac", "assistant"].includes(r.role));
      for (const row of lines.reverse()) {
        const text = (skillEcho(row.text)?.command ?? row.text).replace(/\s+/g, " ");
        const i = text.toLowerCase().indexOf(q);
        if (i < 0) continue;
        matched.add(ref);
        matches.push({
          ref,
          role: row.role === "assistant" ? "assistant" : "user",
          preview: text.slice(Math.max(0, i - 42), i + q.length + 66),
          at: row.at,
        });
        break;
      }
    }
    const saved = this.sources().filter(
      (x) =>
        !matched.has(x.ref) &&
        (!x.ref.startsWith("m:") || live.has(x.ref) || this.o.mac()?.isStored(x.ref.slice(2))),
    );
    const page = await this.search.find(query, cursor, saved, valid, device);
    const visible = [...matches, ...page.matches];
    const allowed = new Set<string>();
    for (let i = 0; i < visible.length; i += 4) {
      requireThat(valid(), 410, "closed");
      await Promise.all(
        visible.slice(i, i + 4).map(async ({ ref }) => {
          if (!ref.startsWith("m:") || (await this.o.mac()?.permitRecord(ref.slice(2)))) allowed.add(ref);
        }),
      );
    }
    if (this.o.mac()) await this.o.mac()?.list(true);
    requireThat(valid(), 410, "closed");
    return { ...page, matches: visible.filter((h) => allowed.has(h.ref) && !!this.identity(h.ref)) };
  }
  private task(id: string) {
    requireThat(typeof id === "string" && id.length === 36, 400, "format");
    return this.store.task(id, this.identity);
  }
  retained(s: Session, id: string, start: number) {
    if (this.store.storageIssue) return false;
    try {
      const task = this.task(id);
      return (
        task.room === s.id &&
        task.start === start &&
        task.kind === "finished" &&
        task.ref === roomRef(s) &&
        (task.reply || task.count > 0)
      );
    } catch (e) {
      if (e instanceof Fault && e.code === "recordGone") return false;
      throw e;
    }
  }
  // The saved reply of a finished task, from the open session or from OMP's own record.
  private async answer(record: SavedTask, src: JournalSource | undefined, valid: () => boolean) {
    if (!record.replyDigest) return;
    const answer = this.room(record.ref)
      ?.snapshot()
      .rows.find((v) => v.role === "assistant" && answerHash(v.text) === record.replyDigest)?.text;
    if (answer || !src) return answer;
    try {
      return await readAnswer(src, record.replyDigest, valid);
    } catch {}
  }
  // A file named in that reply. Rights are read again at every tap.
  async named(id: string, path: string, valid: () => boolean) {
    await this.o.mac()?.list(true);
    const record = this.task(id);
    if (record.ref.startsWith("m:"))
      requireThat(await this.o.mac()?.permitRecord(record.ref.slice(2)), 403, "view");
    const src = this.sources().find((e) => e.ref === record.ref);
    requireThat(src, 410, "recordGone");
    const answer = await this.answer(record, src, valid);
    requireThat(valid() && this.identity(record.ref) === record.identity, 410, "closed");
    return this.o.deliveries.namedPast(record, src, answer ?? "", path);
  }
  async result(id: string, valid: () => boolean): Promise<ReadResult> {
    await this.o.mac()?.list(true);
    const record = this.task(id),
      s = this.room(record.ref);
    if (record.ref.startsWith("m:"))
      requireThat(await this.o.mac()?.permitRecord(record.ref.slice(2)), 403, "view");
    requireThat(valid(), 410, "closed");
    const src = this.sources().find((e) => e.ref === record.ref);
    const answer = await this.answer(record, src, valid);
    requireThat(valid() && this.identity(record.ref) === record.identity, 410, "closed");
    const title = displayTitle(
      this.store.view(this.identity).marks[record.ref],
      s?.alias || src?.alias || "历史任务",
    );
    let files: ReadResult["files"] = [];
    if (src && record.count)
      try {
        files = this.o.deliveries.recover(record, src);
      } catch {}
    return {
      title,
      answer,
      files,
      missing: files.length < record.count || (record.reply && !answer),
      ...s?.advice(record),
    };
  }
  async read(id: string, key: string, offset: number, valid: () => boolean) {
    const previous = this.task(id);
    if (previous.ref.startsWith("m:")) {
      await this.o.mac()?.list(true);
      requireThat(await this.o.mac()?.permitRecord(previous.ref.slice(2)), 403, "view");
    }
    const task = this.task(id);
    requireThat(valid() && (task.outputs.includes(key) || this.o.deliveries.opens(id, key)), 403, "view");
    return this.o.deliveries.pastFile(id, key, offset, () => valid() && this.task(id).id === task.id);
  }
  close() {
    this.power.close();
  }
}
