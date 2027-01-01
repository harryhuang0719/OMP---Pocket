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
import { PushRegistry, holdFor, retryIn, subscription, type Tie } from "../src/push.ts";
import { Deliveries, bindProject } from "../src/deliveries.ts";
import { Session } from "../src/session.ts";
import { marks, merge, updates } from "../src/sync.ts";
import { bulkSize } from "../src/transfer.ts";
import { sessionCode, waitingKey, type Owner } from "../src/waiting-types.ts";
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
    sent: { at: number; to: string; headers: Headers; payload: any }[] = [],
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
      async (to, init) => {
        const payload = JSON.parse(unseal(Buffer.from(init.body as Uint8Array), pair, auth));
        sent.push({ at: now, to, headers: new Headers(init.headers), payload });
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
    event(
      kind: Activity["kind"],
      room: string,
      more: Partial<Activity> & { target?: string } = {},
      tie?: Tie,
    ) {
      t.revision++;
      t.registry.notify(
        // A run is reported when it starts. Everything else here comes a minute into it.
        {
          kind,
          room,
          seq: t.revision,
          start: now - (kind === "started" ? 0 : minute),
          at: now,
          steps: 1,
          ...more,
        },
        () => t.visible,
        undefined,
        () => ({ name: "样本核对", line: t.line }),
        t.revision,
        tie,
      );
      return Bun.sleep(1);
    },
    // A reply of this Codex session that was finished 20 s ago and has just come into the list.
    reply(
      session: string,
      state: "finished" | "failed" | "question" = "finished",
      words: () => object = () => ({ name: "账本对账", line: "对完了。" }),
    ) {
      t.revision++;
      const who = sessionCode("codex", session),
        key = waitingKey("codex", session, String(t.revision)),
        at = now - 20_000;
      t.registry.about({ who, key, state, at }, () => t.visible, words, t.revision);
      return Bun.sleep(1).then(() => ({ who, key, at }));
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
// The owner at this computer, as the service tells the registry of him: what may rest waits while he
// is here. `seen`: the sessions whose reply he has looked at on this computer.
function atMac(t: ReturnType<typeof pusher>) {
  const o = {
    owner: "here" as Owner,
    last: 0,
    seen: new Set<string>(),
    asked: [] as unknown[][],
    comes() {
      o.owner = "here";
    },
    leaves() {
      // Just now, so that what comes in the same second comes after him.
      if (o.owner === "here") o.last = t.now() - 1;
      o.owner = "away";
    },
    // The service does this at its start, so a test repeats it after a restart.
    join() {
      t.registry.rests = (...args) => {
        o.asked.push(args);
        return o.seen.has(args[0]) ? "drop" : o.owner === "away" ? "send" : "hold";
      };
      t.registry.here = () => o.owner === "here";
      t.registry.lastHere = () => (o.owner === "here" ? t.now() : o.last);
    },
  };
  o.join();
  return o;
}
const resting = (who = sessionCode("omp", crypto.randomUUID())): Tie => ({ who, rest: true });
const rooms = (t: ReturnType<typeof pusher>) => t.sent.map((r) => r.payload.room);
test("a result rests while the owner is at this computer, and rings once when he leaves", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t),
      tie = resting(),
      room = crypto.randomUUID(),
      target = crypto.randomUUID(),
      at = t.now();
    await t.event("finished", room, { target }, tie);
    await t.pass(40 * minute);
    expect(t.sent).toHaveLength(0);
    expect(o.asked.at(-1)).toEqual([tie.who, at, target]);
    // Nobody knows where he is, as right after a wake: it still waits.
    o.owner = "unknown";
    await t.pass(minute);
    expect(t.sent).toHaveLength(0);
    // No try was counted while it waited: without a network the second one comes after 5 s.
    t.answers.push("none", "none", "none");
    o.leaves();
    await t.pass(7000);
    expect(t.times()).toEqual([0, 5]);
    // He is back before the third one. What was refused while he was out does not ring now, and the
    // pauses go on where they were.
    o.comes();
    await t.pass(10 * minute);
    expect(t.sent).toHaveLength(2);
    o.leaves();
    await t.pass(60 * minute);
    expect(t.sent).toHaveLength(4);
    expect(t.sent[3].at - t.sent[2].at).toBe(30_000);
    expect(t.sent[3].payload).toMatchObject({ kind: "finished", room, target, at });
    // How long it rested is nobody's business.
    expect(t.sent.map((r) => r.headers.get("ttl"))).toEqual(Array(4).fill("86400"));
    // And what stands for the session stays here.
    for (const { payload, headers } of t.sent)
      for (const secret of [tie.who, tie.who.replaceAll("-", "")])
        expect(JSON.stringify([payload, ...headers])).not.toContain(secret);
  }));
test("what could not leave at once after a long rest is tried again as soon as any other alert", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t);
    await t.event("finished", crypto.randomUUID(), {}, resting());
    await t.pass(61 * minute);
    t.answers.push("none", "none");
    o.leaves();
    await t.pass(7000);
    expect(t.times()).toEqual([0, 5]);
    o.comes();
    await t.pass(61 * minute);
    // Each time he leaves the computer may be about to sleep. The pauses go on where they were.
    t.sent.length = 0;
    t.answers.push(...Array(70).fill("none"));
    o.leaves();
    await t.pass(100_000);
    expect(t.times()).toEqual([0, 30, 90]);
    // After an hour without a network it is in no hurry any more.
    await t.pass(90 * minute);
    expect(t.times().at(-1)! - t.times().at(-2)!).toBe(300);
    // The same when he was here again before that try was over.
    let fail = () => {};
    t.registry.seen(t.id, t.revision);
    o.comes();
    await t.event("finished", crypto.randomUUID(), {}, resting());
    await t.pass(61 * minute);
    t.sent.length = t.answers.length = 0;
    t.answers.push(new Promise((_, no) => (fail = () => no(new TypeError("offline")))));
    o.leaves();
    await t.pass(1000);
    o.comes();
    await t.pass(1000);
    fail();
    await Bun.sleep(1);
    o.leaves();
    await t.pass(minute);
    expect(t.times()).toEqual([0, 6]);
  }));
test("what rested for a day is gone, and waiting does not make that day longer", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t),
      later = crypto.randomUUID();
    await t.event("finished", crypto.randomUUID(), {}, resting());
    await t.pass(60 * minute);
    await t.event("failed", later, {}, resting());
    await t.pass(23 * 60 * minute + minute);
    o.leaves();
    await t.pass(minute);
    expect(rooms(t)).toEqual([later]);
    expect(t.sent[0].payload).toMatchObject({ kind: "failed" });
    expect(t.sent[0].payload.more).toBeUndefined();
  }));
test("progress that may take the place of a result that rested does not tell for how long it did", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t);
    t.registry.configure(t.id, "all", t.sub);
    await t.event("finished", crypto.randomUUID(), {}, resting());
    await t.pass(47 * minute);
    o.leaves();
    await t.pass(10 * minute);
    await t.event("progress", crypto.randomUUID(), { hold: 30 * minute });
    expect(t.sent.map((r) => [r.payload.kind, r.headers.get("ttl")])).toEqual([
      ["finished", "86400"],
      ["progress", "86400"],
    ]);
  }));
test("a question, an approval, an interruption and a revision ring at this computer as well", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t),
      tie = resting();
    await t.event("waiting", crypto.randomUUID(), {}, resting());
    await t.event("stopped", crypto.randomUUID(), { cut: true }, resting());
    // A session that no list on this computer can show.
    await t.event("finished", crypto.randomUUID(), {}, { who: tie.who, rest: false });
    await t.event("finished", crypto.randomUUID());
    expect(t.sent.map((r) => r.payload.kind)).toEqual(["waiting", "stopped", "finished", "finished"]);
    // The revision one phone waits for is no more than a result for the other.
    const other = t.dev.list().find((d) => d.id !== t.id)!.id,
      room = crypto.randomUUID();
    t.registry.configure(other, "important", { ...t.sub, endpoint: t.sub.endpoint + "2" });
    t.registry.notify(
      { kind: "finished", room, seq: 1, start: t.now(), at: t.now(), steps: 1 },
      () => false,
      { device: t.id, link: crypto.randomUUID() },
      undefined,
      1,
      tie,
    );
    await Bun.sleep(1);
    await t.pass(minute);
    expect(t.sent.slice(4).map((r) => [r.payload.kind, r.to])).toEqual([["review", t.sub.endpoint]]);
    o.leaves();
    await t.pass(minute);
    expect(t.sent.slice(5).map((r) => [r.payload.kind, r.to])).toEqual([["finished", t.sub.endpoint + "2"]]);
  }));
test("what was seen on this computer neither rings nor counts, whether it rested or not", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t),
      [read, left] = [resting(), resting()],
      room = crypto.randomUUID();
    await t.event("finished", crypto.randomUUID(), {}, read);
    await t.pass(minute);
    await t.event("finished", room, {}, left);
    await t.pass(minute);
    o.seen.add(read.who);
    await t.pass(1000);
    o.leaves();
    await t.pass(minute);
    expect(rooms(t)).toEqual([room]);
    expect(t.sent[0].payload.more).toBeUndefined();
    const more = async () => {
      await t.event("waiting", crypto.randomUUID());
      return t.sent.at(-1)!.payload.more;
    };
    expect(await more()).toBe(1);
    // He reads that one as well, later and here. The phone has one of them less to tell of.
    o.seen.add(left.who);
    await t.pass(1000);
    expect(await more()).toBe(1);
    // Seen is seen, also for one that never rested: he was out, the first try failed, and he has read
    // it here or on another device before the next.
    const plain = resting();
    t.answers.push("none");
    await t.event("finished", crypto.randomUUID(), {}, plain);
    o.seen.add(plain.who);
    const count = t.sent.length;
    await t.pass(minute);
    expect(t.sent).toHaveLength(count);
    expect(await more()).toBe(2);
  }));
test("where nobody tells of the owner, a result that never rested goes its way whatever the list says", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      plain = resting();
    t.registry.rests = () => "drop";
    t.answers.push("none");
    await t.event("finished", crypto.randomUUID(), {}, plain);
    const count = t.sent.length;
    await t.pass(minute);
    expect(t.sent).toHaveLength(count + 1);
  }));
test("what he has read here neither rings nor counts, also when it never rested", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t),
      tie = resting();
    o.leaves();
    const { who } = await t.reply("one");
    await t.event("finished", crypto.randomUUID(), {}, tie);
    await t.pass(minute);
    o.comes();
    o.seen.add(who);
    o.seen.add(tie.who);
    await t.pass(1000);
    await t.event("waiting", crypto.randomUUID());
    expect(t.sent.at(-1)!.payload.more).toBeUndefined();
    // The network was away when it came, and the menu showed it in the second he came back.
    t.registry.seen(t.id, t.revision, 0);
    o.leaves();
    t.answers.push("none");
    const late = resting();
    await t.event("finished", crypto.randomUUID(), {}, late);
    const count = t.sent.length;
    o.comes();
    o.seen.add(late.who);
    await t.pass(60 * minute);
    expect(t.sent).toHaveLength(count);
  }));
test("without an app that tells of him, a Codex reply that he has read meanwhile rings no more", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t);
    o.leaves();
    t.registry.lastHere = () => undefined;
    t.answers.push("none");
    const { who } = await t.reply("one");
    o.seen.add(who);
    await t.pass(60 * minute);
    expect(t.sent).toHaveLength(1);
  }));
test("only a computer that can tell where its owner is says that alerts may rest", () =>
  inFolder(async (root) => {
    const t = pusher(root);
    expect(t.registry.config(t.id)).not.toHaveProperty("rests");
    t.registry.mac = true;
    expect(t.registry.config(t.id)).toMatchObject({ mode: "important", rests: true });
  }));
test("whoever goes on with a session on this computer has read what rests, also after a new link", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t),
      tie = resting(),
      [room, linked] = [crypto.randomUUID(), crypto.randomUUID()];
    const leaves = async () => {
      t.sent.length = 0;
      o.leaves();
      await t.pass(minute);
      o.comes();
      return rooms(t);
    };
    await t.event("finished", room, {}, tie);
    await t.event("started", room, {}, tie);
    expect(await leaves()).toEqual([]);
    // OMP went on by itself: nobody has read anything.
    await t.event("finished", room, {}, tie);
    await t.event("started", room, { own: true }, tie);
    expect(await leaves()).toEqual([room]);
    // The window was linked anew in between, so its session has another number.
    await t.event("finished", room, {}, tie);
    await t.event("started", linked, { own: true }, tie);
    await t.event("started", crypto.randomUUID(), {}, resting());
    expect(await leaves()).toEqual([room]);
    await t.event("finished", room, {}, tie);
    await t.event("started", linked, {}, tie);
    expect(await leaves()).toEqual([]);
    // Nobody can say which session that is, but it is the same link.
    await t.event("finished", room, {}, tie);
    await t.event("started", room);
    expect(await leaves()).toEqual([]);
    // A newer result takes the place of the one that rests. So does a question, which rings at once.
    await t.event("finished", room, {}, tie);
    await t.event("finished", linked, {}, tie);
    expect(await leaves()).toEqual([linked]);
    expect(t.sent[0].payload.more).toBeUndefined();
    t.registry.seen(t.id, t.revision);
    await t.event("finished", room, {}, tie);
    t.sent.length = 0;
    await t.event("waiting", linked, {}, tie);
    expect(rooms(t)).toEqual([linked]);
    expect(await leaves()).toEqual([]);
  }));
test("a run that began before the result that rests is no sign that anybody has read it", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t),
      tie = resting(),
      [room, linked] = [crypto.randomUUID(), crypto.randomUUID()],
      at = t.now();
    await t.event("finished", room, {}, tie);
    await t.pass(minute);
    // After a new link nobody can say who began that run. This one was there before the result.
    await t.event("started", linked, { start: at - 3001 }, tie);
    o.leaves();
    await t.pass(minute);
    expect(rooms(t)).toEqual([room]);
    // A result is told a moment after it came, so the next run may have begun before that.
    for (const start of [-3000, minute]) {
      o.comes();
      const at = t.now();
      await t.event("finished", room, {}, tie);
      await t.pass(minute);
      await t.event("started", linked, { start: at + start }, tie);
      o.leaves();
      await t.pass(minute);
      expect(t.sent).toHaveLength(1);
    }
  }));
test("a revision that comes back after a new link takes the place of the result that rests", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t),
      [tie, other] = [resting(), resting()],
      linked = crypto.randomUUID(),
      review = { device: t.id, link: crypto.randomUUID() };
    await t.event("finished", crypto.randomUUID(), {}, other);
    await t.event("finished", crypto.randomUUID(), {}, tie);
    await t.pass(minute);
    t.registry.ready(linked, review, () => false, undefined, ++t.revision, tie.who);
    await Bun.sleep(1);
    expect(t.sent.map((r) => [r.payload.kind, r.payload.room])).toEqual([["review", linked]]);
    // Only the other session is left to tell of.
    o.leaves();
    await t.pass(minute);
    expect(t.sent).toHaveLength(2);
    expect(t.sent[1].payload.more).toBe(1);
    expect(JSON.stringify(t.sent.map((r) => [r.payload, ...r.headers]))).not.toContain(tie.who);
  }));
test("a session that its owner closed at this computer needs nobody, on any device", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t),
      other = t.dev.list().find((d) => d.id !== t.id)!.id,
      [closed, kept] = [resting(), resting()],
      room = crypto.randomUUID();
    t.registry.configure(other, "important", { ...t.sub, endpoint: t.sub.endpoint + "2" });
    await t.event("finished", crypto.randomUUID(), {}, closed);
    await t.event("finished", room, {}, kept);
    t.registry.forget(closed.who);
    expect(JSON.parse(readFileSync(join(root, "notifications.secret"), "utf8")).reminders).toHaveLength(2);
    o.leaves();
    await t.pass(minute);
    expect(t.sent.map((r) => [r.payload.room, r.payload.more, r.to])).toEqual([
      [room, undefined, t.sub.endpoint],
      [room, undefined, t.sub.endpoint + "2"],
    ]);
    // One that never rested is on its way, and stays there.
    const plain = resting();
    t.answers.push("none", "none");
    await t.event("finished", crypto.randomUUID(), {}, plain);
    t.registry.forget(plain.who);
    await t.pass(minute);
    expect(t.sent).toHaveLength(6);
  }));
test("a session he closed here counts no more, also when its result has rung", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t),
      tie = resting();
    await t.event("finished", crypto.randomUUID(), {}, tie);
    o.leaves();
    await t.pass(minute);
    o.comes();
    t.registry.forget(tie.who);
    await t.event("waiting", crypto.randomUUID());
    expect(t.sent.at(-1)!.payload.more).toBeUndefined();
  }));
// Linux, a computer without the menu bar app, or one whose app is from before: nothing ever rests there.
test("where nobody tells of the owner, alerts of sessions in the list go out as they always did", async () => {
  const story = async (tie: (who: string, kind: string) => Tie | undefined) => {
    let log: unknown[] = [];
    await inFolder(async (root) => {
      const t = pusher(root),
        who = ["a", "b", "c"].map((id) => sessionCode("omp", id)),
        // Each link of a session has its own number. So that two runs can be compared, they are fixed.
        link = (n: number) => String(n).padStart(8, "0") + "-0000-4000-8000-000000000000",
        seen = new Set<string>();
      const join = () => {
        t.registry.rests = (w) => (seen.has(w) ? "drop" : "send");
        t.registry.here = () => false;
        t.registry.lastHere = () => undefined;
      };
      const say = (kind: Activity["kind"], s: number, n: number, more: Partial<Activity> = {}) =>
        t.event(kind, link(n), more, tie(who[s], kind));
      join();
      t.registry.configure(t.id, "all", t.sub);
      // A network that is gone for a while, results that follow each other, a new link, a row that was
      // seen in the list, a question, an interruption, progress, and a restart with two still unsent.
      t.answers.push("none", "none", "none", "none");
      await say("finished", 0, 1);
      await say("failed", 1, 2);
      seen.add(who[1]);
      await t.pass(20_000);
      await say("started", 0, 3);
      await say("finished", 0, 3, { asks: true });
      await say("progress", 2, 4, { hold: 30 * minute });
      await say("finished", 0, 3, { adds: true });
      await say("started", 0, 5);
      await say("finished", 0, 5);
      seen.add(who[0]);
      await t.pass(5 * minute);
      await say("waiting", 2, 4);
      await say("resumed", 2, 4);
      await say("stopped", 2, 4);
      await say("stopped", 2, 6, { cut: true });
      t.answers.push(status(503), "none", status(400));
      await say("finished", 1, 7);
      await say("finished", 2, 8, { asks: true });
      await say("failed", 0, 9);
      t.restart();
      join();
      await say("started", 1, 10);
      await t.pass(60 * minute);
      await say("progress", 1, 10, { hold: 30 * minute });
      log = t.sent.map((r) => [r.at - t.now(), r.payload, r.headers.get("ttl"), r.headers.get("topic")]);
    });
    return log;
  };
  const before = await story(() => undefined);
  expect(before.length).toBeGreaterThan(14);
  const after = await story((who, kind) => ({ who, rest: kind === "finished" || kind === "failed" }));
  const plain = (log: unknown) => JSON.parse(JSON.stringify(log));
  expect(plain(after)).toEqual(plain(before));
});
test("a plain stop and progress are nothing to ring for while the owner is at this computer", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t),
      tie = resting(),
      [room, linked, other] = [1, 2, 3].map(() => crypto.randomUUID()),
      missed: string[] = [];
    const kinds = () => t.sent.splice(0).map((r) => r.payload.kind);
    t.registry.missed = (id) => missed.push(id);
    t.registry.configure(t.id, "all", t.sub);
    // He stopped it himself. What was there for that session before goes with it, as ever.
    await t.event("waiting", room);
    expect(kinds()).toEqual(["waiting"]);
    await t.event("stopped", room);
    await t.pass(minute);
    expect(kinds()).toEqual([]);
    await t.event("waiting", other);
    expect(t.sent[0].payload.more).toBeUndefined();
    await t.event("resumed", other);
    expect(kinds()).toEqual(["waiting"]);
    await t.event("finished", room, {}, tie);
    await t.event("stopped", linked, {}, tie);
    o.leaves();
    await t.pass(minute);
    expect(kinds()).toEqual([]);
    // Progress is then as if a page were in front: nobody got it, so the next one need not wait.
    o.comes();
    await t.event("progress", other, { hold: 30 * minute });
    expect([kinds(), missed.splice(0)]).toEqual([[], [other]]);
    // OMP that was closed in the middle of a run, and everything once he is out or nobody knows.
    await t.event("stopped", room, { cut: true });
    expect(kinds()).toEqual(["stopped"]);
    for (const owner of ["unknown", "away"] as const) {
      o.owner = owner;
      await t.event("stopped", room);
      await t.event("progress", other, { hold: 30 * minute });
      expect(kinds()).toEqual(["stopped", "progress"]);
    }
    expect(missed).toEqual([]);
  }));
test("a stop at this computer makes the earlier alert go on every device", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t),
      tie = resting(),
      room = crypto.randomUUID(),
      other = t.dev.list().find((d) => d.id !== t.id)!.id;
    t.registry.configure(other, "important", { ...t.sub, endpoint: t.sub.endpoint + "2" });
    await t.event("finished", room, {}, tie);
    await t.event("stopped", room, {}, tie);
    o.leaves();
    await t.pass(minute);
    expect(t.sent).toHaveLength(0);
  }));
// Results of this many sessions, a minute apart, that rest while he is here.
async function restingResults(t: ReturnType<typeof pusher>, count: number) {
  const list: string[] = [];
  for (let i = 0; i < count; i++) {
    list.push(crypto.randomUUID());
    await t.event("finished", list[i], {}, resting());
    await t.pass(minute);
  }
  return list;
}
const told = (t: ReturnType<typeof pusher>) => t.sent.map((r) => [r.payload.room, r.payload.more]);
test("what rested together rings once on each device, and the newest speaks for the others", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t),
      [, , newest] = await restingResults(t, 3);
    // What rests is nothing the phone could know of yet.
    const approval = crypto.randomUUID();
    await t.event("waiting", approval);
    expect(told(t)).toEqual([[approval, undefined]]);
    await t.event("resumed", approval);
    t.sent.length = 0;
    const other = t.dev.list().find((d) => d.id !== t.id)!.id;
    t.registry.configure(other, "important", { ...t.sub, endpoint: t.sub.endpoint + "2" });
    const [late] = await restingResults(t, 1);
    o.leaves();
    await t.pass(60 * minute);
    expect(t.sent.map((r) => [r.to, r.payload.room, r.payload.more])).toEqual([
      [t.sub.endpoint, late, 3],
      [t.sub.endpoint + "2", late, undefined],
    ]);
    expect(late).not.toBe(newest);
    // They count as told from then on.
    t.sent.length = 0;
    await t.event("waiting", approval);
    expect(t.sent.map((r) => r.payload.more)).toEqual([4, 1]);
  }));
test("nothing that rested is lost with the newest of it, and nothing goes past it", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t);
    // The push service will never take the newest one. The one before it speaks for the rest.
    let [first, second, third] = await restingResults(t, 3);
    t.answers.push(status(413));
    o.leaves();
    await t.pass(60 * minute);
    expect(told(t)).toEqual([
      [third, 2],
      [second, 1],
    ]);
    // No network: the newest is tried again, and no other one rings in between.
    o.comes();
    t.registry.seen(t.id, t.revision);
    t.sent.length = 0;
    [first, second] = await restingResults(t, 2);
    t.answers.push("none", "none", status(503));
    o.leaves();
    await t.pass(30_000);
    expect(t.times()).toEqual([0, 5, 20]);
    expect(told(t)).toEqual(Array(3).fill([second, 1]));
    // He was here again meanwhile, and a newer one rested. It goes at once and speaks for all.
    o.comes();
    [third] = await restingResults(t, 1);
    o.leaves();
    await t.pass(60 * minute);
    expect(told(t).slice(3)).toEqual([[third, 2]]);
    expect(first).not.toBe(second);
  }));
test("an addition that alone would make no sound does not silence what rested with it", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t),
      w = worker(),
      [one, two] = [resting(), resting()],
      [first, other] = [crypto.randomUUID(), crypto.randomUUID()];
    const leaves = async () => {
      const count = t.sent.length;
      o.leaves();
      await t.pass(minute);
      expect(t.sent).toHaveLength(count + 1);
      setSystemTime(t.now());
      return [(await w.push(t.sent.at(-1)!.payload)).silent, t.sent.at(-1)!.payload.more];
    };
    // The result rang while he was out, and its card is still on the phone.
    await t.event("finished", first, {}, one);
    expect(await leaves()).toEqual([undefined, undefined]);
    o.comes();
    await t.event("finished", other, {}, two);
    await t.pass(minute);
    await t.event("finished", first, { adds: true }, one);
    expect(await leaves()).toEqual([undefined, 1]);
    // He has seen it in Pocket on that phone.
    t.registry.seen(t.id, t.revision, 0);
    o.comes();
    await t.event("finished", first, {}, one);
    await t.pass(minute);
    t.registry.seen(t.id, t.revision, 0);
    await t.event("finished", other, {}, two);
    await t.pass(minute);
    await t.event("finished", first, { adds: true }, one);
    expect(await leaves()).toEqual([undefined, 1]);
    // Alone it stays quiet.
    t.registry.seen(t.id, t.revision, 0);
    o.comes();
    await t.pass(minute);
    await t.event("finished", first, { adds: true }, one);
    expect(await leaves()).toEqual([true, undefined]);
  }));
test("what rested and would make no sound alone makes none together either, and nothing else is silenced by it", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t),
      w = worker(),
      [one, two] = [resting(), resting()],
      [first, other] = [crypto.randomUUID(), crypto.randomUUID()];
    const main = (room: string, tie: Tie) => t.event("finished", room, {}, tie),
      adds = (room: string, tie: Tie) => t.event("finished", room, { adds: true }, tie),
      sees = () => t.registry.seen(t.id, t.revision, 0);
    const leaves = async (...list: (() => unknown)[]) => {
      o.comes();
      for (const comes of list) {
        await comes();
        await t.pass(minute);
      }
      const count = t.sent.length;
      o.leaves();
      await t.pass(minute);
      expect(t.sent).toHaveLength(count + 1);
      setSystemTime(t.now());
      return [(await w.push(t.sent.at(-1)!.payload)).silent, t.sent.at(-1)!.payload.more];
    };
    expect(await leaves(() => main(first, one))).toEqual([undefined, undefined]);
    // The card of its result is still on the phone.
    expect(await leaves(() => adds(first, one))).toEqual([true, undefined]);
    // He saw both results in Pocket.
    const both = [() => main(first, one), () => main(other, two), sees];
    expect(
      await leaves(
        ...both,
        () => adds(other, two),
        () => adds(first, one),
      ),
    ).toEqual([true, 1]);
    // He saw only that of the newest one.
    sees();
    expect(
      await leaves(
        () => main(first, one),
        sees,
        () => main(other, two),
      ),
    ).toEqual([undefined, undefined]);
    expect(
      await leaves(
        () => adds(other, two),
        () => adds(first, one),
      ),
    ).toEqual([undefined, 1]);
  }));
test("a Codex session renews its card also when its owner was not here since the start, on each device by what that one got", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t),
      other = t.dev.list().find((d) => d.id !== t.id)!.id,
      mains = async () => {
        const count = t.sent.length;
        await t.reply("one");
        await t.pass(minute);
        return t.sent.slice(count).map((r) => r.payload.main);
      };
    o.owner = "away";
    expect(t.registry.lastHere!()).toBe(0);
    expect(await mains()).toEqual([undefined]);
    expect(await mains()).toEqual([t.sent[0].payload.at]);
    t.registry.configure(other, "all", { ...t.sub, endpoint: t.sub.endpoint + "2" });
    expect(await mains()).toEqual([t.sent[0].payload.at, undefined]);
    // Alerts were off in between.
    t.registry.configure(t.id, "off", null);
    t.registry.configure(t.id, "all", t.sub);
    expect((await mains()).map((main) => typeof main)).toEqual(["number", "undefined"]);
  }));
test("a Codex question after a reply that was only counted in another alert is news", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t),
      { show, hears } = codexPhone(t);
    o.leaves();
    expect(await hears("one", "question")).toBe("rings");
    o.owner = "unknown";
    await t.reply("one");
    await t.pass(minute);
    await t.event("finished", crypto.randomUUID(), {}, resting());
    o.leaves();
    await t.pass(minute);
    expect([t.sent.at(-1)!.payload.more, await show()]).toEqual([1, "rings"]);
    expect(await hears("one", "question")).toBe("rings");
  }));
test("one of those that rested is still on its way: the others wait for its answer", () =>
  inFolder(async (root) => {
    let answer = (_: Response) => {};
    const t = pusher(root, [new Promise<Response>((r) => (answer = r))]),
      o = atMac(t),
      [first] = await restingResults(t, 1);
    o.leaves();
    await t.pass(1000);
    expect(told(t)).toEqual([[first, undefined]]);
    o.comes();
    const second = crypto.randomUUID();
    await t.event("finished", second, {}, resting());
    o.leaves();
    await t.pass(2000);
    expect(t.sent).toHaveLength(1);
    answer(status(503));
    await Bun.sleep(1);
    await t.pass(60 * minute);
    expect(told(t).slice(1)).toEqual([[second, 1]]);
  }));
test("a question that rested and was answered since is not told, nor counted", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t),
      [asked, other] = [crypto.randomUUID(), crypto.randomUUID()];
    t.registry.stands = (room) => room !== asked;
    await t.event("finished", asked, { asks: true }, resting());
    await t.pass(minute);
    await t.event("finished", other, { asks: true }, resting());
    o.leaves();
    await t.pass(minute);
    expect(told(t)).toEqual([[other, undefined]]);
    o.comes();
    await t.event("finished", asked, { asks: true }, resting());
    o.leaves();
    await t.pass(minute);
    expect(t.sent).toHaveLength(1);
  }));
test("when every place is taken, what rests makes room, and each device still rings once", () =>
  inFolder(async (root) => {
    const t = pusher(root, [status(503)]),
      o = atMac(t),
      file = join(root, "notifications.secret"),
      stored = (): string[] => JSON.parse(readFileSync(file, "utf8")).reminders.map((r: any) => r.room);
    // A question nobody has taken yet is the oldest. It gives its place to no result that can wait.
    const [question, sent] = [crypto.randomUUID(), crypto.randomUUID()];
    await t.event("waiting", question);
    await t.event("finished", sent);
    const list: string[] = [];
    const rest = async (count: number) => {
      for (let i = 0; i < count; i++) {
        list.push(crypto.randomUUID());
        await t.event("finished", list.at(-1)!, {}, resting());
      }
    };
    await rest(31);
    expect(stored()).toEqual([question, ...list]);
    await rest(2);
    expect(stored()).toEqual([question, ...list.slice(2)]);
    t.registry.configure(t.id, "off", null);
    t.registry.configure(t.id, "important", t.sub);

    t.sent.length = 0;
    add(t.dev);
    add(t.dev);
    const phones = t.dev.list().map((d, n) => {
      const sub = { ...t.sub, endpoint: t.sub.endpoint + n };
      t.registry.configure(d.id, "important", sub);
      return sub.endpoint;
    });
    const rooms = await restingResults(t, 9);
    o.leaves();
    await t.pass(60 * minute);
    expect(phones).toHaveLength(4);
    expect(t.sent.map((r) => [r.to, r.payload.room, r.payload.more]).sort()).toEqual(
      phones.map((to) => [to, rooms[8], 7]).sort(),
    );
  }));
test("what rests still rests after a restart, and what never did goes out as before", () =>
  inFolder(async (root) => {
    const file = join(root, "notifications.secret"),
      t = pusher(root),
      o = atMac(t),
      [first, second, plain, late] = [1, 2, 3, 4].map(() => crypto.randomUUID()),
      [one, two] = [resting(), resting()];
    const stored = () => JSON.parse(readFileSync(file, "utf8")).reminders;
    await t.event("finished", first, { asks: true }, one);
    expect(stored()).toMatchObject([{ room: first, asks: true, rested: true }]);
    await t.pass(minute);
    await t.event("failed", second, {}, two);
    t.answers.push("none");
    await t.event("finished", plain, {}, { ...resting(), rest: false });
    expect(stored().map((r: any) => [r.room, r.who, r.rest, r.rested])).toEqual([
      [first, one.who, true, true],
      [second, two.who, true, true],
      [plain, expect.any(String), undefined, undefined],
    ]);
    t.restart();
    t.sent.length = 0;
    o.join();
    // Until somebody has told where he is, nobody knows it.
    o.owner = "unknown";
    await t.pass(holdFor - 1000);
    expect(t.sent).toHaveLength(0);
    await t.pass(30 * minute);
    expect(told(t)).toEqual([[plain, undefined]]);
    o.comes();
    await t.pass(30 * minute);
    // He answers in the terminal. The window has another number since the restart.
    await t.event("started", crypto.randomUUID(), {}, one);
    await t.event("finished", late, {}, resting());
    t.restart();
    t.sent.length = 0;
    o.join();
    o.leaves();
    // A page that reconnects at once goes first, then the newest speaks for the others.
    await t.pass(holdFor - 1000);
    expect(t.sent).toHaveLength(0);
    await t.pass(60 * minute);
    expect(told(t)).toEqual([[late, 1]]);
    expect(t.sent[0].headers.get("ttl")).toBe("86400");
  }));
test("damage in what ties an alert to its session costs that alert its tie and nothing else", () =>
  inFolder(async (root) => {
    const file = join(root, "notifications.secret"),
      t = pusher(root),
      o = atMac(t),
      list = await restingResults(t, 6);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    saved.reminders.forEach((r: any, n: number) =>
      Object.assign(r, [{ who: "../x" }, { who: 7 }, { rest: "yes" }, { kind: "waiting" }, { rested: 1 }][n]),
    );
    saved.reminders[0].from = "omp";
    saved.reminders[0].renews = "yes";
    saved.reminders[1].renews = 1.5;
    writeFileSync(file, JSON.stringify(saved));
    t.restart();
    t.registry.asks = () => true;
    o.join();
    o.asked.length = 0;
    await t.pass(60 * minute);
    // Without its tie it is an alert like any other. The two whose tie is whole still rest.
    expect(rooms(t).sort()).toEqual(list.slice(0, 4).sort());
    expect(new Set(o.asked.map(([who]) => who)).size).toBe(2);
    for (const { payload } of t.sent)
      expect([payload.from, payload.main, payload.who]).toEqual([undefined, undefined, undefined]);
    o.leaves();
    await t.pass(60 * minute);
    expect(told(t).slice(4)).toEqual([[list[5], 5]]);
  }));
test("a reply of Codex is one card for its session, in the words of the list and for every device", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      other = t.dev.list().find((d) => d.id !== t.id)!.id,
      session = "01999999-aaaa-7bbb-8ccc-dddddddddddd";
    t.registry.configure(other, "all", { ...t.sub, endpoint: t.sub.endpoint + "2" });
    t.registry.reveal(t.id, true);
    const words = () => ({
      name: "账本对账",
      line: "差额写在 `/Users/example/out/a.xlsx`，见 https://x.example/?t=abc",
      ask: "要入账吗？",
      thread: session,
    });
    const { who, key, at } = await t.reply(session, "question", words);
    const fields = { kind: "finished", room: who, target: key, at, minutes: 0, asks: true, from: "codex" };
    expect(t.sent.map((r) => r.payload)).toEqual([
      { ...fields, say: { name: "账本对账", line: "差额写在 a.xlsx，见 …", ask: "要入账吗？" } },
      // Without the words it still says whose reply it is: that is the same for every one of them.
      fields,
    ]);
    expect(JSON.stringify(t.sent.map((r) => [r.payload, ...r.headers]))).not.toContain(session.slice(0, 8));
    for (const { headers } of t.sent) {
      expect(headers.get("topic")).toBe(who.replaceAll("-", "").slice(0, 32));
      expect([headers.get("urgency"), headers.get("ttl")]).toEqual(["high", "86400"]);
    }
    // A failed one, and one whose words cannot be read. The same card each time.
    t.sent.length = 0;
    await t.reply(session, "failed", () => {
      throw Error("no words");
    });
    expect(t.sent.map((r) => [r.payload.kind, r.payload.room, r.payload.asks, r.payload.say])).toEqual(
      Array(2).fill(["failed", who, undefined, undefined]),
    );
    expect(t.sent[0].payload.more).toBeUndefined();
    // The newer one takes the place of one that has not gone out yet.
    t.registry.configure(other, "off", null);
    t.sent.length = 0;
    t.answers.push("none");
    await t.reply(session);
    const last = await t.reply(session);
    await t.pass(60 * minute);
    expect(t.sent.map((r) => r.payload.target).slice(1)).toEqual([last.key]);
    // A page in front goes first, and has shown it after three seconds.
    t.visible = true;
    await t.reply(session);
    await t.pass(4000);
    t.registry.seen(t.id, t.revision);
    t.visible = false;
    await t.pass(60 * minute);
    expect(t.sent).toHaveLength(2);
    // The push service dropped this device.
    t.answers.push(status(410));
    await t.reply(session);
    await t.reply(session);
    await t.pass(60 * minute);
    expect(t.sent).toHaveLength(3);
  }));
test("only a page that has the row of a Codex reply has shown it", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t);
    await t.reply("one");
    await t.pass(minute);
    t.registry.seen(t.id, t.revision - 1);
    o.leaves();
    await t.pass(minute);
    expect(t.sent).toHaveLength(1);
  }));
test("a reply of Codex rests at this computer like a result of OMP, and both ring as one", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t),
      file = join(root, "notifications.secret");
    const { who, key, at } = await t.reply("one");
    await t.pass(minute);
    expect(o.asked.at(-1)).toEqual([who, at, key]);
    const gone = await t.reply("two");
    await restingResults(t, 1);
    const newest = await t.reply("three", "failed");
    expect(t.sent).toHaveLength(0);
    o.seen.add(gone.who);
    await t.pass(1000);
    expect(JSON.parse(readFileSync(file, "utf8")).reminders[0]).toMatchObject({
      room: who,
      who,
      target: key,
      from: "codex",
      rest: true,
      rested: true,
    });
    expect(readFileSync(file, "utf8")).not.toMatch(/账本|对完/);
    t.restart();
    o.join();
    o.leaves();
    await t.pass(60 * minute);
    expect(told(t)).toEqual([[newest.who, 2]]);
    expect(t.sent[0].payload).toMatchObject({ kind: "failed", from: "codex", target: newest.key });
  }));
// What the phone does with the next reply of a Codex session, minutes later: "rings" or "silent".
function codexPhone(t: ReturnType<typeof pusher>, w = worker()) {
  const show = async (payload = t.sent.at(-1)!.payload) => {
    setSystemTime(t.now());
    // The registry never takes the sound away itself: it cannot know what the phone shows.
    expect(payload.quiet).toBeUndefined();
    return (await w.push(payload)).silent ? "silent" : "rings";
  };
  return {
    w,
    show,
    async hears(session: string, state?: "question" | "failed") {
      const count = t.sent.length;
      await t.reply(session, state);
      await t.pass(3 * minute);
      expect(t.sent).toHaveLength(count + 1);
      return show();
    },
  };
}
test("a Codex session that goes on by itself while nobody is here renews its card without a sound", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t),
      { w, show, hears } = codexPhone(t);
    o.leaves();
    expect(await hears("one")).toBe("rings");
    for (let i = 0; i < 2; i++) expect(await hears("one")).toBe("silent");
    expect(w.shown).toHaveLength(1);
    expect(await hears("two")).toBe("rings");
    // A question or a failure is news after something else, and a plain result never is.
    expect(await hears("one", "question")).toBe("rings");
    expect(await hears("one", "question")).toBe("silent");
    expect(await hears("one", "failed")).toBe("rings");
    expect(await hears("one", "failed")).toBe("silent");
    expect(await hears("one")).toBe("silent");
    expect(await hears("one", "failed")).toBe("rings");
    expect(await hears("one", "question")).toBe("rings");
    expect(await hears("one")).toBe("silent");
    // He took the card away, so he may have read it. What comes now is a card that he can see.
    w.shown = [];
    expect(await hears("one")).toBe("rings");
    expect(await hears("one")).toBe("silent");
    // The phone had no network, and the push service kept only the last one for it.
    await t.reply("three");
    await t.pass(minute);
    expect(await hears("three")).toBe("rings");
    const topics = t.sent.slice(-2).map((r) => r.headers.get("topic"));
    expect(topics[0]).toBe(topics[1]);
    expect(await hears("three")).toBe("silent");
    // Nobody took the one before.
    t.answers.push(status(413));
    await t.reply("four");
    await t.pass(minute);
    await hears("four");
    expect(t.sent.at(-1)!.payload.main).toBeUndefined();
    // It stays so when it has to wait for a network and for a restart.
    t.answers.push("none");
    await t.reply("three");
    const tried = t.sent.length;
    t.restart();
    o.join();
    await t.pass(minute);
    expect(t.sent).toHaveLength(tried + 1);
    const { main, from } = t.sent.at(-1)!.payload;
    expect([main, from]).toEqual([t.sent.at(-2)!.payload.main, "codex"]);
    expect(main).toBeNumber();
    expect(await show()).toBe("silent");
    // A card of yesterday is not renewed.
    await t.pass(24 * 60 * minute);
    t.registry.prune();
    expect(await hears("three")).toBe("rings");
    // Without a report nobody knows whether he was here.
    t.registry.lastHere = () => undefined;
    expect(await hears("five")).toBe("rings");
    expect(await hears("five")).toBe("rings");
  }));
test("once he was here again, what comes of a Codex session rings", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t),
      { show, hears } = codexPhone(t);
    const leaves = async () => {
      const count = t.sent.length;
      o.leaves();
      await t.pass(minute);
      expect(t.sent).toHaveLength(count + 1);
      return show();
    };
    o.leaves();
    expect(await hears("one")).toBe("rings");
    o.comes();
    await t.pass(minute);
    o.leaves();
    expect(await hears("one")).toBe("rings");
    expect(await hears("one")).toBe("silent");
    // The computer slept and is awake again. Nobody was here, whatever came meanwhile.
    o.owner = "unknown";
    await t.reply("one");
    await t.pass(minute);
    expect(await leaves()).toBe("silent");
    expect(await hears("one")).toBe("silent");
    // The same, but this time he comes: now he may go on with it himself.
    o.owner = "unknown";
    await t.reply("one");
    await t.pass(minute);
    o.comes();
    await t.pass(1000);
    o.owner = "unknown";
    t.restart();
    o.join();
    await t.pass(minute);
    expect(await leaves()).toBe("rings");
    // The same when it could not leave before he came.
    t.answers.push("none");
    await t.reply("one");
    expect(t.sent.at(-1)!.payload.main).toBeNumber();
    o.comes();
    await t.pass(minute);
    expect(await leaves()).toBe("rings");
  }));
test("a Codex reply that only renews its card does not silence what goes out with it", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t),
      { show, hears } = codexPhone(t);
    // What comes while nobody knows where he is goes out as one.
    const together = async (...list: (() => Promise<unknown>)[]) => {
      const count = t.sent.length;
      o.owner = "unknown";
      for (const comes of list) {
        await comes();
        await t.pass(minute);
      }
      o.leaves();
      await t.pass(minute);
      expect(t.sent).toHaveLength(count + 1);
      return [t.sent.at(-1)!.payload.more, await show()];
    };
    const result = () => t.event("finished", crypto.randomUUID(), {}, resting());
    o.leaves();
    expect(await hears("one")).toBe("rings");
    expect(await hears("two")).toBe("rings");
    expect(await together(result, () => t.reply("one"))).toEqual([2, "rings"]);
    // That one has a card of its own again, and the next ones renew it.
    expect(await hears("one")).toBe("silent");
    expect(
      await together(
        () => t.reply("two"),
        () => t.reply("one"),
      ),
    ).toEqual([2, "silent"]);
    // Three was only one of several there, so it has no card that could be renewed.
    expect(await together(() => t.reply("three"), result)).toEqual([4, "rings"]);
    expect(await hears("three")).toBe("rings");
    expect(await hears("three")).toBe("silent");
    // One has, and it is still the one from before.
    expect(await together(() => t.reply("one", "question"), result)).toEqual([5, "rings"]);
    expect(await hears("one")).toBe("silent");
  }));
test("the file knows at once of a Codex reply that could not leave, and of one that he has seen", () =>
  inFolder(async (root) => {
    const t = pusher(root),
      o = atMac(t),
      file = join(root, "notifications.secret"),
      stored = () => JSON.parse(readFileSync(file, "utf8")).reminders.length;
    o.leaves();
    t.answers.push("none");
    const { who } = await t.reply("one");
    expect(stored()).toBe(1);
    o.comes();
    await t.pass(1000);
    o.seen.add(who);
    await t.pass(1000);
    expect(stored()).toBe(0);
  }));
test("with everything an alert may store, the file stays below the size the loader accepts", () =>
  inFolder(async (root) => {
    const file = join(root, "notifications.secret"),
      t = pusher(root),
      o = atMac(t),
      endpoint = (n: number) => "https://web.push.apple.com/" + String(n).repeat(2970);
    add(t.dev);
    add(t.dev);
    t.dev.list().forEach((d, n) => t.registry.configure(d.id, "all", { ...t.sub, endpoint: endpoint(n) }));
    for (let i = 0; i < 20; i++) await t.reply("session " + i, "question");
    const saved = JSON.parse(readFileSync(file, "utf8"));
    expect(saved.reminders).toHaveLength(32);
    for (const r of saved.reminders) r.renews = r.at;
    writeFileSync(file, JSON.stringify(saved));
    expect(Object.keys(saved.reminders[0])).toHaveLength(13);
    expect(statSync(file).size).toBeLessThan(32000);
    t.restart();
    o.join();
    o.leaves();
    await t.pass(minute);
    expect(t.sent.map((r) => r.payload.more)).toEqual([7, 7, 7, 7]);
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
test("an alert about Codex says so, and never sends the owner to Pocket for what is not there", async () => {
  const w = worker(),
    room = crypto.randomUUID(),
    target = crypto.randomUUID(),
    name = "账本对账",
    line = "差额都写进表里了。",
    ask = "要入账吗？";
  setSystemTime(new Date(2026, 11, 28, 14, 35));
  const show = async (data: object) => {
    const both: string[] = [];
    for (const language of ["zh", "en"]) {
      w.pref.selected = language;
      w.shown = [];
      const card = await w.push({ room, target, from: "codex", ...data });
      expect([card.silent, card.renotify]).toEqual([undefined, true]);
      both.push(card.title + "\n" + card.body);
    }
    return both;
  };
  const finished = { kind: "finished" },
    asks = { kind: "finished", asks: true },
    failed = { kind: "failed" };
  const cards: [object, string, string][] = [
    // A device that shows only the status.
    [finished, "OMP Pocket\nCodex 写完了", "OMP Pocket\nCodex has finished"],
    [asks, "OMP Pocket\nCodex 写完了，等你回复", "OMP Pocket\nCodex has finished, reply needed"],
    [failed, "OMP Pocket\nCodex 失败了", "OMP Pocket\nCodex failed"],
    [{ ...failed, asks: true }, "OMP Pocket\nCodex 失败了", "OMP Pocket\nCodex failed"],
    // And one whose owner chose to see the words.
    [
      { ...finished, say: { name, line } },
      "已完成 · Codex · 账本对账\n差额都写进表里了。",
      "Done · Codex · 账本对账\n差额都写进表里了。",
    ],
    [
      { ...finished, say: {} },
      "已完成 · Codex\n请到电脑上的 Codex 窗口里看结果。",
      "Done · Codex\nSee the result in the Codex window on your computer.",
    ],
    [
      { ...asks, say: { name, line, ask } },
      "等你回复 · Codex · 账本对账\n要入账吗？\n差额都写进表里了。\n请在电脑上的 Codex 窗口里回复。",
      "Reply needed · Codex · 账本对账\n要入账吗？\n差额都写进表里了。\nAnswer in the Codex window on your computer.",
    ],
    // The question had to stay on the computer.
    [
      { ...asks, say: { name, line } },
      "等你回复 · Codex · 账本对账\n差额都写进表里了。\n请在电脑上的 Codex 窗口里回复。",
      "Reply needed · Codex · 账本对账\n差额都写进表里了。\nAnswer in the Codex window on your computer.",
    ],
    [
      { ...asks, say: {} },
      "等你回复 · Codex\n请在电脑上的 Codex 窗口里回复。",
      "Reply needed · Codex\nAnswer in the Codex window on your computer.",
    ],
    [
      { ...failed, say: { name, line } },
      "失败 · Codex · 账本对账\n差额都写进表里了。",
      "Failed · Codex · 账本对账\n差额都写进表里了。",
    ],
    // What goes wrong in OMP is not what went wrong here.
    [
      { ...failed, say: { name, why: "login", step: { n: 2, of: 5 } } },
      "失败 · Codex · 账本对账\nCodex 没能完成这一轮，请到电脑上的 Codex 窗口里看。",
      "Failed · Codex · 账本对账\nCodex could not finish this turn. See the Codex window on your computer.",
    ],
  ];
  for (const [data, zh, en] of cards) {
    const both = await show(data);
    expect([data, ...both]).toEqual([data, zh, en]);
    expect(both.join("\n").replaceAll("OMP Pocket\n", "")).not.toMatch(/OMP|Pocket/);
  }
  // Late, and with others that nobody has opened.
  const at = +new Date(2026, 11, 28, 14, 5);
  expect(await show({ ...asks, at, more: 2 })).toEqual([
    "OMP Pocket\nCodex 写完了，等你回复 · 14:05 · 另有 2 条没看",
    "OMP Pocket\nCodex has finished, reply needed · 14:05 · 2 more to see",
  ]);
  expect(await show({ ...finished, at, more: 1, say: { line } })).toEqual([
    "已完成 · Codex\n差额都写进表里了。\n14:05 · 另有 1 条没看",
    "Done · Codex\n差额都写进表里了。\n14:05 · 1 more to see",
  ]);
  // A tap opens the list by the number of the reply, and a renewed card makes no sound.
  await w.tap(w.shown[0].data);
  expect(w.destinations).toEqual(["/#task=" + target]);
  const again = await w.push({ room, target, from: "codex", ...finished, main: w.shown[0].data.at });
  expect([again.silent, again.renotify, w.shown]).toEqual([true, false, [again]]);
  // Only this one word counts, and it is never shown.
  w.pref.selected = "zh";
  for (const from of ["Codex", "PRIVATE", true, { codex: "PRIVATE" }, null, undefined]) {
    w.shown = [];
    const card = await w.push({ room, ...finished, from, say: {} });
    expect([card.title, card.body]).toEqual(["已完成", "打开 Pocket 查看结果。"]);
  }
  // Every push has to show something, also one that there are no words of Codex for.
  expect((await w.push({ room, kind: "review", from: "codex" })).body).toBe("改稿已返回，待你验收");
  expect(JSON.stringify(w.events)).not.toContain("PRIVATE");
});
// notify-2.14.1.js: web/notify.js as 2.14.1 had it. A phone keeps it until Pocket is opened there again.
test("the worker of 2.14.1 rings for Codex as well, and its tap opens the list", () =>
  inFolder(async (root) => {
    const older = readFileSync(join(import.meta.dir, "notify-2.14.1.js"), "utf8"),
      t = pusher(root),
      w = worker(older);
    expect(older).not.toContain("codex");
    for (const detail of [false, true])
      for (const state of ["finished", "question", "failed"] as const) {
        t.registry.reveal(t.id, detail);
        const { key } = await t.reply("one", state);
        setSystemTime(t.now());
        const card = await w.push(t.sent.at(-1)!.payload);
        expect([card.silent, card.renotify, w.shown]).toEqual([undefined, true, [card]]);
        expect(card.title + card.body).toMatch(detail ? /账本对账/ : /任务/);
        await w.tap(card.data);
        expect(w.destinations.at(-1)).toBe("/#task=" + key);
        await t.pass(1000);
      }
    // It knows a card that is only renewed as well.
    const { hears } = codexPhone(t, w);
    atMac(t).leaves();
    expect(await hears("one")).toBe("rings");
    expect(await hears("one")).toBe("silent");
    w.shown = [];
    expect(await hears("one")).toBe("rings");
  }));
