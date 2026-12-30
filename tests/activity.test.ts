import { afterEach, expect, setSystemTime, test } from "bun:test";
import { join } from "node:path";
import {
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  linkSync,
  readdirSync,
} from "node:fs";
import { unseal, worker, type Card } from "./lock-screen.ts";
import { scratchRoot } from "./scratch.mjs";
import { randomBytes, createECDH, createHash } from "node:crypto";
import { ActivityLog, type Activity } from "../src/activity.ts";
import { Devices } from "../src/devices.ts";
import { PushRegistry, holdFor, retryIn, subscription } from "../src/push.ts";
import { Deliveries, bindProject } from "../src/deliveries.ts";
import { Session } from "../src/session.ts";
import { marks, merge, updates } from "../src/sync.ts";
import { bulkSize } from "../src/transfer.ts";
const minute = 60_000;
const noop = () => {};
afterEach(() => setSystemTime());
const fake = () => new Session("Private title", "control", crypto.randomUUID(), noop, noop, noop);
const point = () => createECDH("prime256v1").generateKeys().toString("base64url");
function add(dev: Devices, p = point()) {
  const ticket = dev.admission(p);
  if (ticket.trusted || ticket.refused || ticket.wait) throw Error();
  dev.confirm(ticket.code, true, "iPad");
  return dev.list().at(-1)!.id;
}
test("legacy key is read unchanged, added devices expire and revoke independently", () => {
  const root = mkdtempSync(join(scratchRoot(), "opk-keys-"));
  try {
    let now = 400;
    const legacy = { point: point(), expires: now + 1000 };
    const file = join(root, "device.json");
    writeFileSync(file, JSON.stringify(legacy), { mode: 0o600 });
    const dev = new Devices(root, () => now);
    expect(dev.admission(legacy.point).trusted).toBeTrue();
    expect(readFileSync(file, "utf8")).toBe(JSON.stringify(legacy));
    expect(() => dev.admission(point(), true)).toThrow();
    expect(dev.state().pending).toBeNull();
    const other = add(dev),
      keep = add(dev);
    add(dev);
    expect(() => add(dev)).toThrow("deviceLimit");
    dev.deny();
    dev.forget(other);
    expect(dev.trusted(keep)).toBeTrue();
    const fresh = new Devices(root, () => now);
    expect(fresh.list()).toHaveLength(3);
    now += 1100;
    expect(fresh.list()).toHaveLength(2);
    expect(fresh.trusted(other)).toBeFalse();
    expect(fresh.trusted(keep)).toBeTrue();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("progress waits for news, approval edges are distinct, idle snapshots never trigger a false success", () => {
  let now = 0;
  const log: Activity[] = [];
  const feed = new ActivityLog(
    (e) => log.push(e),
    () => now,
  );
  const state = { ...fake().taskState, live: true };
  const step = (delta: number) => {
    now += delta;
    feed.sample([state]);
  };
  step(20);
  expect(log).toHaveLength(0);
  state.working = true;
  step(1);
  state.steps = 5;
  step(179999);
  expect(log.map((e) => e.kind)).toEqual(["started"]);
  const count = () => log.filter((e) => e.kind === "progress").length;
  step(1);
  expect(count()).toBe(1);
  // News comes early: it waits for the ten minutes.
  state.mark = "next step";
  step(599999);
  expect(count()).toBe(1);
  step(1);
  expect(count()).toBe(2);
  // Nothing new: one sign of life after half an hour, not before.
  step(1799999);
  expect(count()).toBe(2);
  step(1);
  expect(count()).toBe(3);
  state.waiting = true;
  step(40);
  step(200000);
  state.waiting = false;
  step(10);
  state.working = false;
  step(1);
  step(1200);
  step(90000);
  expect(log.slice(-3).map((e) => e.kind)).toEqual(["waiting", "resumed", "finished"]);
  for (const kind of ["failed", "stopped"] as const) {
    state.working = true;
    step(1);
    state.result = kind;
    state.working = false;
    step(1);
    step(1000);
    expect(log.at(-1)?.kind).toBe(kind);
  }
  feed.sample([]);
  expect(feed.list()).toHaveLength(0);
});
test("with nothing new the signs of life get rarer, and say for how long", () => {
  let now = 1_700_000_000_000;
  const start = now,
    log: Activity[] = [];
  const feed = new ActivityLog(
    (e) => log.push(e),
    () => now,
  );
  const state = { ...fake().taskState, live: true, working: true, start, mark: "first step" };
  const to = (minutes: number) => {
    for (const end = start + minutes * minute; now < end; ) {
      now += 1000;
      feed.sample([state]);
    }
  };
  const told = () =>
    log.filter((e) => e.kind === "progress").map((e) => [(e.at - start) / minute, e.still, e.hold! / minute]);
  feed.sample([state]);
  to(600);
  expect(told()).toEqual([
    [3, undefined, 30],
    [33, 33, 60],
    [93, 93, 120],
    [213, 213, 120],
    [333, 333, 120],
    [453, 453, 120],
    [573, 573, 120],
  ]);
  // News comes at once, because the last alert is more than ten minutes old, and starts over.
  state.mark = "second step";
  to(601);
  expect(told().slice(7)).toEqual([[600 + 1 / 60, undefined, 30]]);
  to(605);
  state.mark = "third step";
  to(701);
  // Counted from the last change, not from the last alert.
  expect(told().slice(8)).toEqual([
    [610 + 1 / 60, undefined, 30],
    [640 + 1 / 60, 35, 60],
    [700 + 1 / 60, 95, 120],
  ]);
  // While OMP waits for the owner there is no progress. Afterwards the pauses start over.
  state.waiting = true;
  to(1000);
  state.waiting = false;
  to(1000 + 31);
  expect(told().slice(11)).toEqual([[1030 + 1 / 60, 425, 60]]);
});
test("an alert that no push service took is as if it had not been sent", () => {
  let now = 1_700_000_000_000;
  const start = now,
    log: Activity[] = [];
  const feed = new ActivityLog(
    (e) => {
      log.push(e);
      if (lost) feed.missed(e.room, e.at);
    },
    () => now,
  );
  let lost = true;
  const state = { ...fake().taskState, live: true, working: true, start, mark: "first step" };
  const to = (minutes: number) => {
    for (const end = start + minutes * minute; now < end; ) {
      now += 1000;
      feed.sample([state]);
    }
  };
  const told = () =>
    log.filter((e) => e.kind === "progress").map((e) => [(e.at - start) / minute, e.still, e.hold! / minute]);
  feed.sample([state]);
  to(32);
  // Nobody has read what it said, so it is said again.
  expect(told()).toEqual([
    [3, undefined, 30],
    [13, undefined, 30],
    [23, undefined, 30],
  ]);
  lost = false;
  to(34);
  lost = true;
  to(64);
  lost = false;
  // The pause after it is not longer for one that was lost.
  to(132);
  expect(told().slice(3)).toEqual([
    [33, undefined, 30],
    [63, 63, 60],
    [73, 73, 60],
  ]);
  lost = true;
  to(134);
  lost = false;
  to(143);
  expect(told().slice(6)).toEqual([
    [133, 133, 120],
    [143, 143, 120],
  ]);
  // An answer about an older alert changes nothing.
  feed.missed(state.id, start + 133 * minute);
  feed.missed(crypto.randomUUID(), now);
  to(262);
  expect(told()).toHaveLength(8);
});
test("only a finished run asks or adds, and only a run that is known to be OMP's own says so", () => {
  let now = 1_700_000_000_000;
  const log: Activity[] = [];
  const feed = new ActivityLog(
    (e) => log.push(e),
    () => now,
  );
  const state = { ...fake().taskState, live: true, start: now };
  const step = (ms: number, more: Partial<typeof state>) => {
    now += ms;
    feed.sample([Object.assign(state, more)]);
  };
  const last = (n: number): Partial<Activity>[] =>
    log.slice(-n).map(({ kind, asks, adds, own, leftover }) => ({ kind, asks, adds, own, leftover }));
  // The question of the run before still stands while OMP goes on by itself.
  step(0, { working: true, after: now - 5000, asks: true, leftover: 1 });
  step(4 * minute, {});
  step(1000, { working: false, result: "failed" });
  step(1000, {});
  expect(last(3)).toEqual([
    { kind: "started", own: true },
    { kind: "progress" },
    { kind: "failed", leftover: 1 },
  ]);
  step(1000, { working: true, start: now + 1000, result: undefined, leftover: 0, asks: false });
  step(1000, { working: false, adds: true });
  // The next run begins before this one is reported. Who began it shows a moment later, and with
  // that whether a question before it still stands.
  step(100, { working: true, start: now + 100, after: now - 1000, unclear: true, adds: false });
  expect(last(1)).toEqual([{ kind: "started", own: true }]);
  step(5, { unclear: false });
  expect(last(2)).toEqual([
    { kind: "finished", adds: true },
    { kind: "started", own: true },
  ]);
  // Something new came, reached nobody and went again. Zero minutes are not worth a word.
  step(3 * minute, { mark: "a" });
  step(10 * minute, { mark: "b" });
  feed.missed(state.id, now);
  step(9.5 * minute, { mark: "a" });
  step(0.5 * minute, {});
  expect(log.at(-1)).toMatchObject({ kind: "progress", hold: 60 * minute });
  expect(log.at(-1)!.still).toBeUndefined();
});
test("a run that never shows who began it is reported all the same, and in order", () => {
  let now = 1_700_000_000_000;
  const log: Activity[] = [];
  const feed = new ActivityLog(
    (e) => log.push(e),
    () => now,
  );
  const told = () => log.splice(0).map((e) => e.kind + (e.own ? " own" : ""));
  const state = { ...fake().taskState, live: true, start: now };
  const step = (ms: number, more: Partial<typeof state> = {}) => {
    now += ms;
    feed.sample([Object.assign(state, more)]);
  };
  const begin = (ms = 5000) =>
    step(ms, { working: true, unclear: true, start: now + ms, after: state.start });
  // Over at once, as when Esc comes before the first word.
  begin();
  step(80, { working: false, unclear: false });
  expect(told()).toEqual([]);
  step(1000);
  expect(told()).toEqual(["started own", "finished"]);
  // The session is closed in that moment.
  begin();
  step(80, { working: false, unclear: false });
  feed.flush(state);
  expect(told()).toEqual(["started own", "finished"]);
  // OMP hangs before its first word. The run before is reported no later than usual.
  begin();
  step(5, { unclear: false });
  step(5, { working: false });
  begin(100);
  step(749);
  expect(told()).toEqual(["started own"]);
  step(1);
  expect(told()).toEqual(["finished"]);
  step(4 * minute);
  expect(told()).toEqual(["started", "progress"]);
  // Picked up while it waits for an answer, it has nothing to say before that.
  feed.sample([]);
  step(5000, { waiting: true, unclear: false });
  expect(told()).toEqual(["waiting"]);
});
test("a Mac that slept in the middle of a task reports once, not for every hour it missed", () => {
  let now = 1_700_000_000_000;
  const log: Activity[] = [];
  const feed = new ActivityLog(
    (e) => log.push(e),
    () => now,
  );
  const state = { ...fake().taskState, live: true, working: true, start: now, mark: "first step" };
  const run = (ms: number) => {
    for (const end = now + ms; now < end; ) {
      now += 1000;
      feed.sample([state]);
    }
  };
  const count = () => log.filter((e) => e.kind === "progress").length;
  feed.sample([state]);
  run(5 * minute);
  expect(count()).toBe(1);
  now += 5 * 3600_000;
  run(29 * minute);
  expect(count()).toBe(2);
  expect(log.at(-1)).toMatchObject({ still: 305 });
  // The same before the first one was due.
  const early = { ...fake().taskState, live: true, working: true, start: now, mark: "first step" };
  feed.sample([state, early]);
  now += 5 * 3600_000;
  const before = log.length;
  for (let i = 0; i < 600; i++) {
    now += 1000;
    feed.sample([early]);
  }
  expect(log.slice(before).map((e) => [e.kind, e.room === early.id])).toEqual([["progress", true]]);
});
test("VAPID push uses encrypted bodies, restricted destinations, per-device modes and an open page goes first", async () => {
  const root = mkdtempSync(join(scratchRoot(), "opk-push-"));
  try {
    const dev = new Devices(root);
    const id = add(dev);
    const sub = {
      endpoint: "https://web.push.apple.com/QAtoken",
      keys: { auth: randomBytes(16).toString("base64url"), p256dh: point() },
    };
    for (const endpoint of [
      "https://localhost/path",
      "https://web.push.apple.com.invalid/path",
      "http://web.push.apple.com/abc",
      "https://web.push.apple.com@local/abc",
      "https://web.push.apple.com:81/push",
    ]) {
      expect(() => subscription({ ...sub, endpoint })).toThrow();
    }
    let status = 201;
    const seen: RequestInit[] = [];
    const registry = new PushRegistry(dev, "mobile.example.net", async (_url, init) => {
      seen.push(init);
      return new Response(null, { status });
    });
    const conf = registry.configure(id, "important", sub);
    expect(conf.key).toHaveLength(87);
    expect(statSync(join(root, "notifications.secret")).mode & 0o777).toBe(0o600);
    const notify = (kind: Activity["kind"], active = false) =>
      registry.notify(
        { kind, room: crypto.randomUUID(), seq: 4, start: 0, at: 1234, steps: 3 },
        () => active,
      );
    notify("progress");
    notify("waiting", true);
    expect(seen).toHaveLength(0);
    await registry.test(id);
    expect(seen).toHaveLength(1);
    const req = seen[0],
      headers = new Headers(req.headers);
    expect(headers.get("content-encoding")).toBe("aes128gcm");
    expect(headers.get("authorization")).toStartWith("vapid ");
    expect(req.redirect).toBe("error");
    expect(Buffer.from(req.body as Uint8Array).toString()).not.toContain('"kind"');
    const reloaded = new PushRegistry(dev, "mobile.example.net", async () => new Response(null, { status }));
    expect(reloaded.config(id).key).toBe(conf.key);
    registry.configure(id, "all", sub);
    // The page is gone, so the question it was holding goes out. Progress does
    // not: an offline phone could lose the question to it.
    notify("progress");
    notify("waiting");
    await Bun.sleep(2);
    expect(seen).toHaveLength(3);
    const notice = { device: id, link: crypto.randomUUID() };
    registry.ready(crypto.randomUUID(), notice, () => true);
    registry.ready(crypto.randomUUID(), { ...notice, device: "unknown" }, () => false);
    expect(seen).toHaveLength(3);
    registry.ready(crypto.randomUUID(), notice, () => false);
    await Bun.sleep(5);
    expect(seen).toHaveLength(5);
    expect(Buffer.from(seen[4].body as Uint8Array).toString()).not.toContain(notice.link);
    status = 410;
    notify("finished");
    await Bun.sleep(2);
    expect(registry.config(id).mode).toBe("off");
    dev.forget(id);
    reloaded.prune();
    expect(reloaded.config(id).mode).toBe("off");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("an alert carries words only for the device whose owner chose that", async () => {
  const root = mkdtempSync(join(scratchRoot(), "opk-push-"));
  try {
    const dev = new Devices(root);
    const phone = (name: string) => {
      const pair = createECDH("prime256v1"),
        auth = randomBytes(16);
      pair.generateKeys();
      const got: any[] = [];
      return {
        id: add(dev),
        got,
        auth,
        pair,
        sub: {
          endpoint: "https://web.push.apple.com/" + name,
          keys: { auth: auth.toString("base64url"), p256dh: pair.getPublicKey("base64url") },
        },
      };
    };
    const own = phone("own"),
      other = phone("other");
    const transport = async (url: string, init: RequestInit) => {
      const to = [own, other].find((p) => p.sub.endpoint === url)!;
      const body = Buffer.from(init.body as Uint8Array);
      expect(body.length).toBeLessThanOrEqual(4096);
      to.got.push(JSON.parse(unseal(body, to.pair, to.auth)));
      return new Response(null, { status: 201 });
    };
    let push = new PushRegistry(dev, "mobile.example.net", transport);
    push.configure(own.id, "all", own.sub);
    push.configure(other.id, "important", other.sub);
    let asked = 0;
    const words = () => {
      asked++;
      return { name: "样本核对", line: "清单在 `/Users/example/out/a.xlsx`，见 https://x.example/?t=abc" };
    };
    const send = async () => {
      push.notify(
        { kind: "finished", room: crypto.randomUUID(), seq: 1, start: 0, at: 60000, steps: 1 },
        () => false,
        undefined,
        words,
      );
      await Bun.sleep(5);
      return [own.got.at(-1), other.got.at(-1)];
    };
    // Never asked: exactly the fields of earlier versions, and the words are not even read.
    expect(push.config(own.id).detail).toBeNull();
    for (const p of await send()) expect(Object.keys(p).sort()).toEqual(["at", "kind", "minutes", "room"]);
    expect(asked).toBe(0);
    push.reveal(own.id, true);
    let [mine, theirs] = await send();
    expect(mine.say).toEqual({ name: "样本核对", line: "清单在 a.xlsx，见 …" });
    expect(theirs.say).toBeUndefined();
    // A new subscription of the same device and a restart keep the choice.
    push.configure(own.id, "important", own.sub);
    push = new PushRegistry(dev, "mobile.example.net", transport);
    expect([push.config(own.id).detail, push.config(other.id).detail]).toEqual([true, null]);
    [mine, theirs] = await send();
    expect([!!mine.say, !!theirs.say]).toEqual([true, false]);
    push.reveal(own.id, false);
    [mine] = await send();
    expect(mine.say).toBeUndefined();
    for (const bad of [undefined, null, "true", 1]) expect(() => push.reveal(own.id, bad)).toThrow();
    expect(() => push.reveal("unknown", true)).toThrow();
    // Words that cannot be read never cost the alert.
    push.reveal(own.id, true);
    const count = own.got.length;
    push.notify(
      { kind: "failed", room: crypto.randomUUID(), seq: 1, start: 0, at: 60000, steps: 1 },
      () => false,
      undefined,
      () => {
        throw Error("no words");
      },
    );
    await Bun.sleep(5);
    expect(own.got).toHaveLength(count + 1);
    expect([own.got.at(-1).kind, own.got.at(-1).say]).toEqual(["failed", undefined]);
    // Turning alerts off forgets the choice with the subscription.
    push.reveal(own.id, true);
    push.configure(own.id, "off", undefined);
    push.configure(own.id, "all", own.sub);
    expect(push.config(own.id).detail).toBeNull();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
function pusher(root: string, answers: (Response | Promise<Response> | "none")[] = []) {
  let now = Date.parse("2026-12-28T05:05:00Z");
  const clock = () => now,
    sent: { at: number; headers: Headers; payload: any }[] = [],
    pair = createECDH("prime256v1"),
    auth = randomBytes(16);
  pair.generateKeys();
  const dev = new Devices(root, clock);
  add(dev);
  const id = add(dev);
  const sub = {
    endpoint: "https://web.push.apple.com/QAtoken",
    keys: { auth: auth.toString("base64url"), p256dh: pair.getPublicKey("base64url") },
  };
  const open = () =>
    new PushRegistry(
      dev,
      "mobile.example.net",
      async (_url, init) => {
        const payload = JSON.parse(unseal(Buffer.from(init.body as Uint8Array), pair, auth));
        sent.push({ at: now, headers: new Headers(init.headers), payload });
        const answer = answers.shift() ?? new Response(null, { status: 201 });
        if (answer === "none") throw new TypeError("offline");
        return answer;
      },
      clock,
    );
  const t = {
    dev,
    id,
    sub,
    sent,
    answers,
    registry: open(),
    visible: false,
    revision: 0,
    restart() {
      t.registry.close();
      t.registry = open();
    },
    line: "第一轮的结果",
    event(kind: Activity["kind"], room: string, more: Partial<Activity> & { target?: string } = {}) {
      t.revision++;
      t.registry.notify(
        { kind, room, seq: t.revision, start: now - minute, at: now, steps: 1, ...more },
        () => t.visible,
        undefined,
        () => ({ name: "样本核对", line: t.line }),
        t.revision,
      );
      return Bun.sleep(1);
    },
    // One tick a second, like the service.
    async pass(ms: number) {
      for (const end = now + ms; now < end; ) {
        now += 1000;
        const before = sent.length;
        t.registry.tick(() => t.visible);
        if (sent.length !== before) await Bun.sleep(1);
      }
    },
    times: () => sent.map((r) => (r.at - sent[0].at) / 1000),
    now: clock,
  };
  t.registry.configure(id, "important", sub);
  return t;
}
const status = (code: number, after?: string) =>
  new Response(null, { status: code, headers: after ? { "retry-after": after } : {} });
async function inFolder(run: (root: string) => Promise<void>) {
  const root = mkdtempSync(join(scratchRoot(), "opk-push-"));
  try {
    await run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
test("a result waits for an open page, and only a page that names the revision has shown it", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      room = crypto.randomUUID();
    t.visible = true;
    await t.event("finished", room);
    await t.pass(holdFor - 1000);
    expect(t.sent).toHaveLength(0);
    // iOS suspended the page. Its last sign of life still says "visible".
    await t.pass(1000);
    expect(t.sent).toHaveLength(1);
    await t.event("waiting", room);
    await t.pass(5000);
    t.registry.seen(t.id, t.revision - 1);
    t.visible = false;
    await t.pass(1000);
    expect(t.sent).toHaveLength(2);
    // On the screen for a second, then locked: that may not have been noticed.
    t.visible = true;
    await t.event("failed", room);
    await t.pass(1000);
    t.registry.seen(t.id, t.revision);
    t.visible = false;
    await t.pass(1000);
    expect(t.sent).toHaveLength(3);
    t.visible = true;
    await t.event("finished", room);
    await t.pass(3000);
    t.registry.seen(t.id, t.revision);
    t.visible = false;
    await t.pass(10 * minute);
    expect(t.sent).toHaveLength(3);
  }));
test("an unanswered or refused push is tried again until it is delivered, seen or replaced", () =>
  inFolder(async (root) => {
    const t = pusher(root, ["none", "none", "none", status(503), status(429, "120")]),
      room = crypto.randomUUID();
    await t.event("finished", room);
    await t.pass(60 * minute);
    // Three times without a network, then "not now", then "in two minutes".
    expect(t.times()).toEqual([0, 5, 20, 50, 110, 230]);
    // The time to live counts from the event, and the signed token is used again.
    expect(t.sent.map((r) => 86400 - Number(r.headers.get("ttl")))).toEqual(t.times());
    expect(new Set(t.sent.map((r) => r.headers.get("authorization"))).size).toBe(1);
    expect(t.sent.every((r) => r.headers.get("urgency") === "high")).toBeTrue();

    t.sent.length = 0;
    t.answers.push(status(503));
    await t.event("waiting", room);
    await t.event("resumed", room);
    await t.pass(10 * minute);
    expect(t.sent).toHaveLength(1);
    t.answers.push(status(400));
    await t.event("failed", crypto.randomUUID());
    t.answers.push(status(503));
    await t.event("finished", crypto.randomUUID());
    t.registry.configure(t.id, "off", null);
    await t.pass(60 * minute);
    expect(t.sent).toHaveLength(3);

    const now = Date.now();
    expect(retryIn(0, 0, now, 413)).toBeUndefined();
    expect(retryIn(0, 0, now, 503)).toBe(minute);
    expect(retryIn(1, 0, now, 503)).toBe(15 * minute);
    expect(retryIn(9, 0, now, 503)).toBe(60 * minute);
    expect(retryIn(0, 0, now, 429, "0")).toBe(5000);
    expect(retryIn(0, 0, now, 429, "999999")).toBe(60 * minute);
    expect(retryIn(0, 0, now, 503, new Date(now + 90_000).toUTCString())).toBeGreaterThan(88_000);
    expect(retryIn(0, 0, now, 503, "soon")).toBe(minute);
    // Signed before the clock was corrected: once more with a new signature.
    expect(retryIn(0, 0, now, 403)).toBe(5000);
    expect(retryIn(1, 0, now, 403)).toBeUndefined();
  }));
test("when there are too many, one that has been delivered makes room first", () =>
  inFolder(async (root) => {
    const waiting = crypto.randomUUID(),
      t = pusher(root, [status(503)]);
    await t.event("finished", waiting);
    for (let i = 0; i < 40; i++) await t.event("finished", crypto.randomUUID());
    const { length } = t.sent;
    await t.pass(2 * minute);
    // The one that nobody had taken yet is still tried again.
    expect(t.sent.slice(length).map((r) => r.payload.room)).toEqual([waiting]);
  }));
test("pending results survive a restart without any text, damage or oversize in the file", () =>
  inFolder(async (root) => {
    const file = join(root, "notifications.secret");
    const t = pusher(root, [status(503)]),
      room = crypto.randomUUID();
    await t.event("waiting", room);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    expect(Object.keys(saved.reminders[0]).sort()).toEqual([
      "at",
      "device",
      "kind",
      "room",
      "start",
      "until",
    ]);
    saved.reminders.unshift(null, 7, { device: t.id }, { ...saved.reminders[0], kind: "progress" });
    writeFileSync(file, JSON.stringify(saved));
    t.restart();
    // A page that reconnects at once still goes first.
    await t.pass(holdFor - 1000);
    expect(t.sent).toHaveLength(1);
    await t.pass(1000);
    expect(t.sent).toHaveLength(2);
    expect(JSON.parse(readFileSync(file, "utf8")).reminders).toEqual([]);
    t.restart();
    await t.pass(60 * minute);
    expect(t.sent).toHaveLength(2);

    // Four devices with the longest address and every place taken stay below the size the loader accepts.
    const endpoint = (n: number) => "https://web.push.apple.com/" + String(n).repeat(2970);
    add(t.dev);
    add(t.dev);
    t.dev.list().forEach((d, n) => t.registry.configure(d.id, "all", { ...t.sub, endpoint: endpoint(n) }));
    t.visible = true;
    for (let i = 0; i < 40; i++) await t.event("finished", crypto.randomUUID());
    expect(JSON.parse(readFileSync(file, "utf8")).reminders).toHaveLength(32);
    expect(statSync(file).size).toBeLessThan(32000);
    t.restart();
  }));
test("an alert keeps the words of its own moment, in memory only", () =>
  inFolder(async (root) => {
    const t = pusher(root, [status(503), status(503), status(503)]);
    const say = () => t.sent.at(-1)!.payload.say;
    const file = join(root, "notifications.secret");
    t.registry.reveal(t.id, true);
    await t.event("finished", crypto.randomUUID());
    expect(say()).toEqual({ name: "样本核对", line: "第一轮的结果" });
    // The session has moved on by the time of the second attempt.
    t.line = "第二轮的结果";
    await t.pass(minute);
    expect(t.sent).toHaveLength(2);
    expect(say()).toEqual({ name: "样本核对", line: "第一轮的结果" });
    expect(readFileSync(file, "utf8")).not.toMatch(/样本|结果/);
    // After a restart it is still announced, as a state without words.
    t.restart();
    await t.pass(holdFor);
    expect(t.sent).toHaveLength(3);
    expect(say()).toBeUndefined();
    expect(t.registry.config(t.id).detail).toBe(true);
    // The owner turns the words off while one is still waiting to go out.
    t.registry.reveal(t.id, false);
    await t.pass(2 * minute);
    expect(t.sent.length).toBeGreaterThan(3);
    expect(say()).toBeUndefined();
    // The same without a restart in between: the words are still in memory, and stay there.
    t.registry.reveal(t.id, true);
    t.answers.splice(0, 9, status(503), status(503));
    t.sent.length = 0;
    await t.event("finished", crypto.randomUUID(), { asks: true });
    expect(say()).toBeDefined();
    t.registry.reveal(t.id, false);
    await t.pass(minute);
    expect(t.sent[1].payload).toEqual({ ...t.sent[0].payload, say: undefined });
    // Chosen again too late for this one? It was taken with words, so it may carry them.
    t.registry.reveal(t.id, true);
    await t.pass(15 * minute);
    expect(t.sent).toHaveLength(3);
    expect(say()).toEqual(t.sent[0].payload.say);
    // What happened before the choice was made never had any.
    t.registry.reveal(t.id, false);
    t.answers.splice(0, 9, status(503));
    await t.event("finished", crypto.randomUUID());
    t.registry.reveal(t.id, true);
    await t.pass(minute);
    expect(t.sent).toHaveLength(5);
    expect(say()).toBeUndefined();
  }));
test("what rings: every result, and an addition unless the owner has seen what it adds to", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      phone = worker(),
      room = crypto.randomUUID();
    // The phone gets what the push service took. Offline, it gets the last message of a session.
    const get = async () => {
      setSystemTime(t.now());
      return !(await phone.push(t.sent.at(-1)!.payload)).silent;
    };
    const main = () => t.event("finished", room);
    const add = async () => {
      await t.pass(1000);
      await t.event("finished", room, { adds: true });
    };
    // On the phone right now: quiet.
    await main();
    expect(await get()).toBeTrue();
    await add();
    expect(t.sent[1].payload.main).toBe(t.sent[0].payload.at);
    expect(await get()).toBeFalse();
    // Held for an open page, and replaced before it went out.
    phone.shown = [];
    t.visible = true;
    await main();
    await add();
    t.visible = false;
    await t.pass(1000);
    expect(t.sent).toHaveLength(3);
    expect(await get()).toBeTrue();
    // Refused at first, and replaced before the second attempt.
    phone.shown = [];
    t.answers.push(status(503));
    await main();
    await add();
    expect(t.sent).toHaveLength(5);
    expect(await get()).toBeTrue();
    // The phone was offline. It never got the first one.
    phone.shown = [];
    await main();
    await add();
    expect(await get()).toBeTrue();
    // Seen in the app, then the phone is locked.
    phone.shown = [];
    await main();
    t.visible = true;
    await t.pass(4000);
    t.registry.seen(t.id, t.revision);
    t.visible = false;
    await add();
    expect(t.sent.at(-1)!.payload).toMatchObject({ quiet: true });
    expect(t.sent.at(-1)!.payload.main).toBeUndefined();
    expect(await get()).toBeFalse();
    // Seen before that result came does not count.
    await main();
    phone.shown = [];
    t.registry.seen(t.id, t.revision - 1);
    await add();
    expect(await get()).toBeTrue();
    // OMP going on by itself does not end the request. The owner writing does.
    phone.shown = [];
    await main();
    expect(await get()).toBeTrue();
    await t.event("started", room, { own: true });
    await add();
    expect(await get()).toBeFalse();
    await t.event("started", room);
    await add();
    expect(t.sent.at(-1)!.payload.main).toBeUndefined();
    expect(await get()).toBeTrue();
    // After a failure in between nothing is certain either.
    await main();
    await t.event("failed", room);
    await add();
    expect(t.sent.at(-1)!.payload.main).toBeUndefined();
  }));
test("an addition opens the result it adds to, until the owner has seen that one", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      room = crypto.randomUUID(),
      [first, second, third] = [1, 2, 3].map(() => crypto.randomUUID());
    await t.event("finished", room, { target: first });
    await t.event("finished", room, { target: second, adds: true });
    await t.event("finished", room, { target: third, adds: true });
    expect(t.sent.map((r) => r.payload.target)).toEqual([first, first, first]);
    t.visible = true;
    await t.pass(4000);
    t.registry.seen(t.id, t.revision);
    t.visible = false;
    await t.event("finished", room, { target: second, adds: true });
    expect(t.sent.at(-1)!.payload.target).toBe(second);
  }));
test("a question in the reply is told as one, opens the session and survives a restart", () =>
  inFolder(async (root) => {
    const file = join(root, "notifications.secret"),
      t = pusher(root),
      phone = worker(),
      room = crypto.randomUUID(),
      target = crypto.randomUUID();
    await t.event("finished", room, { target });
    expect(t.sent[0].payload).toMatchObject({ target });
    expect(t.sent[0].payload.asks).toBeUndefined();
    await t.event("finished", room, { target, asks: true });
    const { payload } = t.sent[1];
    expect(Object.keys(payload).sort()).toEqual(["asks", "at", "kind", "minutes", "room"]);
    setSystemTime(t.now());
    const card = await phone.push(payload);
    expect([card.title, card.body, card.silent]).toEqual(["OMP Pocket", "任务已完成，等你回复", undefined]);
    await phone.tap(card.data);
    expect(phone.destinations).toEqual(["/#task=" + room]);
    // An addition without a question of its own keeps the first one, quietly.
    await t.event("finished", room, { target, asks: true, adds: true });
    expect(t.sent[2].payload).toMatchObject({ asks: true, main: payload.at });
    // The first alert may have gone out before it was clear that the question stands.
    const other = crypto.randomUUID();
    await t.event("finished", other);
    await t.event("finished", other, { asks: true, adds: true });
    expect(t.sent.at(-1)!.payload.main).toBeUndefined();
    await t.event("finished", other, { asks: true, adds: true });
    expect(t.sent.at(-1)!.payload.main).toBe(t.sent.at(-2)!.payload.at);

    // The state is stored, the words are not. No window of OMP has to wait for it.
    t.registry.reveal(t.id, true);
    t.answers.push("none");
    await t.event("finished", room, { target, asks: true });
    expect(JSON.parse(readFileSync(file, "utf8")).reminders[0].asks).toBeTrue();
    expect(readFileSync(file, "utf8")).not.toMatch(/样本|结果/);
    t.restart();
    t.registry.asks = () => false;
    t.registry.stands = () => undefined; // The session comes back under another number.
    await t.pass(holdFor);
    expect(t.sent.at(-1)!.payload).toMatchObject({ kind: "finished", asks: true });
    expect(t.sent.at(-1)!.payload.target).toBeUndefined();
    const last = t.sent.length;
    await t.pass(60 * minute);
    expect(t.sent).toHaveLength(last);
  }));
test("an unsent question is dropped once the owner has written, not when OMP goes on", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      room = crypto.randomUUID();
    const ask = async () => {
      t.answers.splice(0, 9, "none");
      t.sent.length = 0;
      await t.event("finished", room, { asks: true });
      expect(t.sent).toHaveLength(1);
    };
    await ask();
    await t.event("started", room);
    await t.pass(10 * minute);
    expect(t.sent).toHaveLength(1);
    await ask();
    await t.event("started", room, { own: true });
    await t.pass(10 * minute);
    expect(t.sent.map((r) => r.payload.asks)).toEqual([true, true]);
    // The owner writes while OMP is at it. That starts no new run.
    let stands = true;
    t.registry.stands = () => stands;
    await ask();
    await t.event("started", room, { own: true });
    stands = false;
    await t.pass(10 * minute);
    expect(t.sent).toHaveLength(1);
    // A result without a question goes out all the same, as before.
    t.answers.splice(0, 9, "none");
    t.sent.length = 0;
    await t.event("finished", room);
    await t.event("started", room);
    await t.pass(minute);
    expect(t.sent).toHaveLength(2);
  }));
test("only a page that was in front for three seconds has shown what came before", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      room = crypto.randomUUID();
    await t.event("finished", crypto.randomUUID());
    await t.pass(10 * minute);
    const more = async () => {
      await t.event("finished", room);
      return t.sent.at(-1)!.payload.more;
    };
    expect(await more()).toBe(1);
    // The owner looks at Pocket and puts the phone away at once.
    const front = t.now();
    await t.pass(2000);
    t.registry.seen(t.id, t.revision, front);
    expect(await more()).toBe(1);
    await t.pass(1000);
    t.registry.seen(t.id, t.revision, front);
    expect(await more()).toBeUndefined();
  }));
test("progress lasts until the next one can come, and a missed one is reported", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      room = crypto.randomUUID(),
      missed: [string, number][] = [];
    t.registry.missed = (...args) => missed.push(args);
    const ttl = () => Number(t.sent.at(-1)!.headers.get("ttl")) / 60;
    // Nobody wants it, so nobody missed it.
    await t.event("progress", room, { hold: 30 * minute });
    expect([t.sent.length, missed.length]).toEqual([0, 0]);
    t.registry.configure(t.id, "all", t.sub);
    for (const pause of [30, 60, 120]) {
      await t.event("progress", room, { hold: pause * minute });
      expect(ttl()).toBe(pause);
    }
    expect(new Set(t.sent.map((r) => r.headers.get("topic"))).size).toBe(1);
    expect(missed).toEqual([]);
    // Not taken: it is not tried again, but the next one need not wait.
    for (const answer of ["none", status(503), status(429)] as const) {
      t.answers.push(answer);
      const at = t.now(),
        count = t.sent.length;
      await t.event("progress", room, { hold: 30 * minute });
      await t.pass(9 * minute);
      expect(t.sent).toHaveLength(count + 1);
      expect(missed.splice(0)).toEqual([[room, at]]);
    }
    // An open page keeps it back. Whoever locks the phone then need not wait half an hour.
    t.visible = true;
    await t.event("progress", room, { hold: 30 * minute });
    t.visible = false;
    expect(missed.splice(0)).toEqual([[room, t.now()]]);
    // It waits behind a result that has not left this Mac.
    t.answers.push("none");
    await t.event("finished", crypto.randomUUID());
    const at = t.now(),
      count = t.sent.length;
    await t.event("progress", room, { hold: 30 * minute });
    expect([t.sent.length, missed]).toEqual([count, [[room, at]]]);
    // One phone is enough, whatever the other one did.
    t.registry.configure(t.id, "off", null);
    t.registry.configure(t.id, "all", t.sub);
    const second = t.dev.list().find((d) => d.id !== t.id)!.id;
    t.registry.configure(second, "all", { ...t.sub, endpoint: t.sub.endpoint + "2" });
    missed.length = 0;
    t.answers.push("none");
    await t.event("progress", room, { hold: 30 * minute });
    expect(missed).toEqual([]);
    t.answers.push("none", "none");
    await t.event("progress", room, { hold: 30 * minute });
    expect(missed).toHaveLength(1);
  }));
test("progress of a run that OMP began itself says that the result before it is unread", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      room = crypto.randomUUID();
    t.registry.configure(t.id, "all", t.sub);
    await t.event("finished", room, { asks: true });
    await t.event("started", room, { own: true });
    await t.pass(3 * minute);
    await t.event("progress", room, { hold: 30 * minute });
    expect(t.sent.at(-1)!.payload.more).toBe(1);
    // It may take the place of that result on a phone that is offline, so it lives as long.
    expect(Number(t.sent.at(-1)!.headers.get("ttl"))).toBe(86400 - 3 * 60);
    // The owner's own next request ends all that.
    await t.event("started", room);
    await t.pass(3 * minute);
    await t.event("progress", room, { hold: 30 * minute });
    expect(t.sent.at(-1)!.payload.more).toBeUndefined();
    expect(Number(t.sent.at(-1)!.headers.get("ttl"))).toBe(30 * 60);
  }));
test("an unopened result does not silence the progress of other tasks", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      done = crypto.randomUUID(),
      long = crypto.randomUUID();
    t.registry.configure(t.id, "all", t.sub);
    await t.event("progress", long);
    expect(t.sent.at(-1)!.headers.get("ttl")).toBe("100");
    await t.event("finished", done);
    await t.pass(30 * minute);
    await t.event("progress", long);
    // A phone that is offline keeps one message. This one may replace the result,
    // so it says that one is waiting and lives as long.
    expect(t.sent).toHaveLength(3);
    expect(t.sent[2].payload).toMatchObject({ kind: "progress", room: long, more: 1 });
    expect(Number(t.sent[2].headers.get("ttl"))).toBe(86400 - 30 * 60);
    expect(t.sent[2].headers.get("urgency")).toBe("normal");
    // A result that has not left this Mac yet goes first.
    t.answers.push("none");
    await t.event("finished", done);
    await t.event("progress", long);
    expect(t.sent.map((r) => r.payload.kind)).toEqual(["progress", "finished", "progress", "finished"]);
  }));
test("a question from before a restart is sent only while some window still asks", () =>
  inFolder(async (root) => {
    const t = pusher(root, Array(3).fill("none"));
    const ask = async () => {
      t.answers.splice(0, 9, "none");
      t.sent.length = 0;
      await t.event("waiting", crypto.randomUUID());
      t.restart();
      t.sent.length = 0;
    };
    // Answered on the Mac meanwhile, or the Mac was restarted and OMP with it.
    await ask();
    t.registry.asks = () => false;
    await t.pass(10 * minute);
    expect(t.sent).toHaveLength(0);
    // OMP windows take a moment to come back. Until then nobody knows whether it still waits, so
    // other alerts do not count it.
    await ask();
    let back = false;
    t.registry.asks = () => back;
    await t.event("finished", crypto.randomUUID());
    expect(t.sent.map((r) => r.payload.more)).toEqual([undefined]);
    t.registry.seen(t.id, t.revision);
    await ask();
    t.registry.asks = () => back;
    await t.pass(30_000);
    expect(t.sent).toHaveLength(0);
    back = true;
    await t.pass(5000);
    expect(t.sent.map((r) => r.payload.kind)).toEqual(["waiting"]);
    // The same window, linked again, asks for itself.
    await ask();
    t.registry.asks = () => true;
    await t.event("waiting", crypto.randomUUID());
    await t.pass(10 * minute);
    expect(t.sent).toHaveLength(1);
  }));
test("a change of words while an alert is on its way does not send it twice", () =>
  inFolder(async (root) => {
    let arrive = (_: Response) => {};
    const t = pusher(root, [new Promise<Response>((r) => (arrive = r))]);
    await t.event("finished", crypto.randomUUID());
    t.registry.reveal(t.id, true);
    arrive(status(201));
    await Bun.sleep(1);
    await t.pass(60 * minute);
    expect(t.sent).toHaveLength(1);
    expect(t.registry.config(t.id)).toMatchObject({ detail: true, failed: false });
  }));
test("a device whose trust has run out gets nothing more, not even a result that is still waiting", () =>
  inFolder(async (root) => {
    const t = pusher(root, [status(503), status(503)]);
    await t.pass(30 * 24 * 60 * minute - 2 * minute);
    await t.event("finished", crypto.randomUUID());
    await t.pass(minute);
    expect(t.sent).toHaveLength(2);
    // The third attempt would come a quarter of an hour later.
    await t.pass(20 * minute);
    expect(t.dev.trusted(t.id)).toBeFalse();
    expect(t.sent).toHaveLength(2);
  }));
test("a device dropped by the push service is reported and can be renewed", () =>
  inFolder(async (root) => {
    const t = pusher(root, [status(410)]);
    await t.event("finished", crypto.randomUUID());
    expect(t.registry.config(t.id)).toMatchObject({ mode: "off", lost: "important" });
    await t.event("finished", crypto.randomUUID());
    await t.pass(60 * minute);
    expect(t.sent).toHaveLength(1);
    await expect(t.registry.test(t.id)).rejects.toThrow("pushService");
    t.restart();
    expect(t.registry.config(t.id).lost).toBe("important");
    expect(t.registry.configure(t.id, "important", t.sub)).not.toHaveProperty("lost");
    await t.event("finished", crypto.randomUUID());
    expect(t.sent).toHaveLength(2);
  }));
test("streaming reconstructs every suffix and recovers on edits and cursor mismatch", () => {
  const s = fake();
  s.append("phone", "任务");
  const base = s.snapshot();
  let current = [base],
    delta = false;
  for (const stream of ["消息", "消息＋🧑‍💻", "消息＋🧑‍💻\n第二行", "不同前缀", ""]) {
    const patch = updates([{ ...base, stream }], marks(current, true));
    if (patch[0].appendTo) {
      delta = true;
      expect(() => merge([{ ...base, stream: "bad" }], patch)).toThrow("resync");
    }
    current = merge(current, patch);
    expect(current[0].stream).toBe(stream);
  }
  expect(delta).toBeTrue();
});
test("output files are limited to the active workspace or explicit project outbox and remain unchanged across chunks", async () => {
  const root = mkdtempSync(join(scratchRoot(), "opk-return-"));
  try {
    const dir = join(root, "12345678"),
      sub = join(dir, "Pocket-Out");
    mkdirSync(sub, { recursive: true, mode: 0o700 });
    const session = fake();
    session.live = true;
    session.updateInfo({ short: "12345678", kind: "workspace" });
    const data = randomBytes(bulkSize + 33);
    const target = join(sub, "成果.xlsx");
    writeFileSync(target, data);
    writeFileSync(join(dir, "readme.md"), "test");
    writeFileSync(join(root, "private.pdf"), "secret");
    symlinkSync(join(root, "private.pdf"), join(dir, "link.pdf"));
    linkSync(join(root, "private.pdf"), join(dir, "hard.pdf"));
    for (const name of [".keys.txt", "run.command", "bad.html", "a.svg", "script.app"])
      writeFileSync(join(dir, name), "no");
    const files = new Deliveries(root),
      list = files.list(session);
    expect(list.map((f) => f.name).sort()).toEqual(["readme.md", "成果.xlsx"]);
    expect(JSON.stringify(list)).not.toContain(root);
    const id = list.find((f) => f.name.endsWith("xlsx"))!.key;
    const a = await files.read(session, id, 0, () => true),
      b = await files.read(session, id, bulkSize, () => true);
    expect(Buffer.compare(Buffer.concat([a.bytes, b.bytes]), data)).toBe(0);
    expect(b.checksum).toBe(createHash("sha256").update(data).digest("hex"));
    await expect(files.read(session, "../private.pdf", 0, () => true)).rejects.toThrow();
    await expect(files.read(session, id, 0, () => false)).rejects.toThrow();
    writeFileSync(target, "changed");
    await expect(files.read(session, id, bulkSize, () => true)).rejects.toThrow();
    const native = fake();
    native.live = true;
    bindProject(native, dir);
    expect(files.list(native).map((x) => x.name)).toEqual(["成果.xlsx"]);
    const viewer = new Session("只读", "view", crypto.randomUUID(), noop, noop, noop);
    viewer.live = true;
    expect(() => files.list(viewer)).toThrow("view");
    expect(readdirSync(root)).toHaveLength(2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("worker renders fixed lock-screen copy only and never follows a supplied URL", async () => {
  const w = worker(),
    { pref, events } = w,
    room = crypto.randomUUID(),
    fixed = { text: "REDACT", title: "REDACT", url: "https://example.invalid/" };
  expect(w.handlers.fetch).toBeUndefined();
  for (const kind of ["test", "progress", "waiting", "failed", "finished", "stopped"])
    await w.push({ kind, room, minutes: 3, ...fixed });
  expect(events).toHaveLength(6);
  expect(events[1].body).toContain("3 分钟");
  expect(JSON.stringify(events)).not.toContain("REDACT");
  let clicked = false;
  await w.invoke("notificationclick", { notification: { close: () => (clicked = true), data: { room } } });
  await w.tap({ room: "https://example.invalid/" });
  expect(w.destinations).toEqual(["/#task=" + room, "/#task="]);
  expect(clicked).toBeTrue();
  w.active = true;
  await w.tap({ room });
  expect(w.posts).toEqual([{ type: "pocket-task", room }]);
  const target = crypto.randomUUID();
  const report = await w.push({ room, kind: "review", target, text: "REDACT", filename: "REDACT" });
  expect(report.body).toBe("改稿已返回，待你验收");
  expect(JSON.stringify(events)).not.toContain("REDACT");
  await w.tap(report.data);
  expect(w.posts.at(-1)).toEqual({ type: "pocket-task", room: target });
  w.active = false;
  await w.tap(report.data);
  expect(w.destinations.at(-1)).toBe("/#task=" + target);
  pref.selected = "en";
  expect((await w.push({ kind: "progress", minutes: 5, room, title: "PRIVATE", lang: "zh" })).body).toBe(
    "Task in progress · 5 min elapsed",
  );
  pref.language = "en-US";
  pref.selected = "zh";
  expect((await w.push({ kind: "review", room, body: "PRIVATE", lang: "en" })).body).toBe(
    "改稿已返回，待你验收",
  );
  pref.selected = "system";
  expect((await w.push({ kind: "review", room, body: "PRIVATE" })).body).toBe("Revision ready for review");
  expect(JSON.stringify(events)).not.toContain("PRIVATE");

  // One notification per session, a sound for each result, none for progress or a repeat.
  const say = (data: object) => w.push({ room, ...data });
  setSystemTime(new Date(2026, 11, 28, 14, 35));
  const at = Date.now();
  pref.selected = "zh";
  expect(await say({ kind: "progress", minutes: 3, at: at - 1000 })).toMatchObject({
    silent: true,
    renotify: false,
  });
  const done = await say({ kind: "finished", at });
  expect(done).toMatchObject({ body: "任务已完成", renotify: true });
  expect(done.silent).toBeUndefined();
  expect(await say({ kind: "finished", at })).toMatchObject({ silent: true, renotify: false });
  expect(w.shown.filter((n) => n.tag === "pocket-" + room)).toHaveLength(1);
  const late = +new Date(2026, 11, 28, 14, 5);
  w.shown = [];
  expect((await say({ kind: "failed", at: late, more: 2 })).body).toBe(
    "任务遇到问题 · 14:05 · 另有 2 条没看",
  );
  pref.selected = "en";
  expect((await say({ kind: "failed", at: late, more: 1 })).body).toBe("Task failed · 14:05 · 1 more to see");
  expect((await say({ kind: "failed", at, more: "2" })).body).toBe("Task failed");
});
test("a device that shows only the status keeps its old texts, and learns that a reply asks something", async () => {
  const w = worker(),
    room = crypto.randomUUID();
  const texts: [object, string, string][] = [
    [{ kind: "waiting" }, "任务正在等待处理", "Task needs your attention"],
    [{ kind: "progress", minutes: 12 }, "任务仍在进行 · 已运行 12 分钟", "Task in progress · 12 min elapsed"],
    [{ kind: "finished" }, "任务已完成", "Task completed"],
    [{ kind: "finished", asks: true }, "任务已完成，等你回复", "Task completed, reply needed"],
    [{ kind: "stopped" }, "任务已停止", "Task stopped"],
    [{ kind: "failed" }, "任务遇到问题", "Task failed"],
    [{ kind: "review" }, "改稿已返回，待你验收", "Revision ready for review"],
    // Only a finished run can leave a question behind.
    [{ kind: "failed", asks: true }, "任务遇到问题", "Task failed"],
    [{ kind: "finished", asks: "yes" }, "任务已完成", "Task completed"],
  ];
  for (const [data, zh, en] of texts)
    for (const [selected, body] of [
      ["zh", zh],
      ["en", en],
    ]) {
      w.pref.selected = selected;
      const card = await w.push({ room, ...data });
      expect([data, card.title, card.body]).toEqual([data, "OMP Pocket", body]);
    }
});
test("an alert that was held up on its way does not cover a newer one", async () => {
  const w = worker(),
    room = crypto.randomUUID(),
    at = Date.now();
  const newer = await w.push({
    kind: "finished",
    room,
    target: crypto.randomUUID(),
    at,
    say: { line: "好了。" },
  });
  const late = await w.push({ kind: "progress", room, at: at - 60_000, minutes: 3, say: {} });
  // Every push has to show something, so it shows the newer one again, without a sound.
  expect(late).toMatchObject({ title: newer.title, body: newer.body, data: newer.data, silent: true });
  expect([late.renotify, late.timestamp]).toEqual([false, at]);
  expect(w.shown).toEqual([late]);
  // Another session has nothing to do with it, and nor has a time that has not come yet.
  await w.push({ kind: "progress", room: crypto.randomUUID(), at: at - 60_000, minutes: 3, say: {} });
  expect(w.shown).toHaveLength(2);
  await w.push({ kind: "finished", room, at: at + 3600_000, say: { line: "好了。" } });
  expect((await w.push({ kind: "failed", room, at: at + 1, say: {} })).title).toBe("失败");
});
test("a later addition is quiet only while the phone shows the result it adds to", async () => {
  const w = worker(),
    at = Date.now(),
    alert = (data: object, room: string) =>
      w.push({ kind: "finished", room, say: { line: "好了。" }, ...data });
  const quiet = (card: Card) => [card.silent, card.renotify];
  const one = crypto.randomUUID();
  await alert({ at }, one);
  expect(quiet(await alert({ at: at + 1, main: at }, one))).toEqual([true, false]);
  // The one on the screen now carries the same result.
  expect(quiet(await alert({ at: at + 2, main: at }, one))).toEqual([true, false]);
  // Another session, a swiped alert, and a phone that was offline for the first one.
  expect(quiet(await alert({ at: at + 3, main: at }, crypto.randomUUID()))).toEqual([undefined, true]);
  w.shown = [];
  expect(quiet(await alert({ at: at + 4, main: at }, one))).toEqual([undefined, true]);
  // Progress took its place without a sound, so it may never have been read.
  await w.push({ kind: "progress", room: one, at: at + 5, minutes: 3 });
  expect(quiet(await alert({ at: at + 6, main: at }, one))).toEqual([undefined, true]);
  // The Mac knows that the owner has read the result in the app.
  expect(quiet(await alert({ at: at + 7, quiet: true }, crypto.randomUUID()))).toEqual([true, false]);
  expect(quiet(await alert({ at: at + 8, quiet: "yes", main: "x" }, one))).toEqual([undefined, true]);
});
test("the lock screen says what the owner's wording says, in both languages", async () => {
  const w = worker(),
    { pref, events } = w,
    room = crypto.randomUUID();
  setSystemTime(new Date(2026, 11, 28, 14, 35));
  // Words appear only when the Mac sent them, and only the fields it is known to filter.
  const said = async (kind: string, { asks, minutes = 12, ...say }: any) => {
    const both: string[] = [];
    for (const language of ["zh", "en"]) {
      pref.selected = language;
      w.shown = [];
      const card = await w.push({
        kind,
        room,
        minutes,
        asks,
        say,
        title: "PRIVATE",
        body: "PRIVATE",
        url: "PRIVATE",
      });
      // Engines differ here: "Dec 29, 01:42" and "Dec 29 at 01:42".
      both.push(card.title + "\n" + card.body.replace(/(Dec \d+), /, "$1 at "));
    }
    return both;
  };
  const name = "样本核对",
    step = { n: 2, of: 5, text: "整理 A03" },
    until = +new Date(2026, 11, 28, 16, 42),
    tomorrow = +new Date(2026, 11, 29, 1, 42);
  const cards: [string, object, string, string][] = [
    [
      "waiting",
      { open: true, name, ask: "选哪一种？", pick: "保留" },
      "等你回复 · 样本核对\n选哪一种？\nOMP 推荐：保留",
      "Reply needed · 样本核对\n选哪一种？\nOMP suggests: 保留",
    ],
    [
      "waiting",
      { name, tool: "bash", line: "Compare formats" },
      "等你批准 · 样本核对\n想运行 bash。OMP 说明：Compare formats\n请到 Mac 上核对命令后再批准。",
      "Approval needed · 样本核对\nWants to run bash. OMP says: Compare formats\nCheck the command on your Mac before approving.",
    ],
    [
      "waiting",
      { name, tool: "bash" },
      "等你批准 · 样本核对\n想运行 bash。\n请到 Mac 上核对命令后再批准。",
      "Approval needed · 样本核对\nWants to run bash.\nCheck the command on your Mac before approving.",
    ],
    [
      "waiting",
      { open: true, name },
      "等你回复 · 样本核对\n打开 Pocket 看题目。",
      "Reply needed · 样本核对\nOpen Pocket to read it.",
    ],
    // A suggestion without its question would be a riddle.
    [
      "waiting",
      { open: true, name, pick: "保留" },
      "等你回复 · 样本核对\n打开 Pocket 看题目。",
      "Reply needed · 样本核对\nOpen Pocket to read it.",
    ],
    ["waiting", {}, "等你处理\n请到 Mac 上处理。", "Needs you\nContinue on your Mac."],
    [
      "progress",
      { name, step, line: "读完了。" },
      "已运行 12 分钟 · 样本核对\n第 2/5 步：整理 A03\n读完了。",
      "12 min in · 样本核对\nStep 2/5: 整理 A03\n读完了。",
    ],
    ["progress", {}, "已运行 12 分钟\n还在运行。", "12 min in\nStill running."],
    [
      "progress",
      { name, step, still: 60, minutes: 90 },
      "已运行 90 分钟 · 样本核对\n第 2/5 步：整理 A03\n已 60 分钟没有新进展",
      "90 min in · 样本核对\nStep 2/5: 整理 A03\nNothing new for 60 min",
    ],
    [
      "progress",
      { name, still: 1500, minutes: 1600, line: "读完了。" },
      "已运行 1600 分钟 · 样本核对\n已 1500 分钟没有新进展",
      "1600 min in · 样本核对\nNothing new for 1500 min",
    ],
    [
      "finished",
      { name, line: "整理好了。" },
      "已完成 · 样本核对\n整理好了。",
      "Done · 样本核对\n整理好了。",
    ],
    [
      "finished",
      { asks: true, name, line: "整理好了。", ask: "要剔除吗？" },
      "等你回复 · 样本核对\n要剔除吗？\n整理好了。",
      "Reply needed · 样本核对\n要剔除吗？\n整理好了。",
    ],
    [
      "finished",
      { asks: true, name, line: "整理好了。" },
      "等你回复 · 样本核对\n打开 Pocket 看题目。\n整理好了。",
      "Reply needed · 样本核对\nOpen Pocket to read it.\n整理好了。",
    ],
    [
      "finished",
      { asks: true, name, line: "整理好了。", ask: "要剔除吗？", left: 1, note: "检查通过了。" },
      "等你回复 · 样本核对\n要剔除吗？\n整理好了。\n后台还有 1 项在跑\n补充：检查通过了。",
      "Reply needed · 样本核对\n要剔除吗？\n整理好了。\n1 background task still running\nAlso: 检查通过了。",
    ],
    [
      "finished",
      { name, line: "整理好了。", left: 2 },
      "已完成 · 样本核对\n整理好了。\n后台还有 2 项在跑",
      "Done · 样本核对\n整理好了。\n2 background tasks still running",
    ],
    [
      "finished",
      { name, line: "整理好了。", note: "检查通过了。" },
      "已完成 · 样本核对\n整理好了。\n补充：检查通过了。",
      "Done · 样本核对\n整理好了。\nAlso: 检查通过了。",
    ],
    ["finished", {}, "已完成\n打开 Pocket 查看结果。", "Done\nOpen Pocket to see the result."],
    [
      "review",
      { name },
      "等你验收 · 样本核对\n改稿回来了。",
      "Ready for review · 样本核对\nThe revision is back.",
    ],
    [
      "review",
      { name, line: "三处已改好。" },
      "等你验收 · 样本核对\n改稿回来了。\n三处已改好。",
      "Ready for review · 样本核对\nThe revision is back.\n三处已改好。",
    ],
    [
      "failed",
      { name, why: "login", step },
      "失败 · 样本核对\n模型登录失效，请到 Mac 上重新登录\n停在第 2/5 步：整理 A03",
      "Failed · 样本核对\nModel sign-in expired. Sign in again on your Mac\nStopped at step 2/5: 整理 A03",
    ],
    [
      "failed",
      { why: "quota", until },
      "失败\n模型额度用完了，约 16:42 恢复",
      "Failed\nModel quota used up. Back around 16:42",
    ],
    [
      "failed",
      { why: "quota", until: tomorrow },
      "失败\n模型额度用完了，约 12月29日 01:42 恢复",
      "Failed\nModel quota used up. Back around Dec 29 at 01:42",
    ],
    [
      "failed",
      { why: "quota" },
      "失败\n模型额度用完了，可以换一个已登录的模型",
      "Failed\nModel quota used up. You can switch to another signed-in model",
    ],
    // Already back by the time the phone gets it.
    [
      "failed",
      { why: "quota", until: until - 4 * 3600_000 },
      "失败\n模型额度用完了，可以换一个已登录的模型",
      "Failed\nModel quota used up. You can switch to another signed-in model",
    ],
    [
      "failed",
      { why: "busy" },
      "失败\n模型服务繁忙，多次重试没成功，可以稍后再发一次",
      "Failed\nThe model service stayed busy after several retries. Try again later",
    ],
    [
      "failed",
      { why: "network" },
      "失败\nMac 连不上模型，请检查 Mac 的网络",
      "Failed\nYour Mac cannot reach the model. Check its network",
    ],
    [
      "failed",
      { why: "context" },
      "失败\n对话太长，模型收不下，请压缩上下文或开新会话",
      "Failed\nThe conversation is too long for the model. Compact it or start a new session",
    ],
    ...(["other", "constructor", undefined].map((why) => [
      "failed",
      { why },
      "失败\nOMP 没能完成这一轮，请打开 Pocket 查看",
      "Failed\nOMP could not finish this turn. Open Pocket for details",
    ]) as [string, object, string, string][]),
    [
      "stopped",
      { name, step },
      "已停止 · 样本核对\n停在第 2/5 步：整理 A03",
      "Stopped · 样本核对\nStopped at step 2/5: 整理 A03",
    ],
    ["stopped", {}, "已停止\n这一轮已停止。", "Stopped\nThis turn was stopped."],
    [
      "test",
      {},
      "通知已开启\n以后会写明会话、步骤和结果。",
      "Notifications on\nAlerts will name the session, the step and the result.",
    ],
  ];
  for (const [kind, say, zh, en] of cards) expect([kind, ...(await said(kind, say))]).toEqual([kind, zh, en]);
  // Late, and with others that nobody has opened. The date is there only when it was another day.
  const late = async (selected: string, at: number, more?: number) => {
    pref.selected = selected;
    w.shown = [];
    return (await w.push({ kind: "finished", room, at, more, say: { line: "整理好了。" } })).body;
  };
  const today = +new Date(2026, 11, 28, 14, 5);
  expect(await late("zh", today, 2)).toBe("整理好了。\n14:05 · 另有 2 条没看");
  expect(await late("en", today, 2)).toBe("整理好了。\n14:05 · 2 more to see");
  expect(await late("zh", today)).toBe("整理好了。\n14:05");
  expect(await late("zh", Date.now(), 1)).toBe("整理好了。\n另有 1 条没看");
  expect(await late("zh", +new Date(2026, 11, 27, 22, 0))).toBe("整理好了。\n12月27日 22:00");
  // Wrong types, control characters and extra fields change nothing.
  await said("finished", {
    name: 4,
    line: { a: "PRIVATE" },
    note: ["PRIVATE"],
    ask: ["PRIVATE"],
    left: "PRIVATE",
    step: "PRIVATE",
    text: "PRIVATE",
  });
  await said("progress", { still: "PRIVATE", step: { n: "PRIVATE", of: 5, text: "PRIVATE" } });
  expect((await said("finished", { line: "a\u202eb\nc" }))[0]).toBe("已完成\na b c");
  expect(JSON.stringify(events)).not.toContain("PRIVATE");
});
