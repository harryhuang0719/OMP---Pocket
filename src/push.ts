import { generateVAPIDKeys, generateRequestDetails, type PushSubscription } from "web-push";
import { randomUUID } from "node:crypto";
import { readFileSync, existsSync, lstatSync, renameSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { requireThat } from "./session.ts";
import type { Activity } from "./activity.ts";
import type { Devices } from "./devices.ts";
import { sealed, type Say } from "./brief.ts";

type ReviewNotice = { device: string; link: string };
type Mode = "all" | "important";
// `detail` is this device owner's own choice. Until it is made the alert carries only a status.
type Listener = { sub: PushSubscription; mode: Mode; detail?: boolean; failed?: boolean; lost?: boolean };
type Words = () => Say;
type Transport = (endpoint: string, init: RequestInit) => Promise<Response>;
type Foreground = (id: string) => boolean;
const lasting = ["waiting", "finished", "failed", "stopped", "review"] as const;
// The latest state of one session for one device. It leaves the list once the
// owner has seen it in the app, a newer state replaces it, or a day has passed.
type Reminder = {
  device: string;
  room: string;
  kind: (typeof lasting)[number];
  at: number;
  start: number;
  target?: string;
  // The reply waits for an answer. A state like the kind, so it is stored and every device gets it.
  asks?: boolean;
  // It only adds to a result that was reported before.
  adds?: boolean;
  // Stopped because OMP was closed. Stored like the kind.
  cut?: boolean;
  // Taken when it happened and kept in memory only. Asked again at a retry, the
  // session would describe its next turn.
  say?: Say;
  until: number;
  // The sync revision that first carried this state to the page.
  mark: number;
  // An open page gets the first chance to show it.
  held?: boolean;
  sent?: boolean;
  // When a restart brought back a question. It may have been answered since.
  doubt?: number;
  // Attempts without an answer, and attempts that were refused.
  tries: [number, number];
  next: number;
};
// The main result of a request, as this device was told. Kept apart from the list above:
// an addition may come long after that alert went out.
type Result = { at: number; mark: number; asks: boolean; target?: string; seen?: boolean };
// Long enough for a night or a flight. After that the app itself tells the story.
const keep = 24 * 3600_000;
// Less than this on the screen may have been missed: a short answer, the lock
// button, and the turn fails in between.
const glance = 3000;
// A page in use is back at the latest after one quiet poll of 8.5 s. A locked
// phone never is.
export const holdFor = 12_000;
// No answer: this Mac is offline or just woke up.
const offline = [5, 15, 30, 60];
// The push service said "not now". Apple asks for 15 minutes between attempts.
const refused = [60, 900, 1800, 3600];
// Apple accepts a new signed token once an hour at most. web-push signs for 12 hours.
const tokenLife = 6 * 3600_000;

// Undefined: the same message can never be accepted.
export function retryIn(tries: number, age: number, now: number, status?: number, after?: string | null) {
  const quick = (offline[tries] ?? 60) * 1000;
  if (status === undefined) return age < 3600_000 ? quick : 300_000;
  // A refused token may predate a clock correction. The next attempt signs a new one.
  if (!tries && (status === 401 || status === 403)) return quick;
  if (status !== 408 && status !== 429 && status < 500) return;
  const asked = after ? (/^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - now) : NaN;
  return asked >= 0 ? Math.min(Math.max(asked, quick), 3600_000) : (refused[tries] ?? 3600) * 1000;
}

// A browser subscription is data, never a request to an arbitrary URL.
export function subscription(value: unknown): PushSubscription {
  const v = value as PushSubscription;
  requireThat(
    v &&
      typeof v.endpoint === "string" &&
      v.endpoint.length < 3000 &&
      /^https:\/\/(?:web\.push\.apple\.com\/|fcm\.googleapis\.com\/(?:fcm\/send\/|wp\/)|updates\.push\.services\.mozilla\.com\/wpush\/v[12]\/)[A-Za-z0-9_./:=+%-]+$/.test(
        v.endpoint,
      ),
    400,
    "pushService",
  );
  const { auth, p256dh } = v.keys ?? {};
  requireThat(
    typeof auth === "string" &&
      typeof p256dh === "string" &&
      /^[\w-]{22}$/.test(auth) &&
      /^B[\w-]{86}$/.test(p256dh),
    400,
    "pushService",
  );
  return { endpoint: v.endpoint, keys: { auth, p256dh } };
}

type Answer = { status?: number; after?: string | null; stale?: boolean };
const taken = (a: Answer) => !!a.status && a.status < 300;

export class PushRegistry {
  private listeners = new Map<string, Listener>();
  private reminders = new Map<string, Reminder>();
  private results = new Map<string, Result>();
  private key: ReturnType<typeof generateVAPIDKeys>;
  private file: string;
  private lastTest = new Map<string, number>();
  private requests = new Map<string, AbortController>();
  private tokens = new Map<string, { value: string; until: number }>();
  // Whether any OMP window on this Mac waits for an answer right now.
  asks?: () => boolean | undefined;
  // Whether the question at the end of a reply still waits. Undefined: nobody here knows that session.
  stands?: (room: string) => boolean | undefined;
  // No push service took a progress alert.
  missed?: (room: string, at: number) => void;
  constructor(
    private devices: Devices,
    private host: string,
    private transport: Transport = fetch,
    private clock: () => number = Date.now,
  ) {
    this.file = join(devices.folder, "notifications.secret");
    if (existsSync(this.file)) {
      const stat = lstatSync(this.file);
      requireThat(
        stat.isFile() &&
          stat.nlink === 1 &&
          stat.size <= 32000 &&
          stat.uid === process.getuid?.() &&
          !(stat.mode & 0o077),
        500,
        "pushFile",
      );
      const state = JSON.parse(readFileSync(this.file, "utf8"));
      this.key = state.key;
      if (state.host === host)
        for (const item of state.list) {
          if (devices.trusted(item.id) && ["all", "important"].includes(item.mode))
            this.listeners.set(item.id, {
              sub: subscription(item.sub),
              mode: item.mode,
              ...(typeof item.detail === "boolean" ? { detail: item.detail } : {}),
              lost: item.lost === true,
            });
        }
      this.reload(state.reminders);
    } else this.key = generateVAPIDKeys();
  }
  // A damaged entry costs one reminder, never the start of the service.
  private reload(list: unknown) {
    const now = this.clock(),
      uuid = /^[a-f0-9-]{36}$/;
    for (const r of Array.isArray(list) ? list.slice(0, 32) : [])
      if (
        this.listeners.has(r?.device) &&
        uuid.test(r.room) &&
        lasting.includes(r.kind) &&
        [r.at, r.start, r.until].every(Number.isSafeInteger) &&
        r.until > now
      )
        this.reminders.set(r.device + ":" + r.room, {
          device: r.device,
          room: r.room,
          kind: r.kind,
          at: r.at,
          start: r.start,
          target: uuid.test(r.target) ? r.target : undefined,
          asks: (r.kind === "finished" && r.asks === true) || undefined,
          cut: (r.kind === "stopped" && r.cut === true) || undefined,
          until: Math.min(r.until, now + keep),
          // Revisions start over with the service: any page that opens now is newer.
          mark: 0,
          tries: [0, 0],
          next: now + holdFor,
          ...(r.kind === "waiting" ? { doubt: now } : {}),
        });
  }
  private save() {
    const tmp = this.file + "." + randomUUID();
    const list = [...this.listeners].map(([id, { sub, mode, detail, lost }]) => ({
      id,
      sub,
      mode,
      detail,
      lost,
    }));
    // Only what still has to go out, and never a title, a question or a reply.
    const reminders = [...this.reminders.values()]
      .filter((r) => !r.sent)
      .map(({ device, room, kind, at, start, target, asks, cut, until }) => ({
        device,
        room,
        kind,
        at,
        start,
        target,
        asks,
        cut,
        until,
      }));
    try {
      writeFileSync(tmp, JSON.stringify({ key: this.key, host: this.host, list, reminders }), {
        mode: 0o600,
        flag: "wx",
      });
      renameSync(tmp, this.file);
    } finally {
      if (existsSync(tmp)) unlinkSync(tmp);
    }
  }
  // A full disk costs the retry after a restart, not the delivery itself.
  private note() {
    try {
      this.save();
    } catch {}
  }
  config(id: string) {
    const link = this.listeners.get(id);
    return {
      key: this.key.publicKey,
      mode: link && !link.lost ? link.mode : ("off" as const),
      failed: link?.failed ?? false,
      detail: link?.detail ?? null,
      // The push service dropped this device. The page renews it or asks the owner.
      ...(link?.lost ? { lost: link.mode } : {}),
    };
  }
  configure(id: string, mode: string, sub: unknown) {
    requireThat(this.devices.trusted(id) && ["all", "important", "off"].includes(mode), 403, "pushService");
    const old = this.listeners.get(id);
    if (mode === "off") this.listeners.delete(id);
    else {
      const clean = subscription(sub);
      for (const [device, listener] of this.listeners)
        requireThat(device === id || listener.sub.endpoint !== clean.endpoint, 409, "pushService");
      this.listeners.set(id, { mode: mode as Mode, sub: clean, detail: old?.detail });
    }
    for (const [k, c] of this.requests) if (k.startsWith(id + ":")) c.abort();
    try {
      this.save();
    } catch (e) {
      if (old) this.listeners.set(id, old);
      else this.listeners.delete(id);
      throw e;
    }
    if (mode === "off") this.forget(id);
    return this.config(id);
  }
  reveal(id: string, detail: unknown) {
    const old = this.listeners.get(id);
    requireThat(old && this.devices.trusted(id) && typeof detail === "boolean", 409, "pushService");
    this.listeners.set(id, { ...old, detail });
    try {
      this.save();
    } catch (e) {
      this.listeners.set(id, old);
      throw e;
    }
    return this.config(id);
  }
  prune() {
    let dirty = false;
    for (const [id] of this.listeners) {
      if (!this.devices.trusted(id)) {
        this.listeners.delete(id);
        for (const [k, c] of this.requests) if (k.startsWith(id + ":")) c.abort();
        this.lastTest.delete(id);
        this.forget(id);
        dirty = true;
      }
    }
    for (const [key, r] of this.results) if (this.clock() - r.at > keep) this.results.delete(key);
    if (dirty) this.note();
  }
  private drop(key: string) {
    this.requests.get(key)?.abort();
    this.requests.delete(key);
    return this.reminders.delete(key);
  }
  private forget(id: string) {
    for (const [key, r] of this.reminders) if (r.device === id) this.drop(key);
    for (const key of this.results.keys()) if (key.startsWith(id + ":")) this.results.delete(key);
  }
  private unseen(id: string, except = "") {
    // A question from before a restart may be answered. It counts once it has gone out.
    return [...this.reminders.values()].filter(
      (r) => r.device === id && r.room !== except && (r.sent || !r.doubt),
    ).length;
  }
  // `mark` is the sync revision that already carries this event.
  notify(
    event: Activity & { target?: string },
    foreground: Foreground,
    review?: ReviewNotice,
    words?: Words,
    mark = 0,
  ) {
    let dirty = false;
    const progress: ReturnType<PushRegistry["deliver"]>[] = [];
    for (const [id, listener] of this.listeners) {
      if (!this.devices.trusted(id) || listener.lost) continue;
      const key = id + ":" + event.room,
        prior = this.reminders.get(key);
      if (event.kind === "started" || event.kind === "resumed") {
        // Answered or continued elsewhere: this session needs nobody. A result
        // that is still on its way goes out all the same, unless it asks something.
        // When OMP goes on by itself, nobody has read or answered anything.
        if (prior?.kind === "waiting" || (!event.own && (prior?.sent || prior?.asks))) dirty = this.drop(key);
        if (event.kind === "started" && !event.own) this.results.delete(key);
      } else if (event.kind === "progress") {
        const open = [...this.reminders.values()].filter((r) => r.device === id);
        // Apple stores one message per app for a phone that is offline. Progress may
        // take the place of a result nobody has opened, so it counts that result and
        // is kept as long. It never overtakes one that has not left this Mac.
        if (listener.mode !== "all") continue;
        const until = [...open.map((r) => r.until), ...(event.hold ? [this.clock() + event.hold] : [])];
        progress.push(
          !foreground(id) && open.every((r) => r.sent)
            ? this.deliver(key, listener, {
                ...event,
                say: this.words(listener, words),
                ...(until.length ? { until: Math.max(...until) } : {}),
              })
            : Promise.resolve({}),
        );
      } else {
        // A window that is linked again after a restart asks for itself.
        const old =
          event.kind === "waiting" && [...this.reminders].find(([, r]) => r.device === id && r.doubt);
        if (old) this.drop(old[0]);
        const link = review?.device === id ? review.link : undefined,
          asks = !link && !!event.asks,
          main = this.results.get(key);
        // A question the first alert did not mention is news, whatever came with it.
        const adds = !link && !!event.adds && !!main && (main.asks || !asks);
        if (event.kind === "failed" || event.kind === "stopped") this.results.delete(key);
        if (event.kind === "finished" && !adds)
          this.results.set(key, { at: event.at, mark, asks, target: event.target });
        this.put(id, foreground, {
          room: event.room,
          kind: link ? "review" : event.kind,
          at: event.at,
          start: event.start,
          // The answer is given in the session, not on the page of the result. An addition
          // opens the result it adds to, unless the owner has seen that one.
          target: link ?? (asks ? undefined : adds && !main.seen ? main.target : event.target),
          asks: asks || undefined,
          adds,
          cut: event.cut,
          say: this.words(listener, words),
          mark,
        });
        dirty = true;
      }
    }
    if (dirty) this.note();
    if (progress.length)
      void Promise.all(progress).then((all) => {
        if (!all.some(taken)) this.missed?.(event.room, event.at);
      });
    this.tick(foreground);
  }
  ready(room: string, review: ReviewNotice, foreground: Foreground, words?: Words, mark = 0) {
    const listener = this.listeners.get(review.device);
    if (!listener || listener.lost || !this.devices.trusted(review.device)) return;
    const now = this.clock();
    this.put(review.device, foreground, {
      room,
      kind: "review",
      at: now,
      start: now,
      target: review.link,
      say: this.words(listener, words),
      mark,
    });
    this.note();
    this.tick(foreground);
  }
  // The only place where words can leave this Mac in an alert. The choice is
  // checked here, on the Mac, and again right before the text is encrypted.
  private words(listener: Listener, words?: Words) {
    try {
      return listener.detail ? sealed(words?.() ?? {}) : undefined;
    } catch {
      // Trouble with the words must never cost the alert itself.
    }
  }
  private put(
    device: string,
    foreground: Foreground,
    r: Pick<Reminder, "room" | "kind" | "at" | "start" | "target" | "asks" | "adds" | "cut" | "say" | "mark">,
  ) {
    const key = device + ":" + r.room,
      now = this.clock(),
      held = foreground(device);
    this.drop(key);
    // One that has been delivered is only counted, so it makes room first.
    while (this.reminders.size >= 32)
      this.drop(([...this.reminders].find(([, r]) => r.sent) ?? [...this.reminders][0])[0]);
    const next = now + (held ? holdFor : 0);
    this.reminders.set(key, { ...r, device, until: now + keep, held, tries: [0, 0], next });
  }
  // This revision is on the screen of a page that is in front since then, and with it all
  // older states.
  seen(id: string, revision: number, front = 0) {
    const before = this.clock() - glance;
    if (front > before) return;
    let dirty = false;
    for (const [key, r] of this.reminders)
      if (r.device === id && r.mark <= revision && r.until <= before + keep)
        dirty = (this.drop(key) && !r.sent) || dirty;
    for (const [key, r] of this.results)
      if (key.startsWith(id + ":") && r.mark <= revision && r.at <= before) r.seen = true;
    if (dirty) this.note();
  }
  // Called every second. Sends what is due, or what an absent page left behind.
  tick(foreground: Foreground) {
    const now = this.clock();
    for (const [key, r] of this.reminders) {
      const listener = this.listeners.get(r.device);
      if (!listener || r.until <= now || !this.devices.trusted(r.device)) this.drop(key);
      else if (!r.sent && !this.requests.has(key) && (r.next <= now || (r.held && !foreground(r.device)))) {
        // The owner has written in that session since.
        const answered = r.asks && this.stands?.(r.room) === false;
        if (!answered && (!r.doubt || this.asks?.() !== false)) void this.attempt(key, r, listener);
        else if (r.doubt && now - r.doubt < 120_000)
          r.next = now + 5000; // OMP windows are still coming back.
        else if (this.drop(key)) this.note();
      }
    }
  }
  private async attempt(key: string, r: Reminder, listener: Listener) {
    r.held = false;
    const answer = await this.deliver(key, listener, r),
      { status, after } = answer;
    // Replaced, seen, revoked or shut down in the meantime.
    if (answer.stale || this.reminders.get(key) !== r) return;
    const now = this.clock();
    if (taken(answer)) r.sent = true;
    else {
      const wait = retryIn(r.tries[status ? 1 : 0]++, now - r.at, now, status, after);
      if (wait === undefined) this.drop(key);
      else return void (r.next = now + wait);
    }
    this.note();
  }
  async test(id: string) {
    const listener = this.listeners.get(id);
    requireThat(listener && !listener.lost && this.devices.trusted(id), 409, "pushService");
    requireThat(this.clock() - (this.lastTest.get(id) ?? 0) > 10000, 429, "pushWait");
    this.lastTest.set(id, this.clock());
    requireThat(taken(await this.deliver(id + ":", listener)), 502, "pushFailed");
    return { ok: true };
  }
  private async deliver(
    key: string,
    listener: Listener,
    r?: Pick<Reminder, "room" | "at" | "start" | "target" | "say"> & {
      kind: string;
      asks?: boolean;
      adds?: boolean;
      cut?: boolean;
      until?: number;
    },
  ): Promise<Answer> {
    const c = new AbortController(),
      id = key.split(":")[0];
    this.requests.get(key)?.abort();
    this.requests.set(key, c);
    let slow = false;
    const timer = setTimeout(() => {
      slow = true;
      c.abort();
    }, 9500);
    try {
      const now = this.clock(),
        // Progress of a run that OMP began itself takes the place of the result before it.
        more = r ? this.unseen(id, r.kind === "progress" ? "" : r.room) : 0,
        main = r?.adds ? this.results.get(key) : undefined;
      const payload = JSON.stringify({
        kind: r?.kind ?? "test",
        room: r?.room ?? "",
        target: r?.target,
        // When it happened. A late delivery must not look like news.
        at: r?.at ?? now,
        minutes: r ? Math.floor((r.at - r.start) / 60000) : 0,
        more: more || undefined,
        asks: r?.asks || undefined,
        cut: r?.cut || undefined,
        // Whoever saw the main result in Pocket needs no sound for an addition. Whether the
        // phone still shows it, only the phone can tell.
        quiet: main?.seen,
        main: main && !main.seen ? main.at : undefined,
        // The choice may have been withdrawn since. After a restart there are no words.
        say: listener.detail ? (r ? r.say : {}) : undefined,
      });
      const { origin } = new URL(listener.sub.endpoint);
      let token = this.tokens.get(origin);
      if (token && token.until <= now) token = undefined;
      const req = generateRequestDetails(listener.sub, payload, {
        TTL: r?.until ? Math.ceil((r.until - now) / 1000) : 100,
        urgency: r?.kind === "progress" ? "normal" : "high",
        topic: r?.room.replaceAll("-", "").slice(0, 32) ?? "test",
        // Null skips the signature. The types do not know that.
        vapidDetails: token ? (null as never) : { subject: "https://" + this.host + "/", ...this.key },
      });
      const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)]));
      if (token) headers.Authorization = token.value;
      else this.tokens.set(origin, { value: headers.Authorization, until: now + tokenLife });
      const response = await this.transport(listener.sub.endpoint, {
        method: "POST",
        redirect: "error",
        credentials: "omit",
        body: new Uint8Array(req.body),
        headers,
        signal: c.signal,
      });
      void response.body?.cancel().catch(() => {});
      const link = this.listeners.get(id);
      // Another choice about words leaves this delivery valid. Another subscription does not.
      if (link?.sub !== listener.sub || c.signal.aborted) return { stale: !slow };
      if (response.status === 401 || response.status === 403) this.tokens.delete(origin);
      if ([404, 410].includes(response.status)) {
        link.lost = true;
        this.forget(id);
        this.note();
        return { stale: true };
      }
      link.failed = !response.ok;
      return { status: response.status, after: response.headers.get("retry-after") };
    } catch {
      if (c.signal.aborted && !slow) return { stale: true };
      listener.failed = true;
      return {};
    } finally {
      clearTimeout(timer);
      if (this.requests.get(key) === c) this.requests.delete(key);
    }
  }
  close() {
    for (const request of this.requests.values()) request.abort();
    this.requests.clear();
  }
}
