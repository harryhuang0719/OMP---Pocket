// The OMP windows and the waiting list together: how many the menu bar counts. Every conversation
// file here is made up, in a folder of its own that is removed afterwards.
import { afterAll, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { OmpWatch, type Linked } from "../src/waiting-omp.ts";
import { Waiting, type MarksStore } from "../src/waiting.ts";
import { scratchRoot } from "./scratch.mjs";

const root = mkdtempSync(join(scratchRoot(), "opk-waiting-both-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const minute = 60_000,
  noon = Date.UTC(2027, 0, 4, 12);
const coming = "测试在后台跑，跑完我再汇报。";

// One window, and what the menu bar says of it. Times are minutes after noon.
function desk() {
  const id = crypto.randomUUID(),
    file = join(root, id + ".jsonl");
  let n = 0,
    now = noon - minute,
    linked: Linked | undefined,
    data: unknown;
  const store: MarksStore = { load: () => structuredClone(data), save: (d) => (data = structuredClone(d)) };
  const write = (at: number, message: object) =>
    appendFileSync(
      file,
      JSON.stringify({
        ...{ type: "message", id: "e" + ++n, timestamp: new Date(noon + at * minute).toISOString() },
        message,
      }) + "\n",
      { mode: 0o600 },
    );
  const text = (words: string) => [{ type: "text", text: words }];
  const core = new Waiting({ now: () => now, store }),
    watch = new OmpWatch({
      windows: () => [{ id, file, access: "control" }],
      linked: () => linked,
      now: () => now,
    });
  const d = {
    owner(at: number) {
      write(at, { role: "user", content: text("请核对样本") });
      return d;
    },
    says(at: number, words: string) {
      write(at, { role: "assistant", stopReason: "stop", content: text(words) });
      return d;
    },
    // The number, and the first row with what it asks and whether it was seen.
    async at(minutes: number, link?: Linked): Promise<[number, string?]> {
      now = noon + minutes * minute;
      linked = link;
      core.offer("omp", await watch.read());
      core.settle();
      const [row] = core.list();
      if (!row) return [core.count()];
      const shown = [row.line, row.ask].filter(Boolean).join(" ");
      return [core.count(), shown + (row.seen ? " (seen)" : "")];
    },
    // The menu is opened.
    look: () => core.look(core.list().map((r) => r.key)),
    marks: () => Object.values((data as any).marks) as { reminded?: number; seen?: number }[],
    // How many replies this computer should remind of.
    due: () => core.due().length,
  };
  return d;
}
// The owner has asked for something, and Pocket has looked once since.
async function begun() {
  const d = desk().owner(0);
  expect(await d.at(0.1)).toEqual([0]);
  return d;
}

test("an announcement never raises the number, and its result does", async () => {
  for (const words of [coming, "Build is running in the background."]) {
    const d = await begun();
    d.says(1, words);
    expect(await d.at(1.1)).toEqual([0]);
    expect(await d.at(7)).toEqual([0]);
    // Listed, seen, and nobody is reminded of it: a quarter of an hour is long over.
    for (const minutes of [11, 30, 300])
      expect([...(await d.at(minutes)), d.due()]).toEqual([0, words + " (seen)", 0]);
    expect(d.marks()).toHaveLength(1);
    d.says(301, "测试全过。");
    expect(await d.at(301.1)).toEqual([1, "测试全过。"]);
    // Its result is another reply, and that one is worth a reminder.
    await d.at(316);
    expect(d.due()).toBe(1);
    d.look();
    expect(await d.at(302)).toEqual([0, "测试全过。 (seen)"]);
  }
});

test("the same while a link says that OMP works, and when the result comes soon", async () => {
  const d = desk().owner(0);
  await d.at(0.1, { working: true });
  d.says(1, coming);
  expect(await d.at(1.1, { working: true })).toEqual([0]);
  // However long it takes.
  for (const minutes of [4, 20]) expect(await d.at(minutes, { working: true })).toEqual([0]);
  d.says(21, "测试全过。");
  expect(await d.at(21.1, { working: false })).toEqual([1, "测试全过。"]);
  // OMP goes on by itself, and nothing waits meanwhile. What nobody saw counts again after that.
  expect(await d.at(22, { working: true })).toEqual([0]);
  expect(await d.at(23, { working: false })).toEqual([1, "测试全过。"]);
});

test("an announcement is no result either when the owner stopped what it speaks of", async () => {
  const d = desk().owner(0);
  await d.at(0.1, { working: true });
  d.says(1, coming);
  expect(await d.at(1.1, { working: true })).toEqual([0]);
  // He pressed Esc while OMP waited for its work in the background.
  const stopped = { working: false, stopped: true };
  expect(await d.at(2, stopped)).toEqual([0]);
  expect(await d.at(8, stopped)).toEqual([0]);
  for (const minutes of [12, 40])
    expect([...(await d.at(minutes, stopped)), d.due()]).toEqual([0, coming + " (seen)", 0]);
});

test("a finished reply that only sounds like one counts when a link says that OMP is idle", async () => {
  const d = desk().owner(0);
  await d.at(0.1, { working: true });
  d.says(1, "开发服务器已在后台运行。");
  expect(await d.at(1.1, { working: false })).toEqual([1, "开发服务器已在后台运行。"]);
  // The link is lost before the owner has looked.
  expect(await d.at(2)).toEqual([1, "开发服务器已在后台运行。"]);
  expect(await d.at(20)).toEqual([1, "开发服务器已在后台运行。"]);
  d.look();
  expect((await d.at(21))[0]).toBe(0);
  d.says(22, "端口换成了 3001。");
  expect(await d.at(22.1, { working: false })).toEqual([1, "端口换成了 3001。"]);
});

test("the result that a reply still owed raises the number again, wherever the reply said so", async () => {
  for (const words of [
    "Tests are running, I will report.",
    "三处差异已经定位，测试在后台跑，跑完我再汇报。",
    "三处差异已经定位，都改好了，明细写在表里。\n\n全量测试还在后台跑，跑完我再汇报。",
  ]) {
    const d = await begun();
    d.says(1, words);
    expect((await d.at(1.1))[0]).toBe(1);
    d.look();
    expect((await d.at(2))[0]).toBe(0);
    d.says(9, "有两项没过。");
    expect(await d.at(9.1)).toEqual([1, "有两项没过。"]);
    // What OMP adds to that soon after is no news, as on the phone.
    d.look();
    d.says(12, "明细在表里。");
    expect(await d.at(12.1)).toEqual([0, "明细在表里。 (seen)"]);
  }
});

test("a question that the reply asked stands with the result, and counts again", async () => {
  const d = await begun();
  d.says(1, coming + "要先发布吗？");
  expect(await d.at(1.1)).toEqual([1, "要先发布吗？"]);
  d.look();
  d.says(9, "测试全过。");
  expect(await d.at(9.1)).toEqual([1, "测试全过。 要先发布吗？"]);
});

test("what nobody saw counts again when an announcement after it brought no result", async () => {
  const asked = "三份都核对完了，差异三处。 要我回退这次改动吗？";
  const d = await begun();
  d.says(1, "三份都核对完了，差异三处。要我回退这次改动吗？");
  expect(await d.at(1.1)).toEqual([1, asked]);
  d.says(2, "开发服务器已在后台运行。");
  // Nobody has a link, so OMP may still be at it.
  expect(await d.at(2.1)).toEqual([0]);
  expect(await d.at(11.9)).toEqual([0]);
  expect(await d.at(12)).toEqual([1, asked]);
  // And what was seen stays seen.
  const seen = await begun();
  seen.says(1, "三份都核对完了，差异三处。要我回退这次改动吗？");
  await seen.at(1.1);
  seen.look();
  seen.says(2, "开发服务器已在后台运行。");
  expect(await seen.at(2.1)).toEqual([0]);
  for (const minutes of [12, 300]) expect(await seen.at(minutes)).toEqual([0, asked + " (seen)"]);
});

test("the second of two results counts as well when only an announcement stood before them", async () => {
  const d = await begun();
  d.says(1, "单元测试和浏览器测试都在后台跑。\n\n跑完我再逐个汇报，先不用等我。");
  await d.at(1.1);
  d.look();
  d.says(4, "单元测试全过。");
  expect(await d.at(4.1)).toEqual([1, "单元测试全过。"]);
  d.look();
  d.says(6, "浏览器测试有两项没过。");
  expect(await d.at(6.1)).toEqual([1, "浏览器测试有两项没过。"]);
});
