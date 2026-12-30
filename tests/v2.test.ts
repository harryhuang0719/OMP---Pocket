import { test, expect, afterEach } from "bun:test";
import { mkdtempSync, rmSync, readFileSync, statSync, writeFileSync, chmodSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { scratchRoot } from "./scratch.mjs";
import { Tasks } from "../src/tasks.ts";
import { Exchange } from "../src/exchange.ts";
import { Session, type Outbound } from "../src/session.ts";
import { hosts } from "../src/hosts.ts";
import { validOrigin } from "../src/work-items.ts";
const alpha = "alpha.17",
  beta = "beta.31";
let now = Date.now();
const scratch: string[] = [];
function tmp() {
  const d = mkdtempSync(join(scratchRoot(), "opk-release-"));
  scratch.push(d);
  return d;
}
const rooms: Session[] = [];
function room(book: Tasks, scope = "durable-id", owner = () => alpha) {
  const frames: Outbound[] = [];
  const s = new Session(
    "offline-test",
    "control",
    scope,
    (f) => frames.push(f),
    () => {},
    () => {},
  );
  s.initManaged({ kind: "workspace", short: "abcdef10" });
  s.journal = book.bind(s, owner);
  rooms.push(s);
  return { s, frames };
}
const uuid = () => crypto.randomUUID();
const start = (s: Session) => s.receive({ t: "event", event: { type: "agent_start" } });
const end = (s: Session) => s.receive({ t: "event", event: { type: "agent_end" } });
afterEach(() => {
  for (const s of rooms.splice(0)) s.close();
  for (const p of scratch.splice(0)) rmSync(p, { recursive: true, force: true });
});
test("queued text survives a process boundary, requires the same device and session then a separate resume", async () => {
  const dir = tmp(),
    create = () => new Tasks(dir, (stamp) => stamp === alpha || stamp === beta);
  const first = create(),
    a = room(first);
  start(a.s);
  const one = uuid(),
    two = uuid();
  a.s.send(one, "followUp", "secret one");
  a.s.send(two, "followUp", "secret two");
  a.s.changeQueue(a.s.snapshot().queue!.revision, { kind: "up", id: two });
  const sealed = join(dir, "tasks-v2.sealed");
  expect(readFileSync(sealed).includes("secret")).toBe(false);
  expect(statSync(sealed).mode & 0o777).toBe(0o600);
  a.s.close();
  const next = create(),
    other = room(next, "another-session").s;
  expect(next.list(beta, []).items).toHaveLength(0);
  const p = next.list(alpha, [other]);
  expect(p.items.every((x) => !x.room)).toBe(true);
  expect(() => next.restore(alpha, p.revision, a.s.id, other)).toThrow("taskChanged");
  const b = room(next);
  expect(() => next.restore(beta, p.revision, a.s.id, b.s)).toThrow("taskChanged");
  next.restore(alpha, p.revision, a.s.id, b.s);
  expect(b.s.snapshot().queue?.paused).toBe("manual");
  expect(b.s.snapshot().queue?.items.map((i) => i.id)).toEqual([two, one]);
  expect(() => next.restore(alpha, p.revision, a.s.id, b.s)).toThrow();
  await Bun.sleep(285);
  expect(b.frames).toHaveLength(0);
  b.s.changeQueue(b.s.snapshot().queue!.revision, { kind: "resume" });
  await Bun.sleep(310);
  expect(b.frames).toHaveLength(1);
  b.s.close();
  const third = create();
  const items = third.list(alpha, []).items;
  expect(items.find((x) => x.id === two)?.state).toBe("uncertain");
  expect(items.filter((x) => x.state === "held").map((x) => x.id)).toEqual([one]);
  expect(third.receipt(alpha, b.s.id, two)).toBe("unknown");
  const c = room(third);
  expect(() => c.s.send(two, "followUp", "secret two")).toThrow("taskChanged");
  expect(c.frames).toHaveLength(0);
});
test("a queue that two devices share keeps for each of them what it sent", async () => {
  const trusted = new Set([alpha, beta]),
    book = new Tasks(tmp(), (stamp) => trusted.has(stamp));
  let acting = alpha;
  const { s, frames } = room(book, "durable-id", () => acting);
  // Requests overlap: the other device has asked for something since this one began.
  const send = (stamp: string, text: string) => {
    const id = uuid(),
      done = book.submission(stamp, s.id, id, Date.now());
    acting = stamp === alpha ? beta : alpha;
    s.send(id, "followUp", text);
    done?.();
    return id;
  };
  const of = (stamp: string) => book.list(stamp, [s]).items.map((x) => [x.text, x.state]);
  start(s);
  const one = send(alpha, "from the phone"),
    two = send(beta, "from the tablet"),
    three = send(beta, "tablet again");
  expect(of(alpha)).toEqual([["from the phone", "held"]]);
  expect(of(beta)).toEqual([
    ["tablet again", "held"],
    ["from the tablet", "held"],
  ]);
  // One device moves what the other sent. What it rewrites is its own from then on.
  acting = alpha;
  const change = (edit: Parameters<Session["changeQueue"]>[1]) =>
    s.changeQueue(s.snapshot().queue!.revision, edit);
  change({ kind: "up", id: two });
  expect(s.snapshot().queue!.items.map((x) => x.id)).toEqual([two, one, three]);
  expect(of(beta)).toHaveLength(2);
  change({ kind: "replace", id: three, text: "rewritten on the phone" });
  expect(of(beta)).toEqual([["from the tablet", "held"]]);
  expect(of(alpha).map(([text]) => text)).toContain("rewritten on the phone");
  // It runs in turn, whoever acted last.
  end(s);
  await Bun.sleep(310);
  expect(frames).toMatchObject([{ t: "prompt", text: "from the tablet" }]);
  expect(of(beta)).toEqual([["from the tablet", "sending"]]);
  // A device that is no longer paired takes along what it still had in the queue, and nothing else.
  s.fromAgent("phone", "from the tablet", uuid());
  start(s);
  const four = send(beta, "too late");
  expect(s.snapshot().queue!.items.map((x) => x.id)).toContain(four);
  trusted.delete(beta);
  s.withdraw((id) => !book.sender(id));
  expect(s.receiptFor(four)).toBe("cancelled");
  expect(s.snapshot().queue!.items.map((x) => x.text)).toEqual(["from the phone", "rewritten on the phone"]);
  expect(s.snapshot().queue!.paused).toBeUndefined();
});
test("completion leaves a stable task receipt without retaining prompt contents", () => {
  const book = new Tasks(tmp(), () => true);
  const { s } = room(book);
  const tx = uuid();
  s.send(tx, "followUp", "Private words");
  s.fromAgent("phone", "Private words", uuid());
  const event = { seq: 1, room: s.id, kind: "started" as const, at: Date.now(), start: Date.now(), steps: 1 };
  book.event(event);
  book.event({ ...event, kind: "waiting", steps: 9 });
  expect(book.list(alpha, [s]).items[0].state).toBe("waiting");
  book.event({ ...event, kind: "finished", steps: 12 }, "ticket");
  const row = book.list(alpha, [s]).items[0];
  expect(row).toMatchObject({ state: "finished", steps: 12, ticket: "ticket", id: tx });
  expect(row.text).toBeUndefined();
  expect(book.receipt(alpha, s.id, tx)).toBe("observed");
});
test("failed and ambiguous sends are not reissued on restart, revocation removes all records", () => {
  const dir = tmp(),
    trusted = new Set([alpha]);
  const a = new Tasks(dir, (s) => trusted.has(s));
  const { s } = room(a);
  const id = uuid();
  s.send(id, "followUp", "draft");
  s.fromAgent("phone", "draft", uuid());
  const event = { seq: 1, room: s.id, at: Date.now(), start: Date.now(), steps: 3 };
  a.event({ ...event, kind: "started" });
  a.event({ ...event, kind: "failed" });
  const bad = a.list(alpha, [s]);
  expect(bad.items[0].state).toBe("failed");
  const tx = uuid();
  s.send(tx, "followUp", "unclear");
  expect(() => a.discard(alpha, bad.revision, id, [s])).toThrow("taskChanged");
  s.close();
  const b = new Tasks(dir, (s) => trusted.has(s)),
    replacement = room(b);
  expect(b.list(alpha, [replacement.s]).items.map((i) => i.state)).toEqual(["uncertain", "failed"]);
  expect(replacement.frames).toHaveLength(0);
  trusted.clear();
  b.prune(true);
  trusted.add(alpha);
  expect(new Tasks(dir, () => true).list(alpha, []).items).toHaveLength(0);
});
test("corrupt or replaced vault never dispatches held work; invalid files are not overwritten", async () => {
  const dir = tmp(),
    book = new Tasks(dir, () => true),
    { s, frames } = room(book);
  start(s);
  s.send(uuid(), "followUp", "draft");
  const file = join(dir, "tasks-v2.sealed");
  writeFileSync(file, "broken");
  end(s);
  await Bun.sleep(320);
  expect(frames).toHaveLength(0);
  expect(book.unavailable).toBe(true);
  const bad = new Tasks(dir, () => true);
  expect(bad.list(alpha, []).unavailable).toBe(true);
  expect(() => room(bad).s.send(uuid(), "followUp", "later")).toThrow("taskStorage");
  expect(readFileSync(file, "utf8")).toBe("broken");
});
test("cross-device drafts need a selected, trusted recipient in the exact room, never a new enrollment", () => {
  const people = new Map([
    ["alpha", alpha],
    ["beta", beta],
    ["gamma", "gamma.98"],
  ]);
  const tmpdir = tmp(),
    make = () =>
      new Exchange(
        tmpdir,
        () => [...people.keys()].map((id) => ({ id, label: id })),
        (id) => people.get(id) ?? "",
        () => now,
      );
  const { s } = room(new Tasks(tmp(), () => true)),
    other = room(new Tasks(tmp(), () => true), "second").s;
  const m = { op: "exchange", room: s.id, epoch: 12 };
  let h = make();
  const id = (
    h.request({ ...m, kind: "start", size: 8, target: "beta", draft: true, review: false }, alpha, s) as any
  ).id;
  expect(() => h.request({ ...m, kind: "piece", data: "test", offset: 1, id }, alpha, s)).toThrow();
  h.request({ ...m, kind: "piece", data: "test", offset: 0, id }, alpha, s);
  expect(h.pending(beta, [s])).toBe(0);
  h.request({ ...m, kind: "piece", data: "data", offset: 4, id }, alpha, s);
  h = make();
  expect(h.pending(beta, [s])).toBe(1);
  expect(h.pending(beta, [other])).toBe(0);
  const read = { ...m, kind: "read", id, offset: 0 };
  expect(() => h.request(read, alpha, s)).toThrow();
  expect(() => h.request(read, "gamma.98", s)).toThrow();
  expect(() => h.request(read, beta, other)).toThrow();
  expect(h.request(read, beta, s)).toEqual({ size: 8, data: "testdata" });
  expect(readFileSync(join(tmpdir, "handoffs-v2.sealed")).includes("testdata")).toBeFalse();
  people.set("beta", "beta.99");
  expect(() => h.request(read, "beta.99", s)).toThrow();
  expect(h.pending("beta.99", [s])).toBe(0);
});
test("interrupted handoffs are never offered, stale transfers expire", () => {
  const dir = tmp(),
    h = new Exchange(
      dir,
      () => [{ id: "beta", label: "tab" }],
      (id) => (id === "alpha" ? alpha : beta),
      () => now,
    );
  const { s } = room(new Tasks(tmp(), () => true));
  const m = { op: "exchange", room: s.id, epoch: 12 };
  const create = () =>
    (h.request({ ...m, kind: "start", size: 8, target: "beta", draft: false, review: true }, alpha, s) as any)
      .id;
  const piece = { ...m, kind: "piece", data: "abcdefgh", offset: 0, id: create() };
  h.interrupt();
  expect(() => h.request(piece, alpha, s)).toThrow();
  h.request({ ...piece, id: create() }, alpha, s);
  expect(h.pending(beta, [s])).toBe(1);
  now += 900001;
  expect(h.pending(beta, [s])).toBe(0);
});
test("a transfer that is on its way is not replaced by one from another device", () => {
  let clock = 1_000_000;
  const third = "gamma.9",
    known = new Map([alpha, beta, third].map((s) => [s.split(".")[0], s]));
  const link = new Exchange(
      tmp(),
      () => [...known.keys()].map((id) => ({ id, label: id })),
      (id) => known.get(id) ?? "",
      () => clock,
    ),
    { s } = room(new Tasks(tmp(), () => true));
  const ask = (device: string, more: object) =>
    link.request({ op: "exchange", epoch: 1, room: s.id, ...more }, device, s) as any;
  const begin = (device: string, target: string) =>
    ask(device, { kind: "start", target, draft: true, review: false, size: 4 });
  const { id } = begin(alpha, "beta");
  expect(() => begin(third, "beta")).toThrow("busy");
  expect(ask(alpha, { kind: "piece", id, data: "abcd", offset: 0 }).complete).toBe(true);
  begin(third, "alpha");
  clock += 180001; // Given up.
  begin(beta, "gamma");
});
test("host trust requires exact HTTPS origins and owner-only storage", () => {
  const dir = tmp(),
    filename = join(dir, "hosts-v2.json");
  const h = {
    version: 2,
    name: "Local",
    peers: [{ name: "Office", origin: "https://office.example.com" }],
    allowed: ["https://desk.example.com"],
  };
  expect(validOrigin("https://office.example.com")).toBeTrue();
  for (const url of [
    "https://*.example.com",
    "https://office.example.com/",
    "http://office.example.com",
    "javascript:void(0)",
    "https://example.com:444",
    "https://example.com/path",
    "https://alex@example.com",
    "https://desk.example.com#",
    "https://127.0.0.1",
  ])
    expect(validOrigin(url)).toBeFalse();
  expect(hosts(dir).peers).toHaveLength(0);
  writeFileSync(filename, JSON.stringify(h), { mode: 0o600 });
  expect(hosts(dir).peers[0].name).toBe("Office");
  chmodSync(filename, 0o644);
  expect(hosts(dir).allowed).toEqual([]);
  const d = tmp();
  symlinkSync(filename, join(d, "hosts-v2.json"));
  expect(hosts(d).allowed).toEqual([]);
});
test("previous completions and unrelated activity cannot acknowledge a new dispatch", () => {
  const book = new Tasks(tmp(), () => true);
  const { s } = room(book);
  const id = uuid();
  s.send(id, "followUp", "Draft awaiting receipt");
  const at = Date.now(),
    event = { seq: 1, room: s.id, at, start: at, steps: 3 };
  book.event({ ...event, kind: "finished" }, "different-turn");
  expect(book.list(alpha, [s]).items[0].state).toBe("sending");
  book.event({ ...event, kind: "started" });
  book.event({ ...event, kind: "finished" }, "wrong-receipt");
  const row = book.list(alpha, [s]).items[0];
  expect(row.state).toBe("uncertain");
  expect(row.text).toBe("Draft awaiting receipt");
  expect(row.ticket).toBeUndefined();
  expect(book.receipt(alpha, s.id, id)).toBe("unknown");
});
test("a steering receipt follows the already active turn", () => {
  const book = new Tasks(tmp(), () => true);
  const { s } = room(book);
  start(s);
  const id = uuid();
  s.send(id, "steer", "Check the output");
  s.fromAgent("phone", "Check the output", uuid());
  book.event(
    { seq: 1, room: s.id, kind: "finished", at: Date.now(), start: s.taskState.start, steps: 4 },
    "current",
  );
  expect(book.list(alpha, [s]).items[0]).toMatchObject({ id, state: "finished", ticket: "current" });
});
