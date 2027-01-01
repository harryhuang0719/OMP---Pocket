// POST /waiting on the control socket: what the menu bar app asks every 20 seconds.
// The list behind it is made up here. Who waits, and why, is tested with the list itself.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { controlSocket } from "../src/console.ts";
import { Desk } from "../src/desk.ts";
import { Devices } from "../src/devices.ts";
import { createService } from "../src/service.ts";
import { waitingKey, type MenuReport, type WaitingItem, type WaitingView } from "../src/waiting-types.ts";
import { scratchRoot } from "./scratch.mjs";

const item = (n: number, more: Partial<WaitingItem> = {}): WaitingItem => ({
  key: waitingKey("codex", "made-up", String(n)),
  source: "codex",
  name: "会话 " + n,
  state: "finished",
  at: 1_800_000_000_000 + n,
  seen: false,
  canReply: false,
  ...more,
});
// Neither by time nor by name: the route must not sort them again.
const given = [
  item(2, { line: "三处差异已定位", ask: "先改哪一处？", state: "question" }),
  item(9, { source: "omp", name: "Pocket" }),
  item(1, { state: "queued", seen: true }),
  item(5, { state: "failed", seen: true, canReply: true }),
];
let looked: string[][] = [];
let told: MenuReport[] = [];
const seen = new Set<string>();
const view: WaitingView = {
  list: () => given.map((x) => ({ ...x, seen: x.seen || seen.has(x.key) })),
  count: () => view.list().filter((x) => !x.seen).length,
  // More than the list has room for.
  size: () => 17,
  look(keys) {
    looked.push([...keys]);
    for (const key of keys) seen.add(key);
  },
  minutes: 15,
  notes: () => [{ source: "codex", reason: "schema" }],
  reported(report) {
    told.push(report);
  },
};

// The same list, and it reminds as well. Everything that is asked of it, in that order.
let asked: unknown[] = [];
let minutes: number | null = 15;
let due: string[] = [];
const reminding: WaitingView = {
  ...view,
  get minutes() {
    return minutes;
  },
  list: () => (asked.push("list"), view.list()),
  look: (keys) => void asked.push(["look", ...keys]),
  reported: (report) => void asked.push(["reported", report]),
  confirm(keys) {
    asked.push(["confirm", ...keys]);
    due = due.filter((key) => !keys.includes(key));
  },
  remind: () => (asked.push("remind"), due),
  setMinutes: (value) => (asked.push(["minutes", value]), (minutes = value)),
  remindState: () => ({ minutes, menu: "unknown", owner: "here" }),
};

let home: string, app: Awaited<ReturnType<typeof createService>>;
let own: string, bare: string, deaf: string, full: string, web: string;
const servers: ReturnType<typeof controlSocket>[] = [];
beforeAll(async () => {
  home = mkdtempSync(join(scratchRoot(), "opk-waiting-"));
  const root = join(home, "config");
  mkdirSync(root, { mode: 0o700 });
  const devices = new Devices(root);
  web = join(root, "pocket.sock");
  app = await createService({
    trial: {
      socket: web,
      // Past the door of the public side, to see that there is no such route behind it.
      allow: async () => true,
      ensureRoom: async () => {
        throw Error("unexpected room");
      },
      terminal: {
        devices,
        port: 0,
        open: (bridge) => new Desk(bridge, { work: join(home, "work"), data: join(home, "data") }),
      },
    },
  });
  own = join(root, "control.sock");
  bare = join(root, "older.sock");
  servers.push(controlSocket(own, app, devices, () => ({}), undefined, view));
  servers.push(controlSocket(bare, app, devices, () => ({})));
  deaf = join(root, "deaf.sock");
  servers.push(controlSocket(deaf, app, devices, () => ({}), undefined, { ...view, reported: undefined }));
  full = join(root, "full.sock");
  servers.push(controlSocket(full, app, devices, () => ({}), undefined, reminding));
});
beforeEach(() => {
  looked = [];
  told = [];
  seen.clear();
  asked = [];
  minutes = 15;
  due = [given[1]!.key, given[0]!.key];
});
afterAll(async () => {
  for (const server of servers) server.stop(true);
  await app.desk?.shutdown();
  app.close();
  rmSync(home, { recursive: true, force: true });
});
const post = (path: string, data: unknown = {}, headers = {}, unix = own) =>
  fetch("http://localhost" + path, {
    unix,
    method: "POST",
    headers: { host: "pocket.local", ...headers },
    body: JSON.stringify(data),
  });

test("the answer carries the list as it is, the number, the minutes and what cannot be read", async () => {
  const res = await post("/waiting");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    items: given,
    count: 2,
    total: 17,
    minutes: 15,
    remind: [],
    notes: [{ source: "codex", reason: "schema" }],
  });
  expect(looked).toEqual([]);
});
test("rows that the menu has shown are looked at before the answer is made", async () => {
  const drawn = [given[1]!.key, given[0]!.key];
  const answer = (await (await post("/waiting", { drawn })).json()) as {
    items: WaitingItem[];
    count: number;
  };
  expect(looked).toEqual([drawn]);
  expect(answer.count).toBe(0);
  expect(answer.items.map((x) => x.seen)).toEqual([true, true, true, true]);
  // Shown as a reminder is not looked at, and neither is an empty list.
  expect((await post("/waiting", { shown: drawn, drawn: [] })).status).toBe(200);
  expect(looked).toHaveLength(1);
});
test("every question tells the list that the menu is there, and what it said about the owner", async () => {
  const drawn = [given[0]!.key];
  // Exactly what was given: a field that is missing is not the same as one that says no.
  for (const [data, said] of [
    [{}, {}],
    [{ drawn, shown: drawn }, {}],
    [
      { idle: 0, locked: false, notify: "unknown" },
      { idle: 0, locked: false, notify: "unknown" },
    ],
    [{ drawn, idle: 12.5 }, { idle: 12.5 }],
    [{ shown: drawn, notify: "denied" }, { notify: "denied" }],
  ] as [object, MenuReport][]) {
    told = [];
    expect((await post("/waiting", data)).status).toBe(200);
    expect(told).toStrictEqual([said]);
  }
  told = [];
  expect((await post("/waiting", { idle: 5, locked: 1 })).status).toBe(400);
  expect((await post("/waiting", { idle: 5 }, { origin: app.origin })).status).toBe(403);
  expect(told).toEqual([]);
  // A list that does not want to know answers all the same.
  const res = await post("/waiting", { drawn, idle: 5 }, {}, deaf);
  expect([res.status, ((await res.json()) as { count: number }).count]).toEqual([200, 1]);
});
test("a report of another shape is refused as a whole", async () => {
  const good = given[0]!.key;
  const many = Array.from({ length: 33 }, (_, n) => waitingKey("omp", "many", String(n)));
  for (const bad of [
    { drawn: [good], thread: "x" },
    { opened: true },
    { drawn: good },
    { drawn: null },
    { drawn: { 0: good, length: 1 } },
    { drawn: [good, "../" + good] },
    { drawn: [good.toUpperCase()] },
    { drawn: [good, 7] },
    { drawn: many },
    { drawn: [good], shown: many },
    { drawn: [good], shown: ["one"] },
    { drawn: [good], idle: "300" },
    { drawn: [good], idle: -1 },
    { drawn: [good], locked: 1 },
    { drawn: [good], notify: "yes" },
    { drawn: [good], notify: null },
    [{ drawn: [good] }],
  ]) {
    const res = await post("/waiting", bad);
    expect([JSON.stringify(bad).slice(0, 60), res.status]).toEqual([JSON.stringify(bad).slice(0, 60), 400]);
  }
  expect(looked).toEqual([]);
  const full = { drawn: many.slice(1), shown: [good], idle: 0, locked: false, notify: "unknown" };
  expect((await post("/waiting", full)).status).toBe(200);
  expect((await post("/waiting", { idle: 12.5, locked: true, notify: "allowed" })).status).toBe(200);
  expect((await post("/waiting", { notify: "denied" })).status).toBe(200);
  expect(looked).toEqual([many.slice(1)]);
});
test("only this computer's own programs reach it, and only when there is a list", async () => {
  const drawn = [given[0]!.key];
  for (const headers of [
    { origin: app.origin },
    { forwarded: "for=localhost" },
    { "x-forwarded-for": "10.0.0.1" },
    { host: "localhost" },
  ])
    expect((await post("/waiting", { drawn }, headers)).status).toBe(403);
  expect(
    (await fetch("http://localhost/waiting", { unix: own, headers: { host: "pocket.local" } })).status,
  ).toBe(404);
  // Without a list it is a word that this service does not know, as in every version before.
  for (const path of ["/waiting", "/no-such-route"]) {
    const res = await post(path, { drawn }, {}, bare);
    expect([res.status, await res.json()]).toEqual([409, { error: "closed" }]);
  }
  const outside = {
    host: new URL(app.origin).host,
    origin: app.origin,
    "content-type": "application/jose",
  };
  expect((await post("/waiting", { drawn }, outside, web)).status).toBe(404);
  // The same request finds a door where there is one.
  expect((await post("/v1", { drawn }, outside, web)).status).toBe(401);
  expect(looked).toEqual([]);
});
test("asking does not hold up a stop, and a stopping service says busy", async () => {
  // A question that has only half arrived when the stop begins.
  const socket = connect(own),
    body = JSON.stringify({ drawn: [given[0]!.key] });
  let answer = "";
  socket.setEncoding("utf8").on("data", (part) => (answer += part));
  const ended = new Promise((done) => socket.once("close", done));
  socket.write(
    `POST /waiting HTTP/1.1\r\nHost: pocket.local\r\nConnection: close\r\nContent-Length: ${body.length}\r\n\r\n` +
      body.slice(0, 9),
  );
  const asking = Array.from({ length: 20 }, () => post("/waiting"));
  const check = await post("/shutdown/check");
  expect(check.status).toBe(200);
  const { instance } = (await check.json()) as { instance: string };
  expect((await Promise.all(asking)).map((x) => x.status)).toEqual(Array(20).fill(200));
  const stop = await post("/shutdown/checked", { confirm: true, instance });
  expect(stop.status).toBe(200);
  const { token } = (await stop.json()) as { token: string };
  // "busy" and not "closed": the menu asks again soon and does not take this for an older service.
  const refused = await post("/waiting", { drawn: [given[0]!.key] });
  expect([refused.status, await refused.json()]).toEqual([409, { error: "busy" }]);
  socket.write(body.slice(9));
  await ended;
  expect(answer).toStartWith("HTTP/1.1 409");
  expect(answer).toEndWith('{"error":"busy"}');
  expect(looked).toEqual([]);
  // The twenty before the stop, and none of the two that were refused.
  expect(told).toHaveLength(20);
  expect((await post("/shutdown/cancel", { token })).status).toBe(200);
  expect((await post("/waiting")).status).toBe(200);
});

// Every other test says for itself whether its computer is a Mac.
test("a computer can have the menu bar app when it is a Mac", () => {
  expect(app.desk!.waits.mac).toBe(process.platform === "darwin");
});

// Reminders on this computer.
test("the report, what was displayed and what was shown count before the answer is made, in that order", async () => {
  const [other, shown] = due as [string, string];
  const res = await post("/waiting", { shown: [shown], drawn: [other], idle: 3, locked: false }, {}, full);
  expect(await res.json()).toEqual({
    items: given,
    count: 2,
    total: 17,
    minutes: 15,
    remind: [other],
    notes: [{ source: "codex", reason: "schema" }],
    // The service of 2.14 answers with minutes as well, and never reminds.
    reminds: true,
  });
  expect(asked.slice(0, 3)).toEqual([
    ["reported", { idle: 3, locked: false }],
    ["confirm", shown],
    ["look", other],
  ]);
  expect(asked.slice(3).sort()).toEqual(["list", "remind"]);
  // Nothing was displayed or shown.
  asked = [];
  await post("/waiting", { shown: [], drawn: [] }, {}, full);
  expect(asked.slice(0, 1)).toEqual([["reported", {}]]);
  expect(asked.slice(1).sort()).toEqual(["list", "remind"]);
});
const remind = (body: unknown, headers = {}, unix = full) => post("/remind", body, headers, unix);
const answer = async (res: Response) => [res.status, await res.text()];
test("the minutes are set to what was asked for, and the answer is what holds then", async () => {
  for (const value of [5, 30, null, 120, 15]) {
    expect(await answer(await remind({ minutes: value }))).toEqual([200, JSON.stringify({ minutes: value })]);
    expect(minutes).toBe(value);
  }
  expect(asked).toEqual([5, 30, null, 120, 15].map((value) => ["minutes", value]));
});
test("any other shape is refused with a reason, and nothing is changed", async () => {
  const bad = [
    ...[{}, [], null, 15, "off", [{ minutes: 15 }]],
    ...[{ minutes: 15, more: 1 }, { minute: 15 }, JSON.parse('{"__proto__":{"minutes":15}}')],
    ...[4, 121, 0, -5, 7.5, 1e9, "15", "", true, false, [15], { minutes: 15 }].map((minutes) => ({
      minutes,
    })),
  ];
  for (const body of bad)
    expect([JSON.stringify(body), ...(await answer(await remind(body)))]).toEqual([
      ...[JSON.stringify(body), 400, '{"error":"minutes"}'],
    ]);
  expect(asked).toEqual([]);
});
test("only this computer's own programs set the minutes, and only where there is a list that reminds", async () => {
  for (const headers of [
    { origin: app.origin },
    { forwarded: "for=localhost" },
    { "x-forwarded-for": "10.0.0.1" },
    { "cf-connecting-ip": "10.0.0.1" },
    { host: "localhost" },
  ])
    expect((await remind({ minutes: 5 }, headers)).status).toBe(403);
  const asks = { unix: full, headers: { host: "pocket.local" } };
  expect((await fetch("http://localhost/remind", asks)).status).toBe(404);
  // As in every version before. The command line takes this word for an older service.
  for (const unix of [own, bare])
    expect(await answer(await remind({ minutes: 5 }, {}, unix))).toEqual([409, '{"error":"closed"}']);
  const outside = {
    host: new URL(app.origin).host,
    origin: app.origin,
    "content-type": "application/jose",
  };
  expect((await remind({ minutes: 5 }, outside, web)).status).toBe(404);
  expect(asked).toEqual([]);
});
test("setting the minutes does not hold up a stop, and a stopping service says busy and changes nothing", async () => {
  // A list that is asked in the middle of this says whether anything was under way.
  let free: unknown;
  const check = async () => (free = (await post("/shutdown/check", {}, {}, full)).status);
  const { setMinutes } = reminding,
    checks: Promise<unknown>[] = [];
  reminding.setMinutes = (value) => (checks.push(check()), setMinutes!(value));
  try {
    const setting = Array.from({ length: 20 }, () => remind({ minutes: 30 }));
    const first = await post("/shutdown/check", {}, {}, full);
    expect(first.status).toBe(200);
    const { instance } = (await first.json()) as { instance: string };
    expect((await Promise.all(setting)).map((x) => x.status)).toEqual(Array(20).fill(200));
    await Promise.all(checks);
    expect([checks.length, free]).toEqual([20, 200]);
    const stop = await post("/shutdown/checked", { confirm: true, instance }, {}, full),
      { token } = (await stop.json()) as { token: string };
    asked = [];
    expect(await answer(await remind({ minutes: 60 }))).toEqual([409, '{"error":"busy"}']);
    expect([minutes, ...asked]).toEqual([30]);
    expect((await post("/shutdown/cancel", { token }, {}, full)).status).toBe(200);
    expect((await remind({ minutes: 60 })).status).toBe(200);
  } finally {
    reminding.setMinutes = setMinutes;
  }
});
test("the state says how it stands with the reminders where the list can tell", async () => {
  const state = async (unix: string) =>
    (await (
      await fetch("http://localhost/state", { unix, headers: { host: "pocket.local" } })
    ).json()) as object;
  minutes = null;
  expect(await state(full)).toHaveProperty("remind", { minutes: null, menu: "unknown", owner: "here" });
  for (const unix of [own, bare]) expect(await state(unix)).not.toHaveProperty("remind");
  // A computer that is no Mac has that list as well.
  const { remindState } = reminding;
  reminding.remindState = () => undefined;
  expect(await state(full)).not.toHaveProperty("remind");
  reminding.remindState = remindState;
});
