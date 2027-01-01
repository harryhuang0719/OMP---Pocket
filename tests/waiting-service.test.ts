// "Who is waiting for me", from the two sources to what a device and the menu bar are told. The
// computer is the one of alert-lab.ts, and its folder of Codex is made up too.
import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { COLLAB_PROTO, type HostFrame } from "@oh-my-pi/pi-wire";
import { box, call, enterTrial, importKey, newIdentity, secret, unbox } from "../src/channel.ts";
import { controlSocket } from "../src/console.ts";
import { createService } from "../src/service.ts";
import type { WindowUsage } from "../src/mac-windows.ts";
import type { ProcessRow } from "../src/resource-types.ts";
import { Session } from "../src/session.ts";
import { waitingKey, type WaitingItem } from "../src/waiting-types.ts";
import { ask, hour, Lab, minute, Omp, second, withCodex, type Phone } from "./alert-lab.ts";
import { hidden, makeCodexHome, type CodexHome } from "./codex-home.ts";

const labs: Lab[] = [];
afterEach(async () => {
  setSystemTime();
  // The last one first: each puts back what it found.
  for (const lab of labs.splice(0).reverse()) await lab.close();
});
async function computer(...more: ConstructorParameters<typeof Lab>) {
  const lab = new Lab(...more);
  labs.push(lab);
  await lab.open();
  return lab;
}

// What a device gets of the list, on the board and in the library view.
const board = (phone: Phone) => phone.call({ op: "board" });
const library = async (phone: Phone) => (await phone.look()).library;
async function both(phone: Phone) {
  const pick = ({ waiting, waitingUnreadable }: { waiting?: WaitingItem[]; waitingUnreadable?: true }) => ({
    ...(waiting ? { waiting } : {}),
    ...(waitingUnreadable !== undefined ? { waitingUnreadable } : {}),
  });
  const [one, other] = [pick(await board(phone)), pick(await library(phone))];
  expect(other).toEqual(one);
  return one;
}
// Everything that has happened by now is known, and the last reply has rested long enough.
const known = (lab: Lab) => lab.pass(30 * second);
// The first look at the windows of OMP is over. A computer that has never looked takes what it finds then
// for something the owner knows.
const begun = (lab: Lab) => lab.pass(25 * second);

test("a reply of Codex reaches the devices and leaves them when the session goes on", async () => {
  const lab = await computer(false, withCodex),
    phone = await lab.phone();
  lab.codexOn();
  const early = lab.codexStarts("旧的会话");
  lab.codexEnds(early);
  await known(lab);
  const thread = lab.codexStarts();
  await known(lab);
  // What was there before Pocket looked for the first time counts as seen.
  expect((await both(phone)).waiting).toMatchObject([{ name: "旧的会话", seen: true }]);
  const at = Math.floor(lab.now / 1000) * 1000;
  lab.codexEnds(thread, "三处差异已经定位。先改哪一处？");
  await known(lab);
  const { waiting } = await both(phone);
  expect(waiting).toEqual([
    {
      key: expect.stringMatching(/^[0-9a-f-]{36}$/),
      source: "codex",
      name: "账本对账",
      state: "question",
      at,
      line: "三处差异已经定位。",
      ask: "先改哪一处？",
      seen: false,
      canReply: false,
    },
    expect.objectContaining({ name: "旧的会话", seen: true }),
  ]);
  lab.codexStarts(null, thread, "先改第二处");
  await known(lab);
  expect((await both(phone)).waiting).toMatchObject([{ name: "旧的会话" }]);
});

test("nothing else of a session leaves this computer", async () => {
  const lab = await computer(false, withCodex),
    phone = await lab.phone(),
    office = await lab.visitor();
  lab.codexOn();
  await known(lab);
  const thread = lab.codexStarts(`账本对账 /Users/alex/${hidden}/ledger`, undefined, `${hidden} asked`);
  const words = [
    `三处差异已经定位，见 /Users/alex/${hidden}/表.xlsx。`,
    `令牌是 sk-${hidden}-1234567890，链接 https://example.com/?key=${hidden}。`,
  ];
  lab.codexEnds(thread, words.join("\n\n"));
  // An OMP window waits as well. That is for the menu of this computer alone.
  await (await lab.alone("月度汇总")).answers("三份样本都核对完了。");
  await known(lab);
  expect(lab.app.desk!.waits.count("omp")).toBe(1);
  const said = [await board(phone), await library(phone), await phone.call({ op: "health", probe: false })];
  said.push(await board(office), await library(office), await office.call({ op: "health", probe: false }));
  for (const at of [0, 3])
    expect(said[at].waiting).toMatchObject([{ name: expect.stringContaining("账本") }]);
  expect(said[1].waiting).toEqual(said[0].waiting);
  expect(said[4].waiting).toEqual(said[0].waiting);
  for (const one of said) {
    const text = JSON.stringify(one);
    for (const word of [hidden, thread, lab.codex.home, "/config", "月度汇总", "都核对完了"])
      expect(text).not.toContain(word);
    expect(text).not.toContain('"session"');
  }
});

test("the number, and every change of the list is told once", async () => {
  const lab = await computer(false, withCodex),
    phone = await lab.phone(),
    { waits } = lab.app.desk!,
    { bridge } = lab.app,
    { change } = bridge;
  lab.codexOn();
  const threads = [lab.codexStarts(), lab.codexStarts("月度汇总")];
  await known(lab);
  let told = 0;
  bridge.change = () => (told++, change());
  for (const thread of threads) lab.codexEnds(thread);
  await known(lab);
  expect([waits.count("codex"), waits.count(), told]).toEqual([2, 2, 1]);
  await lab.pass(minute);
  expect(told).toBe(1);
  // Read in the terminal.
  lab.codexReads(threads[0]!);
  await known(lab);
  expect([waits.count("codex"), told]).toEqual([1, 2]);
  expect((await both(phone)).waiting!.map(({ name, seen }) => [name, seen])).toEqual([
    ["月度汇总", false],
    ["账本对账", true],
  ]);
});

test("without the option nothing of Codex is looked for, shown or sent", async () => {
  const lab = await computer(),
    phone = await lab.phone();
  await known(lab);
  expect(lab.app.desk!.waits.codex).toBeUndefined();
  expect(await both(phone)).toEqual({});
  expect(await phone.call({ op: "health", probe: false })).not.toHaveProperty("codex");
});

test("Codex is switched on and off while the service runs", async () => {
  const lab = await computer(false, withCodex),
    phone = await lab.phone(),
    health = async () => (await phone.call({ op: "health", probe: false })).codex;
  for (const name of ["账本对账", "月度汇总", "样本核对"]) lab.codexEnds(lab.codexStarts(name));
  await known(lab);
  expect([await both(phone), await health()]).toEqual([{}, { on: false }]);
  // All that is there by then is old.
  lab.codexOn();
  await known(lab);
  expect((await both(phone)).waiting!.map((x) => x.seen)).toEqual([true, true, true]);
  expect(lab.app.desk!.waits.count()).toBe(0);
  expect(await health()).toEqual({ on: true, readable: true });
  const thread = lab.codexStarts("新的会话");
  lab.codexEnds(thread);
  await known(lab);
  expect(lab.app.desk!.waits.count()).toBe(1);
  lab.codexOff();
  await known(lab);
  expect([await both(phone), await health()]).toEqual([{}, { on: false }]);
  expect(lab.app.desk!.waits.list()).toEqual([]);
  // Switched on once more it starts over: what ended meanwhile is no news.
  lab.codexEnds(lab.codexStarts("期间的会话"));
  await lab.pass(minute);
  lab.codexOn();
  await known(lab);
  expect((await both(phone)).waiting!.map((x) => x.seen)).toEqual([true, true, true, true, true]);
});

test("another folder of Codex, or off and on while Pocket is stopped, brings nothing old", async () => {
  const lab = await computer(false, withCodex),
    { codex } = lab,
    ended = (home: CodexHome, name: string, hours: number) =>
      void home.ended("好了。", { name, at: lab.now - hours * hour }),
    counts = () => [lab.app.desk!.waits.size("codex"), lab.app.desk!.waits.count("codex")];
  lab.codexOn();
  await known(lab);
  lab.sleep(3 * 24 * hour);
  mkdirSync(join(lab.home, "second"));
  const other = makeCodexHome(join(lab.home, "second"), { now: lab.now });
  for (const hours of [1, 9, 20]) ended(other, "别处的会话", hours);
  // CODEX_HOME=… ./omp-pocket codex on
  lab.codexOn(false, other);
  await known(lab);
  expect(counts()).toEqual([3, 0]);
  ended(other, "新的会话", 0);
  await lab.pass(minute);
  expect(counts()).toEqual([4, 1]);
  // Nobody looks between these two.
  lab.app.close();
  lab.codexOff();
  lab.sleep(12 * hour);
  for (const hours of [2, 5]) ended(codex, "期间的会话", hours);
  lab.codexOn();
  await lab.restart();
  await known(lab);
  expect(counts()).toEqual([2, 0]);
});

test("a folder that cannot be read is told apart from nobody waiting", async () => {
  const lab = await computer(false, withCodex),
    phone = await lab.phone(),
    office = await lab.visitor(),
    { waits } = lab.app.desk!;
  lab.codexOn();
  lab.codexEnds(lab.codexStarts());
  await known(lab);
  const { home } = lab.codex;
  chmodSync(home, 0o777);
  await known(lab);
  for (const page of [phone, office])
    expect(await both(page)).toEqual({ waiting: [], waitingUnreadable: true });
  // Why is told on this computer only.
  expect(waits.notes()).toEqual([{ source: "codex", reason: "mode:folder" }]);
  expect(waits.codex!.status()).toMatchObject({ readable: false, reason: "mode:folder" });
  for (const page of [phone, office]) {
    const health = await page.call({ op: "health", probe: false });
    expect(health.codex).toEqual({ on: true, readable: false });
    expect(JSON.stringify(health)).not.toContain("mode:folder");
  }
  chmodSync(home, 0o700);
  await known(lab);
  expect(await both(phone)).toMatchObject({ waiting: [{ name: "账本对账", seen: true }] });
  expect(waits.notes()).toEqual([]);
  // A mark that somebody else may have made does not switch it off either.
  chmodSync(join(home, "../config/codex.json"), 0o666);
  await known(lab);
  expect(await both(phone)).toEqual({ waiting: [], waitingUnreadable: true });
});

test("a start of Pocket forgets neither what was seen nor what was not", async () => {
  const lab = await computer(false, withCodex);
  let phone = await lab.phone();
  lab.codexOn();
  const threads = [lab.codexStarts(), lab.codexStarts("月度汇总")];
  await known(lab);
  for (const thread of threads) lab.codexEnds(thread);
  await known(lab);
  lab.codexReads(threads[0]!);
  await known(lab);
  const before = lab.app.desk!.waits.list();
  expect(before.map((x) => x.seen)).toEqual([false, true]);
  await lab.restart();
  phone = await lab.phone();
  await known(lab);
  expect((await both(phone)).waiting).toEqual(before);
});

// A phone that was shown rows says so, and can take it back.
async function twoReplies() {
  const lab = await computer(false, withCodex),
    phone = await lab.phone();
  lab.codexOn();
  const threads = [lab.codexStarts(), lab.codexStarts("月度汇总")];
  await known(lab);
  for (const thread of threads) lab.codexEnds(thread);
  // A window of OMP waits as well. No device hears of it.
  const window = await lab.alone();
  await window.answers("三份样本都核对完了。");
  await known(lab);
  const { waits } = lab.app.desk!,
    keys = waits.list("codex").map((x) => x.key);
  expect([waits.count("codex"), waits.count("omp"), keys.length]).toEqual([2, 1, 2]);
  return { lab, phone, waits, keys, window };
}

test("rows that a phone has shown are seen, on every device and in the menu, and unseen again", async () => {
  const { phone, waits, keys } = await twoReplies();
  const answer = await phone.op("waitingSeen", { keys: [keys[1]] });
  expect(answer).toEqual({ waiting: waits.list("codex") });
  expect(answer.waiting.map((x: WaitingItem) => [x.key, x.seen])).toEqual([
    [keys[0], false],
    [keys[1], true],
  ]);
  expect(waits.count()).toBe(2);
  expect((await both(phone)).waiting).toEqual(answer.waiting);
  // Taken back. The next look at Codex does not undo that.
  await phone.op("waitingSeen", { keys: [keys[1]], seen: false });
  expect(waits.count("codex")).toBe(2);
  const seen = await phone.op("waitingSeen", { keys, seen: true });
  expect(seen.waiting.map((x: WaitingItem) => x.seen)).toEqual([true, true]);
});

test("a key that is not among the rows of a device changes nothing", async () => {
  const { phone, waits, keys } = await twoReplies(),
    [omp] = waits.list("omp");
  const other = "0".repeat(8) + "-0000-0000-0000-" + "0".repeat(12);
  for (const seen of [true, false]) {
    const answer = await phone.op("waitingSeen", { keys: [omp!.key, other], seen });
    expect(answer).toEqual({ waiting: waits.list("codex") });
    expect([waits.count("codex"), waits.count("omp")]).toEqual([2, 1]);
  }
  // The others in the same message count all the same.
  await phone.op("waitingSeen", { keys: [omp!.key, keys[0]] });
  expect([waits.count("codex"), waits.count("omp")]).toEqual([1, 1]);
  waits.look([omp!.key]);
  await phone.op("waitingSeen", { keys: [omp!.key], seen: false });
  expect([waits.count("codex"), waits.count("omp")]).toEqual([1, 0]);
});

// A reply that was seen is listed for a day, one that nobody saw for a week, and twelve have a place.
test("an undo also reaches the rows of Codex that being seen took off the list", async () => {
  const lab = await computer(false, withCodex),
    { waits } = lab.app.desk!,
    rows = () => waits.list("codex").map((x) => [x.name, x.seen]);
  lab.codexOn();
  await known(lab);
  lab.codexEnds(lab.codexStarts("周五的"));
  await known(lab);
  lab.sleep(30 * hour);
  const phone = await lab.phone();
  lab.codexEnds(lab.codexStarts("今天的"));
  await lab.pass(minute);
  const two = [
      ["今天的", false],
      ["周五的", false],
    ],
    keys = waits.list("codex").map((x) => x.key);
  expect(rows()).toEqual(two);
  await phone.op("waitingSeen", { keys, seen: true });
  expect(rows()).toEqual([["今天的", true]]);
  const { waiting } = await phone.op("waitingSeen", { keys, seen: false });
  expect(waiting).toEqual(waits.list("codex"));
  expect(rows()).toEqual(two);
  await lab.pass(minute);
  expect(rows()).toEqual(two);
  // Twelve more: the first twelve of fourteen are sent, and two others come after them.
  for (let n = 1; n <= 12; n++) {
    lab.codexEnds(lab.codexStarts("会话" + n));
    await lab.pass(2 * second);
  }
  await lab.pass(minute);
  const twelve = waits.list("codex");
  expect([twelve.length, waits.count("codex")]).toEqual([12, 14]);
  const all = { keys: twelve.map((x) => x.key) };
  await phone.op("waitingSeen", { ...all, seen: true });
  expect(rows().slice(0, 2)).toEqual(two);
  expect(waits.count("codex")).toBe(2);
  await phone.op("waitingSeen", { ...all, seen: false });
  expect(waits.count("codex")).toBe(14);
  expect(waits.list("codex")).toEqual(twelve);
});

test("a row of Codex that the menu has shown stays seen when a phone takes its clearing back", async () => {
  const { lab, phone, waits, keys } = await twoReplies(),
    take = (seen: boolean) => phone.op("waitingSeen", { keys, seen });
  // The list that is open on the phone still shows both as new.
  waits.look([keys[0]!]);
  await take(true);
  expect(waits.count("codex")).toBe(0);
  await take(false);
  expect(waits.list("codex").map((x) => [x.key, x.seen])).toEqual([
    [keys[1], false],
    [keys[0], true],
  ]);
  // Also when it was shown there after the clearing, and when Codex could not be read in between.
  await take(true);
  waits.look([keys[1]!]);
  chmodSync(lab.codex.home, 0o777);
  await known(lab);
  chmodSync(lab.codex.home, 0o700);
  await known(lab);
  await take(false);
  expect(waits.count("codex")).toBe(0);
  // Whoever takes back what the menu has shown leaves nothing of that.
  waits.look(keys, false);
  await take(true);
  expect(waits.count("codex")).toBe(0);
  await take(false);
  expect(waits.count("codex")).toBe(2);
  // What is no longer on offer is forgotten here, too.
  const { drawn } = waits as any;
  waits.look([keys[0]!, waits.list("omp")[0]!.key]);
  expect([...drawn]).toEqual([keys[0]]);
  lab.codexStarts(null, waits.codex!.thread(keys[0]!)!.thread);
  await known(lab);
  expect(drawn.size).toBe(0);
});

test("a row of Codex that the menu has shown stays seen, also when it says so while Codex cannot be read", async () => {
  const { lab, phone, waits, keys } = await twoReplies();
  await phone.op("waitingSeen", { keys, seen: true });
  chmodSync(lab.codex.home, 0o777);
  await known(lab);
  waits.look([keys[0]!]);
  chmodSync(lab.codex.home, 0o700);
  await known(lab);
  await phone.op("waitingSeen", { keys, seen: false });
  expect(waits.list("codex").map((x) => [x.key, x.seen])).toEqual([
    [keys[1], false],
    [keys[0], true],
  ]);
});

// Pocket has started since, and the menu still has to say what it had on the screen a moment before.
test("a row of Codex that the menu has shown stays seen, also when it says so before the first look", async () => {
  const { lab, phone, keys } = await twoReplies();
  await phone.op("waitingSeen", { keys, seen: true });
  chmodSync(lab.codex.home, 0o777);
  await lab.restart();
  await phone.renews();
  const { waits } = lab.app.desk!;
  waits.look([keys[0]!]);
  await phone.op("waitingSeen", { keys, seen: false });
  chmodSync(lab.codex.home, 0o700);
  await known(lab);
  expect(waits.list("codex").map((x) => [x.key, x.seen])).toEqual([
    [keys[1], false],
    [keys[0], true],
  ]);
});

test("what is taken back while Codex cannot be read is taken back all the same", async () => {
  const { lab, phone, waits, keys } = await twoReplies();
  await phone.op("waitingSeen", { keys, seen: true });
  chmodSync(lab.codex.home, 0o777);
  await known(lab);
  await phone.op("waitingSeen", { keys, seen: false });
  chmodSync(lab.codex.home, 0o700);
  await known(lab);
  expect(waits.count("codex")).toBe(2);
});

// Pocket has started since, and no look at Codex has told yet what is on offer.
test("what is taken back before the first look at Codex is taken back all the same", async () => {
  for (const unreadable of [false, true]) {
    const { lab, phone, waits, keys, window } = await twoReplies();
    await phone.op("waitingSeen", { keys, seen: true });
    const omp = waits.list("omp")[0]!.key;
    waits.look([omp]);
    if (unreadable) chmodSync(lab.codex.home, 0o777);
    await lab.restart();
    await phone.renews();
    // Its window is still there, or the last number below could be nothing but 0.
    await lab.relinks(window);
    if (unreadable) await lab.pass(8 * second);
    await phone.op("waitingSeen", { keys: [...keys, omp], seen: false });
    chmodSync(lab.codex.home, 0o700);
    await known(lab);
    const now = lab.app.desk!.waits;
    // A row of OMP is none that a device can have got.
    expect([now.count("codex"), now.size("omp"), now.count("omp")]).toEqual([2, 1, 0]);
  }
});

test("only a paired device of this computer says what was seen, in the right shape", async () => {
  const { lab, phone, waits, keys } = await twoReplies(),
    office = await lab.visitor(),
    { epoch } = (await phone.look()).client;
  const outcome = (page: Phone, more: object) =>
    page.call({ op: "waitingSeen", epoch, keys, ...more }).then(
      () => "done",
      (e: Error) => e.message,
    );
  for (const [more, wanted] of [
    [{ epoch: epoch - 1 }, "stale"],
    [{ epoch: "1" }, "stale"],
    [{ keys: [] }, "format"],
    [{ keys: keys[0] }, "format"],
    [{ keys: [keys[0], "账本对账"] }, "format"],
    [{ keys: Array(33).fill(keys[0]) }, "format"],
    [{ seen: "yes" }, "format"],
    [{ seen: null }, "format"],
    [{ room: "" }, "format"],
  ] as const)
    expect([more, await outcome(phone, more)]).toEqual([more, wanted]);
  expect(await outcome(office, {})).toBe("view");
  expect([waits.count("codex"), waits.count("omp")]).toEqual([2, 1]);
  expect(await outcome(phone, { keys: Array(32).fill(keys[0]) })).toBe("done");
  expect(waits.count("codex")).toBe(1);
});

// It has no name here, and there is no list where such a page is let in.
test("a page that only watches cannot say so", async () => {
  const app = await createService(),
    [fromPhone, fromMac] = [secret(), secret()];
  try {
    const post = async (path: string, body: string) =>
      (
        await fetch(app.origin + path, {
          method: "POST",
          headers: { "content-type": "application/jose", origin: app.origin },
          body,
        })
      ).text();
    const packet = async (key: string, message: object) =>
      box(await importKey(key), { id: crypto.randomUUID(), at: Date.now(), message });
    const invite = (await app.issue()).split("#")[1]!;
    await post("/pair", await packet(invite, { op: "pair", fromPhone, fromMac }));
    const keys = [waitingKey("codex", "made-up")];
    const answer = await post("/v1", await packet(fromPhone, { op: "waitingSeen", epoch: 0, keys }));
    expect((await unbox(await importKey(fromMac), answer)).error).toBe("action");
  } finally {
    app.close();
  }
});

// When each source was looked at, in seconds since the start of the service.
async function paced() {
  const lab = await computer(false, withCodex),
    start = lab.now,
    { waits } = lab.app.desk! as any;
  const watch = (name: "codex" | "omp") => {
    const at: number[] = [],
      read = waits[name].read.bind(waits[name]);
    waits[name].read = () => (at.push((lab.now - start) / second), read());
    return () => at.splice(0);
  };
  const [codex, omp] = [watch("codex"), watch("omp")];
  return { lab, waits, looks: () => ({ codex: codex(), omp: omp() }) };
}

test("Codex is looked at right after the start and the windows of OMP after 20 seconds", async () => {
  const { lab, looks } = await paced();
  await lab.pass(19 * second);
  expect(looks()).toEqual({ codex: [1], omp: [] });
  await lab.pass(second);
  expect(looks()).toEqual({ codex: [], omp: [20] });
  // Nobody is there to be shown anything.
  await lab.pass(100 * second);
  expect(looks()).toEqual({ codex: [31, 61, 91], omp: [50, 80, 110] });
});

// Without a link this reply looks like an announcement that brought nothing, and it would be seen for good.
// A new link says nothing for three seconds.
test("a link that is made some seconds after a start is asked before the first look", async () => {
  for (const after of [5, 13, 16]) {
    const lab = await computer(),
      omp = await lab.records(await lab.omp());
    await begun(lab);
    await omp.answers("开发服务器已在后台运行。");
    await lab.pass(12 * minute);
    expect(lab.app.desk!.waits.count("omp")).toBe(1);
    await lab.restart();
    await lab.pass(after * second);
    await lab.relinks(omp);
    await lab.pass(minute);
    expect([after, lab.app.desk!.waits.count("omp")]).toEqual([after, 1]);
  }
});

test("both are looked at every 5 seconds while the menu bar app asks", async () => {
  const { lab, waits, looks } = await paced();
  await lab.pass(50 * second);
  looks();
  waits.reported({});
  await lab.pass(20 * second);
  expect(looks()).toEqual({ codex: [51, 56, 61, 66], omp: [55, 60, 65, 70] });
  // It has gone. A minute and a half later that shows.
  await lab.pass(120 * second);
  expect(looks().codex.slice(-3)).toEqual([131, 136, 166]);
});

test("the same while a paired device is there", async () => {
  const { lab, looks } = await paced();
  await lab.pass(50 * second);
  const phone = await lab.phone();
  await phone.look();
  looks();
  await lab.pass(12 * second);
  expect(looks().codex).toEqual([51, 56, 61]);
  await phone.lock();
  await lab.pass(5 * minute);
  expect(looks().codex.length).toBeLessThan(30);
  await phone.look();
  await lab.pass(second);
  expect(looks().codex).toHaveLength(1);
});

test("both are looked at again at once after the clock was set back", async () => {
  const { lab, looks } = await paced();
  await lab.pass(50 * second);
  looks();
  lab.sets(-hour);
  await lab.pass(second);
  expect(looks()).toEqual({ codex: [51 - 3600], omp: [51 - 3600] });
  await lab.pass(30 * second);
  expect(looks()).toEqual({ codex: [81 - 3600], omp: [81 - 3600] });
});

// The menu bar app asks at any second, and the looks are half a minute apart.
test("a reply is due in the second its minutes are over, also between two looks, and the timer marks none", async () => {
  const lab = await computer(false, withCodex),
    { all } = lab.app.desk!.waits as any,
    marks = all.marks as Map<string, { at: number; reminded?: number }>;
  lab.codexOn();
  await lab.pass(minute);
  lab.codexEnds(lab.codexStarts());
  // The looks are 30 seconds apart. Four replies that are ten seconds apart cannot all fall on one.
  for (let n = 0; n < 3; n++) {
    await lab.pass(10 * second);
    lab.codexEnds(lab.codexStarts("会话" + n));
  }
  await lab.pass(14 * minute);
  expect([marks.size, ...all.due()]).toEqual([4]);
  const ages = new Map<string, number>();
  for (let n = 0; n < 120; n++) {
    await lab.pass(second);
    for (const key of all.due()) if (!ages.has(key)) ages.set(key, lab.now - marks.get(key)!.at);
  }
  expect([...ages.values()]).toEqual(Array(4).fill(15 * minute));
  // Nobody was told, so all of them are due still.
  expect(all.due()).toHaveLength(4);
  for (const mark of marks.values()) expect(mark).not.toHaveProperty("reminded");
});

test("a look that is not over is not begun again, and holds up no stop", async () => {
  const { lab, waits, looks } = await paced(),
    desk = lab.app.desk!;
  let answer!: (windows: []) => void,
    asked = 0;
  (desk as any).desktop.shared = () => (asked++, new Promise((done) => (answer = done)));
  waits.reported({});
  await lab.pass(minute);
  expect(asked).toBe(1);
  expect(looks().omp).toHaveLength(1);
  expect(lab.app.canStop()).toBeTrue();
  expect(lab.app.prepareStop()).toBeTrue();
  await lab.pass(10 * second);
  expect(looks()).toEqual({ codex: [], omp: [] });
  const offered = spyOn(waits.all, "offer");
  const stopped = desk.shutdown().then(() => "stopped");
  expect(await Promise.race([stopped, Bun.sleep(2000).then(() => "held up")])).toBe("stopped");
  // What comes after that counts no more.
  answer([]);
  await Bun.sleep(10);
  expect(offered).not.toHaveBeenCalled();
});

test("a look that ends after its service has gone writes nothing", async () => {
  const { lab, waits } = await paced();
  let answer!: (windows: []) => void;
  (lab.app.desk as any).desktop.shared = () => new Promise((done) => (answer = done));
  await begun(lab);
  const offered = spyOn(waits.all, "offer");
  await lab.restart();
  answer([]);
  await Bun.sleep(10);
  expect(offered).not.toHaveBeenCalled();
});

test("a look at the windows of OMP that fails is not the last one", async () => {
  const { lab, waits } = await linked(),
    read = spyOn((waits as any).omp, "read").mockRejectedValueOnce(new Error("made up"));
  await lab.pass(30 * second);
  expect(read).toHaveBeenCalledTimes(1);
  expect(waits.notes()).toEqual([{ source: "omp", reason: "failed" }]);
  await lab.pass(30 * second);
  expect(read).toHaveBeenCalledTimes(2);
  expect(waits.notes()).toEqual([]);
});

test("a look at Codex that fails ends neither the timer nor the looks after it", async () => {
  const { lab, waits, phone } = await twoReplies(),
    read = spyOn(waits.codex!, "read").mockImplementation(() => {
      throw Error("made up");
    }),
    settle = spyOn((waits as any).all, "settle");
  await lab.pass(10 * second);
  expect(read).toHaveBeenCalledTimes(2);
  expect(settle).toHaveBeenCalledTimes(10);
  // Not the same as nobody waiting, and why is told on this computer only.
  expect(waits.notes()).toEqual([{ source: "codex", reason: "failed" }]);
  expect(waits.health).toEqual({ on: true, readable: false });
  expect(await both(phone)).toMatchObject({ waiting: [], waitingUnreadable: true });
  read.mockRestore();
  await known(lab);
  expect(waits.notes()).toEqual([]);
  expect(waits.count("codex")).toBe(2);
});

// Each look at OMP starts two programs. While they fail that is not worth it every five seconds.
test("after a look that could not read the windows of OMP the next one is half a minute later, whoever is there", async () => {
  const { lab, waits, looks } = await paced(),
    { desktop } = lab.app.desk! as any,
    phone = await lab.phone();
  await lab.pass(48 * second);
  await phone.look();
  waits.reported({});
  const works = desktop.shared;
  desktop.shared = async () => Object.assign([], { unreadable: "registry" });
  looks();
  await lab.pass(70 * second);
  const bad = looks();
  expect(waits.notes()).toEqual([{ source: "omp", reason: "registry" }]);
  expect(bad.omp).toEqual([bad.omp[0]!, bad.omp[0]! + 30, bad.omp[0]! + 60]);
  // Codex is looked at as before.
  expect(bad.codex).toHaveLength(14);
  // The next one can read them, and from there on it is five seconds again.
  desktop.shared = works;
  waits.reported({});
  await lab.pass(35 * second);
  const [first, ...rest] = looks().omp;
  expect(first).toBe(bad.omp[2]! + 30);
  expect(rest).toEqual(rest.map((_, n) => first! + 5 * (n + 1)));
  expect(rest.length).toBeGreaterThan(1);
  expect(waits.notes()).toEqual([]);
});

test("what a look brings may have any shape: it counts as one that failed, and everything else goes on", async () => {
  const shapes = [undefined, null, {}, { candidates: null }, { candidates: [null] }];
  for (const source of ["codex", "omp"] as const) {
    const { lab, waits, phone } = await twoReplies(),
      other = source === "codex" ? "omp" : "codex",
      parts = waits as any,
      rows = { codex: waits.count("codex"), omp: waits.count("omp") },
      failed = [{ source, reason: "failed" }],
      read = spyOn(parts[source], "read"),
      others = spyOn(parts[other], "read"),
      settle = spyOn(parts.all, "settle");
    // How it stands after half a minute in which every look at this source brings that.
    const after = async () => {
      for (const spy of [read, others, settle]) spy.mockClear();
      await lab.pass(30 * second);
      expect(settle).toHaveBeenCalledTimes(30);
      expect(read.mock.calls.length).toBeGreaterThan(0);
      expect(others.mock.calls.length).toBeGreaterThan(0);
      expect(waits.count(other)).toBe(rows[other]);
      expect(waits.health).toEqual({ on: true, readable: source !== "codex" });
      return [waits.notes(), waits.count(source)];
    };
    for (const shape of shapes) {
      read.mockImplementation(() => (source === "omp" ? Promise.resolve(shape) : shape));
      expect([source, shape, ...(await after())]).toEqual([source, shape, failed, 0]);
    }
    if (source === "codex") expect(await both(phone)).toMatchObject({ waiting: [], waitingUnreadable: true });
    read.mockRestore();
    await known(lab);
    expect([source, waits.notes(), waits.count(source)]).toEqual([source, [], rows[source]]);
  }
}, 30_000);

test("a list that takes no offer at all does not end the timer either", async () => {
  const { lab, waits } = await twoReplies(),
    { all } = waits as any,
    settle = spyOn(all, "settle"),
    offer = spyOn(all, "offer").mockImplementation(() => {
      throw Error("made up");
    });
  await lab.pass(minute);
  expect(settle).toHaveBeenCalledTimes(60);
  expect(new Set(offer.mock.calls.map(([source]) => source))).toEqual(new Set(["codex", "omp"]));
  expect(waits.health).toEqual({ on: true, readable: false });
  offer.mockRestore();
  await known(lab);
  expect(waits.health).toEqual({ on: true, readable: true });
  expect([waits.notes(), waits.count("codex"), waits.count("omp")]).toEqual([[], 2, 1]);
});

// The windows of OMP. What a link knows goes before what its file says.
async function linked(called = "样本核对") {
  const lab = await computer(),
    omp = await lab.records(await lab.omp(called)),
    { waits } = lab.app.desk!;
  await begun(lab);
  const row = async () => {
    await lab.pass(30 * second);
    return waits.list("omp")[0];
  };
  return { lab, omp, s: omp.session, waits, row };
}
const done = "三份样本都核对完了。";

test("an OMP session waits once its run is over, under the name it has elsewhere", async () => {
  const { lab, omp, waits, row } = await linked();
  await omp.owner();
  await omp.works("三份样本已经读完。");
  expect(await row()).toBeUndefined();
  await omp.ends(done);
  expect(await row()).toMatchObject({ name: "样本核对", state: "finished", line: done, seen: false });
  expect(waits.count()).toBe(1);
  // The name that the owner gave it.
  const desk = lab.app.desk!;
  await desk.organizer.edit({ kind: "title", ref: "m:" + omp.key, title: "三月样本" }, () => true);
  expect(await row()).toMatchObject({ name: "三月样本" });
});

test("without a title it has no name: neither its folder nor the first words of a prompt", async () => {
  const lab = await computer(),
    // Pocket calls such a session by its folder and a number until it has a title.
    omp = await lab.records(await lab.omp("demo 1a2b", ""));
  await begun(lab);
  await omp.owner("请核对张三的样本", true);
  await omp.ends(done);
  await lab.pass(30 * second);
  const { organizer, waits } = lab.app.desk!,
    ref = "m:" + omp.key,
    named = async () => {
      await lab.pass(30 * second);
      return [organizer.spokenName(omp.session), waits.list("omp")[0]!.name];
    };
  expect(waits.list("omp")).toMatchObject([{ name: "", line: done }]);
  expect(await named()).toEqual([expect.stringContaining("张三"), ""]);
  // OMP has said that there is no title. As long as it has said nothing at all, everywhere else that name
  // of Pocket's own is used.
  omp.session.called = undefined;
  expect(await named()).toEqual(["demo 1a2b", ""]);
  await organizer.edit({ kind: "title", ref, title: "三月样本" }, () => true);
  expect(await named()).toEqual(["三月样本", "三月样本"]);
});

test("a message on its way is the answer, one in a queue that rests is not", async () => {
  const { omp, s, row } = await linked();
  const send = (text: string) => s.send(crypto.randomUUID(), "followUp", text);
  await omp.answers(done);
  expect(await row()).toMatchObject({ line: done });
  // OMP has written nothing yet, so the file still says that the reply waits.
  omp.stalls();
  send("再核对一遍日期");
  expect(await row()).toBeUndefined();
  await omp.repeats();
  await omp.owner("再核对一遍日期");
  send("然后写汇总");
  s.pauseQueue("manual");
  await omp.ends("日期都对。");
  expect(await row()).toMatchObject({ line: "日期都对。", seen: false });
});

test("a run that the owner stopped does not wait, also when it had just failed", async () => {
  const { omp, s, row } = await linked();
  const overloaded = { role: "assistant", stopReason: "error", content: [], errorMessage: "529 overloaded" };
  const entry = { type: "message", id: "e-1", timestamp: new Date().toISOString(), message: overloaded };
  await omp.owner();
  await omp.send({ t: "entry", entry });
  await omp.send({ t: "event", event: { type: "auto_retry_start", attempt: 1, maxAttempts: 2, delayMs: 9 } });
  s.send(crypto.randomUUID(), "stop", "");
  await omp.hookDone();
  expect(s.taskState.result).toBe("stopped");
  // The file says no more than that it failed, some minutes ago.
  for (let n = 0; n < 6; n++) expect(await row()).toBeUndefined();
  await omp.owner();
  await omp.fails("529 overloaded");
  expect(await row()).toMatchObject({ state: "failed" });
});

test("an open question waits, and each approval of one message is one of its own", async () => {
  const { omp, waits, row } = await linked();
  await omp.owner();
  await omp.asks("缺日期的两份要剔除吗？", ["剔除", "保留"]);
  const asked = await row();
  expect(asked).toMatchObject({ state: "question", ask: "缺日期的两份要剔除吗？" });
  await omp.send({ t: "ui-request-end", reqId: 1 + 1 });
  await omp.answers(done);
  await omp.owner();
  await omp.approval("bash", "删掉旧表", "rm old.csv", ["写新表", "touch new.csv"]);
  const first = await row(),
    { openRequest } = omp.session;
  expect(first).toMatchObject({ state: "question", seen: false });
  waits.look([first!.key]);
  const next = Number(openRequest) + 1;
  await omp.send({ t: "ui-request-end", reqId: Number(openRequest) });
  const form = { kind: "select", title: "Allow tool: bash", options: ["Approve", "Deny"], approval: true };
  await omp.send({ t: "ui-request", request: { ...form, reqId: next } });
  const second_ = await row();
  expect(second_).toMatchObject({ state: "question", seen: false });
  expect(new Set([asked!.key, first!.key, second_!.key]).size).toBe(3);
});

test("a new link says nothing until it knows what is open", async () => {
  const { lab, omp, waits, row } = await linked();
  await omp.owner();
  await omp.approval("bash", "删掉旧表", "rm old.csv");
  const asked = (await row())!;
  expect(asked).toMatchObject({ state: "question", seen: false });
  waits.reported({});
  const again = await lab.relinks(omp),
    look = () => (waits as any).readOmp((waits as any).omp);
  // The conversation is there and the question is not yet. The list of OMP tells of it all the while.
  again.needs = true;
  await look();
  expect([again.session.live, again.session.told]).toEqual([true, false]);
  expect(waits.list("omp")).toEqual([asked]);
  // Then the link has the last word.
  await lab.pass(3 * second);
  await look();
  expect(waits.list("omp")).toEqual([]);
});

test("a new link knows of a command that OMP still waits for", async () => {
  const { lab, omp, waits } = await linked();
  await omp.owner();
  await omp.starts("job-1");
  await omp.ends("前两项已经通过，其余还在跑。", "waits");
  const again = await lab.relinks(omp);
  await lab.pass(minute);
  expect(again.session.taskState).toMatchObject({ working: false, leftover: 1 });
  expect(waits.list("omp")).toEqual([]);
  await again.reports("job-1");
  await again.ends("全部通过。");
  await lab.pass(30 * second);
  expect(waits.list("omp")).toMatchObject([{ line: "全部通过。", seen: false }]);
});

test("a command that OMP left alone keeps no reply from waiting", async () => {
  const { omp, s, row } = await linked();
  await omp.owner();
  await omp.leaves("server");
  await omp.ends(done);
  expect(await row()).toMatchObject({ line: done, seen: false });
  expect(s.taskState).toMatchObject({ working: false, leftover: 1 });
});

test("of two windows whose ids begin alike each is asked for its own link", async () => {
  const { lab, omp, waits } = await linked(),
    twin = await lab.records(await lab.twin(omp));
  await omp.answers(done);
  await twin.answers("日期都对。");
  omp.stalls();
  omp.session.send(crypto.randomUUID(), "followUp", "再核对一遍日期");
  await lab.pass(30 * second);
  expect(waits.list("omp")).toMatchObject([{ line: "日期都对。" }]);
});

test("a window without a link is judged by its file", async () => {
  const lab = await computer(),
    omp = await lab.alone();
  await begun(lab);
  await omp.answers(done);
  await lab.pass(30 * second);
  expect(lab.app.desk!.waits.list("omp")).toMatchObject([{ line: done, seen: false }]);
  await omp.owner();
  await lab.pass(30 * second);
  expect(lab.app.desk!.waits.list("omp")).toEqual([]);
});

// A reply that waits, a phone, and the page of another computer that shows this one.
async function answered() {
  const { lab, omp, s, waits, row } = await linked(),
    phone = await lab.phone(),
    office = await lab.visitor();
  await omp.answers(done);
  expect(await row()).toMatchObject({ line: done, seen: false });
  const seen = () => waits.list("omp").map((x) => x.seen);
  const organize = (page: Phone, change: object) => page.op("organize", { change });
  return { lab, omp, s, waits, phone, office, seen, organize };
}

test("a session that is open in front of the owner for three seconds has been seen", async () => {
  const { lab, omp, waits, phone, office, seen } = await answered();
  const other = await lab.omp("月度汇总");
  await phone.opens("", 6 * second);
  await office.opens(omp.room, 10 * second);
  await phone.opens(omp.room, 10 * second, false);
  expect(seen()).toEqual([false]);
  // Two seconds are a glance, twice as well, and so are they after another session.
  for (let n = 0; n < 2; n++) {
    await phone.opens(omp.room, 2 * second);
    await phone.lock();
  }
  await phone.opens(other.room, 6 * second);
  await phone.opens(omp.room, 2 * second);
  await phone.lock();
  await lab.pass(5 * second);
  expect(seen()).toEqual([false]);
  await phone.opens(omp.room, 5 * second);
  expect([seen(), waits.count()]).toEqual([[true], 0]);
  // What comes while it is open never counts.
  const counted: number[] = [];
  const reply = omp.answers("日期都对。");
  for (let n = 0; n < 12; n++) {
    await phone.opens(omp.room, second);
    counted.push(waits.count());
  }
  await reply;
  expect(Math.max(...counted)).toBe(0);
  expect(waits.list("omp")).toMatchObject([{ line: "日期都对。", seen: true }]);
});

// The page goes on naming the session that was chosen last while the workbench, the settings or a sheet
// lies over it.
test("a session that something else of Pocket covers is not in front", async () => {
  const { omp, waits, phone, seen } = await answered(),
    shows = (over: boolean | undefined, ms: number) => ((phone.over = over), phone.opens(omp.room, ms));
  await shows(true, 10 * second);
  expect(seen()).toEqual([false]);
  // A page from before this version does not say it, so nobody knows.
  await shows(undefined, 10 * second);
  expect(seen()).toEqual([false]);
  // What lies over it goes away: the three seconds begin then, each time.
  for (let n = 0; n < 2; n++) {
    await shows(false, 2 * second);
    await shows(true, 2 * second);
  }
  await shows(false, 2 * second);
  // It came and went within the same second.
  await shows(true, 0);
  await shows(false, 2 * second);
  await phone.lock();
  expect(seen()).toEqual([false]);
  // Counted from the first second that passes.
  await shows(false, 3 * second);
  await phone.lock();
  expect(seen()).toEqual([false]);
  await shows(false, 4 * second);
  expect([seen(), waits.count()]).toEqual([[true], 0]);
});

// A page asks once and gets its answer after eight seconds at the latest. In between it says nothing.
test("one word that something lies over the session holds until the next", async () => {
  const { lab, omp, phone, seen } = await answered(),
    says = async (over: boolean | undefined, ms: number) => {
      phone.over = over;
      await phone.opens(omp.room, 0);
      await lab.pass(ms);
      return seen();
    };
  await phone.opens(omp.room, 0);
  for (const over of [true, undefined])
    expect([over, await says(over, 10 * second)]).toEqual([over, [false]]);
  expect(await says(false, 5 * second)).toEqual([true]);
});

test("a word from before that arrives late does not count", async () => {
  const { lab, omp, phone, seen } = await answered(),
    { revision } = await phone.look(0, omp.room);
  phone.over = true;
  await phone.look(revision, omp.room);
  setSystemTime(lab.now - 200);
  phone.over = false;
  const late = phone.look(revision, omp.room);
  setSystemTime(lab.now);
  await late;
  await lab.pass(8 * second);
  expect(seen()).toEqual([false]);
});

test("two glimpses with something else in front between them are two glimpses", async () => {
  const { lab, omp, waits, phone } = await answered(),
    other = await lab.omp("月度汇总");
  // For six seconds, and within one.
  for (const ms of [6 * second, 0])
    for (const between of ["", other.room]) {
      await phone.opens(omp.room, 2 * second);
      await phone.opens(between, ms);
      await phone.opens(omp.room, 2 * second);
      await phone.lock();
      expect([between, ms, waits.count()]).toEqual([between, ms, 1]);
    }
  // Another program was in front of the page.
  await phone.opens(omp.room, 2 * second);
  await phone.opens(omp.room, 6 * second, false);
  await phone.opens(omp.room, 2 * second);
  await phone.lock();
  expect(waits.count()).toBe(1);
});

test("a page from before the sleep of this computer is not in front after it", async () => {
  const { lab, omp, waits, phone } = await answered();
  await phone.opens(omp.room, second);
  lab.sleep(minute);
  await lab.pass(10 * second);
  expect(waits.count()).toBe(1);
});

test("a page that does not say which session is chosen has nothing in front", async () => {
  const { lab, omp, phone, seen } = await answered();
  await phone.opens(omp.room, 2 * second);
  // As after an answer that did not arrive.
  await phone.call({ op: "sync", since: 0, marks: [], over: false });
  await lab.pass(8 * second);
  expect(seen()).toEqual([false]);
  await phone.opens(omp.room, 5 * second);
  expect(seen()).toEqual([true]);
});

test("whether something lies over the session is yes, no or not said", async () => {
  const { phone } = await answered(),
    ask = (message: object) =>
      phone.call({ op: "sync", since: 0, ...message }).then(
        () => "taken",
        (e: Error) => e.message,
      ),
    page = { marks: [], catalogId: "0".repeat(32), focus: "", hold: [], visible: true, cursor: 0 };
  for (const more of [{}, { marks: [] }, page])
    for (const over of [true, false]) expect(await ask({ ...more, over })).toBe("taken");
  for (const over of ["", "yes", 0, 1, null, [], {}])
    for (const more of [{}, page]) expect([over, await ask({ ...more, over })]).toEqual([over, "format"]);
});

test("what is taken back stays so while another page of Pocket is in front", async () => {
  const { lab, omp, waits, phone } = await answered(),
    clear = async (value: boolean) => {
      const { client } = await phone.look(0, omp.room),
        change = { kind: "caughtUp", tasks: [lab.ticket], asked: [], value };
      await phone.call({ op: "organize", epoch: client.epoch, change });
      return waits.count();
    };
  // The list lies over the session that was chosen before.
  phone.over = true;
  await phone.opens(omp.room, 6 * second);
  expect([await clear(true), await clear(false)]).toEqual([0, 1]);
  await phone.opens(omp.room, 20 * second);
  expect(waits.count()).toBe(1);
  // With the session itself in front it is seen once more.
  phone.over = false;
  await phone.opens(omp.room, 5 * second);
  expect(waits.count()).toBe(0);
});

test("a page that iOS stopped has not shown what came after that", async () => {
  const { lab, omp, waits, phone } = await answered();
  await phone.opens(omp.room, 6 * second);
  expect(waits.count()).toBe(0);
  // The page was in front, and Pocket has not heard that it is no more.
  await omp.owner("再核对一遍日期");
  await lab.pass(5 * second);
  await omp.ends("日期都对。");
  await lab.pass(minute);
  expect(waits.list("omp")).toMatchObject([{ line: "日期都对。", seen: false }]);
});

test("a result that is opened has been seen, an earlier one says nothing of the last", async () => {
  const { lab, omp, phone, office, seen } = await answered(),
    open = (page: Phone, n: number) => page.call({ op: "result", id: lab.tickets[n].id });
  await open(office, 0);
  expect(seen()).toEqual([false]);
  await open(phone, 0);
  expect(seen()).toEqual([true]);
  await omp.owner();
  await lab.pass(5 * second);
  await omp.ends("日期都对。");
  await lab.pass(30 * second);
  expect(seen()).toEqual([false]);
  await open(phone, 1);
  expect(seen()).toEqual([false]);
  await open(phone, 0);
  expect(seen()).toEqual([true]);
});

test("a result that is marked as read has been seen", async () => {
  const { lab, phone, office, seen, organize } = await answered(),
    review = (page: Phone, read: boolean) => organize(page, { kind: "reviewTask", id: lab.ticket, read });
  await review(office, true);
  await review(phone, false);
  expect(seen()).toEqual([false]);
  await review(phone, true);
  expect(seen()).toEqual([true]);
  // A tick that is taken away there is not one here.
  await review(phone, false);
  expect(seen()).toEqual([true]);
});

test("what is cleared all at once has been seen, until that is taken back", async () => {
  const { lab, omp, s, waits, phone, office, organize } = await answered(),
    other = await lab.records(await lab.omp("月度汇总"));
  await other.answers("汇总表已经更新。");
  await omp.answers(done + "\n\n要现在发出去吗？");
  await lab.pass(30 * second);
  const change = {
    kind: "caughtUp",
    tasks: [lab.tickets.find((t) => t.ref === "m:" + other.key)!.id],
    asked: [{ room: s.id, at: s.askedAt }],
  };
  const clear = async (page: Phone, value: boolean) => {
    await organize(page, { ...change, value });
    return waits.count("omp");
  };
  expect(waits.count("omp")).toBe(2);
  expect(await clear(office, true)).toBe(2);
  expect(await clear(phone, true)).toBe(0);
  expect(await clear(office, false)).toBe(0);
  expect(await clear(phone, false)).toBe(2);
  // Nothing of it comes back by itself.
  await lab.pass(2 * minute);
  expect(waits.count("omp")).toBe(2);
  // Another question than the one that stands there now.
  const early = { ...change, tasks: [], asked: [{ room: s.id, at: s.askedAt - 1 }], value: true };
  await organize(phone, early);
  expect(waits.count("omp")).toBe(2);
});

test("clearing and taking back count also before the reply is in the list", async () => {
  const { lab, omp, waits, phone, organize } = await answered();
  // The windows have just been looked at, and are again in five seconds.
  const justLooked = async () => {
    do await lab.pass(second);
    while ((waits as any).looked.omp !== lab.now);
  };
  const answers = async (words: string) => {
    await omp.owner();
    await justLooked();
    await omp.ends(words);
  };
  await answers("日期都对。");
  const change = { kind: "caughtUp", tasks: [lab.ticket], asked: [] };
  expect(waits.list("omp")).not.toMatchObject([{ line: "日期都对。" }]);
  await organize(phone, { ...change, value: true });
  await organize(phone, { ...change, value: false });
  await lab.pass(30 * second);
  expect(waits.list("omp")).toMatchObject([{ line: "日期都对。", seen: false }]);
  // A reply that came between two looks, while the one before it was still in the list.
  await justLooked();
  await omp.owner();
  await omp.ends("金额也对。");
  expect(waits.list("omp")).toMatchObject([{ line: "日期都对。" }]);
  for (const value of [true, false]) await organize(phone, { ...change, tasks: [lab.ticket], value });
  await lab.pass(30 * second);
  expect(waits.list("omp")).toMatchObject([{ line: "金额也对。", seen: false }]);
  await answers("汇总表已经更新。");
  for (const value of [true, false, true]) await organize(phone, { ...change, tasks: [lab.ticket], value });
  await lab.pass(30 * second);
  expect(waits.list("omp")).toMatchObject([{ line: "汇总表已经更新。", seen: true }]);
});

// What the phone does with the list of results: all of them at once, and that taken back.
async function clearing() {
  const all = await answered(),
    { lab, waits, phone, organize } = all;
  const clear = async (value: boolean, tasks = [lab.ticket]) => {
    await organize(phone, { kind: "caughtUp", tasks, asked: [], value });
    return waits.count("omp");
  };
  return { ...all, clear };
}

// A link ends after some hours without use, and the window goes on in the terminal. No new result comes
// from there, so the old one stays the latest.
test("an old result says nothing of a newer reply, however it is seen", async () => {
  const { lab, omp, waits, phone, organize, clear } = await clearing(),
    id = lab.ticket;
  omp.session.close();
  (lab.app.desk as any).desktop.invalidate();
  const says = (role: string, words: string) =>
    appendFileSync(
      omp.file,
      JSON.stringify({
        ...{ type: "message", id: crypto.randomUUID(), timestamp: new Date().toISOString() },
        message: { role, stopReason: "stop", content: [{ type: "text", text: words }] },
      }) + "\n",
    );
  const ways: [string, () => Promise<unknown>][] = [
    ["cleared", () => clear(true, [id])],
    ["ticked", () => organize(phone, { kind: "reviewTask", id, read: true })],
    ["opened", () => phone.call({ op: "result", id })],
  ];
  await lab.pass(hour);
  // In the list already, and not there yet.
  for (const [way, sees] of ways)
    for (const wait of [minute, 0]) {
      const line = `金额有两处不对，${way} ${wait}。`;
      says("user", "再核对一遍");
      says("assistant", line);
      await lab.pass(wait);
      await sees();
      await lab.pass(30 * second);
      expect(waits.list("omp")).toMatchObject([{ line, seen: false }]);
    }
});

test("a result that is opened at once has been seen, although its reply is not in the list yet", async () => {
  const { lab, omp, waits, phone } = await answered();
  (waits as any).looking = true; // A look that takes its time.
  await omp.owner();
  await lab.pass(5 * second);
  await omp.ends("日期都对。");
  expect(waits.list("omp")).not.toMatchObject([{ line: "日期都对。" }]);
  await phone.call({ op: "result", id: lab.ticket });
  (waits as any).looking = false;
  await lab.pass(30 * second);
  expect(waits.list("omp")).toMatchObject([{ line: "日期都对。", seen: true }]);
});

test("what is taken back while the windows cannot be read is taken back all the same", async () => {
  const { lab, waits, clear } = await clearing(),
    { desktop } = lab.app.desk as any,
    { shared } = desktop,
    unreadable = async () => Object.assign([], { unreadable: "registry" });
  await clear(true);
  desktop.shared = unreadable;
  await lab.pass(10 * second);
  await clear(false);
  desktop.shared = shared;
  await lab.pass(30 * second);
  expect(waits.list("omp")).toMatchObject([{ line: done, seen: false }]);
  // Both happen while nothing can be read, and the clearing alone.
  for (const back of [true, false]) {
    desktop.shared = unreadable;
    await lab.pass(10 * second);
    await clear(true);
    if (back) await clear(false);
    desktop.shared = shared;
    await lab.pass(30 * second);
    expect(waits.count("omp")).toBe(back ? 1 : 0);
  }
  expect(await clear(false)).toBe(1);
});

test("only what the clearing itself has changed is taken back", async () => {
  const { lab, omp, waits, phone, organize, clear } = await clearing(),
    [row] = waits.list("omp");
  // Nobody had seen it.
  expect([await clear(true), await clear(false)]).toEqual([0, 1]);
  await lab.pass(minute);
  expect(waits.count("omp")).toBe(1);
  // The menu has shown another row in between.
  await clear(true);
  waits.look([waitingKey("omp", "another")]);
  expect(await clear(false)).toBe(1);
  // Cleared twice, as by two devices.
  expect([await clear(true), await clear(true), await clear(false)]).toEqual([0, 0, 1]);
  // The same message once more says nothing of what was seen meanwhile.
  waits.look([row!.key]);
  expect(await clear(false)).toBe(0);
  // Each time a new reply, seen in one of the ways there are, before the clearing or after it.
  const ways: [string, () => unknown][] = [
    ["menu", () => waits.look([waits.list("omp")[0]!.key])],
    ["in front", () => phone.opens(omp.room, 5 * second)],
    ["opened", () => phone.call({ op: "result", id: lab.ticket })],
    ["ticked", () => organize(phone, { kind: "reviewTask", id: lab.ticket, read: true })],
  ];
  for (const [way, sees] of ways)
    for (const since of [false, true]) {
      await omp.owner();
      await lab.pass(5 * second);
      await omp.ends("日期都对。");
      await lab.pass(30 * second);
      expect([way, waits.count("omp")]).toEqual([way, 1]);
      if (since) await clear(true);
      await sees();
      expect([way, waits.count("omp")]).toEqual([way, 0]);
      if (!since) await clear(true);
      expect([way, since, await clear(false)]).toEqual([way, since, 0]);
      await lab.pass(30 * second);
      expect([way, since, waits.count("omp")]).toEqual([way, since, 0]);
    }
});

test("an undo says nothing of a later reply that another device has cleared", async () => {
  const { lab, omp, waits, clear } = await clearing(),
    { ticket } = lab;
  await clear(true);
  await omp.owner();
  await lab.pass(5 * second);
  await omp.ends("日期都对。");
  await lab.pass(30 * second);
  expect([await clear(true), await clear(false, [ticket])]).toEqual([0, 0]);
  expect(await clear(false)).toBe(1);
  expect(waits.list("omp")).toMatchObject([{ line: "日期都对。" }]);
});

test("a reply that was in front before the list knew of it stays seen", async () => {
  const { lab, omp, waits, phone, clear } = await clearing();
  (waits as any).looking = true;
  await omp.owner();
  await lab.pass(5 * second);
  await omp.ends("日期都对。");
  await phone.opens(omp.room, 5 * second);
  await phone.lock();
  await clear(true);
  await clear(false);
  (waits as any).looking = false;
  await lab.pass(30 * second);
  expect(waits.list("omp")).toMatchObject([{ line: "日期都对。", seen: true }]);
});

test("what is taken back is a reply that OMP has added something to since", async () => {
  const { lab, omp, waits, phone, clear } = await clearing(),
    { ticket } = lab,
    open = (id: string) => phone.call({ op: "result", id });
  expect(await clear(true)).toBe(0);
  // The same reply for the list, and a result of its own for the phone.
  await omp.reports("job-1");
  await omp.ends("汇总表也写好了。");
  await lab.pass(30 * second);
  expect(lab.ticket).not.toBe(ticket);
  expect(waits.count("omp")).toBe(0);
  expect(await clear(false, [ticket])).toBe(1);
  // The earlier result says nothing of the addition.
  await open(ticket!);
  expect(waits.count("omp")).toBe(1);
  await open(lab.ticket!);
  expect(waits.count("omp")).toBe(0);
});

// The next message was waiting already, and OMP is quick.
test("a result says nothing of a reply that came after it was seen", async () => {
  const { lab, omp, waits, phone, clear } = await clearing();
  for (const sees of [() => phone.call({ op: "result", id: lab.ticket }), () => clear(true)]) {
    await omp.owner();
    await lab.pass(5 * second);
    await omp.says("第一件好了。");
    await lab.pass(second);
    await sees();
    await omp.owner("第二件");
    await lab.pass(second);
    await omp.says("第二件错了。");
    await lab.pass(30 * second);
    expect(waits.list("omp")).toMatchObject([{ line: "第二件错了。", seen: false }]);
  }
});

// A page on this computer goes by the same clock.
test("what was seen while the clock was ahead says nothing of later replies", async () => {
  const { lab, omp, waits, phone, clear } = await clearing();
  for (const sees of [() => phone.call({ op: "result", id: lab.ticket }), () => clear(true)]) {
    lab.sets(3 * hour);
    await lab.pass(minute);
    await omp.answers("日期都对。");
    await lab.pass(30 * second);
    await sees();
    expect(waits.count("omp")).toBe(0);
    lab.sets(-3 * hour);
    await lab.pass(minute);
    await omp.answers("金额也对。");
    await lab.pass(minute);
    expect(waits.count("omp")).toBe(1);
  }
});

// The clock is put right a moment after the reply: the result and its reply still lie ahead of it.
for (const way of ["opened", "ticked", "cleared"])
  test("a result from a clock that was ahead has been seen once it is " + way, async () => {
    const { lab, omp, waits, phone, organize, clear } = await clearing();
    await clear(true);
    lab.sets(20 * second);
    await lab.pass(minute);
    await omp.answers("日期都对。");
    await lab.pass(6 * second);
    lab.sets(-20 * second);
    await lab.pass(6 * second);
    expect(waits.list("omp")).toMatchObject([{ line: "日期都对。", seen: false }]);
    const id = lab.ticket;
    expect(lab.tickets[0]!.at).toBeGreaterThan(lab.now);
    if (way === "opened") await phone.call({ op: "result", id });
    else if (way === "ticked") await organize(phone, { kind: "reviewTask", id, read: true });
    else await clear(true);
    await lab.pass(minute);
    expect(waits.list("omp")).toMatchObject([{ line: "日期都对。", seen: true }]);
    // What comes later is news all the same.
    await omp.answers("金额也对。");
    await lab.pass(minute);
    expect(waits.list("omp")).toMatchObject([{ line: "金额也对。", seen: false }]);
  });

// A few seconds are enough: the clock is put right between a reply and the look at its result.
test("a result that lies ahead of the clock says nothing of a reply that comes right after it was seen", async () => {
  const { lab, omp, waits, phone, clear } = await clearing();
  for (const sees of [() => phone.call({ op: "result", id: lab.ticket }), () => clear(true)]) {
    lab.sets(5 * second);
    await lab.pass(minute);
    // The menu asks, so the windows are looked at every five seconds.
    waits.reported({});
    await omp.owner();
    do await lab.pass(second);
    while ((waits as any).looked.omp !== lab.now);
    await lab.pass(3 * second);
    await omp.says("日期都对。");
    await lab.pass(2 * second);
    lab.sets(-5 * second);
    await sees();
    expect(waits.list("omp")).toMatchObject([{ line: "日期都对。", seen: true }]);
    await omp.owner("金额呢？");
    await lab.pass(4 * second);
    await omp.says("金额有两处不对。");
    await lab.pass(minute);
    expect(waits.list("omp")).toMatchObject([{ line: "金额有两处不对。", seen: false }]);
  }
});

test("four seconds after a result it is another reply", async () => {
  const { lab, omp, waits, phone } = await clearing(),
    { id, at } = lab.tickets[0]!;
  omp.session.close();
  (lab.app.desk as any).desktop.invalidate();
  for (const [role, words] of [
    ["user", "再核对一遍"],
    ["assistant", "金额有两处不对。"],
  ])
    appendFileSync(
      omp.file,
      JSON.stringify({
        ...{ type: "message", id: crypto.randomUUID(), timestamp: new Date(at + 4 * second).toISOString() },
        message: { role, stopReason: "stop", content: [{ type: "text", text: words }] },
      }) + "\n",
    );
  await lab.pass(minute);
  await phone.call({ op: "result", id });
  await lab.pass(30 * second);
  expect(waits.list("omp")).toMatchObject([{ line: "金额有两处不对。", seen: false }]);
});

// Its word may come a moment after the windows could be read for the last time.
test("what the menu has shown stays seen, also when it says so while the windows cannot be read", async () => {
  const { lab, waits, clear } = await clearing(),
    { desktop } = lab.app.desk as any,
    { shared } = desktop,
    key = waits.list("omp")[0]!.key;
  await clear(true);
  desktop.shared = async () => Object.assign([], { unreadable: "registry" });
  await lab.pass(10 * second);
  waits.look([key]);
  desktop.shared = shared;
  await lab.pass(30 * second);
  expect(await clear(false)).toBe(0);
});

// The list has room for twelve.
test("fourteen windows are cleared and taken back, but for the one that the menu had shown", async () => {
  const lab = await computer(),
    phone = await lab.phone(),
    { waits } = lab.app.desk!,
    omps: Omp[] = [];
  await begun(lab);
  for (let n = 1; n <= 14; n++) omps.push(await lab.records(await lab.omp("会话" + n)));
  await lab.pass(30 * second);
  for (const omp of omps) await omp.answers(omp.called + "好了。");
  await lab.pass(30 * second);
  const change = { kind: "caughtUp", tasks: lab.tickets.map((t) => t.id), asked: [] },
    clear = async (value: boolean) => {
      await phone.op("organize", { change: { ...change, value } });
      return waits.count("omp");
    };
  expect([waits.count("omp"), await clear(true), await clear(false)]).toEqual([14, 0, 14]);
  waits.look([waits.list("omp")[3]!.key]);
  expect([await clear(true), await clear(false)]).toEqual([0, 13]);
});

// The open list on a phone keeps its undo over that. What was cleared is no longer known then.
test("a clearing from before a start of Pocket is taken back, too", async () => {
  const started = async () => {
    const { lab, omp, clear } = await clearing(),
      change = { kind: "caughtUp", tasks: [lab.ticket], asked: [] };
    expect(await clear(true)).toBe(0);
    await lab.pass(minute);
    await lab.restart();
    const { room } = await lab.relinks(omp),
      phone = await lab.phone(),
      { waits } = lab.app.desk!;
    const again = async (value: boolean) => {
      await phone.op("organize", { change: { ...change, value } });
      return waits.list("omp").map((x) => [x.line, x.seen]);
    };
    const later = async () => {
      await lab.pass(30 * second);
      return waits.list("omp").map((x) => [x.line, x.seen]);
    };
    return { lab, room, phone, waits, again, later };
  };
  {
    const { waits, again, later } = await started();
    expect(await later()).toEqual([[done, true]]);
    expect(await again(false)).toEqual([[done, false]]);
    // Once. After that it is known how a reply was seen.
    waits.look([waits.list("omp")[0]!.key]);
    expect(await again(false)).toEqual([[done, true]]);
    expect(await later()).toEqual([[done, true]]);
  }
  {
    // The menu has shown it since the start.
    const { waits, again, later } = await started();
    await later();
    waits.look([waits.list("omp")[0]!.key]);
    expect(await again(false)).toEqual([[done, true]]);
  }
  // Before the first look at the windows, when no reply is known yet.
  const early = await started();
  expect(await early.again(false)).toEqual([]);
  expect(await early.later()).toEqual([[done, false]]);
  // And cleared once more, or in front, before that look.
  const cleared = await started(),
    counts = new Set<number>();
  await cleared.again(false);
  await cleared.again(true);
  for (let n = 0; n < 40; n++) {
    await cleared.lab.pass(second);
    counts.add(cleared.waits.count("omp"));
  }
  expect([...counts]).toEqual([0]);
  expect(cleared.waits.list("omp")).toMatchObject([{ line: done, seen: true }]);
  const front = await started();
  await front.again(false);
  await front.phone.opens(front.room, 5 * second);
  await front.phone.lock();
  expect(await front.later()).toEqual([[done, true]]);
  // Seen since the start, so it is not the clearing alone.
  const since = await started();
  await since.phone.opens(since.room, 40 * second);
  expect(await since.again(false)).toEqual([[done, true]]);
});

test("what is known of results has an end", async () => {
  const lab = await computer(),
    waits = lab.app.desk!.waits as any;
  const read = (id: string) => waits.read(new Map([[id, lab.now]]));
  read("s");
  const first = waits.reads.get("s");
  for (let n = 0; n < 200; n++) for (const id of ["s", "s-" + n]) read(id);
  expect([waits.reads.size, waits.reads.has("s-0")]).toEqual([128, false]);
  // What is used all the time stays.
  expect(waits.reads.get("s")).toBe(first);
});

// The control socket as scripts/live.ts opens it. The menu bar app and the CLI ask here.
function local(lab: Lab) {
  const path = join(lab.home, "control.sock"),
    server = controlSocket(path, lab.app, lab.devices, () => ({}), undefined, lab.app.desk!.waits);
  const ask = async (route: string, body?: object) => {
    const res = await fetch("http://localhost" + route, {
      unix: path,
      headers: { host: "pocket.local" },
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as any;
  };
  return { state: () => ask("/state"), waiting: (said = {}) => ask("/waiting", said), server };
}

test("the state on this computer says how it stands with Codex", async () => {
  const lab = await computer(false, withCodex),
    { state, server } = local(lab);
  try {
    expect((await state()).codex).toEqual({ on: false, readable: false, reason: "off", send: false });
    lab.codexOn(true);
    // More than a list has room for. The number is of all of them.
    for (let n = 0; n < 12; n++) lab.codexEnds(lab.codexStarts());
    await known(lab);
    lab.codexEnds(lab.codexStarts("月度汇总"));
    await (await lab.alone()).answers(done); // That is none of Codex.
    await known(lab);
    const { home } = lab.codex;
    expect(lab.app.desk!.waits.list("codex")).toHaveLength(12);
    expect((await state()).codex).toEqual({
      on: true,
      home,
      readable: true,
      waiting: 13,
      unseen: 1,
      send: true,
    });
    chmodSync(home, 0o777);
    await known(lab);
    expect((await state()).codex).toEqual({
      ...{ on: true, home, readable: false, reason: "mode:folder", waiting: 0, unseen: 0, send: true },
    });
  } finally {
    server.stop(true);
  }
  const without = await computer(),
    other = local(without);
  expect(await other.state()).not.toHaveProperty("codex");
  other.server.stop(true);
});

test("how many wait in Codex is told only after a look at what is switched on now", async () => {
  const lab = await computer(false, withCodex),
    { state, server } = local(lab),
    // Whether Codex is on, and the two numbers when they are told.
    numbers = async () => {
      const { on, waiting, unseen } = (await state()).codex;
      return [on, waiting, unseen].filter((x) => x !== undefined);
    };
  try {
    lab.codexOn();
    const thread = lab.codexStarts();
    // The service has only just started. "None" would be a guess.
    const { codex } = await state();
    expect(codex).toMatchObject({ on: true, readable: true });
    expect(Object.keys(codex).sort()).toEqual(["home", "on", "readable", "send"]);
    await lab.pass(minute);
    expect(await numbers()).toEqual([true, 0, 0]);
    lab.codexEnds(thread);
    await lab.pass(minute);
    expect(await numbers()).toEqual([true, 1, 1]);
    // Off counts at once, not with the next look.
    lab.codexOff();
    expect(await numbers()).toEqual([false]);
    // On again before there was one: what is known is from before.
    lab.codexOn();
    expect(await numbers()).toEqual([true]);
    await lab.pass(minute);
    expect(await numbers()).toEqual([true, 1, 1]);
    lab.codexOff();
    await lab.pass(minute);
    expect(await numbers()).toEqual([false]);
    lab.codexOn();
    expect(await numbers()).toEqual([true]);
    // What was there when it was switched on is listed, and not new.
    await lab.pass(minute);
    expect(await numbers()).toEqual([true, 1, 0]);
  } finally {
    server.stop(true);
  }
});

test("the menu gets the rows of both, and what it has drawn is seen", async () => {
  const lab = await computer(false, withCodex),
    { waiting, server } = local(lab),
    phone = await lab.phone();
  try {
    lab.codexOn();
    await known(lab);
    lab.codexEnds(lab.codexStarts());
    await (await lab.alone("月度汇总")).answers(done);
    await lab.pass(2 * minute); // The phone is long gone.
    const first = await waiting();
    expect(first).toMatchObject({ count: 2, minutes: 15, remind: [], notes: [] });
    expect(first.items.map((x: WaitingItem) => [x.source, x.name, x.seen]).sort()).toEqual([
      ["codex", "账本对账", false],
      ["omp", "月度汇总", false],
    ]);
    // Whoever asks is there to be told: both are looked at more often from now on.
    const looks = spyOn(lab.app.desk!.waits.codex!, "read");
    await lab.pass(20 * second);
    expect(looks).toHaveBeenCalledTimes(4);
    const codex = first.items.find((x: WaitingItem) => x.source === "codex")!.key;
    expect(await waiting({ drawn: [codex] })).toMatchObject({ count: 1 });
    expect((await both(phone)).waiting).toMatchObject([{ key: codex, seen: true }]);
    // One of the two cannot be read. The other is listed all the same.
    chmodSync(lab.codex.home, 0o777);
    (lab.app.desk as any).desktop.shared = async () => Object.assign([], { unreadable: "registry" });
    await known(lab);
    expect(await waiting()).toMatchObject({
      ...{ items: [], count: 0 },
      notes: [
        { source: "omp", reason: "registry" },
        { source: "codex", reason: "mode:folder" },
      ],
    });
  } finally {
    server.stop(true);
  }
});

test("the program that runs for good gives both of them", () => {
  // It cannot be started here: it reads the settings and the sessions of this computer.
  const live = readFileSync(join(import.meta.dir, "../scripts/live.ts"), "utf8");
  expect(/\n {12}nativeNew,\n {12}codex: \{ config: root \},\n/.test(live)).toBeTrue();
  expect(/controlSocket\([^;]{0,300}app\.desk!\.waits,?\s*\);/.test(live)).toBeTrue();
});

// The program that the browser suites start. In this mode there is no OMP at all.
function preview(stderr: "inherit" | "ignore" = "inherit") {
  const child = Bun.spawn([process.execPath, "--no-env-file", "tests/preview.ts", "codex"], {
      cwd: join(import.meta.dir, ".."),
      stdin: "pipe",
      stdout: "pipe",
      stderr,
    }),
    said = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  const line = async () => {
    while (!rest.includes("\n")) {
      const { value, done } = await said.read();
      if (done) throw Error("the preview is gone");
      rest += value;
    }
    const [first] = rest.split("\n");
    rest = rest.slice(first.length + 1);
    return first;
  };
  const tell = async (words: string) => {
    child.stdin.write(words + "\n");
    child.stdin.flush();
    return line();
  };
  return { child, line, tell };
}

test("the preview makes a session of Codex end, ask, go on and be read", async () => {
  const { child, line, tell } = preview(),
    before = globalThis.fetch;
  try {
    const origin = new URL((await line()).split(" ")[1]).origin;
    globalThis.fetch = ((path: string, init: RequestInit) =>
      before(origin + path, { ...init, headers: { ...init.headers, origin } })) as typeof fetch;
    const key = await newIdentity(),
      { code } = await enterTrial("", undefined, key).catch((e) => e);
    expect(await tell("bind " + code)).toBe("linked");
    const keys = await enterTrial("", undefined, key),
      shown = async () => {
        const { waiting } = (await call(keys, { op: "board" })) as any;
        return waiting?.map((x: WaitingItem) => [x.name, x.state, x.seen]);
      };
    expect(await shown()).toBeUndefined();
    const steps: [string, unknown][] = [
      ["codex-on", []],
      ["codex-starts", []],
      ["codex-ends", [["账本对账", "finished", false]]],
      ["codex-reads", [["账本对账", "finished", true]]],
      ["codex-starts", []],
      ["codex-asks", [["账本对账", "question", false]]],
      ["codex-reads", [["账本对账", "question", true]]],
      [
        "codex-fails 月度汇总",
        [
          ["月度汇总", "failed", false],
          ["账本对账", "question", true],
        ],
      ],
      ["codex-off", undefined],
    ];
    for (const [words, rows] of steps) {
      expect(await tell(words)).toBe("fixture-" + words);
      expect([words, await shown()]).toEqual([words, rows]);
    }
  } finally {
    globalThis.fetch = before;
    child.stdin.write("stop\n");
    child.stdin.end();
    await child.exited;
  }
}, 40_000);

test("the preview makes the session of Codex that a suite says was read, and leaves nothing behind", async () => {
  // How it comes to its end: by its input, by a signal, by an error. No device is there to be revoked.
  for (const [end, code] of [
    ["input", 0],
    ["SIGTERM", 0],
    ["revoke last", 1],
  ] as const) {
    const { child, line, tell } = preview("ignore"),
      run = (...command: string[]) => Bun.spawnSync(command).stdout.toString().trim();
    try {
      expect(await line()).toStartWith("READY ");
      // Only the writer that it starts for the made-up Codex tells where its folder is.
      const writer = run("pgrep", "-P", String(child.pid)),
        folder = /\S*\/opk-[^/\s]+/.exec(run("ps", "-o", "args=", "-p", writer))![0];
      expect(existsSync(folder)).toBeTrue();
      expect(await tell("codex-on")).toBe("fixture-codex-on");
      expect(await tell("codex-reads 月度汇总")).toBe("fixture-codex-reads 月度汇总");
      if (end === "input") child.stdin.end();
      else if (end === "SIGTERM") child.kill(end);
      else child.stdin.write(end + "\n");
      expect([end, await child.exited]).toEqual([end, code]);
      expect([end, existsSync(folder)]).toEqual([end, false]);
      const still = () => run("ps", "-o", "args=", "-p", writer);
      for (let n = 0; n < 40 && still(); n++) await Bun.sleep(50);
      expect([end, still()]).toEqual([end, ""]);
    } finally {
      child.kill("SIGKILL");
    }
  }
}, 40_000);

test("a link knows what is open a moment after the conversation has come", async () => {
  const lab = await computer(),
    omp = await lab.omp(),
    s = omp.session;
  // The questions come after the conversation, each in a frame of its own.
  expect([s.live, s.told]).toEqual([true, false]);
  await lab.pass(second);
  expect(s.told).toBeFalse();
  await lab.pass(2 * second);
  expect([s.told, s.openRequest]).toEqual([true, undefined]);
  // One that has come says enough.
  const asked = await lab.omp("月度汇总", undefined, [], true);
  await asked.send({ t: "ui-request", request: { kind: "editor", title: "报告标题", reqId: 4 } });
  expect([asked.session.told, asked.session.openRequest]).toEqual([true, "4"]);
  asked.session.close();
  expect(asked.session.told).toBeFalse();
});

test("of several open requests the first one is the question", async () => {
  const lab = await computer(),
    omp = await lab.omp();
  const ask = (reqId: number) =>
    omp.send({ t: "ui-request", request: { kind: "editor", title: "报告标题", reqId } });
  await omp.owner();
  await ask(12);
  await ask(9);
  expect(omp.session.openRequest).toBe("9");
  await omp.send({ t: "ui-request-end", reqId: 9 });
  expect(omp.session.openRequest).toBe("12");
  await omp.send({ t: "ui-request-end", reqId: 12 });
  expect(omp.session.openRequest).toBeUndefined();
});

test("a session is at it while OMP works or a message is on its way, not while a queue rests", async () => {
  const lab = await computer(),
    omp = await lab.omp(),
    s = omp.session,
    send = (text: string) => s.send(crypto.randomUUID(), "followUp", text);
  expect(s.underway).toBeFalse();
  await omp.answers("三份样本都核对完了。");
  expect(s.underway).toBeFalse();
  // OMP has not taken it yet.
  omp.stalls();
  send("再核对一遍日期");
  expect(s.underway).toBeTrue();
  await omp.repeats();
  await omp.owner("再核对一遍日期");
  expect(s.underway).toBeTrue();
  send("然后写汇总");
  send("最后检查一遍");
  s.pauseQueue("manual");
  await omp.ends("日期都对。");
  expect(s.snapshot().queue).toMatchObject({ paused: "manual" });
  expect(s.hasUnsettledInput).toBeTrue();
  expect(s.underway).toBeFalse();
  // It goes on: the next one leaves in a moment, and until OMP begins nothing else tells.
  s.changeQueue(s.snapshot().queue!.revision, { kind: "resume" });
  expect(s.underway).toBeTrue();
  await Bun.sleep(300);
  expect(omp.got.at(-1)).toBe("然后写汇总");
  await omp.repeats();
  s.pauseQueue("manual");
  expect(s.snapshot()).toMatchObject({ working: false, pending: null });
  expect(s.underway).toBeTrue();
  // What OMP itself keeps in its queue is on its way too.
  const other = await lab.omp("月度汇总");
  const { state } = {
    state: { cwd: "", participants: [], isStreaming: false, queuedMessageCount: 1, sessionName: "月度汇总" },
  };
  await other.send({ t: "state", state });
  expect(other.session.underway).toBeTrue();
  await other.send({ t: "state", state: { ...state, queuedMessageCount: 0 } });
  expect(other.session.underway).toBeFalse();
});

test("the moment of a new link begins when the conversation has come", async () => {
  const lab = await computer(),
    omp = new Omp(lab, "样本核对", "样本核对"),
    s = omp.session;
  lab.app.bridge.sessions.set(omp.room, s);
  await omp.send({
    ...{ t: "welcome", proto: COLLAB_PROTO, entryCount: 1, agents: [], readOnly: false },
    header: { type: "session", id: omp.id, cwd: "", timestamp: "", title: "" },
    state: { cwd: "", participants: [], queuedMessageCount: 0, isStreaming: false, sessionName: "样本核对" },
  });
  // A long one takes its time.
  await lab.pass(5 * second);
  expect([s.live, s.told]).toEqual([false, false]);
  const entry = {
    ...{ type: "message", id: "e-1", parentId: null, timestamp: new Date().toISOString() },
    message: { role: "user", content: [{ type: "text", text: "请核对" }] },
  };
  await omp.send({ t: "snapshot-chunk", entries: [entry], final: true });
  await lab.pass(2 * second);
  expect([s.live, s.told]).toEqual([true, false]);
  await lab.pass(second);
  expect(s.told).toBeTrue();
  s.close();
});

test("a reply goes on waiting while OMP shortens the conversation", async () => {
  const { lab, omp, waits } = await answered(),
    { state } = { state: { cwd: "", participants: [], queuedMessageCount: 0, isStreaming: false } };
  const shortens = (isCompacting: boolean) =>
    omp.send({ t: "state", state: { ...state, isCompacting, sessionName: omp.called } });
  await shortens(true);
  expect(omp.session.snapshot().working).toBeTrue();
  expect(omp.session.underway).toBeFalse();
  await lab.pass(30 * second);
  expect(waits.count("omp")).toBe(1);
  await shortens(false);
  await lab.pass(30 * second);
  expect(waits.count("omp")).toBe(1);
});

// Frames of a real OMP, see the head of that file. A new link comes while a command still runs.
test("a new link counts work that began before it, and only while OMP will report on it", () => {
  const recorded = readFileSync(join(import.meta.dir, "omp-19.8.15-frames.txt"), "utf8");
  // The clock is set to the time of the link.
  const frames = (name: string) => {
    const lines = recorded
        .split("\n# " + name + "\n")[1]!
        .split("\n\n")[0]!
        .trim()
        .split("\n"),
      all = lines.map((line) => JSON.parse(line) as { at: number; f: any }),
      live = all.find(({ f }) => f.t === "entry")!;
    setSystemTime(Date.parse(live.f.entry.timestamp) - live.at + all[0]!.at);
    return all.map(({ f }) => f as HostFrame);
  };
  const link = () => {
    const nothing = () => {};
    return new Session("样本核对", "control", "session", nothing, nothing, nothing, false, {
      macKey: "abcdef12-1234",
      project: "demo",
    });
  };
  for (const name of ["relinked", "relinked-helper"]) {
    const s = link(),
      [welcome, history, ...later] = frames(name);
    s.receive(welcome!);
    s.receive(history!);
    expect(s.taskState).toMatchObject({ working: false, leftover: 1 });
    expect(s.underway).toBeTrue();
    for (const f of later) s.receive(f);
    expect(s.underway).toBeFalse();
    s.close();
  }
  {
    // Made up: an OMP that says neither whether a run is over nor which job it waits for, only that a
    // helper is at work. That counts too, also while OMP shortens the conversation, which is no task.
    const s = link(),
      [welcome, history] = frames("relinked-helper") as any[],
      event = (type: string, more = {}) => ({ t: "event", event: { type, ...more } }) as any,
      call = { toolCallId: "call-9", toolName: "task", args: {} },
      helper = (status: string) =>
        ({
          ...{ t: "bus", channel: "task:subagent:lifecycle" },
          data: { id: "job-9", agent: "task", status, parentToolCallId: "call-9", detached: true },
        }) as any;
    s.receive({ ...welcome, entryCount: 2 });
    s.receive({ ...history, entries: history.entries.slice(0, 2) });
    expect([s.live, s.underway]).toEqual([true, false]);
    s.receive(event("agent_start"));
    s.receive(event("tool_execution_start", call));
    s.receive(helper("started"));
    s.receive(event("tool_execution_end", { ...call, isError: false, result: { content: [] } }));
    s.receive(event("agent_end"));
    s.receive({ t: "state", state: { ...welcome.state, isCompacting: true } });
    expect(s.taskState.working).toBeFalse();
    expect(s.underway).toBeTrue();
    s.receive(helper("completed"));
    expect(s.underway).toBeFalse();
    s.close();
  }
  // The owner pressed Esc on the Mac. The command still runs, and OMP does not wait for it any more.
  const s = link(),
    [welcome, history, escaped] = frames("escaped-relinked");
  for (const f of [welcome!, history!]) s.receive(f);
  expect(s.underway).toBeTrue();
  s.receive(escaped!);
  expect(s.taskState).toMatchObject({ result: "stopped", leftover: 1 });
  expect(s.underway).toBeFalse();
  s.close();
});

// A window that Pocket started is closed once it is idle. Not while nobody has seen its reply: then the row
// and the number would leave the menu with it. That holds for four hours, and only against the closing for
// idleness. What the owner asks for is done as before.
const result = "三处差异已经定位，都改好了。";
// OMP is in its own list as long as its process runs. `failing`: that list cannot be read.
const lists = (lab: Lab, omp: Omp, is: { failing?: boolean } = {}) =>
  Object.assign((lab.app.desk as any).desktop, {
    shared: async () =>
      is.failing ? Object.assign([], { unreadable: "failed" }) : omp.open ? [omp.listed] : [],
  });
// Its reply has just been finished. `before`: while OMP is at work.
async function finished(words = result, before: (phone: Phone, omp: Omp) => unknown = () => {}) {
  const lab = await computer(),
    is: { failing?: boolean } = {};
  const omp = await lab.omp("账本对账"),
    phone = await lab.phone();
  lists(lab, omp, is);
  await lab.records(omp);
  omp.withWindow();
  await omp.owner("核对账本");
  await before(phone, omp);
  await lab.pass(40 * second);
  await omp.ends(words);
  const state = () => [omp.open, lab.app.desk!.waits.count()];
  return { lab, omp, phone, is, state };
}
// What the resource page is told of Pocket's windows, and the list of them among the sessions.
const told = async (phone: Phone) => ({
  page: ((await phone.op("resources", { keep: [] })).rows as ProcessRow[])
    .filter((r) => r.kind === "managed")
    .map(({ reason, eligible, idleMs }) => ({
      reason,
      eligible: !!eligible,
      idle: Math.floor(idleMs! / minute),
    })),
  list: ((await phone.op("windows", {})).windows as WindowUsage[]).map((w) => w.state),
});

test("a window that Pocket started stays while nobody has seen its reply", async () => {
  const { lab, phone, state } = await finished(),
    { waits } = lab.app.desk!;
  await lab.pass(20 * minute);
  expect(state()).toEqual([true, 1]);
  // It is idle and may be released. The page says why it stays, and counts no time down.
  expect(await told(phone)).toEqual({
    page: [{ reason: "unseen", eligible: true, idle: 0 }],
    list: ["protected"],
  });
  waits.look(waits.list().map((i) => i.key));
  await lab.pass(3 * minute + 50 * second);
  expect(state()).toEqual([true, 0]);
  // Seen, it is a window like any other. Its idle time began with Pocket's next look, 15 s later at most.
  expect(await told(phone)).toEqual({ page: [{ reason: "idle", eligible: true, idle: 3 }], list: ["idle"] });
  await lab.pass(2 * minute + 10 * second);
  expect(state()).toEqual([false, 0]);
}, 30_000);

test("and for four hours, then it closes like any other and takes its row along", async () => {
  const { lab, phone, state } = await finished();
  await lab.pass(4 * hour - minute);
  expect((await told(phone)).page).toEqual([{ reason: "unseen", eligible: true, idle: 0 }]);
  await lab.pass(4 * minute + 45 * second);
  expect(state()).toEqual([true, 1]);
  // Nobody has seen it still. The idle minutes have begun all the same, and the page counts them.
  expect((await told(phone)).page).toEqual([{ reason: "idle", eligible: true, idle: 3 }]);
  await lab.pass(2 * minute + 15 * second);
  expect(state()).toEqual([false, 0]);
}, 30_000);

test("a phone that has its session in front has seen it", async () => {
  const { lab, omp, phone, state } = await finished();
  await lab.pass(20 * minute);
  await phone.opens(omp.room, 4 * second);
  await phone.lock();
  expect(state()).toEqual([true, 0]);
  await lab.pass(6 * minute);
  expect(state()).toEqual([false, 0]);
}, 30_000);

test.each<[string, (phone: Phone, omp: Omp) => unknown]>([
  ["by hand", (phone, { key, token, room }) => phone.call({ op: "park", key, token, room })],
  [
    "with the button for all that are idle",
    async (phone) => {
      const { check } = await phone.op("resources", { keep: [] });
      expect(await phone.op("releaseIdle", { keep: [], check })).toEqual({ closed: 1, kept: 0, unknown: 0 });
    },
  ],
])(
  "the owner still closes such a window %s",
  async (_, close) => {
    const { lab, omp, phone, state } = await finished();
    await lab.pass(20 * minute);
    expect(state()).toEqual([true, 1]);
    await close(phone, omp);
    await lab.pass(30 * second); // Until the next look at OMP.
    expect(state()).toEqual([false, 0]);
  },
  30_000,
);

// It closes within seconds, before its row is in the list. So nothing holds it yet: the next test has the hold.
test("and the choice to close on success still holds", async () => {
  const { lab, state } = await finished(result, (phone, { room, token, session }) =>
    phone.op("finishClose", { room, token, start: session.taskState.start, enabled: true }),
  );
  await lab.pass(10 * second);
  expect(state()).toEqual([false, 0]);
});

// Closed that soon the window is gone before its row is in the list. A draft on a phone keeps it until then.
test("also when a draft has kept it until its row was there, and the draft goes before the hold", async () => {
  const { lab, phone, state } = await finished(result, async (phone, { room, token, session }) => {
    await phone.op("finishClose", { room, token, start: session.taskState.start, enabled: true });
    await phone.call({ op: "away", hold: [room] });
  });
  await lab.pass(minute);
  expect(state()).toEqual([true, 1]);
  // Another device is told of the draft, not that the window may be released.
  const { page } = await told(await lab.phone());
  expect(page).toEqual([{ reason: "protected", eligible: false, idle: 0 }]);
  await phone.call({ op: "away", hold: [] });
  await lab.pass(30 * second); // Until the next look at OMP.
  expect(state()).toEqual([false, 0]);
});

test("a reply that nobody has seen holds its own window and no other", async () => {
  const { lab, omp, phone } = await finished(),
    // Both ids begin alike. So what Pocket shows of them is the same.
    other = await lab.twin(omp);
  await lab.records(other);
  other.withWindow();
  Object.assign((lab.app.desk as any).desktop, {
    shared: async () => [omp, other].filter((o) => o.open).map((o) => o.listed),
  });
  await other.answers(result);
  await phone.opens(other.room, 4 * second);
  await phone.lock();
  await lab.pass(6 * minute);
  expect([omp.open, other.open, lab.app.desk!.waits.count()]).toEqual([true, false, 1]);
}, 30_000);

test("a question stays longer than that, as before", async () => {
  const { lab, phone, state } = await finished(result + "\n\n" + ask);
  await lab.pass(5 * hour);
  expect(state()).toEqual([true, 1]);
  expect((await told(phone)).page).toEqual([{ reason: "waiting", eligible: false, idle: 0 }]);
}, 30_000);

// The lab's link to a window that was there already lasts an hour, so this is late in the four.
test("a start of Pocket in between changes nothing about the four hours", async () => {
  const { lab, omp } = await finished();
  await lab.pass(3 * hour + 50 * minute);
  await lab.restart();
  const again = await lab.relinks(omp);
  again.child = omp.child;
  lists(lab, again);
  const state = () => [again.open, lab.app.desk!.waits.count()];
  await lab.pass(13 * minute);
  expect(state()).toEqual([true, 1]);
  await lab.pass(3 * minute);
  expect(state()).toEqual([false, 0]);
}, 30_000);

// Shorter than the five idle minutes. In this lab only the list of who waits fails, and the closing goes on
// seeing the window: after a longer while it would close it unseen, for nothing remembers what the list said
// last. In the product the closing asks the same programs, so it sees no window either.
test("nor does a while, shorter than the idle minutes, in which OMP cannot be asked", async () => {
  const { lab, is, state } = await finished();
  await lab.pass(20 * minute);
  is.failing = true;
  await lab.pass(4 * minute);
  is.failing = false;
  await lab.pass(20 * minute);
  expect(state()).toEqual([true, 1]);
}, 30_000);
