// "Who is waiting for me", the second step: what a phone rings for while the owner is at this computer, and
// what it rings for once he leaves. The computer, its menu bar app and the phones are those of alert-lab.ts.
import { afterEach, expect, setDefaultTimeout, setSystemTime, spyOn, test } from "bun:test";
import { chmodSync, lstatSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PushRegistry } from "../src/push.ts";
import { waitingStore } from "../src/waiting.ts";
import { sessionCode } from "../src/waiting-types.ts";
import type { Room } from "../web/ui.ts";
import {
  ask,
  hour,
  Lab,
  minute,
  reading,
  result,
  second,
  soon,
  steps,
  type Menu,
  type Omp,
  type Phone,
  withCodex,
} from "./alert-lab.ts";
import { hidden } from "./codex-home.ts";

// A test here plays up to a quarter of an hour of the service in steps of 20 seconds. On a busy computer that
// takes longer than the five seconds a test has otherwise, and one that ran out left its clock to the next.
setDefaultTimeout(30_000);
const labs: Lab[] = [];
afterEach(async () => {
  setSystemTime();
  for (const lab of labs.splice(0).reverse()) await lab.close();
});
async function computer(...more: ConstructorParameters<typeof Lab>) {
  const lab = new Lab(...more);
  labs.push(lab);
  await lab.open();
  return lab;
}

// Where the owner is. Here the test itself is the menu bar app: it says what it wants, when it wants.
const waits = (lab: Lab) => lab.app.desk!.waits;
const owner = (lab: Lab) => waits(lab).owner;
const says = (lab: Lab, idle: number, locked = false) => lab.local("/waiting", { idle, locked });
// An app that is there all the time, and says the same each time.
async function keeps(lab: Lab, ms: number, idle: number, locked = false) {
  for (const end = lab.now + ms; lab.now < end; await lab.pass(Math.min(20 * second, end - lab.now)))
    await says(lab, idle, locked);
}
// Pocket has started again on a computer whose app tells of the owner.
async function again(...more: ConstructorParameters<typeof Lab>) {
  const lab = await computer(...more);
  await says(lab, 0);
  await lab.pass(second);
  await lab.restart();
  return lab;
}

test("without an app that tells of the owner he is away at once and for good", async () => {
  const lab = await computer(),
    state = () => [owner(lab), waits(lab).reports, waits(lab).polling(), waits(lab).lastHere()];
  expect(state()).toEqual(["away", false, "none", undefined]);
  await lab.pass(2 * minute);
  expect(state()).toEqual(["away", false, "none", undefined]);
  // Neither a sleep nor a clock that is set back makes that uncertain.
  lab.sleep(8 * hour);
  await lab.pass(second);
  expect(state()).toEqual(["away", false, "none", undefined]);
  lab.sets(-hour);
  await lab.pass(second);
  expect(state()).toEqual(["away", false, "none", undefined]);
  // The app of 2.14 asks as well, and tells nothing. After 90 s without a word it counts as gone.
  await lab.local("/waiting", {});
  expect(state()).toEqual(["away", false, "old", undefined]);
  await lab.pass(90 * second);
  expect(state()).toEqual(["away", false, "old", undefined]);
  await lab.pass(second);
  expect(state()).toEqual(["away", false, "none", undefined]);
  await lab.restart();
  expect(state()).toEqual(["away", false, "none", undefined]);
});

test("the first report says at once that he is here, and that there is an app that tells", async () => {
  const lab = await computer();
  await says(lab, 12.5);
  expect([owner(lab), waits(lab).reports, waits(lab).polling()]).toEqual(["here", true, "new"]);
  expect(waits(lab).lastHere()).toBe(lab.now);
  await lab.pass(30 * second);
  expect([owner(lab), waits(lab).lastHere()]).toEqual(["here", lab.now]);
});

test.each<[string, number, boolean, string]>([
  ["the screen is locked", 0, true, "away"],
  ["five minutes without a touch", 300, false, "away"],
  ["almost five minutes", 299.9, false, "here"],
])("a report while he is here: %s", async (_, idle, locked, after) => {
  const lab = await computer();
  await says(lab, 0);
  await lab.pass(5 * second);
  const at = lab.now;
  await says(lab, idle, locked);
  // Only the next second of the service says that he has left, so that all that rests leaves together.
  expect(owner(lab)).toBe("here");
  await lab.pass(second);
  expect(owner(lab)).toBe(after as never);
  expect(waits(lab).lastHere()).toBe(after === "here" ? lab.now : at);
  // Back again: at once.
  await says(lab, 1);
  expect([owner(lab), waits(lab).lastHere()]).toEqual(["here", lab.now]);
});

test("90 seconds without a report, and he is away", async () => {
  const lab = await computer();
  await says(lab, 0);
  await lab.pass(90 * second);
  expect([owner(lab), waits(lab).polling()]).toEqual(["here", "new"]);
  await lab.pass(second);
  expect([owner(lab), waits(lab).polling(), waits(lab).reports]).toEqual(["away", "none", true]);
  expect(waits(lab).lastHere()).toBeUndefined();
  // The app has ended. A sleep makes nothing uncertain any more: nobody would clear that up.
  lab.sleep(hour);
  await lab.pass(second);
  expect(owner(lab)).toBe("away");
  await says(lab, 0);
  expect(owner(lab)).toBe("here");
});

test("a question that is no report ends what was known of him", async () => {
  const lab = await computer();
  for (const body of [{}, { drawn: [] }, { idle: 3 }, { locked: false }, { notify: "allowed" }]) {
    await says(lab, 0);
    await lab.pass(second);
    expect([owner(lab), waits(lab).reports]).toEqual(["here", true]);
    await lab.local("/waiting", body);
    await lab.pass(second);
    expect([owner(lab), waits(lab).reports, waits(lab).polling()]).toEqual(["away", false, "old"]);
    expect(waits(lab).lastHere()).toBeUndefined();
  }
  // Also for the next start.
  await lab.restart();
  expect([owner(lab), waits(lab).reports]).toEqual(["away", false]);
});

test("after a start it is unknown where he is, for 45 seconds at most", async () => {
  const lab = await again();
  expect([owner(lab), waits(lab).reports, waits(lab).polling()]).toEqual(["unknown", true, "none"]);
  expect(waits(lab).lastHere()).toBe(0);
  await lab.pass(44 * second);
  expect(owner(lab)).toBe("unknown");
  await lab.pass(second);
  expect([owner(lab), waits(lab).lastHere()]).toEqual(["away", undefined]);
});

test("or until the first report, whatever that says", async () => {
  let lab = await again();
  await lab.pass(10 * second);
  await says(lab, 20);
  expect([owner(lab), waits(lab).lastHere()]).toEqual(["here", lab.now]);
  lab = await again();
  await lab.pass(10 * second);
  await says(lab, 0, true);
  expect(owner(lab)).toBe("unknown");
  await lab.pass(second);
  expect([owner(lab), waits(lab).lastHere()]).toEqual(["away", 0]);
});

// The clock that the service sees goes by more than a minute from one second to the next: the computer
// slept, or someone has set it.
test.each<[string, (lab: Lab) => void]>([
  ["a sleep", (lab) => lab.sleep(3 * hour)],
  ["a clock that is set ahead", (lab) => lab.sets(2 * minute)],
  ["a clock that is set back", (lab) => lab.sets(-hour)],
])("after %s it is unknown where he is", async (_, jump) => {
  const lab = await computer(),
    jumps = async (locked: boolean) => {
      await keeps(lab, 30 * second, 0, locked);
      expect(owner(lab)).toBe(locked ? "away" : "here");
      jump(lab);
      await lab.pass(second);
      expect(owner(lab)).toBe("unknown");
    };
  // A report that says so: he is here.
  for (const locked of [false, true]) {
    await jumps(locked);
    await says(lab, 2);
    expect(owner(lab)).toBe("here");
  }
  // 90 seconds without any: away.
  await jumps(false);
  await lab.pass(90 * second);
  expect(owner(lab)).toBe("unknown");
  await lab.pass(second);
  expect(owner(lab)).toBe("away");
  // Reports that do not say that he is here: only after five minutes. A computer that wakes for a moment in
  // the night rings nobody.
  await jumps(true);
  const last = waits(lab).lastHere();
  await keeps(lab, 5 * minute - second, 0, true);
  expect(owner(lab)).toBe("unknown");
  await keeps(lab, second, 0, true);
  expect([owner(lab), waits(lab).lastHere()]).toEqual(["away", last]);
});

test("a computer that wakes again and again in the night never says that he has left", async () => {
  const lab = await computer();
  await keeps(lab, minute, 0);
  for (let n = 0; n < 6; n++) {
    lab.sleep(hour);
    // Sometimes it sleeps again before the app has asked.
    await (n % 2 ? lab.pass(15 * second) : keeps(lab, 2 * minute, 0, true));
    expect(owner(lab)).toBe("unknown");
  }
  await says(lab, 0);
  expect(owner(lab)).toBe("here");
});

test("a report that comes before the first second after a sleep is one of after the sleep", async () => {
  const lab = await computer();
  await says(lab, 0);
  await lab.pass(second);
  lab.sleep(hour);
  await says(lab, 1);
  await lab.pass(second);
  expect(owner(lab)).toBe("here");
  lab.sleep(hour);
  await says(lab, 1, true);
  await lab.pass(second);
  expect(owner(lab)).toBe("unknown");
});

test("the clock is set back shortly after an act on a phone, and he still counts as here", async () => {
  const lab = await computer();
  for (const back of [hour, 50 * second]) {
    await says(lab, 0);
    await lab.pass(second);
    waits(lab).acted();
    lab.sets(-back);
    await lab.pass(second);
    await says(lab, 0);
    await lab.pass(second);
    expect(owner(lab)).toBe("here");
  }
  // He was never here later than now.
  await says(lab, 0, true);
  lab.sets(-hour);
  await lab.pass(second);
  expect(waits(lab).lastHere()).toBeLessThanOrEqual(lab.now);
});

test("where no such app can be, nothing that is said makes a difference", async () => {
  const lab = await computer(false, () => ({ menu: false })),
    phone = await lab.phone();
  for (let n = 0; n < 3; n++) {
    await says(lab, 0);
    expect([owner(lab), waits(lab).reports, waits(lab).polling()]).toEqual(["away", false, "none"]);
    expect(waits(lab).lastHere()).toBeUndefined();
    await lab.pass(second);
    expect(owner(lab)).toBe("away");
  }
  expect((await phone.look()).client.push).not.toHaveProperty("rests");
  await lab.restart();
  expect(owner(lab)).toBe("away");
  // A Mac says to its devices that alerts can rest, whether the app is there or not.
  let menu = true;
  const mac = await computer(false, () => ({ menu }));
  expect((await (await mac.phone()).look()).client.push.rests).toBe(true);
  // Nor do the marks of a Mac, on a computer that is none.
  await says(mac, 0);
  menu = false;
  await mac.restart();
  expect([owner(mac), waits(mac).reports, waits(mac).lastHere()]).toEqual(["away", false, undefined]);
});

// What a person did on a phone half a minute after he touched this computer last, he did somewhere else.
const send = (phone: Phone, omp: Omp, action: string, text = "") =>
  phone.call({ op: "send", room: omp.room, tx: crypto.randomUUID(), action, text });
const command = (phone: Phone, omp: Omp, line: string) =>
  phone.call({ op: "command", room: omp.room, tx: crypto.randomUUID(), line });
async function replies(phone: Phone, omp: Omp) {
  const { question } = (await phone.look()).rooms.find((r: Room) => r.id === omp.room);
  await phone.op("answer", { room: omp.room, key: question.id, choice: 0 });
}
// A message that waits behind another one is taken back.
async function unqueues(lab: Lab, phone: Phone, omp: Omp) {
  omp.stalls();
  await send(phone, omp, "followUp", "剔除");
  await says(lab, 0);
  await lab.pass(40 * second);
  const { queue } = (await phone.look()).rooms.find((r: Room) => r.id === omp.room);
  await phone.op("queueChange", { room: omp.room, revision: queue.revision, edit: { kind: "clear" } });
}
type Act = [string, (lab: Lab, phone: Phone, omp: Omp) => unknown];
async function acts(act: Act[1], counts: boolean) {
  const lab = await computer(),
    phone = await lab.phone(),
    omp = await lab.working();
  await says(lab, 0);
  await lab.pass(40 * second);
  await act(lab, phone, omp);
  const since = lab.now;
  await lab.pass(second);
  // It counts when the computer says how long nobody has touched it, and not before.
  expect(owner(lab)).toBe("here");
  await says(lab, 41 + (lab.now - since) / second);
  await lab.pass(second);
  expect(owner(lab)).toBe(counts ? "away" : "here");
  // He touches it again.
  await says(lab, 0);
  expect(owner(lab)).toBe("here");
}
// An approval is not among them: that is given at the computer alone.
test.each<Act>([
  ["a message", (_, phone, omp) => send(phone, omp, "followUp", "剔除")],
  ["a stop", (_, phone, omp) => send(phone, omp, "stop")],
  ["a command", (_, phone, omp) => command(phone, omp, "/session")],
  [
    "an answer",
    async (_, phone, omp) => {
      await omp.asks("导出成哪种格式？", ["文档", "表格"]);
      await replies(phone, omp);
    },
  ],
  ["a change of what waits to be sent", unqueues],
])("%s on a phone says that he is not at this computer", (_, act) => acts(act, true));

test.each<Act>([
  ["a page that is open", (_, phone, omp) => phone.opens(omp.room, 5 * second)],
  ["the workbench", (_, phone) => phone.call({ op: "board" })],
  ["the list of all windows", (_, phone) => phone.op("windows", {})],
  // Nobody here knows who sits in front of that one.
  [
    "a message from the page of another computer",
    async (lab, _, omp) => send(await lab.visitor(), omp, "followUp", "剔除"),
  ],
])("%s does not say so", (_, act) => acts(act, false));

test("what he does on a phone beside this computer does not take him away from it", async () => {
  const lab = await computer(),
    phone = await lab.phone(),
    omp = await lab.working();
  await says(lab, 0);
  const touched = lab.now;
  await lab.pass(30 * second);
  await send(phone, omp, "followUp", "剔除");
  for (let n = 0; n < 3; n++) {
    await says(lab, (lab.now - touched) / second);
    await lab.pass(20 * second);
    expect(owner(lab)).toBe("here");
  }
});

// A session that Pocket has opened for a phone and that has a row in the menu, with the owner at work on
// this Mac. One phone shows words, in Chinese, the other only the state, in English.
async function atWork(name?: string) {
  const lab = await computer(),
    [phone, other] = [await lab.phone(true), await lab.phone(false, "en-US")],
    menu = await lab.menu();
  // OMP is looked at for the first time 20 seconds after a start. What is there by then has no mark.
  await lab.pass(25 * second);
  const omp = await lab.records(await lab.omp(name)),
    news = () => [phone.news(), other.news()];
  return { lab, phone, other, menu, omp, news };
}
const none = [[], []];
const alert = "rings: 已完成 · 样本核对 / " + result;
const failed = "529 Overloaded";

const rests: [string, (omp: Omp) => unknown, string, string][] = [
  [
    "a result",
    (omp) => omp.answers(result),
    "rings: 已完成 · 样本核对 / " + result,
    "rings: OMP Pocket / Task completed",
  ],
  [
    "a result that ends with a question",
    (omp) => omp.answers(result + "\n\n" + ask),
    `rings: 等你回复 · 样本核对 / ${ask} / ${result}`,
    "rings: OMP Pocket / Task completed, reply needed",
  ],
  [
    "a result and what OMP adds to it",
    async (omp) => {
      await omp.owner();
      await omp.leaves("job-1");
      await omp.ends(result);
      await omp.adds("备份也做好了。");
    },
    `rings: 已完成 · 样本核对 / ${result} / 补充：备份也做好了。`,
    "rings: OMP Pocket / Task completed",
  ],
  [
    "a failure",
    async (omp) => {
      await omp.owner();
      await omp.fails(failed);
    },
    "rings: 失败 · 样本核对 / 模型服务繁忙，多次重试没成功，可以稍后再发一次",
    "rings: OMP Pocket / Task failed",
  ],
];
test.each(rests)(
  "%s rings nobody while he is here, and each phone once when he locks the screen",
  async (...row) => {
    const [, ends, words, state] = row,
      { lab, menu, omp, news } = await atWork();
    await ends(omp);
    await lab.pass(10 * minute);
    expect(news()).toEqual(none);
    await menu.locks();
    expect(news()).toEqual(none);
    // In the very next second.
    await lab.pass(second);
    expect(news()).toEqual([[words + " / 09:00"], [state + " · 09:00"]]);
    // And never again: neither when he is back and leaves once more, nor after a while.
    await lab.pass(hour);
    await menu.unlocks();
    await lab.pass(10 * minute);
    await menu.locks();
    await lab.pass(10 * minute);
    expect(news()).toEqual(none);
  },
);

test("without the screen being locked it rings after five minutes in which nobody has touched the Mac", async () => {
  const { lab, menu, omp, news } = await atWork();
  await omp.answers(result);
  await lab.pass(minute);
  menu.rests();
  await lab.pass(5 * minute - second);
  expect(news()).toEqual(none);
  // The app asks every 20 seconds.
  await lab.pass(21 * second);
  expect(news().map((n) => n.length)).toEqual([1, 1]);
});

test("what has rested together rings once, and says how many there are", async () => {
  const { lab, menu, omp, news } = await atWork(),
    others = [await lab.records(await lab.omp("月度汇总")), await lab.records(await lab.omp("账本对账"))];
  for (const one of [omp, ...others]) {
    await one.answers(result);
    await lab.pass(minute);
  }
  await menu.locks();
  await lab.pass(30 * minute);
  expect(news()).toEqual([
    [`rings: 已完成 · 账本对账 / ${result} / 另有 2 条没看`],
    ["rings: OMP Pocket / Task completed · 2 more to see"],
  ]);
});

test("what ends while he is away rings at once", async () => {
  const { lab, menu, omp, news } = await atWork();
  await menu.locks();
  await lab.pass(minute);
  await omp.answers(result);
  expect(news().map((n) => n.length)).toEqual([1, 1]);
});

test.each<[string, (lab: Lab, omp: Omp) => unknown, string]>([
  ["a question", (_, omp) => omp.asks("导出成哪种格式？", ["文档", "表格"]), "等你回复"],
  ["an approval", (_, omp) => omp.approval("bash", "清掉旧的构建文件", "rm -r build"), "等你批准"],
  [
    "a window that closes in the middle of a task",
    async (lab, omp) => {
      await lab.hangsUp(omp, 0);
      await lab.pass(soon);
    },
    "已中断",
  ],
])("%s rings at once, also while he is here", async (_, happens, title) => {
  const { lab, omp, news } = await atWork();
  await omp.owner();
  await omp.works();
  await happens(lab, omp);
  const [words, state] = news();
  expect(words).toEqual([expect.stringContaining(`rings: ${title} · 样本核对`)]);
  expect(state).toHaveLength(1);
});

// A revision that the owner asked for on a phone is back. Only that phone hears of it.
const link = crypto.randomUUID();
async function revised(lab: Lab, phone: Phone, omp: Omp) {
  const { reviews, organizer } = lab.app.desk!,
    device = (await phone.look()).client.id;
  await phone.lock();
  reviews.scan = () => ({ device, link });
  organizer.onScan!(omp.session, []);
  reviews.scan = () => undefined;
  await lab.pass(second);
}
test("a revision that is back rings at once as well, and takes the place of the result that rests", async () => {
  const { lab, menu, omp, phone, news } = await atWork();
  await omp.answers(result);
  await lab.pass(minute);
  expect(news()).toEqual(none);
  // Pocket has linked again in the meantime, so the session has another number.
  await revised(lab, phone, await lab.relinks(omp));
  expect(news()).toEqual([[expect.stringContaining("等你验收")], []]);
  await menu.locks();
  await lab.pass(minute);
  // The other phone had the result, and still has.
  expect(news()).toEqual([[], [expect.stringContaining("Task completed")]]);
});

test("his own stop and the progress of a task ring nobody while he is here", async () => {
  const { lab, menu, omp, news } = await atWork();
  await omp.owner("核对三月的样本");
  await omp.lists(steps, 2);
  await omp.works(reading);
  await lab.pass(25 * minute);
  await omp.fails("stopped by the owner", "aborted");
  await lab.pass(minute);
  await menu.locks();
  await lab.pass(30 * minute);
  expect(news()).toEqual(none);
  // Away he hears of both.
  await omp.owner("核对四月的样本");
  await omp.works(reading);
  await lab.pass(5 * minute);
  await omp.fails("stopped by the owner", "aborted");
  expect(news()).toEqual([
    [expect.stringContaining("silent: "), expect.stringContaining("rings: 已停止")],
    [expect.stringContaining("silent: "), expect.stringContaining("rings: OMP Pocket / Task stopped")],
  ]);
});

test("a session that can have no row in the menu rings as it always did", async () => {
  const { lab, news } = await atWork(),
    omp = await lab.omp("月度汇总");
  await omp.answers(result);
  expect(news().map((n) => n.length)).toEqual([1, 1]);
});

test("and so does every session while the windows of OMP cannot be read", async () => {
  const { lab, menu, omp, news } = await atWork();
  Object.assign((lab.app.desk as any).desktop, {
    shared: async () => Object.assign([], { unreadable: "failed" }),
  });
  await lab.pass(10 * second);
  await omp.answers(result);
  expect(news().map((n) => n.length)).toEqual([1, 1]);
  await menu.locks();
  await lab.pass(minute);
  expect(news()).toEqual(none);
});

// What the owner has seen in the menu.
test("what he has seen in the menu does not ring, and is not counted with the others", async () => {
  const { lab, menu, omp, news } = await atWork(),
    other = await lab.records(await lab.omp("月度汇总"));
  await omp.answers(result);
  await lab.pass(10 * second);
  await menu.opens();
  await other.answers(result);
  await lab.pass(10 * second);
  await menu.locks();
  await lab.pass(minute);
  expect(news()).toEqual([["rings: 已完成 · 月度汇总 / " + result], ["rings: OMP Pocket / Task completed"]]);
  await menu.unlocks();
  await omp.answers(result);
  await lab.pass(10 * second);
  await menu.opens();
  await menu.locks();
  await lab.pass(minute);
  expect(news()).toEqual(none);
});

test("a reply without a mark is none that he has seen", async () => {
  const lab = await computer(),
    phone = await lab.phone(true),
    menu = await lab.menu(),
    omp = await lab.records(await lab.omp());
  // Before the first look at OMP, which takes what it finds for known.
  await omp.answers(result);
  await lab.pass(30 * second);
  expect((await menu.opens()).items).toMatchObject([{ name: "样本核对", seen: true }]);
  await lab.pass(minute);
  await menu.locks();
  await lab.pass(second);
  expect(phone.news()).toEqual([alert]);
});

test("that he has seen the reply before this one says nothing of this one", async () => {
  const { lab, menu, omp, phone } = await atWork(),
    { desktop } = lab.app.desk as any,
    { shared } = desktop;
  await omp.answers("第一轮核对完了。");
  await lab.pass(10 * second);
  await menu.opens();
  await lab.pass(second);
  // The next look takes its time. Until then the list still has the reply before.
  desktop.shared = () => new Promise(() => {});
  await omp.answers(result);
  await menu.locks();
  await lab.pass(second);
  expect(phone.news()).toEqual([alert]);
  desktop.shared = shared;
});

test("nor does a row that is no longer there", async () => {
  const { lab, menu, omp, phone } = await atWork();
  await omp.answers("第一轮核对完了。");
  await lab.pass(10 * second);
  await menu.opens();
  await lab.pass(second);
  // OMP's own list leaves this window out for a while.
  (lab.app.desk as any).desktop.shared = async () => [];
  await omp.answers(result);
  await lab.pass(30 * second);
  await menu.locks();
  await lab.pass(second);
  expect(phone.news()).toEqual([alert]);
});

test("nor a look that began before this reply and took its time", async () => {
  const { lab, menu, omp, phone } = await atWork(),
    { omp: watch } = waits(lab) as any,
    read = watch.read.bind(watch);
  await omp.answers("第一轮核对完了。");
  await lab.pass(10 * second);
  await menu.opens();
  let arrives = () => {};
  const way = new Promise<void>((done) => (arrives = done));
  let looks = 0;
  watch.read = async () => {
    looks++;
    const offer = await read();
    await way;
    return offer;
  };
  await lab.pass(5 * second);
  expect(looks).toBe(1);
  await omp.answers(result);
  await lab.pass(5 * second);
  arrives();
  await lab.settle();
  // The next one is on its way for longer than it takes him to leave.
  watch.read = () => new Promise(() => {});
  await menu.locks();
  await lab.pass(second);
  expect(phone.news()).toEqual([alert]);
});

test("the service has a clock of its own, and both sides still mean the same moment", async () => {
  const lab = new Lab(),
    tick = spyOn(PushRegistry.prototype, "tick");
  labs.push(lab);
  lab.ahead = 50 * second;
  try {
    await lab.open();
    const phone = await lab.phone(true);
    await lab.pass(25 * second);
    const registry = tick.mock.contexts.at(-1) as PushRegistry,
      omp = await lab.records(await lab.omp());
    expect(registry.lastHere!()).toBeUndefined();
    const menu = await lab.menu();
    await omp.answers(result);
    await lab.pass(10 * second);
    expect(registry.lastHere!()).toBe(lab.now + lab.ahead);
    await menu.opens();
    await menu.locks();
    await lab.pass(second);
    expect(registry.lastHere!()).toBe(lab.now - second + lab.ahead);
    await lab.pass(minute);
    expect(phone.news()).toEqual([]);
    await lab.restart();
    await lab.pass(second);
    expect((tick.mock.contexts.at(-1) as PushRegistry).lastHere!()).toBe(0);
  } finally {
    tick.mockRestore();
  }
});

test("while the list cannot be read nothing counts as seen, and what rests still rings", async () => {
  const { lab, menu, omp, phone } = await atWork();
  await omp.answers("第一轮核对完了。");
  await lab.pass(10 * second);
  await menu.opens();
  await lab.pass(10 * second);
  await omp.answers(result);
  Object.assign((lab.app.desk as any).desktop, {
    shared: async () => Object.assign([], { unreadable: "failed" }),
  });
  await lab.pass(5 * minute);
  expect((await menu.opens()).items).toEqual([]);
  expect(phone.news()).toEqual([]);
  await menu.locks();
  await lab.pass(second);
  expect(phone.news()).toEqual([alert]);
});

test("the clock is set back for less than a minute, and a look from ahead of it drops nothing", async () => {
  const { lab, menu, omp, phone } = await atWork();
  await omp.answers("第一轮核对完了。");
  await lab.pass(10 * second);
  await menu.opens();
  await lab.pass(second);
  (lab.app.desk as any).desktop.shared = () => new Promise(() => {});
  lab.sets(-50 * second);
  await omp.answers(result);
  await menu.locks();
  await lab.pass(second);
  expect(phone.news()).toEqual([alert]);
});

// What rests, and how the session goes on before the owner leaves.
test("he goes on with the session himself, and its result rings no more", async () => {
  const { lab, menu, omp, news } = await atWork();
  await omp.answers(result);
  await lab.pass(minute);
  await omp.owner("核对四月的样本");
  await menu.locks();
  await lab.pass(minute);
  expect(news()).toEqual(none);
});

test("Pocket links again and OMP goes on by itself: the result still rings when he leaves", async () => {
  const { lab, menu, omp, phone } = await atWork();
  await omp.answers(result);
  await lab.pass(minute);
  const next = await lab.relinks(omp);
  await lab.pass(minute);
  await next.reports("job-1");
  await lab.pass(minute);
  await menu.locks();
  await lab.pass(second);
  expect(phone.news()).toEqual([alert]);
  // What OMP comes to then is news of its own.
  await next.ends("备份也做好了。");
  expect(phone.news()).toEqual([alert + " / 补充：备份也做好了。"]);
});

test("Pocket links again and he writes in the session: the result rings no more", async () => {
  const { lab, menu, omp, news } = await atWork();
  await omp.answers(result);
  await lab.pass(minute);
  const next = await lab.relinks(omp);
  await lab.pass(minute);
  await next.owner("核对四月的样本");
  await next.works();
  await menu.locks();
  await lab.pass(minute);
  expect(news()).toEqual(none);
});

test("or he writes while OMP is at work by itself after that", async () => {
  const { lab, menu, omp, news } = await atWork();
  await omp.answers(result);
  await lab.pass(minute);
  const next = await lab.relinks(omp);
  await next.reports("job-1");
  await lab.pass(minute);
  await next.steers("把四月的也核对一下");
  await menu.locks();
  await lab.pass(minute);
  expect(news()).toEqual(none);
});

test("a link that comes in the middle of a run he has asked for lets go of the result before", async () => {
  const { lab, menu, omp, news } = await atWork();
  await omp.answers(result);
  await lab.pass(minute);
  // He writes while Pocket has no link, and OMP is at work when it has one again.
  const at = lab.now;
  await lab.pass(5 * second);
  const next = await lab.again(omp, [["user", "核对四月的样本", at]], true);
  await lab.records(next, true, omp.file);
  await lab.pass(minute);
  await menu.locks();
  await lab.pass(minute);
  expect(news()).toEqual(none);
});

// The window of a session whose result rests.
async function rested() {
  const all = await atWork(),
    { lab, omp } = all;
  await omp.answers(result);
  await lab.pass(minute);
  expect(all.news()).toEqual(none);
  return all;
}
test.each<[string, (lab: Lab, menu: Menu) => unknown]>([
  ["and leaves later", (lab) => lab.pass(minute)],
  // His last touch before he goes. The process has ended, and nobody has looked since.
  ["and goes at once", () => {}],
])("he closes the window himself %s: its result rings nobody", async (_, then) => {
  const { lab, menu, omp, news } = await rested();
  await lab.hangsUp(omp, 0);
  await then(lab, menu);
  await menu.locks();
  await lab.pass(5 * minute);
  expect(news()).toEqual(none);
});

test("he only stops the sharing, and the result still rings when he leaves", async () => {
  const { lab, menu, omp, news } = await rested();
  await lab.hangsUp(omp);
  await lab.pass(minute);
  expect(news()).toEqual(none);
  await menu.locks();
  await lab.pass(minute);
  expect(news().map((n) => n.length)).toEqual([1, 1]);
});

test("a window that he closed does not take the result of another session along", async () => {
  const { lab, menu, omp, news } = await rested(),
    other = await lab.records(await lab.omp("月度汇总"));
  await other.answers(result);
  await lab.hangsUp(omp, 0);
  await lab.pass(minute);
  await menu.locks();
  await lab.pass(minute);
  expect(news()).toEqual([["rings: 已完成 · 月度汇总 / " + result], ["rings: OMP Pocket / Task completed"]]);
});

// The computer has slept and no report has come yet.
async function woken() {
  const all = await rested();
  all.menu.quits();
  all.lab.sleep(hour);
  await all.lab.pass(second);
  expect(owner(all.lab)).toBe("unknown");
  return all;
}
test("he opens the computer and closes the window before the app has said that he is here", async () => {
  const { lab, omp, news } = await woken();
  await lab.hangsUp(omp);
  await lab.pass(2 * second);
  await says(lab, 0);
  await omp.exits();
  await lab.pass(second);
  await says(lab, 0, true);
  await lab.pass(minute);
  expect(news()).toEqual(none);
});

test("a window that ends while nobody knows where he is was not closed by him", async () => {
  const { lab, omp, news } = await woken();
  await lab.hangsUp(omp, 0);
  await lab.pass(minute);
  expect(news()).toEqual(none);
  await lab.pass(minute);
  expect(news().map((n) => n.length)).toEqual([1, 1]);
});

test("the interruption of a run takes the place of the result before it, also after a new link", async () => {
  const { lab, menu, omp, news } = await rested(),
    next = await lab.relinks(omp);
  await next.reports("job-1");
  await next.works();
  menu.quits();
  lab.sleep(hour);
  await lab.pass(second);
  await lab.hangsUp(next, 0);
  await lab.pass(soon);
  expect(news()).toEqual([
    [expect.stringContaining("rings: 已中断 · 样本核对")],
    [expect.stringContaining("rings: OMP Pocket / Task interrupted")],
  ]);
  await lab.pass(10 * minute);
  expect(news()).toEqual(none);
});

// Pocket closes a window by itself. OMP is in its own list as long as its process runs.
async function managed(before: (phone: Phone, omp: Omp) => unknown = () => {}) {
  const all = await atWork(),
    { lab, omp, phone } = all;
  omp.withWindow();
  Object.assign((lab.app.desk as any).desktop, {
    shared: async () => (omp.open ? [omp.listed] : []),
  });
  await omp.owner("核对三月的样本");
  await before(phone, omp);
  await lab.pass(40 * second);
  await omp.ends(result);
  return all;
}
test("Pocket closes the window because its task is done, as he wished: the result still rings", async () => {
  const { lab, menu, omp, news } = await managed((phone, { room, token, session }) =>
    phone.op("finishClose", { room, token, start: session.taskState.start, enabled: true }),
  );
  await lab.pass(minute);
  expect([omp.open, ...news()]).toEqual([false, ...none]);
  await menu.locks();
  await lab.pass(second);
  expect(news().map((n) => n.length)).toEqual([1, 1]);
}, 30_000);

test("or because nobody has seen its reply for four hours: the result still rings", async () => {
  const { lab, menu, omp, news } = await managed();
  await lab.pass(4 * hour + 7 * minute);
  expect([omp.open, ...news()]).toEqual([false, ...none]);
  await menu.locks();
  await lab.pass(second);
  expect(news().map((n) => n.length)).toEqual([1, 1]);
}, 60_000);

// Pocket starts again while something rests. Words are never stored, so the phone gets the state alone.
const state = [[expect.stringContaining("任务已完成")], [expect.stringContaining("Task completed")]];
test("after a restart it rests as before and rings when he leaves", async () => {
  const { lab, menu, omp, news } = await rested();
  await lab.restart();
  await lab.pass(15 * second);
  await lab.relinks(omp);
  await lab.pass(30 * minute);
  expect(news()).toEqual(none);
  await menu.locks();
  await lab.pass(second);
  expect(news()).toEqual(state);
  await lab.pass(hour);
  expect(news()).toEqual(none);
});

test("he leaves while Pocket does not run: it rings soon after the start, and once", async () => {
  const { lab, menu, news } = await rested();
  await lab.restart();
  await menu.locks();
  await lab.pass(20 * second);
  expect(news()).toEqual(state);
  await lab.pass(hour);
  expect(news()).toEqual(none);
});

test("the app is gone after a restart: what rests rings all the same", async () => {
  const { lab, menu, news } = await rested();
  menu.quits();
  await lab.restart();
  await lab.pass(44 * second);
  expect(news()).toEqual(none);
  await lab.pass(2 * second);
  expect(news()).toEqual(state);
});

test("the marks are lost with a restart, and the result still rings once", async () => {
  const { lab, menu, omp, news } = await rested();
  for (const end of [".sealed", ".key"]) rmSync(join(lab.home, "data/waiting-v2" + end));
  await lab.restart();
  // Without them nobody knows of the app until it asks. It does so within 20 seconds, and may be too late.
  await lab.pass(minute);
  await lab.relinks(omp);
  await lab.pass(minute);
  const early = news();
  await menu.locks();
  await lab.pass(hour);
  const late = news();
  expect(early.map((n, i) => n.length + late[i]!.length)).toEqual([1, 1]);
});

test("reminders on this computer are off, and the phone rings as ever when he leaves", async () => {
  const { lab, menu, omp, news } = await atWork();
  waits(lab).setMinutes(null);
  await omp.answers(result);
  await lab.pass(minute);
  expect(news()).toEqual(none);
  await menu.locks();
  await lab.pass(second);
  expect(news()).toEqual([[alert], ["rings: OMP Pocket / Task completed"]]);
});

test("the computer sleeps while something rests, and it rings five minutes after a wake without him", async () => {
  const { lab, menu, news } = await rested();
  // He closes the lid. The app tells of no lock any more.
  menu.rests();
  lab.sleep(8 * hour);
  await lab.pass(4 * minute);
  expect(news()).toEqual(none);
  await lab.pass(2 * minute);
  expect(news().map((n) => n.length)).toEqual([1, 1]);
});

test("the app ends, and 90 seconds later what rests rings", async () => {
  const { lab, menu, news } = await rested();
  menu.quits();
  await lab.pass(minute);
  expect(news()).toEqual(none);
  await lab.pass(minute);
  expect(news().map((n) => n.length)).toEqual([1, 1]);
});

test("Pocket is about to stop and answers nobody any more: he still leaves, and what rests rings", async () => {
  const { lab, menu, news } = await rested();
  menu.quits();
  expect(lab.app.prepareStop()).toBeTrue();
  await lab.pass(2 * minute);
  expect(news().map((n) => n.length)).toEqual([1, 1]);
  lab.app.cancelStop();
});

test("a page in front of him on one phone is enough for that phone", async () => {
  const { lab, menu, phone, news } = await rested();
  await phone.reads();
  await lab.pass(minute);
  await menu.locks();
  await lab.pass(minute);
  expect(news()).toEqual([[], ["rings: OMP Pocket / Task completed"]]);
});

// Where no app tells of the owner, a phone gets what 2.14 sent, and when 2.14 sent it: each story is played
// with sessions that Pocket cannot tie to a row, so that the registry goes the way of 2.14 by construction,
// and again with sessions that it can.
type Play = {
  lab: Lab;
  phone: Phone;
  // OMP sessions and links of this play.
  omp: (name?: string) => Promise<Omp>;
  relinks: (omp: Omp) => Promise<Omp>;
  // What the menu of 2.14 does when the owner opens it, also where there is none: then a phone shows the list.
  shows: () => Promise<unknown>;
};
const stories: Record<string, (play: Play) => unknown> = {
  "a result": async ({ omp }) => (await omp()).answers(result),
  "a result with a question, then an answer": async ({ lab, omp }) => {
    const one = await omp();
    await one.answers(result + "\n\n" + ask);
    await lab.pass(minute);
    await one.answers("两份都剔除了。");
  },
  "an addition": async ({ lab, omp }) => {
    const one = await omp();
    await one.owner();
    await one.leaves("job-1");
    await one.ends(result);
    await lab.pass(20 * minute);
    await one.adds("备份也做好了。");
  },
  "a failure": async ({ omp }) => {
    const one = await omp();
    await one.owner();
    await one.fails(failed);
  },
  "a stop": async ({ omp }) => {
    const one = await omp();
    await one.answers(result);
    await one.owner();
    await one.fails("stopped by the owner", "aborted");
  },
  "the progress of a long task beside a result": async ({ lab, omp }) => {
    await (await omp("月度汇总")).answers(result);
    const one = await omp();
    await one.owner("核对三月的样本");
    await one.lists(steps, 2);
    await one.works(reading);
    await lab.pass(25 * minute);
    await one.ends(result);
  },
  "an approval and a form": async ({ lab, omp }) => {
    const one = await omp();
    await one.owner();
    await one.approval("bash", "清掉旧的构建文件", "rm -r build");
    await lab.pass(minute);
    await one.works();
    await one.asks("导出成哪种格式？", ["文档", "表格"]);
  },
  "a revision": async ({ lab, phone, omp }) => {
    const one = await omp();
    await one.answers(result);
    await lab.pass(minute);
    await revised(lab, phone, one);
  },
  "a phone that cannot be reached for a while": async ({ lab, phone, omp }) => {
    phone.answers = ["no answer", 503, "no answer", 503, "no answer", 429, 503];
    const [one, two] = [await omp(), await omp("月度汇总")];
    await one.answers(result);
    await two.answers(result + "\n\n" + ask);
    await lab.pass(3 * minute);
    // The owner goes on with one of them before it has got through.
    await two.owner();
    await two.fails(failed);
  },
  "a result that is seen elsewhere": async ({ lab, phone, omp, shows }) => {
    phone.answers = ["no answer", 503, 503];
    await (await omp()).answers(result);
    await lab.pass(15 * second);
    await shows();
  },
  "a page in front": async ({ lab, phone, omp }) => {
    const one = await omp();
    await one.owner();
    await phone.opens(one.room, 10 * second);
    await one.ends(result);
    await phone.opens(one.room, 2 * second);
    await phone.lock();
    await lab.pass(minute);
    await one.answers("又核对了一遍。");
  },
  "a page that iOS has stopped": async ({ lab, phone, omp }) => {
    const one = await omp();
    await phone.opens(one.room, 10 * second);
    await one.answers(result);
    await lab.pass(minute);
  },
  "a restart with an alert that has not left": async ({ lab, phone, omp, relinks }) => {
    const [one, two] = [await omp(), await omp("月度汇总")];
    await two.answers(result);
    phone.answers = ["no answer", "no answer"];
    await one.answers(result);
    await lab.restart();
    await relinks(two);
    await (await relinks(one)).answers("又核对了一遍。");
  },
  "a new link, and OMP goes on by itself": async ({ lab, phone, omp, relinks }) => {
    phone.answers = ["no answer", 503, 503];
    const one = await omp();
    await one.answers(result);
    const next = await relinks(one);
    await next.reports("job-1");
    await lab.pass(minute);
    await next.ends("备份也做好了。");
  },
  "a new link, and he goes on": async ({ lab, phone, omp, relinks }) => {
    phone.answers = ["no answer", 503, 503];
    const one = await omp();
    await one.answers(result);
    const next = await relinks(one);
    await next.owner();
    await lab.pass(minute);
    await next.ends("又核对了一遍。");
  },
  "a window that closes": async ({ lab, phone, omp }) => {
    phone.answers = ["no answer", 503];
    const [one, two] = [await omp(), await omp("月度汇总")];
    await one.answers(result);
    await lab.hangsUp(one, 0);
    await two.owner();
    await two.works();
    await lab.hangsUp(two, 0);
  },
};
// Every number that is made anew in each play, by the order in which it turns up.
function numbered(text: string) {
  const known = new Map<string, string>();
  return text.replace(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|[0-9a-f]{32}/g, (id) => {
    const bare = id.replaceAll("-", "");
    if (!known.has(bare)) known.set(bare, "#" + (known.size + 1));
    return known.get(bare)!;
  });
}
async function played(name: string, tied: boolean, app?: "old" | "new", mac = true) {
  const lab = await computer(false, () => ({ menu: mac })),
    phones = [await lab.phone(true), await lab.phone(false, "en-US"), await lab.phone(true)],
    menu = app && (await lab.menu(app === "old"));
  await phones[2]!.call({ op: "push", mode: "important", subscription: phones[2]!.subscription });
  await phones[2]!.lock();
  await lab.pass(25 * second);
  await stories[name]!({
    lab,
    phone: phones[0]!,
    omp: async (name) => lab.records(await lab.omp(name), tied),
    relinks: (omp) => lab.relinks(omp, tied),
    shows: async () => {
      const keys = waits(lab)
        .list()
        .map((row) => row.key);
      if (menu) await menu.asks({ drawn: keys });
      else waits(lab).look(keys);
    },
  });
  await lab.pass(70 * minute);
  return phones.map((phone) => ({ sent: numbered(JSON.stringify(phone.sent, null, 1)), news: phone.news() }));
}
test.each(Object.keys(stories))(
  "without an app that tells of him everything is as in 2.14: %s",
  async (name) => {
    const before = await played(name, false);
    expect(before.every((phone) => phone.news.length > 0)).toBeTrue();
    expect(await played(name, true)).toEqual(before);
    expect(await played(name, true, "old")).toEqual(before);
  },
  60_000,
);
test("nor does it matter what is said on a computer that is no Mac", async () => {
  for (const name of ["a phone that cannot be reached for a while", "a result that is seen elsewhere"])
    expect(await played(name, true, "new", false)).toEqual(await played(name, false));
}, 60_000);
test("and the comparison would show it if something rested", async () => {
  for (const name of ["a result", "the progress of a long task beside a result"])
    expect(await played(name, true, "new")).not.toEqual(await played(name, false));
}, 60_000);

// Whatever an hour of reports says of the owner, it stays in the memory of Pocket. Two computers live
// through the same: on one he is at work, on the other nobody has touched anything for hours.
async function hourOf(report: () => object) {
  const lab = await computer(false, withCodex),
    phone = await lab.phone(true),
    office = await lab.visitor();
  lab.codexOn();
  await lab.pass(25 * second);
  const omp = await lab.records(await lab.omp());
  await omp.answers(result);
  await phone.reads();
  for (const end = lab.now + hour; lab.now < end; await lab.pass(20 * second))
    await lab.local("/waiting", report());
  // The registry writes its file only when something has changed. Without this it is the one from before.
  await phone.call({ op: "pushDetail", detail: true });
  // From here on both are the same again, but for what the reports said.
  const said: unknown[] = [];
  for (const device of [phone, office]) {
    said.push(await device.look(), await device.call({ op: "board" }));
    said.push(await device.call({ op: "health", probe: false }));
  }
  said.push(phone.sent, await phone.op("windows", {}));
  const files: Record<string, string> = {};
  for (const name of readdirSync(lab.home, { recursive: true, encoding: "utf8" })) {
    const path = join(lab.home, name);
    // What is sealed looks different each time. See below for what it says.
    if (lstatSync(path).isFile() && !/\.(?:sealed|key)$/.test(name))
      files[name] = readFileSync(path, "latin1");
  }
  return { lab, said: JSON.stringify(said), files };
}
// What is made anew on each computer: ids, keys and the tokens made from them, and a port. And what is
// measured on the one that runs this test.
const bare = (text: string) =>
  numbered(text)
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}(?![0-9a-f])/g, "#")
    .replace(/[\w-]{20,}|\b(?:[0-9a-f]{12}|[0-9a-f]{16})\b/g, "#")
    .replace(/"(?:uptime|free)":\d+|(?<=127\.0\.0\.1:)\d+/g, "#");
// What a push service can read of an alert that rested: these headers and no other.
test("an alert that rested has the headers of any other", async () => {
  const lab = await computer(),
    phone = await lab.phone(true),
    names: string[][] = [],
    push = phone.push.bind(phone);
  phone.push = (init) => (names.push([...new Headers(init.headers).keys()].sort()), push(init));
  await says(lab, 0);
  const omp = await lab.records(await lab.omp());
  await omp.answers(result);
  await says(lab, 0, true);
  await lab.pass(second);
  await omp.answers(result);
  expect(names).toHaveLength(2);
  for (const one of names)
    expect(one.join()).toBe("authorization,content-encoding,content-length,content-type,topic,ttl,urgency");
  // Nor does what they say tell the one that rested from the other.
  const [rested, other] = phone.sent.map(({ ttl, urgency, topic }) => ({ ttl, urgency, topic }));
  expect(rested).toEqual(other!);
});
test("nothing of where he is leaves this computer or is written down, except that an app tells it", async () => {
  const idle = 123.4567,
    here = await hourOf(() => ({ idle, locked: false, notify: "allowed" })),
    gone = await hourOf(() => ({ idle: 9876.543, locked: true, notify: "denied" }));
  expect([owner(here.lab), owner(gone.lab)]).toEqual(["here", "away"]);
  for (const { said, files } of [here, gone]) {
    expect(said).toContain("样本核对");
    expect(said).toContain('"rests":true');
    for (const text of [said, ...Object.values(files)]) expect(text).not.toMatch(/123\.45|9876\.5|locked/);
  }
  expect(bare(here.said)).toBe(bare(gone.said));
  const registry = (one: typeof here) => bare(one.files["notifications.secret"]!);
  expect(registry(here)).toBe(registry(gone));
  // The marks say that there is an app, and nothing else of it.
  const marks = [here, gone].map(({ lab }) => waitingStore(join(lab.home, "data")).load() as object);
  for (const mark of marks) {
    expect(mark).toHaveProperty("app", true);
    expect(Object.keys(mark).sort()).toEqual(["app", "marks", "minutes", "since", "step", "version"]);
  }
  expect(bare(JSON.stringify(marks[0]))).toBe(bare(JSON.stringify(marks[1])));
}, 60_000);

// Codex. It tells nothing of its runs, so what rings is a reply that has just come into the list. The same
// Mac and the same two phones, and Pocket may read Codex. `mac`: the computer is one.
async function besideCodex(app: "new" | "old" | "none" = "new", mac = true) {
  const lab = await computer(false, (home) => ({ ...withCodex(home), menu: mac })),
    [phone, other] = [await lab.phone(true), await lab.phone(false, "en-US")],
    menu = app === "none" ? undefined : await lab.menu(app === "old"),
    news = () => [phone.news(), other.news()];
  lab.codexOn();
  await lab.pass(25 * second);
  return { lab, phone, other, menu: menu!, news };
}
// Codex has written a reply, and Pocket had the time to find it: twenty seconds in which Codex does not go
// on, and then its next look. Where nobody asks for the list these are half a minute apart.
async function codexAnswers(lab: Lab, words = result, name = "账本对账", status?: string) {
  const thread = lab.codexStarts(name);
  lab.codexEnds(thread, words, status);
  await lab.pass(waits(lab).polling() === "none" ? minute : 30 * second);
  return thread;
}
const codexReplies: [string, string, string | undefined, string, string][] = [
  [
    "a reply",
    result,
    undefined,
    "rings: 已完成 · Codex · 账本对账 / " + result,
    "rings: OMP Pocket / Codex has finished",
  ],
  [
    "one that ends with a question",
    result + "\n\n" + ask,
    undefined,
    `rings: 等你回复 · Codex · 账本对账 / ${ask} / ${result} / 请在电脑上的 Codex 窗口里回复。`,
    "rings: OMP Pocket / Codex has finished, reply needed",
  ],
  [
    "one that failed",
    "额度用完了。",
    "failed",
    "rings: 失败 · Codex · 账本对账 / 额度用完了。",
    "rings: OMP Pocket / Codex failed",
  ],
];
for (const [what, words, status, text, state] of codexReplies) {
  test.each([
    ["on a Mac without the app", true],
    ["on a computer that is none", false],
  ])(`${what} of Codex rings each phone once, and at once, %s`, async (_, mac) => {
    const { lab, phone, news } = await besideCodex("none", mac);
    // What a phone asked for leaves out is progress. This is none.
    await phone.call({ op: "push", mode: "important", subscription: phone.subscription });
    await phone.lock();
    await codexAnswers(lab, words, undefined, status);
    expect(news()).toEqual([[text], [state]]);
    await lab.pass(hour);
    expect(news()).toEqual(none);
  });
  test(`${what} of Codex rings nobody while he is here, and each phone once when he leaves`, async () => {
    const { lab, menu, news } = await besideCodex();
    await codexAnswers(lab, words, undefined, status);
    await lab.pass(10 * minute);
    expect([waits(lab).count("codex"), ...news()]).toEqual([1, ...none]);
    await menu.locks();
    expect(news()).toEqual(none);
    await lab.pass(second);
    expect(news()).toEqual([[text + " / 09:00"], [state + " · 09:00"]]);
    await lab.pass(hour);
    await menu.unlocks();
    await lab.pass(10 * minute);
    await menu.locks();
    await lab.pass(10 * minute);
    expect(news()).toEqual(none);
  });
}

test("what Codex writes while he is away rings at once", async () => {
  const { lab, menu, news } = await besideCodex();
  await menu.locks();
  await lab.pass(minute);
  await codexAnswers(lab);
  expect(news()).toEqual([
    ["rings: 已完成 · Codex · 账本对账 / " + result],
    ["rings: OMP Pocket / Codex has finished"],
  ]);
});

test("with the app of 2.14 a reply of Codex is counted and rings nobody, now or later", async () => {
  const { lab, menu, news } = await besideCodex("old");
  await codexAnswers(lab);
  await lab.pass(hour);
  expect([waits(lab).count("codex"), ...news()]).toEqual([1, ...none]);
  // It ends, and nobody tells anything from then on.
  menu.quits();
  await lab.pass(2 * minute);
  expect(news()).toEqual(none);
  await codexAnswers(lab, result, "月度汇总");
  expect(news().map((n) => n.length)).toEqual([1, 1]);
});

// A result of OMP that rests as well.
async function besideBoth() {
  const all = await besideCodex(),
    omp = await all.lab.records(await all.lab.omp());
  await omp.answers(result);
  await all.lab.pass(second);
  return { ...all, omp };
}
const ofOmp = [[alert], ["rings: OMP Pocket / Task completed"]];
const ofCodex = "rings: 已完成 · Codex · 账本对账 / " + result;

test("what rests of OMP and of Codex rings once, with the newest and the number of the others", async () => {
  const { lab, menu, news } = await besideBoth();
  await codexAnswers(lab);
  await codexAnswers(lab, result, "月度汇总");
  await menu.locks();
  await lab.pass(second);
  expect(news()).toEqual([
    [`rings: 已完成 · Codex · 月度汇总 / ${result} / 另有 2 条没看`],
    ["rings: OMP Pocket / Codex has finished · 2 more to see"],
  ]);
  await lab.pass(hour);
  expect(news()).toEqual(none);
});

test("also when Codex has written it a moment before he leaves, and only the look for that finds it", async () => {
  const { lab, menu, news } = await besideBoth();
  await lab.pass(5 * second);
  const looks = spyOn(waits(lab).codex!, "read");
  await menu.asks();
  for (; !looks.mock.calls.length; await lab.pass(second));
  looks.mockClear();
  // One that failed has ended for good, so the next look lists it.
  lab.codexEnds(lab.codexStarts(), "额度用完了。", "failed");
  await menu.locks();
  await lab.pass(second);
  expect(news()).toEqual([
    ["rings: 失败 · Codex · 账本对账 / 额度用完了。 / 另有 1 条没看"],
    ["rings: OMP Pocket / Codex failed · 1 more to see"],
  ]);
  // One look for it, and then those in their own time again.
  expect(looks).toHaveBeenCalledTimes(1);
});

// What he does with the reply of Codex before he leaves. That of OMP rings all the same.
type Codexed = { lab: Lab; menu: Menu; phone: Phone; thread: string };
test.each<[string, (o: Codexed) => unknown]>([
  ["he has read it in Codex", ({ lab, thread }) => lab.codexReads(thread)],
  ["he goes on with the session", ({ lab, thread }) => void lab.codexStarts(null, thread)],
  [
    "he puts the session away",
    ({ lab, thread }) =>
      lab.codex.run("state_5.sqlite", "update threads set archived = 1 where id = ?", thread),
  ],
  ["he has seen it in the menu", ({ menu }) => menu.opens()],
  [
    "a phone has shown its row",
    ({ lab, phone }) =>
      phone.op("waitingSeen", {
        keys: waits(lab)
          .list("codex")
          .map((row) => row.key),
      }),
  ],
  ["he switches the reading off", ({ lab }) => lab.codexOff()],
])("%s and leaves at once: the reply of Codex rings nobody", async (_, does) => {
  const { lab, menu, phone, omp, news } = await besideBoth();
  const thread = await codexAnswers(lab);
  await omp.answers(result);
  await lab.pass(second);
  await does({ lab, menu, phone, thread });
  await menu.locks();
  await lab.pass(second);
  expect([...news(), waits(lab).count("codex")]).toEqual([...ofOmp, 0]);
  await lab.pass(hour);
  expect(news()).toEqual(none);
});

// Codex cannot be read.
test.each<[string, number]>([
  ["at that moment", 0],
  ["for a while", 20 * minute],
])("he leaves while Codex cannot be read, %s: what rests of it rings all the same", async (_, before) => {
  const { lab, menu, news } = await besideBoth();
  await codexAnswers(lab);
  chmodSync(lab.codex.home, 0o777);
  await lab.pass(before);
  expect(news()).toEqual(none);
  await menu.locks();
  await lab.pass(second);
  expect(news()).toEqual([
    [expect.stringMatching(/^rings: 已完成 · Codex · 账本对账 .* 另有 1 条没看/)],
    [expect.stringMatching(/^rings: OMP Pocket \/ Codex has finished .*1 more to see/)],
  ]);
});

// While Codex opens or closes a store nobody can read it, and the list stays as it was for a minute.
function busyStore(lab: Lab) {
  const file = join(lab.codex.home, "thread_history_1.sqlite-shm");
  renameSync(file, file + ".away");
  return () => renameSync(file + ".away", file);
}
test("nor can it be read for a moment: then only the next look can tell whether he went on with it", async () => {
  const { lab, menu, news } = await besideBoth(),
    thread = await codexAnswers(lab);
  lab.codexStarts(null, thread);
  const done = busyStore(lab);
  await menu.locks();
  await lab.pass(10 * second);
  expect(news()).toEqual(ofOmp);
  done();
  await lab.pass(10 * minute);
  expect(news()).toEqual(none);
});
test("the same when the clock was set back right before: no look from ahead of it counts", async () => {
  const { lab, news } = await besideCodex("none");
  await says(lab, 0);
  await lab.pass(second);
  const thread = await codexAnswers(lab);
  // So that the clock does not go back to before this reply.
  await keeps(lab, 2 * minute, 0);
  lab.codexStarts(null, thread);
  const done = busyStore(lab);
  lab.sets(-50 * second);
  await says(lab, 0, true);
  await lab.pass(10 * second);
  done();
  await keeps(lab, 2 * minute, 0, true);
  expect([owner(lab), ...news()]).toEqual(["away", ...none]);
});
test("and when that moment lasts for more than a minute the reply rings", async () => {
  const { lab, menu, news } = await besideBoth();
  await codexAnswers(lab);
  const done = busyStore(lab);
  await menu.locks();
  await lab.pass(50 * second);
  expect(news()).toEqual(ofOmp);
  await lab.pass(20 * second);
  done();
  expect(news().map((n) => n.length)).toEqual([1, 1]);
});

test("a phone cannot be reached, and the reply that he reads in the meantime rings no more", async () => {
  const { lab, phone, news } = await besideCodex("none");
  phone.answers = ["no answer", "no answer", "no answer", "no answer"];
  const thread = await codexAnswers(lab);
  expect(phone.sent.length).toBeGreaterThan(0);
  lab.codexReads(thread);
  await lab.pass(hour);
  expect(news()).toEqual([[], ["rings: OMP Pocket / Codex has finished"]]);
  expect(waits(lab).count("codex")).toBe(0);
});

// Codex writes down that a reply was read when its window is in front, whether somebody sits there or not.
test("Codex says that a reply was read, but nobody has touched this computer since: it still rings", async () => {
  const { lab, menu, news } = await besideCodex();
  menu.rests();
  await lab.pass(minute);
  const thread = lab.codexStarts();
  lab.codexEnds(thread);
  lab.codexReads(thread);
  await lab.pass(30 * second);
  expect([waits(lab).count("codex"), ...news()]).toEqual([1, ...none]);
  await lab.pass(4 * minute);
  expect([waits(lab).count("codex"), ...news()]).toEqual([
    1,
    [ofCodex],
    [expect.stringContaining("Codex has")],
  ]);
  // He is back at it.
  await menu.touches();
  await lab.pass(10 * second);
  expect(waits(lab).count("codex")).toBe(0);
});
test("the same while nobody has told of him yet, after a wake and after a start", async () => {
  for (const begins of ["wake", "start"]) {
    const { lab, menu, news } = await besideCodex();
    menu.rests();
    await lab.pass(minute);
    const thread = lab.codexStarts();
    lab.codexEnds(thread);
    lab.codexReads(thread);
    await lab.pass(30 * second);
    if (begins === "wake") lab.sleep(hour);
    else await lab.restart();
    menu.quits();
    await lab.pass(30 * second);
    expect([begins, owner(lab), waits(lab).count("codex"), ...news()]).toEqual([
      begins,
      "unknown",
      1,
      ...none,
    ]);
    await lab.pass(70 * second);
    expect([begins, owner(lab), ...news().map((n) => n.length)]).toEqual([begins, "away", 1, 1]);
  }
});
test("nor does his last touch count for a later reply when the clock was set back in between", async () => {
  const { lab } = await besideCodex("none");
  await says(lab, 0);
  await lab.pass(second);
  lab.sets(-50 * second);
  const thread = lab.codexStarts();
  await lab.pass(3 * second);
  lab.codexEnds(thread, "额度用完了。", "failed");
  lab.codexReads(thread);
  await lab.pass(6 * second);
  expect([waits(lab).size("codex"), waits(lab).count("codex")]).toEqual([1, 1]);
});
test("where nobody tells of him what Codex says of it counts as it always did", async () => {
  const { lab, menu, news } = await besideCodex("none"),
    reads = async () => {
      const thread = lab.codexStarts();
      lab.codexEnds(thread);
      lab.codexReads(thread);
      await lab.pass(minute);
      expect([waits(lab).size("codex"), waits(lab).count("codex"), ...news()]).toEqual([++n, 0, ...none]);
    };
  let n = 0;
  await reads();
  // Nor does an app that has ended.
  const app = menu ?? (await lab.menu());
  app.quits();
  await lab.pass(2 * minute);
  await reads();
});
test("a message of his own that waits behind a reply of Codex says that he has seen it, wherever he is", async () => {
  const { lab, menu, news } = await besideCodex();
  menu.rests();
  await lab.pass(minute);
  const thread = lab.codexStarts();
  lab.codexEnds(thread);
  lab.codex.queue(thread);
  await lab.pass(30 * second);
  expect(waits(lab).list("codex")).toMatchObject([{ state: "queued", seen: true }]);
  await lab.pass(10 * minute);
  expect([waits(lab).count("codex"), ...news()]).toEqual([0, ...none]);
});

// Pocket starts again while a reply of Codex rests.
test.each<[string, (lab: Lab, thread: string) => unknown, number]>([
  ["nothing else happens", () => {}, 1],
  [
    "the marks are lost",
    (lab) => [".sealed", ".key"].map((end) => rmSync(join(lab.home, "data/waiting-v2" + end))),
    1,
  ],
  ["he goes on with the session", (lab, thread) => lab.codexStarts(null, thread), 0],
  ["he switches the reading off", (lab) => lab.codexOff(), 0],
])("a restart while a reply of Codex rests, and %s", async (_, meanwhile, rings) => {
  const { lab, menu, news } = await besideCodex(),
    thread = await codexAnswers(lab);
  // No second passes in between, so this is as if Pocket did not run.
  meanwhile(lab, thread);
  await lab.restart();
  // At once, so that somebody tells of him before anything could ring.
  await menu.asks();
  await lab.pass(30 * minute);
  expect(news()).toEqual(none);
  await menu.locks();
  await lab.pass(second);
  expect(news()).toEqual(
    rings
      ? [[expect.stringContaining("Codex 写完了")], [expect.stringContaining("Codex has finished")]]
      : none,
  );
  await lab.pass(hour);
  expect(news()).toEqual(none);
});

test("a reply that Codex wrote while Pocket did not run waits until somebody tells where he is", async () => {
  const { lab, menu, news } = await besideCodex(),
    thread = lab.codexStarts();
  lab.codexEnds(thread);
  await lab.pass(5 * second);
  menu.quits();
  lab.sleep(20 * second);
  await lab.restart();
  await lab.pass(15 * second);
  expect([owner(lab), waits(lab).count("codex"), ...news()]).toEqual(["unknown", 1, ...none]);
  await keeps(lab, 10 * minute, 0);
  expect([owner(lab), ...news()]).toEqual(["here", ...none]);
  await says(lab, 0, true);
  await lab.pass(second);
  expect(news().map((n) => n.length)).toEqual([1, 1]);
});

// The way of an update: Pocket first, the menu bar app afterwards. Until the app of 2.14 has asked again nobody
// knows that it is there, and its owner may be the one who has just started Pocket.
test("with the app of 2.14, a reply that Codex wrote while Pocket did not run rings nobody after the start", async () => {
  const { lab, menu, news } = await besideCodex("old"),
    thread = lab.codexStarts();
  lab.codexEnds(thread);
  await lab.pass(5 * second);
  menu.quits();
  lab.sleep(20 * second);
  await lab.restart();
  await lab.pass(15 * second);
  expect([waits(lab).count("codex"), ...news()]).toEqual([1, ...none]);
  // It asks, as it does every 20 seconds.
  await lab.local("/waiting", {});
  await lab.pass(10 * minute);
  expect([waits(lab).count("codex"), ...news()]).toEqual([1, ...none]);
});

test("on a Mac without the app such a reply rings, three quarters of a minute after the start at the latest", async () => {
  const { lab, news } = await besideCodex("none"),
    thread = lab.codexStarts();
  lab.codexEnds(thread);
  await lab.pass(5 * second);
  lab.sleep(20 * second);
  await lab.restart();
  await lab.pass(30 * second);
  expect(news()).toEqual(none);
  await lab.pass(30 * second);
  expect(news().map((n) => n.length)).toEqual([1, 1]);
});

test("the marks are lost, and then he goes on with the session: the reply of Codex rings nobody", async () => {
  const { lab, menu, news } = await besideCodex(),
    thread = await codexAnswers(lab);
  for (const end of [".sealed", ".key"]) rmSync(join(lab.home, "data/waiting-v2" + end));
  await lab.restart();
  await menu.asks();
  await lab.pass(minute);
  lab.codexStarts(null, thread);
  await menu.locks();
  await lab.pass(minute);
  expect(news()).toEqual(none);
});

// A session of Codex that goes on by itself, as with a command it has left running.
test("Codex goes on by itself while he is away: its card is renewed without a sound, and a question rings", async () => {
  const { lab, menu, phone } = await besideCodex();
  await menu.locks();
  await lab.pass(second);
  const thread = await codexAnswers(lab);
  expect(phone.news()).toEqual([ofCodex]);
  const goesOn = async (words: string) => {
    lab.codexStarts(null, thread);
    lab.codexEnds(thread, words);
    await lab.pass(30 * second);
  };
  await goesOn("备份也做好了。");
  expect(phone.news()).toEqual(["silent: 已完成 · Codex · 账本对账 / 备份也做好了。"]);
  expect(phone.screen).toHaveLength(1);
  await goesOn(result + "\n\n" + ask);
  expect(phone.news()).toEqual([expect.stringContaining("rings: 等你回复 · Codex · 账本对账")]);
  // He was here in between, so he may have gone on with it himself.
  await menu.unlocks();
  await lab.pass(minute);
  await goesOn(result);
  await menu.locks();
  await lab.pass(second);
  expect(phone.news()).toEqual([ofCodex]);
});

// Whoever quits the app wants it as it was: the phone rings at once. He may sit here and write to Codex himself.
test.each(["ends", "ends, and Pocket starts again"])(
  "the app %s: each reply of one session of Codex rings",
  async (what) => {
    const { lab, menu, phone } = await besideCodex();
    menu.quits();
    await lab.pass(2 * minute);
    if (what !== "ends") await lab.restart();
    await lab.pass(minute);
    const thread = lab.codexStarts(),
      heard: string[] = [];
    for (const words of ["第一段写完了。", "第二段写完了。"]) {
      lab.codexEnds(thread, words);
      await lab.pass(minute);
      heard.push(...phone.news());
      lab.codexStarts(null, thread);
      await lab.pass(minute);
    }
    expect(heard).toEqual(
      ["第一段写完了。", "第二段写完了。"].map((words) => "rings: 已完成 · Codex · 账本对账 / " + words),
    );
  },
);

test("a phone with Pocket in front shows the reply of Codex there and does not ring", async () => {
  const { lab, phone, news } = await besideCodex("none");
  lab.codexEnds(lab.codexStarts());
  await phone.opens("", minute);
  expect(waits(lab).count("codex")).toBe(1);
  await phone.lock();
  await lab.pass(hour);
  expect(news()).toEqual([[], ["rings: OMP Pocket / Codex has finished"]]);
});
test("he reads what Codex has just written and locks the screen: that was his last touch, and nobody rings", async () => {
  const { lab, menu, news } = await besideCodex(),
    thread = lab.codexStarts();
  menu.rests();
  await lab.pass(25 * second);
  lab.codexEnds(thread);
  await lab.pass(3 * second);
  lab.codexReads(thread);
  await menu.locks();
  await lab.pass(5 * minute);
  expect([waits(lab).size("codex"), waits(lab).count("codex"), ...news()]).toEqual([1, 0, ...none]);
});
// A page that has shown an earlier state has not shown this reply.
test("the alert of a reply of Codex belongs to the first state of the page that has its row", async () => {
  const { lab, phone } = await besideCodex("none"),
    about = spyOn(PushRegistry.prototype, "about");
  try {
    lab.codexEnds(lab.codexStarts());
    for (; !about.mock.calls.length; await lab.pass(second));
    const page = { marks: [], catalogId: "0".repeat(32), focus: "", hold: [], visible: false, cursor: 0 };
    // Not by look(): that makes a new state.
    expect((await phone.call({ op: "sync", since: 0, ...page })).revision).toBe(about.mock.calls[0]![3]!);
  } finally {
    about.mockRestore();
  }
});

test("a registry that fails costs the alert of one reply, with a word in the log, and nothing else", async () => {
  const { lab, menu, omp, news } = await besideBoth(),
    about = spyOn(PushRegistry.prototype, "about"),
    warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    about.mockImplementationOnce(() => {
      throw Error("made up, with a path: " + lab.home);
    });
    const thread = lab.codexStarts();
    lab.codexEnds(thread);
    lab.codexEnds(lab.codexStarts("月度汇总"));
    await lab.pass(30 * second);
    expect(about).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls).toEqual([["Pocket: the phones could not be told of a reply of Codex"]]);
    // The timer goes on, the list has both, and so does the next look.
    expect([waits(lab).count("codex"), waits(lab).health]).toEqual([2, { on: true, readable: true }]);
    await omp.answers(result);
    await menu.locks();
    await lab.pass(second);
    expect(news()).toEqual([
      [alert + " / 另有 1 条没看"],
      ["rings: OMP Pocket / Task completed · 1 more to see"],
    ]);
  } finally {
    about.mockRestore();
    warn.mockRestore();
  }
});

test("a service with a clock of its own means the same moment of a reply of Codex", async () => {
  for (const ahead of [50 * second, -50 * second]) {
    const lab = new Lab(false, withCodex);
    labs.push(lab);
    lab.ahead = ahead;
    await lab.open();
    const phone = await lab.phone(true),
      menu = await lab.menu();
    lab.codexOn();
    await lab.pass(25 * second);
    const thread = await codexAnswers(lab),
      { at } = waits(lab).list("codex")[0]!;
    await codexAnswers(lab, result, "月度汇总");
    lab.codexStarts(null, thread);
    await menu.locks();
    await lab.pass(second);
    // The one that he went on with is not counted.
    expect(phone.news()).toEqual(["rings: 已完成 · Codex · 月度汇总 / " + result]);
    lab.codexEnds(thread, "额度用完了。", "failed");
    await lab.pass(10 * second);
    expect(phone.news()).toEqual([expect.stringContaining("rings: 失败 · Codex · 账本对账")]);
    expect(JSON.parse(phone.sent.at(-1)!.text).at).toBe(waits(lab).list("codex")[0]!.at + ahead);
    expect(waits(lab).list("codex")[0]!.at).toBeGreaterThan(at);
  }
});

test("the clock is set back for less than a minute while he is away: Codex rings as before", async () => {
  const { lab, menu, phone } = await besideCodex();
  await menu.locks();
  await lab.pass(5 * second);
  lab.sets(-50 * second);
  await lab.pass(3 * second);
  lab.codexEnds(lab.codexStarts(), "额度用完了。", "failed");
  await lab.pass(10 * second);
  expect(phone.news()).toEqual(["rings: 失败 · Codex · 账本对账 / 额度用完了。"]);
});

// Rule 1. Nothing that could be traced, and no word that was not meant for a list. The store of Codex is full of
// words that are not.
test("nothing of Codex but its filtered words leaves this computer with an alert or for the menu", async () => {
  const { lab, menu, phone, other, omp } = await besideBoth();
  const thread = lab.codexStarts(`账本对账 /Users/alex/${hidden}/ledger`, undefined, `${hidden} asked`);
  const words = [
    `三处差异已经定位，见 /Users/alex/${hidden}/表.xlsx。`,
    `令牌是 sk-${hidden}-1234567890，链接 https://example.com/?key=${hidden}。`,
  ];
  lab.codexEnds(thread, words.join("\n\n"));
  await lab.pass(30 * second);
  const told = [await lab.local("/waiting", { idle: 0, locked: false, notify: "allowed" })];
  await menu.locks();
  await lab.pass(second);
  await omp.answers(result);
  await lab.pass(16 * minute);
  await menu.unlocks();
  told.push(
    await lab.local("/waiting", { idle: 0, locked: false, notify: "allowed" }),
    await lab.local("/state"),
  );
  const { home, ...state } = told.pop().codex;
  expect(home).toBe(lab.codex.home); // The command line of this computer names the folder.
  const sent = [...phone.sent, ...other.sent],
    codex = sessionCode("codex", thread),
    row = told[0].items.find((item: { source: string }) => item.source === "codex");
  for (const one of told) expect(JSON.stringify(one)).toContain("账本对账");
  expect(phone.sent.map(({ text }) => text).join()).toContain("三处差异已经定位");
  // Without the owner's word a phone is told what it is, and whose.
  expect(JSON.parse(other.sent[0]!.text)).toEqual({
    ...{ kind: "finished", room: codex, target: row.key, at: row.at, minutes: 0, more: 1, from: "codex" },
  });
  expect(other.sent[0]!.topic).toBe(codex.replaceAll("-", ""));
  for (const text of [...sent, ...told, state].map((one) => JSON.stringify(one)))
    for (const word of [
      ...[hidden, lab.home, "/Users", "sk-"],
      ...[thread, omp.id, omp.key, sessionCode("omp", omp.id)].flatMap((id) => [id, id.replaceAll("-", "")]),
    ])
      expect(text).not.toContain(word);
  // Nothing of a session of OMP is in an alert of Codex.
  for (const { text, topic } of sent) if (JSON.parse(text).from) expect(text + topic).not.toContain(omp.room);
});

// This computer reminds as well. Here the test is the menu bar app again, and shows what it is told to.
const mac = (lab: Lab, more: object = {}) =>
  lab.local("/waiting", { idle: 0, locked: false, notify: "allowed", ...more }) as Promise<{
    items: { key: string; source: string; at: number }[];
    remind: string[];
    minutes: number | null;
    reminds?: boolean;
  }>;
// It asks every 20 seconds, with nothing to show.
async function stays(lab: Lab, ms: number, more: object = {}) {
  for (const end = lab.now + ms; lab.now < end; await lab.pass(Math.min(20 * second, end - lab.now)))
    await mac(lab, more);
}
// He is there, a result of OMP and a reply of Codex have waited for 15 minutes, and both were listed.
async function overdue() {
  const lab = await computer(false, withCodex),
    phone = await lab.phone(true);
  lab.codexOn();
  await stays(lab, 25 * second);
  const omp = await lab.records(await lab.omp());
  await omp.answers(result);
  lab.codexEnds(lab.codexStarts());
  await stays(lab, 15 * minute);
  const keys = (await mac(lab)).items.map((item) => item.key);
  expect(keys).toHaveLength(2);
  return { lab, phone, omp, keys: keys.sort() };
}
const due = async (lab: Lab, more: object = {}) => (await mac(lab, more)).remind.toSorted();

test("a reply is due on this computer 15 minutes after its end, and until the app has shown it", async () => {
  const lab = await computer(),
    omp = await lab.records(await lab.omp());
  // What was there at the first look of all is counted, and nobody is told of it.
  await stays(lab, 25 * second);
  await omp.answers(result);
  await stays(lab, 14 * minute + 50 * second);
  const before = await mac(lab),
    { key, at } = before.items[0]!;
  expect([before.reminds, before.minutes, before.items.length, before.remind]).toEqual([true, 15, 1, []]);
  await lab.pass(at + 15 * minute - second - lab.now);
  expect(await due(lab)).toEqual([]);
  await lab.pass(second);
  // Not shown yet, so it is told again.
  expect([await due(lab), await due(lab)]).toEqual([[key], [key]]);
  expect(await due(lab, { shown: [key] })).toEqual([]);
  await stays(lab, hour);
  expect(await due(lab)).toEqual([]);
  await lab.restart();
  await lab.relinks(omp);
  await stays(lab, 2 * minute);
  expect([(await mac(lab)).items.length, await due(lab)]).toEqual([1, []]);
});

test("this computer and the phone: one that was reminded of here still rings once when he leaves", async () => {
  const { lab, phone, keys } = await overdue();
  expect(await due(lab)).toEqual(keys);
  await mac(lab, { shown: keys });
  expect(phone.news()).toEqual([]);
  await mac(lab, { locked: true });
  await lab.pass(second);
  expect(phone.news()).toEqual([expect.stringMatching(/^rings: .* 另有 1 条没看/)]);
});

test.each<[string, object]>([
  ["the screen is locked", { locked: true }],
  ["nobody has touched it for five minutes", { idle: 300 }],
  ["the app may not notify", { notify: "denied" }],
  ["the app does not know whether it may", { notify: "unknown" }],
  ["the app does not say whether it may", { notify: undefined }],
  ["it is the app of 2.14", { idle: undefined, locked: undefined, notify: undefined }],
])("nothing is due on this computer while %s", async (_, more) => {
  const { lab, keys } = await overdue();
  expect(await due(lab)).toEqual(keys);
  // In the very answer to that question, and as long as it is so.
  expect(await due(lab, more)).toEqual([]);
  await lab.pass(10 * second);
  expect(await due(lab, more)).toEqual([]);
  // And as soon as it is over.
  expect(await due(lab)).toEqual(keys);
});

test("what he has looked at, in the menu or on a phone, is not due", async () => {
  const { lab, phone } = await overdue();
  const { items } = await mac(lab),
    of = (source: string) => items.find((item) => item.source === source)!.key;
  expect(await due(lab, { drawn: [of("omp")] })).toEqual([of("codex")]);
  await phone.op("waitingSeen", { keys: [of("codex")] });
  expect(await due(lab)).toEqual([]);
});

test("nor what Codex noted as read while nobody sat here, from the first touch on", async () => {
  const lab = await computer(false, withCodex),
    phone = await lab.phone(true);
  lab.codexOn();
  await stays(lab, 25 * second);
  const left = lab.now,
    idles = async (ms: number) => {
      for (const end = lab.now + ms; lab.now < end; await lab.pass(20 * second))
        await mac(lab, { idle: (lab.now - left) / second });
    };
  const thread = lab.codexStarts();
  await idles(minute);
  lab.codexEnds(thread);
  // Its window is in front.
  lab.codexReads(thread);
  await idles(20 * minute);
  expect(phone.news()).toEqual([ofCodex]);
  expect(waits(lab).count()).toBe(1);
  const { remind, items } = await mac(lab);
  expect([remind, items.length, waits(lab).count()]).toEqual([[], 1, 0]);
});

test("after a start nothing is due before OMP and Codex were looked at once, so that all comes at once", async () => {
  const { lab, omp, keys } = await overdue();
  await lab.restart();
  await lab.relinks(omp);
  let first: [number, string[]] | undefined;
  for (const began = lab.now; !first && lab.now - began < minute; await lab.pass(second)) {
    const { remind } = await mac(lab);
    if (remind.length) first = [(lab.now - began) / second, remind.sort()];
  }
  // Codex is looked at within a second, and OMP after twenty.
  expect(first).toEqual([expect.any(Number), keys]);
  expect(first![0]).toBeGreaterThanOrEqual(20);
  expect(first![0]).toBeLessThan(30);
});
test("but a look that does not end holds them up for 45 seconds only", async () => {
  const { lab } = await overdue();
  const codex = (await mac(lab)).items.find((item) => item.source === "codex")!.key;
  await lab.restart();
  spyOn((waits(lab) as any).omp, "read").mockImplementation(() => new Promise(() => {}));
  await stays(lab, 40 * second);
  expect(await due(lab)).toEqual([]);
  await lab.pass(5 * second);
  expect(await due(lab)).toEqual([codex]);
});

test("other minutes hold from now on, and remind of nothing that waits already", async () => {
  const { lab, omp, keys } = await overdue();
  // Nobody has shown them yet, so they are due until the minutes change.
  expect(await due(lab)).toEqual(keys);
  expect(await lab.local("/remind", { minutes: 5 })).toEqual({ minutes: 5 });
  expect([(await mac(lab)).minutes, await due(lab)]).toEqual([5, []]);
  await stays(lab, minute);
  await omp.answers(result + "又一份。");
  await stays(lab, 5 * minute + 10 * second);
  expect(await due(lab)).toHaveLength(1);
  // Off, and on again.
  expect(await lab.local("/remind", { minutes: null })).toEqual({ minutes: null });
  expect([(await mac(lab)).minutes, await due(lab)]).toEqual([null, []]);
  await omp.answers(result);
  await stays(lab, hour);
  await lab.restart();
  await lab.relinks(omp);
  expect([(await mac(lab)).minutes, await due(lab)]).toEqual([null, []]);
  await lab.local("/remind", { minutes: 15 });
  await stays(lab, hour);
  expect([(await mac(lab)).minutes, await due(lab)]).toEqual([15, []]);
}, 30_000);

// The store of a version that could not remind.
test("the first start of this version reminds of nothing that waited before", async () => {
  const { lab, omp } = await overdue();
  const file = waitingStore(join(lab.home, "data")),
    { step: _, app: __, ...before } = file.load() as Record<string, unknown>;
  for (const mark of Object.values(before.marks as Record<string, Record<string, unknown>>))
    for (const field of ["reminded", "pushed"]) delete mark[field];
  const { start } = lab as any;
  (lab as any).start = () => (file.save(before as never), start.call(lab));
  await lab.restart();
  await lab.relinks(omp);
  await stays(lab, 2 * hour);
  expect([(await mac(lab)).items.length, await due(lab)]).toEqual([2, []]);
}, 30_000);

test("the state says what is known of the app and of him, on a Mac alone", async () => {
  const lab = await computer(),
    state = async () => (await lab.local("/state")).remind;
  expect(await state()).toEqual({ minutes: 15, menu: "none", owner: "away" });
  await lab.local("/waiting", {});
  expect(await state()).toEqual({ minutes: 15, menu: "old", owner: "away" });
  await mac(lab, { notify: undefined });
  expect(await state()).toEqual({ minutes: 15, menu: "unknown", owner: "here" });
  for (const notify of ["denied", "unknown", "allowed"]) {
    await mac(lab, { notify });
    expect(await state()).toEqual({ minutes: 15, menu: notify, owner: "here" });
  }
  await lab.local("/remind", { minutes: null });
  await mac(lab, { locked: true });
  await lab.pass(second);
  expect(await state()).toEqual({ minutes: null, menu: "allowed", owner: "away" });
  await lab.restart();
  expect(await state()).toEqual({ minutes: null, menu: "none", owner: "unknown" });
  await lab.pass(2 * minute);
  expect(await state()).toEqual({ minutes: null, menu: "none", owner: "away" });
  const other = await computer(false, () => ({ menu: false }));
  await mac(other);
  expect([await other.local("/state"), owner(other)]).toEqual([
    expect.not.objectContaining({ remind: expect.anything() }),
    "away",
  ]);
});

// What the review of the wiring found.
test.each([10 * minute, hour])(
  "the clock is set back by more than a reply of Codex is old: it still waits and rings when he leaves",
  async (back) => {
    const { lab, menu, news } = await besideCodex();
    await codexAnswers(lab);
    lab.sets(-back);
    await lab.pass(2 * second);
    await menu.asks();
    await lab.pass(5 * second);
    expect([owner(lab), waits(lab).count("codex"), ...news()]).toEqual(["here", 1, ...none]);
    await menu.locks();
    await lab.pass(15 * second);
    expect(news().map((n) => n.length)).toEqual([1, 1]);
  },
);

test("the clock is set back by an hour: a result that rests rings when he leaves and not an hour later", async () => {
  const { lab, menu, omp, news } = await atWork();
  await omp.answers(result);
  lab.sets(-hour);
  await lab.pass(2 * second);
  await menu.asks();
  await lab.pass(minute);
  await menu.locks();
  await lab.pass(15 * second);
  expect(news().map((n) => n.length)).toEqual([1, 1]);
});

test("the computer wakes without him and he writes from a phone: the answer rings at once", async () => {
  const { lab, menu, phone, omp, news } = await atWork();
  await menu.locks();
  await lab.pass(minute);
  lab.sleep(30 * minute);
  await lab.pass(5 * second);
  expect(owner(lab)).toBe("unknown");
  await send(phone, omp, "followUp", "再核对一遍");
  await phone.lock();
  await lab.pass(minute);
  await omp.ends(result);
  expect([owner(lab), ...news()]).toEqual(["away", ...ofOmp]);
});

test.each(["OMP", "Codex"])(
  "he answers %s and closes the lid at once: nothing is due when he opens it again",
  async (who) => {
    const lab = await computer(false, withCodex);
    lab.codexOn();
    const asks = () => lab.local("/waiting", { idle: 0, locked: false, notify: "allowed" }) as Promise<any>;
    const stays = async (ms: number) => {
      for (const end = lab.now + ms; lab.now < end; await lab.pass(Math.min(20 * second, end - lab.now)))
        await asks();
    };
    await stays(25 * second);
    const omp = await lab.records(await lab.omp()),
      thread = lab.codexStarts();
    if (who === "OMP") await omp.answers(result);
    else lab.codexEnds(thread);
    await stays(3 * minute);
    expect((await asks()).items).toHaveLength(1);
    if (who === "OMP") await omp.owner("好，继续");
    else lab.codexStarts(null, thread);
    lab.sleep(hour);
    // The app hears of the wake before the service has looked.
    expect((await asks()).remind).toEqual([]);
    await stays(minute);
    expect((await asks()).remind).toEqual([]);
  },
);
test("nobody has answered, and after the lid was closed for an hour the computer does remind", async () => {
  const lab = await computer(false, withCodex);
  lab.codexOn();
  const asks = () => lab.local("/waiting", { idle: 0, locked: false, notify: "allowed" }) as Promise<any>;
  await asks();
  await lab.pass(25 * second);
  const omp = await lab.records(await lab.omp());
  await omp.answers(result);
  await asks();
  await lab.pass(10 * second);
  lab.sleep(hour);
  await asks();
  await lab.pass(20 * second);
  expect((await asks()).remind).toHaveLength(1);
});

test("with the app of 2.14, a short sleep does not make a reply of Codex ring", async () => {
  const { lab, news } = await besideCodex("old");
  lab.codexEnds(lab.codexStarts());
  await lab.pass(second);
  lab.sleep(3 * minute);
  await lab.pass(minute);
  expect([waits(lab).count("codex"), ...news()]).toEqual([1, ...none]);
});

// Catches the mutant "listed = began": no test has a look under way while the clock is set back.
test("the clock is set back while OMP is looked at: that look drops nothing of what comes after it", async () => {
  const { lab, menu, omp, news } = await atWork(),
    { desktop } = lab.app.desk as any,
    { shared } = desktop;
  await omp.owner();
  await omp.leaves("job-1");
  await omp.ends(result);
  await lab.pass(5 * second);
  await menu.opens();
  let go = () => {};
  const gate = new Promise<void>((done) => (go = done));
  desktop.shared = async () => (await gate, shared());
  await lab.pass(6 * second);
  lab.sets(-50 * second);
  await lab.pass(second);
  go();
  await lab.settle();
  desktop.shared = () => new Promise(() => {});
  await lab.pass(second);
  await omp.reports("job-1", "failed");
  await omp.ends(result + "\n\n" + ask);
  await lab.pass(3 * second);
  await menu.locks();
  await lab.pass(5 * second);
  expect(news().map((n) => n.length)).toEqual([1, 1]);
});

test.each(["dispatchTeam", "project", "projectCreate"])(
  "an order to a team or a project (%s) says so as well",
  (op) => acts(async (_, phone) => void (await phone.op(op, {}).catch(() => {})), true),
);

// What the last reading of the whole found: rules of the fixes above that no test could fail for.
test("what he did on a phone before the computer slept says nothing of him after a wake", async () => {
  const lab = await computer();
  await keeps(lab, minute, 0, true);
  waits(lab).acted();
  await lab.pass(5 * second);
  lab.sleep(hour);
  await keeps(lab, 4 * minute, hour / second, true);
  expect(owner(lab)).toBe("unknown");
});

test("he answers OMP and closes the lid at once, on a computer where Codex is not read", async () => {
  const lab = await computer();
  await stays(lab, 25 * second);
  const omp = await lab.records(await lab.omp());
  await omp.answers(result);
  await stays(lab, 3 * minute);
  expect((await mac(lab)).items).toHaveLength(1);
  // This look has read what OMP had written down by then, and its answer comes after the wake.
  const watch = (waits(lab) as any).omp,
    read = watch.read.bind(watch);
  let go = () => {};
  const gate = new Promise<void>((done) => (go = done));
  spyOn(watch, "read").mockImplementationOnce(async () => {
    const offer = await read();
    await gate;
    return offer;
  });
  await lab.pass(6 * second);
  await omp.owner("好，继续");
  lab.sleep(hour);
  expect(await due(lab)).toEqual([]);
  go();
  await lab.settle();
  expect([(await mac(lab)).items.length, await due(lab)]).toEqual([1, []]);
  await stays(lab, minute);
  expect(await due(lab)).toEqual([]);
});

test("on a computer that is no Mac such a reply rings without waiting for an app that cannot come", async () => {
  const { lab, news } = await besideCodex("none", false),
    thread = lab.codexStarts();
  lab.codexEnds(thread);
  await lab.pass(5 * second);
  lab.sleep(20 * second);
  await lab.restart();
  await lab.pass(5 * second);
  expect(news().map((n) => n.length)).toEqual([1, 1]);
});

test("the clock is set back by an hour on a Mac without the app: Codex rings as before", async () => {
  const { lab, news } = await besideCodex("none");
  lab.sets(-hour);
  await lab.pass(5 * second);
  await codexAnswers(lab);
  expect(news().map((n) => n.length)).toEqual([1, 1]);
});

test("the app of 2.14 has ended long before a short sleep: a reply of Codex rings", async () => {
  const { lab, menu, news } = await besideCodex("old");
  menu.quits();
  await lab.pass(2 * minute);
  lab.codexEnds(lab.codexStarts());
  await lab.pass(second);
  lab.sleep(3 * minute);
  await lab.pass(minute);
  expect(news().map((n) => n.length)).toEqual([1, 1]);
});

test("the app has ended, no phone is reached, and what rested is read meanwhile: it rings no more", async () => {
  const lab = await computer(),
    phone = await lab.phone(true),
    menu = await lab.menu();
  await lab.pass(25 * second);
  const omp = await lab.records(await lab.omp());
  await omp.answers(result);
  await lab.pass(minute);
  phone.answers = Array(4).fill("no answer");
  menu.quits();
  await lab.pass(100 * second);
  expect([owner(lab), waits(lab).lastHere(), phone.news()]).toEqual(["away", undefined, []]);
  expect(phone.sent.length).toBeGreaterThan(0);
  const rows = waits(lab).list();
  waits(lab).look(rows.map((row) => row.key));
  await lab.pass(hour);
  expect(phone.news()).toEqual([]);
});
