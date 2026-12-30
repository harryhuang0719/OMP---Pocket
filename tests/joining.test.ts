// Another device of the same owner joins. One that is paired already lets it in. The lab is the one of the alerts.
import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  AwaitingDevice,
  call,
  Ended,
  enterTrial,
  newIdentity,
  OpenElsewhere,
  OthersFirst,
  RefusedDevice,
} from "../src/channel.ts";
import type { LoginBy } from "../src/channel.ts";
import { minute, Lab, second } from "./alert-lab.ts";
import type { Phone } from "./alert-lab.ts";

let lab: Lab, phone: Phone, tablet: Phone;
beforeEach(async () => {
  lab = new Lab();
  await lab.open();
  phone = await lab.phone();
  tablet = await lab.phone();
});
afterEach(() => lab.close());

type Key = Awaited<ReturnType<typeof newIdentity>>;
type Channel = Awaited<ReturnType<typeof enterTrial>>;
// What the page of a new device does. Its answer is a channel, or why there is none. The page looks by
// itself every few seconds, or its owner tapped. A page from before says neither.
const knocks = (key: Key, kind?: string, by?: LoginBy) =>
  enterTrial("", undefined, key, undefined, undefined, { kind, by }).catch((e: Error) => e);
const asks = async (key: Key, kind?: string, by?: LoginBy) => {
  const answer = await knocks(key, kind, by);
  expect(answer).toBeInstanceOf(AwaitingDevice);
  return answer as AwaitingDevice;
};
const asking = async (from: Phone) => (await from.look()).client.asking;
const admit = (from: Phone, code: string, allow: boolean) => from.call({ op: "admit", code, allow });
const labels = () => lab.devices.list().map((d) => d.label);

test("a paired device lets another one in, and everyone stays paired", async () => {
  expect(await asking(phone)).toBeUndefined();
  const key = await newIdentity(),
    { code, others } = await asks(key, "iPad");
  expect(others).toBeTrue();
  for (const p of [phone, tablet]) expect(await asking(p)).toEqual({ code, kind: "iPad", full: false });
  await admit(phone, code, true);
  for (const p of [phone, tablet]) expect(await asking(p)).toBeUndefined();
  expect(await knocks(key, "iPad")).toHaveProperty("kid");
  expect(labels()).toEqual(["Phone 1", "Phone 2", "iPad"]);
  expect((await phone.look()).client.connected).toBe(3);
});

test("a device that was refused hears of it, and its place is free for another one", async () => {
  const key = await newIdentity(),
    { code } = await asks(key, "iPhone");
  await admit(tablet, code, false);
  expect(await asking(phone)).toBeUndefined();
  for (const by of ["page", "ask", undefined] as const)
    expect(await knocks(key, "iPhone", by)).toBeInstanceOf(RefusedDevice);
  expect(await asking(phone)).toBeUndefined();
  const right = await asks(await newIdentity(), "iPad");
  await admit(phone, right.code, true);
  expect(labels()).toEqual(["Phone 1", "Phone 2", "iPad"]);
  await lab.pass(minute + second);
  expect((await asks(key, "iPhone", "ask")).code).not.toBe(code);
});

test("after a refusal only a tap asks again. No page does so by itself, however late it hears", async () => {
  const away = await newIdentity(),
    { code } = await asks(away, "Mac", "page");
  await admit(phone, code, false);
  for (let i = 0; i < 9; i++) {
    await lab.pass(minute);
    expect(await knocks(away, "Mac", "page")).toBeInstanceOf(RefusedDevice);
    expect(await knocks(away)).toBeInstanceOf(RefusedDevice);
  }
  expect(await asking(phone)).toBeUndefined();
  const again = await asks(away, "Mac", "ask");
  expect(again.code).not.toBe(code);
  // From then on the page looks for the answer to that one.
  expect((await asks(away, "Mac", "page")).code).toBe(again.code);
  await admit(phone, again.code, true);
  expect(await knocks(away, "Mac", "page")).toHaveProperty("kid");
});

test("a page that looks by itself never takes over from one that is in use, only a tap that says so does", async () => {
  const key = await newIdentity(),
    { code } = await asks(key, "Mac", "page");
  await admit(phone, code, true);
  // Two tabs of one browser look at the same time. One of them gets in.
  const both = await Promise.all([knocks(key, "Mac", "page"), knocks(key, "Mac", "page")]),
    [used] = both.filter((k) => !(k instanceof Error)) as Channel[];
  expect(both.filter((k) => k instanceof OpenElsewhere)).toHaveLength(1);
  const look = (k: Channel) => call(k, { op: "sync", since: 0, marks: [] });
  // Neither a minute later, nor when the page in use has been in the background for long.
  for (const ms of [second, minute, 30 * minute]) {
    await lab.pass(ms);
    for (const by of ["page", "ask"] as const)
      expect(await knocks(key, "Mac", by)).toBeInstanceOf(OpenElsewhere);
  }
  expect(await look(used!)).toHaveProperty("revision");
  const other = (await knocks(key, "Mac", "open")) as Channel;
  expect(await look(other)).toHaveProperty("revision");
  await expect(look(used!)).rejects.toBeInstanceOf(Ended);
  // A page from before connects as it always did.
  expect(await knocks(key)).toHaveProperty("kid");
});

test("after three refusals nobody asks for a while, so a stranger cannot wear the owner down", async () => {
  for (let i = 0; i < 3; i++) await admit(phone, (await asks(await newIdentity(), "iPhone")).code, false);
  const key = await newIdentity(),
    quiet = async () => {
      expect(await knocks(key, "iPhone")).toBeInstanceOf(OthersFirst);
      expect(await asking(phone)).toBeUndefined();
    };
  await quiet();
  // The page can say when: ten minutes after the first of them.
  expect(await knocks(key, "iPhone")).toMatchObject({ paused: true, until: lab.now + 10 * minute });
  await lab.pass(9 * minute);
  await quiet();
  await lab.pass(minute + second);
  await asks(key, "iPhone");
  expect((await phone.look()).client.connected).toBe(2);
});

test("only the request on the screen can be answered, and only once", async () => {
  await expect(admit(phone, "00000000", true)).rejects.toThrow("pair");
  const { code } = await asks(await newIdentity(), "iPad");
  const wrong = code.startsWith("0") ? "1" + code.slice(1) : "0" + code.slice(1);
  for (const allow of [true, false]) await expect(admit(phone, wrong, allow)).rejects.toThrow("pair");
  for (const m of [
    { op: "admit", code },
    { op: "admit", code, allow: 1 },
    { op: "admit", code: [code], allow: true },
    { op: "admit", code, allow: true, label: "Mac" },
  ])
    await expect(phone.call(m)).rejects.toThrow("format");
  expect((await asking(phone))?.code).toBe(code);
  await admit(phone, code, true);
  for (const allow of [true, false]) await expect(admit(tablet, code, allow)).rejects.toThrow("pair");
  // Nobody answers for ten minutes.
  const late = await asks(await newIdentity(), "Mac");
  await lab.pass(10 * minute + second);
  expect(await asking(phone)).toBeUndefined();
  await expect(admit(phone, late.code, true)).rejects.toThrow("pair");
});

test("a question that nobody answered goes away by itself on every paired device", async () => {
  await asks(await newIdentity(), "Mac");
  await lab.pass(10 * minute - second);
  const { revision, client } = await phone.look();
  expect(client.asking).toBeDefined();
  // The page waits for news, as it does all the time. Nothing else happens meanwhile.
  const news = phone.call({
    op: "sync",
    since: revision,
    marks: [],
    catalogId: "0".repeat(32),
    focus: "",
    hold: [],
    visible: true,
    cursor: 0,
  });
  await lab.pass(2 * second);
  const answer = await Promise.race([news, Bun.sleep(2500)]);
  expect(answer).toBeDefined();
  expect(answer.client.asking).toBeUndefined();
});

test("one device asks at a time. The next one hears that it has to wait", async () => {
  const first = await asks(await newIdentity(), "iPhone"),
    key = await newIdentity();
  expect(await knocks(key, "iPad")).toMatchObject({ message: "wait", paused: false });
  expect((await asking(phone))?.code).toBe(first.code);
  await admit(phone, first.code, true);
  await asks(key, "iPad");
});

test("a request whose page was left makes room for the next one, and is kept while nobody else asks", async () => {
  const left = await newIdentity(),
    key = await newIdentity(),
    { code } = await asks(left, "Mac");
  await lab.pass(5 * minute);
  expect((await asks(left, "Mac")).code).toBe(code);
  await lab.pass(10 * second);
  expect(await knocks(key, "iPad")).toBeInstanceOf(OthersFirst);
  await lab.pass(6 * second);
  const next = await asks(key, "iPad");
  expect(await asking(phone)).toEqual({ code: next.code, kind: "iPad", full: false });
  await expect(admit(phone, code, true)).rejects.toThrow("pair");
  expect(await knocks(left, "Mac")).toBeInstanceOf(OthersFirst);
  await admit(phone, next.code, true);
  expect(labels()).toEqual(["Phone 1", "Phone 2", "iPad"]);
});

test("four devices are the limit. The fifth can only be refused", async () => {
  await lab.phone();
  await lab.phone();
  const key = await newIdentity(),
    { code, others } = await asks(key, "iPad");
  expect(others).toBeFalse();
  expect(await asking(phone)).toEqual({ code, kind: "iPad", full: true });
  await expect(admit(phone, code, true)).rejects.toThrow("deviceLimit");
  // One of them goes on the Mac. The same code is good now.
  lab.devices.forget(lab.devices.list()[3]!.id);
  expect(await asking(phone)).toEqual({ code, kind: "iPad", full: false });
  expect(await asks(key, "iPad")).toMatchObject({ code, others: true });
  await admit(phone, code, false);
  expect(await knocks(key, "iPad")).toBeInstanceOf(RefusedDevice);
  expect(labels()).toHaveLength(3);
});

test("a new device is named after what it is, never with words of its own", async () => {
  for (const name of ["Harry’s iPad", "ipad", ""])
    expect(await knocks(await newIdentity(), name)).not.toBeInstanceOf(AwaitingDevice);
  expect(await asking(phone)).toBeUndefined();
  for (const [kind, label] of [
    ["iPhone", "iPhone"],
    ["iPhone", "iPhone 2"],
  ]) {
    const { code } = await asks(await newIdentity(), kind);
    await admit(phone, code, true);
    expect(labels().at(-1)).toBe(label!);
  }
  const { id } = lab.devices.list()[2]!;
  lab.devices.rename(id, "工作手机");
  expect(labels()).toEqual(["Phone 1", "Phone 2", "工作手机", "iPhone 2"]);
  expect(() => lab.devices.rename("000000000000", "工作手机")).toThrow("device");
  expect(() => lab.devices.rename(id, "a\nb")).toThrow("label");
  // It is the name after the next start, too.
  await lab.restart();
  expect(lab.devices.trusted(id)).toBeTrue();
  expect(labels()[2]).toBe("工作手机");
});

test("what kind of device it is may come later, for the same code", async () => {
  const key = await newIdentity(),
    { code } = await asks(key);
  expect((await asks(key, "iPad", "page")).code).toBe(code);
  expect(await asking(phone)).toEqual({ code, kind: "iPad", full: false });
});

test("a page from before says nothing about itself, and joins all the same", async () => {
  const key = await newIdentity(),
    { code } = await asks(key);
  expect(await asking(phone)).toEqual({ code, full: false });
  await admit(phone, code, true);
  expect(labels().at(-1)).toMatch(/^设备 [0-9a-f]{4}$/);
});

test("a host from before is never told what the device is", async () => {
  const lines: string[] = [],
    before = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const answer = await before(url, init);
    if (url !== "/trial") return answer;
    const { names, ...rest } = await answer.json();
    lines.push(String(names));
    return Response.json(rest);
  }) as typeof fetch;
  try {
    await asks(await newIdentity(), "iPad");
  } finally {
    globalThis.fetch = before;
  }
  expect(lines).toEqual(["true"]);
  expect(await asking(phone)).toEqual({ code: expect.any(String), full: false });
});

test("the first device has nobody to ask, and none can be let in once all are gone", async () => {
  const { code } = await asks(await newIdentity(), "iPad");
  lab.removes();
  await expect(admit(phone, code, true)).rejects.toThrow();
  const key = await newIdentity(),
    first = await asks(key, "iPhone");
  expect(first.others).toBeFalse();
  lab.devices.confirm(first.code);
  expect(labels()).toEqual(["iPhone"]);
  // It takes the place of all others, and their names are free.
  lab.devices.confirm((await asks(await newIdentity(), "iPhone")).code);
  expect(labels()).toEqual(["iPhone"]);
});
