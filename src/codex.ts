// Which terminal sessions of Codex wait for the owner. Read only: nothing here creates, removes
// or changes a file of Codex.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { constants as sqlite, Database, type SQLQueryBindings, type Statement } from "bun:sqlite";
import { digits, gist, outward, tells } from "./prose.ts";
import { waitingKey, type Candidate, type Offer } from "./waiting-types.ts";

// Why Codex cannot be read: one of these words and, after a colon, the file, the table or the
// column it is about. Never a text from a store and never a path.
export const codexReasons = [
  "off", // codex.json is not there.
  "marker", // It is there and is not what `./omp-pocket codex on` writes.
  "missing",
  "kind", // Not a file, or not a folder.
  "link",
  "owner",
  "mode", // The group or everyone may write to it.
  "newer", // Codex has moved on to a store with a higher number.
  "table",
  "column", // Gone, or what is in it is nothing this version of Pocket knows.
  "side", // What lies beside a store, or does not, leaves no way to read it safely without a trace.
  "failed", // SQLite could not open or read it.
  "slow", // The last look took seconds and failed, and it is too soon for another.
] as const;
class Unreadable extends Error {
  // `passing`: Codex is opening or closing the store, or it is broken. Time will tell.
  constructor(
    why: (typeof codexReasons)[number],
    what = "",
    readonly passing = false,
  ) {
    super(what ? why + ":" + what : why);
  }
}

const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });
// Only the owner may have made it and may change it, and its name leads nowhere else.
function own(path: string, what: string, folder = false, s = stat(path)) {
  if (!s) throw new Unreadable("missing", what);
  if (s.isSymbolicLink()) throw new Unreadable("link", what);
  if (!(folder ? s.isDirectory() : s.isFile())) throw new Unreadable("kind", what);
  // One that is just being removed may still show, with no name left. That is no second name.
  if (folder ? realpathSync(path) !== path : s.nlink > 1) throw new Unreadable("link", what);
  if (s.uid !== process.getuid?.()) throw new Unreadable("owner", what);
  if (s.mode & 0o022) throw new Unreadable("mode", what);
  return s;
}

// `./omp-pocket codex on` leaves the folder of Codex here. No request to Pocket can.
function marked(config: string) {
  const file = join(config, "codex.json");
  let on = true;
  try {
    const s = stat(file);
    on = !!s;
    own(file, "", false, s);
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (fstatSync(fd).size > 4096) throw 0;
      const { home, ...more } = JSON.parse(readFileSync(fd, "utf8"));
      if (Object.keys(more).length || typeof home !== "string" || !isAbsolute(home)) throw 0;
      if (/[\u0000-\u001f\u007f]/.test(home) || home.split("/").includes("..")) throw 0;
      return home;
    } finally {
      closeSync(fd);
    }
  } catch {
    throw new Unreadable(on ? "marker" : "off");
  }
}
export function readCodexMarker(config: string): { home: string } | undefined {
  try {
    const home = marked(config);
    own(home, "folder", true);
    return { home };
  } catch {
    return;
  }
}

// An empty file that only its owner can read, like native-new.enabled. No request can make it.
const sending = (config: string) => join(config, "codex-send.enabled");
function sends(config: string) {
  const file = sending(config);
  try {
    const s = own(file, "");
    return s.size === 0 && !(s.mode & 0o077);
  } catch {
    return false;
  }
}

// The stores by their names, and what is read of each table. The number in a name stands for a shape.
const state = "state_5.sqlite",
  history = "thread_history_1.sqlite",
  queue = "queue_1.sqlite";
const columns: Record<string, Record<string, string>> = {
  [state]: {
    threads: "id name archived attached_thread_parent_id originator source updated_at_ms",
    thread_read_receipts: "thread_id first_unread_turn last_published_turn",
  },
  [history]: {
    thread_turns:
      "thread_id turn_id rollout_ordinal status started_at completed_at first_user_item_id final_agent_item_id",
    thread_items: "thread_id turn_id item_id rollout_ordinal item_type item_json",
  },
  [queue]: { queued_items: "thread_id" },
};
const sides = ["-wal", "-shm"];
// A file as it is now. No look changes any of this, and whatever Codex writes does.
const stamp = (file: string) => {
  const s = stat(file);
  return s ? [s.ino, s.size, s.ctimeMs].join(" ") : "none";
};
// The same of all the files that an answer depends on.
const stamps = (home: string, config: string) =>
  Object.keys(columns)
    .flatMap((store) => ["", ...sides].map((side) => join(home, store + side)))
    .concat(sending(config))
    .map((file) => {
      try {
        return stamp(file);
      } catch {
        return "unknown";
      }
    })
    .join("\n");
const numbered = (name: string) => /^(.*_)(\d{1,9})\.sqlite$/.exec(name);
// An update of Codex leaves the old store behind, where nothing new will ever be written.
function current(home: string) {
  const names = readdirSync(home).map(numbered);
  for (const [, base, number] of Object.keys(columns).map((store) => numbered(store)!)) {
    const newer = names.find((other) => other?.[1] === base && Number(other[2]) > Number(number));
    if (newer) throw new Unreadable("newer", newer[0]);
  }
}

// The first bytes of a file.
function head(path: string, length: number) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const bytes = Buffer.alloc(length);
    return bytes.subarray(0, readSync(fd, bytes, 0, length, 0));
  } finally {
    closeSync(fd);
  }
}
// Whether a `-wal` has begun and has nothing in it that SQLite would take. A writer puts down the
// first 32 bytes, waits for the disk and then writes its change. Killed in between it leaves this
// behind, and a reader that may not repair it tries again and again for ten seconds.
function hollow(wal: string) {
  const bytes = head(wal, 33);
  if (!bytes.length) return false;
  if (bytes.length < 33 || (bytes.readUInt32BE(0) & ~1) >>> 0 !== 0x377f0682) return true;
  const page = bytes.readUInt32BE(8);
  return page < 512 || page > 65536 || (page & (page - 1)) !== 0;
}
// Whether a store without side files is one that nobody has open. Only in WAL mode does that follow,
// and two bytes of the store say so. In any other mode a writer may be in the middle of a change.
function alone(file: string) {
  const bytes = head(file, 20);
  return bytes[18] === 2 && bytes[19] === 2 && !stat(file + "-journal");
}

// That the name is a URI is said in so many words: whether SQLite takes one unasked hangs on how it was
// built, and Bun brings another one on Linux. One that does not would find no store at all.
const reading = sqlite.SQLITE_OPEN_READONLY | sqlite.SQLITE_OPEN_URI;
type Row = Record<string, unknown>;
type Ask = (sql: string) => Statement<Row, SQLQueryBindings[]>;
// One short connection. With both side files the latest rows may be only in them, and
// `readonly_shm` reads those without a mark in `-shm`: a plain reader leaves one, and rebuilds the
// file when nobody else has it open. Without side files a plain reader would need to make them,
// and `immutable` does not. With one of the two there is no way that leaves no trace.
//
// Two things are known and stay as they are. The last Codex that closes in the middle of a look cannot
// clear up: its own `-wal` and `-shm` lie there until Codex opens that store again. And SQLite has the
// `-shm` in memory while it reads. If another program cuts that file just then, as a copy that is laid
// over the folder does, the system ends this whole process, and nothing here can catch that.
function look<T>(home: string, store: string, work: (ask: Ask) => T): T {
  const file = join(home, store),
    // A "#", "?" or "%" in the name of a folder is a part of the name.
    uri = "file:" + file.split("/").map(encodeURIComponent).join("/"),
    // How many side files there are, when SQLite would leave all of it as it is. It takes a store of
    // no size, which is less than its smallest page, for one that was deleted and removes the `-wal`,
    // and it gives an empty side file the rights of the store.
    beside = () => {
      const { size, mode } = own(file, store),
        found = sides.flatMap((side) => {
          const s = stat(file + side);
          // One with no name left is gone: Codex is closing the store, and the -wal goes next.
          return s?.nlink ? [own(file + side, store + side, false, s)] : [];
        });
      if (size < 512 || found.length === 1 || found.some((s) => !s.size && (s.mode ^ mode) & 0o777))
        throw new Unreadable("side", store, true);
      return found.length;
    },
    asked: Statement[] = [],
    count = beside(),
    before = stamp(file);
  let db: Database | undefined;
  try {
    if (count ? hollow(file + "-wal") : !alone(file)) throw new Unreadable("side", store, true);
    db = new Database(uri + (count ? "?readonly_shm=1" : "?immutable=1"), reading);
    // Only the first statement takes the side files, and it may make a `-wal` that has gone since.
    // This is as late as it can be: what happens in the moment that is left nothing here can catch.
    if (beside() !== count) throw new Unreadable("side", store, true);
    const ask: Ask = (sql) => {
      const query = db!.prepare<Row, SQLQueryBindings[]>(sql);
      asked.push(query);
      return query;
    };
    // At every look: it costs next to nothing, and an update can come at any time.
    for (const [table, used] of Object.entries(columns[store])) {
      const has = new Set(
        ask(`pragma table_info(${table})`)
          .all()
          .map((column) => column.name),
      );
      if (!has.size) throw new Unreadable("table", table);
      const gone = used.split(" ").find((name) => !has.has(name));
      if (gone) throw new Unreadable("column", table + "." + gone);
    }
    const found = work(ask);
    // Codex came meanwhile. What nobody was to change may have been read half old and half new. It may
    // also have written and gone again, and then no side file tells of it.
    if (beside() !== count || (!count && stamp(file) !== before)) throw new Unreadable("side", store, true);
    return found;
  } catch (e) {
    // What SQLite says may quote the store.
    const why = e instanceof Unreadable ? e : new Unreadable("failed", store, true);
    // A store that has changed since then may only have looked like one of another version: a copy that is
    // laid over it cuts it first, and it was opened as one without tables.
    throw why.passing || stamp(file) === before ? why : new Unreadable("side", store, true);
  } finally {
    for (const query of asked) query.finalize();
    db?.close();
  }
}

const parsed = (json: unknown) => {
  try {
    return JSON.parse(String(json));
  } catch {}
};
// Whether what the owner wrote asks for something like a password. What cannot be read may do so.
function delicate(content: unknown) {
  const texts = Array.isArray(content)
    ? content.flatMap((part) => (typeof part?.text === "string" ? [part.text] : []))
    : [];
  return !texts.length || tells(texts.join("\n"));
}

// One of the times of Codex, which are numbers. A wrong clock stays within these bounds. A time in
// another unit does not, and it would make old replies new or hide new ones.
function time(value: unknown, from: number, to: number, column: string) {
  if (typeof value === "number" && value > from && value < to) return value;
  throw new Unreadable("column", column);
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const recent = 7 * 86_400_000;

export class CodexWatch {
  private readonly now: () => number;
  private readonly settleMs: number;
  private readonly tick: () => number;
  // Per thread the turn that ended last, with how it ended and the id of its reply, when this watch
  // first saw that as the newest one, and what the secret rule said of its messages, once that was
  // asked. Of those nothing else is kept.
  private ended = new Map<string, { turn: string; seen: number; secret?: boolean }>();
  // The folder of the last look and what it came to.
  private home?: string;
  private last?: Offer;
  // The first of the looks that failed since then.
  private failing?: number;
  // After a look that took too long: the files as it found them, when that was, for how long there is
  // no other while they stay the same (`rest`) and whatever becomes of them (`least`), and what it found
  // unless it failed.
  private slow?: { files: string; at: number; rest: number; least: number; found?: Candidate[] };
  // Whether the last look left a turn out that had just ended.
  private early = false;
  // What the keys of that answer stand for. A turn leaves this class only through thread(), a thread also
  // as the session of its candidate. Neither leaves this computer.
  private waiting = new Map<string, { thread: string; turn: string }>();
  // `now` is the time of day. `tick` only measures, in milliseconds, and nobody sets it.
  constructor(
    private readonly o: {
      config: string;
      now?: () => number;
      settleMs?: number;
      tick?: () => number;
    },
  ) {
    this.now = o.now ?? Date.now;
    this.settleMs = o.settleMs ?? 20_000;
    this.tick = o.tick ?? (() => performance.now());
  }
  // One look. It never throws. A look that fails in passing keeps the list of the one before for a
  // minute, but where there is none it says so: "cannot tell" is not "nobody waits".
  read(): Offer {
    const now = this.now();
    let home: string | undefined;
    try {
      home = marked(this.o.config);
      if (home !== this.home) this.forget(home);
      this.last = { candidates: this.sparing(home, now) };
      this.failing = undefined;
    } catch (e) {
      if (!home) this.forget();
      const why = e instanceof Unreadable ? e : new Unreadable("failed", "", true);
      this.failing = why.passing ? Math.min(this.failing ?? now, now) : undefined;
      const kept = this.last && "candidates" in this.last ? this.last : undefined;
      if (kept && this.failing !== undefined && now - this.failing < 60_000) return kept;
      this.waiting.clear();
      this.last = { unreadable: why.message };
    }
    return this.last;
  }
  private forget(home?: string) {
    this.home = home;
    this.last = this.failing = this.slow = undefined;
    this.waiting.clear();
    this.ended.clear();
  }
  // A look is synchronous, so one that is held up holds up all of Pocket. hollow() knows one way in
  // which that happens. For any other: what took too long once is not tried again on the same files,
  // and what it found holds as long as they are the same. One that failed may be held up by a Codex that
  // stands still while another one writes. So the next one waits twenty times as long as it took,
  // whatever becomes of the files, and ten minutes at most: that is what the owner is told.
  private sparing(home: string, now: number) {
    const files = stamps(home, this.o.config);
    if (this.slow) {
      this.slow.at = Math.min(this.slow.at, now);
      const { rest, least, found } = this.slow,
        passed = now - this.slow.at;
      if (passed < least || (files === this.slow.files && passed < rest)) {
        if (found) return found;
        throw new Unreadable("slow");
      }
      this.slow = undefined;
    }
    const from = this.tick();
    let found: Candidate[] | undefined;
    try {
      return (found = this.candidates(home, now));
    } finally {
      const took = this.tick() - from;
      if (took > 2000)
        this.slow = found
          ? // A turn that had just ended is not in this list, and no file changes when it has settled.
            { files, at: now, rest: this.early ? this.settleMs : 600_000, least: 0, found }
          : { files, at: this.now(), rest: 600_000, least: Math.min(600_000, 20 * took) };
    }
  }
  private candidates(home: string, now: number): Candidate[] {
    own(home, "folder", true);
    current(home);
    const ended: typeof this.ended = new Map(),
      waiting: typeof this.waiting = new Map(),
      send = sends(this.o.config);
    let early = false;
    // What is known of the last turn of a session from the look before.
    const noted = (thread: string, turn: string) => {
      const old = this.ended.get(thread),
        same = old?.turn === turn ? old : undefined,
        note = { turn, seen: Math.min(same?.seen ?? now, now), secret: same?.secret };
      ended.set(thread, note);
      return note;
    };
    // A session that goes on by itself starts its next turn within this time.
    const settled = (note: { seen: number }, at: number) => {
      const done = now - note.seen >= this.settleMs || note.seen - at > this.settleMs;
      // That stands, also when the clock is set back: or its alert would be dropped as one that is gone.
      if (done) note.seen = 0;
      early ||= !done;
      return done;
    };
    // Before the turns: a message that Codex takes meanwhile has begun the next one by then.
    const queued = new Set(
      look(home, queue, (ask) => ask("select thread_id from queued_items").all()).map((row) => row.thread_id),
    );
    const threads = look(home, state, (ask) => {
      // In another unit every session would be long over. A text counts as later than any number.
      const latest = ask("select max(updated_at_ms) as at from threads").get()?.at ?? null;
      if (latest !== null) time(latest, 1e11, 1e14, "threads.updated_at_ms");
      // The plus signs keep every other index out: most sessions are not archived and long over.
      return ask(
        `select t.id, t.name, t.updated_at_ms, r.last_published_turn,
            r.thread_id is not null and r.first_unread_turn is null as read
          from threads t left join thread_read_receipts r on r.thread_id = t.id
          where t.updated_at_ms > ? and +t.archived = 0 and t.attached_thread_parent_id is null
            and t.originator = 'codex-tui' and +t.source in ('cli', 'vscode')`,
      ).all(now - recent);
    });
    const found = look(home, history, (ask) => {
      const newest = ask(
        `select turn_id, status, started_at, completed_at, first_user_item_id, final_agent_item_id
          from thread_turns where thread_id = ? order by rollout_ordinal desc limit 1`,
      );
      const final = ask(
        `select item_json from thread_items
          where thread_id = ? and turn_id = ? and item_id = ? and item_type = 'agentMessage'`,
      );
      // All the owner wrote in a turn, also while it ran. The plus sign leaves the index that has only
      // his messages: in a long turn every other one leads past all that its tools put out. The first
      // item of the turn keeps the turns before it out, of which a long session has hundreds.
      const written = ask(
        `select item_id, item_json from thread_items
          where thread_id = ?1 and +turn_id = ?2 and item_type = 'userMessage' and rollout_ordinal >=
            (select min(rollout_ordinal) from thread_items where thread_id = ?1 and turn_id = ?2)`,
      );
      // What Codex said last before that reply.
      const before = ask(
        `select item_json from thread_items
          where thread_id = ?1 and turn_id = ?2 and item_type = 'agentMessage' and rollout_ordinal <
            (select rollout_ordinal from thread_items where thread_id = ?1 and turn_id = ?2 and item_id = ?3)
          order by rollout_ordinal desc limit 1`,
      );
      return threads.flatMap(({ id, name, updated_at_ms, last_published_turn, read }): Candidate[] => {
        const row = typeof id === "string" && uuid.test(id) ? newest.get(id) : null;
        if (!row || row.status === "inProgress" || row.status === "interrupted") return [];
        // A word that Codex has changed would empty the list for good.
        if (row.status !== "completed" && row.status !== "failed")
          throw new Unreadable("column", "thread_turns.status");
        const thread = String(id),
          turn = String(row.turn_id),
          reply = String(row.final_agent_item_id ?? ""),
          // The two of a turn are in seconds, the one of a session is in milliseconds.
          when = row.completed_at ?? row.started_at,
          at =
            when === null
              ? time(updated_at_ms, 1e11, 1e14, "threads.updated_at_ms")
              : time(when, 0, 1e11, "thread_turns.completed_at") * 1000,
          // One that ends once more, in another way or with another reply, is another one here.
          note = noted(thread, [turn, row.status, reply].join(" "));
        // Without the time of its end it may have ended just now.
        if (row.status === "completed" && !settled(note, row.completed_at === null ? now : at)) return [];
        // Read from here on only, used once and kept nowhere.
        const text = parsed(final.get(thread, turn, reply)?.item_json)?.text,
          said = gist(typeof text === "string" ? text : "");
        // The rule of Brief.unless: what follows words about a secret may be the secret. They may be in
        // the name, in anything the owner wrote in this turn, or in what Codex said right before. The
        // messages are read once for each turn: past all that its tools put out this can take long.
        const secret = () => {
          const wrote = written.all(thread, turn);
          if (row.first_user_item_id && !wrote.some((one) => one.item_id === row.first_user_item_id))
            return true;
          if (wrote.some((one) => delicate(parsed(one.item_json)?.content))) return true;
          const last = before.get(thread, turn, reply);
          if (!last) return false;
          const words = parsed(last.item_json)?.text;
          return typeof words !== "string" || tells(words);
        };
        const quiet =
          (digits(said.line) || digits(said.ask)) &&
          (tells(String(name ?? "")) || (note.secret ??= secret()));
        const line = quiet && digits(said.line) ? "" : said.line,
          asks = quiet && digits(said.ask) ? "…" : said.ask,
          failed = row.status === "failed",
          waits = !failed && queued.has(id),
          key = waitingKey("codex", thread, turn);
        waiting.set(key, { thread, turn });
        return [
          {
            key,
            source: "codex",
            name: outward(name, 24),
            state: failed ? "failed" : waits ? "queued" : asks ? "question" : "finished",
            at,
            session: thread,
            ...(line ? { line } : {}),
            ...(asks ? { ask: asks } : {}),
            // The terminal notes a reply as read only when its window was in front.
            ...(waits || (read && last_published_turn === turn) ? { seen: true } : {}),
            ...(send && !failed && !waits ? { canReply: true } : {}),
          },
        ];
      });
    });
    this.ended = ended;
    this.waiting = waiting;
    this.early = early;
    return found;
  }
  // What the last look came to, for whoever asks on this computer.
  status(): {
    // codex.json is there. That it is refused does not switch Codex off.
    on: boolean;
    home?: string;
    readable: boolean;
    reason?: string;
    // How many sessions are on offer. The list may show fewer: it leaves out by age and by number.
    waiting: number;
    send: boolean;
  } {
    const send = sends(this.o.config);
    let home;
    try {
      home = marked(this.o.config);
    } catch (e) {
      const reason = (e as Error).message;
      return { on: reason !== "off", readable: false, reason, waiting: 0, send };
    }
    const offer = (home === this.home && this.last) || this.read();
    return "unreadable" in offer
      ? { on: true, home, readable: false, reason: offer.unreadable, waiting: 0, send }
      : { on: true, home, readable: true, waiting: offer.candidates.length, send };
  }
  // For sending an answer. Only a key of what waits now leads anywhere.
  thread(key: string): { thread: string; turn: string } | undefined {
    return this.waiting.get(key);
  }
}
