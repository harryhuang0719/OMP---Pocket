// "Who is waiting for me": the one definition of what waits, what the owner has seen, and how many.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { Locker } from "./locker.ts";
import {
  isWaitingKey,
  sessionCode,
  type Candidate,
  type FreshReply,
  type Offer,
  type WaitingItem,
  type WaitingSource,
  type WaitingView,
} from "./waiting-types.ts";
import { privateFolder } from "./workspace.ts";

export type MarksStore = { load(): unknown; save(data: unknown): void };
// A Locker leaves a file that it cannot open alone, and refuses to write for good once the file is
// not as it left it. Both are wrong here: without marks every start would be a first one. Marks are
// made anew, so a store that is not as Pocket left it is started over.
export function waitingStore(dir: string): MarksStore {
  const open = () => new Locker<unknown>(dir, "waiting", 32 * 1024);
  let locker = open();
  const again = () => {
    privateFolder(dir);
    for (const end of [".sealed", ".key"]) rmSync(join(dir, "waiting-v2" + end), { force: true });
    locker = open();
    return locker.load();
  };
  return {
    load() {
      try {
        return locker.load();
      } catch {
        return again();
      }
    },
    save(data) {
      try {
        locker.commit(data);
      } catch (e) {
        // The system refused, for want of room or of a right. The last good marks are still the best there
        // are: without them a start would count all that waits as seen. A reply that was seen since then
        // may count again after a start, which is the smaller harm.
        if ((e as NodeJS.ErrnoException).code) throw e;
        again();
        locker.commit(data);
      }
    },
  };
}
// What is remembered of one reply. Times only: no name, no line, no session.
type Mark = {
  source: WaitingSource;
  // When it was finished, and when it was first on offer.
  at: number;
  first: number;
  seen?: number;
  // This computer has reminded of it, or never will. `pushed` says the same of the paired devices, for
  // 2.14: they are rung by what the registry of alerts remembers.
  reminded?: number;
  pushed?: number;
  // Since when it is no longer on offer.
  gone?: number;
};
// 2.14 refuses the whole store for a field that it does not know inside a mark, and drops one at the top
// with its next write. So what is new stands at the top, and `version` stays.
type Stored = {
  version: 1;
  // Written by a version that reminds.
  step?: unknown;
  // Whether the menu bar app reports on the owner.
  app?: unknown;
  minutes: number | null;
  since: Partial<Record<WaitingSource, number>>;
  marks: Record<string, Mark>;
};
type Row = { item: Omit<WaitingItem, "seen">; session?: string; mark?: Mark };
const sources: WaitingSource[] = ["omp", "codex"];
const ROWS = 12,
  KEYS = 64,
  // As many keys as the menu bar app may confirm at once.
  DUE = 32,
  STEP = 2,
  MINUTE = 60000,
  DAY = 86400000,
  // After that a reply is listed no longer, whatever is known of it.
  WEEK = 7 * DAY,
  // A reply that is found later than this after its end is no news: it ended while Pocket did not watch.
  NEWS = 5 * MINUTE,
  // Unless Pocket was watching its source when it ended, and has been ever since: OMP may go on for long
  // after its first reply, and only then is that on offer. What ended before a start, a sleep or a failure
  // to read may have been seen already, under another name: a new link counts its requests anew.
  LONG = 120 * MINUTE,
  // One that was gone for longer than this is no news either when it is there again.
  AWAY = 60 * MINUTE,
  // So long a window that Pocket started is not closed for being idle while nobody has seen its reply.
  HOLD = 4 * 60 * MINUTE;
const latest = ([, a]: [string, Mark], [, b]: [string, Mark]) => (b.gone ?? 0) - (a.gone ?? 0) || b.at - a.at;
const unseen = (r: Row) => !!r.mark && r.mark.seen === undefined;

const validMinutes = (value: unknown): value is number | null =>
  value === null || (typeof value === "number" && Number.isInteger(value) && value >= 5 && value <= 120);
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const times = ["at", "first", "seen", "reminded", "pushed", "gone"];
// Anything else counts as no store. A time ahead of the clock is believed: after a drained battery
// it is the clock that is wrong, and a baseline that lies ahead does no harm, see take().
function valid(data: unknown): data is Stored {
  const time = (value: unknown) => typeof value === "number" && value >= 0;
  return (
    record(data) &&
    data.version === 1 &&
    validMinutes(data.minutes) &&
    record(data.since) &&
    Object.entries(data.since).every(([name, value]) => sources.some((x) => x === name) && time(value)) &&
    record(data.marks) &&
    Object.entries(data.marks).every(
      ([key, mark]) =>
        isWaitingKey(key) &&
        record(mark) &&
        ["source", "at", "first"].every((name) => name in mark) &&
        Object.entries(mark).every(([name, value]) =>
          name === "source"
            ? Object.hasOwn(data.since as object, String(value))
            : times.includes(name) && time(value),
        ),
    )
  );
}

export class Waiting implements WaitingView {
  // What is on offer now, the newest first.
  private rows: Row[] = [];
  private marks = new Map<string, Mark>();
  // The baseline: when each source was first read. What was finished by then counts as seen and as
  // told, and needs no mark: a source may bring hundreds. It moves up with what is forgotten.
  private since: Stored["since"] = {};
  // Stands in for a baseline that lies ahead of the clock. The clock was wrong then, and would hide
  // what is finished from now on. Or it is wrong now, for a moment, and with a new baseline all
  // that is old would be new. So the baseline itself stays, and holds again when its time has come.
  private meanwhile: Stored["since"] = {};
  // Why a source cannot tell right now.
  private reasons = new Map<WaitingSource, string>();
  // When each source could be read last, and since when without a gap of more than NEWS. Of this start only.
  private read: Partial<Record<WaitingSource, { first: number; last: number }>> = {};
  // When a paired device last looked at an OMP session, the latest last.
  private looked = new Map<string, number>();
  private value: number | null = 15;
  private reports = false;
  // What the store holds, as text.
  private stored: string;
  // What was there to see when `changed` was last called.
  private shown: string;
  // `fresh`: a reply of Codex has come into the list, and nobody knows of it yet.
  constructor(
    private o: {
      now: () => number;
      store?: MarksStore;
      changed?: () => void;
      fresh?: (reply: FreshReply) => void;
    },
  ) {
    let data: unknown;
    try {
      data = o.store?.load();
    } catch {
      /* As without a store: every source gets a new baseline. */
    }
    let silent = false;
    if (valid(data)) {
      this.value = data.minutes;
      this.reports = data.app === true;
      this.since = data.since;
      this.marks = new Map(Object.entries(data.marks));
      // Of a version that reminds of nothing. After it nothing may be overdue at once; the number stays.
      silent = data.step !== STEP;
      if (silent) for (const mark of this.marks.values()) this.told(mark);
    }
    // After such a store the next call writes, also when nothing else has changed.
    this.stored = silent ? "" : JSON.stringify(this.pack());
    this.shown = this.view();
  }

  // `began`: when this source was switched on. What was finished by then is old, also when nobody has
  // looked since it was switched off, or when it leads to another folder now.
  offer(source: WaitingSource, offer: Offer, began = 0) {
    this.rows = this.rows.filter((r) => r.item.source !== source);
    this.reasons.delete(source);
    let fresh: [string, Row][] = [];
    if ("unreadable" in offer) this.reasons.set(source, offer.unreadable);
    else fresh = this.take(source, offer.candidates, began);
    this.rows.sort((a, b) => b.item.at - a.item.at || (a.item.key < b.item.key ? -1 : 1));
    this.done();
    // Only now: who is told asks for the row at once, and the marks are written, so that nobody is told
    // twice after a crash. Unless the store refused them: then a crash before the next write tells twice.
    for (const [session, r] of fresh) {
      const { key, state, at, name, line, ask } = r.item,
        code = sessionCode(source, session);
      // A message of the owner's own that waits in the queue is no news to him, whatever its source says.
      if (state === "queued" || !unseen(r)) continue;
      try {
        this.o.fresh?.({ code, key, state, at, name, ...(line ? { line } : {}), ...(ask ? { ask } : {}) });
      } catch {
        /* The reply is in the list all the same, and the next one is told. */
      }
    }
  }
  // Answers the replies of Codex that are news, each with its thread. OMP says by itself that a run ended.
  private take(source: WaitingSource, candidates: Candidate[], began: number) {
    const now = this.o.now(),
      before = this.read[source],
      // After a gap of more than NEWS watching begins anew, also when the clock was set back or ahead.
      first = before && Math.abs(now - before.last) <= NEWS ? before.first : now,
      fresh: [string, Row][] = [],
      from = (this.since[source] ?? 0) > now ? this.meanwhile : this.since,
      baseline = (from[source] ?? Infinity) > now,
      since = (from[source] = baseline ? now : Math.max(from[source]!, began > now ? 0 : began)),
      offered = new Map<string, Candidate>();
    // A time that is none has no place in the order, and one reply has one row.
    for (const c of candidates)
      if (Number.isFinite(c.at) && c.at > 0 && !offered.has(c.key)) offered.set(c.key, c);
    if (from === this.since) delete this.meanwhile[source];
    // A look from ahead of the clock says nothing of what is finished until then.
    for (const [session, at] of this.looked) if (at > now) this.looked.delete(session);
    // A mark stays until its reply is too old to be listed: a window that was closed may be opened
    // again after a weekend, and its last reply is still the same.
    for (const [key, mark] of this.marks) {
      if (offered.has(key)) continue;
      if (mark.source === source) mark.gone ??= now;
      if (mark.gone !== undefined && now - mark.at > WEEK) this.forget(key, mark);
    }
    for (const c of offered.values()) {
      const { key, name, state, line, ask } = c;
      let mark = this.marks.get(key),
        news = false;
      if (!mark && c.at > since) {
        mark = { source, at: now, first: now };
        if (baseline) mark.seen = now;
        else news = now - c.at <= (c.at >= first ? LONG : NEWS);
        // What is none counts all the same, and nobody is told of it.
        if (!news) this.told(mark);
        this.marks.set(key, mark);
      }
      // Nothing is finished in the future. The first look at it says once and for all when it was.
      if (mark) {
        mark.at = Math.min(c.at, mark.first);
        // Its window was closed and is open again, or OMP was at work in its session for that long.
        if (mark.gone !== undefined && now - mark.gone > AWAY) mark.reminded ??= now;
        delete mark.gone;
      }
      const at = mark?.at ?? c.at;
      const item: Row["item"] = { key, source, name, state, at, canReply: !!c.canReply };
      if (line) item.line = line;
      if (ask) item.ask = ask;
      // What a device has in front, and what has a window of Pocket, is a session of OMP.
      const session = source === "omp" ? c.session : undefined;
      // A device may have opened a finished session before this look at its source.
      if (c.seen || (session && (this.looked.get(session) ?? -1) >= at)) this.see(mark);
      const row = { item, session, mark };
      this.rows.push(row);
      if (news && source === "codex" && c.session) fresh.push([c.session, row]);
    }
    const gone = [...this.marks].filter(([, m]) => m.gone !== undefined).sort(latest);
    for (const [key, mark] of gone.slice(KEYS)) this.forget(key, mark);
    this.read[source] = { first, last: now };
    return fresh;
  }
  // What was seen stays quiet when it comes back: the baseline covers it. What nobody saw is new
  // again.
  private forget(key: string, mark: Mark) {
    const { source, at, seen } = mark;
    if (seen !== undefined)
      for (const from of [this.since, this.meanwhile])
        if (from[source] !== undefined) from[source] = Math.max(from[source], at);
    this.marks.delete(key);
  }
  resetSource(source: WaitingSource) {
    this.rows = this.rows.filter((r) => r.item.source !== source);
    for (const [key, mark] of this.marks) if (mark.source === source) this.marks.delete(key);
    delete this.since[source];
    this.reasons.delete(source);
    this.done();
  }
  sawSession(session: string) {
    this.looked.delete(session);
    this.looked.set(session, this.o.now());
    if (this.looked.size > KEYS) this.looked.delete(this.looked.keys().next().value!);
    for (const r of this.rows) if (r.session === session) this.see(r.mark);
    this.done();
  }
  // Called about once a second: a row may have become too old, and a write that was refused is tried again.
  settle() {
    this.done();
  }
  // The replies this computer should remind of now, the newest first. They stay due until the app says
  // that it has displayed them. The oldest may have no place among the twelve of the list.
  due(): string[] {
    return this.current()
      .filter((r) => unseen(r) && r.mark!.reminded === undefined && this.overdue(r.mark!))
      .slice(0, DUE)
      .map((r) => r.item.key);
  }
  private overdue(mark: Mark) {
    return this.value !== null && this.o.now() - mark.at >= this.value * MINUTE;
  }
  // The app has displayed a reminder of these.
  confirm(keys: readonly string[]) {
    for (const key of keys) {
      const mark = this.marks.get(key);
      if (mark) mark.reminded ??= this.o.now();
    }
    this.done();
  }
  // A setting reminds of nothing: what nobody has seen and is older than the new minutes counts as told. The
  // marks are asked and not the rows: after a start, while a source cannot be read or OMP is at work in the
  // session, a reply that waits has none.
  setMinutes(value: number | null) {
    if (!validMinutes(value)) throw Error("Minutes must be off or 5 to 120");
    if (value !== this.value) {
      this.value = value;
      for (const mark of this.marks.values())
        if (mark.seen === undefined && this.overdue(mark)) mark.reminded ??= this.o.now();
    }
    this.done();
    return this.value;
  }
  look(keys: readonly string[], seen = true) {
    for (const key of keys)
      if (seen) this.see(this.marks.get(key));
      else this.unsee(this.marks.get(key));
    this.done();
  }
  // Nobody is to be told of it any more.
  private told(mark: Mark) {
    mark.reminded ??= this.o.now();
    mark.pushed ??= this.o.now();
  }
  private see(mark?: Mark) {
    if (mark) mark.seen ??= this.o.now();
  }
  // Taken back by hand it is a bookmark: it counts, and is told already.
  private unsee(mark?: Mark) {
    if (!mark) return;
    delete mark.seen;
    this.told(mark);
    // Or the next offer would take the look at its session for one at this reply.
    const session = this.rows.find((r) => r.mark === mark)?.session;
    if (session !== undefined) this.looked.delete(session);
  }

  // What goes into the store. What finds no place counts as seen after a restart, by its time. So
  // those that are on offer and seen go first and lose nothing, then those that are gone, and those
  // that nobody saw last, each time the oldest. One that is gone and that nobody saw is just left
  // out, as in forget().
  private pack(): Stored {
    const rank = (m: Mark) => (m.gone !== undefined ? 1 : m.seen === undefined ? 0 : 2);
    const marks = [...this.marks].sort((a, b) => rank(a[1]) - rank(b[1]) || latest(a, b)),
      since = { ...this.since };
    for (const [, m] of marks.splice(KEYS))
      if (m.gone === undefined || m.seen !== undefined)
        since[m.source] = Math.max(since[m.source] ?? 0, m.at);
    return {
      version: 1,
      step: STEP,
      app: this.reports,
      minutes: this.value,
      since,
      marks: Object.fromEntries(marks),
    };
  }
  // A page may show the rows of one source alone, and twelve of another must not hide a change there.
  private view() {
    return JSON.stringify([this.list(), this.count(), this.notes(), sources.map((s) => this.list(s))]);
  }
  // After every call that may have changed something. A row may also have become too old meanwhile.
  private done() {
    this.save();
    const view = this.view();
    if (view === this.shown) return;
    this.shown = view;
    this.o.changed?.();
  }
  private save() {
    const text = JSON.stringify(this.pack());
    if (text === this.stored) return;
    try {
      this.o.store?.save(JSON.parse(text));
      this.stored = text;
    } catch {
      /* The next call tries again. */
    }
  }

  // A reply that nobody saw does not expire after a day: it would be gone without a word.
  private current(source?: WaitingSource) {
    const now = this.o.now();
    return this.rows.filter(
      (r) => (!source || r.item.source === source) && now - r.item.at <= (unseen(r) ? WEEK : DAY),
    );
  }
  list(source?: WaitingSource): WaitingItem[] {
    const rows = this.current(source);
    return [...rows.filter(unseen), ...rows.filter((r) => !unseen(r))]
      .slice(0, ROWS)
      .map((r) => ({ ...r.item, seen: !unseen(r) }));
  }
  // Whether this reply is on offer, listed or not.
  offers(source: WaitingSource, key: string) {
    return this.rows.some((r) => r.item.source === source && r.item.key === key);
  }
  // Whether there is a mark of this reply, on offer or not.
  knows(source: WaitingSource, key: string) {
    return this.marks.get(key)?.source === source;
  }
  // Whether the owner has seen this reply, on offer or not. Undefined without a mark: it was there at the
  // first look, or nothing is known of it, and neither is a look of the owner.
  seen(key: string): boolean | undefined {
    const mark = this.marks.get(key);
    return mark && mark.seen !== undefined;
  }
  // Whether the reply of this OMP session keeps its window open: nobody has seen it, and it was finished
  // less than four hours ago, by the clock and whichever way that was set since. Listed or not.
  holds(session: string) {
    const now = this.o.now();
    return this.rows.some((r) => r.session === session && unseen(r) && Math.abs(now - r.item.at) < HOLD);
  }
  count(source?: WaitingSource) {
    return this.current(source).filter(unseen).length;
  }
  // How many rows there are, with or without a place among the twelve.
  size(source?: WaitingSource) {
    return this.current(source).length;
  }
  get minutes() {
    return this.value;
  }
  // Whether the menu bar app reports on the owner. A start has to know it before the first report.
  get app() {
    return this.reports;
  }
  set app(value: boolean) {
    this.reports = value;
    this.done();
  }
  notes() {
    return sources.flatMap((source) => {
      const reason = this.reasons.get(source);
      return reason === undefined ? [] : [{ source, reason }];
    });
  }
}
