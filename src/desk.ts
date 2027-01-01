import { join } from "node:path";
import { existsSync, readFileSync, writeFileSync, renameSync, lstatSync, unlinkSync } from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { RPC } from "./rpc.ts";
import { type Bridge, type Client, type Host } from "./collab.ts";
import { Session, Fault, requireThat, thisHost } from "./session.ts";
import type { Guest } from "./window-end.ts";
import { privateFolder, Workspace } from "./workspace.ts";
import { parseLine, testSlow, testWrite, type CmdReply, type Archive } from "./commands.ts";
import { prepareJournal, publishJournal, checkLease, type MacPicker } from "./native-picker.ts";
import { Attachments } from "./attachments.ts";
import type { Piece } from "./transfer.ts";
import type { ImageContent } from "@oh-my-pi/pi-wire";
import { Projects } from "./projects.ts";
import { Materials } from "./materials.ts";
import type { MaterialRequest, Selection } from "./material-types.ts";
import { scanResources, type Candidate as ParkTarget } from "./resources.ts";
import type { HubIndex, MaterialTotals } from "./project-hub.ts";
import { MacCatalog } from "./mac-catalog.ts";
import { ProfileSummary, summarize } from "./skills.ts";
import { attachShared } from "./desktop.ts";
import { HOST, hostLabel } from "./platform.ts";
import { CodexWatch } from "./codex.ts";
import type { CodexHealth } from "./health.ts";
import { OmpWatch, type Linked } from "./waiting-omp.ts";
import { Waiting, waitingStore } from "./waiting.ts";
import {
  sessionCode,
  type Fate,
  type FreshReply,
  type MenuReport,
  type Offer,
  type Owner,
  type RemindState,
  type WaitingItem,
  type WaitingSource,
  type WaitingView,
} from "./waiting-types.ts";

type Item = { id: string; short: string; alias: string; last: number; journal?: true };
type Special = {
  start: (bridge: Bridge) => Promise<Session>;
  proof: () => string | null;
  end: () => Promise<void>;
  reset?: () => Promise<void>;
  pid: () => number | undefined;
};
type Options = {
  data: string;
  work: string;
  mac?: Client;
  operatorRoot?: string;
  searchPolicy?: import("./knowledge.ts").SearchPolicy;
  discoverMac?: boolean;
  nativeNew?: () => boolean;
  picker?: MacPicker;
  lab?: Special;
  fixture?: { binary: string; env: Record<string, string> };
  model?: string;
  effort?: string;
  onVerified?: (key: string) => void;
  // Where `./omp-pocket codex on` leaves its mark. Without this nothing of Codex is ever looked for.
  codex?: { config: string };
  // Whether this computer can have a menu bar app, which tells where its owner is. Left out: on a Mac.
  menu?: boolean;
};
const uuidRx = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;
const cleanName = (name: string) => /^[\p{L}\p{N} _·().-]{1,34}$/u.test(name) && name === name.trim();
import { Deliveries } from "./deliveries.ts";
import { Organizer } from "./organizer.ts";
import { roomRef, spokenTitle, type Organize } from "./shared.ts";
import { Check } from "./health.ts";
import type { SessionUsage } from "./usage-types.ts";
import { KnowledgeAccess, protectedName, protectedInput } from "./knowledge.ts";
import { ReviewWatch } from "./review-watch.ts";

// Who waits for the owner on this computer: the one list, what fills it, and how often that looks.
const often = 5000,
  seldom = 30_000,
  // The menu bar app asks every 20 seconds.
  asking = 90_000,
  // Sessions that were open are linked again a while after a start, and a new link says nothing for some
  // seconds more. Until then they look as if they had none, and a file says less than a link.
  linking = 20_000,
  // OMP writes a reply down a moment before or after Pocket has the time of its result.
  near = 3000,
  never = -Infinity;
// Where the owner is. He counts as gone after so many seconds without a touch of this computer,
const still = 300,
  // or when he did something on a phone that much later than the last touch.
  apart = 30_000,
  // The timer comes every second. After more than this the computer has slept or its clock was set.
  gap = 60_000,
  // So long a start waits for the first report, and a wake for one that says that he is here. A computer
  // that wakes for a moment in the night must not ring.
  starting = 45_000,
  waking = 5 * 60_000;
// What paired devices have done with the results of one OMP session. Each says something of the replies
// up to its own time and of no later one: a window without a link goes on and makes no other result.
type Read = {
  // The last one that was opened or ticked, and the last one of a clearing that stands.
  opened: number;
  cleared: number;
  // One that is taken back although nothing is known of its clearing: Pocket has started since.
  undone: number;
  // The key of the reply that a clearing has made seen. An undo is for this one alone.
  by?: string;
};
class Waits implements WaitingView {
  private readonly all: Waiting;
  private readonly omp?: OmpWatch;
  readonly codex?: CodexWatch;
  // What the last look at Codex came to. Undefined before the first one.
  health?: CodexHealth;
  // The switch of Codex, and as it was at that look.
  private readonly marker?: string;
  private marked?: bigint;
  private readonly began = Date.now();
  private looked: Partial<Record<WaitingSource, number>> = {};
  // When the menu bar app has asked last, and the last thing it said of the owner.
  private menu = never;
  private said?: { at: number; here: boolean };
  // His last touch of this computer, as far as that app has told since the start.
  private touched = never;
  // Whether the app may put up notifications, as it said last.
  private notify?: MenuReport["notify"];
  // Whether this computer can have that app.
  readonly mac: boolean;
  private where: Owner;
  // Since when that is unknown, and whether a start or a jump of the clock made it so.
  private unsure: { at: number; woke: boolean };
  // The last second in which he was here, and the last act on a phone that only he can have done.
  private last = 0;
  private act = never;
  // When he left last.
  private left = never;
  // The time at the last beat.
  private beaten = this.began;
  private looking = false;
  // The last look at OMP could not read it. Each one starts two programs, so the next takes its time.
  private failing = false;
  private over = false;
  // What each OMP session has on offer, and what was done with its results.
  private offered = new Map<string, { key: string; at: number }>();
  // The same replies by the code that an alert has for its session, and when the look that brought them began.
  private codes = new Map<string, string>();
  private listed = never;
  private reads = new Map<string, Read>();
  // The replies of Codex that the menu has shown. A list that is open on a phone does not tell.
  private drawn = new Set<string>();
  // What Codex had on offer when it could be read last. Undefined until that was once: Pocket has started since.
  private had?: Set<string>;
  // What it has brought last. A look that fails in passing brings the very same again, and has read nothing.
  private brought?: Offer;
  // When the last look at Codex began that says something of now, and whether it could read the stores.
  private glance?: { at: number; read: boolean };
  // The sessions of Codex that an alert was asked for, by their codes, the last one last.
  private threads = new Set<string>();
  // Who was not looked at since the start.
  private missing = new Set<WaitingSource>();
  constructor(o: {
    data: string;
    codex?: { config: string };
    omp?: Pick<ConstructorParameters<typeof OmpWatch>[0], "windows" | "linked">;
    changed: () => void;
    // Codex has written a reply that nobody knows of yet.
    fresh?: (reply: FreshReply) => void;
    mac?: boolean;
  }) {
    const now = () => Date.now(),
      // With an app from before that tells nothing of the owner, replies of Codex are counted and ring nobody:
      // he may sit right here.
      fresh = (reply: FreshReply) => void (this.polling() !== "old" && o.fresh?.(reply));
    this.all = new Waiting({ now, store: waitingStore(o.data), changed: o.changed, fresh });
    this.mac = !!o.mac;
    this.where = this.reports ? "unknown" : "away";
    this.unsure = { at: this.began, woke: false };
    if (o.omp) {
      this.omp = new OmpWatch({ ...o.omp, now });
      this.missing.add("omp");
    }
    if (o.codex) {
      this.missing.add("codex");
      this.codex = new CodexWatch({ config: o.codex.config, now });
      this.marker = join(o.codex.config, "codex.json");
    }
  }
  // Once a second, before anything that may ring a phone. The owner leaves in a beat and at no other time,
  // so that all that rests goes out in the same second.
  beat() {
    const now = Date.now();
    this.jumped(now);
    const { at, woke } = this.unsure,
      silent = now - (this.said?.at ?? at) > asking,
      elsewhere = !!this.said && !this.said.here;
    let gone = !this.reports;
    if (this.where === "here") gone ||= silent || elsewhere;
    else if (woke) gone ||= silent || (elsewhere && (now - at >= waking || this.act >= at));
    else gone ||= elsewhere || now - at >= starting;
    if (gone && this.where !== "away") this.leaves(now);
    if (this.where === "here") this.last = now;
    // The app has ended, so after the next sleep nothing would clear up where he is.
    if (silent) this.said = undefined;
  }
  // Once each time he leaves, and before anything asks in this second. The last look at Codex may be older than
  // what he did there last, so there is one more. It comes first: a reply that only this one finds rests like
  // all the others, and they ring as one.
  private leaves(now: number) {
    this.left = now;
    if (this.codex) this.readCodex(this.codex);
    this.where = "away";
  }
  // The computer has slept, or somebody has set its clock. What was known of the owner says nothing now.
  private jumped(now: number) {
    const before = this.beaten;
    this.beaten = now;
    if (now < before) {
      // Nothing was done later than now, and the looks were before replies with a later time.
      if (this.act > now) this.act = never;
      this.last = Math.min(this.last, now);
      this.touched = Math.min(this.touched, now);
      this.left = Math.min(this.left, now);
      this.listed = never;
      this.glance = undefined;
    }
    if (Math.abs(now - before) <= gap) return;
    // An app that was asking until then is there still, and has not had the time to ask again.
    if (Math.abs(before - this.menu) <= asking) this.menu = now;
    if (!this.said && this.where !== "unknown") return;
    this.said = undefined;
    this.where = "unknown";
    this.unsure = { at: now, woke: true };
    // The list is one from before. He may have answered right before the lid was closed.
    if (this.omp) this.missing.add("omp");
    if (this.codex) this.missing.add("codex");
  }
  // Where the owner is, as far as the menu bar app tells. Without one he is away, and everything rings as
  // it always did.
  get owner() {
    return this.where;
  }
  // Whether there is an app that tells. A start knows it from the last one.
  get reports() {
    return this.mac && this.all.app;
  }
  // What has asked within the last 90 seconds: nothing, an app from before that tells nothing of the owner,
  // or one that does.
  polling(): "none" | "old" | "new" {
    if (!this.mac || Math.abs(Date.now() - this.menu) > asking) return "none";
    return this.reports ? "new" : "old";
  }
  // When he was last here: now while he is, 0 when not since the start. Undefined where nobody tells, also
  // once the app has ended: he may sit right here then, and go on with Codex himself.
  lastHere() {
    if (!this.reports || (this.where === "away" && !this.said)) return;
    return this.where === "here" ? Date.now() : this.last;
  }
  // A paired device has done what only a person does. It counts with the next report: that tells when he
  // touched this computer last.
  acted() {
    this.act = Date.now();
  }
  // Whether the list can tell what the owner has seen of OMP: its windows are watched, and the last look at
  // them, if there was one, could read them.
  watches() {
    return !!this.omp && !this.failing;
  }
  // What becomes of an alert that may rest, by the code of its session and the time of its reply. Asked
  // every second for each of them: nothing is read for it, and nobody is called. `target`: the key of a reply
  // of Codex.
  fate(who: string, at: number, target?: string): Fate {
    if (target && this.ofCodex(who, target)) {
      const fate = this.judged(target);
      if (fate) return fate;
    } else {
      const key = this.codes.get(who);
      // Seen on this computer or on any device. A look from before this reply has the one before it.
      if (key && this.listed >= at + near && this.all.seen(key)) return "drop";
    }
    return this.where === "away" ? "send" : "hold";
  }
  // Whether this alert is for a reply of Codex. The marks tell. They go when the reading is switched off, so
  // what was known once stays known. The registry has room for 32 alerts, and asks for all of them each time.
  private ofCodex(who: string, target: string) {
    if (!this.threads.delete(who) && !this.all.knows("codex", target) && !this.all.offers("codex", target))
      return false;
    this.threads.add(who);
    if (this.threads.size > 64) this.threads.delete(this.threads.keys().next().value!);
    return true;
  }
  // What the list says of a reply of Codex. Nothing when where the owner is decides alone.
  private judged(key: string): Fate | undefined {
    if (!this.codex || this.health?.on === false || this.all.seen(key)) return "drop";
    // Right after a start nobody has asked yet, and an app of 2.14 that is about to ask tells nothing of the
    // owner: he may be the one who has just started Pocket. So a reply from before the start waits for that
    // app, which then has the number for it and no ring, or until it is plain that there is none.
    if (this.mac && !this.reports && Math.abs(Date.now() - this.began) < starting)
      return this.polling() === "old" ? "drop" : "hold";
    const { glance } = this;
    // What he did in Codex right before he left only a look since then can tell.
    if (!glance || glance.at < this.left) return "hold";
    // He has gone on with that session, or put it away.
    if (glance.read && !this.all.offers("codex", key)) return "drop";
  }
  // Once a second. `near`: a paired device is there to be shown the list.
  tick(near: boolean) {
    const now = Date.now(),
      // The clock may have been set back.
      since = (at = -Infinity) => Math.abs(now - at),
      pace = near || since(this.menu) <= asking ? often : seldom;
    if (this.codex && since(this.looked.codex) >= pace) this.readCodex(this.codex);
    const patience = this.failing ? seldom : pace;
    if (this.omp && !this.looking && since(this.began) >= linking && since(this.looked.omp) >= patience) {
      this.looked.omp = now;
      void this.readOmp(this.omp);
    }
    this.all.settle();
  }
  private readCodex(codex: CodexWatch) {
    const began = (this.looked.codex = Date.now());
    // Before the look: what is switched meanwhile counts with the next one.
    this.marked = this.switchedOn();
    this.take(
      () => codex.read(),
      (offer) => this.takeCodex(offer, began),
    );
  }
  // What a look brings goes into the list, and one that brings nothing of use has failed. No error may leave
  // from here, whatever comes back and whatever the list says to it: everything else hangs on this timer.
  private take(look: () => Offer, into: (offer: Offer) => void) {
    try {
      into(look());
    } catch {
      try {
        into({ unreadable: "failed" });
      } catch {
        /* The next look comes in its time. */
      }
    }
  }
  private takeCodex(offer: Offer, began: number) {
    // First of all: who is told of a reply asks at once what becomes of it.
    if (offer !== this.brought) this.glance = { at: began, read: !("unreadable" in offer) };
    this.brought = offer;
    this.missing.delete("codex");
    if ("unreadable" in offer && offer.unreadable === "off") {
      this.health = { on: false };
      this.all.resetSource("codex");
      return;
    }
    this.health = { on: true, readable: !("unreadable" in offer) };
    this.all.offer("codex", this.believed(offer), Number((this.marked ?? 0n) / 1_000_000n));
    if ("unreadable" in offer) return;
    const had = (this.had = new Set(offer.candidates.map((c) => c.key)));
    for (const key of this.drawn) if (!had.has(key)) this.drawn.delete(key);
  }
  // Codex notes a reply as read when its window is in front, also when nobody sits there. So that counts only
  // once the owner has touched this computer after the reply. Where no app tells of him it always counts, and
  // after a start or a sleep it waits until one has told. A message of his own that waits needs no such proof.
  private believed(offer: Offer): Offer {
    if ("unreadable" in offer || (!this.said && this.where !== "unknown")) return offer;
    return {
      candidates: offer.candidates.map((c) =>
        c.seen && c.state !== "queued" && c.at > this.touched ? { ...c, seen: false } : c,
      ),
    };
  }
  // When Codex was switched on, in nanoseconds: `codex on` writes a new file, unless this one leads to that
  // folder already. Undefined while it is off.
  private switchedOn() {
    try {
      return lstatSync(this.marker!, { bigint: true }).mtimeNs;
    } catch {
      return;
    }
  }
  // Codex has been looked at since it was switched on. Before that a number says nothing.
  get knowsCodex() {
    return this.marked !== undefined && this.marked === this.switchedOn();
  }
  // Nothing waits for this, a stop least of all. What comes after the end counts no more.
  private async readOmp(omp: OmpWatch) {
    this.looking = true;
    const began = Date.now();
    let offer: Offer;
    try {
      offer = await omp.read();
    } catch {
      offer = { unreadable: "failed" };
    } finally {
      this.looking = false;
    }
    if (this.over) return;
    this.take(
      () => offer,
      (offer) => this.takeOmp(offer, began),
    );
  }
  private takeOmp(offer: Offer, began: number) {
    if (began >= this.unsure.at) this.missing.delete("omp");
    this.failing = "unreadable" in offer;
    // No row is there now that could be changed. What is done meanwhile counts with the next offer.
    this.offered.clear();
    this.codes.clear();
    this.all.offer("omp", offer);
    if ("unreadable" in offer) return;
    // The clock was set back: a look from ahead of it says nothing of what is finished until then.
    const now = Date.now();
    for (const r of this.reads.values()) {
      if (r.opened > now) r.opened = never;
      if (r.cleared > now) r.cleared = never;
    }
    for (const { session, key, at } of offer.candidates) {
      this.offered.set(session!, { key, at });
      this.codes.set(sessionCode("omp", session!), key);
    }
    this.listed = began <= now ? began : never;
    for (const session of this.offered.keys()) this.judge(session);
  }
  // A paired device of this computer had this session in front of the owner, by its id in OMP.
  saw(session: string) {
    const r = this.about(session);
    r.by = undefined;
    r.undone = never;
    this.all.sawSession(session);
  }
  // Or it has opened or ticked results, or cleared all there were: the sessions of these, each with the
  // time of the last one.
  read(results: Map<string, number>, clearing = false) {
    const now = Date.now();
    for (const [session, at] of results) {
      const r = this.about(session),
        what = clearing ? "cleared" : "opened";
      // The reply on offer has the time of its result, also when both lie ahead of a clock that was put back.
      r[what] = Math.max(r[what], at + near);
      r.undone = never;
      this.judge(session);
      // What comes after this moment has not been shown.
      r[what] = Math.min(r[what], now);
    }
  }
  // A clearing is taken back. What the owner has seen in another way, before or since, stays seen.
  unclear(results: Map<string, number>) {
    for (const [session, at] of results) {
      const known = this.reads.has(session),
        r = this.about(session);
      if (!known) r.undone = at + near;
      if (r.cleared <= at + near) r.cleared = never;
      if (r.by) this.all.look([r.by], false);
      r.by = undefined;
      // A result that was opened meanwhile still counts, and so does the clearing of a later one.
      this.judge(session);
    }
  }
  private about(session: string) {
    const r = this.reads.get(session) ?? { opened: never, cleared: never, undone: never };
    // The latest last. One clearing names 108 at most.
    this.reads.delete(session);
    this.reads.set(session, r);
    if (this.reads.size > 128) this.reads.delete(this.reads.keys().next().value!);
    return r;
  }
  // What that means for the reply on offer. The next offer asks again: the reply of a result may come
  // into the list only after the result was seen.
  private judge(session: string) {
    const r = this.reads.get(session),
      row = this.offered.get(session);
    if (!r || !row) return;
    const { key, at } = row;
    if (at <= r.opened) this.all.look([key]);
    else if (at <= r.undone) {
      r.undone = never;
      this.all.look([key], false);
    } else if (at <= r.cleared) {
      // The number knows of every row, the list of twelve.
      const before = this.all.count("omp");
      this.all.look([key]);
      if (this.all.count("omp") < before) r.by = key;
    }
  }
  stop() {
    this.over = true;
  }
  // All that a device may know of the list: the rows of Codex. That they cannot be read is not the
  // same as nobody waiting, and why is told on this computer only.
  forDevices(): { waiting?: WaitingItem[]; waitingUnreadable?: true } {
    if (!this.health?.on) return {};
    return {
      waiting: this.all.list("codex"),
      ...(this.health.readable ? {} : { waitingUnreadable: true as const }),
    };
  }
  // The rows of Codex that a paired device has shown, or takes that back for. A key that is not among
  // the rows it can have got says nothing. The rows as they are then come back.
  seenRows(keys: string[], seen: boolean) {
    const sent = new Set(this.all.list("codex").map((row) => row.key));
    this.all.look(
      keys.filter((key) =>
        // A row may have left the list by being seen: it is more than a day old, or the thirteenth.
        // Before the first look only the marks know which rows a device can have got.
        seen
          ? sent.has(key)
          : (this.had ? this.had.has(key) : this.all.knows("codex", key)) && !this.drawn.has(key),
      ),
      seen,
    );
    return this.all.list("codex");
  }
  // The window of this OMP session is not to be closed for being idle yet.
  holds(session: string) {
    return this.all.holds(session);
  }
  list(source?: WaitingSource) {
    return this.all.list(source);
  }
  count(source?: WaitingSource) {
    return this.all.count(source);
  }
  size(source?: WaitingSource) {
    return this.all.size(source);
  }
  // The menu has shown these rows. No device takes that back.
  look(keys: readonly string[], seen = true) {
    this.all.look(keys, seen);
    // A session is known from here on, also after a start: its reply was not seen by a clearing alone.
    if (seen) {
      for (const [session, { key }] of this.offered)
        if (keys.includes(key)) this.about(session).by = undefined;
      // Also while the windows cannot be read and no row is on offer.
      for (const r of this.reads.values()) if (r.by && keys.includes(r.by)) r.by = undefined;
    }
    for (const key of keys)
      if (!seen) this.drawn.delete(key);
      // Also while Codex cannot be read, or was not looked at yet, and no row is on offer.
      else if (this.all.knows("codex", key)) this.drawn.add(key);
  }
  get minutes() {
    return this.all.minutes;
  }
  notes() {
    return this.all.notes();
  }
  // The menu bar app is there and shows the list. One of this version says what it knows of the owner.
  reported({ idle, locked, notify }: MenuReport) {
    const now = Date.now();
    // This may come before the first beat after a sleep.
    this.jumped(now);
    this.menu = now;
    if (!this.mac) return;
    const report = typeof idle === "number" && Number.isFinite(idle) && idle >= 0 && locked !== undefined;
    this.all.app = report;
    this.said = undefined;
    this.notify = notify;
    if (!report) return;
    this.touched = now - idle * 1000;
    const here = !locked && idle < still && this.act <= this.touched + apart;
    this.said = { at: now, here };
    if (!here) return;
    const back = this.where !== "here";
    this.where = "here";
    this.last = now;
    // What Codex noted as read while nobody sat here counts from this touch on. The answer to this very
    // question has to know, or it would remind of a reply that is seen with the next look. The first look after
    // a start stays with the timer: the registry asks for what rests before it.
    if (back && this.codex && !this.missing.has("codex")) this.readCodex(this.codex);
  }
  // What this computer should remind of now: nothing unless he sits right here and the app can show it. After
  // a start one look at each source comes first, or what has waited would come in two lots.
  remind() {
    if (!this.said?.here || this.notify !== "allowed") return [];
    return this.missing.size && Math.abs(Date.now() - this.unsure.at) < starting ? [] : this.all.due();
  }
  confirm(keys: readonly string[]) {
    this.all.confirm(keys);
  }
  setMinutes(value: number | null) {
    return this.all.setMinutes(value);
  }
  // For the command line. Only a Mac can have the app, so only there is something to tell.
  remindState(): RemindState | undefined {
    if (!this.mac) return;
    const asks = this.polling();
    return {
      minutes: this.minutes,
      menu: asks === "new" ? (this.notify ?? "unknown") : asks,
      owner: this.where,
    };
  }
}
export class Desk {
  readonly waits: Waits;
  readonly reviews = new ReviewWatch();
  readonly deliveries: Deliveries;
  readonly organizer: Organizer;
  private readonly access: KnowledgeAccess;
  private check: Check;
  async diagnostics(probe: boolean) {
    requireThat(this.opts.mac && !this.stopping, 503, "profileUnavailable");
    const allow = this.canInspect();
    const power = this.organizer.power;
    const diagnosis = await this.check.run(
      this.opts.mac,
      probe && allow,
      () => (allow ? this.profile() : Promise.reject()),
      {
        mode: this.nativeNew,
        awake: power.active,
        keepAwake: this.organizer.enabled,
        error: power.failed ? "power" : undefined,
        codex: this.waits.health,
      },
    );
    return {
      ...diagnosis,
      linked: [...this.bridge.sessions.values()].filter((s) => s.live && !s.ended && !s.lab).length,
      pending: this.bridge.pending(),
      uptime: Math.floor(process.uptime()),
    };
  }
  private readonly skillSummary = new ProfileSummary();
  private shelf: Item[] = [];
  private workers = new Map<string, RPC>();
  private cache = new Map<string, { hash: string; work: Promise<CmdReply> }>();
  private starting = false;
  private stopping = false;
  private inCommand = new Set<string>();
  transferActive?: (room: string) => boolean;
  private index: string;
  private desktop?: MacCatalog;
  readonly projects: Projects;
  private uploads: Attachments;
  private materials: Materials;
  private observer?: ReturnType<typeof attachShared>;
  private lab?: Session;
  private lastSelected = "";
  constructor(
    readonly bridge: Bridge,
    private opts: Options,
  ) {
    this.access = new KnowledgeAccess(opts.mac, opts.operatorRoot, opts.searchPolicy);
    this.access.onChange = () => this.bridge.change();
    this.check = new Check(this.access);
    this.projects = new Projects(opts.data, opts.picker?.home ?? "");
    this.deliveries = new Deliveries(opts.work);
    this.organizer = new Organizer({
      work: opts.work,
      data: opts.data,
      deliveries: this.deliveries,
      bridge,
      mac: () => this.desktop,
      shelf: () => this.shelf,
      test: !!opts.fixture,
      profile: () => this.inspectSkills(""),
    });
    this.uploads = new Attachments(opts);
    this.materials = new Materials(opts.data, this.projects, opts.picker?.home ?? "");
    privateFolder(opts.work);
    privateFolder(opts.data);
    this.index = join(opts.data, "sessions.json");
    if (existsSync(this.index)) {
      const list = JSON.parse(readFileSync(this.index, "utf8"));
      requireThat(
        Array.isArray(list) &&
          list.every(
            (i) =>
              uuidRx.test(i.id) &&
              i.short === i.id.slice(0, 8) &&
              cleanName(i.alias) &&
              typeof i.last === "number",
          ),
        500,
        "invalid catalog",
      );
      this.shelf = list;
      if (opts.picker)
        for (const item of this.shelf) {
          try {
            const j = prepareJournal(join(opts.data, item.short), join(opts.work, item.short), item, false);
            if (j) {
              publishJournal(opts.picker, j);
              item.journal = true;
            }
          } catch {
            console.warn("Skipped an unavailable Pocket picker entry.");
          }
        }
    }
    if (opts.discoverMac && opts.mac && opts.picker) {
      this.desktop = new MacCatalog(bridge, {
        client: opts.mac,
        data: opts.data,
        agent: opts.picker.agent,
        ignore: () => opts.lab?.pid(),
        protect: (id) => this.inCommand.has(id) || this.uploads.protected(id) || !!this.transferActive?.(id),
        // Asked by the timer, and when a phone asks for the resource page or the list of windows. All of that
        // comes after `waits` is there.
        unseen: (session) => this.waits.holds(session),
        ...(opts.fixture
          ? {
              testArgs: [
                "--no-rules",
                "--no-skills",
                "--no-tools",
                "--tools",
                "write,ask",
                "--no-extensions",
                "--no-context-files",
                "--no-lsp",
                "--no-judge",
                "--no-spotlight",
                "--model",
                opts.model || "pocketlocal/echo-test",
              ],
            }
          : {}),
      });
    } else if (opts.mac) this.observer = attachShared(bridge, opts.mac, (pid) => pid === opts.lab?.pid());
    const { desktop } = this;
    this.waits = new Waits({
      data: opts.data,
      codex: opts.codex,
      ...(desktop
        ? { omp: { windows: () => desktop.shared(), linked: (id: string) => this.linked(id) } }
        : {}),
      changed: () => bridge.change(),
      fresh: (reply) => this.onFresh?.(reply),
      mac: opts.menu ?? HOST === "darwin",
    });
  }
  // What a paired device of this computer has done with results. In the list of who waits a session is
  // seen when its latest one is: an earlier one says nothing of what came after it.
  opened(result: string) {
    this.waits.read(this.sessionsOf([result]));
  }
  reviewed(change: Organize) {
    if (change.kind === "reviewTask" && change.read) this.opened(change.id);
    if (change.kind !== "caughtUp") return;
    const { tasks, asked, value } = change;
    if (value) this.waits.read(this.sessionsOf(tasks, asked), true);
    // Another result may have come since. The one that was cleared is taken back all the same.
    else this.waits.unclear(this.sessionsOf(tasks, asked, false));
  }
  shown(s: Session) {
    const id = this.guest(s)?.id;
    if (id) this.waits.saw(id);
  }
  // The OMP sessions of these results and questions, each with the time of the last of them.
  private sessionsOf(results: string[], asked: { room: string; at: number }[] = [], latest = true) {
    const { completed } = this.organizer.view(true),
      newest = new Map<string, number>(),
      sessions = new Map<string, number>();
    const add = (id: string | undefined, at: number) => {
      if (id) sessions.set(id, Math.max(at, sessions.get(id) ?? 0));
    };
    for (const { ref, at } of completed) newest.set(ref, Math.max(at, newest.get(ref) ?? 0));
    for (const { id, ref, at } of completed)
      if (results.includes(id) && ref.startsWith("m:") && (!latest || at === newest.get(ref)))
        add(this.desktop?.identity(ref.slice(2)), at);
    for (const { room, at } of asked) {
      const s = this.bridge.sessions.get(room);
      if (s?.askedAt === at) add(this.guest(s)?.id, at);
    }
    return sessions;
  }
  // What the link to an OMP window knows of it. Undefined when there is none, or not enough yet.
  private linked(id: string): Linked | undefined {
    const s = [...this.bridge.sessions.values()].find((s) => this.guest(s)?.id === id);
    if (!s?.told) return;
    const mark = this.organizer.view(true).marks[roomRef(s)];
    return {
      working: s.underway,
      question: s.openRequest,
      stopped: s.taskState.result === "stopped",
      // As spokenName() has it. But the first words of a prompt are no name here, nor is a folder.
      name: mark?.title || spokenTitle(s.called ?? ""),
    };
  }
  background() {
    this.uploads.clean((id) => !!this.bridge.sessions.get(id)?.live);
    this.materials.sweep();
    this.desktop?.background();
  }
  piece(p: Piece, by?: string) {
    const s = this.bridge.sessions.get(p.room);
    requireThat(s?.live && !this.stopping, 410, "closed");
    return this.uploads.piece(s, p, by);
  }
  uploading() {
    return this.materials.busy || [...this.bridge.sessions.keys()].some((id) => this.uploads.protected(id));
  }
  resumeUpload(room: string, ids: string[]) {
    const s = this.bridge.sessions.get(room);
    requireThat(s?.live && !this.stopping, 410, "closed");
    return this.uploads.resume(s, ids);
  }
  discard(room: string, ids: string[]) {
    return this.uploads.discard(room, ids);
  }
  attach(room: string, tx: string, action: "followUp", text: string, ids: string[], active: () => boolean) {
    const s = this.bridge.sessions.get(room);
    requireThat(s?.live && !this.stopping, 410, "closed");
    return this.uploads.submit(
      s,
      tx,
      action,
      text,
      ids,
      () => active() && !this.stopping && this.bridge.sessions.get(room) === s,
      (body, images) => this.post(room, tx, action, body, images, true),
    );
  }
  intakeSummary() {
    requireThat(this.nativeNew && !this.stopping, 409, "newMode");
    return this.materials.intakeSummary();
  }
  materialsRequest(m: MaterialRequest, device: string, active: () => boolean) {
    requireThat(this.nativeNew && !this.stopping, 409, "newMode");
    return this.materials.request(m, device, () => active() && this.nativeNew && !this.stopping);
  }
  async attachSaved(room: string, tx: string, text: string, selection: Selection, active: () => boolean) {
    const s = this.bridge.sessions.get(room);
    requireThat(
      s?.live &&
        !this.stopping &&
        this.nativeNew &&
        s.access === "control" &&
        s.info?.kind === "share" &&
        active(),
      409,
      "stale",
    );
    const saved = this.materials.select(selection);
    const valid = () =>
      active() &&
      !this.stopping &&
      this.nativeNew &&
      this.bridge.sessions.get(room) === s &&
      !!this.desktop?.matchesRoot(room, saved.project.root) &&
      saved.valid();
    requireThat(valid(), 409, "projectChanged");
    const result = await this.uploads.submit(
      s,
      tx,
      "followUp",
      text,
      selection.ids,
      valid,
      (body, images) => this.post(room, tx, "followUp", body, images, true),
      saved.parts,
    );
    // A failed bookkeeping write cannot turn an accepted send into a retry.
    if (result.status !== "unknown")
      try {
        saved.mark();
      } catch {}
    return result;
  }
  presence(room: string | string[], held: string[]) {
    this.desktop?.presence(room, held);
    if (typeof room === "string" && this.bridge.sessions.get(room)?.live) this.lastSelected = room;
  }
  preview(key: string, current: () => boolean) {
    requireThat(this.desktop, 409, "host");
    return this.desktop.preview(key, current);
  }
  park(key: string, token: string, current: () => boolean, automatic = false, endWork = false) {
    requireThat(this.desktop && !this.stopping, 409, "host");
    const live = () => !this.stopping && current();
    return this.desktop.park(key, token, live, automatic, undefined, endWork);
  }
  savedName(ref: string) {
    return ref.startsWith("m:") ? this.desktop?.nameOf(ref.slice(2)) : undefined;
  }
  // Undefined when this computer has no list of OMP windows.
  get asking() {
    return this.desktop?.asking;
  }
  protectedRoom(room: string) {
    return !this.desktop || this.stopping || this.desktop.protectedRoom(room);
  }
  async restoreGuest(
    key: string,
    expected: { pid: number; id: string; access: string },
    keepSelection = false,
  ) {
    requireThat(this.desktop, 409, "host");
    const room = await this.desktop.restoreGuest(key, expected);
    if (!keepSelection || !this.selected) this.lastSelected = room.id;
    return room;
  }
  // Also those whose OMP has just hung up, until it is clear what became of it.
  settling: () => Guest[] = () => [];
  attached() {
    const shown = this.bridge.sessions.get(this.selected)?.info?.macKey,
      open = this.desktop?.attached() ?? [];
    return [...open, ...this.settling().filter((g) => !open.some((o) => o.id === g.id))].sort(
      (a, b) => Number(b.key === shown) - Number(a.key === shown),
    );
  }
  links(id: string) {
    return !!this.desktop?.attached().some((g) => g.id === id);
  }
  guest(s: Session) {
    return this.desktop?.guest(s);
  }
  // Set by whoever looks for a session after its OMP has ended.
  onGone?: (guest: Guest, at: number) => void;
  onChange?: () => void;
  // Set by whoever rings the phones. Codex tells nothing of its runs, so a reply of it is told from the list.
  onFresh?: (reply: FreshReply) => void;
  waiting() {
    return !!this.desktop && this.bridge.pending() > 0;
  }
  watch(listener: () => void) {
    return this.bridge.watchHosts(listener);
  }
  async offered() {
    return (await this.desktop?.offered()) ?? [];
  }
  // Which sessions Pocket takes back as soon as OMP opens them again. Set by whoever looks for them.
  awaited: () => { ref: string; at: number; session: string }[] = () => [];
  // The session on the phone stays, unless there is none.
  async rejoin(host: Host) {
    requireThat(this.desktop && !this.stopping, 409, "host");
    const room = await this.desktop.rejoin(host);
    if (!this.selected) this.lastSelected = room.id;
  }
  sharing() {
    return this.observer?.status();
  }
  retryShare() {
    requireThat(this.observer && !this.stopping, 409, "host");
    this.observer.refresh();
    return this.observer.status();
  }
  // The list is up to seven seconds old. A session that has just been closed is not in it yet, and
  // neither is what it finished.
  relist() {
    this.desktop?.invalidate();
  }
  async macList() {
    if (!this.desktop) return;
    try {
      return await this.desktop.list();
    } catch {
      return [];
    }
  }
  private profile() {
    requireThat(this.opts.mac && !this.stopping, 503, "profileUnavailable");
    return this.skillSummary.get({ ...this.opts.mac, cwd: this.opts.work });
  }
  forgetAuthorization() {
    this.access.reset();
    this.check = new Check(this.access);
  }
  private canInspect() {
    return (
      !!this.desktop ||
      [...this.bridge.sessions.values()].some(
        (s) => s.live && s.info?.kind === "share" && s.access === "control" && !s.lab,
      )
    );
  }
  // A sync takes the answer that is there. A new one reaches the phones when it has come.
  renewLibrary() {
    if (this.canInspect() && this.access.installed) this.access.renew();
  }
  library(controller: boolean, device?: string) {
    const view = this.access.library(this.organizer.view(controller), controller && this.canInspect());
    if (controller) Object.assign(view, this.waits.forDevices());
    if (controller && device) {
      const refs: NonNullable<typeof view.reviewScopes> = {};
      for (const s of this.bridge.sessions.values()) {
        if (!s.live || s.ended || s.lab || s.access !== "control") continue;
        refs[s.id] = { id: this.organizer.reviewScope(s, device), ready: this.reviews.ready(s, device) };
      }
      view.reviewScopes = refs;
    }
    return view;
  }
  async verifyText(text: unknown) {
    if (protectedInput(text)) requireThat(await this.access.allowed(true), 403, "unknownSkill");
  }
  private async inspectSkills(filter: string) {
    requireThat(this.opts.mac && !this.stopping, 503, "profileUnavailable");
    requireThat(typeof filter === "string" && filter.length <= 80 && !/[\r\n]/.test(filter), 400, "args");
    // Discover the default user profile outside the service configuration folder.
    return this.access.directory(await this.profile(), true);
  }
  async macSkills(filter: string) {
    return summarize(await this.inspectSkills(filter), filter);
  }
  resources(keep: ReadonlySet<string>, speech?: Parameters<typeof scanResources>[5]) {
    requireThat(!this.stopping, 410, "closed");
    return scanResources(
      this.bridge.sessions.values(),
      this.desktop?.samples() ?? [],
      this.desktop?.minutes,
      keep,
      Date.now(),
      speech,
    );
  }
  releaseIdle(targets: ParkTarget[], keep: ReadonlySet<string>, current: () => boolean) {
    requireThat(this.desktop && !this.stopping && current(), 409, "stale");
    return this.desktop.release(targets, keep, () => !this.stopping && current());
  }
  setIdleMinutes(value: unknown) {
    requireThat(this.desktop && !this.stopping, 409, "host");
    this.desktop.setMinutes(value);
    return { minutes: this.desktop.minutes };
  }
  usage() {
    return this.desktop?.usage() ?? [];
  }
  async sessionUsage(s: Session): Promise<SessionUsage> {
    requireThat(!this.stopping && this.bridge.sessions.get(s.id) === s, 410, "closed");
    const current = s.sessionUsage();
    if (s.info?.kind !== "workspace") return current;
    const rpc = this.workers.get(s.info.short);
    if (!rpc || rpc.session !== s) return current;
    const stats = await rpc.sessionUsage();
    requireThat(
      !this.stopping &&
        s.live &&
        this.bridge.sessions.get(s.id) === s &&
        this.workers.get(s.info.short) === rpc,
      410,
      "closed",
    );
    return { ...stats, window: stats.window ?? current.window };
  }
  private createdProjects = new Map<string, { name: string; id: string }>();
  createProject(name: string, tx: string, active: () => boolean) {
    requireThat(this.nativeNew && !!this.opts.picker && !this.stopping, 409, "newMode");
    requireThat(active(), 409, "stale");
    requireThat(typeof tx === "string" && uuidRx.test(tx) && typeof name === "string", 400, "format");
    const previous = this.createdProjects.get(tx);
    if (previous) {
      requireThat(previous.name === name, 409, "conflict");
      this.projects.lookup(previous.id);
      return { id: previous.id };
    }
    const p = this.projects.createEmpty(this.opts.work, name);
    this.createdProjects.set(tx, { name, id: p.id });
    if (this.createdProjects.size > 96)
      this.createdProjects.delete(this.createdProjects.keys().next().value!);
    this.bridge.change();
    return { id: p.id };
  }
  projectHeadings(id: string) {
    requireThat(this.desktop && this.nativeNew && !this.stopping, 409, "newMode");
    const project = this.projects.lookup(id);
    const desktop = this.desktop;
    // Only headings for this registered root. Do not load other project
    // folders, archived documents, or any question answers.
    const keys = new Set(desktop.projectKeys(new Set([project.root])).get(project.root));
    const hints = this.organizer.inbox(
      (s) => !!s.info?.macKey && keys.has(s.info.macKey) && desktop.matchesRoot(s.id, project.root),
    );
    requireThat(this.projects.current(project), 409, "projectChanged");
    return hints;
  }
  async projectHub(): Promise<HubIndex> {
    requireThat(this.desktop && this.nativeNew && !this.stopping, 409, "newMode");
    // Share any in-flight rescan with sync after a close or a launch.
    await this.desktop.list();
    requireThat(this.nativeNew && !this.stopping, 409, "newMode");
    const projects = this.projects.load();
    const available = projects.filter((p) => this.projects.available(p));
    const membership = this.desktop.projectKeys(new Set(available.map((p) => p.root)));
    let totals: Map<string, MaterialTotals> | undefined;
    try {
      totals = this.materials.totals(available);
    } catch {
      /* Keep the session index usable if the shelf is unavailable. */
    }
    const valid = new Set(available.map((p) => p.id));
    return {
      projects: projects.map(({ id, name, root }) => ({
        id,
        name,
        available: valid.has(id),
        keys: valid.has(id) ? (membership.get(root) ?? []) : [],
        materials: valid.has(id) ? totals?.get(id) : undefined,
      })),
    };
  }
  projectCards() {
    if (!this.nativeNew || !this.desktop) return [];
    const cards = this.projects.cards((root) => this.desktop!.keysFor(root));
    return this.access.shown
      ? cards
      : cards.map((p) => ({ ...p, skills: p.skills.filter((name) => !protectedName(name)) }));
  }
  get nativeNew() {
    return !!this.desktop && this.opts.nativeNew?.() === true;
  }
  get relay() {
    return this.bridge.relay;
  }
  get proof() {
    return this.lab?.live ? (this.opts.lab?.proof() ?? null) : null;
  }
  get discoveryAllowed() {
    return !!this.desktop;
  }
  get selected() {
    // Managed windows can exit independently of the last phone command.
    // Never advertise a closed guest as the current session on reconnect.
    return this.bridge.sessions.get(this.lastSelected)?.live ? this.lastSelected : "";
  }
  archive(): Archive[] {
    return [...this.shelf]
      .sort((a, b) => b.last - a.last)
      .map(({ short, alias, last }) => ({ short, alias, last, active: this.workers.has(short) }));
  }
  private persist() {
    const tmp = this.index + "." + randomUUID();
    try {
      writeFileSync(tmp, JSON.stringify(this.shelf), { mode: 0o600, flag: "wx" });
      renameSync(tmp, this.index);
    } finally {
      try {
        unlinkSync(tmp);
      } catch {}
    }
  }
  private validShort(id: string) {
    return /^[a-f0-9]{8}$/.test(id);
  }
  private existing(id: string) {
    if (!id) return;
    return [...this.bridge.sessions.values()].find((x) => x.live && (x.id === id || x.info?.short === id));
  }
  private async launch(restore: string, alias: string, active: () => boolean): Promise<Session> {
    requireThat(!this.starting && !this.stopping, 409, "starting");
    requireThat(this.workers.size < 6, 409, "max");
    const id = randomUUID();
    const item: Item | undefined = restore
      ? this.shelf.find((x) => x.short === restore)
      : { id, short: id.slice(0, 8), last: Date.now(), alias: alias || "Pocket " + id.slice(0, 4) };
    requireThat(item && this.validShort(item.short) && cleanName(item.alias), 400, "name");
    const key = item.short,
      existing = this.workers.get(key);
    if (existing) return existing.session;
    const directory = join(this.opts.work, key),
      store = join(this.opts.data, key);
    if (!restore) requireThat(!existsSync(directory) && !existsSync(store), 409, "conflict");
    else requireThat(existsSync(directory) && existsSync(store), 410, "missing");
    this.starting = true;
    let r: RPC | undefined;
    try {
      if (restore && this.opts.picker) await checkLease(item.id, this.opts.fixture);
      const journal = this.opts.picker
        ? prepareJournal(store, directory, item, !restore || !item.journal)
        : undefined;
      if (this.opts.picker) requireThat(journal, 410, "missing");
      r = await RPC.start({
        directory,
        store,
        sessionId: item.id,
        alias: item.alias,
        short: key,
        fixture: this.opts.fixture,
        model: this.opts.model,
        effort: this.opts.effort,
        onChange: this.bridge.change,
        onClose: () => {
          if (r && this.workers.get(key) === r) {
            this.workers.delete(key);
            this.bridge.sessions.delete(r.session.id);
            this.bridge.change();
          }
        },
      });
      requireThat(!this.stopping && active() && r.session.live, 410, "closed");
      if (!restore) await r.native("rename", item.alias);
      if (restore && r.savedTitle && cleanName(r.savedTitle)) {
        item.alias = r.savedTitle;
        r.session.alias = item.alias;
      }
      if (this.opts.picker && journal) {
        publishJournal(this.opts.picker, journal);
        item.journal = true;
      }
      if (!restore) this.shelf.push(item);
      item.last = Date.now();
      this.persist();
      requireThat(!this.stopping && active() && r.session.live, 410, "closed");
      this.workers.set(key, r);
      this.bridge.sessions.set(r.session.id, r.session);
      this.bridge.change();
      return r.session;
    } catch (e) {
      if (r) {
        r.session.close();
        await r.finish();
      }
      throw e;
    } finally {
      this.starting = false;
    }
  }
  private focus(s: Session) {
    this.lastSelected = s.id;
    const item = this.shelf.find((i) => i.short === s.info?.short);
    if (item) {
      item.last = Date.now();
      this.persist();
    }
    return { select: s.id, status: "ok", kind: s.info?.kind };
  }
  editQueue(room: string, revision: number, edit: import("./turns.ts").QueueEdit) {
    const s = this.bridge.sessions.get(room);
    requireThat(s?.live && !this.stopping, 410, "closed");
    requireThat(!this.inCommand.has(room), 409, "busy");
    if (edit.kind === "replace" && protectedInput(edit.text))
      requireThat(this.access.current, 403, "unknownSkill");
    if (edit.kind === "replace" && s.info?.kind === "workspace") this.validateInput(edit.text);
    return s.changeQueue(revision, edit);
  }
  private validateInput(text: string) {
    requireThat(typeof text === "string", 400, "format");
    requireThat(!/^[\s]*[!$\/／^]/u.test(text) && !/(?:^|\s)@(?:[./~\\]|file:)/.test(text), 400, "input");
  }
  review(
    room: string,
    tx: string,
    text: string,
    review: unknown,
    watcher?: { device: string; link: string },
  ) {
    const s = this.bridge.sessions.get(room);
    requireThat(s?.live && !s.ended, 410, "closed");
    requireThat(s.access === "control" && !s.lab, 403, "view");
    requireThat(
      Array.isArray(review) &&
        review.length >= 1 &&
        review.length <= 32 &&
        new Set(review).size === review.length &&
        review.every((k) => typeof k === "string" && /^[a-f0-9]{64}$/.test(k)),
      400,
      "format",
    );
    requireThat(!/^\s*[/／!$^]/.test(text), 400, "command");
    if (watcher) requireThat(uuidRx.test(watcher.link) && watcher.link !== tx, 400, "format");
    let sources: ReturnType<Deliveries["observe"]> | undefined;
    if (s.receiptFor(tx) === "unknown") {
      requireThat(s.releasable, 409, "busy");
      // A working directory never comes from a phone. A stat-based identity
      // binds each original to this room and detects replacement or removal.
      sources = this.deliveries.observe(s);
      const live = new Set(sources.map((f) => f.key));
      requireThat(
        review.every((k) => live.has(k)),
        409,
        "reviewChanged",
      );
    }
    const response = this.post(room, tx, "followUp", text, undefined, true);
    if (sources && watcher && !response.duplicate) this.reviews.track(s, tx, watcher, review, sources);
    return response;
  }
  assignable(s: Session) {
    return (
      !this.stopping &&
      this.bridge.sessions.get(s.id) === s &&
      s.releasable &&
      !this.inCommand.has(s.id) &&
      !this.uploads.protected(s.id) &&
      s.access === "control" &&
      !!s.info &&
      !s.lab
    );
  }
  validateAssignment(s: Session, text: string) {
    requireThat(this.assignable(s), 409, "busy");
    this.validateInput(text);
    // Private tools are authorized per prompt. Always route those through
    // the ordinary, individually reviewed terminal rather than a batch.
    requireThat(!protectedInput(text), 403, "singleOnly");
    s.checkDispatch(text);
  }
  dispatchAssignment(s: Session, id: string, text: string) {
    const previous = this.lastSelected;
    try {
      return this.post(s.id, id, "followUp", text);
    } finally {
      this.lastSelected = previous;
    }
  }
  post(
    room: string,
    tx: string,
    action: "followUp" | "steer" | "stop",
    text: string,
    images?: ImageContent[],
    metadataOnly = false,
  ) {
    const s = this.bridge.sessions.get(room);
    requireThat(s?.live, 410, "closed");
    requireThat(action === "stop" || !this.inCommand.has(room), 409, "busy");
    if (action !== "stop" && protectedInput(text))
      requireThat(this.access.current && s.info?.kind === "share" && !s.lab, 403, "unknownSkill");
    if (s.info?.kind === "workspace" && action !== "stop") this.validateInput(text);
    this.lastSelected = s.id;
    const sent = s.send(tx, action, text, images, metadataOnly);
    const item = this.shelf.find((i) => i.short === s.info?.short);
    if (item && !sent.duplicate) {
      item.last = Date.now();
      this.persist();
    }
    return sent;
  }
  command(
    room: string,
    tx: string,
    line: string,
    active: () => boolean = () => true,
    confirmed?: false | string,
    requestedNative?: boolean,
    projectId?: string,
  ): Promise<CmdReply> {
    requireThat(
      typeof tx === "string" &&
        uuidRx.test(tx) &&
        typeof line === "string" &&
        line.length <= 2000 &&
        typeof room === "string" &&
        room.length <= 48,
      400,
      "format",
    );
    const hash = createHash("sha256")
      .update(JSON.stringify([room, line, requestedNative, projectId]))
      .digest("hex");
    const old = this.cache.get(tx);
    if (old) {
      requireThat(old.hash === hash, 409, "conflict");
      // A cached directory or usage read cannot stand in for a fresh permission check.
      if (
        /^[/／]usage(?:\s|$)/i.test(line.trim()) ||
        (this.bridge.sessions.get(room)?.info?.kind === "share" &&
          /^[/／](?:skills|tools)(?:\s|$)/i.test(line.trim()))
      )
        return this.execute(room, tx, line, active, confirmed, requestedNative, projectId);
      return old.work;
    }
    requireThat(this.cache.size < 4096, 429, "budget");
    const work = this.execute(room, tx, line, active, confirmed, requestedNative, projectId);
    this.cache.set(tx, { hash, work });
    return work;
  }
  clearDevice() {
    // Only cached request outcomes belong to a device. Never abort a running task when the phone sleeps.
    this.forgetAuthorization();
    this.cache.clear();
    this.createdProjects.clear();
    this.uploads.clear();
    this.materials.clear();
    this.desktop?.resetPresence();
  }
  desktopInput(room: string, text: string) {
    const s = this.existing(room);
    requireThat(s && s.info?.kind === "workspace", 403, "host");
    const rpc = this.workers.get(s.info.short);
    requireThat(rpc && !this.inCommand.has(s.id), 409, "busy");
    requireThat(!/[\x00-\x08\x0b-\x1f\x7f]/.test(text), 400, "input");
    rpc.sendMac(text);
  }
  // Would this command take the session away?
  ends(line: unknown) {
    return typeof line === "string" && ["close", "handoff"].includes(parseLine(line)?.name ?? "");
  }
  private async execute(
    room: string,
    tx: string,
    line: string,
    active: () => boolean,
    confirmed?: false | string,
    requestedNative?: boolean,
    projectId?: string,
  ): Promise<CmdReply> {
    requireThat(active() && !this.stopping, 410, "closed");
    const cmd = parseLine(line);
    requireThat(
      cmd?.spec && cmd.spec.group !== "screen" && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(line),
      400,
      "command",
    );
    const { name, args } = cmd;
    if (projectId !== undefined)
      requireThat(name === "new" && requestedNative === true && this.nativeNew, 409, "newMode");
    if (name === "mac") {
      requireThat(this.desktop, 409, "host");
      if (!args) {
        await this.desktop.list(true);
        this.bridge.change();
        return { status: "index" };
      }
      return this.focus(await this.desktop.connect(args.toLowerCase(), active, confirmed));
    }
    if (name === "new" || name === "isolated") {
      requireThat(!args || cleanName(args), 400, "name");
      const native = name === "new" && this.nativeNew;
      // Older clients describe /new as isolated. Never silently give one
      // native tools after the Mac owner changes the creation preference.
      requireThat(requestedNative === undefined || requestedNative === native, 409, "newMode");
      if (!native) return this.focus(await this.launch("", args, active));
      requireThat(!this.starting && this.desktop && this.opts.picker, 409, "starting");
      this.starting = true;
      try {
        const p = projectId !== undefined ? this.projects.lookup(projectId) : undefined;
        const allowed = () => active() && this.nativeNew && (!p || this.projects.current(p));
        const s = await this.desktop.create(this.opts.picker, this.opts.work, args, allowed, p);
        return this.focus(s);
      } finally {
        this.starting = false;
      }
    }
    if (name === "lab") {
      requireThat(!args && this.opts.lab && !this.starting, 409, "starting");
      this.starting = true;
      try {
        const s = this.lab?.live ? this.lab : await this.opts.lab.start(this.bridge);
        if (!active() || this.stopping) {
          s.close();
          throw new Fault(410, "closed");
        }
        this.lab = s;
        return this.focus(s);
      } finally {
        this.starting = false;
      }
    }
    if (name === "resume") {
      const live = this.existing(args);
      if (live) return this.focus(live);
      if (this.desktop && !this.shelf.some((i) => i.short === args)) {
        return this.focus(await this.desktop.connect(args.toLowerCase(), active, confirmed));
      }
      requireThat(this.validShort(args) && this.shelf.some((x) => x.short === args), 400, "session");
      return this.focus(await this.launch(args, "", active));
    }
    const s = this.bridge.sessions.get(room);
    requireThat(s && s.live, 410, "closed");
    const info = s.info!;
    this.lastSelected = room;
    // The terminal client can also issue /usage. Keep this read private to
    // the caller: never append account or session totals to shared history.
    if (name === "usage") {
      requireThat(!args || args.toLowerCase() === "show", 400, "args");
      requireThat(s.access === "control" && !s.lab, 403, "view");
      const stats = await this.sessionUsage(s);
      requireThat(active() && s.live && this.bridge.sessions.get(room) === s, 410, "closed");
      if (stats.source === "unavailable") return { status: "ok", text: "会话未报告用量。" };
      return {
        status: "ok",
        text: [
          stats.source === "workspace"
            ? "工作区统计 · token"
            : stats.source === "attached"
              ? "接入后统计 · token"
              : "可见记录统计 · token",
          "输入    " + (stats.input ?? "—"),
          "输出    " + (stats.output ?? "—"),
          "缓存读  " + (stats.cacheRead ?? "—"),
          "缓存写  " + (stats.cacheWrite ?? "—"),
          "工具    " + (stats.tools ?? "—"),
        ].join("\n"),
      };
    }
    if (
      name === "skills" ||
      (name === "tools" && info.kind === "share" && !args && s.access === "control" && this.opts.mac)
    ) {
      if (info.kind !== "share" || s.lab || !this.opts.mac)
        return {
          status: "ok",
          text: this.desktop
            ? "此会话未加载 " + hostLabel() + " 技能和 MCP。请用 /mac 接入原生 OMP 后再试。"
            : "此会话未加载主机工具。请用 /attach 查看主动分享方式。",
        };
      requireThat(s.access === "control", 403, "view");
      const directory = await this.inspectSkills(args);
      const text = summarize(directory, args, name === "tools");
      requireThat(
        active() && s.live && s.access === "control" && this.bridge.sessions.get(room) === s,
        410,
        "closed",
      );
      // Preserve text for older clients. The structured response belongs only
      // to an unfiltered, explicit read from a writable Mac session.
      if (name !== "skills" || args) return { status: "ok", text };
      if (this.nativeNew && info.macKey) {
        try {
          const project = this.projects.load().find((p) => this.desktop?.matchesRoot(s.id, p.root));
          if (project && this.projects.available(project)) {
            const projectSkills = project.skills.filter((n) => directory.skills.includes(n));
            if (projectSkills.length)
              return { status: "ok", text, directory: { ...directory, projectSkills } };
          }
        } catch {
          /* A missing or invalid optional registry must not break /skills. */
        }
      }
      return { status: "ok", text, directory };
    }
    if (name === "stop" || name === "queue" || name === "steer" || name === "proof" || name === "slow") {
      if (name === "proof" || name === "slow") requireThat(s.lab, 400, "lab");
      const msg = name === "proof" ? testWrite : name === "slow" ? testSlow : args;
      return this.post(room, tx, name === "stop" ? "stop" : name === "steer" ? "steer" : "followUp", msg);
    }
    if (name === "cancel") {
      const by = s.journal?.by(tx),
        own = (id: string) => !by || by === thisHost || s.journal?.by(id) === by;
      requireThat(s.access === "control" && !args && s.cancelQueued(own), 409, "nothing");
      return { status: "cancelled" };
    }
    requireThat(!this.inCommand.has(room), 409, "busy");
    if (name === "close" || name === "handoff") {
      requireThat(!args, 400, "args");
      requireThat(!s.busy && !this.uploads.protected(s.id), 409, "busy");
      const r = this.workers.get(info.short);
      if (name === "handoff") {
        const item = this.shelf.find((a) => a.short === info.short);
        requireThat(
          this.opts.picker && item && r && s.access === "control" && info.kind === "workspace",
          409,
          "host",
        );
        const j = prepareJournal(
          join(this.opts.data, item.short),
          join(this.opts.work, item.short),
          item,
          false,
        );
        requireThat(j, 409, "missing");
        publishJournal(this.opts.picker, j);
        s.close();
        await r.finish();
        await checkLease(item.id, this.opts.fixture);
        this.lastSelected = "";
        return { status: "handoff", select: "", text: "/resume " + item.short };
      }
      s.close();
      if (info.macKey) this.desktop?.invalidate();
      if (r) await r.finish();
      if (s.lab) await (this.opts.lab?.reset ?? this.opts.lab?.end)?.();
      this.lastSelected = "";
      return { status: "closed", select: "" };
    }
    requireThat(
      [
        "session",
        "model",
        "context",
        "tools",
        "effort",
        "rename",
        "compact",
        "fresh",
        "clear",
        "ls",
        "read",
      ].includes(name),
      400,
      "command",
    );
    if (args && !["rename", "compact", "model", "effort", "ls", "read"].includes(name))
      requireThat(name === "session" && args === "info", 400, "args");
    if (name === "rename") {
      requireThat(s.access === "control" && cleanName(args), 400, "name");
      requireThat(![...this.bridge.sessions.values()].some((v) => v !== s && v.alias === args), 409, "alias");
    }
    this.inCommand.add(room);
    try {
      let output = "";
      const rpc = this.workers.get(info.short);
      if (info.kind === "workspace" && rpc) {
        if (name === "ls" || name === "read") {
          requireThat(name === "ls" || !!args, 400, "args");
          const worker = new Workspace(join(this.opts.work, info.short));
          const result = await worker.run(name, { path: args || "." });
          if (result.isError) throw new Fault(400, "path");
          output = result.text || "(empty)";
        } else {
          output = await rpc.native(name, name === "session" ? "" : args);
          if (name === "rename") {
            const item = this.shelf.find((i) => i.short === info.short);
            if (item) {
              item.alias = args;
              this.persist();
            }
          }
        }
      } else {
        const v = s.snapshot();
        switch (name) {
          case "rename":
            // A managed window can now close before the phone returns. Keep its
            // explicit Pocket name on the same identity as the saved results.
            if (info.kind === "share" && info.windowId && info.macKey)
              await this.organizer.edit({ kind: "title", ref: roomRef(s), title: args }, active);
            s.alias = args;
            output = "已更新本机别名 · " + args;
            break;
          case "session":
            output = [
              s.alias + " · " + info.short,
              (info.kind === "lab"
                ? "隔离测试"
                : hostLabel() + (s.access === "view" ? " 只读分享" : " 主动分享")) +
                " · " +
                (v.working ? "运行中" : "空闲"),
              "model  " + (info.model || "未知"),
              "effort " + (info.effort || "—"),
            ].join("\n");
            break;
          case "model":
          case "effort":
            requireThat(!args, 403, "host");
            output = (name === "model" ? info.model : info.effort) || "主机未报告";
            break;
          case "context":
            output =
              "context  " +
              (info.tokens ?? "—") +
              " / " +
              (info.window ?? "—") +
              " tokens\n可见记录 " +
              v.rows.length;
            break;
          case "tools":
            output = s.lab
              ? "* write · 临时文件"
              : "工具由原 " +
                hostLabel() +
                " 会话管理。" +
                (info.executing ? " 正在运行 " + info.executing : "");
            break;
          default:
            throw new Fault(403, "host");
        }
      }
      requireThat(active() && s.live && this.bridge.sessions.get(s.id) === s, 410, "closed");
      s.append("command", line, tx);
      s.append("output", output);
      return { status: "ok", ...(name === "model" && !args && rpc ? { options: rpc.modelList } : {}) };
    } finally {
      this.inCommand.delete(room);
    }
  }
  get canStop() {
    return (
      !this.starting &&
      !this.stopping &&
      !this.inCommand.size &&
      !this.desktop?.changingWindows &&
      !this.uploading() &&
      [...this.bridge.sessions.values()].every((s) => s.ended || s.releasable)
    );
  }
  async shutdown() {
    this.stopping = true;
    this.waits.stop();
    this.organizer.close();
    this.uploads.clear();
    this.materials.clear();
    this.observer?.stop();
    this.desktop?.shutdown();
    const all = [...this.workers.values()];
    this.bridge.revoke();
    await Promise.all([...all.map((r) => r.finish()), this.opts.lab?.end()]);
  }
}
