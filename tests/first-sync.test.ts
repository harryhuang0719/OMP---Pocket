// What a page gets when it opens: the list and the session it shows at once, the text of the other
// sessions in portions after that. Nothing may be lost or taken for an empty session on the way.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { Refused } from "../src/channel.ts";
import { fill, marks, merge, portion, type View } from "../src/sync.ts";
import { Lab, type Omp, type Phone } from "./alert-lab.ts";

const kilo = 1024;
let lab: Lab;
beforeEach(async () => {
  lab = new Lab();
  await lab.open();
});
afterEach(() => lab.close());
const words = (n: number) => "核对记录 ".repeat(Math.ceil(n / 5)).slice(0, n);
// `size` characters of conversation in 20 turns.
const talk = (size: number): [string, string][] =>
  Array.from({ length: 20 }, (_, i) => [i % 2 ? "assistant" : "user", i + " " + words(size / 20)]);
const sessions = async (...sizes: number[]) => {
  const all: Omp[] = [];
  for (const [i, size] of sizes.entries()) all.push(await lab.omp("会话 " + i, undefined, talk(size)));
  return all;
};
type Answer = { revision: number; rooms: View[]; version: number; catalogId: string; client: any };
// The page as web/app.ts does it.
function page(phone: Phone) {
  let rows: View[] = [],
    shown: View[] = [],
    since = 0;
  return {
    get rows() {
      return rows;
    },
    get shown() {
      return shown;
    },
    async next(light?: string): Promise<Answer> {
      const more = light === undefined ? {} : { light };
      const answer: Answer = await phone.call({ op: "sync", since, marks: marks(rows, true), ...more });
      rows = merge(rows, answer.rooms as any);
      shown = fill(rows, shown);
      since = answer.revision;
      return answer;
    },
    lost() {
      rows = [];
      since = 0;
    },
  };
}
const whole = (rooms: View[]) => rooms.map((r) => [r.id, r.rows, r.stream, r.rest]);

test("the session on the page comes first, the others follow in portions and nothing is missing", async () => {
  const omps = await sessions(40 * kilo, 50 * kilo, 45 * kilo, 55 * kilo),
    phone = await lab.phone(),
    p = page(phone);
  const all: Answer = await phone.call({ op: "sync", since: 0, marks: [] });
  expect(all.rooms.every((r) => r.rows.length === 20 && r.rest === undefined)).toBe(true);
  const first = await p.next(omps[2]!.room);
  expect(first.rooms.map((r) => !!r.rows.length)).toEqual([false, false, true, false]);
  // The others are not empty: the page knows when they last had something to say.
  expect(first.rooms[0]!.rest).toBe(all.rooms[0]!.rows.at(-1)!.at);
  expect(first.rooms.map((r) => [r.id, r.alias, r.working, r.info])).toEqual(
    all.rooms.map((r) => [r.id, r.alias, r.working, r.info]),
  );
  expect(JSON.stringify(first.rooms).length).toBeLessThan(JSON.stringify(all.rooms).length / 3);
  // The one that is tapped now is next.
  const second = await p.next(omps[3]!.room);
  expect(second.rooms.map((r) => r.rest !== undefined)).toEqual([true, true, false, false]);
  let asked = 2;
  while (p.rows.some((r) => r.rest !== undefined)) {
    await p.next(omps[3]!.room);
    expect(++asked).toBeLessThan(6);
  }
  expect(whole(p.rows)).toEqual(whole(all.rooms));
});

test("small sessions fit into the first answer", async () => {
  await sessions(3 * kilo, 4 * kilo, 5 * kilo);
  const p = page(await lab.phone());
  await p.next("");
  expect(p.rows.every((r) => r.rows.length === 20 && r.rest === undefined)).toBe(true);
});

test("a page may name its session by its result or by what it remembers of it", async () => {
  const omps = await sessions(50 * kilo, 50 * kilo, 50 * kilo),
    phone = await lab.phone();
  await omps[1]!.owner("再核对一次");
  await omps[1]!.ends("核对完了。");
  const { client } = await phone.look(),
    remembered = lab.app.desk!.organizer.reviewScope(omps[2]!.session, client.id);
  for (const [light, wanted] of [
    [lab.ticket!, 1],
    [remembered, 2],
    [crypto.randomUUID(), 0],
    ["", 0],
  ] as const) {
    const answer = await page(phone).next(light);
    expect(answer.rooms.findIndex((r) => r.rows.length)).toBe(wanted);
  }
});

test("while text is missing the Mac answers at once, afterwards only when there is news", async () => {
  await sessions(50 * kilo, 50 * kilo);
  const p = page(await lab.phone());
  await p.next("");
  const began = performance.now();
  await p.next("");
  expect(performance.now() - began).toBeLessThan(1000);
  expect(p.rows.every((r) => r.rows.length)).toBe(true);
});

test("a session that is writing keeps its text through the portions", async () => {
  const [one, two] = await sessions(60 * kilo, 60 * kilo);
  await two!.owner("继续");
  await two!.writes("已经核对了三份");
  const p = page(await lab.phone());
  await p.next(one!.room);
  expect(p.rows[1]).toMatchObject({ working: true, rows: [], stream: "" });
  await p.next(one!.room);
  expect(p.rows[1]!.stream).toContain("已经核对了三份");
});

test("after a lost connection the page goes on showing what it had until the new text is there", async () => {
  await sessions(60 * kilo, 60 * kilo);
  const p = page(await lab.phone());
  await p.next("");
  await p.next("");
  const before = whole(p.shown);
  p.lost();
  await p.next("");
  expect(p.rows.filter((r) => r.rest !== undefined)).toHaveLength(1);
  expect(whole(p.shown)).toEqual(before);
});

test("a portion always brings at least one session further, however long it is", () => {
  const row = (n: number, text: string) => ({ id: crypto.randomUUID(), role: "assistant", at: n, text });
  const room = (id: string, size: number, stream = "") =>
    ({ id, rows: size ? [row(7, words(size))] : [], stream }) as unknown as View;
  const rooms = [room("a", 200 * kilo), room("b", 300 * kilo), room("c", 0, words(90 * kilo)), room("d", 0)];
  let known: View[] = [];
  for (let i = 0; i < 2; i++) {
    const answer = portion(
      rooms.map((r) => (known.some((k) => k.id === r.id && k.rest === undefined) ? { ...r, base: "x" } : r)),
      "c",
    );
    known = answer.map(({ base: _, ...r }: any) => r);
  }
  expect(known.every((r) => r.rest === undefined)).toBe(true);
});

test("a request that is not well-formed is refused, and the old ones stay as they are", async () => {
  await sessions(50 * kilo, 50 * kilo);
  const phone = await lab.phone();
  for (const light of [1, null, {}, "x".repeat(65)])
    await expect(phone.call({ op: "sync", since: 0, marks: [], light })).rejects.toThrow(Refused);
  await expect(phone.call({ op: "sync", since: 0, light: "" })).rejects.toThrow("format");
  const old: Answer = await phone.call({ op: "sync", since: 0 });
  expect(old.rooms.every((r) => r.rows.length === 20)).toBe(true);
});
