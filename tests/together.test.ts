// One owner with several phones and tablets, all of them at work. The lab is the one of the alerts.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { ask, hour, Lab, minute, result, second, soon } from "./alert-lab.ts";
import type { Omp, Phone } from "./alert-lab.ts";
import type { Room } from "../web/ui.ts";

let lab: Lab, phone: Phone, tablet: Phone, omp: Omp;
beforeEach(async () => {
  lab = new Lab();
  await lab.open();
  phone = await lab.phone();
  tablet = await lab.phone();
  omp = await lab.working();
});
afterEach(() => lab.close());

const send = (from: Phone, text: string) =>
  from.call({ op: "send", room: omp.room, tx: crypto.randomUUID(), action: "followUp", text });
const room = async (from: Phone): Promise<Room> =>
  (await from.look()).rooms.find((r: Room) => r.id === omp.room);
const queue = async (from: Phone) => (await room(from)).queue?.items.map((q) => q.text) ?? [];
const client = async (from: Phone) => (await from.look()).client;
// What OMP has got, in this order.
const said = () => omp.got;
async function until(done: () => boolean) {
  for (let i = 0; i < 100 && !done(); i++) await Bun.sleep(20);
  await lab.settle();
}

test("two devices write into one session, and each sees all of it", async () => {
  expect((await send(phone, "先看二月")).status).toBe("queued");
  expect((await send(tablet, "再看三月")).status).toBe("queued");
  for (const p of [phone, tablet]) {
    expect(await queue(p)).toEqual(["先看二月", "再看三月"]);
    expect(await client(p)).toMatchObject({ control: true, connected: 2 });
  }
  // What has to be recovered after a restart stays with the device that sent it.
  const { epoch } = await client(tablet);
  const work = async (p: Phone) =>
    (await p.call({ op: "work", epoch })).items.map((i: { text: string }) => i.text);
  expect([await work(phone), await work(tablet)]).toEqual([["先看二月"], ["再看三月"]]);
  // The tablet puts its own first. Then OMP gets them in this order.
  const { queue: line } = await room(tablet);
  const change = { op: "queueChange", epoch, room: omp.room, revision: line!.revision };
  await tablet.call({ ...change, edit: { kind: "up", id: line!.items[1]!.id } });
  expect(await queue(phone)).toEqual(["再看三月", "先看二月"]);
  // The phone had not seen that yet.
  const late = { ...change, edit: { kind: "remove", id: line!.items[0]!.id } };
  await expect(phone.call(late)).rejects.toThrow("queueStale");
  await omp.ends(result);
  await until(() => said().length === 1);
  await omp.ends("三月也看完了。");
  await until(() => said().length === 2);
  expect(said()).toEqual(["再看三月", "先看二月"]);
});

test("both write at the same moment to a session that is at rest, and OMP gets the one after the other", async () => {
  const rest = await lab.omp("月度汇总");
  rest.slow = true;
  const write = (from: Phone, text: string) =>
    from.call({ op: "send", room: rest.room, tx: crypto.randomUUID(), action: "followUp", text });
  expect((await write(phone, "先看二月")).status).toBe("sending");
  expect((await write(tablet, "再看三月")).status).toBe("queued");
  await expect(write(tablet, "先看二月")).rejects.toThrow("repeat");
  await rest.repeats();
  await Bun.sleep(300);
  expect(rest.got).toEqual(["先看二月"]); // OMP has it, and has not begun.
  await rest.owner("先看二月", true);
  await rest.ends(result);
  await until(() => rest.got.length === 2);
  expect(rest.got).toEqual(["先看二月", "再看三月"]);
});

test("each device takes back what it wrote itself, and only there it goes back into the field", async () => {
  const saved = async (p: Phone) => (await room(p)).saved?.text;
  const cancel = (p: Phone) =>
    p.call({ op: "command", room: omp.room, tx: crypto.randomUUID(), line: "/cancel" });
  await send(phone, "先看二月");
  await send(tablet, "再看三月");
  await send(phone, "最后看四月");
  await cancel(tablet);
  expect(await queue(phone)).toEqual(["先看二月", "最后看四月"]);
  expect((await room(phone)).queue?.paused).toBeUndefined();
  await expect(cancel(tablet)).rejects.toThrow("nothing");
  await cancel(phone);
  expect(await queue(phone)).toEqual(["最后看四月"]);
  expect((await room(phone)).queue?.paused).toBe("manual");
  expect([await saved(phone), await saved(tablet)]).toEqual(["先看二月", "再看三月"]);
  // What one of them writes next leaves the draft of the other alone.
  await cancel(phone);
  await omp.ends(result);
  await send(tablet, "看五月");
  expect([await saved(phone), await saved(tablet)]).toEqual(["最后看四月", undefined]);
  // It goes with its device.
  lab.removes(phone);
  expect(omp.session.hasUnsettledInput).toBe(false);
});

test("the message of another device goes on when the last one of the device that cancelled is gone", async () => {
  const cancel = (p: Phone) =>
    p.call({ op: "command", room: omp.room, tx: crypto.randomUUID(), line: "/cancel" });
  const paused = async () => (await room(phone)).queue?.paused;
  for (const [p, text] of [
    [phone, "先看二月"],
    [tablet, "再看三月"],
    [phone, "最后看四月"],
  ] as const)
    await send(p, text);
  await cancel(phone);
  expect(await paused()).toBe("manual");
  await cancel(phone);
  expect([await queue(tablet), await paused()]).toEqual([["再看三月"], undefined]);
  // Where someone has paused the queue since then, it stays so.
  await send(phone, "看五月");
  await send(phone, "看六月");
  await cancel(phone);
  const { epoch } = await client(tablet);
  for (const kind of ["resume", "pause"]) {
    const { revision } = (await room(tablet)).queue!;
    await tablet.call({ op: "queueChange", epoch, room: omp.room, revision, edit: { kind } });
  }
  await cancel(phone);
  expect([await queue(tablet), await paused()]).toEqual([["再看三月"], "manual"]);
});

test("a message of one device that may be lost does not keep another one from taking back its own", async () => {
  const rest = await lab.omp("月度汇总"),
    call = (p: Phone, action: string, text = "") =>
      p.call({ op: "send", room: rest.room, tx: crypto.randomUUID(), action, text }),
    seen = async (p: Phone): Promise<Room> => (await p.look()).rooms.find((r: Room) => r.id === rest.room);
  rest.slow = true;
  await call(phone, "followUp", "先看二月");
  rest.session.receive({ t: "error", message: "unknown" });
  expect((await seen(phone)).saved).toMatchObject({ text: "先看二月", uncertain: true });
  await rest.owner("核对一月");
  await call(tablet, "followUp", "再看三月");
  await call(tablet, "stop");
  expect((await seen(tablet)).queue).toBeUndefined();
  expect((await seen(tablet)).saved).toMatchObject({ text: "再看三月", uncertain: false });
  expect((await seen(phone)).saved).toMatchObject({ text: "先看二月", uncertain: true });
});

test("who stops a task keeps what the other device had lined up", async () => {
  const stop = (p: Phone) =>
    p.call({ op: "send", room: omp.room, tx: crypto.randomUUID(), action: "stop", text: "" });
  await send(phone, "先看二月");
  await stop(tablet);
  expect(await room(tablet)).toMatchObject({ queue: { paused: "stopped", items: [{ text: "先看二月" }] } });
  await omp.fails("", "aborted");
  await omp.owner();
  await phone.call({ op: "command", room: omp.room, tx: crypto.randomUUID(), line: "/cancel" });
  await send(phone, "再看三月");
  await stop(phone);
  expect((await room(phone)).queue).toBeUndefined();
  expect((await room(phone)).saved?.text).toBe("再看三月");
});

test("what a device had lined up never runs as the work of another one", async () => {
  await send(phone, "先看二月");
  await phone.call({ op: "leave" });
  expect(await queue(tablet)).toEqual(["先看二月"]);
  // Then its time on this Mac is over. Nothing tells the running service.
  lab.removes(phone, false);
  await send(tablet, "再看三月").catch(() => {});
  await lab.pass(15 * second);
  expect(await queue(tablet)).not.toContain("先看二月");
  await send(tablet, "看四月");
  const { epoch } = await client(tablet);
  const { items } = await tablet.call({ op: "work", epoch });
  expect(items.map((i: { text: string }) => i.text)).not.toContain("先看二月");
});

test("what is typed on the Mac belongs to no device", async () => {
  await send(phone, "先看二月");
  await lab.types(omp, "/queue 看四月");
  await tablet.look();
  const { epoch } = await client(tablet);
  for (const p of [phone, tablet]) {
    const { items } = await p.call({ op: "work", epoch });
    expect(items.map((i: { text: string }) => i.text)).not.toContain("看四月");
  }
  lab.removes(tablet);
  await lab.pass(15 * second);
  expect(await queue(phone)).toEqual(["先看二月", "看四月"]);
  await omp.ends(result);
  await until(() => said().length === 1);
  await omp.ends(result);
  await until(() => said().length === 2);
  expect(said()).toEqual(["先看二月", "看四月"]);
});

test("a session in which another device still has something unsent is not closed over it", async () => {
  await omp.ends(result);
  const close = (p: Phone) =>
    p.call({ op: "command", room: omp.room, tx: crypto.randomUUID(), line: "/close" });
  const holds = (p: Phone, hold: string[]) => p.call({ op: "away", hold }),
    { key, token, room } = omp,
    park = (p: Phone) => p.call({ op: "park", key, token, room });
  await holds(phone, [omp.room]);
  await holds(tablet, [omp.room]);
  await expect(close(tablet)).rejects.toThrow("keptThere");
  await expect(park(tablet)).rejects.toThrow("keptThere");
  await holds(tablet, []);
  await expect(lab.types(omp, "/close")).rejects.toThrow("keptThere"); // On the Mac itself.
  expect(omp.session.live).toBe(true);
  // Its own draft is known to who closes it.
  await holds(phone, []);
  expect((await close(tablet)).status).toBe("closed");
});

test("one more device does not break off what is on its way between two others", async () => {
  const { epoch } = await client(phone),
    data = "a".repeat(250_000),
    exchange = (more: object) => phone.call({ op: "exchange", epoch, room: omp.room, ...more });
  const { peers } = await exchange({ kind: "list" });
  const { id, chunk } = await exchange({
    kind: "start",
    target: peers[0].id,
    draft: true,
    review: false,
    size: data.length,
  });
  await exchange({ kind: "piece", id, offset: 0, data: data.slice(0, chunk) });
  const third = await lab.phone();
  lab.removes(third);
  const last = await exchange({ kind: "piece", id, offset: chunk, data: data.slice(chunk) });
  expect(last.complete).toBe(true);
});

test("the queue of the exercise stays when a device is added or removed", async () => {
  const lines = ["稍等", "再来一次"],
    lesson = lab.lesson();
  for (const text of lines) lesson.send(crypto.randomUUID(), "followUp", text);
  lab.removes(tablet);
  await lab.pass(15 * second);
  expect(lesson.snapshot().queue?.items.map((q) => q.text)).toEqual(lines);
});

test("a device that is taken off the list takes along only what it had sent", async () => {
  await send(phone, "先看二月");
  await send(tablet, "再看三月");
  const before = await client(phone);
  lab.removes(tablet);
  await lab.pass(second);
  await expect(tablet.look()).rejects.toThrow();
  expect(await queue(phone)).toEqual(["先看二月"]);
  expect((await room(phone)).queue?.paused).toBeUndefined();
  expect(await client(phone)).toMatchObject({ control: true, connected: 1, epoch: before.epoch });
});

test("a device that the running service was not told about is noticed all the same", async () => {
  await send(phone, "先看二月");
  await send(tablet, "再看三月");
  lab.removes(tablet, false);
  await lab.pass(minute);
  expect(omp.session.snapshot().queue?.items.map((q) => q.text)).toEqual(["先看二月"]);
});

test("a device whose day is over leaves the work of all others as it is", async () => {
  await send(phone, "先看二月");
  const before = await client(tablet);
  lab.sleep(23 * hour);
  await tablet.renews();
  await lab.pass(second);
  expect((await client(tablet)).connected).toBe(2);
  lab.sleep(2 * hour);
  await lab.pass(second);
  await expect(phone.look()).rejects.toThrow();
  expect(await client(tablet)).toMatchObject({ control: true, connected: 1, epoch: before.epoch });
  expect(await queue(tablet)).toEqual(["先看二月"]);
  // Nobody is left: then nothing of it is sent any more.
  lab.sleep(23 * hour);
  await lab.pass(minute);
  expect(omp.session.snapshot().queue?.items ?? []).toEqual([]);
});

test("the result is on both, and what one of them has seen is seen", async () => {
  await omp.ends(result);
  await lab.pass(soon);
  const unread = async (p: Phone) =>
    (await p.look()).library.completed.filter((t: { unread?: true }) => t.unread).length;
  expect([await unread(phone), await unread(tablet)]).toEqual([1, 1]);
  const { library, client } = await tablet.look();
  const change = { kind: "reviewTask", id: library.completed[0].id, read: true };
  await tablet.call({ op: "organize", epoch: client.epoch, change });
  expect([await unread(phone), await unread(tablet)]).toEqual([0, 0]);
});
